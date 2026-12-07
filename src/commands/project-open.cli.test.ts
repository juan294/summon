import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "../fixtures/cli-builds.js";
import { writeFakeRex } from "../fixtures/fake-rex.js";

// UX-M1: `summon open --dry-run` through the bundled CLI under a synthetic HOME. Its picker lists the rows the real
// picker lists, in the real order, with states taken from the records alone; it runs no `rex` and writes nothing.
let tempRoot = "";
let cli = "";
let caseIndex = 0;

beforeAll(() => {
  tempRoot = mkdtempSync(join(tmpdir(), "summon-open-cli-"));
  cli = cliBuild("unsplit");
});
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));

const REX_IDENTITY = {
  server: "unix:///tmp/summon-open-cli-nowhere.sock", hostId: "host-1",
  sessionId: "session:0000aaaa-0000-0000-0000-000000000001", windowId: "window:0000aaaa-0000-0000-0000-000000000002", rootBlockId: "block:0000aaaa-0000-0000-0000-000000000010",
  blocks: [{ name: "editor", blockId: "block:0000aaaa-0000-0000-0000-000000000010", label: "editor" }],
};

function record(project: string, directory: string, startedAt: string, extra: Record<string, unknown>): string {
  return JSON.stringify({ project, directory, pid: 1, startedAt, layout: "minimal", panes: ["editor"], source: "summon", version: 1, ...extra });
}

/** Every file under `dir` with its size and modification time: equal before and after means nothing was written. */
function tree(dir: string): string[] {
  const entries: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    const stat = statSync(path);
    entries.push(`${path} ${entry.isFile() ? `${stat.size} ${stat.mtimeMs} ${readFileSync(path, "utf-8")}` : "dir"}`);
  }
  return entries.sort();
}

type Run = { status: number | null; stdout: string; stderr: string; rexCalled: boolean; wrote: boolean };

/**
 * Registered: alpha (never launched), beta (a Rex record that ended), gamma (a Rex record without an end: live as
 * recorded). Recorded but unregistered: delta (a Ghostty record whose launch sidecars are gone: stopped) and echo (a
 * Rex record without an identity: unknown, as every reader treats it); zeta (a stopped Ghostty record in delta's
 * folder, so its recorded name differs from the folder name).
 */
function runOpen(args: string[], answer: string): Run {
  const root = join(tempRoot, `case-${caseIndex++}`);
  const home = join(root, "home");
  const binDir = join(root, "bin");
  const marker = join(root, "rex-called");
  const status = join(home, ".config", "summon", "status");
  mkdirSync(status, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  for (const name of ["alpha", "beta", "gamma", "delta"]) mkdirSync(join(root, name));
  // Every CLI run creates an empty machine config when it is missing; it is seeded so that write is not counted.
  writeFileSync(join(home, ".config", "summon", "config"), "");
  writeFileSync(join(home, ".config", "summon", "projects"), ["alpha", "beta", "gamma"].map((name) => `${name}=${join(root, name)}\n`).join(""));
  writeFileSync(join(status, "beta.json"), record("beta", join(root, "beta"), "2026-12-01T10:00:00.000Z", { backend: "rex", rex: REX_IDENTITY, endedAt: "2026-12-01T11:00:00.000Z" }));
  writeFileSync(join(status, "gamma.json"), record("gamma", join(root, "gamma"), new Date(Date.now() - 60_000).toISOString(), { backend: "rex", rex: REX_IDENTITY }));
  writeFileSync(join(status, "delta.json"), record("delta", join(root, "delta"), "2026-12-02T10:00:00.000Z", { backend: "ghostty", launchId: "00000000-0000-4000-8000-000000000001" }));
  writeFileSync(join(status, "zeta.json"), record("zeta", join(root, "delta"), "2026-12-01T09:00:00.000Z", { backend: "ghostty", launchId: "00000000-0000-4000-8000-000000000002" }));
  writeFileSync(join(status, "echo.json"), record("echo", join(root, "delta"), "2026-12-03T10:00:00.000Z", { backend: "rex" }));
  writeFakeRex(join(binDir, "rex"), `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x"); process.exit(1);\n`);
  const before = tree(home);
  const result = spawnSync(process.execPath, [cli, "open", ...args], {
    encoding: "utf-8",
    cwd: root,
    input: `${answer}\n`,
    env: { ...process.env, HOME: home, PATH: `${binDir}:${process.env["PATH"] ?? ""}`, REX_BIN_DIR: binDir, TERM_PROGRAM: "ghostty", REX_SERVER: undefined, NO_COLOR: "1" },
    timeout: 30_000,
  });
  const after = tree(home);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, rexCalled: existsSync(marker), wrote: after.join("\n") !== before.join("\n") };
}

describe("summon open --dry-run (UX-M1)", () => {
  it("lists live rows first, as the real picker does, and predicts the switch without running rex or writing", () => {
    const run = runOpen(["--dry-run"], "1");
    expect(run.status, run.stderr).toBe(0);
    const rows = run.stdout.split("\n").filter((line) => /^\s+\d\s{2}/.test(line)).map((line) => line.trim().split(/\s+/).slice(0, 4).join(" "));
    expect(rows).toEqual(["1 ● gamma active", "2 ○ alpha stopped", "3 ○ beta stopped", "4 ○ delta stopped", "5 ○ zeta stopped", "6 ○ echo unknown"]);
    expect(run.stdout).toContain("1 active / 6 total");
    expect(run.stdout).toContain("-- summon dry-run: a real run switches to [gamma] (as recorded; a dry run asks Rex nothing) and launches nothing");
    expect(run.stdout).not.toContain("-- Target:");
    expect(run.stderr).not.toContain("is recorded but not registered");
    expect(run.rexCalled).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("previews the launch of a stopped unregistered row from its recorded directory", () => {
    const run = runOpen(["--dry-run"], "4");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(`-- Target: ${join(tempRoot, `case-${caseIndex - 1}`, "delta")}`);
    expect(run.rexCalled).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("says a real run refuses an unknown row, and previews nothing", () => {
    const run = runOpen(["--dry-run"], "6");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("-- summon dry-run: a real run refuses: [echo] could not be verified:");
    expect(run.stdout).not.toContain("-- Target:");
    expect(run.rexCalled).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("previews a stopped unregistered row under its recorded name, not its folder name, as a real run launches it", () => {
    const run = runOpen(["--dry-run"], "5");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("SUMMON_TAB_TITLE=zeta");
    expect(run.stdout).not.toContain("SUMMON_TAB_TITLE=delta");
    expect(run.rexCalled).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("open <name> --new-window --dry-run on a running workspace says it switches, as the real run does", () => {
    const run = runOpen(["gamma", "--new-window", "--dry-run"], "");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("-- summon dry-run: a real run switches to [gamma]");
    expect(run.stdout).not.toContain("-- Target:");
    expect(run.rexCalled).toBe(false);
    expect(run.wrote).toBe(false);
  });
});
