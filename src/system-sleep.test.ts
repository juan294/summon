import { describe, expect, it } from "vitest";
import { awakeMsSince, lastSystemSleep, parseSleepTimes } from "./system-sleep.js";

const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const MINUTE = 60_000;

describe("parseSleepTimes: the kernel's last sleep and wake", () => {
  it("reads the two times in epoch milliseconds", () => {
    const text = "{ sec = 1796452169, usec = 629343 } Sat Dec  5 07:29:29 2026\n{ sec = 1796452974, usec = 14539 } Sat Dec  5 07:42:54 2026\n";
    expect(parseSleepTimes(text)).toEqual({ sleptAt: 1796452169629, wokeAt: 1796452974014 });
  });

  it("is undefined for a Mac that never slept since it started", () => {
    expect(parseSleepTimes("{ sec = 0, usec = 0 } Thu Jan  1 01:00:00 1970\n{ sec = 0, usec = 0 } Thu Jan  1 01:00:00 1970\n")).toBeUndefined();
  });

  it("is undefined for text in another form, one time only, or a wake before the sleep", () => {
    expect(parseSleepTimes("")).toBeUndefined();
    expect(parseSleepTimes("sysctl: unknown oid 'kern.sleeptime'\n")).toBeUndefined();
    expect(parseSleepTimes("{ sec = 1796452169, usec = 629343 } Sat Dec  5 07:29:29 2026\n")).toBeUndefined();
    expect(parseSleepTimes("{ sec = 1796452974, usec = 0 } x\n{ sec = 1796452169, usec = 0 } y\n")).toBeUndefined();
  });
});

describe("awakeMsSince: the time since a moment, without the last sleep", () => {
  const since = NOW - 70 * MINUTE;

  it("is the whole time when no sleep is known or the Mac woke before that moment", () => {
    expect(awakeMsSince(since, undefined, NOW)).toBe(70 * MINUTE);
    expect(awakeMsSince(since, { sleptAt: since - 30 * MINUTE, wokeAt: since - MINUTE }, NOW)).toBe(70 * MINUTE);
  });

  it("leaves out a sleep that started after that moment", () => {
    // Awake for 1 minute, asleep for 67 minutes, awake again for 2 minutes.
    expect(awakeMsSince(since, { sleptAt: since + MINUTE, wokeAt: NOW - 2 * MINUTE }, NOW)).toBe(3 * MINUTE);
  });

  it("leaves out only the part of a sleep that follows that moment", () => {
    expect(awakeMsSince(since, { sleptAt: since - 10 * MINUTE, wokeAt: NOW - 5 * MINUTE }, NOW)).toBe(5 * MINUTE);
  });

  it("takes a wake dated after now as no sleep (the clock changed)", () => {
    expect(awakeMsSince(since, { sleptAt: since + MINUTE, wokeAt: NOW + MINUTE }, NOW)).toBe(70 * MINUTE);
  });
});

describe("lastSystemSleep", () => {
  it("is undefined when the kernel cannot be asked", () => {
    expect(lastSystemSleep(() => { throw new Error("spawn /usr/sbin/sysctl ENOENT"); })).toBeUndefined();
  });

  it("parses what the kernel answers", () => {
    expect(lastSystemSleep(() => "{ sec = 100, usec = 0 } a\n{ sec = 160, usec = 500000 } b\n")).toEqual({ sleptAt: 100_000, wokeAt: 160_500 });
  });

  // The contract probe against the real kernel (macOS only, as Summon is): the form `parseSleepTimes` reads is the one it prints.
  it("reads this Mac's kernel: no sleep since it started, or a sleep that ended before now", () => {
    const sleep = lastSystemSleep();
    if (sleep === undefined) return;
    expect(sleep.sleptAt).toBeGreaterThan(Date.parse("2020-01-01T00:00:00Z"));
    expect(sleep.wokeAt).toBeGreaterThanOrEqual(sleep.sleptAt);
    expect(sleep.wokeAt).toBeLessThanOrEqual(Date.now() + 1000);
  });
});
