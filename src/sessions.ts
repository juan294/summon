import {
  accessSync,
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { O_CREAT, O_EXCL, O_NOFOLLOW, O_WRONLY, X_OK } from "node:constants";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { SESSIONS_DIR } from "./paths.js";
import { LAYOUT_NAME_RE, readCappedRegularFile } from "./config.js";
import { PROJECT_NAME_RE, PROJECT_NAME_RULE } from "./validation.js";
import { SummonError } from "./trust.js";
import { assertDirectoryPlace, brokenLink, directoryInTheWay, getErrorMessage, isBrokenLink } from "./utils.js";
import { shellQuote } from "./shell-escape.js";
import { escapeControlChars } from "./ui/sanitize.js";

const SESSION_NAME_RE = LAYOUT_NAME_RE;
const SESSIONS_DIR_RESOLVED = resolve(SESSIONS_DIR) + sep;

export function isValidSessionName(name: string): boolean {
  return SESSION_NAME_RE.test(name);
}

export function sessionPath(name: string): string {
  if (!SESSION_NAME_RE.test(name)) throw new Error(`Invalid session name: "${name}"`);
  const p = join(SESSIONS_DIR, name);
  if (!resolve(p).startsWith(SESSIONS_DIR_RESOLVED)) {
    throw new Error(`Invalid session path: "${name}"`);
  }
  return p;
}

export function listSessions(): string[] {
  // BE-M4 #605: orphaned .tmp files and dotfiles never appear as phantom entries. SE-L3 (#741): only valid session names
  // are listed (that rule excludes both), so a foreign file name is never printed raw and every listed name can be read.
  return usingSessions(SESSIONS_DIR, "read", () => existsSync(SESSIONS_DIR) ? readdirSync(SESSIONS_DIR) : [])
    .filter(f => isValidSessionName(f))
    .sort();
}

/**
 * The name under which a session is stored, or undefined when there is none. A disk that ignores letter case keeps the
 * spelling of the first save: `Work` and `work` are one file there (sessions-tabs F6).
 */
export function storedSessionName(name: string): string | undefined {
  const path = sessionPath(name);
  return usingSessions(path, "read", () => {
    const own = lstatSync(path, { throwIfNoEntry: false });
    if (!own) return undefined;
    const names = readdirSync(SESSIONS_DIR);
    if (names.includes(name)) return name;
    return names.find((other) => other.toLowerCase() === name.toLowerCase() && lstatSync(join(SESSIONS_DIR, other), { throwIfNoEntry: false })?.ino === own.ino) ?? name;
  });
}

/**
 * SE-L3: a session file Summon refuses to read. A SummonError, so the top level prints it as a branded error without the
 * debug hint, like an untrusted `.summon`; the path is escaped because the sessions directory comes from HOME.
 */
function sessionFileRefused(path: string, reason: string): SummonError {
  return new SummonError(`Session file ${escapeControlChars(path)}${reason}`);
}

/**
 * sessions-tabs F9: one step on the session files. What the system refuses becomes one line with the path and what to do
 * about it, without the name of a temporary file; an error without a system code passes unchanged.
 */
function usingSessions<T>(path: string, use: "read" | "saved" | "removed", step: () => T): T {
  try {
    assertDirectoryPlace(SESSIONS_DIR, "its sessions");
  } catch (error) {
    throw new SummonError(escapeControlChars(getErrorMessage(error)));
  }
  try {
    return step();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (error instanceof SummonError || code === undefined) throw error;
    throw new SessionFileError(sessionObstacle(path, use, code, getErrorMessage(error)));
  }
}

/** `reason` is the message without what to do about it, for a file that is replaced meanwhile. */
export class SessionFileError extends SummonError {
  readonly reason: string;
  constructor({ reason, fix = "" }: { reason: string; fix?: string }) {
    super(escapeControlChars(reason + fix));
    this.reason = escapeControlChars(reason);
  }
}

function sessionObstacle(path: string, use: string, code: string, message: string): { reason: string; fix?: string } {
  let reachable = true;
  try { accessSync(SESSIONS_DIR, X_OK); } catch { reachable = false; }
  if (reachable && isBrokenLink(path)) return { reason: brokenLink(path) };
  if (reachable && path !== SESSIONS_DIR && lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return { reason: directoryInTheWay(path) };
  const directory = existsSync(SESSIONS_DIR) ? SESSIONS_DIR : dirname(SESSIONS_DIR);
  // macOS answers EPERM, not EACCES, for a locked file (the Finder's "Locked", the flag uchg), whatever the permissions say.
  const both = path !== SESSIONS_DIR && existsSync(path);
  const fix = code === "EPERM" && use !== "read" ? ` If ${both ? "the file or its directory" : "the directory"} is locked, unlock ${both ? "both" : "it"} with chflags nouchg ${[directory, ...(both ? [path] : [])].map((target) => shellQuote(target)).join(" ")}, then retry.`
    : code === "EACCES" || code === "EPERM" ? ` Fix the permissions of ${reachable && use === "read" ? path : directory}, then retry.` : "";
  return { reason: `${path === SESSIONS_DIR ? "The sessions directory" : "Session file"} ${path} cannot be ${use} (${message.split(", ")[0]}).`, fix };
}

const NOT_REGULAR = " is not a regular file. A session must be a regular file (a symlink to one is fine).";
const TOO_LARGE = " is larger than 1 MiB.";

/**
 * SE-L3 (#741): a session file is read like `.summon`, through config.ts readCappedRegularFile. A symlink to a regular
 * file is followed (a dotfiles checkout, see the user manual). The path is checked first, so a FIFO, device or
 * directory is refused before it is opened; the open does not block, the opened file is checked again (the path can
 * be swapped between the two) and at most MAX_CONFIG_FILE_BYTES + 1 bytes are read. Each line must be a project name:
 * a foreign file is refused by line number, never echoed. Comment and blank lines are skipped. Returns null when there
 * is no file.
 */
export function readSession(name: string): string[] | null {
  const p = sessionPath(name);
  const content = usingSessions(p, "read", () => {
    const text = readCappedRegularFile(p, (reason) =>
      sessionFileRefused(p, reason === "not a regular file" ? NOT_REGULAR : TOO_LARGE));
    if (text === null && isBrokenLink(p)) throw new SummonError(escapeControlChars(brokenLink(p)));
    return text;
  });
  if (content === null) return null;
  const projects: string[] = [];
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) continue;
    if (!PROJECT_NAME_RE.test(line)) {
      throw sessionFileRefused(p, `, line ${index + 1}: not a project name. Names must ${PROJECT_NAME_RULE}.`);
    }
    projects.push(line);
  }
  return projects;
}

export function writeSession(name: string, projects: string[]): void {
  for (const proj of projects) {
    if (!PROJECT_NAME_RE.test(proj)) {
      throw new Error(`Invalid project name in session: "${proj}"`);
    }
  }
  const destination = sessionPath(name);
  usingSessions(destination, "saved", () => replaceSessionFile(destination, projects.join("\n") + "\n"));
}

function replaceSessionFile(destination: string, body: string): void {
  mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
  chmodSync(SESSIONS_DIR, 0o700);
  const staging = join(SESSIONS_DIR, `.session-${randomUUID()}.tmp`);
  const fd = openSync(staging, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600);
  try {
    try {
      fchmodSync(fd, 0o600);
      writeFileSync(fd, body, "utf-8");
    } finally {
      closeSync(fd);
    }
    if (lstatSync(destination, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new SummonError(escapeControlChars(isBrokenLink(destination) ? brokenLink(destination)
        : `${destination} is a symbolic link, so Summon does not replace it. Edit the file it leads to or remove the link, then retry.`));
    }
    renameSync(staging, destination);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
}

export function deleteSession(name: string): boolean {
  const path = sessionPath(name);
  return usingSessions(path, "removed", () => {
    try {
      unlinkSync(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  });
}
