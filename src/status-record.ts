import { accessSync, constants, existsSync, lstatSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import type { Dirent } from "node:fs";
import { dirname, join } from "node:path";
import { CONFIG_DIR, STATUS_DIR } from "./paths.js";
import { assertDirectoryPlace, debugLog, atomicWrite, getErrorMessage, confinedPath, matchesProjectEntry, readRegularFile } from "./utils.js";
import { escapeControlChars, isDisplaySafe } from "./ui/sanitize.js";
import { shellQuote } from "./shell-escape.js";
import { lockObstacle, withFileLock } from "./file-lock.js";
import { recordedDirectoryConflict, sameProjectDirectory } from "./project-directory.js";
import { isLaunchId, isPaneNameList, launchArtifactPaths, listLaunchManifests, processStartedAt } from "./launch-identity.js";
import type { LaunchFileSet, LaunchManifest } from "./launch-identity.js";
import { isBackendId } from "./backend-detect.js";
import type { BackendId } from "./backend-detect.js";
import { asRecord, parseRexIdentity } from "./backends/rex/types.js";
import type { RexIdentity } from "./backends/rex/types.js";
import { parseNativeMetadata } from "./backends/ghostty/pane-inventory.js";
import type { NativeMetadata } from "./backends/ghostty/pane-inventory.js";
import type { ResolvedStatus, StatusRow } from "./status.js";

/**
 * The status record layer: the shared record `status/<project>.json`, its parser, the locked
 * write protocol (plan P12) and the Ghostty sidecar liveness. No probes, no Rex calls, no
 * imports from the Rex backend beyond the identity type, so the Rex modules can depend on it
 * without a cycle; `status.ts` is the reader built on top.
 */
// --- Types ---

/** Fields every status record carries, whatever its backend. */
interface WorkspaceStatusFields {
  /** Registered project name or directory basename */
  project: string;
  /** Absolute path to project directory */
  directory: string;
  /** PID recorded at launch (informational; root-shell PID sidecar drives liveness) */
  pid: number;
  /** ISO 8601 timestamp of workspace launch */
  startedAt: string;
  /** Layout used (preset name or "custom") */
  layout: string;
  /** Pane names in the workspace */
  panes: string[];
  /** Source of this status entry */
  source: "summon";
  /** Schema version for future compatibility */
  version: 1;
  /** Launch generation (UUID v4, plan P12); absent on records written before per-launch ownership. */
  launchId?: string;
  /** Set by lifecycle reconciliation once the workspace ended; absent while live. */
  endedAt?: string;
}

/** A Ghostty record; `backend` is absent on records written before the Rex backend (plan P6). */
export interface GhosttyWorkspaceStatus extends WorkspaceStatusFields {
  backend?: "ghostty";
  /** Exact surface-lifetime native identity; optional for legacy launches. */
  native?: NativeMetadata;
  rex?: undefined;
}

/** The verified predecessor's files, retained when the manifest or root receipt cannot identify them on retry. */
export interface PendingPredecessor {
  project: string;
  launchId: string;
  paneOrder: string[];
}

/** A Rex record with its exact identity (plan P16). */
export interface RexWorkspaceStatus extends WorkspaceStatusFields {
  backend: "rex";
  rex: RexIdentity;
  pendingPredecessor?: PendingPredecessor;
  /** The panes that an adopted, interrupted restart did not start: their setup files hold the workspace environment, and a later read removes any that stayed (`pendingSetupFiles`). */
  pendingSetups?: string[];
  native?: undefined;
}

/**
 * A Rex record without an identity: the parser discarded an invalid one, or none was stored. Every reader treats it
 * as `unknown` (`rexIdentityMissing`, plan P10). It is the record as stored (`backend: "rex"`, no `rex` field), so a
 * rewrite of it is byte-identical; no marker field is added.
 */
export interface UnidentifiedRexWorkspaceStatus extends WorkspaceStatusFields {
  backend: "rex";
  rex?: undefined;
  native?: undefined;
}

/**
 * The status record in memory (AR-L2): the backend decides which identity a record may carry, so `native` (Ghostty)
 * and `rex` never appear together. The JSON on disk is unchanged (schema version 1).
 */
export type WorkspaceStatus = GhosttyWorkspaceStatus | RexWorkspaceStatus | UnidentifiedRexWorkspaceStatus;

/**
 * `partial`: a Rex session whose root pane closed while other recorded panes live (plan P10). `restored` (D6): a Rex
 * session brought back after a server restart, its commands and cleanup trap not running.
 */
export type WorkspaceState = "active" | "partial" | "restored" | "stopped" | "unknown";

/** The one reason every reader gives for a Rex record whose identity the parser discarded (plan P10). */
export function rexIdentityMissing(project: string): string {
  return `the record has no Rex identity; run summon ${project} --new-window to relaunch`;
}

/** An absolute, display-safe directory a fix can name; undefined otherwise. */
export function usableDirectory(directory: string | undefined): string | undefined {
  return isDisplaySafe(directory) && directory.startsWith("/") ? directory : undefined;
}

/**
 * The registry's entries as config.ts `readKVFromString` reads them (CRLF normalized, `#` lines skipped after
 * trimStart, split on the first `=`, key and value trimmed, the last duplicate wins), without its warnings. Exported
 * for the parity test only: a status read must not load config.ts (the monitor child reads every 3 s).
 */
export function parseRegistry(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of content.trim().replace(/\r\n?/g, "\n").split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx !== -1) map.set(line.slice(0, idx).trim(), line.slice(idx + 1).trim());
  }
  return map;
}

/**
 * WB M3: the registry's entries; undefined when it is missing or cannot be read (never warns or throws). As config.ts
 * reads it: a regular file of at most 1 MiB, never a FIFO or device (`readRegularFile`, SE-L1).
 */
function readRegistry(): Map<string, string> | undefined {
  // config.ts PROJECTS_FILE and MAX_CONFIG_FILE_BYTES are the source of this path and cap (not imported: see parseRegistry).
  try {
    return parseRegistry(readRegularFile(join(CONFIG_DIR, "projects")));
  } catch {
    return undefined;
  }
}

/** WB M3: a project's registered directory, from at most one registry read per returned function (one status read). */
export function registryLookup(): (project: string) => string | undefined {
  let registry: Map<string, string> | undefined | null = null;
  return (project) => {
    if (registry === null) registry = readRegistry();
    return registry?.get(project);
  };
}

/**
 * BE-L1: the reason given for a project whose record file exists but does not parse (invalid JSON, a failed shape
 * check, a newer schema). A launch replaces it ("replace"); no other write treats it as absent. With the recorded
 * directory the fix is `summon <directory>`, which works whether or not the project is registered (a registered
 * directory launches under its registered name). A recorded directory that is not an absolute, display-safe path is
 * left out; the registered one takes its place when it is usable (WB M3), else the fix names the project. No launch can
 * replace a directory in the place of the record: that one must be moved.
 */
export function recordUnreadable(project: string, directory?: string, registered: (project: string) => string | undefined = registryLookup()): string {
  if (statusDirProblem() !== undefined) return `record unreadable; ${shellQuote(STATUS_DIR)} is not a directory, move it away`;
  if (statusDirDenied() !== undefined) return `record unreadable; fix the permissions of ${shellQuote(STATUS_DIR)}`;
  const inTheWay = recordDirectoryInTheWay(project);
  if (inTheWay !== undefined) return `record unreadable; move the directory ${shellQuote(inTheWay)} away`;
  const fix = usableDirectory(directory) ?? usableDirectory(registered(project));
  return fix !== undefined
    ? `record unreadable; run summon ${shellQuote(fix)} to replace it`
    : `record unreadable; launch ${project} again to replace it`;
}

/**
 * What can settle an `unknown` workspace (BE-L1): Rex (its server or app), a launch that replaces an unreadable record
 * (the reason names that launch), the review of a launch that never confirmed its session, or none of them.
 */
export type UnknownCause = "rex" | "record-unreadable" | "unverified-launch" | "other";

/** The one wording every consumer prints for an `unknown` workspace (plan P10); the advice fits the cause. */
export function unverifiedMessage(project: string, reason: string | undefined, cause: UnknownCause): string {
  const what = `[${project}] could not be verified: ${reason ?? "no liveness information"}.`;
  if (cause === "record-unreadable") return what;
  // The review names the sessions that can be its own and gives the command that ends it, as the launch's own refusal does.
  if (cause === "unverified-launch") return `${what} Wait for startup and retry. If it stays, run summon clean ${project} --orphans to see what is left of it.`;
  return cause === "rex" ? `${what} Open the Rex app and retry, or run summon doctor.` : `${what} Run summon doctor.`;
}

/** Rex: recorded panes whose block is not known yet (the pane file had not appeared when last looked). */
export function unverifiedPanes(record: WorkspaceStatus): number {
  return record.panes.length - (record.rex?.blocks.length ?? 0);
}

/**
 * States with a live workspace to focus or count (plan P10 reader rules). D6 (plan R2): a `restored` session exists and
 * must never be replaced or adopted over silently, so it counts as live here; it has no uptime and no running commands.
 */
export function isLiveState(state: WorkspaceState): boolean {
  return state === "active" || state === "partial" || state === "restored";
}

/** Live states whose launch's commands run: what "N active" counts and what has an uptime (D6: not `restored`). */
export function isRunningState(state: WorkspaceState): boolean {
  return state === "active" || state === "partial";
}

/** Milliseconds since `startedAt` while the launch runs; null for any other state (a `restored` one too) or an unreadable timestamp. */
export function liveUptime(state: WorkspaceState, startedAt: string): number | null {
  const started = Date.parse(startedAt);
  return isRunningState(state) && !Number.isNaN(started) ? Date.now() - started : null;
}

/**
 * A row whose liveness could not be read: `unknown`, with the reason, what can settle it (BE-L1: the backend's own,
 * unless the caller names another, such as an unreadable record) and any notices carried so far.
 */
export function unknownRow(record: StatusRow, reason: string, notices: string[] = [], cause: UnknownCause = record.backend === "rex" ? "rex" : "other"): ResolvedStatus {
  return { ...record, state: "unknown", uptime: null, reason, cause, ...(notices.length > 0 ? { notices } : {}) };
}

/** Who may write the shared record (plan §3 "Status write protocol"). */
export type ConditionalRecordExpectation = { launchId: string | null } | { unreadable: true };
export type RecordExpectation = ConditionalRecordExpectation | "replace";

export type OwnedRecordOutcome = "written" | "unchanged" | "superseded";

export interface OwnedRecordResult {
  outcome: OwnedRecordOutcome;
  /** Errors thrown by `afterWrite`; collected, never rethrown. */
  afterErrors: Error[];
}

/** The record write itself failed (step B of the end-of-launch steps); other errors come from the lock or the action. */
export class RecordWriteError extends Error {}

class LaunchOwnershipError extends Error {}

/** @internal test hook: runs just before the status lock is taken. */
export const statusTestHooks: { beforeLock?: () => void; beforeWrite?: () => void; afterUnlock?: () => void } = {};

// --- Paths ---

function statusArtifactPath(projectName: string, extension: "json" | "active" | "pid" | "launch"): string {
  return confinedPath(STATUS_DIR, `${projectName}.${extension}`, "status");
}

function statusFilePath(projectName: string): string {
  return statusArtifactPath(projectName, "json");
}

/** The path of the project's record when a directory is in its place (a link to one is replaced by a write). A path that cannot be examined is no answer. */
function recordDirectoryInTheWay(projectName: string): string | undefined {
  const path = statusFilePath(projectName);
  try {
    return lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ? path : undefined;
  } catch {
    return undefined;
  }
}

/** Why STATUS_DIR cannot hold records, or undefined when it can or is not there yet. */
function statusDirProblem(): string | undefined {
  try { assertStatusDir(); } catch (error) { return getErrorMessage(error); }
  return undefined;
}

/** The error code when STATUS_DIR is there but no record can be written or opened in it; undefined when it can or is not there yet. */
function statusDirDenied(): string | undefined {
  try {
    if (existsSync(STATUS_DIR)) accessSync(STATUS_DIR, constants.W_OK | constants.X_OK);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code ?? "unknown";
  }
  return undefined;
}

/** The nearest existing directory that must take a new STATUS_DIR and cannot. */
function deniedParent(): string | undefined {
  let parent = dirname(STATUS_DIR);
  while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent);
  try { accessSync(parent, constants.W_OK | constants.X_OK); } catch { return parent; }
  return undefined;
}

/**
 * What would keep a launch from saving its status, found before it creates a workspace nobody could record: something
 * else in the place of the status directory, the record, its lock or the launch files. A dry run only looks; a real run
 * also removes a stale record lock, so one that cannot be removed is found as well. `launchFiles`: the launch cannot go
 * on without its own files (Rex: the manifest).
 */
export function statusObstacle(projectName: string, options: { dryRun: boolean; launchFiles?: boolean }): string | undefined {
  return statusDirObstacle()
    ?? (existsSync(STATUS_DIR) ? recordObstacle(projectName, options.launchFiles === true) ?? lockObstacle(`${statusFilePath(projectName)}.lock`, { recover: !options.dryRun }) : undefined);
}

/** What `statusObstacle` finds without the locks, for every project with files in the status directory (`summon doctor`). `launchFiles` as there. */
export function statusProblems(launchFiles: boolean): string[] {
  const directory = statusDirObstacle();
  if (directory !== undefined) return [directory];
  if (!existsSync(STATUS_DIR)) return [];
  const projects = new Set(readdirSync(STATUS_DIR).flatMap((name) => /^(.+)\.(?:json|launches)$/.exec(name)?.[1] ?? []));
  return [...projects].sort().flatMap((project) => recordObstacle(project, launchFiles) ?? []);
}

function statusDirObstacle(): string | undefined {
  const problem = statusDirProblem();
  if (problem !== undefined) return problem;
  const denied = statusDirDenied();
  if (denied !== undefined) return `the status directory ${STATUS_DIR} cannot be used (${denied}). Fix its permissions, then retry.`;
  if (!existsSync(STATUS_DIR)) {
    const parent = deniedParent();
    return parent === undefined ? undefined : `the status directory ${STATUS_DIR} cannot be created: ${parent} is not writable. Fix its permissions, then retry.`;
  }
  return undefined;
}

/**
 * The launch files cannot be reached, so nothing tells a running Rex workspace from one that Rex restored after a server
 * restart (`launchRestored`): the workspace reads active, and this says what that is worth.
 */
export function launchFilesUnreachable(projectName: string): string | undefined {
  const launches = confinedPath(STATUS_DIR, `${projectName}.launches`, "status");
  let why: string;
  try {
    assertDirectoryPlace(launches, `the launch files of [${projectName}]`);
    if (existsSync(launches)) accessSync(launches, constants.X_OK);
    return undefined;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    why = code === undefined ? getErrorMessage(error) : `the launch files of [${projectName}] in ${launches} cannot be used (${code}). Fix its permissions, then retry.`;
  }
  return `${why} Until then Summon cannot tell whether Rex restored the workspace without its commands.`;
}

function recordObstacle(projectName: string, launchFiles: boolean): string | undefined {
  const inTheWay = recordDirectoryInTheWay(projectName);
  if (inTheWay !== undefined) return `${inTheWay} is a directory, so the status of [${projectName}] cannot be saved. Move it away, then retry.`;
  const launches = confinedPath(STATUS_DIR, `${projectName}.launches`, "status");
  try {
    assertDirectoryPlace(launches, `the launch files of [${projectName}]`);
    // A directory that cannot be listed hides the launches in it: a second session could follow.
    if (launchFiles && existsSync(launches)) accessSync(launches, constants.R_OK | constants.W_OK | constants.X_OK);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === undefined) return getErrorMessage(error);
    if (launchFiles) return `the launch files of [${projectName}] in ${launches} cannot be used (${code}). Fix its permissions, then retry.`;
  }
  return undefined;
}

/**
 * A restore probes all recorded panes, waits up to 8 s for the root receipt, then probes and writes each side pane.
 * At up to 10 s per Rex call, total time grows with the layout and can exceed five minutes. The launch renews
 * its own token around each bounded Rex call. This bound measures time without progress, not total launch time.
 * A dead owner is recoverable immediately. A hung or suspended owner becomes recoverable after five minutes; one that
 * resumes later (the Mac slept during a call) goes on when nobody recovered its lock meanwhile, and stops when somebody did.
 */
export const LAUNCH_LOCK_STALE_MS = 5 * 60_000;

/** What the lock of the Ghostty launch script is named after: one for all projects. No project has this name. */
export const GHOSTTY_LAUNCHES = ".ghostty";

/** The stale bound of a lock directory under the config directory: a Rex launch lock's own, else the shared STALE_LOCK_MS. */
export function lockStaleBound(directory: string): number | undefined {
  return directory.endsWith(".launch.lock") && !directory.endsWith(`/${GHOSTTY_LAUNCHES}.launch.lock`) ? LAUNCH_LOCK_STALE_MS : undefined;
}

/** STATUS_DIR is there and is no directory: every record read and write needs it, so the message says what to do. */
export function assertStatusDir(): void {
  assertDirectoryPlace(STATUS_DIR, "its status records");
}

/** What is in STATUS_DIR. One that cannot be listed hides workspaces, so the message says what to do. */
export function listStatusDir(): Dirent[] {
  try {
    return readdirSync(STATUS_DIR, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EACCES" && code !== "EPERM") throw error;
    throw new Error(`the status directory ${STATUS_DIR} cannot be read (${code}). Fix its permissions, then retry.`, { cause: error });
  }
}

function makeStatusDir(): void {
  assertStatusDir();
  mkdirSync(STATUS_DIR, { recursive: true, mode: 0o700 });
}

/**
 * BE-L1: the file a backend's per-project launch lock is named after (`<project>.launch.lock/` once held), distinct
 * from the record lock (`<project>.json.lock/`). Only writers need the status directory created.
 */
export function launchLockFile(projectName: string, options: { readOnly?: boolean } = {}): string {
  if (!options.readOnly) makeStatusDir();
  return statusArtifactPath(projectName, "launch");
}

function markerFilePath(projectName: string): string {
  return statusArtifactPath(projectName, "active");
}

function pidFilePath(projectName: string): string {
  return statusArtifactPath(projectName, "pid");
}

// --- Write ---

/**
 * BE-L1: the record file as a reader finds it: a parsed record, no file, or a file that does not parse
 * (`modifiedAt` is its modification time, for ordering, the epoch when it cannot be read either; `directory` is the
 * raw `directory` string of a JSON object, unvalidated, for the fix hint only).
 */
export type RecordFile =
  | { kind: "record"; record: WorkspaceStatus }
  | { kind: "absent" }
  | { kind: "unreadable"; modifiedAt: string; directory?: string };

/** Read the record file as JSON only: no liveness, no probes, no side effects. */
export function readRecordFile(projectName: string): RecordFile {
  return loadRecord(projectName);
}

/** Only the second pass emits diagnostics. A warning on either pass requires ordinary resolution. */
export function readBatchRecord(projectName: string, pass: "prepare" | "resolve") {
  let warned = false;
  const file = loadRecord(projectName, line => {
    warned = true;
    if (pass === "resolve") warnOnce(line);
  });
  return { file, warned };
}

function loadRecord(projectName: string, diagnostic?: (line: string) => void): RecordFile {
  const filePath = statusFilePath(projectName);
  const unreadable = (data?: unknown): RecordFile => {
    let modifiedAt = new Date(0).toISOString();
    try { modifiedAt = statSync(filePath).mtime.toISOString(); } catch { /* keep the epoch */ }
    const directory = typeof data === "object" && data !== null ? (data as Record<string, unknown>)["directory"] : undefined;
    return { kind: "unreadable", modifiedAt, ...(typeof directory === "string" ? { directory } : {}) };
  };
  let raw: string;
  try {
    raw = readRegularFile(filePath);
  } catch (error) {
    // A status directory whose link leads nowhere is not a project without a record.
    return (error as NodeJS.ErrnoException).code === "ENOENT" && statusDirProblem() === undefined ? { kind: "absent" } : unreadable();
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return unreadable();
  }
  const record = parseRecord(data, filePath, diagnostic);
  return record && matchesProjectEntry(projectName, record.project, filePath, ".json") ? { kind: "record", record } : unreadable(data);
}

/** The record of a record file as `readRecordFile` gives it, or null when there is none or it does not parse. */
export function recordOf(file: RecordFile): WorkspaceStatus | null {
  return file.kind === "record" ? file.record : null;
}

/** The parsed record, or null when there is none or it does not parse (`readRecordFile` tells the two apart). */
export function readStatusRecord(projectName: string): WorkspaceStatus | null {
  return recordOf(readRecordFile(projectName));
}

/**
 * BE-L1: what a command that needs the record (`focus`, `inspect`, `title`, `clean`) says when the record file exists
 * but does not parse: the `unknown` row a status read lists, with its fix. Undefined when the file parses or is absent.
 */
export function unreadableRecordMessage(project: string, file: RecordFile): string | undefined {
  return file.kind === "unreadable" ? unverifiedMessage(project, recordUnreadable(project, file.directory), "record-unreadable") : undefined;
}

/**
 * Known issue S3 (v2.3.3): on a case-insensitive volume, names that differ only in letter case share one record file.
 * When `project`, as typed, is registered to another directory than the record it finds, the record is another
 * project's: the refusal for a command that would act on it. Another spelling of one project is not refused. Without a
 * record, the launches directory, shared in the same way, decides: the launches in it all belong to another name.
 */
export function namesakeConflict(project: string, record: Pick<WorkspaceStatus, "project" | "directory"> | null): string | undefined {
  const found = record ? [record] : listLaunchManifests(project);
  const owner = found[0];
  if (!owner || found.some((launch) => launch.project === project)) return undefined;
  const directory = registryLookup()(project);
  return directory === undefined ? undefined : recordedDirectoryConflict(owner.project, owner.directory, directory);
}

type LaunchOrigin = Pick<LaunchManifest, "project" | "directory">;

/**
 * Known issues S4 (v2.3.6): the project a launch found in `project`'s launches directory belongs to. On a
 * case-insensitive volume, names that differ only in letter case share that directory. The launch is `project`'s when
 * its manifest spells the name as given, or when it ran in the project's directory (a registration changed the spelling
 * since). Otherwise it keeps the name in its manifest. `directory`: the project's own directory when it has one, the
 * target of a launch or else the registered directory.
 */
export function launchOwner(project: string, launch: LaunchOrigin, directory: string | undefined): string {
  if (launch.project === project) return project;
  return directory !== undefined && sameProjectDirectory(launch.directory, directory) ? project : launch.project;
}

/**
 * The directory of `project` for `launchOwner` outside a launch: the registered one, else the one of the record the
 * name reads (a name that is not registered is another spelling of that record's project, as `namesakeConflict` has it).
 */
export function ownDirectory(project: string, record: Pick<WorkspaceStatus, "directory"> | null): string | undefined {
  return registryLookup()(project) ?? record?.directory;
}

/** Whether a launch found in a project's launches directory is that project's own (`launchOwnership`). */
export type LaunchOwnership = (launch: LaunchOrigin) => boolean;

/**
 * The rule that says which of the launches in `project`'s launches directory a command about `project` may adopt, review
 * or remove: its own by `launchOwner`. A name without a directory (not registered, no record) that spells none of the
 * launches found is another spelling of their project, and all of them are its own. The rule is decided once, from the
 * launches found now: a command keeps it while it adopts and removes, so a removal cannot change whose launches the
 * rest of the command handles.
 */
export function launchOwnership(project: string, launches: readonly LaunchOrigin[], directory: string | undefined): LaunchOwnership {
  const owns: LaunchOwnership = (launch) => launchOwner(project, launch, directory) === project;
  return directory === undefined && !launches.some(owns) ? () => true : owns;
}

/**
 * Locked, expectation-checked record write (plan P12, §3 "Status write protocol").
 *
 * Inside `withFileLock(<project>.json)`: read the current record, compare it with the
 * caller's expectation, run `action` (which may write side files and returns the record to
 * publish, or null to leave it unchanged), write atomically, then run `afterWrite` for
 * idempotent cleanup. An expectation mismatch returns "superseded" and runs nothing.
 *
 * - `{ launchId: null }` requires that NO record file exists (a legacy record is present).
 * - `{ launchId: g }` requires a record whose `launchId` is g (a legacy record never matches).
 * - `{ unreadable: true }` lets a launch recover only while no readable record exists: the file is still unreadable,
 *   or it was deleted meanwhile (nobody has published yet, V2). A readable record supersedes.
 * - `"replace"` is for user-initiated launches only: it always publishes.
 *
 * `onWriteFailure` runs under the same lock when the record write itself fails, before
 * `RecordWriteError` is thrown: the file it sees is the record observed under this lock, so cleanup
 * done there can never touch a record another process publishes after the lock is released.
 */
export function withOwnedRecord(
  projectName: string,
  expectation: RecordExpectation,
  action: (current: WorkspaceStatus | null) => WorkspaceStatus | null,
  afterWrite?: (outcome: "written" | "unchanged", record: WorkspaceStatus | null) => void,
  onWriteFailure?: () => void,
  beforeRename?: () => void,
): OwnedRecordResult {
  const file = statusFilePath(projectName);
  makeStatusDir();
  statusTestHooks.beforeLock?.();
  try {
    return withFileLock(file, "status record", () => {
      const observed = readRecordFile(projectName);
      const current = recordOf(observed);
      if (expectation !== "replace") {
        const matches = "unreadable" in expectation
          ? observed.kind === "unreadable" || observed.kind === "absent"
          : expectation.launchId === null ? observed.kind === "absent" : current?.launchId === expectation.launchId;
        if (!matches) return { outcome: "superseded", afterErrors: [] };
      }
      const next = action(current);
      let outcome: "written" | "unchanged";
      if (next === null) {
        outcome = "unchanged";
      } else {
        try {
          statusTestHooks.beforeWrite?.();
          atomicWrite(file, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 }, beforeRename);
        } catch (error) {
          if (error instanceof LaunchOwnershipError) throw error;
          onWriteFailure?.();
          throw new RecordWriteError(error instanceof Error ? error.message : String(error));
        }
        outcome = "written";
      }
      const afterErrors: Error[] = [];
      if (afterWrite) {
        try {
          afterWrite(outcome, next ?? current);
        } catch (error) {
          afterErrors.push(error instanceof Error ? error : new Error(String(error)));
        }
      }
      return { outcome, afterErrors };
    });
  } finally {
    statusTestHooks.afterUnlock?.();
  }
}

/**
 * Publish a launch's record (expectation "replace": a user-initiated launch always wins).
 * Liveness artifacts (.active marker, .pid sidecar) are created by the root shell bootstrap
 * after the pid is durable (see bootstrapLine in src/launch-identity.ts). Node never writes
 * the marker; this eliminates a launch-window race where a concurrent reader would observe
 * marker-without-pid and GC both artifacts. (2026-04-19 audit #2.)
 */
export function writeStatus(status: WorkspaceStatus): void {
  withOwnedRecord(status.project, "replace", () => status);
}

let publishFailure = "";

/** Why the last `publishStatus` of this process did not save the record. */
export function publishFailureReason(): string {
  return publishFailure;
}

export type PublishOutcome = "published" | "discarded" | "unsaved";

/**
 * `writeStatus` for the launcher: when the write itself fails, the record observed under the same
 * lock is discarded there (stale metadata must not target an older workspace, Phase 1), and a
 * record another launch publishes once the lock is released is never touched. `unsaved` means the
 * lock could not be taken or the discard failed: previous metadata may remain. A lost Rex launch
 * lock aborts publication before replacing or discarding a newer record. `publishFailureReason` tells why a write failed.
 */
export function publishStatus(status: WorkspaceStatus, verifyOwnership?: () => void): PublishOutcome {
  const checkOwner = () => {
    try {
      verifyOwnership?.();
    } catch (cause) {
      throw new LaunchOwnershipError(`Could not confirm the launch lock for ${status.project}. Run summon status before retrying.`, { cause });
    }
  };
  let discarded = false;
  try {
    withOwnedRecord(status.project, "replace", () => status, undefined, () => {
      checkOwner();
      discarded = unlinkIgnoringMissing(statusFilePath(status.project));
    }, checkOwner);
    return "published";
  } catch (error) {
    if (error instanceof LaunchOwnershipError) throw error;
    checkOwner();
    publishFailure = getErrorMessage(error);
    return discarded ? "discarded" : "unsaved";
  }
}

/** Remove files, tolerating absent ones; returns `path: reason` for every other failure. */
function removeFiles(files: readonly string[]): string[] {
  const failures: string[] = [];
  for (const file of files) {
    try {
      unlinkSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failures.push(`${file}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return failures;
}

export interface LaunchRemoval {
  /** Every failure as `path: reason`; empty when everything went. */
  failures: string[];
  /** The root token when its own removal failed after the manifest went: inert, and no longer discoverable by a retry. */
  stranded?: string;
}

/**
 * Remove a launch's files in steps, stopping at the first failure: the sidecars and other pane
 * files, then the manifest (discovery), then the root token (the proof of which session the launch
 * created). A partial removal thus keeps what a retry (`summon clean --orphans`, the next status
 * read) needs to verify the session again and finish. The one stray it can leave is a token whose
 * own removal failed after the manifest went (`stranded`): nothing reads it, and no retry finds it.
 */
export function removeLaunchFileSet(files: LaunchFileSet): LaunchRemoval {
  const others = removeFiles([...files.liveness, ...files.panes]);
  if (others.length > 0) return { failures: others };
  if (files.manifest) {
    const manifest = removeFiles([files.manifest]);
    if (manifest.length > 0) return { failures: manifest };
  }
  if (files.token) {
    const token = removeFiles([files.token]);
    if (token.length > 0) return { failures: token, ...(files.manifest ? { stranded: files.token } : {}) };
  }
  return { failures: [] };
}

export type OwnedLaunchRemoval = { outcome: "superseded" } | ({ outcome: "removed"; recordNotice?: string } & LaunchRemoval);

/** The setup files that the adoption of an interrupted restart could not remove. No other launch may lose one: a slow shell can be about to read it. */
export function pendingSetupFiles(record: WorkspaceStatus | null): string[] {
  if (!record?.rex || !record.launchId || !record.pendingSetups) return [];
  return record.pendingSetups.map(launchArtifactPaths(record.project, record.launchId).paneSetup).filter(existsSync);
}

/** Remove only the supplied files, while the status record still belongs to the expected generation. */
export function removeOwnedLaunchFiles(project: string, expected: RecordExpectation, files: LaunchFileSet, predecessorId?: string): OwnedLaunchRemoval {
  let removal: LaunchRemoval = { failures: [] };
  try {
    const { outcome } = withOwnedRecord(project, expected, (current) => {
      removal = removeLaunchFileSet(files);
      if (removal.failures.length || !current?.rex || !current.pendingPredecessor || current.pendingPredecessor.launchId !== predecessorId) return null;
      const { pendingPredecessor: _completed, ...updated } = current;
      return updated;
    });
    if (outcome === "superseded") return { outcome };
  } catch (error) {
    if (error instanceof RecordWriteError && predecessorId) {
      return { outcome: "removed", ...removal, recordNotice: `removed the files of earlier launch ${predecessorId}, but could not clear its pending cleanup in the status record: ${error.message}; summon status retries it` };
    }
    removal.failures.push(error instanceof Error ? error.message : String(error));
  }
  return { outcome: "removed", ...removal };
}

export function unlinkIgnoringMissing(path: string): boolean {
  try { unlinkSync(path); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
}

// --- Read ---

/** A pid file: the process, and on a second line its start time when Summon wrote the file (`writeResumedRoot`). */
function readPidFile(path: string): { pid: number; startedAt?: string } | null {
  try {
    const [first = "", second] = readRegularFile(path).trim().split("\n");
    const pid = Number.parseInt(first, 10);
    return Number.isInteger(pid) && pid > 0 ? { pid, ...(second ? { startedAt: second } : {}) } : null;
  } catch {
    return null;
  }
}

/** Something is at the marker's path, or nobody can tell, and it is not a file that can be read (`readRegularFile`). */
function unreadableMarker(path: string): boolean {
  try {
    if (!lstatSync(path, { throwIfNoEntry: false })) return false;
    readRegularFile(path);
    return false;
  } catch {
    return true;
  }
}

export type LaunchLiveness = "alive" | "dead" | "unknown";

/** D6: how long a relaunch's typed root line may take to run before the launch counts as not restarted. */
export const RESTART_GRACE_MS = 10_000;

/**
 * D6 (plan R1): a launch that Rex restored after a server restart. The root pane's bootstrap writes the `.pid` and the
 * `.active` marker, then (same `&&` chain) the root pane's receipt; the cleanup trap removes only the markers. So the
 * receipt without live markers means the launch's shell ran and has stopped. A root pane whose program Rex resumed has
 * no trap: its markers stay and name a process that is gone. Local files alone cannot distinguish startup from a
 * restore before the first receipt. Rex checks the original server instance separately for eligible direct creates.
 * A relaunch whose typed root line never ran (it reached a script or a program, not the shell) keeps its root setup
 * file, which removes itself first thing when it runs: older than `RESTART_GRACE_MS`, the restart did not happen, and
 * the session still holds the restored shells, so it reads restored again and `summon <project>` retries.
 */
export function launchRestored(projectName: string, launchId: string, rootPane: string, now = Date.now()): boolean {
  if (launchLiveness(projectName, launchId) === "alive") return false;
  const paths = launchArtifactPaths(projectName, launchId);
  // The cleanup trap removes both markers, whatever they are. A marker in place that cannot be read as one (a named
  // pipe, a directory) says nothing about a stop, so the running workspace is not called restored.
  if (unreadableMarker(paths.pid) || unreadableMarker(paths.active)) return false;
  if (existsSync(paths.pane(rootPane).file)) return true;
  try {
    return now - statSync(paths.paneSetup(rootPane)).mtimeMs > RESTART_GRACE_MS;
  } catch {
    return false;
  }
}

/**
 * Liveness of a launch from its own sidecars: `alive` when its `.active` names it and its `.pid` is
 * alive (what a record needs to count as active); `dead` when its `.pid` names a process that is
 * not alive (what a sweep needs before removing anything); `unknown` otherwise, which covers an
 * unreadable pid file and the bootstrap window between the pid and marker writes. A pid file with a
 * start time names one process: a live process that started at another time is not it, so the launch is `dead`.
 */
export function launchLiveness(projectName: string, launchId: string, startOf: (pid: number) => string | undefined = processStartedAt): LaunchLiveness {
  const paths = launchArtifactPaths(projectName, launchId);
  const root = readPidFile(paths.pid);
  if (root === null) return "unknown";
  if (!isPidAlive(root.pid)) return "dead";
  if (root.startedAt !== undefined && (startOf(root.pid) ?? root.startedAt) !== root.startedAt) return "dead";
  let marker: string | undefined;
  try {
    marker = readRegularFile(paths.active).trim();
  } catch {
    marker = undefined;
  }
  return marker === launchId ? "alive" : "unknown";
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "EPERM") {
      return true;
    }
    return false;
  }
}


/** Ghostty liveness from the sidecars: a record with a launch id reads only its own per-launch files (P12). */
export function ghosttyLiveness(projectName: string, status: WorkspaceStatus): "active" | "stopped" {
  if (status.launchId) return launchLiveness(projectName, status.launchId) === "alive" ? "active" : "stopped";
  const markerExists = existsSync(markerFilePath(projectName));
  const shell = readPidFile(pidFilePath(projectName));
  return markerExists && shell !== null && isPidAlive(shell.pid) ? "active" : "stopped";
}

/**
 * Validates the raw JSON parsed from a status file. Returns a typed WorkspaceStatus
 * if all required fields have the correct types, or null if the shape is invalid.
 * `file` is the record's path; every warning names it (BE-L3), escaped.
 */
export function parseWorkspaceStatus(raw: unknown, file = "status record"): WorkspaceStatus | null {
  return parseRecord(raw, file);
}

/** One command reads the same record several times; what is wrong with it is printed once. */
const printedWarnings = new Set<string>();
function warnOnce(line: string): void {
  if (printedWarnings.has(line)) return;
  printedWarnings.add(line);
  process.stderr.write(line);
}

function parseRecord(raw: unknown, file: string, diagnostic: (line: string) => void = warnOnce): WorkspaceStatus | null {
  if (typeof raw !== "object" || raw === null) return null;

  const d = raw as Record<string, unknown>;

  // BE-M2 #491: gracefully handle future schema versions — warn and return null
  // BE-M5 #606: emit an unconditional stderr warning so users know to upgrade
  if (typeof d["version"] === "number" && d["version"] > 1) {
    diagnostic(`summon: warning: ${escapeControlChars(file)} was written by a newer summon; upgrade to read it\n`);
    debugLog(`parseWorkspaceStatus: unrecognised future schema version ${d["version"]}; returning null`);
    return null;
  }
  if (d["version"] !== 1) return null;
  if (d["source"] !== "summon") return null;
  if (typeof d["project"] !== "string") return null;
  if (typeof d["directory"] !== "string") return null;
  if (typeof d["pid"] !== "number") return null;
  if (typeof d["startedAt"] !== "string") return null;
  if (typeof d["layout"] !== "string") return null;
  if (!Array.isArray(d["panes"])) return null;

  // Every pane element must be a pane identifier (BE-M5 #379, BE-L3: never a path that names another launch's file).
  // Otherwise the record keeps empty panes rather than being rejected.
  const validPanes = isPaneNameList(d["panes"]) ? d["panes"] : [];

  // The path is escaped only when a warning is printed (BE-L3).
  const warn = (message: string) => diagnostic(`summon: warning: ${escapeControlChars(file)}: ${message}\n`);

  let launchId: string | undefined;
  if (d["launchId"] !== undefined) {
    if (isLaunchId(d["launchId"])) launchId = d["launchId"];
    else warn("invalid launch id discarded; liveness falls back to the legacy markers.");
  }

  let backend: BackendId | undefined;
  if (d["backend"] !== undefined) {
    if (isBackendId(d["backend"])) backend = d["backend"];
    else warn(`unknown backend ${JSON.stringify(d["backend"])} discarded; treating the workspace as Ghostty.`);
  }
  let native = parseNativeMetadata(d["native"]);
  if (d["native"] !== undefined && !native) warn("invalid native identity discarded; inspect or explicitly relaunch to capture exact targets.");

  let rex: RexIdentity | undefined;
  if (d["rex"] !== undefined) {
    rex = parseRexIdentity(d["rex"], validPanes);
    if (!rex) warn("invalid Rex identity discarded; relaunch to capture exact targets.");
  }

  // `native` (Ghostty) and `rex` are mutually exclusive: the backend (absent = Ghostty) decides which one is kept.
  if (backend === "rex" && native) {
    warn("native Ghostty identity discarded on a Rex record.");
    native = undefined;
  }
  if (backend !== "rex" && rex) {
    warn("Rex identity discarded on a Ghostty record.");
    rex = undefined;
  }

  let endedAt: string | undefined;
  if (d["endedAt"] !== undefined) {
    if (typeof d["endedAt"] === "string" && !Number.isNaN(Date.parse(d["endedAt"]))) endedAt = d["endedAt"];
    else debugLog("parseWorkspaceStatus: invalid endedAt discarded");
  }

  // BE-L3 #514: reconstruct explicitly from validated fields — no unknown keys leak through.
  // The key order is the one this parser has always produced, so a rewrite of a parsed record is byte-identical.
  const fields = {
    project: d["project"] as string,
    directory: d["directory"] as string,
    pid: d["pid"] as number,
    startedAt: d["startedAt"] as string,
    layout: d["layout"] as string,
    panes: validPanes,
    source: "summon" as const,
    version: 1 as const,
  };
  const tail = { ...(launchId ? { launchId } : {}) };
  const ended = { ...(endedAt ? { endedAt } : {}) };
  if (backend === "rex") {
    const pending = asRecord(d["pendingPredecessor"]);
    const setups = d["pendingSetups"];
    const predecessor = rex && launchId && pending?.["project"] === fields.project && isLaunchId(pending["launchId"])
      && pending["launchId"] !== launchId && isPaneNameList(pending["paneOrder"]) && pending["paneOrder"].length > 0
      ? { project: fields.project, launchId: pending["launchId"], paneOrder: pending["paneOrder"] } : undefined;
    return { ...fields, ...tail, backend, ...(rex ? { rex } : {}), ...(predecessor ? { pendingPredecessor: predecessor } : {}), ...(rex && launchId && isPaneNameList(setups) && setups.length > 0 ? { pendingSetups: setups } : {}), ...ended };
  }
  return { ...fields, ...(native ? { native } : {}), ...tail, ...(backend ? { backend } : {}), ...ended };
}
