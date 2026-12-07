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
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, mkdirSync, realpathSync, statSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";
import { atomicWrite, confirm, PromptCancelled } from "./utils.js";
import { TRUST_FILE, CONFIG_DIR } from "./paths.js";
import { MAX_CONFIG_FILE_BYTES } from "./config.js";
import { withFileLock } from "./file-lock.js";
import { escapeControlChars, unicodeEscape } from "./ui/sanitize.js";
import { fail } from "./ui/output.js";

/**
 * A user-facing refusal whose message is complete (an untrusted or refused `.summon`, a refused session file): it is
 * printed as one `summon: error:` line, without the debug hint.
 */
export class SummonError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SummonError";
  }
}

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
  constructor(path: string, reason: string) {
    super(`${escapeControlChars(path)}: ${reason}. A .summon must be a regular file of at most 1 MiB (a symlink to one is fine).`);
    this.name = "SummonFileRefusedError";
  }
}

/**
 * SE-L1: the one way `.summon` is read. It checks the path first (a symlink to a regular file is followed, for
 * dotfile managers), so a FIFO, device or socket is refused without being opened: opening some devices has side
 * effects. It then opens without blocking, checks the opened file again (the path can be swapped between the two
 * checks) and reads at most MAX_CONFIG_FILE_BYTES (the cap of Summon's own config files) from that descriptor, so a
 * file swapped or grown meanwhile cannot hang or exhaust Summon. Returns null when there is no file (ENOENT). Throws SummonFileRefusedError for a FIFO,
 * device, socket, directory or larger file; other errors (EACCES) propagate.
 */
export function readSummonFile(dir: string): string | null {
  const path = join(dir, ".summon");
  let pathStat: Stats;
  try {
    pathStat = statSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!pathStat.isFile()) throw new SummonFileRefusedError(path, "not a regular file");
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return null;
    // A socket cannot be opened at all.
    if (code === "EOPNOTSUPP" || code === "ENXIO") throw new SummonFileRefusedError(path, "not a regular file");
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new SummonFileRefusedError(path, "not a regular file");
    if (stat.size > MAX_CONFIG_FILE_BYTES) throw new SummonFileRefusedError(path, "larger than 1 MiB");
    let buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    for (;;) {
      if (length === buffer.length) {
        if (length > MAX_CONFIG_FILE_BYTES) throw new SummonFileRefusedError(path, "larger than 1 MiB");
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

/** Mtime-based cache: avoid rehashing on every launch when the file hasn't changed. */
const trustCache = new Map<string, { mtimeMs: number; trusted: boolean }>();

export function clearTrustCache(): void {
  trustCache.clear();
}

/** Load the trust database. Returns empty object if not found or invalid. */
function loadTrustDb(): Record<string, string> {
  if (!existsSync(TRUST_FILE)) return {};
  try {
    const raw = readFileSync(TRUST_FILE, "utf-8");
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      // BE-L3: only string values are hashes; any other entry is dropped (never trusted, and not kept on the next save).
      return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    }
    // Wrong shape (e.g. an array) — warn and return empty
    process.stderr.write(
      `summon: warning: trust database at ${TRUST_FILE} has unexpected shape; treating as empty.\n`,
    );
    return {};
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return {}; // vanished between existsSync and readFileSync — normal
    // Corrupt JSON or permission denied — warn and return empty (BE-M4)
    process.stderr.write(
      `summon: warning: could not read trust database at ${TRUST_FILE}: ${(err as Error).message ?? String(err)}\n`,
    );
    return {};
  }
}

/**
 * Compute the SHA-256 hash of a string.
 * Returns the hex digest.
 */
export function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Compute the SHA-256 hash of a .summon file in the given directory.
 * Returns the hex digest, or null if the file does not exist.
 */
export function hashSummonFile(dir: string): string | null {
  const content = readSummonFile(dir);
  return content === null ? null : hashContent(content);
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
 * Add the current .summon file hash to the trust database.
 * No-op if the .summon file does not exist.
 */
export function trustProject(dir: string): void {
  const hash = hashSummonFile(dir);
  if (hash === null) return;
  storeTrust(normalizeDir(dir), hash);
}

function normalizeDir(dir: string): string {
  try { return realpathSync(dir); } catch { return resolve(dir); }
}

/** The only trust DB writer: one locked read-modify-write (SE-L5), published atomically (BE-M3), so concurrent grants all persist. */
function storeTrust(normalizedDir: string, hash: string): void {
  mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  withFileLock(TRUST_FILE, () => {
    const db = loadTrustDb();
    db[normalizedDir] = hash;
    atomicWrite(TRUST_FILE, JSON.stringify(db, null, 2) + "\n", { encoding: "utf-8", mode: 0o600 });
  });
  trustCache.delete(normalizedDir);
}

/** SE-L1: whether exactly these `.summon` bytes are trusted for `dir`, for a read-only caller that parses the same bytes (ports). */
export function isTrustedContent(dir: string, content: string): boolean {
  return loadTrustDb()[normalizeDir(dir)] === hashContent(content);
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
  throw new UntrustedSummonError(normalizedDir, content, loadTrustDb()[normalizedDir] !== undefined);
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
  const normalizedDir = normalizeDir(targetDir);
  const summonPath = join(targetDir, ".summon");
  if (!existsSync(summonPath)) return;
  // If we can't determine the hash (e.g., permission error), skip the check
  // rather than blocking. A SummonError is only thrown when we can positively
  // confirm the file is untrusted.
  let trusted: boolean;
  try {
    trusted = isTrusted(targetDir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") return; // file vanished between existsSync and read → nothing to check
    if (err instanceof SummonFileRefusedError) throw err; // SE-L1: a FIFO, device or oversized file, said as such
    // All other errors (non-OS errors like TypeError, or OS errors like EACCES) → fail closed
    throw new Error(
      `Cannot verify trust for this project; run 'summon trust ${normalizedDir}' to re-establish`,
      { cause: err },
    );
  }
  if (trusted) return;

  // Untrusted: the error carries bytes it checked (UntrustedSummonError), so `session --all` skips the project and the
  // trust prompt trusts exactly those bytes. They are read once more and checked again: the file can change meanwhile.
  let content: string | null;
  try {
    content = readSummonFile(targetDir);
  } catch (err) {
    if (err instanceof SummonFileRefusedError) throw err;
    throw new Error(`Cannot verify trust for this project; run 'summon trust ${normalizedDir}' to re-establish`, { cause: err });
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
  interactive: !!process.stdin.isTTY && !!process.stdout.isTTY,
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
  const summonPath = join(resolvedDir, ".summon");
  if (!existsSync(summonPath)) {
    fail(`No .summon file found in: ${resolvedDir}`);
    process.exit(1);
  }
  trustProject(resolvedDir);
  console.log(`Trusted .summon file in: ${resolvedDir}`);
  console.log(`SHA-256: ${hashSummonFile(resolvedDir)}`);
}
