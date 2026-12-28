import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { escapeControlChars } from "./ui/sanitize.js";

/** The path leads to something that is no directory, so no pane can start there. False when it cannot be examined. */
export function isNoDirectory(path: string): boolean {
  try {
    return !statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Existing symlinks may name the same checkout, and so may another letter case on a case-insensitive disk (realpath keeps
 * the case as typed there, so the device and inode decide). An unreadable, different path cannot establish that identity.
 */
export function sameProjectDirectory(left: string, right: string): boolean {
  if (resolve(left) === resolve(right)) return true;
  try {
    if (realpathSync(left) === realpathSync(right)) return true;
    const a = statSync(left, { bigint: true });
    const b = statSync(right, { bigint: true });
    return a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

/**
 * UX-M2: a directory as stored on disk: symlinks resolved and, on a case-insensitive volume, the letter case of the
 * directory entries (`realpathSync.native`; plain `realpathSync` keeps the case as typed). A path that cannot be
 * resolved, such as one that no longer exists, stays as typed.
 */
export function canonicalDirectory(path: string): string {
  const resolved = resolve(path);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

/**
 * UX-M2: the registered name of `dir`, however its path is typed. An exact path match wins; otherwise both sides are
 * compared canonically, so another letter case or a symlink finds the same project. Directories that differ only in
 * case on a case-sensitive volume stay distinct, and a registered path that does not exist matches only exactly.
 */
export function registeredProjectName(dir: string, projects: ReadonlyMap<string, string>): string | undefined {
  const resolved = resolve(dir);
  for (const [name, path] of projects) if (resolve(path) === resolved) return name;
  const canonical = canonicalDirectory(resolved);
  for (const [name, path] of projects) if (canonicalDirectory(path) === canonical) return name;
  return undefined;
}

export function workspaceDirectoryConflict(project: string, existing: string, requested: string): string {
  return `Workspace [${escapeControlChars(project)}] belongs to ${escapeControlChars(existing)}. Register ${escapeControlChars(requested)} under a different name with 'summon add <name> <path>'.`;
}

/** v2.2.0 F2: the refusal for a record of `project` from another checkout of the name; undefined when `recorded` is the same directory as `requested`. */
export function recordedDirectoryConflict(project: string, recorded: string, requested: string): string | undefined {
  return sameProjectDirectory(recorded, requested) ? undefined : workspaceDirectoryConflict(project, recorded, requested);
}
