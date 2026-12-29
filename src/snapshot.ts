import { existsSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { SNAPSHOTS_DIR } from "./paths.js";
import { SummonError } from "./errors.js";
import { MAX_STATE_FILE_BYTES, WORKING_TREE_QUERY, assertDirectoryPlace, directoryInTheWay, dirtyPaths, isBrokenLink, debugLog, atomicWrite, gitFailure, gitOutputSync, hasWorkingTree, confinedPath, readRegularFile } from "./utils.js";
import { dim, green } from "./ui/ansi.js";
import { warn } from "./ui/output.js";
import { escapeControlChars } from "./ui/sanitize.js";

// --- Types ---

export interface ContextSnapshot {
  project: string;
  directory: string;
  timestamp: string; // ISO 8601
  layout: string;
  git: {
    branch: string;
    dirty: string[];
    recentCommits: string[];
  };
  /** The launch whose end this snapshot captured; absent in a snapshot that the user saved. */
  launchId?: string;
  version: 1;
}

// --- Helpers ---

function snapshotPath(project: string): string {
  return confinedPath(SNAPSHOTS_DIR, `${project}.json`, "snapshot");
}

/** A missed Git observation cannot be reconstructed at the end of a launch. Storage failures are retryable. */
export class SnapshotUnavailable extends SummonError {}

const tooLarge = () => new SnapshotUnavailable(`Snapshot not saved. It exceeds the ${MAX_STATE_FILE_BYTES}-byte limit. Reduce the working tree or history output and retry.`);

/**
 * A non-repository returns null. A branch with no first commit returns undefined. `deadline` (a `performance.now()`
 * time) bounds the Git reads together; without it each has its own limit.
 */
export function collectSnapshot(project: string, directory: string, layout: string, deadline?: number): ContextSnapshot | null | undefined {
  // Git treats -C "" as the caller's working directory.
  if (!directory) throw new SnapshotUnavailable("Snapshot not saved. Specify a project directory with --dir and retry.");
  const unavailable = (field: string, error: unknown = {}) => gitFailure(error).kind === "too-large" ? tooLarge() : new SnapshotUnavailable(
    `Snapshot not saved. Could not read ${field} in ${escapeControlChars(directory)}. Check the directory and Git access, then retry.`,
  );
  const git = (args: string[], raw = false): string => gitOutputSync(directory, args, { raw, deadline });

  let head: string;
  try {
    head = git(["rev-parse", "--is-bare-repository", "--abbrev-ref", "HEAD"]);
  } catch (error) {
    if (gitFailure(error).kind === "no-repository") return null;
    if ((error as { status?: number }).status === 128) {
      // A branch without a commit has no HEAD to name; only `log` tells it from a damaged one.
      try {
        git(["log", "-1"]);
      } catch (logError) {
        if (gitFailure(logError).kind === "no-commits") return undefined;
      }
    }
    throw unavailable("the Git branch", error);
  }
  const [bare, branch] = head.split("\n");
  if (!branch) throw unavailable("the Git branch");

  let dirty: string[] = [];
  try {
    // A bare repository has no working tree, so nothing in it can be dirty.
    if (bare !== "true" || hasWorkingTree(git(["rev-parse", ...WORKING_TREE_QUERY]))) dirty = dirtyPaths(git(["status", "--porcelain=v1", "-z"], true));
  } catch (error) {
    throw unavailable("Git status", error);
  }
  let log: string;
  try {
    // An own format, without the user's signature, decoration, color and encoding settings.
    log = git(["log", "--no-show-signature", "--encoding=UTF-8", "--format=%h %s", "-3"]);
  } catch (error) {
    // In a bare repository without a commit HEAD has a name, so the first read passed.
    if (gitFailure(error).kind === "no-commits") return undefined;
    throw unavailable("Git history", error);
  }
  if (!log) throw unavailable("Git history");
  const recentCommits = log.split("\n").filter(Boolean);

  return {
    project,
    directory,
    timestamp: new Date().toISOString(),
    layout,
    git: { branch, dirty, recentCommits },
    version: 1,
  };
}

/** Write a snapshot file atomically. Takes no lock of its own. */
export function writeSnapshotFile(snapshot: ContextSnapshot): void {
  const bytes = JSON.stringify(snapshot, null, 2) + "\n";
  if (Buffer.byteLength(bytes) > MAX_STATE_FILE_BYTES) throw tooLarge();
  assertDirectoryPlace(SNAPSHOTS_DIR, "its snapshots");
  mkdirSync(SNAPSHOTS_DIR, { recursive: true, mode: 0o700 });
  atomicWrite(snapshotPath(snapshot.project), bytes, { mode: 0o600 });
}

export function saveSnapshot(project: string, directory: string, layout: string): ContextSnapshot | null | undefined {
  const snapshot = collectSnapshot(project, directory, layout);
  if (snapshot) writeSnapshotFile(snapshot);
  return snapshot;
}

/** A stored snapshot, also one of a newer Summon: its bytes and the few fields that decide what may replace it. */
export interface StoredSnapshot { bytes: string; timestamp: string; layout?: string; launchId?: string }

/** The stored snapshot, whatever became of its directory; undefined when there is none that can be read. Prints nothing. */
export function storedSnapshot(project: string): StoredSnapshot | undefined {
  const filePath = snapshotPath(project);
  let bytes: string;
  let data: Partial<Record<keyof ContextSnapshot, unknown>>;
  try {
    bytes = readRegularFile(filePath);
    data = JSON.parse(bytes) as typeof data;
    if (!(typeof data.version === "number" && data.version > 1) && !parseContextSnapshot(data)) return undefined;
  } catch {
    return undefined;
  }
  const { timestamp, layout, launchId } = data;
  if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp))) return undefined;
  return { bytes, timestamp, ...(typeof layout === "string" ? { layout } : {}), ...(typeof launchId === "string" ? { launchId } : {}) };
}

/**
 * Write what was collected for launch `launchId`, which ended. The Git reads take time, so a snapshot stored after they
 * began (`before` is `storedSnapshot` from that moment) can know a later state: it is kept and returned. The content
 * decides, so equal timestamps and a changed clock do not matter; one that cannot be read is replaced. Callers run it
 * inside `withOwnedRecord`.
 */
export function writeLaunchSnapshot(snapshot: ContextSnapshot, launchId: string, before: StoredSnapshot | undefined): StoredSnapshot | undefined {
  const stored = storedSnapshot(snapshot.project);
  if (stored && stored.bytes !== before?.bytes) return stored;
  writeSnapshotFile({ ...snapshot, launchId });
  return undefined;
}

export function readSnapshot(project: string, options: { strict?: boolean } = {}): ContextSnapshot | null {
  const filePath = snapshotPath(project);
  const unreadable = (): null => {
    if (options.strict) throw new SummonError(`Cannot read the saved snapshot for ${project}. Restore the file or save the current state from the project directory with summon snapshot save ${project}.`);
    return null;
  };
  if (options.strict) assertDirectoryPlace(SNAPSHOTS_DIR, "its snapshots");
  let data: unknown;
  try {
    data = JSON.parse(readRegularFile(filePath));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && !isBrokenLink(filePath)) return null;
    return unreadable();
  }

  const snapshot = parseContextSnapshot(data, options.strict);
  if (!snapshot || (options.strict && (typeof snapshot.timestamp !== "string" || !Number.isFinite(Date.parse(snapshot.timestamp))))) return unreadable();

  if (!existsSync(snapshot.directory)) {
    const message = `snapshot not shown: project directory no longer exists: ${escapeControlChars(snapshot.directory)}`;
    if (options.strict) throw new SummonError(`${message}. Restore the directory or save the current state again.`);
    warn(message);
    return null;
  }

  return snapshot;
}

/**
 * Validates raw JSON parsed from a snapshot file. Returns a typed ContextSnapshot
 * if all required fields have correct types, or null if the shape is invalid.
 * Mirrors the rigor of parseWorkspaceStatus in status-record.ts (BE-M1 #592).
 */
function parseContextSnapshot(raw: unknown, strict = false): ContextSnapshot | null {
  if (typeof raw !== "object" || raw === null) return null;

  const d = raw as Record<string, unknown>;

  // BE-M2 #491: gracefully handle future schema versions — warn and return null
  if (typeof d["version"] === "number" && d["version"] > 1) {
    // BE-M5 #606: surface an unconditional stderr warning so users on an older
    // summon understand why a newer snapshot is invisible (not just a debug log).
    const snapProject = d["project"];
    const file = typeof snapProject === "string" ? `${snapProject}.json` : "snapshot file";
    const message = `${escapeControlChars(file)} was written by a newer summon; upgrade to read it`;
    if (strict) throw new SummonError(message);
    process.stderr.write(`summon: warning: ${message}\n`);
    debugLog(`parseContextSnapshot: unrecognised future schema version ${d["version"]}; returning null`);
    return null;
  }
  if (d["version"] !== 1) return null;

  if (typeof d["project"] !== "string") return null;
  if (typeof d["directory"] !== "string") return null;
  if (typeof d["layout"] !== "string") return null;

  // git must be a non-null object
  if (typeof d["git"] !== "object" || d["git"] === null) return null;

  const git = d["git"] as Record<string, unknown>;

  // branch must be a string or null (detached HEAD)
  if (typeof git["branch"] !== "string" && git["branch"] !== null) return null;

  // dirty must be an array of strings
  if (!Array.isArray(git["dirty"])) return null;
  if (!(git["dirty"] as unknown[]).every((x) => typeof x === "string")) return null;

  // recentCommits must be an array of strings
  if (!Array.isArray(git["recentCommits"])) return null;
  if (!(git["recentCommits"] as unknown[]).every((x) => typeof x === "string")) return null;

  return raw as ContextSnapshot;
}

/** Whether there was a snapshot to remove. One that cannot be removed is an error. */
export function clearSnapshot(project: string): boolean {
  const filePath = snapshotPath(project);
  assertDirectoryPlace(SNAPSHOTS_DIR, "its snapshots");
  try {
    unlinkSync(filePath);
    return true;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") return false;
    // unlink refuses a directory with EPERM.
    if (code === "EPERM" && lstatSync(filePath).isDirectory()) throw new SummonError(directoryInTheWay(filePath));
    throw new SummonError(`Could not remove the snapshot of ${project}. Summon cannot delete ${filePath} (${code}). Check the permissions of the file and its directory, then retry.`);
  }
}

export function formatTimeSince(isoTimestamp: string): string {
  const then = Date.parse(isoTimestamp);
  if (isNaN(then)) return "unknown";

  const diffMs = Math.max(0, Date.now() - then);
  const minutes = Math.floor(diffMs / 60_000);
  const hours = Math.floor(diffMs / 3_600_000);
  const days = Math.floor(diffMs / 86_400_000);

  if (minutes < 60) return `${minutes}m ago`;
  if (hours < 24) return `${hours}h ago`;
  if (hours < 48) return "yesterday";
  return `${days} days ago`;
}

/**
 * SE-M1: the stored git fields are repository text, kept raw on disk (old snapshots included) and escaped here, as
 * they are shown. A stored branch may be null (detached HEAD; parseContextSnapshot accepts it) and shows as before.
 */
export function formatRestorationBanner(snapshot: ContextSnapshot): string {
  const shown = (text: unknown): string => escapeControlChars(String(text));
  const timeSince = formatTimeSince(snapshot.timestamp);
  const shortDate = new Date(snapshot.timestamp).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

  const lines: string[] = [];
  lines.push(`  ${dim("Welcome back to")} ${green(shown(snapshot.project))}`);
  lines.push(`  ${dim("Last session:")} ${green(timeSince)} ${dim(`(${shortDate})`)}`);
  lines.push(`  ${dim("Branch:")} ${green(shown(snapshot.git.branch))}`);

  if (snapshot.git.dirty.length > 0) {
    const MAX_SHOWN = 3;
    const files = snapshot.git.dirty.slice(0, MAX_SHOWN).map((file) => shown(file));
    const extra = snapshot.git.dirty.length - MAX_SHOWN;
    const fileList = files.join(", ") + (extra > 0 ? ` + ${extra} more` : "");
    lines.push(`  ${dim("Modified:")} ${green(fileList)}`);
  }

  if (snapshot.git.recentCommits.length >= 2) {
    // Show first two commits as "commit1 -> commit2"
    const [first, second] = snapshot.git.recentCommits;
    lines.push(`  ${dim("Recent:")} ${green(`${shown(first)} -> ${shown(second)}`)}`);
  } else if (snapshot.git.recentCommits.length === 1) {
    lines.push(`  ${dim("Recent:")} ${green(shown(snapshot.git.recentCommits[0]))}`);
  }

  return lines.join("\n");
}
