import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// BE-M1: `summon clean --orphans` (reviewOrphan) never removes a launch that may still be in progress.
const TEST_STATUS_DIR = join(tmpdir(), `summon-orphans-test-${process.pid}`);
vi.mock("../../paths.js", () => ({ STATUS_DIR: TEST_STATUS_DIR, CONFIG_DIR: join(tmpdir(), `summon-orphans-config-${process.pid}`), SNAPSHOTS_DIR: join(tmpdir(), `summon-orphans-snapshots-${process.pid}`) }));

type RexResult = import("./types.js").RexResult;
const rex = vi.hoisted(() => ({ calls: [] as Array<{ op: string; argv: string[] }>, answers: {} as Record<string, (argv: readonly string[], input?: string) => RexResult> }));
vi.mock("./cli.js", async (original) => ({
  ...(await original<typeof import("./cli.js")>()),
  discoverRex: () => ({ path: "/mock/rex", searched: ["PATH"] }),
  createRexCli: (binary: string, server: string) => ({
    binary,
    server,
    call(op: string, argv: readonly string[], opts?: { input?: string }) {
      rex.calls.push({ op, argv: [...argv] });
      const answer = rex.answers[op];
      if (!answer) throw new Error(`unexpected rex op ${op}`);
      return answer(argv, opts?.input);
    },
  }),
}));

/** Runs once, when the launch lock is next read: what another process does at that moment. */
const atLockRead = vi.hoisted(() => ({ run: undefined as (() => void) | undefined }));
vi.mock("../../file-lock.js", async (original) => {
  const actual = await original<typeof import("../../file-lock.js")>();
  return { ...actual, inspectLock: (...args: Parameters<typeof actual.inspectLock>) => {
    const run = atLockRead.run;
    atLockRead.run = undefined;
    run?.();
    return actual.inspectLock(...args);
  } };
});

const { RexWorkspace } = await import("./workspace.js");
const { resetRexBinaryMemo } = await import("./read.js");
const { writeStatus, launchLockFile, removeLaunchFileSet } = await import("../../status-record.js");
const { withFileLock } = await import("../../file-lock.js");
const { writeLaunchManifest, launchArtifactPaths, launchArtifactFiles } = await import("../../launch-identity.js");
type RexWorkspaceStatus = import("../../status-record.js").RexWorkspaceStatus;
type LaunchManifest = import("../../launch-identity.js").LaunchManifest;

/** Every launch in these tests is the project's own (`launchOwnership` decides that in `summon clean --orphans`). */
const own = () => true;
const GEN = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const GEN2 = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
const GEN3 = "2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f";
const SERVER = "unix:///tmp/rex.sock";
const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
const SESSION2 = "session:0000aaaa-0000-0000-0000-000000000002";
const SESSION3 = "session:0000aaaa-0000-0000-0000-000000000003";
const WINDOW = "window:0000aaaa-0000-0000-0000-000000000002";
const BLOCK = "block:0000aaaa-0000-0000-0000-000000000010";

function record(): RexWorkspaceStatus {
  return { project: "chapa", directory: "/tmp/chapa", pid: 1, startedAt: "2026-10-29T09:00:00.000Z", layout: "minimal", panes: ["editor"], source: "summon", version: 1, launchId: GEN, backend: "rex", rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: BLOCK, blocks: [{ name: "editor", blockId: BLOCK, label: "editor · vim" }] } };
}
function manifest(launchId: string, startedAt = "2026-10-29T08:00:00.000Z"): LaunchManifest {
  return { version: 1, launchId, project: "chapa", directory: "/tmp/chapa", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt };
}
function writePane(launchId: string, sessionId: string): void {
  const paths = launchArtifactPaths("chapa", launchId);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.pane("editor").file, `${sessionId}\n${BLOCK}\n`);
}
const ok = (op: RexResult["op"], json: unknown): RexResult => ({ ok: true, op, stdout: JSON.stringify(json), json });
const notFound = (op: RexResult["op"]): RexResult => ({ ok: false, op, kind: "not-found", outcome: "none", reason: "session not found", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } });
const view = (sessionId: string, blockIds: string[]) => ({ session_id: sessionId, label: "chapa", revision: 1, windows: [{ window_id: WINDOW, label: "[chapa]", layers: [{ layer_id: "l", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: blockIds.map((id) => ({ block_id: id, host_id: "host-1" })) }] }] });

/** The server's sessions and their blocks; `listed(n)` filters the n-th `ls` answer (1-based). */
function server(sessions: Record<string, string[]>, listed: (n: number, ids: string[]) => string[] = (_n, ids) => ids): void {
  let n = 0;
  rex.answers.ls = () => ok("ls", { sessions: listed(++n, Object.keys(sessions)).map((id) => ({ session_id: id, label: "chapa" })) });
  rex.answers["session-view"] = (_argv, input) => {
    const id = JSON.parse(input ?? "{}").session_id as string;
    return id in sessions ? ok("session-view", view(id, sessions[id]!)) : notFound("session-view");
  };
}

let logs: string[];
beforeEach(() => {
  rmSync(TEST_STATUS_DIR, { recursive: true, force: true });
  mkdirSync(TEST_STATUS_DIR, { recursive: true });
  rex.calls.length = 0;
  for (const key of Object.keys(rex.answers)) delete rex.answers[key];
  resetRexBinaryMemo();
  logs = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { logs.push(String(chunk)); return true; });
});
afterEach(() => { vi.restoreAllMocks(); });
const stdout = () => logs.join("");
const paths = (launchId: string) => launchArtifactPaths("chapa", launchId);
const where = (launchId: string, startedAt = "2026-10-29T08:00:00.000Z") => `launch ${launchId} of [chapa] (started ${startedAt}, server ${SERVER})`;

describe("summon clean --orphans review (BE-M1)", () => {
  it("lists an undelivered restart of the recorded session and leaves its evidence", () => {
    writeStatus(record());
    writePane(GEN, SESSION);
    writeLaunchManifest({ ...manifest(GEN2), restarts: SESSION });
    server({ [SESSION]: [BLOCK] });
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toContain(`${where(GEN2)}: never confirmed its session; left in place as evidence.`);
    expect(stdout()).toContain("rm -f "); // No live restart to protect.
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
  });

  it.each(["pending setup", "during listing", "before markers"])("withholds removal advice while a restart can still start (%s, ORIGIN-1)", stage => {
    writeStatus(record());
    writePane(GEN, SESSION);
    const started = stage === "before markers" ? new Date().toISOString() : undefined;
    writeLaunchManifest({ ...manifest(GEN2, started), restarts: SESSION });
    const restart = paths(GEN2);
    if (stage === "pending setup") writeFileSync(restart.paneSetup("editor"), "echo starting");
    server({ [SESSION]: [BLOCK] }, (_n, ids) => {
      if (stage === "during listing") {
        writeFileSync(restart.pid, String(process.pid));
        writeFileSync(restart.active, GEN2);
      }
      return ids;
    });
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    if (stage === "during listing") expect(readFileSync(restart.active, "utf8")).toBe(GEN2);
    expect(stdout()).not.toMatch(/rm -f|\bkill\b/);
    expect(stdout()).toContain("Keep these files");
    expect(existsSync(restart.manifest)).toBe(true);
  });

  // Review of 82dc2e6 (this path had the race before): another command removed the launch after the review listed its
  // manifest. A removal takes the manifest before the root pane's file, so the review found no root file.
  it("says that another command removed a launch during the review, never that it did not confirm its session", () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK] });
    atLockRead.run = () => { expect(removeLaunchFileSet(launchArtifactFiles("chapa", GEN2, ["editor"]))).toEqual({ failures: [] }); };
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(atLockRead.run).toBeUndefined();
    expect(stdout()).toBe(`${where(GEN2)}: another command removed it during the review; nothing left to do.\n`);
  });

  it("never removes a launch whose session appeared after the shared listing was taken", () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    writeLaunchManifest(manifest(GEN3, "2026-10-29T08:30:00.000Z"));
    writePane(GEN3, SESSION3);
    // The first listing (shared by every manifest of the review) predates SESSION3: another launch created it after.
    server({ [SESSION]: [BLOCK], [SESSION2]: [BLOCK], [SESSION3]: ["block:0000aaaa-0000-0000-0000-000000000031"] }, (n, ids) => (n === 1 ? ids.filter((id) => id !== SESSION3) : ids));
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).not.toContain(`${where(GEN3, "2026-10-29T08:30:00.000Z")}: its Rex session is gone`);
    expect(stdout()).toContain(`Rex session ${SESSION3} still has 1 block`);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    expect(existsSync(paths(GEN3).pane("editor").file)).toBe(true);
    expect(rex.calls.filter((c) => c.op === "ls")).toHaveLength(2);
  });

  it("still removes a genuinely gone session in the same review", () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK] });
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toContain(`${where(GEN2)}: its Rex session is gone; files removed.`);
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
  });

  // R2 K5: a lock path that cannot be read still keeps every file (the cautious rule), and says why.
  it("names an unreadable launch lock instead of a launch in progress, and removes nothing", () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    writeLaunchManifest(manifest(GEN3, "2026-10-29T08:30:00.000Z"));
    server({ [SESSION]: [BLOCK] });
    const lock = `${launchLockFile("chapa")}.lock`;
    writeFileSync(lock, "not a lock directory");
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toContain(`${where(GEN2)}: launch lock unreadable: ${lock}; left in place.`);
    expect(stdout()).toContain(`${where(GEN3, "2026-10-29T08:30:00.000Z")}: launch lock unreadable: ${lock}; left in place.`);
    expect(stdout()).not.toContain("in progress");
    expect(stdout()).not.toContain("rm -f");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    rmSync(lock);
  });

  // V6b: a record that turned unreadable after clean read it (so no current launch id): each earlier launch is named,
  // a gone one's files stay (the unreadable record supersedes the removal), and a live session is never touched.
  it("over an unreadable record names each earlier launch and removes nothing", () => {
    const recordFile = join(TEST_STATUS_DIR, "chapa.json");
    writeFileSync(recordFile, "{");
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    writeLaunchManifest(manifest(GEN3, "2026-10-29T08:30:00.000Z"));
    writePane(GEN3, SESSION3);
    server({ [SESSION3]: [BLOCK] });
    expect(RexWorkspace.reviewLaunches!("chapa", null, own)).toBe(2);
    expect(stdout()).toContain(`${where(GEN2)}: its Rex session is gone; the current record is not this launch's, files left in place.`);
    expect(stdout()).toContain(`${where(GEN3, "2026-10-29T08:30:00.000Z")}: Rex session ${SESSION3} still has 1 block; close it yourself with:`);
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(existsSync(paths(GEN2).pane("editor").file)).toBe(true);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    expect(readFileSync(recordFile, "utf8")).toBe("{");
    expect(rex.calls.map((c) => c.op)).not.toContain("kill");
  });

  it("leaves a gone session's files while the project's launch lock is live, and removes them once it is released", () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK] });
    withFileLock(launchLockFile("chapa"), "launch", () => RexWorkspace.reviewLaunches!("chapa", GEN, own));
    expect(stdout()).toContain(`${where(GEN2)}: a launch of [chapa] is in progress; left in place.`);
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toContain(`${where(GEN2)}: its Rex session is gone; files removed.`);
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
  });

  it("leaves a restart of the recorded session while the project's launch lock is live, and removes it once it is released", () => {
    writeStatus(record());
    writePane(GEN, SESSION);
    // The restart's root pane has written its receipt; the launch has yet to publish its record.
    writeLaunchManifest({ ...manifest(GEN2), restarts: SESSION });
    writePane(GEN2, SESSION);
    writeFileSync(paths(GEN2).active, GEN2);
    const files = [paths(GEN2).manifest, paths(GEN2).active, paths(GEN2).pane("editor").file];
    server({ [SESSION]: [BLOCK] });
    withFileLock(launchLockFile("chapa"), "launch", () => RexWorkspace.reviewLaunches!("chapa", GEN, own));
    expect(stdout()).toBe(`${where(GEN2)}: a launch of [chapa] is in progress; left in place.\n`);
    expect(files.map((file) => existsSync(file))).toEqual([true, true, true]);
    // The record runs: GEN2 is a leftover.
    writeFileSync(paths(GEN).pid, String(process.pid));
    writeFileSync(paths(GEN).active, GEN);
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toContain(`${where(GEN2)}: Summon restarted its Rex session ${SESSION} (now launch ${GEN}); files removed.`);
    expect(files.map((file) => existsSync(file))).toEqual([false, false, false]);
  });

  it("never offers to close, or closes, another session while the project's launch lock is live", () => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2); // a fresh launch in another session
    writeLaunchManifest(manifest(GEN3, "2026-10-29T08:30:00.000Z"));
    writePane(GEN3, SESSION3); // a session with no block left
    server({ [SESSION]: [BLOCK], [SESSION2]: [BLOCK], [SESSION3]: [] });
    withFileLock(launchLockFile("chapa"), "launch", () => RexWorkspace.reviewLaunches!("chapa", GEN, own));
    expect(stdout()).toBe(`${where(GEN2)}: a launch of [chapa] is in progress; left in place.\n${where(GEN3, "2026-10-29T08:30:00.000Z")}: a launch of [chapa] is in progress; left in place.\n`);
    expect(rex.calls).toEqual([]);
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
    rex.answers.kill = () => ok("kill", {});
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(rex.calls.filter((c) => c.op === "kill").map((c) => c.argv)).toEqual([["kill", SESSION3]]);
    expect(existsSync(paths(GEN3).manifest)).toBe(false);
    expect(stdout()).toContain(`Rex session ${SESSION2} still has 1 block; close it yourself with:`);
  });

  it("reviews nothing when another launch published its record after the caller read it", () => {
    writeStatus({ ...record(), launchId: GEN2, rex: { ...record().rex, sessionId: SESSION2 } });
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    server({ [SESSION]: [BLOCK], [SESSION2]: [BLOCK] });
    expect(RexWorkspace.reviewLaunches!("chapa", GEN, own)).toBe(1);
    expect(stdout()).toBe("The record of [chapa] changed during the review; no launch reviewed. Run summon clean chapa --orphans again.\n");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(rex.calls).toEqual([]);
  });

  it.each(["active", "restored", "unknown"])("reports a stamped %s workspace accurately when Ghostty replaces its record", state => {
    const current = record();
    current.rex.originInstanceId = state === "unknown" ? null : GEN;
    writeLaunchManifest(manifest(GEN));
    server({ [SESSION]: [BLOCK] });
    rex.answers.whoami = () => ok("whoami", { host_id: "host-1", instance_id: state === "restored" ? GEN2 : GEN });
    const notice = RexWorkspace.stillRunningNotice!("chapa", current);
    if (state === "unknown") expect(notice).toBeUndefined();
    else expect(notice).toContain(state === "active" ? "is still running" : "is still open (restored by Rex after a server restart)");
  });

  it.each(["inconclusive", "changed instance", "wrong endpoint", "wrong session", "empty wrong session", "root missing", "original instance"])("keeps a pending restart without positive evidence of replacement (%s)", mode => {
    const current = record();
    current.rex.originInstanceId = mode === "inconclusive" ? null : GEN;
    writeStatus(current);
    writeLaunchManifest(manifest(GEN));
    writeLaunchManifest({ ...manifest(GEN2), restarts: SESSION, server: mode === "wrong endpoint" ? "unix:///other" : SERVER });
    writePane(GEN2, SESSION);
    server({ [SESSION]: [BLOCK] });
    rex.answers.whoami = () => ok("whoami", { host_id: "host-1", instance_id: mode === "changed instance" ? GEN2 : GEN });
    if (mode === "root missing") server({ [SESSION]: [] });
    if (mode.endsWith("wrong session")) rex.answers["session-view"] = () => ok("session-view", view(SESSION3, mode.startsWith("empty") ? [] : [BLOCK]));
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toContain("left in place");
    if (mode === "inconclusive") expect(stdout()).toContain("summon chapa --new-window");
    expect(existsSync(paths(GEN2).manifest)).toBe(true);
    expect(existsSync(paths(GEN2).pane("editor").file)).toBe(true);
  });

  it.each([true, false])("a restart of the recorded session that nothing adopted yet stays; it is a leftover once the record is running (restored: %s)", (restored) => {
    writeStatus(record());
    writeLaunchManifest(manifest(GEN));
    writePane(GEN, SESSION);
    if (!restored) {
      writeFileSync(paths(GEN).pid, String(process.pid));
      writeFileSync(paths(GEN).active, GEN);
    }
    writeLaunchManifest({ ...manifest(GEN2), restarts: SESSION });
    writePane(GEN2, SESSION);
    writeFileSync(paths(GEN2).active, GEN2);
    server({ [SESSION]: [BLOCK] });
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toBe(restored
      ? `${where(GEN2)}: restarted Rex session ${SESSION} but is not adopted yet; left in place. Run summon status to adopt it or see why not.\n`
      : `${where(GEN2)}: Summon restarted its Rex session ${SESSION} (now launch ${GEN}); files removed.\n`);
    expect([paths(GEN2).manifest, paths(GEN2).active, paths(GEN2).pane("editor").file].map((file) => existsSync(file))).toEqual([restored, restored, restored]);
  });

  it.each(["publishes", "starts"])("never takes a launch that %s while the launch lock is read for an earlier one", (event) => {
    const second = "2026-10-29T08:30:00.000Z";
    const start = (id: string, session: string): void => { writeLaunchManifest(manifest(id, second)); writePane(id, session); };
    writeStatus(record());
    writeLaunchManifest(manifest(GEN2));
    writePane(GEN2, SESSION2);
    if (event === "publishes") start(GEN3, SESSION3);
    server({ [SESSION]: [BLOCK], [SESSION3]: [BLOCK] }); // SESSION2 is gone
    atLockRead.run = event === "starts" ? () => start(GEN3, SESSION3)
      : () => writeStatus({ ...record(), launchId: GEN3, rex: { ...record().rex, sessionId: SESSION3 } });
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(atLockRead.run).toBeUndefined();
    expect(stdout()).toBe(event === "starts" ? `${where(GEN2)}: its Rex session is gone; files removed.\n`
      : "The record of [chapa] changed during the review; no launch reviewed. Run summon clean chapa --orphans again.\n");
    expect(existsSync(paths(GEN3).manifest)).toBe(true);
  });

  it("removes a leftover restart when the recorded session is empty, although the record's markers are gone", () => {
    writeStatus(record());
    writePane(GEN, SESSION);
    writeLaunchManifest({ ...manifest(GEN2), restarts: SESSION });
    writePane(GEN2, SESSION);
    server({ [SESSION]: [] });
    RexWorkspace.reviewLaunches!("chapa", GEN, own);
    expect(stdout()).toBe(`${where(GEN2)}: Summon restarted its Rex session ${SESSION} (now launch ${GEN}); files removed.\n`);
    expect(existsSync(paths(GEN2).manifest)).toBe(false);
  });
});
