import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import { cliBuild } from "./fixtures/cli-builds.js";
import { createRexCli, whoamiOf } from "./backends/rex/cli.js";
import { listAppClients } from "./backends/rex/app.js";
import { listSessions, viewSession } from "./backends/rex/status.js";

/**
 * QA-M2: the built CLI composed end to end under Rex (launcher -> Rex backend -> layout -> CLI adapter -> launcher
 * tab) against a scripted fake `rex` at the process boundary, in the normal `pnpm test` run. The fake keeps its
 * server state in a JSON file and answers in the shapes the unit suites and the rex-cli E2E pin for the real CLI
 * (`ls`, `session.view`, `session.create`, `client.list`, `whoami`, `block call process`); the first test checks
 * those answers through Summon's own parsers. Every create starts with a connected fake app client. The app-listing failure cases exercise an already running workspace.
 */
const root = mkdtempSync(join(tmpdir(), "summon-rex-hermetic-"));
const home = join(root, "home");
const binDir = join(root, "bin");
const rex = join(binDir, "rex");
const stateFile = join(root, "rex-state.json");
const logFile = join(root, "rex-log.jsonl");
const SERVER = `unix://${join(root, "fake.sock")}`;
const projectDir = (name: string) => join(root, "projects", name);
const statusDir = join(home, ".config", "summon", "status");

const FAKE_REX = String.raw`
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const [stateFile, logFile] = [process.env.FAKE_REX_STATE, process.env.FAKE_REX_LOG];
const argv = process.argv.slice(2);
const rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--color" || a === "--timeout" || a === "-S" || a === "-C") { i++; continue; }
  if (a.startsWith("--autostart=")) continue;
  rest.push(a);
}
const input = rest[0] === "api" && rest[rest.length - 1] === "-" ? fs.readFileSync(0, "utf8") : undefined;
fs.appendFileSync(logFile, JSON.stringify({ argv, input, caller: process.ppid }) + "\n");
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
// Atomic (write, then rename): the test and other fakes read this file while it is replaced, and a plain write truncates it first.
const save = () => { const tmp = stateFile + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(state, null, 2)); fs.renameSync(tmp, stateFile); };
const print = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const id = (kind) => kind + ":" + randomUUID();
const find = (sessionId) => state.sessions.find((s) => s.session_id === sessionId);
const notFound = () => { process.stderr.write("Error: session_not_found: no such session\n"); process.exit(3); };
const block = (b) => ({ block_id: b, host_id: "host-fake" });
// A floated block leaves the tiled layer for a floating layer of its own, like session.float_block does on a real server.
const view = (s) => ({
  session_id: s.session_id, label: s.label, revision: 1,
  windows: s.windows.map((w) => {
    const floating = w.floating || [];
    const floated = new Set(floating.map((f) => f.block));
    return { window_id: w.window_id, label: w.label, layers: [
      { layer_id: "layer:0000aaaa-0000-0000-0000-00000000fff1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: w.blocks.filter((b) => !floated.has(b)).map(block) },
      ...floating.map((f) => ({ layer_id: f.layer_id, kind: "floating", ...(f.state ? { state: f.state } : {}), bounds: f.bounds, layout: null, blocks: [block(f.block)] })),
    ] };
  }),
});
const leaves = (node) => (node.block ? [node] : [...leaves(node.split.before), ...leaves(node.split.after)]);
const [cmd, sub, method] = rest;
// Deliver the interrupt while the caller is still blocked inside this fake Rex operation.
const operation = cmd === "api" && sub === "call" ? method : cmd === "do" ? sub : cmd;
if (state.interruptDuring === operation) {
  process.once("exit", () => process.kill(process.ppid, "SIGINT"));
}
if (cmd === "whoami") print({ host_id: "host-fake", session_id: process.env.REX_SESSION, endpoint: "fake" });
else if (cmd === "ls") print({ sessions: state.sessions.map((s) => ({ session_id: s.session_id, label: s.label })) });
else if (cmd === "api" && sub === "describe") {
  if (state.noLayerState && method === "session.set_layer_state") { process.stderr.write("Error: API method \"" + method + "\" not found. Run rex api list\n"); process.exit(3); }
  if (state.noPorts && method === "com.superlogical.terminal.ports") { process.stderr.write("Error: API method \"" + method + "\" not found. Run rex api list\n"); process.exit(3); }
  process.stdout.write("Description of " + method + "\n");
}
else if (cmd === "api" && method === "session.float_block") {
  const request = JSON.parse(input);
  const s = find(request.session_id); if (!s) notFound();
  const w = s.windows.find((x) => x.blocks.includes(request.block_id));
  if (!w) { process.stderr.write("Error: stream response \"control-1\" failed: block " + request.block_id + " is not in any window (status=404 code=not_found)\n"); process.exit(1); }
  w.floating = w.floating || [];
  const already = w.floating.find((f) => f.block === request.block_id);
  if (already) { process.stderr.write("Error: stream response \"control-2\" failed: block " + request.block_id + " is already in floating layer " + already.layer_id + " (status=400 code=bad_request)\n"); process.exit(1); }
  const layer_id = id("layer");
  w.floating.push({ layer_id, block: request.block_id, bounds: request.bounds });
  save();
  print({ layer_id, revision: 2 });
}
else if (cmd === "api" && method === "session.set_layer_state") {
  const request = JSON.parse(input);
  const s = find(request.session_id); if (!s) notFound();
  const layer = s.windows.flatMap((w) => w.floating || []).find((f) => f.layer_id === request.layer_id);
  if (!layer) { process.stderr.write("Error: stream response \"control-3\" failed: layer not found (status=404 code=not_found)\n"); process.exit(1); }
  if (request.state === "minimized") layer.state = "minimized"; else delete layer.state;
  save();
  print({ revision: 3 });
}
else if (cmd === "api" && method === "session.view") { const s = find(JSON.parse(input).session_id); if (!s) notFound(); print(view(s)); }
else if (cmd === "api" && method === "client.list") {
  if (state.clientListError) { process.stderr.write("Error: boom\n"); process.exit(1); }
  print({ clients: state.clients });
}
else if (cmd === "focus") print({});
else if (cmd === "api" && method === "session.create") {
  // BE-L1: the test holds session.create (at most 8 s) until it removes the gate file, then the fake reads the state again.
  if (state.createGate) { const deadline = Date.now() + 8000; while (fs.existsSync(state.createGate) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); Object.assign(state, JSON.parse(fs.readFileSync(stateFile, "utf8"))); }
  const request = JSON.parse(input);
  const first = request.initial_windows[0];
  const s = { session_id: id("session"), label: request.label, windows: [{ window_id: id("window"), label: first.window_label, blocks: leaves(first.layout).map(() => id("block")) }] };
  state.sessions.push(s);
  save();
  // A lost answer: the session exists on the server, the CLI reports a timeout.
  if (state.createMode === "lost") { process.stderr.write("Error: request timed out\n"); process.exit(1); }
  print({ session_id: s.session_id, initial_windows: [{ window_id: s.windows[0].window_id, block_ids: s.windows[0].blocks, revision: 1 }] });
}
else if (cmd === "do" && sub === "session.select") print({});
else if (cmd === "block" && sub === "ls") {
  const s = find(rest[rest.indexOf("-s") + 1]); if (!s) notFound();
  print({ blocks: s.windows.flatMap((w) => w.blocks.map((b) => ({ block_id: b, label: "zsh", flavor: "com.superlogical.terminal.shell", window_id: w.window_id }))) });
}
else if (cmd === "block" && sub === "call" && rest[rest.length - 1] === "ports") {
  const target = rest[rest.indexOf("-b") + 1];
  if (state.noPorts || (state.noPortsBlocks || []).includes(target)) { process.stderr.write("Error: block " + target.slice(-6) + " has no method \"ports\"; methods: process, title\n"); process.exit(1); }
  // A slow server: the read must end at Summon's own deadline, not wait for this one.
  if (state.portsDelayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, state.portsDelayMs);
  print((state.ports || {})[target] || { status: "ok", ports: [], processes: [] });
}
else if (cmd === "block" && rest.includes("process")) print({ foreground: { pid: state.foreground === "agent" ? 1 : process.ppid, name: "node" }, ancestors: [{ pid: 1, name: "zsh" }] });
else if (cmd === "kill") { const s = find(rest[1]); if (!s) notFound(); state.sessions = state.sessions.filter((x) => x !== s); save(); }
else if (cmd === "window" && sub === "close") { const s = find(rest[rest.indexOf("-s") + 1]); if (!s) notFound(); s.windows = s.windows.filter((w) => w.window_id !== rest[rest.length - 1]); save(); }
else { process.stderr.write("unexpected fake rex operation: " + argv.join(" ") + "\n"); process.exit(2); }
`;

interface FakeFloating { layer_id: string; block: string; bounds: number[]; state?: "minimized" }
interface FakeSession { session_id: string; label: string; windows: Array<{ window_id: string; label: string; blocks: string[]; floating?: FakeFloating[] }> }
interface FakeState {
  sessions: FakeSession[]; clients: unknown[]; createMode?: "lost"; foreground?: "agent"; createGate?: string;
  interruptDuring?: string;
  /** A Rex build without session.set_layer_state (preview.24). */ noLayerState?: boolean;
  /** `block call ports` answers by block id (live ports, plan 2026-11-19-rex-live-ports). */ ports?: Record<string, unknown>;
  /** A server older than API 16: no ports method. */ noPorts?: boolean;
  /** Blocks that answer "has no method" on a server that has it (v2.2.2 known issue 8). */ noPortsBlocks?: string[];
  /** Every ports call waits this long. */ portsDelayMs?: number;
}

const LAUNCHER: FakeSession = {
  session_id: "session:0000aaaa-0000-0000-0000-000000000001",
  label: "zsh",
  windows: [{ window_id: "window:0000aaaa-0000-0000-0000-000000000002", label: "zsh ~", blocks: ["block:0000aaaa-0000-0000-0000-000000000003"] }],
};
const OTHER_TAB = { window_id: "window:0000aaaa-0000-0000-0000-000000000004", label: "zsh ~", blocks: ["block:0000aaaa-0000-0000-0000-000000000005"] };
const CLIENT = { client_id: "client:app-1", connected_at: "2026-10-31T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Fake Rex" }, session_ids: [LAUNCHER.session_id] };

const readState = (): FakeState => JSON.parse(readFileSync(stateFile, "utf8")) as FakeState;
/** Atomic, like the fake's save(): a reader never sees a truncated state file. */
const writeState = (state: FakeState) => { const tmp = `${stateFile}.${process.pid}.tmp`; writeFileSync(tmp, JSON.stringify(state, null, 2)); renameSync(tmp, stateFile); };
const rexCalls = (): string[][] => readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { argv: string[] }).argv);
/** Each call's operation without its global flags: `api call <method>`, `block call`, `window close`, `do <action>`, else the command. */
const opsOf = (calls: string[][]) => calls.map((argv) => {
  const words = argv.filter((a, i) => !["--color", "--timeout", "-S", "-C"].includes(argv[i - 1] ?? "") && !a.startsWith("-"));
  return words.slice(0, words[0] === "api" ? 3 : ["block", "window", "do"].includes(words[0] ?? "") ? 2 : 1).join(" ");
});
const launcherAlive = () => readState().sessions.some((s) => s.session_id === LAUNCHER.session_id);
const record = (project: string) => JSON.parse(readFileSync(join(statusDir, `${project}.json`), "utf8")) as { launchId: string; backend: string; rex: { sessionId: string; rootBlockId: string } };

/** The markers a running launch's bootstrap writes (the fake runs no shell): this test process stands in for the root shell. */
function markRunning(project: string): void {
  const { launchId } = record(project);
  const launches = join(statusDir, `${project}.launches`);
  mkdirSync(launches, { recursive: true });
  writeFileSync(join(launches, `${launchId}.pid`), `${process.pid}\n`);
  writeFileSync(join(launches, `${launchId}.active`), `${launchId}\n`);
}

function writeBackgroundLayout(sandbox: string): void {
  const layouts = join(sandbox, ".config", "summon", "layouts");
  mkdirSync(layouts, { recursive: true });
  writeFileSync(join(layouts, "bgtree"), ["tree=editor | server", "pane.editor=sleep 300", "pane.server=sleep 301", "pane.server.background=true", ""].join("\n"));
}

function env(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^(REX_|SUMMON_|GIT_)/.test(key)) result[key] = value;
  return {
    ...result,
    HOME: home, PATH: `${binDir}:${process.env["PATH"] ?? ""}`, SHELL: "/bin/zsh", NO_COLOR: "1",
    TERM_PROGRAM: "rex", REX_SERVER: SERVER, REX_BIN_DIR: binDir, REX_SESSION: LAUNCHER.session_id, REX_BLOCK: LAUNCHER.windows[0]!.blocks[0]!,
    FAKE_REX_STATE: stateFile, FAKE_REX_LOG: logFile,
  };
}

function summon(project: string, ...flags: string[]) {
  const run = spawnSync(process.execPath, [cliBuild("production"), ".", "--editor", "sleep 300", "--sidebar", "sleep 300", "--layout", "minimal", ...flags], { cwd: projectDir(project), env: env(), encoding: "utf8", input: "", timeout: 30_000 });
  if (run.error) throw run.error;
  return run;
}

/** `summon` without waiting for it, so several can run at once. */
function summonAsync(project: string, ...flags: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [cliBuild("production"), ".", "--editor", "sleep 300", "--sidebar", "sleep 300", "--layout", "minimal", ...flags], { cwd: projectDir(project), env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    child.on("error", reject);
    child.on("close", (status) => { clearTimeout(timer); resolvePromise({ status, stdout, stderr }); });
  });
}

/** The detached close runs 0.3 s after Summon exits; wait for its decision (or for the time it would take). */
async function settle(until: () => boolean, ms = 5000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (until()) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return until();
}

beforeAll(() => {
  mkdirSync(binDir, { recursive: true });
  mkdirSync(home, { recursive: true });
  for (const name of ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta"]) mkdirSync(projectDir(name), { recursive: true });
  writeFakeRex(rex, FAKE_REX);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  // The launcher tab is back for every launch; workspace sessions persist across tests like a real server.
  const sessions = existsSync(stateFile) ? readState().sessions.filter((s) => s.session_id !== LAUNCHER.session_id) : [];
  writeState({ sessions: [structuredClone(LAUNCHER), ...sessions], clients: [CLIENT] });
  writeFileSync(logFile, "");
});

describe("Rex launch composition through the built CLI and a fake rex (QA-M2)", () => {
  it.each([
    { mode: "connected", reason: "" },
    { mode: "empty", reason: "no Rex app is connected; open Rex and pick [preview]" },
    { mode: "failed", reason: "the Rex app clients cannot be listed (boom); run summon doctor" },
  ])("open, switch and picker preview a running workspace with app listing $mode", ({ mode, reason }) => {
    const fixture = mkdtempSync(join(root, "preview-"));
    const dir = join(fixture, "preview");
    mkdirSync(dir);
    const calls = join(fixture, "calls");
    const state = join(fixture, "state.json");
    writeFileSync(state, JSON.stringify({ sessions: [LAUNCHER], clients: [CLIENT] }));
    const run = (args: string[], input = "") => spawnSync(process.execPath, [cliBuild("production"), ...args], {
      cwd: dir, env: { ...env(), HOME: fixture, FAKE_REX_STATE: state, FAKE_REX_LOG: calls, SUMMON_WORKSPACE: "1" },
      encoding: "utf8", input, timeout: 15_000,
    });
    expect(run(["add", "preview", dir]).status).toBe(0);
    expect(run([".", "--layout", "minimal", "--editor", "sleep 300"]).status).toBe(0);
    const server = JSON.parse(readFileSync(state, "utf8")) as FakeState;
    writeFileSync(state, JSON.stringify({ ...server, clients: mode === "connected" ? [CLIENT] : [], clientListError: mode === "failed" }));
    const file = join(fixture, ".config", "summon", "status", "preview.json");
    const original = readFileSync(file, "utf8");
    if (reason) {
      const launch = run(["."]);
      expect(launch.status, launch.stderr).toBe(0);
      expect(launch.stderr).toContain(`could not be shown (${reason})`);
      const preview = run([".", "--dry-run"]);
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout).toContain(`-- Not shown: ${reason}`);
      for (const command of ["focus", "open"]) {
        const real = run([command, "preview"]);
        expect(real.status, real.stderr).toBe(2);
        expect(real.stderr).toContain(reason);
      }
    }
    for (const command of ["open", "switch", "picker"]) {
      if (command === "picker") expect(run(["remove", "preview"]).status).toBe(0);
      writeFileSync(calls, "");
      const args = command === "picker" ? ["open"] : [command, "preview"];
      const result = run([...args, "--dry-run", "--layout", "minimal"], "1\n");
      expect(result.status, result.stderr).toBe(reason ? 2 : 0);
      expect(result.stdout).toContain(reason ? `-- summon dry-run: a real run refuses: ${reason}` : "-- summon dry-run: a real run switches to [preview]");
      expect(result.stdout).not.toContain('"initial_windows":');
      const ops = readFileSync(calls, "utf8").split("\n").filter(Boolean).map((line) => (JSON.parse(line) as { argv: string[] }).argv.slice(7).join(" "));
      expect(ops.filter((op) => op === "api call client.list -")).toHaveLength(1);
      for (const op of ops) {
        if (command === "picker" && /^block call -s \S+ -b \S+ program_status$/.test(op)) continue;
        expect(op).toMatch(/^(ls --json|api call (session\.view|client\.list) -)$/);
      }
      expect(readFileSync(file, "utf8")).toBe(original);
    }
  });

  it("the fake answers in the shapes Summon's own parsers read", () => {
    const cli = createRexCli(rex, SERVER);
    // Set the variables in place: from Node 24.23 a child spawned without `env` no longer sees a replaced process.env.
    vi.stubEnv("FAKE_REX_STATE", stateFile);
    vi.stubEnv("FAKE_REX_LOG", logFile);
    vi.stubEnv("REX_SESSION", LAUNCHER.session_id);
    try {
      expect(whoamiOf(cli)).toEqual({ answers: true, hostId: "host-fake", sessionId: LAUNCHER.session_id });
      expect(listSessions(cli)).toEqual({ ok: true, sessions: [{ sessionId: LAUNCHER.session_id, label: "zsh" }] });
      const viewed = viewSession(cli, LAUNCHER.session_id);
      expect(viewed.ok && viewed.view.windows).toEqual([{ windowId: LAUNCHER.windows[0]!.window_id, label: "zsh ~", blockIds: LAUNCHER.windows[0]!.blocks, hostIds: ["host-fake"] }]);
      expect(viewSession(cli, "session:0000ffff-0000-0000-0000-000000000000")).toMatchObject({ ok: false, kind: "not-found" });
      const clients = listAppClients(cli);
      expect(clients.ok && clients.clients.map((c) => c.clientId)).toEqual(["client:app-1"]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("launches a workspace, records its identity, and closes the single-pane launcher tab by ending its session", async () => {
    const run = summon("alpha");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Workspace [alpha] ready in Rex.");
    expect(run.stderr).toBe("");
    const created = readState().sessions.find((s) => s.label === "alpha")!;
    expect(created.windows[0]!.label).toBe("[alpha]");
    expect(record("alpha")).toMatchObject({ backend: "rex", rex: { sessionId: created.session_id, rootBlockId: created.windows[0]!.blocks[0] } });
    expect(await settle(() => !launcherAlive())).toBe(true);
    const ops = opsOf(rexCalls());
    expect(ops.slice(0, 5)).toEqual(["whoami", "ls", "api call session.create", "api call client.list", "do session.select"]);
    // BE-L5: the exit-time check, then the detached re-check and the kill, each bounded by --timeout.
    expect(ops.slice(5)).toEqual(["api call session.view", "block call", "api call session.view", "kill"]);
    expect(rexCalls().at(-1)).toEqual(["--color", "never", "--timeout", "2s", "--autostart=false", "-S", SERVER, "kill", LAUNCHER.session_id]);
  });

  it("switches to the running workspace instead of creating another, and closes only the launcher tab when the session has others", async () => {
    const state = readState();
    state.sessions[0]!.windows.push(structuredClone(OTHER_TAB));
    writeState(state);
    const before = readState().sessions.filter((s) => s.label === "alpha").length;
    const run = summon("alpha");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toBe("Workspace [alpha] is already running in Rex; switched to it (use --new-window for a fresh one)\n");
    expect(readState().sessions.filter((s) => s.label === "alpha")).toHaveLength(before);
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
    expect(await settle(() => readState().sessions[0]!.windows.length === 1)).toBe(true);
    expect(launcherAlive()).toBe(true);
    expect(readState().sessions[0]!.windows.map((w) => w.window_id)).toEqual([OTHER_TAB.window_id]);
    expect(opsOf(rexCalls()).at(-1)).toBe("window close");
  });

  it("a lost create answer records nothing; the next launch adopts the session from its pane files and switches to it", { timeout: 60_000 }, async () => {
    writeState({ ...readState(), createMode: "lost" });
    const lost = summon("beta");
    expect(lost.status).not.toBe(0);
    expect(lost.stderr).toContain("Rex did not confirm the workspace (Error: request timed out; no pane file confirmed the session within 8 s)");
    expect(existsSync(join(statusDir, "beta.json"))).toBe(false);
    const session = readState().sessions.find((s) => s.label === "beta")!;
    expect(session).toBeDefined();
    // The pane shells start late: they write their own ids after the launch gave up.
    const launches = join(statusDir, "beta.launches");
    const manifestName = readdirSync(launches).find((f) => f.endsWith(".json"))!;
    const manifest = JSON.parse(readFileSync(join(launches, manifestName), "utf8")) as { launchId: string; paneOrder: string[] };
    manifest.paneOrder.forEach((pane, i) => writeFileSync(join(launches, `${manifest.launchId}.pane.${pane}`), `${session.session_id}\n${session.windows[0]!.blocks[i]}\n`));

    writeState({ ...readState(), createMode: undefined } as FakeState);
    writeFileSync(logFile, "");
    const next = summon("beta");
    expect(next.status, next.stderr).toBe(0);
    expect(next.stderr).toContain(`summon: note: adopted earlier launch ${manifest.launchId} of beta (Rex session ${session.session_id})`);
    expect(next.stderr).toContain("Workspace [beta] is already running in Rex; switched to it");
    expect(record("beta")).toMatchObject({ launchId: manifest.launchId, rex: { sessionId: session.session_id } });
    expect(readState().sessions.filter((s) => s.label === "beta")).toHaveLength(1);
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
    // The adoption note is something to read: the launcher tab stays.
    await settle(() => false, 1000);
    expect(launcherAlive()).toBe(true);
  });

  function repairFixture() {
    const fixture = mkdtempSync(join(root, "repair-"));
    const dir = join(fixture, "checkout");
    const sandbox = join(fixture, "home");
    mkdirSync(dir);
    mkdirSync(sandbox);
    const run = (...args: string[]) => spawnSync(process.execPath, [cliBuild("production"), ...args], {
      cwd: dir, env: { ...env(), HOME: sandbox, SUMMON_WORKSPACE: "1" }, encoding: "utf8", input: "", timeout: 15_000,
    });
    expect(run("add", "repair", dir).status).toBe(0);
    const launch = (...flags: string[]) => run(dir, "--layout", "minimal", "--editor", "sleep 300", ...flags);
    return { dir, sandbox, run, launch, status: join(sandbox, ".config", "summon", "status") };
  }

  it("previews a first Rex launch without creating the status directory", () => {
    const { launch, status } = repairFixture();
    expect(existsSync(status)).toBe(false);
    const preview = launch("--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain('"initial_windows":');
    expect(existsSync(status)).toBe(false);
  });

  it.each([
    ["ls", "ls"],
    ["session.create", "api call session.create"],
    ["session.float_block", "api call session.float_block"],
    ["session.set_layer_state", "api call session.set_layer_state"],
    ["client.list", "api call client.list"],
    ["session.select", "do session.select"],
  ] as const)("releases the launch lock before the next request when interrupted during %s", (operation, lastRequest) => {
    const { run, sandbox, dir, status } = repairFixture();
    writeBackgroundLayout(sandbox);
    const lock = join(status, "repair.launch.lock");
    writeState({ ...readState(), interruptDuring: operation });
    const interrupted = run(dir, "--layout", "bgtree", "--editor", "sleep 300");
    expect(interrupted.signal, interrupted.stderr).toBe("SIGINT");
    expect(existsSync(lock)).toBe(false);
    const calls = opsOf(rexCalls());
    expect(calls.at(-1)).toBe(lastRequest);
    expect(readdirSync(join(status, "repair.launches")).filter(name => name.endsWith(".json"))).toHaveLength(1);
    expect(existsSync(join(status, "repair.json"))).toBe(false);
  });

  function earlierLaunchFixture(recordState: "unreadable" | "missing") {
    const { dir, sandbox, run, launch, status } = repairFixture();
    expect(launch().status).toBe(0);
    const file = join(status, "repair.json");
    const original = JSON.parse(readFileSync(file, "utf8")) as { launchId: string; rex: { sessionId: string } };
    const earlier = original.launchId;
    const sessionId = original.rex.sessionId;
    const session = readState().sessions.find(s => s.session_id === sessionId)!;
    const launches = join(status, "repair.launches");
    const manifest = JSON.parse(readFileSync(join(launches, earlier + ".json"), "utf8")) as { paneOrder: string[] };
    manifest.paneOrder.forEach((name, i) => writeFileSync(join(launches, earlier + ".pane." + name), sessionId + "\n" + session.windows[0]!.blocks[i] + "\n"));
    if (recordState === "unreadable") writeFileSync(file, "{");
    else rmSync(file);
    writeFileSync(logFile, "");
    const adoption = `adopted earlier launch ${earlier} of repair (Rex session ${sessionId})`;
    const homeTree = () => Object.fromEntries(readdirSync(sandbox, { recursive: true, withFileTypes: true }).map(entry => {
      const path = join(entry.parentPath, entry.name);
      return [path, entry.isDirectory() ? null : readFileSync(path)];
    }));
    return { dir, run, launch, status, file, earlier, sessionId, launches, adoption, homeTree };
  }

  it("preserves the unreadable record and its recovery hint in status, clean and focus", () => {
    const { dir, run, homeTree } = earlierLaunchFixture("unreadable");
    const before = homeTree();
    const hint = `record unreadable; run summon '${dir}' to replace it`;
    const listed = run("status", "--once");
    expect(listed.status, listed.stderr).toBe(0);
    expect(listed.stdout).toContain(hint);
    for (const command of ["clean", "focus"]) {
      const refused = run(command, "repair");
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain(hint);
    }
    expect(homeTree()).toEqual(before);
  });

  it("refuses an unreadable launch lock in the preview and real launch, then launches after repair", () => {
    const { run, launch, status, earlier, sessionId, launches } = earlierLaunchFixture("missing");
    writeState({ ...readState(), sessions: readState().sessions.filter(s => s.session_id !== sessionId) });
    const lock = join(status, "repair.launch.lock");
    const manifest = join(launches, earlier + ".json");
    const marker = join(status, "..", "on-start-ran");
    mkdirSync(lock, { mode: 0o000 });
    try {
      const notice = `launch lock unreadable: ${lock}; left in place`;
      for (const command of [["status", "--once"], ["clean", "--orphans", "repair"]]) {
        const result = run(...command);
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain(notice);
        expect(existsSync(manifest)).toBe(true);
      }
      const reason = `launch lock unreadable: ${lock} (EACCES). Fix its permissions or remove it, then retry.`;
      const preview = launch("--dry-run");
      // N1: the real run refuses before the prompts and the on-start hook.
      const real = launch("--on-start", `touch ${marker}`);
      expect.soft(preview.status, preview.stderr).toBe(2);
      expect.soft(preview.stdout).toContain(`-- summon dry-run: a real run refuses: ${reason}`);
      expect.soft(preview.stdout).not.toContain('"initial_windows":');
      expect.soft(real.status, real.stderr).toBe(2);
      expect.soft(real.stderr).toContain(`summon: error: ${reason}\n`);
      expect(real.stderr).not.toContain("SUMMON_DEBUG");
      expect(opsOf(rexCalls())).not.toContain("api call session.create");
      expect(existsSync(manifest)).toBe(true);
      expect(existsSync(marker)).toBe(false);
    } finally {
      chmodSync(lock, 0o700);
    }
    const repaired = launch("--on-start", `touch ${marker}`);
    expect(repaired.status, repaired.stderr).toBe(0);
    expect(existsSync(marker)).toBe(true);
    expect(opsOf(rexCalls()).filter(op => op === "api call session.create")).toHaveLength(1);
    expect(existsSync(lock)).toBe(false);
  });

  it("previews recovery of an unreadable record without changing the home or Rex session", () => {
    const { launch, adoption, homeTree } = earlierLaunchFixture("unreadable");
    const before = homeTree();
    const preview = launch("--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stderr).toBe(`summon: note: a real run reports: ${adoption}\n`);
    expect(preview.stdout).toContain("-- summon dry-run: a real run switches to [repair] and launches nothing");
    expect(opsOf(rexCalls())).not.toContain("do session.select");
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
    expect(homeTree()).toEqual(before);
  });

  it("replaces an unreadable record and removes the launch files when its session is gone", () => {
    const { launch, earlier, file, sessionId, launches } = earlierLaunchFixture("unreadable");
    writeState({ ...readState(), sessions: readState().sessions.filter(s => s.session_id !== sessionId) });
    const created = launch();
    expect(created.status, created.stderr).toBe(0);
    expect(created.stderr).toContain(`removed the files of earlier launch ${earlier} (its Rex session is gone)`);
    expect(opsOf(rexCalls()).filter(op => op === "api call session.create")).toHaveLength(1);
    expect(readdirSync(launches).filter(name => name.startsWith(earlier))).toEqual([]);
    expect((JSON.parse(readFileSync(file, "utf8")) as {launchId: string}).launchId).not.toBe(earlier);
  });

  it("recovers an unreadable record by selecting its live session once", () => {
    const { launch, earlier, file, sessionId, adoption } = earlierLaunchFixture("unreadable");
    const recovered = launch();
    expect(recovered.status, recovered.stderr).toBe(0);
    expect(recovered.stderr).toBe(`summon: note: ${adoption}\nWorkspace [repair] is already running in Rex; switched to it (use --new-window for a fresh one)\n`);
    expect(opsOf(rexCalls()).filter(op => op === "do session.select")).toHaveLength(1);
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({launchId: earlier, rex: {sessionId}});
  });

  it("refuses recovery from another checkout without changing the unreadable record", () => {
    const { file, dir, run, homeTree } = earlierLaunchFixture("unreadable");
    const foreign = join(dir, "repair");
    mkdirSync(foreign);
    for (const flags of [["--dry-run"], []]) {
      const before = homeTree();
      const refused = run(foreign, "--editor", "sleep 300", ...flags);
      expect(refused.status, refused.stderr).toBe(2);
      expect(flags.length ? refused.stdout : refused.stderr).toContain(`Workspace [repair] belongs to ${dir}. Register ${foreign} under a different name`);
      expect(homeTree()).toEqual(before);
      expect(readFileSync(file, "utf8")).toBe("{");
    }
    expect(opsOf(rexCalls())).not.toContain("do session.select");
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
  });

  it("BE-L1: two concurrent launches of one project create one session; the second waits, then switches to it", { timeout: 60_000 }, async () => {
    // An earlier launch whose session is gone: each launcher's early P2 decision then lists the server (`ls`) and proceeds.
    const first = summon("delta");
    expect(first.status, first.stderr).toBe(0);
    // Its detached launcher-tab close must land in this test: a late one would end the next test's launcher tab.
    expect(await settle(() => !launcherAlive())).toBe(true);
    writeState({ ...readState(), sessions: readState().sessions.filter((s) => s.label !== "delta") });
    // session.create is held until both launchers are past their early decision; the launcher tab is an agent's,
    // so no exit-time close touches the fake state meanwhile.
    const gate = join(root, "create.gate");
    writeFileSync(gate, "");
    writeState({ ...readState(), createGate: gate, foreground: "agent" });
    writeFileSync(logFile, "");
    const calls = () => readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { argv: string[]; caller: number });
    const isOp = (argv: string[], op: string) => opsOf([argv])[0] === op;
    // The hook runs in each caller before the per-project create lock. Record both invocations in this checkout.
    writeFileSync(join(binDir, "record-start"), '#!/bin/sh\nprintf "%s\\n" "$$" >> hook-calls\n', { mode: 0o700 });
    const pending = Promise.all([summonAsync("delta", "--on-start", "record-start"), summonAsync("delta", "--on-start", "record-start")]);
    // Contention, not two launches far apart: one launcher is inside session.create while the other has already
    // made its early decision (its `ls`), so the second must wait on the lock.
    const contended = await settle(() => {
      const log = calls();
      const creator = log.find((c) => isOp(c.argv, "api call session.create"))?.caller;
      return creator !== undefined && log.some((c) => c.caller !== creator && isOp(c.argv, "ls"));
    }, 20_000);
    rmSync(gate, { force: true });
    const runs = await pending;
    expect(contended).toBe(true);
    const hookCalls = readFileSync(join(projectDir("delta"), "hook-calls"), "utf8").trim().split("\n");
    expect(hookCalls).toHaveLength(2);
    expect(new Set(hookCalls).size).toBe(2);
    for (const run of runs) expect(run.status, run.stderr).toBe(0);
    expect(opsOf(rexCalls()).filter((op) => op === "api call session.create")).toHaveLength(1);
    const sessions = readState().sessions.filter((s) => s.label === "delta");
    expect(sessions).toHaveLength(1);
    expect(runs.filter((run) => run.stdout.includes("Workspace [delta] ready in Rex."))).toHaveLength(1);
    expect(runs.filter((run) => run.stderr.includes("Workspace [delta] is already running in Rex; switched to it (use --new-window for a fresh one)"))).toHaveLength(1);
    expect(record("delta")).toMatchObject({ backend: "rex", rex: { sessionId: sessions[0]!.session_id } });
  });

  it("keeps the launcher tab when the launch printed a note", async () => {
    const run = summon("gamma", "--maximize");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain("summon: note: Rex cannot honor maximize; ignored");
    await settle(() => false, 1000);
    expect(launcherAlive()).toBe(true);
    expect(opsOf(rexCalls()).filter((op) => op === "kill" || op === "window close" || op === "block call")).toEqual([]);
  });
});

describe("a session Rex restored after a server restart (D6, plan R1)", () => {
  it("status --once reads active while the launch starts, restored with the hint once the root receipt remains without markers, active again with live markers; a Ghostty record is untouched", () => {
    mkdirSync(projectDir("iota"), { recursive: true });
    const launched = summon("iota");
    expect(launched.status, launched.stderr).toBe(0);
    const ghostty = join(statusDir, "kappa.json");
    const ghosttyBytes = JSON.stringify({ project: "kappa", directory: projectDir("iota"), pid: 1, startedAt: "2026-12-01T10:00:00.000Z", layout: "minimal", panes: ["editor"], source: "summon", version: 1, backend: "ghostty", launchId: "00000000-0000-4000-8000-0000000000aa" });
    writeFileSync(ghostty, ghosttyBytes);
    const status = () => spawnSync(process.execPath, [cliBuild("production"), "status", "--once"], { cwd: home, env: env(), encoding: "utf8", input: "", timeout: 30_000 });

    // The record is published on the create answer, before the root shell runs the bootstrap: still starting, active.
    const starting = status();
    expect(starting.status, starting.stderr).toBe(0);
    expect(starting.stdout.split("\n").find((line) => line.includes("iota"))).toContain("active");
    expect(starting.stdout).not.toContain("run summon iota to restart its commands");

    // A Rex restart: the root pane's receipt remains, the trap removed the markers, the session came back.
    const { launchId, rex: identity } = JSON.parse(readFileSync(join(statusDir, "iota.json"), "utf8")) as { launchId: string; rex: { sessionId: string; rootBlockId: string; blocks: Array<{ name: string; blockId: string }> } };
    const rootPane = identity.blocks.find((b) => b.blockId === identity.rootBlockId)!.name;
    writeFileSync(join(statusDir, "iota.launches", `${launchId}.pane.${rootPane}`), `${identity.sessionId}\n${identity.rootBlockId}\n`);
    const restored = status();
    expect(restored.status, restored.stderr).toBe(0);
    const iota = restored.stdout.split("\n").find((line) => line.includes("iota"))!;
    expect(iota).toContain("restored");
    expect(restored.stdout).toContain("restored by Rex after a server restart; run summon iota to restart its commands");
    expect(restored.stdout.split("\n").find((line) => line.includes("kappa"))).not.toContain("restored");

    markRunning("iota");
    const running = status();
    expect(running.status, running.stderr).toBe(0);
    expect(running.stdout.split("\n").find((line) => line.includes("iota"))).toContain("active");
    expect(running.stdout).not.toContain("run summon iota to restart its commands");
    expect(readFileSync(ghostty, "utf8")).toBe(ghosttyBytes);
  });
});

describe("Rex background panes through the built CLI and the fake rex (plan Phase 1)", () => {
  it("floats and minimizes the pane between the create and the app selection, then says so", async () => {
    writeBackgroundLayout(home);
    const run = summon("epsilon", "--layout", "bgtree");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Workspace [epsilon] ready in Rex (minimized: server; summon focus epsilon server shows one).");
    expect(run.stderr).toBe("");
    const created = readState().sessions.find((s) => s.label === "epsilon")!;
    const window = created.windows[0]!;
    expect(window.blocks).toHaveLength(2);
    expect(window.floating).toEqual([expect.objectContaining({ block: window.blocks[1], state: "minimized" })]);
    expect(record("epsilon")).toMatchObject({ rex: { sessionId: created.session_id, rootBlockId: window.blocks[0] } });
    expect(await settle(() => !launcherAlive())).toBe(true);
    expect(opsOf(rexCalls()).slice(0, 8)).toEqual([
      "whoami", "ls", "api call session.create", "api describe session.set_layer_state", "api call session.float_block", "api call session.set_layer_state", "api call client.list", "do session.select",
    ]);
  });

  it("S1: a Rex build without session.set_layer_state keeps the pane in the layout, says so and still launches", () => {
    writeBackgroundLayout(home);
    writeState({ ...readState(), noLayerState: true });
    const run = summon("zeta", "--layout", "bgtree");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Workspace [zeta] ready in Rex.");
    expect(run.stdout).not.toContain("minimized:");
    expect(run.stderr).toContain("summon: note: this Rex build cannot minimize floating panes (session.set_layer_state is missing); server stays in the layout. Update Rex to use background panes.\n");
    const window = readState().sessions.find((s) => s.label === "zeta")!.windows[0]!;
    expect(window.floating ?? []).toEqual([]);
    expect(opsOf(rexCalls())).not.toContain("api call session.float_block");
  });

  it("S6: a lost create answer leaves the background pane tiled; the next launch adopts the session and minimizes it, without a second create", { timeout: 60_000 }, async () => {
    writeBackgroundLayout(home);
    writeState({ ...readState(), createMode: "lost" });
    const lost = summon("eta", "--layout", "bgtree");
    expect(lost.status).not.toBe(0);
    expect(lost.stderr).toContain("Rex did not confirm the workspace");
    const session = readState().sessions.find((s) => s.label === "eta")!;
    expect(session.windows[0]!.floating ?? []).toEqual([]);
    // The manifest, written before the create, carries the intent; the pane shells write their files late.
    const launches = join(statusDir, "eta.launches");
    const manifestName = readdirSync(launches).find((f) => f.endsWith(".json"))!;
    const manifest = JSON.parse(readFileSync(join(launches, manifestName), "utf8")) as { launchId: string; paneOrder: string[]; minimize?: string[] };
    expect(manifest.minimize).toEqual(["server"]);
    manifest.paneOrder.forEach((pane, i) => writeFileSync(join(launches, `${manifest.launchId}.pane.${pane}`), `${session.session_id}\n${session.windows[0]!.blocks[i]}\n`));

    writeState({ ...readState(), createMode: undefined } as FakeState);
    const firstLaunch = rexCalls();
    writeFileSync(logFile, "");
    const next = summon("eta", "--layout", "bgtree");
    expect(next.status, next.stderr).toBe(0);
    expect(next.stderr).toContain(`summon: note: adopted earlier launch ${manifest.launchId} of eta (Rex session ${session.session_id})`);
    expect(next.stderr).toContain("Workspace [eta] is already running in Rex; switched to it");
    const adopted = readState().sessions.find((s) => s.label === "eta")!.windows[0]!;
    expect(adopted.floating).toEqual([expect.objectContaining({ block: adopted.blocks[1], state: "minimized" })]);
    expect(record("eta")).toMatchObject({ launchId: manifest.launchId });
    expect(readState().sessions.filter((s) => s.label === "eta")).toHaveLength(1);
    // One create in total: the first launch sent it, the second never did.
    expect(opsOf([...firstLaunch, ...rexCalls()]).filter((op) => op === "api call session.create")).toHaveLength(1);
  });
});

describe("live ports through the built CLI and a fake rex (plan 2026-11-19-rex-live-ports)", () => {
  const PORTS_REPLY = { status: "ok", ports: [
    { port: 3000, address: "127.0.0.1", protocol: "tcp", first_seen_at: "2026-11-19T06:29:32Z", pid: 7 },
    { port: 52206, address: "127.0.0.1", protocol: "tcp", first_seen_at: "2026-11-19T06:29:32Z", pid: 8 },
  ], processes: [{ pid: 7, user_id: 501, name: "node", argv0: "node" }, { pid: 8, user_id: 501, name: "2.1.328", argv0: "claude" }] };

  function cli(...args: string[]) {
    const run = spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd: home, env: env(), encoding: "utf8", input: "", timeout: 30_000 });
    if (run.error) throw run.error;
    return run;
  }

  let rootBlock = "";
  beforeAll(() => {
    // A second project claims 3000 in package.json (no trust needed); theta's root pane will hold it.
    mkdirSync(projectDir("web"), { recursive: true });
    writeFileSync(join(projectDir("web"), "package.json"), JSON.stringify({ scripts: { dev: "vite --port 3000" } }));
  });

  it("ports shows a held conflict and hides the agent port; --json lists both; inspect lists both on the pane", { timeout: 60_000 }, () => {
    mkdirSync(projectDir("theta"), { recursive: true });
    const launched = summon("theta");
    expect(launched.status, launched.stderr).toBe(0);
    rootBlock = record("theta").rex.rootBlockId;
    markRunning("theta");
    expect(cli("add", "web", projectDir("web")).status).toBe(0);
    writeState({ ...readState(), ports: { [rootBlock]: PORTS_REPLY } });

    const text = cli("ports");
    expect(text.status, text.stderr).toBe(0);
    expect(text.stdout).toMatch(/3000\s+web\s+package\.json.*held by theta\/editor \(node\).*conflict/);
    expect(text.stdout).toMatch(/3000\s+theta\s+live\s.*editor \(node\)/);
    expect(text.stdout).toContain("Port 3000 is held by theta/editor (node); web (package.json) claims it");
    expect(text.stdout).not.toContain("52206");
    expect(text.stdout).toContain("1 ephemeral live port hidden; summon inspect theta lists them.");

    const json = JSON.parse(cli("ports", "--json").stdout) as { live: Array<{ port: number; project: string; pane: string; ephemeral: boolean }>; conflicts: Array<{ kind: string; port: number }> };
    expect(json.live.filter((l) => l.project === "theta").map((l) => [l.port, l.pane, l.ephemeral])).toEqual([[3000, "editor", false], [52206, "editor", true]]);
    expect(json.conflicts).toContainEqual(expect.objectContaining({ kind: "held", port: 3000 }));

    const inspected = cli("inspect", "theta");
    expect(inspected.status, inspected.stderr).toBe(0);
    expect(inspected.stdout).toContain("    ports: 3000 127.0.0.1 (node), 52206 127.0.0.1 (claude)");
    expect((JSON.parse(cli("inspect", "theta", "--json").stdout) as { panes: Array<{ name: string; ports?: unknown[] }> }).panes.find((p) => p.name === "editor")!.ports).toHaveLength(2);

    // doctor: the held conflict is a FAIL and the run exits 2, whatever else it checks.
    const doctor = cli("doctor");
    expect(doctor.status, doctor.stdout).toBe(2);
    expect(doctor.stdout.split("\n").find((line) => line.includes("Port 3000 is held by theta/editor (node); web (package.json) claims it"))).toMatch(/FAIL/);
  });

  it("a server without the method: static table, the API 16 note, exit 0 and no ports call", () => {
    writeState({ ...readState(), noPorts: true, ports: { [rootBlock]: PORTS_REPLY } });
    const run = cli("ports");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toMatch(/3000\s+web\s+package\.json/);
    expect(run.stdout).toContain("note: this Rex server has no live ports (needs API 16 or later)");
    expect(rexCalls().some((argv) => argv.at(-1) === "ports")).toBe(false);
    const inspected = cli("inspect", "theta");
    expect(inspected.status).toBe(0);
    expect(inspected.stdout).toContain("live ports: this Rex server has no live ports (needs API 16 or later)");
  });

  // AR-M1 (v2.2.2 known issue 8): one pane without the method is a per-pane note in ports and inspect alike.
  it("one pane without the method: ports and inspect both read the other panes and name the pane that does not support live ports (WB I4)", () => {
    const { blocks } = record("theta").rex as unknown as { blocks: Array<{ blockId: string }> };
    const other = blocks.find((b) => b.blockId !== rootBlock)!.blockId;
    writeState({ ...readState(), noPorts: false, noPortsBlocks: [rootBlock], ports: { [other]: PORTS_REPLY } });
    const run = cli("ports", "--json");
    expect(run.status, run.stderr).toBe(0);
    const json = JSON.parse(run.stdout) as { live: Array<{ project: string; port: number }>; notes: Array<{ project: string; status: string; reason: string }> };
    expect(json.live.filter((l) => l.project === "theta").map((l) => l.port)).toEqual([3000, 52206]);
    expect(json.notes).toContainEqual(expect.objectContaining({ project: "theta", status: "partial", reason: "pane editor does not support live ports" }));
    const inspected = cli("inspect", "theta");
    expect(inspected.status, inspected.stderr).toBe(0);
    expect(inspected.stdout).toContain("live ports: pane editor does not support live ports");
    expect(inspected.stdout).not.toContain("this Rex server has no live ports");
    expect(inspected.stdout).toContain("    ports: 3000 127.0.0.1 (node), 52206 127.0.0.1 (claude)");
  });

  it("a server that does not answer in time: the command ends at its deadline with a note and exit 0", { timeout: 30_000 }, () => {
    writeState({ ...readState(), portsDelayMs: 15_000, ports: { [rootBlock]: PORTS_REPLY } });
    const started = Date.now();
    const run = cli("ports");
    const took = Date.now() - started;
    expect(run.status, run.stderr).toBe(0);
    expect(took).toBeLessThan(7000);
    // Every running workspace of this suite shares the slow server, so the note names them all.
    expect(run.stdout).toMatch(/note: live ports incomplete for [^\n]*\btheta\b[^\n]* \(timed out\)/);
  });
});
