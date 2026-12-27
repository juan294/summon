import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const fixture = vi.hoisted(() => ({
  home: "",
  exec: vi.fn(),
  failStatusWrite: false,
}));
vi.mock("node:os", async (original) => ({
  ...((await original()) as typeof import("node:os")),
  homedir: () => fixture.home,
}));
vi.mock("node:fs", async (original) => {
  const actual = (await original()) as typeof import("node:fs");
  return {
    ...actual,
    renameSync: (
      from: import("node:fs").PathLike,
      to: import("node:fs").PathLike,
    ) => {
      if (fixture.failStatusWrite && String(to).endsWith("/demo.json"))
        throw new Error("fixture rename denied");
      return actual.renameSync(from, to);
    },
    existsSync: (file: import("node:fs").PathLike) =>
      String(file) === "/Applications/Ghostty.app" ||
      String(file) === "/Applications/Ghostty.app/Contents/MacOS/ghostty" ||
      actual.existsSync(file),
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) =>
      String(args[0]).endsWith("Ghostty.sdef")
        ? '<class name="terminal"><property name="id"/><property name="pid"/><property name="tty"/><property name="name override" access="rw"/></class><class name="tab"><property name="name override" access="rw"/></class>'
        : actual.readFileSync(...args),
  };
});
vi.mock("node:child_process", async (original) => {
  // R2 K4: the Ghostty launch script runs through execFile; it answers through fixture.exec, so a launch here never
  // reaches the real osascript.
  const { execFileFromSync } = await import("../fixtures/exec-file-from-sync.js");
  return {
    ...((await original()) as typeof import("node:child_process")),
    execFileSync: fixture.exec,
    execFile: execFileFromSync((...args) => fixture.exec(...args)),
  };
});
// AR-M3: the real reader runs; the spy only records how each command reads (W3-S C: the command reads the record file
// once and resolves that record, so the spy records the project and any read options).
const readStatusSpy = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../status.js", async (original) => {
  const actual = (await original()) as typeof import("../status.js");
  return { ...actual, resolveRecordStatus: (...args: Parameters<typeof actual.resolveRecordStatus>) => { readStatusSpy.calls.push([args[0], ...args.slice(2)]); return actual.resolveRecordStatus(...args); } };
});
// The Rex binary is pinned; every rex call goes through fixture.exec like osascript does.
vi.mock("../backends/rex/cli.js", async (original) => ({
  ...((await original()) as typeof import("../backends/rex/cli.js")),
  discoverRex: () => ({ path: "/mock/rex", searched: ["PATH"] }),
}));
fixture.home = mkdtempSync(join(tmpdir(), "summon-workspace-test-"));
const { writeStatus } = await import("../status-record.js");
const { launchArtifactPaths, writeLaunchManifest } = await import("../launch-identity.js");
const { readStatus } = await import("../status.js");
const { focusWorkspace } = await import("../workspace-focus.js");
const { launch } = await import("../launcher.js");
const { handleFocusCommand, handleInspectCommand, handleTitleCommand } =
  await import("./workspace.js");
const { STATUS_DIR } = await import("../paths.js");
const id = "00000000-0000-4000-8000-000000000001";
const native = {
  rootTerminalId: id,
  panes: [{ name: "editor", terminalId: id }],
};
const base = {
  project: "demo",
  directory: "/tmp/demo",
  pid: process.pid,
  startedAt: new Date().toISOString(),
  layout: "minimal",
  panes: ["editor"],
  source: "summon" as const,
  version: 1 as const,
};
const context = (args: string[], values = {}) => ({
  parsed: { values, positionals: [], args },
  values,
  args,
  subcommand: "inspect",
  overrides: {},
});
function seed(withNative = true) {
  writeStatus({ ...base, ...(withNative ? { native } : {}) });
  mkdirSync(STATUS_DIR, { recursive: true });
  writeFileSync(join(STATUS_DIR, "demo.active"), "");
  writeFileSync(join(STATUS_DIR, "demo.pid"), String(process.pid));
}
beforeEach(() => {
  rmSync(STATUS_DIR, { recursive: true, force: true });
  fixture.exec.mockReset();
  fixture.failStatusWrite = false;
});
afterAll(() => rmSync(fixture.home, { recursive: true, force: true }));
describe("workspace commands with real status fixtures", () => {
  it("P2-missing-identity makes legacy focus unavailable without native calls", () => {
    seed(false);
    // AR-M2: a legacy record (no `backend` field) still goes to Ghostty and keeps its Ghostty wording.
    expect(focusWorkspace("demo")).toMatchObject({ kind: "unavailable", reason: expect.stringContaining("Exact native identity is unavailable. Select in Ghostty") });
    expect(focusWorkspace("demo")).not.toMatchObject({ reason: expect.stringContaining("never launched") });
    expect(fixture.exec).not.toHaveBeenCalled();
  });
  it("P2-identical-cwd-title selects stored root UUID; unknown selector lists valid names", () => {
    seed();
    fixture.exec.mockReturnValue(
      JSON.stringify({ focused: true, terminalId: id }),
    );
    expect(focusWorkspace("demo")).toEqual({ kind: "focused", terminalId: id });
    expect(focusWorkspace("demo", "absent")).toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("editor"),
    });
    expect(fixture.exec).toHaveBeenCalledTimes(1);
  });
  it("P2-observation-failure/read-only inspection preserves shell liveness and files", async () => {
    seed();
    const before = readFileSync(join(STATUS_DIR, "demo.json"), "utf8");
    const files = readdirSync(STATUS_DIR);
    fixture.exec.mockReturnValue(
      JSON.stringify([
        {
          terminalId: id,
          pid: 0,
          tty: "",
          title: 'quotes"\n\t🦊',
          directory: "/tmp/demo",
          tabId: id,
          windowId: id,
          focused: false,
        },
      ]),
    );
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    readStatusSpy.calls.length = 0;
    await handleInspectCommand(context(["demo"], { json: true }));
    // AR-M3: inspect reads with reconciliation, as every status read did before the reader split.
    expect(readStatusSpy.calls).toEqual([["demo", { onChange: expect.any(Function) }]]);
    const result = JSON.parse(String(out.mock.calls[0]![0]));
    expect(result.state).toBe("active");
    expect(result.panes[0]).toMatchObject({
      pid: null,
      tty: null,
      title: 'quotes"\n\t🦊',
      availability: "available",
    });
    expect(readStatus("demo")?.state).toBe("active");
    expect(readFileSync(join(STATUS_DIR, "demo.json"), "utf8")).toBe(before);
    expect(readdirSync(STATUS_DIR)).toEqual(files);
    out.mockRestore();
  });
  it("P2-missing-identity emits structured unavailable JSON and exit2", async () => {
    seed(false);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const fail = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit2");
    });
    await expect(
      handleInspectCommand(context(["demo"], { json: true })),
    ).rejects.toThrow("exit2");
    expect(JSON.parse(String(out.mock.calls[0]![0]))).toMatchObject({
      availability: "unavailable",
      reason: expect.stringContaining("relaunch"),
    });
    expect(exit).toHaveBeenCalledWith(2);
    expect(fixture.exec).not.toHaveBeenCalled();
    exit.mockRestore();
    out.mockRestore();
    fail.mockRestore();
  });
  // UX-M3: a name with no record that is not registered gets the closest registered names; the exit code stays 2.
  it("focus, inspect and title on an unknown name suggest registered projects on stderr and still exit 2", async () => {
    const configDir = join(fixture.home, ".config", "summon");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\n");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    try {
      for (const run of [
        () => handleFocusCommand(context(["chpaa"])),
        () => handleInspectCommand(context(["chpaa"], { json: true })),
        () => handleTitleCommand(context(["chpaa"])),
      ]) {
        stderr.mockClear();
        await expect(run()).rejects.toThrow("exit:2");
        const lines = stderr.mock.calls.map((c) => String(c[0]));
        expect(lines.at(-1)).toBe("Did you mean: chapa?\n");
      }
      // A name with a record is never second-guessed.
      seed(false);
      stderr.mockClear();
      await expect(handleFocusCommand(context(["demo"]))).rejects.toThrow("exit:2");
      expect(stderr.mock.calls.map((c) => String(c[0])).join("")).not.toContain("Did you mean");
      expect(fixture.exec).not.toHaveBeenCalled();
    } finally {
      rmSync(join(configDir, "projects"), { force: true });
      stderr.mockRestore();
      out.mockRestore();
      exit.mockRestore();
    }
  });
  // AR-M2: no record at all is one backend-neutral message before any backend is chosen; a Rex user never sees Ghostty advice.
  it("focus, inspect and title without any record print one backend-neutral never-launched message and exit 2", async () => {
    vi.stubEnv("TERM_PROGRAM", "rex");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const message = "[ghost] was never launched: Summon has no workspace record for it.";
    try {
      for (const run of [
        () => handleFocusCommand(context(["ghost"])),
        () => handleInspectCommand(context(["ghost"])),
        () => handleTitleCommand(context(["ghost"])),
        () => handleTitleCommand(context(["ghost", "editor"], { set: "x" })),
      ]) {
        stderr.mockClear();
        out.mockClear();
        await expect(run()).rejects.toThrow("exit:2");
        const text = stderr.mock.calls.map((c) => String(c[0])).join("");
        expect(text).toContain(message);
        expect(text).not.toMatch(/Ghostty|native identity|Rex app/);
        expect(out).not.toHaveBeenCalled();
      }
      // --json keeps inspect's no-record shape; only the reason is neutral.
      out.mockClear();
      await expect(handleInspectCommand(context(["ghost"], { json: true }))).rejects.toThrow("exit:2");
      expect(JSON.parse(String(out.mock.calls[0]![0]))).toEqual({ project: "ghost", state: "stopped", availability: "unavailable", reason: message, panes: [] });
      expect(focusWorkspace("ghost")).toEqual({ kind: "unavailable", code: "missing", reason: message });
      expect(fixture.exec).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      out.mockRestore();
      exit.mockRestore();
      vi.unstubAllEnvs();
    }
  });
  // AR-M2 review D2: a launch whose answer was lost left a manifest but no record; it was launched, just not verified.
  it("without a record but with an unverified launch, focus, inspect and title point to status and clean --orphans", async () => {
    writeLaunchManifest({ version: 1, launchId: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", project: "ghost", directory: "/tmp/ghost", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: "unix:///tmp/rex.sock", startedAt: "2026-10-29T08:00:00.000Z" });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const message = "[ghost] has no workspace record; an earlier launch is unverified. summon status lists it; summon clean ghost --orphans reviews it.";
    try {
      for (const run of [
        () => handleFocusCommand(context(["ghost"])),
        () => handleInspectCommand(context(["ghost"])),
        () => handleTitleCommand(context(["ghost"])),
      ]) {
        stderr.mockClear();
        await expect(run()).rejects.toThrow("exit:2");
        const text = stderr.mock.calls.map((c) => String(c[0])).join("");
        expect(text).toContain(message);
        expect(text).not.toContain("never launched");
      }
      out.mockClear();
      await expect(handleInspectCommand(context(["ghost"], { json: true }))).rejects.toThrow("exit:2");
      expect(JSON.parse(String(out.mock.calls[0]![0]))).toMatchObject({ project: "ghost", state: "stopped", availability: "unavailable", reason: message, panes: [] });
      expect(fixture.exec).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      out.mockRestore();
      exit.mockRestore();
    }
  });
  // BE-L1 follow-up: a record file that exists but does not parse is not "never launched"; the fix is the replace hint.
  it("with an unreadable record, focus, inspect and title name the record and its fix, suggest nothing and exit 2", async () => {
    const configDir = join(fixture.home, ".config", "summon");
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, "projects"), "chapa=/tmp/chapa\n");
    mkdirSync(STATUS_DIR, { recursive: true });
    // The JSON parses, the shape check refuses it (no number pid), and its directory still gives the hint.
    writeFileSync(join(STATUS_DIR, "chpaa.json"), JSON.stringify({ ...base, project: "chpaa", directory: "/tmp/chpaa", pid: "x" }));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    const message = "[chpaa] could not be verified: record unreadable; run summon '/tmp/chpaa' to replace it.";
    try {
      for (const run of [
        () => handleFocusCommand(context(["chpaa"])),
        () => handleInspectCommand(context(["chpaa"])),
        () => handleTitleCommand(context(["chpaa"])),
        () => handleTitleCommand(context(["chpaa", "editor"], { set: "x" })),
      ]) {
        stderr.mockClear();
        out.mockClear();
        await expect(run()).rejects.toThrow("exit:2");
        const text = stderr.mock.calls.map((c) => String(c[0])).join("");
        expect(text).toBe(`summon: error: ${message}\n`);
        expect(out).not.toHaveBeenCalled();
      }
      // --json: the state a status read gives the row (`unknown`), with the same reason; still valid JSON.
      out.mockClear();
      stderr.mockClear();
      await expect(handleInspectCommand(context(["chpaa"], { json: true }))).rejects.toThrow("exit:2");
      expect(JSON.parse(String(out.mock.calls[0]![0]))).toEqual({ project: "chpaa", state: "unknown", availability: "unavailable", reason: message, panes: [] });
      expect(stderr).not.toHaveBeenCalled();
      expect(focusWorkspace("chpaa")).toEqual({ kind: "unavailable", code: "unavailable", reason: message });
      // A file that is not JSON has no directory: the hint names the project.
      writeFileSync(join(STATUS_DIR, "chpaa.json"), "{");
      expect(focusWorkspace("chpaa")).toMatchObject({ reason: "[chpaa] could not be verified: record unreadable; launch chpaa again to replace it." });
      expect(fixture.exec).not.toHaveBeenCalled();
    } finally {
      rmSync(join(configDir, "projects"), { force: true });
      stderr.mockRestore();
      out.mockRestore();
      exit.mockRestore();
    }
  });
  // W3-S C: focus, inspect and title read the record file once, so a record from a newer Summon warns once, not twice.
  it("with a record from a newer Summon, focus, inspect and title warn once and give the unreadable reason", async () => {
    mkdirSync(STATUS_DIR, { recursive: true });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    try {
      // A project each: a warning is printed once in a process, and each command is a process of its own.
      for (const [project, run] of [["focused", handleFocusCommand], ["inspected", handleInspectCommand], ["titled", handleTitleCommand]] as const) {
        const file = join(STATUS_DIR, `${project}.json`);
        writeFileSync(file, JSON.stringify({ ...base, project, directory: "/tmp/future", version: 2 }));
        stderr.mockClear();
        await expect(run(context([project]))).rejects.toThrow("exit:2");
        expect(stderr.mock.calls.map((c) => String(c[0])).join("")).toBe(
          `summon: warning: ${file} was written by a newer summon; upgrade to read it\n` +
          `summon: error: [${project}] could not be verified: record unreadable; run summon '/tmp/future' to replace it.\n`,
        );
      }
    } finally {
      stderr.mockRestore();
      out.mockRestore();
      exit.mockRestore();
    }
  });
  it("focus handler reports confirmed success only", async () => {
    seed();
    fixture.exec.mockReturnValue(
      JSON.stringify({ focused: true, terminalId: id }),
    );
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleFocusCommand(context(["demo"]));
    expect(out).toHaveBeenCalledWith(expect.stringContaining("Focused"));
    out.mockRestore();
  });
  it("P2-R2 failed status replacement invalidates prior native targeting but preserves shell sidecars", async () => {
    seed();
    const projectDir = join(fixture.home, "demo");
    mkdirSync(projectDir, { recursive: true });
    fixture.failStatusWrite = true;
    fixture.exec.mockImplementation(
      (bin: string, args: string[], options?: { input?: string }) =>
        bin === "/usr/bin/which"
          ? "/usr/bin/true\n"
          : options?.input
            ? `SUMMON_NATIVE_V1\n${id}\n00000000-0000-4000-8000-000000000002\n`
            : "",
    );
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);
    await expect(
      launch(projectDir, {
        editor: "true",
        sidebar: "",
        panes: "1",
        shell: "false",
        "auto-resize": "false",
        clean: "false",
        "no-project-config": "true",
      }),
    ).resolves.toBe("launched");
    expect(readStatus("demo")).toBeNull();
    expect(readFileSync(join(STATUS_DIR, "demo.pid"), "utf8")).toBe(
      String(process.pid),
    );
    expect(readFileSync(join(STATUS_DIR, "demo.active"), "utf8")).toBe("");
    expect(focusWorkspace("demo").kind).toBe("unavailable");
    expect(stderr).toHaveBeenCalledWith(
      expect.stringContaining("status could not be saved"),
    );
    stderr.mockRestore();
    stdout.mockRestore();
  });
  it("validates usage/project before native calls", async () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("usage");
    });
    const err = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    for (const args of [[], ["../x"], ["demo", "pane", "extra"]])
      await expect(handleFocusCommand(context(args))).rejects.toThrow("usage");
    expect(fixture.exec).not.toHaveBeenCalled();
    exit.mockRestore();
    err.mockRestore();
  });
});


describe("P4 title handler real status fixtures", () => {
  it("reads default tab and targets explicit pane without changing status keys", async () => {
    seed();
    const before = readFileSync(join(STATUS_DIR, "demo.json"), "utf8");
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    fixture.exec.mockReturnValue(
      JSON.stringify({
        found: true,
        terminalId: id,
        scope: "tab",
        override: "existing\n\u202e🦊",
      }),
    );
    readStatusSpy.calls.length = 0;
    await handleTitleCommand(context(["demo"]));
    // AR-M3: title reads with reconciliation, as every status read did before the reader split.
    expect(readStatusSpy.calls).toEqual([["demo", { onChange: expect.any(Function) }]]);
    expect(fixture.exec.mock.calls[0]![2].input).not.toMatch(
      /\bactivate\b|set name override/,
    );
    expect(out.mock.calls.flat().join("")).toContain("\\u000a");
    expect(out.mock.calls.flat().join("")).toContain("\\u202e");
    fixture.exec.mockReturnValue(
      JSON.stringify({
        found: true,
        terminalId: id,
        scope: "pane",
        override: "new 🦊",
      }),
    );
    await handleTitleCommand(context(["demo", "editor"], { set: "new 🦊" }));
    expect(fixture.exec.mock.calls[1]![2].input).toContain(
      "set titleTarget to p",
    );
    fixture.exec.mockReturnValue(
      JSON.stringify({
        found: true,
        terminalId: id,
        scope: "tab",
        override: "",
      }),
    );
    await handleTitleCommand(context(["demo"], { reset: true }));
    expect(out).toHaveBeenCalledWith(
      expect.stringContaining("no title override"),
    );
    expect(readFileSync(join(STATUS_DIR, "demo.json"), "utf8")).toBe(before);
    out.mockRestore();
  });
  it("invalid/conflicting title options fail before native IO", async () => {
    seed();
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("usage");
    });
    const err = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    for (const values of [
      { set: "", reset: true },
      { set: "" },
      { set: "bad\n" },
      { set: "🦊".repeat(257) },
    ])
      await expect(
        handleTitleCommand(context(["demo"], values)),
      ).rejects.toThrow("usage");
    expect(fixture.exec).not.toHaveBeenCalled();
    exit.mockRestore();
    err.mockRestore();
  });
  it("unknown mutation output exits2 with readback guidance and no retry", async () => {
    seed();
    fixture.exec.mockImplementation(() => {
      throw Object.assign(new Error("timeout"), { code: "ETIMEDOUT" });
    });
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit2");
    });
    const err = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    await expect(
      handleTitleCommand(context(["demo"], { set: "new" })),
    ).rejects.toThrow("exit2");
    expect(exit).toHaveBeenCalledWith(2);
    expect(fixture.exec).toHaveBeenCalledTimes(1);
    expect(err.mock.calls.flat().join("")).toContain("unknown");
    exit.mockRestore();
    err.mockRestore();
  });
});

describe("P4 detach command real generator", () => {
  it("prints an opt-in snippet only after supported action evidence", async () => {
    const { handleKeybindingsCommand } = await import("./setup.js");
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    fixture.exec.mockReturnValue("move_tab_to_new_window\n");
    await handleKeybindingsCommand({ ...context([], { "detach-tab": true }), overrides: { "no-project-config": "true" } });
    expect(out.mock.calls.flat().join("")).toContain(
      "summon-nav:n = move_tab_to_new_window",
    );
    expect(fixture.exec).toHaveBeenCalledTimes(1);
    out.mockRestore();
  });
  it("unsupported action prints no partial stdout and exits2", async () => {
    const { handleKeybindingsCommand } = await import("./setup.js");
    const out = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(() => true);
    const exit = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("exit2");
    });
    fixture.exec.mockReturnValue("set_tab_title\n");
    await expect(
      handleKeybindingsCommand({ ...context([], { "detach-tab": true }), overrides: { "no-project-config": "true" } }),
    ).rejects.toThrow("exit2");
    expect(out).not.toHaveBeenCalled();
    expect(exit).toHaveBeenCalledWith(2);
    out.mockRestore();
    err.mockRestore();
    exit.mockRestore();
  });
});

describe("workspace commands under Rex (plan P10, Phase 4)", () => {
  const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
  const WINDOW = "window:0000aaaa-0000-0000-0000-000000000002";
  const block = (n: number) => `block:0000aaaa-0000-0000-0000-0000000000${String(n).padStart(2, "0")}`;
  // Full preset: display order differs from the block order the server assigned (paneOrder).
  const PANES = ["editor", "sidebar", "editor-2", "right-1", "shell"];
  const BLOCKS = [
    { name: "editor", blockId: block(1), label: "editor · vim" },
    { name: "editor-2", blockId: block(2), label: "editor · vim" },
    { name: "right-1", blockId: block(3), label: "editor · vim" },
    { name: "shell", blockId: block(4), label: "shell" },
    { name: "sidebar", blockId: block(5), label: "sidebar · lazygit" },
  ];
  const rex = { server: "unix:///tmp/rex.sock", hostId: "host-1", sessionId: SESSION, windowId: WINDOW, rootBlockId: block(1), blocks: BLOCKS };
  function seedRex(blocks = BLOCKS, { running = true } = {}) {
    const launchId = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
    writeStatus({ ...base, panes: PANES, launchId, backend: "rex", rex: { ...rex, blocks } });
    // The root pane's receipt, and the running launch's markers (D6 reads the receipt without them as restored).
    const paths = launchArtifactPaths(base.project, launchId);
    mkdirSync(paths.dir, { recursive: true });
    writeFileSync(paths.pane("editor").file, `${SESSION}\n${block(1)}\n`);
    if (!running) return;
    writeFileSync(paths.pid, `${process.pid}\n`);
    writeFileSync(paths.active, `${launchId}\n`);
  }
  type RexAnswers = { present?: boolean; live?: string[]; unreachable?: boolean; windowLabel?: string; program?: Array<Record<string, unknown>> | null; ports?: (blockId: string) => unknown };
  function rexExec(answers: RexAnswers = {}) {
    const live = (answers.live ?? BLOCKS.map((b) => b.name)).map((name) => BLOCKS.find((b) => b.name === name)!.blockId);
    const calls: string[][] = [];
    fixture.exec.mockImplementation((bin: string, args: string[]) => {
      if (bin !== "/mock/rex") return "";
      calls.push(args);
      const sub = args.slice(args.indexOf("-S") + 2);
      if (answers.unreachable) throw Object.assign(new Error("exit 4"), { status: 4, stderr: "Error: dial unix: connect: no such file\n" });
      if (sub[0] === "ls") return JSON.stringify({ sessions: answers.present === false ? [] : [{ session_id: SESSION, label: "demo" }] });
      if (sub.includes("session.view")) return JSON.stringify({ session_id: SESSION, label: "demo", revision: 3, windows: [{ window_id: WINDOW, label: answers.windowLabel ?? "[demo]", layers: [{ layer_id: "l", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: live.map((id) => ({ block_id: id, host_id: "host-1" })) }] }] });
      if (sub[0] === "focus") return "";
      if (sub.includes("client.list")) return JSON.stringify({ clients: [{ client_id: "client:app", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app" } }] });
      if (sub.includes("session.select")) return "{}";
      if (sub[0] === "block" && sub[1] === "ls") return JSON.stringify({ blocks: live.map((id) => ({ block_id: id, label: BLOCKS.find((b) => b.blockId === id)!.label, window_id: WINDOW })) });
      if (sub[0] === "block" && sub[1] === "call" && sub.at(-1) === "program_status") return JSON.stringify({ records: answers.program === null ? null : answers.program ?? [] });
      if (sub[0] === "block" && sub[1] === "call" && sub.at(-1) === "ports") return JSON.stringify(answers.ports?.(sub[5]!) ?? { status: "ok", ports: [], processes: [] });
      if (sub[0] === "block" && sub[1] === "call") return sub.at(-1) === "title" ? JSON.stringify({ title: "vim ~/x" }) : JSON.stringify({ foreground: { pid: 4242, cwd: "/tmp/demo" }, child: { pid: 4000 } });
      if (sub.includes("session.set_block_label") || sub.includes("session.set_window_label")) return JSON.stringify({ revision: 4 });
      throw new Error(`unexpected rex call ${args.join(" ")}`);
    });
    return calls;
  }
  let exitSpy: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    exitSpy = vi.spyOn(process, "exit").mockImplementation(((code: number) => { throw new Error(`exit:${code}`); }) as never);
  });
  afterEach(() => { exitSpy.mockRestore(); });

  it("resolves focus, inspect and title through the stored spelling on a case-insensitive volume", async ({ skip }) => {
    seedRex();
    if (!existsSync(join(STATUS_DIR, "DEMO.json"))) skip();
    const calls = rexExec();
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await handleFocusCommand(context(["DEMO"]));
      expect(calls.map((args) => args.slice(args.indexOf("-S") + 2))).toContainEqual(["focus", "-s", SESSION, block(1)]);
      await handleInspectCommand(context(["DEMO"], { json: true }));
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toMatchObject({ project: "demo", state: "active", availability: "available" });
      await handleTitleCommand(context(["DEMO"]));
      expect(output).toHaveBeenLastCalledWith("[demo]");
      expect(focusWorkspace("DEMO").kind).toBe("focused");
    } finally { output.mockRestore(); }
  });

  it("refuses a registered name that differs only in letter case from the recorded project of another directory (known issue S3)", async ({ skip }) => {
    seedRex();
    if (!existsSync(join(STATUS_DIR, "DEMO.json"))) skip();
    const calls = rexExec();
    const registry = join(STATUS_DIR, "..", "projects");
    const before = existsSync(registry) ? readFileSync(registry, "utf8") : undefined;
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    const reason = `Workspace [demo] belongs to ${base.directory}. Register /elsewhere/DEMO under a different name with 'summon add <name> <path>'.`;
    try {
      writeFileSync(registry, `demo=${base.directory}\nDEMO=/elsewhere/DEMO\n`);
      for (const run of [() => handleFocusCommand(context(["DEMO"])), () => handleInspectCommand(context(["DEMO"])), () => handleTitleCommand(context(["DEMO"], { set: "x" }))]) {
        errSpy.mockClear();
        await expect(run()).rejects.toThrow("exit:2");
        expect(errSpy.mock.calls.map((c) => String(c[0]))).toEqual([`summon: error: ${reason}\n`]);
      }
      await expect(handleInspectCommand(context(["DEMO"], { json: true }))).rejects.toThrow("exit:2");
      expect(JSON.parse(String(output.mock.calls.at(-1)?.[0]))).toEqual({ project: "DEMO", state: "stopped", availability: "unavailable", reason, panes: [] });
      expect(calls).toEqual([]);
      // The same directory under both spellings is one project: its workspace is focused.
      writeFileSync(registry, `demo=${base.directory}\nDEMO=${base.directory}\n`);
      await handleFocusCommand(context(["DEMO"]));
      expect(calls.some((args) => args.includes("session.select"))).toBe(true);
    } finally {
      errSpy.mockRestore();
      output.mockRestore();
      if (before === undefined) rmSync(registry, { force: true });
      else writeFileSync(registry, before);
    }
  });

  it("focus targets the root block of an active session, then selects it in the app", async () => {
    seedRex();
    const calls = rexExec();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleFocusCommand(context(["demo"]));
    expect(logSpy).toHaveBeenCalledWith("Focused [demo]");
    logSpy.mockRestore();
    expect(calls.map((c) => c.slice(c.indexOf("-S") + 2))).toContainEqual(["focus", "-s", SESSION, block(1)]);
    expect(calls.some((c) => c.includes("session.select") && c.includes(`window_id=${WINDOW}`))).toBe(true);
  });

  it("focus notes which app shows the workspace when the newest one refused, so `summon open` keeps its launcher tab", async () => {
    seedRex();
    rexExec();
    const answer = fixture.exec.getMockImplementation()!;
    const app = (id: string, at: string) => ({ client_id: id, connected_at: at, connection_state: "connected", info: { kind: "app", label: "Mac" } });
    fixture.exec.mockImplementation((bin: string, args: string[]) => {
      if (args.includes("client.list")) return JSON.stringify({ clients: [app("client:new", "2026-10-29T09:00:00Z"), app("client:old", "2026-10-29T08:00:00Z")] });
      if (args.includes("session.select") && args.includes("client:new")) throw Object.assign(new Error("exit 1"), { status: 1, stderr: "Error: Rex.app is not accepting actions.\n" });
      return answer(bin, args);
    });
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(focusWorkspace("demo").kind).toBe("focused");
      expect(errSpy.mock.calls.map((c) => String(c[0]))).toEqual(["summon: note: Several Rex apps are connected; using Mac (client:old), not client:new (Rex.app is not accepting actions)\n"]);
    } finally { errSpy.mockRestore(); }
  });

  it("inside Rex, focus goes on to another connected app when the one attached to its session refuses (charter F1 of v2.3.6)", async () => {
    seedRex();
    rexExec();
    const answer = fixture.exec.getMockImplementation()!;
    const app = (id: string, at: string, sessions: string[] = []) => ({ client_id: id, connected_at: at, connection_state: "connected", info: { kind: "app", label: "Mac" }, session_ids: sessions });
    const selected: string[] = [];
    fixture.exec.mockImplementation((bin: string, args: string[]) => {
      if (args.includes("client.list")) return JSON.stringify({ clients: [app("client:other", "2026-10-29T09:00:00Z"), app("client:mine", "2026-10-29T08:00:00Z", ["session:caller"])] });
      if (args.includes("session.select")) selected.push(args[args.indexOf("-C") + 1]!);
      if (args.includes("session.select") && args.includes("client:mine")) throw Object.assign(new Error("exit 1"), { status: 1, stderr: "Error: Rex.app is not accepting actions.\n" });
      return answer(bin, args);
    });
    vi.stubEnv("TERM_PROGRAM", "rex");
    vi.stubEnv("REX_SESSION", "session:caller");
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      expect(focusWorkspace("demo").kind).toBe("focused");
      expect(selected).toEqual(["client:mine", "client:other"]);
      expect(errSpy.mock.calls.map((c) => String(c[0]))).toEqual(["summon: note: Several Rex apps are connected; using Mac (client:other), not client:mine (Rex.app is not accepting actions)\n"]);
      // The attached app takes it: no other app is asked and nothing is noted.
      selected.length = 0;
      errSpy.mockClear();
      fixture.exec.mockImplementation((bin: string, args: string[]) => {
        if (args.includes("client.list")) return JSON.stringify({ clients: [app("client:other", "2026-10-29T09:00:00Z"), app("client:mine", "2026-10-29T08:00:00Z", ["session:caller"])] });
        if (args.includes("session.select")) selected.push(args[args.indexOf("-C") + 1]!);
        return answer(bin, args);
      });
      expect(focusWorkspace("demo").kind).toBe("focused");
      expect(selected).toEqual(["client:mine"]);
      expect(errSpy).not.toHaveBeenCalled();
    } finally { errSpy.mockRestore(); vi.unstubAllEnvs(); }
  });

  it("focus by pane name maps through the record, never through display position", async () => {
    seedRex();
    const calls = rexExec();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleFocusCommand(context(["demo", "editor-2"]));
    logSpy.mockRestore();
    const focus = calls.map((c) => c.slice(c.indexOf("-S") + 2)).find((c) => c[0] === "focus")!;
    expect(focus).toEqual(["focus", "-s", SESSION, block(2)]);
    expect(PANES.indexOf("editor-2")).not.toBe(1);
  });

  it("focus on a partial session goes to the first live pane; stopped and unknown refuse with exit 2", async () => {
    seedRex();
    const calls = rexExec({ live: ["shell", "sidebar"] });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleFocusCommand(context(["demo"]));
    logSpy.mockRestore();
    expect(calls.map((c) => c.slice(c.indexOf("-S") + 2)).find((c) => c[0] === "focus")).toEqual(["focus", "-s", SESSION, block(4)]);

    rexExec({ present: false });
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await expect(handleFocusCommand(context(["demo"]))).rejects.toThrow("exit:2");
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("no longer exists in Rex");
    errSpy.mockClear();
    rexExec({ unreachable: true });
    await expect(handleFocusCommand(context(["demo"]))).rejects.toThrow("exit:2");
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("could not be verified");
    errSpy.mockRestore();
  });

  it("D6: inspect --json reports a restored workspace with its hint, available, exit 0", async () => {
    seedRex(BLOCKS, { running: false });
    rexExec();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleInspectCommand(context(["demo"], { json: true }));
    const result = JSON.parse(String(logSpy.mock.calls[0]![0]));
    expect(result).toMatchObject({ project: "demo", state: "restored", backend: "rex", availability: "available", reason: "restored by Rex after a server restart; run summon demo to restart its commands" });
  });

  it("keeps restored guidance alongside unavailable activity and the inspect retry", async () => {
    seedRex(BLOCKS, { running: false });
    rexExec({ program: null });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await handleInspectCommand(context(["demo"], { json: true }));
      const row = JSON.parse(String(log.mock.calls[0]![0]));
      expect(row).toMatchObject({ state: "restored", programUnavailable: true, availability: "available" });
      expect(row.reason).toContain("restart its commands");
      expect(row.reason).toContain("summon inspect demo");
      await handleInspectCommand(context(["demo"]));
      expect(log.mock.calls.at(-1)?.[0]).toBe(row.reason);
    } finally { log.mockRestore(); }
  });

  it("inspect prints block ids, pids and titles with the tty UNAVAILABLE and exit 0 when every recorded block is present", async () => {
    seedRex();
    rexExec();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleInspectCommand(context(["demo"], { json: true }));
    const result = JSON.parse(String(logSpy.mock.calls[0]![0]));
    expect(result).toMatchObject({ project: "demo", state: "active", backend: "rex", availability: "available" });
    expect(result.panes.map((p: Record<string, unknown>) => [p.name, p.blockId, p.pid, p.tty, p.title, p.availability])).toEqual([
      ["editor", block(1), 4242, null, "vim ~/x", "available"],
      ["sidebar", block(5), 4242, null, "vim ~/x", "available"],
      ["editor-2", block(2), 4242, null, "vim ~/x", "available"],
      ["right-1", block(3), 4242, null, "vim ~/x", "available"],
      ["shell", block(4), 4242, null, "vim ~/x", "available"],
    ]);
    logSpy.mockClear();
    await handleInspectCommand(context(["demo"]));
    const text = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("demo: active (available, Rex)");
    expect(text).toContain(`  shell  ${block(4)}  PID 4242  UNAVAILABLE  vim ~/x`);
    logSpy.mockRestore();
  });

  it("inspect lists each pane's live ports in text and JSON, escaped, and says when they are incomplete (plan 2026-11-19-rex-live-ports)", async () => {
    seedRex();
    const ports = { status: "ok", ports: [{ port: 3000, address: "127.0.0.1", protocol: "tcp", first_seen_at: "x", pid: 7 }, { port: 52206, address: "::1", protocol: "tcp", first_seen_at: "x", pid: 8 }], processes: [{ pid: 7, user_id: 501, name: "node", argv0: "node" }, { pid: 8, user_id: 501, name: "x", argv0: "evil\u001b[2J" }] };
    rexExec({ ports: (id) => (id === block(1) ? ports : id === block(4) ? { ...ports, status: "partial", ports: [] } : undefined) });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleInspectCommand(context(["demo"], { json: true }));
    const result = JSON.parse(String(logSpy.mock.calls[0]![0]));
    expect(result.panes[0].ports).toEqual([{ port: 3000, address: "127.0.0.1", process: "node", pid: 7 }, { port: 52206, address: "::1", process: "evil\u001b[2J", pid: 8 }]);
    expect(result).toMatchObject({ availability: "available", portsStatus: "partial", portsReason: expect.stringContaining("a port may be missing") });
    logSpy.mockClear();
    await handleInspectCommand(context(["demo"]));
    const text = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain(`  editor  ${block(1)}  PID 4242  UNAVAILABLE  vim ~/x\n    ports: 3000 127.0.0.1 (node), 52206 ::1 (evil\\u001b[2J)`);
    expect(text).not.toContain("\u001b");
    expect(text).toContain("live ports: some processes could not be read; a port may be missing");
    expect(text.split("\n").filter((l) => l.startsWith("    ports:"))).toHaveLength(1);
    logSpy.mockRestore();
  });

  it("keeps the inspect retry for a failed live read when another pane is closed", async () => {
    seedRex();
    rexExec({ live: ["editor", "shell"], ports: (id) => {
      if (id === block(1)) throw Object.assign(new Error("exit 4"), { status: 4, stderr: "Error: connecting to Rex server unix:///mock/server.sock timed out after 1s" });
    } });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await expect(handleInspectCommand(context(["demo"], { json: true }))).rejects.toThrow("exit:2");
      const row = JSON.parse(String(log.mock.calls[0]![0]));
      expect(row.portsReason).toContain("editor");
      expect(row.reason).toContain("closed in Rex");
      expect(row.reason).toContain("retry with summon inspect demo");
      await expect(handleInspectCommand(context(["demo"]))).rejects.toThrow("exit:2");
      expect(log.mock.calls.at(-1)?.[0]).toBe(row.reason);
    } finally { log.mockRestore(); }
  });

  it("inspect on a partial or unknown session is unavailable with the reason and exit 2", async () => {
    seedRex();
    rexExec({ live: ["editor", "shell"] });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(handleInspectCommand(context(["demo"], { json: true }))).rejects.toThrow("exit:2");
    const partial = JSON.parse(String(logSpy.mock.calls[0]![0]));
    expect(partial).toMatchObject({ state: "active", availability: "unavailable", reason: expect.stringContaining("closed in Rex (sidebar, editor-2, right-1)") });
    logSpy.mockClear();
    rexExec({ unreachable: true });
    await expect(handleInspectCommand(context(["demo"], { json: true }))).rejects.toThrow("exit:2");
    expect(JSON.parse(String(logSpy.mock.calls[0]![0]))).toMatchObject({ state: "unknown", availability: "unavailable", reason: expect.stringContaining("could not be verified") });
    logSpy.mockRestore();
  });

  it("title reads, sets and resets pane labels and the tab (window) label through the server", async () => {
    seedRex();
    const calls = rexExec({ windowLabel: "[demo]" });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleTitleCommand(context(["demo", "shell"]));
    expect(logSpy).toHaveBeenLastCalledWith("shell");
    await handleTitleCommand(context(["demo", "shell"], { set: "logs" }));
    expect(logSpy).toHaveBeenLastCalledWith("logs");
    await handleTitleCommand(context(["demo", "shell"], { reset: true }));
    expect(logSpy).toHaveBeenLastCalledWith("shell");
    await handleTitleCommand(context(["demo"]));
    expect(logSpy).toHaveBeenLastCalledWith("[demo]");
    await handleTitleCommand(context(["demo"], { set: "work" }));
    expect(logSpy).toHaveBeenLastCalledWith("work");
    logSpy.mockRestore();
    const labels = calls.filter((c) => c.includes("session.set_block_label") || c.includes("session.set_window_label"));
    expect(labels).toHaveLength(3);
  });

  it("title on a stopped or unknown session exits 2 before any label call; inspect on a stopped session lists nothing", async () => {
    seedRex();
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    for (const answers of [{ present: false }, { unreachable: true }]) {
      const calls = rexExec(answers);
      await expect(handleTitleCommand(context(["demo", "shell"], { set: "x" }))).rejects.toThrow("exit:2");
      expect(calls.some((c) => c.includes("session.set_block_label"))).toBe(false);
    }
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("no longer exists in Rex");
    const calls = rexExec({ present: false });
    await expect(handleInspectCommand(context(["demo"], { json: true }))).rejects.toThrow("exit:2");
    expect(JSON.parse(String(logSpy.mock.calls.at(-1)![0]))).toMatchObject({ state: "stopped", availability: "unavailable", reason: expect.stringContaining("no longer exists in Rex"), panes: [] });
    expect(calls.some((c) => c.includes("block"))).toBe(false);
    errSpy.mockRestore();
    logSpy.mockRestore();
  });

  it("reports an unreadable program reply without losing a verified root", async () => {
    seedRex();
    rexExec({ program: null });
    const output = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await handleInspectCommand(context(["demo"]));
      expect(output.mock.calls.flat()).toContain("  program: ? (unavailable)");
      output.mockClear();
      await handleInspectCommand(context(["demo"], { json: true }));
      expect(JSON.parse(String(output.mock.calls[0]![0]))).toMatchObject({ programUnavailable: true, availability: "available" });
    } finally { output.mockRestore(); }
  });

  it("inspect prints the root pane's program status when its programs report one", async () => {
    seedRex();
    rexExec({ program: [{ state: "blocked", kind: "question", app: "claude", title: "Review", msg: "Continue?" }] });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleInspectCommand(context(["demo"]));
    const text = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(text).toContain("  program: blocked (question) claude Review Continue?");
    logSpy.mockClear();
    await handleInspectCommand(context(["demo"], { json: true }));
    expect(JSON.parse(String(logSpy.mock.calls[0]![0])).programStatus).toEqual({ state: "blocked", kind: "question", app: "claude", title: "Review", msg: "Continue?" });
    logSpy.mockRestore();
  });

  it("inspect prints a program status without optional fields as its state and app only", async () => {
    seedRex();
    rexExec({ program: [{ state: "working", app: "pnpm" }] });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleInspectCommand(context(["demo"]));
    expect(logSpy.mock.calls.map((c) => String(c[0]))).toContain("  program: working pnpm");
    logSpy.mockRestore();
  });

  it("inspect escapes control characters in every program status field, kind and app included", async () => {
    seedRex();
    rexExec({ program: [{ state: "blocked", kind: "question\u001b[31m", app: "claude\u0007", title: "T\u001b]0;x\u0007", msg: "m\n" }] });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleInspectCommand(context(["demo"]));
    const line = logSpy.mock.calls.map((c) => String(c[0])).find((l) => l.startsWith("  program:"))!;
    expect(line).toBe("  program: blocked (question\\u001b[31m) claude\\u0007 T\\u001b]0;x\\u0007 m\\u000a");
    logSpy.mockRestore();
  });

  it("inspect on a partial session (root closed) reports state partial with the closed panes named", async () => {
    seedRex();
    rexExec({ live: ["shell"] });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(handleInspectCommand(context(["demo"], { json: true }))).rejects.toThrow("exit:2");
    const result = JSON.parse(String(logSpy.mock.calls[0]![0]));
    expect(result).toMatchObject({ state: "partial", availability: "unavailable", reason: expect.stringContaining("closed in Rex (editor, sidebar, editor-2, right-1)") });
    expect(result.panes.find((p: Record<string, unknown>) => p.name === "shell")).toMatchObject({ availability: "available", pid: 4242 });
    logSpy.mockRestore();
  });
});

