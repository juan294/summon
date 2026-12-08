import { execFile, execFileSync } from "node:child_process";
import type { PlannedLayout } from "../../tree.js";
import { findPaneByName } from "../../tree.js";
import { generateAppleScript, generateTreeAppleScript } from "./script.js";
import { ensureGhostty, ensureAccessibility, printAccessibilityHint, isAccessibilityError } from "../../launch-guards.js";
import { traditionalInventory, treeInventory, parseNativeCapture } from "./pane-inventory.js";
import type { NativeMetadata, PaneDescriptor } from "./pane-inventory.js";
import type { BackendLaunchContext, BackendLaunchResult, LaunchOptionsInput, TerminalBackend } from "../port.js";
import type { LayoutOptions } from "../../layout.js";
import { pickConfigValue } from "../../config-resolve.js";
import type { CLIOverrides } from "../../config-resolve.js";
import { commandExecutable } from "../../command-spec.js";
import { COMMAND_FAILURE_REASONS, checkCommand } from "../../command-install.js";
import { getErrorMessage, ACCESSIBILITY_SETTINGS_PATH, QUICK_PROCESS_LIMITS, SUMMON_WORKSPACE_ENV, unlessTerminalGone } from "../../utils.js";
import { escapeAppleScript } from "../../shell-escape.js";
import { isStaticLaunchSpinner, transientLine } from "../../ui/progress.js";
import { fail, err, warn } from "../../ui/output.js";
import { TabOpenError } from "../../errors.js";
import { ghosttyRootSetup, launchArtifactPaths, removeRootSetup, resolveLoginShell, writeRootSetup } from "../../launch-identity.js";
import { escapeControlChars } from "../../ui/sanitize.js";

function asResult(native: NativeMetadata | undefined): BackendLaunchResult {
  return native ? { backend: "ghostty", native } : { backend: "ghostty" };
}

/**
 * The AppleScript for a planned layout and the root pane's setup file: a real launch and the dry run prepare both here,
 * so the preview cannot drift from the launch. BE-M3: one login shell decides both the typed lines and the file's syntax.
 */
function prepareLaunch(layout: PlannedLayout, ctx: BackendLaunchContext, starshipConfigPath: string | null): { script: string; setup: string } {
  const loginShell = resolveLoginShell();
  const script = layout.kind === "tree"
    ? generateTreeAppleScript(layout.plan, ctx.targetDir, starshipConfigPath, ctx.envVars, ctx.projectName, ctx.launchId, loginShell)
    : generateAppleScript(layout.plan, ctx.targetDir, starshipConfigPath, ctx.envVars, ctx.projectName, ctx.launchId, loginShell);
  return { script, setup: ghosttyRootSetup({ ...ctx, starshipConfigPath, loginShell }) };
}

// --- Spinner helpers (UX-L2 #519; the line itself and isStaticLaunchSpinner are in ui/progress.ts) ---

/**
 * Run `fn` with a brief spinner on stdout; when `fn` returns a promise, the spinner stays until it settles (R2 K4).
 * In static mode (non-TTY or NO_COLOR), writes a single labelled line to stdout then runs fn.
 * In TTY mode, writes an initial spinner frame, runs fn, then clears.
 * The label is also written to stderr so pipeline consumers still get progress feedback.
 */
export function withLaunchSpinner<T extends void | Promise<void>>(label: string, fn: () => T): T {
  // FE-M5/UX-M6: keep stderr progress so pipelines are not polluted
  process.stderr.write(`${label}\n`);
  if (isStaticLaunchSpinner()) {
    // Static mode: one labelled line to stdout (matches session.ts spinner convention)
    process.stdout.write(`${label}\n`);
    return fn();
  }
  // Initial spinner frame on stdout for an interactive TTY, cleared afterwards
  const line = transientLine();
  line.show(label);
  // WB L1: on a hung-up terminal this write can fail; it must never replace the launch outcome (an interrupt included).
  const clear = (): void => unlessTerminalGone(() => line.clear());
  let result: T;
  try {
    result = fn();
  } catch (error) {
    clear();
    throw error;
  }
  if (result instanceof Promise) return result.finally(clear) as T;
  clear();
  return result;
}

/** The window or tab a failed launch script opened and recorded (BE-M2). */
export interface CreatedContainer {
  kind: "window" | "tab";
  id: string;
}

/**
 * The rollback mark the launch script appends to an error raised after it opened a window
 * (`--new-window`) or a tab (`--new-tab`); see emitRollbackMark in src/backends/ghostty/script.ts. An empty mark
 * means the open was not verified. Default mode reuses the user's window and never adds one.
 */
const ROLLBACK_MARK_RE = / \[summon-rollback ([^\]]*)\]/;
/** What a mark may name; any other content (an empty mark, unexpected characters) rolls back nothing. */
const ROLLBACK_TARGET_RE = /^(window|tab):([A-Za-z0-9._:-]{1,128})$/;

/** Split a launch error into the user-facing message and the container to roll back, if any. */
function parseRollbackMark(raw: string): { message: string; created?: CreatedContainer } {
  const mark = ROLLBACK_MARK_RE.exec(raw);
  if (!mark) return { message: raw };
  const message = raw.replace(mark[0], "");
  const target = ROLLBACK_TARGET_RE.exec(mark[1]!);
  if (!target) return { message };
  return { message, created: { kind: target[1] as CreatedContainer["kind"], id: target[2]! } };
}

/**
 * Best-effort rollback: close exactly the window or tab a failed launch created (BE-S26 #322,
 * BE-M2), found by its recorded id, never the front window. Silently ignored if Ghostty is not
 * running, does not answer in time, or the container is already gone.
 */
export function closeCreatedContainer(created: CreatedContainer): void {
  const id = escapeAppleScript(created.id);
  const closeScript = created.kind === "window"
    ? `tell application "Ghostty"
  repeat with w in windows
    if (id of w as text) is "${id}" then
      close window w
      return
    end if
  end repeat
end tell`
    : `tell application "Ghostty"
  repeat with w in windows
    repeat with t in tabs of w
      if (id of t as text) is "${id}" then
        close tab t
        return
      end if
    end repeat
  end repeat
end tell`;
  try {
    execFileSync("osascript", [], { input: closeScript, encoding: "utf-8", ...QUICK_PROCESS_LIMITS });
  } catch {
    // Silently ignore — rollback is best-effort
  }
}

/** The signals that interrupt a launch (WB L1): Ctrl+C, a kill, and a closed terminal. */
type InterruptSignal = "SIGINT" | "SIGTERM" | "SIGHUP";
const INTERRUPT_SIGNALS: readonly InterruptSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"];

function isInterruptSignal(value: unknown): value is InterruptSignal {
  return INTERRUPT_SIGNALS.includes(value as InterruptSignal);
}

/** A terminal write error while the signals are held (EIO after a hangup) must not end the process before the signal does. */
function ignoreWriteError(): void {
  // the held signal, or the launch outcome, decides how the process ends
}

/** The launch script ended because the user interrupted it (WB L1). */
class LaunchInterrupted extends Error {
  constructor(readonly signal: InterruptSignal, cause: unknown) {
    super(`Launch interrupted (${signal}).`, { cause });
  }
}

/** Launches whose hold is not released yet. They share one set of listeners: launches can overlap, because a hold is
 * released two check phases after its run. */
let interruptHolds = 0;
/** Bumped by a raise, so a hold taken before it never releases a later one. */
let holdGeneration = 0;

/** Launch scripts that run now: a held signal stops them instead of ending the process at once (R2 K4). */
const runningScripts = new Set<(signal: InterruptSignal) => void>();

function onHeldSignal(signal: NodeJS.Signals): void {
  if (runningScripts.size === 0) {
    raiseHeld(signal as InterruptSignal);
    return;
  }
  for (const stop of runningScripts) stop(signal as InterruptSignal);
}

function removeHeldListeners(): void {
  for (const signal of INTERRUPT_SIGNALS) process.removeListener(signal, onHeldSignal);
  process.stdout.removeListener("error", ignoreWriteError);
  process.stderr.removeListener("error", ignoreWriteError);
}

// With its listeners gone, the signal has its default action again: the process ends with its usual status.
function raiseHeld(signal: InterruptSignal): void {
  if (interruptHolds > 0) removeHeldListeners();
  interruptHolds = 0;
  holdGeneration++;
  process.kill(process.pid, signal);
}

/**
 * WB L1: hold SIGINT, SIGTERM and SIGHUP while the launch script runs. Without a listener Node dies at once and nothing
 * removes the setup file. R2 K4: the script runs asynchronously, so a held signal is handled during the run, whether it
 * reached the whole process group (Ctrl+C, a terminal hangup) or Summon alone (a kill of its pid): the run stops
 * osascript (runLaunchScript), the launch removes the file and then `raise`s the signal again.
 *
 * After the run, until `settle` releases the hold, a signal ends the process at once (the file is left: the script ran,
 * the shell reads it). libuv delivers a signal in a poll phase, and stopping its listener first drops it. The run ends in
 * a poll phase (osascript's exit), and the check phase that follows comes before the next poll phase, so `settle`
 * releases after two check phases: a signal that arrived as the run ended is still delivered before its listener goes.
 *
 * While the signals are held, a write error on stdout or stderr (EIO on a hung-up terminal, reported asynchronously) is
 * ignored, so it cannot end the process with an uncaught error before the held signal ends it.
 */
function holdInterrupts(): { raise(signal: InterruptSignal): void; settle(): void } {
  if (interruptHolds === 0) {
    for (const signal of INTERRUPT_SIGNALS) process.on(signal, onHeldSignal);
    process.stdout.on("error", ignoreWriteError);
    process.stderr.on("error", ignoreWriteError);
  }
  interruptHolds++;
  const generation = holdGeneration;
  let held = true;
  const release = (): void => {
    // A raise already removed the listeners and reset the count.
    if (!held || generation !== holdGeneration) return;
    held = false;
    interruptHolds--;
    if (interruptHolds === 0) removeHeldListeners();
  };
  return { raise: raiseHeld, settle: () => { setImmediate(() => setImmediate(release)); } };
}

/** The launch script's bound (BE-M12): past it, execFile ends osascript with SIGTERM and the launch fails. */
const LAUNCH_SCRIPT_TIMEOUT_MS = 30_000;
/** How long a stopped osascript gets after SIGTERM before SIGKILL (R2 K4). */
const SCRIPT_STOP_GRACE_MS = 500;

/**
 * Run the launch script through osascript without blocking the event loop (R2 K4), so a held signal is handled during the
 * run: osascript gets SIGTERM, then SIGKILL after a short grace, and the run rejects with LaunchInterrupted once osascript
 * has exited. Other outcomes keep execFileSync's contract: a run past its bound rejects with code `ETIMEDOUT`, a failure
 * with execFile's error ("Command failed: osascript" and the script's stderr), and osascript's stderr is passed through to
 * the terminal as execFileSync did.
 *
 * Success is decided by osascript's exit, not by its pipes closing: a signal that arrives after osascript exited 0 leaves
 * the run to succeed (the setup file stays, the caller records the workspace) and then ends the process, one check phase
 * after the run resolved.
 */
function runLaunchScript(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let interrupted: InterruptSignal | undefined;
    let afterSuccess: InterruptSignal | undefined;
    let forceKill: NodeJS.Timeout | undefined;
    let done = false;
    const finish = (outcome: () => void): void => {
      if (done) return;
      done = true;
      runningScripts.delete(stop);
      clearTimeout(forceKill);
      outcome();
    };
    const finishInterrupted = (): void => finish(() => reject(new LaunchInterrupted(interrupted!, undefined)));
    const child = execFile("osascript", [], { encoding: "utf-8", timeout: LAUNCH_SCRIPT_TIMEOUT_MS }, (error, stdout, stderr) => {
      if (interrupted) {
        finishInterrupted();
        return;
      }
      finish(() => {
        if (afterSuccess) {
          const signal = afterSuccess;
          setImmediate(() => raiseHeld(signal));
        }
        if (stderr) unlessTerminalGone(() => process.stderr.write(stderr));
        if (!error) {
          resolve(stdout);
          return;
        }
        // `killed`: execFile ended osascript itself, which it does at the bound or past maxBuffer (an interrupt returned above).
        const timedOut = error.killed === true && error.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        reject(timedOut ? Object.assign(error, { code: "ETIMEDOUT" }) : error);
      });
    });
    const stop = (signal: InterruptSignal): void => {
      if (interrupted || afterSuccess) return;
      if (child.exitCode === 0) {
        afterSuccess = signal;
        return;
      }
      interrupted = signal;
      child.once("exit", finishInterrupted);
      child.kill("SIGTERM");
      forceKill = setTimeout(() => child.kill("SIGKILL"), SCRIPT_STOP_GRACE_MS);
    };
    runningScripts.add(stop);
    child.stdin?.on("error", () => { /* osascript exited before it read the script */ });
    child.stdin?.end(script);
  });
}

async function executeScript(script: string, inventory: PaneDescriptor[], targetLabel?: string): Promise<NativeMetadata | undefined> {
  let output = "";
  const label = `Summoning ${targetLabel ?? "workspace"}…`;
  await withLaunchSpinner(label, async () => {
    try {
      output = await runLaunchScript(script);
    } catch (caught) {
      if (caught instanceof LaunchInterrupted) throw caught;
      const code = (caught as NodeJS.ErrnoException).code;
      if (code === "ETIMEDOUT") {
        err("Ghostty did not respond within 30 seconds. Is Ghostty running?");
        throw new Error("Ghostty did not respond within 30 seconds. Is Ghostty running?", { cause: caught });
      }
      // WB L1: Ctrl+C (or a signal to the process group) ended osascript; this is the user's interrupt, not a failure.
      const signal = (caught as { signal?: unknown }).signal;
      if (isInterruptSignal(signal)) throw new LaunchInterrupted(signal, caught);

      const { message, created } = parseRollbackMark(getErrorMessage(caught));
      fail(`failed to execute workspace script: ${message}`);

      // A verified keystroke failure means NO new tab/window was created — the existing
      // front window is intact, so DO NOT run the rollback that would close it.
      if (message.includes("summon-newtab-failed")) {
        err("Ghostty did not open a new tab after multiple attempts.");
        throw new TabOpenError("Ghostty did not open a new tab.", { cause: caught });
      }
      if (message.includes("summon-newwindow-failed")) {
        const m = "Ghostty did not open a new window after multiple attempts.";
        err(m);
        throw new Error(m, { cause: caught });
      }

      // Best-effort rollback of the window or tab this script opened (BE-S26 #322), so the user
      // is not left with a stale empty one. Only a container the script recorded is closed
      // (BE-M2): a launch into the user's own window, or a failure before the open was verified,
      // closes nothing. Skip rollback for accessibility errors — osascript couldn't run at all,
      // so no window was created (BE-M3 #377).
      if (created && !isAccessibilityError(message)) {
        closeCreatedContainer(created);
      }

      if (isAccessibilityError(message)) {
        err("");
        printAccessibilityHint();
      } else {
        err("");
        err("Is Ghostty running? Also check:");
        err(`  - ${ACCESSIBILITY_SETTINGS_PATH}`);
        err("  - System Settings > Privacy & Security > Automation");
        err("");
        err("Tip: Run 'summon doctor' to diagnose issues.");
      }
      throw new Error(`Failed to execute workspace script: ${message}`, { cause: caught });
    }
    // The script ran: a failed write (a hung-up terminal) must not turn a ready workspace into a failure (WB L1); the
    // root shell still reads its setup file.
    unlessTerminalGone(() => process.stderr.write("✓ Workspace ready.\n"));
  });
  // Parsing is deliberately outside launch rollback: an already-ready workspace stays open.
  const native = parseNativeCapture(typeof output === "string" ? output : "", inventory);
  if (!native) warn("workspace launched, but exact native targeting is unavailable. Use summon inspect or explicitly relaunch to capture identity.");
  return native;
}

/** A command the Ghostty backend resolves before launch; `set` stores the resolved command back. */
export interface GhosttyCommandEntry {
  /** Config key (`editor`, `sidebar`, `shell`) or `pane.<leaf>` for a tree pane. */
  key: string;
  /** Tree pane name; absent for a config key. */
  pane?: string;
  command: string;
  set: (resolved: string) => void;
}

/** Traditional plan fields in resolution order, with the config key each one reports under. */
const TRADITIONAL_COMMAND_FIELDS = [
  ["editor", "editor"],
  ["sidebar", "sidebarCommand"],
  ["editor", "secondaryEditor"],
  ["shell", "shellCommand"],
] as const;

/**
 * Every command a Ghostty launch resolves, in resolution order. The backend and the dry-run
 * check both read this list, so the dry run checks exactly what a real launch would.
 */
export function ghosttyCommandEntries(layout: PlannedLayout): GhosttyCommandEntry[] {
  const entries: GhosttyCommandEntry[] = [];
  if (layout.kind === "traditional") {
    const { plan } = layout;
    for (const [key, field] of TRADITIONAL_COMMAND_FIELDS) {
      const command = plan[field];
      if (command) entries.push({ key, command, set: (v) => { plan[field] = v; } });
    }
    return entries;
  }
  for (const leafName of layout.plan.leaves) {
    const pane = findPaneByName(layout.plan.tree, leafName);
    if (pane?.command) entries.push({ key: `pane.${leafName}`, pane: leafName, command: pane.command, set: (v) => { pane.command = v; } });
  }
  return entries;
}

async function resolveCommands(layout: PlannedLayout, ctx: BackendLaunchContext): Promise<void> {
  for (const entry of ghosttyCommandEntries(layout)) {
    entry.set(await ctx.ensureAndResolve(entry.command, entry.key));
  }
}

/**
 * Probe Ghostty for the number of terminals in the front window's selected tab.
 * Returns null when Ghostty is not running, the script errors, or output is non-numeric.
 *
 * PE-L2: This is a separate osascript call made BEFORE the main workspace script.
 * Two round-trips are intentional: this probe runs before the main AppleScript is
 * generated, and its result (pane count) influences the generated script's content
 * (the cleanRestoredPanes prelude). Inlining the count into the main script would
 * require AppleScript to conditionally close panes and then branch — adding significant
 * complexity to script.ts for minimal latency gain (probe takes ~2 s max, main script
 * executes regardless). The two-call design keeps script generation pure and testable.
 */
export function probePaneCount(): number | null {
  try {
    const out = execFileSync(
      "osascript",
      ["-e", 'tell application "Ghostty" to count of terminals of selected tab of front window'],
      { encoding: "utf-8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const n = parseInt(out, 10);
    return Number.isFinite(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

/**
 * Decide whether to auto-clean restored panes from the front window's selected tab.
 * Runs only when clean is enabled (--clean or clean=true), outside a summon workspace,
 * without --new-window, and when the tab has more than one pane. It does not check the
 * tab's title, so every pane but the first is closed.
 * When all trigger conditions are met, sets opts.cleanRestoredPanes=true and prints a notice.
 */
export function decideCleanRestoredPanes(
  opts: Partial<LayoutOptions>,
  cliOverrides: CLIOverrides,
  project: Map<string, string>,
  machineConfig: Map<string, string>,
  dryRun: boolean | undefined,
): void {
  if (process.env[SUMMON_WORKSPACE_ENV]) return;
  if (opts.newWindow) return;

  const cleanRaw = pickConfigValue(cliOverrides.clean, "clean", project, machineConfig);
  // Default to false — clean must be explicitly enabled via --clean or clean=true (BE-H1 #362).
  const cleanEnabled = cleanRaw === "true";
  if (!cleanEnabled) return;

  // In dry-run mode, skip the probe but honor an explicit --clean flag so the
  // generated AppleScript (printed to stdout) includes the close prelude.
  if (dryRun) {
    if (cliOverrides.clean === "true") opts.cleanRestoredPanes = true;
    return;
  }

  const count = probePaneCount();
  if (count === null || count <= 1) return;

  // Clean every pane in the front tab regardless of how it got there.
  // Users who don't want this can pass --no-clean or --new-window.
  const stale = count - 1;
  const noun = stale === 1 ? "pane" : "panes";
  console.log(`Clearing ${stale} stale ${noun} from previous session...`);
  opts.cleanRestoredPanes = true;
}

/**
 * One line per executable a real Ghostty launch would not resolve, without prompting or
 * installing. A missing command with a known install method gets an install offer, not a stop.
 */
function dryRunCommandNotes(layout: PlannedLayout): string[] {
  const notes: string[] = [];
  const checked = new Set<string>();
  for (const { key, pane, command } of ghosttyCommandEntries(layout)) {
    const executable = commandExecutable(command);
    if (!executable || checked.has(executable)) continue;
    checked.add(executable);
    const check = checkCommand(executable);
    if ("resolved" in check) continue;
    const label = pane ? `pane \`${pane}\`` : `\`${key}\``;
    const outcome = check.install ? "a real launch offers to install it" : "a real launch stops here";
    notes.push(`${label}: \`${executable}\` ${COMMAND_FAILURE_REASONS[check.failure]}; ${outcome}.`);
  }
  return notes;
}

/**
 * WB L5: the root pane sources a per-launch setup file (SE-M2), so the AppleScript alone no longer shows the exports, the
 * bootstrap, the trap or the on-stop hook. The dry run shows the file's content, labelled, as AppleScript comments (so the
 * output stays one script), with control characters escaped so each line stays one comment. Nothing is written.
 */
function setupPreview(ctx: BackendLaunchContext, setup: string): string {
  const path = launchArtifactPaths(ctx.projectName, ctx.launchId).setup;
  const label = `-- Root pane setup file: a real launch writes these lines to ${path} (mode 600), the root pane sources it and its first line removes it; a dry run writes nothing.`;
  return [label, ...setup.trimEnd().split("\n").map((line) => `--   ${line}`)].map(escapeControlChars).join("\n");
}

/**
 * Ghostty adapter over the existing AppleScript launch path. Behavior is unchanged from the
 * pre-backend launcher: guards, command resolution, script generation and execution run in
 * the same order with the same messages (plan §3 seam, D8).
 */
export const GhosttyBackend: TerminalBackend = {
  id: "ghostty",
  splitsCallerWindow: true,
  opensSessionTabs: true,

  applyLaunchOptions({ opts, overrides, projectConfig, machineConfig, dryRun }: LaunchOptionsInput) {
    decideCleanRestoredPanes(opts, overrides, projectConfig, machineConfig, dryRun);
  },

  async launch(layout, ctx) {
    ensureGhostty();
    ensureAccessibility();
    await resolveCommands(layout, ctx);

    const { script, setup } = prepareLaunch(layout, ctx, ctx.resolveStarship());
    const inventory = layout.kind === "tree" ? treeInventory(layout.plan) : traditionalInventory(layout.plan);
    // SE-M2: the root pane sources this file (the script types only its path); the file removes itself when read.
    writeRootSetup(ctx.projectName, ctx.launchId, setup);
    const interrupts = holdInterrupts();
    try {
      return asResult(await executeScript(script, inventory, ctx.projectName));
    } catch (error) {
      // A failed or interrupted script: the root pane never sources the file (WB L1 for the interrupt).
      removeRootSetup(ctx.projectName, ctx.launchId);
      if (error instanceof LaunchInterrupted) interrupts.raise(error.signal);
      throw error;
    } finally {
      interrupts.settle();
    }
  },

  /** The AppleScript a real launch would run, the root pane's setup file it would write, and one note per command it would not resolve. */
  dryRun(layout: PlannedLayout, ctx: BackendLaunchContext, starshipConfigPath: string | null) {
    const { script, setup } = prepareLaunch(layout, ctx, starshipConfigPath);
    return { body: `${script}\n${setupPreview(ctx, setup)}`, notes: dryRunCommandNotes(layout) };
  },
};
