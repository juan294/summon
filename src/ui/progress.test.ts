import { once } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { confirm, promptUser, PromptCancelled } from "../utils.js";
import { runGridBuilder } from "../setup.js";
import { confirmDangerousCommands } from "../launch-guards.js";
import { getDisplayWidth } from "./width.js";
import { holdProgress, spinWhile, transientLine } from "./progress.js";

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

describe("progress output in narrow terminals and around warnings", () => {
  const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
  const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
  let input: PassThrough & { isTTY?: boolean };
  let writes: { stream: "out" | "err"; text: string }[];

  beforeEach(() => {
    input = new PassThrough();
    input.isTTY = true;
    Object.defineProperty(process, "stdin", { configurable: true, value: input });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    vi.stubEnv("SUMMON_NO_SPINNER", undefined);
    vi.useFakeTimers();
    writes = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      writes.push({ stream: "out", text: String(chunk) });
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      writes.push({ stream: "err", text: String(chunk) });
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
    if (columns) Object.defineProperty(process.stdout, "columns", columns);
    else Reflect.deleteProperty(process.stdout, "columns");
    input.destroy();
  });

  const frameWidths = (): number[] =>
    writes.filter((w) => w.stream === "out").map((w) => getDisplayWidth(w.text.replaceAll("\r\x1b[K", "").replaceAll("\r", ""))).filter((n) => n > 0);

  it("cuts every spinner frame to the terminal width, so a frame never wraps (N4)", async () => {
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 30 });
    await spinWhile("[1/2] Summoning summon-rel-20261210b-6...", async () => {
      vi.advanceTimersByTime(400);
    });
    expect(frameWidths().length).toBeGreaterThan(0);
    expect(Math.max(...frameWidths())).toBeLessThan(30);
  });

  // Known issue S4 since v2.3.3: with NO_COLOR the line does not animate, and it was written whole.
  it("cuts the static line to the terminal width, so a long label cannot wrap with NO_COLOR", async () => {
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("FORCE_COLOR", undefined);
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 30 });
    await spinWhile("[1/2] Summoning summon-rel-20261210b-6...", async () => {});
    expect(writes).toEqual([{ stream: "out", text: "[1/2] Summoning summon-rel…\n" }]);
    expect(getDisplayWidth("[1/2] Summoning summon-rel…")).toBeLessThan(30);
  });

  it("writes the static line whole when it fits, and whole to a pipe whatever its length", async () => {
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("FORCE_COLOR", undefined);
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 30 });
    await spinWhile("[1/2] Summoning api...", async () => {});
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: false });
    await spinWhile("[1/2] Summoning summon-rel-20261210b-6...", async () => {});
    expect(writes).toEqual([{ stream: "out", text: "[1/2] Summoning api...\n" }, { stream: "out", text: "[1/2] Summoning summon-rel-20261210b-6...\n" }]);
  });

  it("draws nothing in a terminal too narrow for the glyph and one character (N4)", async () => {
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 3 });
    await spinWhile("Working", async () => {
      vi.advanceTimersByTime(400);
    });
    const line = transientLine();
    line.show("Waiting");
    line.clear();
    expect(frameWidths()).toEqual([]);
  });

  it("holds the spinner while a launch shows its own line (D1 of the v2.3.11 charter on 826130b)", async () => {
    await spinWhile("Working", async () => {
      vi.advanceTimersByTime(80);
      const line = transientLine();
      line.show("Waiting for something much longer");
      const drawn = writes.length;
      vi.advanceTimersByTime(400);
      expect(writes).toHaveLength(drawn);
      line.clear();
      vi.advanceTimersByTime(80);
      expect(writes.at(-1)!.text).toContain("Working");
    });
  });

  it("cuts a transient line to the terminal width, measured at each show (N4)", () => {
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 30 });
    const line = transientLine();
    line.show("Waiting for the launch of summon-rel-20261210a-8 to finish");
    Object.defineProperty(process.stdout, "columns", { configurable: true, value: 20 });
    line.show("Waiting for the launch of summon-rel-20261210a-8 to finish");
    line.clear();
    const [first, second] = frameWidths();
    expect(first).toBeLessThan(30);
    expect(second).toBeLessThan(20);
  });

  it("clears the spinner before the metacharacter warning and draws no frame until the answer (V4)", async () => {
    let result: Awaited<ReturnType<typeof confirmDangerousCommands>> | undefined;
    await spinWhile("Working", async () => {
      vi.advanceTimersByTime(80);
      const pending = confirmDangerousCommands([["shell", "npm run dev; echo done"]]);
      await vi.waitFor(() => expect(writes.some((w) => w.text.includes("Continue with shell?"))).toBe(true));
      const warning = writes.findIndex((w) => w.stream === "err" && w.text.includes("shell metacharacters"));
      const lastFrameBeforeWarning = writes.slice(0, warning).map((w) => w.text).lastIndexOf("\r\x1b[K");
      expect(warning).toBeGreaterThan(-1);
      expect(lastFrameBeforeWarning).toBeGreaterThan(-1);
      expect(writes.slice(lastFrameBeforeWarning + 1, warning).some((w) => w.stream === "out" && w.text.includes("Working"))).toBe(false);
      const count = writes.length;
      vi.advanceTimersByTime(1000);
      expect(writes).toHaveLength(count);
      input.write("y\n");
      result = await pending;
    });
    expect(result?.skipped).toEqual(new Set());
    expect(result?.confirmed).toEqual([["shell", "npm run dev; echo done"]]);
  });
});
