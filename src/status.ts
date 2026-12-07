/**
 * Status reader over both backends (plan P10): the four states of every recorded workspace and the
 * unverified-launch rows of manifests without a record. Each record is resolved by its own backend through the
 * read half of the record port (backends/read.ts, AR-M1), which loads none of the workspace commands. A read
 * reconciles by default; one that passes `{ reconcile: false }` writes nothing. The writing Rex steps (adoption, pane
 * refresh, end of a launch) live in backends/rex/reconcile.ts. The record layer is status-record.ts, imported directly.
 */
import { existsSync, readdirSync } from "node:fs";
import { STATUS_DIR } from "./paths.js";
import { gitOutput } from "./utils.js";
import { listLaunchManifests } from "./launch-identity.js";
import type { LaunchManifest } from "./launch-identity.js";
import type { BackendId } from "./backend-detect.js";
import type { ProgramStatus } from "./backends/rex/status.js";
import type { StatusRead } from "./backends/port.js";
import { recordReaderFor } from "./backends/read.js";
import { liveUptime, readRecordFile, readStatusRecord, recordUnreadable, rexIdentityMissing, unknownRow } from "./status-record.js";
import type { RecordFile, UnknownCause, WorkspaceState, WorkspaceStatus } from "./status-record.js";

// The monitor passes the `rex` binary its parent resolved to its child read (PE-H1); the memo is the Rex reader's.
export { rexBinaryPath, seedRexBinaryPath, resetRexBinaryMemo } from "./backends/rex/read.js";

/** Each member of the record union with `pid` widened to `number | null`, so a row still narrows on `backend` (AR-L2). */
type WithNullablePid<T> = T extends unknown ? { [K in keyof T]: K extends "pid" ? number | null : T[K] } : never;

/** A record as a status row lists it: `pid` is null for an unverified launch that has no record yet. */
export type StatusRow = WithNullablePid<WorkspaceStatus>;

export type ResolvedStatus = StatusRow & ResolvedFields;

interface ResolvedFields {
  /** Derived from marker file check at read time */
  state: WorkspaceState;
  /** Milliseconds since workspace started (if active), null if stopped */
  uptime: number | null;
  /** Why the state is `unknown` (or another non-active state), when a reason is known. */
  reason?: string;
  /** Advisory lines from late adoption or pane-file refresh (Rex), for `summon status` to print. */
  notices?: string[];
  /** Rex only: recorded panes whose block is present in the session (drives focus targets). */
  liveBlocks?: string[];
  /** Rex only: the root pane's program status (OSC 7501), when its programs report one. */
  programStatus?: ProgramStatus;
  /**
   * Set on every `unknown` row when it is built: what can settle it (BE-L1), so each consumer's advice fits. An
   * unreadable record's rows say `record-unreadable`: their reason names the launch that fixes it.
   */
  cause?: UnknownCause;
}

export interface ReadOptions {
  /** Read the root pane's program status for live rows (one more `rex` call per row; the monitor and `inspect` want it). */
  programStatus?: boolean;
  /**
   * Run the Rex reconciliation steps (backends/rex/reconcile.ts): late adoption, the pane-file refresh
   * and the end of a launch that ended outside Summon, each of which may write the record, save a
   * snapshot and remove launch files. On by default (every status command reconciles); `false` writes nothing.
   */
  reconcile?: boolean;
  /**
   * UX-M1 (`summon open --dry-run`): a record whose backend reads liveness by running a process (Rex) is taken as
   * stored, so the read runs no backend command: ended, without an identity (unknown, as every reader treats it) or
   * live. Other records are read as usual. Pass `reconcile: false` with it.
   */
  recordedOnly?: boolean;
}

/** Said on a live row whose state a `recordedOnly` read took from its record, without asking the backend. */
const RECORDED_LIVE = "as recorded; a dry run asks Rex nothing";

/** A record of a process-reading backend as a `recordedOnly` read gives it. */
function recordedStatus(projectName: string, record: WorkspaceStatus): ResolvedStatus {
  if (record.endedAt) return { ...record, state: "stopped", uptime: null };
  if (record.backend === "rex" && !record.rex) return unknownRow(record, rexIdentityMissing(projectName));
  return { ...record, state: "active", uptime: liveUptime("active", record.startedAt), reason: RECORDED_LIVE };
}

/** One read: its options, each backend's per-read state, and dispatch of every record to its own backend. */
function newStatusRead(options: ReadOptions): StatusRead {
  const scratch = new Map<BackendId, unknown>();
  const read: StatusRead = {
    options: {
      ...(options.programStatus ? { programStatus: true } : {}),
      ...(options.reconcile !== false ? { reconcile: true } : {}),
    },
    scratch<T>(id: BackendId, create: () => T): T {
      if (!scratch.has(id)) scratch.set(id, create());
      return scratch.get(id) as T;
    },
    resolveRecord: (projectName, record, notices) => options.recordedOnly && readSpawns(record.backend)
      ? recordedStatus(projectName, record)
      : recordReaderFor(record.backend).resolve(projectName, record, read, notices),
  };
  return read;
}

function resolveStatus(projectName: string, read: StatusRead): ResolvedStatus | null {
  const status = readStatusRecord(projectName);
  if (!status) return null;
  return read.resolveRecord(projectName, status, []);
}

/** One project's recorded status; the read may adopt, refresh and end Rex launches unless `{ reconcile: false }`. */
export function readStatus(projectName: string, options: ReadOptions = {}): ResolvedStatus | null {
  return resolveStatus(projectName, newStatusRead(options));
}

/**
 * The status of a record the caller already read (`readRecordFile`), as `readStatus` gives it: a caller that branches
 * on the record file (focus, inspect, title) reads it once, so its warnings print once.
 */
export function resolveRecordStatus(projectName: string, record: WorkspaceStatus, options: ReadOptions = {}): ResolvedStatus {
  return newStatusRead(options).resolveRecord(projectName, record, []);
}

const UNVERIFIED_LAUNCH = "unverified launch";

type UnreadableRecord = Extract<RecordFile, { kind: "unreadable" }>;

/** One `unknown` row per manifest of a launch that has no record. */
function manifestRows(manifests: readonly LaunchManifest[], reasonOf: (manifest: LaunchManifest) => string, notices: string[], recordUnreadable = false): ResolvedStatus[] {
  return manifests.map((manifest) => {
    const row = {
      project: manifest.project,
      directory: manifest.directory,
      pid: null,
      startedAt: manifest.startedAt,
      layout: manifest.layout,
      panes: [...manifest.panes],
      source: "summon" as const,
      version: 1 as const,
      launchId: manifest.launchId,
    };
    // The backend is the last key, as before; each branch is one member of the row union.
    return unknownRow(manifest.backend === "rex" ? { ...row, backend: "rex" } : { ...row, backend: "ghostty" }, reasonOf(manifest), notices, recordUnreadable ? "record-unreadable" : undefined);
  });
}

/**
 * BE-L1: the row of a project whose record file exists but does not parse and that has no launch manifest. It has no
 * directory to show; the reason (and the file's modification time, for ordering) is all a reader can give.
 */
function unreadableRecordRow(projectName: string, file: UnreadableRecord): ResolvedStatus {
  const row = { project: projectName, directory: "", pid: null, startedAt: file.modifiedAt, layout: "", panes: [], source: "summon" as const, version: 1 as const };
  return unknownRow(row, recordUnreadable(projectName, file.directory), [], "record-unreadable");
}

/**
 * Launches that have a manifest but no record (unknown creation outcome, plan P13 §6).
 * A reconciling read first tries adoption; either way they are surfaced so `summon status` can
 * list them and never hide a session Summon may have created. `unreadable` maps each project whose record file does
 * not parse to that file (BE-L1): its launches are listed with that reason, without adoption (which can never publish
 * over a file it cannot read), and a project without launches gets one row of its own.
 */
function unverifiedLaunchRows(projects: Iterable<string>, recordedProjects: Set<string>, read: StatusRead, unreadable: ReadonlyMap<string, UnreadableRecord> = new Map()): ResolvedStatus[] {
  const rows: ResolvedStatus[] = [];
  for (const projectName of projects) {
    if (recordedProjects.has(projectName)) continue;
    let manifests: LaunchManifest[];
    try {
      manifests = listLaunchManifests(projectName);
    } catch {
      manifests = [];
    }
    const file = unreadable.get(projectName);
    if (file !== undefined) {
      rows.push(...(manifests.length > 0
        ? manifestRows(manifests, (manifest) => `${UNVERIFIED_LAUNCH}; ${recordUnreadable(projectName, manifest.directory)}`, [], true)
        : [unreadableRecordRow(projectName, file)]));
      continue;
    }
    if (manifests.length === 0) continue;
    // Late adoption (P13, reconciling reads only) may publish a record for a launch whose outcome was unknown;
    // each backend that wrote one of these manifests tries it once.
    let attempted = false;
    const notices: string[] = [];
    for (const backend of new Set(manifests.map((m) => m.backend))) {
      const adoption = recordReaderFor(backend).adoptUnrecorded?.(projectName, read);
      if (!adoption) continue;
      attempted ||= adoption.attempted;
      notices.push(...adoption.notices);
    }
    if (attempted && readStatusRecord(projectName)) {
      const adopted = resolveStatus(projectName, read);
      if (adopted) {
        rows.push({ ...adopted, ...(notices.length > 0 ? { notices: [...notices, ...(adopted.notices ?? [])] } : {}) });
        continue;
      }
    }
    rows.push(...manifestRows(manifests, () => UNVERIFIED_LAUNCH, notices));
  }
  return rows;
}

/**
 * One project's status as `readAllStatuses` would list it: its record, or the unverified-launch row
 * of a manifest without a record (after one late-adoption attempt when the read reconciles), or null when there is nothing.
 */
export function readProjectStatus(projectName: string, options: ReadOptions = {}): ResolvedStatus | null {
  return readProjectStatuses(projectName, options)[0] ?? null;
}

/**
 * Every row `readAllStatuses` would list for one project: its record, or one unverified-launch row per manifest, or
 * the `unknown` row of a record that does not parse (BE-L1).
 */
export function readProjectStatuses(projectName: string, options: ReadOptions = {}): ResolvedStatus[] {
  const read = newStatusRead(options);
  const file = readRecordFile(projectName);
  if (file.kind === "record") return [read.resolveRecord(projectName, file.record, [])];
  return unverifiedLaunchRows([projectName], new Set(), read, file.kind === "unreadable" ? new Map([[projectName, file]]) : undefined);
}

/** The projects with a record and the projects with a launches directory, from one listing of STATUS_DIR. */
function scanStatusDir(): { recorded: string[]; launchDirProjects: string[] } {
  if (!existsSync(STATUS_DIR)) return { recorded: [], launchDirProjects: [] };
  // BE-M4 #605: filter out .tmp and dotfiles so orphans never appear as phantom entries
  const entries = readdirSync(STATUS_DIR, { withFileTypes: true });
  return {
    recorded: entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith(".") && !entry.name.endsWith(".tmp"))
      .map((entry) => entry.name.slice(0, -".json".length)),
    launchDirProjects: entries
      .filter((entry) => entry.isDirectory() && entry.name.endsWith(".launches"))
      .map((entry) => entry.name.slice(0, -".launches".length)),
  };
}

/**
 * Every project a status read can list a row for (a record, launches, or a record file that does not parse, BE-L1),
 * from one listing of STATUS_DIR: the dry-run picker reads each with PREVIEW_READ.
 */
export function recordedProjectNames(): string[] {
  const { recorded, launchDirProjects } = scanStatusDir();
  return [...new Set([...recorded, ...launchDirProjects])];
}

/** A read of a record or manifest of this backend may run a process (the record port's `spawnsProcess`). */
function readSpawns(backend: BackendId | undefined): boolean {
  return recordReaderFor(backend).spawnsProcess;
}

/**
 * A record or a launch manifest of a backend whose read runs a process (Rex) exists: only then can a status read
 * spawn one. Reads the records and manifests as JSON (no liveness, no probes); the monitor reads off its thread only
 * then (PE-H1).
 */
export function readMaySpawn(): boolean {
  const { recorded, launchDirProjects } = scanStatusDir();
  if (recorded.some((project) => readSpawns(readStatusRecord(project)?.backend))) return true;
  return launchDirProjects.some((project) => {
    try {
      return listLaunchManifests(project).some((manifest) => readSpawns(manifest.backend));
    } catch {
      return false;
    }
  });
}

/** One of these statuses belongs to a backend whose read runs a process: reading them again may spawn one. */
export function statusesMaySpawn(statuses: readonly ResolvedStatus[]): boolean {
  return statuses.some((status) => readSpawns(status.backend));
}

/** Every recorded workspace and unverified launch, live rows first; reconciles as `readStatus` does. */
export function readAllStatuses(options: ReadOptions = {}): ResolvedStatus[] {
  const { recorded, launchDirProjects } = scanStatusDir();
  const statuses: ResolvedStatus[] = [];
  const read = newStatusRead(options);

  const recordedProjects = new Set<string>();
  // BE-L1: a record file that does not parse is listed (unknown, with the fix), never hidden with its launches.
  const unreadable = new Map<string, UnreadableRecord>();
  for (const projectName of recorded) {
    const file = readRecordFile(projectName);
    if (file.kind === "unreadable") unreadable.set(projectName, file);
    if (file.kind !== "record") continue;
    recordedProjects.add(projectName);
    statuses.push(read.resolveRecord(projectName, file.record, []));
  }
  statuses.push(...unverifiedLaunchRows(new Set([...launchDirProjects, ...unreadable.keys()]), recordedProjects, read, unreadable));
  return statuses.sort(compareStatuses);
}

/** The order of readAllStatuses: live first (active, then partial; newest first), then the rest (newest first). */
export function compareStatuses(a: Pick<ResolvedStatus, "state" | "startedAt">, b: Pick<ResolvedStatus, "state" | "startedAt">): number {
  const rank = (state: WorkspaceState): number => (state === "active" ? 0 : state === "partial" ? 1 : 2);
  const byState = rank(a.state) - rank(b.state);
  if (byState !== 0) return byState;
  return Date.parse(b.startedAt) - Date.parse(a.startedAt);
}

// --- Git ---

export async function getGitBranch(directory: string): Promise<string | null> {
  // AR-M1 #603: use shared gitOutput helper from utils.ts
  try {
    return (await gitOutput(directory, ["rev-parse", "--abbrev-ref", "HEAD"])) || null;
  } catch {
    return null;
  }
}
