/**
 * Trust management for .summon project configuration files.
 *
 * Implements a direnv-style allowlist: before any .summon file's values are
 * acted upon, the file must be explicitly trusted by the user via `summon trust <dir>`.
 * Trust is stored as a SHA-256 hash of the file content in ~/.config/summon/trust.json.
 * If the file changes (content changes, hash changes), trust is revoked and must be
 * re-granted.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { atomicWriteUserFile, brokenLink, confirm, directoryInTheWay, isBrokenLink, isInteractiveTerminal, PromptCancelled, MAX_STATE_FILE_BYTES, readRegularFile } from "./utils.js";
import { TRUST_FILE, CONFIG_DIR } from "./paths.js";
import { readCappedRegularFile } from "./config.js";
import type { CappedReadRefusal } from "./config.js";
import { withFileLock } from "./file-lock.js";
import { SummonError } from "./errors.js";
import { escapeControlChars, unicodeEscape } from "./ui/sanitize.js";
import { fail } from "./ui/output.js";

export { SummonError };

/**
 * The trust gate refused `.summon` bytes it read and checked (`assertTrustedContent`). `content` is exactly those
 * bytes, so trusting it from a prompt trusts what was checked, never a later read (UX-M4).
 */
export class UntrustedSummonError extends SummonError {
  constructor(readonly dir: string, readonly content: string, readonly changed: boolean) {
    super(untrustedMessage(dir, changed));
    this.name = "UntrustedSummonError";
  }
}

/** UX-M4: a stored hash for the directory means the file changed since it was trusted (for example after git pull). */
function untrustedMessage(dir: string, changed: boolean): string {
  const what = changed ? "This project's .summon file changed since you trusted it." : "This project has a .summon file.";
  return `${what}\nRun 'summon trust ${dir}' to allow it, or use --no-project-config to skip it.`;
}

/**
 * SE-L1: `.summon` is not a regular file of at most 1 MiB, so it is refused without being read. A SummonError: its
 * message says what is wrong and what a `.summon` must be, so no debug hint follows it. Only UntrustedSummonError
 * offers the trust prompt or the untrusted skip of `session --all`.
 */
export class SummonFileRefusedError extends SummonError {
  constructor(path: string, readonly reason: CappedReadRefusal) {
    super(`${escapeControlChars(path)}: ${reason}. A .summon must be a regular file of at most 1 MiB (a symlink to one is fine).`);
    this.name = "SummonFileRefusedError";
  }
}

/**
 * A launch value contains a character that cannot be sent safely to a pane. N5: the message states the rule of the value
 * kind that refused it (config-resolve.ts launchValueControlChar): an `env.` key is an env value, any other a command.
 */
export class UnprintableValueError extends SummonError {
  constructor(key: string, source: string, control: string) {
    const rule = key.startsWith("env.")
      ? "Env values must be printable text on one line (a tab is allowed)."
      : "Commands must be printable text (a tab or a line break is allowed).";
    super(`${escapeControlChars(key)} from ${source} contains the control character ${unicodeEscape(control)}. ${rule}`);
    this.name = "UnprintableValueError";
  }
}

/**
 * SE-L1: the one way `.summon` is read: config.ts readCappedRegularFile (path check, non-blocking open, check of the
 * opened file, read of at most MAX_CONFIG_FILE_BYTES + 1 bytes). Returns null when there is no file (ENOENT). Throws
 * SummonFileRefusedError for a FIFO, device, socket, directory or larger file; other errors (EACCES) propagate.
 */
export function readSummonFile(dir: string): string | null {
  const path = join(dir, ".summon");
  return readCappedRegularFile(path, (reason) => new SummonFileRefusedError(path, reason));
}

/** Mtime-based cache: avoid rehashing on every launch when the file hasn't changed. */
const trustCache = new Map<string, { mtimeMs: number; trusted: boolean }>();

export function clearTrustCache(): void {
  trustCache.clear();
  trustDbFault = undefined;
}

/**
 * The fault last reported for the trust database. One command reads the database several times (a refusal reads it
 * twice, `summon doctor --verbose` once more for its count): the warning is
 * printed once while the fault stays the same (charter finding locks-reads F1 of v2.3.7), and again after the database
 * was readable or absent in between, and at each prompted attempt (`withTrustPrompt`).
 */
let trustDbFault: string | undefined;

/** A stored trust value: the SHA-256 hex digest `hashContent` writes. */
const HASH_RE = /^[0-9a-f]{64}$/;

/**
 * The database as read, or empty with the warning for `fault` when it cannot be used. The warning says what a grant does
 * then (`storeTrust` replaces the database), and is escaped: a JSON error quotes the damaged file.
 */
function trustDbRead(db: Record<string, string>, fault?: string, blocked = false) {
  // `blocked`: a grant cannot be written there either; the fault then says what to do.
  const next = blocked ? "No project is trusted until then" : "No project is trusted until it is repaired; trusting a project now replaces it";
  if (fault !== undefined && fault !== trustDbFault) process.stderr.write(`summon: warning: ${escapeControlChars(fault.replace(/\.$/, ""))}. ${next}.\n`);
  trustDbFault = fault;
  return { entries: db, failed: fault !== undefined };
}

const SHRINK_TRUST = "Back it up, remove the entries of projects that you no longer use, then retry.";

/** What is wrong with a trust database that cannot be read, and the one thing to do about it (reads-ports F2, F3). */
function trustDbObstacle(error: NodeJS.ErrnoException, broken: boolean): string {
  if (broken) return brokenLink(TRUST_FILE);
  // Without a code: `readRegularFile` refused what stands there.
  if (error.code !== undefined) return `${TRUST_FILE} cannot be read (${error.message.split(", ")[0]}). Restore access to it, then retry.`;
  const stat = statSync(TRUST_FILE, { throwIfNoEntry: false });
  if (stat?.isDirectory()) return directoryInTheWay(TRUST_FILE);
  return `${error.message}. ${stat?.isFile() ? SHRINK_TRUST : "Move it away, then retry."}`;
}

/** Only an absent file or readable, damaged JSON can be replaced by an explicit grant. */
function loadTrustDb(forGrant = false) {
  let raw: string;
  try {
    raw = readRegularFile(TRUST_FILE);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const broken = (code === "ENOENT" || code === "ELOOP") && isBrokenLink(TRUST_FILE);
    if (code === "ENOENT" && !broken) return trustDbRead({});
    const obstacle = trustDbObstacle(error as NodeJS.ErrnoException, broken);
    if (forGrant) throw new SummonError(escapeControlChars(obstacle));
    return trustDbRead({}, `trust database: ${obstacle}`, true);
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      // BE-L3: only string values are hashes; any other entry is dropped (never trusted, and not kept on the next save).
      // A string that is no hash can match no file, so it is dropped as well (it was counted as a trusted project).
      return trustDbRead(Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string" && HASH_RE.test(entry[1]))));
    }
    // Wrong shape (e.g. an array) — warn and return empty
    return trustDbRead({}, `trust database at ${TRUST_FILE} has an unexpected shape`);
  } catch {
    return trustDbRead({}, `could not read trust database at ${TRUST_FILE}: invalid JSON`);
  }
}

/** How many projects the trust database holds (`summon doctor`), read as the trust check reads it. */
export function trustedProjectCount(): number {
  return Object.keys(loadTrustDb().entries).length;
}

/**
 * Compute the SHA-256 hash of a string.
 * Returns the hex digest.
 */
function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Compute the SHA-256 hash of a .summon file in the given directory.
 * Returns the hex digest, or null if the file does not exist.
 */
export function hashSummonFile(dir: string): string | null {
  try {
    const content = readSummonFile(dir);
    return content === null ? null : hashContent(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ELOOP") return null; // a link to itself: no file, as `assertTrusted` sees it
    throw withoutAccess(dir, error) ?? error;
  }
}

/** A `.summon` without read access: a grant cannot help, so a launch and `summon trust` both say what does. */
function withoutAccess(dir: string, error: unknown): SummonError | undefined {
  const { code, message } = error as NodeJS.ErrnoException;
  return code === "EACCES" || code === "EPERM" ? new SummonError(escapeControlChars(`${join(dir, ".summon")} cannot be read (${message.split(", ")[0]}). Restore access to it, then retry.`)) : undefined;
}

/**
 * Check whether the .summon file in the given directory is trusted.
 * Returns true if no .summon file exists (nothing to trust) or if the
 * current file hash matches the stored hash. Results are mtime-memoized
 * so repeated launches do not rehash an unchanged file.
 */
export function isTrusted(dir: string): boolean {
  const normalizedDir = normalizeDir(dir);
  // BE-H1 (#590): use normalizedDir (realpath) for all fs operations so that symlinked
  // paths (e.g. macOS /tmp → /private/tmp) stat and read the same file that was hashed
  // and keyed when the project was trusted via trustProject().
  const summonPath = join(normalizedDir, ".summon");

  if (!existsSync(summonPath)) return true; // no .summon file → trusted by default

  // Use mtime to skip rehash when file is unchanged
  let mtimeMs: number;
  try {
    mtimeMs = statSync(summonPath).mtimeMs;
  } catch {
    // File disappeared between existsSync and statSync → treat as absent
    return true;
  }

  const cached = trustCache.get(normalizedDir);
  if (cached !== undefined && cached.mtimeMs === mtimeMs) return cached.trusted;

  const content = readSummonFile(normalizedDir);
  if (content === null) return true; // vanished after the stat: absent
  const trusted = isTrustedContent(normalizedDir, content);
  trustCache.set(normalizedDir, { mtimeMs, trusted });
  return trusted;
}

/**
 * Add the current .summon file hash to the trust database and return it.
 * No-op, and null, if the .summon file does not exist.
 */
export function trustProject(dir: string): string | null {
  const hash = hashSummonFile(dir);
  if (hash !== null) storeTrust(normalizeDir(dir), hash);
  return hash;
}

function normalizeDir(dir: string): string {
  try { return realpathSync(dir); } catch { return resolve(dir); }
}

/** The only trust DB writer: one locked read-modify-write (SE-L5), published atomically (BE-M3), so concurrent grants all persist. */
function storeTrust(normalizedDir: string, hash: string): void {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  withFileLock(TRUST_FILE, "trust", () => {
    const db = loadTrustDb(true).entries;
    db[normalizedDir] = hash;
    const bytes = JSON.stringify(db, null, 2) + "\n";
    if (Buffer.byteLength(bytes) > MAX_STATE_FILE_BYTES) throw new SummonError(escapeControlChars(`This grant would take ${TRUST_FILE} over ${MAX_STATE_FILE_BYTES} bytes. ${SHRINK_TRUST}`));
    atomicWriteUserFile(TRUST_FILE, bytes, { encoding: "utf-8", mode: 0o600 });
  });
  trustCache.delete(normalizedDir);
}

/** SE-L1: whether exactly these `.summon` bytes are trusted for `dir`, for a read-only caller that parses the same bytes (ports). */
export function isTrustedContent(dir: string, content: string): boolean {
  return matchesTrust(loadTrustDb().entries, dir, content);
}

function matchesTrust(entries: Record<string, string>, dir: string, content: string): boolean {
  return entries[normalizeDir(dir)] === hashContent(content);
}

/** For one static port report only. Launches always perform their own exact-content check. */
export function portTrustLookup() {
  let db: ReturnType<typeof loadTrustDb> | undefined;
  return (dir: string, content: string): boolean | undefined => {
    db ??= loadTrustDb();
    return db.failed ? undefined : matchesTrust(db.entries, dir, content);
  };
}

/**
 * Assert that the .summon file is trusted using pre-read content.
 * Throws SummonError if the content hash does not match the stored trust hash.
 *
 * Use this variant when the file content has already been read from disk,
 * to avoid a TOCTOU race between hashing and parsing (BE-B2 #357).
 *
 * Normalizes `targetDir` via `realpathSync` so that symlinked paths (e.g.
 * macOS /tmp → /private/tmp) resolve to the same key used by `trustProject`.
 *
 * INVARIANT (SE-L3 #610): All launch-ACTING callers — those that execute commands
 * from a .summon file — MUST use assertTrustedContent with the exact bytes they
 * parsed (read-once, hash, compare). This ensures the bytes that were hashed are
 * the same bytes that will be acted upon, eliminating any TOCTOU window between
 * the trust check and command execution. assertTrusted re-reads the file from
 * disk and is NOT safe for acting callers.
 */
export function assertTrustedContent(targetDir: string, content: string): void {
  if (isTrustedContent(targetDir, content)) return;
  const normalizedDir = normalizeDir(targetDir);
  throw new UntrustedSummonError(normalizedDir, content, loadTrustDb().entries[normalizedDir] !== undefined);
}

/**
 * Assert that the .summon file in `targetDir` is trusted.
 * Throws UntrustedSummonError (with the bytes checked) if a .summon file exists and is not trusted.
 *
 * Call this early in the launch flow, before any project config values
 * are acted upon.
 *
 * INVARIANT (SE-L3 #610): assertTrusted is intended ONLY for read-only or
 * non-acting callers (e.g. status checks, informational displays). It re-reads
 * the .summon file from disk internally and is NOT TOCTOU-safe for callers that
 * will execute commands derived from that file. Any caller that will act on the
 * contents of .summon MUST use assertTrustedContent instead, passing the exact
 * bytes it already read and intends to parse.
 */
export function assertTrusted(targetDir: string, opts?: { skip?: boolean }): void {
  if (opts?.skip) return;
  // No file (absent, or a link that leads to none) is no project config. Otherwise one read, then the check of exactly
  // those bytes: an untrusted file's error (UntrustedSummonError) carries them, so `session --all` skips the project and
  // the trust prompt trusts what was checked. Every other error fails closed.
  const path = join(targetDir, ".summon");
  if (!existsSync(path)) {
    try {
      statSync(path);
    } catch (error) {
      const refusal = withoutAccess(targetDir, error); // a directory without search permission hides it
      if (refusal) throw refusal;
    }
    return;
  }
  let content: string | null;
  try {
    content = readSummonFile(targetDir);
  } catch (err) {
    if (err instanceof SummonFileRefusedError) throw err; // SE-L1: a FIFO, device or oversized file, said as such
    throw withoutAccess(targetDir, err) ?? new Error(
      `Cannot verify trust for this project; run 'summon trust ${normalizeDir(targetDir)}' to re-establish`,
      { cause: err },
    );
  }
  if (content !== null) assertTrustedContent(targetDir, content);
}

/** How `withTrustPrompt` talks to the user; injectable for tests. */
export interface TrustPromptIO {
  /** Both stdin and stdout are terminals. */
  interactive: boolean;
  confirm(question: string): Promise<boolean>;
  write(text: string): void;
}

const terminalIO = (): TrustPromptIO => ({
  interactive: isInteractiveTerminal(),
  confirm,
  write: (text) => { process.stdout.write(text); },
});

/**
 * One line of a shown `.summon`: escapeControlChars, plus the invisible format characters that could hide text in a
 * file about to be trusted (soft hyphen, zero-width marks, line and paragraph separators, word joiner and invisible
 * operators, BOM). A tab stays a tab; it cannot spoof anything.
 */
function showable(line: string): string {
  return line.split("\t").map(escapeControlChars).join("\t")
    .replace(/[\u00ad\u200b-\u200f\u2028\u2029\u2060-\u2064\ufeff]/g, unicodeEscape);
}

/**
 * UX-M4: run `attempt` (a direct launch, a dry run, `open` or the monitor's Enter); when the trust gate refuses
 * `.summon` on a terminal, show the checked bytes line by line with controls, bidi and zero-width marks escaped (so
 * the file cannot drive the terminal or hide text), ask `Trust this file and continue? [y/N]`, trust exactly those
 * bytes and run `attempt` once more. Its own trust check then passes only for the same bytes (TOCTOU, SE-L3).
 * Declining is a user cancel (PromptCancelled, exit 130).
 * Off a terminal, or for an error without checked bytes, the error is rethrown unchanged. It asks at most once.
 * Never used by `session --all`, which skips an untrusted project.
 */
export async function withTrustPrompt<T>(attempt: () => Promise<T>, io: TrustPromptIO = terminalIO()): Promise<T> {
  // One prompted attempt is one command, also in the monitor (one process, a launch at each Enter): a trust database
  // that cannot be read is named again, because an explicit grant can replace damaged JSON.
  trustDbFault = undefined;
  try {
    return await attempt();
  } catch (error) {
    if (!(error instanceof UntrustedSummonError) || !io.interactive) throw error;
    const file = join(error.dir, ".summon");
    io.write(`${file} ${error.changed ? "changed since you trusted it" : "is not trusted yet"}:\n\n`);
    const lines = error.content.split(/\r?\n/).map((line) => `  ${showable(line)}`);
    io.write(lines.join("\n").trimEnd() + "\n\n");
    if (!(await io.confirm("Trust this file and continue?"))) throw new PromptCancelled("Trust declined.");
    storeTrust(error.dir, hashContent(error.content));
    io.write(`Trusted ${file}\n`);
    return attempt();
  }
}

/**
 * Handle the `summon trust <path>` subcommand.
 * Hashes the .summon file in the given directory and records it as trusted.
 * Prints a confirmation message or an error if no .summon file exists.
 */
export function handleTrustCommand(dir: string): void {
  const resolvedDir = resolve(dir);
  // One read: the hash printed is the one stored, whatever happens to the file meanwhile (reads-ports F5).
  const hash = trustProject(resolvedDir);
  if (hash === null) {
    fail(`No .summon file found in: ${resolvedDir}`);
    process.exit(1);
  }
  console.log(`Trusted .summon file in: ${resolvedDir}`);
  console.log(`SHA-256: ${hash}`);
}
