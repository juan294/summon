import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cliBuild } from "../fixtures/cli-builds.js";
import { monitorEnter } from "../fixtures/monitor-enter.js";

/**
 * D6 relaunch end to end (plan 2026-12-10-v232-pending, phase 3): a workspace that a Rex server restart restored is
 * restarted in place by `summon <project>`. Opt-in like the other Rex suites (SUMMON_REX_E2E=1 runs, skipping without
 * a rex CLI; SUMMON_REX_E2E_REQUIRED=1 fails instead). It never uses the owner's server: it runs its own
 * `rex server run --restore=true` on a socket, state directory, config and HOME under one fresh temp root, stops and
 * restarts that server, and at the end stops it and removes the root. No Rex app is attached to that server, so the
 * launch and the relaunch print the "could not show it" note and exit 0. An interrupted run leaves its private server
 * (the pid is in `<root>/server.pid`) and the root. Recheck ownership and clients before stopping the private server.
 */

const mode = process.env.SUMMON_REX_E2E_REQUIRED ? "required" : process.env.SUMMON_REX_E2E ? "advisory" : "off";
const { discoverRex } = await import("../backends/rex/cli.js");
const { until } = await import("./rex-harness.js");
const rex = mode === "off" ? null : discoverRex().path;
const prereq = mode === "off" ? "SUMMON_REX_E2E not set" : rex ? null : "rex CLI not found";
if (prereq && mode !== "off") console.log(`rex-restore e2e skipped: ${prereq}`);

const initialBinary = process.env.SUMMON_REX_E2E_SERVER_BIN ?? rex;
const restoreBinary = process.env.SUMMON_REX_E2E_RESTORE_BIN ?? initialBinary;
const appWait = process.env.SUMMON_REX_E2E_APP_WAIT !== "0";
const PROJECT = "e2e-restore";
let root = "";
let server: ChildProcess | undefined;
let instance: string | undefined;
let socket: number;
let home: number;
let stateDir: number;
const owned = new Set<string>();
const endpoint = () => `unix://${join(root, "server.sock")}`;
const statusDir = () => join(root, ".config", "summon", "status");
const launches = () => join(statusDir(), `${PROJECT}.launches`);

function env(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^(REX_|SUMMON_|ZDOTDIR$)/.test(key)) result[key] = value;
  return { ...result, HOME: root, ZDOTDIR: root, HISTFILE: join(root, "history"), ENV: join(root, ".kshrc"), SHELL: "/bin/zsh", TERM_PROGRAM: "rex", REX_SERVER: endpoint(), NO_COLOR: "1", PATH: `${dirname(rex!)}:${process.env["PATH"] ?? ""}` };
}

function rexCall(args: string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(rex!, ["--autostart=false", "--color", "never", "-S", endpoint(), ...args], { cwd: root, env: env(), encoding: "utf8", input, timeout: 20_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

// Keep both real app discovery and the no-client timeout, without opening anything on the desktop.
function isolateApp() {
  mkdirSync(join(root, "Applications", "Rex.app"), { recursive: true });
  writeFileSync(join(root, "headless.cjs"), `
    const cp = require('node:child_process');
    const original = cp.execFileSync;
    cp.execFileSync = function (file, args) {
      if (args?.includes('server.diagnostics')) {
        const fs = require('node:fs');
        fs.appendFileSync(__dirname + '/diagnostics.log', args[args.indexOf('-S') + 1] + '\\n');
        const result = Reflect.apply(original, this, arguments);
        fs.writeFileSync(__dirname + '/sample.json', result);
        return result;
      }
      if (args?.includes('block') && args.at(-2) === 'write') {
        require('node:fs').appendFileSync(__dirname + '/writes.log', args[args.indexOf('-s') + 1] + ' ' + args[args.indexOf('-b') + 1] + '\\n');
      }
      if (file === '/usr/bin/open' && args?.[0] === '-a' && /Rex( Beta)?\\.app$/.test(args[1])) {
        require('node:fs').appendFileSync(__dirname + '/open.log', 'attempt\\n');
        if (${appWait}) return '';
        throw new Error('No GUI in private Rex tests');
      }
      return Reflect.apply(original, this, arguments);
    };
    require('node:module').syncBuiltinESMExports();
  `);
}
const cli = () => ["--require", join(root, "headless.cjs"), cliBuild("production")];
const summon = (...args: string[]) => summonWith({}, ...args);
function summonWith(extra: NodeJS.ProcessEnv, ...args: string[]) {
  const run = spawnSync(process.execPath, [...cli(), ...args], { cwd: join(root, "project"), env: { ...env(), ...extra }, encoding: "utf8", input: "", timeout: 90_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** Poll a condition through the harness's `until` (which waits on `undefined`). */
const waitFor = (ready: () => boolean, ms: number, what: string): Promise<true> => until(() => (ready() ? true : undefined), ms, what);
function reply<T>(...args: string[]): T {
  const result = rexCall(args);
  expect(result.status, result.stderr).toBe(0);
  return JSON.parse(result.stdout) as T;
}

type Version = { rex_version: string; api_revision: number; commit: string };
const who = () => reply<Version & { pid: number; host_id: string; instance_id: string }>("whoami", "--json");
function sessionIds() {
  const { sessions } = reply<{ sessions: Array<{ session_id: string }> | null }>("ls", "--json");
  if (sessions === null) return [];
  expect(Array.isArray(sessions)).toBe(true);
  return sessions.map(s => s.session_id);
}

async function startServer(binary = restoreBinary): Promise<void> {
  const socketPath = join(root, "server.sock");
  expect(existsSync(socketPath)).toBe(false);
  const selected = reply<Version>("version", "--json");
  const expected = binary === rex ? selected : JSON.parse(execFileSync(binary!, ["--autostart=false", "-S", endpoint(), "version", "--json"], { env: env(), encoding: "utf8" })) as Version;
  const previous = instance;
  server = spawn(binary!, ["server", "run", "--listen", endpoint(), "--state-dir", join(root, "state"), "--config", join(root, "cfg", "init.lua"), "--restore=true"], {
    cwd: root, env: env(), stdio: "ignore", detached: true,
  });
  writeFileSync(join(root, "server.pid"), `${server.pid}\n`);
  console.log(`rex-restore: private server pid=${server.pid} root=${root} cli=${selected.commit} server=${expected.commit} wait=${appWait}`);
  const current = await until(() => {
    if (!existsSync(socketPath)) return undefined;
    const answer = rexCall(["whoami", "--json"]);
    return answer.status === 0 ? JSON.parse(answer.stdout) as ReturnType<typeof who> : undefined;
  }, 20_000, "the private server");
  expect(current.pid).toBe(server.pid);
  socket = lstatSync(socketPath).ino;
  instance = current.instance_id;
  expect(instance).toBeTruthy();
  expect(instance).not.toBe(previous);
  expect(current.rex_version).toBe(expected.rex_version);
  expect(current.api_revision).toBe(expected.api_revision);
  console.log(`rex-restore: instance=${instance} API=${current.api_revision} socket=${socket}`);
}

function checkHome() {
  expect(lstatSync(root).ino).toBe(home);
  expect(realpathSync(root)).toBe(root);
  expect(lstatSync(join(root, "state")).ino).toBe(stateDir);
}

// A pane can exec sleep with no reference to HOME in its command line.
const processTable = () => execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n")
  .map(line => line.trim().split(/\s+/).map(Number) as [number, number]);

function descendants(pid: number): number[] {
  const table = processTable();
  const children = new Set([pid]);
  let size;
  do {
    size = children.size;
    for (const [child, parent] of table) if (children.has(parent)) children.add(child);
  } while (children.size !== size);
  children.delete(pid);
  return [...children];
}

function onlyInspector() {
  // client.list includes our short-lived CLI. Another invocation may still be leaving the server.
  const { clients } = reply<{ clients: Array<{ session_ids?: string[] | null; info: { kind: string } }> }>("client", "ls", "--json");
  expect(Array.isArray(clients)).toBe(true);
  const [inspector] = clients;
  return clients.length === 1 && inspector?.info.kind === "cli" &&
    (inspector.session_ids == null || (Array.isArray(inspector.session_ids) && inspector.session_ids.length === 0));
}

async function stopServer(): Promise<void> {
  const child = server;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  checkHome();
  expect(readFileSync(join(root, "server.pid"), "utf8").trim()).toBe(String(child.pid));
  expect(lstatSync(join(root, "server.sock")).ino).toBe(socket);
  const cmd = execFileSync("/bin/ps", ["-ww", "-p", String(child.pid), "-o", "command="], { encoding: "utf8" });
  for (const arg of [endpoint(), join(root, "state"), join(root, "cfg", "init.lua")]) expect(cmd).toContain(arg);
  expect(who()).toMatchObject({ pid: child.pid, instance_id: instance });
  const sessions = sessionIds();
  expect(sessions.filter(s => !owned.has(s))).toEqual([]);
  const pids = descendants(child.pid!);
  await waitFor(onlyInspector, 3000, `only the inspecting CLI on ${endpoint()}`);
  console.log(`rex-restore: stopping instance=${instance} sessions=${sessions.join(",")} otherClients=0 children=${pids.join(",")}`);
  const stopped = rexCall(["server", "stop"]);
  expect(stopped.status, stopped.stderr).toBe(0);
  await waitFor(() => child.exitCode !== null || child.signalCode !== null, 20_000, "the private server to stop");
  expect(child.exitCode).toBe(0);
  expect(existsSync(join(root, "server.sock"))).toBe(false);
  await waitFor(() => processTable().every(([pid]) => !pids.includes(pid)), 15_000, "the private server's children to exit");
}

function record(project = PROJECT) {
  const saved = JSON.parse(readFileSync(join(statusDir(), `${project}.json`), "utf8")) as { launchId: string; rex: { sessionId: string; windowId: string; rootBlockId: string; originInstanceId?: string | null; blocks: Array<{ name: string; blockId: string }> } };
  owned.add(saved.rex.sessionId);
  return saved;
}
const capture = (sessionId: string, blockId: string) => rexCall(["capture", "-s", sessionId, "-b", blockId, "--trim"]);

function paneContains(sessionId: string, blockId: string, text: string): boolean {
  const result = capture(sessionId, blockId);
  return result.status === 0 && result.stdout.includes(text);
}

function expectPaneToOmit(sessionId: string, blockId: string, text: string): void {
  const result = capture(sessionId, blockId);
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).not.toContain(text);
}
const foreground = (sessionId: string, blockId: string): string | undefined => {
  const answer = rexCall(["block", "call", "-s", sessionId, "-b", blockId, "process"]);
  if (answer.status !== 0) return undefined;
  return (JSON.parse(answer.stdout) as { foreground?: { name?: string } }).foreground?.name;
};
const rowOf = (text: string) => text.split("\n").find((line) => line.includes(PROJECT)) ?? "";

const writeTo = (sessionId: string, blockId: string, data: string) => {
  const write = rexCall(["block", "call", "-s", sessionId, "-b", blockId, "write", JSON.stringify({ data })]);
  expect(write.status, write.stderr).toBe(0);
};

beforeEach(async (ctx) => {
  if (mode === "off") return ctx.skip("SUMMON_REX_E2E not set");
  if (prereq && mode !== "required") return ctx.skip(prereq);
  if (prereq) throw new Error(`BLOCKED (SUMMON_REX_E2E_REQUIRED): ${prereq}`);

  root = realpathSync(mkdtempSync(join(tmpdir(), "summon-rex-restore-")));
  home = lstatSync(root).ino;
  console.log(`rex-restore: reserved ${root} inode=${home} for this test only, stop and remove after verification`);
  isolateApp();
  for (const dir of ["cfg", "state", "project", join(".config", "summon", "layouts")]) mkdirSync(join(root, dir), { recursive: true });
  stateDir = lstatSync(join(root, "state")).ino;
  writeFileSync(join(root, "cfg", "init.lua"), "");
  // Rex restores a pane with the owner's home, so ZDOTDIR brings its shell to these files and keeps the lines typed
  // here out of the owner's history. Restored shells start slowly, with a helper in the foreground, as real ones do.
  for (const file of [".zprofile", ".zshenv"]) writeFileSync(join(root, file), "");
  // With `hold-<block>` that pane is ready at first and busy again from the moment another pane gets a line.
  writeFileSync(join(root, ".zshrc"), [
    `[ -e '${join(root, "slow")}' ] && /bin/sleep 3`,
    `if [ -e "${root}/hold-$REX_BLOCK" ]; then`,
    `  TMOUT=1; TRAPALRM() { while [ -e '${join(root, "held")}' ]; do /bin/sleep 0.2; done }`,
    `else preexec() { [ -n "$(echo '${root}'/hold-*(N))" ] && { : > '${join(root, "held")}'; /bin/sleep 1.5; } }`,
    "fi", "",
  ].join("\n"));
  await startServer(initialBinary);
  expect(sessionIds()).toEqual([]);
  expect(summon("set", "env.HOME", root).status).toBe(0);
}, 60_000);

afterEach(async () => {
  if (!root) return;
  await stopServer();
  if (existsSync(join(root, "server.sock"))) throw new Error(`rex-restore e2e: the private server socket remains; kept ${root}`);
  await waitFor(() => {
    const files = spawnSync("/usr/sbin/lsof", ["-nP", "-t", "+D", root], { encoding: "utf8", timeout: 5000 });
    return files.status === 1 && !files.stdout && !files.stderr;
  }, 15_000, "the private home to be unused");
  checkHome();
  rmSync(root, { recursive: true });
  console.log(`rex-restore: removed private fixture ${root}`);
  root = "";
  server = undefined;
  instance = undefined;
  owned.clear();
}, 50_000);

it("verbose server diagnostics come from this idle server without changing the report totals", () => {
  const identity = who();
  const layout = { block: { flavor: "com.superlogical.terminal.shell", options: { shell: "none", command: ["/bin/sleep", "600"], cwd: root } } };
  const created = rexCall(["api", "call", "session.create", "-"], JSON.stringify({ label: "doctor", initial_windows: [{ layout }] }));
  expect(created.status, created.stderr).toBe(0);
  const { session_id: session } = JSON.parse(created.stdout) as { session_id: string };
  owned.add(session);
  expect(sessionIds()).toEqual([session]);
  const trace = join(root, "diagnostics.log");
  const plain = summon("doctor");
  expect([0, 2]).toContain(plain.status);
  expect(plain.stdout).toContain(`PASS  Rex server reachable at ${endpoint()}`);
  expect(plain.stdout).toContain("no Rex app connected");
  expect(existsSync(trace)).toBe(false);
  const verbose = summon("doctor", "--verbose");
  expect(verbose.status, verbose.stderr).toBe(plain.status);
  expect(verbose.stderr).toBe(plain.stderr);
  const summary = (s: string) => s.split("\n").filter(line => line.includes("checks passed"));
  expect(summary(plain.stdout)).toHaveLength(1);
  expect(summary(verbose.stdout)).toEqual(summary(plain.stdout));
  const failures = (s: string) => s.split("\n").filter(line => line.includes("FAIL  "));
  expect(failures(verbose.stdout)).toEqual(failures(plain.stdout));
  for (const failure of failures(plain.stdout)) console.log(`rex-doctor: unchanged ${failure.trim()}`);
  expect(verbose.stdout).toContain("no Rex app connected");
  expect(who().instance_id).toBe(identity.instance_id);
  expect(sessionIds()).toEqual([session]);
  const lines = verbose.stdout.split("\n").filter(line => line.includes("INFO  Rex server"));
  if (identity.api_revision < 75) {
    expect(lines).toEqual(["  INFO  Rex server diagnostics require API revision 75 or later"]);
    expect(existsSync(trace)).toBe(false);
  } else {
    expect(existsSync(trace), verbose.stdout).toBe(true);
    expect(readFileSync(trace, "utf8")).toBe(endpoint() + "\n");
    // Physical memory and thread counts can change between calls. Use the actual doctor's sample for formatting.
    const sample = JSON.parse(readFileSync(join(root, "sample.json"), "utf8"));
    const direct = rexCall(["api", "call", "server.diagnostics", "-"], "{}");
    expect(direct.status, direct.stderr).toBe(0);
    for (const reply of [sample, JSON.parse(direct.stdout)]) expect(reply).toMatchObject({
      instance_id: identity.instance_id, counts: { sessions: 1 }, process: { memory_kind: "phys_footprint" },
    });
    const { memory_bytes, threads, open_files } = sample.process;
    expect(lines).toEqual([`  INFO  Rex server uses ${(memory_bytes / 1048576).toFixed(2)} MiB physical footprint, ${threads} threads, ${open_files} open files, 1 session`]);
  }
  console.log(`rex-doctor: API ${identity.api_revision} ${summary(plain.stdout)[0]} exit=${plain.status} ${lines[0]}`);
}, 60_000);

it("fresh login shell refuses a bad path, then runs the command once on retry", async () => {
  const shell = join(root, "bad shell");
  const marker = join(root, "started");
  const ran = join(root, "start");
  writeFileSync(shell, "#!/bin/zsh\n", { mode: 0o600 });
  writeFileSync(ran, `#!/bin/sh\necho "$REX_BLOCK" >> '${marker}'\nexec sleep 600\n`, { mode: 0o700 });
  writeFileSync(join(root, ".config", "summon", "layouts", "shell-test"), `tree=editor | side\npane.editor=${ran}\npane.side=sleep 601\n`);
  expect(summon("add", "pathcheck", join(root, "project")).status).toBe(0);
  const args = ["pathcheck", "--layout", "shell-test"];
  const assignment = join(root, "test=shell");
  symlinkSync("/bin/zsh", assignment);
  for (const path of [shell, assignment]) {
    const bad = summonWith({ SHELL: path }, ...args);
    expect(bad.status, bad.stderr).toBe(1);
    expect(bad.stderr).toContain(path);
    expect(sessionIds()).toEqual([]);
  }
  for (const path of [marker, join(statusDir(), "pathcheck.json"), join(root, "open.log")]) expect(existsSync(path)).toBe(false);

  const retry = summonWith({ SHELL: "/bin/zsh" }, ...args);
  expect(retry.status, retry.stderr).toBe(0);
  const { sessionId, rootBlockId, blocks } = record("pathcheck").rex;
  expect(sessionIds()).toEqual([sessionId]);
  expect(blocks.map(b => b.name)).toEqual(["editor", "side"]);
  expect(blocks[0]!.blockId).toBe(rootBlockId);
  expect(blocks[1]!.blockId).not.toBe(rootBlockId);
  for (const { blockId } of blocks) await waitFor(() => foreground(sessionId, blockId) === "sleep", 20_000, `${blockId} to start`);
  expect(readFileSync(marker, "utf8")).toBe(`${rootBlockId}\n`);
  expect(readFileSync(join(root, "open.log"), "utf8")).toBe("attempt\n");
}, 120_000);

describe("before the first receipt", () => {
  const project = "early-probe";
  const files = () => join(statusDir(), `${project}.launches`);
  const gate = () => join(root, "waiting");
  const commands = ["editor", "side"];
  const started = (pane: string) => join(root, `ran-${pane}`);
  const saved = () => record(project);
  type Launch = ReturnType<typeof saved>;

  function expectNoStart(before: Launch) {
    expect(sessionIds()).toEqual([before.rex.sessionId]);
    expect(saved()).toEqual(before);
    expect(readdirSync(files())).toEqual([before.launchId + ".json"]);
    expect(existsSync(join(root, "writes.log"))).toBe(false);
    for (const pane of commands) expect(existsSync(started(pane))).toBe(false);
  }

  function expectStatus(state: "active" | "restored") {
    const result = summon("status", "--once");
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain(`${state === "active" ? 1 : 0} active / 1 total`);
    expect(result.stdout.split("\n").find(line => line.includes(project))).toContain(state);
  }

  async function blockedLaunch() {
    writeFileSync(gate(), "");
    writeFileSync(join(root, ".zshrc"), `
if [[ -f "${gate()}" ]]; then
  touch "${root}/held-$REX_BLOCK"
  until [[ ! -f "${gate()}" ]]; do
    (( SECONDS < 90 )) || exit 1
    /bin/sleep 0.1
  done
fi
`);
    const runner = join(root, "run-once");
    writeFileSync(runner, `#!/bin/sh\necho "$SUMMON_LAUNCH_ID $REX_BLOCK" >> "${root}/ran-$1"\nexec /bin/sleep "$2"\n`, { mode: 0o700 });
    writeFileSync(join(root, ".config", "summon", "layouts", "pair-slow"), `tree=editor | side\npane.editor=${runner} editor 601\npane.side=${runner} side 602\n`);
    for (const args of [["add", project, join(root, "project")], ["set", "layout", "pair-slow"], ["set", "env.ZDOTDIR", root]]) {
      const step = summon(...args);
      expect(step.status, step.stderr).toBe(0);
    }
    const original = who();
    const first = summon(project);
    expect(first.status, first.stderr).toBe(0);
    const before = saved();
    expect(before.rex.blocks.map(b => b.name)).toEqual(commands);
    for (const pane of before.rex.blocks) await waitFor(() => existsSync(join(root, `held-${pane.blockId}`)), 15_000, "both shells to enter the barrier");
    expectNoStart(before);
    return { before, original };
  }

  async function expectRanOnce(launch: Launch) {
    const { sessionId, blocks } = launch.rex;
    for (const [index, { name, blockId }] of blocks.entries()) {
      await waitFor(() => existsSync(started(name)) && foreground(sessionId, blockId) === "sleep", 15_000, `${name} command`);
      const { foreground: program } = reply<{ foreground: { pid: number } }>("block", "call", "-s", sessionId, "-b", blockId, "process");
      const args = execFileSync("/bin/ps", ["-ww", "-p", String(program.pid), "-o", "command="], { encoding: "utf8" });
      expect(args).toContain(`sleep ${601 + index}`);
      expect(readFileSync(started(name), "utf8")).toBe(`${launch.launchId} ${blockId}\n`);
      expect(readFileSync(join(files(), `${launch.launchId}.pane.${name}`), "utf8")).toBe(`${sessionId}\n${blockId}\n`);
    }
    expect(sessionIds()).toEqual([sessionId]);
    expectStatus("active");
  }

  it("keeps a slow launch on the same instance past ten seconds without injecting input", async () => {
    const { before, original } = await blockedLaunch();
    await new Promise(resolve => setTimeout(resolve, 10_100));
    expect(who().instance_id).toBe(original.instance_id);
    expectStatus("active");
    for (const flags of [["--dry-run"], []]) {
      const repeat = summon(project, ...flags);
      expect(repeat.status, repeat.stderr).toBe(0);
      expect(repeat.stdout + repeat.stderr).not.toContain("restarted in");
      expectNoStart(before);
    }
    rmSync(gate());
    await expectRanOnce(before);
    expect(before.rex.originInstanceId).toBe(original.instance_id);
  }, 120_000);

  it.each(["bare", "explicit layout", "named open", "picker", "monitor Enter"])("recovers a verified early restart once via %s", async (route) => {
    const { before, original } = await blockedLaunch();
    const { sessionId, windowId, rootBlockId, blocks } = before.rex;
    await stopServer();
    rmSync(gate());
    await startServer();
    const now = who();
    expect(now.host_id).toBe(original.host_id);
    expect(now.instance_id).not.toBe(original.instance_id);
    for (const { blockId } of blocks) await waitFor(() => foreground(sessionId, blockId) === "zsh", 15_000, "the restored idle shell");
    expectNoStart(before);
    expectStatus("restored");
    expect(before.rex.originInstanceId).toBe(original.instance_id);
    const preview = summon(project, "--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain("restarts");
    expectNoStart(before);

    const retry = route === "monitor Enter" ? monitorEnter(project, cli(), join(root, "project"), env())
      : route === "picker" ? spawnSync(process.execPath, [...cli(), "open"], { cwd: join(root, "project"), env: env(), input: "1\n", encoding: "utf8", timeout: 60_000 })
      : route === "named open" ? summon("open", project)
      : route === "explicit layout" ? summon(project, "--layout", "pair-slow") : summon(project);
    expect(retry.status, retry.stderr + retry.stdout).toBe(0);
    expect(retry.stdout).toContain(`Workspace [${project}] restarted in its restored Rex session.`);
    const after = saved();
    expect(after.launchId).not.toBe(before.launchId);
    expect(after.rex).toMatchObject({ sessionId, windowId, rootBlockId, blocks });
    expect(after.rex).not.toHaveProperty("originInstanceId");
    await expectRanOnce(after);
    const repeat = summon(project);
    expect(repeat.status, repeat.stderr).toBe(0);
    expect(saved()).toEqual(after);
    await expectRanOnce(after);
    expect(readFileSync(join(root, "writes.log"), "utf8")).toBe(blocks.map(b => `${sessionId} ${b.blockId}\n`).join(""));
  }, 180_000);
});

describe("D6: a session Rex restored after a server restart is restarted in place (private server)", () => {
  let before: ReturnType<typeof record>;

  beforeEach(async () => {
    // Each pane prints its name and launch id, then waits: a rerun prints the new id.
    const ran = join(root, "ran.sh");
    writeFileSync(ran, '#!/bin/sh\necho "summon-ran-$1-$SUMMON_LAUNCH_ID"\nexec sleep 600\n');
    chmodSync(ran, 0o755);
    writeFileSync(join(root, ".config", "summon", "layouts", "restore"), [`tree=editor | side`, `pane.editor=${ran} editor`, `pane.side=${ran} side`, ""].join("\n"));

    expect(summon("add", PROJECT, join(root, "project")).status).toBe(0);

    const first = summon(PROJECT, "--layout", "restore");
    expect(first.status, first.stderr).toBe(0);
    before = record();
    const { sessionId } = before.rex;
    await waitFor(() => existsSync(join(launches(), `${before.launchId}.active`)), 20_000, "the first launch's markers");
    for (const block of before.rex.blocks) await waitFor(() => paneContains(sessionId, block.blockId, `summon-ran-${block.name}-${before.launchId}`), 20_000, `pane ${block.name} to run`);

    // The restart: the trap removes the markers, the receipts stay; the session comes back with fresh shells.
    await stopServer();
    await waitFor(() => !existsSync(join(launches(), `${before.launchId}.active`)), 15_000, "the trap to remove the markers");
    writeFileSync(join(root, "slow"), "");
    await startServer();
    const restored = summon("status", "--once");
    expect(rowOf(restored.stdout), restored.stdout + restored.stderr).toContain("restored");
  }, 180_000);

  const shellsReady = async () => {
    for (const block of before.rex.blocks) await waitFor(() => foreground(before.rex.sessionId, block.blockId) === "zsh", 20_000, `pane ${block.name} to be a shell again`);
  };

  it("reruns both pane commands in the same session while the shells still start, and clears a half-typed line", async () => {
    const { sessionId } = before.rex;
    await waitFor(() => foreground(sessionId, before.rex.rootBlockId) === "sleep", 5000, "the root shell to run its startup file");
    // A half-typed line in the root pane: the relaunch's Ctrl+U must clear it.
    writeTo(sessionId, before.rex.rootBlockId, "half typed");

    const relaunch = summon(PROJECT, "--layout", "restore");
    expect(relaunch.status, relaunch.stderr).toBe(0);
    expect(relaunch.stdout).toContain(`Workspace [${PROJECT}] restarted in its restored Rex session.`);
    const after = record();
    expect(after.launchId).not.toBe(before.launchId);
    expect(after.rex.sessionId).toBe(sessionId);
    await waitFor(() => existsSync(join(launches(), `${after.launchId}.active`)), 20_000, "the relaunch's markers");
    for (const block of after.rex.blocks) await waitFor(() => paneContains(sessionId, block.blockId, `summon-ran-${block.name}-${after.launchId}`), 20_000, `pane ${block.name} to run again`);
    expectPaneToOmit(sessionId, after.rex.rootBlockId, "command not found");
    const running = summon("status", "--once");
    expect(rowOf(running.stdout), running.stdout + running.stderr).toContain("active");
    // One session, the restored one; the earlier launch's files are gone, no setup file is left.
    const listed = JSON.parse(rexCall(["ls", "--json"]).stdout) as { sessions: Array<{ session_id: string; label: string }> };
    expect(listed.sessions.filter((s) => s.label === PROJECT).map((s) => s.session_id)).toEqual([sessionId]);
    expect(readdirSync(launches()).filter((name) => name.startsWith(before.launchId) || name.includes(".setup."))).toEqual([]);

    expect(rexCall(["kill", sessionId]).status).toBe(0);
  }, 240_000);

  it("times out at a continuation prompt without typing into side, then recovers after Ctrl+C", async () => {
    const { sessionId, rootBlockId } = before.rex;
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    await shellsReady();
    writeTo(sessionId, rootBlockId, 'echo "unterminated\r');
    await waitFor(() => paneContains(sessionId, rootBlockId, "unterminated"), 5000, "root to read the unclosed quote");

    const failed = summon(PROJECT, "--layout", "restore");
    expect(failed.status, failed.stderr + failed.stdout).toBe(1);
    expect(failed.stderr).toContain("did not run the restart line within 8 s");
    expect(failed.stderr).toContain("Press Ctrl+C");
    expect(record().launchId).toBe(before.launchId);
    const attempts = readdirSync(launches()).filter((name) => name.endsWith(".json") && name !== `${before.launchId}.json`);
    expect(attempts).toHaveLength(1);
    const attempt = attempts[0]!.slice(0, -".json".length);
    expectPaneToOmit(sessionId, side.blockId, attempt);
    expect(foreground(sessionId, side.blockId)).toBe("zsh");
    expect(existsSync(join(launches(), `${attempt}.setup.editor`))).toBe(true);
    expect(existsSync(join(launches(), `${attempt}.setup.side`))).toBe(true);

    writeTo(sessionId, rootBlockId, "\u0003");
    const retry = summon(PROJECT, "--layout", "restore");
    expect(retry.status, retry.stderr).toBe(0);
    const after = record();
    expect(after.rex.sessionId).toBe(sessionId);
    for (const block of before.rex.blocks) await waitFor(() => paneContains(sessionId, block.blockId, `summon-ran-${block.name}-${after.launchId}`), 20_000, `pane ${block.name} to recover`);
    expect(readdirSync(launches()).some((name) => name.startsWith(attempt))).toBe(false);
  }, 60_000);

  it("restarts every pane on the retry after the server stopped while the restart waited for the side pane", async () => {
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    await stopServer();
    rmSync(join(root, "slow"));
    writeFileSync(join(root, `hold-${side.blockId}`), "");
    await startServer();
    const run = spawn(process.execPath, [...cli(), PROJECT, "--layout", "restore"], { cwd: join(root, "project"), env: env(), stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [run.stdout, run.stderr]) stream.on("data", (chunk) => { output += String(chunk); });
    const newReceipt = () => readdirSync(launches()).some((name) => name.endsWith(".pane.editor") && !name.startsWith(before.launchId));
    await waitFor(newReceipt, 15_000, "the root pane to restart");
    await stopServer();
    await waitFor(() => run.exitCode !== null, 20_000, "the interrupted restart to end");
    expect(run.exitCode, output).toBe(1);
    expect(output).toContain("Not restarted: side.");
    expect(output).not.toContain("restarted in its restored Rex session");
    expect(record().rex.blocks.map((block) => block.name)).toEqual(["editor", "side"]);

    for (const file of ["held", `hold-${side.blockId}`]) rmSync(join(root, file));
    await startServer();
    const retry = summon(PROJECT, "--layout", "restore");
    expect(retry.status, retry.stderr).toBe(0);
    expect(retry.stdout).toContain(`Workspace [${PROJECT}] restarted in its restored Rex session.`);
    const after = record();
    expect(after.rex.sessionId).toBe(before.rex.sessionId);
    for (const block of before.rex.blocks) await waitFor(() => paneContains(after.rex.sessionId, block.blockId, `summon-ran-${block.name}-${after.launchId}`), 20_000, `pane ${block.name} to run after the retry`);
    expect(readdirSync(launches()).filter((name) => !name.startsWith(after.launchId) || name.includes(".setup."))).toEqual([]);
  }, 150_000);

  it("refuses a root shell running a bash script and leaves that script waiting", async () => {
    const { sessionId, rootBlockId } = before.rex;
    await shellsReady();
    const script = join(root, "waiting.sh");
    // A shell builtin keeps bash in the foreground until the test interrupts it.
    writeFileSync(script, "read -r line\n");
    writeTo(sessionId, rootBlockId, `/bin/bash '${script}'\r`);
    await waitFor(() => foreground(sessionId, rootBlockId) === "bash", 5000, "bash to read from the pane");
    const files = readdirSync(launches());
    const refused = summon(PROJECT, "--layout", "restore");
    expect(refused.status, refused.stderr + refused.stdout).toBe(2);
    expect(refused.stderr).toContain("its root pane runs bash");
    expect(foreground(sessionId, rootBlockId)).toBe("bash");
    expect(readdirSync(launches())).toEqual(files);
    writeTo(sessionId, rootBlockId, "\u0003");
    await waitFor(() => foreground(sessionId, rootBlockId) === "zsh", 5000, "the root shell after Ctrl+C");
  }, 25_000);

  // Plan 2026-12-23-rex-resumed-root-restart: Rex starts a trusted program again in its pane after a server restart.
  /** Restart the server with a rule that trusts `command`, once Rex has seen it run in the root pane. */
  const restartTrusting = async (command: string[], shellStartup: string): Promise<void> => {
    const { sessionId, rootBlockId } = before.rex;
    writeFileSync(join(root, "cfg", "init.lua"), `rex.set("resume.trust.root", { command = { ${command.map((word) => JSON.stringify(word)).join(", ")} }, detect = true })\n`);
    rmSync(join(root, "slow"), { force: true });
    await stopServer();
    await startServer();
    await shellsReady();
    writeTo(sessionId, rootBlockId, `${command.join(" ")}\r`);
    await waitFor(() => rexCall(["block", "call", "-s", sessionId, "-b", rootBlockId, "program_resume_records"]).stdout.includes('"chosen":true'), 10_000, "Rex to record the root program");
    writeFileSync(join(root, ".zshrc"), shellStartup);
    await stopServer();
    await startServer();
  };
  const processOf = (sessionId: string, blockId: string) => JSON.parse(rexCall(["block", "call", "-s", sessionId, "-b", blockId, "process"]).stdout) as { foreground: { pid: number; name: string } };

  it("keeps the root program that Rex started again, restarts the side pane, and finds the next server restart and the end", async () => {
    const { sessionId, rootBlockId } = before.rex;
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    await restartTrusting(["tail", "-f", "/dev/null"], "");
    await waitFor(() => foreground(sessionId, rootBlockId) === "tail", 10_000, "the root program to run again");
    const rootProgram = processOf(sessionId, rootBlockId).foreground.pid;
    expect(rowOf(summon("status", "--once").stdout)).toContain("restored");

    const restart = summon(PROJECT, "--layout", "restore");
    expect(restart.status, restart.stderr).toBe(0);
    expect(restart.stdout).toContain(`Workspace [${PROJECT}] restarted in its restored Rex session.`);
    expect(restart.stderr).toContain("left as is: editor runs tail");
    const after = record();
    expect(after.launchId).not.toBe(before.launchId);
    expect(after.rex.sessionId).toBe(sessionId);
    await waitFor(() => paneContains(sessionId, side.blockId, `summon-ran-side-${after.launchId}`), 20_000, "the side pane to run again");
    expect(processOf(sessionId, rootBlockId).foreground).toMatchObject({ pid: rootProgram, name: "tail" });
    expectPaneToOmit(sessionId, rootBlockId, after.launchId);
    expect(rowOf(summon("status", "--once").stdout)).toContain("active");
    expect(readdirSync(launches()).filter((name) => !name.startsWith(after.launchId) || name.includes(".setup."))).toEqual([]);

    // No trap runs in that root pane: its markers stay, and name a process that is gone.
    await stopServer();
    await startServer();
    expect(existsSync(join(launches(), `${after.launchId}.active`))).toBe(true);
    expect(rowOf(summon("status", "--once").stdout)).toContain("restored");
    const again = summon(PROJECT, "--layout", "restore");
    expect(again.status, again.stderr).toBe(0);
    expect(rowOf(summon("status", "--once").stdout)).toContain("active");
    expect(rexCall(["kill", sessionId]).status).toBe(0);
    expect(rowOf(summon("status", "--once").stdout)).toContain("stopped");
    expect(readdirSync(launches())).toEqual([]);
  }, 120_000);

  it("types nothing into a root shell that still runs its startup files: Rex starts the root program next", async () => {
    const { sessionId, rootBlockId } = before.rex;
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    // The shell itself is busy, so Rex names it as the foreground program, as at a prompt. `cat` would print a typed line.
    await restartTrusting(["cat", "-u"], "zmodload zsh/datetime; t=$EPOCHREALTIME; while (( EPOCHREALTIME - t < 3 )); do :; done\n");
    await waitFor(() => foreground(sessionId, rootBlockId) === "zsh", 2500, "the busy root shell");
    const restart = summon(PROJECT, "--layout", "restore");
    expect(restart.status, restart.stderr).toBe(0);
    expect(restart.stderr).toContain("left as is: editor runs cat");
    const after = record();
    await waitFor(() => paneContains(sessionId, side.blockId, `summon-ran-side-${after.launchId}`), 20_000, "the side pane to run again");
    expect(foreground(sessionId, rootBlockId)).toBe("cat");
    expectPaneToOmit(sessionId, rootBlockId, ".setup.");
  }, 60_000);

  it("types nothing into a shell whose startup files ask for one key, and restarts once it is answered", async () => {
    const { sessionId, rootBlockId } = before.rex;
    await restartTrusting(["cat", "-u"], 'read -k 1 "x?Update? [Y/n] "\n');
    const refused = summon(PROJECT, "--layout", "restore");
    expect(refused.status, refused.stderr).toBe(2);
    expect(refused.stderr).toContain("the shell of its root pane waits for a key");
    for (const block of before.rex.blocks) expectPaneToOmit(sessionId, block.blockId, ".setup.");
    expect(record()).toEqual(before);
    for (const block of before.rex.blocks) writeTo(sessionId, block.blockId, "y");
    await waitFor(() => foreground(sessionId, rootBlockId) === "cat", 10_000, "the root program after the answer");
    const restart = summon(PROJECT, "--layout", "restore");
    expect(restart.status, restart.stderr).toBe(0);
    expect(restart.stderr).toContain("left as is: editor runs cat");
    expectPaneToOmit(sessionId, rootBlockId, ".setup.");
  }, 90_000);

  const restartServer = async (): Promise<void> => {
    await stopServer();
    await startServer();
  };
  /** A workspace whose panes come back with another login shell. Rex takes it from the request that made the pane: this rex writes it into that request. */
  const launchWithShell = (shell: string): void => {
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "rex"), `#!/bin/sh\ncase "$*" in *session.create*) /usr/bin/sed 's|"shell":"none"|"shell":"${shell}"|g' | '${rex!}' "$@" ;; *) exec '${rex!}' "$@" ;; esac\n`, { mode: 0o755 });
    const launched = summonWith({ PATH: `${bin}:${env()["PATH"]}` }, PROJECT, "--layout", "restore", "--new-window");
    expect(launched.status, launched.stderr).toBe(0);
    before = record();
  };

  it("starts nothing while a side pane asks for one key, and names a side pane whose question took the line", async () => {
    const { sessionId, rootBlockId } = before.rex;
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    const ask = (question: string): void => writeFileSync(join(root, ".zshrc"), `[ "$REX_BLOCK" = "${side.blockId}" ] && ${question}\n`);
    rmSync(join(root, "slow"), { force: true });
    ask('read -k 1 "x?Update? [Y/n] "');
    await restartServer();
    const refused = summon(PROJECT, "--layout", "restore");
    expect(refused.status, refused.stderr).toBe(1);
    expect(refused.stderr).toContain("the shell of pane side waits for a key");
    const preview = summon(PROJECT, "--layout", "restore", "--dry-run");
    expect(preview.status, preview.stdout).toBe(1);
    expect(preview.stderr).toContain("the shell of pane side waits for a key");
    for (const block of before.rex.blocks) expectPaneToOmit(sessionId, block.blockId, ".setup.");
    expect(record()).toEqual(before);

    ask('read "x?Name? "');
    await restartServer();
    // From this age on Summon types into a shell that has not come to its prompt.
    await new Promise((done) => setTimeout(done, 11_000));
    const restart = summon(PROJECT, "--layout", "restore");
    expect(restart.status, restart.stderr).toBe(0);
    expect(restart.stderr).toContain("side did not run its restart line within 8 s");
    expect(restart.stdout).toContain("without side.");
    await waitFor(() => paneContains(sessionId, rootBlockId, `summon-ran-editor-${record().launchId}`), 20_000, "the root pane");

    writeFileSync(join(root, ".zshrc"), "");
    await restartServer();
    await shellsReady();
    const again = summon(PROJECT, "--layout", "restore");
    expect(again.status, again.stderr).toBe(0);
    await waitFor(() => paneContains(sessionId, side.blockId, `summon-ran-side-${record().launchId}`), 20_000, "the side pane");
  }, 120_000);

  it.each(["cat -u", "sh -c 'cat -u; echo end'"])("restarts ksh with a job from its startup files, and types nothing into what the user started with exec %s", async (command) => {
    launchWithShell("/bin/ksh");
    const { sessionId, rootBlockId } = before.rex;
    // ksh has no job control in these files, so the job shares its process group, as a running program does.
    writeFileSync(join(root, ".kshrc"), "/bin/sleep 300 &\n");
    await restartServer();
    await waitFor(() => foreground(sessionId, rootBlockId) === "ksh", 20_000, "the ksh prompt");
    await new Promise((done) => setTimeout(done, 1000));
    const preview = summon(PROJECT, "--layout", "restore", "--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toMatch(/restarts editor, side$/m);
    // ksh refuses exec while a job runs.
    writeTo(sessionId, rootBlockId, `kill %1; wait; exec ${command}\r`);
    await waitFor(() => foreground(sessionId, rootBlockId) !== "ksh", 10_000, "the program");
    const refused = summon(PROJECT, "--layout", "restore");
    expect(refused.status, refused.stdout + refused.stderr).toBe(2);
    expect(refused.stderr).toContain("its root pane runs a shell command.");
    for (const block of before.rex.blocks) expectPaneToOmit(sessionId, block.blockId, ".setup.");
  }, 90_000);

  // Rex starts these shells only to run the program, and then names the shell or `login`, often without a resume record.
  it.each(["/bin/sh", "/bin/dash"])("keeps the root program under the login shell %s, and restarts the root pane after it ends", async (shell) => {
    launchWithShell(shell);
    const { sessionId, rootBlockId } = before.rex;
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    writeFileSync(join(root, "cfg", "init.lua"), 'rex.set("resume.trust.root", { command = { "cat", "-u" }, detect = true })\n');
    await restartServer();
    const atShell = (blockId: string) => /^(bash|dash)$/.test(foreground(sessionId, blockId) ?? "");
    await waitFor(() => atShell(rootBlockId) && atShell(side.blockId), 20_000, "the shells");
    writeTo(sessionId, rootBlockId, "cat -u\r");
    await waitFor(() => rexCall(["block", "call", "-s", sessionId, "-b", rootBlockId, "program_resume_records"]).stdout.includes('"chosen":true'), 10_000, "Rex to record the root program");
    await restartServer();
    const restart = summon(PROJECT, "--layout", "restore");
    expect(restart.status, restart.stderr).toBe(0);
    expect(restart.stderr).toMatch(/left as is: editor runs (cat|the program that Rex started again)\n/);
    const after = record();
    await waitFor(() => paneContains(sessionId, side.blockId, `summon-ran-side-${after.launchId}`), 20_000, "the side pane to run again");
    expectPaneToOmit(sessionId, rootBlockId, ".setup.");
    expect(rowOf(summon("status", "--once").stdout)).toContain("active");
    writeTo(sessionId, rootBlockId, "\u0004");
    await waitFor(() => atShell(rootBlockId), 10_000, "the plain shell after the program");
    // Rex can keep the record of a program that ended, and would start it again: without the rule it does not.
    writeFileSync(join(root, "cfg", "init.lua"), "");
    await restartServer();
    await waitFor(() => atShell(rootBlockId) && atShell(side.blockId), 20_000, "the shells without a program");
    const again = summon(PROJECT, "--layout", "restore");
    expect(again.status, again.stderr).toBe(0);
    await waitFor(() => paneContains(sessionId, rootBlockId, `summon-ran-editor-${record().launchId}`), 20_000, "the root pane to run again");
  }, 120_000);

  it("previews and restarts only the smaller layout, naming the restored pane it leaves", async () => {
    const { sessionId, rootBlockId } = before.rex;
    const side = before.rex.blocks.find((block) => block.name === "side")!;
    await shellsReady();
    writeFileSync(join(root, ".config", "summon", "layouts", "solo"), `tree=editor\npane.editor=${join(root, "ran.sh")} editor\n`);
    const args = [PROJECT, "--layout", "solo"];
    const preview = summon(...args, "--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout.split("\n").find((line) => line.startsWith("-- Restart:"))).toMatch(/restarts editor$/);
    expect(preview.stdout + preview.stderr).toContain("not in this layout: side");
    const restart = summon(...args);
    expect(restart.status, restart.stderr).toBe(0);
    expect(restart.stdout + restart.stderr).toContain("not in this layout: side");
    const after = record();
    expect(after.rex.sessionId).toBe(sessionId);
    expect(after.rex.blocks.map((block) => block.name)).toEqual(["editor"]);
    await waitFor(() => paneContains(sessionId, rootBlockId, `summon-ran-editor-${after.launchId}`), 20_000, "editor to restart");
    expect(foreground(sessionId, side.blockId)).toBe("zsh");
    expectPaneToOmit(sessionId, side.blockId, after.launchId);
  }, 40_000);
});
