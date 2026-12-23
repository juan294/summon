import { resolve } from "node:path";
import type { LayoutPlan } from "../../layout.js";
import type { LayoutNode, PlannedLayout } from "../../tree.js";
import { formatTitle } from "../../layout.js";
import { shellQuote } from "../../shell-escape.js";
import { REX_LABEL_MAX } from "./types.js";
import { isBackgroundCommand } from "../../background-command.js";
import { bootstrapLine, buildEnvVarsList, cleanupTrapLine, exportLine, isFishShell, launchArtifactPaths, paneFileLine, claimSetupLine, resolveLoginShell } from "../../launch-identity.js";

/**
 * Pure builder of the `session.create` request for a Summon layout (plan D4, P1, P3, P4, P13).
 *
 * Node mapping: a Summon `right` split is a Rex `horizontal` split and `down` is `vertical`;
 * `ratio` is the **before** fraction (`rex api describe session.new_split`). `paneOrder` is the
 * depth-first "before then after" leaf order, which is the order `session.create` returns
 * `block_ids` in; it differs from Summon's display order (`panes`) and from Ghostty's creation
 * order (`traditionalInventory`) by design. Every pane is an interactive login shell started in
 * command mode under `/usr/bin/env` so the workspace variables exist at shell startup, and the
 * generated startup scripts reach it through argv. Only their invocations cross the terminal input queue.
 */

export const TERMINAL_FLAVOR = "com.superlogical.terminal.shell";

export interface RexBlockOptions {
  shell: "none";
  command: string[];
  cwd: string;
  initial_input: string;
}

export interface RexBlockNode {
  block: { flavor: typeof TERMINAL_FLAVOR; label: string; options: RexBlockOptions };
}

export interface RexSplitNode {
  split: { direction: "horizontal" | "vertical"; ratio: number; before: RexLayoutNode; after: RexLayoutNode };
}

export type RexLayoutNode = RexBlockNode | RexSplitNode;

export interface SessionCreateRequest {
  label: string;
  initial_windows: [{ window_label: string; layout: RexLayoutNode }];
}

export interface SessionCreateInput {
  layout: PlannedLayout;
  targetDir: string;
  project: string;
  launchId: string;
  /** User env vars, already denylisted and validated by the launcher. */
  envVars?: Record<string, string> | undefined;
  starshipConfigPath?: string | null | undefined;
  /** Trusted on-stop fragment from validated config. */
  onStop?: string | undefined;
  /** Layout label recorded by the trap's snapshot (`unknown` when absent). */
  layoutLabel?: string | undefined;
  /** Login shell for every pane; defaults to `resolveLoginShell()`. */
  loginShell?: string;
  /** `pane.<name>.background` flags: `true` minimizes the pane after the create, `false` keeps it in the layout. */
  background?: ReadonlyMap<string, boolean> | undefined;
}

export interface SessionCreateBuild {
  request: SessionCreateRequest;
  /** Leaf names in the order `block_ids` will arrive (depth-first, before then after). */
  paneOrder: string[];
  /** Block label per pane name (the manifest's `blockLabels`, plan P13). */
  labels: Record<string, string>;
  /**
   * Panes to float and minimize after the create, in `paneOrder` order. They are still in `request` (the create is one
   * atomic call that starts each program once); the launch moves them out of the tiled layout afterwards.
   */
  minimize: string[];
  /** Panes whose `background=true` was refused: the first pane (it holds the cleanup trap and keeps the window visible) and a pane without a command. */
  ignoredBackground: string[];
  /** The panes of `minimize` that no `pane.<name>.background` key asked for: their command is in the background-command table. */
  autodetected: string[];
}

// --- Layout model shared by both plan kinds ---

interface Leaf {
  type: "leaf";
  name: string;
  /** Pane title role (traditional) or the leaf name (tree). */
  role: string;
  command: string;
  cwd: string;
}

interface Split {
  type: "split";
  direction: "right" | "down";
  first: Node;
  second: Node;
}

type Node = Leaf | Split;

function leaf(name: string, role: string, command: string | null | undefined, cwd: string): Leaf {
  return { type: "leaf", name, role, command: command ?? "", cwd };
}

function right(first: Node, second: Node): Split {
  return { type: "split", direction: "right", first, second };
}

function down(first: Node, second: Node): Split {
  return { type: "split", direction: "down", first, second };
}

/** A downward chain `a / (b / (c ...))`, the shape repeated `split <last> direction down` builds. */
function column(leaves: Leaf[]): Node {
  const [head, ...rest] = leaves;
  if (!head) throw new Error("A column needs at least one pane");
  return rest.length === 0 ? head : down(head, column(rest));
}

/**
 * The traditional plan as the split tree Ghostty's script builds (`src/backends/ghostty/script.ts`): the
 * sidebar is split right from the root first, the right column is split right from the root
 * afterwards (so it sits between editor and sidebar), and the extra editors and the shell
 * chain downwards. The sidebar pane is created even without a command, exactly like Ghostty.
 */
function traditionalTree(plan: LayoutPlan, targetDir: string): Node {
  const secondaryCmd = plan.secondaryEditor ?? plan.editor;
  const left = [leaf("editor", "editor", plan.editor, targetDir)];
  for (let i = 2; i <= plan.leftColumnCount; i++) left.push(leaf(`editor-${i}`, "editor", plan.editor, targetDir));
  const rightColumn: Leaf[] = [];
  for (let i = 1; i <= plan.rightColumnEditorCount; i++) rightColumn.push(leaf(`right-${i}`, "editor", secondaryCmd, targetDir));
  if (plan.hasShell) rightColumn.push(leaf("shell", "shell", plan.shellCommand, targetDir));
  const sidebar = leaf("sidebar", "sidebar", plan.sidebarCommand, targetDir);
  const editorArea = rightColumn.length === 0 ? column(left) : right(column(left), column(rightColumn));
  return right(editorArea, sidebar);
}

function treeTree(node: LayoutNode, targetDir: string): Node {
  if (node.type === "pane") return leaf(node.name, node.name, node.command, node.cwd ? resolve(targetDir, node.cwd) : targetDir);
  return { type: "split", direction: node.direction, first: treeTree(node.first, targetDir), second: treeTree(node.second, targetDir) };
}

// --- Block construction ---

/**
 * The pane title as a block label. Rex refuses a whole `session.create` when one label is longer than its limit
 * (characters, not bytes). Only the label is cut: the pane runs its whole command.
 */
function blockLabel(title: string): string {
  const characters = [...title];
  return characters.length <= REX_LABEL_MAX ? title : `${characters.slice(0, REX_LABEL_MAX - 1).join("")}…`;
}

/** A pane as its startup lines need it: name, working directory and command (empty for a bare shell). */
export interface StartupPane {
  name: string;
  cwd: string;
  command: string;
}

/** A line of external commands gets a second try: dash sometimes cannot start one ("Cannot set tty process group"), and a pane without its receipt counts as not started. */
function triedTwice(line: string, fish: boolean): string {
  const group = (list: string): string => fish ? `begin; ${list}; end` : `{ ${list}; }`;
  return group(`${group(line)} || ${group(line)}`);
}

/**
 * The lines a pane runs once its login shell is up, after the transport variable is gone: the root pane writes the
 * markers, its receipt and the cleanup trap; every other pane its receipt. Then the pane changes to its directory,
 * clears the screen and runs its command. A launch evals them from an environment value (`blockOptions`); a relaunch
 * of a restored session (D6) sources them from a setup file (`paneSetupScript`).
 */
export function paneStartupLines(input: SessionCreateInput, pane: StartupPane, isRoot: boolean, fish: boolean): string[] {
  const receipt = paneFileLine(input.project, input.launchId, pane.name, fish);
  const lines: string[] = [];
  if (isRoot) {
    lines.push(`${triedTwice(bootstrapLine(input.project, input.launchId, fish), fish)} && ${triedTwice(receipt, fish)}`);
    const trap = cleanupTrapLine(input.project, input.launchId, { onStop: input.onStop, targetDir: input.targetDir, layout: input.layoutLabel, fish });
    lines.push("eval " + shellQuote(trap, fish));
  } else {
    lines.push(triedTwice(receipt, fish));
  }
  lines.push(`cd ${shellQuote(pane.cwd, fish)} && ${fish ? "begin" : "{"}`, "clear");
  // Parse each trusted fragment separately: a syntax error must not discard the earlier
  // receipt, and a failed cd must skip the entire command and retain its own exit status.
  if (pane.command) lines.push("eval " + shellQuote(pane.command, fish));
  lines.push(fish ? "end" : "}");
  return lines;
}

/** `KEY=VALUE` pairs every Rex pane of a launch starts with (`buildEnvVarsList` and the launch id). */
function workspaceEnvironment(input: SessionCreateInput): string[] {
  return [...buildEnvVarsList(input.starshipConfigPath, input.envVars, input.project), `SUMMON_LAUNCH_ID=${input.launchId}`];
}

/**
 * D6 (R4): a restored pane's setup script for a relaunch. Its first line removes the file; then the workspace
 * environment as export lines (a restored pane is a fresh login shell without it), then the pane's startup lines.
 * Summon types only `paneSetupInput`, so no value reaches the shell's history or the terminal's input queue.
 */
export function paneSetupScript(input: SessionCreateInput, pane: StartupPane, isRoot: boolean, fish: boolean): string {
  const setup = launchArtifactPaths(input.project, input.launchId).paneSetup(pane.name);
  return [
    claimSetupLine(setup, fish),
    ...workspaceEnvironment(input).map((envVar) => exportLine(envVar, fish)),
    ...paneStartupLines(input, pane, isRoot, fish),
    "",
  ].join("\n");
}

/** D6: the layout's panes in the order a `session.create` assigns its blocks (`paneOrder`; the first is the root). */
export function startupPanes(input: Pick<SessionCreateInput, "layout" | "targetDir">): StartupPane[] {
  return leavesOf(layoutTree(input)).map(({ name, cwd, command }) => ({ name, cwd, command }));
}

function layoutTree(input: Pick<SessionCreateInput, "layout" | "targetDir">): Node {
  return input.layout.kind === "traditional"
    ? traditionalTree(input.layout.plan, input.targetDir)
    : treeTree(input.layout.plan.tree, input.targetDir);
}

/**
 * Rex can deliver initial_input before the login shell leaves canonical tty mode. A long
 * line can be truncated there. Send the script as one literal argv element and type only
 * the fixed evaluator call. Discard the transport variable before invoking any pane code.
 */
function blockOptions(input: SessionCreateInput, pane: Leaf, isRoot: boolean, loginShell: string, environment: string[]): RexBlockOptions {
  const fish = isFishShell(loginShell);
  // The UUID is validated when building the receipt. A per-launch key leaves normal
  // user environment values intact, including ones named SUMMON_REX_STARTUP.
  let key = "SUMMON_REX_STARTUP_" + input.launchId.replaceAll("-", "_");
  while (input.envVars && Object.hasOwn(input.envVars, key)) key += "_";
  const lines = [(fish ? "set -e " : "unset ") + key, ...paneStartupLines(input, pane, isRoot, fish)];
  return {
    shell: "none",
    cwd: pane.cwd,
    command: [...environment, key + "=" + lines.join("\n"), loginShell, "-l"],
    initial_input: `eval "$${key}"\n`, // lint-allow-escape: key contains only the validated UUID and fixed identifier characters
  };
}

function leavesOf(node: Node): Leaf[] {
  return node.type === "leaf" ? [node] : [...leavesOf(node.first), ...leavesOf(node.second)];
}

export function buildSessionCreateRequest(input: SessionCreateInput): SessionCreateBuild {
  const loginShell = input.loginShell ?? resolveLoginShell();
  const environment = ["/usr/bin/env", ...workspaceEnvironment(input)];
  const root = layoutTree(input);
  const { autoResize, editorSize } = input.layout.plan;

  // Which panes end up minimized. The first pane is the root: it holds the cleanup trap and a window must keep a visible pane.
  // A key decides (`false` keeps the pane, `true` minimizes it); without one the command table decides.
  const minimizing = new Set<string>();
  const ignoredBackground: string[] = [];
  const autodetected: string[] = [];
  leavesOf(root).forEach((pane, index) => {
    const asked = input.background?.get(pane.name);
    if (asked === false) return;
    const cannot = index === 0 || pane.command === "";
    if (asked === true) {
      if (cannot) ignoredBackground.push(pane.name);
      else minimizing.add(pane.name);
    } else if (!cannot && isBackgroundCommand(pane.command)) {
      minimizing.add(pane.name);
      autodetected.push(pane.name);
    }
  });
  const hasVisiblePane = (node: Node): boolean => (node.type === "leaf" ? !minimizing.has(node.name) : hasVisiblePane(node.first) || hasVisiblePane(node.second));

  const paneOrder: string[] = [];
  const labels: Record<string, string> = {};
  let firstRightSplitDone = false;

  function build(node: Node): RexLayoutNode {
    if (node.type === "leaf") {
      if (node.name in labels) throw new Error(`Rex layout: pane names must be unique (duplicate "${node.name}")`);
      const isRoot = paneOrder.length === 0;
      const label = blockLabel(formatTitle(node.role, node.command || null));
      paneOrder.push(node.name);
      labels[node.name] = label;
      return {
        block: {
          flavor: TERMINAL_FLAVOR,
          label,
          options: blockOptions(input, node, isRoot, loginShell, environment),
        },
      };
    }
    let ratio = 0.5;
    // The editor size goes to the first left/right split that keeps a visible pane on both sides: a split with a side that
    // is entirely minimized collapses once those panes float out, so its ratio no longer matters.
    if (node.direction === "right" && !firstRightSplitDone && hasVisiblePane(node.first) && hasVisiblePane(node.second)) {
      firstRightSplitDone = true;
      if (autoResize) ratio = editorSize / 100;
    }
    // Before is built before after so paneOrder matches the server's block_ids order.
    const before = build(node.first);
    const after = build(node.second);
    return { split: { direction: node.direction === "right" ? "horizontal" : "vertical", ratio, before, after } };
  }

  const layout = build(root);
  return {
    request: { label: input.project, initial_windows: [{ window_label: `[${input.project}]`, layout }] },
    paneOrder,
    labels,
    minimize: paneOrder.filter((name) => minimizing.has(name)),
    ignoredBackground,
    autodetected,
  };
}
