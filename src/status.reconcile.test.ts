import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import type { RexWorkspaceStatus } from "./status-record.js";

/**
 * The stopped reader composed with the real snapshot writer over a real temporary git repository,
 * through a fake `rex` executable at the process boundary (validation T01 and V04). Nothing of
 * Summon is faked here but the config paths: the record layer, the lock, reconciliation, the pane
 * file refresh and the snapshot module all run as shipped.
 */
const tmpHome = mkdtempSync(join(tmpdir(), "summon-reconcile-"));
const CONFIG_DIR = join(tmpHome, "config");
const STATUS_DIR = join(CONFIG_DIR, "status");
const SNAPSHOTS_DIR = join(CONFIG_DIR, "snapshots");
vi.mock("./paths.js", async (original) => ({ ...(await original<typeof import("./paths.js")>()), CONFIG_DIR, STATUS_DIR, SNAPSHOTS_DIR }));

const { readStatus, readAllStatuses, readProjectStatus, resetRexBinaryMemo } = await import("./status.js");
const { readStatusRecord, statusTestHooks, writeStatus } = await import("./status-record.js");
const { readSnapshot, saveSnapshot } = await import("./snapshot.js");
const { NO_LIVE_PANES, SESSION_GONE } = await import("./backends/rex/status.js");
const { writeLaunchManifest, launchArtifactPaths } = await import("./launch-identity.js");
const { gitSafeEnv } = await import("./utils.js");

const PROJECT = "repo";
const GEN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SERVER = "unix:///tmp/summon-reconcile-fake.sock";
const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
const WINDOW = "window:0000aaaa-0000-0000-0000-000000000002";
const EDITOR = "block:0000aaaa-0000-0000-0000-000000000010";
const SHELL = "block:0000aaaa-0000-0000-0000-000000000011";
const STARTED = "2026-10-29T09:00:00.000Z";

const binDir = join(tmpHome, "bin");
const fixture = join(tmpHome, "server.json");
const repoDir = join(tmpHome, PROJECT);
const paths = launchArtifactPaths(PROJECT, GEN);
const snapshotFile = join(SNAPSHOTS_DIR, `${PROJECT}.json`);
/** Every call the fake `rex` receives, one line each (reset before each test). */
const callLog = join(tmpHome, "rex-calls.log");
const rexCalls = (): string[] => (existsSync(callLog) ? readFileSync(callLog, "utf-8").split("\n").filter(Boolean) : []);
/** A shell script that runs before each `git` of Summon, with its arguments (removed before each test). */
const gitHook = join(tmpHome, "git-hook");
const savedEnv = { PATH: process.env["PATH"], REX_BIN_DIR: process.env["REX_BIN_DIR"] };

/** What the fake server answers: the listed sessions and the one view it serves. */
function server(sessions: string[], blockIds: string[]): void {
  const view = { session_id: SESSION, label: PROJECT, revision: 1, windows: [{ window_id: WINDOW, label: `[${PROJECT}]`, layers: [{ blocks: blockIds.map((block_id) => ({ block_id, host_id: "host-1" })) }] }] };
  writeFileSync(fixture, JSON.stringify({ sessions: sessions.map((session_id) => ({ session_id, label: PROJECT })), view }));
}

function seed(panes: string[], known: Array<[string, string]>, options: { shellFile?: boolean } = {}): void {
  writeStatus({ project: PROJECT, directory: repoDir, pid: process.pid, startedAt: STARTED, layout: "pair", panes, source: "summon", version: 1, launchId: GEN, backend: "rex", rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: EDITOR, blocks: known.map(([name, blockId]) => ({ name, blockId, label: name })) } });
  writeLaunchManifest({ version: 1, launchId: GEN, project: PROJECT, directory: repoDir, layout: "pair", panes, paneOrder: panes, blockLabels: Object.fromEntries(panes.map((name) => [name, name])), backend: "rex", server: SERVER, startedAt: STARTED });
  writeFileSync(paths.pid, `${process.pid}\n`);
  writeFileSync(paths.active, `${GEN}\n`);
  writeFileSync(paths.pane("editor").file, `${SESSION}\n${EDITOR}\n`);
  if (panes.includes("shell") && options.shellFile !== false) writeFileSync(paths.pane("shell").file, `${SESSION}\n${SHELL}\n`);
}

const files = () => ({ pid: existsSync(paths.pid), active: existsSync(paths.active), manifest: existsSync(paths.manifest), pane: existsSync(paths.pane("editor").file) });

beforeAll(() => {
  // A real executable at the Rex process boundary, found before any installed rex.
  mkdirSync(binDir, { recursive: true });
  writeFakeRex(join(binDir, "rex"), [
    "const fs = require('node:fs');",
    `const d = JSON.parse(fs.readFileSync(${JSON.stringify(fixture)}, 'utf8'));`,
    "const a = process.argv.slice(2);",
    "const targets = a.includes('do') ? JSON.parse(fs.readFileSync(0, 'utf8')).rows : null;",
    "const call = targets ? 'do ' + targets.map(t => t.sid).sort().join(' ') : a.join(' ');",
    `fs.appendFileSync(${JSON.stringify(callLog)}, call + '\\n');`,
    "if (targets) {",
    "  const rows = targets.map(({sid, bid}) => d.views[sid]",
    "    ? {sid, bid, view: d.views[sid], emptyProgram: true} : {sid, bid, absent: true});",
    "  console.log(JSON.stringify({version: 1, rows, results: []}));",
    "} else if (a.includes('ls')) console.log(JSON.stringify({ sessions: d.sessions }));",
    "else if (a.includes('session.view')) console.log(JSON.stringify(d.view));",
    // The background-pane pass (plan Phase 2): the capability check, the float and the minimize.
    // Only a test that opts in (`layers: true` in the fixture) gets these answers; any other test still fails on an unexpected call.
    "else if (d.layers && a.includes('describe')) console.log('Minimize a floating layer');",
    "else if (d.layers && a.includes('session.float_block')) console.log(JSON.stringify({ layer_id: 'layer:0000aaaa-0000-0000-0000-0000000000b1', revision: 2 }));",
    "else if (d.layers && a.includes('session.set_layer_state')) console.log(JSON.stringify({ revision: 3 }));",
    "else { console.error('unexpected fake rex operation', a); process.exit(2); }",
  ].join("\n") + "\n");
  const git = execFileSync("/usr/bin/which", ["git"], { encoding: "utf-8" }).trim();
  writeFileSync(join(binDir, "git"), `#!/bin/sh\n[ -f '${gitHook}' ] && . '${gitHook}'\nexec '${git}' "$@"\n`, { mode: 0o755 });
  process.env["PATH"] = `${binDir}:${savedEnv.PATH ?? ""}`;
  process.env["REX_BIN_DIR"] = binDir;

  // A real repository with one commit.
  const env = gitSafeEnv();
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repoDir, env });
  execFileSync("git", ["config", "user.email", "summon@example.test"], { cwd: repoDir, env });
  execFileSync("git", ["config", "user.name", "Summon Test"], { cwd: repoDir, env });
  writeFileSync(join(repoDir, "tracked.txt"), "clean\n");
  execFileSync("git", ["add", "tracked.txt"], { cwd: repoDir, env });
  execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir, env });
});

afterAll(() => {
  if (savedEnv.PATH === undefined) delete process.env["PATH"]; else process.env["PATH"] = savedEnv.PATH;
  if (savedEnv.REX_BIN_DIR === undefined) delete process.env["REX_BIN_DIR"]; else process.env["REX_BIN_DIR"] = savedEnv.REX_BIN_DIR;
  rmSync(tmpHome, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(callLog, { force: true });
  rmSync(gitHook, { force: true });
  rmSync(STATUS_DIR, { recursive: true, force: true });
  rmSync(SNAPSHOTS_DIR, { recursive: true, force: true });
  mkdirSync(paths.dir, { recursive: true });
  resetRexBinaryMemo();
});

describe("stopped reader with the real snapshot writer and a real repository", () => {
  it("reconciles a workspace that ended outside Summon: snapshot of the repository, endedAt, files removed", { timeout: 15_000 }, () => {
    seed(["editor"], [["editor", EDITOR]]);
    server([], []);
    const row = readStatus(PROJECT, { reconcile: true })!;
    expect(row).toMatchObject({ state: "stopped", reason: SESSION_GONE, launchId: GEN });
    expect(row.notices).toHaveLength(1);
    expect(row.notices![0]).toMatch(/^workspace ended outside Summon; snapshot saved \d{4}-\d{2}-\d{2}T/);
    const snapshot = JSON.parse(readFileSync(snapshotFile, "utf-8")) as { project: string; layout: string; directory: string; git: { branch: string; dirty: string[]; recentCommits: string[] } };
    expect(snapshot).toMatchObject({ project: PROJECT, layout: "pair", directory: repoDir });
    expect(snapshot.git.branch.length).toBeGreaterThan(0);
    expect(snapshot.git.dirty).toEqual([]);
    expect(snapshot.git.recentCommits[0]).toMatch(/initial$/);
    expect(readStatusRecord(PROJECT)!.endedAt).toBeDefined();
    expect(files()).toEqual({ pid: false, active: false, manifest: false, pane: false });
  });

  it.each(["single", "batch"])("ends after missed Git capture and preserves the old bytes on the %s reader", { timeout: 15000 }, (mode) => {
    seed(["editor"], [["editor", EDITOR]]);
    if (mode === "batch") seedControls();
    else server([], []);
    saveSnapshot(PROJECT, repoDir, "prior");
    const old = readFileSync(snapshotFile);
    const read = mode === "batch" ? () => readBatch(SESSION, 2) : () => readStatus(PROJECT, { reconcile: true })!;
    chmodSync(repoDir, 0);
    try {
      const row = read();
      expect(row.notices?.join(" ")).toContain("summon snapshot save repo --dir");
      expect(row.notices?.join(" ")).not.toContain("will retry");
      expect(readStatusRecord(PROJECT)?.endedAt).toBeDefined();
      expect(files()).toEqual({ pid: false, active: false, manifest: false, pane: false });
    } finally {
      chmodSync(repoDir, 0o700);
    }
    readStatus(PROJECT, { reconcile: true });
    expect(readFileSync(snapshotFile)).toEqual(old);
  });

  it.each([["odd name", "/absent"], ["normal", "/absent\nexample"]])("omits unrepresentable recovery commands for %s", (project, directory) => {
    const record = { ...singlePane(project), directory };
    writeStatus(record);
    server([], []);
    const row = readAllStatuses().find(s => s.project === project);
    expect(row?.endedAt).toBeDefined();
    expect(row?.notices?.join(" ")).toContain("Snapshot not saved");
    expect(row?.notices?.join(" ")).not.toContain("summon snapshot save");
  });

  it.each(["saved", "missed", "trap failed"])("keeps an explicit recovery when the same generation ends during trap collection (%s)", async mode => {
    const { handleSnapshotCommand } = await import("./commands/runtime.js");
    const { endRexLaunch } = await import("./backends/rex/reconcile.js");
    seed(["editor"], [["editor", EDITOR]]);
    const record = readStatusRecord(PROJECT)!;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const tracked = join(repoDir, "tracked.txt");
    let after: Map<string, string> | undefined;
    statusTestHooks.beforeLock = () => {
      delete statusTestHooks.beforeLock;
      if (mode === "missed") chmodSync(repoDir, 0);
      const notice = endRexLaunch(PROJECT, record, { confirmedGone: true });
      chmodSync(repoDir, 0o700);
      expect(notice).toContain(mode === "missed" ? "summon snapshot save" : "snapshot saved");
      writeFileSync(tracked, "recovery\n");
      expect(saveSnapshot(PROJECT, repoDir, "recovery")?.git.dirty).toEqual(["tracked.txt"]);
      after = configTree();
    };
    try {
      const args = ["save", PROJECT];
      const values = { launch: GEN, dir: mode === "trap failed" ? join(repoDir, "missing") : repoDir };
      await handleSnapshotCommand({ subcommand: "snapshot", args, values, overrides: {}, parsed: { args, positionals: [], values } });
      expect(after).toBeDefined();
      expect(readStatusRecord(PROJECT)?.endedAt).toBeDefined();
      expect(configTree()).toEqual(after);
      expect(log).not.toHaveBeenCalled();
      expect(stderr).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      stderr.mockRestore();
      delete statusTestHooks.beforeLock;
      chmodSync(repoDir, 0o700);
      writeFileSync(tracked, "clean\n");
    }
  });

  it.each(["single", "batch"])("preserves the launch after a snapshot write failure and retries on the next %s read", { timeout: 15_000 }, (mode) => {
    seed(["editor"], [["editor", EDITOR]]);
    const read = mode === "batch" ? () => readBatch(SESSION, 2) : () => readStatus(PROJECT, { reconcile: true })!;
    if (mode === "batch") seedControls();
    else server([], []);
    const before = configTree(STATUS_DIR);
    mkdirSync(SNAPSHOTS_DIR, { recursive: true });
    chmodSync(SNAPSHOTS_DIR, 0o500);
    let first;
    try {
      first = read();
    } finally {
      chmodSync(SNAPSHOTS_DIR, 0o700);
    }
    expect(first.state).toBe("stopped");
    expect(first.notices).toHaveLength(1);
    expect(first.notices![0]).toMatch(/^workspace ended outside Summon; snapshot failed: .*; will retry on the next read$/);
    expect(existsSync(snapshotFile)).toBe(false);
    expect(configTree(STATUS_DIR)).toEqual(before);
    expect(readStatusRecord(PROJECT)!.endedAt).toBeUndefined();
    expect(files()).toEqual({ pid: true, active: true, manifest: true, pane: true });

    const second = read();
    expect(second.notices![0]).toMatch(/^workspace ended outside Summon; snapshot saved /);
    expect(existsSync(snapshotFile)).toBe(true);
    expect(readStatusRecord(PROJECT)!.endedAt).toBeDefined();
    expect(files()).toEqual({ pid: false, active: false, manifest: false, pane: false });
  });

  it("recovers a delayed pane file on the next read whatever the state", { timeout: 15_000 }, () => {
    // Root closed, shell alive: partial with the recovered pane; then root back: active.
    seed(["editor", "shell"], [["editor", EDITOR]]);
    server([SESSION], [SHELL]);
    const partial = readStatus(PROJECT, { reconcile: true })!;
    expect(partial).toMatchObject({ state: "partial", reason: "root pane closed", liveBlocks: ["shell"] });
    expect(partial.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
    expect(partial.notices).toBeUndefined();
    expect(readStatusRecord(PROJECT)!.endedAt).toBeUndefined();
    expect(existsSync(paths.pane("shell").file)).toBe(true);

    server([SESSION], [EDITOR, SHELL]);
    const active = readStatus(PROJECT, { reconcile: true })!;
    expect(active).toMatchObject({ state: "active", liveBlocks: ["editor", "shell"] });
    expect(active.reason).toBeUndefined();
  });

  it("a read before the pane file arrives does not end the launch; the file arriving later still recovers it", { timeout: 15_000 }, () => {
    seed(["editor", "shell"], [["editor", EDITOR]], { shellFile: false });
    server([SESSION], [SHELL]); // the root closed; a block remains that no recorded pane names yet
    const before = readStatus(PROJECT, { reconcile: true })!;
    expect(before).toMatchObject({ state: "stopped", reason: `${NO_LIVE_PANES}; 1 pane unverified`, liveBlocks: [] });
    expect(readStatusRecord(PROJECT)!.endedAt).toBeUndefined();
    expect(existsSync(snapshotFile)).toBe(false);
    expect(files()).toEqual({ pid: true, active: true, manifest: true, pane: true });

    writeFileSync(paths.pane("shell").file, `${SESSION}\n${SHELL}\n`);
    const after = readStatus(PROJECT, { reconcile: true })!;
    expect(after).toMatchObject({ state: "partial", reason: "root pane closed", liveBlocks: ["shell"] });
    expect(after.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
    expect(readStatusRecord(PROJECT)!.endedAt).toBeUndefined();
  });
});

/** Every file under the config directory with its bytes (directories as entries), to compare before and after a read. */
function configTree(dir = CONFIG_DIR, prefix = ""): Map<string, string> {
  const tree = new Map<string, string>();
  if (!existsSync(dir)) return tree;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) {
      tree.set(`${path}/`, "");
      for (const [child, bytes] of configTree(join(dir, entry.name), `${path}/`)) tree.set(child, bytes);
    } else {
      tree.set(path, readFileSync(join(dir, entry.name), "utf-8"));
    }
  }
  return tree;
}

function singlePane(project: string): RexWorkspaceStatus & { launchId: string } {
  const rootBlockId = "block:" + randomUUID();
  return {
    project, directory: repoDir, pid: process.pid, startedAt: STARTED, layout: "minimal", panes: ["editor"],
    source: "summon", version: 1, launchId: randomUUID(), backend: "rex",
    rex: { server: SERVER, hostId: "host-1", sessionId: "session:" + randomUUID(), windowId: "window:" + randomUUID(),
      rootBlockId, blocks: [{ name: "editor", blockId: rootBlockId, label: "editor" }] },
  };
}

const controls = [singlePane("control-a"), singlePane("control-b")];

function batchServer(...alsoLive: RexWorkspaceStatus[]): void {
  const live = [...controls, ...alsoLive];
  const sessions = live.map(({ project, rex }) => ({ session_id: rex.sessionId, label: project }));
  const views = Object.fromEntries(live.map(({ rex }) => [rex.sessionId, {
    session_id: rex.sessionId, revision: 1,
    windows: [{ window_id: rex.windowId, layers: [{ blocks: [{ block_id: rex.rootBlockId, host_id: rex.hostId }] }] }],
  }]));
  writeFileSync(fixture, JSON.stringify({ sessions, views }));
}

function seedControls(): void {
  controls.forEach(writeStatus);
  batchServer();
}

/** Require the subject in the batch even when its answer must be discarded for a fresh listing. */
function readBatch(session: string, listings: number) {
  writeFileSync(callLog, "");
  const rows = readAllStatuses({ batch: true, programStatus: true });
  const sessions = [session, ...controls.map(c => c.rex.sessionId)].sort();
  expect(rexCalls()).toEqual(["do " + sessions.join(" "), ...Array.from({ length: listings }, () => expect.stringMatching(/ ls --json$/))]);
  for (const control of controls) expect(rows.find(r => r.project === control.project)?.state).toBe("active");
  return rows.find(r => r.project === PROJECT)!;
}

describe("reconciliation after a batched Rex read", () => {
  beforeEach(seedControls);

  it("checks a new stop with an ordinary listing before writing and skips completed work", { timeout: 15_000 }, () => {
    seed(["editor"], [["editor", EDITOR]]);
    const before = configTree();
    const steps: unknown[] = [];
    statusTestHooks.beforeLock = () => { steps.push({ calls: rexCalls(), tree: configTree() }); };
    statusTestHooks.beforeWrite = () => { steps.push({ snapshot: readSnapshot(PROJECT), files: files() }); };
    let row;
    try {
      row = readBatch(SESSION, 2);
    } finally {
      delete statusTestHooks.beforeLock;
      delete statusTestHooks.beforeWrite;
    }
    const snapshot = readSnapshot(PROJECT)!;
    expect(steps).toEqual([
      { calls: rexCalls(), tree: before },
      { snapshot, files: { pid: true, active: true, manifest: true, pane: true } },
    ]);
    expect(row).toMatchObject({ state: "stopped", reason: SESSION_GONE, launchId: GEN, endedAt: expect.any(String) });
    expect(row.notices).toEqual([`workspace ended outside Summon; snapshot saved ${snapshot.timestamp}`]);
    expect(readStatusRecord(PROJECT)!.endedAt).toBe(row.endedAt);
    expect(files()).toEqual({ pid: false, active: false, manifest: false, pane: false });

    const ended = configTree();
    const again = readBatch(SESSION, 0);
    expect(again).toMatchObject({ state: "stopped", reason: SESSION_GONE, endedAt: row.endedAt });
    expect(again.notices).toBeUndefined();
    expect(configTree()).toEqual(ended);
  });

  it("keeps the snapshot on record failure and snapshots the changed repository again on retry", { timeout: 15_000 }, () => {
    seed(["editor"], [["editor", EDITOR]]);
    const before = configTree(STATUS_DIR);
    statusTestHooks.beforeWrite = () => { throw new Error("disk full"); };
    let first;
    try {
      first = readBatch(SESSION, 2);
    } finally {
      delete statusTestHooks.beforeWrite;
    }
    const saved = readSnapshot(PROJECT)!;
    expect(saved.git.dirty).toEqual([]);
    expect(first.notices).toEqual([`workspace ended outside Summon; snapshot saved ${saved.timestamp}; record failed: disk full; will retry on the next read`]);
    expect(first.endedAt).toBeUndefined();
    expect(configTree(STATUS_DIR)).toEqual(before);

    const tracked = join(repoDir, "tracked.txt");
    try {
      writeFileSync(tracked, "changed between reads\n");
      const retry = readBatch(SESSION, 2);
      const fresh = readSnapshot(PROJECT)!;
      expect(fresh.git.dirty).toHaveLength(1);
      expect(retry.notices).toEqual([`workspace ended outside Summon; snapshot saved ${fresh.timestamp}`]);
      expect(readStatusRecord(PROJECT)!.endedAt).toBeDefined();
      expect(files()).toEqual({ pid: false, active: false, manifest: false, pane: false });
    } finally {
      writeFileSync(tracked, "clean\n");
    }
  });

  it("returns unknown after two replacements during ordinary recovery, then reads the latest live launch", { timeout: 15_000 }, () => {
    const original = singlePane(PROJECT);
    const middle = singlePane(PROJECT);
    const latest = singlePane(PROJECT);
    writeStatus(original);
    const current = launchArtifactPaths(PROJECT, latest.launchId);
    let published: Map<string, string> | undefined;
    statusTestHooks.beforeLock = () => {
      delete statusTestHooks.beforeLock;
      writeStatus(middle);
      statusTestHooks.beforeLock = () => {
        delete statusTestHooks.beforeLock;
        writeFileSync(current.active, latest.launchId + "\n");
        writeFileSync(current.pid, process.pid + "\n");
        writeFileSync(current.pane("editor").file, `${latest.rex.sessionId}\n${latest.rex.rootBlockId}\n`);
        writeStatus(latest);
        batchServer(latest);
        published = configTree();
      };
    };
    let first;
    try {
      first = readBatch(original.rex.sessionId, 4);
    } finally {
      delete statusTestHooks.beforeLock;
    }
    expect(first).toMatchObject({ ...latest, state: "unknown", cause: "rex", reason: "the record changed while it was read; retry" });
    expect(first.notices).toBeUndefined();
    expect(readStatusRecord(PROJECT)).toEqual(latest);
    expect(existsSync(snapshotFile)).toBe(false);
    expect(configTree()).toEqual(published);

    const recovered = readBatch(latest.rex.sessionId, 0);
    expect(recovered).toMatchObject({ ...latest, state: "active", liveBlocks: ["editor"] });
    expect(recovered.notices).toBeUndefined();
    expect(configTree()).toEqual(published);
  });
});

/** `summon snapshot save` as the cleanup trap of the launch runs it; returns what it printed. */
async function trapSave(directory = repoDir): Promise<string> {
  const { handleSnapshotCommand } = await import("./commands/runtime.js");
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const args = ["save"];
    const values = { launch: GEN, dir: directory, project: PROJECT, layout: "pair" };
    await handleSnapshotCommand({ subcommand: "snapshot", args, values, overrides: {}, parsed: { args, positionals: [], values } });
    return log.mock.calls.flat().join("\n");
  } finally {
    log.mockRestore();
  }
}

const stored = () => JSON.parse(readFileSync(snapshotFile, "utf-8")) as { timestamp: string; git: { dirty: string[] } };

describe("a snapshot saved while a launch that ended is captured (charter snapshot-git F2)", () => {
  const later = join(tmpHome, "later.json");
  /** The stored file changes to `bytes` while Git reads the history for the capture. */
  function duringCapture(bytes: string): void {
    writeFileSync(later, bytes);
    writeFileSync(gitHook, `case " $* " in *" log "*) cp '${later}' '${snapshotFile}' ;; esac\n`);
  }
  const manual = (changes: object) => JSON.stringify({ project: PROJECT, directory: repoDir, timestamp: new Date().toISOString(), layout: "pair", git: { branch: "main", dirty: ["newer.txt"], recentCommits: [] }, version: 1, ...changes });

  beforeEach(() => {
    seed(["editor"], [["editor", EDITOR]]);
    server([], []);
    saveSnapshot(PROJECT, repoDir, "pair");
  });

  it.each([
    ["with a later time", {}],
    ["with the time of the snapshot it replaced", "same"],
    ["under a clock that was set back", { timestamp: "2020-01-01T00:00:00.000Z" }],
    ["by a newer Summon", { version: 2, git: "another shape" }],
  ])("stays: %s", async (_name, changes) => {
    const newer = manual(changes === "same" ? { timestamp: stored().timestamp } : changes as object);
    duringCapture(newer);
    expect(await trapSave()).toBe("");
    expect(readFileSync(snapshotFile, "utf-8")).toBe(newer);

    saveSnapshot(PROJECT, repoDir, "pair");
    duringCapture(newer);
    const row = readStatus(PROJECT)!;
    expect(readFileSync(snapshotFile, "utf-8")).toBe(newer);
    expect(row.notices).toEqual([`workspace ended outside Summon; kept the newer snapshot saved ${stored().timestamp}`]);
    expect(readStatusRecord(PROJECT)!.endedAt).toBeDefined();
  });

  it("is replaced when it cannot be read", async () => {
    duringCapture("{ damaged");
    expect(await trapSave()).toBe(`Snapshot saved for ${PROJECT}`);
    expect(stored().git.dirty).toEqual([]);
    const row = readStatus(PROJECT)!;
    expect(row.notices![0]).toMatch(/snapshot saved /);
    expect(stored().git.dirty).toEqual([]);
  });

  it("an earlier snapshot is replaced, also when its time lies in the future", async () => {
    writeFileSync(snapshotFile, manual({ timestamp: "2099-01-01T00:00:00.000Z" }));
    expect(await trapSave()).toBe(`Snapshot saved for ${PROJECT}`);
    expect(stored().git.dirty).toEqual([]);
    writeFileSync(snapshotFile, manual({ timestamp: "2099-01-01T00:00:00.000Z" }));
    expect(readStatus(PROJECT)!.notices![0]).toMatch(/snapshot saved /);
    expect(stored().git.dirty).toEqual([]);
  });
});

describe("the notice of an end whose state could not be read (charter snapshot-git F6, F11)", () => {
  const gone = join(tmpHome, "gone");
  const endNotice = (directory: string, project = PROJECT) => {
    writeStatus({ ...singlePane(project), directory, ...(project === PROJECT ? { launchId: GEN } : {}) });
    server([], []);
    const row = readAllStatuses().find((s) => s.project === project)!;
    expect(row.endedAt).toBeDefined();
    return row.notices!.join(" ");
  };

  it.each(["Git fails", "directory gone"])("says that the snapshot of the launch itself stays: %s", async (mode) => {
    cpSync(repoDir, gone, { recursive: true });
    seed(["editor"], [["editor", EDITOR]]);
    expect(await trapSave(gone)).toBe(`Snapshot saved for ${PROJECT}`);
    const bytes = readFileSync(snapshotFile, "utf-8");
    if (mode === "directory gone") rmSync(gone, { recursive: true });
    else writeFileSync(gitHook, "echo 'fatal: cannot read' >&2; exit 128\n");
    const notice = endNotice(gone);
    rmSync(gone, { recursive: true, force: true });
    expect(notice).toContain(`kept the snapshot that this launch saved ${stored().timestamp}`);
    expect(notice).not.toMatch(/not saved|summon snapshot save/);
    expect(readFileSync(snapshotFile, "utf-8")).toBe(bytes);
  });

  it("advises no command for a directory that is gone, and dates the last snapshot", () => {
    expect(endNotice(gone)).toBe(`workspace ended outside Summon; Snapshot not saved. ${gone} no longer exists.`);
    saveSnapshot(PROJECT, repoDir, "pair");
    expect(endNotice(gone)).toBe(`workspace ended outside Summon; Snapshot not saved. ${gone} no longer exists. The last snapshot is from ${stored().timestamp}.`);
  });

  it("dates the last snapshot next to the command that replaces it", () => {
    saveSnapshot(PROJECT, repoDir, "pair");
    writeFileSync(gitHook, "echo 'fatal: cannot read' >&2; exit 128\n");
    const notice = endNotice(repoDir);
    expect(notice).toContain(`The last snapshot is from ${stored().timestamp}.`);
    expect(notice).toContain(`run summon snapshot save repo --dir '${repoDir}'`);
  });

  it("gives the command for a long path, and names what keeps it from giving one", () => {
    const long = join(tmpHome, "l".repeat(200), "m".repeat(200));
    mkdirSync(long, { recursive: true });
    writeFileSync(gitHook, "echo 'fatal: cannot read' >&2; exit 128\n");
    expect(endNotice(long)).toContain(`run summon snapshot save repo --dir '${long}'`);
    const unprintable = join(tmpHome, "a\nb");
    mkdirSync(unprintable);
    const notice = endNotice(unprintable);
    expect(notice).toContain("run summon snapshot save repo in the project directory");
    expect(notice).not.toContain("valid project name");
    expect(endNotice(repoDir, "odd name")).toContain("with a valid project name");
  });
});

describe("one read spends one bounded Git time on ended workspaces (charter snapshot-git F12)", () => {
  it("leaves the workspaces it has no time for to the next read", { timeout: 40_000 }, () => {
    const names = ["a-fast", "b-slow", "c-slow", "d-fast"];
    for (const name of names) {
      const directory = join(tmpHome, name);
      cpSync(repoDir, directory, { recursive: true });
      writeStatus({ ...singlePane(name), directory });
    }
    server([], []);
    writeFileSync(gitHook, `case "$2" in *slow) exec sleep 30 ;; esac\n`);
    const read = () => {
      const changes: string[] = [];
      const start = performance.now();
      const rows = readAllStatuses({ onChange: (text) => changes.push(text) });
      const ended = names.map((name) => readStatusRecord(name)!.endedAt !== undefined);
      return { ms: performance.now() - start, ended, notices: names.map((name) => rows.find((r) => r.project === name)!.notices?.join(" ")), changes };
    };
    const waits = (name: string) => `workspace ended outside Summon; its snapshot waits for the next status read, because Git was slow in this one. Run summon inspect ${name} before you launch it again.`;

    const first = read();
    expect(first.ms).toBeLessThan(8000);
    expect(first.ended).toEqual([true, false, false, false]);
    expect(first.notices).toEqual([expect.stringContaining("snapshot saved"), ...names.slice(1).map(waits)]);
    expect(first.changes).toEqual([expect.stringContaining("a-fast: workspace ended outside Summon; snapshot saved"), ...names.slice(1).map((name) => `${name}: ${waits(name)}`)]);

    const second = read();
    expect(second.ms).toBeLessThan(8000);
    expect(second.ended).toEqual([true, true, false, false]);
    expect(second.notices).toEqual([undefined, expect.stringContaining("Snapshot not saved. Could not read the Git branch"), ...names.slice(2).map(waits)]);

    rmSync(gitHook);
    const third = read();
    expect(third.ended).toEqual([true, true, true, true]);
    expect(third.notices.slice(2)).toEqual([expect.stringContaining("snapshot saved"), expect.stringContaining("snapshot saved")]);
  });
});

/** A read that asks not to reconcile (reconciliation is the default). */
const READ_ONLY = { reconcile: false } as const;

describe("a non-reconciling read writes nothing (AR-M3)", () => {
  it("leaves an ended workspace, a delayed pane file and an unverified launch untouched, takes no lock; the next reconciling read still recovers", { timeout: 15_000 }, () => {
    // Every writing step has work here: the shell's pane file arrived late (refresh), the session is
    // gone (end of launch: snapshot, endedAt, file removal) and another project has a manifest without a record (adoption).
    seed(["editor", "shell"], [["editor", EDITOR]]);
    server([], []);
    writeLaunchManifest({ version: 1, launchId: GEN, project: "orphan", directory: repoDir, layout: "pair", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: STARTED });
    const before = configTree();
    statusTestHooks.beforeLock = () => { throw new Error("a non-reconciling read must not take the status lock"); };
    try {
      const row = readStatus(PROJECT, READ_ONLY)!;
      expect(row).toMatchObject({ state: "stopped", reason: SESSION_GONE, launchId: GEN });
      expect(row.endedAt).toBeUndefined();
      expect(row.notices).toBeUndefined();
      expect(row.rex!.blocks.map((b) => b.name)).toEqual(["editor"]);
      expect(readProjectStatus(PROJECT, READ_ONLY)).toMatchObject({ state: "stopped", reason: SESSION_GONE });
      expect(readProjectStatus("orphan", READ_ONLY)).toMatchObject({ state: "unknown", reason: "unverified launch" });
      const rows = readAllStatuses({ programStatus: true, ...READ_ONLY });
      expect(rows.map((r) => [r.project, r.state, r.notices])).toEqual([[PROJECT, "stopped", undefined], ["orphan", "unknown", undefined]]);
    } finally {
      delete statusTestHooks.beforeLock;
    }
    expect(configTree()).toEqual(before);
    expect(existsSync(snapshotFile)).toBe(false);

    // Next-read recovery: the first reconciling read (the default) refreshes the pane, saves the snapshot, marks the record and removes the files.
    const reconciled = readStatus(PROJECT)!;
    expect(reconciled.notices![0]).toMatch(/^workspace ended outside Summon; snapshot saved /);
    expect(reconciled.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
    expect(readStatusRecord(PROJECT)!.endedAt).toBeDefined();
    expect(existsSync(snapshotFile)).toBe(true);
    expect(files()).toEqual({ pid: false, active: false, manifest: false, pane: false });
  });
});

describe("late adoption of a launch with a background pane through a status read (plan Phase 2, D9)", () => {
  const ORPHAN = "bgorphan";
  const orphanPaths = launchArtifactPaths(ORPHAN, GEN);
  const TILED = "layer:0000aaaa-0000-0000-0000-0000000000a0";

  /** An earlier launch that lost its create answer: a manifest asking to minimize `server`, both pane files, the session tiled. */
  function lostLaunch(): void {
    mkdirSync(orphanPaths.dir, { recursive: true });
    writeLaunchManifest({ version: 1, launchId: GEN, project: ORPHAN, directory: repoDir, layout: "custom", panes: ["editor", "server"], paneOrder: ["editor", "server"], blockLabels: { editor: "editor", server: "server" }, backend: "rex", server: SERVER, startedAt: STARTED, minimize: ["server"] });
    // The bootstrap's launch markers (a running launch; D6 reads a launch without them as restored).
    writeFileSync(orphanPaths.pid, `${process.pid}\n`);
    writeFileSync(orphanPaths.active, `${GEN}\n`);
    writeFileSync(orphanPaths.pane("editor").file, `${SESSION}\n${EDITOR}\n`);
    writeFileSync(orphanPaths.pane("server").file, `${SESSION}\n${SHELL}\n`);
    const blocks = [EDITOR, SHELL].map((block_id) => ({ block_id, host_id: "host-1" }));
    const view = { session_id: SESSION, label: ORPHAN, revision: 1, windows: [{ window_id: WINDOW, label: `[${ORPHAN}]`, layers: [{ layer_id: TILED, kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks }] }] };
    writeFileSync(fixture, JSON.stringify({ sessions: [{ session_id: SESSION, label: ORPHAN }], view, layers: true }));
  }

  it("a record lock that cannot be taken ends neither the read nor the other rows, and is named", () => {
    lostLaunch();
    const lock = join(orphanPaths.dir, "..", `${ORPHAN}.json.lock`);
    writeFileSync(lock, "");
    const row = readProjectStatus(ORPHAN);
    expect(row).toMatchObject({ project: ORPHAN, state: "unknown", notices: [expect.stringContaining("is not a directory, so it cannot serve as a lock.")] });
    rmSync(lock);
    expect(readProjectStatus(ORPHAN)).toMatchObject({ state: "active" });
  });

  it("a read that writes nothing gives the state a reconciling read leaves when every launch would be removed", () => {
    lostLaunch();
    writeFileSync(fixture, JSON.stringify({ sessions: [{ session_id: "session:01a00000-0000-7000-8000-00000000ffff", label: "other" }] }));
    rmSync(orphanPaths.pane("editor").file);
    const before = configTree();
    expect(readProjectStatus(ORPHAN, READ_ONLY)).toMatchObject({ project: ORPHAN, state: "stopped" });
    expect(configTree()).toEqual(before);
    expect(readProjectStatus(ORPHAN)).toMatchObject({ state: "stopped", notices: [expect.stringContaining("it ended before it had a Rex session")] });
    expect(readProjectStatus(ORPHAN)).toBeNull();
  });

  it("a read lists only the launches it left, and tells a command that prints no notices what it removed", () => {
    lostLaunch();
    writeFileSync(fixture, JSON.stringify({ sessions: [{ session_id: "session:01a00000-0000-7000-8000-00000000ffff", label: "other" }] }));
    rmSync(orphanPaths.pane("editor").file);
    const FRESH = "9f9f9f9f-9f9f-4f9f-8f9f-9f9f9f9f9f9f";
    writeLaunchManifest({ version: 1, launchId: FRESH, project: ORPHAN, directory: repoDir, layout: "custom", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: new Date().toISOString() });
    const forecast: string[] = [];
    expect(readProjectStatus(ORPHAN, { ...READ_ONLY, onChange: (text) => forecast.push(text) })).toMatchObject({ launchId: FRESH, state: "unknown" });
    const changes: string[] = [];
    const rows = readAllStatuses({ onChange: (text) => changes.push(text) }).filter((row) => row.project === ORPHAN);
    expect(rows.map((row) => row.launchId)).toEqual([FRESH]);
    expect(changes).toEqual([`removed the files of earlier launch ${GEN} (it ended before it had a Rex session)`]);
    expect(forecast).toEqual(changes);
  });

  it("a reconciling read adopts the launch and minimizes its background pane; a non-reconciling read adopts it in memory only and sends nothing", { timeout: 15_000 }, () => {
    lostLaunch();
    const before = configTree();
    // R2 K1: the row a reconciling read gives after adopting (its session, its state), with nothing written or sent.
    const preview = readProjectStatus(ORPHAN, READ_ONLY);
    expect(preview).toMatchObject({ state: "active", launchId: GEN, backend: "rex", rex: { sessionId: SESSION, rootBlockId: EDITOR } });
    expect(preview?.notices ?? []).toEqual([]);
    expect(readStatusRecord(ORPHAN)).toBeNull();
    expect(configTree()).toEqual(before);
    expect(rexCalls().filter((call) => /describe|float_block|set_layer_state/.test(call))).toEqual([]);

    const row = readProjectStatus(ORPHAN)!;
    expect(row.notices).toContain(`adopted earlier launch ${GEN} of ${ORPHAN} (Rex session ${SESSION})`);
    expect(readStatusRecord(ORPHAN)).toMatchObject({ launchId: GEN, backend: "rex" });
    const sent = rexCalls().map((call) => call.replace(/^.*?(api (?:describe|call) \S+).*$/, "$1")).filter((call) => /describe|float_block|set_layer_state/.test(call));
    expect(sent).toEqual(["api describe session.set_layer_state", "api call session.float_block", "api call session.set_layer_state"]);
  });
});
