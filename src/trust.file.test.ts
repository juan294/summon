// SE-L1: `.summon` is read through one bounded helper. These tests use the real file system under a sandbox HOME.
// A FIFO or /dev/zero would block or exhaust a process that reads it, so those cases run the built CLI as a child
// process with a timeout: a regression fails the test instead of hanging the suite.
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, readFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { cliBuild } from "./fixtures/cli-builds.js";

// Every path trust.ts opens, so a test can show that a refused `.summon` was never opened (the real fs does the work).
const opened = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, openSync: (...args: Parameters<typeof fs.openSync>) => { opened.push(String(args[0])); return fs.openSync(...args); } };
});

const home = realpathSync(mkdtempSync(join(tmpdir(), "summon-trust-file-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
// paths.ts reads the home directory when it loads: stub HOME before importing trust.ts.
vi.stubEnv("HOME", home);
const { hashSummonFile, isTrusted, assertTrusted, clearTrustCache, readSummonFile, trustProject, withTrustPrompt, assertTrustedContent } = await import("./trust.js");

const MIB = 1_048_576;
const sha256 = (text: string): string => createHash("sha256").update(text).digest("hex");
let counter = 0;
function project(summon?: (file: string) => void): string {
  const dir = join(home, `project-${++counter}`);
  mkdirSync(dir);
  summon?.(join(dir, ".summon"));
  return dir;
}
function trust(entries: Record<string, string>): void {
  mkdirSync(join(home, ".config", "summon"), { recursive: true });
  writeFileSync(join(home, ".config", "summon", "trust.json"), JSON.stringify(entries));
  clearTrustCache();
}

describe("a trust database that cannot be used", () => {
  const file = join(home, ".config", "summon", "trust.json");
  function warningsOf(): string {
    clearTrustCache();
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(isTrusted(project((path) => writeFileSync(path, "editor = vim\n")))).toBe(false);
      return spy.mock.calls.flat().join("");
    } finally {
      spy.mockRestore();
    }
  }

  it("preserves the previous trust bytes on oversized direct and prompted grants", async () => {
    const content = "env.PORT=4242\n";
    const dir = project(path => writeFileSync(path, content));
    const prior = project(path => writeFileSync(path, content));
    const digest = sha256(content);
    const db = { [prior]: digest, "é": digest };
    const encode = () => JSON.stringify(db, null, 2) + "\n";
    const increase = Buffer.byteLength(JSON.stringify({ ...db, [dir]: digest }, null, 2) + "\n") - Buffer.byteLength(encode());
    const rest = MIB + 1 - increase - Buffer.byteLength(encode()) - 74;
    const raw = JSON.stringify({ ...db, ["x".repeat(rest)]: digest }, null, 2) + "\n";
    expect(Buffer.byteLength(raw) + increase).toBe(MIB + 1);
    mkdirSync(join(home, ".config", "summon"), { recursive: true });
    writeFileSync(file, raw);
    expect.soft(() => trustProject(dir)).toThrow(/1048576/);
    expect.soft(readFileSync(file, "utf8") === raw, "previous trust bytes preserved").toBe(true);
    expect.soft(() => assertTrustedContent(prior, content)).not.toThrow();
    const io = { interactive: true, confirm: async () => true, write: vi.fn() };
    await expect(withTrustPrompt(async () => assertTrustedContent(dir, content), io)).rejects.toThrow(/1048576/);
    expect(readFileSync(file, "utf8")).toBe(raw);
    const oversized = raw + " ".repeat(increase);
    writeFileSync(file, oversized);
    expect(() => trustProject(dir)).toThrow(/1048576/);
    expect(readFileSync(file, "utf8")).toBe(oversized);
    trust({ [prior]: digest });
    await withTrustPrompt(async () => assertTrustedContent(dir, content), io);
    expect(() => assertTrustedContent(prior, content)).not.toThrow();
    expect(() => assertTrustedContent(dir, content)).not.toThrow();
  });

  it("says to restore or remove a symbolic link to a missing file, and a grant never replaces it", () => {
    mkdirSync(join(home, ".config", "summon"), { recursive: true });
    rmSync(file, { force: true });
    symlinkSync(join(home, "unmounted.json"), file);
    try {
      expect(warningsOf()).toContain(`trust database: ${file} is a symbolic link that leads to no file. Restore that file or remove the link, then retry. No project is trusted until then.`);
      expect(() => trustProject(project((path) => writeFileSync(path, "editor = vim\n")))).toThrow("leads to no file");
    } finally {
      rmSync(file, { force: true });
    }
  });

  it("says to move a directory away, and never that a grant replaces it", () => {
    rmSync(file, { force: true });
    mkdirSync(file, { recursive: true });
    try {
      const text = warningsOf();
      expect(text).toContain(`${file} is a directory, not a file. Move it away, then retry. No project is trusted until then.`);
      expect(text).not.toContain("replaces it");
    } finally {
      rmSync(file, { recursive: true });
    }
  });

  it("never sends the control characters of a damaged file to the terminal", () => {
    writeFileSync(file, "\u001b[2Jbroken");
    const text = warningsOf();
    expect(text).toContain("could not read trust database");
    expect(text).not.toContain("\u001b");
  });
});

describe("SE-L1: reading .summon (in process)", () => {
  it("follows a symlink to a regular file and keeps the trust hash format", () => {
    const real = join(home, "dotfiles.summon");
    writeFileSync(real, "editor = vim\n");
    const dir = project((file) => symlinkSync(real, file));
    expect(hashSummonFile(dir)).toBe(sha256("editor = vim\n"));
    trust({ [dir]: sha256("editor = vim\n") });
    expect(isTrusted(dir)).toBe(true);
  });

  it("reads a file of exactly 1 MiB and refuses a larger one", () => {
    const full = "#".repeat(MIB - 1) + "\n";
    expect(hashSummonFile(project((file) => writeFileSync(file, full)))).toBe(sha256(full));
    const big = project((file) => writeFileSync(file, full + "x"));
    expect(() => hashSummonFile(big)).toThrow(/larger than 1 MiB/);
    expect(() => assertTrusted(big)).toThrow(/larger than 1 MiB/);
  });

  it("refuses a device without reading it", () => {
    const dir = project((file) => symlinkSync("/dev/null", file));
    expect(() => hashSummonFile(dir)).toThrow(/not a regular file/);
    expect(() => isTrusted(dir)).toThrow(/not a regular file/);
  });

  it("never opens a device or a FIFO: the path is checked before it is opened (SE-L1 follow-up)", () => {
    const device = project((file) => symlinkSync("/dev/null", file));
    const pipe = project((file) => execFileSync("mkfifo", [file]));
    opened.length = 0;
    expect(() => readSummonFile(device)).toThrow(/\.summon: not a regular file\. A \.summon must be a regular file of at most 1 MiB/);
    expect(() => readSummonFile(pipe)).toThrow(/not a regular file/);
    expect(opened).toEqual([]);
    // A symlink to a regular file is still opened and read through its descriptor.
    const real = join(home, "linked.summon");
    writeFileSync(real, "editor = vim\n");
    const linked = project((file) => symlinkSync(real, file));
    expect(readSummonFile(linked)).toBe("editor = vim\n");
    expect(opened).toEqual([join(linked, ".summon")]);
  });

  it("stays fail-closed for a directory and treats a missing file as no project config", () => {
    const directory = project((file) => mkdirSync(file));
    expect(() => assertTrusted(directory)).toThrow();
    const none = project();
    expect(hashSummonFile(none)).toBeNull();
    expect(isTrusted(none)).toBe(true);
    expect(() => assertTrusted(none)).not.toThrow();
  });

  // W3-S review: assertTrusted's single read stays behind the existence check. A `.summon` the check cannot see (a
  // symlink loop, ELOOP; a directory without search permission, EACCES) is no project config, as before, never the
  // "Cannot verify trust" error whose `summon trust` hint answers "No .summon file found".
  it("passes a .summon it cannot see: a symlink loop, or a project directory without search permission", () => {
    const loop = project((file) => symlinkSync(file, file));
    expect(() => assertTrusted(loop)).not.toThrow();
    const closed = project((file) => writeFileSync(file, "editor = vim\n"));
    chmodSync(closed, 0o600);
    try {
      expect(() => assertTrusted(closed)).not.toThrow();
    } finally {
      chmodSync(closed, 0o700);
    }
  });
});

describe("SE-L1: a hostile .summon cannot hang the CLI (child processes)", () => {
  const cli = cliBuild("unsplit");
  function run(args: string[]) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: home,
      env: { ...process.env, HOME: home, SUMMON_NO_CACHE: "1", NO_COLOR: "1" },
      encoding: "utf-8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { status: result.status, signal: result.signal, stdout: result.stdout, stderr: result.stderr };
  }
  const fifo = (file: string) => execFileSync("mkfifo", [file]);

  it("summon trust refuses a FIFO", () => {
    const result = run(["trust", project(fifo)]);
    expect(result.signal, "the child was killed by the timeout").toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\.summon: not a regular file/);
  });

  it("summon trust refuses a symlink to /dev/zero", () => {
    const result = run(["trust", project((file) => symlinkSync("/dev/zero", file))]);
    expect(result.signal, "the child was killed by the timeout").toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\.summon: not a regular file/);
  });

  it("a launch dry run refuses a FIFO", () => {
    const result = run([project(fifo), "--dry-run"]);
    expect(result.signal, "the child was killed by the timeout").toBeNull();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/\.summon: not a regular file/);
  });

  // SE-L1 follow-up: a refusal is a SummonError: one branded line, no generic debug hint, as an untrusted file gets.
  it.each([
    ["a FIFO", fifo],
    ["a symlink to a device", (file: string) => symlinkSync("/dev/null", file)],
  ])("a refused .summon (%s) prints only its error line, without the debug hint", (_label, make) => {
    const dir = project(make);
    for (const args of [[dir, "--dry-run"], ["trust", dir]]) {
      const result = run(args);
      expect(result.signal, "the child was killed by the timeout").toBeNull();
      expect(result.status).toBe(1);
      expect(result.stderr).toBe(`summon: error: ${join(dir, ".summon")}: not a regular file. A .summon must be a regular file of at most 1 MiB (a symlink to one is fine).\n`);
    }
  });

  it("summon ports skips a package FIFO and keeps other sources", () => {
    const bad = project();
    fifo(join(bad, "package.json"));
    const good = project();
    writeFileSync(join(good, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 4545" } }));
    const config = join(home, ".config", "summon");
    mkdirSync(config, { recursive: true });
    writeFileSync(join(config, "projects"), `bad=${bad}\ngood=${good}\n`);
    const result = run(["ports", "--json"]);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      claims: [{ project: "good", port: 4545 }],
      claimNotes: [{ project: "bad", source: "package.json" }],
    });
  });

  it("summon ports skips a FIFO project and still reports the others", () => {
    const bad = project(fifo);
    const good = project((file) => writeFileSync(file, "env.PORT=4321\n"));
    mkdirSync(join(home, ".config", "summon"), { recursive: true });
    writeFileSync(join(home, ".config", "summon", "projects"), `bad=${bad}\ngood=${good}\n`);
    trust({ [good]: sha256("env.PORT=4321\n") });
    const result = run(["ports"]);
    expect(result.signal, "the child was killed by the timeout").toBeNull();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/4321/);
  });
});
