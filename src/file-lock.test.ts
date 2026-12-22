import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { build } from "tsup";

// In-process fault injection for the contention, error and recovery branches (QA-L1): each wrapper
// delegates to the real function unless a test installs a hook. The subprocess suites below bundle
// the real module and are unaffected.
type FsHook = (real: (...args: never[]) => unknown, ...args: never[]) => unknown;
const hooks = vi.hoisted(() => ({} as Partial<Record<"readdirSync" | "renameSync" | "unlinkSync" | "rmdirSync" | "lstatSync", FsHook>>));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const wrap = <K extends keyof typeof hooks>(name: K) => (...args: never[]) => {
    const real = fs[name] as unknown as (...args: never[]) => unknown;
    const hook = hooks[name];
    return hook ? hook(real, ...args) : real(...args);
  };
  return { ...fs, readdirSync: wrap("readdirSync"), renameSync: wrap("renameSync"), unlinkSync: wrap("unlinkSync"), rmdirSync: wrap("rmdirSync"), lstatSync: wrap("lstatSync") };
});


import { describeLock, inspectLock, recoverStaleLock, STALE_LOCK_MS, withFileLock, withFileLockAsync } from "./file-lock.js";

const dirs: string[] = [];
function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), "summon-file-lock-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const key of Object.keys(hooks)) delete hooks[key as keyof typeof hooks];
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function owner(file: string, pid: number): string {
  mkdirSync(`${file}.lock`);
  const token = `${pid}-${randomUUID()}.owner`;
  writeFileSync(join(`${file}.lock`, token), "");
  return token;
}

describe("per-file transaction lock", () => {
  it("returns results and releases the lock when the callback throws", () => {
    const dir = fixture(), file = join(dir, "config");
    expect(withFileLock(file, "config", () => 42)).toBe(42);
    const original = new Error("write failed");
    expect(() => withFileLock(file, "config", () => { throw original; })).toThrow(original);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("times out on a live owner without deleting its token or leaving staging files", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    expect(() => withFileLock(file, "config", () => { throw new Error("must not enter"); }, 20)).toThrow("Timed out waiting for config lock");
    expect(readdirSync(dir)).toEqual(["config.lock"]);
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
  });

  // BE-L3 (#739): the timeout names the lock it waited for (status record, trust DB, config) and keeps the doctor
  // hint. W3-S G: each caller names its lock (status-record.ts, trust.ts, config.ts), so the label never depends on the
  // path: a project named `trust` or `config` keeps its status record label.
  it.each([
    ["status record", "trust.json"],
    ["status record", "config.json"],
    ["trust", "trust.json"],
    ["config", "projects"],
  ])("a timeout of the %s lock (%s) names it", (label, name) => {
    const file = join(fixture(), name);
    owner(file, process.pid);
    let message = "";
    try { withFileLock(file, label, () => 1, 20); } catch (error) { message = (error as Error).message; }
    expect(message).toBe(`Timed out waiting for ${label} lock: ${file}.lock. Retry after the other summon process finishes; summon doctor names a lock that stays.`);
  });

  it("fails closed for unknown ownership and recovers an interrupted empty release", async () => {
    const dir = fixture(), file = join(dir, "config");
    mkdirSync(`${file}.lock`);
    writeFileSync(join(`${file}.lock`, "unknown"), "");
    expect(() => withFileLock(file, "config", () => 1, 10)).toThrow(`${file}.lock is a lock with content that Summon does not recognize (unknown).`);
    await expect(withFileLockAsync(file, async () => 1, { timeoutMs: 20, pollMs: 5, timeoutMessage: "another launch" })).rejects.toThrow("does not recognize (unknown)");
    expect(readdirSync(`${file}.lock`)).toEqual(["unknown"]);
    rmSync(`${file}.lock`, { recursive: true });
    mkdirSync(`${file}.lock`);
    expect(withFileLock(file, "config", () => 2)).toBe(2);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("does not hide an acquisition error and cleans its staging directory", () => {
    const dir = fixture(), file = join(dir, "config");
    writeFileSync(`${file}.lock`, "not a directory");
    expect(() => withFileLock(file, "config", () => 1)).toThrow();
    expect(readdirSync(dir)).toEqual(["config.lock"]);
  });

  it.each([
    ["SIGINT", "preexisting"], ["SIGTERM", "preexisting"],
    ["SIGINT", "publication-conflict"], ["SIGTERM", "publication-conflict"],
  ] as const)("leaves no waiter staging after %s during %s contention", async (signal, contention) => {
    const dir = fixture(), file = join(dir, "config");
    writeFileSync(file, "keep=original\n");
    const token = contention === "preexisting" ? owner(file, process.pid) : `${process.pid}-${randomUUID()}.owner`;
    await build({ config: false, entry: { lock: new URL("./file-lock.ts", import.meta.url).pathname }, outDir: dir, outExtension: () => ({ js: ".mjs" }), platform: "node", format: ["esm"], silent: true });
    writeFileSync(join(dir, "interrupt.mjs"), `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const [file, token, contention] = process.argv.slice(2);
      const rename = fs.renameSync;
      if (contention === 'publication-conflict') {
        fs.renameSync = function(from, to) {
          // Inject only an OS publication race: another live owner wins just
          // before the real rename. The product helper remains unmodified.
          if (String(to) === file + '.lock' && !fs.existsSync(to)) {
            fs.mkdirSync(to);
            fs.writeFileSync(to + '/' + token, '');
          }
          return rename.call(this, from, to);
        };
      }
      const readdir = fs.readdirSync;
      let reported = false;
      fs.readdirSync = function(path, ...args) {
        const result = readdir.call(this, path, ...args);
        if (String(path) === file + '.lock' && !reported) {
          reported = true;
          process.stdout.write('waiting\\n');
        }
        return result;
      };
      syncBuiltinESMExports();
      const { withFileLock } = await import('./lock.mjs');
      withFileLock(file, "config", () => fs.writeFileSync(file, 'must-not-write'));
    `);
    const child = spawn(process.execPath, [join(dir, "interrupt.mjs"), file, token, contention], { timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
    const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", (code, signal) => resolve({ code, signal }));
    });
    void done.catch(() => undefined);
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once("data", () => resolve());
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`waiter exited before contention (${code}): ${stderr}`)));
      });
      expect(child.kill(signal)).toBe(true);
      expect(await done).toEqual({ code: null, signal });
      expect(readFileSync(file, "utf8")).toBe("keep=original\n");
      expect(readdirSync(`${file}.lock`)).toEqual([token]);
      expect(readdirSync(dir).filter((name) => name.startsWith("config.lock-"))).toEqual([]);
      // Release only the exact fixture owner, then retry against the same bytes.
      rmSync(`${file}.lock`, { recursive: true });
      expect(withFileLock(file, "config", () => readFileSync(file, "utf8"))).toBe("keep=original\n");
      expect(readdirSync(dir).filter((name) => name.startsWith("config.lock"))).toEqual([]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await Promise.allSettled([done]);
    }
  });

  it("serializes competing stale reclaimers without deleting a newly published owner", async () => {
    const dir = fixture(), file = join(dir, "config");
    const dead = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 });
    expect(dead.status).toBe(0);
    owner(file, dead.pid);
    await build({ config: false, entry: { lock: new URL("./file-lock.ts", import.meta.url).pathname }, outDir: dir, outExtension: () => ({ js: ".mjs" }), platform: "node", format: ["esm"], silent: true });
    writeFileSync(join(dir, "worker.mjs"), `
      import fs from 'node:fs';
      import { withFileLock } from './lock.mjs';
      const [file, gate] = process.argv.slice(2);
      process.stdout.write('ready\\n');
      while (!fs.existsSync(gate)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      withFileLock(file, "config", () => {
        fs.writeFileSync(file + '.critical', '', {flag:'wx'});
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80);
        fs.unlinkSync(file + '.critical');
      });
    `);
    const gate = join(dir, "go");
    const workers = Array.from({ length: 3 }, () => {
      const child = spawn(process.execPath, [join(dir, "worker.mjs"), file, gate], { timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
      const ready = new Promise<void>((resolve, reject) => {
        child.stdout.once("data", () => resolve());
        child.once("error", reject);
        child.once("exit", (code) => reject(new Error(`worker exited before ready (${code}): ${stderr}`)));
      });
      const done = new Promise<void>((resolve, reject) => { child.once("error", reject); child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(stderr))); });
      void done.catch(() => undefined);
      return { child, ready, done };
    });
    try {
      await Promise.all(workers.map(({ ready }) => ready));
      writeFileSync(gate, "");
      await Promise.all(workers.map(({ done }) => done));
      expect(readdirSync(dir).filter((name) => name.startsWith("config"))).toEqual([]);
    } finally {
      for (const { child } of workers) if (child.exitCode === null) child.kill();
      await Promise.allSettled(workers.map(({ done }) => done));
    }
  });
});

/** Set a path's mtime `ms` in the past. */
function age(path: string, ms: number): void {
  const seconds = (Date.now() - ms) / 1000;
  utimesSync(path, seconds, seconds);
}
const errno = (code: string): Error => Object.assign(new Error(code), { code });
function deadPid(): number {
  const dead = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 });
  expect(dead.status).toBe(0);
  return dead.pid!;
}

describe("asynchronous transaction lock (BE-L1)", () => {
  const options = { timeoutMs: 2000, timeoutMessage: "timed out waiting for the launch lock", pollMs: 5 };

  it.each([
    ["SIGINT", "wait"], ["SIGTERM", "wait"], ["SIGHUP", "wait"], ["SIGINT", "unlink fails"],
    ["SIGINT", "blocking call returns"], ["SIGTERM", "blocking call throws"],
  ] as const)("releases on %s and terminates with the original signal (%s)", (signal, scenario) => {
    const dir = fixture(), file = join(dir, "project.launch");
    const lockModule = new URL("./file-lock.ts", import.meta.url).href;
    writeFileSync(join(dir, "holder.mjs"), `
      import fs from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      import { execFileSync } from "node:child_process";
      const [file, signal, scenario, lockModule] = process.argv.slice(2);
      if (scenario === "unlink fails") {
        fs.unlinkSync = () => {
          fs.writeFileSync(file + ".failed-unlink", "");
          throw Object.assign(new Error("unlink denied"), { code: "EACCES" });
        };
        syncBuiltinESMExports();
      }
      const { withFileLockAsync } = await import(lockModule);
      await withFileLockAsync(file, async () => {
        if (scenario.startsWith("blocking call")) {
          execFileSync(process.execPath, ["-e", "process.kill(process.ppid, process.argv[1])", signal]);
          if (scenario === "blocking call throws") throw new Error("launch interrupted");
          return;
        }
        process.kill(process.pid, signal);
        await new Promise(resolve => setTimeout(resolve, 5000));
      }, { timeoutMs: 2000, timeoutMessage: "busy", releaseOnSignals: true });
    `);
    const held = spawnSync(process.execPath, ["--experimental-strip-types", join(dir, "holder.mjs"), file, signal, scenario, lockModule], { timeout: 8000, killSignal: "SIGKILL" });
    expect(held.error).toBeUndefined();
    expect(held.status, held.stderr.toString()).toBeNull();
    expect(held.signal).toBe(signal);
    if (scenario === "unlink fails") {
      expect(existsSync(file + ".failed-unlink")).toBe(true);
      expect(recoverStaleLock(file + ".lock")).toMatchObject({ removed: true, state: { kind: "dead", pid: held.pid } });
    }
    expect(existsSync(file + ".lock")).toBe(false);
  });

  it.each([false, true])("restores the original signal listeners after the action (rejected: %s)", async (reject) => {
    const file = join(fixture(), "project.launch");
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const counts = () => signals.map(signal => process.listenerCount(signal));
    const before = counts();
    const held = withFileLockAsync(file, async () => {
      expect(counts()).toEqual(before.map(count => count + 1));
      if (reject) throw new Error("action failed");
    }, { ...options, releaseOnSignals: true });
    if (reject) await expect(held).rejects.toThrow("action failed");
    else await held;
    expect(counts()).toEqual(before);
    expect(existsSync(file + ".lock")).toBe(false);
  });

  it("serializes two transactions of one file: the second starts after the first finished, and is told once that it waits", async () => {
    const dir = fixture(), file = join(dir, "project.launch");
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstHeld = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const onWait = vi.fn();
    const first = withFileLockAsync(file, async () => { events.push("first:start"); await firstHeld; events.push("first:end"); return 1; }, options);
    const second = withFileLockAsync(file, async () => { events.push("second:start"); return 2; }, { ...options, onWait });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(events).toEqual(["first:start"]);
    expect(onWait).toHaveBeenCalledTimes(1);
    releaseFirst();
    await expect(Promise.all([first, second])).resolves.toEqual([1, 2]);
    expect(events).toEqual(["first:start", "first:end", "second:start"]);
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("releases the lock when the transaction rejects, and rethrows its error", async () => {
    const dir = fixture(), file = join(dir, "project.launch");
    const original = new Error("create failed");
    await expect(withFileLockAsync(file, async () => { throw original; }, options)).rejects.toBe(original);
    expect(readdirSync(dir)).toEqual([]);
    await expect(withFileLockAsync(file, async () => "again", options)).resolves.toBe("again");
  });

  it("times out on a live owner with the caller's message, leaving the owner's token", async () => {
    const dir = fixture(), file = join(dir, "project.launch");
    const token = owner(file, process.pid);
    await expect(withFileLockAsync(file, async () => { throw new Error("must not enter"); }, { ...options, timeoutMs: 30 })).rejects.toThrow("timed out waiting for the launch lock");
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
  });

  it("a live owner past STALE_LOCK_MS keeps a lock that has its own longer stale bound; past that bound it is recovered", async () => {
    const dir = fixture(), file = join(dir, "project.launch");
    const staleMs = 5 * STALE_LOCK_MS;
    const token = owner(file, process.pid);
    // A slow launch: its token is older than the record locks' bound, and its process is alive.
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 5000);
    expect(inspectLock(`${file}.lock`, staleMs)).toMatchObject({ kind: "live", pid: process.pid });
    await expect(withFileLockAsync(file, async () => { throw new Error("must not enter"); }, { ...options, timeoutMs: 60, staleMs })).rejects.toThrow("timed out waiting for the launch lock");
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
    // A hung or suspended owner (Ctrl-Z) is still recovered once past the lock's own bound.
    age(join(`${file}.lock`, token), staleMs + 5000);
    expect(inspectLock(`${file}.lock`, staleMs)).toMatchObject({ kind: "expired" });
    await expect(withFileLockAsync(file, async () => "taken over", { ...options, staleMs })).resolves.toBe("taken over");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refreshes only the acquired token during a long transaction", async () => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    await withFileLockAsync(file, async (refresh) => {
      const [token] = readdirSync(directory);
      age(join(directory, token!), 40_000);
      refresh();
      expect(inspectLock(directory, 10_000).kind).toBe("live");
      rmSync(join(directory, token!));
      const replacement = `${process.pid}-${randomUUID()}.owner`;
      writeFileSync(join(directory, replacement), "");
      age(join(directory, replacement), 40_000);
      expect(refresh).toThrow();
      expect(inspectLock(directory, 10_000)).toMatchObject({ kind: "expired", token: replacement });
    }, options);
  });

  // Known issue S4 since v2.3.3 (R2): a Mac that slept through the stale bound during one call made the next renewal
  // throw, although nobody had taken the lock. The token is the proof of ownership, not the owner's own clock.
  it("an owner suspended past the stale bound keeps a lock that nobody took, and renews it", async () => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await expect(withFileLockAsync(file, async (refresh) => {
        clock.mockReturnValue(now + STALE_LOCK_MS + 60_000);
        expect(inspectLock(directory).kind).toBe("expired");
        refresh();
        expect(inspectLock(directory)).toMatchObject({ kind: "live", pid: process.pid });
        return "kept";
      }, options)).resolves.toBe("kept");
      expect(existsSync(directory)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it.each(["recovered and left free", "taken by another owner"] as const)("an owner suspended past the stale bound loses a lock that was %s", async (scenario) => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      let replacement: string | undefined;
      await expect(withFileLockAsync(file, async (refresh) => {
        clock.mockReturnValue(now + STALE_LOCK_MS + 60_000);
        // Another process finds the token past the bound and removes it, as a waiting launcher or `summon doctor --fix` does.
        expect(recoverStaleLock(directory)).toMatchObject({ state: { kind: "expired" }, removed: true });
        if (scenario === "taken by another owner") replacement = owner(file, process.pid);
        refresh();
      }, options)).rejects.toThrow("expired during the operation");
      // The loser removes nothing that is not its own.
      if (replacement) expect(readdirSync(directory)).toEqual([replacement]);
      else expect(existsSync(directory)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  // Review finding A1: the renewal lands after a recovery read the token's time and before it removes the token. The
  // owner's own clock no longer refuses that renewal, so the recovery must see it, or two owners run at once.
  it("a renewal that lands while another process recovers the expired lock keeps it, and no second owner enters", async () => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await expect(withFileLockAsync(file, async (refresh) => {
        const [token] = readdirSync(directory);
        clock.mockReturnValue(now + STALE_LOCK_MS + 60_000);
        // The PID probe runs between the read of the token's time and the removal: the owner renews there.
        const probe = vi.spyOn(process, "kill").mockImplementationOnce(() => { refresh(); return true; });
        const recovery = recoverStaleLock(directory);
        probe.mockRestore();
        expect(recovery).toMatchObject({ state: { kind: "live", pid: process.pid, token }, removed: false });
        expect(readdirSync(directory)).toEqual([token]);
        refresh();
        await expect(withFileLockAsync(file, async () => "second", { ...options, timeoutMs: 30 })).rejects.toThrow("timed out waiting for the launch lock");
        refresh();
        return "kept";
      }, options)).resolves.toBe("kept");
      expect(existsSync(directory)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  // Known issue S4 of v2.3.8: the launch lock's owner writes the Mac's total sleep into its token, so a reader can count
  // the lock's age in awake time across any number of sleeps. Without `stamp` the token stays an empty file.
  it("writes the stamp into the token when it takes the lock and again at each renewal; without one the token is empty", async () => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    let total = 100;
    const content = (): string => readFileSync(join(directory, readdirSync(directory)[0]!), "utf8");
    await withFileLockAsync(file, async (refresh) => {
      expect(content()).toBe("slept-ms=100\n");
      total = 75_000;
      refresh();
      expect(content()).toBe("slept-ms=75000\n");
      total = 9;
      refresh();
      // A shorter stamp leaves nothing of the longer one.
      expect(content()).toBe("slept-ms=9\n");
    }, { ...options, stamp: () => `slept-ms=${total}\n` });
    expect(existsSync(directory)).toBe(false);
    await withFileLockAsync(file, async (refresh) => {
      expect(content()).toBe("");
      refresh();
      expect(content()).toBe("");
    }, options);
  });

  it("a renewal with a stamp never recreates a token that a recovery has taken and removed", async () => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    let replacement: string | undefined;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await expect(withFileLockAsync(file, async (refresh) => {
        clock.mockReturnValue(now + STALE_LOCK_MS + 60_000);
        expect(recoverStaleLock(directory)).toMatchObject({ state: { kind: "expired" }, removed: true });
        // A new owner published the lock meanwhile: an old token written beside its own would make two owners.
        replacement = owner(file, process.pid);
        refresh();
      }, { ...options, stamp: () => "slept-ms=1\n" })).rejects.toThrow("expired during the operation");
      expect(readdirSync(directory)).toEqual([replacement]);
      expect(readFileSync(join(directory, replacement!), "utf8")).toBe("");
    } finally {
      clock.mockRestore();
    }
  });

  it("an owner cannot renew a token that a recovery has taken, and a recovery that stopped there is recovered in turn", async () => {
    const file = join(fixture(), "project.launch");
    const directory = `${file}.lock`;
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      await expect(withFileLockAsync(file, async (refresh) => {
        const [token] = readdirSync(directory);
        clock.mockReturnValue(now + STALE_LOCK_MS + 60_000);
        // The recovery dies after it took the token: the lock holds one token, under the name of the recovery.
        hooks.unlinkSync = () => { throw Object.assign(new Error("killed here"), { code: "EIO" }); };
        expect(() => recoverStaleLock(directory)).toThrow("killed here");
        delete hooks.unlinkSync;
        const left = readdirSync(directory);
        expect(left).toHaveLength(1);
        expect(left[0]).not.toBe(token);
        expect(inspectLock(directory)).toMatchObject({ kind: "expired", pid: process.pid, token: left[0] });
        expect(() => refresh()).toThrow("expired during the operation");
        expect(recoverStaleLock(directory)).toMatchObject({ state: { kind: "expired" }, removed: true });
      }, options)).resolves.toBeUndefined();
      expect(existsSync(directory)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  // Known issue S4 since v2.3.3 (R1): a waiter gave up at a fixed time, also when the owner was still making progress.
  it("a waiter does not give up while the owner renews its token, and gives up after timeoutMs without a renewal", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
    try {
      const dir = fixture(), file = join(dir, "project.launch");
      let renew!: () => void;
      let finish!: () => void;
      const done = new Promise<void>((resolve) => { finish = resolve; });
      const first = withFileLockAsync(file, async (refresh) => { renew = refresh; await done; return 1; }, options);
      const waiting = { ...options, timeoutMs: 100 };
      const settled = (promise: Promise<unknown>) => { const seen: { outcome?: unknown } = {}; promise.then((value) => { seen.outcome = value; }, (error: Error) => { seen.outcome = error.message; }); return seen; };
      const second = settled(withFileLockAsync(file, async () => 2, waiting));
      // Ten renewals 60 ms apart: six times the waiter's bound in all, never 100 ms without progress.
      for (let i = 0; i < 10; i++) {
        await vi.advanceTimersByTimeAsync(60);
        renew();
      }
      expect(second).toEqual({});
      // No renewal for longer than the bound: a new waiter gives up, and so does the first one.
      const third = settled(withFileLockAsync(file, async () => 3, waiting));
      await vi.advanceTimersByTimeAsync(120);
      expect(third).toEqual({ outcome: "timed out waiting for the launch lock" });
      expect(second).toEqual({ outcome: "timed out waiting for the launch lock" });
      // A waiter of a lock that is renewed takes its turn when the owner is done.
      const fourth = settled(withFileLockAsync(file, async () => 4, waiting));
      await vi.advanceTimersByTimeAsync(60);
      renew();
      await vi.advanceTimersByTimeAsync(60);
      finish();
      await vi.advanceTimersByTimeAsync(60);
      expect(fourth).toEqual({ outcome: 4 });
      await expect(first).resolves.toBe(1);
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("recovers a dead owner at once whatever the lock's stale bound", async () => {
    const dir = fixture(), file = join(dir, "project.launch");
    owner(file, deadPid());
    await expect(withFileLockAsync(file, async () => 4, { ...options, staleMs: 5 * STALE_LOCK_MS })).resolves.toBe(4);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("recovers a lock whose owner is proven gone", async () => {
    const dir = fixture(), file = join(dir, "project.launch");
    owner(file, deadPid());
    await expect(withFileLockAsync(file, async () => 3, options)).resolves.toBe(3);
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("stale-lock recovery (BE-L2)", () => {
  it("recovers a lock whose owner PID answers but whose token is past the bound (a reused PID)", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 5000);
    expect(inspectLock(`${file}.lock`)).toMatchObject({ kind: "expired", pid: process.pid, token });
    expect(withFileLock(file, "config", () => 7, 200)).toBe(7);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("treats a token dated more than the bound in the future (clock jumped back) as expired, not live forever", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), -(STALE_LOCK_MS + 5000));
    expect(inspectLock(`${file}.lock`)).toMatchObject({ kind: "expired", pid: process.pid, token });
    expect(withFileLock(file, "config", () => 8, 200)).toBe(8);
    expect(readdirSync(dir)).toEqual([]);
    const near = owner(file, process.pid);
    age(join(`${file}.lock`, near), -(STALE_LOCK_MS - 5000));
    expect(inspectLock(`${file}.lock`)).toMatchObject({ kind: "live" });
  });

  // Charter F1 of 2.3.8: when three or more processes recover one expired lock at once, macOS can answer the rename of
  // a token that another recovery is taking or removing with EINVAL, not ENOENT. The recovery must leave the lock to
  // the next attempt, as for ENOENT, and the waiter must enter once the lock is free.
  it("a token rename that races another recovery (EINVAL) is tried again while the token is there, and the waiter enters", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 5000);
    let raced = 0;
    hooks.renameSync = (real, ...args) => {
      if (raced === 0 && String(args[0]) === join(`${file}.lock`, token)) { raced++; throw errno("EINVAL"); }
      return real(...args);
    };
    expect(withFileLock(file, "config", () => 9, 500)).toBe(9);
    expect(raced).toBe(1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("a token that another recovery took during the race is not tried again, and the waiter enters", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 5000);
    hooks.renameSync = (real, ...args) => {
      if (String(args[0]) !== join(`${file}.lock`, token)) return real(...args);
      rmSync(String(args[0]), { force: true });
      throw errno("EINVAL");
    };
    expect(withFileLock(file, "config", () => 9, 500)).toBe(9);
    expect(readdirSync(dir)).toEqual([]);
  });

  // Charter locks-reads of v2.3.9: the waiter took every EINVAL for a race, waited 330 s and blamed another launch.
  it("a token rename that always answers EINVAL says so at once and leaves the lock in place", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 5000);
    hooks.renameSync = (real, ...args) => {
      if (String(args[0]) === join(`${file}.lock`, token)) throw errno("EINVAL");
      return real(...args);
    };
    const started = Date.now();
    expect(() => withFileLock(file, "config", () => 1, 60_000)).toThrow(`Could not take over the expired lock ${file}.lock: EINVAL`);
    expect(Date.now() - started).toBeLessThan(5000);
    delete hooks.renameSync;
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
  });

  it("a file in place of the lock directory is named, not reported as a failed scandir", () => {
    const dir = fixture(), file = join(dir, "config");
    writeFileSync(`${file}.lock`, "");
    expect(() => inspectLock(`${file}.lock`)).toThrow(`${file}.lock is not a directory, so it cannot serve as a lock.`);
    expect(() => withFileLock(file, "config", () => 1, 200)).toThrow("is not a directory, so it cannot serve as a lock.");
    expect(readdirSync(dir)).toEqual(["config.lock"]);
  });

  it("a token rename that fails for another reason still surfaces and leaves the lock in place", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 5000);
    hooks.renameSync = (real, ...args) => {
      if (String(args[0]) === join(`${file}.lock`, token)) throw errno("EACCES");
      return real(...args);
    };
    expect(() => recoverStaleLock(`${file}.lock`)).toThrow("EACCES");
    expect(() => withFileLock(file, "config", () => 1, 200)).toThrow("EACCES");
    delete hooks.renameSync;
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
  });

  it("describes each state for diagnostics", () => {
    const base = { pid: 7, token: "t", ageMs: 65_400, renewedAt: 0 };
    expect(describeLock({ kind: "absent" })).toBe("no lock");
    expect(describeLock({ kind: "released" })).toBe("interrupted release");
    expect(describeLock({ kind: "unrecognized", entries: ["a", "b"] })).toBe("a, b");
    expect(describeLock({ kind: "live", ...base })).toBe("held by process 7");
    expect(describeLock({ kind: "dead", ...base })).toBe("owner process 7 is gone");
    expect(describeLock({ kind: "expired", ...base })).toBe("owner token is 65 s old");
    expect(describeLock({ kind: "expired", ...base, ageMs: -65_400 })).toBe("owner token is dated 65 s in the future");
  });

  it("recovery says whether the directory is gone", () => {
    const dir = fixture(), file = join(dir, "config");
    mkdirSync(`${file}.lock`);
    hooks.rmdirSync = () => { throw errno("ENOTEMPTY"); };
    expect(recoverStaleLock(`${file}.lock`)).toEqual({ state: { kind: "released" }, removed: false });
    delete hooks.rmdirSync;
    expect(recoverStaleLock(`${file}.lock`)).toEqual({ state: { kind: "released" }, removed: true });
    expect(recoverStaleLock(`${file}.lock`)).toEqual({ state: { kind: "absent" }, removed: false });
  });

  it("never steals a live owner's lock within the bound", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    age(join(`${file}.lock`, token), STALE_LOCK_MS - 5000);
    expect(inspectLock(`${file}.lock`)).toMatchObject({ kind: "live", pid: process.pid, token });
    expect(() => withFileLock(file, "config", () => { throw new Error("must not enter"); }, 20)).toThrow("Timed out waiting for config lock");
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
  });

  it("treats an EPERM probe as live while fresh and recovers it once past the bound", () => {
    const dir = fixture(), file = join(dir, "config");
    const kill = vi.spyOn(process, "kill").mockImplementation(() => { throw errno("EPERM"); });
    const token = owner(file, 4242);
    expect(() => withFileLock(file, "config", () => 1, 20)).toThrow("Timed out");
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
    age(join(`${file}.lock`, token), STALE_LOCK_MS + 1000);
    expect(withFileLock(file, "config", () => 2, 200)).toBe(2);
    expect(kill).toHaveBeenCalledWith(4242, 0);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("recovers a fresh lock whose owner is proven gone (ESRCH)", () => {
    const dir = fixture(), file = join(dir, "config");
    const pid = deadPid();
    const token = owner(file, pid);
    expect(inspectLock(`${file}.lock`)).toMatchObject({ kind: "dead", pid, token });
    expect(withFileLock(file, "config", () => 3, 200)).toBe(3);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("fails closed for several tokens or an unparsable PID, however old", () => {
    const dir = fixture(), file = join(dir, "config");
    const first = owner(file, deadPid());
    const second = `${deadPid()}-${randomUUID()}.owner`;
    writeFileSync(join(`${file}.lock`, second), "");
    age(join(`${file}.lock`, first), STALE_LOCK_MS * 10);
    expect(inspectLock(`${file}.lock`)).toEqual({ kind: "unrecognized", entries: [first, second].sort() });
    expect(() => withFileLock(file, "config", () => 1, 20)).toThrow("does not recognize");
    expect(readdirSync(`${file}.lock`).sort()).toEqual([first, second].sort());
    rmSync(`${file}.lock`, { recursive: true });
    mkdirSync(`${file}.lock`);
    const huge = `99999999999999999999-${randomUUID()}.owner`;
    writeFileSync(join(`${file}.lock`, huge), "");
    age(join(`${file}.lock`, huge), STALE_LOCK_MS * 10);
    expect(recoverStaleLock(`${file}.lock`)).toEqual({ state: { kind: "unrecognized", entries: [huge] }, removed: false });
    expect(readdirSync(`${file}.lock`)).toEqual([huge]);
  });

  it("classifies a missing and an empty lock, and recovery removes only the empty one", () => {
    const dir = fixture(), file = join(dir, "config");
    expect(inspectLock(`${file}.lock`)).toEqual({ kind: "absent" });
    mkdirSync(`${file}.lock`);
    expect(inspectLock(`${file}.lock`)).toEqual({ kind: "released" });
    expect(recoverStaleLock(`${file}.lock`)).toEqual({ state: { kind: "released" }, removed: true });
    expect(existsSync(`${file}.lock`)).toBe(false);
  });

  it("reports absent when the owner releases between listing and stat", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    hooks.lstatSync = (real, ...args) => {
      rmSync(`${file}.lock`, { recursive: true });
      return real(...args);
    };
    expect(inspectLock(`${file}.lock`)).toEqual({ kind: "absent" });
    expect(token).toMatch(/\.owner$/);
  });

  it("rethrows an unexpected stat error of the owner token", () => {
    const dir = fixture(), file = join(dir, "config");
    owner(file, process.pid);
    hooks.lstatSync = () => { throw errno("EACCES"); };
    expect(() => inspectLock(`${file}.lock`)).toThrow("EACCES");
  });
});

describe("contention and error branches in process (QA-L1)", () => {
  it("retries when the lock vanishes between the existence check and the listing", () => {
    const dir = fixture(), file = join(dir, "config");
    owner(file, process.pid);
    let vanished = false;
    hooks.readdirSync = (real, ...args) => {
      if (!vanished && String(args[0]) === `${file}.lock`) {
        vanished = true;
        rmSync(`${file}.lock`, { recursive: true });
      }
      return real(...args);
    };
    expect(withFileLock(file, "config", () => 4, 200)).toBe(4);
    expect(vanished).toBe(true);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("rethrows an unexpected listing error and leaves the lock in place", () => {
    const dir = fixture(), file = join(dir, "config");
    const token = owner(file, process.pid);
    hooks.readdirSync = (real, ...args) => {
      if (String(args[0]) === `${file}.lock`) throw errno("EACCES");
      return real(...args);
    };
    expect(() => withFileLock(file, "config", () => 1, 200)).toThrow("EACCES");
    delete hooks.readdirSync;
    expect(readdirSync(`${file}.lock`)).toEqual([token]);
  });

  it("loses a publication race: disposes its own staging and never enters while the winner lives", () => {
    const dir = fixture(), file = join(dir, "config");
    const winner = `${process.pid}-${randomUUID()}.owner`;
    hooks.renameSync = (real, ...args) => {
      const to = String(args[1]);
      if (to === `${file}.lock` && !existsSync(to)) {
        mkdirSync(to);
        writeFileSync(join(to, winner), "");
      }
      return real(...args);
    };
    expect(() => withFileLock(file, "config", () => { throw new Error("must not enter"); }, 20)).toThrow("Timed out");
    expect(readdirSync(dir)).toEqual(["config.lock"]);
    expect(readdirSync(`${file}.lock`)).toEqual([winner]);
  });

  it("rethrows a publication error that is not a race and removes its staging", () => {
    const dir = fixture(), file = join(dir, "config");
    hooks.renameSync = (real, ...args) => {
      if (String(args[1]) === `${file}.lock`) throw errno("EACCES");
      return real(...args);
    };
    expect(() => withFileLock(file, "config", () => 1)).toThrow("EACCES");
    expect(readdirSync(dir)).toEqual([]);
    hooks.renameSync = () => { throw new Error("no errno"); };
    expect(() => withFileLock(file, "config", () => 1)).toThrow("no errno");
    expect(readdirSync(dir)).toEqual([]);
  });

  it("surfaces an unexpected release error from the token or the directory", () => {
    const dir = fixture(), file = join(dir, "config");
    hooks.unlinkSync = (real, ...args) => {
      if (String(args[0]).startsWith(`${file}.lock/`)) throw errno("EACCES");
      return real(...args);
    };
    expect(() => withFileLock(file, "config", () => 1)).toThrow("EACCES");
    delete hooks.unlinkSync;
    rmSync(`${file}.lock`, { recursive: true });
    hooks.rmdirSync = (real, ...args) => {
      if (String(args[0]) === `${file}.lock`) throw errno("EBUSY");
      return real(...args);
    };
    expect(() => withFileLock(file, "config", () => 1)).toThrow("EBUSY");
    rmSync(`${file}.lock`, { recursive: true });
    hooks.rmdirSync = () => { throw new Error("no errno"); };
    expect(() => withFileLock(file, "config", () => 1)).toThrow("no errno");
  });
});

describe("staging sweep (BE-L2)", () => {
  function staging(dir: string, base: string, ageMs: number, withToken = true): string {
    const token = `${deadPid()}-${randomUUID()}.owner`;
    const path = join(dir, `${base}.lock-${token}.tmp`);
    mkdirSync(path);
    if (withToken) writeFileSync(join(path, token), "");
    age(path, ageMs);
    return `${base}.lock-${token}.tmp`;
  }

  it("removes this file's staging directories past the bound and keeps fresh, foreign and unrecognized ones", () => {
    const dir = fixture(), file = join(dir, "config");
    staging(dir, "config", STALE_LOCK_MS + 5000);
    staging(dir, "config", STALE_LOCK_MS + 5000, false);
    const fresh = staging(dir, "config", 1000);
    const foreign = staging(dir, "projects", STALE_LOCK_MS + 5000);
    mkdirSync(join(dir, "config.lock-junk.tmp"));
    age(join(dir, "config.lock-junk.tmp"), STALE_LOCK_MS + 5000);
    expect(withFileLock(file, "config", () => 5)).toBe(5);
    expect(readdirSync(dir).sort()).toEqual([fresh, "config.lock-junk.tmp", foreign].sort());
  });

  it("sweeps after the release, so the sweep is not lock hold time", () => {
    const dir = fixture(), file = join(dir, "config");
    let lockHeldDuringSweep: boolean | undefined;
    hooks.readdirSync = (real, ...args) => {
      if (String(args[0]) === dir) lockHeldDuringSweep = existsSync(`${file}.lock`);
      return real(...args);
    };
    expect(withFileLock(file, "config", () => 9)).toBe(9);
    expect(lockHeldDuringSweep).toBe(false);
  });

  it("never fails the transaction when the sweep cannot list or stat", () => {
    const dir = fixture(), file = join(dir, "config");
    const kept = staging(dir, "config", STALE_LOCK_MS + 5000);
    hooks.lstatSync = (real, ...args) => {
      if (String(args[0]).endsWith(".tmp")) throw errno("EACCES");
      return real(...args);
    };
    expect(withFileLock(file, "config", () => 6)).toBe(6);
    delete hooks.lstatSync;
    hooks.readdirSync = (real, ...args) => {
      if (String(args[0]) === dir) throw errno("EACCES");
      return real(...args);
    };
    expect(withFileLock(file, "config", () => 7)).toBe(7);
    delete hooks.readdirSync;
    expect(readdirSync(dir)).toEqual([kept]);
  });
});
