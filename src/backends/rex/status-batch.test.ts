import { describe, expect, it, vi } from "vitest";
import { createRexCli, type RexExec } from "./cli.js";
import { batchStatus, serializeBatch } from "./status-batch.js";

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

function observe(...answers: unknown[]) {
  return batchStatus(createRexCli(binary, server, () => JSON.stringify({ version: 1, rows: answers })), rows);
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
    expect(options).toMatchObject({ timeout: 3000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL" });
    expect(options).not.toHaveProperty("shell");
    expect(JSON.parse(String(options?.input))).toEqual({ rows });
  });

  it.each([2, 15, 64])("reads %i sessions in one process", (count) => {
    const targets = Array.from({ length: count }, (_, i) => target(i + 1));
    const exec = vi.fn<RexExec>(() => JSON.stringify({ version: 1, rows: targets.map((t) => ({ ...t, absent: true })) }));
    const result = batchStatus(createRexCli(binary, server, exec), targets);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(exec.mock.calls[0]![2]?.input)).rows).toEqual(targets);
    expect(result.size).toBe(count);
  });

  it("skips a singleton, oversized group or repeated session or root", () => {
    const exec = vi.fn<RexExec>(() => "{}");
    const cli = createRexCli(binary, server, exec);
    for (const group of [[a], Array.from({ length: 65 }, (_, i) => target(i + 1)), [a, { ...b, sid: a.sid }], [a, { ...b, bid: a.bid }]]) {
      expect(batchStatus(cli, group).size).toBe(0);
    }
    expect(exec).not.toHaveBeenCalled();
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
    const stdout = JSON.stringify({ version: 1, rows: [live, absent] });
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
