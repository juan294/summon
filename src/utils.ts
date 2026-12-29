import { chmodSync, closeSync, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, writeFileSync, renameSync, unlinkSync, statSync, accessSync, constants as fsConstants } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, dirname, join, resolve, sep } from "node:path";
import { homedir, availableParallelism } from "node:os";
import { randomBytes } from "node:crypto";
import { supportsColor } from "./ui/color-support.js";
import { holdProgress } from "./ui/progress.js";

export { supportsColor };

/** A case variant may read a project's artifact only if the filesystem opens the entry under its stored spelling. */
export function matchesProjectEntry(requested: string, stored: string, entry: string, suffix: string): boolean {
  if (requested === stored) return true;
  if (requested.toLowerCase() !== stored.toLowerCase()) return false;
  try {
    const storedEntry = join(dirname(entry), stored + suffix);
    return !lstatSync(entry).isSymbolicLink() && !lstatSync(storedEntry).isSymbolicLink()
      && realpathSync.native(entry) === realpathSync.native(storedEntry);
  } catch {
    return false;
  }
}

/** The largest file Summon reads from its own state directories (as the cap of a config file). */
export const MAX_STATE_FILE_BYTES = 1_048_576;

/** A directory, or a link to one, where Summon keeps a file. */
export function directoryInTheWay(path: string): string {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return linkToDirectory(path);
  return `${path} is a directory, not a file. Move it away, then retry.`;
}

/** A symbolic link whose target is missing, or that leads back to itself. */
export function brokenLink(path: string): string {
  return `${path} is a symbolic link that leads to no file. Restore that file or remove the link, then retry.`;
}

/** A symbolic link to a directory where Summon keeps a file. */
function linkToDirectory(path: string): string {
  return `${path} is a symbolic link to a directory (${realpathSync(path)}), not to a file. Replace the link, then retry.`;
}

/** Whether a symbolic link at `path` leads nowhere (missing target, or a loop). */
export function isBrokenLink(path: string): boolean {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  try {
    statSync(path);
    return false;
  } catch (error) {
    return ["ENOENT", "ELOOP", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
  }
}

/** Something that is no directory stands where Summon keeps `what`: the message says what to move. An absent directory is fine. */
export function assertDirectoryPlace(directory: string, what: string): void {
  if (isBrokenLink(directory)) throw new Error(`${directory} is a symbolic link that leads to no directory, so Summon has no place for ${what}. Restore that directory or remove the link, then retry.`);
  const stat = statSync(directory, { throwIfNoEntry: false });
  if (stat && !stat.isDirectory()) throw new Error(`${directory} is not a directory, so Summon has no place for ${what}. Move it away, then retry.`);
}

/**
 * The read of a file Summon keeps in its own directories: a record, a launch manifest, a liveness marker, a pane file,
 * the project registry, the config and projects files, the trust database, a snapshot. SE-L1, as config.ts
 * readCappedRegularFile (the read of a file the user supplies, with a refusal each caller words): the path is checked first (a symlink is followed), so
 * a FIFO or device is refused without being opened and can never block the read (known issue S4 of v2.3.4: a status
 * read hung on a marker replaced by a named pipe). The descriptor, opened without blocking, is checked again (the path
 * can change between the two) and read. It throws as `readFileSync` does when there is no file (ENOENT) or the file
 * cannot be read; a file of another kind, or larger than `maxBytes`, throws an error that has no code.
 */
export function readRegularFile(path: string, maxBytes = MAX_STATE_FILE_BYTES): string {
  const check = (stat: { isFile(): boolean; isDirectory(): boolean; size: number }): void => {
    if (!stat.isFile() && stat.isDirectory()) throw new Error(directoryInTheWay(path));
    if (!stat.isFile()) throw new Error(`${path} is not a regular file`);
    if (stat.size > maxBytes) throw new Error(`${path} is larger than ${maxBytes} bytes`);
  };
  check(statSync(path));
  const fd = openSync(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOCTTY);
  try {
    const stat = fstatSync(fd);
    check(stat);
    const buffer = Buffer.alloc(stat.size);
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    return buffer.toString("utf-8", 0, length);
  } finally {
    closeSync(fd);
  }
}

/**
 * Regex for safe bare command names — only letters, digits, hyphens, dots, underscores, plus signs.
 * Absolute paths never match; resolveCommand handles them separately.
 */
export const SAFE_COMMAND_RE = /^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/;

/**
 * Write `content` to `path` atomically: first write to a temporary file unique to this
 * call (`<path>.<pid>.<random hex>.tmp`), then rename it (atomic on POSIX) to the final
 * path. This prevents a crash mid-write from leaving a truncated or corrupt file.
 *
 * Accepts the same optional options as `writeFileSync` (mode, encoding, etc.).
 */
export function atomicWrite(path: string, content: string, options?: Parameters<typeof writeFileSync>[2], beforeRename?: () => void): void {
  const tmpPath = `${path}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
  // SE-L4 #574: default mode 0o600 (defense-in-depth — a tmp/file must never land
  // with a umask-wide mode if the caller forgets to specify one).
  const resolvedOptions: Parameters<typeof writeFileSync>[2] =
    options == null ? { mode: 0o600 } : options;
  try {
    writeFileSync(tmpPath, content, resolvedOptions);
    beforeRename?.();
    renameSync(tmpPath, path);
  } catch (err) {
    // BE-M4 #605: clean up the temp file of a write or rename that failed, for example on a full disk (best-effort)
    try { unlinkSync(tmpPath); } catch { /* ignore cleanup errors */ }
    if ((err as NodeJS.ErrnoException).code === "EISDIR") throw new Error(directoryInTheWay(path), { cause: err });
    throw err;
  }
  sweepAbandonedWrites(path);
}

/**
 * `atomicWrite` for a file the user may keep elsewhere (`config`, `projects`, `trust.json`, a layout): a symbolic link
 * into a dotfiles checkout stays a link, and its target gets the content and keeps its mode. A link that leads nowhere
 * or to a directory is refused.
 */
export function atomicWriteUserFile(path: string, content: string, options?: Parameters<typeof writeFileSync>[2]): void {
  if (isBrokenLink(path)) throw new Error(brokenLink(path));
  if (!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) return atomicWrite(path, content, options);
  const target = realpathSync(path);
  const stat = statSync(target);
  if (stat.isDirectory()) throw new Error(linkToDirectory(path));
  try {
    atomicWrite(target, content, options);
    // A mode that keeps the owner from reading would hide what was just written.
    if (stat.mode & 0o400) chmodSync(target, stat.mode & 0o777);
    sweepAbandonedWrites(path);
  } catch (error) {
    if (!["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    throw new Error(`${path} is a symbolic link to ${target}, which Summon cannot write (${(error as NodeJS.ErrnoException).code}). Fix its permissions or replace the link with a file, then retry.`, { cause: error });
  }
}

/**
 * Remove the temporary files that writers of `path` left when they were killed before their rename. Only a file of this
 * exact form whose process is proven gone. Best effort: the write itself is done.
 */
function sweepAbandonedWrites(path: string): void {
  try {
    const prefix = `${basename(path)}.`;
    for (const name of readdirSync(dirname(path))) {
      const pid = name.startsWith(prefix) ? /^([1-9]\d*)\.[0-9a-f]{12}\.tmp$/.exec(name.slice(prefix.length))?.[1] : undefined;
      if (pid === undefined) continue;
      try { process.kill(Number(pid), 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
        try { unlinkSync(join(dirname(path), name)); } catch { /* one that cannot go must not keep the others */ }
      }
    }
  } catch { /* best effort */ }
}

/**
 * Join `name` under `root` and refuse any result that escapes the root (path traversal).
 * `label` names the artifact family in the error ("Invalid status path: ...").
 */
export function confinedPath(root: string, name: string, label: string): string {
  const filePath = join(root, name);
  if (!resolve(filePath).startsWith(resolve(root) + sep)) {
    throw new Error(`Invalid ${label} path: "${name}"`);
  }
  return filePath;
}

/** @internal — exported for testing only */
export const GHOSTTY_PATHS = [
  "/Applications/Ghostty.app",
  join(homedir(), "Applications", "Ghostty.app"),
];

/**
 * Check whether Ghostty.app is installed at any known location.
 */
export function isGhosttyInstalled(): boolean {
  return GHOSTTY_PATHS.some((p) => existsSync(p));
}

/** Application name used in AppleScript `tell` blocks. */
export const GHOSTTY_APP_NAME = "Ghostty";

/** Environment variable set inside summon workspaces to detect nesting. */
export const SUMMON_WORKSPACE_ENV = "SUMMON_WORKSPACE";

/**
 * Thrown by `promptUser` when the user cancels via Ctrl+C or EOF.
 * Callers that want exit-on-cancel can catch this at the top level;
 * wizard callers can catch it to clean up resources before exiting.
 */
export class PromptCancelled extends Error {
  constructor(message = "Cancelled") {
    super(message);
    this.name = "PromptCancelled";
  }
}

/** UX-L3: the exit status of every user cancel (Ctrl+C, Escape, EOF, or declining a prompt): 128 + SIGINT. */
export const CANCELLED_EXIT_CODE = 130;

/** UX-L3: the exit status for an error that reached the top level: a user cancel is 130, anything else 1. */
export function exitCodeFor(error: unknown): number {
  return error instanceof PromptCancelled ? CANCELLED_EXIT_CODE : 1;
}

/** PE-L3: a quick lookup (`which`, `command -v`, `open`) is killed after 5 s instead of hanging the CLI. */
export const QUICK_PROCESS_LIMITS = { timeout: 5000, killSignal: "SIGKILL" } as const;

/**
 * Prompt the user with a question via readline and return the trimmed answer.
 * Dynamically imports node:readline so callers that never prompt pay no cost.
 * Throws `PromptCancelled` on Ctrl+C or EOF instead of calling process.exit,
 * allowing callers to perform cleanup before exiting.
 */
export async function promptUser(question: string): Promise<string> {
  const { createInterface } = await import("node:readline");
  if (process.stdin.readableEnded) throw new PromptCancelled();
  const release = holdProgress();
  return new Promise<string>((resolve, reject) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const onClose = () => {
      // Ctrl+C or EOF — throw so callers can clean up
      console.log();
      reject(new PromptCancelled("Cancelled"));
    };
    rl.on("close", onClose);
    rl.question(question, (answer) => {
      rl.off("close", onClose);
      rl.close();
      resolve(answer.trim());
    });
  }).finally(release);
}

/**
 * Format a user-facing error message with a consistent branded prefix.
 * Output: "summon: error: <msg>" — with red ✗ prefix when colors are supported.
 * Use this for all user-facing errors to ensure a uniform presentation.
 *
 * UX-H1 (#598): centralises the error prefix so callers don't embed it inline.
 */
export function formatUserError(msg: string): string {
  // Errors go to stderr, so stderr decides the color (UX-L3 #731).
  if (supportsColor(process.stderr)) {
    // red ✗ (U+2717) + "summon: error:" prefix in bold-red
    return `\x1b[31m✗ summon: error:\x1b[0m ${msg}`;
  }
  return `summon: error: ${msg}`;
}

/** The command a "Usage: summon <command> ..." message is about (UX-L1 #729). */
const USAGE_COMMAND_RE = /^Usage: summon ([a-z][a-z-]*)\b/;

/**
 * Print an error message followed by a usage hint, then exit with code 1.
 * Consolidates the repeated `console.error(msg); console.error("Run 'summon --help'..."); process.exit(1)` pattern.
 * When called without a message, only the usage hint is printed before exiting.
 * The message is emitted via formatUserError so it carries the branded prefix (#598).
 * The hint names the command's own help (`summon <command> --help`): the command given, or the one a
 * "Usage: summon <command>" message names; otherwise the global help (UX-L1 #729).
 */
export function exitWithUsageHint(message?: string, command?: string): never {
  if (message) {
    process.stderr.write(`${formatUserError(message)}\n`);
  }
  const helpCommand = command ?? USAGE_COMMAND_RE.exec(message ?? "")?.[1];
  process.stderr.write(`Run 'summon ${helpCommand ? `${helpCommand} ` : ""}--help' for usage information.\n`);
  process.exit(1);
}

/**
 * Safely extract a message from an unknown catch value.
 * Returns `.message` for Error instances, `String(err)` for everything else.
 */
export function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** True when `path` is a regular file (symlinks followed) that the current user can execute. */
export function isExecutableFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** C0, DEL and C1 control characters: never valid in a command, a selector or displayed process text. */
// eslint-disable-next-line no-control-regex -- the point is to reject control characters
export const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f]/;

/**
 * Resolve a command to its full path, or return null if not found.
 * An absolute path is returned unchanged when it names an executable file (no realpath, so a
 * symlink pin such as /opt/homebrew/bin/<tool> keeps following upgrades).
 * Returns null without calling the shell if the command name is invalid.
 * Uses /usr/bin/which directly to avoid shell invocation.
 */
export function resolveCommand(cmd: string): string | null {
  if (CONTROL_CHARS_RE.test(cmd)) return null;
  if (cmd.startsWith("/")) return isExecutableFile(cmd) ? cmd : null;
  if (!SAFE_COMMAND_RE.test(cmd)) return null;
  try {
    return execFileSync("/usr/bin/which", [cmd], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      ...QUICK_PROCESS_LIMITS,
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Why resolveCommand returned null, for the failure message:
 * - "missing-path": an absolute path that is missing or not executable
 * - "bad-form": neither a bare command name nor an absolute path (~/x, ./x, bin/x, metacharacters,
 *   control characters)
 * - "missing-name": a valid bare name that is not on PATH (the install flow applies)
 */
export type CommandFailureKind = "missing-path" | "bad-form" | "missing-name";

export function describeCommandFailure(cmd: string): CommandFailureKind {
  if (CONTROL_CHARS_RE.test(cmd)) return "bad-form";
  if (cmd.startsWith("/")) return "missing-path";
  if (!SAFE_COMMAND_RE.test(cmd)) return "bad-form";
  return "missing-name";
}

/** User-facing path to the Accessibility settings pane. */
export const ACCESSIBILITY_SETTINGS_PATH = "System Settings > Privacy & Security > Accessibility";

/** Hint telling users to find and enable Ghostty in the Accessibility list. */
export const ACCESSIBILITY_ENABLE_HINT = "Find Ghostty in the list and enable it.";

/** Explanation of why Ghostty needs Accessibility permission. */
export const ACCESSIBILITY_REQUIRED_MSG = "Ghostty needs Accessibility permission to control panes via System Events.";

/**
 * Check whether an osascript error is an Accessibility permission denial: its English words, or kAXErrorAPIDisabled
 * (-25211) in any language. An older macOS answers the same words with -1719, but that is also the code of an index that
 * is not there ("Can't get window 1 of process Ghostty"), which no permission repairs.
 */
export function isAccessibilityError(message: string): boolean {
  return message.includes("assistive access") || message.includes("-25211");
}

/**
 * Probe whether the current terminal has macOS Accessibility permission.
 * Summon uses System Events (for auto-resize and new-window) which requires
 * the calling terminal app to be granted Accessibility access.
 * "granted" when System Events answers, "denied" when osascript fails, and "unknown" when it did not
 * answer within 2 s (PE-L3: a slow System Events is not a denial; the workspace script reports a real one).
 */
export function probeAccessibility(): "granted" | "denied" | "unknown" {
  try {
    execFileSync(
      "osascript",
      ["-e", 'tell application "System Events" to get name of first process'],
      // The caller words a denial; osascript's own text would repeat it.
      { encoding: "utf-8", timeout: 2000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"] },
    );
    return "granted";
  } catch (caught) {
    return (caught as NodeJS.ErrnoException).code === "ETIMEDOUT" ? "unknown" : "denied";
  }
}

/** False only for a probe that answered "denied": a launch proceeds when the probe timed out. */
export function checkAccessibility(): boolean {
  return probeAccessibility() !== "denied";
}

/**
 * Open System Settings directly to the Accessibility pane.
 * Silently fails if the `open` command errors — manual instructions
 * are always shown alongside this call.
 */
export function openAccessibilitySettings(): void {
  try {
    execFileSync("open", [
      "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    ], QUICK_PROCESS_LIMITS);
  } catch {
    // Silently fail — the manual instructions are always shown alongside
  }
}

/**
 * AR-M1 #603: Shared async git helper used by status.ts, briefing.ts.
 * Runs `git -C <dir> <args>` and returns trimmed stdout.
 * Throws on non-zero exit (callers catch and map to null / []).
 *
 * `_gitExecFileAsync` is lazily initialized on first call so that test files
 * that partially mock node:child_process (only execFileSync) do not fail at
 * module load time. Once initialized, the same function is reused for all calls
 * to preserve micro-task ordering in concurrent invocations.
 * Call `resetGitOutputCache()` in tests to force re-initialization.
 */
type ExecFileAsyncFn = (
  cmd: string,
  args: string[],
  opts: ReturnType<typeof gitProcessOptions>,
) => Promise<{ stdout: string; stderr: string }>;

let _gitExecFileAsync: ExecFileAsyncFn | undefined;
// Singleton init promise — prevents concurrent callers from each running the
// dynamic imports independently and introducing micro-task ordering differences.
let _gitExecFileAsyncInitPromise: Promise<ExecFileAsyncFn> | undefined;

async function getGitExecFileAsync(): Promise<ExecFileAsyncFn> {
  if (_gitExecFileAsync !== undefined) return _gitExecFileAsync;
  if (_gitExecFileAsyncInitPromise === undefined) {
    _gitExecFileAsyncInitPromise = (async () => {
      const { execFile } = await import("node:child_process");
      const { promisify } = await import("node:util");
      _gitExecFileAsync = promisify(execFile) as ExecFileAsyncFn;
      return _gitExecFileAsync;
    })();
  }
  return _gitExecFileAsyncInitPromise;
}

const utf8Path = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A path of raw Git output. Bytes that are not UTF-8 would all become the same character, so such a name is quoted with octal escapes, as Git shows it. */
function gitPath(raw: string): string {
  try {
    return utf8Path.decode(Buffer.from(raw, "latin1"));
  } catch {
    return `"${raw.replace(/["\\]/g, "\\$&").replace(/[^ -~]/g, (byte) => `\\${byte.charCodeAt(0).toString(8).padStart(3, "0")}`)}"`;
  }
}

/** Porcelain v1 -z (read raw) has two status columns, a space, and an unquoted destination. Rename and copy add a source. */
export function dirtyPaths(raw: string): string[] {
  const entries = raw.split("\0");
  if (entries.pop() !== "") throw new Error("Truncated git status");
  const paths: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.length < 4 || entry.startsWith("  ") || !/^(?:[ MTADRCU]{2}|\?\?|!!) /.test(entry)) throw new Error("Invalid git status");
    paths.push(gitPath(entry.slice(3)));
    if (/[RC]/.test(entry.slice(0, 2)) && !entries[++i]) throw new Error("Missing git status source");
  }
  return paths;
}

export interface GitReadOptions {
  /** The output as it is, one character per byte (latin1), instead of trimmed text. */
  raw?: boolean;
  /** The `performance.now()` time at which this read must be over. */
  deadline?: number;
}

/** Output past this limit ends a Git read. A snapshot has a lower limit of its own, so it reports its size first. */
const GIT_OUTPUT_LIMIT = 16 * MAX_STATE_FILE_BYTES;

/** What both Git helpers pass to the process: bounded time and output, and messages in one language for `gitFailure`. */
function gitProcessOptions({ raw, deadline }: GitReadOptions) {
  const timeout = deadline === undefined ? 5000 : Math.min(5000, Math.floor(deadline - performance.now()));
  if (timeout <= 0) throw new Error("Git deadline expired");
  return {
    encoding: raw ? "latin1" as const : "utf-8" as const,
    timeout,
    maxBuffer: GIT_OUTPUT_LIMIT,
    // BE-L3 #619: force-kill a git process that ignores SIGTERM on timeout
    killSignal: "SIGKILL" as const,
    env: { ...gitSafeEnv(), LC_ALL: "C" },
  };
}

export type GitFailure = { kind: "no-repository" | "too-large" | "other" } | { kind: "no-commits"; branch: string };

/** Why a `gitOutput` or `gitOutputSync` call failed, for the failures that say something about the directory. */
export function gitFailure(error: unknown): GitFailure {
  const { code, status, stderr } = error as { code?: unknown; status?: unknown; stderr?: unknown };
  if (code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return { kind: "too-large" };
  // Exit 128: the sync helper reports it as `status`, the async one as `code`.
  if ((status ?? code) !== 128 || typeof stderr !== "string") return { kind: "other" };
  // Other "not a git repository" texts name a broken link to a repository.
  if (/^fatal: not a git repository \(or any (?:of the parent directories\): \.git|parent up to mount point )/m.test(stderr)) return { kind: "no-repository" };
  const branch = /^fatal: your current branch '(.+)' does not have any commits yet$/m.exec(stderr)?.[1];
  return branch === undefined ? { kind: "other" } : { kind: "no-commits", branch };
}

/** The options of `git rev-parse` whose answer `hasWorkingTree` reads. */
export const WORKING_TREE_QUERY = ["--is-inside-git-dir", "--absolute-git-dir"] as const;

/**
 * Whether a directory whose repository Git calls bare has a working tree all the same. A wrong `core.bare` setting gives
 * the answer of a bare repository, and then the changed files are not known. A bare repository for dotfiles also has an
 * index, but the directory is then the repository itself.
 */
export function hasWorkingTree(answer: string): boolean {
  const [inside, ...gitDir] = answer.split("\n");
  return inside === "false" && existsSync(join(gitDir.join("\n"), "index"));
}

export async function gitOutput(dir: string, args: string[], options: GitReadOptions = {}): Promise<string> {
  const execFileAsync = await getGitExecFileAsync();
  const { stdout } = await execFileAsync("git", ["-C", dir, ...args], gitProcessOptions(options));
  return options.raw ? stdout : stdout.trim();
}

/** @internal — exported for testing only (AR-M1 #603) */
export function resetGitOutputCache(): void {
  _gitExecFileAsync = undefined;
  _gitExecFileAsyncInitPromise = undefined;
}

/** AR-M1 #603: Shared sync git helper used by snapshot.ts. stderr is captured, not shown: `gitFailure` reads it. */
export function gitOutputSync(dir: string, args: string[], options: GitReadOptions = {}): string {
  const stdout = execFileSync("git", ["-C", dir, ...args], { ...gitProcessOptions(options), stdio: ["ignore", "pipe", "pipe"] });
  return options.raw ? stdout : stdout.trim();
}

/**
 * Returns process.env with git context variables removed.
 * Prevents inherited Git context variables (e.g. from a pre-commit hook)
 * from overriding the -C flag and making every directory appear as the current repo.
 *
 * PE-M2 #608: the cleaned env is computed once (lazy) and memoized — rest-spreading
 * process.env on every git call was wasteful. Call `resetGitSafeEnvCache()` in tests
 * to force recomputation after replacing process.env.
 */
let _gitSafeEnvCache: NodeJS.ProcessEnv | undefined;

export function gitSafeEnv(): NodeJS.ProcessEnv {
  if (_gitSafeEnvCache === undefined) {
    const {
      GIT_DIR: _gd,
      GIT_WORK_TREE: _gwt,
      GIT_INDEX_FILE: _gif,
      GIT_COMMON_DIR: _gcd,
      ...clean
    } = process.env;
    _gitSafeEnvCache = clean;
  }
  return _gitSafeEnvCache;
}

/** @internal — exported for testing only (PE-M2 #608) */
export function resetGitSafeEnvCache(): void {
  _gitSafeEnvCache = undefined;
}

/**
 * Returns true when SUMMON_DEBUG=1 is set in the environment.
 */
export const isDebug = (): boolean => process.env["SUMMON_DEBUG"] === "1";

/**
 * Write a debug message to stderr, but only when SUMMON_DEBUG=1.
 * Each message includes an ISO timestamp for post-launch triage.
 */
export function debugLog(...args: unknown[]): void {
  if (isDebug()) {
    const timestamp = new Date().toISOString();
    process.stderr.write(`[summon:debug ${timestamp}] ${args.join(" ")}\n`);
  }
}

/** Both stdin and stdout are terminals, so a prompt can be shown and answered (the first-run wizard, the trust prompt). */
export function isInteractiveTerminal(): boolean {
  return !!process.stdin.isTTY && !!process.stdout.isTTY;
}

/**
 * Run a terminal write or mode change that may fail only because the terminal is gone (WB L1, WB M4: after a hangup
 * it fails with EIO). The failure is dropped: it must never replace the outcome the caller reports.
 */
export function unlessTerminalGone(write: () => void): void {
  try {
    write();
  } catch {
    // the terminal is gone
  }
}

/**
 * Bounded-concurrency map that preserves input order.
 * Runs at most `limit` concurrent async tasks. `limit` must be >= 1.
 *
 * **Rejection contract:** if any `fn(item)` rejects, `runPool` rejects with
 * that error and remaining in-flight results are discarded. This mirrors
 * `Promise.all` semantics. Callers that need per-item resilience (e.g.
 * briefing, ports, monitor) must catch inside `fn` rather than relying on
 * `runPool` to swallow errors.
 */
export async function runPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let next = 0;
  const n = Math.max(1, Math.min(limit, items.length));
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!, i);
    }
  }
  await Promise.all(Array.from({ length: n }, worker));
  return results;
}

/**
 * Default concurrency cap for parallel I/O fan-out (git subprocesses, fs scans).
 * Parallel on big machines, gentle on small ones. `os.availableParallelism` is
 * always present on the supported Node range (>=22.12).
 */
export function ioConcurrency(): number {
  return Math.max(2, Math.min(8, availableParallelism()));
}

/**
 * AR-L2 (#617): Single shared I/O concurrency constant computed once at module
 * load. Consumers (briefing.ts, ports.ts, monitor.ts) import this instead of
 * each calling `ioConcurrency()` independently. Value is process-constant so
 * computing it once is both correct and efficient.
 *
 * The try/catch guards against test environments that mock node:os without
 * exporting availableParallelism; production code is never affected.
 */
export const IO_CONCURRENCY: number = (() => {
  try { return ioConcurrency(); } catch { return 4; }
})();

/**
 * Single-keypress yes/no confirmation.
 *
 * Accepts:
 *   y / Y        → true
 *   n / N        → false
 *   Enter (\r or \n) → false (default no)
 *   Escape (\x1b)    → throws PromptCancelled
 *   Ctrl+C (\x03)    → throws PromptCancelled
 *   Ctrl+D (\x04)    → throws PromptCancelled (EOF, like a closed stdin)
 *
 * WB T1: a paste or automation can deliver the key and Enter in one read, so y, Y, n or N followed only by CR/LF
 * ("y\r", "Y\r\n") decides the same as the key, and a read of only CR/LF is Enter. Longer text ("yes", "yy") decides
 * nothing. Other keys are ignored — waits for the next keypress.
 */
export async function confirm(question: string): Promise<boolean> {
  const release = holdProgress();
  return new Promise<boolean>((resolve, reject) => {
    process.stdout.write(`${question} [y/N] `);
    const stdin = process.stdin;
    const hasRawMode = typeof stdin.setRawMode === "function";
    const cleanup = () => {
      stdin.off("end", onEnd);
      stdin.off("data", onKey);
      if (hasRawMode) stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onEnd = () => {
      cleanup();
      reject(new PromptCancelled());
    };
    const onKey = (chunk: string) => {
      // One decision key (or none: Enter) followed only by CR/LF reads as that key.
      const key = /^[yYnN]?[\r\n]+$/.test(chunk) ? chunk[0]! : chunk;
      if (key === "\x03" || key === "\x04" || key === "\x1b") {
        onEnd();
      } else if (["y", "Y", "n", "N", "\r", "\n"].includes(key)) {
        cleanup();
        resolve(key === "y" || key === "Y");
      } else {
        stdin.once("data", onKey);
      }
    };
    if (stdin.readableEnded) {
      onEnd();
      return;
    }
    if (hasRawMode) stdin.setRawMode(true);
    stdin.setEncoding("utf-8");
    stdin.on("end", onEnd);
    stdin.once("data", onKey);
    stdin.resume();
  }).finally(release);
}
