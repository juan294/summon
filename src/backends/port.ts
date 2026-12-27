/**
 * The two backend ports (AR-M1). Generic modules dispatch through them; what differs between Ghostty and Rex lives
 * under src/backends/.
 *
 * - `TerminalBackend` (launch side): chosen once per launch from the detected `LaunchContext`
 *   (`createTerminalBackend`, backends/select.ts).
 * - `WorkspaceBackend` (record side): chosen from a status record's stored `backend` field
 *   (`workspaceBackendFor`, backends/workspace.ts); absent means Ghostty. A status read uses only its read half,
 *   `RecordReader` (`recordReaderFor`, backends/read.ts), which loads none of the commands.
 *
 * Types only: importing this module loads no backend.
 */
import type { LayoutOptions } from "../layout.js";
import type { PlannedLayout } from "../tree.js";
import type { BackendId } from "../backend-detect.js";
import type { CLIOverrides } from "../config-resolve.js";
import type { NativeMetadata } from "./ghostty/pane-inventory.js";
import type { RexIdentity } from "./rex/types.js";
import type { LaunchOwnership, PendingPredecessor, WorkspaceStatus } from "../status-record.js";
import type { ReadOptions, ResolvedStatus } from "../status.js";

/** Why a workspace command could not act on a recorded workspace (either backend). */
export interface NativeFailure {
  kind: "unavailable" | "failed";
  code: "permission" | "timeout" | "missing" | "unavailable";
  reason: string;
}

/** `summon focus`: the pane focused (a Ghostty terminal id or a Rex block id) and what the user should know about it, or why not. */
export type FocusResult =
  { kind: "focused"; terminalId: string; notice?: string } | NativeFailure;

/** A read-only focus decision never needs a native terminal id. */
export type FocusPreview = { kind: "focused" } | NativeFailure;

/** `summon title`: read, set or reset a title override. */
export type TitleOperation =
  { kind: "read" } | { kind: "set"; text: string } | { kind: "reset" };
export type TitleScope = "tab" | "pane";
export type TitleResult =
  | { kind: "title"; terminalId: string; scope: TitleScope; override: string }
  | NativeFailure;

/** Everything a backend needs after the launcher has taken the dry-run branch. */
export interface BackendLaunchContext {
  targetDir: string;
  /** User env vars (already filtered); undefined when there are none. */
  envVars: Record<string, string> | undefined;
  projectName: string;
  onStop: string | undefined;
  launchId: string;
  /** Preset name or "custom"; recorded in the status record and the Rex manifest. */
  layoutLabel: string;
  /** Resolve a configured command to its binary, installing on request. */
  ensureAndResolve: (cmd: string, key: string) => Promise<string>;
  /** Starship preset config path, or null when none applies. */
  resolveStarship: () => string | null;
  /** `pane.<name>.background` flags (true: minimize, false: keep); only the Rex backend reads them (Ghostty keeps a normal split). */
  paneBackground?: ReadonlyMap<string, boolean>;
  /** Messages for invalid `pane.<name>.background` values; the Rex backend warns with them, Ghostty stays silent. */
  paneBackgroundWarnings?: readonly string[];
}

/** Exact identity a backend captured, tagged with its backend: Ghostty's native metadata or the Rex identity, if any. */
export type BackendLaunchResult =
  | { backend: "ghostty"; native?: NativeMetadata }
  | {
      backend: "rex";
      rex?: RexIdentity;
      restarted?: true;
      pendingPredecessor?: PendingPredecessor;
      /** Pane names to record when a restart covers only part of the layout. */
      panes?: string[];
    };

export interface LaunchRefusal { kind: "refused"; reason: string }

/** `unlessRunning`: it stops only a launch; a workspace found running is still shown. `everyProject`: no other project can be launched either. */
export interface PreflightRefusal extends LaunchRefusal { unlessRunning?: true; everyProject?: true }

/**
 * What a backend decides before a launch creates anything: go on, show the running workspace instead (P2), or refuse (exit 2).
 * A dry run's switch carries `preview`, the header lines naming what a real run would show (R2 K2).
 */
export type LaunchDecision = { kind: "proceed" } | { kind: "switched"; preview?: string[] } | { kind: "unshown"; preview?: string[] } | LaunchRefusal;

/** The panes of the tab to build in; null when they cannot be read, undefined while there is no tab or nothing was read. */
export type LaunchPlace = string[] | null | undefined;

/** The launch options a backend may adjust or comment on, after the nested-workspace check. */
export interface LaunchOptionsInput {
  opts: Partial<LayoutOptions>;
  overrides: CLIOverrides;
  dryRun: boolean;
  /** What `launchPlace` read before the launch asked its first question. */
  place?: LaunchPlace;
}

/** What a backend's dry run prints: the body after the headers, and notes for stderr. */
export interface DryRunRender {
  body: string;
  notes: string[];
}

/** Launch side: a backend launches a planned layout and returns the exact identity it captured, if any. */
export interface TerminalBackend {
  readonly id: BackendId;
  /** A launch splits the caller's window, so one made inside a workspace nests (Ghostty); otherwise it never touches the caller's pane. */
  readonly splitsCallerWindow: boolean;
  /** `summon session`: each project after the first opens as a new tab of the first one's window (Ghostty). */
  readonly opensSessionTabs: boolean;
  /** Checks before reading the project's .summon or asking for trust. A dry run only looks; a real run also removes a stale lock. */
  preflight?(project: string, options: { dryRun: boolean }): PreflightRefusal | undefined;
  /** Whether a launch finds the project's recorded workspace running and so only shows it: state files that nothing can be saved in do not stop that. */
  findsRunning?(project: string, targetDir: string): boolean;
  /**
   * After detection and before the wizard, the pane probe and on-start: may switch or refuse (Rex P13, P2). A dry run
   * (R2 K2) takes the same decision read-only: no writing backend command, no file written, no late adoption.
   */
  beforeLaunch?(project: string, targetDir: string, options?: { dryRun?: boolean }): LaunchDecision;
  /**
   * After the wizard, before every prompt and on-start: throws when the decided launch cannot use this layout (Rex D6:
   * a restored session whose root pane is no longer the layout's first). `paneNames` plans the layout on demand.
   */
  checkLayout?(paneNames: () => string[]): void;
  /** The backend itself says that on-stop will run: Rex decides a launch again after on-start, and a restart that keeps the program of its root pane has no cleanup trap to run the hook. Otherwise the launcher says it. */
  announcesOnStop?: true;
  /**
   * Real launches only, just before the first question (trust, wizard, nested workspace): the panes of the tab to build
   * in. The user can select another tab while the question waits.
   */
  launchPlace?(): LaunchPlace;
  /** After the nested-workspace check: adjust or comment on the launch options. */
  applyLaunchOptions(input: LaunchOptionsInput): void;
  /**
   * Real launches only, after every prompt and on-start: run `create` (the backend launch and the status publication)
   * exclusively per project (BE-L1). Without it `create` runs as is. Under its lock a backend may find that another
   * launch published meanwhile and switch to that workspace (or refuse) instead of calling `create`.
   * A recoverable lock supplies an ownership check for the final status publication.
   */
  exclusiveLaunch?(project: string, targetDir: string, create: (verifyOwnership?: () => void) => Promise<void>, launchId?: string): Promise<LaunchDecision>;
  /** Launch a planned layout of either kind. */
  launch(layout: PlannedLayout, ctx: BackendLaunchContext): Promise<BackendLaunchResult>;
  /** What a dry run prints for this backend (no terminal command runs). */
  dryRun(layout: PlannedLayout, ctx: BackendLaunchContext, starshipConfigPath: string | null, headerLines: string[]): DryRunRender;
  /** D1: start watching for output the user must read (Rex inside Rex); a later `afterSuccess` reads it. */
  watchOutput?(): void;
  /** D1: after a successful launch or switch (Rex inside Rex: close the launcher tab on a clean exit). */
  afterSuccess?(): void;
  /** `summon session` with several projects: show the first one again at the end (Rex P11). */
  showAgain?(project: string): void;
}

/** Per-read state a record backend may keep (Rex: one listing per server, one adoption per project). */
export interface StatusRead {
  readonly options: ReadOptions;
  /** This backend's per-read state, created on first use. */
  scratch<T>(id: BackendId, create: () => T): T;
  /** Resolve a record that another launch published meanwhile, through its own backend. */
  resolveRecord(project: string, record: WorkspaceStatus, notices: string[]): ResolvedStatus;
}

/** Keep the directory entry separate from the record's own case-preserving project name. */
export interface StatusCandidate {
  name: string;
  record: WorkspaceStatus;
  warned: boolean;
}

/** Record side, read half: what a status read does with a record of this backend (`recordReaderFor`, backends/read.ts). */
export interface RecordReader {
  /** A read of this backend's records may run a process (Rex: its CLI); Ghostty's reads files and `process.kill` only (PE-H1). */
  readonly spawnsProcess: boolean;
  /** Observations for this scan only. A miss always uses the ordinary resolver. */
  prepare?(records: StatusCandidate[], read: StatusRead): (current: StatusCandidate) => ResolvedStatus | undefined;
  /** The record's state (P10). `notices` are carried from an earlier step of the same read. */
  resolve(project: string, record: WorkspaceStatus, read: StatusRead, notices?: string[]): ResolvedStatus;
  /** Launches with a manifest but no record (P13): one adoption attempt when the read reconciles; `attempted` is false when it could not run. */
  adoptUnrecorded?(project: string, read: StatusRead): {
    attempted: boolean;
    notices: string[];
    /** A read that does not reconcile: the record late adoption would publish, held in memory only (R2 K1). */
    record?: WorkspaceStatus;
    /** A read that does not reconcile: the launches whose files late adoption would remove. */
    removes?: string[];
  };
}

/** One TCP port a program in a workspace pane listens on (Rex `ports`, API revision 16 and later). */
export interface LivePort {
  port: number;
  /** As the server gives it: an IP literal without brackets (an IPv4-mapped address as plain IPv4). */
  address: string;
  /** The recorded pane name, else the block's Rex label, else "unrecorded pane". */
  pane: string;
  /** The block is one of the record's panes. */
  recorded: boolean;
  /** The holder's label (the first of the script's file name, argv0 and name); null when the server cannot tell. */
  process: string | null;
  pid: number | null;
}

/** How complete a workspace's live ports are: every pane read, some missing, no such read on this server, or none read. */
export type LivePortsStatus = "ok" | "partial" | "unsupported" | "unavailable";

export interface LivePortsResult {
  status: LivePortsStatus;
  /** Sorted by port, then address. */
  ports: LivePort[];
  /** Why the result is not `ok`: one line, raw (callers escape it for display). */
  reason?: string;
}

/**
 * One command's budget for live reads across workspaces: a deadline that starts with the first read and aborts
 * every read still running when it passes, and per-run state a backend shares across workspaces (one capability
 * probe per server).
 */
export interface LiveBudget {
  /** Aborted when the deadline passes; reads pass it to the processes they start. */
  readonly signal: AbortSignal;
  /** Starts the deadline on first use; then true once it has passed. */
  expired(): boolean;
  /** Run a deadline-aware native call in the shared FIFO pool across all workspaces. */
  withSlot<T>(call: () => Promise<T>): Promise<T>;
  scratch<T>(key: string, create: () => T): T;
}

/** Record side, commands: what Summon does with a recorded workspace of this backend. */
export interface WorkspaceBackend {
  readonly id: BackendId;
  /** Focus a recorded workspace or one of its panes; `status` is null when nothing is recorded. */
  previewFocus(project: string, status: ResolvedStatus | null): FocusPreview;
  focus(project: string, status: ResolvedStatus | null, pane?: string): FocusResult;
  /** `summon inspect`: print the workspace (JSON or text) and exit 2 when it is unavailable; the command handles no record first. */
  inspect(project: string, status: ResolvedStatus, json: boolean): void;
  /** `summon title`: read, set or reset a tab or pane title; the command handles no record first. */
  title(project: string, status: ResolvedStatus, scope: TitleScope, operation: TitleOperation, pane?: string): TitleResult;
  /** A launch on another backend replaces this record: the line to print when this workspace keeps running (plan §6). */
  stillRunningNotice?(project: string, record: WorkspaceStatus): string | undefined;
  /** Live ports of a running (`active` or `partial`) workspace; a backend without a native source has none (Ghostty). */
  livePorts?(project: string, status: ResolvedStatus, budget: LiveBudget): Promise<LivePortsResult>;
  /** `summon clean <project>` (P17): close the recorded workspace when it is empty; `sweptNote` reports the stale launch files already removed. */
  close(project: string, record: WorkspaceStatus, sweptNote: string): void;
  /** `summon clean`: remove this backend's stale files of launches other than `current`; returns how many launches it cleared. */
  sweepLaunches?(project: string, current: string | undefined): number;
  /** `summon clean --orphans`, first: what the review needs (Rex: its CLI, else exit 2). */
  prepareReview?(): void;
  /** `--orphans`, after the older-record check: late adoption before the review (Rex P13), of the launches `owns` says are the project's own. */
  adoptBeforeReview?(project: string, owns: LaunchOwnership): void;
  /** `--orphans`: review every earlier launch of this backend that is the project's own, except `current`, one printed line each; returns how many it reported. */
  reviewLaunches?(project: string, current: string | null, owns: LaunchOwnership): number;
}
