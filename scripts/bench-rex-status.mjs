#!/usr/bin/env node
// Run from the repository root. "probe" and "smoke" use a production build.
// Timing cases independently rebuild the frozen base and check the candidate.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync,
} from "node:fs";
import { arch, cpus, release } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

const BASE = "d4fbe86b9ef3a58e8c34c57a02b9bd4f93a8557d";
const { values: flags } = parseArgs({ options: Object.fromEntries(
  ["case", "base", "entry", "rex"].map(name => [name, { type: "string" }]),
) });
const scenario = flags.case;
assert(["probe", "smoke", "current", "history"].includes(scenario), "Expected --case probe, smoke, current or history");
const timed = scenario === "current" || scenario === "history";
if (timed || flags.base) assert.equal(flags.base, BASE, "Use the full approved --base SHA");
assert.equal(process.platform, "darwin");
const id = randomUUID();
const cwd = process.cwd();
const root = join("/private/tmp", `summon-${id}`);
const socket = join(root, "rex.sock");
const endpoint = `unix://${socket}`;
const stateDir = join(root, "state");
const config = join(root, "init.lua");
const rex = realpathSync(flags.rex ?? (process.env.PATH ?? "").split(":")
  .map(dir => join(dir, "rex")).find(path => existsSync(path)) ?? "rex");
const env = {
  HOME: root, SHELL: "/bin/zsh", NO_COLOR: "1", LANG: "en_US.UTF-8",
  PATH: [dirname(process.execPath), dirname(rex), "/usr/bin", "/bin", "/usr/sbin", "/sbin"].join(":"),
  REX_SERVER: endpoint, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
};
const log = join(cwd, "logs", `rex-status-${scenario}-${id}.jsonl`);
mkdirSync(dirname(log), { recursive: true });
function record(event, data) {
  appendFileSync(log, JSON.stringify({ event, at: new Date().toISOString(), ...data }) + "\n", { mode: 0o600 });
}
function execute(file, args, options = {}) {
  const result = spawnSync(file, args, { cwd: root, env, encoding: "utf8", timeout: 20_000, ...options });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `${file} ${args[0]}: ${result.stderr}${result.signal ?? ""}`);
  return result.stdout;
}
function rexArgs(args, seconds = 5, server = endpoint) {
  return ["--color", "never", "--timeout", `${seconds}s`, "--autostart=false", "-S", server, ...args];
}
const call = (args, input) => JSON.parse(execute(rex, rexArgs(args), { input: JSON.stringify(input) }));
const api = (method, input) => call(["api", "call", method, "-"], input);
const listed = () => call(["ls", "--json"]).sessions;
function attachments() {
  const { clients } = api("client.list", {});
  assert(Array.isArray(clients));
  return clients.filter(c => c.connection_state !== "lost" && (c.info?.kind === "app" || c.session_ids?.length))
    .map(c => ({ id: c.client_id, sessions: c.session_ids }));
}

let interrupted;
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { interrupted = signal; });
async function checkpoint() {
  await delay(0);
  if (interrupted) throw new Error(`Interrupted by ${interrupted}`);
}
async function waitFor(condition, label, timeout = 10_000) {
  const end = Date.now() + timeout;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${label}`);
    await delay(50);
  }
}

const sessions = new Set();
const identity = path => {
  const { dev, ino } = lstatSync(path);
  return `${dev}:${ino}`;
};
let server, socketId, rootId, startError;
const exited = () => server.exitCode !== null || server.signalCode !== null;

async function start() {
  record("allocation", {
    task: scenario, owner: process.pid, cwd, root, endpoint, stateDir, config, rex,
    consumers: ["benchmark", "private Rex", "fixture panes", "Summon CLI"],
    teardown: "Verify owner and endpoint, stop private server, verify exit and remove disposable root",
  });
  mkdirSync(root, { mode: 0o700 });
  rootId = identity(root);
  mkdirSync(stateDir);
  writeFileSync(config, "");
  for (const file of [".zshrc", ".zprofile", ".zshenv"]) writeFileSync(join(root, file), "");
  server = spawn(rex, ["server", "run", "--listen", endpoint, "--state-dir", stateDir, "--config", config, "--restore=false"],
    { cwd: root, env, detached: true, stdio: "ignore" });
  server.on("error", err => { startError = err; });
  record("server", { pid: server.pid, rootId });
  await waitFor(() => {
    if (startError || exited()) throw startError ?? new Error("Private server exited before readiness");
    if (!existsSync(socket)) return false;
    assert(lstatSync(socket).isSocket());
    socketId = identity(socket);
    return spawnSync(rex, rexArgs(["whoami", "--json"]), { env, cwd: root, timeout: 6000 }).status === 0;
  }, "private server");
  record("ready", { socketId, version: call(["version", "--json"]) });
  assert.deepEqual(listed(), []);
  assert.deepEqual(attachments(), []);
}

function ownedSessions() {
  assert.equal(identity(root), rootId);
  assert.equal(identity(socket), socketId);
  const command = execute("/bin/ps", ["-ww", "-p", String(server.pid), "-o", "command="]);
  for (const token of [endpoint, stateDir, config]) assert(command.includes(token), "Private server identity changed");
  const remaining = listed().map(s => s.session_id);
  assert(remaining.every(s => sessions.has(s)), "Unknown session in disposable server");
  assert.deepEqual(attachments(), [], "Another client is attached");
  return remaining;
}

async function dispose() {
  if (!rootId) return;
  assert.equal(identity(root), rootId);
  if (server?.pid && !exited()) {
    const remaining = ownedSessions();
    record("stopping", { pid: server.pid, socketId, remaining });
    execute(rex, rexArgs(["server", "stop"]));
    await waitFor(exited, "private server exit", 15_000);
  }
  assert(!existsSync(socket), "Private socket still present");
  assert.equal(identity(root), rootId);
  rmSync(root, { recursive: true });
  assert(!existsSync(root));
  record("disposed", { root, pid: server?.pid, exit: server?.exitCode, signal: server?.signalCode });
}

// Keep two independent OSC records on the first root. The second reports none.
const blocked = { state: "blocked", kind: "permission", app: "codex", title: "Needs you", msg: "approve" };
const b64 = text => Buffer.from(text).toString("base64");
const osc = fields => `\x1b]7501;${fields}\x1b\\`;
const reports = osc("state=working:id=1") +
  osc(`state=blocked:id=2:kind=permission:app=codex:title=${b64(blocked.title)}:msg=${b64(blocked.msg)}`);
const names = ["editor", "tests", "logs", "shell", "agent", "server"];
function createSession(project, directory, count, report) {
  function layout(begin, end) {
    if (end - begin === 1) {
      const command = begin === 0 && report
        ? ["/bin/sh", "-c", 'printf "%s" "$1"; exec /bin/sleep 600', "fixture", reports]
        : ["/bin/sleep", "600"];
      return { block: { flavor: "com.superlogical.terminal.shell", label: names[begin], options: { shell: "none", cwd: directory, command } } };
    }
    const mid = Math.floor((begin + end) / 2);
    return { split: { direction: end - begin > 3 ? "horizontal" : "vertical", ratio: 0.5,
      before: layout(begin, mid), after: layout(mid, end) } };
  }
  const created = api("session.create", { label: project, initial_windows: [{ window_label: `[${project}]`, layout: layout(0, count) }] });
  const sid = created.session_id;
  assert(sid && !sessions.has(sid));
  sessions.add(sid);
  record("session", { project, sid, count });
  const { window_id: wid, block_ids: ids } = created.initial_windows[0];
  assert.equal(ids.length, count);
  if (count === 6) {
    const { layer_id } = api("session.float_block", { session_id: sid, block_id: ids.at(-1), bounds: [0.5, 0.5, 0.48, 0.46] });
    api("session.set_layer_state", { session_id: sid, layer_id, state: "minimized" });
  }
  return { sid, bid: ids[0], wid, ids, project, directory };
}

// Research control, retaining complete views and the original lookup order.
const reference = `
local l=assert(rex.call("session.list"))
local live,views,programs={},{},{}
for _,s in ipairs(l.sessions) do live[s.session_id]=true end
local results={}
if #rex.args.queries>0 then results=assert(rex.call("target.resolve",{kinds={"session"},queries=rex.args.queries})).results end
for _,r in ipairs(rex.args.rows) do
  if live[r.sid] then
    local attached=assert(rex.call("session.attach",{session_id=r.sid}))
    local v=attached.view or attached
    if not v.session_id then v=assert(rex.call("session.view",{session_id=r.sid})) end
    assert(v.session_id==r.sid)
    views[r.sid]=v
    for _,w in ipairs(v.windows or {}) do
      for _,layer in ipairs(w.layers or {}) do
        for _,b in ipairs(layer.blocks or {}) do
          if b.block_id==r.bid then
            programs[r.bid]=assert(rex.call("block.method",{session_id=r.sid,block_id=r.bid,method="program_status"}))
          end
        end
      end
    end
  end
end
return {listing=l,views=views,programs=programs,results=results}
`;
const doArgs = ["do", "-e", reference, "--args", "-", "--json"];
const inputOf = (live, queries = []) => JSON.stringify({ rows: live.map(({ sid, bid }) => ({ sid, bid })), queries });
function snapshot(live) {
  const rows = listed();
  assert.deepEqual(new Set(rows.map(s => s.session_id)), sessions);
  assert.deepEqual(attachments(), []);
  return live.map(({ sid, ids }) => {
    const view = api("session.view", { session_id: sid });
    const layers = view.windows.flatMap(w => w.layers);
    const blocks = layers.flatMap(l => l.blocks.map(b => b.block_id));
    assert.deepEqual(blocks.toSorted(), ids.toSorted());
    const minimized = layers.filter(l => l.state === "minimized").length;
    assert.equal(minimized, ids.length >= 6 ? 1 : 0);
    return { sid, windows: view.windows.length, layers: layers.length, panes: blocks.length, minimized,
      active: view.active_window_id, focus: view.windows.map(w => w.focused_block_id), blocks };
  });
}
function calibrate(live, context = {}, queries = []) {
  const raw = execute(rex, rexArgs(doArgs, 1), { env: { ...env, ...context }, input: inputOf(live, queries), timeout: 3000 });
  const { views, programs, results } = JSON.parse(raw);
  if (queries.length) {
    assert.deepEqual(results.map(r => r.query), queries);
    assert(results.every(r => r.status === "not_found"));
  }
  assert.equal(Object.keys(views).length, live.length);
  for (const { sid, bid } of live) {
    assert.equal(views[sid].session_id, sid);
    assert(Object.hasOwn(programs, bid));
  }
  const records = programs[live[0].bid].records;
  const empty = programs[live[1].bid].records;
  const bytes = Buffer.byteLength(raw);
  record("reference", { bytes, inherited: Boolean(context.REX_BLOCK), records, empty });
  assert.deepEqual(records.map(r => r.state).sort(), ["blocked", "working"]);
  const seen = records.find(r => r.state === "blocked");
  for (const [key, value] of Object.entries(blocked)) assert.equal(seen[key], value, key);
  assert(empty && typeof empty === "object" && Object.keys(empty).length === 0);
  return bytes;
}
async function probe(live) {
  const initial = snapshot(live);
  record("initial", { initial });
  calibrate(live);
  assert.deepEqual(snapshot(live), initial);
  const inherited = { REX_SESSION: live[1].sid, REX_BLOCK: live[1].ids.at(-1) };
  calibrate(live, inherited);
  assert.deepEqual(snapshot(live), initial);
  const missing = join(root, "missing.sock");
  const failed = spawnSync(rex, rexArgs(doArgs, 1, `unix://${missing}`), { cwd: root, env, input: inputOf(live), timeout: 3000 });
  assert(!failed.error && failed.status !== null && failed.status !== 0 && !existsSync(missing));
  record("missing", { exit: failed.status });
}

async function run() {
  console.log(`Evidence ${log}`);
  try {
    await start();
    if (scenario === "probe") {
      const live = [createSession("alpha", root, 3, true), createSession("beta", root, 3, false)];
      await probe(live);
      const check = compareLookups(resolve(flags.entry ?? "dist/index.js"), live, installForwarder());
      check(true);
      await closeRoot(live[1]);
      check(false);
    } else await benchmark();
    await checkpoint();
  } catch (error) {
    record("failed", { error: error.stack });
    throw error;
  } finally {
    try { await dispose(); }
    catch (error) {
      server?.unref();
      record("retained", { root, endpoint, pid: server?.pid, owner: "benchmark operator", action: "Recheck endpoint, PID and consumers before retrying disposal", error: error.stack });
      console.error(`Retained ${root} for inspection. See ${log}`);
      throw error;
    }
  }
  if (interrupted) throw new Error(`Interrupted by ${interrupted}`);
  console.log(`${scenario} passed`);
}

function digest(directory, files = ["."]) {
  const hash = createHash("sha256");
  function add(relative) {
    const path = join(directory, relative);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const name of readdirSync(path).sort()) add(join(relative, name));
    } else {
      assert(stat.isFile(), `Unexpected input ${relative}`);
      hash.update(JSON.stringify([relative, stat.size])).update(readFileSync(path));
    }
  }
  files.forEach(add);
  return hash.digest("hex");
}

const inputs = ["src", "integrations/rex/summon-workspace.lua", "package.json", "pnpm-lock.yaml", "tsconfig.json", "tsup.config.ts"];
const dependencies = join(cwd, "node_modules");
const git = (...args) => execute("/usr/bin/git", args, { cwd }).trim();
function build(dir) {
  symlinkSync(dependencies, join(dir, "node_modules"), "dir");
  execute(join(dependencies, ".bin", "tsup"), [], { cwd: dir, timeout: 60_000 });
  return join(dir, "dist", "index.js");
}
function verifyEntry(entry) {
  const dir = dirname(entry);
  assert(lstatSync(dir).isDirectory(), "Expected a real build directory");
  assert(lstatSync(entry).mode & 0o111, `Not executable: ${entry}`);
  assert(readFileSync(entry, "utf8").startsWith("#!/usr/bin/env node"));
  // tsup preserves the empty Spotlight marker on macOS. A fresh build
  // lacks it. Keep all other entries in the comparison, including dotfiles.
  const files = readdirSync(dir).sort().filter(name => {
    if (name !== ".metadata_never_index") return true;
    const marker = lstatSync(join(dir, name));
    return !marker.isFile() || marker.size !== 0;
  });
  return digest(dir, files);
}
function prepareBuilds() {
  const candidate = resolve(flags.entry ?? "dist/index.js");
  const source = digest(cwd, inputs);
  const production = verifyEntry(candidate);
  const head = git("rev-parse", "HEAD");
  record("candidate", {
    head, source, production, candidate, node: process.version, executable: process.execPath,
    arch: arch(), system: release(), cpu: cpus()[0]?.model, cores: cpus().length,
    rexDigest: digest(dirname(rex), [rex.split("/").at(-1)]), runner: digest(cwd, ["scripts/bench-rex-status.mjs"]),
  });
  const result = { candidate, source, production };
  if (scenario === "smoke") {
    // Test build identity on an isolated copy. Never edit the caller's dist.
    const dir = join(root, "marker-check");
    const entry = join(dir, "index.js");
    const marker = join(dir, ".metadata_never_index");
    mkdirSync(dir);
    cpSync(candidate, entry);
    const clean = verifyEntry(entry);
    writeFileSync(marker, "");
    assert.equal(verifyEntry(entry), clean, "An empty Spotlight marker changed the build digest");
    writeFileSync(marker, "changed");
    assert.notEqual(verifyEntry(entry), clean, "A nonempty marker was ignored");
    writeFileSync(marker, "");
    writeFileSync(join(dir, ".unexpected"), "");
    assert.notEqual(verifyEntry(entry), clean, "An unrelated hidden file was ignored");
    const alias = join(root, "marker-alias");
    symlinkSync(dir, alias, "dir");
    assert.throws(() => verifyEntry(join(alias, "index.js")), /Expected a real build directory/);
    return result;
  }
  assert.equal(candidate, join(cwd, "dist/index.js"));
  assert.equal(git("rev-parse", `${BASE}^{commit}`), BASE);
  git("merge-base", "--is-ancestor", BASE, head);
  const base = join(root, "base");
  mkdirSync(base);
  const tarball = join(root, "base.tar");
  git("archive", "--format=tar", "-o", tarball, BASE, "--", ...inputs);
  execute("/usr/bin/tar", ["-xf", tarball, "-C", base]);
  const settings = inputs.slice(2);
  assert.equal(digest(cwd, settings), digest(base, settings), "Build settings or lockfile changed");
  const baseline = build(base);
  record("baseline", { base: BASE, source: digest(base, inputs), production: verifyEntry(baseline),
    lock: digest(base, ["pnpm-lock.yaml"]), dependencies: realpathSync(dependencies) });

  // Rebuild separately to catch a stale dist even for an uncommitted candidate.
  const copy = join(root, "check");
  for (const file of inputs) cpSync(join(cwd, file), join(copy, file), { recursive: true });
  assert.equal(digest(copy, inputs), source);
  assert.equal(verifyEntry(build(copy)), production, "Rebuild dist with pnpm build before benchmarking");
  return { ...result, baseline };
}

const configDir = home => join(home, ".config", "summon");
const json = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
function projectDir(project, active) {
  const directory = join(root, "projects", project);
  mkdirSync(directory, { recursive: true });
  if (active) {
    execute("/usr/bin/git", ["init", "-q", "--template=", "-b", "bench", directory]);
    execute("/usr/bin/git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "core.hooksPath=/dev/null", "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "Fixture"], { cwd: directory });
  }
  return directory;
}
function seed(home, live, full) {
  const dir = configDir(home);
  const status = join(dir, "status");
  mkdirSync(status, { recursive: true });
  const registry = [];
  const startedAt = new Date(Date.now() - 75.5 * 3600_000).toISOString();
  const endedAt = new Date(Date.now() - 48 * 3600_000).toISOString();
  const rows = [];
  const archive = (project, backend, session) => {
    const directory = session?.directory ?? projectDir(project, false);
    registry.push(`${project}=${directory}`);
    if (!backend) return;
    const ids = session?.ids ?? [`block:${randomUUID()}`];
    const panes = names.slice(0, ids.length);
    assert.equal(panes.length, ids.length);
    const launchId = randomUUID();
    const row = { version: 1, source: "summon", project, directory, pid: process.pid,
      startedAt, layout: "custom", panes, launchId, backend };
    if (backend === "rex") {
      row.rex = {
        server: endpoint, hostId: "local", sessionId: session?.sid ?? `session:${randomUUID()}`,
        windowId: session?.wid ?? `window:${randomUUID()}`, rootBlockId: ids[0],
        blocks: ids.map((blockId, index) => ({ name: panes[index], blockId, label: panes[index] })),
      };
    }
    if (session) {
      const prefix = join(status, `${project}.launches`, launchId);
      mkdirSync(dirname(prefix));
      json(`${prefix}.json`, { version: 1, launchId, project, directory, startedAt, layout: "custom", panes,
        paneOrder: panes, blockLabels: Object.fromEntries(panes.map(name => [name, name])), backend, server: endpoint });
      writeFileSync(`${prefix}.active`, launchId + "\n");
      writeFileSync(`${prefix}.pid`, process.pid + "\n");
      for (const { name, blockId } of row.rex.blocks) writeFileSync(`${prefix}.pane.${name}`, `${session.sid}\n${blockId}\n`);
    } else row.endedAt = endedAt;
    json(join(status, `${project}.json`), row);
    rows.push(row);
  };
  for (const session of live) archive(session.project, "rex", session);
  if (full) {
    for (let i = 0; i < 13; i++) archive(`ended-${i}`, "rex");
    for (let i = 0; i < 4; i++) archive(`ghost-${i}`, "ghostty");
    for (let i = 0; i < 2; i++) archive(`unused-${i}`);
  }
  writeFileSync(join(dir, "projects"), registry.join("\n") + "\n");
  return { live, rows, projects: registry.map(line => line.split("=")[0]) };
}

function historyReceipt(home, row, bid, index) {
  const launchId = randomUUID();
  const dir = join(configDir(home), "status", row.project + ".launches");
  mkdirSync(dir, { recursive: true });
  const startedAt = new Date(Date.parse(row.startedAt) - (100 - index) * 3600000).toISOString();
  json(join(dir, launchId + ".json"), { version: 1, launchId, project: row.project, directory: row.directory, layout: "minimal",
    panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, startedAt, backend: "rex", server: endpoint });
  writeFileSync(join(dir, launchId + ".pane.editor"), "\n" + bid + "\n");
  const notice = `earlier launch ${launchId} of ${row.project} has a closed root block without a recorded session; summon clean ${row.project} --orphans names it`;
  return { launchId, bid, project: row.project, notice };
}

async function closeRoot({ sid, bid }) {
  await checkpoint();
  assert(ownedSessions().includes(sid));
  execute(rex, rexArgs(["block", "close", "-s", sid, bid]));
}

// Generate actual closed server IDs. Never end a session outside this creation set.
async function closedBlocks() {
  const prior = [];
  for (let i = 0; i < 7; i++) {
    await checkpoint();
    prior.push(createSession("earlier-" + i, root, i === 6 ? 5 : 6, false));
  }
  const targets = prior.map(s => s.sid);
  const ids = prior.flatMap(s => s.ids);
  assert.equal(new Set(ids).size, 41);
  const owned = ownedSessions();
  assert(targets.every(id => owned.includes(id)));
  record("closing-history", { targets, ids, pid: server.pid, socketId });
  execute(rex, rexArgs(["kill", ...targets]));
  await waitFor(() => !listed().some(s => targets.includes(s.session_id)), "private historical sessions to close");
  for (const sid of targets) sessions.delete(sid);
  record("closed-history", { targets, ids });
  return ids;
}

// Keep one record so the production reader always exercises resolveBlockSession.
// Compare the result with one unscoped lookup after attaching across sessions.
function compareLookups(entry, [a, b], trace) {
  const home = join(root, "lookup-home");
  const [current] = seed(home, [a], false).rows;
  const old = historyReceipt(home, current, b.bid, 0);
  const before = digest(configDir(home));
  const queries = [b.bid, a.bid, b.ids[1]];
  const context = { ...env, HOME: home, REX_SESSION: a.sid, REX_BLOCK: a.ids[1] };
  const lua = `
for _,sid in ipairs(rex.args.sessions) do assert(rex.call("session.attach",{session_id=sid})) end
return assert(rex.call("target.resolve",{kinds={"session"},queries=rex.args.queries})).results`;
  return open => {
    writeFileSync(join(trace, "calls"), "");
    const [row] = JSON.parse(execute(entry, commands.child, { cwd: home, env: { ...context,
      SUMMON_MONITOR_REX_BINARY: join(trace, "rex"), TRACE: trace, REX_REAL: rex } }));
    const calls = readFileSync(join(trace, "calls"), "utf8").trim().split("\n");
    const results = JSON.parse(execute(rex, rexArgs(["do", "-e", lua, "--args", "-", "--json"], 1), {
      input: JSON.stringify({ sessions: [a.sid, b.sid], queries }), env: context,
    }));
    record("differential", { open, calls, results, notices: row.notices });
    assert(!calls.includes("do") && calls.filter(op => op === "inspect").length === 1);
    const live = `extra Rex session [${a.project}] ${b.sid} from earlier launch ${old.launchId}; rex kill ${b.sid} closes it`;
    assert.deepEqual(row.notices, [open ? live : old.notice]);
    assert.deepEqual(results.map(r => r.query), queries);
    for (const [index, expected] of [open ? b.sid : null, a.sid, b.sid].entries()) {
      const result = results[index];
      if (expected) {
        assert.equal(result.status, "resolved");
        assert.equal(result.target.kind, "session");
        assert.equal(result.target.session_id, expected);
      } else {
        assert.equal(result.status, "not_found");
        assert.equal(result.target, undefined);
        assert.equal(result.reason, `no open block has ID "${b.bid}"`);
      }
    }
    assert.equal(digest(configDir(home)), before);
    assert.deepEqual(attachments(), []);
  };
}

async function population() {
  const full = timed;
  const live = [];
  const counts = full ? [...Array(9).fill(6), ...Array(5).fill(4), 3] : [6, 3];
  for (const [i, count] of counts.entries()) {
    await checkpoint();
    const project = `live-${String(i).padStart(2, "0")}`;
    live.push(createSession(project, projectDir(project, true), count, i === 0));
  }
  const prior = scenario === "history" ? await closedBlocks() : [];
  if (full) {
    assert.equal(live.flatMap(s => s.ids).length, 77);
    let bytes = calibrate(live);
    // Keep actual terminal data if the local API returns smaller views. Add
    // real splits to the larger sessions only, before cloning the two homes.
    while (bytes < 100 * 1024) {
      const extra = ["build", "lint", "worker", "watch", "debug", "docs", "queue", "preview"][names.length - 6];
      assert(extra, "Calibration below 100 KiB after expanding the layout");
      names.push(extra);
      for (const s of live.slice(0, 9)) {
        await checkpoint();
        const result = call(["split", "-s", s.sid, "-b", s.ids[names.length % 5], "--split=right",
          "--focus=false", "--shell=none", "--label", extra, "-c", s.directory, "--json", "--", "/bin/sleep", "600"]);
        assert(result.block_ids[0] && !s.ids.includes(result.block_ids[0]));
        s.ids.push(result.block_ids[0]);
      }
      bytes = calibrate(live);
    }
    if (prior.length) bytes = calibrate(live, {}, prior);
    record("calibration", { counts, bytes, final: live.map(s => s.ids.length) });
  } else await probe(live);
  const candidate = join(root, "candidate-home");
  const fixture = seed(candidate, live, full);
  if (prior.length) {
    const projects = [...fixture.rows.slice(0, 14), ...fixture.rows.slice(15, 25)];
    assert.equal(projects.filter(r => r.endedAt).length, 10);
    fixture.history = prior.map((bid, i) => historyReceipt(candidate, projects[i % projects.length], bid, i));
    assert.equal(new Set(fixture.history.map(h => h.project)).size, 24);
  }
  const homes = { candidate };
  if (full) {
    homes.baseline = join(root, "baseline-home");
    cpSync(candidate, homes.baseline, { recursive: true });
  }
  return { ...fixture, homes };
}

// This executable forwards only during the untimed count pass. The measured
// processes see the actual binary, with no adapter or injected runtime code.
function installForwarder() {
  const dir = join(root, "trace");
  mkdirSync(dir);
  writeFileSync(join(dir, "rex"), `#!/bin/sh
set -eu
[ "$5" = "--autostart=false" ] && [ "$6" = "-S" ] && [ "$7" = "$REX_SERVER" ] || exit 124
shifted="$8"
case "$8" in
  do)
    printf 'do\\n' >> "$TRACE/calls"
    # The combined read's deadline: one second for each two calls it replaces, 1 to 8 s (v2.3.9).
    case "$4" in [1-8]s) printf '%s\\n' "$4" >> "$TRACE/deadlines" ;; *) exit 125 ;; esac
    [ "$9" = "-e" ] && [ "\${11}" = "--args" ] && [ "\${12}" = "-" ] && [ "\${13}" = "--json" ] || exit 125
    cat > "$TRACE/request"
    "$REX_REAL" "$@" < "$TRACE/request" > "$TRACE/reply"
    cat "$TRACE/reply"
    exit 0 ;;
  api) shifted="\${10}" ;;
  block) shifted="\${14:-$9}" ;;
esac
printf '%s\\n' "$shifted" >> "$TRACE/calls"
exec "$REX_REAL" "$@"
`, { mode: 0o700 });
  return dir;
}

const commands = { table: ["status", "--once"], child: ["--internal-monitor-read"] };
function validateTable(stdout, fixture) {
  const lines = stdout.trimEnd().split("\n");
  assert.equal(lines[0], `Workspace status (${fixture.live.length} active / ${fixture.projects.length} total):`);
  const rows = lines.filter(line => /^ .. /u.test(line) && line.trim() && !line.startsWith("      "));
  assert.equal(rows.length, fixture.projects.length);
  const notes = lines.filter(line => line.startsWith("      note: "));
  const expected = fixture.projects.flatMap(project => (fixture.history ?? [])
    .filter(h => h.project === project).map(h => "      note: " + h.notice));
  assert.deepEqual(notes, expected);
  for (const [i, project] of fixture.projects.entries()) {
    const prefix = i === 0 ? " ⚠● " : i < fixture.live.length ? "  ● " : "  ○ ";
    assert(rows[i].startsWith(prefix + project + " "), `Wrong project, order or glyph: ${rows[i]}`);
    if (i < fixture.live.length) assert.match(rows[i], /active\*\s+3d 3h\s+bench$/);
    else assert.match(rows[i], /stopped/);
  }
  return stdout;
}
function validateChild(stdout, fixture, start, end) {
  const rows = JSON.parse(stdout);
  assert.equal(rows.length, fixture.rows.length);
  assert.deepEqual(rows.map(r => r.project).sort(), fixture.rows.map(r => r.project).sort());
  for (const row of rows) {
    const expected = fixture.rows.find(r => r.project === row.project);
    assert.deepEqual(row.rex, expected.rex);
    assert.equal(row.backend, expected.backend);
    assert.equal(row.launchId, expected.launchId);
    assert.equal(row.startedAt, expected.startedAt);
    assert.equal(row.state, expected.endedAt ? "stopped" : "active");
    const notices = (fixture.history ?? []).filter(h => h.project === row.project).map(h => h.notice);
    assert.deepEqual(row.notices ?? [], notices);
    assert.deepEqual(row.programStatus, row.project === fixture.live[0].project ? blocked : undefined);
    if (expected.endedAt) {
      assert.equal(row.uptime, null);
      assert.equal(row.endedAt, expected.endedAt);
    } else {
      assert.deepEqual(row.liveBlocks, expected.panes);
      const launched = Date.parse(expected.startedAt);
      assert(Number.isInteger(row.uptime) && row.uptime >= start - launched && row.uptime <= end - launched,
        `${row.project} uptime outside process interval`);
      delete row.uptime;
    }
  }
  return rows;
}
function auditTrace(dir, fixture, reader, side) {
  const calls = readFileSync(join(dir, "calls"), "utf8").trim().split("\n");
  const counts = {};
  for (const op of calls) counts[op] = (counts[op] ?? 0) + 1;
  record("trace", { reader, side, count: calls.length, counts, projects: fixture.projects.length });
  if (side === "baseline" || fixture.live.length === 1) {
    assert.deepEqual(counts, fixture.history
      ? { ls: 25, "session.view": 29, inspect: 41, program_status: 15 }
      : { ls: 1, "session.view": fixture.live.length, program_status: fixture.live.length });
    return;
  }
  assert.deepEqual(calls, ["do"], "The bundled reader must use exactly one batch without fallback");
  const request = readFileSync(join(dir, "request"));
  const reply = readFileSync(join(dir, "reply"));
  record("candidate-envelope", { reader, inputBytes: request.length, outputBytes: reply.length });
  assert(request.length <= 65536 && reply.length <= 1048576);
  const { rows: requested, queries } = JSON.parse(request);
  const envelope = JSON.parse(reply);
  assert.equal(envelope.version, 1);
  if (fixture.history) {
    assert.deepEqual(queries.toSorted(), fixture.history.map(h => h.bid).sort());
    const controls = requested.filter(r => sessions.has(r.sid)).slice(0, 2);
    assert.equal(controls.length, 2);
    assert.deepEqual(envelope.results.map(r => r.query), [...queries, ...controls.map(r => r.bid)]);
    for (const result of envelope.results.slice(0, 41)) {
      assert.equal(result.status, "not_found");
      assert.equal(result.target, undefined);
      assert.equal(result.reason, `no open block has ID "${result.query}"`);
    }
    for (const [i, control] of controls.entries()) {
      const answer = envelope.results[41 + i];
      assert.equal(answer.status, "resolved");
      assert.equal(answer.target.kind, "session");
      assert.equal(answer.target.session_id, control.sid);
    }
    record("history-verified", { reader, closed: queries.length, controls: controls.length });
  } else {
    assert.equal(queries, undefined);
    assert.deepEqual(Object.keys(envelope.results), []);
  }
  const targets = fixture.rows.filter(r => r.rex).map(r => [r.rex.sessionId, r.rex.rootBlockId]).sort();
  for (const rows of [requested, envelope.rows]) {
    assert.deepEqual(rows.map(r => [r.sid, r.bid]).sort(), targets);
  }
  for (const row of envelope.rows) {
    if (sessions.has(row.sid)) {
      assert.equal(row.view.session_id, row.sid);
      assert(!row.programFailed);
      if (row.bid === fixture.live[0].bid) assert.equal(row.program.records.length, 2);
      else assert.equal(row.emptyProgram, true);
    } else assert.equal(row.absent, true);
  }
}

async function sample(builds, fixture, side, reader, stage, trace) {
  await checkpoint();
  const home = fixture.homes[side];
  const childEnv = { ...env, HOME: home };
  if (trace) {
    writeFileSync(join(trace, "calls"), "");
    Object.assign(childEnv, { PATH: `${trace}:${env.PATH}`, TRACE: trace, REX_REAL: rex });
  }
  if (reader === "child") {
    childEnv.SUMMON_MONITOR_REX_BINARY = trace ? join(trace, "rex") : rex;
    if (scenario === "smoke") {
      childEnv.REX_BLOCK = fixture.live.at(-1).ids.at(-1);
      childEnv.REX_SESSION = fixture.live.at(-1).sid;
    }
  }
  const opts = { cwd: home, env: childEnv, timeout: 60_000, maxBuffer: 1024 * 1024 };
  const start = Date.now();
  const t = performance.now();
  const result = spawnSync(builds[side], commands[reader], opts);
  const ms = performance.now() - t;
  const end = Date.now();
  const meta = { stage, side, reader, ms, start, end, exit: result.status, signal: result.signal,
    stdout: result.stdout?.length, stderr: result.stderr?.length,
    hash: result.stdout && createHash("sha256").update(result.stdout).digest("hex") };
  record("sample", meta);
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stderr.toString(), "");
  if (trace) auditTrace(trace, fixture, reader, side);
  const stdout = result.stdout.toString();
  assert(Buffer.from(stdout).equals(result.stdout), "Non-UTF-8 stdout");
  const output = reader === "table" ? validateTable(stdout, fixture) : validateChild(stdout, fixture, start, end);
  return { ms, output };
}

function checkFixture(fixture, stage) {
  const files = Object.fromEntries(Object.entries(fixture.homes).map(([key, home]) => [key, digest(configDir(home))]));
  const state = { files, sessions: snapshot(fixture.live) };
  record("fixture", { stage, ...state });
  assert.equal(new Set(Object.values(files)).size, 1);
  return state;
}
async function pair(builds, fixture, reader, stage, reverse, trace) {
  const order = builds.baseline ? ["baseline", "candidate"] : ["candidate"];
  if (reverse) order.reverse();
  const results = {};
  for (const side of order) results[side] = await sample(builds, fixture, side, reader, stage, trace);
  if (results.baseline) {
    assert.deepEqual(results.candidate.output, results.baseline.output, `${reader} output differs at ${stage}`);
    record("matched", { reader, stage, order, differences: 0, excluded: reader === "child" ? "verified live uptime" : null });
  }
  return results;
}
async function measure(builds, fixture, reader, pairs, minimum) {
  const before = checkFixture(fixture, "before timing");
  const times = { baseline: [], candidate: [] };
  for (let i = 0; i < pairs; i++) {
    const result = await pair(builds, fixture, reader, i + 1, i % 2 !== 0);
    for (const side of Object.keys(times)) times[side].push(result[side].ms);
  }
  assert.deepEqual(checkFixture(fixture, "after timing"), before, "Moving fixture invalidates the entire series");
  const median = list => list.toSorted((a, b) => a - b)[Math.floor(list.length / 2)];
  const baseline = median(times.baseline);
  const candidate = median(times.candidate);
  const speedup = baseline / candidate;
  record("timing", { reader, pairs, times, baseline, candidate, speedup, minimum });
  console.log(`${reader}: ${baseline.toFixed(1)} ms / ${candidate.toFixed(1)} ms = ${speedup.toFixed(2)}x`);
  assert(speedup >= minimum, `Expected at least ${minimum}x speedup`);
}

// Exercise the real child across distinct generations of the same fixture.
// Only the second private session loses a block. All reads must leave files alone.
async function transitions(builds, fixture, trace) {
  const home = fixture.homes.candidate;
  const status = join(configDir(home), "status");
  const [a, b] = fixture.rows;
  function read(stage, reader = "child", binary = join(trace, "rex")) {
    const before = digest(configDir(home));
    writeFileSync(join(trace, "calls"), "");
    writeFileSync(join(trace, "deadlines"), "");
    const stdout = execute(builds.candidate, commands[reader], {
      cwd: home, env: { ...env, HOME: home, PATH: `${trace}:${env.PATH}`, TRACE: trace,
        REX_REAL: rex, SUMMON_MONITOR_REX_BINARY: binary },
    });
    const calls = readFileSync(join(trace, "calls"), "utf8").trim().split("\n").filter(Boolean);
    assert.deepEqual(calls, existsSync(binary) ? ["do"] : []);
    assert.equal(digest(configDir(home)), before);
    const deadlines = readFileSync(join(trace, "deadlines"), "utf8").trim().split("\n").filter(Boolean);
    record("transition", { stage, reader, calls, deadlines, files: before });
    if (reader === "table") return stdout;
    return Object.fromEntries(JSON.parse(stdout).map(row => [row.project, row]));
  }
  const missing = read("missing binary", "child", join(root, "no-rex"));
  for (const project of fixture.projects) {
    assert.equal(missing[project].state, "unknown");
    assert.equal(missing[project].cause, "rex");
    assert.equal(missing[project].reason, "rex binary not found");
  }
  assert.deepEqual(read("binary recovered")[a.project].programStatus, blocked);
  const prefix = join(status, `${a.project}.launches`, a.launchId);
  unlinkSync(`${prefix}.pid`);
  unlinkSync(`${prefix}.active`);
  assert.equal(read("receipt retained")[a.project].state, "restored");
  const setup = `${prefix}.setup.editor`;
  renameSync(`${prefix}.pane.editor`, setup);
  assert.equal(read("fresh setup")[a.project].state, "active");
  const old = new Date(Date.now() - 60_000);
  utimesSync(setup, old, old);
  const stale = read("stale setup")[a.project];
  assert.equal(stale.state, "restored");
  assert.equal(stale.programStatus, undefined);
  assert.equal(stale.uptime, null);
  assert(read("restored glyph", "table").includes(`  ◐ ${a.project} `));

  const check = compareLookups(builds.candidate, fixture.live, trace);
  check(true);
  await closeRoot(fixture.live[1]);
  check(false);
  const partial = read("root closed")[b.project];
  assert.equal(partial.state, "partial");
  assert.equal(partial.reason, "root pane closed");
  assert.deepEqual(partial.liveBlocks, b.panes.slice(1));
  assert.equal(partial.programStatus, undefined);
  const stopped = { ...b, project: "ended", launchId: randomUUID(), endedAt: new Date().toISOString(),
    rex: { ...b.rex, sessionId: `session:${randomUUID()}`, windowId: `window:${randomUUID()}`,
      blocks: [{ name: "editor", blockId: `block:${randomUUID()}`, label: "editor" }] }, panes: ["editor"] };
  stopped.rex.rootBlockId = stopped.rex.blocks[0].blockId;
  json(join(status, "ended.json"), stopped);
  const ended = read("already ended").ended;
  assert.equal(ended.state, "stopped");
  assert.equal(ended.reason, "Rex session no longer exists");
  assert.equal(ended.uptime, null);
  assert.deepEqual(attachments(), []);
}

async function benchmark() {
  const builds = prepareBuilds();
  const fixture = await population();
  const trace = installForwarder();
  const initial = checkFixture(fixture, "before warmup");
  for (const reader of Object.keys(commands)) {
    await pair(builds, fixture, reader, "warmup", false);
    await pair(builds, fixture, reader, "count", false, trace);
  }
  assert.deepEqual(checkFixture(fixture, "after counts"), initial);
  if (timed) {
    assert.equal(fixture.projects.length, 34);
    assert.equal(fixture.rows.length, 32);
    if (scenario === "history") {
      await measure(builds, fixture, "table", 7, 10);
      await measure(builds, fixture, "child", 5, 10);
    } else await measure(builds, fixture, "table", 3, 4);
  }
  const homes = { candidate: join(root, "single-candidate") };
  const single = seed(homes.candidate, fixture.live.slice(0, 1), false);
  if (builds.baseline) {
    homes.baseline = join(root, "single-baseline");
    cpSync(homes.candidate, homes.baseline, { recursive: true });
  }
  const only = { ...single, homes };
  const before = checkFixture(only, "single before");
  for (const reader of Object.keys(commands)) await pair(builds, only, reader, "single", false, trace);
  assert.deepEqual(checkFixture(only, "single after"), before);
  assert.deepEqual(checkFixture(fixture, "final"), initial);
  if (scenario === "smoke") await transitions(builds, fixture, trace);
  assert.equal(verifyEntry(builds.candidate), builds.production);
  assert.equal(digest(cwd, inputs), builds.source);
}

await run();
