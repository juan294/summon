import { once } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirm, promptUser, PromptCancelled } from "../utils.js";
import { runGridBuilder } from "../setup.js";
import { holdProgress, spinWhile } from "./progress.js";

describe("session progress during input", () => {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  let input: PassThrough;
  let writes: string[];

  beforeEach(() => {
    input = new PassThrough();
    Object.defineProperty(process, "stdin", { configurable: true, value: input });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    vi.stubEnv("SUMMON_NO_SPINNER", undefined);
    vi.useFakeTimers();
    writes = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push(String(chunk));
      return true;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    Object.defineProperty(process, "stdin", stdin);
    if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
    else Reflect.deleteProperty(process.stdout, "isTTY");
    input.destroy();
  });

  it("clears the frame before readline asks and resumes after the answer", async () => {
    await spinWhile("Working", async () => {
      vi.advanceTimersByTime(80);
      expect(writes.at(-1)).toContain("Working");
      const answer = promptUser("Continue? ");
      await vi.waitFor(() => expect(writes).toContain("Continue? "));
      expect(writes.indexOf("\r\x1b[K")).toBeLessThan(writes.indexOf("Continue? "));
      expect(writes).toContain("\r\x1b[K");
      const writeCount = writes.length;
      vi.advanceTimersByTime(1500);
      expect(writes).toHaveLength(writeCount);
      input.write("yes\n");
      expect(await answer).toBe("yes");
      vi.advanceTimersByTime(80);
      expect(writes.at(-1)).toContain("Working");
    });
    expect(writes.at(-1)).toBe("\r\x1b[K");
  });

  it("cancels before asking when stdin has already ended", async () => {
    const ended = once(input, "end");
    input.resume();
    input.end();
    await ended;

    await expect(spinWhile("Working", () => promptUser("Continue? "))).rejects.toBeInstanceOf(PromptCancelled);
    expect(writes).not.toContain("Continue? ");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no animation after readline EOF", async () => {
    const result = spinWhile("Working", () => promptUser("Continue? "));
    await vi.waitFor(() => expect(writes).toContain("Continue? "));
    input.end();
    await expect(result).rejects.toBeInstanceOf(PromptCancelled);
    const count = writes.length;
    vi.advanceTimersByTime(160);
    expect(writes).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([true, false])("holds the confirmation until EOF (raw mode %s)", async (raw) => {
    if (raw) Object.assign(input, { setRawMode: vi.fn() });
    const result = spinWhile("Working", () => confirm("Continue?"));
    expect(writes.at(-1)).toBe("Continue? [y/N] ");
    vi.advanceTimersByTime(160);
    expect(writes.at(-1)).toBe("Continue? [y/N] ");
    input.end();
    await expect(result).rejects.toBeInstanceOf(PromptCancelled);
    expect(input.listenerCount("data")).toBe(0);
  });

  it("holds the setup key reader until Escape", async () => {
    Object.assign(input, { setRawMode: vi.fn() });
    await spinWhile("Working", async () => {
      const result = runGridBuilder();
      await vi.waitFor(() => expect(input.listenerCount("keypress")).toBe(1));
      const count = writes.length;
      vi.advanceTimersByTime(160);
      expect(writes).toHaveLength(count);
      input.emit("keypress", "", { name: "escape" });
      expect(await result).toBeNull();
      vi.advanceTimersByTime(80);
      expect(writes.at(-1)).toContain("Working");
    });
  });

  it("cleans up the grid on EOF", async () => {
    const setRawMode = vi.fn();
    Object.assign(input, { setRawMode });
    const result = spinWhile("Working", runGridBuilder);
    await vi.waitFor(() => expect(input.listenerCount("keypress")).toBe(1));
    input.end();
    await expect(result).rejects.toBeInstanceOf(PromptCancelled);
    expect(setRawMode).toHaveBeenLastCalledWith(false);
    expect(input.listenerCount("keypress")).toBe(0);
  });

  it("only resumes on the last release and ignores a release after completion", async () => {
    let releaseLate: () => void = () => {};
    await spinWhile("Working", async () => {
      const releaseFirst = holdProgress();
      const releaseSecond = holdProgress();
      releaseFirst();
      releaseFirst();
      const count = writes.length;
      vi.advanceTimersByTime(160);
      expect(writes).toHaveLength(count);
      releaseSecond();
      vi.advanceTimersByTime(80);
      expect(writes.at(-1)).toContain("Working");
      releaseLate = holdProgress();
    });
    releaseLate();
    expect(vi.getTimerCount()).toBe(0);
  });
});
