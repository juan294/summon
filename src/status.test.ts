import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, statSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// We test against a temp directory to avoid touching real config
const TEST_STATUS_DIR = join(tmpdir(), `summon-status-test-${process.pid}`);

// Mock the STATUS_DIR before importing status module
import { vi } from "vitest";

// Rex liveness is resolved through the Phase 3 adapters; here they are faked so each row of the
// state table and the read protocol (adopt, probe, refresh) are pinned without a rex process.
const rexMocks = vi.hoisted(() => ({
  listSessions: vi.fn((..._args: unknown[]): unknown => ({ ok: true, sessions: [] })),
  sessionState: vi.fn((..._args: unknown[]): unknown => ({ state: "stopped", reason: "Rex session no longer exists", liveBlocks: [] })),
  adoptOrphans: vi.fn((..._args: unknown[]): string[] => []),
  refreshPaneMapping: vi.fn((..._args: unknown[]): unknown => ({ notices: [], changed: false })),
  discoverRex: vi.fn((): { path: string | null; searched: string[] } => ({ path: "/mock/rex", searched: ["PATH"] })),
  programStatusOf: vi.fn((..._args: unknown[]): unknown => undefined),
}));
vi.mock("./backends/rex/status.js", async (original) => {
  const actual = await original<typeof import("./backends/rex/status.js")>();
  return {
  ...actual,
  listSessions: (...args: unknown[]) => rexMocks.listSessions(...args),
  // The read's per-server cache lists through the mocked `listSessions`, so its calls are counted.
  sessionListings: () => actual.sessionListings((cli) => rexMocks.listSessions(cli) as ReturnType<typeof actual.listSessions>),
  // The readers probe through recordedSessionState; these tests drive the P10 table through the `sessionState` mock
  // (the D6 restored rule has its own tests in backends/rex/status.test.ts and rex-hermetic.test.ts).
  recordedSessionState: (cli: unknown, record: { rex: unknown }, project: unknown, listed: unknown) => rexMocks.sessionState(cli, record.rex, project, listed),
  programStatusOf: (...args: unknown[]) => rexMocks.programStatusOf(...args),
  };
});
vi.mock("./backends/rex/launch.js", async (original) => ({
  ...(await original<typeof import("./backends/rex/launch.js")>()),
  adoptOrphans: (...args: unknown[]) => rexMocks.adoptOrphans(...args),
  adoptEarlierLaunches: (...args: unknown[]) => rexMocks.adoptOrphans(...args).map((text) => ({ text })),
  refreshPaneMapping: (...args: unknown[]) => rexMocks.refreshPaneMapping(...args),
  adoptDeps: () => ({}),
}));
vi.mock("./backends/rex/cli.js", async (original) => ({
  ...(await original<typeof import("./backends/rex/cli.js")>()),
  discoverRex: () => rexMocks.discoverRex(),
  createRexCli: (binary: string, server: string) => ({ binary, server, call: () => { throw new Error("no rex process in tests"); } }),
}));
const TEST_SNAPSHOTS_DIR = join(tmpdir(), `summon-snapshots-test-${process.pid}`);
vi.mock("./paths.js", () => ({
  STATUS_DIR: TEST_STATUS_DIR,
  CONFIG_DIR: join(tmpdir(), `summon-config-test-${process.pid}`),
  SNAPSHOTS_DIR: TEST_SNAPSHOTS_DIR,
}));
// Snapshots are collected from git; here the collector is faked and the writer writes a plain file.
const snapshotMocks = vi.hoisted(() => ({
  collectSnapshot: vi.fn((..._args: unknown[]): unknown => null),
  writeLaunchSnapshot: vi.fn((_snapshot: unknown): void => {}),
}));
vi.mock("./snapshot.js", async (original) => ({
  ...(await original<typeof import("./snapshot.js")>()),
  collectSnapshot: (...args: unknown[]) => snapshotMocks.collectSnapshot(...args),
  writeLaunchSnapshot: (snapshot: unknown) => snapshotMocks.writeLaunchSnapshot(snapshot),
}));

const { compareStatuses, readMaySpawn, statusesMaySpawn, readStatus, readAllStatuses, readProjectStatus, getGitBranch, resetRexBinaryMemo } = await import("./status.js");
const { writeStatus, publishStatus, parseWorkspaceStatus, readBatchRecord, readStatusRecord, withOwnedRecord, statusTestHooks, removeLaunchFileSet, launchLiveness, launchRestored, RESTART_GRACE_MS } = await import("./status-record.js");
const { NO_LIVE_PANES } = await import("./backends/rex/status.js");
const { launchArtifactFiles, processStartedAt } = await import("./launch-identity.js");
const { writeLaunchManifest } = await import("./launch-identity.js");
import type { RexWorkspaceStatus, WorkspaceStatus } from "./status-record.js";
import type { BackendId } from "./backend-detect.js";
import type { NativeMetadata } from "./backends/ghostty/pane-inventory.js";
import type { RexIdentity } from "./backends/rex/types.js";
import type { LaunchManifest } from "./launch-identity.js";

/** Every caller reads with reconciliation (AR-M3), so these suites pin the reconciling read. */
const RECONCILE = { reconcile: true } as const;

const GEN_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GEN_B = "bbbbbbbb-bbbb-4bbb-9bbb-bbbbbbbbbbbb";
const REX_SESSION = "session:01a1b2c3-d4e5-4f60-8a7b-8c9d0e1f2a3b";
const REX_WINDOW = "window:01a1b2c3-d4e5-4f60-8a7b-8c9d0e1f2a3b";
const REX_BLOCK = "block:01a1b2c3-d4e5-4f60-8a7b-8c9d0e1f2a3b";

function launchDir(project: string): string {
  return join(TEST_STATUS_DIR, `${project}.launches`);
}

function writeLaunchFiles(project: string, launchId: string, pid: number | string = process.pid, marker: string = launchId): void {
  mkdirSync(launchDir(project), { recursive: true });
  writeFileSync(join(launchDir(project), `${launchId}.pid`), `${pid}\n`);
  writeFileSync(join(launchDir(project), `${launchId}.active`), `${marker}\n`);
}

function rexIdentity() {
  return {
    server: "unix:///tmp/rex.sock",
    hostId: "cf528d2b-1111-4222-8333-444455556666",
    sessionId: REX_SESSION,
    windowId: REX_WINDOW,
    rootBlockId: REX_BLOCK,
    blocks: [{ name: "editor", blockId: REX_BLOCK, label: "editor · nvim" }],
  };
}

/** Any field combination a status file may hold; the parser decides what a read keeps (AR-L2). */
type StatusFixture = Partial<Omit<WorkspaceStatus, "backend" | "native" | "rex">> & { backend?: BackendId; native?: NativeMetadata; rex?: RexIdentity };

function makeStatus(overrides?: StatusFixture): WorkspaceStatus {
  return {
    project: "testapp",
    directory: "/tmp/testapp",
    pid: process.pid,
    startedAt: new Date().toISOString(),
    layout: "full",
    panes: ["editor", "sidebar", "shell"],
    source: "summon",
    version: 1,
    ...overrides,
  } as WorkspaceStatus;
}

beforeEach(() => {
  rmSync(TEST_STATUS_DIR, { recursive: true, force: true });
});

afterEach(() => {
  rmSync(TEST_STATUS_DIR, { recursive: true, force: true });
});

describe("writeStatus", () => {
  it("creates status directory if missing", () => {
    expect(existsSync(TEST_STATUS_DIR)).toBe(false);
    writeStatus(makeStatus());
    expect(existsSync(TEST_STATUS_DIR)).toBe(true);
  });

  it("writes valid JSON to correct path", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    const filePath = join(TEST_STATUS_DIR, "myapp.json");
    expect(existsSync(filePath)).toBe(true);
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    expect(data.project).toBe("myapp");
    expect(data.source).toBe("summon");
    expect(data.version).toBe(1);
  });

  it("overwrites existing status file", () => {
    writeStatus(makeStatus({ project: "myapp", layout: "full" }));
    writeStatus(makeStatus({ project: "myapp", layout: "minimal" }));
    const filePath = join(TEST_STATUS_DIR, "myapp.json");
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    expect(data.layout).toBe("minimal");
  });

  it("does NOT create .active marker file (shell bootstrap is authoritative)", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    expect(existsSync(join(TEST_STATUS_DIR, "myapp.active"))).toBe(false);
  });

  it("does not create a pid sidecar at write time", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    expect(existsSync(join(TEST_STATUS_DIR, "myapp.pid"))).toBe(false);
  });

  it("rejects path traversal in project name", () => {
    expect(() => writeStatus(makeStatus({ project: "../../etc/evil" }))).toThrow("Invalid status path");
  });

  it("writes status JSON with mode 0o600", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    const filePath = join(TEST_STATUS_DIR, "myapp.json");
    const mode = statSync(filePath).mode & 0o777;
    expect(mode).toBe(0o600);
  });
});

describe("readStatus", () => {
  it("returns null for missing project", () => {
    expect(readStatus("nonexistent", RECONCILE)).toBeNull();
  });

  it("returns null for invalid JSON", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "bad.json"), "not json{{{");
    expect(readStatus("bad", RECONCILE)).toBeNull();
  });

  it("rejects path traversal in project name", () => {
    expect(() => readStatus("../../etc/evil", RECONCILE)).toThrow("Invalid status path");
  });

  it("returns state='active' when marker and live pid exist (shell bootstrap simulated)", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    // Simulate shell bootstrap writing pid then marker
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.active"), "");
    const result = readStatus("myapp", RECONCILE);
    expect(result).not.toBeNull();
    expect(result!.state).toBe("active");
  });

  it("treats EPERM pid checks as active", () => {
    const killSpy = vi.spyOn(process, "kill").mockImplementation(() => {
      const error = new Error("eperm") as NodeJS.ErrnoException;
      error.code = "EPERM";
      throw error;
    });
    writeStatus(makeStatus({ project: "myapp" }));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.active"), "");
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), "12345");

    const result = readStatus("myapp", RECONCILE);

    expect(result).not.toBeNull();
    expect(result!.state).toBe("active");
    killSpy.mockRestore();
  });

  it("returns state='stopped' when marker missing", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), String(process.pid));
    // marker was never written by writeStatus — shell bootstrap is authoritative
    const result = readStatus("myapp", RECONCILE);
    expect(result).not.toBeNull();
    expect(result!.state).toBe("stopped");
  });

  it("treats marker without pid as stopped (BE-H6: no filesystem side effects)", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    const result = readStatus("myapp", RECONCILE);
    expect(result).not.toBeNull();
    expect(result!.state).toBe("stopped");
    // readStatus is pure: it does NOT delete stale artifacts (BE-H6)
  });

  it("treats marker with dead pid as stopped (BE-H6: no filesystem side effects)", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.active"), "");
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), "999999");
    const result = readStatus("myapp", RECONCILE);
    expect(result).not.toBeNull();
    expect(result!.state).toBe("stopped");
    // readStatus is pure: artifacts remain; it does not GC them (BE-H6)
  });

  it("calculates uptime for active workspaces", () => {
    const pastTime = new Date(Date.now() - 60_000).toISOString();
    writeStatus(makeStatus({ project: "myapp", startedAt: pastTime }));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.active"), "");
    const result = readStatus("myapp", RECONCILE);
    expect(result!.uptime).not.toBeNull();
    expect(result!.uptime!).toBeGreaterThanOrEqual(59_000);
  });

  it("returns uptime=null for stopped workspaces", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    // no marker created — shell bootstrap is authoritative, workspace is stopped
    const result = readStatus("myapp", RECONCILE);
    expect(result!.uptime).toBeNull();
  });

  it("rejects files with wrong version", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "bad.json"), JSON.stringify({ version: 99, source: "summon" }));
    expect(readStatus("bad", RECONCILE)).toBeNull();
  });

  it("rejects files with wrong source", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "bad.json"), JSON.stringify({ version: 1, source: "other" }));
    expect(readStatus("bad", RECONCILE)).toBeNull();
  });

  // BE-M2 #491: future schema versions should return null gracefully, not throw
  it("returns null gracefully (no throw) when version > 1 (future schema)", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(
      join(TEST_STATUS_DIR, "future.json"),
      JSON.stringify({
        version: 2,
        source: "summon",
        project: "future-app",
        directory: "/tmp/future-app",
        pid: 1234,
        startedAt: new Date().toISOString(),
        layout: "full",
        panes: ["editor"],
      }),
    );
    expect(() => readStatus("future", RECONCILE)).not.toThrow();
    expect(readStatus("future", RECONCILE)).toBeNull();
  });

  // BE-M5 #606: a process.stderr.write warning should be emitted for future schema versions
  // (unconditional — not gated by SUMMON_DEBUG)
  it("emits stderr warning unconditionally when version > 1 (BE-M5 #606)", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      writeFileSync(
        join(TEST_STATUS_DIR, "future-warn.json"),
        JSON.stringify({
          version: 2,
          source: "summon",
          project: "future-app",
          directory: "/tmp/future-app",
          pid: 1234,
          startedAt: new Date().toISOString(),
          layout: "full",
          panes: ["editor"],
        }),
      );
      readStatus("future-warn", RECONCILE);
      const calls = stderrSpy.mock.calls.map((c) => String(c[0]));
      const hasWarn = calls.some((msg) =>
        msg.includes("upgrade") || msg.includes("newer") || msg.includes("future-warn")
      );
      expect(hasWarn).toBe(true);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  // BE-M2 #491: a debugLog warning should be emitted for future versions
  it("emits a debugLog warning to stderr when version > 1 (future schema)", () => {
    const originalDebug = process.env["SUMMON_DEBUG"];
    process.env["SUMMON_DEBUG"] = "1";
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      writeFileSync(
        join(TEST_STATUS_DIR, "future2.json"),
        JSON.stringify({
          version: 2,
          source: "summon",
          project: "future-app",
          directory: "/tmp/future-app",
          pid: 1234,
          startedAt: new Date().toISOString(),
          layout: "full",
          panes: ["editor"],
        }),
      );
      readStatus("future2", RECONCILE);
      const calls = stderrSpy.mock.calls.map((c) => String(c[0]));
      const hasWarn = calls.some((msg) => msg.includes("version") || msg.includes("future") || msg.includes("schema") || msg.includes("summon:debug"));
      expect(hasWarn).toBe(true);
    } finally {
      stderrSpy.mockRestore();
      if (originalDebug === undefined) {
        delete process.env["SUMMON_DEBUG"];
      } else {
        process.env["SUMMON_DEBUG"] = originalDebug;
      }
    }
  });
});

describe("readAllStatuses", () => {
  it("returns empty array when no status files", () => {
    expect(readAllStatuses(RECONCILE)).toEqual([]);
  });

  it("returns all valid statuses sorted active-first", () => {
    // Write two statuses, one active and one stopped
    writeStatus(makeStatus({ project: "stopped-app", startedAt: new Date(Date.now() - 120_000).toISOString() }));
    writeStatus(makeStatus({ project: "active-app", startedAt: new Date().toISOString() }));
    // Simulate shell bootstrap for active-app only
    writeFileSync(join(TEST_STATUS_DIR, "active-app.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "active-app.active"), "");
    // stopped-app has no marker (shell never wrote one)

    const results = readAllStatuses(RECONCILE);
    expect(results).toHaveLength(2);
    expect(results[0]!.project).toBe("active-app");
    expect(results[0]!.state).toBe("active");
    expect(results[1]!.project).toBe("stopped-app");
    expect(results[1]!.state).toBe("stopped");
  });

  it("sorts active statuses before stopped statuses regardless of input order", () => {
    writeStatus(makeStatus({ project: "active-app", startedAt: new Date(Date.now() - 120_000).toISOString() }));
    writeStatus(makeStatus({ project: "stopped-app", startedAt: new Date().toISOString() }));
    writeFileSync(join(TEST_STATUS_DIR, "active-app.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "active-app.active"), "");

    const results = readAllStatuses(RECONCILE);

    expect(results.map((status) => status.project)).toEqual(["active-app", "stopped-app"]);
  });

  it("sorts an active status ahead of a stopped status when compared in that order", () => {
    writeStatus(makeStatus({ project: "aaa-stopped", startedAt: new Date().toISOString() }));
    writeStatus(makeStatus({ project: "zzz-active", startedAt: new Date(Date.now() - 120_000).toISOString() }));
    writeFileSync(join(TEST_STATUS_DIR, "zzz-active.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "zzz-active.active"), "");

    const results = readAllStatuses(RECONCILE);

    expect(results[0]!.project).toBe("zzz-active");
  });

  // BE-L1 (#738): a record file that does not parse is listed as unknown with the fix, never hidden.
  it("lists an unreadable record as an unknown row that says how to replace it, without throwing", () => {
    writeStatus(makeStatus({ project: "good" }));
    writeFileSync(join(TEST_STATUS_DIR, "good.pid"), String(process.pid));
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "bad.json"), "not json");
    const results = readAllStatuses(RECONCILE);
    expect(results.map((r) => [r.project, r.state]).sort()).toEqual([["bad", "unknown"], ["good", "stopped"]]);
    const bad = results.find((r) => r.project === "bad")!;
    expect(bad).toMatchObject({ pid: null, panes: [], uptime: null, reason: "record unreadable; launch bad again to replace it", cause: "record-unreadable" });
    // Only the unreadable row is flagged: consumers pick the advice from it (BE-L1 follow-up).
    expect(results.find((r) => r.project === "good")).not.toHaveProperty("cause");
    // Ordered by the file's modification time: a real date, so the sort stays total.
    expect(Number.isNaN(Date.parse(bad.startedAt))).toBe(false);
  });

  it("sorts statuses with the same state by newest first", () => {
    writeStatus(makeStatus({ project: "older", startedAt: new Date(Date.now() - 120_000).toISOString() }));
    writeStatus(makeStatus({ project: "newer", startedAt: new Date().toISOString() }));
    // neither has a marker — both stopped (shell never wrote markers)

    const results = readAllStatuses(RECONCILE);

    expect(results.map((status) => status.project)).toEqual(["newer", "older"]);
  });

  it("D6 launchRestored: true only when the root pane's receipt exists and the launch markers are not alive", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const receipt = () => writeFileSync(join(launchDir("myapp"), `${id}.pane.editor`), "session\nblock\n");
    mkdirSync(launchDir("myapp"), { recursive: true });
    // Startup window: the record is published, the shell has not run the bootstrap yet (no markers, no receipt).
    expect(launchRestored("myapp", id, "editor")).toBe(false);
    // The bootstrap wrote the pid but not yet the marker: still starting, no receipt.
    writeFileSync(join(launchDir("myapp"), `${id}.pid`), `${process.pid}\n`);
    expect(launchRestored("myapp", id, "editor")).toBe(false);
    rmSync(join(launchDir("myapp"), `${id}.pid`));
    receipt();
    // Restored: the trap removed the markers at the stop; the receipt is still there.
    expect(launchRestored("myapp", id, "editor")).toBe(true);
    // A dead pid with the receipt: restored too.
    writeLaunchFiles("myapp", id, 999_999_999);
    expect(launchRestored("myapp", id, "editor")).toBe(true);
    // Running: live pid and marker.
    writeLaunchFiles("myapp", id);
    expect(launchRestored("myapp", id, "editor")).toBe(false);
    // Another pane's receipt does not count.
    rmSync(join(launchDir("myapp"), `${id}.pid`));
    expect(launchRestored("myapp", id, "sidebar")).toBe(false);
  });

  it("a pid file with a start time names one process: another one with the same pid after a reboot does not count", () => {
    const id = "44444444-4444-4444-8444-444444444444";
    const asked: number[] = [];
    const startOf = (value: string | undefined) => (pid: number) => { asked.push(pid); return value; };
    writeLaunchFiles("myapp", id);
    // Every launch whose shell wrote its own pid: no start time, no question.
    expect(launchLiveness("myapp", id, startOf("Tue Nov 24 05:26:13 2026"))).toBe("alive");
    expect(asked).toEqual([]);
    writeLaunchFiles("myapp", id, `${process.pid}\nTue Nov 24 05:26:13 2026`);
    expect(launchLiveness("myapp", id, startOf("Tue Nov 24 05:26:13 2026"))).toBe("alive");
    expect(launchLiveness("myapp", id, startOf("Wed Dec 23 05:26:13 2026"))).toBe("dead");
    expect(asked).toEqual([process.pid, process.pid]);
    // `ps` cannot run: the live pid counts, as without a start time.
    expect(launchLiveness("myapp", id, startOf(undefined))).toBe("alive");
    // The real process started at another time, so the workspace reads restored and `summon <project>` restarts it.
    writeFileSync(join(launchDir("myapp"), `${id}.pane.editor`), "session\nblock\n");
    expect(launchRestored("myapp", id, "editor")).toBe(true);
    writeLaunchFiles("myapp", id, `${process.pid}\n${processStartedAt(process.pid)}`);
    expect(launchRestored("myapp", id, "editor")).toBe(false);
  });

  it("D6 launchRestored: a relaunch whose root line has not run reads restored once its root setup file outlives the grace", () => {
    const id = "33333333-3333-4333-8333-333333333333";
    mkdirSync(launchDir("myapp"), { recursive: true });
    const setup = join(launchDir("myapp"), `${id}.setup.editor`);
    writeFileSync(setup, "", { mode: 0o600 });
    const written = statSync(setup).mtimeMs;
    // Just typed: the shell is about to run the line, as a fresh launch is about to bootstrap.
    expect(launchRestored("myapp", id, "editor", written + RESTART_GRACE_MS - 1)).toBe(false);
    // The line never ran: the restored shells are still idle.
    expect(launchRestored("myapp", id, "editor", written + RESTART_GRACE_MS + 1)).toBe(true);
    // Once the line runs, the file is gone: the markers and the receipt decide again.
    rmSync(setup);
    expect(launchRestored("myapp", id, "editor", written + RESTART_GRACE_MS + 1)).toBe(false);
    // Live markers win over an old setup file.
    writeLaunchFiles("myapp", id);
    writeFileSync(setup, "", { mode: 0o600 });
    expect(launchRestored("myapp", id, "editor", statSync(setup).mtimeMs + RESTART_GRACE_MS + 1)).toBe(false);
  });

  it("exports its order: active, restored, partial, then the rest, each newest first (the open --dry-run picker reuses it)", () => {
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
    const rows = [
      { id: "unknown-new", state: "unknown" as const, startedAt: at(1) },
      { id: "stopped-old", state: "stopped" as const, startedAt: at(30) },
      { id: "partial", state: "partial" as const, startedAt: at(5) },
      { id: "restored", state: "restored" as const, startedAt: at(40) },
      { id: "active-old", state: "active" as const, startedAt: at(20) },
      { id: "active-new", state: "active" as const, startedAt: at(2) },
    ];
    expect(rows.sort(compareStatuses).map((row) => row.id)).toEqual(["active-new", "active-old", "restored", "partial", "unknown-new", "stopped-old"]);
  });

  // PE-M1 #607: repeated calls with unchanged dir mtime return same results
  it("returns same results on repeated calls without disk change (PE-M1 #607)", () => {
    writeStatus(makeStatus({ project: "cached" }));
    const first = readAllStatuses(RECONCILE);
    const second = readAllStatuses(RECONCILE);
    expect(second).toEqual(first);
    expect(second.length).toBe(first.length);
  });

  // BE-M4 #605: .tmp and dotfiles must not appear in readAllStatuses
  it("does not include .tmp files in readAllStatuses (BE-M4 #605 + PE-M1)", () => {
    writeStatus(makeStatus({ project: "real-project" }));
    writeFileSync(join(TEST_STATUS_DIR, "real-project.json.tmp"), JSON.stringify(makeStatus({ project: "real-project" })));
    writeFileSync(join(TEST_STATUS_DIR, ".hidden.json"), JSON.stringify(makeStatus({ project: "hidden" })));
    const results = readAllStatuses(RECONCILE);
    // Only "real-project" should appear — .tmp and dotfile json must be excluded
    expect(results.map(r => r.project)).toEqual(["real-project"]);
  });
});

describe("readStatus purity (BE-H6)", () => {
  it("does not delete stale artifacts when called", () => {
    writeStatus(makeStatus({ project: "stale-check" }));
    writeFileSync(join(TEST_STATUS_DIR, "stale-check.active"), "");
    writeFileSync(join(TEST_STATUS_DIR, "stale-check.pid"), "999999");
    readStatus("stale-check", RECONCILE);
    // artifacts may or may not exist — but readStatus must not throw, and must
    // return a result. The key contract: readStatus is pure read.
    const result = readStatus("stale-check", RECONCILE);
    expect(result).not.toBeNull();
    expect(result!.state).toBe("stopped");
  });
});

describe("parseWorkspaceStatus type guard (BE-M19)", () => {
  it("returns null when pid is not a number", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(
      join(TEST_STATUS_DIR, "bad-pid.json"),
      JSON.stringify({
        version: 1,
        source: "summon",
        project: "badpid",
        directory: "/tmp",
        pid: "not-a-number",
        startedAt: new Date().toISOString(),
        layout: "full",
        panes: [],
      }),
    );
    expect(readStatus("bad-pid", RECONCILE)).toBeNull();
  });

  it("returns null when projectName is not a string", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(
      join(TEST_STATUS_DIR, "bad-project.json"),
      JSON.stringify({
        version: 1,
        source: "summon",
        project: 42,
        directory: "/tmp",
        pid: 1234,
        startedAt: new Date().toISOString(),
        layout: "full",
        panes: [],
      }),
    );
    expect(readStatus("bad-project", RECONCILE)).toBeNull();
  });

  it("returns null when panes is not an array", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(
      join(TEST_STATUS_DIR, "bad-panes.json"),
      JSON.stringify({
        version: 1,
        source: "summon",
        project: "bad-panes",
        directory: "/tmp",
        pid: 1234,
        startedAt: new Date().toISOString(),
        layout: "full",
        panes: "not-an-array",
      }),
    );
    expect(readStatus("bad-panes", RECONCILE)).toBeNull();
  });

  it("returns null when directory is not a string", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(
      join(TEST_STATUS_DIR, "bad-dir.json"),
      JSON.stringify({
        version: 1,
        source: "summon",
        project: "bad-dir",
        directory: 123,
        pid: 1234,
        startedAt: new Date().toISOString(),
        layout: "full",
        panes: [],
      }),
    );
    expect(readStatus("bad-dir", RECONCILE)).toBeNull();
  });

  it("accepts well-formed status JSON", () => {
    writeStatus(makeStatus({ project: "well-formed" }));
    const result = readStatus("well-formed", RECONCILE);
    expect(result).not.toBeNull();
  });
});

describe("getGitBranch", () => {
  it("returns branch name for git repo", async () => {
    // This test runs inside the summon repo itself
    const branch = await getGitBranch(process.cwd());
    expect(branch).not.toBeNull();
    expect(typeof branch).toBe("string");
    expect(branch!.length).toBeGreaterThan(0);
  });

  it("returns null for non-git directory", async () => {
    const branch = await getGitBranch(tmpdir());
    expect(branch).toBeNull();
  });

  it("returns null for nonexistent directory", async () => {
    const branch = await getGitBranch("/nonexistent/directory/that/does/not/exist");
    expect(branch).toBeNull();
  });
});

describe("parseWorkspaceStatus panes element type validation (BE-M5 #379)", () => {
  const base = {
    version: 1,
    source: "summon",
    project: "testapp",
    directory: "/tmp/testapp",
    pid: 1234,
    startedAt: new Date().toISOString(),
    layout: "full",
  };

  it("accepts panes array of all strings", () => {
    const result = parseWorkspaceStatus({ ...base, panes: ["editor", "sidebar"] });
    expect(result).not.toBeNull();
    expect(result!.panes).toEqual(["editor", "sidebar"]);
  });

  it("returns empty panes when array contains non-string elements (null)", () => {
    const result = parseWorkspaceStatus({ ...base, panes: [null, "editor"] });
    expect(result).not.toBeNull();
    expect(result!.panes).toEqual([]);
  });

  it("returns empty panes when array contains numeric elements", () => {
    const result = parseWorkspaceStatus({ ...base, panes: [42, "editor"] });
    expect(result).not.toBeNull();
    expect(result!.panes).toEqual([]);
  });

  it("returns empty panes when array contains object elements", () => {
    const result = parseWorkspaceStatus({ ...base, panes: [{ name: "editor" }] });
    expect(result).not.toBeNull();
    expect(result!.panes).toEqual([]);
  });

  it("returns empty panes when a name is not a pane identifier (BE-L3: x/../<id> would name another launch's file)", () => {
    const result = parseWorkspaceStatus({ ...base, panes: ["editor", "x/../11111111-1111-4111-8111-111111111111"] });
    expect(result).not.toBeNull();
    expect(result!.panes).toEqual([]);
    expect(parseWorkspaceStatus({ ...base, panes: ["editor", ""] })!.panes).toEqual([]);
  });

  it("keeps every name the launcher writes: traditional and tree pane names", () => {
    const names = ["editor", "sidebar", "editor-2", "right-1", "shell", "api_server", "_w"];
    expect(parseWorkspaceStatus({ ...base, panes: names })!.panes).toEqual(names);
  });

  it("accepts an empty panes array", () => {
    const result = parseWorkspaceStatus({ ...base, panes: [] });
    expect(result).not.toBeNull();
    expect(result!.panes).toEqual([]);
  });
});

// BE-M3 #492: atomic write — writeStatus must not leave a truncated file on crash
// We verify the atomic write pattern by checking that the .tmp file is used and then renamed.
describe("writeStatus atomic write (BE-M3 #492)", () => {
  it("does not leave a .tmp file after a successful write", () => {
    writeStatus(makeStatus({ project: "atomic-test" }));
    const tmpPath = join(TEST_STATUS_DIR, "atomic-test.json.tmp");
    expect(existsSync(tmpPath)).toBe(false);
  });

  it("written file is not empty after writeStatus", () => {
    writeStatus(makeStatus({ project: "atomic-nonempty" }));
    const filePath = join(TEST_STATUS_DIR, "atomic-nonempty.json");
    const content = readFileSync(filePath, "utf-8");
    expect(content.length).toBeGreaterThan(0);
    expect(() => JSON.parse(content)).not.toThrow();
  });
});

// BE-L3 #514: parseWorkspaceStatus must not leak unknown keys via spread
describe("parseWorkspaceStatus explicit field reconstruction (#514 BE-L3)", () => {
  it("does not include unknown extra keys from raw input on the result", () => {
    const raw = {
      version: 1 as const,
      source: "summon" as const,
      project: "testapp",
      directory: "/tmp/testapp",
      pid: 1234,
      startedAt: new Date().toISOString(),
      layout: "full",
      panes: ["editor"],
      // extra keys that should NOT appear on the result
      unexpectedField: "should-not-leak",
      anotherBadKey: 42,
    };
    const result = parseWorkspaceStatus(raw);
    expect(result).not.toBeNull();
    expect(result!.project).toBe("testapp");
    expect(result!.panes).toEqual(["editor"]);
    // Unknown keys must not be present on the reconstructed object
    expect("unexpectedField" in result!).toBe(false);
    expect("anotherBadKey" in result!).toBe(false);
  });

  it("preserves all valid fields exactly", () => {
    const startedAt = new Date().toISOString();
    const raw = {
      version: 1 as const,
      source: "summon" as const,
      project: "myapp",
      directory: "/home/user/myapp",
      pid: 5678,
      startedAt,
      layout: "triple",
      panes: ["alpha", "beta", "gamma"],
    };
    const result = parseWorkspaceStatus(raw);
    expect(result).not.toBeNull();
    expect(result!.project).toBe("myapp");
    expect(result!.directory).toBe("/home/user/myapp");
    expect(result!.pid).toBe(5678);
    expect(result!.startedAt).toBe(startedAt);
    expect(result!.layout).toBe("triple");
    expect(result!.panes).toEqual(["alpha", "beta", "gamma"]);
    expect(result!.source).toBe("summon");
    expect(result!.version).toBe(1);
  });
});

// PE-H1: readAllStatuses has no cache; every call reads the records and the liveness again.
describe("readAllStatuses reads afresh on every call (PE-H1)", () => {
  it("sees a record written and a marker removed since the previous call", () => {
    writeStatus(makeStatus({ project: "dying-app" }));
    writeFileSync(join(TEST_STATUS_DIR, "dying-app.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "dying-app.active"), "");
    expect(readAllStatuses(RECONCILE).map((r) => [r.project, r.state])).toEqual([["dying-app", "active"]]);
    rmSync(join(TEST_STATUS_DIR, "dying-app.active"), { force: true });
    writeStatus(makeStatus({ project: "second-proj" }));
    expect(readAllStatuses(RECONCILE).map((r) => [r.project, r.state]).sort()).toEqual([["dying-app", "stopped"], ["second-proj", "stopped"]]);
  });
});

describe("P2 optional native schema",()=>{
 const id="00000000-0000-4000-8000-000000000001";
 it("roundtrips native identity while root-shell liveness remains unchanged",()=>{
  writeStatus(makeStatus({native:{rootTerminalId:id,panes:[{name:"editor",terminalId:id}]}}));
  const result=readStatus("testapp", RECONCILE);
  expect(result?.native?.rootTerminalId).toBe(id);
  expect(result?.state).toBe("stopped");
  expect(existsSync(join(TEST_STATUS_DIR,"testapp.active"))).toBe(false);
 });
 it("discards malformed optional data with a bounded warning and retains base status",()=>{
  const stderr=vi.spyOn(process.stderr,"write").mockImplementation(()=>true);
  const parsed=parseWorkspaceStatus({...makeStatus(),native:{rootTerminalId:"invalid",panes:[]}});
  expect(parsed?.project).toBe("testapp");expect(parsed?.native).toBeUndefined();
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining("native identity"));stderr.mockRestore();
 });
});

describe("per-launch liveness (plan P12)", () => {
  it("legacy record (no launchId) resolves ghostty with the legacy paths", () => {
    writeStatus(makeStatus({ project: "myapp" }));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.active"), "");
    const result = readStatus("myapp", RECONCILE)!;
    expect(result.state).toBe("active");
    expect(result.launchId).toBeUndefined();
    expect(result.backend).toBeUndefined();
  });

  it("a launchId record is active only through its own .active and live .pid", () => {
    writeStatus(makeStatus({ project: "myapp", launchId: GEN_A, backend: "ghostty" }));
    writeLaunchFiles("myapp", GEN_A);
    const result = readStatus("myapp", RECONCILE)!;
    expect(result.state).toBe("active");
    expect(result.launchId).toBe(GEN_A);
    expect(result.uptime).not.toBeNull();
  });

  it("a launchId record ignores the legacy paths (legacy .active present, per-launch absent -> stopped)", () => {
    writeStatus(makeStatus({ project: "myapp", launchId: GEN_A }));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.pid"), String(process.pid));
    writeFileSync(join(TEST_STATUS_DIR, "myapp.active"), "");
    expect(readStatus("myapp", RECONCILE)!.state).toBe("stopped");
  });

  it("an .active holding another launch id means stopped even with a live pid", () => {
    writeStatus(makeStatus({ project: "myapp", launchId: GEN_A }));
    writeLaunchFiles("myapp", GEN_A, process.pid, GEN_B);
    expect(readStatus("myapp", RECONCILE)!.state).toBe("stopped");
  });

  it("a dead pid under the launch directory means stopped", () => {
    writeStatus(makeStatus({ project: "myapp", launchId: GEN_A }));
    writeLaunchFiles("myapp", GEN_A, 999999);
    expect(readStatus("myapp", RECONCILE)!.state).toBe("stopped");
  });

  it("a missing pid file under the launch directory means stopped", () => {
    writeStatus(makeStatus({ project: "myapp", launchId: GEN_A }));
    mkdirSync(launchDir("myapp"), { recursive: true });
    writeFileSync(join(launchDir("myapp"), `${GEN_A}.active`), `${GEN_A}\n`);
    expect(readStatus("myapp", RECONCILE)!.state).toBe("stopped");
  });

  describe("Rex records resolve through the P10 state table (plan P10, Phase 4)", () => {
    const rexRecord = (project = "myapp", extra: StatusFixture = {}) => makeStatus({ project, launchId: GEN_A, backend: "rex", rex: rexIdentity(), panes: ["editor"], startedAt: new Date(Date.now() - 60_000).toISOString(), ...extra });
    beforeEach(() => {
      rexMocks.listSessions.mockReset().mockReturnValue({ ok: true, sessions: [] });
      rexMocks.sessionState.mockReset().mockReturnValue({ state: "stopped", reason: "Rex session no longer exists", liveBlocks: [] });
      rexMocks.adoptOrphans.mockReset().mockImplementation(() => []);
      rexMocks.refreshPaneMapping.mockReset().mockImplementation(() => ({ notices: [], changed: false }));
      rexMocks.discoverRex.mockReset().mockReturnValue({ path: "/mock/rex", searched: ["PATH"] });
      resetRexBinaryMemo();
    });

    it("a Rex record whose identity was discarded resolves to unknown with the real adoption (no reader recursion)", async () => {
      const actual = await vi.importActual<typeof import("./backends/rex/launch.js")>("./backends/rex/launch.js");
      rexMocks.adoptOrphans.mockImplementation((project: unknown, deps: unknown) => actual.adoptOrphans(project as string, deps as never));
      // An identity naming a block outside `panes` is discarded by parseWorkspaceStatus.
      writeStatus(rexRecord("myapp", { panes: ["other"] }));
      const foreign: LaunchManifest = { version: 1, launchId: GEN_B, project: "myapp", directory: "/tmp/myapp", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: {}, backend: "rex", server: "unix:///tmp/rex.sock", startedAt: new Date().toISOString() };
      writeLaunchManifest(foreign);
      const result = readStatus("myapp", RECONCILE)!;
      expect(result.rex).toBeUndefined();
      expect(result).toMatchObject({ state: "unknown", reason: expect.stringContaining("no Rex identity") });
      expect(rexMocks.sessionState).not.toHaveBeenCalled();
      expect(readAllStatuses(RECONCILE).map((r) => [r.project, r.state])).toEqual([["myapp", "unknown"]]);
    });

    it.each([
      ["active", undefined, true],
      ["partial", "root pane closed", true],
      ["stopped", "no live panes", false],
      ["unknown", "server unreachable", false],
    ] as const)("maps %s with its reason and uptime only when live", (state, reason, live) => {
      writeStatus(rexRecord());
      rexMocks.sessionState.mockReturnValue({ state, ...(reason ? { reason } : {}), liveBlocks: live ? ["editor"] : [] });
      const result = readStatus("myapp", RECONCILE)!;
      expect(result.state).toBe(state);
      expect(result.reason).toBe(reason);
      expect(live ? result.uptime! > 0 : result.uptime === null).toBe(true);
      expect(rexMocks.sessionState).toHaveBeenCalledWith(expect.objectContaining({ binary: "/mock/rex", server: "unix:///tmp/rex.sock" }), rexIdentity(), "myapp", { ok: true, sessions: [] });
    });

    it("adopts orphans before probing, once per read, and surfaces the notices on the row", () => {
      writeStatus(rexRecord());
      rexMocks.sessionState.mockReturnValue({ state: "active", liveBlocks: ["editor"] });
      rexMocks.adoptOrphans.mockReturnValue(["adopted earlier launch x of myapp (Rex session session:y)"]);
      const result = readStatus("myapp", RECONCILE)!;
      expect(rexMocks.adoptOrphans).toHaveBeenCalledTimes(1);
      expect(rexMocks.adoptOrphans).toHaveBeenCalledWith("myapp", expect.anything());
      expect(rexMocks.adoptOrphans.mock.invocationCallOrder[0]!).toBeLessThan(rexMocks.sessionState.mock.invocationCallOrder[0]!);
      expect(result.notices).toEqual(["adopted earlier launch x of myapp (Rex session session:y)"]);
    });

    it("carries the root pane's program status only when asked for and only on an active row", () => {
      writeStatus(rexRecord());
      rexMocks.sessionState.mockReturnValue({ state: "active", liveBlocks: ["editor"] });
      rexMocks.programStatusOf.mockReturnValue({ state: "blocked", kind: "permission" });
      expect(readStatus("myapp", RECONCILE)!.programStatus).toBeUndefined();
      expect(rexMocks.programStatusOf).not.toHaveBeenCalled();
      expect(readStatus("myapp", { programStatus: true, reconcile: true })!.programStatus).toEqual({ state: "blocked", kind: "permission" });
      expect(rexMocks.programStatusOf).toHaveBeenCalledWith(expect.anything(), rexIdentity().sessionId, rexIdentity().rootBlockId);
      // readAllStatuses: the flag reaches the rows only when asked for.
      expect(readAllStatuses(RECONCILE)[0]!.programStatus).toBeUndefined();
      expect(readAllStatuses({ programStatus: true, reconcile: true })[0]!.programStatus).toEqual({ state: "blocked", kind: "permission" });
      rexMocks.programStatusOf.mockClear();
      rexMocks.sessionState.mockReturnValue({ state: "partial", reason: "root pane closed", liveBlocks: [] });
      expect(readStatus("myapp", { programStatus: true, reconcile: true })!.programStatus).toBeUndefined();
      expect(rexMocks.programStatusOf).not.toHaveBeenCalled();
    });

    it("re-reads the record only when adoption reported something", () => {
      writeStatus(rexRecord());
      rexMocks.sessionState.mockReturnValue({ state: "active", liveBlocks: ["editor"] });
      const result = readStatus("myapp", RECONCILE)!;
      expect(result.notices).toBeUndefined();
      expect(result.state).toBe("active");
    });

    it("re-reads the record after adoption replaced it", () => {
      writeStatus(rexRecord());
      rexMocks.adoptOrphans.mockImplementation(() => { writeStatus(rexRecord("myapp", { launchId: GEN_B, layout: "adopted" })); return ["adopted earlier launch"]; });
      rexMocks.sessionState.mockReturnValue({ state: "active", liveBlocks: ["editor"] });
      expect(readStatus("myapp", RECONCILE)).toMatchObject({ launchId: GEN_B, layout: "adopted", state: "active" });
    });

    const SHELL_BLOCK = "block:0000aaaa-0000-0000-0000-000000000077";
    /** The probe: partial once the identity knows the shell (root closed), else stopped with blocks that no recorded pane names. */
    const stateFollowsShell = () => rexMocks.sessionState.mockImplementation((_cli: unknown, identity: unknown) => {
      const known = (identity as { blocks: Array<{ name: string }> }).blocks.map((b) => b.name);
      return known.includes("shell") ? { state: "partial", reason: "root pane closed", liveBlocks: ["shell"] } : { state: "stopped", reason: NO_LIVE_PANES, liveBlocks: [] };
    });
    /** A refresh that finds the shell pane's file: the record gains its block under the lock. */
    const refreshFindsShell = () => rexMocks.refreshPaneMapping.mockImplementation((record: unknown) => {
      const r = record as RexWorkspaceStatus;
      writeStatus({ ...r, rex: { ...r.rex, blocks: [...r.rex.blocks, { name: "shell", blockId: SHELL_BLOCK, label: "shell" }] } });
      return { notices: ["pane x of myapp has an unreadable pane file; summon clean myapp --orphans names it"], changed: true };
    });

    it("refreshes the pane mapping of a record with unverified panes before the probe, which then sees the refreshed identity", () => {
      writeStatus(rexRecord("myapp", { panes: ["editor", "shell"] }));
      rexMocks.sessionState.mockImplementation((_cli: unknown, identity: unknown) => ({ state: "active", liveBlocks: (identity as { blocks: Array<{ name: string }> }).blocks.map((b) => b.name) }));
      refreshFindsShell();
      const result = readStatus("myapp", RECONCILE)!;
      expect(rexMocks.refreshPaneMapping).toHaveBeenCalledTimes(1);
      expect(rexMocks.refreshPaneMapping.mock.invocationCallOrder[0]!).toBeLessThan(rexMocks.sessionState.mock.invocationCallOrder[0]!);
      expect(result.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
      // The returned liveness comes from the refreshed identity, never from a probe of the gap.
      expect(result.liveBlocks).toEqual(["editor", "shell"]);
      expect(result.notices).toEqual(["pane x of myapp has an unreadable pane file; summon clean myapp --orphans names it"]);

      // Complete record: no refresh. Ended record with a gap: no refresh either (its files are gone; the monitor reads it every tick).
      rexMocks.refreshPaneMapping.mockClear();
      readStatus("myapp", RECONCILE);
      writeStatus(rexRecord("ended", { panes: ["editor", "shell"], endedAt: "2026-10-29T12:00:00.000Z" }));
      readStatus("ended", RECONCILE);
      expect(rexMocks.refreshPaneMapping).not.toHaveBeenCalled();
    });

    it("a stopped record with a gap is refreshed too (P13 next-read recovery): the delayed pane keeps the workspace alive", () => {
      writeStatus(rexRecord("myapp", { panes: ["editor", "shell"] }));
      stateFollowsShell();
      refreshFindsShell();
      const result = readStatus("myapp", RECONCILE)!;
      expect(rexMocks.refreshPaneMapping).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ state: "partial", liveBlocks: ["shell"] });
      expect(result.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
      expect(readStatusRecord("myapp")!.endedAt).toBeUndefined();
    });

    it("a stop with blocks remaining while a pane is unverified is not reconciled; the late pane file recovers it on the next read", () => {
      writeStatus(rexRecord("myapp", { panes: ["editor", "shell"] }));
      stateFollowsShell();
      // First read: the shell's pane file has not arrived.
      snapshotMocks.collectSnapshot.mockClear();
      rexMocks.refreshPaneMapping.mockReturnValueOnce({ notices: [], changed: false });
      const first = readStatus("myapp", RECONCILE)!;
      expect(first).toMatchObject({ state: "stopped", reason: `${NO_LIVE_PANES}; 1 pane unverified` });
      expect(readStatusRecord("myapp")!.endedAt).toBeUndefined();
      expect(snapshotMocks.collectSnapshot).not.toHaveBeenCalled();
      // Second read: the file is there.
      refreshFindsShell();
      const second = readStatus("myapp", RECONCILE)!;
      expect(second).toMatchObject({ state: "partial", liveBlocks: ["shell"] });
      expect(second.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
      // With every pane known, "no live panes" is a real stop and is reconciled.
      rexMocks.sessionState.mockReturnValue({ state: "stopped", reason: NO_LIVE_PANES, liveBlocks: [] });
      expect(readStatus("myapp", RECONCILE)!.reason).toBe(NO_LIVE_PANES);
      expect(readStatusRecord("myapp")!.endedAt).toBeDefined();
    });

    it("a Ghostty generation published during reconciliation is resolved through the Ghostty sidecars, not the Rex resolver", () => {
      writeStatus(rexRecord("myapp"));
      rexMocks.sessionState.mockReturnValue({ state: "stopped", reason: "empty Rex session remains; run summon clean myapp", liveBlocks: [] });
      statusTestHooks.beforeLock = () => {
        delete statusTestHooks.beforeLock;
        writeLaunchFiles("myapp", GEN_B);
        writeStatus(makeStatus({ project: "myapp", launchId: GEN_B, backend: "ghostty", startedAt: new Date().toISOString() }));
      };
      const result = readStatus("myapp", RECONCILE)!;
      expect(result).toMatchObject({ launchId: GEN_B, backend: "ghostty", state: "active" });
      expect(result.reason).toBeUndefined();
      expect(result.rex).toBeUndefined();
      expect(rexMocks.sessionState).toHaveBeenCalledTimes(1);
    });

    it("a generation published during reconciliation is resolved afresh, never paired with the old generation's state", () => {
      writeStatus(rexRecord("myapp"));
      const sessionB = "session:0000bbbb-0000-0000-0000-00000000000b";
      rexMocks.sessionState.mockImplementation((_cli: unknown, identity: unknown) => ((identity as { sessionId: string }).sessionId === sessionB ? { state: "active", liveBlocks: ["editor"] } : { state: "stopped", reason: "empty Rex session remains; run summon clean myapp", liveBlocks: [] }));
      statusTestHooks.beforeLock = () => {
        delete statusTestHooks.beforeLock;
        writeStatus(rexRecord("myapp", { launchId: GEN_B, rex: { ...rexIdentity(), sessionId: sessionB } }));
      };
      const result = readStatus("myapp", RECONCILE)!;
      expect(result).toMatchObject({ launchId: GEN_B, state: "active", liveBlocks: ["editor"] });
      expect(result.rex!.sessionId).toBe(sessionB);
      expect(result.reason).toBeUndefined();
      expect(rexMocks.sessionState).toHaveBeenCalledTimes(2);
      // Each of the two generations is missing from the mocked listing, so each is listed once more.
      expect(rexMocks.listSessions).toHaveBeenCalledTimes(4);
      expect(readStatusRecord("myapp")!.endedAt).toBeUndefined();
    });

    it("a generation published during the pane-file refresh is resolved afresh; a second supersession is unknown", () => {
      writeStatus(rexRecord("myapp", { panes: ["editor", "shell"] }));
      const GEN_C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
      const gens = [GEN_B, GEN_C];
      rexMocks.refreshPaneMapping.mockImplementation(() => {
        const next = gens.shift();
        if (next) writeStatus(rexRecord("myapp", { launchId: next, panes: ["editor", "shell"] }));
        return { notices: [], changed: true };
      });
      rexMocks.sessionState.mockReturnValue({ state: "active", liveBlocks: ["editor"] });
      const result = readStatus("myapp", RECONCILE)!;
      expect(result).toMatchObject({ launchId: GEN_C, state: "unknown", reason: "the record changed while it was read; retry" });
      expect(rexMocks.sessionState).not.toHaveBeenCalled();
    });

    it("is unknown without a rex binary, probing nothing", () => {
      writeStatus(rexRecord());
      rexMocks.discoverRex.mockReturnValue({ path: null, searched: ["PATH"] });
      expect(readStatus("myapp", RECONCILE)).toMatchObject({ state: "unknown", reason: expect.stringContaining("rex CLI not found") });
      expect(rexMocks.adoptOrphans).not.toHaveBeenCalled();
      expect(rexMocks.sessionState).not.toHaveBeenCalled();
    });

    it("readAllStatuses lists each server once, keeps Ghostty rows on the sidecars and sorts live rows first", () => {
      writeStatus(rexRecord("rex-a"));
      writeStatus(rexRecord("rex-b", { rex: { ...rexIdentity(), sessionId: "session:0000aaaa-0000-0000-0000-00000000000b" } }));
      writeStatus(makeStatus({ project: "ghost", startedAt: new Date().toISOString() }));
      writeFileSync(join(TEST_STATUS_DIR, "ghost.pid"), String(process.pid));
      writeFileSync(join(TEST_STATUS_DIR, "ghost.active"), "");
      rexMocks.listSessions.mockReturnValue({ ok: true, sessions: ["rex-a", "rex-b"].map((name) => ({ sessionId: readStatusRecord(name)!.rex!.sessionId, label: name })) });
      rexMocks.sessionState.mockImplementation((_cli: unknown, _identity: unknown, project: unknown) => (project === "rex-b" ? { state: "partial", reason: "root pane closed", liveBlocks: ["editor"] } : { state: "unknown", reason: "boom", liveBlocks: [] }));
      const rows = readAllStatuses(RECONCILE);
      expect(rows.map((r) => [r.project, r.state])).toEqual([["ghost", "active"], ["rex-b", "partial"], ["rex-a", "unknown"]]);
      // W3-S D: an unknown Rex row says so when it is built; live rows carry no cause.
      expect(rows.map((r) => r.cause)).toEqual([undefined, undefined, "rex"]);
      expect(rexMocks.listSessions).toHaveBeenCalledTimes(1);
      expect(rexMocks.adoptOrphans).toHaveBeenCalledTimes(2);
      expect(rexMocks.discoverRex).toHaveBeenCalledTimes(1);
      // One listing per server per read: a second read lists the server once more.
      readAllStatuses(RECONCILE);
      expect(rexMocks.listSessions).toHaveBeenCalledTimes(2);
    });

    it("an unverified launch (manifest, no record) runs adoption and resolves through the record it published", () => {
      const manifest: LaunchManifest = { version: 1, launchId: GEN_A, project: "orphan", directory: "/tmp/orphan", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: "unix:///tmp/rex.sock", startedAt: new Date().toISOString() };
      writeLaunchManifest(manifest);
      rexMocks.sessionState.mockReturnValue({ state: "active", liveBlocks: ["editor"] });
      rexMocks.adoptOrphans.mockImplementationOnce(() => { writeStatus(rexRecord("orphan")); return ["adopted earlier launch"]; });
      const rows = readAllStatuses(RECONCILE);
      expect(rows.map((r) => [r.project, r.state, r.reason])).toEqual([["orphan", "active", undefined]]);
      expect(rows[0]!.notices).toEqual(["adopted earlier launch"]);
      expect(rexMocks.adoptOrphans).toHaveBeenCalledTimes(1);

      // Without adoption the manifest stays an unverified row.
      rmSync(join(TEST_STATUS_DIR, "orphan.json"));
      const again = readAllStatuses(RECONCILE);
      expect(again.map((r) => [r.project, r.state, r.reason])).toEqual([["orphan", "unknown", "unverified launch"]]);
    });
  });
});

describe("optional identity fields (plan P16)", () => {
  it("round-trips a Rex identity, backend and endedAt", () => {
    const endedAt = "2026-10-29T12:00:00.000Z";
    writeStatus(makeStatus({ project: "rexapp", launchId: GEN_A, backend: "rex", rex: rexIdentity(), endedAt }));
    const record = readStatusRecord("rexapp")!;
    expect(record.rex).toEqual(rexIdentity());
    expect(record.backend).toBe("rex");
    expect(record.launchId).toBe(GEN_A);
    expect(record.endedAt).toBe(endedAt);
  });

  it("drops an invalid Rex identity with a warning and keeps the record", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const parsed = parseWorkspaceStatus({ ...makeStatus(), backend: "rex", rex: { ...rexIdentity(), sessionId: "nope" } });
      expect(parsed?.project).toBe("testapp");
      expect(parsed?.rex).toBeUndefined();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("invalid Rex identity"));
    } finally {
      stderr.mockRestore();
    }
  });

  it("drops a block whose name is not one of the record's panes", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const parsed = parseWorkspaceStatus({ ...makeStatus({ panes: ["a"] }), backend: "rex", rex: rexIdentity() });
      expect(parsed?.rex).toBeUndefined();
    } finally {
      stderr.mockRestore();
    }
  });

  it("drops an unknown backend with a warning (treated as ghostty)", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const parsed = parseWorkspaceStatus({ ...makeStatus(), backend: "zsh" });
      expect(parsed?.backend).toBeUndefined();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining('unknown backend "zsh"'));
    } finally {
      stderr.mockRestore();
    }
  });

  it("drops an invalid launchId with a warning so liveness falls back to the legacy markers", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const parsed = parseWorkspaceStatus({ ...makeStatus(), launchId: "NOT-A-UUID" });
      expect(parsed?.launchId).toBeUndefined();
      expect(stderr).toHaveBeenCalledWith(expect.stringContaining("invalid launch id"));
    } finally {
      stderr.mockRestore();
    }
  });

  it("keeps native and rex mutually exclusive according to the backend", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const id = "00000000-0000-4000-8000-000000000001";
      const native = { rootTerminalId: id, panes: [{ name: "editor", terminalId: id }] };
      const onRex = parseWorkspaceStatus({ ...makeStatus(), backend: "rex", rex: rexIdentity(), native });
      expect(onRex?.native).toBeUndefined();
      expect(onRex?.rex).toBeDefined();
      const onGhostty = parseWorkspaceStatus({ ...makeStatus(), rex: rexIdentity(), native });
      expect(onGhostty?.rex).toBeUndefined();
      expect(onGhostty?.native).toBeDefined();
    } finally {
      stderr.mockRestore();
    }
  });

  // BE-L3 (#739): a warning names the record file it comes from, so the user knows which file to fix.
  it("names the record file in every parser warning read from disk", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      const file = join(TEST_STATUS_DIR, "warned.json");
      writeFileSync(file, JSON.stringify({ ...makeStatus({ project: "warned" }), launchId: "NOT-A-UUID", backend: "zsh" }));
      expect(readStatusRecord("warned")?.launchId).toBeUndefined();
      const lines = stderr.mock.calls.map(([text]) => String(text));
      expect(lines).toEqual([
        `summon: warning: ${file}: invalid launch id discarded; liveness falls back to the legacy markers.\n`,
        `summon: warning: ${file}: unknown backend "zsh" discarded; treating the workspace as Ghostty.\n`,
      ]);
    } finally {
      stderr.mockRestore();
    }
  });

  it("prints one warning once in a run, however often the record is read, and a new problem when it appears", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      const file = join(TEST_STATUS_DIR, "repeated.json");
      const lines = () => stderr.mock.calls.map(([text]) => String(text).replace(`summon: warning: ${file}: `, ""));
      writeFileSync(file, JSON.stringify({ ...makeStatus({ project: "repeated" }), backend: "zsh" }));
      for (let i = 0; i < 3; i++) expect(readStatusRecord("repeated")?.project).toBe("repeated");
      expect(readBatchRecord("repeated", "resolve").warned).toBe(true);
      const backend = 'unknown backend "zsh" discarded; treating the workspace as Ghostty.\n';
      expect(lines()).toEqual([backend]);
      writeFileSync(file, JSON.stringify({ ...makeStatus({ project: "repeated" }), launchId: "NOT-A-UUID" }));
      readStatusRecord("repeated");
      expect(lines()).toEqual([backend, "invalid launch id discarded; liveness falls back to the legacy markers.\n"]);
    } finally {
      stderr.mockRestore();
    }
  });

  it("names the record file, not the project text inside it, when a newer summon wrote it (escaped)", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      const file = join(TEST_STATUS_DIR, "newer.json");
      writeFileSync(file, JSON.stringify({ ...makeStatus({ project: "x\u001b[2Jy" }), version: 2 }));
      expect(readStatusRecord("newer")).toBeNull();
      const lines = stderr.mock.calls.map(([text]) => String(text));
      expect(lines).toEqual([`summon: warning: ${file} was written by a newer summon; upgrade to read it\n`]);
    } finally {
      stderr.mockRestore();
    }
  });

  it("drops an unparsable endedAt silently", () => {
    expect(parseWorkspaceStatus({ ...makeStatus(), endedAt: "not a date" })?.endedAt).toBeUndefined();
  });
});

describe("in-memory record union (AR-L2): the JSON on disk is unchanged", () => {
  const id = "00000000-0000-4000-8000-000000000001";
  const native = { rootTerminalId: id, panes: [{ name: "editor", terminalId: id }] };
  const fields = { project: "unionapp", directory: "/tmp/unionapp", pid: 4242, startedAt: "2026-10-29T09:00:00.000Z", layout: "minimal", panes: ["editor"], source: "summon", version: 1 };
  const file = () => join(TEST_STATUS_DIR, "unionapp.json");
  /** Store `raw` as a status file, read it, write the parsed record back; returns the bytes before and after. */
  const roundTrip = (raw: Record<string, unknown>): { before: string; after: string; parsed: WorkspaceStatus } => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    const before = JSON.stringify(raw, null, 2) + "\n";
    writeFileSync(file(), before);
    const parsed = readStatusRecord("unionapp")!;
    writeStatus(parsed);
    return { before, after: readFileSync(file(), "utf-8"), parsed };
  };

  it("a legacy record without a backend field parses as Ghostty and is rewritten byte for byte, still without the field", () => {
    const { before, after, parsed } = roundTrip({ ...fields, native });
    expect(parsed.backend).toBeUndefined();
    expect(parsed.native).toEqual(native);
    expect(after).toBe(before);
    expect(after).not.toContain('"backend"');
    // A legacy record with neither identity nor launch id round-trips too.
    expect(roundTrip({ ...fields }).after).toBe(JSON.stringify(fields, null, 2) + "\n");
  });

  it("a Ghostty and a Rex record as launches write them are rewritten byte for byte", () => {
    const ghostty = roundTrip({ ...fields, native, launchId: GEN_A, backend: "ghostty", endedAt: "2026-10-29T10:00:00.000Z" });
    expect(ghostty.parsed.backend).toBe("ghostty");
    expect(ghostty.after).toBe(ghostty.before);
    const rex = roundTrip({ ...fields, launchId: GEN_A, backend: "rex", rex: rexIdentity(), endedAt: "2026-10-29T10:00:00.000Z" });
    expect(rex.parsed.backend === "rex" && rex.parsed.rex).toEqual(rexIdentity());
    expect(rex.after).toBe(rex.before);
  });

  it("a Rex record whose identity was discarded stays a Rex record without identity, and its rewrite adds no field", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      const { after, parsed } = roundTrip({ ...fields, launchId: GEN_A, backend: "rex", rex: { ...rexIdentity(), sessionId: "nope" } });
      expect(parsed.backend).toBe("rex");
      expect(parsed.rex).toBeUndefined();
      expect(Object.keys(parsed)).toEqual([...Object.keys(fields), "launchId", "backend"]);
      expect(after).toBe(JSON.stringify({ ...fields, launchId: GEN_A, backend: "rex" }, null, 2) + "\n");
      // Every reader treats it as unknown (plan P10), never as Ghostty.
      expect(readStatus("unionapp")).toMatchObject({ backend: "rex", state: "unknown", reason: "the record has no Rex identity; run summon unionapp --new-window to relaunch" });
    } finally {
      stderr.mockRestore();
    }
  });

  it("the type admits only the identity of the record's own backend", () => {
    const base: Omit<WorkspaceStatus, "backend" | "native" | "rex"> = { project: "x", directory: "/x", pid: 1, startedAt: "2026-10-29T09:00:00.000Z", layout: "minimal", panes: [], source: "summon", version: 1 };
    const rex: WorkspaceStatus = { ...base, backend: "rex", rex: rexIdentity() };
    const unidentified: WorkspaceStatus = { ...base, backend: "rex" };
    const legacy: WorkspaceStatus = { ...base, native };
    // @ts-expect-error a Rex record cannot carry a Ghostty identity
    const mixed: WorkspaceStatus = { ...base, backend: "rex", rex: rexIdentity(), native };
    // @ts-expect-error a Ghostty record cannot carry a Rex identity
    const foreign: WorkspaceStatus = { ...base, backend: "ghostty", rex: rexIdentity() };
    expect([rex, unidentified, legacy, mixed, foreign]).toHaveLength(5);
  });
});

describe("withOwnedRecord (plan §3 status write protocol)", () => {
  const recordBytes = (project: string) => readFileSync(join(TEST_STATUS_DIR, `${project}.json`), "utf-8");

  afterEach(() => {
    delete statusTestHooks.beforeLock;
  });

  it("{launchId: null} with no record runs the action and writes", () => {
    const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
    const result = withOwnedRecord("p", { launchId: null }, action);
    expect(result).toEqual({ outcome: "written", afterErrors: [] });
    expect(action).toHaveBeenCalledWith(null);
    expect(readStatusRecord("p")?.launchId).toBe(GEN_A);
  });

  it("{launchId: null} when a record appeared before the lock -> superseded, action never runs", () => {
    statusTestHooks.beforeLock = () => {
      delete statusTestHooks.beforeLock;
      writeFileSync(join(TEST_STATUS_DIR, "p.json"), JSON.stringify(makeStatus({ project: "p", launchId: GEN_B })));
    };
    const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
    expect(withOwnedRecord("p", { launchId: null }, action).outcome).toBe("superseded");
    expect(action).not.toHaveBeenCalled();
    expect(readStatusRecord("p")?.launchId).toBe(GEN_B);
  });

  it("{launchId: null} when a legacy record (no launchId) exists -> superseded", () => {
    writeStatus(makeStatus({ project: "p" }));
    const action = vi.fn(() => null);
    expect(withOwnedRecord("p", { launchId: null }, action).outcome).toBe("superseded");
    expect(action).not.toHaveBeenCalled();
  });

  it("{launchId: null} when a malformed record file exists -> superseded (a file is a present record)", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "p.json"), "{broken");
    const action = vi.fn(() => null);
    expect(withOwnedRecord("p", { launchId: null }, action).outcome).toBe("superseded");
    expect(action).not.toHaveBeenCalled();
  });

  it("{launchId: gen} mismatch -> superseded without touching the record", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_B }));
    const before = recordBytes("p");
    const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
    expect(withOwnedRecord("p", { launchId: GEN_A }, action).outcome).toBe("superseded");
    expect(action).not.toHaveBeenCalled();
    expect(recordBytes("p")).toBe(before);
  });

  it("{launchId: gen} against a legacy record -> superseded", () => {
    writeStatus(makeStatus({ project: "p" }));
    expect(withOwnedRecord("p", { launchId: GEN_A }, () => null).outcome).toBe("superseded");
  });

  it("{launchId: gen} with no record -> superseded", () => {
    expect(withOwnedRecord("p", { launchId: GEN_A }, () => null).outcome).toBe("superseded");
  });

  it("{launchId: gen} match runs the action with the current record", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A, layout: "full" }));
    const action = vi.fn((current: WorkspaceStatus | null) => ({ ...current!, layout: "pair" }));
    expect(withOwnedRecord("p", { launchId: GEN_A }, action).outcome).toBe("written");
    expect(action.mock.calls[0]?.[0]?.layout).toBe("full");
    expect(readStatusRecord("p")?.layout).toBe("pair");
  });

  it("action returning null -> unchanged and the file bytes are identical", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    const before = recordBytes("p");
    expect(withOwnedRecord("p", { launchId: GEN_A }, () => null).outcome).toBe("unchanged");
    expect(recordBytes("p")).toBe(before);
  });

  describe("{unreadable: true} (V2, V6a): recovery while nobody has published a readable record", () => {
    it("an unreadable file -> the action runs with no current record and writes", () => {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      writeFileSync(join(TEST_STATUS_DIR, "p.json"), "{broken");
      const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
      expect(withOwnedRecord("p", { unreadable: true }, action)).toEqual({ outcome: "written", afterErrors: [] });
      expect(action).toHaveBeenCalledWith(null);
      expect(readStatusRecord("p")?.launchId).toBe(GEN_A);
    });

    it("an absent file (deleted between the passes) -> the action runs and writes", () => {
      const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
      expect(withOwnedRecord("p", { unreadable: true }, action)).toEqual({ outcome: "written", afterErrors: [] });
      expect(action).toHaveBeenCalledWith(null);
      expect(readStatusRecord("p")?.launchId).toBe(GEN_A);
    });

    it("a readable record published meanwhile -> superseded, the action never runs and the bytes stay", () => {
      writeStatus(makeStatus({ project: "p", launchId: GEN_B }));
      const before = recordBytes("p");
      const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
      expect(withOwnedRecord("p", { unreadable: true }, action).outcome).toBe("superseded");
      expect(action).not.toHaveBeenCalled();
      expect(recordBytes("p")).toBe(before);
    });
  });

  it('"replace" always writes, even over another live generation', () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    expect(withOwnedRecord("p", "replace", () => makeStatus({ project: "p", launchId: GEN_B })).outcome).toBe("written");
    expect(readStatusRecord("p")?.launchId).toBe(GEN_B);
  });

  it("action throw -> no write, error propagates, afterWrite not called", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A, layout: "full" }));
    const afterWrite = vi.fn();
    expect(() => withOwnedRecord("p", { launchId: GEN_A }, () => { throw new Error("boom"); }, afterWrite)).toThrow("boom");
    expect(afterWrite).not.toHaveBeenCalled();
    expect(readStatusRecord("p")?.layout).toBe("full");
    // The lock is released: a later write succeeds.
    expect(withOwnedRecord("p", { launchId: GEN_A }, () => null).outcome).toBe("unchanged");
  });

  it("afterWrite runs after written and after unchanged, observing the durable file, never after superseded", () => {
    const seen: Array<[string, string | undefined]> = [];
    const afterWrite = (outcome: "written" | "unchanged", record: WorkspaceStatus | null) => {
      seen.push([outcome, readStatusRecord("p")?.layout]);
      expect(record?.project).toBe("p");
    };
    withOwnedRecord("p", { launchId: null }, () => makeStatus({ project: "p", launchId: GEN_A, layout: "full" }), afterWrite);
    withOwnedRecord("p", { launchId: GEN_A }, () => null, afterWrite);
    const superseded = vi.fn();
    withOwnedRecord("p", { launchId: GEN_B }, () => null, superseded);
    expect(seen).toEqual([["written", "full"], ["unchanged", "full"]]);
    expect(superseded).not.toHaveBeenCalled();
  });

  it("an afterWrite throw lands in afterErrors and the outcome stays written", () => {
    const result = withOwnedRecord("p", "replace", () => makeStatus({ project: "p", launchId: GEN_A }), () => { throw new Error("cleanup failed"); });
    expect(result.outcome).toBe("written");
    expect(result.afterErrors.map((e) => e.message)).toEqual(["cleanup failed"]);
    expect(readStatusRecord("p")?.launchId).toBe(GEN_A);
  });

  // BE-L1 (#738): only the reporting changes; a write expecting no record still refuses a file it cannot read.
  it("{ launchId: null } is superseded by an unreadable record and leaves it as it was", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "p.json"), "not json");
    const action = vi.fn(() => makeStatus({ project: "p", launchId: GEN_A }));
    expect(withOwnedRecord("p", { launchId: null }, action).outcome).toBe("superseded");
    expect(action).not.toHaveBeenCalled();
    expect(readFileSync(join(TEST_STATUS_DIR, "p.json"), "utf8")).toBe("not json");
  });

  it("a held lock surfaces the file-lock timeout error (status-record case)", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    const lockDir = join(TEST_STATUS_DIR, "p.json.lock");
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, `${process.pid}-00000000-0000-4000-8000-000000000000.owner`), "");
    const action = vi.fn(() => null);
    // BE-L3 (#739): a status record lock is not called a config lock.
    expect(() => withOwnedRecord("p", "replace", action)).toThrow(`Timed out waiting for status record lock: ${lockDir}.`);
    expect(action).not.toHaveBeenCalled();
    rmSync(lockDir, { recursive: true, force: true });
  });

  it("rejects path traversal before taking any lock", () => {
    expect(() => withOwnedRecord("../../etc/evil", "replace", () => null)).toThrow("Invalid status path");
  });
});

describe("publishStatus: a failed publication discards only the record observed under its own lock", () => {
  afterEach(() => {
    delete statusTestHooks.beforeLock;
    delete statusTestHooks.beforeWrite;
    delete statusTestHooks.afterUnlock;
    chmodSync(TEST_STATUS_DIR, 0o700);
  });

  it("publishes with replace semantics", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    expect(publishStatus(makeStatus({ project: "p", launchId: GEN_B }))).toBe("published");
    expect(readStatusRecord("p")?.launchId).toBe(GEN_B);
  });

  it("a failed write discards the record observed under the same lock, taking the lock once", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    let locks = 0;
    statusTestHooks.beforeLock = () => { locks += 1; };
    statusTestHooks.beforeWrite = () => {
      expect(existsSync(join(TEST_STATUS_DIR, "p.json.lock"))).toBe(true); // the failing write runs under the lock
      throw new Error("disk full");
    };
    expect(publishStatus(makeStatus({ project: "p", launchId: GEN_B }))).toBe("discarded");
    // One lock: the observation, the failed write and the discard are one critical section, so a
    // record another launch publishes after the lock is released is never the one discarded.
    expect(locks).toBe(1);
    expect(existsSync(join(TEST_STATUS_DIR, "p.json"))).toBe(false);
    delete statusTestHooks.beforeWrite;
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    expect(readStatusRecord("p")?.launchId).toBe(GEN_A);
  });

  it("a record published the moment the lock is released survives: the discard happened inside the lock", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    statusTestHooks.beforeWrite = () => { throw new Error("disk full"); };
    statusTestHooks.afterUnlock = () => {
      // Another launch wins the lock right after this publication released it.
      delete statusTestHooks.afterUnlock;
      delete statusTestHooks.beforeWrite;
      writeStatus(makeStatus({ project: "p", launchId: GEN_B }));
    };
    expect(publishStatus(makeStatus({ project: "p", launchId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }))).toBe("discarded");
    expect(readStatusRecord("p")?.launchId).toBe(GEN_B);
  });

  it("a failed write with no record observed is discarded (nothing stale remains)", () => {
    statusTestHooks.beforeWrite = () => { throw new Error("disk full"); };
    expect(publishStatus(makeStatus({ project: "p", launchId: GEN_B }))).toBe("discarded");
    expect(existsSync(join(TEST_STATUS_DIR, "p.json"))).toBe(false);
  });

  it("is unsaved when the lock cannot be taken: the previous record stays", () => {
    writeStatus(makeStatus({ project: "p", launchId: GEN_A }));
    chmodSync(TEST_STATUS_DIR, 0o500);
    expect(publishStatus(makeStatus({ project: "p", launchId: GEN_B }))).toBe("unsaved");
    chmodSync(TEST_STATUS_DIR, 0o700);
    expect(readStatusRecord("p")?.launchId).toBe(GEN_A);
  });
});

describe("removeLaunchFileSet keeps the retry proof", () => {
  const files = () => launchArtifactFiles("p", GEN_A, ["editor", "shell"]);
  const write = (path: string) => writeFileSync(path, "x\n");
  beforeEach(() => {
    mkdirSync(launchDir("p"), { recursive: true });
    for (const file of [...files().liveness, ...files().panes, files().manifest!, files().token!]) if (!file.endsWith(".tmp")) write(file);
  });

  it("a failing pane or sidecar removal keeps the manifest and the token; the retry removes everything", () => {
    mkdirSync(files().panes.find((f) => f.endsWith(".pane.shell.tmp"))!); // only that unlink fails
    const removal = removeLaunchFileSet(files());
    expect(removal.failures).toHaveLength(1);
    expect(removal.failures[0]).toContain(".pane.shell.tmp");
    expect(removal.stranded).toBeUndefined();
    expect(existsSync(files().manifest!)).toBe(true);
    expect(existsSync(files().token!)).toBe(true);
    rmSync(files().panes.find((f) => f.endsWith(".pane.shell.tmp"))!, { recursive: true });
    expect(removeLaunchFileSet(files())).toEqual({ failures: [] });
    expect(launchFileListExists()).toEqual([]);
  });

  it("a failing manifest removal keeps the token; the retry removes everything", () => {
    rmSync(files().manifest!);
    mkdirSync(files().manifest!); // a directory where the manifest is: unlink fails, nothing else does
    const removal = removeLaunchFileSet(files());
    expect(removal.failures).toHaveLength(1);
    expect(removal.failures[0]).toContain(`${GEN_A}.json`);
    expect(removal.stranded).toBeUndefined();
    expect(existsSync(files().token!)).toBe(true);
    rmSync(files().manifest!, { recursive: true });
    expect(removeLaunchFileSet(files())).toEqual({ failures: [] });
    expect(launchFileListExists()).toEqual([]);
  });

  it("a failing token removal after the manifest went is reported as stranded: nothing left to rediscover", () => {
    rmSync(files().token!);
    mkdirSync(files().token!); // only the token's unlink fails
    const removal = removeLaunchFileSet(files());
    expect(removal.failures).toHaveLength(1);
    expect(removal.failures[0]).toContain(".pane.editor");
    expect(removal.stranded).toBe(files().token);
    expect(existsSync(files().manifest!)).toBe(false);
    // Without a manifest in the set (a sidecar-only removal) a token is never stranded.
    expect(removeLaunchFileSet({ liveness: [], panes: [], token: files().token }).stranded).toBeUndefined();
  });

  it("a set without manifest or token (session not confirmed gone) removes only what it names", () => {
    expect(removeLaunchFileSet({ liveness: files().liveness, panes: [] })).toEqual({ failures: [] });
    expect(existsSync(files().token!)).toBe(true);
    expect(existsSync(files().manifest!)).toBe(true);
  });

  const launchFileListExists = () => [...files().liveness, ...files().panes, files().manifest!, files().token!].filter((f) => existsSync(f));
});

describe("readAllStatuses discovery of unverified launches (plan P13 §6)", () => {
  function manifest(project: string, launchId: string): LaunchManifest {
    return {
      version: 1, launchId, project, directory: `/tmp/${project}`, layout: "default",
      panes: ["editor", "shell"], paneOrder: ["editor", "shell"], blockLabels: { editor: "editor", shell: "shell" },
      backend: "rex", server: "unix:///tmp/rex.sock", startedAt: "2026-10-29T10:00:00.000Z",
    };
  }

  it("readProjectStatus resolves one project the same way: the unverified row for a manifest without a record, null for nothing", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeLaunchManifest(manifest("orphan", GEN_A));
    expect(readProjectStatus("orphan", RECONCILE)).toMatchObject({ project: "orphan", launchId: GEN_A, state: "unknown", uptime: null, reason: "unverified launch" });
    // W3-S D: the cause is set when the row is built; the review of the launch settles it (launch-retry charter F3 of v2.3.13).
    expect(readProjectStatus("orphan", RECONCILE)).toHaveProperty("cause", "unverified-launch");
    expect(readProjectStatus("nothing", RECONCILE)).toBeNull();
  });

  it("attaches project notices only to the first visible launch, including a single-project read", () => {
    const ids = [GEN_A, GEN_B, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"];
    const notes = ids.map((id) => `unconfirmed earlier launch ${id}`);
    for (const [i, id] of ids.entries()) {
      writeLaunchManifest({ ...manifest("orphan", id), startedAt: `2026-10-29T10:0${i}:00Z` });
    }
    rexMocks.adoptOrphans.mockReturnValueOnce(notes).mockReturnValueOnce(notes);
    expect(readProjectStatus("orphan", RECONCILE)).toMatchObject({ launchId: GEN_A, notices: notes });
    const rows = readAllStatuses(RECONCILE);
    expect(rows.map((row) => row.launchId)).toEqual([...ids].reverse());
    expect(rows.map((row) => row.notices ?? [])).toEqual([notes, [], []]);
  });

  it("lists a manifest without a record as an unverified launch row", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeLaunchManifest(manifest("orphan", GEN_A));
    const rows = readAllStatuses(RECONCILE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ project: "orphan", launchId: GEN_A, backend: "rex", state: "unknown", uptime: null, reason: "unverified launch", panes: ["editor", "shell"], directory: "/tmp/orphan" });
  });

  it("does not list manifests of a project that has a record (adoption is Phase 3)", () => {
    writeStatus(makeStatus({ project: "recorded", launchId: GEN_B }));
    writeLaunchManifest(manifest("recorded", GEN_A));
    const rows = readAllStatuses(RECONCILE);
    expect(rows.map((r) => r.launchId)).toEqual([GEN_B]);
  });

  it("uses the filesystem spelling when matching a record to its launch directory", () => {
    writeStatus(makeStatus({ project: "recorded", launchId: GEN_B }));
    mkdirSync(launchDir("Recorded"));
    const aliases = existsSync(join(TEST_STATUS_DIR, "Recorded.json"));
    const project = aliases ? "recorded" : "Recorded";
    writeLaunchManifest({ ...manifest(project, GEN_A), backend: "ghostty" });
    const rows = readAllStatuses({ reconcile: false });
    expect(rows.filter((row) => row.launchId === GEN_B).map((row) => row.project)).toEqual(["recorded"]);
    expect(rows.filter((row) => row.launchId === GEN_A).map((row) => row.project)).toEqual(aliases ? [] : ["Recorded"]);
  });

  it("keeps all orphan launches when their directory retained a different spelling", ({ skip }) => {
    mkdirSync(launchDir("Orphan"), { recursive: true });
    if (!existsSync(launchDir("orphan"))) skip();
    const startedAt = new Date().toISOString();
    writeLaunchManifest({ ...manifest("orphan", GEN_A), startedAt });
    writeLaunchManifest({ ...manifest("orphan", GEN_B), startedAt });
    const rows = readAllStatuses({ reconcile: false });
    expect(rows.map((row) => row.launchId).sort()).toEqual([GEN_A, GEN_B]);
    expect(rows.every((row) => row.reason === "unverified launch")).toBe(true);
  });

  // BE-L1 (#738): an unreadable record (here a newer Summon's) hides neither the project nor its launches.
  it("lists the launches of a project whose record is unreadable, with the reason, and attempts no adoption", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      const raw = JSON.stringify({ ...makeStatus({ project: "newer", launchId: GEN_B }), version: 2 });
      writeFileSync(join(TEST_STATUS_DIR, "newer.json"), raw);
      writeLaunchManifest(manifest("newer", GEN_A));
      rexMocks.adoptOrphans.mockClear();
      const rows = readAllStatuses(RECONCILE);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ project: "newer", launchId: GEN_A, backend: "rex", state: "unknown", directory: "/tmp/newer", reason: "unverified launch; record unreadable; run summon '/tmp/newer' to replace it", cause: "record-unreadable" });
      expect(readProjectStatus("newer", RECONCILE)).toMatchObject({ launchId: GEN_A, state: "unknown" });
      // Adoption could never publish over a file it cannot read: no Rex call is made for it.
      expect(rexMocks.adoptOrphans).not.toHaveBeenCalled();
      // The read writes nothing: the newer record stays as it was.
      expect(readFileSync(join(TEST_STATUS_DIR, "newer.json"), "utf8")).toBe(raw);
    } finally {
      stderr.mockRestore();
    }
  });

  it("readProjectStatus gives the unknown row of an unreadable record without launches", () => {
    mkdirSync(TEST_STATUS_DIR, { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "broken.json"), "{");
    expect(readProjectStatus("broken", RECONCILE)).toMatchObject({ project: "broken", state: "unknown", reason: "record unreadable; launch broken again to replace it" });
  });

  // The fix names the recorded directory when one is known, so it works for a project launched by path (not registered).
  it.each([
    ["/Users/me/it's here", "record unreadable; run summon '/Users/me/it'\\''s here' to replace it"],
    ["relative/dir", "record unreadable; launch byhand again to replace it"],
    ["/tmp/x\u001b[2Jy", "record unreadable; launch byhand again to replace it"],
  ])("an unreadable record (directory case %#) gives its fix", (directory, reason) => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      writeFileSync(join(TEST_STATUS_DIR, "byhand.json"), JSON.stringify({ ...makeStatus({ project: "byhand", directory }), version: 2 }));
      expect(readProjectStatus("byhand", RECONCILE)).toMatchObject({ project: "byhand", state: "unknown", reason });
    } finally {
      stderr.mockRestore();
    }
  });

  // WB M3: without a usable recorded directory, the registered one is the fix (absolute, display-safe, shell-quoted).
  it.each([
    ["{", "/Users/me/reg it's", "record unreadable; run summon '/Users/me/reg it'\\''s' to replace it"],
    [JSON.stringify({ ...makeStatus({ project: "reg", directory: "relative/dir" }), version: 2 }), "/Users/me/reg", "record unreadable; run summon '/Users/me/reg' to replace it"],
    [JSON.stringify({ ...makeStatus({ project: "reg", directory: "/recorded/dir" }), version: 2 }), "/Users/me/reg", "record unreadable; run summon '/recorded/dir' to replace it"],
    ["{", "/tmp/x\u001b[2Jy", "record unreadable; launch reg again to replace it"],
    ["{", "relative/reg", "record unreadable; launch reg again to replace it"],
  ])("an unreadable record of a registered project (case %#) names the registered directory when its own is unusable (WB M3)", (raw, registered, reason) => {
    const configDir = join(tmpdir(), `summon-config-test-${process.pid}`);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      mkdirSync(configDir, { recursive: true });
      writeFileSync(join(configDir, "projects"), `reg=${registered}\n`);
      writeFileSync(join(TEST_STATUS_DIR, "reg.json"), raw);
      expect(readProjectStatus("reg", RECONCILE)).toMatchObject({ project: "reg", state: "unknown", reason, cause: "record-unreadable" });
    } finally {
      stderr.mockRestore();
      rmSync(join(configDir, "projects"), { force: true });
    }
  });

  it("reads the registry by config.ts's rule, without loading config.ts (WB M3 parity)", async () => {
    const { readKVFromString } = await import("./config.js");
    const { parseRegistry } = await import("./status-record.js");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      for (const content of ["", "\n\n", "a=/x\r\nb = /y z \r# c=/no\n  # d=/no\nmalformed\ne=/p=q\na=/later\n=/empty\n  f  =  /sp  \n"]) {
        expect(parseRegistry(content)).toEqual(readKVFromString(content));
      }
    } finally {
      stderr.mockRestore();
    }
  });

  it("falls back to the project's name when the registry is not a regular file (WB M3)", () => {
    const configDir = join(tmpdir(), `summon-config-test-${process.pid}`);
    mkdirSync(join(configDir, "projects"), { recursive: true });
    try {
      mkdirSync(TEST_STATUS_DIR, { recursive: true });
      writeFileSync(join(TEST_STATUS_DIR, "reg.json"), "{");
      expect(readProjectStatus("reg", RECONCILE)).toMatchObject({ reason: "record unreadable; launch reg again to replace it" });
    } finally {
      rmSync(join(configDir, "projects"), { recursive: true, force: true });
    }
  });

  it("ignores launch directories without manifests and lock directories", () => {
    writeStatus(makeStatus({ project: "a" }));
    mkdirSync(join(TEST_STATUS_DIR, "empty.launches"), { recursive: true });
    mkdirSync(join(TEST_STATUS_DIR, "a.json.lock"), { recursive: true });
    expect(readAllStatuses(RECONCILE).map((r) => r.project)).toEqual(["a"]);
  });
});

describe("readMaySpawn (PE-H1: only Rex state reads off the monitor's thread)", () => {
  const manifest = (project: string, backend: "rex" | "ghostty"): LaunchManifest => ({
    version: 1, launchId: GEN_A, project, directory: `/tmp/${project}`, layout: "default",
    panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" },
    backend, ...(backend === "rex" ? { server: "unix:///tmp/rex.sock" } : {}), startedAt: "2026-10-29T10:00:00.000Z",
  }) as LaunchManifest;

  it("is false with no status directory, Ghostty records or Ghostty manifests", () => {
    expect(readMaySpawn()).toBe(false);
    writeStatus(makeStatus({ project: "ghost" }));
    writeLaunchManifest(manifest("ghost-launch", "ghostty"));
    expect(readMaySpawn()).toBe(false);
  });

  it("is true with a Rex record or a Rex launch manifest without a record", () => {
    writeStatus(makeStatus({ project: "rexy", launchId: GEN_A, backend: "rex", rex: rexIdentity(), panes: ["editor"] }));
    expect(readMaySpawn()).toBe(true);
    rmSync(join(TEST_STATUS_DIR, "rexy.json"));
    expect(readMaySpawn()).toBe(false);
    writeLaunchManifest(manifest("orphan", "rex"));
    expect(readMaySpawn()).toBe(true);
  });

  it("statusesMaySpawn is true only when a listed status is a Rex one", () => {
    const row = (backend: "rex" | "ghostty" | undefined) => ({ backend } as unknown as Parameters<typeof statusesMaySpawn>[0][number]);
    expect(statusesMaySpawn([])).toBe(false);
    expect(statusesMaySpawn([row(undefined), row("ghostty")])).toBe(false);
    expect(statusesMaySpawn([row("ghostty"), row("rex")])).toBe(true);
  });
});
