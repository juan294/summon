import { describe, expect, it } from "vitest";
import { createMonitorInputDecoder } from "./monitor-input.js";

describe("monitor byte stream decoder", () => {
  for (const [wire, event] of [
    ["\x1b[?2033;2$y", { type: "mode", status: 2 }],
    ["\x1b[?999;1n", { type: "visibility", status: 1 }],
  ] as const) {
    it(`decodes every split of ${JSON.stringify(wire)}`, () => {
      for (let split = 1; split < wire.length; split++) {
        const decoder = createMonitorInputDecoder();
        expect(decoder.push(wire.slice(0, split), 0)).toEqual([]);
        expect(decoder.push(wire.slice(split), 50)).toEqual([event]);
        expect(decoder.pendingDeadline()).toBeNull();
      }
    });
  }
  it("decodes coalesced arrows, reports and user keys in order once", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x1b[B\x1b[?999;2nq", 0)).toEqual([
      { type: "key", bytes: "\x1b[B" },
      { type: "visibility", status: 2 },
      { type: "key", bytes: "q" },
    ]);
    expect(decoder.push("\x1b[50q\rq", 1)).toEqual([
      { type: "key", bytes: "\r" },
      { type: "key", bytes: "q" },
    ]);
  });
  it("expires incomplete CSI into quarantine without releasing continuation as keys", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b[?999;", 0);
    expect(decoder.pendingDeadline()).toBe(100);
    decoder.expire(99);
    expect(decoder.pendingDeadline()).toBe(100);
    decoder.expire(100);
    expect(decoder.pendingDeadline()).toBeNull();
    expect(decoder.push("2\r\nq", 150)).toEqual([]);
    expect(decoder.push("q", 151)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("expiry of a lone escape cannot release delayed CSI payload as actions", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b", 0);
    decoder.expire(100);
    expect(decoder.push("[q", 101)).toEqual([]);
    expect(decoder.push("q", 102)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("FE-M2: a lone Esc becomes an escape key when it expires and keeps the next key", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x1b", 0)).toEqual([]);
    expect(decoder.expire(99)).toEqual([]);
    expect(decoder.expire(100)).toEqual([{ type: "key", bytes: "\x1b" }]);
    expect(decoder.expire(200)).toEqual([]);
    expect(decoder.push("q", 101)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("FE-M2: a key read after the Esc deadline releases the escape first, then the key", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b", 0);
    expect(decoder.push("q", 150)).toEqual([
      { type: "key", bytes: "\x1b" },
      { type: "key", bytes: "q" },
    ]);
  });
  it("FE-M2: a reply split after a lone-Esc expiry still never reaches the key handler", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b", 0);
    expect(decoder.expire(100)).toEqual([{ type: "key", bytes: "\x1b" }]);
    expect(decoder.push("[?999;1n", 101)).toEqual([]);
    expect(decoder.push("q", 102)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("FE-M2: an incomplete CSI that expires emits no escape key", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b[?999;", 0);
    expect(decoder.expire(100)).toEqual([]);
  });
  it("quarantines overflow with bounded state and suppresses embedded Enter/q", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x1b[" + "9".repeat(20_000) + "\rq", 0)).toEqual([]);
    expect(decoder.push("\x1b[?999;2nq", 1)).toEqual([
      { type: "visibility", status: 2 },
      { type: "key", bytes: "q" },
    ]);
  });
  it("quarantines non-ASCII CSI rather than buffering Unicode or releasing action keys", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x1b[?🦊", 0)).toEqual([]);
    expect(decoder.pendingDeadline()).toBeNull();
    expect(decoder.push("\rq", 1)).toEqual([]);
    expect(decoder.push("q", 2)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("resynchronizes nested escape while quarantined without leaking its payload", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b[" + "9".repeat(256), 0);
    expect(decoder.push("\x1b[q", 1)).toEqual([]);
    expect(decoder.push("q", 2)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("Ctrl+C stays responsive inside ordinary, pending and quarantined sequences", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x03", 0)).toEqual([{ type: "key", bytes: "\x03" }]);
    expect(decoder.push("\x1b[?\x03", 0)).toEqual([
      { type: "key", bytes: "\x03" },
    ]);
    decoder.push("\x1b[" + "9".repeat(256), 0);
    expect(decoder.push("\x03", 0)).toEqual([{ type: "key", bytes: "\x03" }]);
  });
  it("drops unknown escape/control sequences and resets partial state", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x1bq\x00", 0)).toEqual([]);
    decoder.push("\x1b[", 1);
    decoder.reset();
    expect(decoder.push(Buffer.from("?r"), 2)).toEqual([
      { type: "key", bytes: "?" },
      { type: "key", bytes: "r" },
    ]);
  });
  it("FE-L1: application cursor mode arrows (SS3) decode as the same arrow keys, split or coalesced", () => {
    const decoder = createMonitorInputDecoder();
    expect(decoder.push("\x1bOA\x1bOBq", 0)).toEqual([
      { type: "key", bytes: "\x1b[A" },
      { type: "key", bytes: "\x1b[B" },
      { type: "key", bytes: "q" },
    ]);
    for (const wire of ["\x1bOA", "\x1bOB"]) {
      for (let split = 1; split < wire.length; split++) {
        const fresh = createMonitorInputDecoder();
        expect(fresh.push(wire.slice(0, split), 0)).toEqual([]);
        expect(fresh.push(wire.slice(split), 50)).toEqual([{ type: "key", bytes: `\x1b[${wire.at(-1)}` }]);
        expect(fresh.pendingDeadline()).toBeNull();
      }
    }
  });
  it("FE-L1: any other SS3 final is discarded with its prefix, never released as a key", () => {
    const decoder = createMonitorInputDecoder();
    // F1 (ESC O P), an SS3 Enter (ESC O M) and ESC O q: none reaches the key handler, the next key does.
    expect(decoder.push("\x1bOP\x1bOM\x1bOq", 0)).toEqual([]);
    expect(decoder.push("q", 1)).toEqual([{ type: "key", bytes: "q" }]);
  });
  it("FE-L1: an ESC O that expires is consumed (Alt+O), and the next key is kept", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1bO", 0);
    expect(decoder.expire(100)).toEqual([]);
    expect(decoder.pendingDeadline()).toBeNull();
    expect(decoder.push("A", 101)).toEqual([{ type: "key", bytes: "A" }]);
  });
  it("FE-L1: the SS3 path does not change reply quarantine after a lone Esc expiry", () => {
    const decoder = createMonitorInputDecoder();
    decoder.push("\x1b", 0);
    expect(decoder.expire(100)).toEqual([{ type: "key", bytes: "\x1b" }]);
    expect(decoder.push("[?999;1n", 101)).toEqual([]);
    expect(decoder.push("\x1bOA", 102)).toEqual([{ type: "key", bytes: "\x1b[A" }]);
  });
});
