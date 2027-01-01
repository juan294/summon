import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, rmSync, writeFileSync, existsSync, readFileSync, utimesSync, readdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The stranded-token test makes one unlink fail with the BSD user-immutable flag. Linux has no
// `chflags` (its `chattr +i` needs root), so it runs only where the command exists.
const HAS_CHFLAGS = spawnSync("chflags", ["nouchg", "/nonexistent-summon-probe"], { stdio: "ignore" }).error === undefined;

const tmpHome = mkdtempSync(join(tmpdir(), "summon-rex-launch-"));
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
vi.mock("../../paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../paths.js")>();
  const configDir = join(tmpHome, ".config", "summon");
  return { ...actual, CONFIG_DIR: configDir, STATUS_DIR: join(configDir, "status") };
});

const { launchArtifactPaths, launchArtifactFiles, readLaunchManifest, writeLaunchManifest, listLaunchManifests } = await import("../../launch-identity.js");
const { readStatusRecord, withOwnedRecord, removeLaunchFileSet, statusTestHooks, launchLockFile, LAUNCH_LOCK_STALE_MS } = await import("../../status-record.js");
const { withFileLock, STALE_LOCK_MS } = await import("../../file-lock.js");
const { STATUS_DIR } = await import("../../paths.js");
const { createWorkspace, forgetEndedLaunch, unusableLaunches, unverifiedAdvice, unverifiedLaunchRefusal, minimizePanes, floatBounds, readPaneFile, readPaneMapping, waitForToken, adoptOrphans, adoptOrphansForLaunch, awaitInterruptedLaunch, awaitDiedLauncher, awaitOrphanedCreate, orphanedCreate, planAdoption, adoptionPreview, previewAdoptionForLaunch, realRunReports, refreshPaneMapping, paneMappingAdditions, maybeSwitchToExisting, keptSession, showWorkspace, showRecordedWorkspace, strandedTokenNotice } = await import("./launch.js");
const { selectInApp } = await import("./app.js");
const { recordedSessionState, sessionListings, sessionState } = await import("./status.js");
const { writingRoutine } = await import("../../ui/output.js");
type LaunchModule = typeof import("./launch.js");
type CreateContext = Parameters<LaunchModule["createWorkspace"]>[2];
type AdoptDeps = Parameters<LaunchModule["adoptOrphans"]>[1];
const { buildSessionCreateRequest } = await import("./layout.js");
const { planLayout, getPreset } = await import("../../layout.js");
type RexCli = import("./cli.js").RexCli;
type RexResult = import("./types.js").RexResult;
type LaunchManifest = import("../../launch-identity.js").LaunchManifest;
type RexWorkspaceStatus = import("../../status-record.js").RexWorkspaceStatus;
type UnidentifiedRexWorkspaceStatus = import("../../status-record.js").UnidentifiedRexWorkspaceStatus;
type GhosttyWorkspaceStatus = import("../../status-record.js").GhosttyWorkspaceStatus;

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const ID2 = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
const SERVER = "unix:///mock/server.sock";
const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
const WINDOW = "window:0000aaaa-0000-0000-0000-000000000002";
const blockId = (n: number) => `block:0000aaaa-0000-0000-0000-0000000000${n.toString().padStart(2, "0")}`;
const CLIENT = { client_id: "client:app", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Studio" } };

function fullBuild() {
  const plan = planLayout({ editor: "vim", ...getPreset("full") });
  return buildSessionCreateRequest({ layout: { kind: "traditional", plan }, targetDir: "/Users/me/code/chapa", project: "chapa", launchId: ID, loginShell: "/bin/zsh" });
}

function manifestFor(launchId = ID, overrides: Partial<LaunchManifest> = {}): LaunchManifest {
  const build = fullBuild();
  return {
    version: 1,
    launchId,
    project: "chapa",
    directory: "/Users/me/code/chapa",
    layout: "full",
    panes: ["editor", "sidebar", "editor-2", "right-1", "shell"],
    paneOrder: build.paneOrder,
    blockLabels: build.labels,
    backend: "rex",
    server: SERVER,
    startedAt: "2026-10-29T10:00:00.000Z",
    ...overrides,
  };
}

/** D6: the markers a running root shell writes before its receipt (this test process stands in for it). */
function bootstrapped(launchId: string): void {
  const paths = launchArtifactPaths("chapa", launchId);
  mkdirSync(paths.dir, { recursive: true });
  writeFileSync(paths.pid, `${process.pid}\n`);
  writeFileSync(paths.active, `${launchId}\n`);
}

function writePane(launchId: string, name: string, sessionId: string, block: string, opts: { tmp?: boolean; raw?: string } = {}): void {
  const paths = launchArtifactPaths("chapa", launchId);
  mkdirSync(paths.dir, { recursive: true });
  const target = opts.tmp ? paths.pane(name).tmp : paths.pane(name).file;
  writeFileSync(target, opts.raw ?? `${sessionId}\n${block}\n`);
}

function ok(op: RexResult["op"], json: unknown): RexResult {
  return { ok: true, op, stdout: JSON.stringify(json), json };
}
function fail(op: RexResult["op"], kind: import("./types.js").RexFailureKind, outcome: import("./types.js").RexOutcome, reason = `${kind} failure`): RexResult {
  return { ok: false, op, kind, outcome, reason, raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
}

type Answer = (argv: readonly string[], input: string | undefined, nth: number) => RexResult;
interface Recorded { op: string; argv: string[]; input?: string; timeoutMs?: number; autostart?: boolean; server: string }

function fakeCli(answers: Partial<Record<RexResult["op"], Answer>>, server = SERVER): RexCli & { calls: Recorded[] } {
  const calls: Recorded[] = [];
  const counts = new Map<string, number>();
  return {
    binary: "/mock/rex",
    server,
    calls,
    call(op, argv, opts = {}) {
      const nth = (counts.get(op) ?? 0) + 1;
      counts.set(op, nth);
      calls.push({ op, argv: [...argv], server, ...opts });
      const answer = answers[op];
      if (!answer) throw new Error(`unexpected rex op ${op} ${argv.join(" ")}`);
      return answer(argv, opts.input, nth);
    },
  };
}

function viewJson(blockIds: string[], extra: Record<string, unknown> = {}) {
  return { session_id: SESSION, label: "chapa", revision: 3, windows: [{ window_id: WINDOW, label: "[chapa]", layers: [{ layer_id: "layer:1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: blockIds.map((id) => ({ block_id: id, host_id: "host-1" })) }] }], ...extra };
}

const createdJson = { session_id: SESSION, initial_windows: [{ window_id: WINDOW, block_ids: [1, 2, 3, 4, 5].map(blockId), revision: 1 }] };

function fakeClock() {
  let now = 0;
  const sleeps: number[] = [];
  return { now: () => now, sleep: async (ms: number) => { sleeps.push(ms); now += ms; }, sleeps, advance: (ms: number) => { now += ms; } };
}

function ctxFor(cli: RexCli, extra: Partial<CreateContext> = {}): CreateContext {
  return {
    cli,
    hostId: "host-1",
    newWindow: false,
    app: { discover: () => "/Applications/Rex Beta.app", open: vi.fn(() => true) },
    clock: fakeClock(),
    tokenTimeoutMs: 8000,
    clientTimeoutMs: 8000,
    intervalMs: 250,
    ...extra,
  };
}

beforeEach(() => {
  rmSync(STATUS_DIR, { recursive: true, force: true });
  mkdirSync(STATUS_DIR, { recursive: true });
  delete statusTestHooks.beforeLock;
});
afterEach(() => {
  delete statusTestHooks.beforeLock;
});

describe("readPaneFile / readPaneMapping / waitForToken", () => {
  it("reads two validated lines, reports absent and malformed, and never deletes a .tmp", () => {
    const paths = launchArtifactPaths("chapa", ID);
    expect(readPaneFile(paths.pane("editor").file)).toBe("absent");
    writePane(ID, "editor", SESSION, blockId(1), { tmp: true });
    expect(readPaneFile(paths.pane("editor").file)).toBe("absent");
    expect(existsSync(paths.pane("editor").tmp)).toBe(true);
    writePane(ID, "editor", SESSION, blockId(1));
    expect(readPaneFile(paths.pane("editor").file)).toEqual({ sessionId: SESSION, blockId: blockId(1) });
    writePane(ID, "shell", SESSION, blockId(2), { raw: "garbage\n" });
    expect(readPaneFile(paths.pane("shell").file)).toBe("malformed");
    writePane(ID, "sidebar", "session:nope", blockId(3), { raw: `${SESSION}\n` });
    expect(readPaneFile(paths.pane("sidebar").file)).toBe("malformed");
  });

  it("maps pane names to their own block ids and classifies missing, malformed and foreign files", () => {
    const manifest = manifestFor();
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID, "shell", SESSION, blockId(4));
    writePane(ID, "sidebar", "session:0000bbbb-0000-0000-0000-000000000009", blockId(5));
    writePane(ID, "right-1", SESSION, blockId(3), { raw: "x" });
    const mapping = readPaneMapping(manifest, { sessionId: SESSION, blockId: blockId(1) });
    expect([...mapping.blocks]).toEqual([["editor", blockId(1)], ["shell", blockId(4)]]);
    expect(mapping.missing).toEqual(["editor-2"]);
    expect(mapping.malformed).toEqual(["right-1"]);
    expect(mapping.foreign).toEqual(["sidebar"]);
  });

  it("retries a block-only root inside the token wait when the first server lookup fails", async () => {
    writePane(ID, "editor", "", blockId(1));
    const lookup = vi.fn().mockReturnValueOnce(undefined).mockReturnValue(SESSION);
    const token = await waitForToken(launchArtifactPaths("chapa", ID), "editor", { timeoutMs: 1000, intervalMs: 250, clock: fakeClock() }, lookup);
    expect(token).toEqual({ sessionId: SESSION, blockId: blockId(1) });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("waits for the root pane file with the injected clock and gives up at the deadline", async () => {
    const paths = launchArtifactPaths("chapa", ID);
    const clock = fakeClock();
    const later = waitForToken(paths, "editor", { timeoutMs: 8000, intervalMs: 250, clock });
    const pending = await Promise.race([later.then(() => "done"), Promise.resolve("pending")]);
    expect(pending).toBe("pending");
    writePane(ID, "editor", SESSION, blockId(1));
    expect(await later).toEqual({ sessionId: SESSION, blockId: blockId(1) });
    const gaveUp = await waitForToken(paths, "shell", { timeoutMs: 1000, intervalMs: 250, clock });
    expect(gaveUp).toBe("absent");
  });
});

describe("createWorkspace", () => {
  it.each([
    ["confirmed", "host-1", ID, ID],
    ["host changed", "host-2", ID, null],
    ["instance changed", "host-1", ID2, null],
    ["malformed", "host-1", "unknown", null],
    ["timeout", "", "", null],
  ] as const)("checks the origin once after recording the direct create, before app selection (%s)", async (_, host, current, expected) => {
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      whoami: () => {
        expect(readLaunchManifest("chapa", ID)?.session).toBe(SESSION);
        return host ? ok("whoami", { host_id: host, instance_id: current }) : fail("whoami", "timeout", "none");
      },
      "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
      "do-select": () => ok("do-select", {}),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { instanceId: ID }));
    expect(outcome).toMatchObject({ kind: "created", ids: { originInstanceId: expected, sessionId: SESSION } });
    expect(cli.calls.map(c => c.op)).toEqual(["ls", "session-create", "whoami", "client-ls", "do-select"]);
    expect(cli.calls[2]).toMatchObject({ server: SERVER, timeoutMs: 1000, graceMs: 0 });
    expect(readLaunchManifest("chapa", ID)).not.toHaveProperty("originInstanceId");
  });

  it.each(["tcp://example.test:4444", "https://example.test"])("omits a local origin on %s", async server => {
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
      "do-select": () => ok("do-select", {}),
    }, server);
    const outcome = await createWorkspace(manifestFor(ID, { server }), fullBuild().request, ctxFor(cli, { instanceId: ID }));
    expect(outcome.kind).toBe("created");
    expect(outcome).not.toHaveProperty("ids.originInstanceId");
  });

  it("writes the manifest before session.create, maps block_ids through paneOrder and selects in the newest app", async () => {
    const order: string[] = [];
    const cli = fakeCli({
      "ls": () => {
        order.push(`ls:${existsSync(launchArtifactPaths("chapa", ID).manifest)}`);
        return ok("ls", { sessions: [] });
      },
      "session-create": (_argv, input) => {
        order.push(`create:${existsSync(launchArtifactPaths("chapa", ID).manifest)}`);
        expect(JSON.parse(input!)).toEqual(fullBuild().request);
        return ok("session-create", createdJson);
      },
      "client-ls": () => ok("client-ls", { clients: [CLIENT, { ...CLIENT, client_id: "client:older", connected_at: "2026-10-29T07:00:00Z" }] }),
      "do-select": () => ok("do-select", {}),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
    expect(order).toEqual(["ls:false", "create:true"]);
    expect(readLaunchManifest("chapa", ID)).toEqual(manifestFor(ID, { session: SESSION }));
    expect(outcome.kind).toBe("created");
    if (outcome.kind !== "created") return;
    expect(outcome.clientId).toBe("client:app");
    expect(outcome.ids).toEqual({
      sessionId: SESSION,
      windowId: WINDOW,
      rootBlockId: blockId(1),
      hostId: "host-1",
      blocks: [
        { name: "editor", blockId: blockId(1), label: "editor · vim" },
        { name: "editor-2", blockId: blockId(2), label: "editor · vim" },
        { name: "right-1", blockId: blockId(3), label: "editor · vim" },
        { name: "shell", blockId: blockId(4), label: "shell" },
        { name: "sidebar", blockId: blockId(5), label: "sidebar · lazygit" },
      ],
      unverified: [],
    });
    expect(outcome.notices).toEqual(["Several Rex apps are connected; using Studio (client:app), not client:older"]);
    const create = cli.calls.find((c) => c.op === "session-create")!;
    expect(create).toMatchObject({ argv: ["api", "call", "session.create", "-"], timeoutMs: 10_000, autostart: true });
    const select = cli.calls.find((c) => c.op === "do-select")!;
    expect(select.argv).toEqual(["-C", "client:app", "do", "session.select", `session_id=${SESSION}`, `window_id=${WINDOW}`, "--json"]);
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-create", "client-ls", "do-select"]);
    expect(readStatusRecord("chapa")).toBeNull();
  });

  it("shows the new session in the next app when the newest one refuses, and says why (known issue S3)", async () => {
    const refused = "Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.";
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      "client-ls": () => ok("client-ls", { clients: [CLIENT, { ...CLIENT, client_id: "client:older", connected_at: "2026-10-29T07:00:00Z" }] }),
      "do-select": (argv) => argv[1] === "client:app" ? fail("do-select", "failed", "unknown", refused) : ok("do-select", {}),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
    expect(outcome).toMatchObject({ kind: "created", clientId: "client:older", notices: [`Several Rex apps are connected; using Studio (client:older), not client:app (${refused})`] });
  });

  it("records only the display panes from a creation answer", async () => {
    const manifest = manifestFor(ID, { panes: ["editor"], paneOrder: ["editor", "sidebar"], blockLabels: { editor: "editor · vim", sidebar: "sidebar" } });
    const answer = { session_id: SESSION, initial_windows: [{ window_id: WINDOW, block_ids: [blockId(1), blockId(2)], revision: 1 }] };
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": () => ok("session-create", answer), "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => ok("do-select", {}) });
    const outcome = await createWorkspace(manifest, fullBuild().request, ctxFor(cli));
    expect(outcome.kind).toBe("created");
    if (outcome.kind !== "created") return;
    expect(outcome.ids.blocks).toEqual([{ name: "editor", blockId: blockId(1), label: "editor · vim" }]);
    expect(outcome.ids.rootBlockId).toBe(blockId(1));
  });

  it("inside Rex it prefers the app attached to the caller's session from one listing", async () => {
    const attached = { ...CLIENT, client_id: "client:attached", connected_at: "2026-10-29T07:00:00Z", session_ids: ["session:caller"] };
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      "client-ls": () => ok("client-ls", { clients: [CLIENT, attached] }),
      "do-select": () => ok("do-select", {}),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { callerSession: "session:caller" }));
    expect(outcome).toMatchObject({ kind: "created", clientId: "client:attached", notices: [] });
    expect(cli.calls.filter((c) => c.op === "client-ls").map((c) => JSON.parse(c.input!))).toEqual([{ kinds: ["app"] }]);
  });

  it("inside Rex it shows the session in another connected app when the attached one refuses, and says why (charter F1 of v2.3.6)", async () => {
    const refused = "Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.";
    const attached = { ...CLIENT, client_id: "client:attached", connected_at: "2026-10-29T07:00:00Z", session_ids: ["session:caller"] };
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      "client-ls": () => ok("client-ls", { clients: [CLIENT, attached] }),
      "do-select": (argv) => argv[1] === "client:attached" ? fail("do-select", "failed", "unknown", refused) : ok("do-select", {}),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { callerSession: "session:caller" }));
    expect(outcome).toMatchObject({ kind: "created", clientId: "client:app", notices: [`Several Rex apps are connected; using Studio (client:app), not client:attached (${refused})`] });
    expect(cli.calls.filter((c) => c.op === "do-select").map((c) => c.argv[1])).toEqual(["client:attached", "client:app"]);
  });

  it("--new-window creates the session, selects it in the current window and says so (P9 fallback); no client.window.new", async () => {
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
      "do-select": () => ok("do-select", {}),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { newWindow: true }));
    expect(outcome.kind).toBe("created");
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-create", "client-ls", "do-select"]);
    expect(outcome.notices).toEqual(["Rex shows [chapa] in the current window; --new-window opens a new session, not a new window"]);
  });

  // Sessions-tabs charter F14 (v2.3.13): one listing is never the proof that nothing was made.
  it("a create that Rex answered with its own error is unknown when only the second listing shows its session", async () => {
    let listed = 0;
    const made = { session_id: SESSION, label: "chapa" };
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: ++listed > 2 ? [made] : [] }), // before the create, then twice after it
      "session-create": () => fail("session-create", "rejected", "unknown", "internal error"),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
    expect(outcome.kind).toBe("unknown");
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  it("a session of the project's name that was there before is not taken for the one of a create that Rex refused", async () => {
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-create": () => fail("session-create", "rejected", "unknown", "internal error"),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { newWindow: true }));
    expect(outcome).toMatchObject({ kind: "failed", reason: "internal error" });
    expect(listLaunchManifests("chapa")).toEqual([]);
  });

  it("a rejected create is failed with the server's reason and creates nothing further", async () => {
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [] }),
      "session-create": () => fail("session-create", "rejected", "rolled-back", "bad_request: layout: split needs before and after"),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
    expect(outcome).toMatchObject({ kind: "failed", reason: "bad_request: layout: split needs before and after" });
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-create"]);
  });

  it("BE-M1: a definitely failed create (rolled-back or none) removes its manifest under the status lock; nothing is left to report", async () => {
    for (const outcome of ["rolled-back", "none"] as const) {
      const locks: string[] = [];
      statusTestHooks.beforeLock = () => { locks.push("lock"); };
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": () => fail("session-create", outcome === "none" ? "unreachable" : "rejected", outcome, "boom"),
      });
      const result = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(result, outcome).toMatchObject({ kind: "failed", notices: [] });
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest), outcome).toBe(false);
      expect(listLaunchManifests("chapa"), outcome).toEqual([]);
      expect(locks, outcome).toEqual(["lock"]);
      delete statusTestHooks.beforeLock;
    }
  });

  it("BE-M1: a failed removal is reported as a notice, never hidden, and the launch still fails with the server's reason", async () => {
    const rejected = () => fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": () => fail("session-create", "rejected", "rolled-back", "boom") });
    // The status lock cannot be taken.
    statusTestHooks.beforeLock = () => { throw new Error("lock busy"); };
    const locked = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(rejected()));
    delete statusTestHooks.beforeLock;
    expect(locked).toMatchObject({ kind: "failed", reason: "boom", notices: [`could not remove the files of failed launch ${ID}: lock busy; summon clean chapa --orphans names it`] });
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    rmSync(launchArtifactPaths("chapa", ID).dir, { recursive: true, force: true });

    // The manifest cannot be removed (read-only launches directory).
    const paths = launchArtifactPaths("chapa", ID);
    statusTestHooks.beforeLock = () => { chmodSync(paths.dir, 0o500); };
    try {
      const stuck = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(rejected()));
      expect(stuck).toMatchObject({ kind: "failed", reason: "boom" });
      expect(stuck.notices).toHaveLength(1);
      expect(stuck.notices[0]).toMatch(new RegExp(`^could not remove the files of failed launch ${ID}: .*${ID}\\.json: .*EACCES.*; summon clean chapa --orphans names it$`));
      expect(existsSync(paths.manifest)).toBe(true);
    } finally {
      delete statusTestHooks.beforeLock;
      chmodSync(paths.dir, 0o700);
    }
  });

  it("an unreachable server (outcome none) is failed with the hint", async () => {
    const cli = fakeCli({
      "ls": () => fail("ls", "unreachable", "none"),
      "session-create": () => ({ ...fail("session-create", "unreachable", "none", "dial unix: connect: no such file"), hint: "Open the Rex app and retry, or run summon doctor." }),
    });
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
    expect(outcome).toMatchObject({ kind: "failed", reason: "dial unix: connect: no such file", failure: { hint: "Open the Rex app and retry, or run summon doctor." } });
  });

  describe("unknown outcome and the token", () => {
    const timeoutCreate = () => fail("session-create", "timeout", "unknown", "rex did not answer in time");

    it("adopts the session from the pane files (scrambled order, scrambled view labels) and never trusts position", async () => {
      // Pane files map names to blocks in an order that differs from paneOrder and from block_ids.
      writePane(ID, "sidebar", SESSION, blockId(1));
      writePane(ID, "shell", SESSION, blockId(2));
      writePane(ID, "editor", SESSION, blockId(3));
      writePane(ID, "right-1", SESSION, blockId(4));
      writePane(ID, "editor-2", SESSION, blockId(5));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "session-view": () => ok("session-view", viewJson([5, 4, 3, 2, 1].map(blockId))),
        "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
        "do-select": () => ok("do-select", {}),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { instanceId: ID }));
      expect(outcome.kind).toBe("created");
      if (outcome.kind !== "created") return;
      expect(outcome.ids).not.toHaveProperty("originInstanceId");
      expect(outcome.ids.rootBlockId).toBe(blockId(3));
      expect(outcome.ids.windowId).toBe(WINDOW);
      expect(Object.fromEntries(outcome.ids.blocks.map((b) => [b.name, b.blockId]))).toEqual({ sidebar: blockId(1), shell: blockId(2), editor: blockId(3), "right-1": blockId(4), "editor-2": blockId(5) });
      expect(outcome.ids.unverified).toEqual([]);
      expect(cli.calls.find((c) => c.op === "session-view")!.input).toBe(JSON.stringify({ session_id: SESSION }));
    });

    it("recovers a lost reply from preview.23 files with only a block ID", async () => {
      writePane(ID, "editor", "", blockId(1));
      writePane(ID, "sidebar", "", blockId(5));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "block-inspect": (argv) => ok("block-inspect", { session_id: SESSION, block: { block_id: argv.find((word) => word.startsWith("block:")) } }),
        "session-view": () => ok("session-view", viewJson([blockId(1), blockId(5)])),
        "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
        "do-select": () => ok("do-select", {}),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome).toMatchObject({ kind: "created", ids: { sessionId: SESSION, rootBlockId: blockId(1), blocks: [
        { name: "editor", blockId: blockId(1) }, { name: "sidebar", blockId: blockId(5) },
      ] } });
    });

    it("a missing pane file leaves that pane unverified; keeps known ids even when their block is already absent from the view", async () => {
      writePane(ID, "editor", SESSION, blockId(1));
      writePane(ID, "sidebar", SESSION, blockId(5));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "session-view": () => ok("session-view", viewJson([blockId(5)])), // root block already closed
        "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
        "do-select": () => ok("do-select", {}),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome.kind).toBe("created");
      if (outcome.kind !== "created") return;
      expect(outcome.ids.rootBlockId).toBe(blockId(1));
      expect(outcome.ids.blocks.map((b) => b.name)).toEqual(["editor", "sidebar"]);
      expect(outcome.ids.unverified).toEqual(["editor-2", "right-1", "shell"]);
      expect(outcome.notices).toContain("3 panes are unverified (editor-2, right-1, shell)");
    });

    it("all pane-file blocks already absent from the view is still adopted with every known id (liveness classifies it)", async () => {
      writePane(ID, "editor", SESSION, blockId(1));
      writePane(ID, "sidebar", SESSION, blockId(5));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "session-view": () => ok("session-view", viewJson(["block:0000aaaa-0000-0000-0000-000000000099"])),
        "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
        "do-select": () => ok("do-select", {}),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome.kind).toBe("created");
      if (outcome.kind !== "created") return;
      expect(outcome.ids.blocks.map((b) => b.blockId)).toEqual([blockId(1), blockId(5)]);
      expect(outcome.ids.windowId).toBe(WINDOW);
    });

    it("no token within the deadline is unknown, listing the sessions that appeared since the pre-create listing", async () => {
      const cli = fakeCli({
        "ls": (_argv, _input, nth) => ok("ls", { sessions: nth === 1 ? [{ session_id: "session:old", label: "chapa" }] : [{ session_id: "session:old", label: "chapa" }, { session_id: SESSION, label: "chapa" }, { session_id: "session:other", label: "other" }] }),
        "session-create": timeoutCreate,
      });
      const clock = fakeClock();
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { clock }));
      expect(outcome).toEqual({ kind: "unknown", reason: "rex did not answer in time; no pane file confirmed the session within 8 s", candidates: [SESSION], notices: [] });
      expect(clock.sleeps.length).toBeGreaterThan(0);
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    });

    it("a .tmp-only token is absent and is not deleted; a failed pre-create listing leaves candidates unlisted", async () => {
      writePane(ID, "editor", SESSION, blockId(1), { tmp: true });
      const cli = fakeCli({ "ls": () => fail("ls", "failed", "none"), "session-create": timeoutCreate });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome).toMatchObject({ kind: "unknown", candidates: "unlisted" });
      expect(existsSync(launchArtifactPaths("chapa", ID).pane("editor").tmp)).toBe(true);
    });

    it.each([true, false])("keeps a token unconfirmed when the labels match but the session does not (empty %s)", async empty => {
      writePane(ID, "editor", SESSION, blockId(1));
      const cli = fakeCli({
        ls: () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "session-view": () => ok("session-view", viewJson(empty ? [] : [blockId(1)], { session_id: RECORDED })),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome).toMatchObject({ kind: "unknown", reason: expect.stringContaining("session.view failed") });
      expect(readLaunchManifest("chapa", ID)).not.toBeNull();
      expect(cli.calls.filter(c => c.op === "session-create")).toHaveLength(1);
    });

    it("a token naming a session with another label or window label is unknown", async () => {
      writePane(ID, "editor", SESSION, blockId(1));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "session-view": () => ok("session-view", viewJson([blockId(1)], { label: "someone\u202e-else" })),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome).toMatchObject({ kind: "unknown", reason: expect.stringContaining(`token named an unexpected session (${SESSION}, label "someone\\u202e-else")`) });
    });

    it("a foreign or malformed pane file beside the token is unknown", async () => {
      writePane(ID, "editor", SESSION, blockId(1));
      writePane(ID, "shell", "session:0000bbbb-0000-0000-0000-000000000009", blockId(2));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": timeoutCreate,
        "session-view": () => ok("session-view", viewJson([blockId(1), blockId(2)])),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome).toMatchObject({ kind: "unknown", reason: expect.stringContaining("pane files do not belong to the confirmed session") });
    });

    it("a view failure after the token is unknown", async () => {
      writePane(ID, "editor", SESSION, blockId(1));
      const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": timeoutCreate, "session-view": () => fail("session-view", "unreachable", "none") });
      expect(await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli))).toMatchObject({ kind: "unknown" });
    });

    it("a create answer with the wrong block count goes through the token path instead of trusting positions", async () => {
      writePane(ID, "editor", SESSION, blockId(1));
      writePane(ID, "editor-2", SESSION, blockId(2));
      writePane(ID, "right-1", SESSION, blockId(3));
      writePane(ID, "shell", SESSION, blockId(4));
      writePane(ID, "sidebar", SESSION, blockId(5));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": () => ok("session-create", { session_id: SESSION, initial_windows: [{ window_id: WINDOW, block_ids: [blockId(1), blockId(2)], revision: 1 }] }),
        "session-view": () => ok("session-view", viewJson([1, 2, 3, 4, 5].map(blockId))),
        "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
        "do-select": () => ok("do-select", {}),
      });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
      expect(outcome.kind).toBe("created");
      expect(cli.calls.map((c) => c.op)).toContain("session-view");
      // The answer named the session all the same.
      expect(readLaunchManifest("chapa", ID)?.session).toBe(SESSION);
    });
  });

  describe("client selection", () => {
    const created = () => ok("session-create", createdJson);

    it("opens the app when no client is connected and selects once one appears", async () => {
      const open = vi.fn(() => true);
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": created,
        "client-ls": (_argv, _input, nth) => ok("client-ls", { clients: nth >= 3 ? [CLIENT] : [] }),
        "do-select": () => ok("do-select", {}),
      });
      const progress = vi.fn();
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { app: { discover: () => "/Applications/Rex Beta.app", open }, progress }));
      expect(outcome.kind).toBe("created");
      expect(open).toHaveBeenCalledWith("/Applications/Rex Beta.app");
      // UX-M1: the progress line says the app is being opened; nothing about it becomes a notice.
      expect(progress).toHaveBeenCalledWith("Summoning chapa… opening the Rex app");
      expect(outcome.notices).toEqual([]);
    });

    it("does not report opening the app when one is already connected (UX-M1)", async () => {
      const progress = vi.fn();
      const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": created, "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => ok("do-select", {}) });
      await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { progress }));
      expect(progress).not.toHaveBeenCalled();
    });

    it("reports a failed listing without opening the app or losing the created workspace", async () => {
      const open = vi.fn(() => true);
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": created,
        "client-ls": () => fail("client-ls", "failed", "none", "boom"),
      });
      const result = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { app: { discover: () => "/Applications/Rex Beta.app", open } }));
      expect(result).toMatchObject({
        kind: "created-unselected",
        ids: { sessionId: SESSION },
        notices: ["Created in Rex but the Rex app clients cannot be listed (boom); run summon doctor, or run summon open chapa"],
      });
      expect(open).not.toHaveBeenCalled();
      expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-create", "client-ls"]);
    });

    it("names the listing failure when the app opens and the wait for its client ends failed (V6c)", async () => {
      const open = vi.fn(() => true);
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [] }),
        "session-create": created,
        "client-ls": (_argv, _input, nth) => nth === 1 ? ok("client-ls", { clients: [] }) : fail("client-ls", "failed", "none", "boom"),
      });
      const result = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli, { app: { discover: () => "/Applications/Rex Beta.app", open } }));
      expect(open).toHaveBeenCalledWith("/Applications/Rex Beta.app");
      expect(result).toMatchObject({
        kind: "created-unselected",
        ids: { sessionId: SESSION },
        notices: ["Created in Rex but the Rex app clients cannot be listed (boom); run summon doctor, or run summon open chapa"],
      });
      expect(cli.calls.map((c) => c.op)).not.toContain("do-select");
    });

    it("is created-unselected when no client appears in time, when the app bundle is missing, or when select fails", async () => {
      const noClient = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": created, "client-ls": () => ok("client-ls", { clients: [] }) });
      const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(noClient));
      expect(outcome).toMatchObject({ kind: "created-unselected", notices: [expect.stringContaining("no Rex app is connected")] });

      const noBundle = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": created, "client-ls": () => ok("client-ls", { clients: [] }) });
      const outcome2 = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(noBundle, { app: { discover: () => null, open: vi.fn(() => true) } }));
      expect(outcome2.kind).toBe("created-unselected");
      expect(noBundle.calls.filter((c) => c.op === "client-ls").length).toBe(1);

      const selectFails = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": created, "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => fail("do-select", "failed", "unknown", "select exploded") });
      const outcome3 = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(selectFails));
      expect(outcome3).toMatchObject({ kind: "created-unselected", notices: [expect.stringContaining("select exploded")] });
      if (outcome3.kind === "created-unselected") expect(outcome3.ids.sessionId).toBe(SESSION);
    });
  });
});

describe("selectInApp", () => {
  it("omits window_id when none is given", () => {
    const cli = fakeCli({ "do-select": () => ok("do-select", {}) });
    selectInApp(cli, "client:app", SESSION);
    expect(cli.calls[0]!.argv).toEqual(["-C", "client:app", "do", "session.select", `session_id=${SESSION}`, "--json"]);
  });
});

// --- adoptOrphans / refreshPaneMapping ---

function recordFor(launchId: string, overrides: Partial<RexWorkspaceStatus> = {}): RexWorkspaceStatus {
  return {
    project: "chapa", directory: "/Users/me/code/chapa", pid: 1, startedAt: "2026-10-29T09:00:00.000Z", layout: "full",
    panes: ["editor", "sidebar", "editor-2", "right-1", "shell"], source: "summon", version: 1, launchId, backend: "rex",
    rex: { server: SERVER, hostId: "host-1", sessionId: "session:0000cccc-0000-0000-0000-000000000001", windowId: "window:0000cccc-0000-0000-0000-000000000002", rootBlockId: blockId(9), blocks: [{ name: "editor", blockId: blockId(9), label: "editor · vim" }] },
    ...overrides,
  };
}

/** The session that `recordFor` records, and its live view: one window with the record's root block. */
const RECORDED = "session:0000cccc-0000-0000-0000-000000000001";
function recordedView(label = "[chapa]"): RexResult {
  return ok("session-view", { ...viewJson([blockId(9)]), session_id: RECORDED, windows: [{ window_id: "window:0000cccc-0000-0000-0000-000000000002", label, layers: [{ layer_id: "l", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: blockId(9) }] }] }] });
}

describe("origin of a fresh workspace before the first receipt", () => {
  const paths = launchArtifactPaths("chapa", ID);
  const receipt = paths.pane("editor").file;
  const setup = paths.paneSetup("editor");
  function observe(origin: string | null, answer: () => RexResult, server = SERVER, host = "host-1") {
    const record = recordFor(ID);
    record.rex.originInstanceId = origin;
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [{ session_id: RECORDED }] }),
      "session-view": () => {
        const view = viewJson([blockId(9)], { session_id: RECORDED });
        view.windows[0]!.layers[0]!.blocks[0]!.host_id = host;
        return ok("session-view", view);
      },
      whoami: answer,
    }, server);
    const state = recordedSessionState(cli, record, "chapa");
    return { ...state, probes: cli.calls.filter(call => call.op === "whoami") };
  }
  const never = () => { throw new Error("unexpected server probe"); };
  const current = (instance: string = ID2, host = "host-1") => () => ok("whoami", { host_id: host, instance_id: instance });
  beforeEach(() => writeLaunchManifest(manifestFor()));

  it("uses only the same live root, session, host and endpoint as evidence of a changed server instance", () => {
    writePane(ID, "sidebar", RECORDED, blockId(2));
    expect(observe(ID, current(ID))).toMatchObject({ state: "active", liveBlocks: ["editor"] });
    const restored = observe(ID, current());
    expect(restored).toMatchObject({ state: "restored", liveBlocks: ["editor"], reason: "restored by Rex after a server restart; run summon chapa to restart its commands" });
    expect(restored.probes).toMatchObject([{ server: SERVER, timeoutMs: 1000, graceMs: 0 }]);
    expect(observe(ID, never, "unix:///other")).toMatchObject({ state: "unknown", probes: [] });
    expect(observe(ID, never, SERVER, "other-host")).toMatchObject({ state: "unknown", probes: [] });
    expect(observe(ID, current(ID2, "other-host")).state).toBe("unknown");
    expect(observe(ID, current("malformed")).state).toBe("unknown");
    expect(observe(ID, () => fail("whoami", "timeout", "none"))).toMatchObject({ state: "unknown", reason: expect.stringContaining("summon status --once") });
    expect(observe(ID, current()).state).toBe("restored");
    expect(observe(null, never)).toMatchObject({ state: "unknown", probes: [], reason: expect.stringContaining("summon chapa --new-window") });
  });

  it("gives local startup, liveness, receipt and setup evidence priority, even for an unconfirmed create", () => {
    writeFileSync(paths.pid, String(process.pid));
    expect(observe(null, never).state).toBe("active");
    bootstrapped(ID);
    writePane(ID, "editor", RECORDED, blockId(9));
    expect(observe(ID, never).state).toBe("active");
    rmSync(paths.pid);
    rmSync(paths.active);
    expect(observe(null, never).state).toBe("restored");
    rmSync(receipt);
    writeFileSync(setup, "");
    expect(observe(ID, never).state).toBe("active");
    utimesSync(setup, 1, 1);
    expect(observe(ID, never).state).toBe("restored");
    rmSync(setup);
    expect(observe(ID, () => {
      writePane(ID, "editor", RECORDED, blockId(9));
      return fail("whoami", "timeout", "none");
    }).state).toBe("restored");
    rmSync(receipt);
    expect(observe(ID, () => { bootstrapped(ID); return current()(); }).state).toBe("active");
  });

  it.each([["receipt", receipt], ["root setup", setup], ["PID", paths.pid], ["active marker", paths.active]])("refuses abnormal %s files before and during the probe and accepts a subsequent repair", (_, file) => {
    const target = join(tmpHome, "normal-file");
    writeFileSync(target, "");
    for (const change of [
      () => symlinkSync(target, file),
      () => mkdirSync(file),
      () => execFileSync("mkfifo", [file]),
      () => writeFileSync(file, "", { mode: 0 }),
    ]) {
      change();
      expect(observe(ID, never)).toMatchObject({ state: "unknown", liveBlocks: ["editor"], probes: [] });
      rmSync(file, { recursive: true });
      expect(observe(ID, () => { change(); return current()(); }).state).toBe("unknown");
      rmSync(file, { recursive: true });
    }
    writePane(ID, "editor", RECORDED, blockId(9));
    expect(observe(ID, never).state).toBe("restored");
  });

  it("never treats an inaccessible or redirected launches directory as absent evidence", () => {
    chmodSync(paths.dir, 0);
    try { expect(observe(ID, never).state).toBe("unknown"); } finally { chmodSync(paths.dir, 0o700); }
    rmSync(paths.dir, { recursive: true });
    symlinkSync(tmpHome, paths.dir);
    expect(observe(ID, never).state).toBe("unknown");
  });
});

/** The same record with its Rex identity discarded (as the parser leaves an invalid one). */
function unidentified(record: RexWorkspaceStatus): UnidentifiedRexWorkspaceStatus {
  const { rex: _rex, ...rest } = record;
  return rest;
}

/** The same fields as a Ghostty record without the `backend` field (a legacy record). */
function ghosttyOf(record: RexWorkspaceStatus): GhosttyWorkspaceStatus {
  const { rex: _rex, backend: _backend, ...rest } = record;
  return rest;
}

function depsFor(clis: Record<string, RexCli>, extra: Partial<AdoptDeps> = {}): AdoptDeps {
  return {
    cliFor: (server) => {
      const cli = clis[server];
      if (!cli) throw new Error(`no cli for ${server}`);
      return cli;
    },
    ghosttyState: () => "stopped",
    // The tests never ask this Mac when it last slept: a lock is as old as its token says, unless a test gives a sleep.
    lastSleep: () => undefined,
    totalSleep: () => undefined,
    ...extra,
  };
}

describe("adoptOrphans (plan P13 late adoption)", () => {
  const liveView = (ids: string[]) => ok("session-view", viewJson(ids));

  it.each([true, false])("preserves the candidate until its view names its own session (foreign view empty %s)", empty => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    let foreign = true;
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => ok("session-view", viewJson(foreign && empty ? [] : [blockId(1)], { session_id: foreign ? RECORDED : SESSION })),
    });
    const adopt = () => adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(adopt().join(" ")).toContain("nothing adopted or removed");
    expect(readStatusRecord("chapa")).toBeNull();
    expect(readLaunchManifest("chapa", ID)).not.toBeNull();
    expect(existsSync(launchArtifactPaths("chapa", ID).pane("editor").file)).toBe(true);
    foreign = false;
    adopt();
    expect(readStatusRecord("chapa")?.rex?.sessionId).toBe(SESSION);
    expect(readStatusRecord("chapa")?.rex).not.toHaveProperty("originInstanceId");
  });

  it("adopts a confirmed orphan when no record exists, mapping panes from their own files", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID, "sidebar", SESSION, blockId(5));
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => liveView([blockId(1), blockId(5)]),
    });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    const record = readStatusRecord("chapa");
    expect(record).toMatchObject({ project: "chapa", launchId: ID, backend: "rex", layout: "full", panes: ["editor", "sidebar", "editor-2", "right-1", "shell"], directory: "/Users/me/code/chapa", startedAt: "2026-10-29T10:00:00.000Z" });
    expect(record!.rex).toEqual({ server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }, { name: "sidebar", blockId: blockId(5), label: "sidebar · lazygit" }] });
    expect(cli.calls.every((c) => c.server === SERVER)).toBe(true);
  });

  it("keeps a block-only receipt on lookup failure and adopts it when the server can identify the block", () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", "", blockId(1));
    let available = false;
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => liveView([blockId(1)]),
      "block-inspect": () => available
        ? ok("block-inspect", { session_id: SESSION, block: { block_id: blockId(1) } })
        : fail("block-inspect", "unreachable", "none"),
    });
    const deps = depsFor({ [SERVER]: cli });
    expect(adoptOrphans("chapa", deps).join(" ")).toContain("could not be verified");
    expect(readStatusRecord("chapa")).toBeNull();
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    available = true;
    expect(adoptOrphans("chapa", deps).join(" ")).toContain("adopted earlier launch");
    expect(readStatusRecord("chapa")?.rex?.sessionId).toBe(SESSION);
  });

  it("keeps an old block-only receipt whose block is gone while adopting another verified launch", () => {
    writeLaunchManifest(manifestFor(ID));
    writeLaunchManifest(manifestFor(ID2));
    writePane(ID, "editor", "", blockId(9));
    writePane(ID2, "editor", SESSION, blockId(1));
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => liveView([blockId(1)]),
      "block-inspect": () => fail("block-inspect", "not-found", "none", "session scope: no open block has ID"),
    });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices.join(" ")).toContain("adopted earlier launch " + ID2);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  it("adopts a session whose root block already closed; liveness will show it partial", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID, "sidebar", SESSION, blockId(5));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(5)]) });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices[0]).toContain("adopted earlier launch");
    expect(readStatusRecord("chapa")!.rex!.rootBlockId).toBe(blockId(1));
  });

  it("removes the files of an orphan whose session is gone, under the lock", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const paths = launchArtifactPaths("chapa", ID);
    writeFileSync(paths.pid, "1\n");
    writeFileSync(paths.active, `${ID}\n`);
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-view": () => fail("session-view", "not-found", "none", "session not found") });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    expect(existsSync(paths.manifest)).toBe(false);
    expect(existsSync(paths.pane("editor").file)).toBe(false);
    expect(existsSync(paths.pid)).toBe(false);
    expect(existsSync(paths.active)).toBe(false);
    expect(readStatusRecord("chapa")).toBeNull();
  });

  // BE-M1: a listing taken before the pane file was read may predate the session that file names.
  it("never removes a launch from a listing taken before its pane file named the session: it lists once more", () => {
    const listings = sessionListings();
    let sessions: Array<{ session_id: string; label: string }> = [];
    const cli = fakeCli({ "ls": () => ok("ls", { sessions }), "session-view": () => liveView([blockId(1)]) });
    // An earlier probe of this read lists the server before the other launch's session exists...
    expect(listings.of(cli)).toEqual({ ok: true, sessions: [] });
    // ...then that launch creates its session and its root pane writes the token.
    sessions = [{ session_id: SESSION, label: "chapa" }];
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { listings }));
    expect(notices.join(" ")).not.toContain("removed the files");
    expect(notices).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    expect(readStatusRecord("chapa")).toMatchObject({ launchId: ID, rex: { sessionId: SESSION, rootBlockId: blockId(1) } });
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    expect(existsSync(launchArtifactPaths("chapa", ID).pane("editor").file)).toBe(true);
    expect(cli.calls.filter((c) => c.op === "ls")).toHaveLength(2);
  });

  it("still removes a genuinely gone session in the same read, with one more listing; a present session costs no extra listing", () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const gone = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: gone }))).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(false);
    expect(gone.calls.filter((c) => c.op === "ls")).toHaveLength(2);
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const present = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    adoptOrphans("chapa", depsFor({ [SERVER]: present }));
    expect(present.calls.filter((c) => c.op === "ls")).toHaveLength(1);
  });

  // Review D3: the launch lock's own stale bound (5 min), not the 60 s default of short locks, decides "live".
  it("a launch lock held for 2 minutes by a live process still protects the launch (the launch lock's own stale bound)", () => {
    expect(LAUNCH_LOCK_STALE_MS).toBeGreaterThan(STALE_LOCK_MS + 60_000);
    const lockDir = `${launchLockFile("chapa")}.lock`;
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    mkdirSync(lockDir);
    const token = join(lockDir, `${process.pid}-${randomUUID()}.owner`);
    writeFileSync(token, "");
    const twoMinutesAgo = (Date.now() - 120_000) / 1000;
    utimesSync(token, twoMinutesAgo, twoMinutesAgo);
    try {
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli })).join(" ")).not.toContain("removed the files");
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    } finally {
      rmSync(lockDir, { recursive: true });
    }
  });

  it("removes nothing while the project's launch lock is live; an expired or dead lock allows the removal", () => {
    const lockDir = `${launchLockFile("chapa")}.lock`;
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const held = withFileLock(launchLockFile("chapa"), "launch", () => adoptOrphans("chapa", depsFor({ [SERVER]: cli })));
    expect(held.join(" ")).not.toContain("removed the files");
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    // Expired: this process's token, older than the launch lock's stale bound.
    mkdirSync(lockDir);
    const token = join(lockDir, `${process.pid}-${randomUUID()}.owner`);
    writeFileSync(token, "");
    const old = (Date.now() - LAUNCH_LOCK_STALE_MS - 60_000) / 1000;
    utimesSync(token, old, old);
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    rmSync(lockDir, { recursive: true });
    // Dead: a token whose process is gone.
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const deadPid = spawnSync("true").pid;
    mkdirSync(lockDir);
    writeFileSync(join(lockDir, `${deadPid}-${randomUUID()}.owner`), "");
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    rmSync(lockDir, { recursive: true });
  });

  // Known issue S4 of v2.3.7: the Mac slept for more than the lock's stale bound during a launch. Until that launch
  // continued and renewed its lock, a read took the lock as expired: it recorded the launch as an earlier launch, or
  // printed the `rex kill` hint for its session.
  describe("a launch lock whose age is mostly the Mac's sleep", () => {
    const lockDir = (): string => `${launchLockFile("chapa")}.lock`;
    const HOUR = 60 * 60_000;
    /** This process holds the launch lock and renewed it `agoMs` ago; returns that time. */
    function lockRenewed(agoMs: number, content = ""): number {
      mkdirSync(lockDir());
      const token = join(lockDir(), `${process.pid}-${randomUUID()}.owner`);
      writeFileSync(token, content);
      const at = Date.now() - agoMs;
      utimesSync(token, at / 1000, at / 1000);
      return at;
    }
    afterEach(() => rmSync(lockDir(), { recursive: true, force: true }));
    const inProgress = `earlier launch ${ID} of chapa: a launch of chapa is in progress; left in place`;
    const unconfirmed = `earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`;

    it("is held while the awake time since the renewal is within the bound: the launch is left alone", () => {
      writeLaunchManifest(manifestFor());
      const quiet = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      const renewed = lockRenewed(HOUR);
      // Asleep from 10 s after the renewal until 20 s ago.
      const lastSleep = () => ({ sleptAt: renewed + 10_000, wokeAt: Date.now() - 20_000 });
      // Before its root pane answered: a launch in progress, not one that never confirmed its session.
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: quiet }, { lastSleep }))).toEqual([inProgress]);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: quiet }))).toEqual([unconfirmed]);

      // Its session is not in the listing yet: its files stay (BE-M1). Read as expired, they are removed.
      writePane(ID, "editor", SESSION, blockId(1));
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: quiet }, { lastSleep }))).toEqual([]);
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);

      // A --new-window launch beside a live record: no `rex kill` hint for the session it is starting (charter F1 of v2.3.5).
      withOwnedRecord("chapa", "replace", () => recordFor(ID2));
      const both = fakeCli({
        ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: RECORDED, label: "chapa" }] }),
        "session-view": (_argv, input) => (JSON.parse(input!).session_id === SESSION ? liveView([blockId(1)]) : recordedView()),
      });
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: both }, { lastSleep }))).toEqual([]);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: both }))).toEqual([`extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`]);

      // The same lock without the sleep: the session that is not listed counts as gone.
      rmSync(join(STATUS_DIR, "chapa.json"));
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: quiet }))).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    });

    it("is expired when no sleep is known, or the Mac woke before the renewal", () => {
      writeLaunchManifest(manifestFor());
      const cli = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      const renewed = lockRenewed(HOUR);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep: () => undefined }))).toEqual([unconfirmed]);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep: () => ({ sleptAt: renewed - 2 * HOUR, wokeAt: renewed - HOUR }) }))).toEqual([unconfirmed]);
    });

    it("is expired once the awake time since the renewal passed the bound, before or after the sleep", () => {
      writeLaunchManifest(manifestFor());
      const cli = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      const renewed = lockRenewed(HOUR);
      // The Mac woke 6 minutes ago and the owner has not renewed since: it does not work any more.
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep: () => ({ sleptAt: renewed + 10_000, wokeAt: Date.now() - LAUNCH_LOCK_STALE_MS - 60_000 }) }))).toEqual([unconfirmed]);
      // The owner was already 4 minutes without a renewal when the Mac slept, and 2 more since it woke.
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep: () => ({ sleptAt: renewed + 4 * 60_000, wokeAt: Date.now() - 2 * 60_000 }) }))).toEqual([unconfirmed]);
    });

    // Known issue S4 of v2.3.8: several short sleeps, and the kernel reports only the last one. The owner's token holds
    // the Mac's total sleep when it renewed, so the sleep since then is the total now less that one, for any number of sleeps.
    it("counts every sleep since the renewal when the token holds the owner's total sleep", () => {
      writeLaunchManifest(manifestFor());
      const cli = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      lockRenewed(HOUR, "slept-ms=5000\n");
      // Three sleeps of 19 minutes; the kernel's last sleep holds only the third, so the old rule reads 39 awake minutes.
      const lastSleep = () => ({ sleptAt: Date.now() - 20 * 60_000, wokeAt: Date.now() - 60_000 });
      const threeSleeps = () => 5000 + 3 * 19 * 60_000;
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep, totalSleep: threeSleeps }))).toEqual([inProgress]);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep }))).toEqual([unconfirmed]);
      // One sleep of 50 minutes since the renewal: 10 awake minutes, past the bound.
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep, totalSleep: () => 5000 + 50 * 60_000 }))).toEqual([unconfirmed]);
    });

    it("keeps the last-sleep rule for an empty token, an unknown total now, or a total that does not fit the lock's age", () => {
      writeLaunchManifest(manifestFor());
      const cli = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      const renewed = lockRenewed(HOUR, "slept-ms=5000\n");
      const lastSleep = () => ({ sleptAt: renewed + 10_000, wokeAt: Date.now() - 20_000 });
      // The last sleep alone holds the lock; each total below is set aside, so that rule decides.
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep }))).toEqual([inProgress]);
      // Less sleep than the token says (another boot), and more sleep since the renewal than the lock's age (the clock changed).
      for (const totalSleep of [() => 4000, () => 5000 + 2 * HOUR]) {
        expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep, totalSleep }))).toEqual([inProgress]);
        expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { totalSleep }))).toEqual([unconfirmed]);
      }
      rmSync(lockDir(), { recursive: true, force: true });
      lockRenewed(HOUR);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { totalSleep: () => 5000 + 59 * 60_000 }))).toEqual([unconfirmed]);
    });

    it("asks for the last sleep only when the lock reads expired", () => {
      writeLaunchManifest(manifestFor());
      const cli = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      let asked = 0;
      const lastSleep = () => { asked++; return undefined; };
      const totalSleep = () => { asked++; return undefined; };
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep, totalSleep }))).toEqual([unconfirmed]);
      lockRenewed(60_000, "slept-ms=5\n");
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { lastSleep, totalSleep }))).toEqual([inProgress]);
      expect(asked).toBe(0);
    });
  });

  it("reports a removal that failed instead of claiming it, keeps the manifest, and removes everything on the retry", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const paths = launchArtifactPaths("chapa", ID);
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    chmodSync(paths.dir, 0o500);
    let notices: string[];
    try {
      notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    } finally {
      chmodSync(paths.dir, 0o700);
    }
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(new RegExp(`^could not remove the files of earlier launch ${ID} \\(its Rex session is gone\\): .*; summon clean chapa --orphans names it$`));
    expect(existsSync(paths.manifest)).toBe(true);
    expect(existsSync(paths.pane("editor").file)).toBe(true);
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    expect(existsSync(paths.manifest)).toBe(false);
    expect(existsSync(paths.pane("editor").file)).toBe(false);
  });

  it("for a launch, marks the gone-session cleanup routine (D1) and a failed removal not", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const paths = launchArtifactPaths("chapa", ID);
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    chmodSync(paths.dir, 0o500);
    let failed: ReturnType<typeof adoptOrphansForLaunch>["notices"];
    try {
      failed = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa").notices;
    } finally {
      chmodSync(paths.dir, 0o700);
    }
    expect(failed).toHaveLength(1);
    expect(failed[0]!.text).toMatch(/^could not remove the files of earlier launch /);
    expect(failed[0]!.routine).toBeUndefined();
    expect(adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa").notices).toEqual([{ text: `removed the files of earlier launch ${ID} (its Rex session is gone)`, routine: true, done: true }]);
  });

  it("a selective removal failure keeps the manifest and the root token (the session proof), so the retry verifies and finishes", async () => {
    writeLaunchManifest(manifestFor(ID, { panes: ["editor", "shell"], paneOrder: ["editor", "shell"] }));
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID, "shell", SESSION, blockId(4));
    const paths = launchArtifactPaths("chapa", ID);
    mkdirSync(paths.pane("shell").tmp); // only this unlink fails
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    const first = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(first[0]).toMatch(new RegExp(`^could not remove the files of earlier launch ${ID} \\(its Rex session is gone\\): .*pane\\.shell\\.tmp`));
    expect(existsSync(paths.pane("shell").file)).toBe(false);
    expect(existsSync(paths.pane("editor").file)).toBe(true);
    expect(existsSync(paths.manifest)).toBe(true);
    rmSync(paths.pane("shell").tmp, { recursive: true });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
    expect(existsSync(paths.pane("editor").file)).toBe(false);
    expect(existsSync(paths.manifest)).toBe(false);
  });

  it.skipIf(!HAS_CHFLAGS)("a root token that cannot be removed after the manifest went is named as inert with its rm command, and no review is promised", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const paths = launchArtifactPaths("chapa", ID);
    const token = paths.pane("editor").file;
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    execFileSync("chflags", ["uchg", token]); // macOS: the token stays readable, only its unlink fails (EPERM)
    let notices: string[];
    try {
      notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    } finally {
      execFileSync("chflags", ["nouchg", token]);
    }
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(`could not remove the files of earlier launch ${ID} (its Rex session is gone): the root pane file could not be removed after the manifest went (`);
    // The command is the last line, literally quoted, with nothing after it.
    expect(notices[0]).toMatch(/the file is inert and no review will find it\. Remove it with:\n {2}rm -f '[^\n]*'$/);
    expect(notices[0]!.split("\n").at(-1)).toBe(`  rm -f '${token}'`);
    expect(notices[0]).not.toContain("clean --orphans");
    expect(existsSync(paths.manifest)).toBe(false);
    expect(listLaunchManifests("chapa")).toEqual([]);
  });

  it("the recovery command is literal shell: run as printed, a path with substitutions, backticks and quotes removes exactly that file", () => {
    const dir = join(tmpHome, "weird $(echo pwned) `echo x` it's $HOME");
    mkdirSync(dir, { recursive: true });
    const token = join(dir, "token");
    writeFileSync(token, "x\n");
    const notice = strandedTokenNotice({ failures: [`${token}: EPERM`], stranded: token })!;
    expect(notice.command).toBe(`rm -f '${dir.replace(/'/g, "'\\''")}/token'`);
    execFileSync("sh", ["-c", notice.command], { cwd: tmpHome });
    expect(existsSync(token)).toBe(false);
    expect(existsSync(dir)).toBe(true);
    expect(strandedTokenNotice({ failures: ["x: y"] })).toBeUndefined();
  });

  // R2-S2 D1: the adoption's own write is not "another launch": a later launch whose session is gone is still removed.
  it("removes a later gone launch's files after adopting an earlier live one in the same pass", () => {
    const GONE_SESSION = "session:0000bbbb-0000-0000-0000-000000000009";
    writeLaunchManifest(manifestFor());
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID2, "editor", GONE_SESSION, blockId(2));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => ok("session-view", viewJson([blockId(1)])) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([
      `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
      `removed the files of earlier launch ${ID2} (its Rex session is gone)`,
    ]);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID);
    expect(existsSync(launchArtifactPaths("chapa", ID2).manifest)).toBe(false);
    expect(existsSync(launchArtifactPaths("chapa", ID2).pane("editor").file)).toBe(false);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  it("says nothing more was adopted or removed when a launch publishes after this pass removed a gone launch's files", () => {
    const GONE_SESSION = "session:0000bbbb-0000-0000-0000-000000000009";
    const ID3 = "2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f";
    writeLaunchManifest(manifestFor());
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
    writePane(ID, "editor", GONE_SESSION, blockId(2));
    writePane(ID2, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => ok("session-view", viewJson([blockId(1)])) });
    let locks = 0;
    // The first lock is the removal; before the second (the adoption's write) another launch publishes.
    statusTestHooks.beforeLock = () => { if (++locks === 2) writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(recordFor(ID3))); };
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([
      `removed the files of earlier launch ${ID} (its Rex session is gone)`,
      "another launch of chapa published meanwhile; nothing more adopted or removed",
    ]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(false);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID3);
  });

  it("still stops at a launch that publishes after the adoption's write, keeping the later launch's files", () => {
    const GONE_SESSION = "session:0000bbbb-0000-0000-0000-000000000009";
    const ID3 = "2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f";
    writeLaunchManifest(manifestFor());
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID2, "editor", GONE_SESSION, blockId(2));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => ok("session-view", viewJson([blockId(1)])) });
    let locks = 0;
    // The first lock is the adoption's write; before the second (the removal) another launch publishes.
    statusTestHooks.beforeLock = () => { if (++locks === 2) writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(recordFor(ID3))); };
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([
      `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
      "another launch of chapa published meanwhile; nothing more adopted or removed",
    ]);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID3);
    expect(existsSync(launchArtifactPaths("chapa", ID2).manifest)).toBe(true);
  });

  it("keeps the files when the record changed between the read and the lock (superseded)", async () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    statusTestHooks.beforeLock = () => { writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(recordFor(ID2))); };
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual(["another launch of chapa published meanwhile; nothing adopted or removed"]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  // BE-L1 (#738): an unreadable record (a newer Summon's, a hand edit) is never overwritten or treated as absent by a read,
  // and the notice says so instead of pointing at a concurrent launch that does not exist. W3-S O: it gives the same
  // replace hint as status, clean and focus (the recorded directory when the file has one).
  it.each([
    ["a newer Summon's record", JSON.stringify({ ...recordFor(ID2), version: 2 }), "run summon '/Users/me/code/chapa' to replace it"],
    ["a record that is not JSON", "{ not json", "launch chapa again to replace it"],
  ])("keeps the files and says the record is unreadable when it is %s", (_what, raw, hint) => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    mkdirSync(STATUS_DIR, { recursive: true });
    const recordFile = join(STATUS_DIR, "chapa.json");
    writeFileSync(recordFile, raw);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    let notices: string[];
    try {
      notices = adoptOrphans("chapa", depsFor({ [SERVER]: fakeCli({ "ls": () => ok("ls", { sessions: [] }) }) }));
    } finally {
      stderr.mockRestore();
    }
    expect(notices).toEqual([`chapa record unreadable; ${hint}; nothing adopted or removed until then`]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    expect(readFileSync(recordFile, "utf8")).toBe(raw);
  });

  it("abstains entirely when the current record's state is unknown", async () => {
    withOwnedRecord("chapa", "replace", () => recordFor(ID2));
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => fail("ls", "unreachable", "none", "server unreachable") });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual(["chapa could not be verified on unix:///mock/server.sock: server unreachable; nothing adopted or removed"]);
    expect(cli.calls.map((c) => c.op)).toEqual(["ls"]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  it("abstains for the whole call when any orphan lookup is unknown, even if another orphan is adoptable", async () => {
    writeLaunchManifest(manifestFor(ID, { startedAt: "2026-10-29T10:00:00.000Z" }));
    writePane(ID, "editor", SESSION, blockId(1));
    const otherServer = "unix:///other/server.sock";
    writeLaunchManifest(manifestFor(ID2, { server: otherServer, startedAt: "2026-10-29T11:00:00.000Z" }));
    writePane(ID2, "editor", "session:0000dddd-0000-0000-0000-000000000001", blockId(7));
    const good = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    const bad = fakeCli({ "ls": () => fail("ls", "unreachable", "none", "no socket") }, otherServer);
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: good, [otherServer]: bad }));
    expect(notices).toEqual([`earlier launch ${ID2} could not be verified on ${otherServer}: no socket; nothing adopted or removed`]);
    expect(readStatusRecord("chapa")).toBeNull();
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  it("records only display panes on adoption, so the published identity survives the record parser", async () => {
    // A command-less sidebar is in paneOrder (it has a block) but not in panes (it has no name).
    writeLaunchManifest(manifestFor(ID, { panes: ["editor"], paneOrder: ["editor", "sidebar"], blockLabels: { editor: "editor · vim", sidebar: "sidebar" } }));
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID, "sidebar", SESSION, blockId(2));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1), blockId(2)]) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    const record = readStatusRecord("chapa")!;
    expect(record.rex).toBeDefined();
    expect(record.rex!.blocks).toEqual([{ name: "editor", blockId: blockId(1), label: "editor · vim" }]);
  });

  it("refuses a Rex record without identity before any lookup (defense in depth against reader recursion)", async () => {
    withOwnedRecord("chapa", "replace", () => unidentified(recordFor(ID2)));
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({});
    const ghosttyState = vi.fn(() => "stopped" as const);
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { ghosttyState }))).toEqual(["chapa record has no Rex identity; nothing adopted or removed"]);
    expect(cli.calls).toEqual([]);
    expect(ghosttyState).not.toHaveBeenCalled();
  });

  it("abstains with a notice when a legacy record (no launchId) is present", async () => {
    withOwnedRecord("chapa", "replace", () => { const r = ghosttyOf(recordFor(ID)); delete r.launchId; return r; });
    writeLaunchManifest(manifestFor());
    const cli = fakeCli({});
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual(["chapa has a record from an older Summon; run summon chapa to replace it"]);
    // The launch path replaces that record, so it says nothing (D2); status and clean --orphans still say it.
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }), { forLaunch: true })).toEqual([]);
    expect(cli.calls).toEqual([]);
  });

  it("names an unconfirmed launch as in progress while the project's launch lock is live, never as never confirmed (WB L2)", () => {
    writeLaunchManifest(manifestFor());
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    const held = withFileLock(launchLockFile("chapa"), "launch", () => adoptOrphans("chapa", depsFor({ [SERVER]: cli })));
    expect(held).toEqual([`earlier launch ${ID} of chapa: a launch of chapa is in progress; left in place`]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    // The lock released: the same launch is reported as before.
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`]);
  });

  // R2 K5: a launch lock path that cannot be read keeps every file, as a live lock does, and status says why.
  it("names an unreadable launch lock, never a launch in progress, and adopts or removes nothing for it", () => {
    writeLaunchManifest(manifestFor());
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
    writePane(ID2, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    const lock = `${launchLockFile("chapa")}.lock`;
    writeFileSync(lock, "not a lock directory");
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([
      `earlier launch ${ID} of chapa: launch lock unreadable: ${lock}; left in place`,
      `earlier launch ${ID2} of chapa: launch lock unreadable: ${lock}; left in place`,
    ]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    expect(existsSync(launchArtifactPaths("chapa", ID2).manifest)).toBe(true);
    // Fixed: the gone session's files go, the unconfirmed launch is reported as before.
    rmSync(lock);
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([
      `earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`,
      `removed the files of earlier launch ${ID2} (its Rex session is gone)`,
    ]);
  });

  // Fourth recheck of v2.3.13 (launch-retry N6): the launch file says which session Rex made. A root pane file that names
  // another one made Summon adopt the workspace of another project, or take its own open session for gone.
  it.each([["open", true], ["closed", false]])("never follows a root pane file to another session than its launch file (that session is %s)", (_state, open) => {
    const other = "session:0000bbbb-0000-0000-0000-000000000009";
    writeLaunchManifest(manifestFor(ID, { session: SESSION }));
    for (const [i, name] of ["editor", "sidebar"].entries()) writePane(ID, name, other, blockId(i + 1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, ...(open ? [{ session_id: other, label: "other" }] : [])] }), "session-view": () => liveView([blockId(1), blockId(2)]) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa has pane files that do not belong to its session (editor, sidebar); summon clean chapa --orphans names it`]);
    expect(readLaunchManifest("chapa", ID)).not.toBeNull();
    expect(readStatusRecord("chapa")).toBeNull();
  });

  // Review of that repair: without `session` in the launch file (a lost answer, 2.3.12 or older, a restart), and for a
  // file that names only a block, Summon still followed the root pane's file into the other workspace.
  describe("a root pane file that leads to the workspace of another project", () => {
    const other = "session:0000bbbb-0000-0000-0000-000000000009";
    const names = (project: string, sessionId: string) => writeFileSync(join(STATUS_DIR, `${project}.json`), JSON.stringify(recordFor(ID2, { project, rex: { ...recordFor(ID2).rex, sessionId } })));
    const leads = (extra: Partial<LaunchManifest>, known: "record" | "launch file" | "nothing", line = other) => {
      writeLaunchManifest(manifestFor(ID, extra));
      writePane(ID, "editor", line, blockId(1));
      if (known === "record") names("other", other);
      if (known === "launch file") writeLaunchManifest(manifestFor(ID2, { project: "other", session: other }));
      return fakeCli({
        "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: other, label: "chapa" }] }),
        "session-view": () => liveView([blockId(1)]),
        "block-inspect": () => ok("block-inspect", { session_id: other, block: { block_id: blockId(1) } }),
      });
    };
    it.each<[string, Partial<LaunchManifest>, "record" | "launch file" | "nothing", string?]>([
      ["a launch without a known session", {}, "record"],
      ["the same, the other workspace has only its launch file", {}, "launch file"],
      ["a restart", { restarts: SESSION }, "record"],
      ["a restart, and nothing else names the other session", { restarts: SESSION }, "nothing"],
      ["a file that names only a block", { session: SESSION }, "record", ""],
      ["a file that names only a block, no known session", {}, "record", ""],
    ])("is never followed: %s", (_name, extra, known, line) => {
      const cli = leads(extra, known, line);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa has pane files that do not belong to its session (editor); summon clean chapa --orphans names it`]);
      expect(readLaunchManifest("chapa", ID)).not.toBeNull();
      expect(readStatusRecord("chapa")).toBeNull();
    });

    // Fifth recheck of v2.3.13 (launch-retry N7 and N8): no file of the other workspace names its session, or none exists.
    describe("and only Rex can tell", () => {
      const shows = (label: string, sessions: string[]) => fakeCli({
        "ls": () => ok("ls", { sessions: sessions.map((id) => ({ session_id: id, label: "chapa" })) }),
        "session-view": () => ok("session-view", { ...viewJson([blockId(1)]), session_id: other, windows: viewJson([blockId(1)]).windows.map((window) => ({ ...window, label })) }),
        "block-inspect": () => ok("block-inspect", { session_id: other, block: { block_id: blockId(1) } }),
      });
      const left = [`earlier launch ${ID} of chapa has pane files that do not belong to its session (editor); summon clean chapa --orphans names it`];

      it("leaves a session whose window has the name of another project that Summon knows", () => {
        writeLaunchManifest(manifestFor());
        writePane(ID, "editor", other, blockId(1));
        writeLaunchManifest(manifestFor(ID2, { project: "other" }));
        const cli = shows("[other]", [SESSION, other]);
        expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual(left);
        expect(readStatusRecord("chapa")).toBeNull();
        const text = unverifiedLaunchRefusal("chapa", manifestFor(), SERVER, () => cli);
        expect(text).toContain(`Summon cannot use its pane file ${launchArtifactPaths("chapa", ID).pane("editor").file}.`);
        expect(text).not.toContain("Wait for startup");
      });

      // Sixth recheck of v2.3.13 (launch-retry N9): the refusal sent the user to the side pane's file, which was right.
      it("names the root pane's file, not the one of a side pane that is right", () => {
        const two = { panes: ["editor", "side"], paneOrder: ["editor", "side"], blockLabels: { editor: "editor", side: "side" } };
        writeLaunchManifest(manifestFor(ID, two));
        writePane(ID, "editor", other, blockId(1));
        writePane(ID, "side", SESSION, blockId(2));
        writeLaunchManifest(manifestFor(ID2, { project: "other" }));
        const refusal = (label: string) => unverifiedLaunchRefusal("chapa", manifestFor(ID, two), SERVER, () => shows(label, [SESSION, other]));
        const file = (name: string) => `Summon cannot use its pane file ${launchArtifactPaths("chapa", ID).pane(name).file}.`;
        expect(refusal("[other]")).toContain(file("editor"));
        expect(refusal("[chapa]")).toContain(file("side"));
      });

      it.each([["[Chapa]"], ["[unknown]"], ["[../status/other]"], ["my tab"]])("still adopts a session whose window is named %s", (label) => {
        writeLaunchManifest(manifestFor());
        writePane(ID, "editor", other, blockId(1));
        writeLaunchManifest(manifestFor(ID2, { project: "other" }));
        expect(adoptOrphans("chapa", depsFor({ [SERVER]: shows(label, [SESSION, other]) }))).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${other})`]);
      });

      // Review of that repair: once the launch's own session was closed, as advised, the other one was taken for it again.
      it.each<[string, Partial<LaunchManifest>, boolean]>([["open", { session: SESSION }, true], ["closed", { session: SESSION }, false], ["open, of a restart", { restarts: SESSION }, true], ["closed, of a restart", { restarts: SESSION }, false]])("leaves the session of a block when the launch file names another one: %s", (_state, extra, open) => {
        writeLaunchManifest(manifestFor(ID, extra));
        writePane(ID, "editor", "", blockId(1));
        expect(adoptOrphans("chapa", depsFor({ [SERVER]: shows("mine", open ? [SESSION, other] : [other]) }))).toEqual(left);
      });

      it("then names the files to remove, and no session, once the launch's own one is closed", () => {
        writeLaunchManifest(manifestFor(ID, { session: SESSION }));
        writePane(ID, "editor", "", blockId(1));
        const asked: string[] = [];
        const refusal = (sessions: string[]) => {
          const cli = shows("mine", sessions);
          return unverifiedLaunchRefusal("chapa", manifestFor(ID, { session: SESSION }), SERVER, () => ({ ...cli, call: (op, ...rest) => { asked.push(op); return cli.call(op, ...rest); } }));
        };
        expect(refusal([SESSION, other])).toMatch(new RegExp(`Its session in Rex is ${SESSION} "chapa"\\. Close it with rex .*kill ${SESSION}, then retry\\.$`));
        // One question for the block, however often the text needs the answer: a server that hangs costs its limit each time.
        expect(asked.filter((op) => op === "block-inspect")).toHaveLength(1);
        const text = refusal([other]);
        expect(text).toContain(`If Rex shows no session for it, remove its files and retry: rm -f `);
        expect(text).not.toContain(other);
      });
    });

    it("stops with the fix when the status folder cannot be listed, and adopts nothing", () => {
      const cli = leads({}, "record");
      chmodSync(STATUS_DIR, 0o300);
      try {
        expect(() => adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toThrow(`the status directory ${STATUS_DIR} cannot be read (EACCES). Fix its permissions, then retry.`);
      } finally {
        chmodSync(STATUS_DIR, 0o700);
      }
      expect(readStatusRecord("chapa")).toBeNull();
    });

    it("is this project's own session when its own record names it, in any letter case", () => {
      names("Chapa", SESSION);
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
      const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli })).join()).not.toContain("do not belong");
    });
  });

  describe("the refusal of a launch without a known session", () => {
    const refusal = (sessions: Array<{ session_id: string; label: string }>) => unverifiedLaunchRefusal("chapa", manifestFor(), SERVER, () => fakeCli({ "ls": () => ok("ls", { sessions }) }));

    it("still advises to wait when a side pane wrote its file before the root pane", () => {
      writeLaunchManifest(manifestFor());
      writePane(ID, "sidebar", SESSION, blockId(2));
      const text = refusal([{ session_id: SESSION, label: "chapa" }]);
      expect(text).toContain("Wait for startup, run summon status --once and retry after confirmation.");
      expect(text).not.toContain("cannot use its pane file");
    });

    it("names its session although a damaged pane file of another launch names it too", () => {
      const own = "session:0000bbbb-0000-0000-0000-000000000009";
      writeLaunchManifest(manifestFor());
      writeLaunchManifest(manifestFor(ID2, { project: "other", session: SESSION }));
      const files = launchArtifactPaths("other", ID2);
      mkdirSync(files.dir, { recursive: true });
      writeFileSync(files.pane("editor").file, `${own}\n${blockId(1)}\n`);
      const text = refusal([{ session_id: SESSION, label: "other" }, { session_id: own, label: "chapa" }]);
      expect(text).toContain(`Sessions in Rex that can be its workspace: ${own} "chapa".`);
      expect(text).not.toContain(SESSION);
    });
  });

  it("still adopts a launch without a known session whose root file names only a block", () => {
    const now = "session:0000bbbb-0000-0000-0000-000000000009";
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", "", blockId(1));
    const cli = fakeCli({
      "block-inspect": () => ok("block-inspect", { session_id: now, block: { block_id: blockId(1) } }),
      "ls": () => ok("ls", { sessions: [{ session_id: now, label: "chapa" }] }),
      "session-view": () => ok("session-view", viewJson([blockId(1)], { session_id: now })),
    });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${now})`]);
  });

  it("names every pane whose file cannot be read, also when the root is one of them", () => {
    writeLaunchManifest(manifestFor());
    for (const name of ["editor", "shell"]) writePane(ID, name, SESSION, blockId(1), { raw: "half" });
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa left an unreadable pane file (editor, shell); summon clean chapa --orphans names it`]);
  });

  it("reports an absent token, a malformed pane file and a foreign pane file without touching them", async () => {
    writeLaunchManifest(manifestFor());
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`]);

    writePane(ID, "editor", SESSION, blockId(1), { raw: "half" });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa left an unreadable pane file (editor); summon clean chapa --orphans names it`]);

    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID, "shell", "session:0000bbbb-0000-0000-0000-000000000009", blockId(2));
    const live = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: live }))).toEqual([`earlier launch ${ID} of chapa has pane files that do not belong to its session (shell); summon clean chapa --orphans names it`]);
    expect(readStatusRecord("chapa")).toBeNull();
    expect(existsSync(launchArtifactPaths("chapa", ID).pane("shell").file)).toBe(true);
  });

  // Charter finding apps-names F1 (v2.3.7): another command (`summon clean --orphans`, a status read) removed a gone
  // launch after this read had listed its manifest. A removal takes the manifest before the root pane's file, so the
  // read found no root file and said that the launch never confirmed its session.
  describe("a launch that another command removes after its manifest was listed", () => {
    /** A Rex server with the record's live session; `beforeAnswer` runs when the read asks for it, after it listed the manifests. */
    function serverWith(beforeAnswer: () => void) {
      return fakeCli({
        "ls": () => { beforeAnswer(); return ok("ls", { sessions: [{ session_id: RECORDED, label: "chapa" }] }); },
        "session-view": () => recordedView(),
      });
    }
    const removeEarlier = (): void => expect(removeLaunchFileSet(launchArtifactFiles("chapa", ID, manifestFor().paneOrder))).toEqual({ failures: [] });
    beforeEach(() => {
      withOwnedRecord("chapa", "replace", () => recordFor(ID2));
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
    });

    it("says nothing about it, on a status read and on the launch path", () => {
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: serverWith(removeEarlier) }))).toEqual([]);
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(false);
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: serverWith(removeEarlier) }), { forLaunch: true })).toEqual([]);
    });

    it("says nothing about it while a launch of the project holds the launch lock", () => {
      const held = withFileLock(launchLockFile("chapa"), "launch", () => adoptOrphans("chapa", depsFor({ [SERVER]: serverWith(removeEarlier) })));
      expect(held).toEqual([]);
    });

    it("still reports a launch whose manifest stays and whose root pane file is absent", () => {
      writeLaunchManifest(manifestFor(ID, { startedAt: new Date().toISOString() }));
      const onlyRootFile = (): void => rmSync(launchArtifactPaths("chapa", ID).pane("editor").file);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: serverWith(onlyRootFile) }))).toEqual([`earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`]);
    });
  });

  it("names the server in the command for an empty session of an earlier launch", () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => ok("session-view", { ...viewJson([]), windows: [] }) });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`earlier launch ${ID} of chapa left an empty Rex session ${SESSION}; rex -S '${SERVER}' kill ${SESSION} closes it`]);
  });

  it("reports an extra live session while another record is live, and adopts only the first of two adoptable orphans", async () => {
    withOwnedRecord("chapa", "replace", () => recordFor(ID2));
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: "session:0000cccc-0000-0000-0000-000000000001", label: "chapa" }] }),
      "session-view": (_argv, input) => (JSON.parse(input!).session_id === SESSION ? liveView([blockId(1)]) : ok("session-view", { ...viewJson([blockId(9)]), session_id: "session:0000cccc-0000-0000-0000-000000000001", windows: [{ window_id: "window:0000cccc-0000-0000-0000-000000000002", label: "[chapa]", layers: [{ layer_id: "l", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: blockId(9) }] }] }] })),
    });
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`]);
    // The launch path (F12): an extra the record's launch never announced (a lost answer, a launch in between) is still said.
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }), { forLaunch: true })).toEqual([`extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`]);
    // The record's --new-window launch announced it (`keeps`): the launch path is quiet, status (the default) still says it.
    writeLaunchManifest(manifestFor(ID2, { keeps: [ID] }));
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }), { forLaunch: true })).toEqual([]);
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`]);
    expect(readStatusRecord("chapa")!.launchId).toBe(ID2);

    // Two adoptable orphans, no live record: the oldest is adopted, the newer is reported as extra.
    rmSync(join(STATUS_DIR, "chapa.json"));
    const session2 = "session:0000eeee-0000-0000-0000-000000000001";
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
    writePane(ID2, "editor", session2, blockId(6));
    const cli2 = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: session2, label: "chapa" }] }),
      "session-view": (_argv, input) => (JSON.parse(input!).session_id === SESSION ? liveView([blockId(1)]) : ok("session-view", { ...viewJson([blockId(6)]), session_id: session2 })),
    });
    // The launch path still says it: this extra was never chosen, and the adoption happens once.
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli2 }), { forLaunch: true });
    expect(notices).toEqual([
      `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
      `extra Rex session [chapa] ${session2} from earlier launch ${ID2}; rex -S '${SERVER}' kill ${session2} closes it`,
    ]);
    expect(readStatusRecord("chapa")!.launchId).toBe(ID);
  });

  // Charter F1 (v2.3.5): a --new-window launch holds the launch lock from its manifest to its record. Until it
  // publishes, its own session looks like an extra one beside the live record; `rex kill` would end it.
  describe("an extra live session while a launch of the project may own it", () => {
    const OTHER = "session:0000cccc-0000-0000-0000-000000000001";
    const twoSessions = () => fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: OTHER, label: "chapa" }] }),
      "session-view": (_argv, input) => JSON.parse(input!).session_id === OTHER ? recordedView() : liveView([blockId(1)]),
    });
    const extra = `extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`;
    afterEach(() => { atLockRead.run = undefined; });

    it("says nothing about it while the launch lock is held, and names it once the lock is free", () => {
      withOwnedRecord("chapa", "replace", () => recordFor(ID2));
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
      const cli = twoSessions();
      const held = withFileLock(launchLockFile("chapa"), "launch", () => [adoptOrphans("chapa", depsFor({ [SERVER]: cli })), adoptOrphans("chapa", depsFor({ [SERVER]: cli }), { forLaunch: true })]);
      expect(held).toEqual([[], []]);
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
      expect(readStatusRecord("chapa")!.launchId).toBe(ID2);
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([extra]);
    });

    it("names an unreadable launch lock instead of suggesting rex kill", () => {
      withOwnedRecord("chapa", "replace", () => recordFor(ID2));
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
      const lock = `${launchLockFile("chapa")}.lock`;
      writeFileSync(lock, "not a lock directory");
      try {
        expect(adoptOrphans("chapa", depsFor({ [SERVER]: twoSessions() }))).toEqual([`earlier launch ${ID} of chapa: launch lock unreadable: ${lock}; left in place`]);
      } finally {
        rmSync(lock);
      }
    });

    it("says nothing when the launch published its record before the free lock was read (the record is read again after the lock)", () => {
      withOwnedRecord("chapa", "replace", () => recordFor(ID2));
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
      atLockRead.run = () => { withOwnedRecord("chapa", "replace", () => recordFor(ID, { rex: { ...recordFor(ID).rex, sessionId: SESSION } })); };
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: twoSessions() }))).toEqual([]);
      expect(atLockRead.run).toBeUndefined();
      expect(readStatusRecord("chapa")!.launchId).toBe(ID);
    });

    it("with no live record, adopts the oldest and says nothing about a newer one while the lock is held", () => {
      const session2 = "session:0000eeee-0000-0000-0000-000000000001";
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
      writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
      writePane(ID2, "editor", session2, blockId(6));
      const cli = fakeCli({
        "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: session2, label: "chapa" }] }),
        "session-view": (_argv, input) => (JSON.parse(input!).session_id === SESSION ? liveView([blockId(1)]) : ok("session-view", { ...viewJson([blockId(6)]), session_id: session2 })),
      });
      // An unreadable lock is named for the newer one; the dry-run forecast walks the same code and writes nothing.
      const lock = `${launchLockFile("chapa")}.lock`;
      writeFileSync(lock, "not a lock directory");
      expect(previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa").notices).toEqual([
        `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
        `earlier launch ${ID2} of chapa: launch lock unreadable: ${lock}; left in place`,
      ]);
      rmSync(lock);
      expect(readStatusRecord("chapa")).toBeNull();
      const held = withFileLock(launchLockFile("chapa"), "launch", () => adoptOrphans("chapa", depsFor({ [SERVER]: cli })));
      expect(held).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
      expect(existsSync(launchArtifactPaths("chapa", ID2).manifest)).toBe(true);
    });
  });

  it("adopts a live orphan from the requested checkout when another namesake is older", () => {
    const second = recordFor(ID2).rex.sessionId;
    const requested = "/other/chapa";
    writeLaunchManifest(manifestFor(ID));
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z", directory: requested }));
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID2, "editor", second, blockId(2));
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [SESSION, second].map(session_id => ({ session_id, label: "chapa" })) }),
      "session-view": (_argv, input) => {
        const id = JSON.parse(input!).session_id as string;
        return ok("session-view", { ...viewJson([id === SESSION ? blockId(1) : blockId(2)]), session_id: id });
      },
    });
    const { notices } = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), requested);
    expect(readStatusRecord("chapa")).toMatchObject({ directory: requested, launchId: ID2, rex: { sessionId: second } });
    expect(notices.map(n => n.text).join("\n")).toContain(`extra Rex session [chapa] ${SESSION}`);
    expect(listLaunchManifests("chapa").map(m => m.launchId)).toEqual([ID, ID2]);
  });

  // Known issues S4 of v2.3.6: an unregistered directory took the launch over, and the note named the typed project.
  it("a launch from an unregistered directory records an earlier launch of a name in another letter case under its own name, and says so", ({ skip }) => {
    writeLaunchManifest(manifestFor(ID));
    if (!existsSync(join(STATUS_DIR, "CHAPA.launches"))) skip(); // a case-sensitive volume keeps them apart
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    const { notices } = adoptOrphansForLaunch("CHAPA", depsFor({ [SERVER]: cli }), "/elsewhere/CHAPA");
    expect(readStatusRecord("chapa")).toMatchObject({ project: "chapa", directory: "/Users/me/code/chapa", launchId: ID });
    expect(notices.map((n) => n.text)).toContain(`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`);
  });

  // Charter apps-names (v2.3.7), an observation: a read for one name handles every launch in the directory it shares with
  // a name in another letter case, and named each of them as its own (`extra Rex session [App]` for a session of `app`).
  describe("a read names an earlier launch of a name in another letter case by its own project", () => {

    it("an extra live session beside the live record of the name typed", ({ skip }) => {
      writeLaunchManifest(manifestFor(ID));
      if (!existsSync(join(STATUS_DIR, "CHAPA.launches"))) skip(); // a case-sensitive volume keeps them apart
      withOwnedRecord("CHAPA", "replace", () => recordFor(ID2, { project: "CHAPA", directory: "/elsewhere/CHAPA" }));
      writePane(ID, "editor", SESSION, blockId(1));
      const cli = fakeCli({
        ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: RECORDED, label: "CHAPA" }] }),
        "session-view": (_argv, input) => (JSON.parse(input!).session_id === SESSION ? liveView([blockId(1)]) : recordedView("[CHAPA]")),
      });
      expect(adoptOrphans("CHAPA", depsFor({ [SERVER]: cli }))).toEqual([`extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`]);
      expect(adoptOrphans("CHAPA", depsFor({ [SERVER]: cli }), { forLaunch: true })).toEqual([`extra Rex session [chapa] ${SESSION} from earlier launch ${ID}; rex -S '${SERVER}' kill ${SESSION} closes it`]);
    });

    it("a launch that never confirmed its session, and the second of two live launches", ({ skip }) => {
      writeLaunchManifest(manifestFor(ID));
      if (!existsSync(join(STATUS_DIR, "CHAPA.launches"))) skip();
      const quiet = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      expect(adoptOrphans("CHAPA", depsFor({ [SERVER]: quiet }))).toEqual([`earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`]);

      const session2 = "session:0000eeee-0000-0000-0000-000000000001";
      writePane(ID, "editor", SESSION, blockId(1));
      writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
      writePane(ID2, "editor", session2, blockId(6));
      const cli = fakeCli({
        ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: session2, label: "chapa" }] }),
        "session-view": (_argv, input) => (JSON.parse(input!).session_id === SESSION ? liveView([blockId(1)]) : ok("session-view", { ...viewJson([blockId(6)]), session_id: session2 })),
      });
      expect(adoptOrphans("CHAPA", depsFor({ [SERVER]: cli }))).toEqual([
        `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
        `extra Rex session [chapa] ${session2} from earlier launch ${ID2}; rex -S '${SERVER}' kill ${session2} closes it`,
      ]);
    });

    it("keeps the name typed for a launch that spells it so, and for one that ran in its directory", ({ skip }) => {
      writeLaunchManifest(manifestFor(ID, { startedAt: new Date().toISOString() }));
      if (!existsSync(join(STATUS_DIR, "CHAPA.launches"))) skip();
      const quiet = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: quiet }))).toEqual([`earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`]);
      // The record of the name typed is in the directory of that launch: a registration changed the spelling since.
      withOwnedRecord("CHAPA", "replace", () => recordFor(ID2, { project: "CHAPA" }));
      const live = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: RECORDED, label: "CHAPA" }] }), "session-view": () => recordedView("[CHAPA]") });
      expect(adoptOrphans("CHAPA", depsFor({ [SERVER]: live }))).toEqual([`earlier launch ${ID} of CHAPA never confirmed its session; summon clean CHAPA --orphans names it`]);
    });
  });

  it("a launch from the directory of an earlier launch takes it over under the spelling typed now", ({ skip }) => {
    writeLaunchManifest(manifestFor(ID));
    if (!existsSync(join(STATUS_DIR, "CHAPA.launches"))) skip();
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    const { notices } = adoptOrphansForLaunch("CHAPA", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa");
    expect(readStatusRecord("CHAPA")).toMatchObject({ project: "CHAPA", directory: "/Users/me/code/chapa", launchId: ID });
    expect(notices.map((n) => n.text)).toContain(`adopted earlier launch ${ID} of CHAPA (Rex session ${SESSION})`);
  });

  // R2 K1: PASS 1 alone decides what PASS 2 publishes, and writes nothing.
  it("planAdoption decides the record adoptOrphans publishes, reading only: no file written, no Rex change", () => {
    const second = recordFor(ID2).rex.sessionId;
    const requested = "/other/chapa";
    writeLaunchManifest(manifestFor(ID));
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z", directory: requested }));
    writePane(ID, "editor", SESSION, blockId(1));
    writePane(ID2, "editor", second, blockId(2));
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [SESSION, second].map(session_id => ({ session_id, label: "chapa" })) }),
      "session-view": (_argv, input) => {
        const id = JSON.parse(input!).session_id as string;
        return ok("session-view", { ...viewJson([id === SESSION ? blockId(1) : blockId(2)]), session_id: id });
      },
    });
    const files = () => readdirSync(STATUS_DIR, { recursive: true }).map(String).sort();
    const before = files();
    const plan = planAdoption("chapa", depsFor({ [SERVER]: cli }));
    expect(files()).toEqual(before);
    expect(readStatusRecord("chapa")).toBeNull();
    expect(new Set(cli.calls.map((c) => c.op))).toEqual(new Set(["ls", "session-view"]));
    // The oldest live orphan, as PASS 2 adopts it; a launch from another checkout prefers its own.
    const oldest = adoptionPreview(plan);
    // V9: the launch forecast (previewAdoptionForLaunch) is the one preview that takes a launch checkout.
    const fromRequested = previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: cli }), requested).record;
    expect(files()).toEqual(before);
    expect(oldest).toMatchObject({ launchId: ID, rex: { sessionId: SESSION } });
    expect(fromRequested).toMatchObject({ launchId: ID2, directory: requested, rex: { sessionId: second } });
    // What the writing call then publishes is exactly the preview.
    adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(readStatusRecord("chapa")).toEqual(oldest);
  });

  it("requires a launch checkout before replacing an unreadable record", () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: SESSION }] }), "session-view": () => liveView([blockId(1)]) });
    const file = join(STATUS_DIR, "chapa.json");
    writeFileSync(file, "{");
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }), { forLaunch: true });
    expect(notices).toEqual(["chapa record unreadable; launch chapa again to replace it; nothing adopted or removed until then"]);
    expect(readFileSync(file, "utf8")).toBe("{");
  });

  it("previews an unreadable record only for a launch of its checkout", () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    writeFileSync(join(STATUS_DIR, "chapa.json"), "{");
    const plan = planAdoption("chapa", depsFor({ [SERVER]: cli }));
    expect(adoptionPreview(plan)).toBeUndefined();
    // V9: a launch of another checkout is refused and adopts nothing; a launch of its checkout adopts it.
    const other = previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: cli }), "/other/chapa");
    expect(other.record).toBeUndefined();
    expect(other.refusal).toBe("Workspace [chapa] belongs to /Users/me/code/chapa. Register /other/chapa under a different name with 'summon add <name> <path>'.");
    expect(previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa").record).toMatchObject({ launchId: ID, rex: { sessionId: SESSION } });
    rmSync(join(STATUS_DIR, "chapa.json"));
    writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, "not a pane file");
    const settled = planAdoption("chapa", depsFor({ [SERVER]: cli }));
    expect(adoptionPreview(settled)).toBeUndefined();
  });

  it("treats a live Ghostty record like any live record (the orphan is reported, not adopted)", async () => {
    withOwnedRecord("chapa", "replace", () => ghosttyOf(recordFor(ID2)));
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }), "session-view": () => liveView([blockId(1)]) });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { ghosttyState: () => "active" }));
    expect(notices[0]).toContain("extra Rex session");
    // A Ghostty launch announced nothing: the launch path still says it (F12).
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { ghosttyState: () => "active" }), { forLaunch: true })[0]).toContain("extra Rex session");
  });
});

describe("adoptOrphans: background panes (plan D9, S6)", () => {
  const LAYER = "layer:0000aaaa-0000-0000-0000-0000000000b1";
  const ALL = [1, 2, 3, 4, 5].map(blockId);
  const ops = (cli: { calls: Recorded[] }) => cli.calls.map((c) => c.op);

  /** An orphan of the `full` layout (shell is block 4) whose manifest asks to minimize `minimize`; `except` panes have no pane file yet. */
  function orphan(minimize: string[] = ["shell"], except: string[] = []): void {
    writeLaunchManifest(manifestFor(ID, { minimize }));
    fullBuild().paneOrder.forEach((name, i) => { if (!except.includes(name)) writePane(ID, name, SESSION, blockId(i + 1)); });
  }

  /** A server where the session exists and shows `view`; `extra` replaces one answer. */
  function server(view: unknown, extra: Partial<Record<RexResult["op"], Answer>> = {}) {
    return fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => ok("session-view", view),
      "api-describe": () => ok("api-describe", {}),
      "block-float": () => ok("block-float", { layer_id: LAYER, revision: 2 }),
      "layer-state": () => ok("layer-state", { revision: 3 }),
      ...extra,
    });
  }

  it("minimizes a background pane that is still tiled, once, after the adoption line", () => {
    orphan();
    const cli = server(layersView(ALL));
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    // The adoption's own reads first, then the capability check, the tiled check and the two calls.
    expect(ops(cli)).toEqual(["ls", "session-view", "api-describe", "session-view", "block-float", "layer-state"]);
    expect(JSON.parse(cli.calls.find((c) => c.op === "block-float")!.input!)).toEqual({ session_id: SESSION, block_id: blockId(4), bounds: floatBounds(0) });
    expect(JSON.parse(cli.calls.find((c) => c.op === "layer-state")!.input!)).toEqual({ session_id: SESSION, layer_id: LAYER, state: "minimized" });
    expect(readStatusRecord("chapa")).toMatchObject({ launchId: ID, backend: "rex" });
  });

  // Review of v2.3.13 (X1): the panes started between the refusal and the `rex kill` it printed. Their files name only a
  // block, which closed with the session, so the launch blocked its project although the user had done as told.
  it.each<[string, Partial<LaunchManifest>, boolean]>([["a new workspace", { session: SESSION }, true], ["a restart", { restarts: SESSION }, false]])("a closed root block of %s is left over once the session of its launch file is gone", (_name, extra, blocks) => {
    writeLaunchManifest(manifestFor(ID, extra));
    writePane(ID, "editor", "", blockId(8));
    let open = true;
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [{ session_id: "session:0000bbbb-0000-0000-0000-000000000009", label: "other" }, ...(open ? [{ session_id: SESSION, label: "chapa" }] : [])] }),
      "session-view": () => ok("session-view", viewJson([blockId(2)])),
      "block-inspect": () => fail("block-inspect", "not-found", "none", `session scope: no open block has ID ${blockId(8)}`),
    });
    const read = () => adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa");
    const closed = `earlier launch ${ID} of chapa has a closed root block without a recorded session; summon clean chapa --orphans names it`;
    // Its other panes still run in it: the launch stays, and a new one keeps the project from a second session.
    const before = read();
    expect(before.notices).toEqual([{ text: closed }]);
    expect(before.pendingCreate?.launchId).toBe(blocks ? ID : undefined);
    open = false;
    const after = read();
    expect(after.notices).toEqual([{ text: `removed the files of earlier launch ${ID} (its Rex session is gone)`, routine: true, done: true }]);
    expect(after.pendingCreate).toBeUndefined();
    expect(readdirSync(launchArtifactPaths("chapa", ID).dir)).toEqual([]);
  });

  it.each(["live", "gone"])("an unresolved block vetoes work on a %s orphan until a later read confirms closure", (session) => {
    const ended = recordFor(randomUUID(), { panes: ["editor"], startedAt: "2026-10-29T11:00:00.000Z", endedAt: "2026-10-29T11:05:00.000Z" });
    withOwnedRecord("chapa", "replace", () => ended);
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T09:30:00.000Z" }));
    writePane(ID2, "editor", "", blockId(8));
    orphan();
    bootstrapped(ID);
    const old = launchArtifactPaths("chapa", ID2);
    const live = session === "live";
    // A missing session selector alone cannot prove that the block closed.
    let reason = "session scope: session not found";
    const cli = server(layersView(ALL), {
      ls: () => ok("ls", { sessions: live ? [{ session_id: SESSION, label: "chapa" }] : [] }),
      "block-inspect": () => fail("block-inspect", "not-found", "none", reason),
    });
    const read = () => adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    const files = () => readdirSync(old.dir).sort().map(name => ({ name, content: readFileSync(join(old.dir, name)) }));
    const before = files();
    expect(read()).toEqual([`earlier launch ${ID2} of chapa could not be verified on ${SERVER}: the root block could not be resolved; nothing adopted or removed`]);
    expect(readStatusRecord("chapa")).toEqual(ended);
    expect(files()).toEqual(before);
    // The recorded session is missing, so it is listed twice before it counts as gone.
    expect(ops(cli)).toEqual(["ls", "ls", "block-inspect", live ? "session-view" : "ls"]);

    reason = `session scope: no open block has ID ${blockId(8)}`;
    const closed = `earlier launch ${ID2} of chapa has a closed root block without a recorded session; summon clean chapa --orphans names it`;
    const recovery = live ? `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})` : `removed the files of earlier launch ${ID} (its Rex session is gone)`;
    expect(read()).toEqual([closed, recovery]);
    expect(readStatusRecord("chapa")).toMatchObject(live ? { launchId: ID, rex: { sessionId: SESSION } } : ended);
    const minimizeCalls = () => ops(cli).filter(op => ["api-describe", "block-float", "layer-state"].includes(op));
    const expected = live ? ["api-describe", "block-float", "layer-state"] : [];
    expect(minimizeCalls()).toEqual(expected);
    expect(read()).toEqual([closed]);
    expect(files()).toEqual(live ? before : before.filter(({ name }) => name.startsWith(ID2)));
    expect(minimizeCalls()).toEqual(expected);
  });

  it.each([
    ["floating (the user or the launch before it floated it)", { blocks: [blockId(4)] }],
    ["minimized already", { blocks: [blockId(4)], state: "minimized" }],
  ])("leaves a pane alone when it is %s, with no call and no notice", (_label, floating) => {
    orphan();
    const cli = server(layersView([1, 2, 3, 5].map(blockId), [floating]));
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    expect(ops(cli)).toEqual(["ls", "session-view", "api-describe", "session-view"]);
  });

  it("names a background pane whose pane file has not appeared and makes no call for it", () => {
    orphan(["shell"], ["shell"]);
    const cli = server(layersView([1, 2, 3, 5].map(blockId)));
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual([
      `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
      "pane shell stays in the layout as a normal split (its block was not confirmed)",
    ]);
    expect(ops(cli)).toEqual(["ls", "session-view"]);
  });

  it("says why when the minimize cannot be done, after the adoption line, and never as routine housekeeping", () => {
    orphan();
    const cli = server(layersView(ALL), { "api-describe": () => fail("api-describe", "not-found", "none", "API method not found") });
    const { notices } = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa");
    expect(notices).toEqual([
      { text: `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`, done: true },
      { text: "this Rex build cannot minimize floating panes (session.set_layer_state is missing); shell stays in the layout. Update Rex to use background panes." },
    ]);
    expect(notices.every((n) => n.routine === undefined)).toBe(true);
    expect(readStatusRecord("chapa")).toMatchObject({ launchId: ID });
  });

  it("does nothing to an orphan that is only reported as an extra session while another record is live", () => {
    withOwnedRecord("chapa", "replace", () => ghosttyOf(recordFor(ID2)));
    orphan();
    const cli = server(layersView(ALL));
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }, { ghosttyState: () => "active" }));
    expect(notices[0]).toContain("extra Rex session");
    // Only the orphan's own verification: no capability check, no layer read, no float, no minimize.
    expect(ops(cli)).toEqual(["ls", "session-view"]);
  });

  it("does nothing when another launch published meanwhile (superseded)", () => {
    orphan();
    const cli = server(layersView(ALL));
    statusTestHooks.beforeLock = () => { writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(recordFor(ID2))); };
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual(["another launch of chapa published meanwhile; nothing adopted or removed"]);
    expect(ops(cli)).toEqual(["ls", "session-view"]);
  });

  it("an orphan without a minimize list makes exactly the calls it always made", () => {
    writeLaunchManifest(manifestFor());
    fullBuild().paneOrder.forEach((name, i) => writePane(ID, name, SESSION, blockId(i + 1)));
    const cli = server(layersView(ALL));
    adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(ops(cli)).toEqual(["ls", "session-view"]);
  });

  it("uses the adopted orphan's own server, not another one in play", () => {
    const OTHER_SERVER = "unix:///mock/other.sock";
    writeLaunchManifest(manifestFor(ID, { server: OTHER_SERVER, minimize: ["shell"] }));
    fullBuild().paneOrder.forEach((name, i) => writePane(ID, name, SESSION, blockId(i + 1)));
    const decoy = fakeCli({}, SERVER); // any call to it throws
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => ok("session-view", layersView(ALL)),
      "api-describe": () => ok("api-describe", {}),
      "block-float": () => ok("block-float", { layer_id: LAYER, revision: 2 }),
      "layer-state": () => ok("layer-state", { revision: 3 }),
    }, OTHER_SERVER);
    adoptOrphans("chapa", depsFor({ [SERVER]: decoy, [OTHER_SERVER]: cli }));
    expect(decoy.calls).toEqual([]);
    expect(cli.calls.every((c) => c.server === OTHER_SERVER)).toBe(true);
    expect(ops(cli)).toContain("layer-state");
  });

  it("minimizes only the orphan it adopts: a second adoptable orphan is reported as an extra session and left alone", () => {
    const session2 = "session:0000eeee-0000-0000-0000-000000000001";
    orphan();
    writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z", minimize: ["shell"] }));
    fullBuild().paneOrder.forEach((name, i) => writePane(ID2, name, session2, blockId(i + 1)));
    const cli = fakeCli({
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }, { session_id: session2, label: "chapa" }] }),
      "session-view": (_argv, input) => ok("session-view", { ...layersView(ALL), session_id: JSON.parse(input!).session_id }),
      "api-describe": () => ok("api-describe", {}),
      "block-float": () => ok("block-float", { layer_id: LAYER, revision: 2 }),
      "layer-state": () => ok("layer-state", { revision: 3 }),
    });
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(notices).toEqual([
      `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`,
      `extra Rex session [chapa] ${session2} from earlier launch ${ID2}; rex -S '${SERVER}' kill ${session2} closes it`,
    ]);
    const floated = cli.calls.filter((c) => c.op === "block-float").map((c) => JSON.parse(c.input!).session_id);
    expect(floated).toEqual([SESSION]);
  });

  it("clean --orphans (reportLeftovers: false) finishes the adoption the same way", () => {
    orphan();
    const cli = server(layersView(ALL));
    const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }), { reportLeftovers: false });
    expect(notices).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    expect(ops(cli)).toContain("layer-state");
  });

  it("with a pane that has no file yet and one that has, minimizes the one and names the other, in that order after the adoption line", () => {
    orphan(["editor-2", "shell"], ["shell"]);
    const cli = server(layersView(ALL));
    const { notices } = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), "/Users/me/code/chapa");
    expect(notices).toEqual([
      { text: `adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`, done: true },
      { text: "pane shell stays in the layout as a normal split (its block was not confirmed)" },
    ]);
    expect(JSON.parse(cli.calls.find((c) => c.op === "block-float")!.input!).block_id).toBe(blockId(2));
  });

  it("tells a launch's transient line what the wait is for, only when there is something to minimize", () => {
    const progress = vi.fn();
    orphan();
    adoptOrphans("chapa", depsFor({ [SERVER]: server(layersView(ALL)) }, { progress }));
    expect(progress).toHaveBeenCalledWith("Summoning chapa… minimizing background panes");
    rmSync(join(STATUS_DIR, "chapa.json"), { force: true });
    rmSync(launchArtifactPaths("chapa", ID).dir, { recursive: true, force: true });
    const quiet = vi.fn();
    writeLaunchManifest(manifestFor());
    fullBuild().paneOrder.forEach((name, i) => writePane(ID, name, SESSION, blockId(i + 1)));
    adoptOrphans("chapa", depsFor({ [SERVER]: server(layersView(ALL)) }, { progress: quiet }));
    expect(quiet).not.toHaveBeenCalled();
  });
});

describe("refreshPaneMapping", () => {
  it("fills in delayed pane files for the current generation under the lock and ignores a changed generation", () => {
    writeLaunchManifest(manifestFor());
    const record = recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }] } });
    withOwnedRecord("chapa", "replace", () => record);
    expect(refreshPaneMapping(record)).toEqual({ notices: [], changed: false });
    writePane(ID, "shell", SESSION, blockId(4));
    writePane(ID, "right-1", SESSION, blockId(3), { raw: "nope" });
    writePane(ID, "sidebar", "session:0000bbbb-0000-0000-0000-000000000009", blockId(5));
    const { notices, changed } = refreshPaneMapping(record);
    expect(changed).toBe(true);
    expect(notices).toEqual(["pane sidebar of chapa has a pane file from another session; summon clean chapa --orphans names it", "pane right-1 of chapa has an unreadable pane file; summon clean chapa --orphans names it"]);
    const refreshed = readStatusRecord("chapa")!;
    expect(refreshed.rex!.blocks).toEqual([{ name: "editor", blockId: blockId(1), label: "editor · vim" }, { name: "shell", blockId: blockId(4), label: "shell" }]);

    // Generation changed meanwhile: nothing written.
    withOwnedRecord("chapa", "replace", () => recordFor(ID2));
    writePane(ID, "editor-2", SESSION, blockId(2));
    // Defective files are still reported; nothing is written, but the caller is told the record moved on.
    expect(refreshPaneMapping(record)).toEqual({ notices, changed: true });
    expect(readStatusRecord("chapa")!.launchId).toBe(ID2);
    expect(readStatusRecord("chapa")!.rex!.blocks.map((b) => b.name)).toEqual(["editor"]);
  });

  it("does nothing for a record without unverified panes; a record without a Rex identity does not type-check (AR-L2)", () => {
    const complete = recordFor(ID, { panes: ["editor"] });
    expect(refreshPaneMapping(complete)).toEqual({ notices: [], changed: false });
    // @ts-expect-error a Rex record whose identity was discarded is not a RexWorkspaceStatus
    const check = (): unknown => refreshPaneMapping(unidentified(recordFor(ID)));
    // @ts-expect-error neither is a Ghostty record
    const checkGhostty = (): unknown => refreshPaneMapping(ghosttyOf(recordFor(ID)));
    expect([check, checkGhostty].every((f) => typeof f === "function")).toBe(true);
  });
});

describe("artifacts", () => {
  it("the manifest written by createWorkspace is readable through listLaunchManifests, and survives an unknown outcome for late adoption", async () => {
    const cli = fakeCli({ "ls": () => ok("ls", { sessions: [] }), "session-create": () => fail("session-create", "unreachable", "unknown", "server disconnected") });
    expect((await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli))).kind).toBe("unknown");
    expect(listLaunchManifests("chapa").map((m) => m.launchId)).toEqual([ID]);
    expect(JSON.parse(readFileSync(launchArtifactPaths("chapa", ID).manifest, "utf-8")).server).toBe(SERVER);
  });
});

describe("maybeSwitchToExisting (plan P2) and showWorkspace", () => {
  const liveRecord = () => recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }, { name: "sidebar", blockId: blockId(5), label: "sidebar · lazygit" }] } });
  const lsPresent = () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] });
  let stderrText = "";
  let errSpy: ReturnType<typeof vi.spyOn>;
  let routineText = "";
  beforeEach(() => {
    stderrText = "";
    routineText = "";
    errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { stderrText += String(chunk); if (writingRoutine()) routineText += String(chunk); return true; });
  });
  afterEach(() => { errSpy.mockRestore(); });

  it("proceeds without any Rex call when there is no record, a Ghostty record, or --new-window", () => {
    const cli = fakeCli({});
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "proceed" });
    withOwnedRecord("chapa", "replace", () => ghosttyOf(recordFor(ID)));
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "proceed" });
    withOwnedRecord("chapa", "replace", liveRecord);
    expect(maybeSwitchToExisting("chapa", true, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "proceed" });
    expect(cli.calls).toEqual([]);
  });

  it.each([false, true])("protects a live namesake checkout when new-window is %s", (newWindow) => {
    const record = liveRecord();
    withOwnedRecord("chapa", "replace", () => record);
    writeLaunchManifest(manifestFor());
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1)])), "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => ok("do-select", {}) });
    const requested = "/Users/me/other/chapa";
    const decision = maybeSwitchToExisting("chapa", newWindow, { targetDir: requested, cliFor: () => cli });
    expect(decision).toMatchObject({ kind: "refused", reason: expect.stringContaining("summon add") });
    if (decision.kind === "refused") {
      expect(decision.reason).toContain(record.directory);
      expect(decision.reason).toContain(requested);
    }
    expect(cli.calls.map((call) => call.op)).toEqual(["ls", "session-view"]);
    expect(readStatusRecord("chapa")).toMatchObject(record);
    expect(listLaunchManifests("chapa")).toHaveLength(1);
  });

  it("preserves a foreign checkout when the root closed and live blocks have no mapping yet", () => {
    const record = liveRecord();
    withOwnedRecord("chapa", "replace", () => record);
    const cli = fakeCli({ ls: lsPresent, "session-view": () => ok("session-view", viewJson([blockId(4)])) });
    const decision = maybeSwitchToExisting("chapa", false, { targetDir: "/other/chapa", cliFor: () => cli });
    expect(decision).toMatchObject({ kind: "refused", reason: expect.stringContaining("summon add") });
    expect(readStatusRecord("chapa")).toMatchObject(record);
  });

  it.each(["status read", "launch"])("%s adoption cannot displace a foreign checkout with live unverified panes", (entry) => {
    const existing = recordFor(ID2);
    withOwnedRecord("chapa", "replace", () => existing);
    writeLaunchManifest(manifestFor(ID, { directory: "/other/chapa" }));
    writePane(ID, "editor", SESSION, blockId(1));
    const cli = fakeCli({
      ls: () => ok("ls", { sessions: [existing.rex.sessionId, SESSION].map(session_id => ({ session_id, label: "chapa" })) }),
      "session-view": (_argv, input) => {
        const id = JSON.parse(input!).session_id as string;
        return ok("session-view", { ...viewJson([id === SESSION ? blockId(1) : blockId(4)]), session_id: id });
      },
    });
    if (entry === "launch") adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }), "/other/chapa");
    else adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
    expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
    expect(listLaunchManifests("chapa").map(m => m.launchId)).toEqual([ID]);
  });

  it("reuses the recorded directory through a symlink and keeps --new-window's fresh-session behavior", () => {
    const dir = join(STATUS_DIR, "checkout");
    const alias = join(STATUS_DIR, "alias");
    mkdirSync(dir);
    symlinkSync(dir, alias, "dir");
    withOwnedRecord("chapa", "replace", () => ({ ...liveRecord(), directory: dir }));
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1)])), "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => ok("do-select", {}) });
    const deps = { targetDir: alias, cliFor: () => cli };
    expect(maybeSwitchToExisting("chapa", false, deps)).toEqual({ kind: "switched" });
    expect(maybeSwitchToExisting("chapa", true, deps)).toEqual({ kind: "proceed" });
    expect(cli.calls.map((call) => call.op)).toEqual(["ls", "session-view", "client-ls", "do-select"]);
  });

  it("only releases a namesake checkout after verifying the old session has stopped", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const targetDir = "/Users/me/other/chapa";
    const gone = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
    expect(maybeSwitchToExisting("chapa", false, { targetDir, cliFor: () => gone })).toEqual({ kind: "proceed" });
    const offline = fakeCli({ ls: () => fail("ls", "unreachable", "none", "no socket") });
    expect(maybeSwitchToExisting("chapa", true, { targetDir, cliFor: () => offline })).toMatchObject({ kind: "refused" });
    expect(readStatusRecord("chapa")?.launchId).toBe(ID);
  });

  it("keeps an unresolved origin and its ancestry only after observing the exact old root", () => {
    const prior = recordFor(ID);
    prior.rex.originInstanceId = null;
    withOwnedRecord("chapa", "replace", () => prior);
    writeLaunchManifest(manifestFor(ID, { keeps: [ID2] }));
    const cli = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: RECORDED }] }), "session-view": () => recordedView() });
    const kept = keptSession("chapa", () => cli);
    expect(kept?.keeps).toEqual([ID, ID2]);
    expect(kept?.notice).toContain(RECORDED);
    expect(kept?.notice).toContain("could not verify");
    expect(kept?.notice).not.toContain("running");
    const wrong = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: RECORDED }] }), "session-view": () => ok("session-view", viewJson([blockId(9)])) });
    expect(keptSession("chapa", () => wrong)).toBeUndefined();
  });

  it("keptSession names a live recorded session that --new-window leaves open, with the launches it keeps, and nothing else (F12)", () => {
    const cli = fakeCli({});
    expect(keptSession("chapa", () => cli)).toBeUndefined();
    withOwnedRecord("chapa", "replace", () => ghosttyOf(recordFor(ID)));
    expect(keptSession("chapa", () => cli)).toBeUndefined();
    withOwnedRecord("chapa", "replace", () => unidentified(recordFor(ID)));
    expect(keptSession("chapa", () => cli)).toBeUndefined();
    expect(cli.calls).toEqual([]);
    withOwnedRecord("chapa", "replace", liveRecord);
    const servers: string[] = [];
    const on = (c: RexCli) => (server: string) => { servers.push(server); return c; };
    const notice = `the earlier [chapa] session ${SESSION} stays open; summon chapa now switches to this one, and rex -S '${SERVER}' kill ${SESSION} closes the earlier one`;
    const live = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1)])) });
    expect(keptSession("chapa", on(live))).toEqual({ notice, keeps: [ID] });
    expect(servers).toEqual([SERVER]);
    // Partial (root closed, sidebar alive) is still open; the record's own launch carries what it kept forward.
    writeLaunchManifest(manifestFor(ID, { keeps: [ID2] }));
    const partial = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(5)])) });
    expect(keptSession("chapa", on(partial))).toEqual({ notice, keeps: [ID, ID2] });
    expect(keptSession("chapa", on(fakeCli({ "ls": () => ok("ls", { sessions: [] }) })))).toBeUndefined();
    expect(keptSession("chapa", on(fakeCli({ "ls": () => fail("ls", "unreachable", "none", "no socket") })))).toBeUndefined();
  });

  it("a Rex record whose identity was discarded refuses an ordinary launch without a Rex call; --new-window proceeds", () => {
    withOwnedRecord("chapa", "replace", () => unidentified(recordFor(ID)));
    const cli = fakeCli({});
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "refused", reason: "chapa is recorded in Rex but the record has no Rex identity; run summon chapa --new-window to relaunch" });
    expect(maybeSwitchToExisting("chapa", true, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "proceed" });
    expect(cli.calls).toEqual([]);
  });

  it("proceeds when the session is stopped and refuses with the reason when it cannot be verified", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => fakeCli({ "ls": () => ok("ls", { sessions: [] }) }) })).toEqual({ kind: "proceed" });
    const refused = maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => fakeCli({ "ls": () => fail("ls", "unreachable", "none", "no socket") }) });
    expect(refused).toEqual({ kind: "refused", reason: `chapa is recorded in Rex but could not be verified on ${SERVER}: no socket. Open the Rex app and retry, or run summon doctor.` });
  });

  it("switches to an active session: select in the newest app, no focus, one line", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1), blockId(5)])), "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => ok("do-select", {}) });
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "switched" });
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-view", "client-ls", "do-select"]);
    expect(cli.calls.find((c) => c.op === "do-select")!.argv).toEqual(["-C", "client:app", "do", "session.select", `session_id=${SESSION}`, `window_id=${WINDOW}`, "--json"]);
    expect(stderrText).toContain("Workspace [chapa] is already running in Rex; switched to it (use --new-window for a fresh one)");
    // D1: the switch line is marked routine where it is written, so the launcher tab can close.
    expect(routineText).toBe("Workspace [chapa] is already running in Rex; switched to it (use --new-window for a fresh one)\n");
  });

  it("reports the listing failure when neither the real switch nor its preview can choose an app", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const cli = fakeCli({
      ls: lsPresent,
      "session-view": () => ok("session-view", viewJson([blockId(1)])),
      "client-ls": () => fail("client-ls", "failed", "none", "boom"),
    });
    const deps = { targetDir: "/Users/me/code/chapa", cliFor: () => cli };
    const reason = "the Rex app clients cannot be listed (boom); run summon doctor";
    expect(maybeSwitchToExisting("chapa", false, { ...deps, dryRun: true })).toMatchObject({
      kind: "unshown", preview: expect.arrayContaining([`-- Not shown: ${reason}, or run summon open chapa`]),
    });
    expect(maybeSwitchToExisting("chapa", false, deps)).toEqual({ kind: "unshown" });
    expect(stderrText).toContain(`could not be shown (${reason}); run summon open chapa`);
  });

  it("reuse prefers the app attached to the caller's session over a newer unrelated app, with the several-apps notice (P7)", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const attached = { client_id: "client:mine", connected_at: "2026-10-29T07:00:00Z", connection_state: "connected", info: { kind: "app", label: "Laptop" }, session_ids: ["session:caller"] };
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1), blockId(5)])), "client-ls": () => ok("client-ls", { clients: [CLIENT, attached] }), "do-select": () => ok("do-select", {}) });
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli, callerSession: "session:caller" })).toEqual({ kind: "switched" });
    expect(cli.calls.find((c) => c.op === "do-select")!.argv[1]).toBe("client:mine");
    expect(stderrText).not.toContain("Several Rex apps");
    // Without a caller session the newest app wins and the user is told which one.
    cli.calls.length = 0;
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "switched" });
    expect(cli.calls.find((c) => c.op === "do-select")!.argv[1]).toBe("client:app");
    expect(stderrText).toContain("summon: note: Several Rex apps are connected; using Studio (client:app), not client:mine");
    // showRecordedWorkspace carries the same preference.
    cli.calls.length = 0;
    expect(showWorkspace(cli, liveRecord(), [], "session:caller")).toEqual({ shown: true, clientId: "client:mine" });
  });

  it("inside Rex a switch goes on to another connected app when the attached one refuses (charter F1 of v2.3.6)", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const attached = { client_id: "client:mine", connected_at: "2026-10-29T07:00:00Z", connection_state: "connected", info: { kind: "app", label: "Laptop" }, session_ids: ["session:caller"] };
    const refusing = new Set(["client:mine"]);
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1), blockId(5)])), "client-ls": () => ok("client-ls", { clients: [CLIENT, attached] }), "do-select": (argv) => refusing.has(argv[1]!) ? fail("do-select", "failed", "unknown", `${argv[1]} refused`) : ok("do-select", {}) });
    const deps = { targetDir: "/Users/me/code/chapa", cliFor: () => cli, callerSession: "session:caller" };
    expect(maybeSwitchToExisting("chapa", false, deps)).toEqual({ kind: "switched" });
    expect(cli.calls.filter((c) => c.op === "do-select").map((c) => c.argv[1])).toEqual(["client:mine", "client:app"]);
    expect(stderrText).toContain("summon: note: Several Rex apps are connected; using Studio (client:app), not client:mine (client:mine refused)\n");
    // The dry run still names no second app: the attached one is the choice, and nothing is asked.
    stderrText = "";
    expect(maybeSwitchToExisting("chapa", false, { ...deps, dryRun: true })).toMatchObject({ kind: "switched" });
    expect(stderrText).not.toContain("Several Rex apps");
  });

  it("switches in the next app when the newest one refuses; when every app refuses, the first reason is printed (known issue S3)", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const older = { ...CLIENT, client_id: "client:older", connected_at: "2026-10-29T07:00:00Z" };
    const refusing = new Set(["client:app"]);
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1), blockId(5)])), "client-ls": () => ok("client-ls", { clients: [CLIENT, older] }), "do-select": (argv) => refusing.has(argv[1]!) ? fail("do-select", "failed", "unknown", `${argv[1]} refused`) : ok("do-select", {}) });
    const deps = { targetDir: "/Users/me/code/chapa", cliFor: () => cli };
    expect(maybeSwitchToExisting("chapa", false, deps)).toEqual({ kind: "switched" });
    expect(stderrText).toContain("summon: note: Several Rex apps are connected; using Studio (client:older), not client:app (client:app refused)\n");
    refusing.add("client:older");
    stderrText = "";
    expect(maybeSwitchToExisting("chapa", false, deps)).toEqual({ kind: "unshown" });
    expect(stderrText).not.toContain("Several Rex apps");
    expect(stderrText).toContain("could not be shown (client:app refused); run summon open chapa");
  });

  it("a partial session focuses the first live pane before selecting", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(5)])), "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "focus": () => ok("focus", {}), "do-select": () => ok("do-select", {}) });
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "switched" });
    expect(stderrText).toContain("the root pane of chapa is closed; summon chapa --new-window starts the full layout"); // D4
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-view", "client-ls", "focus", "do-select"]);
    expect(cli.calls.find((c) => c.op === "focus")!.argv).toEqual(["focus", "-s", SESSION, blockId(5)]);
  });

  it("fills in a delayed pane file before probing and says when the session could not be shown", () => {
    writeLaunchManifest(manifestFor());
    const record = liveRecord();
    record.rex!.blocks = [record.rex!.blocks[0]!];
    withOwnedRecord("chapa", "replace", () => record);
    writePane(ID, "shell", SESSION, blockId(4));
    const cli = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1)])), "client-ls": () => ok("client-ls", { clients: [] }) });
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli })).toEqual({ kind: "unshown" });
    expect(readStatusRecord("chapa")!.rex!.blocks.map((b) => b.name)).toEqual(["editor", "shell"]);
    expect(stderrText).toContain("Workspace [chapa] is already running in Rex but could not be shown (no Rex app is connected; open Rex and pick [chapa]); run summon open chapa");
    expect(stderrText).not.toContain("switched to it");
    expect(routineText).toBe("");
  });

  it("showWorkspace reports a failed select, and showRecordedWorkspace needs a Rex record", () => {
    const record = liveRecord();
    const failing = fakeCli({ "client-ls": () => ok("client-ls", { clients: [CLIENT] }), "do-select": () => fail("do-select", "failed", "unknown", "select exploded") });
    expect(showWorkspace(failing, record)).toEqual({ shown: false, reason: "select exploded" });
    // @ts-expect-error showWorkspace takes only a Rex record with its identity (AR-L2)
    expect(typeof ((): unknown => showWorkspace(failing, unidentified(recordFor(ID))))).toBe("function");
    expect(showRecordedWorkspace("chapa", "/nonexistent/rex")).toEqual({ shown: false, reason: "chapa has no Rex record" });
    withOwnedRecord("chapa", "replace", liveRecord);
    // The failed listing preserves the CLI failure, including when the executable is missing.
    expect(showRecordedWorkspace("chapa", "/nonexistent/rex")).toEqual({ shown: false, reason: "the Rex app clients cannot be listed (rex binary not found); run summon doctor" });
  });
});

describe("maybeSwitchToExisting in a dry run (R2 K2): the same decision, read-only", () => {
  const liveRecord = () => recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }, { name: "sidebar", blockId: blockId(5), label: "sidebar · lazygit" }] } });
  const lsPresent = () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] });
  /** Every read a dry run may make (R2-S2: the client listing a real show makes); a writing call (focus, select) is not answered and throws. */
  const readOnlyCli = (present: string[], clients: unknown[] = [CLIENT]) => fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson(present)), "client-ls": () => ok("client-ls", { clients }) });
  const recordFile = () => readFileSync(join(STATUS_DIR, "chapa.json"), "utf-8");
  let stderrText = "";
  let errSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    stderrText = "";
    errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { stderrText += String(chunk); return true; });
  });
  afterEach(() => { errSpy.mockRestore(); });

  it("previews the switch to a running session with only ls, session.view and the client listing, and shows, focuses or prints nothing", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const before = recordFile();
    const cli = readOnlyCli([blockId(1), blockId(5)]);
    const decision = maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli, dryRun: true });
    expect(decision).toEqual({ kind: "switched", preview: [`-- Server: ${SERVER}`, `-- Session: ${SESSION} (use --new-window for a fresh one)`] });
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-view", "client-ls"]);
    expect(stderrText).toBe("");
    expect(recordFile()).toBe(before);
  });

  it("a partial session is previewed as a switch without the focus call a real run makes", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const cli = readOnlyCli([blockId(5)]);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli, dryRun: true })).toMatchObject({ kind: "switched" });
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-view", "client-ls"]);
  });

  it("applies a delayed pane file in memory: the decision matches the real run's, and the record on disk is not written", () => {
    writeLaunchManifest(manifestFor());
    const record = liveRecord();
    record.rex.blocks = [record.rex.blocks[0]!];
    withOwnedRecord("chapa", "replace", () => record);
    // Root closed; the only live pane is one whose file appeared after adoption, so only the refreshed mapping sees it live.
    writePane(ID, "shell", SESSION, blockId(4));
    const before = recordFile();
    const cli = readOnlyCli([blockId(4)]);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli, dryRun: true })).toMatchObject({ kind: "switched" });
    expect(recordFile()).toBe(before);
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-view", "client-ls"]);
  });

  it("refuses, proceeds and applies --new-window and the other-checkout rule exactly as the real run does", () => {
    withOwnedRecord("chapa", "replace", liveRecord);
    const real = fakeCli({ "ls": lsPresent, "session-view": () => ok("session-view", viewJson([blockId(1)])) });
    const dry = readOnlyCli([blockId(1)]);
    for (const [newWindow, targetDir] of [[false, "/Users/me/other/chapa"], [true, "/Users/me/other/chapa"], [true, "/Users/me/code/chapa"]] as const) {
      const expected = maybeSwitchToExisting("chapa", newWindow, { targetDir, cliFor: () => real });
      expect(maybeSwitchToExisting("chapa", newWindow, { targetDir, cliFor: () => dry, dryRun: true })).toEqual(expected);
    }
    const offline = fakeCli({ ls: () => fail("ls", "unreachable", "none", "no socket") });
    const unknown = maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => offline, dryRun: true });
    expect(unknown).toMatchObject({ kind: "refused", reason: expect.stringContaining("could not be verified") });
    const gone = fakeCli({ ls: () => ok("ls", { sessions: [] }) });
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => gone, dryRun: true })).toEqual({ kind: "proceed" });
    withOwnedRecord("chapa", "replace", () => unidentified(liveRecord()));
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => gone, dryRun: true })).toMatchObject({ kind: "refused", reason: expect.stringContaining("no Rex identity") });
  });
});

describe("a launch dry run after late adoption, with the app clients and notices of a real run (R2-S2)", () => {
  const SESSION_B = "session:0000bbbb-0000-0000-0000-000000000001";
  const TARGET = "/Users/me/code/chapa";
  const dryNote = (text: string) => `summon: note: a real run reports: ${text}\n`;
  /** Every file under the status directory with its content: a dry run leaves each as it was. */
  const files = () => readdirSync(STATUS_DIR, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => `${join(entry.parentPath, entry.name)} ${readFileSync(join(entry.parentPath, entry.name), "utf-8")}`)
    .sort();
  /** A server whose sessions each show one block; reads only, plus the client listing and select of a real show. */
  const server = (sessions: Record<string, string>, clients: unknown[] = [CLIENT]) => fakeCli({
    "ls": () => ok("ls", { sessions: Object.keys(sessions).map((session_id) => ({ session_id, label: "chapa" })) }),
    "session-view": (_argv, input) => {
      const id = JSON.parse(input!).session_id as string;
      return sessions[id] ? ok("session-view", { ...viewJson([sessions[id]!]), session_id: id }) : fail("session-view", "not-found", "none", "session not found");
    },
    "client-ls": () => ok("client-ls", { clients }),
    "do-select": () => ok("do-select", {}),
  });
  let stderrText = "";
  let errSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    stderrText = "";
    errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { stderrText += String(chunk); return true; });
  });
  afterEach(() => { errSpy.mockRestore(); });

  // (c) The notices and the record of the real launch's late adoption (adoptOrphansForLaunch), forecast without a write.
  const cases: Array<[label: string, seed: () => void, sessions: Record<string, string>]> = [
    ["a lost answer whose session runs, with no record", () => {
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
    }, { [SESSION]: blockId(1) }],
    ["a launch whose session is gone", () => {
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
    }, {}],
    ["an unreadable launch lock (R2 K5)", () => {
      writeLaunchManifest(manifestFor());
      writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
      writePane(ID2, "editor", SESSION, blockId(1));
      writeFileSync(`${launchLockFile("chapa")}.lock`, "not a lock directory");
    }, {}],
    ["two live launches: the requested checkout's is adopted, the other is an extra session", () => {
      writeLaunchManifest(manifestFor(ID, { directory: "/Users/me/other/chapa" }));
      writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
      writePane(ID, "editor", SESSION_B, blockId(2));
      writePane(ID2, "editor", SESSION, blockId(1));
    }, { [SESSION]: blockId(1), [SESSION_B]: blockId(2) }],
    ["an older live launch adopted, then a newer launch whose session is gone (review D1)", () => {
      writeLaunchManifest(manifestFor());
      writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
      writePane(ID, "editor", SESSION, blockId(1));
      writePane(ID2, "editor", SESSION_B, blockId(2));
    }, { [SESSION]: blockId(1) }],
    ["an older gone launch removed, then a newer live launch adopted", () => {
      writeLaunchManifest(manifestFor());
      writeLaunchManifest(manifestFor(ID2, { startedAt: "2026-10-29T11:00:00.000Z" }));
      writePane(ID, "editor", SESSION_B, blockId(2));
      writePane(ID2, "editor", SESSION, blockId(1));
    }, { [SESSION]: blockId(1) }],
    ["an unreadable record over a gone launch", () => {
      writeFileSync(join(STATUS_DIR, "chapa.json"), "{");
      writeLaunchManifest(manifestFor());
      writePane(ID, "editor", SESSION, blockId(1));
    }, {}],
  ];
  it.each(cases)("%s: forecasts the real adoption's notices and record, writes nothing and makes only the real run's reads", (_label, seed, sessions) => {
    seed();
    const before = files();
    const dry = server(sessions);
    const forecast = previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: dry }), TARGET);
    expect(files()).toEqual(before);
    const real = server(sessions);
    const reported = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: real }), TARGET).notices.map((notice) => notice.text);
    expect(reported.length).toBeGreaterThan(0);
    expect(forecast.notices).toEqual(reported);
    expect(forecast.record ?? null).toEqual(readStatusRecord("chapa"));
    const realOps = new Set(real.calls.map((call) => call.op));
    expect(dry.calls.map((call) => call.op).filter((op) => !realOps.has(op))).toEqual([]);
  });

  it.each([TARGET, "/other/chapa"])("switches to the newer session when a launch supersedes unreadable-record recovery of %s after PASS 1", (orphanDir) => {
    const file = join(STATUS_DIR, "chapa.json");
    writeFileSync(file, "{");
    writeLaunchManifest(manifestFor(ID, { directory: orphanDir }));
    writePane(ID, "editor", SESSION, blockId(1));
    const newer = recordFor(ID2);
    const sessions: Record<string, string> = { [SESSION]: blockId(1) };
    const cli = server(sessions);
    const listings = sessionListings();
    statusTestHooks.beforeLock = () => {
      delete statusTestHooks.beforeLock;
      sessions[newer.rex.sessionId] = newer.rex.rootBlockId;
      writeFileSync(file, JSON.stringify(newer));
    };
    const { notices } = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }, { listings }), TARGET);
    expect(notices.map(n => n.text)).toEqual(["another launch of chapa published meanwhile; nothing adopted or removed"]);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => cli, listings })).toEqual({ kind: "switched" });
    expect(cli.calls.filter(call => call.op === "do-select").map(call => call.argv)).toEqual([
      expect.arrayContaining([`session_id=${newer.rex.sessionId}`]),
    ]);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
  });

  it("adopts the live launch when the unreadable record is deleted between PASS 1 and PASS 2, and makes no second session (V2)", () => {
    const file = join(STATUS_DIR, "chapa.json");
    writeFileSync(file, "{");
    writeLaunchManifest(manifestFor(ID, { directory: TARGET }));
    writePane(ID, "editor", SESSION, blockId(1));
    bootstrapped(ID);
    const cli = server({ [SESSION]: blockId(1) });
    const listings = sessionListings();
    statusTestHooks.beforeLock = () => {
      delete statusTestHooks.beforeLock;
      rmSync(file);
    };
    const { notices } = adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: cli }, { listings }), TARGET);
    expect(notices.map(n => n.text)).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    expect(readStatusRecord("chapa")).toMatchObject({ launchId: ID, rex: { sessionId: SESSION } });
    expect(maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => cli, listings })).toEqual({ kind: "switched" });
    expect(cli.calls.filter(call => call.op === "do-select").map(call => call.argv)).toEqual([
      expect.arrayContaining([`session_id=${SESSION}`]),
    ]);
    expect(cli.calls.map(call => call.op)).not.toContain("session-create");
  });

  // (a) A lost answer the real launch adopts first, then switches to.
  it("previews the switch a real launch makes after adopting a lost answer, printing the adoption as a real run's report", () => {
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
    bootstrapped(ID);
    const before = files();
    const dry = server({ [SESSION]: blockId(1) });
    const adoption = previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: dry }), TARGET);
    // The Rex backend prints the forecast's notices before the decision, as below (R2-S2).
    for (const text of adoption.notices) realRunReports(text);
    const decision = maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => dry, dryRun: true, record: adoption.record });
    expect(decision).toEqual({ kind: "switched", preview: [`-- Server: ${SERVER}`, `-- Session: ${SESSION} (use --new-window for a fresh one)`] });
    expect(stderrText).toBe(dryNote(`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`));
    expect(files()).toEqual(before);
    expect(dry.calls.map((call) => call.op)).not.toContain("do-select");
    // The real run: adopt, then switch.
    const real = server({ [SESSION]: blockId(1) });
    adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: real }), TARGET);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => real })).toEqual({ kind: "switched" });
  });

  it("an adopted record of another checkout is refused as the real run refuses it", () => {
    writeLaunchManifest(manifestFor(ID, { directory: "/Users/me/other/chapa" }));
    writePane(ID, "editor", SESSION, blockId(1));
    const dry = server({ [SESSION]: blockId(1) });
    const adoption = previewAdoptionForLaunch("chapa", depsFor({ [SERVER]: dry }), TARGET);
    const decision = maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => dry, dryRun: true, record: adoption.record });
    const real = server({ [SESSION]: blockId(1) });
    adoptOrphansForLaunch("chapa", depsFor({ [SERVER]: real }), TARGET);
    expect(decision).toEqual(maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => real }));
    expect(decision).toMatchObject({ kind: "refused" });
  });

  // (b) No connected app client: the real switch ends "unshown"; the preview says so with the real run's reason.
  it("with no connected app client previews the unshown outcome with the real run's reason", () => {
    withOwnedRecord("chapa", "replace", () => recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }] } }));
    const dry = server({ [SESSION]: blockId(1) }, []);
    const decision = maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => dry, dryRun: true });
    const reason = "no Rex app is connected; open Rex and pick [chapa]";
    expect(decision).toEqual({ kind: "unshown", preview: [`-- Server: ${SERVER}`, `-- Session: ${SESSION} (use --new-window for a fresh one)`, `-- Not shown: ${reason}, or run summon open chapa`] });
    expect(stderrText).toBe("");
    const real = server({ [SESSION]: blockId(1) }, []);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => real })).toEqual({ kind: "unshown" });
    expect(stderrText).toContain(`could not be shown (${reason}); run summon open chapa`);
  });

  it("with several app clients notes the real run's choice as its report, and still previews the switch", () => {
    withOwnedRecord("chapa", "replace", () => recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }] } }));
    const older = { ...CLIENT, client_id: "client:old", connected_at: "2026-10-28T08:00:00Z" };
    const dry = server({ [SESSION]: blockId(1) }, [CLIENT, older]);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => dry, dryRun: true })).toMatchObject({ kind: "switched" });
    const dryText = stderrText;
    stderrText = "";
    const real = server({ [SESSION]: blockId(1) }, [CLIENT, older]);
    maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => real });
    const realNote = stderrText.split("\n").find((line) => line.includes("Several Rex apps"))!;
    expect(realNote).toBe("summon: note: Several Rex apps are connected; using Studio (client:app), not client:old");
    expect(dryText).toBe(dryNote(realNote.replace("summon: note: ", "")));
  });

  it("marks the pane-file notices of a real read as its report", () => {
    writeLaunchManifest(manifestFor());
    withOwnedRecord("chapa", "replace", () => recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }] } }));
    writePane(ID, "right-1", SESSION, blockId(3), { raw: "nope" });
    maybeSwitchToExisting("chapa", false, { targetDir: TARGET, cliFor: () => server({ [SESSION]: blockId(1) }), dryRun: true });
    expect(stderrText).toBe(dryNote("pane right-1 of chapa has an unreadable pane file; summon clean chapa --orphans names it"));
  });
});

describe("paneMappingAdditions (the read half of refreshPaneMapping)", () => {
  it("reads the delayed pane files and their defects without writing the record", () => {
    writeLaunchManifest(manifestFor());
    const record = recordFor(ID, { rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor · vim" }] } });
    withOwnedRecord("chapa", "replace", () => record);
    writePane(ID, "shell", SESSION, blockId(4));
    writePane(ID, "right-1", SESSION, blockId(3), { raw: "nope" });
    const before = readFileSync(join(STATUS_DIR, "chapa.json"), "utf-8");
    expect(paneMappingAdditions(record)).toEqual({
      notices: ["pane right-1 of chapa has an unreadable pane file; summon clean chapa --orphans names it"],
      additions: [{ name: "shell", blockId: blockId(4), label: "shell" }],
    });
    expect(readFileSync(join(STATUS_DIR, "chapa.json"), "utf-8")).toBe(before);
    expect(paneMappingAdditions(recordFor(ID, { panes: ["editor"] }))).toEqual({ notices: [], additions: [] });
  });
});

describe("PE-L1: one session listing per server per launch", () => {
  let errSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true); });
  afterEach(() => { errSpy.mockRestore(); });

  function relaunchCli() {
    return fakeCli({
      // The record's session (cccc) is gone; the orphan's session is listed.
      "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
      "session-view": () => ok("session-view", viewJson([blockId(1)])),
      "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
      "do-select": () => ok("do-select", {}),
      "session-create": () => ok("session-create", createdJson),
    });
  }

  function seedRelaunch(): void {
    withOwnedRecord("chapa", "replace", () => recordFor(ID2));
    writeLaunchManifest(manifestFor());
    writePane(ID, "editor", SESSION, blockId(1));
  }

  // Charter locks-reads O3 of v2.3.7.
  describe("a launch that ended before it had a Rex session", () => {
    const named = (...labels: string[]) => ({ sessions: labels.map((label, i) => ({ session_id: `session:0000dddd-0000-0000-0000-00000000000${i}`, label })) });
    const read = (listing: unknown, overrides: Partial<LaunchManifest> = {}) => {
      writeLaunchManifest(manifestFor(ID, overrides));
      const cli = fakeCli({ ls: () => ok("ls", listing), "session-view": () => ok("session-view", viewJson([blockId(1)])) });
      return { notices: adoptOrphans("chapa", depsFor({ [SERVER]: cli })), kept: existsSync(launchArtifactPaths("chapa", ID).manifest), cli };
    };

    it("is removed when it is old and two listings have no session of its name", () => {
      const { notices, kept, cli } = read(named("other"));
      expect(notices).toEqual([`removed the files of earlier launch ${ID} (it ended before it had a Rex session)`]);
      expect(kept).toBe(false);
      expect(cli.calls.map((c) => c.op)).toEqual(["ls", "ls"]);
    });

    it.each([
      ["a session of its name exists", named("other", "chapa"), {}],
      ["the listing is empty", named(), {}],
      ["it started a moment ago", named("other"), { startedAt: new Date().toISOString() }],
    ])("is kept and reported when %s", (_why, listing, overrides) => {
      const { notices, kept } = read(listing, overrides);
      expect(notices).toEqual([`earlier launch ${ID} of chapa never confirmed its session; summon clean chapa --orphans names it`]);
      expect(kept).toBe(true);
    });

    it("is kept when a session created at its start was renamed since, and removed when that session is of another time", () => {
      const startedAt = new Date(Date.now() - 3_600_000);
      const v7 = (ms: number) => { const hex = ms.toString(16).padStart(12, "0"); return `session:${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000001`; };
      const listing = (ms: number) => ({ sessions: [{ session_id: v7(ms), label: "renamed" }] });
      expect(read(listing(startedAt.getTime() + 900), { startedAt: startedAt.toISOString() }).kept).toBe(true);
      expect(read(listing(startedAt.getTime() + 1_800_000), { startedAt: startedAt.toISOString() }).kept).toBe(false);
    });

    // Recheck finding N2 of v2.3.13: renamed, and created far from the launch time (another clock, a suspended launcher).
    it.each([["is kept while the session that its manifest names is open", true], ["is removed when another session is open", false]])("%s, whatever its name and time", (_name, kept) => {
      const [open] = named("renamed").sessions;
      expect(read(named("renamed"), { session: kept ? open!.session_id : SESSION }).kept).toBe(kept);
    });

    it("is kept while its launcher lives, also when the launch lock has expired (Ctrl+Z)", () => {
      const lock = `${launchLockFile("chapa")}.lock`;
      mkdirSync(lock, { recursive: true });
      const token = join(lock, `${process.pid}-0f8fad5b-d9cb-469f-a165-70867728950e.owner`);
      writeFileSync(token, "");
      utimesSync(token, new Date(0), new Date(0));
      expect(read(named("other"))).toMatchObject({ kept: true, notices: [expect.stringContaining("never confirmed its session")] });
    });

    it("is kept while the launcher that its manifest names lives, also without a launch lock", () => {
      const launcher = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 3_600_000);
      try {
        const launch = { startedAt: new Date(now + 1000).toISOString() };
        expect(read(named("other"), { ...launch, launcherPid: launcher.pid! }).kept).toBe(true);
        expect(read(named("other"), launch).kept).toBe(false);
      } finally {
        vi.mocked(Date.now).mockRestore();
        launcher.kill("SIGKILL");
      }
    });

    it("is kept when only the first listing lacks a session of its name", () => {
      writeLaunchManifest(manifestFor());
      let asked = 0;
      const cli = fakeCli({ ls: () => ok("ls", ++asked === 1 ? named("other") : named("other", "chapa")) });
      expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([expect.stringContaining("never confirmed its session")]);
    });
  });

  // Charter locks-reads O2 of v2.3.7.
  describe("awaitInterruptedLaunch", () => {
    const run = (labels: string[], startedAt = new Date().toISOString(), arrivesAfter = 3) => {
      writeLaunchManifest(manifestFor(ID, { startedAt }));
      const cli = fakeCli({ ls: () => ok("ls", { sessions: labels.map((label) => ({ session_id: SESSION, label })) }) });
      let waits = 0;
      awaitInterruptedLaunch("chapa", { cliFor: () => cli }, () => {}, () => { if (++waits === arrivesAfter) writePane(ID, "editor", SESSION, blockId(1)); });
      return { waits, calls: cli.calls.length };
    };

    it("waits until the root pane of the interrupted launch writes its file", () => {
      expect(run(["chapa"])).toEqual({ waits: 3, calls: 1 });
    });

    it("gives up after five seconds", () => {
      expect(run(["chapa"], undefined, Infinity)).toEqual({ waits: 50, calls: 1 });
    });

    it("waits five seconds in all for several interrupted launches, and says so once", () => {
      const startedAt = new Date().toISOString();
      for (const id of [ID, ID2]) writeLaunchManifest(manifestFor(id, { startedAt }));
      const cli = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }) });
      let waits = 0;
      const said = vi.fn();
      awaitInterruptedLaunch("chapa", { cliFor: () => cli }, said, () => { waits++; });
      expect(waits).toBe(50);
      expect(said).toHaveBeenCalledTimes(1);
      expect(cli.calls).toHaveLength(1);
    });

    it("does not wait for a session that another launch's pane file names", () => {
      writeLaunchManifest(manifestFor(ID2));
      writePane(ID2, "editor", SESSION, blockId(1));
      expect(run(["chapa"])).toEqual({ waits: 0, calls: 1 });
    });

    it("asks Rex once whose block a pane file without a session names, and does not wait for that session", () => {
      writeLaunchManifest(manifestFor(ID, { startedAt: new Date().toISOString() }));
      writeLaunchManifest(manifestFor(ID2));
      writePane(ID2, "editor", "", blockId(1));
      const cli = fakeCli({
        ls: () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
        "block-inspect": () => ok("block-inspect", { session_id: SESSION, block: { block_id: blockId(1) } }),
      });
      const said = vi.fn();
      awaitInterruptedLaunch("chapa", { cliFor: () => cli }, said, () => {});
      expect(said).not.toHaveBeenCalled();
      expect(cli.calls).toHaveLength(2);
    });

    it("does not wait for a session created before the launch, and a dry run only learns of the wait", () => {
      const startedAt = new Date().toISOString();
      const created = (ms: number) => `session:${(Date.parse(startedAt) + ms).toString(16).padStart(12, "0").replace(/^(.{8})(.{4})$/, "$1-$2")}-7000-8000-000000000001`;
      writeLaunchManifest(manifestFor(ID, { startedAt }));
      const waitsFor = (sessionId: string) => {
        const said = vi.fn();
        const cli = fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: sessionId, label: "chapa" }] }) });
        awaitInterruptedLaunch("chapa", { cliFor: () => cli }, said, null);
        return said.mock.calls.length;
      };
      expect([waitsFor(created(-62_000)), waitsFor(created(-5000)), waitsFor(created(300))]).toEqual([0, 0, 1]);
    });

    it("waits for a restart whose line runs, never for one whose line no shell has read", () => {
      withOwnedRecord("chapa", "replace", () => recordFor(ID2));
      writeLaunchManifest(manifestFor(ID, { startedAt: new Date().toISOString(), restarts: RECORDED }));
      const cli = fakeCli({});
      let waits = 0;
      const wait = () => { if (++waits === 2) writePane(ID, "editor", SESSION, blockId(1)); };
      writeFileSync(launchArtifactPaths("chapa", ID).paneSetup("editor"), "");
      awaitInterruptedLaunch("chapa", { cliFor: () => cli }, () => {}, wait);
      expect(waits).toBe(0);
      rmSync(launchArtifactPaths("chapa", ID).paneSetup("editor"));
      awaitInterruptedLaunch("chapa", { cliFor: () => cli }, () => {}, wait);
      expect([waits, cli.calls.length]).toEqual([2, 0]);
    });

    it("waits for the rex process of a killed launcher without a dead lock, and refuses when it stays (N1 of the v2.3.11 recheck)", () => {
      const said = vi.fn();
      let left = Infinity;
      const find = vi.fn(() => (left-- > 0 ? { pid: 4242, launchId: ID } : undefined));
      const cliFor = () => fakeCli({});
      expect(awaitOrphanedCreate("chapa", cliFor, said, () => {}, find)).toBe("an earlier launch of chapa was killed, and the rex process that it started (4242) still runs and can still create a session. Wait until it ends, or stop it with kill 4242, then retry.");
      left = 2;
      find.mockClear();
      expect(awaitOrphanedCreate("chapa", cliFor, said, () => {}, find)).toBeUndefined();
      expect(find).toHaveBeenCalledTimes(3);
      expect(said.mock.calls).toEqual([[[ID]], [[ID]]]);
    });

    it("the wait for a left rex process counts the time of its looks (N4 of the v2.3.11 recheck)", () => {
      vi.useFakeTimers();
      try {
        const start = Date.now();
        const slow = () => { vi.setSystemTime(Date.now() + 500); return { pid: 4242, launchId: ID }; };
        expect(awaitOrphanedCreate("chapa", () => fakeCli({}), () => {}, (ms) => { vi.setSystemTime(Date.now() + ms); }, slow)).toContain("kill 4242");
        expect(Date.now() - start).toBeLessThanOrEqual(13_500);
      } finally {
        vi.useRealTimers();
      }
    });

    it("a launch that finds its workspace running does not wait for a left rex process (N3 of the v2.3.11 recheck)", () => {
      seedRelaunch();
      const said = vi.fn();
      const identity = readStatusRecord("chapa")!.rex!;
      const cli = fakeCli({
        ls: () => ok("ls", { sessions: [{ session_id: identity.sessionId, label: "chapa" }] }),
        "session-view": () => ok("session-view", viewJson(identity.blocks.map((block) => block.blockId))),
      });
      expect(awaitOrphanedCreate("chapa", () => cli, said, () => {}, () => ({ pid: 4242, launchId: ID }))).toBeUndefined();
      expect(said).not.toHaveBeenCalled();
    });

    it("a launch that holds the lock waits with the event loop free, so Ctrl+C can end it (review N1 of v2.3.11)", async () => {
      let looks = 0;
      let fired = 0;
      const timer = setInterval(() => { fired++; }, 20);
      try {
        const said = vi.fn();
        expect(await awaitDiedLauncher("chapa", () => fakeCli({}), said, () => (++looks < 3 ? { pid: 4242, launchId: ID } : undefined))).toBeUndefined();
        expect(said).toHaveBeenCalledOnce();
      } finally {
        clearInterval(timer);
      }
      expect(looks).toBe(3);
      expect(fired).toBeGreaterThan(2);
    });

    it("takes only a rex process that started with an unconfirmed launch of this project (review D2 of v2.3.11)", () => {
      const at = Date.parse("2026-12-22T08:00:00.500Z");
      const lstart = (ms: number): string => new Date(ms).toString().slice(0, 24) + "\n";
      const asked: string[] = [];
      const answers = (started: Record<string, string | undefined>) => (file: string, args: string[]): string | undefined => {
        asked.push(file);
        return file.endsWith("pgrep") ? Object.keys(started).join("\n") + "\n" : started[args.at(-1)!];
      };
      expect(orphanedCreate("chapa", answers({ 4242: lstart(at) }))).toBeUndefined();
      expect(asked).toEqual([]); // no unconfirmed launch: no process is looked for
      writeLaunchManifest(manifestFor(ID, { startedAt: new Date(at).toISOString() }));
      expect(orphanedCreate("chapa", answers({ 4242: lstart(at - 60_000), 4243: lstart(at + 60_000) }))).toBeUndefined();
      expect(orphanedCreate("chapa", answers({ 4242: lstart(at - 60_000), 4243: lstart(at + 2000) }))).toEqual({ pid: 4243, launchId: ID });
      expect(orphanedCreate("chapa", answers({ 4244: undefined }))).toEqual({ pid: 4244, launchId: ID }); // a start time that cannot be read proves nothing
      expect(orphanedCreate("chapa", () => undefined)).toBeUndefined();
      writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, `${blockId(1)}\n${SESSION}\n`);
      expect(orphanedCreate("chapa", answers({ 4243: lstart(at + 2000) }))).toBeUndefined();
    });

    it("a rex process that names its launch is matched by that name only (N2 of the v2.3.11 recheck)", () => {
      const at = Date.parse("2026-12-22T08:00:00.500Z");
      const line = (mark: string): string => `${new Date(at).toString().slice(0, 24)} rex api call session.create - HOME=/Users/u SUMMON_REX_CREATE=${mark} PATH=/bin\n`;
      const answers = (marks: Record<string, string>) => (file: string, args: string[]): string => file.endsWith("pgrep") ? Object.keys(marks).join("\n") : line(marks[args.at(-1)!]!);
      writeLaunchManifest(manifestFor(ID, { startedAt: new Date(at).toISOString() }));
      expect(orphanedCreate("chapa", answers({ 4242: ID2 }))).toBeUndefined(); // another project's launch of the same second
      expect(orphanedCreate("chapa", answers({ 4242: ID2, 4243: ID }))).toEqual({ pid: 4243, launchId: ID });
    });

    it("does not wait without a session of its name, for an older launch, or while another launch holds the lock", () => {
      expect(run(["other"])).toEqual({ waits: 0, calls: 1 });
      expect(run(["chapa"], "2026-10-29T09:00:00.000Z")).toEqual({ waits: 0, calls: 0 });
      expect(withFileLock(launchLockFile("chapa"), "launch", () => run(["chapa"]))).toEqual({ waits: 0, calls: 0 });
    });
  });

  it("adoption shares its listings between the current record and every earlier launch, and lists a missing session twice", () => {
    seedRelaunch();
    const cli = relaunchCli();
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: cli }))).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    expect(cli.calls.filter((c) => c.op === "ls")).toHaveLength(2);
  });

  it("adoption, the P2 switch and the kept-session check share one listing; the switch still views the session itself", () => {
    seedRelaunch();
    bootstrapped(ID);
    const cli = relaunchCli();
    const listings = sessionListings();
    const { notices } = adoptOrphansForLaunch("chapa", { ...depsFor({ [SERVER]: cli }), listings }, "/Users/me/code/chapa");
    expect(notices.map((n) => n.text)).toEqual([`adopted earlier launch ${ID} of chapa (Rex session ${SESSION})`]);
    expect(maybeSwitchToExisting("chapa", false, { targetDir: "/Users/me/code/chapa", cliFor: () => cli, listings })).toEqual({ kind: "switched" });
    expect(keptSession("chapa", () => cli, listings)?.keeps).toEqual([ID]);
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "ls", "session-view", "session-view", "client-ls", "do-select", "session-view"]);
    // Without a shared listing each probe lists again (the earlier behavior stays available to other callers).
    expect(sessionState(cli, readStatusRecord("chapa")!.rex!, "chapa").state).toBe("active");
    expect(cli.calls.filter((c) => c.op === "ls")).toHaveLength(3);
  });

  it("P13: createWorkspace never reuses the launch's listing; its `before` snapshot is listed right before session.create", async () => {
    seedRelaunch();
    const cli = relaunchCli();
    const listings = sessionListings();
    adoptOrphansForLaunch("chapa", { ...depsFor({ [SERVER]: cli }), listings }, "/Users/me/code/chapa");
    keptSession("chapa", () => cli, listings);
    const before = cli.calls.length;
    await createWorkspace(manifestFor(ID2), fullBuild().request, ctxFor(cli));
    expect(cli.calls.slice(before).map((c) => c.op).slice(0, 2)).toEqual(["ls", "session-create"]);
  });
});

const TILED = "layer:0000aaaa-0000-0000-0000-0000000000a0";
/** A `session.view` answer: one tiled layer and any number of floating layers. */
function layersView(tiled: string[], floating: Array<{ layerId?: string; blocks: string[]; state?: string }> = []) {
  const blocks = (ids: string[]) => ids.map((id) => ({ block_id: id, host_id: "host-1" }));
  return {
    session_id: SESSION, label: "chapa", revision: 4,
    windows: [{ window_id: WINDOW, label: "[chapa]", layers: [
      { layer_id: TILED, kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: blocks(tiled) },
      ...floating.map((f, i) => ({ layer_id: f.layerId ?? `layer:0000aaaa-0000-0000-0000-0000000000c${i}`, kind: "floating", ...(f.state ? { state: f.state } : {}), bounds: [0.5, 0.5, 0.48, 0.46], layout: null, blocks: blocks(f.blocks) })),
    ] }],
  };
}

// --- Background panes: float and minimize after the create (plan D1, D2, D5, D6; stuck states S1 to S7) ---

describe("createWorkspace: background panes", () => {
  const LAYER = "layer:0000aaaa-0000-0000-0000-0000000000b1";
  const FLOAT_ARGV = ["api", "call", "session.float_block", "-"];
  const STATE_ARGV = ["api", "call", "session.set_layer_state", "-"];

  /** Answers for a launch that minimizes; `over` replaces one op. */
  function answers(over: Partial<Record<RexResult["op"], Answer>> = {}): Partial<Record<RexResult["op"], Answer>> {
    return {
      "ls": () => ok("ls", { sessions: [] }),
      "session-create": () => ok("session-create", createdJson),
      "api-describe": () => ok("api-describe", {}),
      "block-float": () => ok("block-float", { layer_id: LAYER, revision: 2 }),
      "layer-state": () => ok("layer-state", { revision: 3 }),
      "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
      "do-select": () => ok("do-select", {}),
      ...over,
    };
  }

  const ops = (cli: { calls: Recorded[] }) => cli.calls.map((c) => c.op);

  it("floats and minimizes the pane after the create and before the app shows the session", async () => {
    const cli = fakeCli(answers());
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).toEqual(["ls", "session-create", "api-describe", "block-float", "layer-state", "client-ls", "do-select"]);
    expect(cli.calls[2]).toMatchObject({ argv: ["api", "describe", "session.set_layer_state"], timeoutMs: 5000 });
    expect(cli.calls[3]).toMatchObject({ argv: FLOAT_ARGV, timeoutMs: 5000 });
    expect(JSON.parse(cli.calls[3]!.input!)).toEqual({ session_id: SESSION, block_id: blockId(4), bounds: [0.5, 0.5, 0.48, 0.46] });
    expect(cli.calls[4]).toMatchObject({ argv: STATE_ARGV, timeoutMs: 5000 });
    expect(JSON.parse(cli.calls[4]!.input!)).toEqual({ session_id: SESSION, layer_id: LAYER, state: "minimized" });
    expect(outcome.kind).toBe("created");
    if (outcome.kind !== "created") return;
    expect(outcome.ids.minimized).toEqual(["shell"]);
    expect(outcome.notices).toEqual([]);
    // The panes keep their identity: the minimized pane is still recorded with its block.
    expect(outcome.ids.blocks.find((b) => b.name === "shell")?.blockId).toBe(blockId(4));
  });

  it("makes no extra call and reports nothing minimized without a minimize list", async () => {
    const cli = fakeCli(answers());
    const outcome = await createWorkspace(manifestFor(), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).toEqual(["ls", "session-create", "client-ls", "do-select"]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toBeUndefined();
  });

  it("cascades the float bounds of several panes and keeps the manifest order", async () => {
    const cli = fakeCli(answers());
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    const floats = cli.calls.filter((c) => c.op === "block-float").map((c) => JSON.parse(c.input!));
    expect(floats.map((f) => f.block_id)).toEqual([blockId(2), blockId(4)]);
    expect(floats.map((f) => f.bounds)).toEqual([floatBounds(0), floatBounds(1)]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["editor-2", "shell"]);
  });

  it("S1: a Rex build without session.set_layer_state floats nothing and says so", async () => {
    const cli = fakeCli(answers({ "api-describe": () => fail("api-describe", "not-found", "none", 'Error: API method "session.set_layer_state" not found. Run rex api list') }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).toEqual(["ls", "session-create", "api-describe", "client-ls", "do-select"]);
    expect(outcome.kind).toBe("created");
    expect(outcome.notices).toEqual(["this Rex build cannot minimize floating panes (session.set_layer_state is missing); shell stays in the layout. Update Rex to use background panes."]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toBeUndefined();
  });

  it("S1: several panes are named in one notice", async () => {
    const cli = fakeCli(answers({ "api-describe": () => fail("api-describe", "not-found", "none") }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.notices).toEqual(["this Rex build cannot minimize floating panes (session.set_layer_state is missing); editor-2, shell stay in the layout. Update Rex to use background panes."]);
  });

  it("S2: a capability check that fails floats nothing and names the reason", async () => {
    const cli = fakeCli(answers({ "api-describe": () => fail("api-describe", "timeout", "none", "rex did not answer in time") }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).toEqual(["ls", "session-create", "api-describe", "client-ls", "do-select"]);
    expect(outcome.notices).toEqual(["could not check whether Rex can minimize floating panes (rex did not answer in time); shell stays in the layout as a normal split"]);
  });

  it("S3: a rejected float of a block the view shows tiled leaves it a normal split", async () => {
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "rejected", "none", "bad_request: bounds"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 4, 5].map(blockId))),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).toEqual(["ls", "session-create", "api-describe", "block-float", "session-view", "client-ls", "do-select"]);
    expect(outcome.kind).toBe("created");
    expect(outcome.notices).toEqual(["pane shell stays in the layout as a normal split (bad_request: bounds)"]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toBeUndefined();
  });

  it("S3: a float whose answer was lost but whose block the view shows floating goes on to minimize that layer", async () => {
    const seen = "layer:0000aaaa-0000-0000-0000-0000000000d1";
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "timeout", "unknown", "rex did not answer in time"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId), [{ layerId: seen, blocks: [blockId(4)] }])),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(JSON.parse(cli.calls.find((c) => c.op === "layer-state")!.input!)).toEqual({ session_id: SESSION, layer_id: seen, state: "minimized" });
    expect(outcome.notices).toEqual([]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
  });

  it("S3: a float answer without a layer id is read from the view the same way", async () => {
    const cli = fakeCli(answers({
      "block-float": () => ok("block-float", { revision: 2 }),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId), [{ layerId: LAYER, blocks: [blockId(4)] }])),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(JSON.parse(cli.calls.find((c) => c.op === "layer-state")!.input!).layer_id).toBe(LAYER);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
  });

  it("S4: a layer that floats but could not be minimized is named, with the step to finish it", async () => {
    const cli = fakeCli(answers({
      "layer-state": () => fail("layer-state", "rejected", "none", "bad_request: no visible pane"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId), [{ layerId: LAYER, blocks: [blockId(4)] }])),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.notices).toEqual(["pane shell floats over the layout but could not be minimized (bad_request: no visible pane); minimize it in Rex"]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toBeUndefined();
  });

  it("S4: a minimize whose answer was lost but whose layer the view shows minimized counts as done", async () => {
    const cli = fakeCli(answers({
      "layer-state": () => fail("layer-state", "timeout", "unknown", "rex did not answer in time"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId), [{ layerId: LAYER, blocks: [blockId(4)], state: "minimized" }])),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.notices).toEqual([]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
  });

  it("S7: when Rex stops answering the pass ends after the first unanswered call, naming what may float and what stays", async () => {
    let floats = 0;
    const cli = fakeCli(answers({
      "block-float": () => (++floats === 1 ? ok("block-float", { layer_id: LAYER, revision: 2 }) : fail("block-float", "timeout", "unknown", "rex did not answer in time")),
      "session-view": () => fail("session-view", "timeout", "none", "rex did not answer in time"),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "right-1", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).toEqual(["ls", "session-create", "api-describe", "block-float", "layer-state", "block-float", "session-view", "client-ls", "do-select"]);
    expect(outcome.kind).toBe("created");
    expect(outcome.notices).toEqual([
      "pane right-1 may float over the layout (Rex stopped answering); check it in Rex",
      "Rex stopped answering; shell stays in the layout as a normal split",
    ]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["editor-2"]);
  });

  it("S7: a rejected float whose recovery read fails ends the pass too, and the pane is simply left in the layout", async () => {
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "rejected", "none", "bad_request: x"),
      "session-view": () => fail("session-view", "unreachable", "none", "server unreachable"),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli).filter((op) => op === "block-float")).toHaveLength(1);
    expect(outcome.notices).toEqual(["Rex stopped answering; editor-2, shell stay in the layout as normal splits"]);
  });

  it("S7: a rejected float whose recovery read fails with an answer Rex gave (malformed) does not end the pass: that pane stays, the next is handled", async () => {
    let floats = 0;
    let views = 0;
    const cli = fakeCli(answers({
      "block-float": () => (++floats === 1 ? fail("block-float", "rejected", "none", "bad_request: x") : ok("block-float", { layer_id: LAYER, revision: 2 })),
      "session-view": () => (++views === 1 ? fail("session-view", "malformed", "none", "rex returned a response Summon could not parse") : ok("session-view", layersView([]))),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli).filter((op) => op === "block-float")).toHaveLength(2);
    expect(outcome.notices).toEqual(["pane editor-2 stays in the layout as a normal split (bad_request: x)"]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
  });

  it("S4: a minimize that fails when the recovery read fails too names the pane as possibly floating and ends the pass", async () => {
    const cli = fakeCli(answers({
      "layer-state": () => fail("layer-state", "timeout", "unknown", "rex did not answer in time"),
      "session-view": () => fail("session-view", "timeout", "none", "rex did not answer in time"),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli).filter((op) => op === "block-float")).toHaveLength(1);
    expect(outcome.notices).toEqual([
      "pane editor-2 may float over the layout (Rex stopped answering); check it in Rex",
      "Rex stopped answering; shell stays in the layout as a normal split",
    ]);
  });

  it("S3: a block that the recovery read does not list is left in the layout with that reason", async () => {
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "rejected", "none", "not_found: block"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId))),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.notices).toEqual(["pane shell stays in the layout as a normal split (its block is not in the session)"]);
  });

  it("S3: a float answered without a layer id, with the block still tiled, names that reason", async () => {
    const cli = fakeCli(answers({
      "block-float": () => ok("block-float", { revision: 2 }),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 4, 5].map(blockId))),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.notices).toEqual(["pane shell stays in the layout as a normal split (Rex did not return a layer id)"]);
  });

  it("D5: a failure inside the pass that is not a Rex answer (a bug) never fails the launch", async () => {
    const cli = fakeCli(answers({ "api-describe": () => { throw new Error("boom"); } }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.kind).toBe("created");
    expect(outcome.notices).toEqual(["could not minimize background panes (boom); check shell in Rex"]);
  });

  it("D5: the panes minimized before such a failure are still reported", async () => {
    let floats = 0;
    const cli = fakeCli(answers({ "block-float": () => { if (++floats === 2) throw new Error("boom"); return ok("block-float", { layer_id: LAYER, revision: 2 }); } }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["editor-2"]);
    expect(outcome.notices).toEqual(["could not minimize background panes (boom); check shell in Rex"]);
  });

  it("UX-M1: the transient line says the background panes are being minimized, only when there are some", async () => {
    const progress = vi.fn();
    await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(fakeCli(answers()), { progress }));
    expect(progress).toHaveBeenCalledWith("Summoning chapa… minimizing background panes");
    const none = vi.fn();
    await createWorkspace(manifestFor(), fullBuild().request, ctxFor(fakeCli(answers()), { progress: none }));
    expect(none).not.toHaveBeenCalled();
  });

  it("S3: a float whose answer was lost but whose block the view shows already minimized is done, with no further call", async () => {
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "timeout", "unknown", "rex did not answer in time"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId), [{ layerId: LAYER, blocks: [blockId(4)], state: "minimized" }])),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).not.toContain("layer-state");
    expect(outcome.notices).toEqual([]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
  });

  it("S4: a rejected minimize whose recovery read is unreadable leaves that pane floating and the pass goes on", async () => {
    let sets = 0;
    const cli = fakeCli(answers({
      "layer-state": () => (++sets === 1 ? fail("layer-state", "rejected", "none", "bad_request: x") : ok("layer-state", { revision: 3 })),
      "session-view": () => fail("session-view", "malformed", "none", "rex returned a response Summon could not parse"),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["editor-2", "shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli).filter((op) => op === "block-float")).toHaveLength(2);
    expect(outcome.notices).toEqual(["pane editor-2 floats over the layout but could not be minimized (bad_request: x); minimize it in Rex"]);
    expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
  });

  it("S7: when the pane in doubt is the last one there is nothing else to name", async () => {
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "timeout", "unknown", "rex did not answer in time"),
      "session-view": () => fail("session-view", "timeout", "none", "rex did not answer in time"),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(outcome.notices).toEqual(["pane shell may float over the layout (Rex stopped answering); check it in Rex"]);
  });

  it("security: a layer id taken from the view is checked before it is sent back to Rex", async () => {
    const cli = fakeCli(answers({
      "block-float": () => fail("block-float", "timeout", "unknown", "rex did not answer in time"),
      "session-view": () => ok("session-view", layersView([1, 2, 3, 5].map(blockId), [{ layerId: "layer:1; rm -rf", blocks: [blockId(4)] }])),
    }));
    const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli));
    expect(ops(cli)).not.toContain("layer-state");
    expect(outcome.notices).toEqual(["pane shell floats over the layout but could not be minimized (Rex returned an unreadable layer id); minimize it in Rex"]);
  });

  describe("after a lost session.create answer (the panes' own files)", () => {
    const timeoutCreate = () => fail("session-create", "timeout", "unknown", "rex did not answer in time");
    function writeAllPanes(except: string[] = []) {
      const order = fullBuild().paneOrder;
      order.forEach((name, i) => { if (!except.includes(name)) writePane(ID, name, SESSION, blockId(i + 1)); });
    }
    const lost = (view: unknown, extra: Partial<Record<RexResult["op"], Answer>> = {}) => fakeCli(answers({ "session-create": timeoutCreate, "session-view": () => ok("session-view", view), ...extra }));

    it("minimizes through the block id in the pane's own file", async () => {
      writeAllPanes();
      // The view starts with the root block and lists the rest in another order, so the position would name another block: the file names it.
      const cli = lost(layersView([1, 5, 4, 3, 2].map(blockId)));
      const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli, { clock: fakeClock() }));
      expect(outcome.kind).toBe("created");
      expect(JSON.parse(cli.calls.find((c) => c.op === "block-float")!.input!).block_id).toBe(blockId(4));
      expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
    });

    it("S5: a pane whose file has not appeared is found by its position when the fresh layout matches the build", async () => {
      writeAllPanes(["shell"]);
      const cli = lost(layersView([1, 2, 3, 4, 5].map(blockId)));
      const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli, { clock: fakeClock() }));
      expect(JSON.parse(cli.calls.find((c) => c.op === "block-float")!.input!).block_id).toBe(blockId(4));
      expect(outcome.kind === "created" && outcome.ids.minimized).toEqual(["shell"]);
    });

    it("S5: with a block count that differs from the build the pane is left in the layout and no float call is made", async () => {
      writeAllPanes(["shell"]);
      const cli = lost(layersView([1, 2, 3, 5].map(blockId)));
      const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli, { clock: fakeClock() }));
      expect(ops(cli)).not.toContain("block-float");
      expect(ops(cli)).not.toContain("api-describe");
      expect(outcome.kind).toBe("created");
      expect(outcome.notices).toContain("pane shell stays in the layout as a normal split (its block was not confirmed)");
    });

    it("S5: a first block that is not the root also refuses the position", async () => {
      writeAllPanes(["shell"]);
      const cli = lost(layersView([2, 1, 3, 4, 5].map(blockId)));
      const outcome = await createWorkspace(manifestFor(ID, { minimize: ["shell"] }), fullBuild().request, ctxFor(cli, { clock: fakeClock() }));
      expect(ops(cli)).not.toContain("block-float");
      expect(outcome.notices).toContain("pane shell stays in the layout as a normal split (its block was not confirmed)");
    });
  });
});

describe("minimizePanes: only the panes still in the tiled layout (plan D9)", () => {
  const LAYER = "layer:0000aaaa-0000-0000-0000-0000000000b1";
  const targets = [{ name: "shell", blockId: blockId(4) }, { name: "right-1", blockId: blockId(3) }, { name: "editor-2", blockId: blockId(2) }];

  it("floats a tiled target and leaves a floating or minimized one alone, without a notice", () => {
    const cli = fakeCli({
      "api-describe": () => ok("api-describe", {}),
      "session-view": () => ok("session-view", layersView([1, 2, 5].map(blockId), [{ blocks: [blockId(3)] }, { blocks: [blockId(4)], state: "minimized" }])),
      "block-float": () => ok("block-float", { layer_id: LAYER, revision: 2 }),
      "layer-state": () => ok("layer-state", { revision: 3 }),
    });
    const result = minimizePanes(cli, SESSION, targets, { onlyTiled: true });
    expect(cli.calls.map((c) => c.op)).toEqual(["api-describe", "session-view", "block-float", "layer-state"]);
    expect(JSON.parse(cli.calls[2]!.input!)).toEqual({ session_id: SESSION, block_id: blockId(2), bounds: floatBounds(2) });
    expect(result).toEqual({ minimized: ["editor-2"], notices: [] });
  });

  it("a target whose block is not in the session is skipped, and with nothing tiled no float call is made", () => {
    const cli = fakeCli({
      "api-describe": () => ok("api-describe", {}),
      "session-view": () => ok("session-view", layersView([1, 5].map(blockId), [])),
    });
    expect(minimizePanes(cli, SESSION, targets, { onlyTiled: true })).toEqual({ minimized: [], notices: [] });
    expect(cli.calls.map((c) => c.op)).toEqual(["api-describe", "session-view"]);
  });

  it("a view that cannot be read floats nothing and says it could not check", () => {
    const cli = fakeCli({
      "api-describe": () => ok("api-describe", {}),
      "session-view": () => fail("session-view", "timeout", "none", "rex did not answer in time"),
    });
    const result = minimizePanes(cli, SESSION, [targets[0]!], { onlyTiled: true });
    expect(cli.calls.map((c) => c.op)).toEqual(["api-describe", "session-view"]);
    expect(result).toEqual({ minimized: [], notices: ["could not check whether Rex can minimize floating panes (rex did not answer in time); shell stays in the layout as a normal split"] });
  });

  it("S8: a slow server cannot stretch the pass: once the budget is spent the remaining panes are left in the layout and named", () => {
    let clock = 0;
    const cli = fakeCli({
      "api-describe": () => ok("api-describe", {}),
      "block-float": () => { clock += 31_000; return ok("block-float", { layer_id: LAYER, revision: 2 }); },
      "layer-state": () => ok("layer-state", { revision: 3 }),
    });
    const result = minimizePanes(cli, SESSION, targets, { now: () => clock });
    expect(cli.calls.filter((c) => c.op === "block-float")).toHaveLength(1);
    expect(result).toEqual({ minimized: ["shell"], notices: ["Rex is answering slowly; right-1, editor-2 stay in the layout as normal splits"] });
  });

  it("S8: within the budget every pane is handled", () => {
    let clock = 0;
    const cli = fakeCli({
      "api-describe": () => ok("api-describe", {}),
      "block-float": () => { clock += 5_000; return ok("block-float", { layer_id: LAYER, revision: 2 }); },
      "layer-state": () => ok("layer-state", { revision: 3 }),
    });
    expect(minimizePanes(cli, SESSION, targets, { now: () => clock }).minimized).toEqual(["shell", "right-1", "editor-2"]);
  });

  it("makes no call at all without targets", () => {
    const cli = fakeCli({});
    expect(minimizePanes(cli, SESSION, [])).toEqual({ minimized: [], notices: [] });
    expect(cli.calls).toEqual([]);
  });
});

describe("floatBounds", () => {
  it("starts at the lower right of the window, cascades by 0.04 and wraps every six, always inside the window", () => {
    expect(floatBounds(0)).toEqual([0.5, 0.5, 0.48, 0.46]);
    expect(floatBounds(1)).toEqual([0.46, 0.46, 0.48, 0.46]);
    expect(floatBounds(6)).toEqual(floatBounds(0));
    for (let i = 0; i < 12; i++) {
      const [x, y, w, h] = floatBounds(i);
      expect(x).toBeGreaterThan(0);
      expect(y).toBeGreaterThan(0);
      expect(x + w).toBeLessThanOrEqual(1);
      expect(y + h).toBeLessThanOrEqual(1);
    }
  });
});

describe("D6: the relaunch decision and a relaunch interrupted after it typed (plan R3, R5)", () => {
  const ROOT = blockId(1);
  const SHELL_BLOCK = blockId(5);
  const restoredRecord = (launchId = ID, overrides: Partial<RexWorkspaceStatus> = {}): RexWorkspaceStatus => recordFor(launchId, {
    rex: { server: SERVER, hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: ROOT, blocks: [{ name: "editor", blockId: ROOT, label: "editor · vim" }, { name: "shell", blockId: SHELL_BLOCK, label: "shell" }] },
    ...overrides,
  });
  /** What a Rex server restart leaves: the record, the manifest and the receipts, no markers. */
  function seedRestored(record = restoredRecord()): void {
    writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(record));
    writeLaunchManifest(manifestFor(record.launchId!));
    writePane(record.launchId!, "editor", SESSION, ROOT);
    writePane(record.launchId!, "shell", SESSION, SHELL_BLOCK);
  }
  const restoredServer = (programs: Record<string, string>) => fakeCli({
    "ls": () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] }),
    "session-view": () => ok("session-view", viewJson([ROOT, SHELL_BLOCK])),
    "block-call": (argv) => ok("block-call", { foreground: { pid: 7, name: programs[argv[argv.indexOf("-b") + 1]!] } }),
    "client-ls": () => ok("client-ls", { clients: [CLIENT] }),
    "do-select": () => ok("do-select", {}),
  });
  const deps = (cli: RexCli, extra: Partial<Parameters<typeof maybeSwitchToExisting>[2]> = {}) => ({ targetDir: "/Users/me/code/chapa", cliFor: () => cli, ...extra });

  it("a restored session in the same directory is a relaunch; the target names each pane's program; nothing is shown", () => {
    seedRestored();
    const cli = restoredServer({ [ROOT]: "zsh", [SHELL_BLOCK]: "claude" });
    const decision = maybeSwitchToExisting("chapa", false, deps(cli));
    expect(decision.kind).toBe("relaunch");
    const target = decision.kind === "relaunch" ? decision.target : undefined;
    expect(target?.record.rex.sessionId).toBe(SESSION);
    expect(target?.panes.map((p) => [p.block.name, p.program, p.shell])).toEqual([["editor", "zsh", true], ["shell", "claude", false]]);
    expect(cli.calls.map((c) => c.op)).not.toContain("do-select");
    expect(cli.calls.map((c) => c.op)).not.toContain("block-write");
  });

  it("refuses when this summon runs inside one of the restored panes (Rex names Summon as its program); reads no pane", () => {
    seedRestored();
    vi.stubEnv("REX_BLOCK", SHELL_BLOCK);
    const cli = restoredServer({ [ROOT]: "zsh", [SHELL_BLOCK]: "node" });
    expect(maybeSwitchToExisting("chapa", false, deps(cli))).toEqual({ kind: "refused", reason: "Workspace [chapa] was restored by Rex, and this summon runs in its pane shell. Run summon chapa from a Rex tab outside the workspace, or run summon chapa --new-window." });
    expect(cli.calls.map((c) => c.op)).not.toContain("block-call");
    vi.unstubAllEnvs();
  });

  it("a root pane at a program refuses after one read: the other panes are not asked", () => {
    seedRestored();
    const cli = restoredServer({ [ROOT]: "claude", [SHELL_BLOCK]: "zsh" });
    expect(maybeSwitchToExisting("chapa", false, deps(cli)).kind).toBe("refused");
    expect(cli.calls.filter((c) => c.op === "block-call")).toHaveLength(1);
  });

  it("refuses when the root pane runs a program (R5), and the dry run takes the same decision", () => {
    seedRestored();
    const cli = restoredServer({ [ROOT]: "claude", [SHELL_BLOCK]: "zsh" });
    const refusal = { kind: "refused", reason: "Workspace [chapa] was restored by Rex, but its root pane runs claude. Close that program and retry, or run summon chapa --new-window." };
    expect(maybeSwitchToExisting("chapa", false, deps(cli))).toEqual(refusal);
    expect(maybeSwitchToExisting("chapa", false, deps(cli, { dryRun: true, record: readStatusRecord("chapa")! }))).toEqual(refusal);
    expect(maybeSwitchToExisting("chapa", false, deps(restoredServer({ [ROOT]: "-zsh", [SHELL_BLOCK]: "zsh" }), { dryRun: true })).kind).toBe("relaunch");
  });

  it("--new-window proceeds to a fresh session; another directory is the usual conflict", () => {
    seedRestored();
    const cli = restoredServer({ [ROOT]: "zsh", [SHELL_BLOCK]: "zsh" });
    expect(maybeSwitchToExisting("chapa", true, deps(cli))).toEqual({ kind: "proceed" });
    expect(maybeSwitchToExisting("chapa", false, deps(cli, { targetDir: "/Users/me/code/other" })).kind).toBe("refused");
    expect(cli.calls.map((c) => c.op)).not.toContain("block-call");
  });

  it("Phase 2 carry-over: a root pane missing from the record is relaunched only once its own receipt maps it; without one the record is switched to", () => {
    const record = restoredRecord(ID, {});
    const unmapped = { ...record, rex: { ...record.rex, blocks: [{ name: "shell", blockId: SHELL_BLOCK, label: "shell" }] } };
    seedRestored(unmapped);
    const cli = restoredServer({ [ROOT]: "zsh", [SHELL_BLOCK]: "zsh" });
    // The pane-file refresh records the root block from its receipt, which is also what makes the record restored.
    expect(maybeSwitchToExisting("chapa", false, deps(cli)).kind).toBe("relaunch");
    expect(readStatusRecord("chapa")?.rex?.blocks.map((b) => b.name)).toEqual(["shell", "editor"]);
    // No root receipt: nothing proves the root pane, so the record is never restored and never relaunched.
    rmSync(launchArtifactPaths("chapa", ID).pane("editor").file);
    writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(unmapped));
    const other = restoredServer({ [ROOT]: "zsh", [SHELL_BLOCK]: "zsh" });
    expect(maybeSwitchToExisting("chapa", false, deps(other))).toEqual({ kind: "switched" });
    expect(other.calls.map((c) => c.op)).not.toContain("block-call");
  });

  function seedInterrupted() {
    seedRestored();
    writeLaunchManifest(manifestFor(ID2, { restarts: SESSION, startedAt: "2026-12-10T10:00:00.000Z" }));
    writePane(ID2, "editor", SESSION, ROOT);
    bootstrapped(ID2);
    const setup = launchArtifactPaths("chapa", ID2).paneSetup("shell");
    writeFileSync(setup, "");
    return setup;
  }

  it("forecasts adoption and cleanup without writing; one status read completes both", () => {
    const setup = seedInterrupted();
    const previous = launchArtifactPaths("chapa", ID);
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    const notices = [
      `adopted earlier launch ${ID2} of chapa (Rex session ${SESSION})`,
      "its restart was interrupted: shell did not restart; summon chapa --new-window starts the full layout",
      `removed the files of earlier launch ${ID} (Summon restarted its Rex session)`,
    ];
    expect(previewAdoptionForLaunch("chapa", adoption, "/Users/me/code/chapa").notices).toEqual(notices);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID);
    expect([previous.manifest, previous.pane("editor").file, setup].every(existsSync)).toBe(true);
    expect(adoptOrphans("chapa", adoption)).toEqual(notices);
    // Charter finding F5 of v2.3.12: the record named the shell pane without its block, so the next restart left it out.
    expect(readStatusRecord("chapa")).toMatchObject({ launchId: ID2, rex: { sessionId: SESSION, rootBlockId: ROOT, blocks: [{ name: "editor", blockId: ROOT }, { name: "shell", blockId: SHELL_BLOCK }] } });
    expect([previous.manifest, previous.pane("editor").file, previous.pane("shell").file, setup].some(existsSync)).toBe(false);
    expect(adoptOrphans("chapa", adoption)).toEqual([]);
  });

  it("an adopted restart names a pane that never had a line, from its manifest (N7 of the v2.3.11 recheck)", () => {
    seedRestored();
    writeLaunchManifest(manifestFor(ID2, { restarts: SESSION, startedAt: "2026-12-10T10:00:00.000Z", notRestarted: ["shell"] }));
    writePane(ID2, "editor", SESSION, ROOT);
    bootstrapped(ID2);
    expect(adoptOrphans("chapa", depsFor({ [SERVER]: restoredServer({}) }))).toContain("its restart was interrupted: shell did not restart; summon chapa --new-window starts the full layout");
    expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
  });

  // Review of 2026-12-23: the adoption recorded only the panes with a receipt, so the next restart left out the others.
  it("an interrupted restart whose root is not running any more is removed, not adopted: the record keeps every pane", () => {
    const setup = seedInterrupted();
    const paths = launchArtifactPaths("chapa", ID2);
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    const before = readStatusRecord("chapa");
    rmSync(paths.active);
    const notices = [`removed the files of earlier launch ${ID2} (its restart did not finish)`];
    expect(previewAdoptionForLaunch("chapa", adoption, "/Users/me/code/chapa").notices).toEqual(notices);
    expect(adoptOrphans("chapa", adoption)).toEqual(notices);
    expect(readStatusRecord("chapa")).toEqual(before);
    expect([paths.manifest, paths.pid, paths.pane("editor").file, setup].some(existsSync)).toBe(false);
  });

  it("leaves a delivered restart to its launcher while the launch lock is held", () => {
    const setup = seedInterrupted();
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    withFileLock(launchLockFile("chapa"), "launch", () => {
      adoptOrphans("chapa", adoption);
      expect(readStatusRecord("chapa")?.launchId).toBe(ID);
      expect(existsSync(setup)).toBe(true);
    });
    adoptOrphans("chapa", adoption);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
    expect(existsSync(setup)).toBe(false);
  });

  it("reports failed restart cleanup and retries after the files become removable", () => {
    const setup = seedInterrupted();
    const previous = launchArtifactPaths("chapa", ID);
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    chmodSync(previous.dir, 0o500);
    try {
      expect(adoptOrphans("chapa", adoption).join("\n")).toContain("could not remove");
    } finally { chmodSync(previous.dir, 0o700); }
    expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
    expect(existsSync(previous.manifest)).toBe(true);
    expect(existsSync(setup)).toBe(true);
    expect(adoptOrphans("chapa", adoption)).toContain(`removed the files of earlier launch ${ID} (Summon restarted its Rex session)`);
    expect(existsSync(previous.manifest) || existsSync(setup)).toBe(false);
  });

  it("never takes the setup file of a restart that was not interrupted: a slow shell can be about to read it", () => {
    const setup = seedInterrupted();
    const record = readStatusRecord("chapa")!;
    writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify({ ...record, launchId: ID2 }));
    adoptOrphans("chapa", depsFor({ [SERVER]: restoredServer({}) }));
    expect(existsSync(setup)).toBe(true);
  });

  it("keeps out of the adopted record a pane whose block the session no longer has", () => {
    seedInterrupted();
    const record = readStatusRecord("chapa")!;
    const blocks = record.rex!.blocks.map((b) => b.name === "shell" ? { ...b, blockId: "block:0000aaaa-0000-0000-0000-0000000000ff" } : b);
    writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify({ ...record, rex: { ...record.rex, blocks } }));
    adoptOrphans("chapa", depsFor({ [SERVER]: restoredServer({}) }));
    expect(readStatusRecord("chapa")).toMatchObject({ launchId: ID2, rex: { blocks: [{ name: "editor", blockId: ROOT }] } });
    expect(readStatusRecord("chapa")!.rex!.blocks).toHaveLength(1);
  });

  it.each([false, true])("tracks unmapped predecessor files without its manifest (fail first unlink %s)", (failFirst) => {
    seedInterrupted();
    const previous = launchArtifactPaths("chapa", ID);
    rmSync(previous.manifest);
    writeFileSync(previous.paneSetup("sidebar"), "private");
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    const removed = `removed the files of earlier launch ${ID} (Summon restarted its Rex session)`;
    expect(previewAdoptionForLaunch("chapa", adoption, "/Users/me/code/chapa").notices).toContain(removed);
    expect(existsSync(previous.manifest)).toBe(false);
    expect(readStatusRecord("chapa")?.launchId).toBe(ID);
    if (failFirst) chmodSync(previous.dir, 0o500);
    try {
      const first = adoptOrphans("chapa", adoption);
      expect(readStatusRecord("chapa")?.launchId).toBe(ID2);
      if (failFirst) {
        expect(first.join("\n")).toContain("could not remove");
        expect(existsSync(previous.paneSetup("sidebar"))).toBe(true);
        expect(readStatusRecord("chapa")).toHaveProperty("pendingPredecessor.launchId", ID);
      } else expect(first).toContain(removed);
    } finally { chmodSync(previous.dir, 0o700); }
    if (failFirst) expect(adoptOrphans("chapa", adoption)).toContain(removed);
    expect(existsSync(previous.paneSetup("sidebar")) || existsSync(previous.pane("editor").file)).toBe(false);
    expect(readStatusRecord("chapa")).not.toHaveProperty("pendingPredecessor");
    expect(adoptOrphans("chapa", adoption)).toEqual([]);
  });

  it("an unusable manifest of the launch that a restart replaced does not count as an unverified launch", () => {
    writeLaunchManifest(manifestFor(ID));
    writeFileSync(launchArtifactPaths("chapa", ID).manifest, "{");
    const record = restoredRecord(ID2);
    const store = (fields: object) => writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify({ ...record, ...fields }));
    store({});
    expect(unusableLaunches("chapa").map((launch) => launch.launchId)).toEqual([ID]);
    store({ pendingPredecessor: { project: "chapa", launchId: ID, paneOrder: ["editor", "shell"] } });
    expect(unusableLaunches("chapa")).toEqual([]);
  });

  it("the clock of a server on another machine excludes no session from the ones that can belong to a launch", () => {
    // Made an hour before the launch, by the server's clock.
    const hex = (Date.parse(manifestFor().startedAt) - 3_600_000).toString(16).padStart(12, "0");
    const renamed = `session:${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000001`;
    const advice = (server: string) => unverifiedAdvice("chapa", manifestFor(ID, { server }), fakeCli({ ls: () => ok("ls", { sessions: [{ session_id: renamed, label: "renamed" }] }) }, server), true, "retry").text;
    expect(advice("tcp://studio.example:7070")).toContain(`${renamed} "renamed"`);
    expect(advice(SERVER)).toBe("");
  });

  // Review finding R1 of v2.3.13.
  describe("the files of a workspace that ended, after another launch replaced its record", () => {
    const gone = () => ok("ls", { sessions: [] });
    const listed = () => ok("ls", { sessions: [{ session_id: SESSION, label: "chapa" }] });
    const twoPanes = { panes: ["editor", "shell"] };
    const onePaneKnown = { rex: { ...restoredRecord().rex, blocks: restoredRecord().rex.blocks.slice(0, 1) } };
    const NOT_OURS = blockId(9);

    it.each<[string, boolean, { damaged?: boolean; reported?: boolean; record?: Partial<RexWorkspaceStatus>; ls?: Answer; blocks?: string[] }]>([
      ["go when no pane had reported", false, {}],
      ["go when its manifest cannot be used", false, { damaged: true, reported: true }],
      ["go when the record does not know every pane, because the whole session is gone", false, { record: onePaneKnown }],
      ["go when the session has only blocks of others", false, { ls: listed, blocks: [NOT_OURS] }],
      ["stay when one of the other blocks can be the pane that the record does not know", true, { record: onePaneKnown, ls: listed, blocks: [NOT_OURS] }],
      ["stay when the session is open", true, { ls: listed, blocks: [ROOT, SHELL_BLOCK] }],
      ["stay when only the first listing lacks the session", true, { ls: (_argv, _input, nth) => nth === 1 ? gone() : listed(), blocks: [ROOT, SHELL_BLOCK] }],
      ["stay when Rex does not answer", true, { ls: () => fail("ls", "unreachable", "none") }],
      ["stay for the ordinary cleanup when its root pane reported", true, { reported: true }],
    ])("%s", (_name, kept, { damaged, reported, record, ls = gone, blocks = [] }) => {
      const replaced = { ...restoredRecord(ID, twoPanes), ...record };
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(restoredRecord(ID2)));
      writeLaunchManifest(manifestFor(ID, { ...twoPanes, paneOrder: ["editor", "shell"] }));
      if (reported) writePane(ID, "editor", SESSION, ROOT);
      const { manifest } = launchArtifactPaths("chapa", ID);
      if (damaged) writeFileSync(manifest, "{");
      const cli = fakeCli({ "ls": ls, "session-view": () => ok("session-view", viewJson(blocks)) });
      forgetEndedLaunch("chapa", ID2, replaced, () => cli);
      expect(existsSync(manifest)).toBe(kept);
      expect(existsSync(launchArtifactPaths("chapa", ID).pane("editor").file)).toBe(kept && reported === true);
    });

    it.each<[string, boolean, { session?: string; ls?: Answer }]>([
      ["go when the session that its manifest names is gone", false, { session: SESSION }],
      ["stay when that session is open", true, { session: SESSION, ls: listed }],
      ["stay when only the first listing lacks that session", true, { session: SESSION, ls: (_argv, _input, nth) => nth === 1 ? gone() : listed() }],
      ["stay when Rex does not answer", true, { session: SESSION, ls: () => fail("ls", "unreachable", "none") }],
      ["stay when its manifest names no session", true, {}],
      ["stay when its manifest names something else", true, { session: "chapa" }],
    ])("%s, for a launch that never reported", (_name, kept, { session, ls = gone }) => {
      writeLaunchManifest({ ...manifestFor(ID, { ...twoPanes, paneOrder: ["editor", "shell"] }), ...(session ? { session } : {}) });
      const cli = fakeCli({ "ls": ls, "session-view": () => ok("session-view", viewJson([ROOT])) });
      const notices = adoptOrphans("chapa", depsFor({ [SERVER]: cli }));
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(kept);
      if (!kept) expect(notices).toEqual([`removed the files of earlier launch ${ID} (its Rex session is gone)`]);
      expect(readStatusRecord("chapa")).toBeNull();
    });
  });

  it("retains the adoption cleanup witness under the new spelling of a case-only registration", ({ skip }) => {
    seedInterrupted();
    if (!existsSync(join(STATUS_DIR, "CHAPA.json"))) skip();
    const previous = launchArtifactPaths("chapa", ID);
    rmSync(previous.manifest);
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    chmodSync(previous.dir, 0o500);
    try {
      adoptOrphans("CHAPA", adoption);
      expect(readStatusRecord("CHAPA")).toMatchObject({ project: "CHAPA", launchId: ID2, pendingPredecessor: { project: "CHAPA", launchId: ID } });
    } finally { chmodSync(previous.dir, 0o700); }
    expect(adoptOrphans("CHAPA", adoption)).toContain(`removed the files of earlier launch ${ID} (Summon restarted its Rex session)`);
    expect(existsSync(previous.pane("editor").file)).toBe(false);
  });

  it("reports a status write failure separately after the predecessor files were removed", () => {
    seedInterrupted();
    const previous = launchArtifactPaths("chapa", ID);
    rmSync(previous.manifest);
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    statusTestHooks.beforeWrite = () => {
      if (readStatusRecord("chapa")?.launchId === ID2) throw new Error("record write denied");
    };
    let notices: string[];
    try { notices = adoptOrphans("chapa", adoption); }
    finally { delete statusTestHooks.beforeWrite; }
    expect(notices).toContain(`removed the files of earlier launch ${ID}, but could not clear its pending cleanup in the status record: record write denied; summon status retries it`);
    expect(existsSync(previous.pane("editor").file)).toBe(false);
    expect(readStatusRecord("chapa")).toHaveProperty("pendingPredecessor.launchId", ID);
    adoptOrphans("chapa", adoption);
    expect(readStatusRecord("chapa")).not.toHaveProperty("pendingPredecessor");
  });

  it("accepts pending cleanup only for a different launch of the same identified Rex project", () => {
    const current = restoredRecord(ID2);
    const valid = { project: "chapa", launchId: ID, paneOrder: ["editor", "sidebar"] };
    const store = (fields: object) => writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify({ ...current, pendingPredecessor: valid, ...fields }));
    store({});
    expect(readStatusRecord("chapa")).toHaveProperty("pendingPredecessor", valid);
    for (const fields of [
      { pendingPredecessor: { ...valid, project: "other" } },
      { pendingPredecessor: { ...valid, launchId: ID2 } },
      { pendingPredecessor: { ...valid, launchId: "invalid" } },
      { pendingPredecessor: { ...valid, paneOrder: ["../elsewhere"] } },
      { backend: "ghostty", rex: undefined }, { rex: undefined },
    ]) {
      store(fields);
      expect(readStatusRecord("chapa")).not.toHaveProperty("pendingPredecessor");
    }
    store({ project: "other", pendingPredecessor: { ...valid, project: "other" } });
    expect(readStatusRecord("chapa")).toBeNull();
  });

  it("checks the adopted generation before any restart cleanup", () => {
    const setup = seedInterrupted();
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    statusTestHooks.beforeLock = () => {
      if (readStatusRecord("chapa")?.launchId === ID2) {
        delete statusTestHooks.beforeLock;
        writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(restoredRecord(randomUUID())));
      }
    };
    expect(adoptOrphans("chapa", adoption)).toContain("another launch of chapa published meanwhile; nothing more adopted or removed");
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(true);
    expect(existsSync(setup)).toBe(true);
  });

  it("leaves a restart with no root receipt to the launch sweep; status still names it", () => {
    seedRestored();
    writeLaunchManifest(manifestFor(ID2, { restarts: SESSION }));
    const adoption = depsFor({ [SERVER]: restoredServer({}) });
    expect(adoptOrphansForLaunch("chapa", adoption, "/Users/me/code/chapa").notices).toEqual([]);
    expect(adoptOrphans("chapa", adoption)).toContain(`earlier launch ${ID2} of chapa never confirmed its session; summon clean chapa --orphans names it`);
    expect(existsSync(launchArtifactPaths("chapa", ID2).manifest)).toBe(true);
  });

  it.each([true, false])("switches to a running restart when adoption is pending (dry run %s)", (dryRun) => {
    seedInterrupted();
    const cli = restoredServer({ [ROOT]: "sleep" });
    const output = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(maybeSwitchToExisting("chapa", false, deps(cli, { dryRun })).kind).toBe("switched");
      expect(output.mock.calls.flat().join("")).toContain(`its restart ${ID2} is running but not adopted yet; summon status retries the adoption`);
      expect(cli.calls.filter((call) => call.op === "do-select")).toHaveLength(dryRun ? 0 : 1);
      expect(cli.calls.map((call) => call.op)).not.toContain("block-call");
      expect(cli.calls.map((call) => call.op)).not.toContain("block-write");
    } finally { output.mockRestore(); }
  });

  it("a stale receipt or a running restart of another server cannot stand in for this session", () => {
    seedInterrupted();
    const paths = launchArtifactPaths("chapa", ID2);
    rmSync(paths.active);
    rmSync(paths.pid);
    const cli = restoredServer({ [ROOT]: "sleep" });
    expect(maybeSwitchToExisting("chapa", false, deps(cli)).kind).toBe("refused");
    writeLaunchManifest(manifestFor(ID2, { restarts: SESSION, server: "unix:///other.sock" }));
    bootstrapped(ID2);
    expect(maybeSwitchToExisting("chapa", false, deps(cli)).kind).toBe("refused");
  });

});
