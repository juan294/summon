import { launch, type LaunchOutcome } from "../launcher.js";
import { resolveBackendForLaunch } from "../backend.js";
import { createTerminalBackend } from "../backends/select.js";
import { listProjects, getProject } from "../config.js";
import {
  listSessions,
  readSession,
  writeSession,
  deleteSession,
  isValidSessionName,
  storedSessionName,
  SessionFileError,
} from "../sessions.js";
import { SummonFileRefusedError, UntrustedSummonError } from "../trust.js";
import { ProjectBlockedError, SummonError, TabOpenError } from "../errors.js";
import { exitCodeFor, exitWithUsageHint, getErrorMessage, PromptCancelled } from "../utils.js";
import { spinWhile } from "../ui/progress.js";
import { sym } from "../ui/symbols.js";
import { fail, err, warn } from "../ui/output.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { printProjectSuggestions } from "../cli/resolve-target.js";
import type { CommandContext } from "./types.js";

/** The `summon session` actions that manage session files instead of launching (no --dry-run, UX-H1). */
export const SESSION_ACTIONS: ReadonlySet<string> = new Set(["add", "remove", "list", "show"]);
const RESERVED = new Set([...SESSION_ACTIONS, "all"]);

/** Pause between per-project launches in a multi-project session, to reduce
 *  cross-process keystroke contention when Ghostty is creating tabs rapidly. */
const INTER_LAUNCH_DELAY_MS = 200;

/** Why a project of a session run is skipped, in the summary's order: its warning line and its summary label. */
const SKIP_REASONS = {
  untrusted: { warning: "untrusted .summon file", summary: "untrusted" },
  refused: { warning: "refused .summon file", summary: "refused .summon" },
  blocked: { warning: "its launch could not be recorded", summary: "blocked state files" },
} as const;
type SkipReason = keyof typeof SKIP_REASONS;

export async function handleSessionCommand(ctx: CommandContext): Promise<void> {
  const [sub, ...rest] = ctx.args;
  // sessions-tabs F5: a word no command uses is a mistake, and the rest of the line may then mean something else.
  if (sub !== undefined && ctx.values["all"] === true) refuseWord("--all launches every registered project and takes no name, but got", sub, "");
  switch (sub) {
    case "add":
      return cmdAdd(rest, ctx);
    case "remove":
      if (rest[1] !== undefined) refuseWord("summon session remove takes one name, but got", rest[1]);
      return cmdRemove(rest);
    case "list":
      if (rest[0] !== undefined) refuseWord("summon session list takes no name, but got", rest[0], "");
      return cmdList();
    case "show":
      if (rest[1] !== undefined) refuseWord("summon session show takes one name, but got", rest[1]);
      return cmdShow(rest);
    default:
      if (rest[0] !== undefined) refuseWord("summon session <name> takes one name, but got", rest[0]);
      return cmdLaunch(ctx, sub);
  }
}

function refuseWord(rule: string, word: string, end = " too"): never {
  exitWithUsageHint(`${rule} "${escapeControlChars(word)}"${end}.`, "session");
}

function validSessionNameOrExit(name: string): void {
  if (isValidSessionName(name)) return;
  fail(`Invalid session name: "${escapeControlChars(name)}". Names must start with a letter and contain only letters, digits, hyphens, and underscores.`);
  process.exit(1);
}

/** Unknown project names: the error, the closest registered names (UX-M3), the register hint, exit 1. */
function exitUnknownProjects(missing: readonly string[]): never {
  fail(`Unknown project(s): ${missing.join(", ")}`);
  for (const name of missing) printProjectSuggestions(name, missing.length > 1);
  err("Register them with: summon add <name> <path>");
  process.exit(1);
}

async function cmdLaunch(ctx: CommandContext, name: string | undefined): Promise<void> {
  const all = ctx.values["all"] === true;

  let projects: string[];

  if (all) {
    const registry = listProjects();
    if (registry.size === 0) {
      fail("No projects found.");
      err("Run `summon add <name> <path>` to register your first project.");
      process.exit(1);
    }
    projects = Array.from(registry.keys());
  } else {
    if (!name) {
      err("Usage: summon session <name>");
      err("       summon session --all");
      const sessions = listSessions();
      if (sessions.length > 0) {
        err("\nSaved sessions:");
        for (const s of sessions) {
          err(`  ${s}`);
        }
      } else {
        err("\nNo sessions found.");
        err("Run `summon session add <name> <project> [...]` to create one.");
      }
      process.exit(1);
    }

    validSessionNameOrExit(name);
    const sessionProjects = readSession(name);
    if (sessionProjects === null) {
      fail(`Session not found: ${name}`);
      err("Run 'summon session list' to see saved sessions.");
      process.exit(1);
    }

    if (sessionProjects.length === 0) {
      fail(`Session is empty: ${name}`);
      process.exit(1);
    }

    projects = sessionProjects;
  }

  // Validate all projects exist before launching any
  const missing: string[] = [];
  for (const proj of projects) {
    if (getProject(proj) === undefined) {
      missing.push(proj);
    }
  }
  if (missing.length > 0) exitUnknownProjects(missing);

  const total = projects.length;
  const results: Record<LaunchOutcome, string[]> = { launched: [], restarted: [], switched: [], unshown: [], "dry-run": [] };
  const labels = { launched: "Launched", restarted: "Restarted", switched: "Switched to", unshown: "Already running, could not show", "dry-run": "Dry run printed for" };
  // Only projects that took a place determine the next tab and the final Rex switch.
  const placed: string[] = [];
  const skipped: Record<SkipReason, string[]> = { untrusted: [], refused: [], blocked: [] };
  const failedTab: string[] = [];
  // Treat first-launch placement the same regardless of whether earlier
  // projects were skipped: the first *successful* launch opens the window,
  // every subsequent one opens a new tab.
  const baseOverrides = { ...ctx.overrides };
  // Plan P11: the backend decides whether later projects open as tabs of the first one's window (Ghostty) or each
  // as its own session, with the first one shown again at the end (Rex).
  const detection = resolveBackendForLaunch();
  const backend = detection.ok ? await createTerminalBackend(detection) : null;
  const opensTabs = backend?.opensSessionTabs ?? true;
  // sessions-tabs F13: where a real run switches to a project that is already open, its preview remembers what it opened.
  const previewed = ctx.overrides.dryRun && !opensTabs ? new Set<string>() : undefined;
  // D1: a skipped project is printed before its launch starts; watch from here so it keeps the launcher tab.
  if (backend && !ctx.overrides.dryRun) backend.watchOutput?.();

  // sessions-tabs F3: a guard, a declined prompt or the wizard can end the process inside a launch, so the exit itself says
  // where the session stopped.
  let current = 0;
  const sayStopped = (): void => {
    process.removeListener("exit", sayStopped);
    err(`Session stopped at ${projects[current]!} [${current + 1}/${total}].`);
    const prior = { launched: "Already launched", switched: "Already switched to", restarted: "Already restarted", unshown: "Running but not shown", "dry-run": "Already previewed" };
    for (const kind of Object.keys(prior) as LaunchOutcome[]) {
      if (results[kind].length) err(`${prior[kind]}: ${results[kind].join(", ")}`);
    }
    for (const reason of Object.keys(SKIP_REASONS) as SkipReason[]) {
      if (skipped[reason].length) err(`Skipped (${SKIP_REASONS[reason].summary}): ${skipped[reason].join(", ")}`);
    }
    if (failedTab.length) err(`Failed (tab did not open): ${failedTab.join(", ")}`);
    if (current + 1 < total) err(`Not started: ${projects.slice(current + 1).join(", ")}`);
  };
  process.once("exit", sayStopped);

  for (let i = 0; i < total; i++) {
    current = i;
    const proj = projects[i]!;
    const dir = getProject(proj);
    const newTab = opensTabs && (placed.length > 0 || baseOverrides["new-tab"] === "true");
    const overrides = { ...baseOverrides, "new-tab": newTab ? "true" : undefined };
    if (placed.length > 0) {
      delete overrides["new-window"];
    }
    try {
      if (dir === undefined) throw new SummonError(`it is not a registered project any more. Register it again with summon add ${proj} <path>, or leave it out of the session.`);
      const outcome = await spinWhile(`[${i + 1}/${total}] Summoning ${proj}...`, () => previewed ? launch(dir, overrides, { previewed }) : launch(dir, overrides));
      const step = `[${i + 1}/${total}]`;
      console.log(`${step} ${labels[outcome]} ${proj}`);
      results[outcome].push(proj);
      if (outcome !== "unshown") placed.push(proj);
    } catch (caught) {
      // Trust failures are recoverable: warn, tell user how to fix, continue. SE-L1: a .summon that is not a regular
      // file or is larger than 1 MiB is refused unread; skip it the same way. Any other SummonError is a launch failure.
      const skip = caught instanceof UntrustedSummonError
        ? { reason: "untrusted" as const, detail: `  Run 'summon trust ${dir}' to allow it, then re-run.` }
        : caught instanceof SummonFileRefusedError ? { reason: "refused" as const, detail: `  ${caught.message}` }
        : caught instanceof ProjectBlockedError ? { reason: "blocked" as const, detail: `  ${caught.message}` } : undefined;
      if (skip) {
        // UX-L1 (#729): unmarked warnings, so the Rex launcher-tab watch (D1) keeps the tab open to read them.
        warn(`[${i + 1}/${total}] Skipped ${proj} — ${SKIP_REASONS[skip.reason].warning}.`);
        err(skip.detail);
        skipped[skip.reason].push(proj);
        continue;
      }
      // Tab-open failures are recoverable: the existing window is intact,
      // warn and continue so remaining projects still get their tabs.
      if (caught instanceof TabOpenError) {
        warn(`[${i + 1}/${total}] ${proj}: tab failed to open — continuing.`);
        failedTab.push(proj);
        continue;
      }
      // UX-L3: a user cancel (a declined prompt, Ctrl+C) stops the run quietly with 130; any other failure is an error (1).
      if (!(caught instanceof PromptCancelled)) fail(`launching ${proj}: ${getErrorMessage(caught)}`);
      sayStopped();
      process.exit(exitCodeFor(caught));
    }
    if (!ctx.overrides.dryRun && i < total - 1) {
      await new Promise((r) => setTimeout(r, INTER_LAUNCH_DELAY_MS));
    }
  }

  process.removeListener("exit", sayStopped);

  // A dry run never switches (P2): each project printed its request or a switch preview (R2 K2); nothing was launched or shown.
  if (backend?.showAgain && placed.length > 1 && !ctx.overrides.dryRun) backend.showAgain(placed[0]!);

  const parts: string[] = [];
  if (results.launched.length > 0 || (placed.length === 0 && !ctx.overrides.dryRun)) parts.push(`${results.launched.length} launched`);
  if (results.restarted.length > 0) parts.push(`${results.restarted.length} restarted`);
  if (results.switched.length > 0) parts.push(`${results.switched.length} switched`);
  if (results.unshown.length > 0) parts.push(`${results.unshown.length} already running but not shown`);
  if (ctx.overrides.dryRun || results["dry-run"].length > 0) parts.push(`${results["dry-run"].length} dry run${results["dry-run"].length === 1 ? "" : "s"} printed`);
  if (failedTab.length > 0) {
    parts.push(`${failedTab.length} failed (tab did not open): ${failedTab.join(", ")}`);
  }
  for (const reason of Object.keys(SKIP_REASONS) as SkipReason[]) {
    const names = skipped[reason];
    if (names.length > 0) parts.push(`${names.length} skipped (${SKIP_REASONS[reason].summary}): ${names.join(", ")}`);
  }
  const incomplete = failedTab.length > 0 || Object.values(skipped).some(names => names.length > 0);
  const title = incomplete ? `${sym.warn} Session incomplete` : `${sym.ok} Session complete`;
  console.log(`${title}: ${parts.join(", ")}.`);
}

async function cmdAdd(rest: string[], _ctx: CommandContext): Promise<void> {
  const [name, ...projectArgs] = rest;

  if (!name || projectArgs.length === 0) {
    exitWithUsageHint("Usage: summon session add <name> <project> [<project> ...]");
  }

  if (RESERVED.has(name)) {
    fail(`"${name}" is a reserved session name. Choose a different name.`);
    err(`Reserved names: ${Array.from(RESERVED).join(", ")}`);
    process.exit(1);
  }

  validSessionNameOrExit(name);

  const missing: string[] = [];
  for (const proj of projectArgs) {
    if (getProject(proj) === undefined) {
      missing.push(proj);
    }
  }
  if (missing.length > 0) exitUnknownProjects(missing);

  const stored = storedSessionName(name);
  const before = stored === undefined ? undefined : savedProjects(stored);
  writeSession(stored ?? name, projectArgs);
  console.log(`${sym.ok} Session ${stored === undefined ? "saved" : "replaced"}: ${stored ?? name} (${projectArgs.length} project(s): ${projectArgs.join(", ")})`);
  if (before !== undefined) console.log(`  Before: ${before}`);
}

/** The project list a save replaces (sessions-tabs F6), or why it cannot be shown. */
function savedProjects(name: string): string {
  try {
    return readSession(name)?.join(", ") || "no projects";
  } catch (error) {
    return `not readable (${error instanceof SessionFileError ? error.reason : getErrorMessage(error)})`;
  }
}

async function cmdRemove(rest: string[]): Promise<void> {
  const [name] = rest;

  if (!name) {
    exitWithUsageHint("Usage: summon session remove <name>");
  }

  validSessionNameOrExit(name);

  const stored = storedSessionName(name) ?? name;
  const removed = deleteSession(stored);
  if (!removed) {
    fail(`Session not found: ${name}`);
    err("Run 'summon session list' to see saved sessions.");
    process.exit(1);
  }

  console.log(`${sym.ok} Removed session: ${stored}`);
}

async function cmdList(): Promise<void> {
  const sessions = listSessions();
  if (sessions.length === 0) {
    console.log("No sessions found.");
    console.log("Run `summon session add <name> <project> [...]` to create one.");
    return;
  }
  console.log("Saved sessions:");
  for (const s of sessions) {
    console.log(`  ${s}`);
  }
}

async function cmdShow(rest: string[]): Promise<void> {
  const [name] = rest;

  if (!name) {
    exitWithUsageHint("Usage: summon session show <name>");
  }

  validSessionNameOrExit(name);

  const projects = readSession(name);
  if (projects === null) {
    fail(`Session not found: ${name}`);
    err("Run 'summon session list' to see saved sessions.");
    process.exit(1);
  }

  for (const proj of projects) {
    console.log(proj);
  }
}
