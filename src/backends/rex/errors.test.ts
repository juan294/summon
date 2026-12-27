import { describe, it, expect } from "vitest";
import { classifyRexFailure } from "./errors.js";
import { isMutatingOp } from "./types.js";
import type { RexOp, RexRawResult } from "./types.js";

function raw(partial: Partial<RexRawResult>): RexRawResult {
  return { code: null, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "", ...partial };
}

const MUTATING: RexOp[] = ["session-create", "focus", "do-select", "kill", "window-rename", "block-label", "block-float", "layer-state"];
const READ_ONLY: RexOp[] = ["whoami", "ls", "status-batch", "client-ls", "session-view", "session-inspect", "block-ls", "block-inspect", "block-call", "api-describe"];

describe("isMutatingOp", () => {
  it("separates the ops that change server state from the read-only ones", () => {
    for (const op of MUTATING) expect(isMutatingOp(op), op).toBe(true);
    for (const op of READ_ONLY) expect(isMutatingOp(op), op).toBe(false);
  });
});

describe("classifyRexFailure", () => {
  it("ENOENT is missing-binary with outcome none for every op", () => {
    for (const op of [...MUTATING, ...READ_ONLY]) {
      const failure = classifyRexFailure(op, raw({ enoent: true }));
      expect(failure.kind, op).toBe("missing-binary");
      expect(failure.outcome, op).toBe("none");
      expect(failure.ok).toBe(false);
      expect(failure.op).toBe(op);
    }
  });

  it("a process timeout is timeout: unknown after a mutation, none after a read", () => {
    expect(classifyRexFailure("session-create", raw({ timedOut: true, signal: "SIGKILL" }))).toMatchObject({ kind: "timeout", outcome: "unknown" });
    expect(classifyRexFailure("ls", raw({ timedOut: true, signal: "SIGKILL" }))).toMatchObject({ kind: "timeout", outcome: "none" });
  });

  it("a signal without timeout is signal with the same outcome rule", () => {
    expect(classifyRexFailure("kill", raw({ signal: "SIGTERM" }))).toMatchObject({ kind: "signal", outcome: "unknown" });
    expect(classifyRexFailure("whoami", raw({ signal: "SIGTERM" }))).toMatchObject({ kind: "signal", outcome: "none" });
  });

  it("rex's own exit after SIGINT or SIGTERM (status 130 and `Error: interrupted`, measured on rex 1.0.1) is a signal", () => {
    expect(classifyRexFailure("do-select", raw({ code: 130, stderr: "Error: interrupted\n" }))).toMatchObject({ kind: "signal", outcome: "unknown", reason: "Error: interrupted" });
    expect(classifyRexFailure("ls", raw({ code: 130 }))).toMatchObject({ kind: "signal", outcome: "none", reason: "rex exited with status 130" });
    // Another status above 128 is no known interruption.
    expect(classifyRexFailure("do-select", raw({ code: 131 }))).toMatchObject({ kind: "unknown", outcome: "unknown" });
  });

  it("exit 4 is unreachable; a missing socket leaves even a mutation with outcome none", () => {
    const failure = classifyRexFailure("session-create", raw({ code: 4, stderr: "Error: dial unix /tmp/server.sock: connect: no such file or directory\n" }));
    expect(failure).toMatchObject({ kind: "unreachable", outcome: "none" });
    expect(failure.hint).toContain("Open the Rex app");
    expect(classifyRexFailure("ls", raw({ code: 4, stderr: "Error: server unreachable\n" }))).toMatchObject({ kind: "unreachable", outcome: "none" });
  });

  it("BE-L4: a mutation is outcome none only for a pre-send failure; a dropped or reset connection is unknown; reads stay none", () => {
    const preSend = [
      "Error: dial unix /tmp/server.sock: connect: no such file or directory\n",
      "Error: dial unix /tmp/server.sock: connect: connection refused\n",
      "Error: connect to unix:///x/server.sock: refused\n",
    ];
    const afterSend = ["Error: server disconnected\n", "Error: read unix ->/tmp/server.sock: connection reset by peer\n", "Error: server unreachable\n", ""];
    for (const code of [1, 4]) {
      for (const stderr of preSend) expect(classifyRexFailure("session-create", raw({ code, stderr })), `${code} ${stderr}`).toMatchObject({ kind: "unreachable", outcome: "none" });
      for (const stderr of afterSend) {
        if (code === 1 && stderr === "") continue; // exit 1 without text is "failed", covered below
        expect(classifyRexFailure("session-create", raw({ code, stderr })), `${code} ${stderr}`).toMatchObject({ kind: "unreachable", outcome: "unknown" });
        expect(classifyRexFailure("kill", raw({ code, stderr })).outcome, `${code} ${stderr}`).toBe("unknown");
        expect(classifyRexFailure("ls", raw({ code, stderr })), `${code} ${stderr}`).toMatchObject({ kind: "unreachable", outcome: "none" });
        expect(classifyRexFailure("session-view", raw({ code, stderr })).outcome, `${code} ${stderr}`).toBe("none");
      }
    }
  });

  // Measured on rex 1.0.1 with a private server behind a proxy that cut the connection before and after the request.
  it("a create that failed while rex was still connecting was never sent; one whose connection ended later is unknown", () => {
    const connecting = "Error: connecting to Rex server unix:///tmp/server.sock";
    for (const text of [
      `${connecting} timed out after 10s; increase --timeout: context deadline exceeded`,
      `${connecting}: connecting to API control: failed to WebSocket dial: failed to send handshake request: Get "http://rex/api/control": EOF`,
      `${connecting}: reading API control welcome: reading control message: failed to get reader: failed to read frame header: EOF`,
      "Error: no Rex server is running at /tmp/server.sock, and autostart is disabled",
    ]) expect(classifyRexFailure("session-create", raw({ code: 4, stderr: `${text}\n` })), text).toMatchObject({ kind: "unreachable", outcome: "none" });
    for (const text of [
      "Error: session.create request timed out after 3s; increase --timeout: context deadline exceeded",
      "Error: reading API control: reading control message: failed to get reader: failed to read frame header: EOF",
    ]) expect(classifyRexFailure("session-create", raw({ code: 1, stderr: `${text}\n` })), text).toMatchObject({ outcome: "unknown" });
  });

  it("exit 2 is invalid with outcome none", () => {
    expect(classifyRexFailure("do-select", raw({ code: 2, stderr: "Error: unknown flag: --bogus\n\nUsage:\n  rex do\n" }))).toMatchObject({ kind: "invalid", outcome: "none" });
    expect(classifyRexFailure("whoami", raw({ code: 2, stderr: "Error: unknown flag: --bogus\n" }))).toMatchObject({ kind: "invalid", outcome: "none" });
  });

  it("exit 3 is not-found, or ambiguous when stderr says so; Rex changes nothing on 3", () => {
    expect(classifyRexFailure("focus", raw({ code: 3, stderr: 'Error: session target "session:abc" not found\n' }))).toMatchObject({ kind: "not-found", outcome: "none" });
    expect(classifyRexFailure("focus", raw({ code: 3, stderr: 'Error: target "ed" matches more than one block\n' }))).toMatchObject({ kind: "ambiguous", outcome: "none" });
    expect(classifyRexFailure("focus", raw({ code: 3, stderr: "Error: ambiguous target\n" }))).toMatchObject({ kind: "ambiguous", outcome: "none" });
    expect(classifyRexFailure("session-view", raw({ code: 3, stderr: 'Error: session target "session:abc" not found\n' }))).toMatchObject({ kind: "not-found", outcome: "none" });
    expect(classifyRexFailure("session-view", raw({ code: 3, stderr: "Error: ambiguous target\n" }))).toMatchObject({ kind: "ambiguous", outcome: "none" });
  });

  describe("exit 1", () => {
    it("with a JSON server error on stdout: rejected, rolled-back for session-create", () => {
      const failure = classifyRexFailure("session-create", raw({ code: 1, stdout: '{"error":{"code":"bad_request","message":"layout: split needs before and after"}}\n' }));
      expect(failure).toMatchObject({ kind: "rejected", outcome: "rolled-back" });
      expect(failure.reason).toBe("bad_request: layout: split needs before and after");
    });

    it("with a JSON server error on stderr: rejected, outcome none for other mutating ops and for reads", () => {
      const body = '{"error":{"code":"not_found","message":"no such session"}}';
      expect(classifyRexFailure("do-select", raw({ code: 1, stderr: body }))).toMatchObject({ kind: "rejected", outcome: "none" });
      expect(classifyRexFailure("session-view", raw({ code: 1, stderr: body }))).toMatchObject({ kind: "rejected", outcome: "none" });
    });

    it("with the CLI's Error: line quoting a server code: rejected", () => {
      const failure = classifyRexFailure("session-create", raw({ code: 1, stderr: "Error: session.create: conflict: too many sessions\n" }));
      expect(failure).toMatchObject({ kind: "rejected", outcome: "rolled-back" });
      expect(failure.reason).toBe("Error: session.create: conflict: too many sessions");
      expect(classifyRexFailure("kill", raw({ code: 1, stderr: "Error: session_not_found\n" }))).toMatchObject({ kind: "rejected", outcome: "none" });
    });

    it("SE-L2: escapes control characters in a server error object and caps its length; plain text is unchanged", () => {
      const escaped = classifyRexFailure("session-create", raw({ code: 1, stdout: JSON.stringify({ error: { code: "bad_request", message: "x\u001b]0;pwned\u0007\nnext" } }) }));
      expect(escaped).toMatchObject({ kind: "rejected", outcome: "rolled-back" });
      expect(escaped.reason).toBe("bad_request: x\\u001b]0;pwned\\u0007\\u000anext");
      const code = classifyRexFailure("do-select", raw({ code: 1, stderr: JSON.stringify({ error: { code: "not_found\u001b[2J" } }) }));
      expect(code.reason).toBe("not_found\\u001b[2J");
      const long = classifyRexFailure("session-create", raw({ code: 1, stdout: JSON.stringify({ error: { code: "bad_request", message: "M".repeat(2000) } }) }));
      expect(long.reason.length).toBeLessThanOrEqual(512);
      expect(long.reason.endsWith("…")).toBe(true);
    });

    it("a JSON body whose error.code is not a string is not a server error", () => {
      expect(classifyRexFailure("session-create", raw({ code: 1, stdout: '{"error":{"code":42}}' }))).toMatchObject({ kind: "failed", outcome: "unknown" });
      expect(classifyRexFailure("session-create", raw({ code: 1, stdout: '{"error":"boom"}' }))).toMatchObject({ kind: "failed", outcome: "unknown" });
      expect(classifyRexFailure("session-create", raw({ code: 1, stdout: "[1,2]" }))).toMatchObject({ kind: "failed", outcome: "unknown" });
    });

    it("with 'timed out' in stderr: timeout, unknown after a mutation", () => {
      const failure = classifyRexFailure("session-create", raw({ code: 1, stderr: "Error: request timed out after 10s: context deadline exceeded\n" }));
      expect(failure).toMatchObject({ kind: "timeout", outcome: "unknown" });
      expect(classifyRexFailure("ls", raw({ code: 1, stderr: "Error: wait timed out\n" }))).toMatchObject({ kind: "timeout", outcome: "none" });
    });

    it("with connect error text: unreachable, none", () => {
      expect(classifyRexFailure("session-create", raw({ code: 1, stderr: "Error: connect to unix:///x/server.sock: refused\n" }))).toMatchObject({ kind: "unreachable", outcome: "none" });
      expect(classifyRexFailure("ls", raw({ code: 1, stderr: "Error: server unreachable\n" }))).toMatchObject({ kind: "unreachable", outcome: "none" });
    });

    it("without any recognized shape: failed, unknown after a mutation and none after a read", () => {
      expect(classifyRexFailure("session-create", raw({ code: 1, stderr: "Error: something else\n" }))).toMatchObject({ kind: "failed", outcome: "unknown" });
      expect(classifyRexFailure("block-ls", raw({ code: 1, stderr: "Error: something else\n" }))).toMatchObject({ kind: "failed", outcome: "none" });
    });
  });

  it("any other exit code is unknown with the mutating outcome rule", () => {
    expect(classifyRexFailure("session-create", raw({ code: 5 }))).toMatchObject({ kind: "unknown", outcome: "unknown" });
    expect(classifyRexFailure("ls", raw({ code: 5 }))).toMatchObject({ kind: "unknown", outcome: "none" });
    expect(classifyRexFailure("ls", raw({}))).toMatchObject({ kind: "unknown", outcome: "none" });
  });

  it("a malformed response is malformed with the mutating outcome rule", () => {
    expect(classifyRexFailure("session-create", raw({ code: 0, stdout: "not json", malformed: true }))).toMatchObject({ kind: "malformed", outcome: "unknown" });
    expect(classifyRexFailure("session-view", raw({ code: 0, stdout: "not json", malformed: true }))).toMatchObject({ kind: "malformed", outcome: "none" });
  });

  it("keeps the first stderr line verbatim as the reason, with control characters escaped and the rest dropped", () => {
    const failure = classifyRexFailure("ls", raw({ code: 1, stderr: "Error: \x1b[31mred\x1b[0m\ttab\r\nUsage: rex ls\n" }));
    expect(failure.reason).toBe("Error: \\u001b[31mred\\u001b[0m\\u0009tab");
    expect(failure.reason).not.toContain("Usage");
  });

  it("falls back to a generic reason when stderr is empty", () => {
    expect(classifyRexFailure("ls", raw({ code: 1 })).reason).toBe("rex exited with status 1");
    expect(classifyRexFailure("ls", raw({ signal: "SIGTERM" })).reason).toBe("rex was killed by SIGTERM");
    expect(classifyRexFailure("ls", raw({ timedOut: true })).reason).toBe("rex did not answer in time");
    expect(classifyRexFailure("ls", raw({ enoent: true })).reason).toBe("rex binary not found");
  });

  it("caps an oversized first line", () => {
    const failure = classifyRexFailure("ls", raw({ code: 1, stderr: "E".repeat(2000) }));
    expect(failure.reason.length).toBeLessThanOrEqual(512);
    expect(failure.reason.endsWith("…")).toBe(true);
  });

  it("keeps the raw result for diagnostics", () => {
    const input = raw({ code: 1, stdout: "out", stderr: "err" });
    expect(classifyRexFailure("ls", input).raw).toEqual(input);
  });
});

describe("classifyRexFailure for the minimize operations (plan E4, E9)", () => {
  it("a float of a block that already floats is rejected with nothing changed", () => {
    const stderr = 'Error: stream response "control-2" failed: block block:01a1aa6a-9df5-7dee-9d21-41345a156c83 is already in floating layer layer:01a1aa6a-f0f6-7c1d-a355-5bb5bd524405 (status=400 code=bad_request)\n';
    expect(classifyRexFailure("block-float", raw({ code: 1, stderr }))).toMatchObject({ kind: "rejected", outcome: "none" });
  });

  it("describing a method the server does not have is not-found with nothing changed", () => {
    const failure = classifyRexFailure("api-describe", raw({ code: 3, stderr: 'Error: API method "session.set_layer_state" not found. Run rex api list\n' }));
    expect(failure).toMatchObject({ kind: "not-found", outcome: "none" });
  });

  it("a timeout of the layer-state call leaves the outcome unknown", () => {
    expect(classifyRexFailure("layer-state", raw({ timedOut: true, signal: "SIGKILL" }))).toMatchObject({ kind: "timeout", outcome: "unknown" });
  });
});
