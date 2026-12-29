import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import type { MockInstance } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { readFile } from "node:fs/promises";

// BE-M2 / PE-L3: Ghostty failure rollback closes only the window or tab the script created.
const mockExecFileSync = vi.fn();
// R2 K4: the launch script runs through execFile; by default it answers through mockExecFileSync (execFileFromSync).
const mockExecFile = vi.fn();
vi.mock("node:child_process", () => ({
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
  execFile: (...args: unknown[]) => mockExecFile(...args),
}));
vi.mock("../../launch-guards.js", async (original) => ({
  ...((await original()) as typeof import("../../launch-guards.js")),
  ensureGhostty: vi.fn(),
  ensureAccessibility: vi.fn(),
}));

// The launch writes the root pane's setup script under STATUS_DIR (SE-M2): keep it in a temp dir.
const TEST_HOME = mkdtempSync(join(tmpdir(), "summon-ghostty-backend-"));
vi.mock("../../paths.js", () => ({
  STATUS_DIR: join(TEST_HOME, "status"),
  CONFIG_DIR: TEST_HOME,
}));

const { GhosttyBackend, closeCreatedContainer } = await import("./backend.js");
const { execFileFromSync, fakeChild } = await import("../../fixtures/exec-file-from-sync.js");
import type { FakeChild } from "../../fixtures/exec-file-from-sync.js";
const { ghosttyRootSetup, launchArtifactPaths, rootSetupLine } = await import("../../launch-identity.js");
const { planLayout } = await import("../../layout.js");
import type { BackendLaunchContext } from "../port.js";

const ctx: BackendLaunchContext = {
  targetDir: "/tmp/project",
  envVars: undefined,
  projectName: "project",
  onStop: undefined,
  launchId: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f",
  layoutLabel: "custom",
  ensureAndResolve: async (cmd) => cmd,
  resolveStarship: () => null,
};

/** The main launch script fails with `stderr`; every other osascript call succeeds. */
function failLaunchWith(stderr: string): void {
  mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
    if (opts?.input?.includes("new surface configuration")) throw new Error(`Command failed: osascript\n${stderr}`);
    return "";
  });
}

function rollbackCalls(): Array<[string, string[], { input: string; timeout?: number; killSignal?: string }]> {
  return mockExecFileSync.mock.calls.filter((call) => /close (window|tab) /.test(String(call[2]?.input))) as never;
}

const spyStderr = () => vi.spyOn(process.stderr, "write").mockImplementation(() => true);
const spyStdout = () => vi.spyOn(process.stdout, "write").mockImplementation(() => true);
let stderrSpy: ReturnType<typeof spyStderr>;
let stdoutSpy: ReturnType<typeof spyStdout>;

beforeEach(() => {
  mockExecFileSync.mockReset();
  mockExecFile.mockReset();
  mockExecFile.mockImplementation(execFileFromSync((...args) => mockExecFileSync(...args)));
  stderrSpy = spyStderr();
  stdoutSpy = spyStdout();
});

afterEach(() => {
  stderrSpy.mockRestore();
  stdoutSpy.mockRestore();
});

function stderrText(): string {
  return stderrSpy.mock.calls.map((call) => String(call[0])).join("");
}

afterAll(() => rmSync(TEST_HOME, { recursive: true, force: true }));

describe("launch progress on a narrow terminal", () => {
  const projectName = "a-project-with-a-long-name-for-the-spinner";
  const label = `Summoning ${projectName}…`;
  const restore: Array<() => void> = [];

  function setStream(stream: NodeJS.WriteStream, isTTY: boolean, columns = 30) {
    for (const [key, value] of Object.entries({ isTTY, columns })) {
      const previous = Object.getOwnPropertyDescriptor(stream, key);
      Object.defineProperty(stream, key, { configurable: true, value });
      restore.push(() => previous ? Object.defineProperty(stream, key, previous) : Reflect.deleteProperty(stream, key));
    }
  }

  afterEach(() => {
    for (const reset of restore.splice(0)) reset();
    vi.unstubAllEnvs();
  });

  it("omits a blank progress line when stderr cannot fit the label", async () => {
    setStream(process.stderr, true, 3);
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, { ...ctx, projectName });
    expect(stderrSpy.mock.calls.map(([chunk]) => chunk)).not.toContain("\n");
    expect(stderrText()).toContain("Workspace ready.");
  });

  it.each([true, false])("clears the last frame before reporting ready (stderr is a TTY: %s)", async (stderrTTY) => {
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("SUMMON_NO_SPINNER", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    setStream(process.stdout, true);
    setStream(process.stderr, stderrTTY);
    const writes: string[] = [];
    stdoutSpy.mockImplementation((chunk) => { writes.push(String(chunk)); return true; });
    stderrSpy.mockImplementation((chunk) => { writes.push(String(chunk)); return true; });
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, { ...ctx, projectName });
    expect(stderrSpy.mock.calls[0]?.[0]).toBe(stderrTTY ? `${label.slice(0, 26)}…\n` : `${label}\n`);
    const clear = writes.indexOf("\r\x1b[K");
    expect(clear).toBeGreaterThan(-1);
    expect(writes.indexOf("✓ Workspace ready.\n")).toBeGreaterThan(clear);
  });
});

describe("root pane setup script (SE-M2)", () => {
  const setupFile = () => launchArtifactPaths("project", ctx.launchId).setup;
  const envCtx: BackendLaunchContext = { ...ctx, envVars: { API_TOKEN: "s3cr3t-value" }, onStop: "echo bye" };
  afterEach(() => rmSync(setupFile(), { force: true }));
  // A re-raised signal must never reach the Vitest process: process.kill is a spy for every test here.
  let kill: MockInstance<typeof process.kill>;
  beforeEach(() => {
    kill = vi.spyOn(process, "kill").mockImplementation(() => true);
  });
  afterEach(() => kill.mockRestore());
  /** The `error` listeners of stdout and stderr. */
  const errorListeners = () => ({ out: process.stdout.listenerCount("error"), err: process.stderr.listenerCount("error") });

  it("is written 0600 before the script runs, holds the values the script no longer types, and is left for the shell to remove", async () => {
    let seen: { mode: number; content: string; script: string } | undefined;
    mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) {
        seen = { mode: statSync(setupFile()).mode & 0o777, content: readFileSync(setupFile(), "utf-8"), script: opts.input };
      }
      return "";
    });
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    expect(seen?.mode).toBe(0o600);
    expect(seen?.content).toContain("export API_TOKEN='s3cr3t-value'");
    expect(seen?.content).toContain("__summon_cleanup");
    expect(seen?.content).toContain("eval 'echo bye'");
    // WB L4: the trap saves the snapshot under the launch's layout label.
    expect(seen?.content).toContain(' --layout "custom" ');
    expect(seen?.script).toContain(`input text "${rootSetupLine("project", ctx.launchId).replaceAll("\\", "\\\\")}" to paneRoot`);
    expect(seen?.script.split("\n").filter((line) => line.includes("input text")).join("\n")).not.toContain("s3cr3t-value");
    expect(existsSync(setupFile())).toBe(true);
  });

  it("is removed when the script fails", async () => {
    failLaunchWith("execution error: Ghostty got an error: Can't get terminal 1. (-1728)");
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow("Failed to execute workspace script");
    expect(existsSync(setupFile())).toBe(false);
  });

  // WB L1: Ctrl+C reaches osascript and Summon (one process group); closing the terminal sends SIGHUP to both. Node then
  // ends execFileSync with the child's signal; the launch removes the file, then ends the process with that signal (the
  // probe of record: a child killed by SIGINT throws with `signal: "SIGINT"` and no `code`, and re-raising after the
  // listeners are gone exits 130; SIGTERM 143, SIGHUP 129).
  const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  const counts = () => Object.fromEntries(SIGNALS.map((s) => [s, process.listenerCount(s)]));
  const plusOne = (c: Record<string, number>) => Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v + 1]));
  const turn = () => new Promise((resolve) => setImmediate(resolve));
  /** Earlier launches release their listeners a few event-loop turns later. */
  const settled = async () => { for (let i = 0; i < 4; i++) await turn(); };
  const interruptWith = (signal: string) => (_bin: string, _args: string[], opts?: { input?: string }) => {
    if (opts?.input?.includes("new surface configuration")) throw Object.assign(new Error("Command failed: osascript"), { signal, status: null });
    return "";
  };

  it("shares one listener per signal across launches whose holds overlap, and removes them after the last one settles", async () => {
    await settled();
    const before = counts();
    const errorsBefore = errorListeners();
    mockExecFileSync.mockReturnValue("");
    // Twelve launches with no turn of the event loop between them: their holds overlap (the release waits two turns).
    for (let i = 0; i < 12; i++) await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    expect(counts()).toEqual(plusOne(before));
    expect(errorListeners()).toEqual({ out: errorsBefore.out + 1, err: errorsBefore.err + 1 });
    await settled();
    expect(counts()).toEqual(before);
    expect(errorListeners()).toEqual(errorsBefore);
  });

  it("keeps a later launch's listeners when the release of an interrupted launch comes after it started", async () => {
    await settled();
    const before = counts();
    let during: Record<string, number> | undefined;
    // The first launch is interrupted (the mocked kill leaves the process alive); the second starts at once.
    mockExecFileSync.mockImplementationOnce(interruptWith("SIGINT"));
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow();
    mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) during = counts();
      return "";
    });
    // One turn later, so the second hold is released one turn after the first launch's leftover release.
    await turn();
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    expect(during).toEqual(plusOne(before));
    // The first launch's leftover release runs in the next turn: it must not take the second launch's listeners away.
    await turn();
    expect(counts()).toEqual(plusOne(before));
    await settled();
    expect(counts()).toEqual(before);
  });

  it.each(SIGNALS)("is removed when %s interrupts the script, and the signal then ends the process", async (signal) => {
    await settled();
    const before = counts();
    let guarded: Record<string, number> | undefined;
    mockExecFileSync.mockImplementation((bin: string, args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) guarded = counts();
      return interruptWith(signal)(bin, args, opts);
    });
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow(/interrupted/);
    expect(existsSync(setupFile())).toBe(false);
    expect(kill.mock.calls).toEqual([[process.pid, signal]]);
    // While the script ran, Summon held all three signals, so Node waits for the script instead of dying before the cleanup.
    expect(guarded).toEqual(plusOne(before));
    // An interrupt is not a failure: no Ghostty hints, no rollback.
    expect(stderrText()).not.toContain("Is Ghostty running?");
    expect(stderrText()).not.toContain("failed to execute workspace script");
    expect(rollbackCalls()).toEqual([]);
    await settled();
    expect(counts()).toEqual(before);
  });

  it("raises the interrupt even when clearing the spinner fails on a hung-up terminal", async () => {
    await settled();
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("SUMMON_NO_SPINNER", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    stdoutSpy.mockImplementation((chunk) => {
      if (String(chunk) === "\r\x1b[K") throw Object.assign(new Error("write EIO"), { code: "EIO" });
      return true;
    });
    mockExecFileSync.mockImplementation(interruptWith("SIGINT"));
    try {
      await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow(/interrupted/);
      expect(stdoutSpy.mock.calls.some((call) => String(call[0]) === "\r\x1b[K")).toBe(true); // the clear was tried
      expect(kill.mock.calls).toEqual([[process.pid, "SIGINT"]]);
      expect(existsSync(setupFile())).toBe(false);
    } finally {
      if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
      vi.unstubAllEnvs();
    }
  });

  it.each(SIGNALS)("a %s held during a script that succeeded still ends the process, and the file stays for the shell", async (signal) => {
    await settled();
    const before = counts();
    mockExecFileSync.mockImplementation(() => "");
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    // A signal that reached only Summon during the run is delivered once the script returns.
    process.emit(signal, signal);
    expect(kill.mock.calls).toEqual([[process.pid, signal]]);
    expect(existsSync(setupFile())).toBe(true);
    await settled();
    expect(counts()).toEqual(before);
  });

  // B2: libuv delivers a held signal in a poll phase. A launch that resumed from I/O (an answered prompt, a file read)
  // runs in the poll phase, so the listeners must outlive the next check phase, or the signal is dropped.
  it("keeps holding the signals past the next check phase when the launch runs in the poll phase", async () => {
    await settled();
    const before = counts();
    mockExecFileSync.mockImplementation(() => "");
    await readFile(new URL(import.meta.url), "utf-8"); // resume from a real fs completion, in the poll phase
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    await turn();
    expect(counts()).toEqual(plusOne(before));
    await settled();
    expect(counts()).toEqual(before);
  });

  it("swallows a terminal write error while the signals are held, and the file stays when the success line cannot be written", async () => {
    await settled();
    const errorsBefore = errorListeners();
    let during: { out: number; err: number } | undefined;
    mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) during = errorListeners();
      return "";
    });
    stderrSpy.mockImplementation((chunk) => {
      if (String(chunk).includes("Workspace ready")) throw Object.assign(new Error("write EIO"), { code: "EIO" });
      return true;
    });
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    expect(existsSync(setupFile())).toBe(true);
    expect(during).toEqual({ out: errorsBefore.out + 1, err: errorsBefore.err + 1 });
    // An EIO reported asynchronously after the launch, before the held signal is delivered, is not an uncaught error.
    expect(() => process.stdout.emit("error", Object.assign(new Error("write EIO"), { code: "EIO" }))).not.toThrow();
    await settled();
    expect(errorListeners()).toEqual(errorsBefore);
  });

  // R2 K4: the launch script runs asynchronously, so a signal that reaches only Summon (a kill of its pid) is handled during
  // the run: osascript is stopped at once, the file removed, and the process ends by that signal.
  type Callback = (error: Error | null, stdout: string, stderr: string) => void;
  /** A launch script that runs until it is killed; `exitOn` says which signals end it (it ignores the others). */
  function hangingScript(exitOn: readonly string[] = ["SIGTERM", "SIGKILL"]) {
    const run: { child?: FakeChild; options?: Record<string, unknown>; input?: string; started: Promise<void> } = { started: Promise.resolve() };
    let started!: () => void;
    run.started = new Promise((resolve) => { started = resolve; });
    mockExecFile.mockImplementation((_file: string, _args: string[], options: Record<string, unknown>, callback: Callback) => {
      const end = (signal: string) => {
        run.child!.emit("exit", null, signal);
        setImmediate(() => callback(Object.assign(new Error("Command failed: osascript"), { code: null, killed: true, signal }), "", ""));
      };
      run.options = options;
      run.child = fakeChild((input) => { run.input = input; started(); }, (signal) => { if (exitOn.includes(signal)) end(signal); });
      return run.child;
    });
    return run;
  }

  it.each(SIGNALS)("a %s sent to Summon alone during the run stops osascript at once, removes the file and ends the process by it (R2 K4)", async (signal) => {
    await settled();
    const before = counts();
    const errorsBefore = errorListeners();
    const run = hangingScript();
    const launched = GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    const outcome = launched.then(() => "resolved", (error: Error) => error);
    await run.started;
    expect(run.input).toContain("new surface configuration");
    expect(existsSync(setupFile())).toBe(true);
    await turn();
    expect(run.child!.kills).toEqual([]); // still running: nothing waits for it to return on its own
    process.emit(signal, signal);
    expect(run.child!.kills).toEqual(["SIGTERM"]);
    const error = await outcome;
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/interrupted/);
    expect(existsSync(setupFile())).toBe(false);
    expect(kill.mock.calls).toEqual([[process.pid, signal]]);
    // An interrupt is not a failure: no hints, no rollback, no success line.
    expect(stderrText()).not.toContain("Is Ghostty running?");
    expect(stderrText()).not.toContain("failed to execute workspace script");
    expect(stderrText()).not.toContain("Workspace ready");
    expect(rollbackCalls()).toEqual([]);
    await settled();
    expect(counts()).toEqual(before);
    expect(errorListeners()).toEqual(errorsBefore);
  });

  it("sends SIGKILL to an osascript that ignores SIGTERM after a short grace, then ends by the signal (R2 K4)", async () => {
    await settled();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const run = hangingScript(["SIGKILL"]);
      const outcome = GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx).then(() => "resolved", (error: Error) => error);
      await run.started;
      process.emit("SIGTERM", "SIGTERM");
      expect(run.child!.kills).toEqual(["SIGTERM"]);
      await vi.advanceTimersByTimeAsync(499);
      expect(run.child!.kills).toEqual(["SIGTERM"]);
      expect(kill).not.toHaveBeenCalled(); // Summon waits for osascript to end before it ends itself
      await vi.advanceTimersByTimeAsync(1);
      expect(run.child!.kills).toEqual(["SIGTERM", "SIGKILL"]);
      expect(String(await outcome)).toMatch(/interrupted/);
      expect(kill.mock.calls).toEqual([[process.pid, "SIGTERM"]]);
      expect(existsSync(setupFile())).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a signal to the process group, which ends osascript too, ends the launch once by that signal (R2 K4)", async () => {
    await settled();
    const before = counts();
    const run = hangingScript([]); // the stop request is not what ends it: the group signal is
    const lock = join(TEST_HOME, "status", ".ghostty.launch.lock");
    const lockAtKill: boolean[] = [];
    kill.mockImplementation((_pid, name) => { if (name === "SIGINT") lockAtKill.push(existsSync(lock)); return true; });
    const outcome = GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx).then(() => "resolved", (error: Error) => error);
    await run.started;
    expect(existsSync(lock)).toBe(true);
    process.emit("SIGINT", "SIGINT");
    run.child!.emit("exit", null, "SIGINT");
    expect(String(await outcome)).toMatch(/interrupted/);
    // The process ends without leaving the lock that keeps launch scripts apart (sessions-tabs F1).
    expect(lockAtKill).toEqual([false]);
    expect(kill.mock.calls).toEqual([[process.pid, "SIGINT"]]);
    expect(existsSync(setupFile())).toBe(false);
    expect(stderrText()).not.toContain("Is Ghostty running?");
    await settled();
    expect(counts()).toEqual(before);
  });

  it.each(SIGNALS)("a %s after osascript exited 0 but before its pipes closed: the launch succeeds, then the process ends by it (R2 K4)", async (signal) => {
    await settled();
    const before = counts();
    let callback: Callback | undefined;
    let child: (FakeChild & { exitCode?: number | null }) | undefined;
    let started!: () => void;
    const ran = new Promise<void>((resolve) => { started = resolve; });
    mockExecFile.mockImplementation((_file: string, _args: string[], _opts: Record<string, unknown>, cb: Callback) => {
      callback = cb;
      child = fakeChild(() => started());
      return child;
    });
    const launched = GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    await ran;
    // osascript exited 0; its stdout has not closed yet when the signal arrives.
    child!.exitCode = 0;
    child!.emit("exit", 0, null);
    process.emit(signal, signal);
    expect(child!.kills).toEqual([]);
    callback!(null, "", "");
    await launched;
    // The caller records the workspace right after the launch returns, before the signal ends the process.
    expect(kill).not.toHaveBeenCalled();
    expect(existsSync(setupFile())).toBe(true);
    expect(stderrText()).toContain("Workspace ready.");
    await turn();
    expect(kill.mock.calls).toEqual([[process.pid, signal]]);
    expect(existsSync(setupFile())).toBe(true);
    await settled();
    expect(counts()).toEqual(before);
  });

  it("a successful run prints the success line, keeps the file and passes the 30 s bound to the run (R2 K4)", async () => {
    await settled();
    const before = counts();
    let options: Record<string, unknown> | undefined;
    mockExecFile.mockImplementation((file: string, args: string[], opts: Record<string, unknown>, callback: Callback) => {
      options = opts;
      return execFileFromSync(() => "")(file, args, opts, (error, stdout) => callback(error, stdout, "osascript: a warning\n"));
    });
    await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
    expect(options?.["timeout"]).toBe(30_000);
    expect(stderrText()).toContain("✓ Workspace ready.\n");
    // osascript's own stderr still reaches the terminal, as execFileSync passed it through.
    expect(stderrText()).toContain("osascript: a warning\n");
    expect(existsSync(setupFile())).toBe(true);
    expect(kill).not.toHaveBeenCalled();
    await settled();
    expect(counts()).toEqual(before);
  });

  it("a run that hit its 30 s bound (killed by execFile, no signal to Summon) is the timeout failure, not an interrupt (R2 K4)", async () => {
    await settled();
    const before = counts();
    mockExecFile.mockImplementation((_file: string, _args: string[], _opts: Record<string, unknown>, callback: Callback) =>
      fakeChild(() => setImmediate(() => callback(Object.assign(new Error("Command failed: osascript"), { code: null, killed: true, signal: "SIGTERM" }), "", ""))));
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow("Ghostty did not respond within 30 seconds");
    expect(existsSync(setupFile())).toBe(false);
    expect(kill).not.toHaveBeenCalled();
    await settled();
    expect(counts()).toEqual(before);
  });

  it("a timeout is still a failure, not an interrupt", async () => {
    mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) throw Object.assign(new Error("spawnSync osascript ETIMEDOUT"), { code: "ETIMEDOUT", signal: "SIGTERM" });
      return "";
    });
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow("Ghostty did not respond within 30 seconds");
    expect(existsSync(setupFile())).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it("is never written by a dry run", () => {
    GhosttyBackend.dryRun({ kind: "traditional", plan: planLayout() }, envCtx, null, []);
    expect(existsSync(setupFile())).toBe(false);
  });

  it("is shown by a dry run, labelled, as the comment lines of what a real launch writes (WB L5)", () => {
    vi.stubEnv("SHELL", "/bin/zsh");
    try {
      const { body } = GhosttyBackend.dryRun({ kind: "traditional", plan: planLayout() }, envCtx, "/tmp/star.toml", []);
      const setup = ghosttyRootSetup({ ...envCtx, starshipConfigPath: "/tmp/star.toml", loginShell: "/bin/zsh" }).trimEnd().split("\n");
      const lines = body.split("\n");
      const label = lines.findIndex((line) => line.startsWith("-- Root pane setup file"));
      expect(label).toBeGreaterThan(0);
      expect(lines[label]).toContain(setupFile());
      expect(lines[label]).toContain("a dry run writes nothing");
      // Every line of the file, in order, as an AppleScript comment: exports, bootstrap, the trap with on-stop.
      expect(lines.slice(label + 1, label + 1 + setup.length)).toEqual(setup.map((line) => `--   ${line}`));
      expect(body).toContain("--   export API_TOKEN='s3cr3t-value'");
      expect(body).toContain("eval 'echo bye'");
      // The AppleScript itself is unchanged: the root pane still sources the file.
      expect(body).toContain(`input text "${rootSetupLine("project", ctx.launchId).replaceAll("\\", "\\\\")}" to paneRoot`);
      expect(existsSync(setupFile())).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps each shown setup line one comment line when a value holds a tab (WB L5)", () => {
    const { body } = GhosttyBackend.dryRun({ kind: "traditional", plan: planLayout() }, { ...envCtx, envVars: { T: "a\tb" } }, null, []);
    const shown = body.split("\n").filter((line) => line.includes("export T="));
    expect(shown).toEqual(["--   export T='a\\u0009b'"]);
  });
});

describe("Ghostty failure rollback (BE-M2)", () => {
  it("never closes anything when the launch reused the user's window (default mode)", async () => {
    failLaunchWith("execution error: Ghostty got an error: Can't get terminal 1. (-1728)");
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, ctx)).rejects.toThrow("Failed to execute workspace script");
    expect(rollbackCalls()).toEqual([]);
    expect(mockExecFileSync.mock.calls.some((call) => String(call[2]?.input).includes("close front window"))).toBe(false);
  });

  it("closes exactly the window a --new-window launch created, with a bounded osascript", async () => {
    failLaunchWith("execution error: Ghostty got an error: Can't split. [summon-rollback window:W-1234] (-1728)");
    const rejection = GhosttyBackend.launch({ kind: "traditional", plan: planLayout({ newWindow: true }) }, ctx);
    await expect(rejection).rejects.toThrow("Failed to execute workspace script: Ghostty got an error: Can't split. (-1728). Check that");
    const calls = rollbackCalls();
    expect(calls).toHaveLength(1);
    const [bin, args, opts] = calls[0]!;
    expect(bin).toBe("osascript");
    expect(args).toEqual([]);
    expect(opts.input).toContain('if (id of w as text) is "W-1234" then');
    expect(opts.input).toContain("set w to window id (windowId as text)");
    expect(opts.input).not.toMatch(/\b(in|of) (windows|tabs)\b/);
    expect(opts.input).toContain("close window w");
    expect(opts.input).not.toContain("close tab");
    expect(opts.timeout).toBe(5_000);
    expect(opts.killSignal).toBe("SIGKILL");
    // The internal mark never reaches the user.
    expect(stderrText()).not.toContain("summon-rollback");
  });

  it("closes only the tab a --new-tab launch created, never its window", async () => {
    failLaunchWith("execution error: Ghostty got an error: Can't split. [summon-rollback tab:T-99] (-1728)");
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout({ newTab: true }) }, ctx)).rejects.toThrow("Failed to execute workspace script");
    const calls = rollbackCalls();
    expect(calls).toHaveLength(1);
    expect(calls[0]![2].input).toContain('if (id of t as text) is "T-99" then');
    expect(calls[0]![2].input).toContain("close tab t");
    // By position, a window that comes forward between the check and the close would lose its own tab.
    expect(calls[0]![2].input).toContain("set t to tab id (tabId as text) of w");
    expect(calls[0]![2].input).not.toMatch(/\b(in|of) (windows|tabs)\b/);
    expect(calls[0]![2].input).not.toContain("close window");
  });

  it.each([
    ["no container was recorded (open not verified)", "execution error: boom [summon-rollback ] (-2700)"],
    ["the recorded id has unexpected characters", 'execution error: boom [summon-rollback window:a"b] (-2700)'],
    ["access was denied before the container opened", "execution error: System Events got an error: osascript is not allowed assistive access. (-25211)"],
    ["the error carries no mark (failure before the container opened)", "execution error: System Events got an error: boom (-2700)"],
  ])("skips the rollback when %s", async (_label, stderr) => {
    failLaunchWith(stderr);
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout({ newWindow: true }) }, ctx)).rejects.toThrow("Failed to execute workspace script");
    expect(rollbackCalls()).toEqual([]);
  });

  it("access that is denied after the window opened closes the window and still names the permission", async () => {
    failLaunchWith("execution error: System Events got an error: osascript is not allowed assistive access. [summon-rollback window:W-1] (-25211)");
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout({ newWindow: true }) }, ctx)).rejects.toThrow("Accessibility permission is required");
    expect(rollbackCalls()).toHaveLength(1);
  });

  it("the tree launch path rolls back the same way", async () => {
    failLaunchWith("execution error: x [summon-rollback window:W-7] (-1728)");
    const { buildTreePlan } = await import("../../tree.js");
    const plan = buildTreePlan({ type: "pane", name: "editor", command: "nvim" }, { newWindow: true });
    await expect(GhosttyBackend.launch({ kind: "tree", plan }, ctx)).rejects.toThrow("Failed to execute workspace script");
    expect(rollbackCalls()).toHaveLength(1);
  });

  it("closeCreatedContainer is best effort: a failing or hanging osascript never throws", () => {
    mockExecFileSync.mockImplementation(() => { throw Object.assign(new Error("spawnSync osascript ETIMEDOUT"), { code: "ETIMEDOUT" }); });
    expect(() => closeCreatedContainer({ kind: "window", id: "W-1" })).not.toThrow();
  });
});
