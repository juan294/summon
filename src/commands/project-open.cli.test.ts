import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "../fixtures/cli-builds.js";
import { writeFakeRex } from "../fixtures/fake-rex.js";

// UX-M1: `summon open --dry-run` through the bundled CLI under a synthetic HOME. Its picker lists the rows the real
// picker lists, in the real order, with the states a real read gives (WB I1: Rex is asked, read-only); it writes nothing.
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

/** Another session of the same server, for a second Rex record. */
const SESSION_2 = "session:0000aaaa-0000-0000-0000-000000000003";
const ROOT_2 = "block:0000aaaa-0000-0000-0000-000000000030";
const REX_IDENTITY_2 = { ...REX_IDENTITY, sessionId: SESSION_2, rootBlockId: ROOT_2, blocks: [{ name: "editor", blockId: ROOT_2, label: "editor" }] };

/** The fake Rex server's sessions: each present session id with the blocks its `session.view` shows. */
type RexServer = Record<string, string[]>;

/** The default server: gamma's session is running; beta's (REX_IDENTITY_2) is gone. */
const DEFAULT_SERVER: RexServer = { [REX_IDENTITY.sessionId]: [REX_IDENTITY.rootBlockId] };

/**
 * A fake `rex` with one connected app that answers read-only status and focus-preview requests from
 * `server`; any other operation marks `mutated` and fails, so a dry run that changes Rex is caught.
 */
function fakeRexBody(server: RexServer, mutated: string, calls: string): string {
  return [
    "const fs = require('node:fs');",
    `const server = ${JSON.stringify(server)};`,
    "const a = process.argv.slice(2);",
    `fs.appendFileSync(${JSON.stringify(calls)}, a.join(' ') + '\\n');`,
    "let input = ''; try { input = fs.readFileSync(0, 'utf8'); } catch {}",
    // This older CLI does not support combined status reads. The picker must fall back to individual calls.
    "if (a.includes('do') && a[a.indexOf('-e') + 1]?.includes('program_status')) process.exit(2);",
    "if (a.includes('ls')) { console.log(JSON.stringify({ sessions: Object.keys(server).map((id) => ({ session_id: id, label: 'x' })) })); process.exit(0); }",
    "if (a.includes('session.view')) {",
    "  const id = JSON.parse(input || '{}').session_id;",
    "  if (!server[id]) { console.error('session not found'); process.exit(1); }",
    "  console.log(JSON.stringify({ session_id: id, label: 'x', revision: 1, windows: [{ window_id: 'window:0000aaaa-0000-0000-0000-000000000002', label: 'x', layers: [{ layer_id: 'l', kind: 'tiled', bounds: [0, 0, 1, 1], layout: null, blocks: server[id].map((b) => ({ block_id: b, host_id: 'host-1' })) }] }] }));",
    "  process.exit(0);",
    "}",
    "if (a.slice(-4).join(' ') === 'api call client.list -') { console.log(JSON.stringify({ clients: [{ client_id: 'client:app', connected_at: '2026-10-29T08:00:00Z', info: { kind: 'app' } }] })); process.exit(0); }",
    "if (a.includes('program_status')) { console.log(JSON.stringify({ records: [] })); process.exit(0); }",
    `fs.writeFileSync(${JSON.stringify(mutated)}, a.join(' '));`,
    "process.exit(1);",
  ].join("\n") + "\n";
}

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

/** `rexMutated`: the run asked Rex for anything but a read; `rexCalls`: every `rex` argv it ran. */
type Run = { status: number | null; stdout: string; stderr: string; rexMutated: boolean; rexCalls: string[]; wrote: boolean };

/** The sandbox a seed writes into: `root` holds the project folders, `status` the records, `projects` the registry. */
interface Sandbox { root: string; status: string; register(entries: Array<[name: string, dir: string]>): void }

/**
 * Registered: alpha (never launched), beta (a Rex record that ended; its session is gone), gamma (a Rex record whose
 * session is running). Recorded but unregistered: delta (a Ghostty record whose launch sidecars are gone: stopped) and echo (a
 * Rex record without an identity: unknown, as every reader treats it); zeta (a stopped Ghostty record in delta's
 * folder, so its recorded name differs from the folder name).
 */
function seedDefault({ root, status, register }: Sandbox): void {
  for (const name of ["alpha", "beta", "gamma", "delta"]) mkdirSync(join(root, name));
  register(["alpha", "beta", "gamma"].map((name) => [name, join(root, name)]));
  writeFileSync(join(status, "beta.json"), record("beta", join(root, "beta"), "2026-12-01T10:00:00.000Z", { backend: "rex", rex: REX_IDENTITY_2, endedAt: "2026-12-01T11:00:00.000Z" }));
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
  // A Rex launch's bootstrap writes its markers before its pane files (D6 reads a launch without them as restored).
  if (backend === "rex") {
    writeFileSync(join(dir, `${launchId}.pid`), `${process.pid}\n`);
    writeFileSync(join(dir, `${launchId}.active`), `${launchId}\n`);
  }
}

/** The numbered picker rows: number, dot, name, state. */
function pickerRows(stdout: string): string[] {
  return stdout.split("\n").filter((line) => /^\s+\d+\s{2}/.test(line)).map((line) => line.trim().split(/\s+/).slice(0, 4).join(" "));
}

function runOpen(args: string[], answer: string, seed: (sandbox: Sandbox) => void = seedDefault, server: RexServer = DEFAULT_SERVER): Run {
  const root = join(tempRoot, `case-${caseIndex++}`);
  const home = join(root, "home");
  const binDir = join(root, "bin");
  const marker = join(root, "rex-mutated");
  const callLog = join(root, "rex-calls");
  const status = join(home, ".config", "summon", "status");
  mkdirSync(status, { recursive: true });
  mkdirSync(binDir, { recursive: true });
  // Every CLI run creates an empty machine config when it is missing; it is seeded so that write is not counted.
  writeFileSync(join(home, ".config", "summon", "config"), "editor=vim\n");
  const register = (entries: Array<[string, string]>) =>
    writeFileSync(join(home, ".config", "summon", "projects"), entries.map(([name, dir]) => `${name}=${dir}\n`).join(""));
  register([]);
  seed({ root, status, register });
  writeFakeRex(join(binDir, "rex"), fakeRexBody(server, marker, callLog));
  const before = tree(home);
  const result = spawnSync(process.execPath, [cli, "open", ...args], {
    encoding: "utf-8",
    cwd: root,
    input: `${answer}\n`,
    env: { ...process.env, HOME: home, PATH: `${binDir}:${process.env["PATH"] ?? ""}`, REX_BIN_DIR: binDir, TERM_PROGRAM: "ghostty", REX_SERVER: undefined, NO_COLOR: "1" },
    timeout: 30_000,
  });
  const after = tree(home);
  const rexCalls = existsSync(callLog) ? readFileSync(callLog, "utf-8").split("\n").filter(Boolean) : [];
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, rexMutated: existsSync(marker), rexCalls, wrote: after.join("\n") !== before.join("\n") };
}

describe("summon open --dry-run (UX-M1)", () => {
  it.each([true, false])("checks the exact Ghostty target for named and numbered selections (identity %s)", (exact) => {
    const seed = ({ root, status, register }: Sandbox) => {
      const project = "api";
      const directory = join(root, project);
      mkdirSync(directory);
      register([[project, directory]]);
      const launchId = "00000000-0000-4000-8000-000000000001";
      const id = "550e8400-e29b-41d4-a716-446655440000";
      const native = exact ? { rootTerminalId: id, panes: [{ name: "editor", terminalId: id }] } : undefined;
      const startedAt = new Date().toISOString();
      manifest(status, project, launchId, directory, "ghostty", startedAt);
      const prefix = join(status, "api.launches", launchId);
      writeFileSync(prefix + ".pid", String(process.pid));
      writeFileSync(prefix + ".active", launchId);
      writeFileSync(join(status, "api.json"), record(project, directory, startedAt, { launchId, backend: "ghostty", native }));
    };
    for (const names of [[], ["api"]]) {
      const run = runOpen([...names, "--dry-run"], "1", seed);
      expect(run.status, run.stderr + run.stdout).toBe(exact ? 0 : 2);
      expect(run.stdout).toContain(exact ? "switches to [api]" : "Exact native identity is unavailable");
      expect(run.wrote).toBe(false);
      expect(run.rexCalls).toEqual([]);
    }
  });

  it("lists live rows first, as the real picker does, and predicts the switch reading Rex without changing it or writing", () => {
    const run = runOpen(["--dry-run"], "1");
    expect(run.status, run.stderr).toBe(0);
    expect(pickerRows(run.stdout)).toEqual(["1 ● gamma active", "2 ○ alpha stopped", "3 ○ beta stopped", "4 ○ delta stopped", "5 ○ zeta stopped", "6 ○ echo unknown"]);
    expect(run.stdout).toContain("1 active / 6 total");
    expect(run.stdout).toContain("-- summon dry-run: a real run switches to [gamma] and launches nothing");
    expect(run.stdout).not.toContain("as recorded");
    expect(run.stdout).not.toContain("-- Target:");
    expect(run.stderr).not.toContain("is recorded but not registered");
    expect(run.rexMutated).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("previews the launch of a stopped unregistered row from its recorded directory", () => {
    const run = runOpen(["--dry-run"], "4");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain(`-- Target: ${join(tempRoot, `case-${caseIndex - 1}`, "delta")}`);
    expect(run.rexMutated).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("says a real run refuses an unknown row, exits 2 as it does, and previews nothing", () => {
    const run = runOpen(["--dry-run"], "6");
    // The real run refuses with exit 2; the prediction exits the same way (D5).
    expect(run.status, run.stderr).toBe(2);
    expect(run.stdout).toContain("-- summon dry-run: a real run refuses: [echo] could not be verified:");
    expect(run.stdout).not.toContain("-- Target:");
    expect(run.rexMutated).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("previews a stopped unregistered row under its recorded name, not its folder name, as a real run launches it", () => {
    const run = runOpen(["--dry-run"], "5");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("SUMMON_TAB_TITLE=zeta");
    expect(run.stdout).not.toContain("SUMMON_TAB_TITLE=delta");
    expect(run.rexMutated).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("open <name> --new-window --dry-run on a running workspace says it switches, as the real run does", () => {
    const run = runOpen(["gamma", "--new-window", "--dry-run"], "");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("-- summon dry-run: a real run switches to [gamma]");
    expect(run.stdout).not.toContain("-- Target:");
    expect(run.rexMutated).toBe(false);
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
      expect(run.rexMutated).toBe(false);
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

  // WB I1, I2: a Rex session that ended outside Summon (server restart, `rex kill`) while its record says it runs.
  const seedEndedOutside = ({ root, status, register }: Sandbox) => {
    for (const name of ["one", "two", "three"]) mkdirSync(join(root, name));
    register([["one", join(root, "one")], ["two", join(root, "two")], ["three", join(root, "three")]]);
    const startedAt = new Date(Date.now() - 60_000).toISOString();
    writeFileSync(join(status, "one.json"), record("one", join(root, "one"), startedAt, { backend: "rex", rex: REX_IDENTITY, launchId: "00000000-0000-4000-8000-0000000000c1" }));
    // Row one still runs: its bootstrap's markers name a live process (this test's); D6 reads it restored without them.
    mkdirSync(join(status, "one.launches"));
    writeFileSync(join(status, "one.launches", "00000000-0000-4000-8000-0000000000c1.pid"), `${process.pid}\n`);
    writeFileSync(join(status, "one.launches", "00000000-0000-4000-8000-0000000000c1.active"), "00000000-0000-4000-8000-0000000000c1\n");
    writeFileSync(join(status, "two.json"), record("two", join(root, "two"), startedAt, { backend: "rex", rex: REX_IDENTITY_2, launchId: "00000000-0000-4000-8000-0000000000c2" }));
  };

  it("reads Rex as the real picker does: a session ended outside Summon is stopped, at the same number, and is launched (WB I1)", () => {
    const real = runOpen([], "0", seedEndedOutside);
    const dry = runOpen(["--dry-run"], "2", seedEndedOutside);
    expect(real.status, real.stderr).toBe(130);
    expect(pickerRows(real.stdout)).toEqual(["1 ● one active", "2 ○ two stopped", "3 ○ three stopped"]);
    expect(pickerRows(dry.stdout)).toEqual(pickerRows(real.stdout));
    expect(dry.stdout).toContain("1 active / 3 total");
    // Row 2 is the ended session: a real run launches it, so the dry run previews that launch, not a switch.
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout).not.toContain("switches to");
    expect(dry.stdout).toContain(`-- Target: ${join(tempRoot, `case-${caseIndex - 1}`, "two")}`);
    // Read-only: Rex was asked (its reads only), and no file under HOME changed, records and manifests included.
    expect(dry.rexCalls.some((call) => call.split(" ").includes("ls")), dry.rexCalls.join("\n")).toBe(true);
    expect(dry.rexMutated).toBe(false);
    expect(dry.wrote).toBe(false);
    // `open <name> --dry-run` reads the same way.
    const named = runOpen(["two", "--dry-run"], "", seedEndedOutside);
    expect(named.status, named.stderr).toBe(0);
    expect(named.stdout).not.toContain("switches to");
    expect(named.stdout).toContain(`-- Target: ${join(tempRoot, `case-${caseIndex - 1}`, "two")}`);
    expect(named.rexMutated).toBe(false);
    expect(named.wrote).toBe(false);
  });

  it("shows the real picker's detail for a stopped Rex row, not its directory (WB I2)", () => {
    const real = runOpen([], "0", seedEndedOutside);
    const dry = runOpen(["--dry-run"], "0", seedEndedOutside);
    const rowOf = (stdout: string, name: string) => stdout.split("\n").find((line) => /^\s+\d+\s{2}/.test(line) && line.includes(` ${name} `));
    expect(rowOf(real.stdout, "two")).toContain("Rex session no longer exists");
    expect(rowOf(dry.stdout, "two")).toBe(rowOf(real.stdout, "two"));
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
      expect(run.rexMutated).toBe(false);
      expect(run.wrote).toBe(false);
    }
  });

  it("names the review for a refused Rex unverified launch", () => {
    const run = runOpen(["--dry-run"], "1", ({ root, status }) => {
      mkdirSync(join(root, "lost"));
      manifest(status, "lost", "00000000-0000-4000-8000-0000000000b1", join(root, "lost"), "rex", new Date().toISOString());
    });
    expect(run.status, run.stderr).toBe(2);
    expect(run.stdout).toContain("-- summon dry-run: a real run refuses: [lost] could not be verified: unverified launch. Wait for startup and retry. If it stays, run summon clean lost --orphans to see what is left of it.");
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

  // R2 K1: a launch whose answer was lost, its session running and its root pane file written. The real picker adopts it
  // before it lists the rows; the dry run decides the same adoption in memory, so it shows the same rows, numbers,
  // states and decision. After a selection it makes one more read to check that an app can show that workspace.
  const LOST_LAUNCH = "00000000-0000-4000-8000-0000000000d1";
  const OLD_LAUNCH = "00000000-0000-4000-8000-0000000000d0";
  const lostAnswer = (status: string, project: string, directory: string) => {
    manifest(status, project, LOST_LAUNCH, directory, "rex", new Date(Date.now() - 30_000).toISOString());
    writeFileSync(join(status, `${project}.launches`, `${LOST_LAUNCH}.pane.editor`), `${REX_IDENTITY.sessionId}\n${REX_IDENTITY.rootBlockId}\n`);
  };
  /** No record at all: only the lost launch. `beta`, registered first, was never launched, so the order shows. */
  const seedLostNoRecord = ({ root, status, register }: Sandbox) => {
    for (const name of ["beta", "lost"]) mkdirSync(join(root, name));
    register([["beta", join(root, "beta")], ["lost", join(root, "lost")]]);
    lostAnswer(status, "lost", join(root, "lost"));
  };
  /** The docs reviewer's case: a registered project whose older record stopped (session gone) and a newer lost launch. */
  const seedLostOverStopped = ({ root, status, register }: Sandbox) => {
    for (const name of ["beta", "alpha"]) mkdirSync(join(root, name));
    register([["beta", join(root, "beta")], ["alpha", join(root, "alpha")]]);
    writeFileSync(join(status, "alpha.json"), record("alpha", join(root, "alpha"), "2026-12-01T10:00:00.000Z", { backend: "rex", rex: REX_IDENTITY_2, launchId: OLD_LAUNCH }));
    lostAnswer(status, "alpha", join(root, "alpha"));
  };

  describe.each([
    ["a lost launch with no record", "lost", seedLostNoRecord, ["1 ● lost active", "2 ○ beta stopped"]],
    ["a newer lost launch over an older stopped record", "alpha", seedLostOverStopped, ["1 ● alpha active", "2 ○ beta stopped"]],
  ] as const)("%s (R2 K1)", (_what, name, seed, rows) => {
    it("the dry-run picker shows the rows, numbers and states the real picker shows after adopting, and its switch", () => {
      const real = runOpen([], "0", seed);
      expect(real.status, real.stderr).toBe(130);
      expect(pickerRows(real.stdout)).toEqual(rows);
      // The real read adopted: it wrote the record. The dry run must not.
      expect(real.wrote).toBe(true);
      const dry = runOpen(["--dry-run"], "1", seed);
      expect(dry.status, dry.stderr).toBe(0);
      expect(pickerRows(dry.stdout)).toEqual(pickerRows(real.stdout));
      expect(dry.stdout).toContain("1 active / 2 total");
      expect(dry.stdout).toContain(`-- summon dry-run: a real run switches to [${name}] and launches nothing`);
      expect(dry.stdout).not.toContain("-- Target:");
      expect(dry.rexMutated).toBe(false);
      expect(dry.wrote).toBe(false);
      // The real picker was cancelled. Only the selected row's app check is additional in the preview.
      const realCalls = new Set(real.rexCalls);
      expect(dry.rexCalls.filter((call) => !realCalls.has(call))).toEqual([expect.stringMatching(/ api call client\.list -$/)]);
    });

    it("open <name> --dry-run decides the switch a real run makes, and writes nothing", () => {
      const dry = runOpen([name, "--dry-run"], "", seed);
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toContain(`-- summon dry-run: a real run switches to [${name}] and launches nothing`);
      expect(dry.stdout).not.toContain("-- Target:");
      expect(dry.rexMutated).toBe(false);
      expect(dry.wrote).toBe(false);
    });
  });

  // R2 K1: the real switch checks the adopted record's directory (focusWorkspace re-reads it), not the older record's.
  it("checks the directory of the record a real run adopts, not of the older stopped record it replaces (R2 K1)", () => {
    const seed = ({ root, status, register }: Sandbox) => {
      mkdirSync(join(root, "one", "alpha"), { recursive: true });
      mkdirSync(join(root, "two", "alpha"), { recursive: true });
      register([["alpha", join(root, "two", "alpha")]]);
      writeFileSync(join(status, "alpha.json"), record("alpha", join(root, "one", "alpha"), "2026-12-01T10:00:00.000Z", { backend: "rex", rex: REX_IDENTITY_2, launchId: OLD_LAUNCH }));
      lostAnswer(status, "alpha", join(root, "two", "alpha"));
    };
    // The real run adopts and is not refused (its focus then fails only because this fake Rex refuses every change).
    const real = runOpen(["alpha"], "", seed);
    expect(real.stderr).not.toContain("belongs to");
    expect(real.wrote).toBe(true);
    for (const args of [["alpha", "--dry-run"], ["--dry-run"]]) {
      const dry = runOpen(args, "1", seed);
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toContain("-- summon dry-run: a real run switches to [alpha] and launches nothing");
      expect(dry.stdout).not.toContain("a real run refuses");
      expect(dry.rexMutated).toBe(false);
      expect(dry.wrote).toBe(false);
    }
  });

  it("a Rex launch without a record is an unknown row; the dry run runs no rex for it and writes nothing", () => {
    const run = runOpen(["--dry-run"], "1", ({ root, status }) => {
      mkdirSync(join(root, "lost"));
      manifest(status, "lost", "00000000-0000-4000-8000-0000000000b1", join(root, "lost"), "rex", new Date().toISOString());
    });
    expect(pickerRows(run.stdout)).toEqual(["1 ○ lost unknown"]);
    expect(run.status, run.stderr).toBe(2);
    expect(run.stdout).toContain("-- summon dry-run: a real run refuses: [lost] could not be verified: unverified launch");
    expect(run.rexMutated).toBe(false);
    expect(run.wrote).toBe(false);
  });

  it("previews a launch over an old one that never had a session, as the real run removes its files first", () => {
    const run = runOpen(["--dry-run"], "1", ({ root, status }) => {
      mkdirSync(join(root, "lost"));
      manifest(status, "lost", "00000000-0000-4000-8000-0000000000b1", join(root, "lost"), "rex", "2026-12-02T10:00:00.000Z");
    });
    expect(pickerRows(run.stdout)).toEqual(["1 ○ lost stopped"]);
    expect(run.stdout).not.toContain("a real run refuses");
    expect(run.rexMutated).toBe(false);
    expect(run.wrote).toBe(false);
  });
});
