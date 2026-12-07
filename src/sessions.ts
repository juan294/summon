import {
  chmodSync,
  closeSync,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { O_CREAT, O_EXCL, O_NOCTTY, O_NOFOLLOW, O_NONBLOCK, O_RDONLY, O_WRONLY } from "node:constants";
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { SESSIONS_DIR } from "./paths.js";
import { LAYOUT_NAME_RE, MAX_CONFIG_FILE_BYTES } from "./config.js";
import { PROJECT_NAME_RE } from "./validation.js";
import { SummonError } from "./trust.js";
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
  if (!existsSync(SESSIONS_DIR)) return [];
  // BE-M4 #605: orphaned .tmp files and dotfiles never appear as phantom entries. SE-L3 (#741): only valid session names
  // are listed (that rule excludes both), so a foreign file name is never printed raw and every listed name can be read.
  return readdirSync(SESSIONS_DIR)
    .filter(f => isValidSessionName(f))
    .sort();
}

/**
 * SE-L3: a session file Summon refuses to read. A SummonError, so the top level prints it as a branded error without the
 * debug hint, like an untrusted `.summon`; the path is escaped because the sessions directory comes from HOME.
 */
export class SessionFileRefusedError extends SummonError {
  constructor(path: string, reason: string) {
    super(`Session file ${escapeControlChars(path)}${reason}`);
    this.name = "SessionFileRefusedError";
  }
}

const NOT_REGULAR = " is not a regular file. A session must be a regular file (a symlink to one is fine).";
const TOO_LARGE = " is larger than 1 MiB.";

/** SE-L3: what a session file must be; checked on the path and again on the opened file. */
function checkSessionFile(p: string, stat: { isFile(): boolean; size: number }): void {
  if (!stat.isFile()) throw new SessionFileRefusedError(p, NOT_REGULAR);
  if (stat.size > MAX_CONFIG_FILE_BYTES) throw new SessionFileRefusedError(p, TOO_LARGE);
}

/** Reads at most MAX_CONFIG_FILE_BYTES + 1 bytes from `fd`, so a file that grew after its check is refused, not read whole. */
function readCapped(p: string, fd: number, size: number): string {
  let buffer = Buffer.alloc(size + 1);
  let length = 0;
  for (;;) {
    if (length === buffer.length) {
      if (length > MAX_CONFIG_FILE_BYTES) throw new SessionFileRefusedError(p, TOO_LARGE);
      const grown = Buffer.alloc(Math.min(buffer.length * 2, MAX_CONFIG_FILE_BYTES + 1));
      buffer.copy(grown);
      buffer = grown;
    }
    const read = readSync(fd, buffer, length, buffer.length - length, null);
    if (read === 0) break;
    length += read;
  }
  return buffer.toString("utf-8", 0, length);
}

/**
 * SE-L3 (#741): a session file is read like `.summon` (trust.ts readSummonFile). A symlink to a regular file is followed
 * (a dotfiles checkout, see the user manual). The path is checked first, so a FIFO, device or directory is refused
 * before it is opened; the open does not block, the opened file is checked again (the path can be swapped between
 * the two) and at most MAX_CONFIG_FILE_BYTES + 1 bytes are read. Each line must be a project name: a foreign file is
 * refused by line number, never echoed. Comment and blank lines are skipped. Returns null when there is no file.
 */
export function readSession(name: string): string[] | null {
  const p = sessionPath(name);
  let content: string;
  try {
    checkSessionFile(p, statSync(p));
    const fd = openSync(p, O_RDONLY | O_NONBLOCK | O_NOCTTY);
    try {
      const stat = fstatSync(fd);
      checkSessionFile(p, stat);
      content = readCapped(p, fd, stat.size);
    } finally {
      closeSync(fd);
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const projects: string[] = [];
  const lines = content.replace(/\r\n?/g, "\n").split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith("#")) continue;
    if (!PROJECT_NAME_RE.test(line)) {
      throw new SessionFileRefusedError(p, `, line ${index + 1}: not a project name (letters, digits and "_.-", 1-64 characters).`);
    }
    projects.push(line);
  }
  return projects;
}

export function writeSession(name: string, projects: string[]): void {
  for (const proj of projects) {
    if (!SESSION_NAME_RE.test(proj)) {
      throw new Error(`Invalid project name in session: "${proj}"`);
    }
  }
  mkdirSync(SESSIONS_DIR, { recursive: true, mode: 0o700 });
  chmodSync(SESSIONS_DIR, 0o700);
  const body = projects.join("\n") + "\n";
  const destination = sessionPath(name);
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
      throw new Error(`Refusing to replace a session symlink: ${name}`);
    }
    renameSync(staging, destination);
  } catch (error) {
    rmSync(staging, { force: true });
    throw error;
  }
}

export function deleteSession(name: string): boolean {
  try {
    unlinkSync(sessionPath(name));
    return true;
  } catch {
    return false;
  }
}
