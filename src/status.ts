/**
 * Status reader over both backends (plan P10): the four states of every recorded workspace and the
 * unverified-launch rows of manifests without a record. Each record is resolved by its own backend through the
 * read half of the record port (backends/read.ts, AR-M1), which loads none of the workspace commands. A read
 * reconciles by default; one that passes `{ reconcile: false }` writes nothing. The writing Rex steps (adoption, pane
 * refresh, end of a launch) live in backends/rex/reconcile.ts. The record layer is status-record.ts, imported directly.
 */
import { existsSync, readdirSync } from "node:fs";
import type { Dirent } from "node:fs";
import { STATUS_DIR } from "./paths.js";
import { gitOutput, isDebug } from "./utils.js";
import { listLaunchManifests, matchesLaunchProject } from "./launch-identity.js";
import type { LaunchManifest } from "./launch-identity.js";
import type { BackendId } from "./backend-detect.js";
import type { ProgramStatus } from "./backends/rex/status.js";
import type { RecordReader, StatusCandidate, StatusRead } from "./backends/port.js";
import { recordReaderFor } from "./backends/read.js";
import { assertStatusDir, readBatchRecord, readRecordFile, readStatusRecord, recordUnreadable, registryLookup, unknownRow } from "./status-record.js";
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
  programUnavailable?: true;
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
  /**
   * Told of each change the read made (a launch adopted, ended or removed), for a command that prints no row notices;
   * a read that writes nothing tells what a reconciling one would change. `routine`: nothing the user must read (D1).
   * `waits`: the project that this read left for the next one, for lack of Git time.
   */
  onChange?: (text: string, options?: { routine?: boolean; waits?: string }) => void;
}

/** One read: its options, each backend's per-read state, and dispatch of every record to its own backend. */
function newStatusRead(options: ReadOptions): StatusRead {
  const scratch = new Map<BackendId, unknown>();
  const read: StatusRead = {
    options: {
      ...(options.programStatus ? { programStatus: true } : {}),
      ...(options.reconcile !== false ? { reconcile: true } : {}),
      ...(options.onChange ? { onChange: options.onChange } : {}),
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
  return manifests.map((manifest, i) => {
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
    return unknownRow(manifest.backend === "rex" ? { ...row, backend: "rex" } : { ...row, backend: "ghostty" }, reasonOf(manifest), i === 0 ? notices : [], "unverified-launch");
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
function unverifiedLaunchRows(projectName: string, read: StatusRead, firstOnly = false): ResolvedStatus[] {
  const manifests = manifestsOf(projectName);
  if (manifests.length === 0) return [];
  // Late adoption (P13, reconciling reads only) may publish a record for a launch whose outcome was unknown;
  // each backend that wrote one of these manifests tries it once.
  let attempted = false;
  const notices: string[] = [];
  // R2 K1: a read that writes nothing gets the record adoption would publish, in memory; a reconciling read reads it back.
  let preview: WorkspaceStatus | undefined;
  const removes = new Set<string>();
  for (const backend of new Set(manifests.map((m) => m.backend))) {
    const adoption = recordReaderFor(backend).adoptUnrecorded?.(projectName, read);
    if (!adoption) continue;
    attempted ||= adoption.attempted;
    notices.push(...adoption.notices);
    preview ??= adoption.record;
    for (const launchId of adoption.removes ?? []) removes.add(launchId);
  }
  const adoptedRecord = preview ?? (attempted ? readStatusRecord(projectName) : null);
  if (adoptedRecord) {
    const adopted = read.resolveRecord(projectName, adoptedRecord, []);
    return [{ ...adopted, ...(notices.length > 0 ? { notices: [...notices, ...(adopted.notices ?? [])] } : {}) }];
  }
  // Adoption can remove the only launches there were: the row then carries what it did, once, and nothing is unverified.
  // A read that writes nothing gives the state that a reconciling read would leave.
  const kept = attempted && read.options.reconcile ? new Set(manifestsOf(projectName).map((manifest) => manifest.launchId)) : undefined;
  const left = manifests.filter(({ launchId }) => kept ? kept.has(launchId) : !removes.has(launchId));
  const [removed] = left.length === 0 ? manifestRows(manifests, () => "", notices) : [];
  if (removed) {
    const { reason: _reason, cause: _cause, ...row } = removed;
    return [{ ...row, state: "stopped" }];
  }
  // A one-project read selects the earliest launch. The full listing displays the newest first.
  const visible = firstOnly ? left.slice(0, 1) : left.sort(newestFirst);
  return manifestRows(visible, () => UNVERIFIED_LAUNCH, notices);
}

/**
 * One project's status as `readAllStatuses` would list it: its record, or the unverified-launch row
 * of a manifest without a record (after one late-adoption attempt when the read reconciles), or null when there is nothing.
 */
export function readProjectStatus(projectName: string, options: ReadOptions = {}): ResolvedStatus | null {
  const read = newStatusRead(options);
  const file = readRecordFile(projectName);
  if (file.kind === "record") return read.resolveRecord(projectName, file.record, []);
  const rows = file.kind === "unreadable"
    ? unreadableRows(projectName, file)
    : unverifiedLaunchRows(projectName, read, true);
  return rows[0] ?? null;
}

function listStatusDir(): Dirent[] {
  try {
    return readdirSync(STATUS_DIR, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EACCES" && code !== "EPERM") throw error;
    throw new Error(`the status directory ${STATUS_DIR} cannot be read (${code}). Fix its permissions, then retry.`, { cause: error });
  }
}

/** The projects with a record and the projects with a launches directory, from one listing of STATUS_DIR. */
function scanStatusDir(): { recorded: string[]; launchDirProjects: string[] } {
  assertStatusDir();
  if (!existsSync(STATUS_DIR)) return { recorded: [], launchDirProjects: [] };
  // BE-M4 #605: filter out .tmp and dotfiles so orphans never appear as phantom entries
  const entries = listStatusDir();
  return {
    recorded: entries
      // Whatever has a record's name is listed: what cannot be read is an unreadable record, never no workspace.
      .filter((entry) => entry.name.endsWith(".json") && !entry.name.startsWith(".") && !entry.name.endsWith(".tmp"))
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

/** Prepare only the records a backend can read together. The authoritative scan below
 * still owns warnings, record changes, missing files and ordinary reconciliation. */
function prepareReads(names: string[], read: StatusRead) {
  const groups = new Map<RecordReader, StatusCandidate[]>();
  for (const name of names) {
    const { file, warned } = readBatchRecord(name, "prepare");
    if (file.kind !== "record") continue;
    const { record } = file;
    const reader = recordReaderFor(record.backend);
    if (!reader.prepare) continue;
    const records = groups.get(reader) ?? [];
    records.push({ name, record, warned });
    groups.set(reader, records);
  }
  const prepared = new Map([...groups].map(([reader, records]) => [reader, reader.prepare?.(records, read)]));
  return (current: StatusCandidate) => {
    const reader = recordReaderFor(current.record.backend);
    // A backend can appear for the first time on the authoritative pass.
    const lookup = prepared.get(reader) ?? reader.prepare?.([], read);
    return lookup?.(current);
  };
}

/** Every recorded workspace and unverified launch, live rows first; reconciles as `readStatus` does. */
export function readAllStatuses(options: ReadOptions & { batch?: boolean | "preview" } = {}): ResolvedStatus[] {
  const { recorded, launchDirProjects } = scanStatusDir();
  const statuses: ResolvedStatus[] = [];
  const read = newStatusRead(options);
  const registered = registryLookup();

  const batch = read.options.reconcile ? options.batch === true : options.batch === "preview";
  const prepared = batch && recorded.length > 1 && !isDebug()
    ? prepareReads(recorded, read) : undefined;
  const exactNames = new Set<string>();
  const namesByCase = new Map<string, string>();
  for (const projectName of recorded) {
    const { file, warned } = prepared ? readBatchRecord(projectName, "resolve") : { file: readRecordFile(projectName), warned: false };
    if (file.kind === "absent") continue;
    exactNames.add(projectName);
    namesByCase.set(projectName.toLowerCase(), projectName);
    if (file.kind === "record") statuses.push(prepared?.({ name: projectName, record: file.record, warned }) ?? read.resolveRecord(file.record.project, file.record, []));
    else statuses.push(...unreadableRows(projectName, file, registered));
  }
  for (const projectName of launchDirProjects) {
    if (exactNames.has(projectName)) continue;
    // The first launch's directory can retain a different case from the record on a case-insensitive volume.
    const candidate = namesByCase.get(projectName.toLowerCase());
    if (candidate && matchesLaunchProject(projectName, candidate)) continue;
    statuses.push(...unverifiedLaunchRows(projectName, read));
  }
  return statuses.sort(compareStatuses);
}

/** D6: restored sorts after active and before partial; stopped and unknown tie (then newest first). */
const STATE_RANK: Record<WorkspaceState, number> = { active: 0, restored: 1, partial: 2, stopped: 3, unknown: 3 };

function newestFirst(a: { startedAt: string }, b: { startedAt: string }): number {
  return Date.parse(b.startedAt) - Date.parse(a.startedAt);
}

/** The order of readAllStatuses: live first (active, then restored, then partial; newest first), then the rest (newest first). */
export function compareStatuses(a: Pick<ResolvedStatus, "state" | "startedAt">, b: Pick<ResolvedStatus, "state" | "startedAt">): number {
  const byState = STATE_RANK[a.state] - STATE_RANK[b.state];
  return byState || newestFirst(a, b);
}

// --- Git ---

export async function getGitBranch(directory: string, deadline?: number): Promise<string | null> {
  // AR-M1 #603: use shared gitOutput helper from utils.ts
  try {
    return (await gitOutput(directory, ["rev-parse", "--abbrev-ref", "HEAD"], { deadline })) || null;
  } catch {
    return null;
  }
}
