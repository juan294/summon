import { describe, expect, it, vi } from "vitest";
import { createRexCli, rawResult, type RexCli, type RexExec } from "./cli.js";
import { batchStatus, serializeBatch } from "./status-batch.js";
import type { SessionListing } from "./status.js";

const binary = "/opt/rex";
const server = "unix:///tmp/rex%20test/server.sock";

function target(n: number) {
  const suffix = n.toString().padStart(12, "0");
  return { sid: `session:10000000-0000-4000-8000-${suffix}`, bid: `block:20000000-0000-4000-8000-${suffix}` };
}

const a = target(1);
const b = target(2);
const rows = [a, b];
const absent = { ...b, absent: true };
const windowId = "window:30000000-0000-4000-8000-000000000001";
const secondary = target(3).bid;
const view = {
  session_id: a.sid, revision: 7,
  windows: [{ window_id: windowId, layers: [
    { blocks: [{ block_id: secondary }] },
    { state: "minimized", blocks: [{ block_id: a.bid, host_id: "host-a" }] },
  ] }],
};
const blocked = { state: "blocked", kind: "permission", app: "editor", title: "Save", msg: "Allow write?" };
const live = { ...a, view, program: { records: [{ state: "working" }, blocked, { state: "error" }] } };

/** A server where every requested session is live with its root open, and every earlier root is closed. */
function answering(sent: { rows: { sid: string; bid: string }[]; queries?: string[] }[]): RexExec {
  return (_file, _args, options) => {
    const request = JSON.parse(String(options?.input)) as { rows: { sid: string; bid: string }[]; queries?: string[] };
    sent.push(request);
    const queries = request.queries ?? [];
    const controls = request.rows.filter(({ bid }) => !queries.includes(bid)).slice(0, 2);
    return JSON.stringify({
      version: 1,
      rows: request.rows.map(({ sid, bid }) => ({ sid, bid, emptyProgram: true, view: { session_id: sid, revision: 1, windows: [{ window_id: windowId, layers: [{ blocks: [{ block_id: bid }] }] }] } })),
      results: queries.length === 0 ? {} : [
        ...queries.map((query) => ({ query, status: "not_found", reason: `no open block has ID "${query}"` })),
        ...controls.map(({ sid, bid }) => ({ query: bid, status: "resolved", target: { kind: "session", session_id: sid } })),
      ],
    });
  };
}

/** Rex's own report when a call runs past its `--timeout`, as `execFileSync` throws it. */
function timedOut() {
  return Object.assign(new Error("spawnSync /opt/rex ETIMEDOUT"), { code: "ETIMEDOUT", signal: "SIGKILL" });
}

/** The listing of a server that does not answer it either. */
const unanswered: SessionListing = { ok: false, op: "ls", kind: "timeout", outcome: "none", reason: "timed out", raw: rawResult({ timedOut: true }) };

/** A listing of the server that takes `ms` on a clock of its own. */
function slowListing(ms: number, listing: SessionListing = { ok: true, sessions: [] }) {
  let clock = 0;
  return { list: vi.fn((_cli: RexCli): SessionListing => { clock += ms; return listing; }), forget: vi.fn((_cli: RexCli) => {}), now: () => clock };
}

function observe(...answers: unknown[]) {
  return batchStatus(createRexCli(binary, server, () => JSON.stringify({ version: 1, rows: answers, results: [] })), rows);
}

describe("Rex status batch request", () => {
  it("uses fixed Lua, sends IDs only on stdin and keeps the read bounded on the recorded server", () => {
    const exec = vi.fn<RexExec>(() => "{}");
    const cli = createRexCli(binary, server, exec);
    batchStatus(cli, rows);
    batchStatus(cli, [target(3), target(4)]);
    expect(exec).toHaveBeenCalledTimes(2);
    const [file, args, options] = exec.mock.calls[0]!;
    expect(file).toBe(binary);
    expect(args).toEqual(["--color", "never", "--timeout", "1s", "--autostart=false", "-S", server,
      "do", "-e", expect.any(String), "--args", "-", "--json"]);
    expect(exec.mock.calls[1]![1]).toEqual(args);
    for (const { sid, bid } of rows) {
      expect(args.join(" ")).not.toContain(sid);
      expect(args.join(" ")).not.toContain(bid);
    }
    // Known issue S4 since v2.3.4: a server that did not answer cost the one-second deadline plus two seconds of grace.
    expect(options).toMatchObject({ timeout: 1250, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" });
    expect(options).not.toHaveProperty("shell");
    expect(JSON.parse(String(options?.input))).toEqual({ rows });
  });

  // Known issue S4 of v2.3.8: on a server slow for every call, the read is tried again with the deadline of the calls
  // it replaces (one per session and one per earlier root), one second for each two, up to the eight seconds of an
  // ordinary read. 2.3.9 gave every read that deadline at once, so a server that did not answer cost it in full
  // before the ordinary reader ran (charter status-deadline F1 of v2.3.9).
  it.each([
    { sessions: 2, roots: 1, seconds: 2 },
    { sessions: 3, roots: 0, seconds: 2 },
    { sessions: 5, roots: 0, seconds: 3 },
    { sessions: 4, roots: 4, seconds: 4 },
    { sessions: 15, roots: 0, seconds: 8 },
    { sessions: 64, roots: 0, seconds: 8 },
  ])("reads $sessions sessions and $roots earlier roots in one second, then in $seconds s on a server slow for every call", ({ sessions, roots, seconds }) => {
    const targets = Array.from({ length: sessions }, (_, i) => ({ ...target(i + 1), ...(i === 0 && roots ? { history: Array.from({ length: roots }, (_, j) => target(500 + j).bid) } : {}) }));
    const exec = vi.fn<RexExec>(() => { if (exec.mock.calls.length === 1) throw timedOut(); return "{}"; });
    const pace = slowListing(1500);
    batchStatus(createRexCli(binary, server, exec), targets, pace);
    expect(exec).toHaveBeenCalledTimes(2);
    expect(pace.list).toHaveBeenCalledTimes(1);
    // The listing predates the retry: the ordinary reader lists the server again after it (status-parity F1 of v2.3.10).
    expect(pace.forget).toHaveBeenCalledTimes(1);
    expect(pace.forget.mock.invocationCallOrder[0]).toBeGreaterThan(pace.list.mock.invocationCallOrder[0]!);
    expect(exec.mock.calls[0]![1].slice(2, 4)).toEqual(["--timeout", "1s"]);
    expect(exec.mock.calls[0]![2]).toMatchObject({ timeout: 1250 });
    const [, args, options] = exec.mock.calls[1]!;
    expect(args.slice(2, 4)).toEqual(["--timeout", `${seconds}s`]);
    expect(options).toMatchObject({ timeout: seconds * 1000 + 250 });
  });

  it("counts an earlier root that two sessions share once, as the read looks it up once", () => {
    const shared = Array.from({ length: 4 }, (_, j) => target(500 + j).bid);
    const exec = vi.fn<RexExec>(() => { if (exec.mock.calls.length === 1) throw timedOut(); return "{}"; });
    batchStatus(createRexCli(binary, server, exec), [{ ...target(1), history: shared }, { ...target(2), history: shared }], slowListing(1500));
    // Two sessions and four distinct roots: three seconds, where counting each row's roots would give five.
    expect(exec.mock.calls[1]![1].slice(2, 4)).toEqual(["--timeout", "3s"]);
  });

  it.each([
    { case: "a server that does not answer its listing either (the ordinary reader then uses that failure)", listing: unanswered, ms: 8000 },
    { case: "a server that lists its sessions in under a second (only the combined read was slow)", listing: { ok: true, sessions: [] }, ms: 999 },
  ] satisfies { case: string; listing: SessionListing; ms: number }[])("reads once in one second on $case", ({ listing, ms }) => {
    const exec = vi.fn<RexExec>(() => { throw timedOut(); });
    const pace = slowListing(ms, listing);
    expect(batchStatus(createRexCli(binary, server, exec), Array.from({ length: 16 }, (_, i) => target(i + 1)), pace).size).toBe(0);
    expect(pace.list).toHaveBeenCalledTimes(1);
    // Without a retry, the listing follows the last read, as the ordinary reader's own listing would: it is kept.
    expect(pace.forget).not.toHaveBeenCalled();
    expect(exec).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls[0]![1].slice(2, 4)).toEqual(["--timeout", "1s"]);
  });

  // Charter slow-retry F1 of v2.3.10: a retry is one more call to the server, so when one listing already takes the
  // longer deadline or more, the retry runs out of time as well. The ordinary reader then takes the rows and uses that
  // listing, as 2.3.8 did after its one-second read.
  it.each([
    { sessions: 3, ms: 2000, retried: false },
    { sessions: 3, ms: 1999, retried: true },
    { sessions: 16, ms: 8000, retried: false },
    { sessions: 16, ms: 7999, retried: true },
  ])("with $sessions sessions and a listing of $ms ms, tries the read again: $retried", ({ sessions, ms, retried }) => {
    const exec = vi.fn<RexExec>(() => { throw timedOut(); });
    const pace = slowListing(ms);
    batchStatus(createRexCli(binary, server, exec), Array.from({ length: sessions }, (_, i) => target(i + 1)), pace);
    expect(pace.list).toHaveBeenCalledTimes(1);
    expect(exec).toHaveBeenCalledTimes(retried ? 2 : 1);
    expect(pace.forget).toHaveBeenCalledTimes(retried ? 1 : 0);
  });

  // The same holds for a later part: in slow mode, a part whose longer deadline is not above that listing's time is
  // left to the ordinary reader instead of being read in vain.
  it.each([
    { ms: 7000, deadlines: ["1s", "8s"] },
    { ms: 6000, deadlines: ["1s", "8s"] },
    { ms: 5999, deadlines: ["1s", "8s", "6s"] },
  ])("in slow mode after a listing of $ms ms, reads the later parts whose deadline is longer: $deadlines", ({ ms, deadlines }) => {
    const roots = (from: number, count: number) => Array.from({ length: count }, (_, j) => target(from + j).bid);
    // Two parts: 2 sessions and 128 roots (8 s), 2 sessions and 10 roots (6 s).
    const targets = [{ ...target(1), history: roots(1000, 128) }, { ...target(2), history: roots(2000, 10) }, target(3), target(4)];
    const sent: { rows: { sid: string; bid: string }[] }[] = [];
    const answer = answering(sent);
    const exec = vi.fn<RexExec>((...args) => { if (exec.mock.calls.length === 1) throw timedOut(); return answer(...args); });
    batchStatus(createRexCli(binary, server, exec), targets, slowListing(ms));
    expect(exec.mock.calls.map(([, args]) => args[3])).toEqual(deadlines);
  });

  it("lists nothing and reads once when two sessions without earlier roots would get one second again", () => {
    const exec = vi.fn<RexExec>(() => { throw timedOut(); });
    const pace = slowListing(1500);
    batchStatus(createRexCli(binary, server, exec), rows, pace);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(pace.list).not.toHaveBeenCalled();
  });

  it("lists nothing and reads once when the read fails for another reason than its deadline", () => {
    for (const fault of [{ status: 4 }, { status: 1 }, { code: "ENOBUFS" }]) {
      const exec = vi.fn<RexExec>(() => { throw Object.assign(new Error("failed"), fault); });
      const pace = slowListing(1500);
      batchStatus(createRexCli(binary, server, exec), rows, pace);
      expect(exec).toHaveBeenCalledTimes(1);
      expect(pace.list).not.toHaveBeenCalled();
    }
  });

  it("reads once in one second when it cannot list the server", () => {
    const exec = vi.fn<RexExec>(() => { throw timedOut(); });
    batchStatus(createRexCli(binary, server, exec), rows);
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it("lists a slow server once: the reads after it get the longer deadline at once, and a retry that fails ends the reads", () => {
    const targets = Array.from({ length: 130 }, (_, i) => target(i + 1));
    const sent: { rows: typeof targets }[] = [];
    const answer = answering(sent);
    const exec = vi.fn<RexExec>((...args) => { if (exec.mock.calls.length === 1) throw timedOut(); return answer(...args); });
    const pace = slowListing(1500);
    const result = batchStatus(createRexCli(binary, server, exec), targets, pace);
    expect(pace.list).toHaveBeenCalledTimes(1);
    expect(exec.mock.calls.map(([, args]) => args[3])).toEqual(["1s", "8s", "8s", "8s"]);
    expect(result.size).toBe(130);
    expect(pace.forget).toHaveBeenCalledTimes(1);

    const failing = vi.fn<RexExec>(() => { throw timedOut(); });
    const again = slowListing(1500);
    expect(batchStatus(createRexCli(binary, server, failing), targets, again).size).toBe(0);
    expect(failing.mock.calls.map(([, args]) => args[3])).toEqual(["1s", "8s"]);
    expect(again.list).toHaveBeenCalledTimes(1);
    // A retry that fails also follows the listing: the ordinary reader lists the server again after it.
    expect(again.forget).toHaveBeenCalledTimes(1);
  });

  it("lists a slow server once, and ends the reads when a later read runs past the longer deadline as well", () => {
    const targets = Array.from({ length: 130 }, (_, i) => target(i + 1));
    const sent: { rows: typeof targets }[] = [];
    const answer = answering(sent);
    const exec = vi.fn<RexExec>((...args) => { if ([1, 3].includes(exec.mock.calls.length)) throw timedOut(); return answer(...args); });
    const pace = slowListing(1500);
    const result = batchStatus(createRexCli(binary, server, exec), targets, pace);
    expect(exec.mock.calls.map(([, args]) => args[3])).toEqual(["1s", "8s", "8s"]);
    expect(pace.list).toHaveBeenCalledTimes(1);
    expect(pace.forget).toHaveBeenCalledTimes(1);
    expect(result.size).toBe(44);
  });

  it("lists the server only when a read after a quick one runs past its deadline", () => {
    const targets = Array.from({ length: 130 }, (_, i) => target(i + 1));
    const sent: { rows: typeof targets }[] = [];
    const answer = answering(sent);
    const exec = vi.fn<RexExec>((...args) => { if (exec.mock.calls.length === 2) throw timedOut(); return answer(...args); });
    const pace = slowListing(1500);
    const result = batchStatus(createRexCli(binary, server, exec), targets, pace);
    expect(exec.mock.calls.map(([, args]) => args[3])).toEqual(["1s", "1s", "8s", "8s"]);
    expect(pace.list).toHaveBeenCalledTimes(1);
    expect(pace.forget).toHaveBeenCalledTimes(1);
    expect(result.size).toBe(130);
  });

  it.each([2, 15, 64])("reads %i sessions in one process", (count) => {
    const targets = Array.from({ length: count }, (_, i) => target(i + 1));
    const exec = vi.fn<RexExec>(() => JSON.stringify({ version: 1, rows: targets.map((t) => ({ ...t, absent: true })), results: {} }));
    const result = batchStatus(createRexCli(binary, server, exec), targets);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(exec.mock.calls[0]![2]?.input)).rows).toEqual(targets);
    expect(result.size).toBe(count);
  });

  it("skips a singleton or a repeated session or root, however many sessions follow", () => {
    const exec = vi.fn<RexExec>(() => "{}");
    const cli = createRexCli(binary, server, exec);
    const many = Array.from({ length: 70 }, (_, i) => target(i + 10));
    for (const group of [[a], [a, { ...b, sid: a.sid }], [a, { ...b, bid: a.bid }], [...many, { ...b, sid: many[0]!.sid }], [...many, { ...b, bid: many[69]!.bid }]]) {
      expect(batchStatus(cli, group).size).toBe(0);
    }
    expect(exec).not.toHaveBeenCalled();
  });

  // Known issue S4 since v2.3.4: more than 64 recorded workspaces on a server sent every one of them to separate calls.
  it.each([[65, [33, 32]], [130, [44, 43, 43]], [200, [50, 50, 50, 50]]] as const)("reads %i sessions in processes of %j, each session once", (count, sizes) => {
    const targets = Array.from({ length: count }, (_, i) => target(i + 1));
    const sent: { rows: typeof targets }[] = [];
    const result = batchStatus(createRexCli(binary, server, answering(sent)), targets);
    expect(sent.map((request) => request.rows.length)).toEqual(sizes);
    expect(sent.flatMap((request) => request.rows).sort((x, y) => x.sid.localeCompare(y.sid))).toEqual(targets);
    expect([...result.keys()].sort()).toEqual(targets.map((t) => t.sid));
  });

  it("keeps what it read and starts no further process after one that failed", () => {
    const targets = Array.from({ length: 130 }, (_, i) => target(i + 1));
    const sent: { rows: typeof targets }[] = [];
    const answer = answering(sent);
    const exec = vi.fn<RexExec>((...args) => { if (sent.length === 1) { sent.push({ rows: [] }); throw new Error("timed out"); } return answer(...args); });
    const result = batchStatus(createRexCli(binary, server, exec), targets);
    expect(exec).toHaveBeenCalledTimes(2);
    expect([...result.keys()].sort()).toEqual(sent[0]!.rows.map((t) => t.sid).sort());
    expect(result.size).toBe(44);
  });

  it("never sends a batch to a remote endpoint", () => {
    const exec = vi.fn<RexExec>(() => "{}");
    for (const endpoint of ["tcp://host:1234", "https://host"]) {
      expect(batchStatus(createRexCli(binary, endpoint, exec), rows).size).toBe(0);
    }
    expect(exec).not.toHaveBeenCalled();
  });

  it("limits the encoded JSON to 65,536 UTF-8 bytes including quotes", () => {
    const exact = "é".repeat(32767);
    expect(serializeBatch(exact)).toBe(JSON.stringify(exact));
    expect(serializeBatch(exact + "x")).toBeUndefined();
  });
});

describe("Rex status batch observations", () => {
  it("matches by ID across reordered answers and ranks the programs on a root in a later layer", () => {
    const result = observe(absent, live);
    expect(result.get(b.sid)).toEqual({ view: null });
    expect(result.get(a.sid)).toMatchObject({
      view: { sessionId: a.sid, revision: 7, windows: [{ windowId, blockIds: [secondary, a.bid], hostIds: ["", "host-a"] }] },
      program: blocked,
    });
    expect(result.get(a.sid)?.programFailed).not.toBe(true);
  });

  it("distinguishes a live empty session from a missing or contradictory answer", () => {
    for (const windows of [null, []]) {
      const result = observe({ ...a, view: { ...view, windows } });
      expect(result.get(a.sid)?.view?.windows).toEqual([]);
      expect(result.get(a.sid)?.programFailed).not.toBe(true);
      expect(result.has(b.sid)).toBe(false);
    }
    expect(observe({ ...live, absent: true }).has(a.sid)).toBe(false);
  });

  it("never attributes a program to a root missing from the view", () => {
    const windows = [{ window_id: windowId, layers: [{ blocks: [{ block_id: secondary }] }] }];
    const observed = observe({ ...live, view: { ...view, windows } }).get(a.sid);
    expect(observed?.view?.windows[0]?.blockIds).toEqual([secondary]);
    expect(observed?.program).toBeUndefined();
    expect(observed?.programFailed).not.toBe(true);
  });

  it("rejects the entire reply for an unknown session, wrong root, duplicate key or unkeyed row", () => {
    for (const bad of [{ ...target(3), absent: true }, { ...absent, bid: a.bid }, live, null]) {
      expect(observe(live, bad).size).toBe(0);
    }
    expect(observe(a, live, absent).size).toBe(0);
  });

  it("discards only the affected row for a missing, mismatched or malformed view", () => {
    for (const badView of [undefined, { ...view, session_id: b.sid }, { ...view, windows: {} },
      { ...view, windows: [{ window_id: windowId, layers: [{ blocks: {} }] }] }]) {
      expect(observe({ ...live, view: badView }, absent)).toEqual(new Map([[b.sid, { view: null }]]));
    }
  });

  it("keeps a valid view and requests a program retry only when the root report is uncertain", () => {
    for (const report of [{}, { programFailed: true }, { program: { records: {} } }, { program: { records: [null] } },
      { emptyProgram: true, program: live.program }]) {
      const observed = observe({ ...a, view, ...report }).get(a.sid);
      expect(observed).toMatchObject({ view: { sessionId: a.sid }, programFailed: true });
      expect(observed?.program).toBeUndefined();
    }
    const empty = observe({ ...a, view, program: { records: [] } }).get(a.sid);
    expect(empty?.view?.sessionId).toBe(a.sid);
    expect(empty?.program).toBeUndefined();
    expect(empty?.programFailed).not.toBe(true);
  });

  it("discards invalid JSON and incompatible envelopes", () => {
    for (const reply of ["{", "null", JSON.stringify({ version: 2, rows: [live] }), '{"version":1,"rows":{}}']) {
      expect(batchStatus(createRexCli(binary, server, () => reply), rows).size).toBe(0);
    }
  });

  it("ignores even usable stdout on process failure and tries afresh on the next read", () => {
    const stdout = JSON.stringify({ version: 1, rows: [live, absent], results: [] });
    for (const fault of [{ code: "ENOENT" }, { status: 2 }, { status: 4 }, { code: "ETIMEDOUT" }, { code: "ENOBUFS" }]) {
      const exec = vi.fn<RexExec>(() => stdout).mockImplementationOnce(() => {
        throw Object.assign(new Error("rex failed"), { stdout, ...fault });
      });
      const cli = createRexCli(binary, server, exec);
      expect(batchStatus(cli, rows).size).toBe(0);
      expect(exec).toHaveBeenCalledTimes(1);
      expect(batchStatus(cli, rows).get(a.sid)?.program).toEqual(blocked);
      expect(exec).toHaveBeenCalledTimes(2);
    }
  });
});

describe("earlier root lookups", () => {
  const c = target(3);
  const old = target(4).bid;
  const other = target(5).bid;
  const current = [a, b, c].map(({ sid, bid }) => ({
    sid, bid, emptyProgram: true,
    view: { session_id: sid, revision: 1, windows: [{ window_id: windowId, layers: [{ blocks: [{ block_id: bid }] }] }] },
  }));
  const confirmed = (query: string) => ({ query, status: "not_found", reason: 'no open block has ID "' + query + '"' });
  const control = ({ sid, bid }: typeof a) => ({ query: bid, status: "resolved", target: { kind: "session", session_id: sid } });
  const results = [confirmed(old), confirmed(other), control(a), control(b)];
  const requested = [{ ...a, history: [old] }, { ...b, history: [other] }, c];
  function read(answers: unknown, replies: unknown[] = current, targets = requested) {
    const raw = JSON.stringify({ version: 1, rows: replies, results: answers });
    return batchStatus(createRexCli(binary, server, () => raw), targets);
  }

  it("uses two live controls in order and excludes only a project with an unconfirmed root", () => {
    expect(read(results).size).toBe(3);
    for (const answer of [{ ...confirmed(old), status: "ambiguous" }, { ...control(c), query: old },
      { ...confirmed(old), reason: "invalid selector" }, { ...confirmed(old), target: control(a).target }]) {
      expect([...read([answer, ...results.slice(1)]).keys()]).toEqual([b.sid, c.sid]);
    }
    // Both earlier manifests here belong to the same project.
    const mixed = [{ ...a, history: [old, other] }, b, c];
    expect(read([confirmed(old), { ...control(c), query: other }, control(a), control(b)], current, mixed).has(a.sid)).toBe(false);
  });

  it("does not accept every block as missing or a result confined to one session", () => {
    for (const controls of [[confirmed(a.bid), confirmed(b.bid)], [control(a), confirmed(b.bid)],
      [control(a), control({ ...b, sid: a.sid })], [control(a), { ...control(b), target: { kind: "block", session_id: b.sid } }]]) {
      expect([...read([confirmed(old), confirmed(other), ...controls]).keys()]).toEqual([c.sid]);
    }
    expect(read(results, [current[0]!, absent, { ...c, absent: true }]).has(a.sid)).toBe(false);
    expect(read(results).size).toBe(3);
  });

  it("discards the batch on attribution errors, including query mismatches at the same position", () => {
    for (const bad of [[], {}, [null, ...results.slice(1)], [...results].reverse(), results.slice(1),
      [confirmed(old), confirmed(other), confirmed(a.bid), control(c)],
      [...results, confirmed(other)], [confirmed(other), ...results.slice(1)], [confirmed(target(9).bid), ...results.slice(1)]]) {
      expect(read(bad).size).toBe(0);
    }
  });

  it("requires an explicit empty result when the lookup is absent or unavailable", () => {
    for (const answers of [undefined, results, { unknown: true }]) {
      const raw = { version: 1, rows: current, results: answers };
      expect(batchStatus(createRexCli(binary, server, () => JSON.stringify(raw)), [a, b, c]).size).toBe(0);
      const unavailable = { ...raw, unavailable: true };
      expect(batchStatus(createRexCli(binary, server, () => JSON.stringify(unavailable)), requested).size).toBe(0);
    }
    const empty = { version: 1, rows: current, results: {}, unavailable: true };
    expect([...batchStatus(createRexCli(binary, server, () => JSON.stringify(empty)), requested).keys()]).toEqual([c.sid]);
  });

  it("never uses a missing answer for a block present in a verified view", () => {
    const contradicted = [{ ...a, history: [c.bid] }, b, c];
    expect(read([confirmed(c.bid), control(a), control(b)], current, contradicted).has(a.sid)).toBe(false);
  });

  // Known issue S4 since v2.3.4: more than 128 earlier roots on a server sent every workspace to separate calls.
  it("spreads more than 128 earlier roots over several processes of at most 128 each", () => {
    const ids = (from: number, count: number) => Array.from({ length: count }, (_, i) => target(from + i).bid);
    const d = target(6);
    const targets = [{ ...a, history: ids(1000, 100) }, { ...b, history: ids(2000, 100) }, c, d];
    const sent: { rows: { sid: string; bid: string }[]; queries?: string[] }[] = [];
    const result = batchStatus(createRexCli(binary, server, answering(sent)), targets);
    expect(sent.map((request) => [request.rows.map((row) => row.sid), request.queries])).toEqual([
      [[a.sid, c.sid], ids(1000, 100)],
      [[b.sid, d.sid], ids(2000, 100)],
    ]);
    expect([...result.keys()].sort()).toEqual([a.sid, b.sid, c.sid, d.sid]);
  });

  it("leaves a project with more earlier roots than one process holds to the ordinary read, and reads the others", () => {
    const ids = Array.from({ length: 129 }, (_, i) => target(i + 1000).bid);
    const sent: { rows: { sid: string; bid: string }[]; queries?: string[] }[] = [];
    const result = batchStatus(createRexCli(binary, server, answering(sent)), [{ ...a, history: ids }, { ...b, history: [old] }, c]);
    expect(sent).toEqual([{ rows: [b, c], queries: [old] }]);
    expect([...result.keys()]).toEqual([b.sid, c.sid]);
  });

  // Review finding A3: a project left to the ordinary read took the projects dealt beside it along.
  it("keeps the other projects in one process when a project's earlier roots fit in none with them", () => {
    const ids = (from: number, count: number) => Array.from({ length: count }, (_, i) => target(from + i).bid);
    const d = target(6);
    const sent: { rows: { sid: string; bid: string }[]; queries?: string[] }[] = [];
    // Two projects over the bound each: the two without earlier launches still share a read.
    const over = batchStatus(createRexCli(binary, server, answering(sent)), [{ ...a, history: ids(1000, 200) }, { ...b, history: ids(2000, 200) }, c, d]);
    expect(sent).toEqual([{ rows: [c, d] }]);
    expect([...over.keys()]).toEqual([c.sid, d.sid]);
    // 128, 126, 1 and 1 earlier roots: the first project fits with no other, and the other three fill one read.
    sent.length = 0;
    const one = ids(3000, 1), other1 = ids(4000, 1);
    const full = batchStatus(createRexCli(binary, server, answering(sent)), [{ ...a, history: ids(1000, 128) }, { ...b, history: ids(2000, 126) }, { ...c, history: one }, { ...d, history: other1 }]);
    expect(sent.map((request) => [request.rows.map((row) => row.sid), request.queries])).toEqual([[[b.sid, d.sid, c.sid], [...ids(2000, 126), ...other1, ...one]]]);
    expect([...full.keys()].sort()).toEqual([b.sid, c.sid, d.sid]);
  });

  it("keeps every read within its bounds on 100 random servers, and sends no session twice", () => {
    // A fixed linear congruential sequence: the same servers on every run.
    let seed = 20261220;
    const random = (below: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return Math.floor((seed / 4294967296) * below); };
    for (let run = 0; run < 100; run++) {
      const sizes = [0, 0, 0, 1, 3, 40, 70, 128, 129, 200];
      const targets = Array.from({ length: 1 + random(150) }, (_, i) => {
        const size = sizes[random(sizes.length)]!;
        return { ...target(i + 1), ...(size ? { history: Array.from({ length: size }, (_, j) => target(100_000 + i * 1000 + j).bid) } : {}) };
      });
      const sent: { rows: { sid: string; bid: string }[]; queries?: string[] }[] = [];
      const result = batchStatus(createRexCli(binary, server, answering(sent)), targets);
      const sids = sent.flatMap((request) => request.rows.map((row) => row.sid));
      expect(new Set(sids).size).toBe(sids.length);
      expect([...result.keys()].sort()).toEqual([...sids].sort());
      for (const request of sent) {
        expect(request.rows.length).toBeGreaterThanOrEqual(2);
        expect(request.rows.length).toBeLessThanOrEqual(64);
        expect(request.queries?.length ?? 0).toBeLessThanOrEqual(128);
        const history = new Set(request.rows.flatMap((row) => targets.find((t) => t.sid === row.sid)?.history ?? []));
        expect(new Set(request.queries ?? [])).toEqual(history);
      }
      // A project without earlier launches is left out only when no other project fits a read.
      const fitting = targets.filter((t) => (t.history?.length ?? 0) <= 128);
      if (fitting.length >= 2) expect(targets.filter((t) => !t.history && !sids.includes(t.sid))).toEqual([]);
    }
  });

  it("sends at most 128 distinct canonical block queries, with no association data or duplicates on the wire", () => {
    const exec = vi.fn<RexExec>(() => "{}");
    const cli = createRexCli(binary, server, exec);
    const ids = Array.from({ length: 128 }, (_, i) => target(i + 10).bid);
    batchStatus(cli, [{ ...a, history: ids }, { ...b, history: [ids[0]!] }]);
    expect(JSON.parse(String(exec.mock.calls[0]![2]?.input))).toEqual({ rows, queries: ids });
    for (const bad of [[...ids, other], ["block:" + "0".repeat(36)], ["bogus"]]) {
      batchStatus(cli, [{ ...a, history: bad }, b]);
    }
    expect(exec).toHaveBeenCalledTimes(1);
  });
});
