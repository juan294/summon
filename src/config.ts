import { accessSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, statSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { isPresetName } from "./layout.js";
import { CONFIG_DIR, LAYOUTS_DIR } from "./paths.js";
import { PROJECT_NAME_RE as STRICT_PROJECT_NAME_RE, PROJECT_NAME_RULE } from "./validation.js";
import { assertDirectoryPlace, atomicWriteUserFile, brokenLink, directoryInTheWay, getErrorMessage, isBrokenLink, readRegularFile } from "./utils.js";
import { withFileLock } from "./file-lock.js";
import { warn } from "./ui/output.js";
import { escapeControlChars } from "./ui/sanitize.js";

// Re-export path constants for backward compatibility
export { CONFIG_DIR, LAYOUTS_DIR, STATUS_DIR, SNAPSHOTS_DIR } from "./paths.js";

const PROJECTS_FILE = join(CONFIG_DIR, "projects");
const CONFIG_FILE = join(CONFIG_DIR, "config");

let configEnsured = false;

/**
 * Create the config directory before a write. UX-L5 (#744): no file is created here. A read of a missing file
 * is an empty map, and a file appears only when a change is written, so the config file's absence keeps
 * meaning "never set up" (isFirstRun) whatever command a new user runs first.
 */
function ensureConfig(): void {
  if (configEnsured) return;
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  configEnsured = true;
}

/** @internal — exported for testing only */
export function resetConfigCache(): void {
  configEnsured = false;
  fileCache.clear();
  commentStore.clear();
}

/**
 * Check if this is a first-run scenario: no setting was ever saved, so the config file does not exist yet.
 * Reads and `summon add` do not create it (UX-L5); a saved setting (the wizard, `summon set`) does.
 * An emptied config file still counts as set up, so a deliberately empty config never brings the wizard back.
 */
export function isFirstRun(): boolean {
  return !existsSync(CONFIG_FILE);
}

/**
 * UX-L5 (N3): an explicit skip of the first-run wizard counts as setup. Creates the config file empty, with the
 * same directory and file modes as a normal write; an existing file is never touched.
 */
export function markFirstRunSkipped(): void {
  ensureConfig();
  try {
    writeFileSync(CONFIG_FILE, "", { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}

// --- Memoization cache keyed by file path ---

interface CacheEntry {
  mtime: number;
  data: Map<string, string>;
}

const fileCache = new Map<string, CacheEntry>();

/**
 * Comment line storage: maps file path → array of { line: string, beforeKey: string | null }.
 * `beforeKey` is the key of the KV pair that immediately follows the comment block,
 * or null if the comment appears at the end of the file (or there are no keys after it).
 * This is used by writeKV to re-insert comments in their original positions (BE-L1 #494).
 */
const commentStore = new Map<string, Array<{ line: string; beforeKey: string | null }>>();

// --- Per-project config ---

/**
 * Parse a KV config string (already read from disk) into a Map.
 * Same parsing logic as readKVFile but operates on a pre-read string.
 * Use this when the file content has already been read (e.g. for TOCTOU prevention).
 */
const MAX_MALFORMED_WARNINGS = 5;

export function readKVFromString(content: string, source = ""): Map<string, string> {
  const map = new Map<string, string>();
  const trimmed = content.trim();
  if (!trimmed) return map;
  let warnCount = 0;
  let skippedCount = 0;
  for (const line of trimmed.replace(/\r\n?/g, "\n").split("\n")) {
    if (line.trimStart().startsWith("#")) continue;
    const idx = line.indexOf("=");
    if (idx === -1) {
      const trimmedLine = line.trim();
      if (trimmedLine.length > 0) {
        if (warnCount < MAX_MALFORMED_WARNINGS) {
          // SE-L2 (#727): config text is shown with its control characters escaped.
          warn(`ignored malformed config line${source}: ${escapeControlChars(trimmedLine)}`);
          warnCount++;
        } else {
          skippedCount++;
        }
      }
      continue;
    }
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    map.set(key, value);
  }
  if (skippedCount > 0) {
    warn(`${skippedCount} additional malformed config line(s)${source} suppressed`);
  }
  return map;
}

/**
 * Parse a KV content string and extract comment lines with their associated key.
 * Returns an array of { line, beforeKey } entries for use by writeKV.
 * @internal
 */
function parseCommentsFromString(content: string): Array<{ line: string; beforeKey: string | null }> {
  const comments: Array<{ line: string; beforeKey: string | null }> = [];
  const normalized = content.trim().replace(/\r\n?/g, "\n");
  if (!normalized) return comments;

  const lines = normalized.split("\n");
  // We need to find, for each comment line, the key of the next KV line after it.
  // Collect pending comment lines and flush them when we see a KV line.
  const pending: string[] = [];
  for (const line of lines) {
    // A line that a read ignores (no `=`) is kept too: a write must not delete what the user meant to say.
    if (line.trimStart().startsWith("#") || (!line.includes("=") && line.trim() !== "")) {
      pending.push(line);
    } else {
      const idx = line.indexOf("=");
      const key = idx !== -1 ? line.slice(0, idx).trim() : null;
      for (const commentLine of pending) {
        comments.push({ line: commentLine, beforeKey: key });
      }
      pending.length = 0;
    }
  }
  // Comments at the end of the file (no following KV line)
  for (const commentLine of pending) {
    comments.push({ line: commentLine, beforeKey: null });
  }
  return comments;
}

/** The largest config file Summon reads (1 MiB); `.summon` (trust.ts) and a project's package.json (ports.ts) share it. */
export const MAX_CONFIG_FILE_BYTES = 1_048_576;

/** Why readCappedRegularFile refused a file; each caller words its own refusal. */
export type CappedReadRefusal = "not a regular file" | "larger than 1 MiB";

function checkCappedRegularFile(stat: { isFile(): boolean; size: number }, refuse: (reason: CappedReadRefusal) => Error): void {
  if (!stat.isFile()) throw refuse("not a regular file");
  if (stat.size > MAX_CONFIG_FILE_BYTES) throw refuse("larger than 1 MiB");
}

/**
 * SE-L1, SE-L3: the bounded read of a user-supplied file (`.summon`, a session file). It checks the path first (a
 * symlink to a regular file is followed, for dotfile managers), so a FIFO, device or socket is refused without being
 * opened: opening some devices has side effects. It then opens without blocking, checks the opened file again (the
 * path can be swapped between the two checks) and reads at most MAX_CONFIG_FILE_BYTES + 1 bytes from that descriptor,
 * so a file swapped or grown meanwhile cannot hang or exhaust Summon. Returns null when there is no file (ENOENT).
 * Throws `refuse(reason)` for a FIFO, device, socket, directory or larger file; other errors (EACCES) propagate.
 */
export function readCappedRegularFile(path: string, refuse: (reason: CappedReadRefusal) => Error): string | null {
  let fd: number;
  try {
    checkCappedRegularFile(statSync(path), refuse);
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    // A socket cannot be opened at all.
    if (code === "EOPNOTSUPP" || code === "ENXIO") throw refuse("not a regular file");
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    checkCappedRegularFile(stat, refuse);
    let buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    for (;;) {
      if (length === buffer.length) {
        if (length > MAX_CONFIG_FILE_BYTES) throw refuse("larger than 1 MiB");
        const grown = Buffer.alloc(Math.min(buffer.length * 2, MAX_CONFIG_FILE_BYTES + 1));
        buffer.copy(grown);
        buffer = grown;
      }
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    return buffer.toString("utf-8", 0, length);
  } finally {
    closeSync(fd);
  }
}

/** The broken links this process warned about. */
const namedLinks = new Set<string>();

/** `forWrite`: the map is written back, so a file that is too large to read is refused, never replaced by what was read of it. */
export function readKVFile(path: string, options: { forWrite?: boolean } = {}): Map<string, string> {
  let content: string;
  try {
    const stat = statSync(path);
    if (stat.size > MAX_CONFIG_FILE_BYTES) {
      if (options.forWrite) throw new Error(`${path} is larger than 1 MiB, so Summon does not change it. Make it smaller, then retry.`);
      process.stderr.write(
        `summon: warning: config file too large (${stat.size} bytes), skipping: ${path}\n`,
      );
      return new Map<string, string>();
    }
    content = readRegularFile(path); // never a blocking open: a named pipe there is refused (SE-L1)
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException).code;
    if ((code === "ENOENT" || code === "ELOOP") && isBrokenLink(path)) {
      // Named here and not only by the write that the "nothing configured" advice leads to, which refuses.
      if (options.forWrite) throw new Error(brokenLink(path), { cause: err });
      if (!namedLinks.has(path)) warn(escapeControlChars(brokenLink(path)));
      namedLinks.add(path);
      return new Map<string, string>();
    }
    if (code === "ENOENT") return new Map<string, string>();
    throw err;
  }
  // Capture comment lines for this file so writeKV can restore them (BE-L1 #494)
  commentStore.set(path, parseCommentsFromString(content));
  return readKVFromString(content, dirname(path) === LAYOUTS_DIR ? ` in layout ${escapeControlChars(basename(path))}` : "");
}

/**
 * In-process mtime memoization. PE-M1: there is no cross-invocation cache; a persistent cache.json measured no
 * gain over reading these small files (45.05 ms vs 44.34 ms median per `summon list`) and wrote on every exit.
 */
function readKVCached(file: string): Map<string, string> {
  let mtime: number;
  try {
    mtime = statSync(file).mtimeMs;
  } catch {
    // File doesn't exist — bypass cache, let readKVFile handle it
    fileCache.delete(file);
    return readKVFile(file);
  }

  const cached = fileCache.get(file);
  if (cached !== undefined && cached.mtime === mtime) {
    return cached.data;
  }

  const data = readKVFile(file);
  fileCache.set(file, { mtime, data });
  return data;
}

function formatKVLines(map: Map<string, string>): string {
  const lines = [...map.entries()].map(
    ([k, v]) =>
      `${k.replace(/[\n\r]/g, "")}=${v.replace(/[\n\r]/g, "")}`,
  );
  return lines.join("\n") + "\n";
}

/**
 * Format KV lines with comment lines re-inserted at their original positions (BE-L1 #494).
 * Comments are associated with the key they precede; if that key no longer exists in `map`,
 * comments associated with a null key (end-of-file) are kept at the end.
 * Comments for deleted keys are dropped; an ignored line (no `=`) never is.
 */
function formatKVLinesWithComments(
  map: Map<string, string>,
  comments: Array<{ line: string; beforeKey: string | null }>,
): string {
  const result: string[] = [];

  // Index comments by the key they precede
  const byKey = new Map<string | null, string[]>();
  for (const { line, beforeKey } of comments) {
    const existing = byKey.get(beforeKey) ?? [];
    existing.push(line);
    byKey.set(beforeKey, existing);
  }

  for (const [k, v] of map.entries()) {
    const commentsBeforeKey = byKey.get(k);
    if (commentsBeforeKey) {
      result.push(...commentsBeforeKey);
      byKey.delete(k);
    }
    result.push(`${k.replace(/[\n\r]/g, "")}=${v.replace(/[\n\r]/g, "")}`);
  }

  // Append any remaining comments that were at the end of file (beforeKey=null)
  // or that were for keys no longer present (we drop those — only null-keyed ones remain)
  for (const [key, lines] of byKey) {
    if (key !== null) result.push(...lines.filter((line) => !line.trimStart().startsWith("#")));
  }
  const trailing = byKey.get(null);
  if (trailing) {
    result.push(...trailing);
  }

  return result.join("\n") + "\n";
}

function writeKV(file: string, map: Map<string, string>): void {
  const comments = commentStore.get(file) ?? [];
  const content = comments.length > 0
    ? formatKVLinesWithComments(map, comments)
    : formatKVLines(map);
  // Atomic write: write to .tmp then rename (BE-M3 #492)
  atomicWriteUserFile(file, content, { mode: 0o600 });
  // Invalidate the cache after write so subsequent reads see fresh data
  fileCache.delete(file);
  // Update comment store to reflect what was actually written
  commentStore.set(file, parseCommentsFromString(content));
}

/** Read authoritative bytes and comments only after acquiring the per-file lock. */
function mutateKV<T>(file: string, mutate: (map: Map<string, string>) => { result: T; changed: boolean }): T {
  ensureConfig();
  // The lock's name in a timeout message (charter locks-reads O10 of v2.3.7: the projects file was called config).
  return withFileLock(file, file === PROJECTS_FILE ? "projects" : "config", () => {
    const map = readKVFile(file, { forWrite: true });
    const { result, changed } = mutate(map);
    if (changed) writeKV(file, map);
    return result;
  });
}

// --- Projects ---

export function addProject(name: string, path: string): void {
  if (!STRICT_PROJECT_NAME_RE.test(name)) {
    throw new Error(`Invalid project name: "${name}". Names must ${PROJECT_NAME_RULE}.`);
  }
  const resolvedPath = resolve(path);
  mutateKV(PROJECTS_FILE, (projects) => {
    projects.set(name, resolvedPath);
    return { result: undefined, changed: true };
  });
}

export function removeProject(name: string): boolean {
  return mutateKV(PROJECTS_FILE, (projects) => {
    const existed = projects.delete(name);
    return { result: existed, changed: existed };
  });
}

export function getProject(name: string): string | undefined {
  return readKVCached(PROJECTS_FILE).get(name);
}

export function listProjects(): Map<string, string> {
  return readKVCached(PROJECTS_FILE);
}

// --- Machine config ---

export function setConfig(key: string, value: string): void {
  if (key.includes("=") || key.includes("\n") || key.includes("\r") || key.startsWith("#")) {
    throw new Error(`Invalid config key: "${key}". Keys must not contain '=', newlines, or start with '#'.`);
  }
  mutateKV(CONFIG_FILE, (config) => {
    config.set(key, value);
    return { result: undefined, changed: true };
  });
}

/** WB M2: whether the config file holds `key`, read without the unknown-key warning listConfig prints. */
export function configHasKey(key: string): boolean {
  return readKVCached(CONFIG_FILE).has(key);
}

export function removeConfig(key: string): boolean {
  return mutateKV(CONFIG_FILE, (config) => {
    const existed = config.delete(key);
    return { result: existed, changed: existed };
  });
}

export function listConfig(): Map<string, string> {
  const config = readKVCached(CONFIG_FILE);
  for (const key of config.keys()) {
    // env.<KEY> entries are valid (see handleSetCommand) — don't flag them.
    if (!KNOWN_CONFIG_KEYS.has(key) && !key.startsWith("env.")) {
      warn(`unknown config key: ${escapeControlChars(key)}`);
    }
  }
  return config;
}

export const VALID_KEYS = ["editor", "sidebar", "secondary-editor", "panes", "editor-size", "shell", "layout", "auto-resize", "starship-preset", "new-window", "new-tab", "fullscreen", "maximize", "float", "font-size", "on-start", "on-stop", "clean"];

/** Set of all known config keys — used to warn on unknown/misspelled keys. */
export const KNOWN_CONFIG_KEYS = new Set(VALID_KEYS);

/** Config keys that accept only "true" or "false" values. */
export const BOOLEAN_KEYS = new Set(["auto-resize", "new-window", "new-tab", "fullscreen", "maximize", "float", "clean"]);

export const CLI_FLAGS = [
  "--help", "--version", "--layout", "--editor", "--panes",
  "--editor-size", "--sidebar", "--shell", "--auto-resize",
  "--no-auto-resize", "--starship-preset", "--dry-run",
  "--env", "--new-window", "--new-tab", "--fullscreen", "--maximize", "--float", "--font-size", "--on-start", "--once",
  "--clean", "--no-clean", "--no-project-config", "--verbose", "--json", "--set", "--reset", "--detach-tab", "--orphans",
  "-h", "-v", "-l", "-e", "-p", "-s", "-n",
];

// --- Custom layouts ---

export const LAYOUT_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export function isValidLayoutName(name: string): boolean {
  return LAYOUT_NAME_RE.test(name) && !isPresetName(name);
}

/** @internal — exported for testing only */
export function layoutPath(name: string): string {
  const filePath = join(LAYOUTS_DIR, name);
  if (!resolve(filePath).startsWith(resolve(LAYOUTS_DIR) + sep)) {
    throw new Error(`Invalid layout path: "${name}"`);
  }
  return filePath;
}

function assertLayoutsDir(access: number = constants.X_OK): void {
  assertDirectoryPlace(LAYOUTS_DIR, "its layouts");
  try {
    if (existsSync(LAYOUTS_DIR)) accessSync(LAYOUTS_DIR, access);
  } catch (error) {
    const use = access & constants.W_OK ? "written" : "read";
    throw new Error(`the layouts directory ${LAYOUTS_DIR} cannot be ${use} (${(error as NodeJS.ErrnoException).code}). Fix its permissions, then retry.`, { cause: error });
  }
}

/**
 * Throws when the layout `name` cannot be saved in the layouts directory: asked before the builder's first question and by
 * the write. A layout that is a link is written at its target, so the directory only has to be reachable.
 */
export function assertLayoutsWritable(name: string): void {
  assertLayoutsDir();
  if (!lstatSync(layoutPath(name), { throwIfNoEntry: false })?.isSymbolicLink()) assertLayoutsDir(constants.W_OK | constants.X_OK);
}

/** What makes reads and writes of the configuration fail, for `summon doctor`. */
export function configProblems(): string[] {
  const problems = [CONFIG_FILE, PROJECTS_FILE].filter(isBrokenLink).map(brokenLink);
  try {
    assertLayoutsDir(constants.R_OK | constants.X_OK);
    assertLayoutsDir(constants.W_OK | constants.X_OK);
  } catch (error) { problems.push(getErrorMessage(error)); }
  return problems;
}

export function listCustomLayouts(): string[] {
  assertLayoutsDir(constants.R_OK | constants.X_OK);
  if (!existsSync(LAYOUTS_DIR)) return [];
  // BE-M4 #605: filter out orphaned .tmp files and dotfiles so they never appear as phantom entries
  return readdirSync(LAYOUTS_DIR)
    .filter(f => !f.startsWith(".") && !f.endsWith(".tmp"))
    .sort();
}

export function readCustomLayout(name: string): Map<string, string> | null {
  const filePath = layoutPath(name);
  assertLayoutsDir();
  if (isBrokenLink(filePath)) throw new Error(brokenLink(filePath));
  if (!lstatSync(filePath, { throwIfNoEntry: false })) return null;
  // Use readKVCached (not readKVFile) so custom layout reads participate in
  // the mtime-based memoization — fixes #402 AR-M3 implicit coupling.
  return readKVCached(filePath);
}

export function saveCustomLayout(name: string, entries: Map<string, string>): void {
  assertLayoutsWritable(name);
  mkdirSync(LAYOUTS_DIR, { recursive: true, mode: 0o700 });
  atomicWriteUserFile(layoutPath(name), formatKVLines(entries), { mode: 0o600 });
}

export function deleteCustomLayout(name: string): boolean {
  const filePath = layoutPath(name);
  assertLayoutsDir(constants.W_OK | constants.X_OK);
  try {
    unlinkSync(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    if (lstatSync(filePath, { throwIfNoEntry: false })?.isDirectory()) throw new Error(directoryInTheWay(filePath), { cause: error });
    throw error;
  }
}

/** A layout is there to read (a link is followed): what a launch and the builder ask. */
export function isCustomLayout(name: string): boolean {
  return existsSync(layoutPath(name));
}

/** Something is stored under the layout's name, usable or not: what the layout commands ask, which then say why. */
export function isStoredLayout(name: string): boolean {
  const path = layoutPath(name);
  assertLayoutsDir();
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** Why nothing can be read or saved under the layout's name: the layouts directory, a broken link or a directory in its place. */
export function layoutObstacle(name: string): string | undefined {
  try {
    const path = layoutPath(name);
    assertLayoutsDir();
    if (isBrokenLink(path)) return brokenLink(path);
    return statSync(path, { throwIfNoEntry: false })?.isDirectory() ? directoryInTheWay(path) : undefined;
  } catch (error) {
    return getErrorMessage(error);
  }
}

/** The layout names a command can load (shell completion): valid names of readable regular files, links followed. */
export function usableLayoutNames(): string[] {
  let names: string[];
  try { names = listCustomLayouts(); } catch { return []; } // completion stays silent; `layout list` says why
  return names.filter((name) => {
    if (!isValidLayoutName(name)) return false;
    try {
      accessSync(layoutPath(name), constants.R_OK);
      return statSync(layoutPath(name)).isFile();
    } catch { return false; }
  });
}
