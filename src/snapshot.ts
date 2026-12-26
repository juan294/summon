import { existsSync, mkdirSync, unlinkSync } from "node:fs";
import { SNAPSHOTS_DIR } from "./paths.js";
import { SummonError } from "./errors.js";
import { MAX_STATE_FILE_BYTES, dirtyPaths, isBrokenLink, debugLog, atomicWrite, gitOutputSync, confinedPath, readRegularFile } from "./utils.js";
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
  version: 1;
}

// --- Helpers ---

function snapshotPath(project: string): string {
  return confinedPath(SNAPSHOTS_DIR, `${project}.json`, "snapshot");
}

/** A missed Git observation cannot be reconstructed at the end of a launch. Storage failures are retryable. */
export class SnapshotUnavailable extends SummonError {}

/** A non-repository returns null. A repository with no first commit returns undefined. */
export function collectSnapshot(project: string, directory: string, layout: string): ContextSnapshot | null | undefined {
  const unavailable = (field: string) => new SnapshotUnavailable(
    `Snapshot not saved. Could not read ${field} in ${escapeControlChars(directory)}. Check the directory and Git access, then retry.`,
  );
  // Git treats -C "" as the caller's working directory.
  if (!directory) throw new SnapshotUnavailable("Snapshot not saved. Specify a project directory with --dir and retry.");
  let branch: string;
  try {
    branch = gitOutputSync(directory, ["rev-parse", "--abbrev-ref", "HEAD"]);
  } catch (error) {
    const { status, stderr } = error as { status?: number; stderr?: string };
    if (status === 128 && stderr?.startsWith("fatal: not a git repository (or any of the parent directories): .git")) return null;
    if (status === 128) {
      try {
        const headers = gitOutputSync(directory, ["status", "--porcelain=v2", "--branch", "--untracked-files=no"]);
        if (headers.split("\n").includes("# branch.oid (initial)")) return undefined;
      } catch { /* No confirmation of an unborn branch. */ }
    }
    throw unavailable("the Git branch");
  }
  if (!branch) throw unavailable("the Git branch");

  let dirty: string[];
  try {
    dirty = dirtyPaths(gitOutputSync(directory, ["status", "--porcelain=v1", "-z"], { raw: true }));
  } catch {
    throw unavailable("Git status");
  }
  let log: string;
  try {
    log = gitOutputSync(directory, ["log", "--oneline", "-3"]);
  } catch {
    throw unavailable("Git history");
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

/** Write a snapshot file atomically. Takes no lock of its own: generation-checked callers run it inside `withOwnedRecord`. */
export function writeSnapshotFile(snapshot: ContextSnapshot): void {
  const bytes = JSON.stringify(snapshot, null, 2) + "\n";
  if (Buffer.byteLength(bytes) > MAX_STATE_FILE_BYTES) {
    throw new SnapshotUnavailable(`Snapshot not saved. It exceeds the ${MAX_STATE_FILE_BYTES}-byte limit. Reduce the working tree or history output and retry.`);
  }
  mkdirSync(SNAPSHOTS_DIR, { recursive: true, mode: 0o700 });
  atomicWrite(snapshotPath(snapshot.project), bytes, { mode: 0o600 });
}

export function saveSnapshot(project: string, directory: string, layout: string): ContextSnapshot | null | undefined {
  const snapshot = collectSnapshot(project, directory, layout);
  if (snapshot) writeSnapshotFile(snapshot);
  return snapshot;
}

export function readSnapshot(project: string, options: { strict?: boolean } = {}): ContextSnapshot | null {
  const filePath = snapshotPath(project);
  const unreadable = (): null => {
    if (options.strict) throw new SummonError(`Cannot read the saved snapshot for ${project}. Restore the file or save the current state from the project directory with summon snapshot save ${project}.`);
    return null;
  };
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

export function clearSnapshot(project: string): boolean {
  const filePath = snapshotPath(project);
  if (!existsSync(filePath)) return false;
  try {
    unlinkSync(filePath);
    return true;
  } catch {
    return false;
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
