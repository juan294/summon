import {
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
import { O_CREAT, O_EXCL, O_NOFOLLOW, O_WRONLY } from "node:constants";
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { SESSIONS_DIR } from "./paths.js";
import { LAYOUT_NAME_RE, readCappedRegularFile } from "./config.js";
import { PROJECT_NAME_RE, PROJECT_NAME_RULE } from "./validation.js";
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
function sessionFileRefused(path: string, reason: string): SummonError {
  return new SummonError(`Session file ${escapeControlChars(path)}${reason}`);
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
  const content = readCappedRegularFile(p, (reason) =>
    sessionFileRefused(p, reason === "not a regular file" ? NOT_REGULAR : TOO_LARGE));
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
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
