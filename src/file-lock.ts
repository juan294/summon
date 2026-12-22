import { accessSync, closeSync, constants, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, renameSync, rmdirSync, unlinkSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";

const pause = new Int32Array(new SharedArrayBuffer(4));

/**
 * BE-L2: an owner token older than this is stale whatever the PID probe says (a reused PID, or
 * EPERM). A token dated this far in the future (the clock jumped back) is stale too. It is the
 * bound of the synchronous locks (`withFileLock`): each critical section is local I/O on one small
 * file (a key=value config file, a status record, the trust DB), idempotent side-file removal and at
 * most a warning written to stderr, with no subprocess, network or git call, so a transaction takes
 * milliseconds and a waiter gives up after 3 s. One minute is 20 times that wait. Only an owner
 * suspended mid-transaction (Ctrl-Z, system sleep) for a minute could lose the lock. A lock whose
 * transaction runs subprocesses (the Rex launch lock, BE-L1) passes its own, longer bound.
 */
export const STALE_LOCK_MS = 60_000;

const TOKEN_RE = /^([1-9]\d*)-[0-9a-f-]{36}\.owner$/;

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/** Remove only the observed owner's token; a replacement owner keeps the directory nonempty. True when the directory is gone. */
function removeOwner(directory: string, token?: string): boolean {
  if (token) {
    try { unlinkSync(join(directory, token)); } catch (error) {
      if (code(error) !== "ENOENT") throw error;
    }
  }
  try { rmdirSync(directory); } catch (error) {
    if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(code(error) ?? "")) throw error;
    return code(error) === "ENOENT";
  }
  return true;
}

export type LockState =
  | { kind: "absent" }
  /** Empty: an interrupted release. */
  | { kind: "released" }
  /** Not exactly one well-formed owner token: never removed automatically. */
  | { kind: "unrecognized"; entries: string[] }
  /** `live` within the lock's stale bound, `dead` once the PID is proven absent, `expired` past the bound. `renewedAt`: the token's own time (epoch ms), which its owner renews. */
  | { kind: "live" | "dead" | "expired"; pid: number; token: string; ageMs: number; renewedAt: number };

/** Why a lock is in its state, for diagnostics (raw entry names: escape before printing). */
export function describeLock(state: LockState): string {
  switch (state.kind) {
    case "absent": return "no lock";
    case "released": return "interrupted release";
    case "unrecognized": return state.entries.join(", ");
    case "live": return `held by process ${state.pid}`;
    case "dead": return `owner process ${state.pid} is gone`;
    case "expired": {
      const seconds = Math.round(Math.abs(state.ageMs) / 1000);
      return state.ageMs >= 0 ? `owner token is ${seconds} s old` : `owner token is dated ${seconds} s in the future`;
    }
  }
}

const REMOVE_BY_HAND = "Make sure no summon process is running, then remove it by hand.";

/** A lock that holds something Summon did not put there: no owner ever releases it, so waiting is vain. */
function unrecognizedLock(directory: string, entries: string): string {
  // A file name can hold terminal controls. As `escapeControlChars`; this module imports nothing of Summon.
  const shown = entries.replace(/\p{C}/gu, (char) => `\\u${char.codePointAt(0)!.toString(16).padStart(4, "0")}`);
  return `${directory} is a lock with content that Summon does not recognize (${shown}). ${REMOVE_BY_HAND}`;
}

/** A lock that macOS keeps Summon from reading, or from removing once it is stale; undefined for any other failure. */
export function lockDenied(directory: string, error: unknown): string | undefined {
  const { syscall } = error as NodeJS.ErrnoException;
  const fix = lockPermissionFix(code(error));
  if (fix === undefined) return undefined;
  return ["unlink", "rmdir", "rename", "access"].includes(syscall ?? "")
    ? `${directory} is a stale lock that cannot be removed (${code(error)}). ${fix}`
    : `lock unreadable: ${directory} (${code(error)}). ${fix}`;
}

/** Whether a failed step touched the lock itself, not the place around it. */
export function concernsLock(directory: string, error: unknown): boolean {
  const { path } = error as NodeJS.ErrnoException;
  return path === directory || path?.startsWith(`${directory}/`) === true;
}

/**
 * Why the lock at `directory` can never be taken, for a command that must know before it acts; undefined for one that is
 * free, held or stale. `recover`: also remove a stale lock now, so one that cannot be removed is found too. Content that
 * is not recognized is read again after a moment: another process may be in the middle of a recovery.
 */
export function lockObstacle(directory: string, options: { staleMs?: number; recover?: boolean } = {}): string | undefined {
  const read = (): LockState => {
    if (options.recover) return recoverStaleLock(directory, options.staleMs).state;
    const state = inspectLock(directory, options.staleMs);
    // A recovery removes the token, which needs write access to the directory: only looked at here. An empty one just goes.
    if (state.kind === "dead" || state.kind === "expired") {
      try { accessSync(directory, constants.W_OK | constants.X_OK); } catch (error) { if (code(error) !== "ENOENT") throw error; }
    }
    return state;
  };
  try {
    if (read().kind !== "unrecognized") return undefined;
    Atomics.wait(pause, 0, 0, 100);
    const state = read();
    return state.kind === "unrecognized" ? unrecognizedLock(directory, describeLock(state)) : undefined;
  } catch (error) {
    return lockDenied(directory, error) ?? (error as Error).message;
  }
}

/** Classify a lock directory without changing it (recovery and `summon doctor` share this rule); `staleMs` is the lock's own bound. */
export function inspectLock(directory: string, staleMs: number = STALE_LOCK_MS): LockState {
  let entries: string[];
  // Summon renames a directory to this place, which fails on a link whatever it leads to.
  if (lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`${directory} is a symbolic link, so it cannot serve as a lock. ${REMOVE_BY_HAND}`);
  try { entries = readdirSync(directory); } catch (error) {
    if (code(error) === "ENOENT") return { kind: "absent" };
    // Summon only ever puts a directory here: say what is wrong, not `scandir`. It has no code, so no permission fix follows.
    if (code(error) === "ENOTDIR") throw new Error(`${directory} is not a directory, so it cannot serve as a lock. ${REMOVE_BY_HAND}`, { cause: error });
    throw error;
  }
  if (entries.length === 0) return { kind: "released" };
  const token = entries[0]!;
  const pid = entries.length === 1 ? Number(TOKEN_RE.exec(token)?.[1]) : NaN;
  if (!Number.isSafeInteger(pid)) return { kind: "unrecognized", entries };
  let renewedAt: number;
  try { renewedAt = lstatSync(join(directory, token)).mtimeMs; } catch (error) {
    if (code(error) === "ENOENT") return { kind: "absent" }; // released meanwhile
    throw error;
  }
  const ageMs = Date.now() - renewedAt;
  let alive = true;
  try { process.kill(pid, 0); } catch (error) {
    // Only ESRCH proves absence; EPERM may be a reused PID, which the age bound settles.
    alive = code(error) !== "ESRCH";
  }
  return { kind: !alive ? "dead" : Math.abs(ageMs) > staleMs ? "expired" : "live", pid, token, ageMs, renewedAt };
}

/**
 * Rename an owner's token. APFS can answer EINVAL while another process renames or removes the token; the caller reads
 * that as "taken by another". When the token is still there after a tenth of a second of attempts, no other process
 * causes it: the error surfaces, rather than a wait for the whole lock timeout that then blames another launch.
 */
function takeToken(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (code(error) !== "EINVAL" || !lstatSync(from, { throwIfNoEntry: false })) throw error;
      if (attempt === 20) throw new Error(`Could not take over the expired lock ${dirname(from)}: ${(error as Error).message}. ${REMOVE_BY_HAND}`, { cause: error });
    }
    Atomics.wait(pause, 0, 0, 5);
  }
}

/**
 * Remove a released, dead or expired lock (only its observed token); live and unrecognized locks stay. `removed`: this
 * call removed the directory.
 *
 * An expired token may belong to an owner that still works (it was suspended past the bound) and renews it at any
 * moment. So the token is first renamed to a name of this process, which is atomic: from then on its owner cannot renew
 * it (the proof of ownership in `withFileLockAsync`), and the directory stays nonempty, so nobody publishes. A token
 * whose time moved since the inspection was renewed in between: its owner gets it back and keeps the lock. A recovery
 * that dies after the rename leaves a token under its own PID, which the next recovery removes as a dead owner's.
 */
export function recoverStaleLock(directory: string, staleMs: number = STALE_LOCK_MS): { state: LockState; removed: boolean } {
  const state = inspectLock(directory, staleMs);
  if (state.kind === "released") return { state, removed: removeOwner(directory) };
  if (state.kind === "dead") return { state, removed: removeOwner(directory, state.token) };
  if (state.kind !== "expired") return { state, removed: false };
  const taken = `${process.pid}-${randomUUID()}.owner`;
  let renewedAt: number;
  try {
    takeToken(join(directory, state.token), join(directory, taken));
    renewedAt = lstatSync(join(directory, taken)).mtimeMs;
  } catch (error) {
    // APFS can return EINVAL, like ENOENT, when another process renames or removes the token during this rename
    // (reproduced without Summon; the rename is never performed).
    if (!["ENOENT", "EINVAL"].includes(code(error) ?? "")) throw error;
    // Released meanwhile, or another recovery took the token (or this one's): that recovery finishes the removal.
    // removeOwner without a token removes only an empty directory, so a token that is still there stays.
    return { state, removed: removeOwner(directory) };
  }
  if (renewedAt === state.renewedAt) return { state, removed: removeOwner(directory, taken) };
  renameSync(join(directory, taken), join(directory, state.token));
  return { state: inspectLock(directory, staleMs), removed: false };
}

/** Remove this file's staging directories that killed acquirers left past STALE_LOCK_MS. They never block, so this is best effort. */
function sweepStaleStaging(file: string): void {
  const parent = dirname(file);
  const prefix = `${basename(file)}.lock-`;
  let names: string[];
  try { names = readdirSync(parent); } catch { return; }
  for (const name of names) {
    const token = name.startsWith(prefix) && name.endsWith(".tmp") ? name.slice(prefix.length, -".tmp".length) : "";
    if (!TOKEN_RE.test(token)) continue;
    const staging = join(parent, name);
    try {
      if (Date.now() - lstatSync(staging).mtimeMs > STALE_LOCK_MS) removeOwner(staging, token);
    } catch { /* vanished or not removable */ }
  }
}

/** The lock directory, this attempt's owner token and its staging directory for `file`. */
interface LockAttempt {
  directory: string;
  token: string;
  staging: string;
  acquired: boolean;
  stagingCreated: boolean;
  /** The bound past which a live owner's token is stale. */
  staleMs: number;
  /** The token's content when it is published (`AsyncLockOptions.stamp`); empty without it. */
  stamp?: () => string;
  /** What the last failed attempt found in the lock: the owner's token and its renewal time. A change is progress of the owner. */
  seen?: string;
  /** The content of the lock that Summon does not recognize, as the last failed attempt found it. */
  foreign?: string | undefined;
}

function newAttempt(file: string, staleMs: number = STALE_LOCK_MS, stamp?: () => string): LockAttempt {
  const directory = `${file}.lock`;
  const token = `${process.pid}-${randomUUID()}.owner`;
  return { directory, token, staging: `${directory}-${token}.tmp`, acquired: false, stagingCreated: false, staleMs, ...(stamp ? { stamp } : {}) };
}

/** One acquisition step: true when this attempt published the lock; otherwise any stale owner is recovered. */
function tryAcquire(attempt: LockAttempt): boolean {
  const { directory, token, staging } = attempt;
  // A waiter holds no staging directory while the canonical lock exists.
  if (!lstatSync(directory, { throwIfNoEntry: false })) {
    mkdirSync(staging, { mode: 0o700 });
    attempt.stagingCreated = true;
    writeFileSync(join(staging, token), attempt.stamp?.() ?? "", { mode: 0o600, flag: "wx" });
    try {
      // Publish a NONEMPTY directory atomically. rename cannot replace another
      // nonempty owner, including one acquired during stale-owner recovery.
      renameSync(staging, directory);
      attempt.acquired = true;
      attempt.stagingCreated = false;
      return true;
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes(code(error) ?? "")) throw error;
    }
    // Another process won publication. Dispose only our own attempt BEFORE
    // recovery or sleep, so interrupting a blocked waiter leaves no artifact.
    removeOwner(staging, token);
    attempt.stagingCreated = false;
  }
  const { state } = recoverStaleLock(directory, attempt.staleMs);
  attempt.seen = "token" in state ? `${state.token} ${state.renewedAt}` : state.kind;
  attempt.foreign = state.kind === "unrecognized" ? describeLock(state) : undefined;
  return false;
}

/** Replace the content of the existing file at `path`; ENOENT when it is gone, never a new file. */
function rewrite(path: string, content: string): void {
  const fd = openSync(path, "r+");
  try {
    const size = writeSync(fd, content, 0);
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
}

/** After an acquisition or transaction error: remove what this attempt holds, never masking the error. */
function abandon(attempt: LockAttempt): void {
  try {
    if (attempt.acquired) removeOwner(attempt.directory, attempt.token);
    else if (attempt.stagingCreated) removeOwner(attempt.staging, attempt.token);
  } catch { /* best effort */ }
}

function release(file: string, attempt: LockAttempt): void {
  removeOwner(attempt.directory, attempt.token);
  sweepStaleStaging(file);
}

/**
 * Serialize synchronous read-modify-write transactions across processes, per file. BE-L3: `label` names what the lock
 * guards in the timeout message (`status record`, `trust`, `config`, `projects`), given by the caller as AsyncLockOptions'
 * `timeoutMessage` is, so a project named `trust` or `config` can never be mislabeled.
 */
export function withFileLock<T>(file: string, label: string, action: () => T, timeoutMs = 3000): T {
  const attempt = newAttempt(file);
  let result: T;
  try {
    const deadline = performance.now() + timeoutMs;
    while (!tryAcquire(attempt)) {
      if (performance.now() >= deadline) {
        if (attempt.foreign !== undefined) throw new Error(unrecognizedLock(attempt.directory, attempt.foreign));
        throw new Error(`Timed out waiting for ${label} lock: ${attempt.directory}. Retry after the other summon process finishes; summon doctor names a lock that stays.`);
      }
      Atomics.wait(pause, 0, 0, 10);
    }
    result = action();
  } catch (error) {
    // Preserve a transaction/acquisition error rather than masking it with cleanup.
    const denied = !attempt.acquired && concernsLock(attempt.directory, error) ? lockDenied(attempt.directory, error) : undefined;
    abandon(attempt);
    if (denied !== undefined) throw Object.assign(new Error(denied, { cause: error }), { code: code(error) });
    throw error;
  }
  release(file, attempt);
  return result;
}

export interface AsyncLockOptions {
  /**
   * Give up after this long without progress of the owner: a token that its owner renews, or the token of a new owner,
   * starts the wait again, so a waiter outlasts a slow transaction that still works. It should exceed `staleMs`, so an
   * owner that hangs is recovered before a waiter gives up.
   */
  timeoutMs: number;
  /**
   * The lock's stale bound (default STALE_LOCK_MS). Long transactions must refresh their token between bounded operations.
   */
  staleMs?: number;
  /** The error message when the wait times out. */
  timeoutMessage: string;
  /** Called once, when the first attempt finds the lock held. */
  onWait?: () => void;
  /** Release this attempt's token before propagating SIGINT, SIGTERM or SIGHUP. */
  releaseOnSignals?: boolean;
  /** Pause between attempts (default 50 ms); the event loop keeps running meanwhile. */
  pollMs?: number;
  /**
   * The owner token's content, written when the lock is published and again at each renewal (the launch lock: the
   * Mac's total sleep, for readers that count the lock's age in awake time). Recovery and `summon doctor` read only the
   * token's name and time. Without it the token is an empty file.
   */
  stamp?: () => string;
}

const lockSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/**
 * O2: the step that repairs a lock Summon may not read (EACCES or EPERM). The launch refusal and `summon doctor`
 * print the same words; `undefined` for any other failure.
 */
export function lockPermissionFix(code: string | undefined): string | undefined {
  return code === "EACCES" || code === "EPERM" ? "Fix its permissions or remove it, then retry." : undefined;
}

/** Give libuv a poll phase to deliver signals queued during a synchronous subprocess.
 * The first immediate can run in the current turn, before the next poll. */
export function deliverPendingSignals(): Promise<void> {
  return new Promise(resolve => setImmediate(() => setImmediate(resolve)));
}

/**
 * Release the attempt's token on SIGINT, SIGTERM or SIGHUP, then re-raise the signal with the listener gone, so the
 * process ends as it would have without the lock. Under `nohup` this changes nothing: Node resets signal dispositions
 * at startup, so an inherited "ignore" for SIGHUP is already gone before this runs (on Node 24.23.0 under `nohup`,
 * SIGHUP ends the process with 129 even with no listener). Adding and then removing the listener leaves SIGHUP at
 * that same default.
 */
async function runWithSignalRelease<T>(attempt: LockAttempt, action: () => Promise<T>): Promise<T> {
  function stopListening(): void {
    for (const signal of lockSignals) process.off(signal, onSignal);
  }
  function onSignal(signal: NodeJS.Signals): void {
    abandon(attempt);
    stopListening();
    process.kill(process.pid, signal);
  }
  for (const signal of lockSignals) process.on(signal, onSignal);
  try {
    return await action();
  } finally {
    await deliverPendingSignals();
    stopListening();
  }
}

/**
 * `withFileLock` for an asynchronous transaction that may run subprocesses (BE-L1: a Rex launch from its decision to
 * its publication). Same lock directory protocol, owner tokens and stale/dead-owner recovery, with the lock's own
 * stale bound; the wait does not block the event loop. A dead owner is recovered at once.
 *
 * `refresh` renews the owner's token and is the proof of ownership: it throws once the token is gone. Recovery takes
 * the token away before another owner can publish (`recoverStaleLock`: a renewal lands before that and is seen, or it
 * fails), and a replacement owner has a different token, so the old path can never renew or create the new owner's
 * token. The owner's own clock decides nothing: an owner that was suspended past the stale bound (the Mac slept during
 * one call) keeps a lock that nobody recovered meanwhile. A renewal can fail although the owner then gets its token
 * back (it renewed, a recovery took the token, and it renewed again before the recovery returned it): that launch
 * stops, which is the safe side.
 */
export async function withFileLockAsync<T>(file: string, action: (refresh: () => void) => Promise<T>, options: AsyncLockOptions): Promise<T> {
  const attempt = newAttempt(file, options.staleMs, options.stamp);
  let result: T;
  try {
    let deadline = performance.now() + options.timeoutMs;
    let seen: string | undefined;
    let waiting = false;
    while (!tryAcquire(attempt)) {
      if (attempt.seen !== seen) {
        seen = attempt.seen;
        // No owner releases content that Summon does not recognize: a few seconds settle that it stays.
        deadline = performance.now() + (attempt.foreign === undefined ? options.timeoutMs : Math.min(options.timeoutMs, 3000));
      } else if (attempt.foreign !== undefined && performance.now() >= deadline) throw new Error(unrecognizedLock(attempt.directory, attempt.foreign));
      else if (performance.now() >= deadline) throw new Error(options.timeoutMessage);
      if (!waiting) {
        waiting = true;
        options.onWait?.();
      }
      await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 50));
    }
    const tokenPath = join(attempt.directory, attempt.token);
    const refresh = () => {
      const content = options.stamp?.();
      const seconds = Date.now() / 1000;
      try {
        // "r+" opens the token without creating it: a token that a recovery took stays gone (the proof of ownership).
        // A recovery that renames the token between this open and the write sees the write as a renewal and gives the
        // token back, while `utimes` below fails: the launch stops, the safe side named above.
        if (content !== undefined) rewrite(tokenPath, content);
        utimesSync(tokenPath, seconds, seconds);
      } catch (error) {
        if (code(error) !== "ENOENT") throw error;
        throw new Error(`The lock for ${file} expired during the operation. Retry after checking its status.`, { cause: error });
      }
    };
    const run = () => action(refresh);
    result = options.releaseOnSignals ? await runWithSignalRelease(attempt, run) : await run();
  } catch (error) {
    abandon(attempt);
    throw error;
  }
  release(file, attempt);
  return result;
}
