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
