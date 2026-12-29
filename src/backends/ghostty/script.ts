import { basename, resolve } from "node:path";
import type { LaunchTab, LayoutPlan } from "../../layout.js";
import type { TreeLayoutPlan, LayoutNode } from "../../tree.js";
import { firstLeaf, walkLeaves } from "../../tree.js";
import { GHOSTTY_APP_NAME } from "../../utils.js";
import { escapeAppleScript, shellQuote } from "../../shell-escape.js";
import { TAB_CHANGED, traditionalInventory, treeInventory } from "./pane-inventory.js";
import { formatTitle } from "../../layout.js";
import type { PaneDescriptor } from "./pane-inventory.js";
import { buildEnvVarsList, exportLine, isFishShell, resolveLoginShell, rootSetupLine, typedPath } from "../../launch-identity.js";

// --- AppleScript timing constants (empirically tuned for Ghostty responsiveness) ---

/** Delay before querying window size for resize (allows split to render). */
const RESIZE_QUERY_DELAY = 0.3;

/** Delay after resize action (allows Ghostty to process). */
const RESIZE_SETTLE_DELAY = 0.2;

/** Delay after creating a new window. */
const NEW_WINDOW_DELAY = 0.5;

/** Max Cmd+T / Cmd+N attempts before giving up. */
const KEYSTROKE_ATTEMPTS = 2;
/** Pause after `set frontmost to true`, before sending the keystroke. */
const KEYSTROKE_SETTLE_DELAY = 0.15;
/** Poll iterations waiting for the tab/window count to increase (per attempt). */
const TAB_POLL_ATTEMPTS = 12;
/** Delay between count polls. */
const TAB_POLL_INTERVAL = 0.05;

/** Editor size at which auto-resize is a no-op (50% = equal split already). */
const AUTO_RESIZE_THRESHOLD = 50;

// --- Shared helpers ---

/** Closures for building AppleScript lines. */
interface ScriptBuilder {
  add: (indent: number, line: string) => void;
  blank: () => void;
  sendCommand: (pane: string, cmd: string) => void;
  setInitialInput: (cmd: string) => void;
  clearInitialInput: () => void;
  setCwd: (cwd: string) => void;
}

/** Build the common closures used by both generators. */
function buildScriptBuilder(
  lines: string[],
): ScriptBuilder {
  const add = (indent: number, line: string) => {
    lines.push("    ".repeat(indent) + line);
  };
  const blank = () => lines.push("");

  const sendCommand = (pane: string, cmd: string) => {
    add(1, `input text "${escapeAppleScript(cmd)}" to ${pane}`);
    add(1, `send key "enter" to ${pane}`);
  };

  // initial input writes bytes to the PTY before the shell reads — the shell
  // starts normally (interactive login, all rc files sourced) and receives
  // the raw command as if the user typed it. Shell-agnostic: works for bash,
  // zsh, fish, ksh without any wrapper or flag differences.
  const setInitialInput = (cmd: string) => {
    add(1, `set initial input of cfg to "${escapeAppleScript(cmd)}\\n"`);
  };

  const clearInitialInput = () => {
    add(1, `set initial input of cfg to ""`);
  };

  const setCwd = (cwd: string) => {
    add(1, `set initial working directory of cfg to "${escapeAppleScript(cwd)}"`);
  };

  return { add, blank, sendCommand, setInitialInput, clearInitialInput, setCwd };
}


/** Emit surface configuration block: working directory, font size, env vars. */
function emitSurfaceConfig(
  { add, blank }: ScriptBuilder,
  targetDir: string,
  fontSize: number | null,
  allEnvVars: string[],
): void {
  add(0, `tell application "${GHOSTTY_APP_NAME}"`);
  add(1, "activate");
  blank();

  // Surface configuration with working directory
  add(1, "set cfg to new surface configuration");
  add(1, `set initial working directory of cfg to "${escapeAppleScript(targetDir)}"`);
  if (fontSize !== null) {
    add(1, `set font size of cfg to ${fontSize}`);
  }
  const escaped = allEnvVars.map(e => `"${escapeAppleScript(e)}"`).join(", ");
  add(1, `set environment variables of cfg to {${escaped}}`);
  blank();
}

/**
 * Set up the root pane, an existing shell that the surface configuration does not reach. A tracked launch types
 * one fixed line that sources its per-launch setup script (exports, bootstrap, cleanup trap), written by the
 * backend (SE-M2: no value is typed, so none lands in shell history). An untracked script has no launch
 * directory and types its exports. escapeAppleScript is applied by sendCommand at the AppleScript boundary.
 */
function emitRootPaneSetup(
  { sendCommand }: ScriptBuilder,
  rootPaneVar: string,
  allEnvVars: string[],
  identity: { projectName: string; launchId: string } | undefined,
  fish: boolean,
): void {
  if (identity) {
    sendCommand(rootPaneVar, rootSetupLine(identity.projectName, identity.launchId, fish));
    return;
  }
  for (const envVar of allEnvVars) sendCommand(rootPaneVar, exportLine(envVar, fish));
}

/** Emit cd + optional command to root pane via input text. */
function emitRootPaneCommand(
  { sendCommand }: ScriptBuilder,
  rootPaneVar: string,
  targetDir: string,
  command: string | null | undefined,
  fish: boolean,
): void {
  sendCommand(rootPaneVar, `cd ${shellQuote(typedPath(targetDir), fish)}`);
  // Clear the typed setup lines (the setup-file source line or the exports, then cd) so the pane starts clean
  sendCommand(rootPaneVar, "clear");
  if (command) {
    sendCommand(rootPaneVar, command);
  }
}

/** Emit pane and tab titles block. */
function emitTitles(
  { add, blank }: ScriptBuilder,
  rootPaneVar: string,
  targetDir: string,
  titles: Array<[string, string]>,
  projectName?: string,
): void {
  add(1, "-- Set pane and tab titles");
  const tabTitle = projectName ? `[${projectName}]` : basename(targetDir);
  add(1, `perform action "set_tab_title:${escapeAppleScript(tabTitle)}" on ${rootPaneVar}`);
  for (const [pane, title] of titles) {
    add(1, `perform action "set_surface_title:${escapeAppleScript(title)}" on ${pane}`);
  }
  blank();
}

/** Emit auto-resize block: query window size via System Events and resize split. */
function emitAutoResize(
  { add, blank }: ScriptBuilder,
  paneVar: string,
  editorSize: number,
): void {
  const fraction = (editorSize - AUTO_RESIZE_THRESHOLD) / 100;
  blank();
  add(1, "-- Resize editor/sidebar split");
  add(1, `delay ${RESIZE_QUERY_DELAY}`);
  add(1, 'tell application "System Events"');
  add(2, `tell process "${GHOSTTY_APP_NAME}"`);
  add(3, "set windowSize to size of front window");
  add(3, "set windowWidth to item 1 of windowSize");
  add(2, "end tell");
  add(1, "end tell");
  add(1, `set resizeAmount to round (windowWidth * ${fraction})`);
  add(1, `set resizeAction to "resize_split:right," & (resizeAmount as text)`);
  add(1, `perform action resizeAction on ${paneVar}`);
  add(1, `delay ${RESIZE_SETTLE_DELAY}`);
}

/** Emit window state actions (fullscreen, maximize, float). */
function emitWindowState(
  { add, blank }: ScriptBuilder,
  rootPaneVar: string,
  flags: { fullscreen: boolean; maximize: boolean; float: boolean },
): void {
  if (flags.fullscreen) {
    blank();
    add(1, "-- Fullscreen mode");
    add(1, `perform action "toggle_fullscreen" on ${rootPaneVar}`);
  } else if (flags.maximize) {
    blank();
    add(1, "-- Maximize window");
    add(1, `perform action "toggle_maximize" on ${rootPaneVar}`);
  }
  if (flags.float) {
    blank();
    add(1, "-- Float on top");
    add(1, `perform action "toggle_window_float_on_top" on ${rootPaneVar}`);
  }
}

// --- Internal helpers for script generation ---

function paneVar(name: string, inventory: PaneDescriptor[]): string {
  return inventory.find(p => p.name === name)!.variable;
}

function emitNativeCapture(sb: ScriptBuilder, inventory: PaneDescriptor[]): void {
  sb.add(1, "try");
  sb.add(2, 'set summonCapture to "SUMMON_NATIVE_V1"');
  for (const pane of inventory) sb.add(2, `set summonCapture to summonCapture & linefeed & (id of ${pane.variable} as text)`);
  sb.add(2, "return summonCapture");
  sb.add(1, "on error");
  sb.add(2, 'return "SUMMON_NATIVE_UNAVAILABLE"');
  sb.add(1, "end try");
}

/**
 * Build in the tab that was read before the launch, whichever tab is selected now. The tab is known by its terminal
 * UUIDs. With `clean` only the counted panes are closed, and a tab whose panes are no longer exactly those (closed, split
 * by the user, or already used by another launch) stops the script here. Without it only the first pane must still be
 * there. The panes of all tabs are one question, so a window that comes forward meanwhile cannot disturb the search.
 * The early focus brings the tab forward, so the resize below measures its window.
 */
function emitLaunchTab({ add }: ScriptBuilder, rootPaneVar: string, { panes: read, clean }: LaunchTab): void {
  const panes = (clean ? read : read.slice(0, 1)).map((id) => `"${escapeAppleScript(id)}"`);
  add(1, `-- Use the tab that was read before the launch and close ${clean ? "only its counted panes" : "nothing"}`);
  add(1, `set summonPanes to {${panes.join(", ")}}`);
  add(1, "set summonTabFound to false");
  add(1, "set summonTabs to id of every terminal of every tab of every window");
  add(1, "repeat with summonWindow in summonTabs");
  add(2, "repeat with summonTab in summonWindow");
  add(3, "set liveIds to contents of summonTab");
  add(3, `if liveIds ${clean ? "is equal to" : "contains"} summonPanes then set summonTabFound to true`);
  add(2, "end repeat");
  add(1, "end repeat");
  add(1, `if not summonTabFound then error "${TAB_CHANGED}"`);
  for (const pane of panes.slice(1).reverse()) add(1, `close terminal id ${pane}`);
  if (panes.length > 1) add(1, "delay 0.1");
  add(1, `set ${rootPaneVar} to terminal id ${panes[0]!}`);
  add(1, `focus ${rootPaneVar}`);
}

/**
 * The dry run of --clean, which counts no panes: close all panes in the selected tab except the first. A real launch
 * uses emitLaunchTab. A new window has no panes to close (BE-L2 #496).
 */
function emitClosePrelude(sb: ScriptBuilder, cleanRestoredPanes: boolean, newWindow?: boolean): void {
  if (!cleanRestoredPanes || newWindow) return;
  const { add, blank } = sb;
  add(1, "-- Clear restored panes from previous Ghostty session");
  add(1, "set targetTab to selected tab of front window");
  add(1, "repeat while (count of terminals of targetTab) > 1");
  add(2, "close last terminal of targetTab");
  add(1, "end repeat");
  add(1, "delay 0.1");
  blank();
}

/**
 * Emit a verified keystroke pattern: read the ids that are there (`summonIdsBefore`) and their count, send Cmd+key
 * with retries, poll for the count to increase, raise an error sentinel if all attempts fail.
 * When the id query throws (future Ghostty incompatibility), degrades to a
 * single keystroke + fixed delay rather than aborting.
 * `inWindowVar` is the window that must take the key: the settle delay is long enough for another one to come forward.
 */
function emitVerifiedKeystroke(
  sb: ScriptBuilder,
  key: "n" | "t",
  beforeVar: string,
  openedVar: string,
  elements: "windows" | "tabs of summonWin",
  errorSentinel: string,
  inWindowVar?: string,
): void {
  const { add } = sb;
  add(1, `set ${beforeVar} to -1`);
  add(1, "try");
  add(2, `set summonIdsBefore to ${everyId(elements)}`);
  add(2, `set ${beforeVar} to count of summonIdsBefore`);
  add(1, "end try");
  add(1, `set ${openedVar} to false`);
  add(1, `repeat ${KEYSTROKE_ATTEMPTS} times`);
  add(2, 'tell application "System Events"');
  add(3, `tell process "${GHOSTTY_APP_NAME}" to set frontmost to true`);
  add(2, "end tell");
  add(2, `delay ${KEYSTROKE_SETTLE_DELAY}`);
  if (inWindowVar) add(2, `activate window ${inWindowVar}`);
  add(2, 'tell application "System Events"');
  add(3, `tell process "${GHOSTTY_APP_NAME}"`);
  add(4, `keystroke "${key}" using command down`); // lint-allow-escape: key is typed "n"|"t" (TypeScript literal union) — compile-time constant, no user input
  add(3, "end tell");
  add(2, "end tell");
  add(2, `if ${beforeVar} is equal to -1 then`);
  add(3, `delay ${NEW_WINDOW_DELAY}`);
  add(3, `set ${openedVar} to true`);
  add(3, "exit repeat");
  add(2, "end if");
  add(2, `repeat ${TAB_POLL_ATTEMPTS} times`);
  add(3, `delay ${TAB_POLL_INTERVAL}`);
  add(3, `if (count of ${elements}) > ${beforeVar} then`);
  add(4, `set ${openedVar} to true`);
  add(4, "exit repeat");
  add(3, "end if");
  add(2, "end repeat");
  add(2, `if ${openedVar} then exit repeat`);
  add(1, "end repeat");
  add(1, `if not ${openedVar} then`);
  add(2, `error "${errorSentinel}"`);
  add(1, "end if");
}

const everyId = (elements: "windows" | "tabs of summonWin"): string =>
  elements === "windows" ? "id of every window" : "id of every tab of summonWin";

/**
 * Review Z1: what is in front after the keystroke can be the user's own window or tab, when it came forward in the
 * meantime. If its id was there before the keystroke, take the element whose id was not. When there is none, the new
 * one is closed again: stop with the sentinel, before anything is built in the user's (review Y1).
 */
function emitTakeOpened(
  { add }: ScriptBuilder,
  targetVar: string,
  beforeVar: string,
  elements: "windows" | "tabs of summonWin",
  errorSentinel: string,
): void {
  const byId = elements === "windows" ? "window id (summonId as text)" : "tab id (summonId as text) of summonWin";
  add(1, `if ${beforeVar} is not -1 and summonIdsBefore contains (id of ${targetVar} as text) then`);
  add(2, `set summonIdsNow to ${everyId(elements)}`); // on its own line: the inline form fails with -1700
  add(2, "repeat with summonId in summonIdsNow");
  add(3, `if summonIdsBefore does not contain (summonId as text) then set ${targetVar} to ${byId}`);
  add(2, "end repeat");
  add(2, `if summonIdsBefore contains (id of ${targetVar} as text) then error "${errorSentinel}"`);
  add(1, "end if");
}

/**
 * BE-M2: after the script has opened a window or tab, record that container's id and open an
 * outer `try`; emitRollbackHandler ends it and re-raises any later error with
 * ` [summon-rollback <kind>:<id>]` appended, so the backend's rollback closes only what this
 * script created (src/backends/ghostty/backend.ts parses the mark). The id is recorded only when the open
 * was verified by the count check (`before` is not -1) and the id was not there before the keystroke, never for a
 * guessed front window.
 * Default mode reuses the user's window and emits neither part, so its script is unchanged.
 */
function emitRollbackMark(sb: ScriptBuilder, kind: "window" | "tab", beforeVar: string, containerVar: string): void {
  sb.add(1, 'set summonRollback to ""');
  sb.add(1, "try");
  sb.add(2, `if ${beforeVar} is not -1 and summonIdsBefore does not contain (id of ${containerVar} as text) then set summonRollback to "${kind}:" & (id of ${containerVar} as text)`);
  sb.add(1, "end try");
  sb.add(1, "try");
}

function emitRollbackHandler(sb: ScriptBuilder): void {
  sb.add(1, "on error summonErr number summonErrNum");
  sb.add(2, 'error summonErr & " [summon-rollback " & summonRollback & "]" number summonErrNum');
  sb.add(1, "end try");
}

/**
 * Emit AppleScript to create or reference the front window.
 * Uses System Events keystroke (Cmd+N) for new windows in all modes.
 */
function emitNewWindow(
  sb: ScriptBuilder,
  newWindow: boolean,
): void {
  if (newWindow) {
    emitVerifiedKeystroke(
      sb, "n",
      "summonWindowsBefore", "summonWindowOpened",
      "windows", "summon-newwindow-failed",
    );
  }
  sb.add(1, "set win to front window");
  if (newWindow) {
    emitTakeOpened(sb, "win", "summonWindowsBefore", "windows", "summon-newwindow-failed");
    emitRollbackMark(sb, "window", "summonWindowsBefore", "win");
  }
}

/**
 * Emit AppleScript to open a new tab in the front Ghostty window via System Events Cmd+T.
 *
 * Why not `make new tab`: Ghostty's dictionary verb creates the tab but its return value
 * triggers a Cocoa Scripting coercion error (-2710) that aborts the enclosing AppleScript
 * block. Cmd+T via System Events is the same pattern summon uses for `--new-window`
 * (Cmd+N) and avoids the bug. The new tab becomes selected automatically.
 */
function emitNewTab(sb: ScriptBuilder): void {
  const { add } = sb;
  add(1, "-- Open a new tab (anchored to the front window + verified)");
  add(1, "set summonWin to front window");
  emitVerifiedKeystroke(
    sb, "t",
    "summonTabsBefore", "summonTabOpened",
    "tabs of summonWin", "summon-newtab-failed", "summonWin",
  );
  add(1, "set summonTab to selected tab of summonWin");
  emitTakeOpened(sb, "summonTab", "summonTabsBefore", "tabs of summonWin", "summon-newtab-failed");
  emitRollbackMark(sb, "tab", "summonTabsBefore", "summonTab");
}

/** Emit where the workspace goes and its root pane: the tab read before the launch, a new tab, a new window or the front window's selected tab. */
function emitRootPane(sb: ScriptBuilder, rootPaneVar: string, plan: Pick<LayoutPlan, "newTab" | "newWindow" | "cleanRestoredPanes" | "launchTab">): void {
  if (plan.launchTab && !plan.newTab && !plan.newWindow) {
    emitLaunchTab(sb, rootPaneVar, plan.launchTab);
    return;
  }
  emitClosePrelude(sb, plan.cleanRestoredPanes, plan.newWindow);
  if (plan.newTab) {
    emitNewTab(sb);
    sb.add(1, `set ${rootPaneVar} to terminal 1 of summonTab`);
  } else {
    emitNewWindow(sb, plan.newWindow);
    sb.add(1, `set ${rootPaneVar} to terminal 1 of selected tab of win`);
  }
}

/** Emit right column pane splits (first right pane + additional editors + optional shell). */
function emitRightColumnSplits(
  sb: ScriptBuilder,
  titles: Array<[string, string]>,
  plan: LayoutPlan,
  interactiveShellPanes: string[],
): void {
  const { add, blank, setInitialInput, clearInitialInput } = sb;
  const secondaryCmd = plan.secondaryEditor ?? plan.editor;
  const needsRightColumn = plan.rightColumnEditorCount > 0 || plan.hasShell;

  if (!needsRightColumn) return;

  blank();
  // First right column pane: editor or shell
  if (plan.rightColumnEditorCount > 0) {
    if (secondaryCmd) {
      setInitialInput(secondaryCmd);
    } else {
      clearInitialInput();
    }
    add(1, "set paneRightCol to split paneRoot direction right with configuration cfg");
    titles.push(["paneRightCol", formatTitle("editor", secondaryCmd || null)]);
  } else {
    // Right column exists only for shell
    if (plan.shellCommand) {
      setInitialInput(plan.shellCommand);
    } else {
      clearInitialInput();
      interactiveShellPanes.push("paneRightCol");
    }
    add(1, "set paneRightCol to split paneRoot direction right with configuration cfg");
    titles.push(["paneRightCol", formatTitle("shell", plan.shellCommand)]);
  }

  // Additional right column panes (editors + shell at bottom)
  if (plan.rightColumnEditorCount > 0) {
    let lastRightPane = "paneRightCol";
    let nextRight = 2;

    if (plan.rightColumnEditorCount > 1 && secondaryCmd) {
      setInitialInput(secondaryCmd);
    }
    for (let i = 2; i <= plan.rightColumnEditorCount; i++) {
      const name = `paneRight${nextRight}`;
      blank();
      add(1, `set ${name} to split ${lastRightPane} direction down with configuration cfg`);
      titles.push([name, formatTitle("editor", secondaryCmd || null)]);
      lastRightPane = name;
      nextRight++;
    }

    if (plan.hasShell) {
      const name = `paneRight${nextRight}`;
      blank();
      if (plan.shellCommand) {
        setInitialInput(plan.shellCommand);
      } else {
        clearInitialInput();
        interactiveShellPanes.push(name);
      }
      add(1, `set ${name} to split ${lastRightPane} direction down with configuration cfg`);
      titles.push([name, formatTitle("shell", plan.shellCommand)]);
    }
  }
}

/** Emit left column editor pane splits. */
function emitEditorColumnSplits(
  sb: ScriptBuilder,
  titles: Array<[string, string]>,
  plan: LayoutPlan,
): void {
  const { add, blank, setInitialInput } = sb;
  const editorCmd = plan.editor;
  let lastLeftPane = "paneRoot";
  if (plan.leftColumnCount > 1 && editorCmd) {
    setInitialInput(editorCmd);
  }
  for (let i = 2; i <= plan.leftColumnCount; i++) {
    const name = `paneLeft${i}`;
    blank();
    add(1, `set ${name} to split ${lastLeftPane} direction down with configuration cfg`);
    titles.push([name, formatTitle("editor", editorCmd || null)]);
    lastLeftPane = name;
  }
}

/**
 * Recursively traverse the layout tree and emit split AppleScript.
 * Handles auto-resize on the first right split at root level.
 */
function emitTreeTraversal(
  sb: ScriptBuilder,
  tree: LayoutNode,
  rootPaneVar: string,
  plan: TreeLayoutPlan,
  targetDir: string,
  inventory: PaneDescriptor[],
): void {
  let firstRightSplitDone = false;

  function traverse(node: LayoutNode, currentPaneVar: string): void {
    if (node.type === "pane") return;

    const secondLeaf = firstLeaf(node.second);
    const secondLeafVar = paneVar(secondLeaf.name, inventory);

    if (secondLeaf.command) {
      sb.setInitialInput(secondLeaf.command);
    } else {
      sb.clearInitialInput();
    }

    // Update working directory for this pane (custom cwd or default)
    const paneDir = secondLeaf.cwd ? resolve(targetDir, secondLeaf.cwd) : targetDir;
    sb.setCwd(paneDir);

    sb.add(1, `set ${secondLeafVar} to split ${currentPaneVar} direction ${node.direction} with configuration cfg`);

    if (node.direction === "right" && !firstRightSplitDone && plan.autoResize && plan.editorSize > AUTO_RESIZE_THRESHOLD) {
      firstRightSplitDone = true;
      emitAutoResize(sb, currentPaneVar, plan.editorSize);
    }

    traverse(node.first, currentPaneVar);
    traverse(node.second, secondLeafVar);
  }

  traverse(tree, rootPaneVar);
}

/** Collect all leaf panes with their commands in depth-first order. */
function collectLeavesWithCommands(node: LayoutNode): Array<[string, string]> {
  return walkLeaves(node, (p) => [p.name, p.command]);
}

// --- Public API ---

/** Exact UUID focus script; no title-based or activate-only fallback. */
export { generateNativeFocusScript as generateFocusScript } from "./native.js";

/**
 * Generate AppleScript for a traditional (LayoutPlan) workspace.
 *
 * This is a pure stateless function — no memoization cache (AR-M2 #544).
 * The cache was removed because it never hit in production (one script per process)
 * and created divergence with generateTreeAppleScript which had no cache.
 */
/** A tracked workspace has both a project name and a launch id; neither alone is valid. */
function launchIdentity(projectName: string | undefined, launchId: string | undefined): { projectName: string; launchId: string } | undefined {
  if (!projectName) return undefined;
  if (!launchId) throw new Error("launchId is required when projectName is set");
  return { projectName, launchId };
}

/**
 * `loginShell` (default: resolveLoginShell, the rule the Rex path uses) picks the fish or the POSIX form of the typed
 * lines (BE-M3). The launcher passes the same value to ghosttyRootSetup, which writes the setup script (with on-stop).
 */
export function generateAppleScript(plan: LayoutPlan, targetDir: string, starshipConfigPath?: string | null, envVars?: Record<string, string>, projectName?: string, launchId?: string, loginShell?: string): string {
  const lines: string[] = [];
  const identity = launchIdentity(projectName, launchId);
  const fish = isFishShell(loginShell ?? resolveLoginShell());
  const titles: Array<[string, string]> = [];
  const interactiveShellPanes: string[] = [];
  const sb = buildScriptBuilder(lines);

  const allEnvVars = buildEnvVarsList(starshipConfigPath, envVars, projectName);

  emitSurfaceConfig(sb, targetDir, plan.fontSize, allEnvVars);
  emitRootPane(sb, "paneRoot", plan);
  sb.blank();

  titles.push(["paneRoot", formatTitle("editor", plan.editor || null)]);

  // Sidebar split
  if (plan.sidebarCommand) {
    sb.setInitialInput(plan.sidebarCommand);
  }
  sb.add(1, "set paneSidebar to split paneRoot direction right with configuration cfg");
  titles.push(["paneSidebar", formatTitle("sidebar", plan.sidebarCommand || null)]);

  if (plan.autoResize && plan.editorSize > AUTO_RESIZE_THRESHOLD) {
    emitAutoResize(sb, "paneRoot", plan.editorSize);
  }

  // Column splits
  emitRightColumnSplits(sb, titles, plan, interactiveShellPanes);
  emitEditorColumnSplits(sb, titles, plan);

  sb.blank();

  // Root pane: a tracked launch sources its setup file (exports, bootstrap, cleanup trap); an untracked script types its exports
  emitRootPaneSetup(sb, "paneRoot", allEnvVars, identity, fish);

  for (const pane of interactiveShellPanes) {
    sb.sendCommand(pane, "clear");
  }

  emitRootPaneCommand(sb, "paneRoot", targetDir, plan.editor, fish);
  sb.blank();

  emitTitles(sb, "paneRoot", targetDir, titles, projectName);
  sb.add(1, "focus paneRoot");
  emitWindowState(sb, "paneRoot", plan);
  emitNativeCapture(sb, traditionalInventory(plan));
  if (plan.newTab || plan.newWindow) emitRollbackHandler(sb);

  sb.add(0, "end tell");
  return lines.join("\n");
}

export function generateTreeAppleScript(
  plan: TreeLayoutPlan,
  targetDir: string,
  starshipConfigPath?: string | null,
  envVars?: Record<string, string>,
  projectName?: string,
  launchId?: string,
  loginShell?: string,
): string {
  const lines: string[] = [];
  const titles: Array<[string, string]> = [];
  const sb = buildScriptBuilder(lines);
  const identity = launchIdentity(projectName, launchId);
  const fish = isFishShell(loginShell ?? resolveLoginShell());

  const allEnvVars = buildEnvVarsList(starshipConfigPath, envVars, projectName);
  const inventory = treeInventory(plan);
  const rootLeaf = firstLeaf(plan.tree);
  const rootPaneVar = paneVar(rootLeaf.name, inventory);

  emitSurfaceConfig(sb, targetDir, plan.fontSize, allEnvVars);
  emitRootPane(sb, rootPaneVar, plan);
  sb.blank();

  emitTreeTraversal(sb, plan.tree, rootPaneVar, plan, targetDir, inventory);
  sb.blank();

  const rootCwd = rootLeaf.cwd ? resolve(targetDir, rootLeaf.cwd) : targetDir;
  emitRootPaneSetup(sb, rootPaneVar, allEnvVars, identity, fish);

  emitRootPaneCommand(sb, rootPaneVar, rootCwd, rootLeaf.command, fish);
  sb.blank();

  for (const [leafName, cmd] of collectLeavesWithCommands(plan.tree)) {
    titles.push([paneVar(leafName, inventory), formatTitle(leafName, cmd)]);
  }
  emitTitles(sb, rootPaneVar, targetDir, titles, projectName);

  sb.add(1, `focus ${rootPaneVar}`);
  emitWindowState(sb, rootPaneVar, plan);
  emitNativeCapture(sb, inventory);
  if (plan.newTab || plan.newWindow) emitRollbackHandler(sb);

  sb.add(0, "end tell");
  return lines.join("\n");
}
