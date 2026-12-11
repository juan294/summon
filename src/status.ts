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
import { readRecordFile, readStatusRecord, recordUnreadable, registryLookup, unknownRow } from "./status-record.js";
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
   * snapshot and remove launch files. On by default (every status command reconciles); `false` writes nothing and
   * shows the record late adoption would publish, held in memory (R2 K1).
   */
  reconcile?: boolean;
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
    resolveRecord: (projectName, record, notices) => recordReaderFor(record.backend).resolve(projectName, record, read, notices),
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
function manifestRows(manifests: readonly LaunchManifest[], reasonOf: (manifest: LaunchManifest) => string, notices: string[]): ResolvedStatus[] {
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
    return unknownRow(manifest.backend === "rex" ? { ...row, backend: "rex" } : { ...row, backend: "ghostty" }, reasonOf(manifest), notices);
  });
}

/** A project's launch manifests; none when its launches directory cannot be listed. */
function manifestsOf(projectName: string): LaunchManifest[] {
  try {
    return listLaunchManifests(projectName);
  } catch {
    return [];
  }
}

/**
 * BE-L1: the rows of a project whose record file exists but does not parse. Its launches are listed with that reason,
 * without adoption (which can never publish over a file it cannot read). Without launches it gets one row of its own,
 * which has no directory to show: the reason (and the file's modification time, for ordering) is all a reader can give.
 */
function unreadableRows(projectName: string, file: UnreadableRecord, registered = registryLookup()): ResolvedStatus[] {
  const manifests = manifestsOf(projectName);
  if (manifests.length > 0) {
    return manifestRows(manifests, (manifest) => `${UNVERIFIED_LAUNCH}; ${recordUnreadable(projectName, manifest.directory, registered)}`, [])
      .map((row) => ({ ...row, cause: "record-unreadable" }));
  }
  const row = { project: projectName, directory: "", pid: null, startedAt: file.modifiedAt, layout: "", panes: [], source: "summon" as const, version: 1 as const };
  return [unknownRow(row, recordUnreadable(projectName, file.directory, registered), [], "record-unreadable")];
}

/**
 * Launches that have a manifest but no record (unknown creation outcome, plan P13 §6).
 * A reconciling read first tries adoption; either way they are surfaced so `summon status` can
 * list them and never hide a session Summon may have created.
 */
function unverifiedLaunchRows(projects: Iterable<string>, recordedProjects: Set<string>, read: StatusRead): ResolvedStatus[] {
  const rows: ResolvedStatus[] = [];
  for (const projectName of projects) {
    if (recordedProjects.has(projectName)) continue;
    const manifests = manifestsOf(projectName);
    if (manifests.length === 0) continue;
    // Late adoption (P13, reconciling reads only) may publish a record for a launch whose outcome was unknown;
    // each backend that wrote one of these manifests tries it once.
    let attempted = false;
    const notices: string[] = [];
    // R2 K1: a read that writes nothing gets the record adoption would publish, in memory; a reconciling read reads it back.
    let preview: WorkspaceStatus | undefined;
    for (const backend of new Set(manifests.map((m) => m.backend))) {
      const adoption = recordReaderFor(backend).adoptUnrecorded?.(projectName, read);
      if (!adoption) continue;
      attempted ||= adoption.attempted;
      notices.push(...adoption.notices);
      preview ??= adoption.record;
    }
    const adoptedRecord = preview ?? (attempted ? readStatusRecord(projectName) : null);
    if (adoptedRecord) {
      const adopted = read.resolveRecord(projectName, adoptedRecord, []);
      rows.push({ ...adopted, ...(notices.length > 0 ? { notices: [...notices, ...(adopted.notices ?? [])] } : {}) });
      continue;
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
function readProjectStatuses(projectName: string, options: ReadOptions = {}): ResolvedStatus[] {
  const read = newStatusRead(options);
  const file = readRecordFile(projectName);
  if (file.kind === "record") return [read.resolveRecord(projectName, file.record, [])];
  if (file.kind === "unreadable") return unreadableRows(projectName, file);
  return unverifiedLaunchRows([projectName], new Set(), read);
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
  const registered = registryLookup();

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
  for (const projectName of new Set([...launchDirProjects, ...unreadable.keys()])) {
    const file = unreadable.get(projectName);
    statuses.push(...(file ? unreadableRows(projectName, file, registered) : unverifiedLaunchRows([projectName], recordedProjects, read)));
  }
  return statuses.sort(compareStatuses);
}

/** D6: restored sorts after active and before partial; stopped and unknown tie (then newest first). */
const STATE_RANK: Record<WorkspaceState, number> = { active: 0, restored: 1, partial: 2, stopped: 3, unknown: 3 };

/** The order of readAllStatuses: live first (active, then restored, then partial; newest first), then the rest (newest first). */
export function compareStatuses(a: Pick<ResolvedStatus, "state" | "startedAt">, b: Pick<ResolvedStatus, "state" | "startedAt">): number {
  const byState = STATE_RANK[a.state] - STATE_RANK[b.state];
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
