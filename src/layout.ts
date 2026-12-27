import { SummonError } from "./errors.js";

/** Format a pane title: "role · cmd" or just "role" when cmd is falsy (both backends label panes this way). */
export function formatTitle(role: string, cmd: string | null | undefined): string {
  return cmd ? `${role} \u00B7 ${cmd}` : role;
}

/** Minimum number of editor panes. */
export const PANES_MIN = 1;

/** Default number of editor panes. */
export const PANES_DEFAULT = 2;

/** Minimum editor width percentage. */
export const EDITOR_SIZE_MIN = 1;

/** Maximum editor width percentage. */
export const EDITOR_SIZE_MAX = 99;

/** Default editor width percentage. */
export const EDITOR_SIZE_DEFAULT = 75;

/**
 * Ghostty: the tab that a real launch read before the prompts and on-start, as its terminal IDs in order. The workspace is
 * built on the first one, whichever tab is selected by then. `clean`: the tab must still hold exactly these panes, and
 * the others are closed; without it nothing is closed.
 */
export interface LaunchTab { panes: readonly string[]; clean: boolean }

export interface LayoutOptions {
  editor: string;
  editorPanes: number;
  editorSize: number;
  sidebarCommand: string;
  shell: string;
  secondaryEditor: string;
  autoResize: boolean;
  fontSize: number | null;
  newWindow: boolean;
  newTab: boolean;
  fullscreen: boolean;
  maximize: boolean;
  float: boolean;
  /** The layout's own `clean` key; the flag, `.summon` and the machine config come first (Ghostty). */
  clean?: boolean;
  cleanRestoredPanes: boolean;
  launchTab?: LaunchTab;
}

const DEFAULT_OPTIONS: LayoutOptions = {
  editor: "",
  editorPanes: PANES_DEFAULT,
  editorSize: EDITOR_SIZE_DEFAULT,
  sidebarCommand: "lazygit",
  shell: "true",
  secondaryEditor: "",
  autoResize: true,
  fontSize: null,
  newWindow: false,
  newTab: false,
  fullscreen: false,
  maximize: false,
  float: false,
  cleanRestoredPanes: false,
};

export interface LayoutPlan {
  editorSize: number;
  sidebarSize: number;
  leftColumnCount: number;
  rightColumnEditorCount: number;
  editor: string;
  sidebarCommand: string;
  hasShell: boolean;
  shellCommand: string | null;
  secondaryEditor: string | null;
  autoResize: boolean;
  fontSize: number | null;
  newWindow: boolean;
  newTab: boolean;
  fullscreen: boolean;
  maximize: boolean;
  float: boolean;
  cleanRestoredPanes: boolean;
  launchTab?: LaunchTab;
}

function parseShell(value: string): { hasShell: boolean; shellCommand: string | null } {
  if (value === "false" || value === "") {
    return { hasShell: false, shellCommand: null };
  }
  if (value === "true") {
    return { hasShell: true, shellCommand: null };
  }
  return { hasShell: true, shellCommand: value };
}

type PresetName = "minimal" | "full" | "pair" | "cli" | "btop";

const PRESETS: Record<PresetName, Partial<LayoutOptions>> = {
  minimal: { editorPanes: 1, shell: "false" },
  full: { editorPanes: 3, shell: "true" },
  pair: { editorPanes: 2, shell: "true" },
  cli: { editorPanes: 1, shell: "true" },
  btop: { editorPanes: 2, shell: "true", secondaryEditor: "btop" },
};

export function getPresetNames(): string[] {
  return Object.keys(PRESETS);
}

export function isPresetName(value: string): value is PresetName {
  return value in PRESETS;
}

export function getPreset(name: PresetName): Partial<LayoutOptions> {
  return PRESETS[name];
}

export function planLayout(partial?: Partial<LayoutOptions>): LayoutPlan {
  const opts = { ...DEFAULT_OPTIONS, ...partial };
  const leftColumnCount = Math.ceil(opts.editorPanes / 2);
  const { hasShell, shellCommand } = parseShell(opts.shell);
  const result: LayoutPlan = {
    editorSize: opts.editorSize,
    sidebarSize: 100 - opts.editorSize,
    leftColumnCount,
    rightColumnEditorCount: opts.editorPanes - leftColumnCount,
    editor: opts.editor,
    sidebarCommand: opts.sidebarCommand,
    hasShell,
    shellCommand,
    secondaryEditor: opts.secondaryEditor || null,
    autoResize: opts.autoResize,
    fontSize: opts.fontSize ?? null,
    newWindow: opts.newWindow,
    newTab: opts.newTab ?? false,
    fullscreen: opts.fullscreen,
    maximize: opts.maximize,
    float: opts.float,
    cleanRestoredPanes: opts.cleanRestoredPanes,
    ...(opts.launchTab ? { launchTab: opts.launchTab } : {}),
  };
  assertOnePlacement(result);
  return result;
}

/** Two opposite flags are refused when they are parsed, and one flag decides over the config, so both keys come from it. */
export function assertOnePlacement({ newWindow, newTab }: { newWindow?: boolean | undefined; newTab?: boolean | undefined }): void {
  if (newWindow && newTab) {
    throw new SummonError("new-window and new-tab are both true in the config. Set one of them to false, or pass --new-window or --new-tab.");
  }
}

/** Extract pane names from a traditional LayoutPlan. */
export function traditionalPaneNames(plan: { sidebarCommand: string; leftColumnCount: number; rightColumnEditorCount: number; hasShell: boolean }): string[] {
  const names = ["editor"];
  if (plan.sidebarCommand) names.push("sidebar");
  for (let i = 1; i < plan.leftColumnCount; i++) names.push(`editor-${i + 1}`);
  for (let i = 0; i < plan.rightColumnEditorCount; i++) names.push(`right-${i + 1}`);
  if (plan.hasShell) names.push("shell");
  return names;
}
