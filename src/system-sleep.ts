import { execFileSync } from "node:child_process";

/** When this Mac last went to sleep and when it last woke, in epoch milliseconds. */
export interface SystemSleep {
  sleptAt: number;
  wokeAt: number;
}

const KERNEL_TIME_RE = /sec = (\d+), usec = (\d+)/g;

/**
 * The two kernel times of `sysctl -n kern.sleeptime kern.waketime`, one to a line in the form
 * `{ sec = 1796452169, usec = 629343 } Sat Dec  5 07:29:29 2026`. Undefined for a Mac that never slept since it started
 * (both read 0), for a wake before the sleep, and for text in any other form.
 */
export function parseSleepTimes(text: string): SystemSleep | undefined {
  const times = [...text.matchAll(KERNEL_TIME_RE)].map((match) => Number(match[1]) * 1000 + Math.floor(Number(match[2]) / 1000));
  const [sleptAt, wokeAt] = times;
  if (times.length !== 2 || sleptAt === undefined || wokeAt === undefined) return undefined;
  return sleptAt > 0 && wokeAt >= sleptAt ? { sleptAt, wokeAt } : undefined;
}

function readKernelSleepTimes(): string {
  return execFileSync("/usr/sbin/sysctl", ["-n", "kern.sleeptime", "kern.waketime"], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"] });
}

/** The last sleep of this Mac as its kernel reports it; undefined when it never slept or the kernel cannot be asked. */
export function lastSystemSleep(read: () => string = readKernelSleepTimes): SystemSleep | undefined {
  try {
    return parseSleepTimes(read());
  } catch {
    return undefined;
  }
}

/**
 * The time since `since` during which the Mac was awake: the part of its last sleep that follows `since` is left out.
 * A process does nothing while the Mac sleeps, so this is the time it had to act. Only the last sleep is known: with
 * more than one sleep since `since` the result is too long, never too short. A wake dated after `now` (the clock
 * changed) counts as no sleep.
 */
export function awakeMsSince(since: number, sleep: SystemSleep | undefined, now: number = Date.now()): number {
  const elapsed = now - since;
  if (!sleep || sleep.wokeAt <= since || sleep.wokeAt > now) return elapsed;
  return elapsed - (sleep.wokeAt - Math.max(sleep.sleptAt, since));
}

const KERNEL_COUNT_RE = /^\d+$/;

/**
 * All the sleep since the Mac started, in milliseconds, from `sysctl -n hw.tbfrequency machdep.wake_abstime
 * machdep.wake_conttime` (one value to a line): continuous time counts sleep and absolute time does not, so their
 * difference at the last wake, in timebase ticks, is the time asleep (known issue S4 of v2.3.8: the kernel's last
 * sleep misses the earlier ones). Zero for a Mac that never slept. Undefined for a missing value or text in any other
 * form, a zero timebase, and less continuous than absolute time.
 */
export function parseTotalSleep(text: string): number | undefined {
  const values = text.trim().split("\n").map((line) => line.trim());
  if (values.length !== 3 || !values.every((value) => KERNEL_COUNT_RE.test(value))) return undefined;
  // BigInt: the counters can pass 2^53, and the ticks of weeks of sleep times 1000 do at 24 MHz.
  const [frequency, absolute, continuous] = values.map(BigInt) as [bigint, bigint, bigint];
  if (frequency === 0n || continuous < absolute) return undefined;
  const total = Number(((continuous - absolute) * 1000n) / frequency);
  return Number.isSafeInteger(total) ? total : undefined;
}

function readKernelTotalSleep(): string {
  return execFileSync("/usr/sbin/sysctl", ["-n", "hw.tbfrequency", "machdep.wake_abstime", "machdep.wake_conttime"], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"] });
}

/** All the sleep since this Mac started (`parseTotalSleep`); undefined when the kernel cannot be asked or lacks a value. */
export function totalSleepMs(read: () => string = readKernelTotalSleep): number | undefined {
  try {
    return parseTotalSleep(read());
  } catch {
    return undefined;
  }
}

const SLEEP_STAMP_RE = /^slept-ms=(0|[1-9]\d*)\n?$/;

/** The content of a launch lock token: its owner's total sleep when it took or renewed the lock; empty when unknown. */
export function sleepStamp(total: number | undefined): string {
  return total === undefined ? "" : `slept-ms=${total}\n`;
}

/** The total sleep in a token's content; undefined for an empty token (2.3.8 and older owners) or any other text. */
export function parseSleepStamp(text: string): number | undefined {
  const match = SLEEP_STAMP_RE.exec(text);
  const total = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(total) ? total : undefined;
}
