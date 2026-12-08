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

/** The sandbox a seed writes into: `root` holds the project folders, `status` the records, `projects` the registry. */
interface Sandbox { root: string; status: string; register(entries: Array<[name: string, dir: string]>): void }

/**
 * Registered: alpha (never launched), beta (a Rex record that ended), gamma (a Rex record without an end: live as
 * recorded). Recorded but unregistered: delta (a Ghostty record whose launch sidecars are gone: stopped) and echo (a
 * Rex record without an identity: unknown, as every reader treats it); zeta (a stopped Ghostty record in delta's
 * folder, so its recorded name differs from the folder name).
 */
function seedDefault({ root, status, register }: Sandbox): void {
  for (const name of ["alpha", "beta", "gamma", "delta"]) mkdirSync(join(root, name));
  register(["alpha", "beta", "gamma"].map((name) => [name, join(root, name)]));
  writeFileSync(join(status, "beta.json"), record("beta", join(root, "beta"), "2026-12-01T10:00:00.000Z", { backend: "rex", rex: REX_IDENTITY, endedAt: "2026-12-01T11:00:00.000Z" }));
  writeFileSync(join(status, "gamma.json"), record("gamma", join(root, "gamma"), new Date(Date.now() - 60_000).toISOString(), { backend: "rex", rex: REX_IDENTITY }));
  writeFileSync(join(status, "delta.json"), record("delta", join(root, "delta"), "2026-12-02T10:00:00.000Z", { backend: "ghostty", launchId: "00000000-0000-4000-8000-000000000001" }));
  writeFileSync(join(status, "zeta.json"), record("zeta", join(root, "delta"), "2026-12-01T09:00:00.000Z", { backend: "ghostty", launchId: "00000000-0000-4000-8000-000000000002" }));
  writeFileSync(join(status, "echo.json"), record("echo", join(root, "delta"), "2026-12-03T10:00:00.000Z", { backend: "rex" }));
}

/** A launch manifest with no record (an unverified launch) of `project` from `directory`. */
function manifest(status: string, project: string, launchId: string, directory: string, backend: "ghostty" | "rex", startedAt: string): void {
  const dir = join(status, `${project}.launches`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${launchId}.json`), JSON.stringify({
    version: 1, launchId, project, directory, layout: "minimal", panes: ["editor"], paneOrder: ["editor"],
    blockLabels: { editor: "editor" }, backend, ...(backend === "rex" ? { server: REX_IDENTITY.server } : {}), startedAt,
  }));
}

/** The numbered picker rows: number, dot, name, state. */
function pickerRows(stdout: string): string[] {
  return stdout.split("\n").filter((line) => /^\s+\d+\s{2}/.test(line)).map((line) => line.trim().split(/\s+/).slice(0, 4).join(" "));
}

function runOpen(args: string[], answer: string, seed: (sandbox: Sandbox) => void = seedDefault): Run {
  const root = join(tempRoot, `case-${caseIndex++}`);
  const home = join(root, "home");
  const binDir = join(root, "bin");
  const marker = join(root, "rex-called");
  const status = join(home, ".config", "summon", "status");
  mkdirSync(status, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  // Every CLI run creates an empty machine config when it is missing; it is seeded so that write is not counted.
  writeFileSync(join(home, ".config", "summon", "config"), "editor=vim\n");
  const register = (entries: Array<[string, string]>) =>
    writeFileSync(join(home, ".config", "summon", "projects"), entries.map(([name, dir]) => `${name}=${dir}\n`).join(""));
  register([]);
  seed({ root, status, register });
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
    expect(pickerRows(run.stdout)).toEqual(["1 ● gamma active", "2 ○ alpha stopped", "3 ○ beta stopped", "4 ○ delta stopped", "5 ○ zeta stopped", "6 ○ echo unknown"]);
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

  it("says a real run refuses an unknown row, exits 2 as it does, and previews nothing", () => {
    const run = runOpen(["--dry-run"], "6");
    // The real run refuses with exit 2; the prediction exits the same way (D5).
    expect(run.status, run.stderr).toBe(2);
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

  // v2.2.0 charter F2: a running workspace recorded from another checkout of the registered name. The real run's focus
  // refuses it (workspaceDirectoryConflict, exit 2), whichever backend recorded it.
  const LIVE_LAUNCH = "00000000-0000-4000-8000-0000000000f2";
  const otherCheckout = (backend: "ghostty" | "rex") => ({ root, status, register }: Sandbox) => {
    mkdirSync(join(root, "one", "alpha"), { recursive: true });
    mkdirSync(join(root, "two", "alpha"), { recursive: true });
    register([["alpha", join(root, "two", "alpha")]]);
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    if (backend === "rex") {
      writeFileSync(join(status, "alpha.json"), record("alpha", join(root, "one", "alpha"), startedAt, { backend: "rex", rex: REX_IDENTITY, launchId: LIVE_LAUNCH }));
      return;
    }
    // A live Ghostty launch: its pid sidecar names a running process (this test's) and its marker names the launch.
    writeFileSync(join(status, "alpha.json"), record("alpha", join(root, "one", "alpha"), startedAt, { backend: "ghostty", launchId: LIVE_LAUNCH }));
    mkdirSync(join(status, "alpha.launches"));
    writeFileSync(join(status, "alpha.launches", `${LIVE_LAUNCH}.pid`), `${process.pid}\n`);
    writeFileSync(join(status, "alpha.launches", `${LIVE_LAUNCH}.active`), `${LIVE_LAUNCH}\n`);
  };

  describe.each(["rex", "ghostty"] as const)("a running %s workspace recorded from another checkout (F2, review D1)", (backend) => {
    it.each([
      ["open alpha --dry-run", ["alpha", "--dry-run"]],
      ["the --dry-run picker", ["--dry-run"]],
    ])("%s predicts the real run's refusal and exits 2", (_what, args) => {
      const run = runOpen(args, "1", otherCheckout(backend));
      const root = join(tempRoot, `case-${caseIndex - 1}`);
      expect(run.status, run.stderr).toBe(2);
      expect(run.stdout).toContain(`-- summon dry-run: a real run refuses: Workspace [alpha] belongs to ${join(root, "one", "alpha")}. Register ${join(root, "two", "alpha")} under a different name`);
      expect(run.stdout).not.toContain("switches to");
      expect(run.rexCalled).toBe(false);
      expect(run.wrote).toBe(false);
    });
  });
});

describe("summon open --dry-run lists the rows summon open lists (review D2, D4)", () => {
  // Ghostty only, so the real picker runs no rex either and both runs read the same states: a registered project,
  // a stopped record, and an unregistered project with two unverified launches (manifests without a record).
  const seed = ({ root, status, register }: Sandbox) => {
    for (const name of ["alpha", "beta", "multi-a", "multi-b"]) mkdirSync(join(root, name));
    register([["alpha", join(root, "alpha")], ["beta", join(root, "beta")]]);
    writeFileSync(join(status, "beta.json"), record("beta", join(root, "beta"), "2026-12-01T10:00:00.000Z", { backend: "ghostty", launchId: "00000000-0000-4000-8000-000000000001" }));
    manifest(status, "multi", "00000000-0000-4000-8000-0000000000a1", join(root, "multi-a"), "ghostty", "2026-12-02T10:00:00.000Z");
    manifest(status, "multi", "00000000-0000-4000-8000-0000000000a2", join(root, "multi-b"), "ghostty", "2026-12-03T10:00:00.000Z");
  };

  it("one row per unverified launch, numbered as the real picker numbers them", () => {
    const real = runOpen([], "0", seed);
    const dry = runOpen(["--dry-run"], "0", seed);
    expect(real.status, real.stderr).toBe(130);
    expect(dry.status, dry.stderr).toBe(130);
    expect(pickerRows(real.stdout)).toEqual(["1 ○ alpha stopped", "2 ○ beta stopped", "3 ○ multi unknown", "4 ○ multi unknown"]);
    expect(pickerRows(dry.stdout)).toEqual(pickerRows(real.stdout));
    expect(dry.wrote).toBe(false);
  });

  // BE-L1 follow-up: a refused unknown row ends with advice that fits its cause; an unreadable record is fixed by a launch.
  it("refuses a registered project whose record is unreadable with the replace hint and no Rex advice, real and dry run", () => {
    const seedBroken = ({ root, status, register }: Sandbox) => {
      mkdirSync(join(root, "broken"));
      register([["broken", join(root, "broken")]]);
      writeFileSync(join(status, "broken.json"), JSON.stringify({ project: "broken", directory: join(root, "broken"), pid: "x" }));
    };
    for (const args of [["broken"], ["broken", "--dry-run"]]) {
      const run = runOpen(args, "", seedBroken);
      const dir = join(tempRoot, `case-${caseIndex - 1}`, "broken");
      const message = `[broken] could not be verified: record unreadable; run summon '${dir}' to replace it.`;
      expect(run.status, run.stderr).toBe(2);
      expect(args.includes("--dry-run") ? run.stdout : run.stderr).toContain(message);
      expect(run.stdout + run.stderr).not.toContain("Rex app");
      expect(run.rexCalled).toBe(false);
      expect(run.wrote).toBe(false);
    }
  });

  it("keeps the Rex advice for a refused Rex unverified launch", () => {
    const run = runOpen(["--dry-run"], "1", ({ root, status }) => {
      mkdirSync(join(root, "lost"));
      manifest(status, "lost", "00000000-0000-4000-8000-0000000000b1", join(root, "lost"), "rex", "2026-12-02T10:00:00.000Z");
    });
    expect(run.status, run.stderr).toBe(2);
    expect(run.stdout).toContain("-- summon dry-run: a real run refuses: [lost] could not be verified: unverified launch. Open the Rex app and retry, or run summon doctor.");
  });

  // BE-L1 follow-up: an unregistered project whose only trace is an unreadable record is a row of the real picker; the
  // dry run lists it too, at the same number.
  it("lists an unregistered project whose only record is unreadable, as the real picker does", () => {
    const seedLone = ({ root, status, register }: Sandbox) => {
      mkdirSync(join(root, "alpha"));
      register([["alpha", join(root, "alpha")]]);
      writeFileSync(join(status, "lone.json"), "{");
    };
    const real = runOpen([], "0", seedLone);
    const dry = runOpen(["--dry-run"], "0", seedLone);
    expect(real.status, real.stderr).toBe(130);
    expect(dry.status, dry.stderr).toBe(130);
    expect(pickerRows(real.stdout)).toEqual(["1 ○ alpha stopped", "2 ○ lone unknown"]);
    expect(pickerRows(dry.stdout)).toEqual(pickerRows(real.stdout));
    expect(dry.wrote).toBe(false);
  });

  it("a Rex launch without a record is an unknown row; the dry run runs no rex for it and writes nothing", () => {
    const run = runOpen(["--dry-run"], "1", ({ root, status }) => {
      mkdirSync(join(root, "lost"));
      manifest(status, "lost", "00000000-0000-4000-8000-0000000000b1", join(root, "lost"), "rex", "2026-12-02T10:00:00.000Z");
    });
    expect(pickerRows(run.stdout)).toEqual(["1 ○ lost unknown"]);
    expect(run.status, run.stderr).toBe(2);
    expect(run.stdout).toContain("-- summon dry-run: a real run refuses: [lost] could not be verified: unverified launch");
    expect(run.rexCalled).toBe(false);
    expect(run.wrote).toBe(false);
  });
});
