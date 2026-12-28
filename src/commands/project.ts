import { existsSync } from "node:fs";
import { PROGRAM_UNAVAILABLE_HINT } from "../monitor-read.js";
import {
  addProject,
  removeProject,
  listProjects,
} from "../config.js";
import { withTrustPrompt } from "../trust.js";
import { promptUser, exitWithUsageHint, PromptCancelled, CANCELLED_EXIT_CODE } from "../utils.js";
import { fail, warn, forecastChange, noteChange } from "../ui/output.js";
import { unverifiedMessage } from "../status-record.js";
import { isNoDirectory } from "../project-directory.js";
import { parseMenuNumber, projectArgOrExit } from "../validation.js";
import type { LaunchPlace } from "../backends/port.js";
import type { ProjectRow } from "../monitor.js";
import { validateProjectNameOrExit } from "../validation.js";
// PE-H1 (#473): Re-export from new leaf module for backward compatibility with callers.
export { resolveTargetDirectory, expandHome } from "../cli/resolve-target.js";
import { expandHome, printProjectSuggestions } from "../cli/resolve-target.js";
import type { CommandContext } from "./types.js";
import { markEarlierAttention } from "../ui/attention.js";
import { escapeControlChars } from "../ui/sanitize.js";
import { sym } from "../ui/symbols.js";
import { SUBCOMMAND_NAMES } from "./subcommand-names.js";

/** Compute column widths from actual data lengths (UX-H6). */
function computeColumnWidths(rows: { name: string }[]): { nameWidth: number } {
  const nameWidth = Math.max(4, ...rows.map((r) => r.name.length));
  return { nameWidth };
}

export async function handleAddCommand({ args }: CommandContext): Promise<void> {
  const [name, path] = args;
  if (!name || !path) {
    exitWithUsageHint("Usage: summon add <name> <path>");
  }
  validateProjectNameOrExit(name);
  // UX-L4: dispatch tries subcommands first, so `summon <name>` would run the command. Registering is still allowed.
  if (SUBCOMMAND_NAMES.has(name)) {
    warn(`'${name}' is also a summon command, so 'summon ${name}' runs the command; launch this project with 'summon open ${name}'.`);
  }
  const resolved = expandHome(path);
  const problem = !existsSync(resolved) ? "path does not exist" : isNoDirectory(resolved) ? "path is not a directory" : undefined;
  // WB M1: the directory is printed with its controls and bidi overrides escaped; the registry keeps it as given.
  const shown = escapeControlChars(resolved);
  if (problem) warn(`${problem}: ${shown}`);
  addProject(name, resolved);
  // UX-M1 (#395): distinguish between clean registration and registration with a warning
  if (problem) {
    console.log(`${sym.warn} Registered with warning: ${name} → ${shown} (${problem})`);
  } else {
    console.log(`${sym.ok} Registered: ${name} → ${shown}`);
  }
}

export async function handleRemoveCommand({ args }: CommandContext): Promise<void> {
  const [name] = args;
  if (!name) {
    exitWithUsageHint("Usage: summon remove <name>");
  }
  const existed = removeProject(name);
  if (existed) {
    console.log(`${sym.ok} Removed: ${name}`);
    return;
  }

  fail(`Project not found: ${name}`);
  printProjectSuggestions(name);
  console.error("Run 'summon list' to see registered projects.");
  process.exit(1);
}

/**
 * `summon list`, or `summon list --json` for the Rex workspace picker: one JSON array of `{ name, directory }` in
 * registry order, names as read (the picker validates them before offering).
 */
export async function handleListCommand({ values }: Pick<CommandContext, "values"> = { values: {} }): Promise<void> {
  const projects = listProjects();
  if (values.json === true) {
    const rows = [...projects].map(([name, directory]) => ({ name, directory }));
    process.stdout.write(`${JSON.stringify(rows)}\n`);
    return;
  }
  if (projects.size === 0) {
    console.log("No projects registered. Run `summon add <name> <path>` or `summon setup` to get started.");
    return;
  }

  console.log("Registered projects:");
  for (const [name, path] of projects) {
    // WB M1: the registry is a hand-editable file; names and directories print escaped.
    console.log(`  ${escapeControlChars(name)} → ${escapeControlChars(path)}`);
  }
}

/**
 * D1: switching to a running workspace of the backend this shell launches in behaves as a launch's switch does (Rex
 * inside Rex closes the launcher tab). Returns the step to run after a successful switch (the backend's output watch
 * starts now, before the switch prints anything).
 */
async function watchSwitch(project: string): Promise<() => void> {
  const { readStatusRecord } = await import("../status-record.js");
  const record = readStatusRecord(project);
  if (!record) return () => {};
  const { resolveBackendForLaunch } = await import("../backend.js");
  // The focus that follows reads the status, which looks the `rex` binary up once per process: detection shares that
  // lookup. Its `searched` list is only printed by a failed detection's notice, which this watch never shows.
  const { rexBinaryPath } = await import("../status.js");
  const detection = resolveBackendForLaunch({ discoverRex: () => ({ path: rexBinaryPath(), searched: [] }) });
  if (!detection.ok || detection.backend !== (record.backend ?? "ghostty")) return () => {};
  const { createTerminalBackend } = await import("../backends/select.js");
  const backend = await createTerminalBackend(detection);
  backend.watchOutput?.();
  return () => backend.afterSuccess?.();
}

/**
 * Focus a live workspace, launch a stopped or restored one, refuse an unknown one: the picker and `open <project>` agree.
 * A launch offers to trust a new or changed `.summon` on a terminal, as a direct launch does (UX-M4).
 * UX-M1: a dry run reports the same focus, launch or refusal decision using read-only checks.
 */
async function openRow(row: ProjectRow, overrides: CommandContext["overrides"], place?: LaunchPlace): Promise<void> {
  const { isRunningState } = await import("../monitor.js");
  const dryRun = overrides.dryRun === true;
  const name = escapeControlChars(row.name);
  // Plan P10: an unknown workspace is never launched over or focused.
  if (row.state === "unknown") refuse(escapeControlChars(unverifiedMessage(row.name, row.reason, row.cause ?? "other")), dryRun);
  // D6 (R6): only a workspace whose commands run is focused; a restored one launches, which restarts it in place.
  if (isRunningState(row.state)) {
    // A running workspace is focused whatever the launch flags say (--new-window included).
    if (dryRun) {
      const { previewRecorded } = await import("../workspace-focus.js");
      const result = previewRecorded(row.name, row.recordedStatus, row.directory);
      if (result.kind !== "focused") refuse(escapeControlChars(result.reason), true);
      console.log(`${DRY_RUN} a real run switches to [${name}]${row.reason ? ` (${escapeControlChars(row.reason)})` : ""} and launches nothing`);
      return;
    }
    // Loaded here so `list`, `add` and `remove` never load the status reader or the record backends (PE-L2).
    const { focusWorkspace } = await import("../workspace-focus.js");
    const armClose = await watchSwitch(row.name);
    const result = focusWorkspace(row.name, undefined, row.directory, noteChange);
    if (result.kind !== "focused") { fail(escapeControlChars(result.reason)); process.exit(2); }
    console.log(`Switched to [${name}]`);
    armClose();
    return;
  }
  // UX-M1: an unregistered recorded row launches under its recorded name (a registered directory keeps its own).
  await launchProject(row.directory, overrides, row.name, place);
}

/** The prefix of what a dry run of `summon open` says instead of focusing or refusing. */
const DRY_RUN = "-- summon dry-run:";

/** A refusal (`message` already escaped): the real run's error, or a dry run's prediction of it; both exit 2. */
function refuse(message: string, dryRun: boolean): never {
  if (dryRun) console.log(`${DRY_RUN} a real run refuses: ${message}`);
  else fail(message);
  process.exit(2);
}

async function launchProject(directory: string, overrides: CommandContext["overrides"], projectName: string, place?: LaunchPlace): Promise<void> {
  // AR-M2: only a launch loads the launcher; `list`, `add`, `remove` and a focus do not.
  const { prepareLaunch } = await import("../launcher.js");
  await withTrustPrompt(prepareLaunch(directory, overrides, { projectName, place }));
}

/**
 * UX-M1, WB I1: the status read of a dry run. It reads liveness as `summon open` does (Rex is asked, read-only: `ls`,
 * `session.view`) and reconciles nothing, so it writes nothing: no adoption, no pane refresh, no end of a launch. Late
 * adoption is decided all the same and applied in memory (R2 K1), so a launch whose answer was lost shows the row a
 * real read gives after adopting it. A project with manifests but no record gives one `unknown` row per launch, as a
 * real read does when late adoption finds nothing.
 */
const PREVIEW_READ = { reconcile: false, onChange: forecastChange } as const;

/** What the read of a real run changed; anything but housekeeping keeps the launcher tab, whose watch starts later (D1). */
const REAL_READ = {
  onChange: (text: string, options?: { routine?: boolean; waits?: string }): void => {
    noteChange(text, options);
    if (!options?.routine) markEarlierAttention();
  },
};

export async function handleOpenCommand({ args, overrides }: CommandContext): Promise<void> {
  // UX-M1, WB I1: a dry run reads the same rows as a real run, Rex included, but reconciles nothing, so it writes nothing.
  const dryRun = overrides.dryRun === true;
  if (args.length > 0) {
    const target = projectArgOrExit(args, 1, "Usage: summon open [project]");
    const { loadProjectRow } = await import("../monitor.js");
    const row = dryRun ? loadProjectRow(target, PREVIEW_READ) : loadProjectRow(target, REAL_READ);
    if (row) return openRow(row, overrides);
    fail(`"${target}" is not a registered project. See available: summon list`);
    printProjectSuggestions(target);
    process.exit(1);
  }

  const { loadProjectRows, printedRows, isRunningState } = await import("../monitor.js");

  const waiting = new Set<string>();
  const onChange: typeof REAL_READ.onChange = (text, options) => {
    if (options?.waits === undefined) return REAL_READ.onChange(text, options);
    waiting.add(options.waits);
    noteChange(text); // now, because the prompt can be cancelled
  };
  const rows = dryRun ? loadProjectRows({ ...PREVIEW_READ, batch: "preview" }) : loadProjectRows({ onChange, batch: true });
  if (rows.length === 0) noProjects();

  const activeCount = rows.filter((row) => isRunningState(row.state)).length;
  const { nameWidth } = computeColumnWidths(rows);
  const width = process.stdout.columns || 80;
  const title = `  summon — select a project${dryRun ? " to preview" : ""}`;
  const counts = `  ${activeCount} active / ${rows.length} total`;
  const spare = width - title.length - counts.length;
  // The counts stand over the columns after the names while the terminal has room, and below the title when it has none.
  console.log(`${title}${spare < 0 ? "\n" : " ".repeat(Math.min(spare, Math.max(0, nameWidth - "name".length)))}${counts}\n`);
  const numWidth = String(rows.length).length;
  const prefixWidth = 2 + numWidth + 2; // "  N  "
  for (const [index, { line, fullName }] of printedRows(rows, width - prefixWidth, { leadingPad: false }).entries()) {
    console.log(`  ${String(index + 1).padStart(numWidth)}  ${line}`);
    if (fullName) console.log(fullName);
  }
  if (rows.some(row => row.programUnavailable)) console.log(PROGRAM_UNAVAILABLE_HINT);
  console.log(`(↑↓/jk in 'summon status' for interactive mode)`);

  const place = dryRun ? undefined : await (await import("../launcher.js")).selectedLaunchPlace();
  const row = rows[await pickProjectIndex(rows.length)]!;
  const chosenWaits = waiting.delete(row.name);
  // What was said about another project must not go with the launcher tab.
  if (waiting.size > 0) markEarlierAttention();
  if (chosenWaits) {
    // The list shares one Git time among the workspaces it ends (`EndBudget`). This one has its own before a launch replaces its record.
    const { readProjectStatus } = await import("../status.js");
    readProjectStatus(row.name, REAL_READ);
  }
  await openRow(row, overrides, place);
}

function noProjects(): never {
  fail("No projects registered. Run `summon add <name> <path>` or `summon setup` to get started.");
  process.exit(1);
}

async function pickProjectIndex(count: number): Promise<number> {
  while (true) {
    let answer: string;
    try {
      // UX-M2 (#475): Include cancel affordance in prompt.
      answer = await promptUser(`Select [1-${count}] (0 to cancel): `);
    } catch (err) {
      if (err instanceof PromptCancelled) {
        process.exit(CANCELLED_EXIT_CODE);
      }
      throw err;
    }
    const num = parseMenuNumber(answer);
    // UX-M2 (#475): 0 cancels immediately.
    if (num === 0) {
      console.log("Cancelled.");
      process.exit(CANCELLED_EXIT_CODE);
    }
    const index = num - 1;
    if (Number.isNaN(index) || index < 0 || index >= count) {
      fail(`Invalid selection. Enter a number between 1 and ${count}.`);
      continue;
    }
    return index;
  }
}
