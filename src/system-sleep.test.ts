import { describe, expect, it } from "vitest";
import { awakeMsSince, lastSystemSleep, parseSleepStamp, parseTotalSleep, sleepStamp, totalSleepMs } from "./system-sleep.js";
import { parseSleepTimes } from "./system-sleep.js";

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

// Known issue S4 of v2.3.8: the kernel reports only the last sleep. Continuous time counts sleep and absolute time does
// not, so their difference at the last wake is all the sleep since the Mac started, whatever the number of sleeps.
describe("parseTotalSleep: all the sleep since the Mac started", () => {
  it("is the difference of the continuous and absolute times at the last wake, in milliseconds", () => {
    // This Mac on 2026-12-21: a 24 MHz timebase and 173,794,758,187 ticks of sleep.
    expect(parseTotalSleep("24000000\n22746320162460\n22920114920647\n")).toBe(7_241_448);
    expect(parseTotalSleep("1000000000\n5000000000\n7500000000\n")).toBe(2500);
  });

  it("is zero for a Mac that never slept since it started", () => {
    expect(parseTotalSleep("24000000\n0\n0\n")).toBe(0);
  });

  // Review finding: a product of the ticks and 1000 above 2^53 lost the total after 4.34 days of sleep at 24 MHz.
  it("stays exact for weeks of sleep and for counters past 2^53", () => {
    const thirtyDays = 30 * 86_400 * 24_000_000;
    expect(parseTotalSleep(`24000000\n22746320162460\n${22746320162460 + thirtyDays}\n`)).toBe(30 * 86_400_000);
    expect(parseTotalSleep("1000000000\n9007199254740993\n9007200254740993\n")).toBe(1000);
  });

  it("is undefined for a missing value, text in another form, a zero timebase or less continuous than absolute time", () => {
    expect(parseTotalSleep("")).toBeUndefined();
    expect(parseTotalSleep("24000000\n22746320162460\n")).toBeUndefined();
    expect(parseTotalSleep("sysctl: unknown oid 'machdep.wake_conttime'\n")).toBeUndefined();
    expect(parseTotalSleep("0\n1\n2\n")).toBeUndefined();
    expect(parseTotalSleep("24000000\n2000\n1000\n")).toBeUndefined();
    expect(parseTotalSleep("24000000\n1.5\n3\n")).toBeUndefined();
  });
});

describe("totalSleepMs", () => {
  it("is undefined when the kernel cannot be asked (a key that this Mac lacks fails the call)", () => {
    expect(totalSleepMs(() => { throw new Error("sysctl: unknown oid"); })).toBeUndefined();
  });

  // The contract probe against the real kernel: the total holds the last sleep that kern.sleeptime and kern.waketime report.
  it("reads this Mac's kernel: a total at least as long as its last sleep", () => {
    const total = totalSleepMs();
    if (total === undefined) return;
    expect(total).toBeGreaterThanOrEqual(0);
    const last = lastSystemSleep();
    if (last) expect(total).toBeGreaterThanOrEqual(last.wokeAt - last.sleptAt - 2000);
  });
});

describe("sleep stamps: the total sleep that a launch lock's owner writes into its token", () => {
  it("round-trips a total, and writes nothing when the total is unknown", () => {
    expect(sleepStamp(7_241_448)).toBe("slept-ms=7241448\n");
    expect(parseSleepStamp(sleepStamp(7_241_448))).toBe(7_241_448);
    expect(sleepStamp(undefined)).toBe("");
  });

  it("reads no total from an empty token (2.3.8 and older) or any other text", () => {
    for (const text of ["", "slept-ms=\n", "slept-ms=-5\n", "slept-ms=1.5\n", "slept-ms=12 extra\n", "slept-ms=0012\n", "other=5\n"]) expect(parseSleepStamp(text)).toBeUndefined();
  });
});
