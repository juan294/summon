import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import { createRexBackend, unknownOutcomeMessage, unreachableMessage } from "./backend.js";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as records from "../../status-record.js";
import * as launchModule from "./launch.js";
import * as launcherTab from "./launcher-tab.js";
import { STATUS_DIR } from "../../paths.js";
import * as launchIdentity from "../../launch-identity.js";
import { launchArtifactPaths, writeLaunchManifest } from "../../launch-identity.js";
import { writingRoutine } from "../../ui/output.js";
import { recoverStaleLock, withFileLockAsync } from "../../file-lock.js";
import type { RexCli } from "./cli.js";
import type { RexResult } from "./types.js";

// The Mac's last sleep is the kernel's to say: the tests give it (none, unless a test sets one), and never ask this Mac.
const kernelSleep = vi.hoisted(() => ({ last: undefined as { sleptAt: number; wokeAt: number } | undefined, total: undefined as number | undefined }));
vi.mock("../../system-sleep.js", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("../../system-sleep.js");
  return { ...actual, lastSystemSleep: () => kernelSleep.last, totalSleepMs: () => kernelSleep.total };
});

// Status records, launch files and the launch lock live in a private home (beforeLaunch reads and writes them).
const tmpHome = vi.hoisted(() => `${process.env["TMPDIR"] ?? "/tmp"}/summon-rex-backend-${process.pid}-${Date.now()}`);
vi.mock("../../paths.js", async (importOriginal) => {
  const actual = (await importOriginal()) as typeof import("../../paths.js");
  const configDir = `${tmpHome}/.config/summon`;
  return { ...actual, CONFIG_DIR: configDir, STATUS_DIR: `${configDir}/status` };
});
import type { RexBackendDeps } from "./backend.js";
import { planLayout, getPreset } from "../../layout.js";
import { buildTreePlan, parseTreeDSL, resolveTreeCommands } from "../../tree.js";
import type { BackendLaunchContext } from "../port.js";
import type { LaunchOutcome } from "./launch.js";

const CONTEXT = { ok: true as const, backend: "rex" as const, placement: "inside-rex" as const, server: "unix:///tmp/rex.sock", rexBinary: "/usr/local/bin/rex", notices: [] };
const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const IDS = {
  sessionId: "session:0000aaaa-0000-0000-0000-000000000001",
  windowId: "window:0000aaaa-0000-0000-0000-000000000002",
  rootBlockId: "block:0000aaaa-0000-0000-0000-000000000010",
  hostId: "host-1",
  blocks: [
    { name: "editor", blockId: "block:0000aaaa-0000-0000-0000-000000000010", label: "editor · vim" },
    { name: "sidebar", blockId: "block:0000aaaa-0000-0000-0000-000000000011", label: "sidebar" },
  ],
  unverified: [],
};

function ctx(overrides: Partial<BackendLaunchContext> = {}): BackendLaunchContext {
  return {
    targetDir: "/tmp/x",
    envVars: { FOO: "bar" },
    projectName: "x",
    onStop: "echo bye",
    launchId: ID,
    layoutLabel: "minimal",
    ensureAndResolve: async (cmd) => cmd,
    resolveStarship: () => "/cfg/starship.toml",
    ...overrides,
  };
}

function deps(outcome: LaunchOutcome, extra: Partial<RexBackendDeps> = {}) {
  const create = vi.fn(async (..._args: unknown[]) => outcome);
  const cli = { binary: "/usr/local/bin/rex", server: CONTEXT.server, call: vi.fn() };
  const d: RexBackendDeps = {
    cliFor: vi.fn(() => cli),
    probeWhoami: vi.fn(() => ({ answers: true as const, hostId: "host-1" })),
    createWorkspace: create,
    app: { discover: () => null, open: () => false },
    callerSession: "session:caller",
    keptSession: vi.fn(() => undefined),
    ...extra,
  };
  return { d, create, cli };
}

describe("createRexBackend", () => {
  describe("the login shell in a fresh request", () => {
    let dir: string;
    beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "summon shell ")); });
    afterEach(() => {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true });
    });

    function commands(shell: string | undefined) {
      vi.stubEnv("SHELL", shell);
      const backend = createRexBackend(CONTEXT);
      backend.checkLayout!(() => ["editor", "sidebar"]);
      vi.stubEnv("SHELL", "/bin/sh"); // A second resolution would change the request.
      const layout = { kind: "traditional" as const, plan: planLayout({ editor: "vim", ...getPreset("minimal") }) };
      const { body } = backend.dryRun(layout, ctx(), null, []);
      const { before, after } = JSON.parse(body).initial_windows[0].layout.split;
      return [before, after].map(node => node.block.options.command as string[]);
    }

    it("keeps the original executable symlink including spaces and the fish suffix for both panes", () => {
      const fish = join(dir, "fish");
      symlinkSync("/bin/zsh", fish);
      for (const command of commands(fish)) {
        expect(command.slice(-2)).toEqual([fish, "-l"]);
        expect(command.at(-3)).toContain("=set -e SUMMON_REX_STARTUP_");
      }
    });

    it("keeps the fallback for an unset, relative, missing or dangling shell", () => {
      const missing = join(dir, "missing");
      const dangling = join(dir, "dangling");
      symlinkSync(missing, dangling);
      for (const path of [undefined, "relative", missing, dangling]) {
        expect(commands(path).map(c => c.slice(-2))).toEqual([["/bin/zsh", "-l"], ["/bin/zsh", "-l"]]);
      }
    });

    it("refuses a directory and escapes a bad link's name without executing the target", () => {
      const target = join(dir, "target");
      const link = join(dir, "bad\u001bname");
      writeFileSync(target, "", { mode: 0o600 });
      symlinkSync(target, link);
      expect(() => commands(dir)).toThrow(`Cannot execute login shell ${dir}`);
      expect(() => commands(link)).toThrow("bad\\u001bname");
    });
  });

  it("refuses when a readable dead-owner lock cannot be removed, before on-start and under the lock (R1 of the v2.3.11 recheck)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "summon-rex-backend-lock-"));
    const file = join(dir, "proj.launch");
    const lock = `${file}.lock`;
    const path = vi.spyOn(records, "launchLockFile").mockReturnValue(file);
    mkdirSync(lock);
    try {
      const dead = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 });
      expect(dead.status).toBe(0);
      const token = join(lock, `${dead.pid}-${randomUUID()}.owner`);
      writeFileSync(token, "");
      chmodSync(lock, 0o555);
      const backend = createRexBackend(CONTEXT, { newWindow: true });
      const create = vi.fn(async () => {});
      const refusal = { kind: "refused", reason: `${lock} is a stale lock that cannot be removed (EACCES). Fix its permissions or remove it, then retry.` };
      expect(backend.preflight!("proj", { dryRun: true })).toEqual({ ...refusal, unlessRunning: true });
      expect(backend.preflight!("proj", { dryRun: false })).toEqual({ ...refusal, unlessRunning: true });
      expect(await backend.exclusiveLaunch!("proj", dir, create)).toEqual(refusal);
      expect(create).not.toHaveBeenCalled();
    } finally {
      path.mockRestore();
      chmodSync(lock, 0o700);
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("holds the interruptible launch lock around creation and propagates the action's own permission error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "summon-rex-backend-lock-"));
    const path = vi.spyOn(records, "launchLockFile").mockReturnValue(join(dir, "proj.launch"));
    const denied = Object.assign(new Error("could not write manifest"), { code: "EACCES" });
    const before = process.listenerCount("SIGINT");
    let held = false;
    try {
      const backend = createRexBackend(CONTEXT, { newWindow: true });
      await expect(backend.exclusiveLaunch!("proj", dir, async () => {
        held = process.listenerCount("SIGINT") === before + 1;
        throw denied;
      })).rejects.toBe(denied);
      expect(held).toBe(true);
      expect(process.listenerCount("SIGINT")).toBe(before);
    } finally {
      path.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("probes the server, writes a manifest with the display panes and hands the request to createWorkspace", async () => {
    const { d, create, cli } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: ["Several Rex apps are connected; using a"] });
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const plan = planLayout({ editor: "vim", ...getPreset("minimal") });
    const result = await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan }, ctx());
    expect(d.probeWhoami).toHaveBeenCalledWith("/usr/local/bin/rex", "unix:///tmp/rex.sock");
    expect(d.cliFor).toHaveBeenCalledWith("/usr/local/bin/rex", "unix:///tmp/rex.sock");
    const [manifest, request, context] = create.mock.calls[0]! as unknown as [Record<string, unknown>, Record<string, unknown>, Record<string, unknown>];
    expect(manifest).toMatchObject({ version: 1, launchId: ID, project: "x", directory: "/tmp/x", layout: "minimal", panes: ["editor", "sidebar"], paneOrder: ["editor", "sidebar"], backend: "rex", server: "unix:///tmp/rex.sock" });
    expect(manifest["blockLabels"]).toEqual({ editor: "editor · vim", sidebar: "sidebar · lazygit" });
    expect(request["label"]).toBe("x");
    expect(JSON.stringify(request)).toContain('--layout \\"minimal\\"');
    expect(JSON.stringify(request)).toContain("STARSHIP_CONFIG=/cfg/starship.toml");
    expect(context).toMatchObject({ cli, hostId: "host-1", callerSession: "session:caller", newWindow: false, app: d.app });
    expect(result).toEqual({ backend: "rex", rex: { server: "unix:///tmp/rex.sock", hostId: "host-1", sessionId: IDS.sessionId, windowId: IDS.windowId, rootBlockId: IDS.rootBlockId, blocks: IDS.blocks } });
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("summon: note: Several Rex apps are connected");
    expect(outSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("Workspace [x] created in Rex.");
    errSpy.mockRestore();
    outSpy.mockRestore();
  });

  it("UX-H1: a config new-window=true (plan.newWindow without the flag) is not --new-window under Rex: no notice, no kept-session lookup", async () => {
    const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
    const plan = planLayout({ editor: "vim", ...getPreset("minimal") });
    plan.newWindow = true;
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan }, ctx());
    outSpy.mockRestore();
    expect((create.mock.calls[0]! as unknown as [unknown, unknown, Record<string, unknown>])[2]["newWindow"]).toBe(false);
    expect(d.keptSession).not.toHaveBeenCalled();
  });

  it("names only the display panes in the manifest (sidebar without a command stays in paneOrder) and forwards --new-window", async () => {
    const editorOnly = { ...IDS, blocks: [IDS.blocks[0]!] };
    const { d, create } = deps({ kind: "created-unselected", ids: editorOnly, notices: [] }, { newWindow: true });
    const plan = planLayout({ editor: "vim", ...getPreset("minimal") });
    plan.sidebarCommand = "";
    plan.newWindow = true;
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const result = await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan }, ctx());
    outSpy.mockRestore();
    // createWorkspace applies the display-pane policy to the ids; the adapter records them as given.
    expect(result.backend === "rex" ? result.rex?.blocks.map((b) => b.name) : undefined).toEqual(["editor"]);
    const [manifest, , context] = create.mock.calls[0]! as unknown as [Record<string, unknown>, unknown, Record<string, unknown>];
    expect(manifest["panes"]).toEqual(["editor"]);
    expect(manifest["paneOrder"]).toEqual(["editor", "sidebar"]);
    expect(context["newWindow"]).toBe(true);
  });

  it("--new-window says once, after the launch, that the earlier session stays open and records what it keeps; a plain launch never asks (F12)", async () => {
    const notice = "the earlier [x] session session:old stays open; summon x now switches to this one, and rex kill session:old closes the earlier one";
    const keptSession = vi.fn((_project: string, _cliFor: (server: string) => unknown, _listings?: unknown) => ({ notice, keeps: [ID] }));
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = () => errSpy.mock.calls.map((c) => String(c[0])).join("");
    const plan = planLayout({ editor: "vim", ...getPreset("minimal") });
    const { d, cli, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] }, { keptSession });
    await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan }, ctx());
    expect(keptSession).not.toHaveBeenCalled();
    expect(create.mock.calls[0]![0]).not.toHaveProperty("keeps");
    plan.newWindow = true;
    // PE-L1: the launch's shared listing reaches the kept-session check (createWorkspace still lists for itself, P13).
    const listings = { of: vi.fn(), has: vi.fn(), refresh: vi.fn(), keep: vi.fn(), forget: vi.fn() };
    await createRexBackend(CONTEXT, { ...d, newWindow: true, listings }).launch({ kind: "traditional", plan }, ctx());
    expect(keptSession).toHaveBeenCalledWith("x", expect.any(Function), listings);
    expect(create.mock.calls[1]![2]).not.toHaveProperty("listings");
    expect(keptSession.mock.calls[0]![1]("unix:///other.sock")).toBe(cli);
    expect(d.cliFor).toHaveBeenLastCalledWith("/usr/local/bin/rex", "unix:///other.sock");
    expect(create.mock.calls[1]![0]).toMatchObject({ keeps: [ID] });
    expect(stderr()).toContain(`summon: note: ${notice}`);
    // Created but not shown is still a new session: the note stays.
    errSpy.mockClear();
    const unselected = deps({ kind: "created-unselected", ids: IDS, notices: [] }, { keptSession, newWindow: true });
    await createRexBackend(CONTEXT, unselected.d).launch({ kind: "traditional", plan }, ctx());
    expect(stderr()).toContain(notice);
    // A launch that fails or is unconfirmed says nothing about the earlier session.
    const failure = { ok: false as const, op: "session-create" as const, kind: "rejected" as const, outcome: "rolled-back" as const, reason: "boom", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
    for (const outcome of [{ kind: "failed" as const, reason: "boom", failure, notices: [] }, { kind: "unknown" as const, reason: "timeout", candidates: [], notices: [] }]) {
      errSpy.mockClear();
      await expect(createRexBackend(CONTEXT, deps(outcome, { keptSession, newWindow: true }).d).launch({ kind: "traditional", plan }, ctx())).rejects.toThrow();
      expect(stderr()).not.toContain("stays open");
    }
    errSpy.mockRestore();
    outSpy.mockRestore();
  });

  describe("UX-M1: transient progress line", () => {
    const env = { NO_COLOR: process.env["NO_COLOR"], SUMMON_NO_SPINNER: process.env["SUMMON_NO_SPINNER"], FORCE_COLOR: process.env["FORCE_COLOR"] };
    const isTTY = process.stdout.isTTY;
    function setTTY(value: boolean): void {
      Object.defineProperty(process.stdout, "isTTY", { value, configurable: true });
      delete process.env["NO_COLOR"];
      delete process.env["SUMMON_NO_SPINNER"];
      delete process.env["FORCE_COLOR"];
    }
    afterEach(() => {
      Object.defineProperty(process.stdout, "isTTY", { value: isTTY, configurable: true });
      for (const [key, value] of Object.entries(env)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    });
    function capture() {
      const out: string[] = [];
      const errs: string[] = [];
      const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { out.push(String(chunk)); return true; });
      const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { errs.push(String(chunk)); return true; });
      return { out, errs, restore: () => { outSpy.mockRestore(); errSpy.mockRestore(); } };
    }

    it("on a TTY shows Summoning <project>… on stdout during creation, updates it when the app opens, and clears it before the result", async () => {
      setTTY(true);
      const create = vi.fn(async (_m: unknown, _r: unknown, context: { progress?: (label: string) => void }) => {
        context.progress?.("Summoning x… opening the Rex app");
        return { kind: "created" as const, ids: IDS, clientId: "client:app", notices: ["Several Rex apps are connected; using a"] };
      });
      const { d } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] }, { createWorkspace: create as never });
      const io = capture();
      try {
        await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan: planLayout({ editor: "vim", ...getPreset("minimal") }) }, ctx());
      } finally {
        io.restore();
      }
      expect(io.out).toEqual(["⠋ Summoning x…", "\r\x1b[K⠋ Summoning x… opening the Rex app", "\r\x1b[K", "✓ Workspace [x] created in Rex.\n"]);
      expect(io.errs.join("")).not.toContain("Summoning");
      expect(io.errs.join("")).toContain("summon: note: Several Rex apps are connected");
    });

    it("clears the line before a failure is thrown", async () => {
      setTTY(true);
      const failure = { ok: false as const, op: "session-create" as const, kind: "rejected" as const, outcome: "rolled-back" as const, reason: "boom", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
      const { d } = deps({ kind: "failed", reason: "boom", failure, notices: [] });
      const io = capture();
      try {
        await expect(createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan: planLayout({ editor: "vim" }) }, ctx())).rejects.toThrow("boom");
      } finally {
        io.restore();
      }
      expect(io.out).toEqual(["⠋ Summoning x…", "\r\x1b[K"]);
    });

    it("prints nothing extra when stdout is not a TTY", async () => {
      setTTY(false);
      const { d } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
      const io = capture();
      try {
        await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan: planLayout({ editor: "vim", ...getPreset("minimal") }) }, ctx({ onStop: undefined }));
      } finally {
        io.restore();
      }
      expect(io.out).toEqual(["✓ Workspace [x] created in Rex.\n"]);
      expect(io.errs).toEqual([]);
    });
  });

  it("discloses an on-stop hook before it creates the session, marked routine for the D1 watch", async () => {
    const events: string[] = [];
    const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
    create.mockImplementation(async () => { events.push("create"); return { kind: "created", ids: IDS, clientId: "client:app", notices: [] }; });
    const spies = [vi.spyOn(process.stdout, "write").mockImplementation(() => true), vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { events.push(`${writingRoutine() ? "routine" : "to read"} ${String(chunk)}`); return true; })];
    try {
      await createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan: planLayout({ editor: "vim" }) }, ctx());
    } finally { for (const spy of spies) spy.mockRestore(); }
    expect(events).toEqual(["routine summon: note: on-stop will run on workspace exit.\n", "create"]);
  });

  it("launches a tree layout with its leaves as panes", async () => {
    const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
    const resolved = resolveTreeCommands(parseTreeDSL("a | b"), new Map([["a", "vim"], ["b", "htop"]]), undefined, "/tmp/x");
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    await createRexBackend(CONTEXT, d).launch({ kind: "tree", plan: buildTreePlan(resolved) }, ctx({ layoutLabel: "custom" }));
    outSpy.mockRestore();
    expect((create.mock.calls[0]![0] as Record<string, unknown>)).toMatchObject({ layout: "custom", panes: ["a", "b"], paneOrder: ["a", "b"] });
  });

  it("fails before creating anything when the server does not answer", async () => {
    const { d, create } = deps({ kind: "created", ids: IDS, clientId: "c", notices: [] }, { probeWhoami: vi.fn(() => ({ answers: false as const, reason: "dial unix: no such file" })) });
    await expect(createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan: planLayout({ editor: "vim" }) }, ctx())).rejects.toThrow(unreachableMessage("unix:///tmp/rex.sock", "dial unix: no such file"));
    expect(create).not.toHaveBeenCalled();
  });

  it("throws the server's reason plus the hint on failed, and the unknown message with candidates on unknown", async () => {
    const failure = { ok: false as const, op: "session-create" as const, kind: "rejected" as const, outcome: "rolled-back" as const, reason: "bad_request: nope", hint: "fix it", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
    const { d } = deps({ kind: "failed", reason: "bad_request: nope", failure, notices: [] });
    await expect(createRexBackend(CONTEXT, d).launch({ kind: "traditional", plan: planLayout({ editor: "vim" }) }, ctx())).rejects.toThrow("bad_request: nope. fix it");

    const { d: d2 } = deps({ kind: "unknown", reason: "rex did not answer in time; no pane file", candidates: ["session:1"], notices: [] });
    await expect(createRexBackend(CONTEXT, d2).launch({ kind: "traditional", plan: planLayout({ editor: "vim" }) }, ctx())).rejects.toThrow(unknownOutcomeMessage("x", CONTEXT.server, ID, ["session:1"], "rex did not answer in time; no pane file"));
    expect(unknownOutcomeMessage("x", CONTEXT.server, ID, "unlisted", "r")).toContain("unknown (the session list could not be read)");
    expect(unknownOutcomeMessage("x", CONTEXT.server, ID, [], "r")).toContain("Sessions that appeared meanwhile: none.");
  });

  describe("background panes (plan D1, D4, D5, S9, S10)", () => {
    const treePlan = (dsl: string, panes: Record<string, string>) => ({ kind: "tree" as const, plan: buildTreePlan(resolveTreeCommands(parseTreeDSL(dsl), new Map(Object.entries(panes)), undefined, "/tmp/x"), { editorSize: 73, autoResize: true }) });
    const withBackground = (entries: Array<[string, boolean]>) => ctx({ paneBackground: new Map(entries) });
    const spies = () => {
      const out: string[] = [];
      const errs: string[] = [];
      const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { out.push(String(chunk)); return true; });
      const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { errs.push(String(chunk)); return true; });
      return { out: () => out.join(""), errs: () => errs.join(""), restore: () => { outSpy.mockRestore(); errSpy.mockRestore(); } };
    };

    it("prints the invalid pane.<name>.background messages as warnings before the create, and still launches", async () => {
      const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
      const io = spies();
      try {
        await createRexBackend(CONTEXT, d).launch(treePlan("a | b", { a: "vim", b: "make serve" }), ctx({ paneBackgroundWarnings: ['Invalid pane.b.background value in .summon: "yes". Use true or false. Ignoring.'] }));
      } finally {
        io.restore();
      }
      expect(io.errs()).toContain('summon: warning: Invalid pane.b.background value in .summon: "yes". Use true or false. Ignoring.');
      expect(create).toHaveBeenCalledTimes(1);
    });

    it("writes the pane names to minimize into the manifest, before the create, and keeps every pane in the request", async () => {
      const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
      const io = spies();
      try {
        await createRexBackend(CONTEXT, d).launch(treePlan("a | b", { a: "vim", b: "make serve" }), withBackground([["b", true]]));
      } finally {
        io.restore();
      }
      const [manifest, request] = create.mock.calls[0]! as unknown as [Record<string, unknown>, { initial_windows: [{ layout: { split: unknown } }] }];
      expect(manifest["minimize"]).toEqual(["b"]);
      expect(manifest["paneOrder"]).toEqual(["a", "b"]);
      // Both panes are still blocks of the one create request (the program starts once).
      expect(JSON.stringify(request).match(/"block":/g)).toHaveLength(2);
      expect(JSON.stringify(request)).toContain("make serve");
    });

    it("writes no minimize field without a flag, or when the flag is false", async () => {
      for (const context of [ctx(), withBackground([["b", false]])]) {
        const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
        const io = spies();
        try {
          await createRexBackend(CONTEXT, d).launch(treePlan("a | b", { a: "vim", b: "make serve" }), context);
        } finally {
          io.restore();
        }
        expect(create.mock.calls[0]![0]).not.toHaveProperty("minimize");
      }
    });

    it("S10: the success line names the minimized panes and the command that shows one; without any it is unchanged", async () => {
      const minimized = deps({ kind: "created", ids: { ...IDS, minimized: ["b", "c"] }, clientId: "client:app", notices: [] });
      let io = spies();
      try {
        await createRexBackend(CONTEXT, minimized.d).launch(treePlan("a | b", { a: "vim", b: "make serve" }), withBackground([["b", true]]));
      } finally {
        io.restore();
      }
      expect(io.out()).toBe("✓ Workspace [x] created in Rex (minimized: b, c; summon focus x b shows one).\n");
      const plain = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
      io = spies();
      try {
        await createRexBackend(CONTEXT, plain.d).launch(treePlan("a | b", { a: "vim", b: "make serve" }), ctx());
      } finally {
        io.restore();
      }
      expect(io.out()).toBe("✓ Workspace [x] created in Rex.\n");
    });

    it("S9: a background=true that cannot apply (the first pane, a pane without a command) is said once per pane and the launch goes on", async () => {
      const { d, create } = deps({ kind: "created", ids: IDS, clientId: "client:app", notices: [] });
      const io = spies();
      try {
        await createRexBackend(CONTEXT, d).launch(treePlan("a | b", { a: "vim", b: "" }), withBackground([["a", true], ["b", true]]));
      } finally {
        io.restore();
      }
      expect(io.errs()).toContain("summon: note: pane a cannot be minimized (the first pane and a pane without a command stay in the layout); pane.a.background ignored\n");
      expect(io.errs()).toContain("summon: note: pane b cannot be minimized (the first pane and a pane without a command stay in the layout); pane.b.background ignored\n");
      expect(create.mock.calls[0]![0]).not.toHaveProperty("minimize");
    });

    describe("dry run", () => {
      // `c` sits in a nested split, so minimizing it leaves every ratio as it is and the request body can be compared as it is.
      const dry = (context: BackendLaunchContext) => {
        const headers: string[] = [];
        const { body } = createRexBackend(CONTEXT, deps({ kind: "created", ids: IDS, clientId: "c", notices: [] }).d).dryRun(treePlan("a | (b / c)", { a: "vim", b: "htop", c: "make serve" }), context, null, headers);
        return { headers, body };
      };

      it("lists the panes that will be minimized and leaves the request body as it is", () => {
        const plain = dry(ctx());
        const flagged = dry(withBackground([["c", true]]));
        expect(plain.headers.some((line) => line.includes("Minimized after create"))).toBe(false);
        expect(flagged.headers).toContain("-- Minimized after create (float_block, set_layer_state): c");
        expect(flagged.body).toBe(plain.body);
      });

      it("S10: says how to keep an autodetected pane in the layout, and not for a pane that was asked for", () => {
        const autodetected = createRexBackend(CONTEXT, deps({ kind: "created", ids: IDS, clientId: "c", notices: [] }).d);
        const headers: string[] = [];
        autodetected.dryRun(treePlan("a | b", { a: "vim", b: "npm run dev" }), ctx(), null, headers);
        expect(headers).toContain("-- Minimized after create (float_block, set_layer_state): b");
        expect(headers).toContain("-- Keep one in the layout with pane.<name>.background=false");
        const forced: string[] = [];
        autodetected.dryRun(treePlan("a | b", { a: "vim", b: "make watch" }), withBackground([["b", true]]), null, forced);
        expect(forced).toContain("-- Minimized after create (float_block, set_layer_state): b");
        expect(forced.some((line) => line.includes("Keep one in the layout"))).toBe(false);
      });

      it("does not list a refused pane", () => {
        expect(dry(withBackground([["a", true]])).headers.some((line) => line.includes("Minimized after create"))).toBe(false);
      });
    });
  });

  describe("beforeLaunch and exclusiveLaunch with the launch lock (N1, N2, V6d)", () => {
    const TARGET = "/Users/me/code/chapa";
    const SERVER = CONTEXT.server;
    const ID2 = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
    const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
    const WINDOW = "window:0000aaaa-0000-0000-0000-000000000002";
    const blockId = (n: number) => `block:0000aaaa-0000-0000-0000-0000000000${n.toString().padStart(2, "0")}`;
    const CLIENT = { client_id: "client:app", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Studio" } };
    const ok = (op: RexResult["op"], json: unknown): RexResult => ({ ok: true, op, stdout: JSON.stringify(json), json });
    const lockDir = () => `${records.launchLockFile("chapa")}.lock`;
    let stderrText = "";

    /** A fake server holding `sessions` (session id to its blocks), with one connected app. */
    function server(sessions: Record<string, string | string[]>): RexCli & { ops: string[] } {
      const ops: string[] = [];
      return {
        binary: "/mock/rex",
        server: SERVER,
        ops,
        call(op, _argv, opts = {}) {
          ops.push(op);
          if (op === "ls") return ok("ls", { sessions: Object.keys(sessions).map((session_id) => ({ session_id, label: "chapa" })) });
          if (op === "session-view") {
            const id = (JSON.parse(opts.input!) as { session_id: string }).session_id;
            const block = sessions[id];
            if (!block) return { ok: false, op, kind: "not-found", outcome: "none", reason: "session not found", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
            const ids = Array.isArray(block) ? block : [block];
            return ok(op, { session_id: id, label: "chapa", revision: 3, windows: [{ window_id: WINDOW, label: "[chapa]", layers: [{ layer_id: "layer:1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: ids.map((block_id) => ({ block_id, host_id: "host-1" })) }] }] });
          }
          if (op === "block-inspect") return { ok: false, op, kind: "not-found", outcome: "none", reason: "session scope: no open block has ID", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
          if (op === "client-ls") return ok(op, { clients: [CLIENT] });
          if (op === "focus" || op === "do-select") return ok(op, {});
          throw new Error(`unexpected rex op ${op}`);
        },
      };
    }

    function newerRecord(): records.RexWorkspaceStatus {
      return {
        project: "chapa", directory: TARGET, pid: 1, startedAt: "2026-10-29T09:00:00.000Z", layout: "minimal",
        panes: ["editor"], source: "summon", version: 1, launchId: ID2, backend: "rex",
        rex: { server: SERVER, hostId: "host-1", sessionId: "session:0000cccc-0000-0000-0000-000000000001", windowId: WINDOW, rootBlockId: blockId(9), blocks: [{ name: "editor", blockId: blockId(9), label: "editor" }] },
      };
    }

    function backendWith(cli: RexCli) {
      const create = vi.fn(async (..._args: unknown[]): Promise<LaunchOutcome> => { throw new Error("session.create must not run"); });
      vi.spyOn(launchModule, "adoptDeps").mockImplementation((_binary, listings) => ({ ...(listings ? { listings } : {}), cliFor: () => cli, ghosttyState: () => "stopped" }));
      const backend = createRexBackend(CONTEXT, { cliFor: () => cli, createWorkspace: create, keptSession: vi.fn(() => undefined) });
      return { backend, create };
    }

    beforeEach(() => {
      rmSync(tmpHome, { recursive: true, force: true });
      mkdirSync(STATUS_DIR, { recursive: true });
      stderrText = "";
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { stderrText += String(chunk); return true; });
      vi.spyOn(launcherTab, "startLauncherTabWatch").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
      delete records.statusTestHooks.beforeLock;
      try { chmodSync(lockDir(), 0o700); } catch { /* no lock */ }
      rmSync(tmpHome, { recursive: true, force: true });
    });

    it.each(["rename", "discard", "status lock"] as const)("preserves a newer record when the launch lock is lost before %s", async (step) => {
      const { backend } = backendWith(server({}));
      const newer = newerRecord();
      const older = { ...newer, launchId: ID };
      await expect(backend.exclusiveLaunch!("chapa", TARGET, async (verifyOwnership) => {
        const hook = step === "status lock" ? "beforeLock" : "beforeWrite";
        records.statusTestHooks[hook] = () => {
          delete records.statusTestHooks[hook];
          // Resume after another launcher recovered the expired locks, published its record, and finished.
          rmSync(lockDir(), { recursive: true });
          writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(newer));
          if (step !== "rename") throw new Error(`could not complete ${step}`);
        };
        records.publishStatus(older, verifyOwnership);
      })).rejects.toThrow(/launch lock.*summon status/i);
      expect(records.readStatusRecord("chapa")).toEqual(newer);
    });

    // Charter locks-reads O1 of v2.3.7: a launch that only switches never takes the lock.
    it("a switch removes the launch lock of a killed launcher, and leaves a live one", () => {
      const record = newerRecord();
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(record));
      const switchTo = () => backendWith(server({ [record.rex.sessionId]: record.rex.rootBlockId })).backend.beforeLaunch!("chapa", TARGET);
      const dead = spawnSync(process.execPath, ["-e", ""], { timeout: 5000 }).pid;
      for (const [pid, stays] of [[dead, false], [process.pid, true]] as const) {
        mkdirSync(lockDir());
        writeFileSync(join(lockDir(), `${pid}-${randomUUID()}.owner`), "");
        expect(switchTo()).toMatchObject({ kind: "switched" });
        expect(existsSync(lockDir())).toBe(stays);
      }
    });

    it("lock preflight refuses a mode-000 directory, allows a readable lock, and never contacts Rex", () => {
      const cli = server({});
      const { backend } = backendWith(cli);
      mkdirSync(lockDir(), { mode: 0o000 });
      expect(backend.preflight!("chapa", { dryRun: false })).toEqual({ kind: "refused", reason: `launch lock unreadable: ${lockDir()} (EACCES). Fix its permissions or remove it, then retry.` });
      chmodSync(lockDir(), 0o700);
      expect(backend.preflight!("chapa", { dryRun: true })).toBeUndefined();
      rmSync(lockDir(), { recursive: true });
      expect(backend.preflight!("chapa", { dryRun: false })).toBeUndefined();
      expect(cli.ops).toEqual([]);
    });

    function backendForRestoredEditor(duringWrite: () => void = () => {}) {
      const previous = newerRecord();
      const { sessionId, rootBlockId } = previous.rex;
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(previous));
      const paths = launchArtifactPaths("chapa", ID2);
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(paths.pane("editor").file, `${sessionId}\n${rootBlockId}\n`);
      const base = server({ [sessionId]: rootBlockId });
      const { backend } = backendWith({ ...base, call(op, argv, opts) {
        if (op === "block-call") return ok(op, { foreground: { pid: 7, name: "zsh" } });
        if (op === "block-write") {
          duringWrite();
          writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, `${sessionId}\n${rootBlockId}\n`);
          return ok(op, {});
        }
        return base.call(op, argv, opts);
      } });
      const layout = { kind: "traditional" as const, plan: planLayout({ ...getPreset("minimal"), editor: "vim" }) };
      return { backend, previous, layout, context: ctx({ targetDir: TARGET, projectName: "chapa" }) };
    }

    it("passes the restored layout notes and pending cleanup forecast through the backend dry run", () => {
      const { backend, previous, layout, context } = backendForRestoredEditor();
      const stuck = randomUUID();
      writeLaunchManifest({ version: 1, project: "chapa", launchId: stuck, directory: TARGET, backend: "rex", server: SERVER, restarts: previous.rex.sessionId, startedAt: new Date().toISOString(), layout: "minimal", paneOrder: ["editor"], panes: ["editor"], blockLabels: {} });
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
      const { notes } = backend.dryRun(layout, context, null, []);
      expect(notes).toContain("not recorded for the restored session: sidebar; summon chapa --new-window starts the full layout");
      expect(notes).toContain(`a real run reports: removed the files of an earlier restart ${stuck} that never ran`);
      expect(existsSync(launchArtifactPaths("chapa", stuck).manifest)).toBe(true);
      expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(false);
    });

    it("forecasts and completes predecessor cleanup after a case-only registration change", async ({ skip }) => {
      const { backend, previous, layout, context } = backendForRestoredEditor();
      const project = "CHAPA";
      if (!existsSync(join(STATUS_DIR, project + ".json"))) skip();
      const renamed = { ...context, projectName: project };
      const stuck = randomUUID();
      writeLaunchManifest({ version: 1, project: previous.project, launchId: stuck, directory: TARGET, backend: "rex", server: SERVER, restarts: previous.rex.sessionId, startedAt: previous.startedAt, layout: "minimal", paneOrder: ["editor"], panes: ["editor"], blockLabels: {} });
      expect(backend.beforeLaunch!(project, TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
      expect(backend.dryRun(layout, renamed, null, []).notes).toContain(`a real run reports: removed the files of an earlier restart ${stuck} that never ran`);
      expect(existsSync(launchArtifactPaths(project, stuck).manifest)).toBe(true);
      expect(backend.beforeLaunch!(project, TARGET)).toEqual({ kind: "proceed" });
      const decision = await backend.exclusiveLaunch!(project, TARGET, async () => {
        const result = await backend.launch(layout, renamed);
        if (result.backend !== "rex" || !result.rex) throw new Error("expected a restarted Rex workspace");
        expect(result.pendingPredecessor).toMatchObject({ project, launchId: previous.launchId });
        records.writeStatus({ ...previous, project, rex: result.rex, launchId: ID, pendingPredecessor: result.pendingPredecessor });
      }, ID);
      expect(decision.kind).toBe("proceed");
      expect(existsSync(launchArtifactPaths(project, stuck).manifest)).toBe(false);
      expect(existsSync(launchArtifactPaths(project, previous.launchId!).pane("editor").file)).toBe(false);
      expect(records.readStatusRecord(project)).not.toHaveProperty("pendingPredecessor");
    });

    it("returns the restarted outcome through the real Rex backend", async () => {
      const { backend, previous, layout, context } = backendForRestoredEditor();
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      expect(await backend.launch(layout, context)).toMatchObject({ restarted: true, backend: "rex", rex: { sessionId: previous.rex.sessionId } });
    });

    // Charter rex-restored-relaunch of v2.3.2: the last line said that the workspace restarted, although a pane had not.
    it.each(["a write that failed", "a program that runs there"])("names a pane that could not restart in the last line of the restart, and not one left on purpose: %s", async (why) => {
      const blocks = ["editor", "side"].map((name, i) => ({ name, blockId: blockId(i + 1), label: name }));
      const [root, side] = blocks as [typeof blocks[0], typeof blocks[0]];
      const previous = newerRecord();
      previous.rex = { ...previous.rex, sessionId: SESSION, rootBlockId: root.blockId, blocks };
      previous.panes = ["editor", "side"];
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(previous));
      const paths = launchArtifactPaths("chapa", ID2);
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(paths.pane("editor").file, `${SESSION}\n${root.blockId}\n`);
      const base = server({ [SESSION]: blocks.map((b) => b.blockId) });
      const { backend } = backendWith({ ...base, call(op, argv, opts) {
        if (op === "block-call") return ok(op, { foreground: { pid: 7, name: why === "a program that runs there" && argv.includes(side.blockId) ? "claude" : "zsh" } });
        if (op === "block-write") {
          if (argv.includes(side.blockId)) return { ok: false, op, kind: "failed", outcome: "unknown", reason: "write failed", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
          writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, `${SESSION}\n${root.blockId}\n`);
          return ok(op, {});
        }
        return base.call(op, argv, opts);
      } });
      let stdoutText = "";
      vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { stdoutText += String(chunk); return true; });
      const tree = resolveTreeCommands(parseTreeDSL("editor | side"), new Map([["editor", "sleep 60"], ["side", "sleep 60"]]), undefined, TARGET);
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      await backend.launch({ kind: "tree", plan: buildTreePlan(tree) }, ctx({ projectName: "chapa", targetDir: TARGET }));
      expect(stderrText).toContain(why === "a write that failed" ? "could not restart pane side (write failed); it stays at its shell prompt" : "left as is: side runs claude");
      expect(stdoutText).toContain(`Workspace [chapa] restarted in its restored Rex session${why === "a write that failed" ? ", without side" : ""}.`);
    });

    // O2 of the v2.3.11 charter on d46d0a8: up to 10 s without a word.
    it("says once that it waits for restored shells that are still starting", () => {
      const isTTY = process.stdout.isTTY;
      vi.stubEnv("NO_COLOR", "1");
      const previous = newerRecord();
      const root = { name: "editor", blockId: blockId(1), label: "editor" };
      previous.rex = { ...previous.rex, sessionId: SESSION, rootBlockId: root.blockId, blocks: [root] };
      previous.panes = ["editor"];
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(previous));
      const paths = launchArtifactPaths("chapa", ID2);
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(paths.pane("editor").file, `${SESSION}\n${root.blockId}\n`);
      const base = server({ [SESSION]: [root.blockId] });
      try {
        for (const [tty, dryRun, lines, notes] of [[true, false, 1, 0], [false, false, 0, 0], [false, true, 0, 1]] as const) {
          Object.defineProperty(process.stdout, "isTTY", { value: tty, configurable: true });
          let reads = 0;
          let text = "";
          stderrText = "";
          const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { text += String(chunk); return true; });
          try {
            const { backend } = backendWith({ ...base, call: (op, argv, opts) => op === "block-call" ? ok(op, ++reads < 3 ? {} : { foreground: { pid: 7, name: "zsh" } }) : base.call(op, argv, opts) });
            expect(backend.beforeLaunch!("chapa", TARGET, { dryRun })).toMatchObject({ kind: "proceed" });
          } finally {
            spy.mockRestore();
          }
          expect(reads).toBe(3);
          expect(text.split("waiting for its restored shells to start")).toHaveLength(lines + 1);
          expect(stderrText.split("waiting for the restored shells of chapa to start")).toHaveLength(notes + 1);
        }
      } finally {
        Object.defineProperty(process.stdout, "isTTY", { value: isTTY, configurable: true });
      }
    });

    // Charter locks-reads O11 of v2.3.7: with NO_COLOR the wait printed nothing and looked like a hang.
    it("says once that it waits for another launch in a terminal without animation, and nothing when piped", async () => {
      const isTTY = process.stdout.isTTY;
      vi.stubEnv("NO_COLOR", "1");
      try {
        for (const [tty, lines] of [[true, 1], [false, 0]] as const) {
          Object.defineProperty(process.stdout, "isTTY", { value: tty, configurable: true });
          mkdirSync(lockDir());
          writeFileSync(join(lockDir(), `${process.pid}-${randomUUID()}.owner`), "");
          setTimeout(() => rmSync(lockDir(), { recursive: true }), 180);
          let text = "";
          const spy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => { text += String(chunk); return true; });
          try {
            await backendWith(server({})).backend.exclusiveLaunch!("chapa", TARGET, async () => {});
          } finally {
            spy.mockRestore();
          }
          expect(text.split("waiting for another launch of chapa")).toHaveLength(lines + 1);
        }
      } finally {
        Object.defineProperty(process.stdout, "isTTY", { value: isTTY, configurable: true });
        vi.unstubAllEnvs();
      }
    });

    it("keeps the real launch lock live through a many-pane restart longer than its stale bound", async () => {
      const blocks = Array.from({ length: 12 }, (_, i) => ({ name: `pane${i + 1}`, blockId: blockId(i + 1), label: `pane${i + 1}` }));
      const names = blocks.map((b) => b.name);
      const root = blocks[0]!;
      const previous = newerRecord();
      previous.rex = { ...previous.rex, sessionId: SESSION, rootBlockId: root.blockId, blocks };
      previous.panes = names;
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(previous));
      const paths = launchArtifactPaths("chapa", ID2);
      mkdirSync(paths.dir, { recursive: true });
      writeFileSync(paths.pane(root.name).file, `${SESSION}\n${root.blockId}\n`);

      const start = Date.now();
      let now = start;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const base = server({ [SESSION]: blocks.map((b) => b.blockId) });
      const { backend } = backendWith({ ...base, call(op, argv, opts) {
        if (op === "block-call" || op === "block-write") {
          now += 10_000; // Each bounded Rex call takes 10 seconds on this simulated clock.
          expect(launchModule.launchLockHold("chapa").kind).toBe("held");
          if (op === "block-call") return ok(op, { foreground: { pid: 7, name: "zsh" } });
          const pane = blocks.find(({ blockId }) => argv.includes(blockId))!;
          writeFileSync(launchArtifactPaths("chapa", ID).pane(pane.name).file, `${SESSION}\n${pane.blockId}\n`);
          return ok(op, {});
        }
        return base.call(op, argv, opts);
      } });
      const tree = resolveTreeCommands(parseTreeDSL(names.join(" | ")), new Map(names.map((name) => [name, "sleep 60"])), undefined, TARGET);
      const decision = await backend.exclusiveLaunch!("chapa", TARGET, async () => {
        const result = await backend.launch({ kind: "tree", plan: buildTreePlan(tree) }, ctx({ projectName: "chapa", targetDir: TARGET }));
        expect(result).toMatchObject({ restarted: true, panes: names });
        expect(now - start).toBeGreaterThan(records.LAUNCH_LOCK_STALE_MS);
        expect(launchModule.launchLockHold("chapa").kind).toBe("held");
      });
      expect(decision).toEqual({ kind: "proceed" });
      expect(existsSync(lockDir())).toBe(false);
    });

    // Known issue S4 since v2.3.3 (R2): the Mac slept for more than the stale bound during one Rex call.
    it.each([["nobody took the lock: the launch goes on", false], ["another process recovered the lock: the launch stops", true]] as const)("a Rex call that outlasts the stale bound, %s", async (_case, taken) => {
      const start = Date.now();
      let now = start;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      const { backend, layout, context } = backendForRestoredEditor(() => {
        now += records.LAUNCH_LOCK_STALE_MS + 60_000;
        expect(launchModule.launchLockHold("chapa").kind).toBe("free");
        if (taken) expect(recoverStaleLock(lockDir(), records.LAUNCH_LOCK_STALE_MS)).toMatchObject({ state: { kind: "expired" }, removed: true });
      });
      let finished = false;
      const run = backend.exclusiveLaunch!("chapa", TARGET, async (verifyOwnership) => {
        expect(await backend.launch(layout, context)).toMatchObject({ restarted: true });
        expect(now - start).toBeGreaterThan(records.LAUNCH_LOCK_STALE_MS);
        // The proof of ownership that publication asks for.
        verifyOwnership!();
        expect(launchModule.launchLockHold("chapa").kind).toBe("held");
        finished = true;
      });
      if (taken) await expect(run).rejects.toThrow("expired during the operation");
      else await expect(run).resolves.toEqual({ kind: "proceed" });
      expect(finished).toBe(!taken);
      expect(existsSync(lockDir())).toBe(false);
    });

    // Review of 2026-12-27: suspended between its manifest and its create, a launch sent nothing but left a manifest that made the next ones refuse.
    it("a launch that loses its lock after its manifest sends no create and leaves nothing; meanwhile no other launch gets an rm", async () => {
      const base = server({});
      const { backend: other } = backendWith(base);
      const sent: string[] = [];
      const cli: RexCli = { ...base, call(op, argv, opts) { sent.push(op); return base.call(op, argv, opts); } };
      const backend = createRexBackend(CONTEXT, { cliFor: () => cli, probeWhoami: () => ({ answers: true, hostId: "host-1" }), keptSession: () => undefined });
      const paths = launchArtifactPaths("chapa", ID);
      // The launcher is this process, which its own launches never take for another one: a child stands in for it.
      const launcher = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
      let meanwhile: ReturnType<NonNullable<typeof other.beforeLaunch>> | undefined;
      const write = launchIdentity.writeLaunchManifest;
      vi.spyOn(launchIdentity, "writeLaunchManifest").mockImplementation((manifest) => {
        write({ ...manifest, launcherPid: launcher.pid! });
        // Suspended here for longer than the stale bound: another launch recovers the lock and decides.
        const [token] = readdirSync(lockDir());
        const renewed = Date.now() / 1000 - 2 * records.LAUNCH_LOCK_STALE_MS / 1000;
        utimesSync(join(lockDir(), token!), renewed, renewed);
        expect(recoverStaleLock(lockDir(), records.LAUNCH_LOCK_STALE_MS)).toMatchObject({ removed: true });
        meanwhile = other.beforeLaunch!("chapa", TARGET);
      });
      try {
        const plan = planLayout({ editor: "vim", ...getPreset("minimal") });
        await expect(backend.exclusiveLaunch!("chapa", TARGET, async () => {
          await backend.launch({ kind: "traditional", plan }, ctx({ projectName: "chapa", targetDir: TARGET }));
        }, ID)).rejects.toThrow("expired during the operation");
      } finally {
        launcher.kill("SIGKILL");
      }
      expect(sent).not.toContain("session-create");
      expect(meanwhile).toMatchObject({ kind: "refused", reason: expect.stringContaining(`(PID ${launcher.pid})`) });
      expect((meanwhile as { reason: string }).reason).not.toContain("rm -f");
      expect(existsSync(paths.manifest)).toBe(false);
      vi.mocked(launchIdentity.writeLaunchManifest).mockRestore();
      expect(other.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
    });

    it("a launch that failed takes its launcher out of its manifest, so a monitor that lives on does not keep the project blocked", async () => {
      const launcher = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
      try {
        const { backend } = backendWith(server({}));
        earlier({ launcherPid: launcher.pid!, startedAt: new Date().toISOString() });
        const refusal = () => (backend.beforeLaunch!("chapa", TARGET) as { reason: string }).reason;
        expect(refusal()).toContain(`(PID ${launcher.pid})`);
        // After a reboot the PID can name a process that started later than the launch.
        earlier({ launcherPid: launcher.pid! });
        expect(refusal()).toContain("remove its files and retry: rm -f ");
        rmSync(launchArtifactPaths("chapa", ID2).manifest);
        await expect(backend.exclusiveLaunch!("chapa", TARGET, async () => {
          earlier({ launcherPid: launcher.pid!, startedAt: new Date().toISOString() });
          throw new Error("Rex did not confirm the workspace");
        }, ID2)).rejects.toThrow("did not confirm");
        expect(refusal()).toContain("remove its files and retry: rm -f ");
      } finally {
        launcher.kill("SIGKILL");
      }
    });

    it("a launch file that became unusable while this launch waited for the lock stops the create", async () => {
      const { backend } = backendWith(server({ [SESSION]: blockId(1) }));
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      const { manifest } = earlier();
      writeFileSync(manifest, "{");
      const create = vi.fn(async () => {});
      expect(await backend.exclusiveLaunch!("chapa", TARGET, create, ID)).toMatchObject({ kind: "refused", reason: expect.stringContaining(`${manifest} is not valid JSON`) });
      expect(create).not.toHaveBeenCalled();
    });

    it("a launch without its launcher's PID (2.3.12) goes by the holder of the launch lock", () => {
      earlier();
      const { backend } = backendWith(server({}));
      const launcher = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
      try {
        mkdirSync(lockDir(), { recursive: true });
        const token = join(lockDir(), `${launcher.pid}-${randomUUID()}.owner`);
        writeFileSync(token, "");
        const refusalAfter = (minutes: number): string => {
          const renewed = Date.now() / 1000 - minutes * 60;
          utimesSync(token, renewed, renewed);
          const refused = backend.beforeLaunch!("chapa", TARGET, { dryRun: true }) as { kind: string; reason: string };
          expect(refused.kind).toBe("refused");
          return refused.reason;
        };
        // A clock that was set back: the token is past its bound, and its holder is older than it.
        // The holder can be another launch of the project.
        expect(refusalAfter(-60)).toContain(`A Summon process that launches [chapa] (PID ${launcher.pid}) still runs or is suspended. It can be the one that started this launch`);
        expect(refusalAfter(-60)).not.toContain("rm -f");
        // This holder started after the lock was last renewed: another process has the PID now, and must not be ended.
        expect(refusalAfter(60)).not.toContain("kill -9");
        expect(refusalAfter(60)).toContain("remove its files and retry: rm -f ");
      } finally {
        launcher.kill("SIGKILL");
      }
    });

    it("a launch whose root pane reported its session has nothing left to create, although its launcher lives on", () => {
      const launcher = spawn("/bin/sleep", ["60"], { stdio: "ignore" });
      try {
        const { backend } = backendWith(server({ [SESSION]: blockId(2) }));
        const paths = earlier({ launcherPid: launcher.pid!, startedAt: new Date().toISOString() });
        writeFileSync(paths.pane("editor").file, `\n${blockId(1)}\n`); // a block that is closed
        const refused = backend.beforeLaunch!("chapa", TARGET) as { kind: string; reason: string };
        expect(refused.kind).toBe("refused");
        expect(refused.reason).not.toContain("kill -9");
        expect(refused.reason).toContain("remove its files and retry: rm -f ");
      } finally {
        launcher.kill("SIGKILL");
      }
    });

    it("gives the command for a server that does not answer only when the launch can do without that server", () => {
      const down = { ok: false, op: "ls", kind: "unreachable", outcome: "none", reason: "no Rex server is running", raw: { code: 4, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } } as const;
      const base = server({});
      const { backend } = backendWith({ ...base, call: (op, argv, opts) => op === "ls" ? down : base.call(op, argv, opts) });
      const refusal = () => (backend.beforeLaunch!("chapa", TARGET) as { reason: string }).reason;
      earlier();
      expect(refusal()).toContain("could not be listed (no Rex server is running). Open the Rex app, then retry.");
      expect(refusal()).not.toContain("rm -f");
      earlier({ server: "tcp://gone.example:7070" });
      expect(refusal()).toMatch(/The sessions on .* could not be listed .*remove its files and retry: rm -f '/);
    });

    // Known issue S4 of v2.3.8: three sleeps during one Rex call. The launch wrote the Mac's total sleep into its token,
    // so a reader counts all three; the kernel's last sleep alone holds only the third.
    it("a launch stamps its lock with the Mac's total sleep, so a read after several sleeps finds it held", async () => {
      const start = Date.now();
      let now = start;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      kernelSleep.total = 40_000;
      try {
        const { backend, layout, context } = backendForRestoredEditor(() => {
          const [token] = readdirSync(lockDir());
          expect(readFileSync(join(lockDir(), token!), "utf8")).toBe("slept-ms=40000\n");
          now += 10 * 60_000;
          kernelSleep.total = 40_000 + 3 * 3 * 60_000;
          kernelSleep.last = { sleptAt: now - 4 * 60_000, wokeAt: now - 60_000 };
          expect(launchModule.launchLockHold("chapa").kind).toBe("held");
          kernelSleep.total = 40_000;
          expect(launchModule.launchLockHold("chapa").kind).toBe("free");
          kernelSleep.total = 40_000 + 9 * 60_000;
        });
        await expect(backend.exclusiveLaunch!("chapa", TARGET, async () => {
          expect(await backend.launch(layout, context)).toMatchObject({ restarted: true });
        })).resolves.toEqual({ kind: "proceed" });
      } finally {
        kernelSleep.total = undefined;
        kernelSleep.last = undefined;
      }
      expect(existsSync(lockDir())).toBe(false);
    });

    // Known issue S4 since v2.3.3 (R1): the second launch gave up 330 s after it started to wait.
    it("a second launch waits for a first one that still makes progress, past the time it waits without progress", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance", "Date"] });
      try {
        const { backend } = backendWith(server({}));
        let renew!: () => void;
        let finish!: () => void;
        const done = new Promise<void>((resolve) => { finish = resolve; });
        // The first launch holds the real launch lock and renews it around each bounded Rex call.
        const first = withFileLockAsync(records.launchLockFile("chapa"), async (refresh) => { renew = refresh; await done; }, { timeoutMs: 1000, staleMs: records.LAUNCH_LOCK_STALE_MS, timeoutMessage: "the first launch could not take the lock" });
        let entered = false;
        const second: { outcome?: unknown } = {};
        backend.exclusiveLaunch!("chapa", TARGET, async () => { entered = true; }).then((value) => { second.outcome = value; }, (error: Error) => { second.outcome = error.message; });
        // 36 calls of 10 s each on this simulated clock: 360 s of progress.
        for (let i = 0; i < 36; i++) {
          await vi.advanceTimersByTimeAsync(10_000);
          renew();
        }
        expect(second).toEqual({});
        expect(entered).toBe(false);
        finish();
        await first;
        await vi.advanceTimersByTimeAsync(100);
        await vi.waitFor(() => expect(second).toEqual({ outcome: { kind: "proceed" } }));
        expect(entered).toBe(true);
        expect(existsSync(lockDir())).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("N1: a real run refuses an unreadable launch lock in beforeLaunch, before the prompts and on-start", () => {
      const { backend } = backendWith(server({}));
      mkdirSync(lockDir(), { mode: 0o000 });
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "refused", reason: `launch lock unreadable: ${lockDir()} (EACCES). Fix its permissions or remove it, then retry.` });
    });

    it("N1 with D6: a relaunch also refuses an unreadable launch lock in beforeLaunch, before the prompts", () => {
      const restored: records.RexWorkspaceStatus = { ...newerRecord(), launchId: ID, rex: { ...newerRecord().rex, sessionId: SESSION, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor" }] } };
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(restored));
      mkdirSync(launchArtifactPaths("chapa", ID).dir, { recursive: true });
      writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, `${SESSION}\n${blockId(1)}\n`);
      const base = server({ [SESSION]: blockId(1) });
      const cli: RexCli & { ops: string[] } = { ...base, call(op, argv, opts) { if (op === "block-call") return ok(op, { foreground: { pid: 7, name: "zsh" }, child: { pid: 6, name: "login" }, ancestors: [{ pid: 6, name: "login" }] }); return base.call(op, argv, opts); } };
      const { backend } = backendWith(cli);
      mkdirSync(lockDir(), { mode: 0o000 });
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "refused", reason: `launch lock unreadable: ${lockDir()} (EACCES). Fix its permissions or remove it, then retry.` });
    });

    it("N2: a dry run during another launch's hold keeps its preview and says what the real run does", () => {
      const { backend } = backendWith(server({}));
      mkdirSync(lockDir());
      writeFileSync(join(lockDir(), `${process.pid}-${randomUUID()}.owner`), "");
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
      expect(stderrText).toBe("summon: note: a real run waits for the launch of chapa in progress, then checks whether it can safely launch\n");
    });

    // Review of 4b91269: a status read counts the age of this lock in awake time and takes it as held. A real run
    // takes it over by its plain age (`withFileLockAsync`), so a dry run must not promise a wait.
    it("N2: a dry run promises no wait for a lock that a real run takes over, although a status read takes it as held", () => {
      const { backend } = backendWith(server({}));
      mkdirSync(lockDir());
      const token = join(lockDir(), `${process.pid}-${randomUUID()}.owner`);
      writeFileSync(token, "");
      const renewed = Date.now() - 60 * 60_000;
      utimesSync(token, renewed / 1000, renewed / 1000);
      kernelSleep.last = { sleptAt: renewed + 10_000, wokeAt: Date.now() - 20_000 };
      try {
        expect(launchModule.launchLockHold("chapa")).toEqual({ kind: "held" });
        expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
        expect(stderrText).toBe("");
      } finally {
        kernelSleep.last = undefined;
      }
    });

    it("N2: a dry run with a free lock adds no wait line", () => {
      const { backend } = backendWith(server({}));
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
      expect(stderrText).toBe("");
    });

    it("V6d: a launch published between adoption PASS 1 and PASS 2 supersedes it; beforeLaunch switches and never creates", () => {
      writeFileSync(join(STATUS_DIR, "chapa.json"), "{");
      writeLaunchManifest({ version: 1, launchId: ID, project: "chapa", directory: TARGET, layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: "2026-10-29T10:00:00.000Z" });
      const paths = launchArtifactPaths("chapa", ID);
      writeFileSync(paths.pane("editor").file, `${SESSION}\n${blockId(1)}\n`);
      const sessions: Record<string, string> = { [SESSION]: blockId(1) };
      const newer = newerRecord();
      records.statusTestHooks.beforeLock = () => {
        delete records.statusTestHooks.beforeLock;
        sessions[newer.rex.sessionId] = newer.rex.rootBlockId;
        writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(newer));
      };
      const cli = server(sessions);
      const { backend, create } = backendWith(cli);
      // The newer record lands during adoption, so beforeLaunch itself switches; exclusiveLaunch is never reached.
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "switched" });
      expect(stderrText).toContain("summon: note: another launch of chapa published meanwhile; nothing adopted or removed\n");
      expect(stderrText).toContain("Workspace [chapa] is already running in Rex; switched to it (use --new-window for a fresh one)\n");
      expect(create).not.toHaveBeenCalled();
      expect(cli.ops).not.toContain("session-create");
      expect(records.readStatusRecord("chapa")?.launchId).toBe(ID2);
    });

    it("D6 (R7): a relaunch is decided again under the lock; a root pane that started a program meanwhile refuses, and nothing is created", async () => {
      const restored: records.RexWorkspaceStatus = { ...newerRecord(), launchId: ID, rex: { ...newerRecord().rex, sessionId: SESSION, rootBlockId: blockId(1), blocks: [{ name: "editor", blockId: blockId(1), label: "editor" }] } };
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(restored));
      // What a server restart leaves: the root receipt, no markers.
      mkdirSync(launchArtifactPaths("chapa", ID).dir, { recursive: true });
      writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, `${SESSION}\n${blockId(1)}\n`);
      let program = "zsh";
      const base = server({ [SESSION]: blockId(1) });
      const cli: RexCli & { ops: string[] } = { ...base, call(op, argv, opts) { if (op === "block-call") { base.ops.push(op); return ok(op, { foreground: { pid: 7, name: program } }); } return base.call(op, argv, opts); } };
      const { backend, create } = backendWith(cli);
      // The port sees a launch; the backend keeps the relaunch target.
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      program = "claude";
      const decision = await backend.exclusiveLaunch!("chapa", TARGET, async () => { await create(); }, ID2);
      expect(decision).toEqual({ kind: "refused", reason: "Workspace [chapa] was restored by Rex, but its root pane runs claude. Close that program and retry, or run summon chapa --new-window." });
      expect(create).not.toHaveBeenCalled();
      expect(cli.ops).not.toContain("block-write");
      expect(cli.ops.filter((op) => op === "block-call")).toHaveLength(2);
    });

    it("adopts the launch of a launcher that was killed while this one waited for its lock, and creates no second session (review D3 of v2.3.11)", async () => {
      const cli = server({ [SESSION]: blockId(1) });
      const { backend, create } = backendWith(cli);
      mkdirSync(lockDir(), { recursive: true });
      writeFileSync(join(lockDir(), `${process.pid}-${randomUUID()}.owner`), "");
      writeLaunchManifest({ version: 1, launchId: ID2, project: "chapa", directory: TARGET, layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: new Date().toISOString() });
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      expect(stderrText).toContain(ID2); // left alone: its launcher holds the lock
      rmSync(lockDir(), { recursive: true });
      const paths = launchArtifactPaths("chapa", ID2);
      writeFileSync(paths.pane("editor").file, `${SESSION}\n${blockId(1)}\n`);
      writeFileSync(paths.pid, `${process.pid}\n`);
      writeFileSync(paths.active, `${ID2}\n`);
      expect(await backend.exclusiveLaunch!("chapa", TARGET, async () => { await create(); })).toEqual({ kind: "switched" });
      expect(create).not.toHaveBeenCalled();
      expect(stderrText).toContain(`adopted earlier launch ${ID2} of chapa (Rex session ${SESSION})`);
    });

    it.each(["absent", "unreadable"])("refuses a second create after a lost reply with %s status until the receipt arrives", (state) => {
      const { backend } = backendWith(server({ [SESSION]: blockId(1) }));
      if (state === "unreadable") writeFileSync(join(STATUS_DIR, "chapa.json"), "{");
      const paths = earlier();
      for (const dryRun of [true, false]) {
        expect(backend.beforeLaunch!("chapa", TARGET, { dryRun })).toMatchObject({ kind: "refused", reason: expect.stringContaining(ID2) });
      }
      expect(existsSync(paths.manifest)).toBe(true);
      publishReceipt(paths);
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "switched" });
      expect(records.readStatusRecord("chapa")?.launchId).toBe(ID2);
    });

    function earlier(extra: Partial<Parameters<typeof writeLaunchManifest>[0]> = {}) {
      writeLaunchManifest({ version: 1, launchId: ID2, project: "chapa", directory: TARGET, layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: "2026-01-01T00:00:00Z", ...extra });
      return launchArtifactPaths("chapa", ID2);
    }

    function publishReceipt(paths: ReturnType<typeof earlier>) {
      writeFileSync(paths.pid, `${process.pid}\n`);
      writeFileSync(paths.active, `${ID2}\n`);
      writeFileSync(paths.pane("editor").file, `${SESSION}\n${blockId(1)}\n`);
    }

    it.each(["closed root", "missing endpoint"])("a %s cannot prove the whole session ended", (scenario) => {
      const paths = earlier();
      if (scenario === "missing endpoint") {
        const { server: _server, ...manifest } = JSON.parse(readFileSync(paths.manifest, "utf8"));
        writeFileSync(paths.manifest, JSON.stringify(manifest));
      } else {
        writeFileSync(paths.pane("editor").file, `\n${blockId(1)}\n`);
      }
      const cli = server({ [SESSION]: blockId(2) });
      const { backend } = backendWith(cli);
      for (const dryRun of [true, false]) {
        const refused = backend.beforeLaunch!("chapa", TARGET, { dryRun });
        expect(refused).toMatchObject({ kind: "refused", reason: expect.stringContaining(ID2) });
        // The command has every file that is there, and no other.
        const files = [...(scenario === "closed root" ? [paths.pane("editor").file] : []), paths.manifest];
        const command = (refused as { reason: string }).reason.split("retry: ")[1]!;
        expect([...command.matchAll(/'([^']+)'/g)].map(([, file]) => file).sort()).toEqual(files.sort());
        expect(existsSync(paths.manifest)).toBe(true);
      }
    });

    it("names the launch that cannot be verified, never the live one beside it", () => {
      const live = earlier();
      publishReceipt(live);
      const lost = "eeeeeeee-0000-4000-8000-000000000009";
      earlier({ launchId: lost, startedAt: "2026-01-02T00:00:00Z" });
      writeFileSync(launchArtifactPaths("chapa", lost).pane("editor").file, `\n${blockId(7)}\n`);
      const base = server({ [SESSION]: blockId(1) });
      const { backend } = backendWith({ ...base, call: (op, argv, opts) => argv.includes(blockId(7))
        ? { ok: false, op, kind: "timeout", outcome: "none", reason: "rex did not answer in time", raw: { code: null, signal: "SIGKILL", timedOut: true, enoent: false, stdout: "", stderr: "" } }
        : base.call(op, argv, opts) });
      const refused = backend.beforeLaunch!("chapa", TARGET);
      expect(refused).toMatchObject({ kind: "refused", reason: expect.stringContaining(`Earlier Rex launch ${lost}`) });
      expect((refused as { reason: string }).reason).not.toContain(ID2);
    });

    it("a dry run during another launch's hold leaves an unconfirmed launch to that run, as the real run does", () => {
      earlier();
      const { backend } = backendWith(server({}));
      mkdirSync(lockDir(), { recursive: true });
      writeFileSync(join(lockDir(), `${process.pid}-${randomUUID()}.owner`), "");
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
      expect(stderrText).toContain("a real run waits for the launch of chapa in progress, then checks whether it can safely launch");
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      // A lock that expired while the Mac slept is one that the real run takes over: it then refuses, and so does the forecast.
      const [token] = readdirSync(lockDir());
      const renewed = Date.now() - 60 * 60_000;
      utimesSync(join(lockDir(), token!), renewed / 1000, renewed / 1000);
      kernelSleep.last = { sleptAt: renewed + 10_000, wokeAt: Date.now() - 20_000 };
      try {
        expect(launchModule.launchLockHold("chapa")).toEqual({ kind: "held" });
        expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toMatchObject({ kind: "refused", reason: expect.stringContaining(ID2) });
      } finally {
        kernelSleep.last = undefined;
      }
      rmSync(lockDir(), { recursive: true });
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toMatchObject({ kind: "refused", reason: expect.stringContaining(ID2) });
    });

    it.each([true, false])("a lock released during the read still leaves the launch to the decision under the lock (dry run: %s)", (dryRun) => {
      // The read of the record's session is the first call to Rex: the other launcher ends then.
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify({ ...newerRecord(), launchId: "eeeeeeee-0000-4000-8000-000000000009" }));
      earlier();
      mkdirSync(lockDir(), { recursive: true });
      writeFileSync(join(lockDir(), `${process.pid}-${randomUUID()}.owner`), "");
      const base = server({});
      const { backend } = backendWith({ ...base, call: (op, argv, opts) => { rmSync(lockDir(), { recursive: true, force: true }); return base.call(op, argv, opts); } });
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun })).toEqual({ kind: "proceed" });
      expect(existsSync(lockDir())).toBe(false);
    });

    it("rechecks a previously decided restart ID when a receipt lands during prompts", async () => {
      const paths = earlier({ restarts: SESSION });
      const { backend, create } = backendWith(server({ [SESSION]: blockId(1) }));
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      publishReceipt(paths);
      expect(await backend.exclusiveLaunch!("chapa", TARGET, async () => { await create(); })).toEqual({ kind: "switched" });
      expect(create).not.toHaveBeenCalled();
    });

    it.each(["present", "unreadable", "absent"])("confirms a contradictory missing view before removal (%s)", (refresh) => {
      const paths = earlier();
      publishReceipt(paths);
      const cli = server({ [SESSION]: blockId(1) });
      const empty = server({});
      const { backend } = backendWith(cli);
      const good = cli.call.bind(cli);
      let listed = 0;
      cli.call = (op, argv, opts) => {
        if (op === "session-view") return empty.call(op, argv, opts);
        if (op === "ls" && ++listed === 2) {
          if (refresh === "absent") return empty.call(op, argv, opts);
          if (refresh === "unreadable") return ok("ls", {});
        }
        return good(op, argv, opts);
      };
      const expected = refresh === "absent" ? "proceed" : "refused";
      expect(backend.beforeLaunch!("chapa", TARGET, { dryRun: true }).kind).toBe(expected);
      expect(existsSync(paths.manifest)).toBe(true);
      listed = 0;
      if (refresh !== "absent") {
        launchModule.adoptOrphans("chapa", launchModule.adoptDeps(cli.binary));
        expect(existsSync(paths.manifest)).toBe(true);
        listed = 0;
      }
      expect(backend.beforeLaunch!("chapa", TARGET).kind).toBe(expected);
      expect(existsSync(paths.manifest)).toBe(refresh !== "absent");
      expect(existsSync(paths.pane("editor").file)).toBe(refresh !== "absent");
      if (refresh !== "absent") {
        cli.call = good;
        expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "switched" });
      }
    });

    it("an old launch that was named before the wait for the lock is not named again after it (review N3 of v2.3.11)", async () => {
      const { backend } = backendWith(server({ "session:0000dddd-0000-0000-0000-000000000001": blockId(4) }));
      mkdirSync(lockDir(), { recursive: true });
      writeFileSync(join(lockDir(), `${process.pid}-${randomUUID()}.owner`), "");
      writeLaunchManifest({ version: 1, launchId: ID2, project: "chapa", directory: TARGET, layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt: new Date(Date.now() - 15 * 60_000).toISOString() });
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      rmSync(lockDir(), { recursive: true });
      expect(await backend.exclusiveLaunch!("chapa", TARGET, async () => { throw new Error("duplicate"); })).toMatchObject({ kind: "refused", reason: expect.stringContaining(ID2) });
      expect(stderrText.split(ID2)).toHaveLength(2);
    });

    it("a dry run that says a real run waits does not forecast what the read finds about that launch (N6 of the v2.3.11 recheck)", () => {
      const startedAt = new Date().toISOString();
      const own = `session:${Date.now().toString(16).padStart(12, "0").replace(/^(.{8})(.{4})$/, "$1-$2")}-7000-8000-000000000001`;
      const cli = server({ [own]: blockId(4) });
      writeLaunchManifest({ version: 1, launchId: ID2, project: "chapa", directory: TARGET, layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: SERVER, startedAt });
      // Nor does it judge that launch: the refusal's command would remove the evidence of a session that is starting.
      expect(backendWith(cli).backend.beforeLaunch!("chapa", TARGET, { dryRun: true })).toEqual({ kind: "proceed" });
      expect(stderrText).toContain("a real run first waits for the interrupted launch of chapa");
      expect(stderrText).not.toContain("never confirmed its session");
    });

    it("V6d: a launch published after the unlocked decision is seen under the lock; exclusiveLaunch switches and never creates", async () => {
      const newer = newerRecord();
      const cli = server({ [newer.rex.sessionId]: newer.rex.rootBlockId });
      const { backend, create } = backendWith(cli);
      expect(backend.beforeLaunch!("chapa", TARGET)).toEqual({ kind: "proceed" });
      // Another launcher publishes while this one is in its prompts and on-start (no lock held yet).
      writeFileSync(join(STATUS_DIR, "chapa.json"), JSON.stringify(newer));
      const decision = await backend.exclusiveLaunch!("chapa", TARGET, async () => { await create(); });
      expect(decision).toEqual({ kind: "switched" });
      expect(stderrText).toContain("Workspace [chapa] is already running in Rex; switched to it (use --new-window for a fresh one)\n");
      expect(create).not.toHaveBeenCalled();
    });
  });
});
