import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

const TEST_STATUS_DIR = join(tmpdir(), `summon-clean-test-${process.pid}`);
const TEST_SNAPSHOTS_DIR = join(tmpdir(), `summon-clean-snapshots-${process.pid}`);
vi.mock("../paths.js", () => ({ STATUS_DIR: TEST_STATUS_DIR, CONFIG_DIR: join(tmpdir(), `summon-clean-config-${process.pid}`), SNAPSHOTS_DIR: TEST_SNAPSHOTS_DIR, LAYOUTS_DIR: join(tmpdir(), `summon-clean-config-${process.pid}`, "layouts") }));

// The stranded-token tests make one unlink fail with the BSD user-immutable flag. Linux has no
// `chflags` (its `chattr +i` needs root), so those tests run only where the command exists.
const HAS_CHFLAGS = spawnSync("chflags", ["nouchg", "/nonexistent-summon-probe"], { stdio: "ignore" }).error === undefined;

// The Rex server is faked at the op level; the command's own calls (view, kill) are recorded.
type RexResult = import("../backends/rex/types.js").RexResult;
const rex = vi.hoisted(() => {
  const calls: Array<{ server: string; op: string; argv: string[]; input?: string }> = [];
  const answers: Record<string, (argv: readonly string[], server: string, input?: string) => RexResult> = {};
  return { calls, answers };
});
vi.mock("../backends/rex/cli.js", async (original) => ({
  ...(await original<typeof import("../backends/rex/cli.js")>()),
  discoverRex: () => ({ path: "/mock/rex", searched: ["PATH"] }),
  createRexCli: (binary: string, server: string) => ({
    binary,
    server,
    call(op: string, argv: readonly string[], opts?: { input?: string }) {
      rex.calls.push({ server, op, argv: [...argv], ...(opts?.input !== undefined ? { input: opts.input } : {}) });
      const answer = rex.answers[op];
      if (!answer) throw new Error(`unexpected rex op ${op}`);
      return answer(argv, server, opts?.input);
    },
  }),
}));
vi.mock("../snapshot.js", async (original) => ({
  ...(await original<typeof import("../snapshot.js")>()),
  collectSnapshot: vi.fn(() => null),
}));

const { handleCleanCommand } = await import("./clean.js");
const { writeStatus, readStatusRecord } = await import("../status-record.js");
const { readProjectStatus, resetRexBinaryMemo } = await import("../status.js");
const { writeLaunchManifest, launchArtifactPaths } = await import("../launch-identity.js");
type RexWorkspaceStatus = import("../status-record.js").RexWorkspaceStatus;
type LaunchManifest = import("../launch-identity.js").LaunchManifest;

const GEN = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const GEN2 = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
const GEN3 = "2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f";
const SERVER = "unix:///tmp/rex.sock";
const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
const SESSION2 = "session:0000aaaa-0000-0000-0000-000000000002";
const WINDOW = "window:0000aaaa-0000-0000-0000-000000000002";
const BLOCK = "block:0000aaaa-0000-0000-0000-000000000010";

function record(extra: Partial<RexWorkspaceStatus> = {}): RexWorkspaceStatus {
  return { project: "chapa", directory: "/tmp/chapa", pid: 1, startedAt: "2026-10-29T09:00:00.000Z", layout: "minimal", panes: ["editor"], source: "summon", version: 1, launchId: GEN, backend: "rex", rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: BLOCK, blocks: [{ name: "editor", blockId: BLOCK, label: "editor · vim" }] }, ...extra };
}
function manifest(launchId: string, extra: Partial<LaunchManifest> = {}): LaunchManifest {
  return { version: 1, launchId, project: "chapa", directory: "/tmp/chapa", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: "2026-10-29T08:00:00.000Z", ...extra };
}
function writePane(launchId: string, sessionId: string, raw?: string) {
  const paths = launchArtifactPaths("chapa", launchId);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.pane("editor").file, raw ?? `${sessionId}\n${BLOCK}\n`);
}
function writeSidecars(launchId: string, pid = process.pid) {
  const paths = launchArtifactPaths("chapa", launchId);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.pid, `${pid}\n`);
  writeFileSync(paths.active, `${launchId}\n`);
}
const ok = (op: RexResult["op"], json: unknown): RexResult => ({ ok: true, op, stdout: JSON.stringify(json), json });
const fail = (op: RexResult["op"], kind: "unreachable" | "not-found" | "failed", reason: string): RexResult => ({ ok: false, op, kind, outcome: "none", reason, raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } });
const view = (sessionId: string, blockIds: string[]) => ({ session_id: sessionId, label: "chapa", revision: 1, windows: [{ window_id: WINDOW, label: "[chapa]", layers: [{ layer_id: "l", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: blockIds.map((id) => ({ block_id: id, host_id: "host-1" })) }] }] });
/** `present` sessions on the server and the blocks each one shows. */
function server(sessions: Record<string, string[]>, extra: Partial<typeof rex.answers> = {}) {
  rex.answers.ls = () => ok("ls", { sessions: Object.keys(sessions).map((id) => ({ session_id: id, label: "chapa" })) });
  rex.answers["session-view"] = (_argv, _server, input) => {
    const id = JSON.parse(input ?? "{}").session_id as string;
    return id in sessions ? ok("session-view", view(id, sessions[id]!)) : fail("session-view", "not-found", "session not found");
  };
  rex.answers.kill = (argv) => { delete sessions[(argv as string[])[1]!]; return ok("kill", {}); };
  Object.assign(rex.answers, extra);
}
const context = (args: string[], values: Record<string, unknown> = {}) => ({ parsed: { values, positionals: [], args }, values, subcommand: "clean", args, overrides: {} });

let logs: string[];
let errs: string[];
beforeEach(() => {
  rmSync(TEST_STATUS_DIR, { recursive: true, force: true });
  mkdirSync(TEST_STATUS_DIR, { recursive: true });
  rmSync(TEST_SNAPSHOTS_DIR, { recursive: true, force: true });
  rex.calls.length = 0;
  for (const key of Object.keys(rex.answers)) delete rex.answers[key];
  resetRexBinaryMemo();
  logs = [];
  errs = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { logs.push(String(chunk)); return true; });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { errs.push(String(chunk)); return true; });
  vi.spyOn(process, "exit").mockImplementation(((code: number) => { throw new Error(`exit:${code}`); }) as never);
});
afterEach(() => { vi.restoreAllMocks(); });
const stdout = () => logs.join("");
const stderr = () => errs.join("");
const paths = (launchId = GEN) => launchArtifactPaths("chapa", launchId);
const viewCalls = () => rex.calls.filter((c) => c.op === "session-view").length;

describe("summon clean <project> (plan P17)", () => {
  it("refuses without a record, on an unknown state, and never runs a mutating op for them", async () => {
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("has no workspace record");
    writeStatus(record());
    rex.answers.ls = () => fail("ls", "unreachable", "no socket");
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("could not be verified: no socket");
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
  });

  // UX-M3: an unknown name gets the closest registered names after the error; the exit code stays 2.
  it("suggests a registered project for a name without a record", async () => {
    const configDir = join(tmpdir(), `summon-clean-config-${process.pid}`);
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\n");
    try {
      await expect(handleCleanCommand(context(["chpaa"]))).rejects.toThrow("exit:2");
      expect(errs).toEqual(["summon: error: [chpaa] has no workspace record; nothing to clean.\n", "Did you mean: chapa?\n"]);
      expect(rex.calls).toEqual([]);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it.for([{}, { orphans: true }])("refuses a registered name that differs only in letter case from the recorded project of another directory, %j (known issue S3)", async (values, { skip }) => {
    writeStatus(record());
    if (!existsSync(join(TEST_STATUS_DIR, "CHAPA.json"))) skip(); // a case-sensitive volume keeps two records
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [], [SESSION2]: [] });
    const configDir = join(tmpdir(), `summon-clean-config-${process.pid}`);
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\nCHAPA=/elsewhere/CHAPA\n");
    try {
      await expect(handleCleanCommand(context(["CHAPA"], values))).rejects.toThrow("exit:2");
      expect(stderr()).toBe("summon: error: Workspace [chapa] belongs to /tmp/chapa. Register /elsewhere/CHAPA under a different name with 'summon add <name> <path>'.\n");
      expect(rex.calls).toEqual([]);
      expect(existsSync(paths(GEN2).manifest)).toBe(true);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it("refuses to review or adopt the unrecorded launch of a project whose name differs only in letter case", async ({ skip }) => {
    writeLaunchManifest(manifest(GEN2));
    if (!existsSync(join(TEST_STATUS_DIR, "CHAPA.launches"))) skip(); // a case-sensitive volume keeps them apart
    writePane(GEN2, SESSION2);
    server({ [SESSION2]: [BLOCK] });
    const configDir = join(tmpdir(), `summon-clean-config-${process.pid}`);
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\nCHAPA=/elsewhere/CHAPA\n");
    try {
      await expect(handleCleanCommand(context(["CHAPA"], { orphans: true }))).rejects.toThrow("exit:2");
      expect(stderr()).toContain("Workspace [chapa] belongs to /tmp/chapa.");
      expect(rex.calls).toEqual([]);
      expect(readStatusRecord("chapa")).toBeNull();
      // A status read of CHAPA (`summon open`) may still adopt the launch: under its own name, so CHAPA never owns it.
      const adopting = readProjectStatus("CHAPA");
      expect(readStatusRecord("chapa")).toMatchObject({ project: "chapa", directory: "/tmp/chapa", launchId: GEN2 });
      // The note names the project that owns the launch, not the name typed (known issue S4 of v2.3.6).
      expect(adopting?.notices).toContain(`adopted earlier launch ${GEN2} of chapa (Rex session ${SESSION2})`);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  describe("two names that differ only in letter case both have unrecorded launches (known issue S4 of v2.3.6)", () => {
    const configDir = join(tmpdir(), `summon-clean-config-${process.pid}`);
    /** `chapa`: a launch whose session is gone. `CHAPA`: a launch whose session is live. One launches directory holds both. */
    function seed(): boolean {
      writeLaunchManifest(manifest(GEN2));
      if (!existsSync(join(TEST_STATUS_DIR, "CHAPA.launches"))) return false; // a case-sensitive volume keeps them apart
      writePane(GEN2, SESSION2);
      writeLaunchManifest(manifest(GEN3, { project: "CHAPA", directory: "/elsewhere/CHAPA", startedAt: "2026-10-29T08:30:00.000Z" }));
      writePane(GEN3, SESSION);
      server({ [SESSION]: [BLOCK] });
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\nCHAPA=/elsewhere/CHAPA\n");
      return true;
    }
    afterEach(() => { rmSync(configDir, { recursive: true, force: true }); });

    it("reviews the launch of the name typed, and leaves the launch of the other name alone and names its project", async ({ skip }) => {
      if (!seed()) skip();
      await handleCleanCommand(context(["chapa"], { orphans: true }));
      // The pass before the review removes a launch whose session is gone, and the review then has none left.
      expect(stdout()).toBe("No earlier launches of [chapa] left to review.\n");
      expect(errs).toEqual([
        `summon: note: removed the files of earlier launch ${GEN2} (its Rex session is gone)\n`,
        "summon: note: 1 earlier launch belongs to [CHAPA] (/elsewhere/CHAPA), whose name differs from [chapa] only in letter case. Run summon clean CHAPA --orphans to review it.\n",
      ]);
      expect(existsSync(paths(GEN2).manifest)).toBe(false);
      expect(existsSync(paths(GEN3).manifest)).toBe(true);
      expect(readStatusRecord("chapa")).toBeNull();
    });

    it("offers the rm command only for an unconfirmed launch of the name typed", async ({ skip }) => {
      writeLaunchManifest(manifest(GEN2));
      if (!existsSync(join(TEST_STATUS_DIR, "CHAPA.launches"))) skip();
      writeLaunchManifest(manifest(GEN3, { project: "CHAPA", directory: "/elsewhere/CHAPA", startedAt: "2026-10-29T08:30:00.000Z" }));
      writeLaunchManifest(manifest(GEN, { project: "CHAPA", directory: "/elsewhere/CHAPA", startedAt: "2026-10-29T08:40:00.000Z" }));
      server({});
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\nCHAPA=/elsewhere/CHAPA\n");
      await handleCleanCommand(context(["chapa"], { orphans: true }));
      expect(stdout()).toBe(`launch ${GEN2} of [chapa] (started 2026-10-29T08:00:00.000Z, server ${SERVER}): never confirmed its session; left in place as evidence. Remove it with:\n  rm -f '${paths(GEN2).manifest}'\n`);
      expect(errs).toEqual(["summon: note: 2 earlier launches belong to [CHAPA] (/elsewhere/CHAPA), whose name differs from [chapa] only in letter case. Run summon clean CHAPA --orphans to review them.\n"]);
    });

    it("adopts the launch of the name typed under that name, and does not review the other name's launch", async ({ skip }) => {
      if (!seed()) skip();
      await handleCleanCommand(context(["CHAPA"], { orphans: true }));
      expect(readStatusRecord("CHAPA")).toMatchObject({ project: "CHAPA", directory: "/elsewhere/CHAPA", launchId: GEN3 });
      expect(stderr()).toContain(`summon: note: adopted earlier launch ${GEN3} of CHAPA (Rex session ${SESSION})\n`);
      expect(stderr()).toContain("summon: note: 1 earlier launch belongs to [chapa] (/tmp/chapa), whose name differs from [CHAPA] only in letter case. Run summon clean chapa --orphans to review it.\n");
      expect(stdout()).not.toContain(GEN2);
      expect(existsSync(paths(GEN2).manifest)).toBe(true);
    });
  });

  describe("the review after one name's launch became the record (review finding B1)", () => {
    const configDir = join(tmpdir(), `summon-clean-config-${process.pid}`);
    afterEach(() => { rmSync(configDir, { recursive: true, force: true }); });

    it("the command that the note names reviews that project's own launches, adopts nothing and leaves the other project's record", async ({ skip }) => {
      // `chapa`: a launch that never confirmed its session. `CHAPA`: a live launch that was never recorded.
      writeLaunchManifest(manifest(GEN2));
      if (!existsSync(join(TEST_STATUS_DIR, "CHAPA.launches"))) skip(); // a case-sensitive volume keeps them apart
      writeLaunchManifest(manifest(GEN3, { project: "CHAPA", directory: "/elsewhere/CHAPA", startedAt: "2026-10-29T08:30:00.000Z" }));
      writePane(GEN3, SESSION);
      server({ [SESSION]: [BLOCK] });
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\nCHAPA=/elsewhere/CHAPA\n");
      await handleCleanCommand(context(["CHAPA"], { orphans: true }));
      expect(stderr()).toContain("Run summon clean chapa --orphans to review it.\n");
      const adopted = readStatusRecord("CHAPA");
      expect(adopted).toMatchObject({ project: "CHAPA", launchId: GEN3 });
      logs.length = 0;
      errs.length = 0;
      await handleCleanCommand(context(["chapa"], { orphans: true }));
      expect(stdout()).toBe(`launch ${GEN2} of [chapa] (started 2026-10-29T08:00:00.000Z, server ${SERVER}): never confirmed its session; left in place as evidence. Remove it with:\n  rm -f '${paths(GEN2).manifest}'\n`);
      // The record under this name is the other project's: the note says so, and the other project's current launch is no earlier launch.
      expect(errs).toEqual(["summon: note: Workspace [CHAPA] belongs to /elsewhere/CHAPA. Register /tmp/chapa under a different name with 'summon add <name> <path>'. Summon reviews the earlier launches of [chapa] and adopts none.\n"]);
      expect(readStatusRecord("CHAPA")).toEqual(adopted);
    });

    it("still refuses a name that has no launch of its own there", async ({ skip }) => {
      writeStatus(record({ project: "CHAPA", directory: "/elsewhere/CHAPA" }));
      if (!existsSync(join(TEST_STATUS_DIR, "chapa.json"))) skip();
      writeLaunchManifest(manifest(GEN2, { project: "CHAPA", directory: "/elsewhere/CHAPA" }));
      server({ [SESSION]: [BLOCK] });
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\nCHAPA=/elsewhere/CHAPA\n");
      await expect(handleCleanCommand(context(["chapa"], { orphans: true }))).rejects.toThrow("exit:2");
      expect(stderr()).toBe("summon: error: Workspace [CHAPA] belongs to /elsewhere/CHAPA. Register /tmp/chapa under a different name with 'summon add <name> <path>'.\n");
      expect(rex.calls).toEqual([]);
    });
  });

  // Review finding B2: the removal of the typed name's last launch must not turn the other name's launches into its own.
  it("neither name registered: after its own gone launch is removed, the name typed does not review the other name's live launch", async ({ skip }) => {
    writeLaunchManifest(manifest(GEN2));
    if (!existsSync(join(TEST_STATUS_DIR, "CHAPA.launches"))) skip(); // a case-sensitive volume keeps them apart
    writePane(GEN2, SESSION2);
    writeLaunchManifest(manifest(GEN3, { project: "CHAPA", directory: "/elsewhere/CHAPA", startedAt: "2026-10-29T08:30:00.000Z" }));
    writePane(GEN3, SESSION);
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toBe("No earlier launches of [chapa] left to review.\n");
    expect(errs).toEqual([
      `summon: note: removed the files of earlier launch ${GEN2} (its Rex session is gone)\n`,
      "summon: note: 1 earlier launch belongs to [CHAPA] (/elsewhere/CHAPA), whose name differs from [chapa] only in letter case. Run summon clean CHAPA --orphans to review it.\n",
    ]);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    // A name that spells no launch there is another spelling of the project found: it reviews that project's launches.
    logs.length = 0;
    errs.length = 0;
    await handleCleanCommand(context(["Chapa"], { orphans: true }));
    expect(stderr()).toContain(`summon: note: adopted earlier launch ${GEN3} of CHAPA (Rex session ${SESSION})\n`);
    expect(stderr()).not.toContain("letter case");
  });

  // U3-F follow-up: an unreadable record is not "no workspace record": the refusal names the fix, as focus does.
  it("refuses an unreadable record with the replace hint, suggests nothing, probes nothing and keeps the file (exit 2)", async () => {
    const configDir = join(tmpdir(), `summon-clean-config-${process.pid}`);
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\n");
    const raw = JSON.stringify({ ...record(), project: "chpaa", directory: "/tmp/chpaa", pid: "x" });
    writeFileSync(join(TEST_STATUS_DIR, "chpaa.json"), raw);
    try {
      await expect(handleCleanCommand(context(["chpaa"]))).rejects.toThrow("exit:2");
      expect(errs).toEqual(["summon: error: [chpaa] could not be verified: record unreadable; run summon '/tmp/chpaa' to replace it.\n"]);
      expect(rex.calls).toEqual([]);
      expect(readFileSync(join(TEST_STATUS_DIR, "chpaa.json"), "utf-8")).toBe(raw);
    } finally {
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  it.each([["layers: string", "malformed"], ["layers: [[]]", [[]]]])("a malformed session view (%s) is unverifiable: no kill, exit 2, record untouched", async (_label, layers) => {
    writeStatus(record());
    const malformed = { session_id: SESSION, revision: 1, windows: [{ window_id: WINDOW, layers }] };
    server({ [SESSION]: [] }, { "session-view": () => ok("session-view", malformed) });
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("[chapa] could not be verified");
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
    expect(readStatusRecord("chapa")!.endedAt).toBeUndefined();
  });

  it("refuses with the live pane names (recorded and unrecorded) and leaves everything in place", async () => {
    writeStatus(record());
    writeSidecars(GEN);
    server({ [SESSION]: [BLOCK, "block:0000aaaa-0000-0000-0000-000000000099"] });
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain(`[chapa] still has live panes (editor; 1 unrecorded block); not cleaned. Close them or run rex -S '${SERVER}' kill ${SESSION} yourself.`);
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
    expect(existsSync(paths().pid)).toBe(true);
    expect(readStatusRecord("chapa")!.endedAt).toBeUndefined();
  });

  it("D6: refuses a restored session (root present, its receipt kept, no launch markers) as live, with the hint, and changes nothing", async () => {
    writeStatus(record());
    writePane(GEN, SESSION);
    server({ [SESSION]: [BLOCK] });
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("[chapa] still has live panes (editor); not cleaned.");
    expect(stderr()).toContain("It was restored by Rex after a server restart; run summon chapa to restart its commands.");
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
    expect(readStatusRecord("chapa")!.endedAt).toBeUndefined();
  });

  it.each([true, false])("rejects a foreign view on the final empty-session recheck (empty %s)", async empty => {
    writeStatus(record());
    writeSidecars(GEN);
    server({ [SESSION]: [] });
    let views = 0;
    rex.answers["session-view"] = () => ok("session-view", ++views === 3 ? view(SESSION2, empty ? [] : [BLOCK]) : view(SESSION, []));
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(views).toBe(3);
    expect(stderr()).toContain("could not be verified");
    expect(rex.calls.some(c => c.op === "kill")).toBe(false);
    expect(existsSync(paths().pid)).toBe(true);
    expect(readStatusRecord("chapa")!.endedAt).toBeUndefined();
  });

  it("refuses when the pre-destroy recheck finds a block that appeared after the first check", async () => {
    writeStatus(record());
    const sessions: Record<string, string[]> = { [SESSION]: [] };
    server(sessions);
    let views = 0;
    const base = rex.answers["session-view"]!;
    rex.answers["session-view"] = (argv, s, input) => { views += 1; if (views === 3) sessions[SESSION] = ["block:0000aaaa-0000-0000-0000-000000000077"]; return base(argv, s, input); };
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("1 unrecorded block");
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
  });

  it("a session whose panes closed between the probe and the recheck is not cleaned on this run, with a clear line", async () => {
    writeStatus(record());
    const sessions: Record<string, string[]> = { [SESSION]: ["block:0000aaaa-0000-0000-0000-000000000099"] };
    server(sessions);
    let views = 0;
    const base = rex.answers["session-view"]!;
    rex.answers["session-view"] = (argv, s, input) => { views += 1; if (views === 3) sessions[SESSION] = []; return base(argv, s, input); };
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("[chapa] was not empty when checked (no live panes); run summon clean chapa again.");
    expect(stderr()).not.toContain("live panes ()");
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
  });

  it("closes an empty session on the record's server, then runs the ordered end steps and prints the limitation", async () => {
    writeStatus(record());
    writeSidecars(GEN);
    writeLaunchManifest(manifest(GEN));
    writePane(GEN, SESSION);
    server({ [SESSION]: [] });
    await handleCleanCommand(context(["chapa"]));
    const kill = rex.calls.find((c) => c.op === "kill")!;
    expect(kill).toEqual({ server: SERVER, op: "kill", argv: ["kill", SESSION] });
    expect(viewCalls()).toBe(3); // the state probe (two views that agree) and the recheck immediately before the destroy
    expect(stdout()).toContain(`Closed empty Rex session [chapa] (${SESSION}). Rex has no conditional destroy: anything added to it after the check was closed with it.`);
    expect(readStatusRecord("chapa")!.endedAt).toBeDefined();
    const p = paths();
    expect([p.pid, p.active, p.manifest, p.pane("editor").file].some(existsSync)).toBe(false);
    expect(stderr()).toContain("summon: note: session closed; snapshot skipped (no git repository)");
    expect(stderr()).not.toContain("ended outside Summon");
  });

  it.each(["gone", "closed"])("reports a missed Git capture without repeating cleanup (%s)", async mode => {
    const { collectSnapshot, SnapshotUnavailable } = await import("../snapshot.js");
    vi.mocked(collectSnapshot).mockImplementationOnce(() => { throw new SnapshotUnavailable("Git unavailable."); });
    const directory = join(TEST_STATUS_DIR, "Jo's repo");
    mkdirSync(directory, { recursive: true });
    writeStatus(record({ directory }));
    writeSidecars(GEN);
    server(mode === "closed" ? { [SESSION]: [] } : {});
    await handleCleanCommand(context(["chapa"]));
    expect(stderr()).toContain("Git unavailable.");
    expect(stderr()).toContain(`summon snapshot save chapa --dir '${join(TEST_STATUS_DIR, "Jo")}'\\''s repo'`);
    expect(stderr()).not.toContain("will retry");
    expect(readStatusRecord("chapa")!.endedAt).toBeDefined();
    expect(existsSync(paths().pid)).toBe(false);
    expect(rex.calls.filter(c => c.op === "kill")).toHaveLength(mode === "closed" ? 1 : 0);
  });

  it("reports a step failure the same way as reconciliation and exits 0 (the session is closed)", async () => {
    writeStatus(record());
    writeSidecars(GEN);
    server({ [SESSION]: [] });
    chmodSync(paths().dir, 0o500);
    try {
      await handleCleanCommand(context(["chapa"]));
    } finally {
      chmodSync(paths().dir, 0o700);
    }
    expect(stdout()).toContain("Closed empty Rex session");
    expect(stderr()).toMatch(/launch files of \[chapa\] could not be removed: .*; will retry/);
    expect(readStatusRecord("chapa")!.endedAt).toBeDefined();
  });

  it("refuses a discarded Rex identity before sweeping any launch", async () => {
    writeStatus({ ...record(), rex: undefined });
    writeLaunchManifest(manifest(GEN2, { backend: "ghostty", server: undefined }));
    writeSidecars(GEN2, 2147483647);
    await expect(handleCleanCommand(context(["chapa"]))).rejects.toThrow("exit:2");
    expect(stderr()).toContain("Rex");
    expect(stdout()).not.toContain("Ghostty");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(rex.calls).toHaveLength(0);
  });

  it.each(["present", "failed", "absent"])("confirms a missing orphan view against a fresh listing (%s)", async (refresh) => {
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    let lists = 0;
    server({}, { ls: () => {
      lists++;
      if (lists > 1 && refresh === "failed") return fail("ls", "unreachable", "offline");
      return ok("ls", { sessions: lists > 1 && refresh === "absent" ? [] : [{ session_id: SESSION2, label: "chapa" }] });
    } });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(lists).toBeGreaterThan(1);
    expect(existsSync(paths(GEN2).manifest)).toBe(refresh !== "absent");
    expect(existsSync(paths(GEN2).pane("editor").file)).toBe(refresh !== "absent");
  });

  it("a session that is already gone is reconciled without a kill; a Ghostty record only sweeps dead launches", async () => {
    writeStatus(record());
    writeSidecars(GEN);
    server({});
    await handleCleanCommand(context(["chapa"]));
    expect(stdout()).toContain("already gone; nothing to close");
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
    expect(readStatusRecord("chapa")!.endedAt).toBeDefined();
    expect(existsSync(paths().pid)).toBe(false);

    logs.length = 0;
    writeStatus({ ...record({ launchId: GEN2 }), backend: "ghostty", rex: undefined });
    writeSidecars(GEN2, process.pid);          // the current launch: kept
    writeSidecars(GEN3, 2_147_483_000);         // a dead earlier launch: removed
    await handleCleanCommand(context(["chapa"]));
    expect(stdout()).toContain("[chapa] is a Ghostty workspace; nothing to close. 1 stale launch file pair removed.");
    expect(existsSync(paths(GEN2).pid)).toBe(true);
    expect(existsSync(paths(GEN3).pid)).toBe(false);
  });

  it("the Ghostty sweep removes only files whose pid is proven dead", async () => {
    // Kept: a live pid without its marker (bootstrap window), a malformed marker beside a live pid, an unreadable pid file.
    writeStatus({ ...record(), backend: "ghostty", rex: undefined });
    const bootstrapping = "3f3f3f3f-3f3f-4f3f-8f3f-3f3f3f3f3f3f";
    const unreadable = "4f4f4f4f-4f4f-4f4f-8f4f-4f4f4f4f4f4f";
    mkdirSync(paths().dir, { recursive: true });
    writeFileSync(paths(bootstrapping).pid, `${process.pid}\n`);                 // pid written, marker not yet: alive
    writeSidecars(GEN2, process.pid);
    writeFileSync(paths(GEN2).active, "garbage\n");                                // malformed marker, live pid: alive
    writeFileSync(paths(unreadable).pid, "\n");                                    // no pid to prove anything: kept
    writeSidecars(GEN3, 2_147_483_000);                                            // dead pid: removed, marker or not
    await handleCleanCommand(context(["chapa"]));
    expect(stdout()).toContain("1 stale launch file pair removed.");
    expect(existsSync(paths(bootstrapping).pid)).toBe(true);
    expect(existsSync(paths(GEN2).pid)).toBe(true);
    expect(existsSync(paths(GEN2).active)).toBe(true);
    expect(existsSync(paths(unreadable).pid)).toBe(true);
    expect(existsSync(paths(GEN3).pid)).toBe(false);
    expect(existsSync(paths(GEN3).active)).toBe(false);
  });
});

describe("summon clean --orphans <project>", () => {
  // Fourth recheck of v2.3.13 (launch-retry N6): the review said how to close the session of the other workspace.
  it("offers only the session of the launch file when a root pane file names the open session of another workspace", async () => {
    const other = "session:0000aaaa-0000-0000-0000-000000000009";
    writeStatus(record());
    writeLaunchManifest(manifest(GEN3, { session: SESSION2 }));
    writePane(GEN3, other);
    server({ [SESSION]: [BLOCK], [SESSION2]: [BLOCK], [other]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("has pane files that do not belong to its session (editor); left in place as evidence.");
    expect(stdout()).toMatch(new RegExp(`rex .*kill ${SESSION2}`));
    expect(stdout() + stderr()).not.toContain(other);
  });

  // Review of v2.3.13 (X1): closing the session, as the review says, must end the launch also when its panes had started.
  it("removes a launch whose root block closed together with the session of its launch file", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN3, { session: SESSION2 }));
    writePane(GEN3, "", `\n${BLOCK}\n`);
    const gone = { "block-inspect": () => fail("block-inspect", "not-found", `session scope: no open block has ID ${BLOCK}`) };
    server({ [SESSION]: [BLOCK], [SESSION2]: [] }, gone);
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toMatch(new RegExp(`its root block closed before its session was recorded; left in place as evidence\\..*kill ${SESSION2}`));
    expect(existsSync(launchArtifactPaths("chapa", GEN3).manifest)).toBe(true);
    server({ [SESSION]: [BLOCK] }, gone);
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stderr()).toContain(`removed the files of earlier launch ${GEN3} (its Rex session is gone)`);
    expect(existsSync(launchArtifactPaths("chapa", GEN3).manifest)).toBe(false);
  });

  // Fifth recheck of v2.3.13 (launch-retry N7): both launches lost their answer, so only the window says whose session it is.
  it("offers no command for a session whose window has the name of another project", async () => {
    const other = "session:0000aaaa-0000-0000-0000-000000000009";
    writeStatus(record());
    writeLaunchManifest(manifest(GEN3));
    writePane(GEN3, other);
    writeLaunchManifest(manifest(GEN2, { project: "other" }));
    server({ [SESSION]: [BLOCK], [other]: [BLOCK] });
    const answer = rex.answers["session-view"]!;
    rex.answers["session-view"] = (argv, on, input) => {
      const result = answer(argv, on, input);
      return input?.includes(other) ? JSON.parse(JSON.stringify(result).replaceAll("[chapa]", "[other]")) : result;
    };
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("has pane files that do not belong to its session (editor); left in place as evidence.");
    expect(stdout() + stderr()).not.toContain(`kill ${other}`);
  });

  // Fifth recheck of v2.3.13 (launch-retry N8): the launch named its own session, the review the one of the user.
  it("offers the session of the launch file, not the one that a root block is in, while both are open", async () => {
    const other = "session:0000aaaa-0000-0000-0000-000000000009";
    writeStatus(record());
    writeLaunchManifest(manifest(GEN3, { session: SESSION2 }));
    writePane(GEN3, "", `\n${BLOCK}\n`);
    server({ [SESSION]: [BLOCK], [SESSION2]: [BLOCK], [other]: [BLOCK] }, { "block-inspect": () => ok("block-inspect", { session_id: other, block: { block_id: BLOCK } }) });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("has pane files that do not belong to its session (editor); left in place as evidence.");
    expect(stdout()).toMatch(new RegExp(`rex .*kill ${SESSION2}`));
    expect(stdout() + stderr()).not.toContain(other);
  });

  it("names every pane whose file cannot be read, also when the root is one of them", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN3, { panes: ["editor", "shell"], paneOrder: ["editor", "shell"], blockLabels: { editor: "editor", shell: "shell" } }));
    writePane(GEN3, SESSION2, "half");
    writeFileSync(paths(GEN3).pane("shell").file, "half");
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("has an unreadable pane file (editor, shell); left in place as evidence.");
  });

  it("names the pane whose file cannot be read when it is not the root", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN3, { panes: ["editor", "shell"], paneOrder: ["editor", "shell"], blockLabels: { editor: "editor", shell: "shell" } }));
    writePane(GEN3, SESSION2);
    writeFileSync(paths(GEN3).pane("shell").file, "half");
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("has an unreadable pane file (shell); left in place as evidence.");
  });

  it("prints the rm command for an unconfirmed or unreadable launch and never deletes it", async () => {
    writeStatus(record());
    const startedAt = new Date().toISOString(); // recent: its root pane may still write its file
    writeLaunchManifest(manifest(GEN2, { startedAt }));
    writeLaunchManifest(manifest(GEN3, { startedAt: "2026-10-29T08:30:00.000Z" }));
    writePane(GEN3, SESSION2, "half");
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain(`launch ${GEN2} of [chapa] (started ${startedAt}, server ${SERVER}): never confirmed its session; left in place as evidence.`);
    expect(stdout()).toContain(`launch ${GEN3} of [chapa] (started 2026-10-29T08:30:00.000Z, server ${SERVER}): has an unreadable pane file (editor); left in place as evidence.`);
    expect(stdout()).toContain(`Remove it with:\n  rm -f '${paths(GEN2).manifest}'`);
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(existsSync(paths(GEN3).pane("editor").file)).toBe(true);
    expect(rex.calls.some((c) => c.op === "kill")).toBe(false);
  });

  it("prints a launch without a confirmed session as in progress, with no rm command, while the launch lock is held (WB L2)", async () => {
    const { withFileLockAsync } = await import("../file-lock.js");
    const { launchLockFile, LAUNCH_LOCK_STALE_MS } = await import("../status-record.js");
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writeLaunchManifest(manifest(GEN3, { startedAt: "2026-10-29T08:30:00.000Z" }));
    writePane(GEN3, SESSION2, "half");
    server({ [SESSION]: [BLOCK] });
    await withFileLockAsync(launchLockFile("chapa"), () => handleCleanCommand(context(["chapa"], { orphans: true })), { timeoutMs: 1000, staleMs: LAUNCH_LOCK_STALE_MS, timeoutMessage: "lock" });
    expect(stdout()).toContain(`launch ${GEN2} of [chapa] (started 2026-10-29T08:00:00.000Z, server ${SERVER}): a launch of [chapa] is in progress; left in place.`);
    expect(stdout()).toContain(`launch ${GEN3} of [chapa] (started 2026-10-29T08:30:00.000Z, server ${SERVER}): a launch of [chapa] is in progress; left in place.`);
    expect(stdout()).not.toContain("never confirmed");
    expect(stdout()).not.toContain("rm -f");
    expect(stderr()).not.toContain("in progress");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(existsSync(paths(GEN3).pane("editor").file)).toBe(true);
  });

  it.each([true, false])("rejects a foreign view on the orphan recheck (empty %s)", async empty => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK], [SESSION2]: [] });
    let views = 0;
    const answer = rex.answers["session-view"]!;
    // Adoption and the review have each seen an empty session. The last look precedes the kill.
    rex.answers["session-view"] = (argv, on, input) => input?.includes(SESSION2) && ++views === 3
      ? ok("session-view", view(SESSION, empty ? [] : [BLOCK])) : answer(argv, on, input);
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(views).toBe(3);
    expect(stdout()).toContain("could not be checked again");
    expect(rex.calls.some(c => c.op === "kill")).toBe(false);
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
  });

  it("closes an empty orphan session and removes its files; leaves one with blocks and prints the kill command", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    const SESSION3 = "session:0000aaaa-0000-0000-0000-000000000003";
    writeLaunchManifest(manifest(GEN3, { startedAt: "2026-10-29T08:30:00.000Z" }));
    writePane(GEN3, SESSION3);
    server({ [SESSION]: [BLOCK], [SESSION2]: [], [SESSION3]: ["block:0000aaaa-0000-0000-0000-000000000031"] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(rex.calls.filter((c) => c.op === "kill").map((c) => c.argv)).toEqual([["kill", SESSION2]]);
    expect(stdout()).toContain(`closed its empty Rex session ${SESSION2}; files removed.`);
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
    expect(stdout()).toContain(`Rex session ${SESSION3} still has 1 block; close it yourself with: rex -S '${SERVER}' kill ${SESSION3}`);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    expect(readStatusRecord("chapa")!.launchId).toBe(GEN);
  });

  it("says each leftover launch once: the review line, not also the adoption pass's note (F12)", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    const SESSION3 = "session:0000aaaa-0000-0000-0000-000000000003";
    writeLaunchManifest(manifest(GEN3, { startedAt: "2026-10-29T08:30:00.000Z" }));
    writePane(GEN3, SESSION3);
    server({ [SESSION]: [BLOCK], [SESSION3]: ["block:0000aaaa-0000-0000-0000-000000000031"] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain(`Rex session ${SESSION3} still has 1 block; close it yourself with: rex -S '${SERVER}' kill ${SESSION3}`);
    expect(stdout()).toContain(`launch ${GEN2} of [chapa] (started 2026-10-29T08:00:00.000Z, server ${SERVER}): never confirmed its session; left in place as evidence.`);
    expect(stderr()).not.toContain("extra Rex session");
    expect(stderr()).not.toContain("never confirmed its session; summon clean chapa --orphans names it");
  });

  it("still reports pane files that do not belong to the launch's session, which the review does not check (F12)", async () => {
    writeStatus(record());
    const SESSION3 = "session:0000aaaa-0000-0000-0000-000000000003";
    writeLaunchManifest(manifest(GEN3, { panes: ["editor", "shell"], paneOrder: ["editor", "shell"], blockLabels: { editor: "editor", shell: "shell" } }));
    writePane(GEN3, SESSION3);
    writeFileSync(launchArtifactPaths("chapa", GEN3).pane("shell").file, `${SESSION2}\nblock:0000aaaa-0000-0000-0000-000000000032\n`);
    server({ [SESSION]: [BLOCK], [SESSION3]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stderr()).toContain(`earlier launch ${GEN3} of chapa has pane files that do not belong to its session (shell)`);
  });

  // Charter rex-launch-files of v2.3.5: this review said "Run summon status", and status said "summon clean chapa --orphans names it".
  it("gives the command for a restart that adoption refuses for its foreign pane files", async () => {
    writeStatus(record());
    mkdirSync(launchArtifactPaths("chapa", GEN).dir, { recursive: true });
    writePane(GEN, SESSION); // the receipt of the recorded launch, without its markers: restored
    writeLaunchManifest(manifest(GEN3, { panes: ["editor", "shell"], paneOrder: ["editor", "shell"], blockLabels: { editor: "editor", shell: "shell" }, restarts: SESSION }));
    writePane(GEN3, SESSION);
    writeFileSync(launchArtifactPaths("chapa", GEN3).pane("shell").file, `${SESSION2}\nblock:0000aaaa-0000-0000-0000-000000000032\n`);
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("has pane files that do not belong to its session (shell), so its restart cannot be adopted; left in place as evidence.");
    expect(stdout()).toMatch(/Remove it with:\n {2}rm -f '/);
    expect(stdout()).toContain(`'${paths(GEN3).manifest}'`);
    expect(stdout()).not.toContain("Run summon status");
  });

  it("removes the files of a gone orphan, reports an unreachable manifest server, and never touches the current launch", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    const other = "unix:///other/server.sock";
    writeLaunchManifest(manifest(GEN3, { server: other, startedAt: "2026-10-29T08:30:00.000Z" }));
    writePane(GEN3, "session:0000aaaa-0000-0000-0000-000000000003");
    writeSidecars(GEN);
    server({ [SESSION]: [BLOCK] });
    const ls = rex.answers.ls!;
    rex.answers.ls = (argv, s) => (s === other ? fail("ls", "unreachable", "no socket") : ls(argv, s));
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain(`launch ${GEN2} of [chapa] (started 2026-10-29T08:00:00.000Z, server ${SERVER}): its Rex session is gone; files removed.`);
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
    expect(stdout()).toContain(`server unreachable (no socket); left in place.`);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    expect(existsSync(paths().pid)).toBe(true);
    expect(readStatusRecord("chapa")!.launchId).toBe(GEN);
  });

  it("reports a file that could not be removed, keeps the manifest, and the next review removes everything", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK] });
    chmodSync(paths().dir, 0o500);
    try {
      await handleCleanCommand(context(["chapa"], { orphans: true }));
    } finally {
      chmodSync(paths().dir, 0o700);
    }
    // With one pane and a read-only directory the first unlink that can fail is the manifest's (the token comes after it).
    expect(stdout()).toMatch(new RegExp(`its Rex session is gone; a file could not be removed \\(.*${GEN2}\\.json: .*\\); the manifest is kept, run summon clean chapa --orphans again\\.`));
    expect(stdout()).not.toContain("files removed.");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(existsSync(paths(GEN2).pane("editor").file)).toBe(true);
    // The next review: adoption (which runs first) finds the manifest again and removes everything.
    logs.length = 0;
    errs.length = 0;
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stderr()).toContain(`removed the files of earlier launch ${GEN2} (its Rex session is gone)`);
    // Charter F2 (v2.3.5): the line after a removal must not deny that there was an earlier launch.
    expect(stdout()).toBe("No earlier launches of [chapa] left to review.\n");
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
    expect(existsSync(paths(GEN2).pane("editor").file)).toBe(false);
  });

  it.skipIf(!HAS_CHFLAGS)("a root token stranded after its manifest went is named as inert with its rm command; the same review then has nothing to find", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    const token = paths(GEN2).pane("editor").file;
    server({ [SESSION]: [BLOCK] });
    execFileSync("chflags", ["uchg", token]); // macOS: readable, not unlinkable
    try {
      await handleCleanCommand(context(["chapa"], { orphans: true }));
    } finally {
      execFileSync("chflags", ["nouchg", token]);
    }
    expect(stderr()).toContain(`the file is inert and no review will find it. Remove it with:\n  rm -f '${token}'\n`);
    expect(stderr()).not.toContain("clean --orphans");
    expect(stdout()).toContain("No earlier launches of [chapa] left to review.");
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
  });

  it.skipIf(!HAS_CHFLAGS)("the direct empty-orphan path (a live current record, an empty earlier session) prints the recovery command last, after the limitation, with nothing appended", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    const token = paths(GEN2).pane("editor").file;
    server({ [SESSION]: [BLOCK], [SESSION2]: [] });
    execFileSync("chflags", ["uchg", token]);
    try {
      await handleCleanCommand(context(["chapa"], { orphans: true }));
    } finally {
      execFileSync("chflags", ["nouchg", token]);
    }
    expect(rex.calls.filter((c) => c.op === "kill").map((c) => c.argv)).toEqual([["kill", SESSION2]]);
    const line = logs.find((l) => l.includes(`closed its empty Rex session ${SESSION2}`))!;
    expect(line).toContain(`closed its empty Rex session ${SESSION2}; the root pane file could not be removed after the manifest went (`);
    expect(line).toContain(`no review will find it. Rex has no conditional destroy: anything added to it after the check was closed with it. Remove it with:\n  rm -f '${token}'`);
    expect(line.trimEnd().split("\n").at(-1)).toBe(`  rm -f '${token}'`);
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
    expect(existsSync(token)).toBe(true);
  });

  it("names a manifest without a server and leaves it; a legacy current record stops the review", async () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2, { server: undefined }));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain(`launch ${GEN2} of [chapa] (started 2026-10-29T08:00:00.000Z, server none): manifest names no server; left in place.`);
    expect(existsSync(paths(GEN2).manifest)).toBe(true);

    logs.length = 0;
    writeStatus({ ...record(), launchId: undefined, backend: undefined, rex: undefined });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stderr()).toContain("summon: note: chapa has a record from an older Summon; run summon chapa to replace it, then review its launches");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    // Neither form probed the server: a manifest without one is never a candidate, and a legacy record stops the review.
    expect(rex.calls.filter((c) => c.op === "ls").length).toBe(0);
  });

  // BE-L1 follow-up: with a record file that does not parse, the current launch is unknown; a review could name the
  // workspace the record belongs to as an earlier launch. It stops with the fix, as a legacy record does.
  it("an unreadable current record stops the review with the replace hint and probes nothing", async () => {
    const raw = JSON.stringify({ ...record(), pid: "x" });
    writeFileSync(join(TEST_STATUS_DIR, "chapa.json"), raw);
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION2]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stderr()).toBe("summon: note: chapa record unreadable; run summon '/tmp/chapa' to replace it, then review its launches\n");
    expect(stdout()).toBe("");
    expect(rex.calls).toEqual([]);
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(readFileSync(join(TEST_STATUS_DIR, "chapa.json"), "utf-8")).toBe(raw);
  });

  it("says so when there is nothing to review", async () => {
    writeStatus(record());
    server({ [SESSION]: [BLOCK] });
    await handleCleanCommand(context(["chapa"], { orphans: true }));
    expect(stdout()).toContain("No earlier launches of [chapa] left to review.");
    expect(readFileSync(join(TEST_STATUS_DIR, "chapa.json"), "utf-8")).toContain(GEN);
  });
});
