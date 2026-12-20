import { describe, it, expect, vi } from "vitest";
import { chooseAppClient, pickAppClient, showInApp, parseAppClients, listAppClients, waitForAppClient, pollUntil, discoverRexApp, openRexApp } from "./app.js";
import type { AppClient } from "./app.js";
import type { RexCli } from "./cli.js";
import { classifyRexFailure } from "./errors.js";
import type { RexResult } from "./types.js";

function client(id: string, connectedAt: string, extra: Partial<AppClient> = {}): AppClient {
  return { clientId: id, connectedAt, connectionState: "connected", label: id, sessionIds: [], ...extra };
}

function fakeCli(answer: (argv: readonly string[], input?: string) => RexResult): RexCli & { calls: Array<{ op: string; argv: readonly string[]; input?: string }> } {
  const calls: Array<{ op: string; argv: readonly string[]; input?: string }> = [];
  return {
    binary: "/mock/rex",
    server: "unix:///mock/server.sock",
    calls,
    call(op, argv, opts) {
      calls.push({ op, argv, ...(opts?.input !== undefined ? { input: opts.input } : {}) });
      return answer(argv, opts?.input);
    },
  };
}

const RAW_CLIENTS = {
  clients: [
    { client_id: "client:b", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Studio" }, session_ids: ["session:1"] },
    { client_id: "client:a", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app" } },
    { client_id: "client:lost", connected_at: "2026-10-29T09:00:00Z", connection_state: "lost", info: { kind: "app" } },
    { client_id: "client:cli", connected_at: "2026-10-29T09:00:00Z", connection_state: "connected", info: { kind: "cli" } },
    { client_id: "client:nokind", connected_at: "2026-10-29T09:00:00Z" },
  ],
};

describe("parseAppClients", () => {
  it("keeps app clients that are not lost; a missing connection_state counts as connected", () => {
    const parsed = parseAppClients({ clients: [...RAW_CLIENTS.clients, { client_id: "client:c", connected_at: "2026-10-29T07:00:00Z", info: { kind: "app" } }] });
    expect(parsed.map((c) => c.clientId)).toEqual(["client:b", "client:a", "client:c"]);
    expect(parsed[0]).toEqual({ clientId: "client:b", connectedAt: "2026-10-29T08:00:00Z", connectionState: "connected", label: "Studio", sessionIds: ["session:1"] });
    expect(parsed[1]!.label).toBeUndefined();
  });

  it("keeps lost clients, marked as lost, when asked (doctor)", () => {
    const parsed = parseAppClients(RAW_CLIENTS, { includeLost: true });
    expect(parsed.map((c) => [c.clientId, c.connectionState])).toEqual([["client:b", "connected"], ["client:a", "connected"], ["client:lost", "lost"]]);
  });

  it("neutralizes server text: control characters in label and state are escaped, an unusable client id is dropped (Strix CWE-150)", () => {
    const parsed = parseAppClients({ clients: [
      { client_id: "client:ok", connected_at: "2026-10-29T08:00:00Z", connection_state: "conn\u001b[2Kected", info: { kind: "app", label: "Stu\u001b]52;c;aGk=\u0007dio" } },
      { client_id: "client:\u001b[31mred", connected_at: "2026-10-29T08:00:00Z", info: { kind: "app" } },
      { client_id: "--autostart", connected_at: "2026-10-29T08:00:00Z", info: { kind: "app" } },
      { client_id: "client:\u202eevil", connected_at: "2026-10-29T08:00:00Z", info: { kind: "app" } },
    ] }, { includeLost: true });
    expect(parsed.map((c) => c.clientId)).toEqual(["client:ok"]);
    expect(parsed[0]!.label).toBe("Stu\\u001b]52;c;aGk=\\u0007dio");
    expect(parsed[0]!.connectionState).toBe("conn\\u001b[2Kected");
  });

  it("returns nothing for shapes that are not a client list", () => {
    expect(parseAppClients(null)).toEqual([]);
    expect(parseAppClients({ clients: null })).toEqual([]);
    expect(parseAppClients({ clients: [{ info: { kind: "app" } }] })).toEqual([]);
  });
});

describe("chooseAppClient (plan P7)", () => {
  it("picks the newest connected_at", () => {
    const choice = chooseAppClient([client("client:old", "2026-10-29T07:00:00Z"), client("client:new", "2026-10-29T08:00:00Z")]);
    expect(choice?.chosen.clientId).toBe("client:new");
    expect(choice?.others.map((c) => c.clientId)).toEqual(["client:old"]);
  });

  it("breaks equal timestamps by the lexicographically smallest client id", () => {
    const choice = chooseAppClient([client("client:b", "2026-10-29T08:00:00Z"), client("client:a", "2026-10-29T08:00:00Z")]);
    expect(choice?.chosen.clientId).toBe("client:a");
  });

  it("returns undefined for an empty set and no others for a single client", () => {
    expect(chooseAppClient([])).toBeUndefined();
    expect(chooseAppClient([client("client:a", "2026-10-29T08:00:00Z")])?.others).toEqual([]);
  });

  it("prefers the apps attached to the caller's session, and falls back to every app when none is attached", () => {
    const attachedOld = client("client:attached", "2026-10-29T07:00:00Z", { sessionIds: ["session:caller"] });
    const newer = client("client:newer", "2026-10-29T09:00:00Z");
    expect(chooseAppClient([newer, attachedOld], "session:caller")?.chosen.clientId).toBe("client:attached");
    expect(chooseAppClient([newer, attachedOld], "session:caller")?.others).toEqual([]);
    // Charter F1 (v2.3.6): the apps that are not attached stay available, behind every attached app, newest first.
    const older = client("client:older", "2026-10-29T06:00:00Z");
    expect(chooseAppClient([older, newer, attachedOld], "session:caller")).toEqual({ chosen: attachedOld, others: [], rest: [newer, older] });
    // Without attached apps every app is a candidate already: there is no second set.
    expect(chooseAppClient([newer, attachedOld], "session:other")).toEqual({ chosen: newer, others: [attachedOld] });
    expect(chooseAppClient([newer, attachedOld], "session:other")?.chosen.clientId).toBe("client:newer");
    expect(chooseAppClient([newer, attachedOld])?.chosen.clientId).toBe("client:newer");
  });
});

describe("showInApp (known issue S3: Remote Control off in the newest app)", () => {
  const REFUSED = "Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.";
  const [newest, middle, oldest] = [client("client:c", "2026-10-29T09:00:00Z"), client("client:b", "2026-10-29T08:00:00Z"), client("client:a", "2026-10-29T07:00:00Z")];
  const choice = { chosen: newest!, others: [middle!, oldest!] };
  const refusal = (reason: string, kind: "failed" | "timeout" | "signal" = "failed"): RexResult => ({ ok: false, op: "do-select", kind, outcome: "unknown", reason, raw: { code: 1, signal: null, timedOut: kind === "timeout", enoent: false, stdout: "", stderr: "" } });
  const run = (answers: Record<string, RexResult>) => {
    const cli = fakeCli((argv) => answers[argv[1]!] ?? { ok: true, op: "do-select", stdout: "" });
    return { result: showInApp(cli, choice, "session:1", "window:1"), asked: cli.calls.map((c) => c.argv[1]) };
  };

  it("uses the chosen app alone when it accepts", () => {
    expect(run({})).toEqual({ result: { ok: true, choice }, asked: ["client:c"] });
  });

  it("tries the next newest app when one refuses, and reports the app used and the first refusal", () => {
    expect(run({ "client:c": refusal(REFUSED) })).toEqual({
      result: { ok: true, choice: { chosen: middle, others: [newest, oldest] }, refused: REFUSED },
      asked: ["client:c", "client:b"],
    });
  });

  it("returns the first refusal when every app refuses", () => {
    const first = refusal(REFUSED);
    const { result, asked } = run({ "client:c": first, "client:b": refusal("b"), "client:a": refusal("a") });
    expect(result).toBe(first);
    expect(asked).toEqual(["client:c", "client:b", "client:a"]);
  });

  it("stops when the call was killed by a signal, as Ctrl+C does", () => {
    const first = refusal("rex was killed by SIGINT", "signal");
    expect(run({ "client:c": first })).toEqual({ result: first, asked: ["client:c"] });
  });

  it("stops when rex ended itself on Ctrl+C: status 130, as the real CLI exits on SIGINT (known issue S4 of v2.3.6)", () => {
    const interrupted = classifyRexFailure("do-select", { code: 130, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "Error: interrupted\n" });
    expect(run({ "client:c": interrupted })).toEqual({ result: interrupted, asked: ["client:c"] });
    // An ordinary failure with another status still moves on.
    const failed = classifyRexFailure("do-select", { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "Error: not accepting actions\n" });
    expect(run({ "client:c": failed }).asked).toEqual(["client:c", "client:b"]);
  });

  it("stops at a timeout: that app may still show the session", () => {
    const first = refusal("rex did not answer in time", "timeout");
    expect(run({ "client:c": first })).toEqual({ result: first, asked: ["client:c"] });
  });

  describe("inside Rex (charter F1 of v2.3.6): the apps attached to the caller's session, then the other connected apps", () => {
    const attached = client("client:mine", "2026-10-29T06:00:00Z", { sessionIds: ["session:caller"] });
    const attachedToo = client("client:mine2", "2026-10-29T05:00:00Z", { sessionIds: ["session:caller"] });
    const show = (inside: { chosen: AppClient; others: AppClient[]; rest: AppClient[] }, answers: Record<string, RexResult>) => {
      const cli = fakeCli((argv) => answers[argv[1]!] ?? { ok: true, op: "do-select", stdout: "" });
      return { result: showInApp(cli, inside, "session:1", "window:1"), asked: cli.calls.map((c) => c.argv[1]) };
    };

    it("asks no other app while an attached app accepts, and keeps the choice as it was", () => {
      const inside = { chosen: attached, others: [], rest: [newest!, middle!] };
      expect(show(inside, {})).toEqual({ result: { ok: true, choice: inside }, asked: ["client:mine"] });
    });

    it("goes on to the other connected apps, newest first, when the only attached app refuses, and names it with the reason", () => {
      expect(show({ chosen: attached, others: [], rest: [newest!, middle!] }, { "client:mine": refusal(REFUSED) })).toEqual({
        result: { ok: true, choice: { chosen: newest, others: [attached, middle] }, refused: REFUSED },
        asked: ["client:mine", "client:c"],
      });
    });

    it("tries every attached app before the first app that is not attached", () => {
      const { result, asked } = show({ chosen: attached, others: [attachedToo], rest: [newest!] }, { "client:mine": refusal(REFUSED), "client:mine2": refusal("second") });
      expect(asked).toEqual(["client:mine", "client:mine2", "client:c"]);
      expect(result).toEqual({ ok: true, choice: { chosen: newest, others: [attached, attachedToo] }, refused: REFUSED });
    });

    it("keeps the other connected apps out of the note when an attached app takes the session", () => {
      const { result } = show({ chosen: attached, others: [attachedToo], rest: [newest!] }, { "client:mine": refusal(REFUSED) });
      expect(result).toEqual({ ok: true, choice: { chosen: attachedToo, others: [attached], rest: [newest] }, refused: REFUSED });
    });

    it("returns the first refusal when every connected app refuses, and stops at a timeout before the other apps", () => {
      const first = refusal(REFUSED);
      expect(show({ chosen: attached, others: [], rest: [newest!] }, { "client:mine": first, "client:c": refusal("c") })).toEqual({ result: first, asked: ["client:mine", "client:c"] });
      const slow = refusal("rex did not answer in time", "timeout");
      expect(show({ chosen: attached, others: [], rest: [newest!] }, { "client:mine": slow })).toEqual({ result: slow, asked: ["client:mine"] });
    });
  });
});

describe("listAppClients", () => {
  it("calls client.list once with kinds app and drops lost clients", () => {
    const cli = fakeCli(() => ({ ok: true, op: "client-ls", stdout: "", json: RAW_CLIENTS }));
    const result = listAppClients(cli);
    expect(cli.calls).toEqual([{ op: "client-ls", argv: ["api", "call", "client.list", "-"], input: JSON.stringify({ kinds: ["app"] }) }]);
    expect(result).toEqual({ ok: true, clients: [expect.objectContaining({ clientId: "client:b" }), expect.objectContaining({ clientId: "client:a" })] });
  });

  it("returns the failure as is", () => {
    const failure: RexResult = { ok: false, op: "client-ls", kind: "unreachable", outcome: "none", reason: "exit 4", raw: { code: 4, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
    expect(listAppClients(fakeCli(() => failure))).toBe(failure);
  });
});

describe("pickAppClient with a block selector", () => {
  const block = "block:0000aaaa-0000-0000-0000-000000000010";
  const session = "session:0000aaaa-0000-0000-0000-000000000001";
  const attached = { ...RAW_CLIENTS.clients[0]!, session_ids: [session] };

  it("selects the app attached to the caller when another connected app ranks first", () => {
    const cli = fakeCli((argv) => argv[0] === "block"
      ? { ok: true, op: "block-inspect", stdout: "", json: { session_id: session, block: { block_id: block } } }
      : { ok: true, op: "client-ls", stdout: "", json: { clients: [attached, RAW_CLIENTS.clients[1]] } });
    expect(pickAppClient(cli, block)).toMatchObject({ kind: "chosen", choice: { chosen: { clientId: attached.client_id } } });
    expect(cli.calls.map((c) => c.op)).toEqual(["client-ls", "block-inspect"]);
  });

  it("skips the block lookup with one connected client", () => {
    const cli = fakeCli(() => ({ ok: true, op: "client-ls", stdout: "", json: { clients: [attached] } }));
    expect(pickAppClient(cli, block)).toMatchObject({ kind: "chosen", choice: { chosen: { clientId: attached.client_id } } });
    expect(cli.calls.map((c) => c.op)).toEqual(["client-ls"]);
  });
});

describe("waitForAppClient", () => {
  it("polls until a client appears, honoring the interval and the deadline with an injected clock", async () => {
    let answers = 0;
    const cli = fakeCli(() => {
      answers += 1;
      return { ok: true, op: "client-ls", stdout: "", json: answers < 3 ? { clients: [] } : RAW_CLIENTS };
    });
    let now = 0;
    const sleeps: number[] = [];
    const clock = { now: () => now, sleep: async (ms: number) => { sleeps.push(ms); now += ms; } };
    const found = await waitForAppClient(cli, undefined, { timeoutMs: 8000, intervalMs: 250, clock });
    expect(found).toMatchObject({ kind: "chosen", choice: { chosen: { clientId: "client:a" } } });
    expect(sleeps).toEqual([250, 250]);
  });

  it("pollUntil returns undefined at the deadline without a read past it", async () => {
    let now = 0;
    const reads: number[] = [];
    const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
    expect(await pollUntil(() => { reads.push(now); return undefined; }, { timeoutMs: 500, intervalMs: 250, clock })).toBeUndefined();
    expect(reads).toEqual([0, 250, 500]);
  });

  it("returns the last listing failure at the deadline", async () => {
    const cli = fakeCli(() => ({ ok: false, op: "client-ls", kind: "failed", outcome: "none", reason: "boom", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } }));
    let now = 0;
    const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
    expect(await waitForAppClient(cli, "session:1", { timeoutMs: 1000, intervalMs: 250, clock })).toEqual({ kind: "failed", reason: "boom" });
    expect(cli.calls.length).toBe(5);
  });
});

describe("discoverRexApp / openRexApp", () => {
  it("returns the first existing bundle in search order", () => {
    const exists = (p: string) => p === "/Users/me/Applications/Rex.app";
    expect(discoverRexApp(exists, "/Users/me")).toBe("/Users/me/Applications/Rex.app");
    expect(discoverRexApp(() => false, "/Users/me")).toBeNull();
    expect(discoverRexApp(() => true, "/Users/me")).toBe("/Applications/Rex Beta.app");
  });

  it("opens the bundle through /usr/bin/open -a and reports failure instead of throwing", () => {
    const exec = vi.fn();
    expect(openRexApp("/Applications/Rex Beta.app", exec)).toBe(true);
    expect(exec).toHaveBeenCalledWith("/usr/bin/open", ["-a", "/Applications/Rex Beta.app"], expect.objectContaining({ stdio: "ignore" }));
    exec.mockImplementation(() => { throw new Error("nope"); });
    expect(openRexApp("/Applications/Rex Beta.app", exec)).toBe(false);
  });
});
