import { describe, it, expect } from "vitest";
import { classifyRexFailure } from "./errors.js";
import { isMutatingOp } from "./types.js";
import type { RexOp, RexRawResult } from "./types.js";

function raw(partial: Partial<RexRawResult>): RexRawResult {
  return { code: null, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "", ...partial };
}

const MUTATING: RexOp[] = ["session-create", "focus", "do-select", "kill", "window-rename", "block-label", "block-float", "layer-state"];
const READ_ONLY: RexOp[] = ["whoami", "ls", "status-batch", "client-ls", "server-diagnostics", "session-view", "session-inspect", "block-ls", "block-inspect", "block-call", "api-describe"];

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
    expect(classifyRexFailure("server-diagnostics", raw({ timedOut: true, signal: "SIGKILL" }))).toMatchObject({ kind: "timeout", outcome: "none" });
  });

  it("a signal without timeout is signal with the same outcome rule", () => {
    expect(classifyRexFailure("kill", raw({ signal: "SIGTERM" }))).toMatchObject({ kind: "signal", outcome: "unknown" });
    expect(classifyRexFailure("whoami", raw({ signal: "SIGTERM" }))).toMatchObject({ kind: "signal", outcome: "none" });
  });

  it("rex's own exit after SIGINT or SIGTERM (status 130 and `Error: interrupted`, measured on rex 1.0.1) is a signal", () => {
    expect(classifyRexFailure("do-select", raw({ code: 130, stderr: "Error: interrupted\n" }))).toMatchObject({ kind: "signal", outcome: "unknown", reason: "interrupted" });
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

  // Measured on rex 1.0.1 and 1.1.0-preview.4: every usage error is one `Error:` line, an empty line and the usage text.
  it("exit 2 with a usage error is invalid with outcome none", () => {
    const usage = "\n\nUsage:\n  rex api call <method> [json|-] [flags]\n\nFlags:\n  -h, --help   help for call\n";
    for (const text of ["unknown flag: --bogus", "accepts between 1 and 2 arg(s), received 0", "JSON from stdin must not be empty", "invalid JSON in stdin: unexpected end of JSON input", 'invalid argument "x" for "--timeout" flag: time: invalid duration "x"']) {
      const failure = classifyRexFailure("session-create", raw({ code: 2, stderr: `Error: ${text}${usage}` }));
      expect(failure, text).toMatchObject({ kind: "invalid", outcome: "none", reason: text });
      expect(failure.hint).toContain("rejected the command line");
    }
  });

  // A Go program also ends with status 2 after a panic, SIGQUIT or SIGABRT: it can have sent its request before that.
  it("exit 2 without a usage error proves nothing: unknown after a mutation, none after a read", () => {
    for (const stderr of [
      "SIGQUIT: quit\nPC=0x18a6d41fc m=0 sigcode=0\n\ngoroutine 0 gp=0x1053c2f60 m=0 mp=0x1053c3ae0 [idle]:\n",
      "SIGABRT: abort\nPC=0x18a6d41fc m=0 sigcode=0\n",
      "panic: runtime error: invalid memory address or nil pointer dereference\n[signal SIGSEGV: segmentation violation]\n",
      "fatal error: all goroutines are asleep - deadlock!\n",
      "",
    ]) {
      const failure = classifyRexFailure("session-create", raw({ code: 2, stderr }));
      expect(failure, stderr).toMatchObject({ kind: "unknown", outcome: "unknown" });
      expect(failure.hint, stderr).toBeUndefined();
      expect(classifyRexFailure("ls", raw({ code: 2, stderr })), stderr).toMatchObject({ kind: "unknown", outcome: "none" });
    }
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
      expect(failure.reason).toBe("session.create: conflict: too many sessions");
      expect(classifyRexFailure("kill", raw({ code: 1, stderr: "Error: session_not_found\n" }))).toMatchObject({ kind: "rejected", outcome: "none" });
    });

    // The code table of `rex api` (1.0.1 and 1.1.0-preview.4). Only the first four say that the request was refused as it stands.
    it("with a server answer that does not prove that nothing was made: rejected, but unknown after a mutation", () => {
      const noPty = 'Error: stream response "control-1" failed: initial_windows[0]: creating "com.superlogical.terminal.shell": creating terminal: open /dev/ptmx: no pty is free, which usually means the system has as many open as sysctl kern.tty.ptmx_max allows: device not configured (status=500 code=internal)\n';
      expect(classifyRexFailure("session-create", raw({ code: 1, stderr: noPty }))).toMatchObject({ kind: "rejected", outcome: "unknown" });
      for (const answer of ["status=500 code=internal", "status=413 code=too_large", "status=400 code=code_of_a_later_release"]) {
        const stderr = `Error: stream response "control-1" failed: it did not work (${answer})\n`;
        expect(classifyRexFailure("session-create", raw({ code: 1, stderr })), answer).toMatchObject({ kind: "rejected", outcome: "unknown" });
        expect(classifyRexFailure("ls", raw({ code: 1, stderr })), answer).toMatchObject({ kind: "rejected", outcome: "none" });
      }
      expect(classifyRexFailure("session-create", raw({ code: 1, stdout: '{"error":{"code":"internal","message":"no pty is free"}}' }))).toMatchObject({ kind: "rejected", outcome: "unknown" });
    });

    it("reads the code of the server's answer, never a word of its message, also in a line that is cut for display", () => {
      const inFolder = 'Error: stream response "control-1" failed: starting in "/work/conflict": connect: connection refused (status=500 code=internal)\n';
      expect(classifyRexFailure("session-create", raw({ code: 1, stderr: inFolder }))).toMatchObject({ kind: "rejected", outcome: "unknown" });
      const long = `Error: stream response "control-1" failed: ${"x".repeat(600)} (status=400 code=bad_request)\n`;
      expect(classifyRexFailure("session-create", raw({ code: 1, stderr: long }))).toMatchObject({ kind: "rejected", outcome: "rolled-back" });
    });

    it("with the server's own timeout: timeout, for some of the work may have happened", () => {
      const stderr = 'Error: stream response "control-1" failed: the request took too long (status=504 code=timeout)\n';
      expect(classifyRexFailure("session-create", raw({ code: 1, stderr }))).toMatchObject({ kind: "timeout", outcome: "unknown" });
      expect(classifyRexFailure("session-view", raw({ code: 1, stderr }))).toMatchObject({ kind: "timeout", outcome: "none" });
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

  it("keeps the first stderr line as the reason, with control characters escaped and the rest dropped", () => {
    const failure = classifyRexFailure("ls", raw({ code: 1, stderr: "Error: \x1b[31mred\x1b[0m\ttab\r\nUsage: rex ls\n" }));
    expect(failure.reason).toBe("\\u001b[31mred\\u001b[0m\\u0009tab");
    expect(failure.reason).not.toContain("Usage");
  });

  // A reason stands inside Summon's own sentences: `summon: error: <reason>. <hint>`, `... (<reason>)`.
  it("drops the CLI's prefix, its last period and its advice about a flag that Summon does not have", () => {
    const reason = (code: number, stderr: string) => classifyRexFailure("session-create", raw({ code, stderr })).reason;
    expect(reason(4, "Error: connecting to Rex server unix:///tmp/server.sock timed out after 10s; increase --timeout: context deadline exceeded\n"))
      .toBe("connecting to Rex server unix:///tmp/server.sock timed out after 10s: context deadline exceeded");
    expect(reason(4, "Error: no Rex server is running at /tmp/server.sock, and this is a sandbox, so it did not start one here.\n"))
      .toBe("no Rex server is running at /tmp/server.sock, and this is a sandbox, so it did not start one here");
    expect(reason(1, "Error: Rex.app is not accepting actions. Turn on Remote Control in its Settings under General.\n"))
      .toBe("Rex.app is not accepting actions. Turn on Remote Control in its Settings under General");
    expect(reason(1, "Error: \n")).toBe("rex exited with status 1");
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
