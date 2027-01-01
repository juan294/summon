import { describe, it, expect } from "vitest";
import { listSessions, listingsAfterTimeout, sessionListings, viewSession, sessionState, recordedSessionState, RESTORED_REASON, parseSessionView, parseBlockLayers, blockLayers } from "./status.js";
import type { RexCli } from "./cli.js";
import type { RexIdentity, RexResult } from "./types.js";

function failure(op: RexResult["op"], kind: "unreachable" | "failed" | "not-found" | "malformed" = "unreachable", reason = "server unreachable"): RexResult {
  return { ok: false, op, kind, outcome: "none", reason, raw: { code: 4, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
}

function fakeCli(answers: Record<string, (input?: string) => RexResult>): RexCli & { calls: Array<{ op: string; argv: readonly string[]; input?: string; timeoutMs?: number; autostart?: boolean }> } {
  const calls: Array<{ op: string; argv: readonly string[]; input?: string; timeoutMs?: number; autostart?: boolean }> = [];
  return {
    binary: "/mock/rex",
    server: "unix:///mock/server.sock",
    calls,
    call(op, argv, opts) {
      calls.push({ op, argv, ...opts });
      const answer = answers[op];
      if (!answer) throw new Error(`unexpected op ${op}`);
      return answer(opts?.input);
    },
  };
}

const IDENTITY: RexIdentity = {
  server: "unix:///mock/server.sock",
  hostId: "host-1",
  sessionId: "session:0000aaaa-0000-0000-0000-000000000001",
  windowId: "window:0000aaaa-0000-0000-0000-000000000002",
  rootBlockId: "block:0000aaaa-0000-0000-0000-000000000010",
  blocks: [
    { name: "editor", blockId: "block:0000aaaa-0000-0000-0000-000000000010", label: "editor · vim" },
    { name: "sidebar", blockId: "block:0000aaaa-0000-0000-0000-000000000011", label: "sidebar · lazygit" },
    { name: "shell", blockId: "block:0000aaaa-0000-0000-0000-000000000012", label: "shell" },
  ],
};

function view(blockIds: string[], extra: Record<string, unknown> = {}) {
  return {
    session_id: IDENTITY.sessionId,
    label: "chapa",
    revision: 7,
    active_window_id: IDENTITY.windowId,
    windows: [{ window_id: IDENTITY.windowId, label: "[chapa]", layers: [{ layer_id: "layer:1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: blockIds.map((id) => ({ block_id: id, label: "x", host_id: "host-1" })) }] }],
    ...extra,
  };
}

describe("listSessions", () => {
  it("runs ls --json with the read defaults (autostart off, 3 s) and returns the sessions", () => {
    const cli = fakeCli({ ls: () => ({ ok: true, op: "ls", stdout: "", json: { sessions: [{ session_id: "session:1", label: "chapa" }] } }) });
    expect(listSessions(cli)).toEqual({ ok: true, sessions: [{ sessionId: "session:1", label: "chapa" }] });
    expect(cli.calls).toEqual([{ op: "ls", argv: ["ls", "--json"] }]);
  });

  it("skips a session id that would not print as plain text (Strix CWE-150)", () => {
    const cli = fakeCli({ ls: () => ({ ok: true, op: "ls", stdout: "", json: { sessions: [{ session_id: "session:\u001b[2K", label: "chapa" }, { session_id: "session:\u202e2", label: "chapa" }, { session_id: "session:1", label: "chapa" }] } }) });
    expect(listSessions(cli)).toEqual({ ok: true, sessions: [{ sessionId: "session:1", label: "chapa" }] });
  });

  it("returns the failure, and a malformed answer as malformed", () => {
    const f = failure("ls");
    expect(listSessions(fakeCli({ ls: () => f }))).toBe(f);
    const malformed = listSessions(fakeCli({ ls: () => ({ ok: true, op: "ls", stdout: "", json: { nope: 1 } }) }));
    expect(malformed).toMatchObject({ ok: false, kind: "malformed" });
  });
});

describe("viewSession / parseSessionView", () => {
  it.each([[], [IDENTITY.rootBlockId]].map(blocks => ({ blocks })))("rejects a valid view for another session, even when empty ($blocks)", ({ blocks }) => {
    const cli = fakeCli({
      ls: () => ({ ok: true, op: "ls", stdout: "", json: { sessions: [{ session_id: IDENTITY.sessionId }] } }),
      "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view(blocks, { session_id: "session:0000aaaa-0000-0000-0000-000000000099" }) }),
    });
    expect(viewSession(cli, IDENTITY.sessionId)).toMatchObject({ ok: false, kind: "malformed" });
    expect(recordedSessionState(cli, { rex: IDENTITY }, "chapa")).toMatchObject({ state: "unknown", liveBlocks: [] });
  });

  it("calls session.view with the session id on stdin and flattens the windows' blocks", () => {
    const cli = fakeCli({ "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view(["block:a", "block:b"]) }) });
    const result = viewSession(cli, IDENTITY.sessionId);
    expect(cli.calls).toEqual([{ op: "session-view", argv: ["api", "call", "session.view", "-"], input: JSON.stringify({ session_id: IDENTITY.sessionId }) }]);
    expect(result).toEqual({ ok: true, view: { sessionId: IDENTITY.sessionId, label: "chapa", revision: 7, windows: [{ windowId: IDENTITY.windowId, label: "[chapa]", blockIds: ["block:a", "block:b"], hostIds: ["host-1", "host-1"] }] } });
  });

  it("rejects shapes without a session id or windows array, and tolerates null windows and layers", () => {
    expect(parseSessionView({ label: "x" })).toBeUndefined();
    expect(parseSessionView({ session_id: "session:1", label: "x", revision: 1, windows: null })).toEqual({ sessionId: "session:1", label: "x", revision: 1, windows: [] });
    expect(parseSessionView({ session_id: "session:1", label: "x", revision: 1, windows: [{ window_id: "window:1", layers: null }] })).toEqual({ sessionId: "session:1", label: "x", revision: 1, windows: [{ windowId: "window:1", label: "", blockIds: [], hostIds: [] }] });
  });

  it("rejects malformed nested shapes instead of reading them as an empty window", () => {
    const base = { session_id: "session:1", label: "x", revision: 1 };
    const window = (layers: unknown) => ({ ...base, windows: [{ window_id: "window:1", layers }] });
    expect(parseSessionView(window("malformed"))).toBeUndefined();
    expect(parseSessionView(window([7]))).toBeUndefined();
    expect(parseSessionView(window([{ blocks: {} }]))).toBeUndefined();
    expect(parseSessionView(window([{ blocks: ["block:a"] }]))).toBeUndefined();
    expect(parseSessionView(window([{ blocks: [{ block_id: 42 }] }]))).toBeUndefined();
    // Arrays are not records: `[[]]` must not read as a layer without blocks.
    expect(parseSessionView(window([[]]))).toBeUndefined();
    expect(parseSessionView(window([{ blocks: [[]] }]))).toBeUndefined();
    expect(parseSessionView({ ...base, windows: [[]] })).toBeUndefined();
    // Null or absent nested values are the valid empty representations.
    expect(parseSessionView(window([{ blocks: null }, {}]))).toEqual({ sessionId: "session:1", label: "x", revision: 1, windows: [{ windowId: "window:1", label: "", blockIds: [], hostIds: [] }] });
  });
});

describe("sessionState (plan P10 table)", () => {
  const ls = (present: boolean) => () => ({ ok: true as const, op: "ls" as const, stdout: "", json: { sessions: present ? [{ session_id: IDENTITY.sessionId, label: "chapa" }] : [] } });

  it("ls failure is unknown with the reason", () => {
    const state = sessionState(fakeCli({ ls: () => failure("ls") }), IDENTITY, "chapa");
    expect(state).toEqual({ state: "unknown", reason: "server unreachable", liveBlocks: [] });
  });

  it("session absent is stopped", () => {
    expect(sessionState(fakeCli({ ls: ls(false) }), IDENTITY, "chapa")).toEqual({ state: "stopped", reason: "Rex session no longer exists", liveBlocks: [] });
  });

  it("one listing without the session is not enough: the second one that has it decides", () => {
    let asked = 0;
    const cli = fakeCli({ ls: () => ls(++asked > 1)(), "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view([IDENTITY.rootBlockId]) }) });
    expect(sessionState(cli, IDENTITY, "chapa")).toMatchObject({ state: "active" });
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "ls", "session-view"]);
  });

  // Charter status-parity of v2.3.10: a session that ended between the two calls read unknown, with the raw Rex error.
  it("a session that ends between the listing and its view is stopped, when a new listing confirms it", () => {
    const viewed = () => failure("session-view", "not-found", "session not found");
    let asked = 0;
    const ended = fakeCli({ ls: () => ls(++asked === 1)(), "session-view": viewed });
    expect(sessionState(ended, IDENTITY, "chapa")).toEqual({ state: "stopped", reason: "Rex session no longer exists", liveBlocks: [] });
    expect(ended.calls.map((c) => c.op)).toEqual(["ls", "session-view", "ls"]);
    expect(sessionState(fakeCli({ ls: ls(true), "session-view": viewed }), IDENTITY, "chapa")).toMatchObject({ state: "unknown", reason: "session not found" });
  });

  it("listingsAfterTimeout asks a server that ran out of time once per read, and any other server again", () => {
    const late = (): RexResult => ({ ok: false, op: "ls", kind: "timeout", outcome: "none", reason: "timed out", raw: { code: null, signal: "SIGKILL", timedOut: true, enoent: false, stdout: "", stderr: "" } });
    for (const [answer, calls] of [[late, 1], [() => failure("ls"), 3], [ls(true), 3]] as const) {
      const cli = fakeCli({ ls: answer });
      const known = sessionListings();
      known.of(cli);
      for (let row = 0; row < 2; row++) listingsAfterTimeout(known).of(cli);
      expect(cli.calls).toHaveLength(calls);
    }
    // The first to find the server silent tells the rest of the read.
    const cli = fakeCli({ ls: late });
    const known = sessionListings();
    listingsAfterTimeout(known).of(cli);
    expect(known.of(cli)).toMatchObject({ ok: false, kind: "timeout" });
    expect(cli.calls).toHaveLength(1);
  });

  it("view failure is unknown", () => {
    const cli = fakeCli({ ls: ls(true), "session-view": () => failure("session-view", "failed", "boom") });
    expect(sessionState(cli, IDENTITY, "chapa")).toMatchObject({ state: "unknown", reason: "boom" });
  });

  it.each([["layers: string", "malformed"], ["layers: [[]]", [[]]]])("a view with a malformed nested shape (%s) is unknown, never an empty stopped session", (_label, layers) => {
    const json = { session_id: IDENTITY.sessionId, revision: 1, windows: [{ window_id: IDENTITY.windowId, layers }] };
    const cli = fakeCli({ ls: ls(true), "session-view": () => ({ ok: true, op: "session-view", stdout: JSON.stringify(json), json }) });
    expect(sessionState(cli, IDENTITY, "chapa")).toMatchObject({ state: "unknown", liveBlocks: [] });
  });

  it("ends nothing on one view without the panes: a second view decides (charter status-truth F1 of v2.3.11)", () => {
    const answers = (...views: Array<string[] | null>) => {
      let n = 0;
      return fakeCli({ ls: ls(true), "session-view": () => { const next = views[n++]; return next ? { ok: true, op: "session-view", stdout: "", json: view(next) } : failure("session-view"); } });
    };
    for (const wrong of [[], ["block:0000aaaa-0000-0000-0000-0000000000ff"]]) {
      expect(sessionState(answers(wrong, [IDENTITY.rootBlockId]), IDENTITY, "chapa")).toMatchObject({ state: "active" });
      expect(sessionState(answers(wrong, wrong), IDENTITY, "chapa")).toMatchObject({ state: "stopped" });
      expect(sessionState(answers(wrong, null), IDENTITY, "chapa")).toMatchObject({ state: "unknown" });
    }
  });

  it("a session that ends between the two views is stopped, when a new listing confirms it (review D1 of v2.3.11)", () => {
    let lists = 0;
    let views = 0;
    const cli = fakeCli({ ls: () => ls(++lists === 1)(), "session-view": () => (++views === 1 ? { ok: true, op: "session-view", stdout: "", json: view([]) } : failure("session-view", "not-found", "session not found")) });
    expect(sessionState(cli, IDENTITY, "chapa")).toEqual({ state: "stopped", reason: "Rex session no longer exists", liveBlocks: [] });
    expect(cli.calls.map((c) => c.op)).toEqual(["ls", "session-view", "session-view", "ls"]);
  });

  it("no blocks is stopped with the clean hint", () => {
    const cli = fakeCli({ ls: ls(true), "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view([]) }) });
    expect(sessionState(cli, IDENTITY, "chapa")).toEqual({ state: "stopped", reason: "empty Rex session remains; run summon clean chapa", liveBlocks: [] });
  });

  it("root block present in any window is active, with the live pane names", () => {
    const cli = fakeCli({ ls: ls(true), "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view([IDENTITY.rootBlockId, "block:0000aaaa-0000-0000-0000-000000000012"]) }) });
    expect(sessionState(cli, IDENTITY, "chapa")).toEqual({ state: "active", liveBlocks: ["editor", "shell"] });
  });

  it("root gone with another recorded block alive is partial", () => {
    const cli = fakeCli({ ls: ls(true), "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view(["block:0000aaaa-0000-0000-0000-000000000011"]) }) });
    expect(sessionState(cli, IDENTITY, "chapa")).toEqual({ state: "partial", reason: "root pane closed", liveBlocks: ["sidebar"] });
  });

  it("root gone and no recorded block alive is stopped even when foreign blocks exist", () => {
    const cli = fakeCli({ ls: ls(true), "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view(["block:foreign"]) }) });
    expect(sessionState(cli, IDENTITY, "chapa")).toEqual({ state: "stopped", reason: "no live panes", liveBlocks: [] });
  });
});

// --- Phase 4: focus / inspect / title adapters ---

describe("recordedSessionState: a session Rex restored after a server restart (D6, plan R1)", () => {
  const LAUNCH = "11111111-1111-4111-8111-111111111111";
  const ls = () => ({ ok: true as const, op: "ls" as const, stdout: "", json: { sessions: [{ session_id: IDENTITY.sessionId, label: "chapa" }] } });
  const liveView = () => ({ ok: true as const, op: "session-view" as const, stdout: "", json: view([IDENTITY.rootBlockId, "block:0000aaaa-0000-0000-0000-000000000012"]) });
  const cli = () => fakeCli({ ls, "session-view": liveView });

  it("reads restored when the launch says so, passing the root pane's name, with the hint", () => {
    const asked: string[] = [];
    const state = recordedSessionState(cli(), { rex: IDENTITY, launchId: LAUNCH }, "chapa", undefined, { restored: (project, launchId, root) => { asked.push(`${project} ${launchId} ${root}`); return true; } });
    expect(state).toEqual({ state: "restored", reason: RESTORED_REASON("chapa"), liveBlocks: ["editor", "shell"] });
    expect(state.reason).toBe("restored by Rex after a server restart; run summon chapa to restart its commands");
    expect(asked).toEqual([`chapa ${LAUNCH} editor`]);
  });

  it("stays active while the launch runs or is still starting", () => {
    expect(recordedSessionState(cli(), { rex: IDENTITY, launchId: LAUNCH }, "chapa", undefined, { restored: () => false })).toEqual({ state: "active", liveBlocks: ["editor", "shell"] });
  });

  it("keeps the P10 state for a record with no launch id or no named root pane, and never asks for a state other than active", () => {
    const never = (): boolean => { throw new Error("launch files read"); };
    expect(recordedSessionState(cli(), { rex: IDENTITY }, "chapa", undefined, { restored: never })).toEqual({ state: "active", liveBlocks: ["editor", "shell"] });
    const unnamedRoot = { ...IDENTITY, blocks: IDENTITY.blocks.filter((b) => b.blockId !== IDENTITY.rootBlockId) };
    expect(recordedSessionState(cli(), { rex: unnamedRoot, launchId: LAUNCH }, "chapa", undefined, { restored: never })).toMatchObject({ state: "active" });
    const gone = fakeCli({ ls: () => ({ ok: true, op: "ls", stdout: "", json: { sessions: [] } }) });
    expect(recordedSessionState(gone, { rex: IDENTITY, launchId: LAUNCH }, "chapa", undefined, { restored: never })).toMatchObject({ state: "stopped" });
  });
});

describe("focusRex", async () => {
  const { focusRex } = await import("./status.js");
  const PANES = ["editor", "sidebar", "editor-2", "shell"];
  const CLIENTS = { clients: [{ client_id: "client:app", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app" } }] };
  const live = (blocks: string[]) => blocks;

  it("focuses the named pane's block, then shows the session in the app", () => {
    const cli = fakeCli({ focus: () => ({ ok: true, op: "focus", stdout: "" }), "client-ls": () => ({ ok: true, op: "client-ls", stdout: "", json: CLIENTS }), "do-select": () => ({ ok: true, op: "do-select", stdout: "" }) });
    const result = focusRex(cli, IDENTITY, PANES, "chapa", live(["editor", "sidebar", "shell"]), "shell");
    expect(result).toEqual({ kind: "focused", terminalId: "block:0000aaaa-0000-0000-0000-000000000012" });
    expect(cli.calls.map((c) => [c.op, ...c.argv])).toEqual([
      ["client-ls", "api", "call", "client.list", "-"],
      ["focus", "focus", "-s", IDENTITY.sessionId, "block:0000aaaa-0000-0000-0000-000000000012"],
      ["do-select", "-C", "client:app", "do", "session.select", `session_id=${IDENTITY.sessionId}`, `window_id=${IDENTITY.windowId}`, "--json"],
    ]);
  });

  it("shows the session in the next app when the newest one refuses (known issue S3)", () => {
    const two = { clients: [...CLIENTS.clients, { ...CLIENTS.clients[0]!, client_id: "client:older", connected_at: "2026-10-29T07:00:00Z" }] };
    const cli = fakeCli({ focus: () => ({ ok: true, op: "focus", stdout: "" }), "client-ls": () => ({ ok: true, op: "client-ls", stdout: "", json: two }), "do-select": () => cli.calls.at(-1)!.argv[1] === "client:app" ? failure("do-select", "failed", "refused") : { ok: true, op: "do-select", stdout: "" } });
    expect(focusRex(cli, IDENTITY, PANES, "chapa", live(["editor"]))).toMatchObject({ kind: "focused" });
    expect(cli.calls.filter((c) => c.op === "do-select").map((c) => c.argv[1])).toEqual(["client:app", "client:older"]);
  });

  it("without a pane name targets the root when live, else the first live pane (partial)", () => {
    const answers = { focus: () => ({ ok: true as const, op: "focus" as const, stdout: "" }), "client-ls": () => ({ ok: true as const, op: "client-ls" as const, stdout: "", json: CLIENTS }), "do-select": () => ({ ok: true as const, op: "do-select" as const, stdout: "" }) };
    const root = fakeCli(answers);
    expect(focusRex(root, IDENTITY, PANES, "chapa", live(["editor", "shell"]))).toMatchObject({ kind: "focused", terminalId: IDENTITY.rootBlockId });
    const partial = fakeCli(answers);
    expect(focusRex(partial, IDENTITY, PANES, "chapa", live(["shell"]))).toMatchObject({ kind: "focused", terminalId: "block:0000aaaa-0000-0000-0000-000000000012" });
  });

  it("previews the first remaining pane using only the app listing", () => {
    const cli = fakeCli({ "client-ls": () => ({ ok: true, op: "client-ls", stdout: "", json: CLIENTS }) });
    const preview = (panes: string[]) => focusRex(cli, IDENTITY, PANES, "chapa", panes, undefined, undefined, "preview");
    expect(preview([])).toMatchObject({ kind: "unavailable", reason: "no live pane to focus; run summon inspect chapa" });
    expect(cli.calls).toEqual([]);
    expect(preview(["shell"])).toEqual({ kind: "focused", terminalId: "block:0000aaaa-0000-0000-0000-000000000012" });
    expect(cli.calls.map((call) => call.op)).toEqual(["client-ls"]);
  });

  it("refuses an unverified pane, an unknown pane and a closed pane without calling rex", () => {
    const cli = fakeCli({});
    expect(focusRex(cli, IDENTITY, PANES, "chapa", live(["editor"]), "editor-2")).toEqual({ kind: "unavailable", code: "missing", reason: "pane editor-2 could not be verified after recovery; run summon inspect chapa" });
    expect(focusRex(cli, IDENTITY, PANES, "chapa", live(["editor"]), "nope")).toEqual({ kind: "unavailable", code: "missing", reason: "Unknown pane. Valid panes: editor, sidebar, editor-2, shell. Run summon inspect chapa." });
    expect(focusRex(cli, IDENTITY, PANES, "chapa", live(["editor"]), "shell")).toEqual({ kind: "unavailable", code: "missing", reason: "pane shell is closed in Rex; run summon inspect chapa" });
    expect(cli.calls).toEqual([]);
  });

  it("reports the listing error when the focused pane cannot be shown", () => {
    const cli = fakeCli({ focus: () => ({ ok: true, op: "focus", stdout: "" }), "client-ls": () => failure("client-ls", "failed", "boom") });
    expect(focusRex(cli, IDENTITY, PANES, "chapa", live(["editor"]))).toEqual({ kind: "failed", code: "unavailable", reason: "the Rex app clients cannot be listed (boom); run summon doctor" });
  });

  it("reports a failed focus", () => {
    const noFocus = fakeCli({ "client-ls": () => ({ ok: true, op: "client-ls", stdout: "", json: CLIENTS }), focus: () => failure("focus", "failed", "boom") });
    expect(focusRex(noFocus, IDENTITY, PANES, "chapa", live(["editor"]))).toEqual({ kind: "failed", code: "unavailable", reason: "boom" });
    expect(noFocus.calls.map((call) => call.op)).toEqual(["client-ls", "focus"]);
  });

  it("lists the app clients before any focus, and sends no focus when no app can show the session (O1)", () => {
    const noApp = fakeCli({ focus: () => ({ ok: true, op: "focus", stdout: "" }), "client-ls": () => ({ ok: true, op: "client-ls", stdout: "", json: { clients: [] } }) });
    expect(focusRex(noApp, IDENTITY, PANES, "chapa", live(["editor"]))).toEqual({ kind: "failed", code: "unavailable", reason: "no Rex app is connected; open Rex and pick [chapa]" });
    expect(noApp.calls.map((call) => call.op)).toEqual(["client-ls"]);
    const listingFails = fakeCli({ focus: () => ({ ok: true, op: "focus", stdout: "" }), "client-ls": () => failure("client-ls", "failed", "boom") });
    expect(focusRex(listingFails, IDENTITY, PANES, "chapa", live(["editor"]))).toMatchObject({ kind: "failed", code: "unavailable" });
    expect(listingFails.calls.map((call) => call.op)).toEqual(["client-ls"]);
  });
});

describe("inspectRex", async () => {
  const { inspectRex } = await import("./status.js");
  const PANES = ["editor", "sidebar", "editor-2", "shell"];

  it("lists every recorded pane with pid, cwd and title from block calls; tty is never available", () => {
    const cli = fakeCli({});
    // Title answers are distinguished by argv: the fake receives the method as the last argv element.
    cli.call = ((op, argv, opts) => {
      cli.calls.push({ op, argv, ...opts });
      if (argv.includes("title")) return { ok: true, op: "block-call", stdout: "", json: { title: "vim ~/code" } };
      return { ok: true, op: "block-call", stdout: "", json: { foreground: { pid: 4242, cwd: "/Users/me/code/chapa" }, child: { pid: 4000 } } };
    }) as typeof cli.call;
    const result = inspectRex(cli, IDENTITY, PANES, "chapa", IDENTITY.blocks.map((b) => b.name));
    expect(result.availability).toBe("available");
    expect(result.panes.map((p) => [p.name, p.blockId, p.pid, p.tty, p.title, p.directory, p.availability])).toEqual([
      ["editor", IDENTITY.rootBlockId, 4242, null, "vim ~/code", "/Users/me/code/chapa", "available"],
      ["sidebar", "block:0000aaaa-0000-0000-0000-000000000011", 4242, null, "vim ~/code", "/Users/me/code/chapa", "available"],
      ["editor-2", null, null, null, null, null, "unverified"],
      ["shell", "block:0000aaaa-0000-0000-0000-000000000012", 4242, null, "vim ~/code", "/Users/me/code/chapa", "available"],
    ]);
    expect(cli.calls.filter((c) => c.op === "block-call").map((c) => c.argv)).toContainEqual(["block", "call", "-s", IDENTITY.sessionId, "-b", IDENTITY.rootBlockId, "process"]);
    expect(cli.calls.filter((c) => c.op === "block-call").map((c) => c.argv)).toContainEqual(["block", "call", "-s", IDENTITY.sessionId, "-b", IDENTITY.rootBlockId, "title"]);
    expect(cli.calls.some((c) => c.op === "block-ls")).toBe(false);
  });

  it("marks closed blocks (absent from the reader's live set) and degrades availability without any block call for them", () => {
    const cli = fakeCli({ "block-call": () => ({ ok: true, op: "block-call", stdout: "", json: { foreground: null, title: "" } }) });
    const result = inspectRex(cli, IDENTITY, ["editor", "sidebar", "shell"], "chapa", ["editor"]);
    expect(result.availability).toBe("unavailable");
    expect(result.reason).toBe("2 recorded panes are closed in Rex (sidebar, shell)");
    expect(result.panes.map((p) => [p.name, p.availability, p.pid])).toEqual([["editor", "available", null], ["sidebar", "closed", null], ["shell", "closed", null]]);
    expect(cli.calls.filter((c) => c.op === "block-call").every((c) => c.argv.includes(IDENTITY.rootBlockId))).toBe(true);
  });
});

describe("inspectRex live ports (plan 2026-11-19-rex-live-ports)", async () => {
  const { inspectRex } = await import("./status.js");
  const SHELL_BLOCK = "block:0000aaaa-0000-0000-0000-000000000012";
  const PORTS = { status: "ok", ports: [{ port: 3000, address: "127.0.0.1", protocol: "tcp", first_seen_at: "x", pid: 7 }, { port: 52206, address: "127.0.0.1", protocol: "tcp", first_seen_at: "x", pid: 8 }], processes: [{ pid: 7, user_id: 501, name: "node", argv0: "node" }, { pid: 8, user_id: 501, name: "x", argv0: "claude" }] };

  /** `describe`: the server's answer to `api describe <ports method>` (default: it has the method). */
  function cliWith(ports: (blockId: string) => RexResult, describe: () => RexResult = () => ({ ok: true, op: "api-describe", stdout: "", json: {} })) {
    const cli = fakeCli({});
    cli.call = ((op, argv, opts) => {
      cli.calls.push({ op, argv, ...opts });
      if (op === "api-describe") return describe();
      if (argv.at(-1) === "ports") return ports(argv[5]!);
      return { ok: true, op: "block-call", stdout: "", json: {} };
    }) as typeof cli.call;
    return cli;
  }
  const describes = (cli: ReturnType<typeof cliWith>) => cli.calls.filter((c) => c.op === "api-describe");

  it("distinguishes an unreadable ports reply from an empty list and keeps other listeners", () => {
    const names = IDENTITY.blocks.map((block) => block.name);
    const cli = cliWith((id) => ({
      ok: true, op: "block-call", stdout: "",
      json: id === IDENTITY.rootBlockId ? {} : id === IDENTITY.blocks[1]!.blockId ? { status: "ok", ports: [] } : PORTS,
    }));
    const result = inspectRex(cli, IDENTITY, names, "chapa", names);
    expect(result.panes[0]).not.toHaveProperty("ports");
    expect(result.panes[1]!.ports).toEqual([]);
    expect(result.panes[2]!.ports?.[0]?.port).toBe(3000);
    expect(result.portsReason).toBe("pane editor did not answer (unreadable ports reply)");
  });

  it("lists each available pane's live ports, every one including the ephemeral range, and makes no call for other panes", () => {
    const cli = cliWith((blockId) => ({ ok: true, op: "block-call", stdout: "", json: blockId === IDENTITY.rootBlockId ? PORTS : { status: "ok", ports: [], processes: [] } }));
    const result = inspectRex(cli, IDENTITY, ["editor", "editor-2", "shell", "sidebar"], "chapa", ["editor", "shell"]);
    expect(result.panes.find((p) => p.name === "editor")!.ports).toEqual([
      { port: 3000, address: "127.0.0.1", process: "node", pid: 7 },
      { port: 52206, address: "127.0.0.1", process: "claude", pid: 8 },
    ]);
    expect(result.panes.find((p) => p.name === "shell")!.ports).toEqual([]);
    expect(result.panes.find((p) => p.name === "editor-2")!.ports).toBeUndefined();
    expect(result.panes.find((p) => p.name === "sidebar")!.ports).toBeUndefined();
    expect(result.portsStatus).toBeUndefined();
    const portCalls = cli.calls.filter((c) => c.argv.at(-1) === "ports").map((c) => c.argv[5]);
    expect(portCalls).toEqual([IDENTITY.rootBlockId, SHELL_BLOCK]);
  });

  it("a failing ports call keeps the workspace available and marks the ports partial", () => {
    const cli = cliWith((blockId) => (blockId === SHELL_BLOCK ? failure("block-call", "failed", "Error: boom") : { ok: true, op: "block-call", stdout: "", json: PORTS }));
    const result = inspectRex(cli, IDENTITY, ["editor", "shell"], "chapa", ["editor", "shell"]);
    expect(result.availability).toBe("available");
    expect(result.portsStatus).toBe("partial");
    expect(result.portsReason).toBe("pane shell did not answer (Error: boom)");
    expect(result.panes.find((p) => p.name === "shell")!.ports).toBeUndefined();
  });

  it("a partial reply says a port may be missing", () => {
    const cli = cliWith(() => ({ ok: true, op: "block-call", stdout: "", json: { ...PORTS, status: "partial" } }));
    const result = inspectRex(cli, IDENTITY, ["editor"], "chapa", ["editor"]);
    expect(result.portsStatus).toBe("partial");
    expect(result.portsReason).toContain("a port may be missing");
  });

  it("asks each pane with the 2 s ports timeout and stops after one times out", () => {
    const timeout: RexResult = { ok: false, op: "block-call", kind: "timeout", outcome: "none", reason: "rex did not answer in time", raw: { code: null, signal: null, timedOut: true, enoent: false, stdout: "", stderr: "" } };
    const cli = cliWith(() => timeout);
    const result = inspectRex(cli, IDENTITY, ["editor", "shell"], "chapa", ["editor", "shell"]);
    const portCalls = cli.calls.filter((c) => c.argv.at(-1) === "ports");
    expect(portCalls).toHaveLength(1);
    expect(portCalls[0]!.timeoutMs).toBe(2000);
    expect(result).toMatchObject({ availability: "available", portsStatus: "partial", portsReason: "pane editor timed out; 1 later pane was not asked" });
  });

  // WB I4: one slow pane among panes that answered is named in the words summon ports uses; a pane without live ports is named.
  it("names a slow pane and a pane without live ports as summon ports does (WB I4)", () => {
    const timeout: RexResult = { ok: false, op: "block-call", kind: "timeout", outcome: "none", reason: "rex did not answer in time", raw: { code: null, signal: null, timedOut: true, enoent: false, stdout: "", stderr: "" } };
    const cli = cliWith((blockId) => blockId === IDENTITY.rootBlockId ? { ok: true, op: "block-call", stdout: "", json: PORTS }
      : blockId === SHELL_BLOCK ? timeout : { ok: true, op: "block-call", stdout: "", json: { status: "unsupported", ports: [], processes: [] } });
    const result = inspectRex(cli, IDENTITY, ["editor", "sidebar", "shell"], "chapa", ["editor", "sidebar", "shell"]);
    expect(result).toMatchObject({ portsStatus: "partial", portsReason: "pane shell did not answer in time; pane sidebar does not support live ports" });
  });

  it("a pane that answers unsupported is counted as summon ports counts it, and the other panes are still read", () => {
    const cli = cliWith((blockId) => ({ ok: true, op: "block-call", stdout: "", json: blockId === IDENTITY.rootBlockId ? { status: "unsupported", ports: [], processes: [] } : PORTS }));
    const result = inspectRex(cli, IDENTITY, ["editor", "shell"], "chapa", ["editor", "shell"]);
    expect(result).toMatchObject({ availability: "available", portsStatus: "partial", portsReason: "pane editor does not support live ports" });
    expect(result.panes.find((p) => p.name === "shell")!.ports).toHaveLength(2);
  });

  // AR-M1 (v2.2.2 known issue 8): one pane without the method never makes the whole server "no live ports".
  it("a pane without the ports method is a per-pane reason; the other panes are still read", () => {
    const cli = cliWith((blockId) => (blockId === IDENTITY.rootBlockId ? failure("block-call", "failed", 'Error: block 622fe8 has no method "ports"; methods: process, title') : { ok: true, op: "block-call", stdout: "", json: PORTS }));
    const result = inspectRex(cli, IDENTITY, ["editor", "shell"], "chapa", ["editor", "shell"]);
    expect(result).toMatchObject({ availability: "available", portsStatus: "partial", portsReason: "pane editor does not support live ports" });
    expect(result.portsReason).not.toContain("this Rex server has no live ports");
    expect(cli.calls.filter((c) => c.argv.at(-1) === "ports").map((c) => c.argv[5])).toEqual([IDENTITY.rootBlockId, SHELL_BLOCK]);
    // The first "no method" answer is checked once against the server, as summon ports checks it.
    expect(describes(cli).map((c) => [c.argv, c.timeoutMs])).toEqual([[["api", "describe", "com.superlogical.terminal.ports"], 2000]]);
    expect(result.panes.find((p) => p.name === "shell")!.ports).toHaveLength(2);
  });

  it("a server without the method is decided once: one ports call, one api describe, later panes not asked", () => {
    const cli = cliWith(() => failure("block-call", "failed", 'Error: block 622fe8 has no method "ports"; methods: process, title'), () => failure("api-describe", "not-found", 'Error: API method "com.superlogical.terminal.ports" not found'));
    const result = inspectRex(cli, IDENTITY, ["editor", "sidebar", "shell"], "chapa", ["editor", "sidebar", "shell"]);
    expect(result).toMatchObject({ availability: "available", portsStatus: "unsupported", portsReason: "this Rex server has no live ports (needs API 16 or later)" });
    expect(cli.calls.filter((c) => c.argv.at(-1) === "ports")).toHaveLength(1);
    expect(describes(cli)).toHaveLength(1);
    expect(result.panes.every((p) => p.ports === undefined)).toBe(true);
  });

  it("a describe that fails decides nothing: the other panes are still read, by the shared rule", () => {
    const cli = cliWith((blockId) => (blockId === IDENTITY.rootBlockId ? failure("block-call", "failed", 'Error: block 622fe8 has no method "ports"; methods: process, title') : { ok: true, op: "block-call", stdout: "", json: PORTS }), () => failure("api-describe", "unreachable"));
    const result = inspectRex(cli, IDENTITY, ["editor", "shell"], "chapa", ["editor", "shell"]);
    expect(result).toMatchObject({ portsStatus: "partial", portsReason: "pane editor does not support live ports" });
    expect(describes(cli)).toHaveLength(1);
    expect(result.panes.find((p) => p.name === "shell")!.ports).toHaveLength(2);
  });

  // AR-M1: inspect and summon ports/doctor read the same answers the same way.
  it.each([
    ["one pane lacks the method", (block: string) => (block === IDENTITY.rootBlockId ? "no-method" : "ports")],
    ["every pane lacks the method", () => "no-method"],
    ["one pane answers unsupported", (block: string) => (block === IDENTITY.rootBlockId ? "unsupported" : "ports")],
    ["one pane fails", (block: string) => (block === IDENTITY.rootBlockId ? "boom" : "ports")],
    ["every pane answers", () => "ports"],
  ] as const)("agrees with readLivePorts when %s", async (_name, answerFor) => {
    const { readLivePorts } = await import("./ports.js");
    const { createLiveBudget } = await import("../live-budget.js");
    const answer = (op: RexResult["op"], block: string): RexResult => {
      const kind = answerFor(block);
      if (kind === "no-method") return failure(op, "failed", 'Error: block 622fe8 has no method "ports"; methods: process, title');
      if (kind === "boom") return failure(op, "failed", "Error: boom");
      return { ok: true, op, stdout: "", json: kind === "unsupported" ? { status: "unsupported", ports: [], processes: [] } : PORTS };
    };
    const inspected = inspectRex(cliWith((block) => answer("block-call", block)), IDENTITY, ["editor", "shell"], "chapa", ["editor", "shell"]);
    const live = await readLivePorts({ binary: "/mock/rex", server: IDENTITY.server, sessionId: IDENTITY.sessionId, blocks: IDENTITY.blocks }, createLiveBudget(), async (op, argv) => {
      if (op === "api-describe") return { ok: true, op, stdout: "", json: {} };
      if (op === "block-ls") return { ok: true, op, stdout: "", json: { blocks: [IDENTITY.rootBlockId, SHELL_BLOCK].map((block_id) => ({ block_id, flavor: "com.superlogical.terminal" })) } };
      return answer(op, argv[5]!);
    });
    // inspect's JSON keeps its two values: a read that found no port at all is "partial" there.
    const expected = live.status === "ok" ? undefined : live.status === "unsupported" ? "unsupported" : "partial";
    expect(inspected.portsStatus).toBe(expected);
    expect(inspected.portsReason).toBe(live.reason);
  });
});

// PE-M1: inspect is bounded on a slow server and says what it did not read.
describe("inspectRex on a slow server (PE-M1)", async () => {
  const { inspectRex } = await import("./status.js");
  const FOUR = { ...IDENTITY, blocks: [...IDENTITY.blocks, { name: "logs", blockId: "block:0000aaaa-0000-0000-0000-000000000013", label: "logs" }] };
  const NAMES = ["editor", "sidebar", "shell", "logs"];
  const timeout: RexResult = { ok: false, op: "block-call", kind: "timeout", outcome: "unknown", reason: "rex did not answer in time", raw: { code: null, signal: null, timedOut: true, enoent: false, stdout: "", stderr: "" } };

  function slowCli(slow: (method: string, blockId: string) => boolean, reply: RexResult = timeout) {
    const cli = fakeCli({});
    cli.call = ((op, argv, opts) => {
      cli.calls.push({ op, argv, ...opts });
      const method = String(argv.at(-1));
      if (slow(method, String(argv[5]))) return reply;
      if (method === "process") return { ok: true, op, stdout: "", json: { foreground: { pid: 7, cwd: "/w" } } };
      if (method === "title") return { ok: true, op, stdout: "", json: { title: "t" } };
      if (method === "ports") return { ok: true, op, stdout: "", json: { status: "ok", ports: [], processes: [] } };
      return { ok: true, op, stdout: "", json: { records: [] } };
    }) as typeof cli.call;
    return cli;
  }
  const methods = (cli: ReturnType<typeof slowCli>, method: string) => cli.calls.filter((c) => c.argv.at(-1) === method).map((c) => c.argv[5]);

  it.each(["process", "title", "ports"])("stops only %s after Rex's own connection deadline", method => {
    const message = "Error: connecting to Rex server tcp://example.invalid:7070 timed out after 1s";
    const cli = slowCli(m => m === method, {
      ok: false, op: "block-call", kind: "unreachable", reason: "connection failed", outcome: "none",
      raw: { code: 4, signal: null, timedOut: false, enoent: false, stdout: "", stderr: message },
    });
    const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
    expect(methods(cli, method)).toEqual([IDENTITY.rootBlockId]);
    for (const other of ["process", "title", "ports"].filter(m => m !== method)) expect(methods(cli, other)).toHaveLength(4);
    expect(result.availability).toBe("available");
    const why = method === "ports" ? result.portsReason : result.reason;
    expect(why).toContain("editor");
    expect(why).toContain("3 later panes were not asked");
  });

  it.each(["process", "title"])("keeps reading %s after a non-timeout failure or malformed detail", method => {
    for (const reply of [failure("block-call", "unreachable", "socket refused"), { ok: true, op: "block-call", stdout: "", json: { title: 12, foreground: 9 } } as const]) {
      const cli = slowCli((m, id) => m === method && id === IDENTITY.rootBlockId, reply);
      const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
      expect(methods(cli, method)).toHaveLength(4);
      expect(result.availability).toBe("available");
      expect(result.reason).toContain("editor");
      expect(result.reason).toContain(method);
      expect(result.reason).toContain(reply.ok ? "invalid" : "socket refused");
      expect(result.panes[1]).toMatchObject({ title: "t", pid: 7, ports: [] });
    }
  });

  it("keeps child PIDs and normal absence of a foreground process without a warning", () => {
    for (const child of [null, { pid: 91 }]) {
      const cli = slowCli(m => m === "process", { ok: true, op: "block-call", stdout: "", json: { foreground: null, child } });
      const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
      expect(result.reason).toBeUndefined();
      expect(result.panes[0]).toMatchObject({ pid: child?.pid ?? null, directory: null });
    }
  });

  it("a healthy server gets exactly today's calls: process, title, ports per pane in order, then the root's program status", () => {
    const cli = slowCli(() => false);
    const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
    expect(cli.calls.map((c) => c.argv.at(-1))).toEqual([...NAMES.flatMap(() => ["process", "title", "ports"]), "program_status"]);
    expect(result.reason).toBeUndefined();
    expect(result.portsStatus).toBeUndefined();
  });

  it("stops asking for the process after the first one times out and says so in one reason line; titles are still read", () => {
    const cli = slowCli((method) => method === "process");
    const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
    expect(methods(cli, "process")).toEqual([IDENTITY.rootBlockId]);
    expect(methods(cli, "title")).toHaveLength(4);
    expect(result.availability).toBe("available");
    expect(result.panes.map((p) => [p.pid, p.title])).toEqual([[null, "t"], [null, "t"], [null, "t"], [null, "t"]]);
    expect(result.reason).toBe("pane editor did not answer the process read (rex did not answer in time); 3 later panes were not asked");
  });

  it("stops asking for titles after one times out on a later pane", () => {
    const cli = slowCli((method, block) => method === "title" && block === "block:0000aaaa-0000-0000-0000-000000000011");
    const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
    expect(methods(cli, "title")).toEqual([IDENTITY.rootBlockId, "block:0000aaaa-0000-0000-0000-000000000011"]);
    expect(methods(cli, "process")).toHaveLength(4);
    expect(result.panes.map((p) => p.title)).toEqual(["t", null, null, null]);
    expect(result.reason).toBe("pane sidebar did not answer the title read (rex did not answer in time); 2 later panes were not asked");
  });

  it("a timeout on the last pane names no later panes; closed panes keep the availability reason first", () => {
    const cli = slowCli((method, block) => method === "process" && block === "block:0000aaaa-0000-0000-0000-000000000012");
    const result = inspectRex(cli, FOUR, NAMES, "chapa", ["editor", "sidebar", "shell"]);
    expect(result.availability).toBe("unavailable");
    expect(result.reason).toBe("1 recorded pane is closed in Rex (logs); pane shell did not answer the process read (rex did not answer in time)");
  });

  it("a ports timeout stops the ports reads and the live-ports line says how many panes were not asked", () => {
    const cli = slowCli((method) => method === "ports");
    const result = inspectRex(cli, FOUR, NAMES, "chapa", NAMES);
    expect(methods(cli, "ports")).toEqual([IDENTITY.rootBlockId]);
    expect(result).toMatchObject({ availability: "available", portsStatus: "partial", portsReason: "pane editor timed out; 3 later panes were not asked" });
    expect(result.reason).toBeUndefined();
  });
});

describe("titleRex", async () => {
  const { titleRex } = await import("./status.js");
  const PANES = ["editor", "sidebar", "shell"];
  const blockLs = (label: string) => ({ ok: true as const, op: "block-ls" as const, stdout: "", json: { blocks: [{ block_id: IDENTITY.rootBlockId, label }] } });

  it("reads, sets and resets a pane label through session.set_block_label", () => {
    const cli = fakeCli({ "block-ls": () => blockLs("editor · vim"), "block-label": () => ({ ok: true, op: "block-label", stdout: "", json: { revision: 9 } }) });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "pane", { kind: "read" }, "editor")).toEqual({ kind: "title", terminalId: IDENTITY.rootBlockId, scope: "pane", override: "editor · vim" });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "pane", { kind: "set", text: "notes" }, "editor")).toEqual({ kind: "title", terminalId: IDENTITY.rootBlockId, scope: "pane", override: "notes" });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "pane", { kind: "reset" }, "editor")).toEqual({ kind: "title", terminalId: IDENTITY.rootBlockId, scope: "pane", override: "editor · vim" });
    const labelCalls = cli.calls.filter((c) => c.op === "block-label");
    expect(labelCalls.map((c) => [c.argv, JSON.parse(c.input!)])).toEqual([
      [["api", "call", "session.set_block_label", "-"], { session_id: IDENTITY.sessionId, block_id: IDENTITY.rootBlockId, label: "notes" }],
      [["api", "call", "session.set_block_label", "-"], { session_id: IDENTITY.sessionId, block_id: IDENTITY.rootBlockId, label: "editor · vim" }],
    ]);
  });

  it("reads, sets and resets the tab (window) label through session.set_window_label", () => {
    const cli = fakeCli({
      "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: view([IDENTITY.rootBlockId]) }),
      "window-rename": () => ({ ok: true, op: "window-rename", stdout: "", json: { revision: 10 } }),
    });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "tab", { kind: "set", text: "   " })).toEqual({ kind: "failed", code: "unavailable", reason: "Empty title is invalid; use --reset to clear the override." });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "tab", { kind: "read" })).toEqual({ kind: "title", terminalId: IDENTITY.windowId, scope: "tab", override: "[chapa]" });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "tab", { kind: "set", text: "work" })).toEqual({ kind: "title", terminalId: IDENTITY.windowId, scope: "tab", override: "work" });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "tab", { kind: "reset" })).toEqual({ kind: "title", terminalId: IDENTITY.windowId, scope: "tab", override: "[chapa]" });
    expect(cli.calls.filter((c) => c.op === "window-rename").map((c) => JSON.parse(c.input!))).toEqual([
      { session_id: IDENTITY.sessionId, window_id: IDENTITY.windowId, label: "work" },
      { session_id: IDENTITY.sessionId, window_id: IDENTITY.windowId, label: "[chapa]" },
    ]);
  });

  it("refuses unknown or unverified panes and reports server failures", () => {
    const cli = fakeCli({ "block-label": () => failure("block-label", "failed", "bad_request: refused") });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "pane", { kind: "read" }, "nope")).toEqual({ kind: "unavailable", code: "missing", reason: "Unknown pane. Valid panes: editor, sidebar, shell. Run summon inspect chapa." });
    expect(titleRex(cli, IDENTITY, ["editor", "late"], "chapa", "pane", { kind: "read" }, "late")).toEqual({ kind: "unavailable", code: "missing", reason: "pane late could not be verified after recovery; run summon inspect chapa" });
    expect(titleRex(cli, IDENTITY, PANES, "chapa", "pane", { kind: "set", text: "\u{1F47B}".repeat(128) }, "editor")).toEqual({ kind: "failed", code: "unavailable", reason: "bad_request: refused" });
    // Rex takes 128 characters: a longer title is refused here, before the call, for a pane and for the window.
    for (const scope of ["pane", "tab"] as const) expect(titleRex(cli, IDENTITY, PANES, "chapa", scope, { kind: "set", text: "x".repeat(129) })).toEqual({ kind: "failed", code: "unavailable", reason: "Rex accepts a title of at most 128 characters" });
    expect(cli.calls.map((c) => c.op)).toEqual(["block-label"]);
  });
});

describe("program status (OSC 7501, Phase 5)", async () => {
  const { mostSevereProgramStatus, programStatusOf, inspectRex } = await import("./status.js");

  it("picks the most severe record and keeps its text fields; unknown states count as idle; no records means nothing", () => {
    const records = { records: [
      { state: "working", app: "cargo", title: "build", progress: 40 },
      { state: "blocked", kind: "permission", app: "claude", msg: "Allow rm -rf?" },
      { state: "weird" },
      { state: "done", title: "tests" },
    ] };
    expect(mostSevereProgramStatus(records)).toEqual({ state: "blocked", kind: "permission", app: "claude", msg: "Allow rm -rf?" });
    expect(mostSevereProgramStatus({ records: [{ state: "weird" }] })).toEqual({ state: "idle" });
    expect(mostSevereProgramStatus({ records: [] })).toBeUndefined();
    expect(mostSevereProgramStatus(null)).toBeUndefined();
    expect(mostSevereProgramStatus({ records: [{ state: "error", msg: "exit 1" }, { state: "working" }] })).toEqual({ state: "error", msg: "exit 1" });
  });

  it("programStatusOf calls block call program_status and inspectRex reports the root pane's status", () => {
    const cli = fakeCli({ "block-call": (input) => { void input; return { ok: true, op: "block-call", stdout: "", json: { records: [{ state: "working", app: "pnpm" }] } }; } });
    expect(programStatusOf(cli, IDENTITY.sessionId, IDENTITY.rootBlockId)).toEqual({ state: "working", app: "pnpm" });
    expect(cli.calls[0]!.argv).toEqual(["block", "call", "-s", IDENTITY.sessionId, "-b", IDENTITY.rootBlockId, "program_status"]);
    const inspect = inspectRex(cli, IDENTITY, ["editor"], "chapa", ["editor"]);
    expect(inspect.programStatus).toEqual({ state: "working", app: "pnpm" });
    const closedRoot = inspectRex(cli, IDENTITY, ["editor", "shell"], "chapa", ["shell"]);
    expect(closedRoot.programStatus).toBeUndefined();
  });
});


describe("parseBlockLayers / blockLayers (plan E2, E3, E7)", () => {
  const LAYER_T = "layer:0000aaaa-0000-0000-0000-0000000000a1";
  const LAYER_F = "layer:0000aaaa-0000-0000-0000-0000000000a2";
  const LAYER_M = "layer:0000aaaa-0000-0000-0000-0000000000a3";
  const layers = (extra: unknown[] = []) => ({
    session_id: "session:1", revision: 5,
    windows: [{ window_id: "window:1", layers: [
      { layer_id: LAYER_T, kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: "block:a" }] },
      { layer_id: LAYER_F, kind: "floating", bounds: [0.5, 0.5, 0.4, 0.4], layout: null, blocks: [{ block_id: "block:b" }] },
      { layer_id: LAYER_M, kind: "floating", state: "minimized", bounds: [0.5, 0.5, 0.4, 0.4], layout: null, blocks: [{ block_id: "block:c" }] },
      ...extra,
    ] }],
  });

  it("tells a tiled, a floating and a minimized block apart", () => {
    const map = parseBlockLayers(layers())!;
    expect(map.get("block:a")).toEqual({ layerId: LAYER_T, tiled: true, minimized: false });
    expect(map.get("block:b")).toEqual({ layerId: LAYER_F, tiled: false, minimized: false });
    expect(map.get("block:c")).toEqual({ layerId: LAYER_M, tiled: false, minimized: true });
  });

  it("reads an unknown kind as not tiled and an unknown state as not minimized", () => {
    const map = parseBlockLayers(layers([{ layer_id: "layer:0000aaaa-0000-0000-0000-0000000000a4", kind: "dock", state: "folded", blocks: [{ block_id: "block:d" }] }]))!;
    expect(map.get("block:d")).toMatchObject({ tiled: false, minimized: false });
  });

  it("skips a layer without a layer id and tolerates null layers and blocks", () => {
    const map = parseBlockLayers(layers([{ kind: "floating", blocks: [{ block_id: "block:e" }] }]))!;
    expect(map.has("block:e")).toBe(false);
    expect(parseBlockLayers({ session_id: "session:1", revision: 1, windows: [{ window_id: "window:1", layers: null }] })!.size).toBe(0);
    expect(parseBlockLayers({ session_id: "session:1", revision: 1, windows: null })!.size).toBe(0);
  });

  it("keeps the blocks of a layer whose id is not shaped like a Rex id: the tiled flag must not depend on the id format", () => {
    const map = parseBlockLayers({ windows: [{ layers: [{ layer_id: "layer:1", kind: "tiled", blocks: [{ block_id: "block:a" }] }] }] })!;
    expect(map.get("block:a")).toEqual({ layerId: "layer:1", tiled: true, minimized: false });
  });

  it("rejects shapes it cannot read instead of reading them as an empty session", () => {
    expect(parseBlockLayers("x")).toBeUndefined();
    expect(parseBlockLayers({ windows: "malformed" })).toBeUndefined();
    expect(parseBlockLayers({ windows: [{ layers: [7] }] })).toBeUndefined();
    expect(parseBlockLayers({ windows: [{ layers: [{ layer_id: LAYER_T, blocks: {} }] }] })).toBeUndefined();
  });

  it("blockLayers asks session.view for the session and returns a failure or a malformed answer as a failure", () => {
    const cli = fakeCli({ "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: layers() }) });
    const result = blockLayers(cli, IDENTITY.sessionId);
    expect(cli.calls).toEqual([{ op: "session-view", argv: ["api", "call", "session.view", "-"], input: JSON.stringify({ session_id: IDENTITY.sessionId }) }]);
    expect(result.ok && result.layers.get("block:b")?.tiled).toBe(false);
    const f = failure("session-view");
    expect(blockLayers(fakeCli({ "session-view": () => f }), IDENTITY.sessionId)).toBe(f);
    expect(blockLayers(fakeCli({ "session-view": () => ({ ok: true, op: "session-view", stdout: "", json: "x" }) }), IDENTITY.sessionId)).toMatchObject({ ok: false, kind: "malformed" });
  });
});
