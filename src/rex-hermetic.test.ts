import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeTab, writeFakeOsascript } from "./fixtures/fake-osascript.js";
import { oneWindow } from "./fixtures/ghostty-sandbox.js";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import { cliBuild } from "./fixtures/cli-builds.js";
import { monitorEnter } from "./fixtures/monitor-enter.js";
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
const input = (rest[0] === "api" || (rest[0] === "block" && rest[1] === "call")) && rest[rest.length - 1] === "-" ? fs.readFileSync(0, "utf8") : undefined;
fs.appendFileSync(logFile, JSON.stringify({ argv, input, caller: process.ppid }) + "\n");
const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
// Atomic (write, then rename): the test and other fakes read this file while it is replaced, and a plain write truncates it first.
const save = () => { const tmp = stateFile + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(state, null, 2)); fs.renameSync(tmp, stateFile); };
const print = (value) => process.stdout.write(JSON.stringify(value) + "\n");
// Rex session ids are UUIDv7: the first 48 bits are the time.
const id = (kind) => kind + ":" + (kind === "session" ? Date.now().toString(16).padStart(12, "0").replace(/^(.{8})(.{4})$/, "$1-$2") + "-7" + randomUUID().slice(15) : randomUUID());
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
if (state.down) { process.stderr.write("Error: could not connect to server.sock: connection refused\n"); process.exit(1); }
// Deliver the interrupt while the caller is still blocked inside this fake Rex operation.
// A block call is named by its method (block.write, block.process); the args may follow as "-" (stdin).
const operation = cmd === "api" && sub === "call" ? method : cmd === "do" ? sub : cmd === "block" && sub === "call" ? "block." + rest[rest.length - (rest[rest.length - 1] === "-" ? 2 : 1)] : cmd;
if (state.interruptDuring === operation || (state.interruptDuring === "confirmation" && cmd === "whoami" && state.created)) {
  process.once("exit", () => process.kill(process.ppid, "SIGINT"));
}
if (cmd === "whoami") {
  if (state.publishOnProbe) fs.writeFileSync(state.publishOnProbe.file, state.publishOnProbe.value);
  print({ host_id: "host-fake", session_id: process.env.REX_SESSION, endpoint: "fake", instance_id: state.instance, api_revision: state.apiRevision });
}
else if (cmd === "version") process.stdout.write("rex 1.1.0-preview.5\napi: revision 77\n");
else if (cmd === "api" && method === "server.diagnostics") {
  if (state.diagnostics === "timeout") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000);
  print(state.diagnostics);
}
else if (cmd === "ls") {
  if (state.lsError) { process.stderr.write("Error: boom\n"); process.exit(1); }
  const sessions = state.emptyServer && argv.includes(state.emptyServer) ? [] : state.sessions;
  print({ sessions: sessions.map((s) => ({ session_id: s.session_id, label: s.label })) });
}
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
else if (cmd === "api" && method === "session.view") {
  const s = find(JSON.parse(input).session_id); if (!s) notFound();
  const v = view(s);
  if (state.omitFirstBlock) {
    v.windows[0].layers[0].blocks.shift();
    delete state.omitFirstBlock;
    save();
  }
  const locked = () => fs.existsSync(require("node:path").join(process.env.HOME, ".config", "summon", "status", s.label + ".launch.lock"));
  if (state.wrongAt === "second" && !state.firstView) {
    state.firstView = true;
    save();
  } else if (state.wrongView && (state.wrongAt !== "lock" || locked())) {
    v.session_id = id("session");
    if (state.wrongView === "empty") v.windows = [];
    else for (const w of v.windows) w.label = "unrelated";
  }
  print(v);
}
else if (cmd === "api" && method === "client.list") {
  if (state.clientListError) { process.stderr.write("Error: boom\n"); process.exit(1); }
  print({ clients: state.clients });
}
else if (cmd === "focus") print({});
else if (cmd === "api" && method === "session.create") {
  // BE-L1: the test holds session.create (at most 8 s) until it removes the gate file, then the fake reads the state again.
  if (state.createGate) { const deadline = Date.now() + 8000; while (fs.existsSync(state.createGate) && Date.now() < deadline) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); Object.assign(state, JSON.parse(fs.readFileSync(stateFile, "utf8"))); }
  // The connection texts of Rex 1.0.1: the request was never sent.
  if (state.createMode === "no-server") { process.stderr.write("Error: no Rex server is running at /tmp/fake.sock, and this is a sandbox, so it did not start one here.\n"); process.exit(4); }
  if (state.createMode === "connect-timeout") { process.stderr.write("Error: connecting to Rex server unix:///tmp/fake.sock timed out after 10s; increase --timeout: context deadline exceeded\n"); process.exit(4); }
  if (state.createMode === "rejected") { process.stderr.write("Error: stream response \"control-1\" failed: bad layout (status=400 code=bad_request)\n"); process.exit(1); }
  // The text of a Mac without a free pty, measured on Rex 1.0.1: the server closes what it made, then answers.
  const internal = () => { process.stderr.write("Error: stream response \"control-1\" failed: initial_windows[0]: creating terminal: open /dev/ptmx: no pty is free: device not configured (status=500 code=internal)\n"); process.exit(1); };
  if (state.createMode === "internal-unlisted") { state.lsError = true; save(); }
  if (state.createMode === "internal" || state.createMode === "internal-unlisted") internal();
  const request = JSON.parse(input);
  const first = request.initial_windows[0];
  const s = { session_id: id("session"), label: request.label, windows: [{ window_id: id("window"), label: first.window_label, blocks: leaves(first.layout).map(() => id("block")) }] };
  state.sessions.push(s);
  if (state.interruptDuring === "confirmation") state.created = true;
  if (state.afterCreate !== undefined) state.instance = state.afterCreate;
  save();
  // A lost answer: the session exists on the server, the CLI reports a timeout.
  if (state.createMode === "lost") { process.stderr.write("Error: request timed out\n"); process.exit(1); }
  if (state.createMode === "internal-made") internal();
  // The Go runtime of the CLI after SIGQUIT: status 2, as for a usage error.
  if (state.createMode === "crash") { process.stderr.write("SIGQUIT: quit\nPC=0x18a6d41fc m=0 sigcode=0\n\ngoroutine 0 gp=0x1053c2f60 m=0 mp=0x1053c3ae0 [idle]:\n"); process.exit(2); }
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
else if (cmd === "block" && sub === "call" && rest[rest.length - 1] === "title") print({ title: "zsh" });
else if (cmd === "block" && sub === "call" && rest[rest.length - 1] === "program_status") print({ records: [] });
// D6: typing into a pane (com.superlogical.terminal.write) is recorded; a listed block fails.
else if (cmd === "block" && sub === "call" && rest[rest.length - 2] === "write") {
  const target = rest[rest.indexOf("-b") + 1];
  if (!state.sessions.some((s) => s.windows.some((w) => w.blocks.includes(target)))) { process.stderr.write("Error: no open block has ID " + target + "\n"); process.exit(3); }
  // A block closed since the read: the real Rex 1.0.1 text and exit code (nothing written); and a failure the server does
  // not explain (the outcome is unknown).
  if ((state.writeFail || []).includes(target)) { process.stderr.write("Error: block target \"" + target + "\" not found\n"); process.exit(3); }
  if ((state.writeUnknown || []).includes(target)) { process.stderr.write("Error: write failed\n"); process.exit(1); }
  const data = JSON.parse(input).data;
  state.writes = [...(state.writes || []), { block: target, data }];
  // Simulate the bootstrap and receipts without executing the command. Keep setup files for inspection.
  if (state.swallow !== target) {
    const session = find(rest[rest.indexOf("-s") + 1]);
    const [, launch, pane] = data.match(/\/([0-9a-f-]{36})\.setup\.([\w-]+)'\n$/);
    const prefix = require("node:path").join(process.env.HOME, ".config", "summon", "status", session.label + ".launches", launch);
    if (pane === JSON.parse(fs.readFileSync(prefix + ".json", "utf8")).paneOrder[0]) {
      fs.writeFileSync(prefix + ".pid", process.env.FAKE_ROOT_PID + "\n");
      fs.writeFileSync(prefix + ".active", launch + "\n");
    }
    fs.writeFileSync(prefix + ".pane." + pane, session.session_id + "\n" + target + "\n");
    if (state.stopAfterWrite) {
      state.down = true;
      for (const marker of [".pid", ".active"]) fs.rmSync(prefix + marker, { force: true });
    }
  }
  save();
  print({ bytes_written: Buffer.byteLength(JSON.parse(input).data) });
}
// The programs Rex can start again after a server restart: the ones the test gave the block, else none.
else if (cmd === "block" && sub === "call" && rest[rest.length - 1] === "program_resume_records") print({ records: ((state.foregrounds || {})[rest[rest.indexOf("-b") + 1]] || {}).records || [] });
// D6: a block with a foreground program in the state answers with it (a restored pane's shell, or a program).
else if (cmd === "block" && rest.includes("process") && (state.foregrounds || {})[rest[rest.indexOf("-b") + 1]]) print(state.foregrounds[rest[rest.indexOf("-b") + 1]]);
else if (cmd === "block" && rest.includes("process")) print({ foreground: { pid: state.foreground === "agent" ? 1 : process.ppid, name: "node" }, ancestors: [{ pid: 1, name: "zsh" }] });
else if (cmd === "kill") { const s = find(rest[1]); if (!s) notFound(); state.sessions = state.sessions.filter((x) => x !== s); save(); }
else if (cmd === "window" && sub === "close") { const s = find(rest[rest.indexOf("-s") + 1]); if (!s) notFound(); s.windows = s.windows.filter((w) => w.window_id !== rest[rest.length - 1]); save(); }
else { process.stderr.write("unexpected fake rex operation: " + argv.join(" ") + "\n"); process.exit(2); }
`;

interface ProcessInfo {
  foreground: { pid: number; name: string; argv0?: string };
  child: { pid: number; name: string };
  ancestors: Array<{ pid: number; name: string }>;
  /** What `program_resume_records` answers for the block. */
  records?: Array<{ program: string; owner: { pid: number } }>;
}

interface FakeFloating { layer_id: string; block: string; bounds: number[]; state?: "minimized" }
interface FakeSession { session_id: string; label: string; windows: Array<{ window_id: string; label: string; blocks: string[]; floating?: FakeFloating[] }> }
interface FakeState {
  instance?: string;
  apiRevision?: number;
  diagnostics?: unknown;
  publishOnProbe?: { file: string; value: string };
  afterCreate?: string;
  wrongView?: "empty" | "populated";
  wrongAt?: "second" | "lock";
  emptyServer?: string;
  omitFirstBlock?: boolean;
  sessions: FakeSession[]; clients: unknown[]; createMode?: "lost" | "rejected" | "crash" | "internal" | "internal-made" | "internal-unlisted" | "no-server" | "connect-timeout"; foreground?: "agent"; createGate?: string;
  interruptDuring?: string;
  /** Every `rex ls` fails. */ lsError?: boolean;
  /** A Rex build without session.set_layer_state (preview.24). */ noLayerState?: boolean;
  /** `block call ports` answers by block id (live ports, plan 2026-11-19-rex-live-ports). */ ports?: Record<string, unknown>;
  /** A server older than API 16: no ports method. */ noPorts?: boolean;
  /** Blocks that answer "has no method" on a server that has it (v2.2.2 known issue 8). */ noPortsBlocks?: string[];
  /** Every ports call waits this long. */ portsDelayMs?: number;
  /** D6: `block call process` foreground per block id. */ foregrounds?: Record<string, ProcessInfo>;
  /** D6: what `block call write` typed, in order. */ writes?: Array<{ block: string; data: string }>;
  /** The server stops after the first write, and the root pane's trap ends its markers. */ stopAfterWrite?: boolean; down?: boolean;
  /** Delivered write whose line the pane never runs. */ swallow?: string | undefined;
  /** D6: blocks whose `block call write` fails. */ writeFail?: string[];
  /** D6: blocks whose `block call write` fails without an explanation (outcome unknown). */ writeUnknown?: string[];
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
const rexLog = (file = logFile) => readFileSync(file, "utf8").trim().split("\n").filter(Boolean)
  .map(line => JSON.parse(line) as { argv: string[]; input?: string; caller: number });
const rexCalls = (): string[][] => rexLog().map(call => call.argv);
const createRequests = () => rexLog().filter(call => call.argv.includes("session.create"));
/** Each call's operation without its global flags: `api call <method>`, `block call`, `window close`, `do <action>`, else the command. */
const opsOf = (calls: string[][]) => calls.map((argv) => {
  const words = argv.filter((a, i) => !["--color", "--timeout", "-S", "-C"].includes(argv[i - 1] ?? "") && !a.startsWith("-"));
  return words.slice(0, words[0] === "api" ? 3 : ["block", "window", "do"].includes(words[0] ?? "") ? 2 : 1).join(" ");
});
const launcherAlive = () => readState().sessions.some((s) => s.session_id === LAUNCHER.session_id);
const record = (project: string) => JSON.parse(readFileSync(join(statusDir, `${project}.json`), "utf8")) as { launchId: string; backend: string; rex: { sessionId: string; rootBlockId: string } };

/** The markers a running launch's bootstrap writes (the fake runs no shell): this test process stands in for the root shell. */
function markRunning(project: string): void {
  bootstrapped(join(statusDir, `${project}.launches`), record(project).launchId);
}

/**
 * D6: a root shell writes its markers before its receipt (one `&&` chain), so a fixture that writes the receipts of a
 * launch that is running writes the markers too; receipts alone are what a Rex server restart leaves (`restored`).
 */
function bootstrapped(launches: string, launchId: string): void {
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
    FAKE_REX_STATE: stateFile, FAKE_REX_LOG: logFile, FAKE_ROOT_PID: String(process.pid),
  };
}

function summon(project: string, ...flags: string[]) {
  return summonWith(project, {}, ...flags);
}

function summonWith(project: string, extra: NodeJS.ProcessEnv, ...flags: string[]) {
  const run = spawnSync(process.execPath, [cliBuild("production"), ".", "--editor", "sleep 300", "--sidebar", "sleep 300", "--layout", "minimal", ...flags], { cwd: projectDir(project), env: { ...env(), ...extra }, encoding: "utf8", input: "", timeout: 30_000 });
  if (run.error) throw run.error;
  return run;
}

/** `summon` without waiting for it, so several can run at once. */
function summonAsync(project: string, ...flags: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return runAsync(projectDir(project), env(), [".", "--editor", "sleep 300", "--sidebar", "sleep 300", "--layout", "minimal", ...flags]);
}

function runAsync(cwd: string, environment: NodeJS.ProcessEnv, args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [cliBuild("production"), ...args], { cwd, env: environment, stdio: ["ignore", "pipe", "pipe"] });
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

/** A separate registry and Rex state for tests that change the selected server, shell or client. */
function privateWorkspace(project: string) {
  const dir = projectDir(project);
  mkdirSync(dir);
  const state = join(dir, "state.json");
  const config = join(dir, ".config", "summon");
  const save = (value: FakeState) => writeFileSync(state, JSON.stringify(value));
  const read = () => JSON.parse(readFileSync(state, "utf8")) as FakeState;
  save({ sessions: [], clients: [CLIENT] });
  const environment = { ...env(), HOME: dir, FAKE_REX_STATE: state, REX_BLOCK: "", REX_SESSION: "" };
  const withInput = (input: string, extra: NodeJS.ProcessEnv, ...args: string[]) => {
    const result = spawnSync(process.execPath, [cliBuild("production"), ...args], {
      cwd: dir, env: { ...environment, ...extra }, encoding: "utf8", input, timeout: 30_000,
    });
    if (result.error) throw result.error;
    return result;
  };
  const run = (extra: NodeJS.ProcessEnv, ...args: string[]) => withInput("", extra, ...args);
  return { dir, config, status: join(config, "status"), run, withInput, environment, save, read };
}

describe("Rex server diagnostics through the built CLI", () => {
  it("adds the recorded physical footprint and counts to verbose doctor only", () => {
    const { run, read, save } = privateWorkspace("diagnostics");
    const instance = "5621764a-251f-4b85-ac04-6c04ece29191";
    const diagnostics = {
      instance_id: instance, counts: { sessions: 1, clients: 1 },
      process: { memory_bytes: 23626616, memory_kind: "phys_footprint", rss_bytes: 48627712, threads: 20, open_files: 22 },
    };
    save({ sessions: [LAUNCHER], clients: [], apiRevision: 77, instance, diagnostics });
    const snapshot = read();
    const plain = run({}, "doctor");
    expect(plain.stdout).toContain(`Rex server reachable at ${SERVER}`);
    expect(plain.stdout).toContain("no Rex app connected");
    expect(plain.stdout).not.toMatch(/physical footprint|Rex server diagnostics/);
    expect(opsOf(rexCalls())).toEqual(["version", "whoami", "api call client.list"]);
    const verbose = run({}, "doctor", "--verbose");
    const line = "  INFO  Rex server uses 22.53 MiB physical footprint, 20 threads, 22 open files, 1 session";
    expect(verbose.stdout.split("\n")).toContain(line);
    expect(verbose.stdout).toContain("no Rex app connected");
    expect(verbose.status).toBe(plain.status);
    expect(verbose.stderr).toBe(plain.stderr);
    expect(plain.stdout).toMatch(/\d+\/\d+ checks passed/);
    expect(verbose.stdout.split("Diagnostic info:")[0]!.replace(line + "\n", "").trim()).toBe(plain.stdout.split("Exit code 2:")[0]!.trim());
    expect(opsOf(rexCalls()).slice(3)).toEqual(["version", "whoami", "api call client.list", "api call server.diagnostics"]);
    expect(rexLog().at(-1)).toMatchObject({
      argv: ["--color", "never", "--timeout", "1s", "--autostart=false", "-S", SERVER, "api", "call", "server.diagnostics", "-"], input: "{}",
    });
    expect(read()).toEqual(snapshot);
  });

  it("survives a diagnostics timeout, discards a replacement server sample and reads again", () => {
    const { run, read, save } = privateWorkspace("diagnostics-retry");
    const instance = "5621764a-251f-4b85-ac04-6c04ece29191";
    save({ ...read(), apiRevision: 77, instance });
    const plain = run({}, "doctor");
    const reports = [
      ["timeout", "diagnostics unavailable"],
      [{ instance_id: "6621764a-251f-4b85-ac04-6c04ece29191", counts: { sessions: 999 }, label: "forbidden-metric\u001b" }, "diagnostics unavailable"],
      [{ instance_id: instance, counts: { sessions: 0 } }, "uses 0 sessions"],
    ] as const;
    for (const [diagnostics, info] of reports) {
      save({ ...read(), diagnostics });
      writeFileSync(logFile, "");
      const result = run({}, "doctor", "--verbose");
      expect(result.status).toBe(plain.status);
      expect(result.stderr).toBe(plain.stderr);
      expect(result.stdout).toContain(`INFO  Rex server ${info}`);
      expect(result.stdout).not.toMatch(/999 sessions|forbidden-metric/);
      expect(opsOf(rexCalls())).toEqual(["version", "whoami", "api call client.list", "api call server.diagnostics"]);
    }
  });

  it("explains the existing flag in doctor help without contacting Rex", () => {
    const { run } = privateWorkspace("diagnostics-help");
    const help = run({}, "doctor", "--help");
    expect(help.status).toBe(0);
    expect(help.stdout.replace(/\s+/g, " ")).toMatch(/--verbose .*Rex server diagnostics/);
    expect(rexCalls()).toHaveLength(0);
  });

  it("does not sample the server during launch, status, ports, briefing or the picker", () => {
    const { run, dir, read, save, withInput } = privateWorkspace("diagnostics-skipped");
    save({ ...read(), apiRevision: 77, instance: "5621764a-251f-4b85-ac04-6c04ece29191" });
    for (const args of [
      ["add", "quiet", dir], ["quiet", "--editor", "sleep 600", "--sidebar", "sleep 601", "--layout", "minimal"],
      ["status", "--once"], ["ports", "--json"], ["briefing"], ["quiet", "--dry-run"], ["doctor"],
    ]) {
      const step = run({}, ...args);
      if (args[0] === "doctor") expect(step.stdout).toContain("Rex server reachable");
      else expect(step.status, args + ": " + step.stderr).toBe(0);
    }
    const picker = withInput("1\n", {}, "open", "--dry-run");
    expect(picker.stdout).toContain("switches to [quiet]");
    expect(opsOf(rexCalls())).not.toContain("api call server.diagnostics");
  });
});

describe("Rex launch composition through the built CLI and a fake rex (QA-M2)", () => {
  it("rejects a non-executable login shell before the hook or a fresh Rex request", () => {
    const { dir, config, status, run: cli, read, save } = privateWorkspace("pathcheck");
    const shell = join(dir, "unusable shell");
    const marker = join(dir, "hook-ran");
    mkdirSync(join(config, "layouts"), { recursive: true });
    writeFileSync(join(config, "config"), "on-stop=true\n");
    writeFileSync(join(config, "layouts", "shell-test"), "tree=editor | side\npane.editor=sleep 300\npane.side=sleep 301\n");
    expect(cli({}, "add", "pathcheck", dir).status).toBe(0);
    const probed = join(dir, "shell-probed");
    writeFileSync(shell, `#!/bin/zsh\ntouch '${probed}'\n`, { mode: 0o600 });
    const run = (args: string[], login: string, hook = "touch " + marker) =>
      cli({ SHELL: login }, "pathcheck", "--layout", "shell-test", "--on-start", hook, ...args);
    for (const flags of [[], ["--dry-run"]]) {
      const failed = run(flags, shell);
      expect(opsOf(rexCalls())).not.toContain("api call session.create");
      expect(failed.status, failed.stderr).toBe(1);
      expect(failed.stderr).toContain(shell);
      expect(failed.stderr).toContain("/bin/zsh");
      expect(failed.stderr).not.toContain("on-stop will run");
      expect(failed.stdout).not.toMatch(/created in Rex|initial_windows/);
      expect(existsSync(marker)).toBe(false);
      expect(existsSync(join(status, "pathcheck.json"))).toBe(false);
      expect(existsSync(join(status, "pathcheck.launches"))).toBe(false);
    }
    chmodSync(shell, 0o700);
    const retry = run([], shell);
    chmodSync(shell, 0o600);
    expect(retry.status, retry.stderr).toBe(0);
    expect(createRequests()).toHaveLength(1);
    expect(createRequests()[0]!.input).toContain(JSON.stringify(shell));
    expect(existsSync(probed)).toBe(false);
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(join(status, "pathcheck.json"))).toBe(true);
    const before = readFileSync(join(status, "pathcheck.json"), "utf8");
    const files = readdirSync(join(status, "pathcheck.launches"));
    expect(run([], shell).stderr).toContain("switched");
    expect(run(["--dry-run"], shell).status).toBe(0);
    expect(run(["--new-window"], shell).status).toBe(1);
    const active = read();
    save({ ...active, clients: [] });
    expect(run([], shell).stderr).toContain("no Rex app");
    expect(run(["--dry-run"], shell).stdout).toContain("no Rex app");
    save(active);
    for (const action of ["chmod 600", "rm"]) {
      const selected = join(dir, "selected");
      writeFileSync(selected, "#!/bin/zsh\n");
      chmodSync(selected, 0o700);
      rmSync(marker, { force: true });
      const hook = join(dir, "change-shell");
      writeFileSync(hook, "#!/bin/sh\necho ran >>hook-ran\n" + action + " selected\n", { mode: 0o700 });
      const late = run(["--new-window"], selected, hook);
      expect(late.status, late.stderr).toBe(1);
      expect(late.stderr).toContain(selected);
      expect(late.stderr).not.toContain("on-stop will run");
      expect(readFileSync(marker, "utf8")).toBe("ran\n");
      expect(readFileSync(join(status, "pathcheck.json"), "utf8")).toBe(before);
      expect(readdirSync(join(status, "pathcheck.launches"))).toEqual(files);
      expect(createRequests()).toHaveLength(1);
    }
    const next = run(["--new-window"], "/bin/zsh");
    expect(next.status, next.stderr).toBe(0);
    expect(createRequests()).toHaveLength(2);
  });

  it("rejects a login shell path that env would treat as an assignment (SHELL-1)", () => {
    const { dir, status, run } = privateWorkspace("shell-path");
    const parent = join(dir, "version=1");
    mkdirSync(parent);
    const hook = join(dir, "hook-ran");
    const launch = (shell: string, ...args: string[]) =>
      run({ SHELL: shell }, ".", "--editor", "sleep 300", "--layout", "minimal", "--on-start", "touch " + hook, ...args);
    for (const shell of [join(parent, "login"), join(dir, "test=shell")]) {
      symlinkSync("/bin/zsh", shell);
      for (const args of [["--dry-run"], []]) {
        const failed = launch(shell, ...args);
        expect(failed.status, failed.stdout + failed.stderr).toBe(1);
        expect(failed.stderr).toContain(shell);
        expect(failed.stderr).toContain("without '='");
        expect(failed.stderr).toContain("/bin/zsh");
        expect(failed.stdout).not.toContain("initial_windows");
      }
    }
    expect(createRequests()).toHaveLength(0);
    expect(existsSync(hook)).toBe(false);
    expect(existsSync(status) ? readdirSync(status) : []).toEqual([]);
    const alias = join(dir, "login shell");
    symlinkSync("/bin/zsh", alias);
    expect(launch(alias).status).toBe(0);
    expect(existsSync(hook)).toBe(true);
    expect(launch(join(parent, "login")).stderr).toContain("switched");
    expect(createRequests()).toHaveLength(1);
    expect(createRequests()[0]!.input).toContain(JSON.stringify(alias));
  });

  it.each(["tcp://example.test:7777", "https://example.test"])("preserves the request for %s despite local shell permissions", (server) => {
    const { dir, run } = privateWorkspace("remote-" + server.split(":")[0]);
    const shell = join(dir, "remote=shell");
    writeFileSync(shell, "", { mode: 0o600 });
    const result = run({ REX_SERVER: server, SHELL: shell }, ".", "--editor", "sleep 300", "--layout", "minimal");
    expect(result.status, result.stderr).toBe(0);
    expect(createRequests()).toHaveLength(1);
    const { argv, input } = createRequests()[0]!;
    expect(argv[argv.indexOf("-S") + 1]).toBe(server);
    expect(input).toContain(JSON.stringify(shell));
  });

  it("checks a fresh open and reports the completed switch before a named session stops", () => {
    const { dir, run, config } = privateWorkspace("prior");
    const fresh = join(dir, "fresh");
    mkdirSync(fresh);
    expect(run({}, "add", "prior", dir).status).toBe(0);
    expect(run({}, "add", "fresh", fresh).status).toBe(0);
    writeFileSync(join(config, "config"), "editor=sleep 300\nlayout=minimal\n");
    expect(run({}, "session", "add", "work", "prior", "fresh").status).toBe(0);
    expect(run({}, "open", "prior").status).toBe(0);
    const bad = { SHELL: dir };
    expect(run(bad, "open", "prior").status).toBe(0);
    const failed = run(bad, "open", "fresh");
    expect(failed.status, failed.stderr).toBe(1);
    expect(failed.stderr).toContain(`Cannot execute login shell ${dir}`);
    const partial = run(bad, "session", "work");
    expect(partial.status, partial.stderr).toBe(1);
    expect(partial.stderr).toContain("Session stopped at fresh [2/2]");
    expect(partial.stderr).toContain("Already switched to: prior");
    expect(createRequests()).toHaveLength(1);
  });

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
      const ops = rexLog(calls).map(call => call.argv.slice(7).join(" "));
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
    expect(run.stdout).toContain("Workspace [alpha] created in Rex.");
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
    expect(lost.stderr).toContain("Rex did not confirm the workspace (request timed out; no pane file confirmed the session within 8 s)");
    expect(existsSync(join(statusDir, "beta.json"))).toBe(false);
    const session = readState().sessions.find((s) => s.label === "beta")!;
    expect(session).toBeDefined();
    // The pane shells start late: they write their own ids after the launch gave up.
    const launches = join(statusDir, "beta.launches");
    const manifestName = readdirSync(launches).find((f) => f.endsWith(".json"))!;
    const manifest = JSON.parse(readFileSync(join(launches, manifestName), "utf8")) as { launchId: string; paneOrder: string[] };
    manifest.paneOrder.forEach((pane, i) => writeFileSync(join(launches, `${manifest.launchId}.pane.${pane}`), `${session.session_id}\n${session.windows[0]!.blocks[i]}\n`));
    bootstrapped(launches, manifest.launchId);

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
    const runIn = (extra: NodeJS.ProcessEnv, ...args: string[]) => spawnSync(process.execPath, [cliBuild("production"), ...args], {
      cwd: dir, env: { ...env(), HOME: sandbox, SUMMON_WORKSPACE: "1", ...extra }, encoding: "utf8", input: "", timeout: 15_000,
    });
    const run = (...args: string[]) => runIn({}, ...args);
    expect(run("add", "repair", dir).status).toBe(0);
    const launch = (...flags: string[]) => run(dir, "--layout", "minimal", "--editor", "sleep 300", ...flags);
    return { dir, sandbox, run, runIn, launch, status: join(sandbox, ".config", "summon", "status") };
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
    ["confirmation", "whoami"],
    ["session.float_block", "api call session.float_block"],
    ["session.set_layer_state", "api call session.set_layer_state"],
    ["client.list", "api call client.list"],
    ["session.select", "do session.select"],
  ] as const)("releases the launch lock before the next request when interrupted during %s", (operation, lastRequest) => {
    const { run, sandbox, dir, status } = repairFixture();
    writeBackgroundLayout(sandbox);
    const lock = join(status, "repair.launch.lock");
    writeState({ ...readState(), interruptDuring: operation, instance: "a18d1492-beb3-4f92-9fa4-3c2c734f1949" });
    const interrupted = run(dir, "--layout", "bgtree", "--editor", "sleep 300");
    expect(interrupted.signal, interrupted.stderr).toBe("SIGINT");
    expect(existsSync(lock)).toBe(false);
    const calls = opsOf(rexCalls());
    expect(calls.at(-1)).toBe(lastRequest);
    // Before `session.create` is sent there is nothing to recover: a manifest would make every retry refuse.
    const launches = join(status, "repair.launches");
    const manifests = existsSync(launches) ? readdirSync(launches).filter(name => name.endsWith(".json")) : [];
    expect(manifests).toHaveLength(operation === "ls" ? 0 : 1);
    if (operation === "confirmation") {
      expect(calls.slice(-2)).toEqual(["api call session.create", "whoami"]);
      expect(JSON.parse(readFileSync(join(launches, manifests[0]!), "utf8")).session).toBe(readState().sessions.at(-1)?.session_id);
    }
    expect(existsSync(join(status, "repair.json"))).toBe(false);
    if (operation !== "ls") return;
    writeState({ ...readState(), interruptDuring: undefined });
    const retried = run(dir, "--layout", "bgtree", "--editor", "sleep 300");
    expect(retried.status, retried.stderr).toBe(0);
    expect(retried.stderr).not.toContain("earlier launch");
    expect(opsOf(rexCalls()).filter(op => op === "api call session.create")).toHaveLength(1);
  });

  // `summon clean --orphans` reviews nothing beside an unreadable record or one of an older Summon, so the refusal itself has the command.
  it.each(["no record", "an unreadable record", "a record from an older Summon", "an unreachable server"])("the refusal of an unconfirmed launch ends with the command that ends it (%s)", (state) => {
    const { dir, run, launch, status } = repairFixture();
    writeState({ ...readState(), interruptDuring: "session.create", createMode: "lost" });
    expect(launch().signal).toBe("SIGINT");
    // The session of the lost launch is gone, and the server lists no session at all: nothing proves that it never existed.
    writeState({ sessions: [], clients: [CLIENT] });
    const record = join(status, "repair.json");
    if (state === "an unreadable record") writeFileSync(record, "{");
    if (state === "a record from an older Summon") writeFileSync(record, JSON.stringify({ version: 1, project: "repair", directory: dir, layout: "minimal", panes: ["editor"], startedAt: "2026-01-01T00:00:00Z" }));
    if (state === "an unreachable server") {
      const launches = join(status, "repair.launches");
      const file = join(launches, readdirSync(launches).find(name => name.endsWith(".json"))!);
      writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")) as object, server: `unix://${join(root, "gone.sock")}` }));
    }
    writeFileSync(logFile, "");
    const refused = launch();
    expect(refused.status, refused.stderr).toBe(2);
    const command = /If Rex shows no session for it, remove its files and retry: (rm -f '.+')\n$/.exec(refused.stderr)?.[1];
    expect(command, refused.stderr).toBeDefined();
    expect(command).toContain(join(status, "repair.launches"));
    const preview = launch("--dry-run");
    expect(preview.status).toBe(2);
    expect(preview.stdout.trimEnd().endsWith(command!)).toBe(true);
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
    expect(spawnSync("/bin/sh", ["-c", command!]).status).toBe(0);
    const retried = run(dir, "--layout", "minimal", "--editor", "sleep 300");
    expect(retried.status, retried.stderr).toBe(0);
    expect(opsOf(rexCalls()).filter(op => op === "api call session.create")).toHaveLength(1);
  });

  it("an interrupt during a create that Rex rejects leaves nothing behind, so the retry launches", () => {
    const { launch, status } = repairFixture();
    writeState({ ...readState(), interruptDuring: "session.create", createMode: "rejected" });
    const interrupted = launch();
    expect(interrupted.signal, interrupted.stderr).toBe("SIGINT");
    expect(readdirSync(join(status, "repair.launches"))).toEqual([]);
    writeState({ ...readState(), interruptDuring: undefined, createMode: undefined });
    const retried = launch();
    expect(retried.status, retried.stderr).toBe(0);
  });

  // Launch-retry charter F1 (v2.3.13): status 2 read as a rejected command line, so the retry made a second session.
  it("a rex that crashes after its create is an unknown outcome: the retry never makes a second session", { timeout: 60_000 }, () => {
    const { launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createMode: "crash" });
    const crashed = launch();
    expect(crashed.status, crashed.stderr).toBe(1);
    expect.soft(crashed.stderr).toContain("Rex did not confirm the workspace (SIGQUIT: quit; no pane file confirmed the session within 8 s)");
    expect.soft(crashed.stderr).not.toContain("rejected the command line");
    writeState({ ...readState(), createMode: undefined } as FakeState);
    const retried = launch();
    expect.soft(readState().sessions.filter((s) => s.label === "repair")).toHaveLength(1);
    expect(retried.status, retried.stderr).toBe(2);
    expect(readdirSync(join(status, "repair.launches")).filter((name) => name.endsWith(".json"))).toHaveLength(1);
  });

  // Sessions-tabs charter F14 (v2.3.13): a server error of a Mac without a free pty blocked the project until an `rm`.
  it("a create that Rex answers with its own error leaves nothing when Rex lists no session for it, and the next launch starts", () => {
    const { launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createMode: "internal" });
    const startedAt = Date.now();
    const refused = launch();
    expect.soft(Date.now() - startedAt).toBeLessThan(7000);
    expect(refused.status, refused.stderr).toBe(1);
    expect(refused.stderr).toContain("no pty is free: device not configured (status=500 code=internal)");
    expect.soft(refused.stderr).not.toContain("did not confirm");
    expect.soft(readdirSync(join(status, "repair.launches"))).toEqual([]);
    writeState({ ...readState(), createMode: undefined } as FakeState);
    const retried = launch();
    expect(retried.status, retried.stderr).toBe(0);
    expect(readState().sessions.filter((s) => s.label === "repair")).toHaveLength(1);
  });

  it.each(["internal-made", "internal-unlisted"] as const)("a create that Rex answers with its own error stays unverified when its session is listed or the list cannot be read (%s)", { timeout: 60_000 }, (createMode) => {
    const { launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createMode });
    const unknown = launch();
    expect(unknown.status, unknown.stderr).not.toBe(0);
    expect(unknown.stderr).toContain("Rex did not confirm the workspace (");
    expect(readdirSync(join(status, "repair.launches")).filter((name) => name.endsWith(".json"))).toHaveLength(1);
    writeState({ ...readState(), createMode: undefined, lsError: undefined } as unknown as FakeState);
    const retried = launch();
    expect(retried.status, retried.stderr).toBe(2);
    expect(readState().sessions.filter((s) => s.label === "repair")).toHaveLength(createMode === "internal-made" ? 1 : 0);
  });

  // Launch-retry charter F6 and F7 (v2.3.13).
  it.each([
    ["no-server", "no Rex server is running at /tmp/fake.sock, and this is a sandbox, so it did not start one here"],
    ["connect-timeout", "connecting to Rex server unix:///tmp/fake.sock timed out after 10s: context deadline exceeded"],
  ] as const)("a create that never reached Rex is told in one sentence without the CLI's prefix or flags (%s)", (createMode, reason) => {
    const { launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createMode });
    const failed = launch();
    expect(failed.status, failed.stderr).toBe(1);
    expect(failed.stderr.split("\n")[0]).toBe(`summon: error: ${reason}. Open the Rex app and retry, or run summon doctor.`);
    expect(readdirSync(join(status, "repair.launches"))).toEqual([]);
  });

  /** A launch whose create answer was lost: its session exists, and its manifest is all that names it. */
  function lostLaunch() {
    const fixture = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createMode: "lost" });
    expect(fixture.launch().stderr).toContain("Rex did not confirm the workspace (");
    writeState({ ...readState(), createMode: undefined } as FakeState);
    const launches = join(fixture.status, "repair.launches");
    const manifest = join(launches, readdirSync(launches).find((name) => name.endsWith(".json"))!);
    const session = readState().sessions.find((s) => s.label === "repair")!;
    return { ...fixture, launches, manifest, session, sessions: () => readState().sessions.filter((s) => s.session_id !== LAUNCHER.session_id) };
  }

  const RM_AT_END = /(rm -f '.+')\n$/;

  // Launch-retry charter F2 (v2.3.13): such a file was ignored without a word, and the retry made a second session.
  it.each([
    ["half a file", (file: string) => writeFileSync(file, readFileSync(file, "utf8").slice(0, 200)), "is not valid JSON"],
    ["an empty file", (file: string) => writeFileSync(file, ""), "is not valid JSON"],
    ["mode 000", (file: string) => chmodSync(file, 0o000), "cannot be read (EACCES)"],
    ["a newer version", (file: string) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")) as object, version: 2, more: 1 })), "has version 2, which this Summon does not know"],
    ["a damaged field", (file: string) => writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")) as object, paneOrder: "editor" })), "is not a launch file that Summon can use"],
  ] as const)("a launch file that Summon cannot use is an unverified launch, not an absent one (%s)", { timeout: 60_000 }, (_case, damage, problem) => {
    const { run, runIn, launch, manifest, session, sessions } = lostLaunch();
    // Renamed since, and older than the damage: neither the label nor the file's last change points to it.
    const state = readState();
    state.sessions.find((s) => s.session_id === session.session_id)!.label = "my work";
    writeState(state);
    damage(manifest);
    const preview = launch("--dry-run");
    expect.soft(preview.status, preview.stdout).toBe(2);
    expect.soft(preview.stdout).toContain(`${manifest} ${problem}`);
    const refused = launch();
    expect.soft(refused.status, refused.stderr).toBe(2);
    expect.soft(sessions()).toHaveLength(1);
    expect(refused.stderr).toContain(`${manifest} ${problem}`);
    expect(refused.stderr).toContain(`${session.session_id} "my work"`);
    const reviewed = run("clean", "repair", "--orphans");
    expect(reviewed.status, reviewed.stderr).toBe(0);
    expect(reviewed.stdout).toContain(`${manifest} ${problem}`);
    // Review finding R4: what makes the file usable again comes with it, as in the refusal.
    const fix = /(?:Make it readable|Use the Summon that wrote it)(?= and retry\.)/.exec(refused.stderr)?.[0];
    expect(fix !== undefined).toBe(problem.includes("EACCES") || problem.includes("version 2"));
    if (fix) expect.soft(reviewed.stdout).toContain(`${problem}; left in place as evidence. ${fix}`);
    // The server is the one a launch in this terminal uses, whether or not its pane is known.
    const before = rexCalls().length;
    expect.soft(runIn({ REX_BLOCK: undefined, REX_SESSION: undefined }, "clean", "repair", "--orphans").stdout).toBe(reviewed.stdout);
    const asked = rexCalls().slice(before).map((argv) => argv[argv.indexOf("-S") + 1]);
    expect.soft([...new Set(asked)]).toEqual([SERVER]);
    const command = RM_AT_END.exec(refused.stderr)?.[1];
    expect(command, refused.stderr).toBeDefined();
    expect(RM_AT_END.exec(reviewed.stdout)?.[1]).toBe(command);
    expect(spawnSync("/bin/sh", ["-c", command!]).status).toBe(0);
    const retried = launch();
    expect(retried.status, retried.stderr).toBe(0);
  });

  it("a launches directory that cannot be listed hides its launches: no second session, and no review that finds none", { timeout: 60_000 }, () => {
    const { run, launch, launches, sessions } = lostLaunch();
    chmodSync(launches, 0o300);
    try {
      const refused = launch();
      expect.soft(refused.status, refused.stderr).toBe(2);
      expect.soft(refused.stderr).toContain(`the launch files of [repair] in ${launches} cannot be used (EACCES)`);
      expect.soft(sessions()).toHaveLength(1);
      const reviewed = run("clean", "repair", "--orphans");
      expect.soft(reviewed.status, reviewed.stdout).toBe(2);
      expect.soft(reviewed.stderr).toBe(`summon: error: the launch files of [repair] in ${launches} cannot be listed (EACCES). Fix its permissions, then retry.\n`);
    } finally {
      chmodSync(launches, 0o700);
    }
  });

  it("an unusable launch file blocks neither the workspace it belongs to nor, when it is no launch file, anything", { timeout: 60_000 }, () => {
    const { run, launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT] });
    expect(launch().status).toBe(0);
    const launches = join(status, "repair.launches");
    const { launchId } = JSON.parse(readFileSync(join(status, "repair.json"), "utf8")) as { launchId: string };
    const own = join(launches, `${launchId}.json`);
    const valid = readFileSync(own, "utf8");
    writeFileSync(own, "{");
    const shown = launch();
    expect(shown.status, shown.stderr).toBe(0);
    expect(shown.stderr).toContain("already running in Rex");
    writeFileSync(join(launches, "notes.json"), "{");
    writeFileSync(join(launches, "11111111-1111-4111-8111-111111111111.json"), '{ "title": "notes" }');
    writeFileSync(join(launches, "22222222-2222-4222-8222-222222222222.json"), "[]");
    writeFileSync(join(launches, "33333333-3333-4333-8333-333333333333.json"), valid);
    writeFileSync(join(launches, "44444444-4444-4444-8444-444444444444.json"), valid.replace('"project": "repair"', '"project": "another"'));
    mkdirSync(join(launches, "55555555-5555-4555-8555-555555555555.json"));
    // The workspace ended; its own file stays unusable.
    writeState({ sessions: [LAUNCHER], clients: [CLIENT] });
    const preview = launch("--dry-run");
    expect(preview.status, preview.stdout).toBe(0);
    const again = launch();
    expect(again.status, again.stderr).toBe(0);
    expect(run("clean", "repair", "--orphans").stdout).not.toContain("rm -f");
  });

  // Launch-retry charter F5 (v2.3.13): the renamed session was not named, and the `rm` removed its only trace.
  it("names a renamed session that can belong to the lost launch before the command that removes its files", { timeout: 60_000 }, () => {
    const { dir, run, launch, session, launches } = lostLaunch();
    // Another project's workspace, made right after the lost launch, belongs to its own record.
    const other = join(dir, "..", "other");
    mkdirSync(other);
    expect(run(other, "--layout", "minimal", "--editor", "sleep 300").status).toBe(0);
    const recorded = readState().sessions.find((s) => s.label === "other")!.session_id;
    const state = readState();
    state.sessions.find((s) => s.session_id === session.session_id)!.label = "my work";
    // So does one that only a pane file of another launch names: its record is lost.
    const third = `${recorded.slice(0, -1)}${recorded.endsWith("f") ? "e" : "f"}`;
    state.sessions.push({ ...session, session_id: third, label: "third" });
    writeState(state);
    mkdirSync(join(launches, "..", "third.launches"));
    writeFileSync(join(launches, "..", "third.launches", "11111111-1111-4111-8111-111111111111.pane.editor"), `${third}\n${session.windows[0]!.blocks[0]}\n`);
    for (const [args, output] of [[[], "stderr"], [["--dry-run"], "stdout"]] as const) {
      const refused = launch(...args);
      expect(refused.status, refused.stderr).toBe(2);
      expect.soft(refused[output]).toContain(`${session.session_id} "my work"`);
      expect(refused[output]).not.toContain(recorded);
      expect(refused[output]).not.toContain(third);
      expect(refused[output]).not.toContain(LAUNCHER.session_id);
      expect(refused[output].trimEnd()).toMatch(/retry: rm -f '.+'$/);
    }
    const reviewed = run("clean", "repair", "--orphans");
    expect.soft(reviewed.stdout).toContain(`${session.session_id} "my work"`);
    expect.soft(reviewed.stdout).toContain("If one of them is, close it first with rex kill <session>. Remove the files of this launch with:\n  rm -f '");
    expect(reviewed.stdout).toMatch(RM_AT_END);
    // Rex cannot list its sessions: nothing can be named, so no command is given.
    writeState({ ...readState(), lsError: true });
    const unlisted = launch();
    expect(unlisted.status, unlisted.stderr).toBe(2);
    expect.soft(unlisted.stderr).not.toContain("rm -f");
    expect.soft(run("clean", "repair", "--orphans").stdout).not.toContain("rm -f");
    expect(readdirSync(launches).filter((name) => name.endsWith(".json"))).toHaveLength(1);
  });

  // Launch-retry charter F4 (v2.3.13): the command was printed while the suspended launch could still create its session.
  it("gives no command that removes the files of a launch whose launcher is suspended, and makes one session", { timeout: 60_000 }, async () => {
    const { dir, sandbox, run, launch, status } = repairFixture();
    const gate = join(dir, "..", "gate");
    writeFileSync(gate, "");
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createGate: gate });
    const launcher = spawn(process.execPath, [cliBuild("production"), dir, "--layout", "minimal", "--editor", "sleep 300"], { cwd: dir, env: { ...env(), HOME: sandbox, SUMMON_WORKSPACE: "1" }, stdio: "ignore" });
    const ended = new Promise((resolve) => launcher.on("close", resolve));
    const lock = join(status, "repair.launch.lock");
    try {
      expect(await settle(() => opsOf(rexCalls()).includes("api call session.create"))).toBe(true);
      process.kill(launcher.pid!, "SIGSTOP");
      // Suspended for longer than the launch lock lasts.
      const [token] = readdirSync(lock);
      const renewed = Date.now() / 1000 - 6 * 60;
      utimesSync(join(lock, token!), renewed, renewed);
      for (const output of [launch("--dry-run").stdout, launch().stderr, launch().stderr, run("clean", "repair", "--orphans").stdout]) {
        expect.soft(output).toContain(`(PID ${launcher.pid})`);
        expect.soft(output).not.toContain("rm -f");
      }
    } finally {
      rmSync(gate);
      process.kill(launcher.pid!, "SIGCONT");
    }
    await ended;
    const session = readState().sessions.find((s) => s.label === "repair")!;
    const launches = join(status, "repair.launches");
    const manifest = JSON.parse(readFileSync(join(launches, readdirSync(launches).find((name) => name.endsWith(".json"))!), "utf8")) as { launchId: string; paneOrder: string[] };
    manifest.paneOrder.forEach((pane, i) => writeFileSync(join(launches, `${manifest.launchId}.pane.${pane}`), `${session.session_id}\n${session.windows[0]!.blocks[i]}\n`));
    bootstrapped(launches, manifest.launchId);
    const retried = launch();
    expect(retried.status, retried.stderr).toBe(0);
    expect(retried.stderr).toContain("already running in Rex");
    expect(readState().sessions.filter((s) => s.label === "repair")).toHaveLength(1);
  });

  // Launch-retry charter F3 (v2.3.13): `open` and `switch` sent the user to a doctor that knows nothing about it.
  it.each(["open", "switch"])("%s gives the way out of an unverified launch", { timeout: 60_000 }, (command) => {
    const { run } = lostLaunch();
    for (const args of [[command, "repair"], [command, "repair", "--dry-run"]]) {
      const refused = run(...args);
      const text = refused.stderr + refused.stdout;
      expect(refused.status, text).toBe(2);
      expect(text).toContain("unverified launch");
      expect.soft(text).toContain("summon clean repair --orphans");
      expect.soft(text).not.toContain("Open the Rex app and retry");
    }
  });

  const recordedLaunch = (status: string): string => (JSON.parse(readFileSync(join(status, "repair.json"), "utf8")) as { launchId: string }).launchId;
  /** The panes of a workspace (the recorded one, or the last one made) report, as their shells do after their startup files. */
  function report(status: string, launchId = recordedLaunch(status)) {
    const launches = join(status, "repair.launches");
    const { paneOrder } = JSON.parse(readFileSync(join(launches, `${launchId}.json`), "utf8")) as { paneOrder: string[] };
    const session = readState().sessions.filter((s) => s.label === "repair").at(-1)!;
    paneOrder.forEach((pane, i) => writeFileSync(join(launches, `${launchId}.pane.${pane}`), `${session.session_id}\n${session.windows[0]!.blocks[i]}\n`));
    bootstrapped(launches, launchId);
  }
  const noWorkspace = () => writeState({ ...readState(), sessions: [LAUNCHER] });

  // Review finding R1 of v2.3.13: 2.3.12 starts here with a note.
  it.each([
    ["one pane", ["--layout", "minimal"], []],
    ["three panes", ["--layout", "pair"], []],
    ["replaced with --new-window", ["--layout", "minimal"], ["--new-window"]],
  ] as const)("a workspace closed before its panes reported does not block the launch after the next one (%s)", { timeout: 60_000 }, (_case, layout, flags) => {
    const { dir, run, status } = repairFixture();
    noWorkspace();
    const launch = (...more: string[]) => run(dir, ...layout, "--editor", "sleep 300", "--sidebar", "sleep 300", ...more);
    const first = launch();
    expect(first.stdout, first.stderr).toContain("Workspace [repair] created in Rex");
    noWorkspace();
    const second = launch(...flags);
    expect(second.stdout, second.stderr).toContain("Workspace [repair] created in Rex");
    report(status);
    noWorkspace();
    expect(launch("--dry-run").status).toBe(0);
    const third = launch();
    expect(third.status, third.stderr).toBe(0);
    expect(third.stdout).toContain("Workspace [repair] created in Rex");
    expect(run("clean", "repair", "--orphans").stdout).not.toContain("rm -f");
  });

  // Recheck finding N1 of v2.3.13, route A: no launch replaces the record of the first workspace, but an adoption.
  it("a workspace closed before its panes reported does not block a launch after the next one was adopted", { timeout: 60_000 }, () => {
    const { run, launch, status } = repairFixture();
    noWorkspace();
    expect(launch().status).toBe(0);
    const first = recordedLaunch(status);
    writeState({ ...readState(), sessions: [LAUNCHER], createMode: "lost" });
    expect(launch().stderr).toContain("Rex did not confirm the workspace (");
    writeState({ ...readState(), createMode: undefined } as FakeState);
    const lost = readdirSync(join(status, "repair.launches")).find((name) => name.endsWith(".json") && !name.startsWith(first))!.replace(".json", "");
    report(status, lost);
    expect(run("status", "--once").stdout).toContain(`adopted earlier launch ${lost}`);
    noWorkspace();
    const next = launch();
    expect(next.status, next.stderr).toBe(0);
    expect(next.stdout).toContain("Workspace [repair] created in Rex");
  });

  // Route B: when the record of the first workspace was replaced, its session was still open.
  it.each([["closed since", true], ["open", false]])("a workspace beside a --new-window one, whose panes never reported and that is %s", { timeout: 60_000 }, (_case, closed) => {
    const { launch, status } = repairFixture();
    noWorkspace();
    expect(launch().status).toBe(0);
    const [first] = readState().sessions.filter((s) => s.label === "repair");
    const second = launch("--new-window");
    expect(second.status, second.stderr).toBe(0);
    report(status);
    writeState({ ...readState(), sessions: closed ? [LAUNCHER] : [LAUNCHER, first!] });
    const next = launch();
    expect(next.status, next.stderr).toBe(closed ? 0 : 2);
    if (closed) expect(next.stdout).toContain("Workspace [repair] created in Rex");
    else expect(next.stderr).toContain(`${first!.session_id} "repair"`);
  });

  // Recheck finding N4 of v2.3.13: no record ever named the session, because its write failed or Ctrl+C ended the launch.
  it.each([
    ["the write of its record failed", "closed", true], ["the write of its record failed", "open", false],
    ["Ctrl+C ended the launch after Rex had made the session", "closed", true], ["Ctrl+C ended the launch after Rex had made the session", "open", false],
  ])("a workspace whose panes never reported and that has no record (%s, %s)", { timeout: 60_000 }, (cause, _state, closed) => {
    const { run, launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], ...(cause.startsWith("Ctrl+C") ? { interruptDuring: "session.create" } : {}) });
    launch();
    rmSync(join(status, "repair.json"), { force: true });
    const [first] = readState().sessions.filter((s) => s.label === "repair");
    // Another session made after it, with the project's name: the launch file says which one is the workspace.
    const later = { ...first!, session_id: first!.session_id.replace(/.$/, (c) => c === "0" ? "1" : "0") };
    writeState({ sessions: closed ? [LAUNCHER] : [LAUNCHER, later, first!], clients: [CLIENT] });
    const next = launch();
    expect(next.status, next.stderr).toBe(closed ? 0 : 2);
    if (closed) return expect(next.stdout).toContain("Workspace [repair] created in Rex");
    const itsOwn = `Its session in Rex is ${first!.session_id} "repair". Wait until its panes have started, or close it with rex kill ${first!.session_id}, then `;
    expect(next.stderr).toContain(`${itsOwn}retry.\n`);
    const review = run("clean", "repair", "--orphans");
    expect(review.stdout + review.stderr).toContain(`${itsOwn}run summon clean repair --orphans again.`);
    for (const text of [next.stderr, review.stdout + review.stderr]) {
      expect(text).not.toContain(later.session_id);
      expect(text).not.toContain("rm -f");
    }
  });

  // Second recheck of v2.3.13 (launch-retry N3): only the launch file of the other workspace names its session.
  it("a lost answer, when another workspace is known only by its launch file: the refusal does not name that session", { timeout: 60_000 }, () => {
    const { dir, run, launch } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createMode: "lost" });
    expect(launch().status).not.toBe(0);
    const other = join(dir, "..", "other");
    mkdirSync(other);
    expect(run("add", "other", other).status).toBe(0);
    writeState({ ...readState(), createMode: undefined, interruptDuring: "session.create" });
    run(other, "--layout", "minimal", "--editor", "sleep 300");
    writeState({ ...readState(), interruptDuring: undefined });
    const sessionOf = (label: string) => readState().sessions.find((s) => s.label === label)!.session_id;
    for (const said of [launch(), run("clean", "repair", "--orphans")].map((result) => result.stdout + result.stderr)) {
      expect(said).toContain(sessionOf("repair"));
      expect(said).not.toContain(sessionOf("other"));
    }
  });

  // Second recheck of v2.3.13 (launch-retry N4): the panes run already, so waiting never helps.
  it.each([
    ["cannot be read", "sidebar", "damaged\n"],
    ["names another session", "sidebar", "session:01a2b8f4-0acf-7a59-82b6-55c42a873422\nblock:01a2b8f4-0acf-7a59-82b6-55c42a873423\n"],
    ["of the root names another session", "editor", "session:01a2b8f4-0acf-7a59-82b6-55c42a873422\nblock:01a2b8f4-0acf-7a59-82b6-55c42a873423\n"],
  ])("does not advise to wait for the panes when a pane file %s", { timeout: 60_000 }, (_case, pane, content) => {
    const { launch, status } = repairFixture();
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], interruptDuring: "session.create" });
    launch();
    writeState({ ...readState(), interruptDuring: undefined });
    const files = join(status, "repair.launches");
    const id = readdirSync(files).find((name) => name.endsWith(".json"))!.slice(0, -5);
    const own = readState().sessions.find((s) => s.label === "repair")!.session_id;
    writeFileSync(join(files, `${id}.pane.${pane}`), content);
    const next = launch();
    expect(next.status).toBe(2);
    expect(next.stderr).toContain(`Its session in Rex is ${own} "repair". Close it with rex kill ${own}, then retry.\n`);
    expect(next.stderr).toContain(`Summon cannot use its pane file ${join(files, `${id}.pane.${pane}`)}. `);
    expect(next.stderr).not.toContain("Wait");
  });

  // Review of that repair: the advice must reach the launch's own server, and never end another workspace.
  it.each(["is on another server", "belongs to another workspace"])("a workspace whose panes never reported, when the session that its launch file names %s", { timeout: 60_000 }, (_case) => {
    const { run, launch, status } = repairFixture();
    noWorkspace();
    expect(launch().status).toBe(0);
    const [first] = readState().sessions.filter((s) => s.label === "repair");
    const record = join(status, "repair.json");
    if (_case === "is on another server") {
      const [file] = readdirSync(join(status, "repair.launches")).filter((name) => /^[0-9a-f-]+\.json$/.test(name));
      const manifest = join(status, "repair.launches", file!);
      writeFileSync(manifest, JSON.stringify({ ...JSON.parse(readFileSync(manifest, "utf8")) as object, server: "unix:///tmp/other place.sock" }));
    } else {
      writeFileSync(join(status, "other.json"), JSON.stringify({ ...JSON.parse(readFileSync(record, "utf8")) as object, project: "other" }));
    }
    rmSync(record);
    const review = run("clean", "repair", "--orphans");
    const said = review.stdout + review.stderr;
    if (_case === "is on another server") expect(said).toContain(`close it with rex -S 'unix:///tmp/other place.sock' kill ${first!.session_id}, then`);
    else {
      expect(said).not.toContain(first!.session_id);
      expect(said).toContain("rm -f");
    }
  });

  // Recheck finding N3 of v2.3.13, route C: a launch in Ghostty replaced the record of the first workspace.
  it.each([["closed", true], ["open", false]])("a workspace whose panes never reported, a launch in Ghostty, then one in Rex (%s)", { timeout: 60_000 }, (_case, closed) => {
    const { dir, sandbox, launch, runIn } = repairFixture();
    noWorkspace();
    expect(launch().status).toBe(0);
    const [first] = readState().sessions.filter((s) => s.label === "repair");
    if (closed) noWorkspace();
    mkdirSync(join(sandbox, "Applications", "Ghostty.app"), { recursive: true });
    const bin = join(sandbox, "bin");
    const ghostty = writeFakeOsascript(bin, join(sandbox, "ghostty.json"));
    ghostty.seed(oneWindow(fakeTab("t1", 1)));
    const between = runIn({ ...ghostty.env, TERM_PROGRAM: "ghostty", PATH: `${bin}:/usr/bin:/bin` }, dir, "--layout", "minimal", "--editor", "sleep 300", "--sidebar", "sleep 300");
    expect(between.status, between.stderr).toBe(0);
    expect(ghostty.read().log?.length).toBeGreaterThan(0);
    const next = launch();
    expect(next.status, next.stderr).toBe(closed ? 0 : 2);
    if (closed) expect(next.stdout).toContain("Workspace [repair] created in Rex");
    else expect(next.stderr).toContain(`${first!.session_id} "repair"`);
  });

  it("--new-window keeps the files of an earlier workspace that is open and has not reported yet", { timeout: 60_000 }, () => {
    const { launch, status } = repairFixture();
    noWorkspace();
    expect(launch().status).toBe(0);
    const launchId = recordedLaunch(status);
    const second = launch("--new-window");
    expect(second.status, second.stderr).toBe(0);
    expect(existsSync(join(status, "repair.launches", `${launchId}.json`))).toBe(true);
  });

  // Review finding R2 of v2.3.13: after this `rm` nothing told the next launch to wait, and Rex got a second session.
  it("gives no command while the rex process of a killed launcher can still create the session", { timeout: 60_000 }, async () => {
    const { dir, sandbox, run, status } = repairFixture();
    const gate = join(dir, "..", "gate");
    writeFileSync(gate, "");
    writeState({ sessions: [LAUNCHER], clients: [CLIENT], createGate: gate });
    const launcher = spawn(process.execPath, [cliBuild("production"), dir, "--layout", "minimal", "--editor", "sleep 300"], { cwd: dir, env: { ...env(), HOME: sandbox, SUMMON_WORKSPACE: "1" }, stdio: "ignore" });
    const ended = new Promise((resolve) => launcher.on("close", resolve));
    try {
      expect(await settle(() => opsOf(rexCalls()).includes("api call session.create"))).toBe(true);
      const create = createRequests()[0]!;
      expect(create.caller).toBe(launcher.pid);
      process.kill(launcher.pid!, "SIGKILL");
      await ended;
      const reviewed = run("clean", "repair", "--orphans").stdout;
      expect(reviewed).toContain("The rex process that it started (PID ");
      expect(reviewed).toContain("run summon clean repair --orphans again");
      expect(reviewed).not.toContain("rm -f");
    } finally {
      rmSync(gate, { force: true });
    }
    expect(await settle(() => readState().sessions.some((s) => s.label === "repair"))).toBe(true);
    expect(await settle(() => run("clean", "repair", "--orphans").stdout.includes("rm -f"))).toBe(true);
    expect(readdirSync(join(status, "repair.launches")).filter((name) => name.endsWith(".json"))).toHaveLength(1);
  });

  // Review finding R3 of v2.3.13.
  it.each(["focus", "inspect", "title"])("%s points to the review for a launch file that cannot be used, and for a directory that hides one", { timeout: 60_000 }, (command) => {
    const { run, manifest, launches } = lostLaunch();
    writeFileSync(manifest, "");
    const refused = run(command, "repair");
    expect(refused.status, refused.stdout).toBe(2);
    expect(refused.stderr).toContain("summon clean repair --orphans");
    expect(refused.stderr).not.toContain("never launched");
    // Status does not list it.
    expect(refused.stderr).not.toContain("summon status");
    chmodSync(launches, 0o300);
    try {
      const hidden = run(command, "repair");
      expect(hidden.status, hidden.stdout).toBe(2);
      expect(hidden.stderr).toContain(`the launch files of [repair] in ${launches} cannot be listed (EACCES)`);
      expect(hidden.stderr).not.toContain("never launched");
    } finally {
      chmodSync(launches, 0o700);
    }
  });

  // Review finding R5 of v2.3.13: a file that was written again is new, and its session was not named.
  it("names the session that the pane files of a damaged launch name", { timeout: 60_000 }, () => {
    const { run, launch, launches, manifest, session } = lostLaunch();
    const old = "session:01a00000-0000-7000-8000-000000000001";
    const state = readState();
    Object.assign(state.sessions.find((s) => s.session_id === session.session_id)!, { session_id: old, label: "other" });
    writeState(state);
    const { launchId, paneOrder } = JSON.parse(readFileSync(manifest, "utf8")) as { launchId: string; paneOrder: string[] };
    writeFileSync(join(launches, `${launchId}.pane.${paneOrder[0]}`), `${old}\n${session.windows[0]!.blocks[0]}\n`);
    writeFileSync(manifest, readFileSync(manifest, "utf8").slice(0, 80));
    for (const text of [launch("--dry-run").stdout, launch().stderr, run("clean", "repair", "--orphans").stdout]) {
      expect.soft(text).toContain(`${old} "other"`);
      expect.soft(text).toContain("close it first with rex kill <session>");
    }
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
    bootstrapped(launches, earlier);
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

  it("N2: a dry run while another launch holds the lock previews, says the real run waits, exits 0 and writes nothing", () => {
    mkdirSync(projectDir("held"), { recursive: true });
    const lock = join(statusDir, "held.launch.lock");
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, `${process.pid}-11111111-1111-4111-8111-111111111111.owner`), "");
    writeFileSync(logFile, "");
    const before = readdirSync(statusDir).sort();
    try {
      const preview = summon("held", "--dry-run");
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stderr).toContain("summon: note: a real run waits for the launch of held in progress, then checks whether it can safely launch");
      expect(preview.stdout).toContain("\"initial_windows\"");
      expect(opsOf(rexCalls())).not.toContain("api call session.create");
      expect(readdirSync(statusDir).sort()).toEqual(before);
      expect(readdirSync(lock)).toHaveLength(1);
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  });

  it("checks a real unreadable lock before trust and detects Rex once across the trust retry", () => {
    const dir = projectDir("trust retry");
    const sandbox = join(root, "trust-retry-home");
    const config = join(sandbox, ".config", "summon");
    const lock = join(config, "status", "trust-retry.launch.lock");
    const trust = join(config, "trust.json");
    mkdirSync(dir, { recursive: true });
    mkdirSync(join(config, "status"), { recursive: true });
    mkdirSync(lock, { mode: 0o000 });
    writeFileSync(join(dir, ".summon"), "editor=sleep 300\n");
    writeFileSync(join(config, "config"), "");
    writeFileSync(trust, "{}\n");
    // Match the index CLI fixture: only the terminal flags are faked; the real prompt reads y from stdin.
    const tty = join(sandbox, "tty.mjs");
    writeFileSync(tty, "process.stdin.isTTY = true; process.stdout.isTTY = true;\n");
    const inherited: NodeJS.ProcessEnv = { ...env(), HOME: sandbox };
    delete inherited.TERM_PROGRAM;
    const run = () => spawnSync(process.execPath, ["--import", tty, cliBuild("production"), ".", "--dry-run"], {
      cwd: dir, env: inherited, encoding: "utf8", input: "y", timeout: 30_000,
    });
    try {
      const refused = run();
      expect(refused.status, refused.stderr + refused.stdout).toBe(2);
      expect(refused.stdout).toContain(`launch lock unreadable: ${lock} (EACCES)`);
      expect(refused.stdout).not.toContain("Trust this file");
      expect(readFileSync(trust, "utf8")).toBe("{}\n");
    } finally { chmodSync(lock, 0o700); }
    writeFileSync(logFile, "");
    const accepted = run();
    expect(accepted.status, accepted.stderr + accepted.stdout).toBe(0);
    expect(accepted.stdout).toContain("Trust this file and continue?");
    expect(accepted.stdout).toContain('"initial_windows":');
    expect(JSON.parse(readFileSync(trust, "utf8"))).toEqual({ [realpathSync(dir)]: createHash("sha256").update(readFileSync(join(dir, ".summon"))).digest("hex") });
    expect.soft(accepted.stderr.split('Project name "trust retry"')).toHaveLength(2);
    expect(opsOf(rexCalls()).filter((op) => op === "whoami")).toHaveLength(1);
  });

  it("refuses a direct launch of a running workspace with an unreadable lock while focus still shows it", () => {
    const project = "live-lock";
    mkdirSync(projectDir(project), { recursive: true });
    expect(summon(project).status).toBe(0);
    markRunning(project);
    const run = (...args: string[]) => spawnSync(process.execPath, [cliBuild("production"), ...args], { env: env(), encoding: "utf8", timeout: 30_000 });
    expect(run("add", project, projectDir(project)).status).toBe(0);
    const lock = join(statusDir, project + ".launch.lock");
    mkdirSync(lock, { mode: 0o000 });
    try {
      writeFileSync(logFile, "");
      const refused = summon(project);
      expect(refused.status, refused.stderr).toBe(2);
      expect(refused.stderr).toContain(`launch lock unreadable: ${lock}`);
      expect(opsOf(rexCalls())).not.toContain("do session.select");
      for (const command of ["focus", "open"]) {
        writeFileSync(logFile, "");
        const shown = run(command, project);
        expect(shown.status, shown.stderr).toBe(0);
        expect(opsOf(rexCalls())).toContain("do session.select");
        expect(opsOf(rexCalls())).not.toContain("api call session.create");
      }
    } finally {
      chmodSync(lock, 0o700);
      expect(run("remove", project).status).toBe(0);
    }
  });

  it("still shows a running workspace beside a stale launch lock that cannot be removed; without the workspace the launch refuses", () => {
    const project = "live-stale";
    mkdirSync(projectDir(project), { recursive: true });
    expect(summon(project).status).toBe(0);
    markRunning(project);
    const lock = join(statusDir, project + ".launch.lock");
    mkdirSync(lock);
    writeFileSync(join(lock, `${spawnSync("/usr/bin/true").pid}-11111111-1111-4111-8111-111111111111.owner`), "");
    chmodSync(lock, 0o500);
    const reason = `${lock} is a stale lock that cannot be removed (EACCES).`;
    try {
      writeFileSync(logFile, "");
      const shown = summon(project);
      expect(shown.status, shown.stderr).toBe(0);
      expect(shown.stderr).toContain(reason);
      expect(opsOf(rexCalls())).toContain("do session.select");
      expect(opsOf(rexCalls())).not.toContain("api call session.create");
      writeState({ ...readState(), sessions: [] });
      writeFileSync(logFile, "");
      const refused = summon(project);
      expect(refused.status, refused.stderr).toBe(2);
      expect(refused.stderr).toContain(reason);
      expect(opsOf(rexCalls())).not.toContain("api call session.create");
    } finally {
      chmodSync(lock, 0o700);
      rmSync(lock, { recursive: true });
    }
  });

  it.each(["held", "unreadable"])("status preserves a late receipt under a %s launch lock and adopts the session on retry", (kind) => {
    const { run, status, earlier, file, sessionId, launches, adoption, homeTree } = earlierLaunchFixture("missing");
    const lock = join(status, "repair.launch.lock");
    const receipt = join(launches, earlier + ".pane.editor");
    const server = readState();
    writeState({ ...server, sessions: server.sessions.filter(s => s.session_id !== sessionId) });
    renameSync(receipt, receipt + ".tmp");
    if (kind === "held") {
      mkdirSync(lock);
      writeFileSync(join(lock, `${process.pid}-11111111-1111-4111-8111-111111111111.owner`), "");
    } else writeFileSync(lock, "not a lock directory");
    const pending = run("status", "--once");
    expect(pending.status, pending.stderr).toBe(0);
    const reason = kind === "held" ? "a launch of repair is in progress" : `launch lock unreadable: ${lock}`;
    expect(pending.stdout).toContain(`earlier launch ${earlier} of repair: ${reason}; left in place`);

    renameSync(receipt + ".tmp", receipt);
    writeFileSync(logFile, "");
    const before = homeTree();
    const waiting = run("status", "--once");
    expect(waiting.status, waiting.stderr).toBe(0);
    expect(waiting.stdout).toContain("unverified launch");
    expect(opsOf(rexCalls())).toEqual(["ls", "ls"]);
    expect(homeTree()).toEqual(before);
    rmSync(lock, { recursive: true });
    writeState(server);
    const recovered = run("status", "--once");
    expect(recovered.status, recovered.stderr).toBe(0);
    expect(recovered.stdout).toContain(adoption);
    expect(recovered.stdout).toMatch(/repair.*active/);
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ launchId: earlier, rex: { sessionId } });
    expect(existsSync(receipt)).toBe(true);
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

  it("refuses a directory in the place of the status record before it creates a session, in the preview too", () => {
    const { launch, status } = earlierLaunchFixture("missing");
    const inTheWay = join(status, "repair.json");
    rmSync(inTheWay, { recursive: true, force: true });
    mkdirSync(inTheWay);
    const reason = `${inTheWay} is a directory, so the status of [repair] cannot be saved. Move it away, then retry.`;
    const preview = launch("--dry-run");
    expect(preview.status, preview.stderr).toBe(2);
    expect(preview.stdout).toContain(`-- summon dry-run: a real run refuses: ${reason}`);
    const real = launch();
    expect(real.status, real.stderr).toBe(2);
    expect(real.stderr).toContain(`summon: error: ${reason}\n`);
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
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
    const isOp = (argv: string[], op: string) => opsOf([argv])[0] === op;
    // The hook runs in each caller before the per-project create lock. Record both invocations in this checkout.
    writeFileSync(join(binDir, "record-start"), '#!/bin/sh\nprintf "%s\\n" "$$" >> hook-calls\n', { mode: 0o700 });
    const pending = Promise.all([summonAsync("delta", "--on-start", "record-start"), summonAsync("delta", "--on-start", "record-start")]);
    // Contention, not two launches far apart: one launcher is inside session.create while the other has already
    // made its early decision (its `ls`), so the second must wait on the lock.
    const contended = await settle(() => {
      const log = rexLog();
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
    expect(runs.filter((run) => run.stdout.includes("Workspace [delta] created in Rex."))).toHaveLength(1);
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

describe("relaunch of a session Rex restored (D6, plan R3-R7)", () => {
  const login = { pid: 4241, name: "login" };
  const ZSH = { foreground: { pid: 4242, name: "zsh", argv0: "/bin/zsh" }, child: login, ancestors: [login] };
  const program = (pid: number) => ({ foreground: { pid, name: "claude" }, child: login, ancestors: [ZSH.foreground, login] });
  type Identity = { sessionId: string; rootBlockId: string; blocks: Array<{ name: string; blockId: string }> };
  const recorded = (project: string) => JSON.parse(readFileSync(join(statusDir, `${project}.json`), "utf8")) as { launchId: string; startedAt: string; rex: Identity };
  const launchFiles = (project: string) => readdirSync(join(statusDir, `${project}.launches`)).sort();
  const status = () => spawnSync(process.execPath, [cliBuild("production"), "status", "--once"], { cwd: home, env: env(), encoding: "utf8", input: "", timeout: 30_000 });

  const first = "a18d1492-beb3-4f92-9fa4-3c2c734f1949";
  const next = "4acdfa13-3000-42ec-8569-369e70c34527";
  /** Direct creation without a bootstrap, followed by either the same run or a different server instance. */
  function beforeReceipt(project: string, state: "active" | "restored" | "unknown" = "restored") {
    const workspace = privateWorkspace(project);
    const { run, read, save, config, dir, status } = workspace;
    const cli = (...args: string[]) => run({}, ...args);
    const path = join(status, project + ".json");
    const current = () => JSON.parse(readFileSync(path, "utf8")) as { launchId: string; rex: Identity & { originInstanceId?: string | null } };
    const launches = join(status, project + ".launches");
    const files = () => readdirSync(launches).sort();
    expect(cli("add", project, dir).status).toBe(0);
    writeFileSync(join(config, "config"), "editor=sleep 300\nsidebar=sleep 301\nlayout=minimal\n");
    save({ ...read(), instance: first, ...(state === "unknown" ? { afterCreate: next } : {}) });
    const launch = cli(project);
    expect(launch.status, launch.stderr).toBe(0);
    const before = current();
    expect(before.rex.originInstanceId).toBe(state === "unknown" ? null : first);
    expect(files()).toEqual([before.launchId + ".json"]);
    const foregrounds = Object.fromEntries(before.rex.blocks.map(b => [b.blockId, ZSH]));
    save({ ...read(), instance: state === "active" ? first : next, foregrounds, writes: [] });
    writeFileSync(logFile, "");
    return { ...workspace, cli, current, files, launches, before };
  }

  it.each(["active", "restored", "unknown"] as const)("before the first receipt, all CLI readers agree on %s and leave the commands alone", { timeout: 60_000 }, state => {
    const project = "early-" + state;
    const { cli, current, files, withInput, read, save, dir, before } = beforeReceipt(project, state);
    const verified = state !== "unknown";
    const active = state === "active";
    const hint = `run summon ${project} to restart its commands`;
    for (const args of [["list"], ["list", "--json"]]) expect(cli(...args).stdout).toContain(project);
    expect(rexCalls()).toHaveLength(0);
    const status = cli("status", "--once");
    expect(status.stdout).toContain(`${active ? 1 : 0} active / 1 total`);
    expect(status.stdout.split("\n").find(line => line.includes(project))).toContain(state);
    const briefing = cli("briefing").stdout;
    expect(briefing).toContain(`${active ? 1 : 0} active`);
    expect(briefing).toContain(verified ? state : "unverified");
    const inspected = cli("inspect", project, "--json");
    expect(inspected.status, inspected.stderr).toBe(verified ? 0 : 2);
    expect(inspected.stdout).not.toContain("originInstanceId");
    const json = JSON.parse(inspected.stdout);
    expect(json).toMatchObject({ state, availability: verified ? "available" : "unavailable" });
    const text = cli("inspect", project).stdout;
    expect(text).toContain(`${project}: ${state}`);
    if (verified) {
      expect(json.panes.map((p: { blockId: string }) => p.blockId)).toEqual(before.rex.blocks.map(b => b.blockId));
      expect(text).toContain(before.rex.rootBlockId);
    } else {
      expect(json.reason).toContain(`summon ${project} --new-window`);
      expect(json.panes).toEqual([]);
    }
    const focus = cli("focus", project);
    expect(focus.status, focus.stderr).toBe(verified ? 0 : 2);
    expect(cli("title", project).status).toBe(verified ? 0 : 2);
    if (state === "restored") for (const value of [status.stdout, briefing, json.reason, text, focus.stderr]) expect(value).toContain(hint);

    for (const preview of [cli("open", project, "--dry-run"), withInput("1\n", {}, "open", "--dry-run")]) {
      expect(preview.status, preview.stderr + preview.stdout).toBe(verified ? 0 : 2);
      expect(preview.stdout).toContain(active ? `switches to [${project}]` : verified ? `-- Restart: Rex session ${before.rex.sessionId}` : "a real run refuses");
    }
    if (active) {
      const repeat = cli(project);
      expect(repeat.status, repeat.stderr).toBe(0);
      expect(repeat.stderr).toContain("switched");
    }
    if (!verified) {
      for (const attempt of [cli(project), cli("open", project), withInput("1\n", {}, "open")]) {
        expect(attempt.status, attempt.stderr).toBe(2);
        expect(attempt.stderr).toContain(`summon ${project} --new-window`);
      }
      expect(opsOf(rexCalls())).not.toContain("do session.select");
    }

    const web = join(dir, "web");
    mkdirSync(web);
    writeFileSync(join(web, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 3030" } }));
    expect(cli("add", "web", web).status).toBe(0);
    save({ ...read(), ports: { [before.rex.rootBlockId]: {
      status: "ok", ports: [{ port: 3030, address: "127.0.0.1", protocol: "tcp", first_seen_at: "2026-11-19T06:29:32Z", pid: 7 }],
      processes: [{ pid: 7, user_id: 501, name: "node", argv0: "node" }],
    } } });
    const start = rexCalls().length;
    const ports = JSON.parse(cli("ports", "--json").stdout);
    expect(ports.claims).toContainEqual(expect.objectContaining({ port: 3030, project: "web" }));
    expect(ports.live).toHaveLength(active ? 1 : 0);
    if (!active) expect(ports.notes).toContainEqual(expect.objectContaining({ project, status: "unavailable" }));
    const conflict = "Port 3030 is held by " + project + "/editor";
    expect(cli("ports").stdout.includes(conflict)).toBe(active);
    expect(cli("doctor").stdout.includes(conflict)).toBe(active);
    expect(rexCalls().slice(start).some(args => args.at(-1) === "ports")).toBe(active);
    expect(read().writes).toEqual([]);
    expect(createRequests()).toHaveLength(0);
    expect(current()).toEqual(before);
    expect(files()).toEqual([before.launchId + ".json"]);
  });

  it.each(["active", "unknown"] as const)("monitor Enter on a stamped %s record focuses or refuses without replay", { timeout: 65_000 }, state => {
    const project = "monitor-" + state;
    const { environment, dir, read, current, before } = beforeReceipt(project, state);
    const result = monitorEnter(project, [cliBuild("production")], dir, environment);
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`Opening ${project}...`);
    expect(result.stdout.includes("Cannot open (state unknown)")).toBe(state === "unknown");
    const ops = opsOf(rexCalls());
    expect(ops.includes("focus")).toBe(state === "active");
    expect(ops.includes("do session.select")).toBe(state === "active");
    expect(createRequests()).toHaveLength(0);
    expect(read().writes).toEqual([]);
    expect(current()).toEqual(before);
  });

  it.each(["restored", "unknown"] as const)("preserves the original confirmation when a delayed side receipt repairs a %s record", state => {
    const project = "delayed-" + state;
    const { cli, current, status, launches, before } = beforeReceipt(project, state);
    const file = join(status, project + ".json");
    const partial = current();
    const side = partial.rex.blocks.pop()!;
    const initial = JSON.stringify(partial);
    writeFileSync(file, initial);
    writeFileSync(join(launches, before.launchId + ".pane." + side.name), `${before.rex.sessionId}\n${side.blockId}\n`);
    const preview = cli(project, "--dry-run");
    expect(preview.status, preview.stderr).toBe(state === "unknown" ? 2 : 0);
    expect(readFileSync(file, "utf8")).toBe(initial);
    expect(cli("status", "--once").stdout).toContain(state);
    expect(current()).toEqual(before);
  });

  it("refuses an unconfirmed first session member without reaching the next project", () => {
    const project = "unconfirmed-group";
    const { cli, current, read, before, dir } = beforeReceipt(project, "unknown");
    const other = join(dir, "other");
    mkdirSync(other);
    expect(cli("add", "other", other).status).toBe(0);
    expect(cli("session", "add", "both", project, "other").status).toBe(0);
    for (const flags of [["--dry-run"], []]) {
      const result = cli("session", "both", ...flags);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stderr).toContain(`Session stopped at ${project} [1/2]`);
      expect(result.stderr).toContain("Not started: other");
    }
    expect(opsOf(rexCalls())).not.toContain("do session.select");
    expect(createRequests()).toHaveLength(0);
    expect(current()).toEqual(before);
    expect(read().writes).toEqual([]);
  });

  it("keeps an unconfirmed live root and its ancestry when the user explicitly chooses a new window", () => {
    const project = "unconfirmed";
    const { cli, current, before, read, launches } = beforeReceipt(project, "unknown");
    const fresh = cli(project, "--new-window");
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stderr).toContain(`session ${before.rex.sessionId} stays open. Summon could not verify its commands`);
    const after = current();
    expect(after.rex.sessionId).not.toBe(before.rex.sessionId);
    expect(JSON.parse(readFileSync(join(launches, after.launchId + ".json"), "utf8")).keeps).toEqual([before.launchId]);
    expect(cli("status", "--once").stdout).toContain("1 active");
    expect(read().sessions.map(s => s.session_id)).toEqual([before.rex.sessionId, after.rex.sessionId]);
    expect(existsSync(join(launches, before.launchId + ".json"))).toBe(true);
    expect(read().writes).toEqual([]);
  });

  it.each(["empty", "populated"] as const)("rejects an unrelated %s view across exact actions, launch and cleanup", mode => {
    const project = "unrelated-" + mode;
    const { before, cli, current, files, read, save } = beforeReceipt(project);
    save({ ...read(), wrongView: mode });
    expect(cli("status", "--once").stdout).toContain("unknown");
    for (const args of [["title", project], ["focus", project], [project], ["open", project], ["clean", project]]) {
      const result = cli(...args);
      expect(result.status, result.stderr).toBe(2);
      expect(result.stdout).not.toContain("unrelated\n");
    }
    expect(opsOf(rexCalls())).not.toContain("kill");
    expect(opsOf(rexCalls())).not.toContain("do session.select");
    expect(read().writes).toEqual([]);
    expect(createRequests()).toHaveLength(0);
    expect(current()).toEqual(before);
    expect(files()).toEqual([before.launchId + ".json"]);
    save({ ...read(), wrongView: undefined });
    expect(cli("status", "--once").stdout).toContain("restored");
    // Let the first status probe succeed. Substitute a foreign view only when title reads its label.
    save({ ...read(), wrongView: mode, wrongAt: "second" });
    writeFileSync(logFile, "");
    const title = cli("title", project);
    expect(opsOf(rexCalls()).filter(op => op === "api call session.view")).toHaveLength(2);
    expect(title.status, title.stdout + title.stderr).toBe(2);
    expect(title.stdout).not.toContain("unrelated\n");
    save({ ...read(), wrongAt: "lock" });
    writeFileSync(logFile, "");
    const retry = cli(project);
    expect(retry.status, retry.stderr).toBe(2);
    expect(opsOf(rexCalls()).filter(op => op === "api call session.view").length).toBeGreaterThanOrEqual(2);
    expect(read().writes).toEqual([]);
    expect(current()).toEqual(before);
    expect(createRequests()).toHaveLength(0);
  });

  it.each(["status", "clean"] as const)("keeps a running restart when the first %s view lacks only the root", { timeout: 30_000 }, reader => {
    const project = "partial-" + reader;
    const { cli, current, files, read, save, before } = beforeReceipt(project);
    save({ ...read(), interruptDuring: "block.write" });
    expect(cli(project).signal).toBe("SIGINT");
    const restart = files().find(f => f.endsWith(".json") && !f.startsWith(before.launchId))!;
    save({ ...read(), interruptDuring: undefined, omitFirstBlock: true });
    const result = reader === "status" ? cli("status", "--once") : cli("clean", project, "--orphans");
    expect(result.status, result.stderr).toBe(0);
    expect(read().omitFirstBlock).toBeUndefined();
    expect(files(), result.stderr + result.stdout).toContain(restart);
    expect(cli("status", "--once").stdout).toContain("1 active");
    expect(current().launchId + ".json").toBe(restart);
    expect(cli(project).status).toBe(0);
    expect(read().writes).toHaveLength(1);
    expect(createRequests()).toHaveLength(0);
  });

  it.each(["switch", "adoption"] as const)("discards the old %s if another record is published during whoami", { timeout: 30_000 }, kind => {
    const project = "published-" + kind;
    const { cli, current, files, read, save, before, status, withInput } = beforeReceipt(project, kind === "switch" ? "active" : "restored");
    if (kind === "adoption") {
      save({ ...read(), interruptDuring: "block.write" });
      expect(cli(project).signal).toBe("SIGINT");
    }
    const file = join(status, project + ".json");
    const fresh = { ...before, launchId: next, rex: { ...before.rex, originInstanceId: null } };
    const original = files();
    save({ ...read(), interruptDuring: undefined, publishOnProbe: { file, value: JSON.stringify(fresh) } });
    writeFileSync(logFile, "");
    for (const args of [["--dry-run"], []]) {
      writeFileSync(file, JSON.stringify(before));
      const result = cli(project, ...args);
      expect(result.status, result.stdout + result.stderr).toBe(2);
      expect(args.length ? result.stdout : result.stderr).toMatch(/changed|could not be verified/);
      expect(opsOf(rexCalls())).not.toContain("do session.select");
      expect(current()).toEqual(fresh);
      expect(files()).toEqual(original);
      expect(read().writes).toHaveLength(kind === "switch" ? 0 : 1);
    }
    writeFileSync(file, JSON.stringify(before));
    const picker = withInput("1\n", {}, "open", "--dry-run");
    expect(picker.stdout, picker.stderr).toMatch(new RegExp(project + ".*unknown"));
    expect(current()).toEqual(fresh);
    expect(files()).toEqual(original);
    expect(createRequests()).toHaveLength(0);
  });

  it("keeps a live restart out of removal advice until its receipt arrives (ORIGIN-1)", () => {
    const project = "late-receipt";
    const { cli, current, files, launches, read, save, before } = beforeReceipt(project);
    save({ ...read(), interruptDuring: "block.write" });
    expect(cli(project).signal).toBe("SIGINT");
    save({ ...read(), interruptDuring: undefined });
    const restart = files().find(f => f.endsWith(".json") && !f.startsWith(before.launchId))!.slice(0, -5);
    const prefix = join(launches, restart);
    const receipt = prefix + ".pane.editor";
    // The setup ran, but its final rename failed before the interrupted launcher could supply the receipt.
    rmSync(prefix + ".setup.editor");
    renameSync(receipt, receipt + ".tmp");
    expect(read().writes?.map(w => w.block)).toEqual([before.rex.rootBlockId]);
    for (const state of ["absent", "malformed"]) {
      if (state === "malformed") writeFileSync(receipt, "invalid\n");
      const original = files();
      const review = cli("clean", project, "--orphans");
      expect(review.status, review.stderr).toBe(0);
      expect(review.stdout).not.toMatch(/rm -f|\bkill\b/);
      expect(review.stdout).toContain("restart is running");
      expect(files()).toEqual(original);
      expect(current()).toEqual(before);
      expect(cli(project).status).toBe(0);
      expect(read().writes).toHaveLength(1);
    }
    renameSync(receipt + ".tmp", receipt);
    expect(cli("status", "--once").stdout).toContain("1 active");
    expect(current().launchId).toBe(restart);
    expect(read().writes).toHaveLength(1);
    expect(createRequests()).toHaveLength(0);
  });

  it.each(["status", "clean"] as const)("keeps conflicting restart evidence through %s, then adopts it when the identities agree", { timeout: 60_000 }, reader => {
    const project = "conflict-" + reader;
    const { cli, current, files, launches, read, save, before } = beforeReceipt(project);
    const emptyServer = "unix:///private/tmp/not-the-origin.sock";
    save({ ...read(), emptyServer, interruptDuring: "block.write" });
    expect(cli(project).signal).toBe("SIGINT");
    save({ ...read(), interruptDuring: undefined });
    const name = files().find(f => f.endsWith(".json") && !f.startsWith(before.launchId))!;
    const manifest = join(launches, name);
    const receipt = manifest.replace(/\.json$/, ".pane.editor");
    const raw = readFileSync(manifest, "utf8");
    const original = JSON.parse(raw);
    expect(original.restarts).toBe(before.rex.sessionId);
    const review = () => reader === "status" ? cli("status", "--once") : cli("clean", project, "--orphans");
    const verify = () => {
      const result = review();
      expect(result.status, result.stderr).toBe(0);
      expect(files(), result.stderr + result.stdout).toContain(name);
      expect(current()).toEqual(before);
      expect(read().writes).toHaveLength(1);
      expect(opsOf(rexCalls())).not.toContain("kill");
      for (const flags of [["--dry-run"], []]) {
        const retry = cli(project, ...flags);
        expect(retry.status, retry.stderr + retry.stdout).toBe(2);
        expect(flags.length ? retry.stdout : retry.stderr).toContain(`summon ${project} --new-window`);
        expect(current()).toEqual(before);
        expect(files()).toContain(name);
        expect(read().writes).toHaveLength(1);
        expect(createRequests()).toHaveLength(0);
      }
      expect(cli(project, "--new-window", "--dry-run").status).toBe(0);
    };
    writeFileSync(manifest, JSON.stringify({ ...original, server: emptyServer }));
    renameSync(receipt, receipt + ".held");
    verify();
    renameSync(receipt + ".held", receipt);
    verify();
    writeFileSync(manifest, JSON.stringify({ ...original, restarts: LAUNCHER.session_id }));
    verify();
    writeFileSync(manifest, raw);
    expect(review().status).toBe(0);
    expect(current().launchId + ".json").toBe(name);
    expect(files().filter(f => f.startsWith(before.launchId))).toEqual([]);
    expect(cli(project).status).toBe(0);
    expect(read().writes).toHaveLength(1);
  });

  it.each(["status", "clean"] as const)("adopts an interrupted early restart without replay when %s reads first", { timeout: 60_000 }, reader => {
    for (const point of ["root", "before", "adoption", "after"]) {
      const project = "interrupted-" + point + "-" + reader;
      const { before, cli, run, current, files, read, save, dir, status } = beforeReceipt(project);
      // Interrupt only this bundled launcher. Both sides of the actual atomic record rename leave its real lock.
      const hook = join(dir, "interrupt.cjs");
      writeFileSync(hook, `
        const fs = require("node:fs");
        const rename = fs.renameSync;
        fs.renameSync = (from, to) => {
          if (to !== process.env.RECORD) return rename(from, to);
          if (process.env.POINT === "after") rename(from, to);
          process.kill(process.pid, "SIGKILL");
        };
        require("node:module").syncBuiltinESMExports();
      `);
      const interrupt = (when: string) => ({
        NODE_OPTIONS: `--require="${hook}"`, RECORD: join(status, project + ".json"), POINT: when,
      });
      const atRoot = point === "root" || point === "adoption";
      if (atRoot) save({ ...read(), interruptDuring: "block.write" });
      const stopped = run(atRoot ? {} : interrupt(point), project);
      expect(stopped.signal, stopped.stderr).toBe(atRoot ? "SIGINT" : "SIGKILL");
      const written = read().writes!;
      expect(written.map(w => w.block)).toEqual(atRoot ? [before.rex.rootBlockId] : before.rex.blocks.map(b => b.blockId));
      const successor = files().find(f => f.endsWith(".json") && !f.startsWith(before.launchId))!.slice(0, -5);
      expect(current().launchId).toBe(point === "after" ? successor : before.launchId);
      save({ ...read(), interruptDuring: undefined });
      if (point === "adoption") {
        expect(run(interrupt("after"), "status", "--once").signal).toBe("SIGKILL");
        expect(current().launchId).toBe(successor);
      }
      if (reader === "clean") {
        const review = cli("clean", project, "--orphans");
        expect(review.status, review.stderr).toBe(0);
        expect(files()).toContain(successor + ".json");
        expect(read().sessions.map(s => s.session_id)).toEqual([before.rex.sessionId]);
      }
      const adopted = cli("status", "--once");
      expect(adopted.stdout, adopted.stderr).toContain("1 active");
      expect(current()).toMatchObject({ launchId: successor, rex: { sessionId: before.rex.sessionId, rootBlockId: before.rex.rootBlockId } });
      expect(current().rex).not.toHaveProperty("originInstanceId");
      expect(current()).not.toHaveProperty("pendingPredecessor");
      expect(cli(project).status).toBe(0);
      expect(files().filter(f => f.startsWith(before.launchId)), point + " " + adopted.stderr).toEqual([]);
      expect(read().writes).toEqual(written);
      expect(createRequests()).toHaveLength(0);
    }
  });

  it("rechecks two concurrent early restarts under the lock and sends each pane just one line", { timeout: 60_000 }, async () => {
    const project = "early-race";
    const { environment, dir, before, read, current } = beforeReceipt(project);
    // Both have decided to restart before either can obtain the launch lock.
    const here = join(dir, "here");
    const gate = join(dir, "wait");
    writeFileSync(gate, "");
    writeFileSync(join(dir, "ready"), "#!/bin/zsh -f\necho $$ >> here\nfor i in {1..100}; do test -e wait || exit 0; sleep 0.1; done\nexit 1\n", { mode: 0o700 });
    const start = () => runAsync(dir, environment, [project, "--on-start", "./ready"]);
    const runs = Promise.all([start(), start()]);
    const both = await settle(() => existsSync(here) && readFileSync(here, "utf8").trim().split("\n").length === 2, 8000);
    rmSync(gate);
    const results = await runs;
    expect(both, JSON.stringify(results)).toBe(true);
    for (const result of results) expect(result.status, result.stderr).toBe(0);
    expect(results.filter(result => result.stdout.includes("restarted in its restored Rex session"))).toHaveLength(1);
    expect(results.filter(result => result.stderr.includes("switched"))).toHaveLength(1);
    expect(current().rex.sessionId).toBe(before.rex.sessionId);
    expect(current().launchId).not.toBe(before.launchId);
    expect(read().writes?.map(write => write.block)).toEqual(before.rex.blocks.map(b => b.blockId));
    expect(createRequests()).toHaveLength(0);
  });

  it("restarts a member of a named session once, returns to it and can restart its successor", { timeout: 30_000 }, () => {
    const project = "early-group";
    const { cli, current, read, save, launches, before, dir } = beforeReceipt(project);
    const other = join(dir, "other");
    mkdirSync(other);
    expect(cli("add", "other", other).status).toBe(0);
    expect(cli("session", "add", "both", project, "other").status).toBe(0);
    const preview = cli("session", "both", "--dry-run");
    expect(preview.stdout).toContain(`-- Restart: Rex session ${before.rex.sessionId}`);
    expect(read().writes).toEqual([]);
    const selection = () => rexCalls().filter(args => args.includes("session.select")).at(-1);
    expect(selection()).toBeUndefined();
    const launch = cli("session", "both");
    expect(launch.status, launch.stderr).toBe(0);
    expect(launch.stdout).toContain("1 launched, 1 restarted");
    expect(selection()).toContain("session_id=" + before.rex.sessionId);
    const restarted = current();
    expect(restarted.rex).not.toHaveProperty("originInstanceId");
    expect(cli("session", "both").stdout).toContain("2 switched");
    expect(selection()).toContain("session_id=" + before.rex.sessionId);
    expect(read().writes).toHaveLength(2);
    for (const suffix of [".pid", ".active"]) rmSync(join(launches, restarted.launchId + suffix));
    save({ ...read(), instance: first });
    const retry = cli(project);
    expect(retry.status, retry.stderr).toBe(0);
    expect(current().launchId).not.toEqual(restarted.launchId);
    expect(current().rex.sessionId).toBe(before.rex.sessionId);
    expect(read().writes).toHaveLength(4);
    expect(createRequests()).toHaveLength(1);
  });

  /** Launch, then what a Rex server restart leaves: the receipts stay, no markers, each pane a fresh shell (`foregrounds`). */
  function restore(project: string, foregrounds: Record<string, ProcessInfo> = {}): { launchId: string; rex: Identity } {
    mkdirSync(projectDir(project), { recursive: true });
    const launched = summon(project);
    expect(launched.status, launched.stderr).toBe(0);
    const { launchId, rex } = recorded(project);
    for (const block of rex.blocks) writeFileSync(join(statusDir, `${project}.launches`, `${launchId}.pane.${block.name}`), `${rex.sessionId}\n${block.blockId}\n`);
    const state = readState();
    writeState({ ...state, foregrounds: Object.fromEntries(rex.blocks.map((block) => [block.blockId, foregrounds[block.name] ?? ZSH])), writes: [] });
    writeFileSync(logFile, "");
    expect(status().stdout.split("\n").find((line) => line.includes(project))).toContain("restored");
    writeFileSync(logFile, "");
    return { launchId, rex };
  }

  it("summon <p> types one short line per shell pane, root first, creates no session and records the new launch; the earlier launch's files go", () => {
    const before = restore("lambda");
    const run = summon("lambda");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Workspace [lambda] restarted in its restored Rex session.");
    expect(opsOf(rexCalls())).not.toContain("api call session.create");
    expect(readState().sessions.filter((s) => s.label === "lambda")).toHaveLength(1);
    const after = recorded("lambda");
    expect(after.launchId).not.toBe(before.launchId);
    expect(after.rex.sessionId).toBe(before.rex.sessionId);
    expect(after.rex.blocks).toEqual(before.rex.blocks);
    const writes = readState().writes!;
    expect(writes.map((w) => w.block)).toEqual([before.rex.rootBlockId, ...before.rex.blocks.filter((b) => b.blockId !== before.rex.rootBlockId).map((b) => b.blockId)]);
    for (const [i, write] of writes.entries()) {
      const pane = before.rex.blocks.find((b) => b.blockId === write.block)!.name;
      const setup = join(statusDir, "lambda.launches", `${after.launchId}.setup.${pane}`);
      expect(write.data).toBe(`\u0015 [ -r '${setup}' ] && . '${setup}'\n`);
      // The fake runs no shell: the setup file waits, 0600, holding the pane's startup (the root one the bootstrap).
      expect(statSync(setup).mode & 0o777).toBe(0o600);
      expect(readFileSync(setup, "utf8").includes(`${after.launchId}.pid`)).toBe(i === 0);
      expect(readFileSync(setup, "utf8")).toContain("eval 'sleep 300'");
    }
    // R3: the earlier launch's manifest and receipts are gone; the session is untouched.
    expect(launchFiles("lambda").filter((name) => name.startsWith(before.launchId))).toEqual([]);
    expect(launchFiles("lambda")).toContain(`${after.launchId}.json`);
    // A successful restart has its root receipt and live markers.
    expect(status().stdout.split("\n").find((line) => line.includes("lambda"))).toContain("active");
  });

  it("a direct restart retains missing-manifest cleanup through a failed unlink and a later status read", () => {
    const before = restore("lostmanifest");
    const dir = join(statusDir, "lostmanifest.launches");
    const blocked = join(dir, `${before.launchId}.pane.sidebar.tmp`);
    rmSync(join(dir, `${before.launchId}.json`));
    mkdirSync(blocked);
    const run = summon("lostmanifest");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain(`could not remove the files of the earlier launch ${before.launchId}`);
    expect(recorded("lostmanifest")).toHaveProperty("pendingPredecessor.launchId", before.launchId);
    rmSync(blocked, { recursive: true });
    const retry = status();
    expect(retry.status, retry.stderr).toBe(0);
    expect(launchFiles("lostmanifest").filter((file) => file.startsWith(before.launchId))).toEqual([]);
    expect(recorded("lostmanifest")).not.toHaveProperty("pendingPredecessor");
  });

  it("a delivered root line without a receipt fails before any side write; a retry restarts and removes the stuck files", () => {
    const before = restore("phi");
    writeState({ ...readState(), swallow: before.rex.rootBlockId });
    const first = summon("phi");
    expect(first.status, first.stderr).toBe(1);
    expect(first.stderr).toContain("the root pane of [phi] did not run the restart line within 8 s");
    expect(readState().writes?.map((write) => write.block)).toEqual([before.rex.rootBlockId]);
    expect(recorded("phi").launchId).toBe(before.launchId);
    const stuck = launchFiles("phi").find((name) => name.endsWith(".json") && !name.startsWith(before.launchId))!.slice(0, -5);
    const rootSetup = join(statusDir, "phi.launches", `${stuck}.setup.editor`);
    const old = new Date(Date.now() - 60_000);
    utimesSync(rootSetup, old, old);
    expect(status().stdout.split("\n").find((line) => line.includes("phi"))).toContain("restored");
    writeState({ ...readState(), swallow: undefined });
    const retry = summon("phi");
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain("Workspace [phi] restarted in its restored Rex session.");
    expect(recorded("phi").launchId).not.toBe(before.launchId);
    expect(recorded("phi").rex.sessionId).toBe(before.rex.sessionId);
    expect(launchFiles("phi").filter((name) => name.startsWith(stuck))).toEqual([]);
    expect(retry.stderr).toContain(`removed the files of an earlier restart ${stuck} that never ran`);
    expect(retry.stderr).not.toContain("never confirmed its session");
    expect(status().stdout.split("\n").find((line) => line.includes("phi"))).toContain("active");
  });

  it("refuses with exit 2 when the root pane runs a program, and types nothing", () => {
    const before = restore("mu", { editor: program(4243) });
    const run = summon("mu");
    expect(run.status, run.stderr).toBe(2);
    expect(run.stderr).toContain("Workspace [mu] was restored by Rex, but its root pane runs claude. Close that program and retry, or run summon mu --new-window.");
    expect(readState().writes).toEqual([]);
    expect(recorded("mu").launchId).toBe(before.launchId);
    expect(launchFiles("mu").filter((name) => !name.startsWith(before.launchId))).toEqual([]);
    // After the program ends, the relaunch goes on.
    writeState({ ...readState(), foregrounds: Object.fromEntries(before.rex.blocks.map((b) => [b.blockId, ZSH])) });
    const retry = summon("mu");
    expect(retry.status, retry.stderr).toBe(0);
    expect(readState().writes!.map((w) => w.block)[0]).toBe(before.rex.rootBlockId);
  });

  // Plan 2026-12-23-rex-resumed-root-restart: after a server restart Rex starts Claude Code again in the root pane.
  describe("a root program that Rex resumed", () => {
    /** The pane's own process is alive (this test); Rex has a resume record for the program. */
    const RESUMED: ProcessInfo = { ...program(4243), child: { pid: process.pid, name: "login" }, records: [{ program: "claude", owner: { pid: 4243 } }] };
    const row = (project: string) => status().stdout.split("\n").find((line) => line.includes(project));
    const pidFile = (project: string) => join(statusDir, `${project}.launches`, `${recorded(project).launchId}.pid`);
    /** Run with this machine config, then put the earlier one back. */
    function withConfig<T>(lines: string[], run: () => T): T {
      const file = join(home, ".config", "summon", "config");
      const earlier = existsSync(file) ? readFileSync(file, "utf8") : undefined;
      writeFileSync(file, lines.join("\n") + "\n");
      try { return run(); } finally {
        if (earlier === undefined) rmSync(file); else writeFileSync(file, earlier);
      }
    }
    const cli = (...args: string[]) => spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd: home, env: env(), encoding: "utf8", input: "", timeout: 30_000 });

    it("keeps running while the other panes restart; the workspace reads active, and a later server restart is found again", () => {
      const before = restore("resumed-root", { editor: RESUMED });
      const files = launchFiles("resumed-root");
      const preview = summon("resumed-root", "--dry-run");
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout).toContain("restarts sidebar; leaves editor (claude)");
      expect(launchFiles("resumed-root")).toEqual(files);

      const run = summon("resumed-root");
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("Workspace [resumed-root] restarted in its restored Rex session.");
      expect(run.stderr).toContain("left as is: editor runs claude");
      expect(run.stderr).not.toContain("on-stop");
      const sidebar = before.rex.blocks.find((block) => block.name === "sidebar")!.blockId;
      expect(readState().writes!.map((write) => write.block)).toEqual([sidebar]);
      const after = recorded("resumed-root");
      expect(after.launchId).not.toBe(before.launchId);
      expect(after.rex).toEqual(before.rex);
      expect(launchFiles("resumed-root").filter((name) => !name.startsWith(after.launchId))).toEqual([]);
      expect(row("resumed-root")).toContain("active");
      // Running: a second launch only shows it.
      expect(summon("resumed-root").stderr).toContain("is already running in Rex");

      // Rex restarts again, and another process has the pane's old pid.
      writeFileSync(pidFile("resumed-root"), `${process.pid}\nTue Nov 24 05:26:13 2026\n`);
      expect(row("resumed-root")).toContain("restored");
      writeState({ ...readState(), writes: [] });
      expect(cli("add", "resumed-root", projectDir("resumed-root")).status).toBe(0);
      const again = withConfig(["editor=sleep 300", "sidebar=sleep 300", "layout=minimal"], () => cli("open", "resumed-root"));
      expect(again.status, again.stderr).toBe(0);
      expect(readState().writes!.map((write) => write.block)).toEqual([sidebar]);
      expect(recorded("resumed-root").launchId).not.toBe(after.launchId);
      expect(launchFiles("resumed-root").filter((name) => name.startsWith(after.launchId))).toEqual([]);
      expect(row("resumed-root")).toContain("active");
    });

    it("says that on-stop will not run, and only that; with every program resumed nothing restarts", () => {
      const root = restore("resumed-hook", { editor: RESUMED, sidebar: RESUMED });
      const run = withConfig(["on-stop=true"], () => summon("resumed-hook"));
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain("on-stop will not run for this restart: the root pane keeps claude, so it has no cleanup trap");
      expect(run.stderr).not.toContain("on-stop will run on workspace exit");
      expect(run.stdout).toContain("Workspace [resumed-hook] is tracked again in its restored Rex session; no pane needed a restart.");
      expect(readState().writes).toEqual([]);
      expect(recorded("resumed-hook").rex).toEqual(root.rex);
      expect(row("resumed-hook")).toContain("active");
      // A root pane at its shell still gets the trap, and the usual notice.
      restore("shell-hook");
      expect(withConfig(["on-stop=true"], () => summon("shell-hook")).stderr).toContain("on-stop will run on workspace exit");
    });

    // Charter finding F7 of v2.3.12: the notice came before on-start, and the decision is taken again after it.
    it.each<[string, ProcessInfo, ProcessInfo, string, string]>([
      ["starts", ZSH, RESUMED, "on-stop will not run for this restart", "on-stop will run on workspace exit"],
      ["ends", RESUMED, ZSH, "on-stop will run on workspace exit", "on-stop will not run"],
    ])("one on-stop notice, and the right one, when the root program %s while on-start runs", (label, first, then, said, unsaid) => {
      const project = `hook-${label}`;
      const root = restore(project, { editor: first }).rex.rootBlockId;
      const state = readState();
      const later = join(home, `${project}.json`);
      writeFileSync(later, JSON.stringify({ ...state, foregrounds: { ...state.foregrounds, [root]: then } }));
      const run = withConfig(["on-stop=true", `on-start=/bin/cp ${later} ${stateFile}`], () => summon(project));
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain(said);
      expect(run.stderr).not.toContain(unsaid);
    });

    it("ignores a bad caller shell for a restart preview and restart, checks again if the session disappears during on-start", () => {
      const bad = { SHELL: home };
      const prior = restore("in-place");
      const preview = summonWith("in-place", bad, "--dry-run");
      expect(preview.status, preview.stderr).toBe(0);
      expect(preview.stdout).toContain("restarts");
      const restart = summonWith("in-place", bad);
      expect(restart.status, restart.stderr).toBe(0);
      expect(recorded("in-place").rex.sessionId).toBe(prior.rex.sessionId);
      expect(readState().writes).toHaveLength(2);

      const before = restore("lost-during-hook");
      const later = join(home, "lost-during-hook.json");
      const state = readState();
      writeFileSync(later, JSON.stringify({ ...state, sessions: state.sessions.filter(s => s.session_id !== before.rex.sessionId) }));
      const result = withConfig(["on-stop=true", `on-start=/bin/cp ${later} ${stateFile}`], () => summonWith("lost-during-hook", bad));
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain(`Cannot execute login shell ${home}`);
      expect(result.stderr).not.toContain("on-stop will run");
      expect(createRequests()).toHaveLength(0);
      expect(summon("lost-during-hook").status).toBe(0);
      expect(createRequests()).toHaveLength(1);
    });

    it("uses the restored panes if their record arrives while on-start disables the caller's shell", () => {
      const project = "late-restore";
      const before = restore(project);
      const shell = join(home, "temporary-shell");
      writeFileSync(shell, "#!/bin/zsh\n", { mode: 0o700 });
      const hook = join(home, "publish-restore");
      const record = join(statusDir, `${project}.json`);
      const files = join(statusDir, `${project}.launches`);
      renameSync(record, `${record}.held`);
      renameSync(files, `${files}.held`);
      writeFileSync(hook, `#!/bin/sh\nset -e\nchmod 600 '${shell}'\nmv '${files}.held' '${files}'\nmv '${record}.held' '${record}'\n`, { mode: 0o700 });
      const restarted = summonWith(project, { SHELL: shell }, "--on-start", hook);
      expect(restarted.status, restarted.stderr).toBe(0);
      expect(statSync(shell).mode & 0o111).toBe(0);
      expect(recorded(project).rex.sessionId).toBe(before.rex.sessionId);
      expect(readState().writes).toHaveLength(2);
      expect(createRequests()).toHaveLength(0);
    });

    // Review R3 of 2026-12-23: the restored session ends during on-start, so the launch makes a new one.
    it("one on-stop notice for a restart that becomes a new workspace while on-start runs, and for a plain launch", () => {
      const notices = (stderr: string) => stderr.match(/on-stop will[^\n]*/g);
      const before = restore("hook-fresh");
      const later = join(home, "hook-fresh.json");
      const state = readState();
      writeFileSync(later, JSON.stringify({ ...state, sessions: state.sessions.filter((s) => s.session_id !== before.rex.sessionId) }));
      const run = withConfig(["on-stop=true", `on-start=/bin/cp ${later} ${stateFile}`], () => summon("hook-fresh"));
      expect(run.status, run.stderr).toBe(0);
      expect(recorded("hook-fresh").rex.sessionId).not.toBe(before.rex.sessionId);
      expect(notices(run.stderr)).toEqual(["on-stop will run on workspace exit."]);
      mkdirSync(projectDir("hook-plain"), { recursive: true });
      expect(notices(withConfig(["on-stop=true"], () => summon("hook-plain")).stderr)).toEqual(["on-stop will run on workspace exit."]);
    });

    // Owner decision of 2026-12-23: with Claude Code as the root pane of every workspace, the tab stayed after each restart.
    it.each<[string, Record<string, ProcessInfo>, string[], string, boolean]>([
      ["closes the launcher tab when only resumed programs keep running", { editor: RESUMED }, [], "left as is: editor runs claude", true],
      ["keeps the launcher tab when another program runs in a pane", { editor: RESUMED, sidebar: program(4244) }, [], "left as is: editor runs claude, sidebar runs claude", false],
      ["keeps the launcher tab when on-stop will not run", { editor: RESUMED }, ["on-stop=true"], "on-stop will not run for this restart", false],
    ])("%s", async (_label, foregrounds, config, line, closes) => {
      const project = `resumed-tab-${[closes ? "closes" : "stays", config.length].join("-")}`;
      restore(project, foregrounds);
      // The launch before the server restart closed its own launcher tab: this run is typed in a new one.
      await settle(() => !launcherAlive());
      const state = readState();
      writeState({ ...state, sessions: [structuredClone(LAUNCHER), ...state.sessions.filter((s) => s.session_id !== LAUNCHER.session_id)] });
      const run = withConfig(config, () => summon(project));
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain(line);
      expect(await settle(() => !launcherAlive(), closes ? 5000 : 1000)).toBe(closes);
      expect(row(project)).toContain("active");
    });

    it("a restart killed before its active marker is finished by the next run", () => {
      const before = restore("resumed-crash", { editor: RESUMED });
      const KILLED = "7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a";
      const dir = join(statusDir, "resumed-crash.launches");
      const manifest = JSON.parse(readFileSync(join(dir, `${before.launchId}.json`), "utf8")) as object;
      writeFileSync(join(dir, `${KILLED}.json`), JSON.stringify({ ...manifest, launchId: KILLED, restarts: before.rex.sessionId, startedAt: new Date().toISOString() }));
      writeFileSync(join(dir, `${KILLED}.pane.editor`), `${before.rex.sessionId}\n${before.rex.rootBlockId}\n`);
      writeFileSync(join(dir, `${KILLED}.pid`), `${process.pid}\nTue Nov 24 05:26:13 2026\n`);
      expect(row("resumed-crash")).toContain("restored");
      // It never restarted a pane: the record keeps every pane of the workspace, so the next run restarts them all.
      expect(recorded("resumed-crash")).toMatchObject({ launchId: before.launchId, rex: before.rex });
      expect(launchFiles("resumed-crash").filter((name) => name.startsWith(KILLED))).toEqual([]);
      const run = summon("resumed-crash");
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("Workspace [resumed-crash] restarted in its restored Rex session.");
      expect(readState().writes!.map((write) => write.block)).toEqual([before.rex.blocks.find((block) => block.name === "sidebar")!.blockId]);
      expect(recorded("resumed-crash").rex).toEqual(before.rex);
      expect(row("resumed-crash")).toContain("active");
      expect(launchFiles("resumed-crash").filter((name) => !name.startsWith(recorded("resumed-crash").launchId))).toEqual([]);
    });
  });

  // E1 of the v2.3.11 charter on c5f5a0e: the retry adopted the unfinished restart and dropped the panes it had not reached.
  it("a server that stops during the restart is an error, and the retry restarts every pane", () => {
    const before = restore("tau");
    writeState({ ...readState(), stopAfterWrite: true });
    const run = summon("tau");
    expect(run.status, run.stdout).toBe(1);
    expect(run.stderr).toContain("could not finish the restart of [tau] in its restored Rex session");
    expect(run.stdout).not.toContain("restarted in its restored Rex session");
    expect(recorded("tau").rex.blocks).toEqual(before.rex.blocks);
    writeState({ ...readState(), stopAfterWrite: false, down: false, writes: [] });
    const retry = summon("tau");
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain("Workspace [tau] restarted in its restored Rex session.");
    expect(readState().writes!.map((w) => w.block).sort()).toEqual(before.rex.blocks.map((b) => b.blockId).sort());
    expect(launchFiles("tau").filter((name) => !name.startsWith(recorded("tau").launchId))).toEqual([]);
  });

  it("leaves a pane that runs a program as it is and names it", () => {
    const before = restore("nu", { sidebar: program(4244) });
    const run = summon("nu");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain("left as is: sidebar runs claude");
    expect(readState().writes!.map((w) => w.block)).toEqual([before.rex.rootBlockId]);
  });

  it("a failed write to the root pane is an error; the record and the earlier files stay, no file of the new launch is left", () => {
    const before = restore("xi");
    writeState({ ...readState(), writeFail: [before.rex.rootBlockId] });
    const filesBefore = launchFiles("xi");
    const run = summon("xi");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("could not restart [xi] in its restored Rex session");
    expect(recorded("xi").launchId).toBe(before.launchId);
    expect(launchFiles("xi")).toEqual(filesBefore);
    // The state stays restored, so the next run retries and restarts it.
    expect(status().stdout.split("\n").find((line) => line.includes("xi"))).toContain("restored");
    writeState({ ...readState(), writeFail: [] });
    const retry = summon("xi");
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain("Workspace [xi] restarted in its restored Rex session.");
    expect(recorded("xi").launchId).not.toBe(before.launchId);
  });

  it("a layout whose first pane is no longer the restored root is refused before the prompts and on-start (R-4)", () => {
    const before = restore("psi");
    // Rex restored the session with sidebar as its root pane; the layout still starts with editor.
    const file = join(statusDir, "psi.json");
    const record = JSON.parse(readFileSync(file, "utf8")) as { rex: Identity };
    writeFileSync(file, JSON.stringify({ ...record, rex: { ...record.rex, rootBlockId: before.rex.blocks[1]!.blockId } }));
    const marker = join(home, "psi-on-start-ran");
    const run = summon("psi", "--on-start", `touch ${marker}`);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("Workspace [psi] was restored by Rex with root pane sidebar, but the layout now starts with editor. Run summon psi --new-window for the new layout.");
    expect(existsSync(marker)).toBe(false);
    expect(readState().writes ?? []).toEqual([]);
    expect(recorded("psi").launchId).toBe(before.launchId);
  });

  it("summon focus shows a restored workspace with the hint and types nothing (R6)", () => {
    restore("chi");
    const run = spawnSync(process.execPath, [cliBuild("production"), "focus", "chi"], { cwd: home, env: env(), encoding: "utf8", input: "", timeout: 30_000 });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Focused [chi]");
    expect(run.stderr).toContain("summon: note: [chi] restored by Rex after a server restart; run summon chi to restart its commands");
    expect(readState().writes ?? []).toEqual([]);
  });

  it("a root write whose outcome is unknown keeps the new launch's files and says how on; a retry restarts it", () => {
    const before = restore("upsilon");
    writeState({ ...readState(), writeUnknown: [before.rex.rootBlockId] });
    const run = summon("upsilon");
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("could not confirm the restart of [upsilon] in its restored Rex session");
    expect(run.stderr).toContain("the next summon status adopts it");
    expect(recorded("upsilon").launchId).toBe(before.launchId);
    const kept = launchFiles("upsilon").filter((name) => !name.startsWith(before.launchId));
    expect(kept.some((name) => name.endsWith(".json"))).toBe(true);
    expect(kept.some((name) => name.includes(".setup."))).toBe(true);
    // The line never arrived: the record still reads restored, and a retry restarts it.
    writeState({ ...readState(), writeUnknown: [] });
    const retry = summon("upsilon");
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain("Workspace [upsilon] restarted in its restored Rex session.");
    expect(recorded("upsilon").launchId).not.toBe(before.launchId);
    // V12: the unconfirmed launch's files (its setup files hold the environment) do not outlive the retry.
    const unconfirmed = kept.find((name) => name.endsWith(".json"))!.slice(0, -".json".length);
    expect(launchFiles("upsilon").filter((name) => name.startsWith(unconfirmed))).toEqual([]);
    expect(retry.stderr).toContain(`removed the files of an earlier restart ${unconfirmed} that never ran`);
    expect(retry.stderr).not.toContain("never confirmed its session");
  });

  it("interrupted after the root write: the next status read adopts the new launch once its root shell ran the line", () => {
    const before = restore("omicron");
    writeState({ ...readState(), interruptDuring: "block.write" });
    const run = summon("omicron");
    expect(run.signal, run.stderr).toBe("SIGINT");
    expect(recorded("omicron").launchId).toBe(before.launchId);
    const manifest = launchFiles("omicron").find((name) => name.endsWith(".json") && !name.startsWith(before.launchId))!;
    const next = manifest.replace(/\.json$/, "");
    // What the root shell does with the typed line: markers, then its receipt.
    const launches = join(statusDir, "omicron.launches");
    writeFileSync(join(launches, `${next}.pid`), `${process.pid}\n`);
    writeFileSync(join(launches, `${next}.active`), `${next}\n`);
    writeFileSync(join(launches, `${next}.pane.editor`), `${before.rex.sessionId}\n${before.rex.rootBlockId}\n`);
    writeState({ ...readState(), interruptDuring: undefined });
    const adopted = status();
    expect(adopted.status, adopted.stderr).toBe(0);
    expect(recorded("omicron").launchId).toBe(next);
    expect(recorded("omicron").rex.sessionId).toBe(before.rex.sessionId);
    expect(adopted.stdout.split("\n").find((line) => line.includes("omicron"))).toContain("active");
    expect(launchFiles("omicron")).not.toContain(`${next}.setup.sidebar`);
    expect(launchFiles("omicron").filter((name) => name.startsWith(before.launchId))).toEqual([]);
    // The earlier launch of the same session is a leftover now, never an extra session to kill.
    const later = status();
    expect(later.stdout + later.stderr).not.toContain("rex kill");
    expect(launchFiles("omicron").filter((name) => name.startsWith(before.launchId))).toEqual([]);
  });

  it("summon open <p> on a restored row relaunches; the dry run previews the restart and writes nothing", () => {
    const before = restore("pi", { sidebar: program(4245) });
    const flags = ["--editor", "sleep 300", "--sidebar", "sleep 300", "--layout", "minimal"];
    const cli = (...args: string[]) => spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd: home, env: env(), encoding: "utf8", input: "", timeout: 30_000 });
    const open = (...args: string[]) => cli("open", "pi", ...flags, ...args);
    expect(cli("add", "pi", projectDir("pi")).status).toBe(0);
    writeFileSync(logFile, "");
    const filesBefore = launchFiles("pi");
    const preview = open("--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain(`-- Restart: Rex session ${before.rex.sessionId} (restored); restarts editor; leaves sidebar (claude)`);
    expect(preview.stdout).not.toContain('"initial_windows":');
    expect(readState().writes).toEqual([]);
    expect(launchFiles("pi")).toEqual(filesBefore);
    expect(opsOf(rexCalls()).filter((op) => !["ls", "api call session.view", "block call", "api call client.list", "whoami"].includes(op))).toEqual([]);
    const real = open();
    expect(real.status, real.stderr).toBe(0);
    expect(real.stdout).toContain("Workspace [pi] restarted in its restored Rex session.");
    expect(recorded("pi").launchId).not.toBe(before.launchId);
  });

  it("--new-window still makes a fresh session and names the restored one it keeps", () => {
    const before = restore("rho");
    const run = summon("rho", "--new-window");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).toContain(`the earlier [rho] session ${before.rex.sessionId} stays open`);
    expect(readState().writes).toEqual([]);
    expect(readState().sessions.filter((s) => s.label === "rho")).toHaveLength(2);
  });
});

describe("Rex background panes through the built CLI and the fake rex (plan Phase 1)", () => {
  it("floats and minimizes the pane between the create and the app selection, then says so", async () => {
    writeBackgroundLayout(home);
    const run = summon("epsilon", "--layout", "bgtree");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("Workspace [epsilon] created in Rex (minimized: server; summon focus epsilon server shows one).");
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
    expect(run.stdout).toContain("Workspace [zeta] created in Rex.");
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
    bootstrapped(launches, manifest.launchId);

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

  // Reads-ports charter F4 (v2.3.13): a retry reads the same, because Rex answered.
  it("inspect advises a retry for a read that failed, not for processes that Rex says it cannot see", () => {
    writeState({ ...readState(), ports: { [rootBlock]: { ...PORTS_REPLY, status: "partial" } } });
    const partial = cli("inspect", "theta");
    expect(partial.status, partial.stderr).toBe(0);
    expect(partial.stdout).toContain("live ports: some processes could not be read; a port may be missing");
    expect.soft(partial.stdout).not.toContain("retry");
    const json = JSON.parse(cli("inspect", "theta", "--json").stdout) as { reason?: string; portsStatus?: string };
    expect(json.portsStatus).toBe("partial");
    expect.soft(json.reason).toBeUndefined();
    writeState({ ...readState(), ports: { [rootBlock]: { status: "ok", ports: "none" } } });
    expect(cli("inspect", "theta").stdout).toContain("retry with summon inspect theta");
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
