import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// BE-M2 / PE-L3: Ghostty failure rollback closes only the window or tab the script created.
const mockExecFileSync = vi.fn();
vi.mock("node:child_process", () => ({
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
}));
vi.mock("../../launch-guards.js", async (original) => ({
  ...(await original<typeof import("../../launch-guards.js")>()),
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

describe("root pane setup script (SE-M2)", () => {
  const setupFile = () => launchArtifactPaths("project", ctx.launchId).setup;
  const envCtx: BackendLaunchContext = { ...ctx, envVars: { API_TOKEN: "s3cr3t-value" }, onStop: "echo bye" };
  afterEach(() => rmSync(setupFile(), { force: true }));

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

  // WB L1: Ctrl+C reaches osascript and Summon (one process group). Node then ends execFileSync with the child's signal;
  // the launch removes the file, then ends the process with that signal (the probe of record: a child killed by SIGINT
  // throws with `signal: "SIGINT"` and no `code`, and re-raising after the listeners are gone exits 130).
  it.each(["SIGINT", "SIGTERM"] as const)("is removed when %s interrupts the script, and the signal then ends the process", async (signal) => {
    await new Promise((resolve) => setImmediate(resolve)); // earlier launches release their listeners one turn later
    const before = { int: process.listenerCount("SIGINT"), term: process.listenerCount("SIGTERM") };
    let guarded: { int: number; term: number } | undefined;
    mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) {
        guarded = { int: process.listenerCount("SIGINT"), term: process.listenerCount("SIGTERM") };
        throw Object.assign(new Error("Command failed: osascript"), { signal, status: null });
      }
      return "";
    });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try {
      await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow(/interrupted/);
      expect(existsSync(setupFile())).toBe(false);
      expect(kill.mock.calls).toEqual([[process.pid, signal]]);
      // While the script ran, Summon held both signals, so Node waits for the script instead of dying before the cleanup.
      expect(guarded).toEqual({ int: before.int + 1, term: before.term + 1 });
      // An interrupt is not a failure: no Ghostty hints, no rollback.
      expect(stderrText()).not.toContain("Is Ghostty running?");
      expect(stderrText()).not.toContain("failed to execute workspace script");
      expect(rollbackCalls()).toEqual([]);
    } finally {
      kill.mockRestore();
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect({ int: process.listenerCount("SIGINT"), term: process.listenerCount("SIGTERM") }).toEqual(before);
  });

  it("a signal held during a script that succeeded still ends the process, and the file stays for the shell", async () => {
    await new Promise((resolve) => setImmediate(resolve));
    const before = process.listenerCount("SIGTERM");
    mockExecFileSync.mockImplementation(() => "");
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try {
      await GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx);
      // A `kill <summon pid>` during the run is delivered once the script returns.
      process.emit("SIGTERM", "SIGTERM");
      expect(kill.mock.calls).toEqual([[process.pid, "SIGTERM"]]);
      expect(existsSync(setupFile())).toBe(true);
    } finally {
      kill.mockRestore();
    }
    await new Promise((resolve) => setImmediate(resolve));
    expect(process.listenerCount("SIGTERM")).toBe(before);
  });

  it("a timeout is still a failure, not an interrupt", async () => {
    mockExecFileSync.mockImplementation((_bin: string, _args: string[], opts?: { input?: string }) => {
      if (opts?.input?.includes("new surface configuration")) throw Object.assign(new Error("spawnSync osascript ETIMEDOUT"), { code: "ETIMEDOUT", signal: "SIGTERM" });
      return "";
    });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    try {
      await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout() }, envCtx)).rejects.toThrow("Ghostty did not respond within 30 seconds");
      expect(existsSync(setupFile())).toBe(false);
      expect(kill).not.toHaveBeenCalled();
    } finally {
      kill.mockRestore();
    }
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
    await expect(rejection).rejects.toThrow("Failed to execute workspace script: Command failed: osascript\nexecution error: Ghostty got an error: Can't split. (-1728)");
    const calls = rollbackCalls();
    expect(calls).toHaveLength(1);
    const [bin, args, opts] = calls[0]!;
    expect(bin).toBe("osascript");
    expect(args).toEqual([]);
    expect(opts.input).toContain('if (id of w as text) is "W-1234" then');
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
    expect(calls[0]![2].input).not.toContain("close window");
  });

  it.each([
    ["no container was recorded (open not verified)", "execution error: boom [summon-rollback ] (-2700)"],
    ["the recorded id has unexpected characters", 'execution error: boom [summon-rollback window:a"b] (-2700)'],
    ["the error is an accessibility denial", "execution error: System Events got an error: osascript is not allowed assistive access. [summon-rollback window:W-1] (-1719)"],
    ["the error carries no mark (failure before the container opened)", "execution error: System Events got an error: boom (-2700)"],
  ])("skips the rollback when %s", async (_label, stderr) => {
    failLaunchWith(stderr);
    await expect(GhosttyBackend.launch({ kind: "traditional", plan: planLayout({ newWindow: true }) }, ctx)).rejects.toThrow("Failed to execute workspace script");
    expect(rollbackCalls()).toEqual([]);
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
