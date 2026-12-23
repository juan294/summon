import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { cliBuild } from "../fixtures/cli-builds.js";

/**
 * D6 relaunch end to end (plan 2026-12-10-v232-pending, phase 3): a workspace that a Rex server restart restored is
 * restarted in place by `summon <project>`. Opt-in like the other Rex suites (SUMMON_REX_E2E=1 runs, skipping without
 * a rex CLI; SUMMON_REX_E2E_REQUIRED=1 fails instead). It never uses the owner's server: it runs its own
 * `rex server run --restore=true` on a socket, state directory, config and HOME under one fresh temp root, stops and
 * restarts that server, and at the end stops it and removes the root. No Rex app is attached to that server, so the
 * launch and the relaunch print the "could not show it" note and exit 0. An interrupted run leaves its private server
 * (the pid is in `<root>/server.pid`) and the root: stop the server with `rex -S unix://<root>/server.sock server stop`
 * and remove the root by hand.
 */

const mode = process.env.SUMMON_REX_E2E_REQUIRED ? "required" : process.env.SUMMON_REX_E2E ? "advisory" : "off";
const { discoverRex } = await import("../backends/rex/cli.js");
const { until } = await import("./rex-harness.js");
const rex = mode === "off" ? null : discoverRex().path;
const prereq = mode === "off" ? "SUMMON_REX_E2E not set" : rex ? null : "rex CLI not found";
if (prereq && mode !== "off") console.log(`rex-restore e2e skipped: ${prereq}`);

const PROJECT = "e2e-restore";
let root = "";
let server: ChildProcess | undefined;
const endpoint = () => `unix://${join(root, "server.sock")}`;
const statusDir = () => join(root, ".config", "summon", "status");
const launches = () => join(statusDir(), `${PROJECT}.launches`);

function env(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^(REX_|SUMMON_|ZDOTDIR$)/.test(key)) result[key] = value;
  return { ...result, HOME: root, ZDOTDIR: root, HISTFILE: join(root, "history"), ENV: join(root, ".kshrc"), SHELL: "/bin/zsh", TERM_PROGRAM: "rex", REX_SERVER: endpoint(), NO_COLOR: "1", PATH: `${dirname(rex!)}:${process.env["PATH"] ?? ""}` };
}

function rexCall(args: string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(rex!, ["--autostart=false", "--color", "never", "-S", endpoint(), ...args], { env: env(), encoding: "utf8", input, timeout: 20_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

const summon = (...args: string[]) => summonWith({}, ...args);
function summonWith(extra: NodeJS.ProcessEnv, ...args: string[]) {
  const run = spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd: join(root, "project"), env: { ...env(), ...extra }, encoding: "utf8", input: "", timeout: 90_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** Poll a condition through the harness's `until` (which waits on `undefined`). */
const waitFor = (ready: () => boolean, ms: number, what: string): Promise<true> => until(() => (ready() ? true : undefined), ms, what);
/** The private server answers on its socket. */
const serverReady = () => existsSync(join(root, "server.sock")) && rexCall(["whoami", "--json"]).status === 0;

function startServer(): ChildProcess {
  const child = spawn(rex!, ["server", "run", "--listen", endpoint(), "--state-dir", join(root, "state"), "--config", join(root, "cfg", "init.lua"), "--restore=true"], {
    env: env(), stdio: ["ignore", "ignore", "ignore"], detached: true,
  });
  writeFileSync(join(root, "server.pid"), `${child.pid}\n`);
  console.log(`rex-restore: private server pid=${child.pid} root=${root}`);
  return child;
}

async function stopServer(): Promise<void> {
  const child = server;
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const pidFile = readFileSync(join(root, "server.pid"), "utf8").trim();
  if (pidFile !== String(child.pid)) throw new Error(`private server identity changed; kept ${root}`);
  const stopped = () => child.exitCode !== null || child.signalCode !== null;
  rexCall(["server", "stop"]);
  try {
    await waitFor(stopped, 15_000, "the private server to stop");
  } catch {
    child.kill("SIGTERM");
    await waitFor(stopped, 5000, "the private server to exit after SIGTERM");
  }
}

const record = () => JSON.parse(readFileSync(join(statusDir(), `${PROJECT}.json`), "utf8")) as { launchId: string; rex: { sessionId: string; rootBlockId: string; blocks: Array<{ name: string; blockId: string }> } };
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

describe("D6: a session Rex restored after a server restart is restarted in place (private server)", () => {
  let before: ReturnType<typeof record>;

  beforeEach(async (ctx) => {
    if (mode === "off") return ctx.skip("SUMMON_REX_E2E not set");
    if (prereq && mode !== "required") return ctx.skip(prereq);
    if (prereq) throw new Error(`BLOCKED (SUMMON_REX_E2E_REQUIRED): ${prereq}`);

    root = realpathSync(mkdtempSync(join(tmpdir(), "summon-rex-restore-")));
    for (const dir of ["cfg", "state", "project", join(".config", "summon", "layouts")]) mkdirSync(join(root, dir), { recursive: true });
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
    // Each pane prints its name and launch id, then waits: a rerun prints the new id.
    const ran = join(root, "ran.sh");
    writeFileSync(ran, '#!/bin/sh\necho "summon-ran-$1-$SUMMON_LAUNCH_ID"\nexec sleep 600\n');
    chmodSync(ran, 0o755);
    writeFileSync(join(root, ".config", "summon", "layouts", "restore"), [`tree=editor | side`, `pane.editor=${ran} editor`, `pane.side=${ran} side`, ""].join("\n"));

    server = startServer();
    await waitFor(serverReady, 20_000, "the private server");
    expect(summon("set", "env.HOME", root).status).toBe(0);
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
    server = startServer();
    await waitFor(serverReady, 20_000, "the restarted server");
    const restored = summon("status", "--once");
    expect(rowOf(restored.stdout), restored.stdout + restored.stderr).toContain("restored");
  }, 180_000);

  afterEach(async () => {
    if (!root) return;
    await stopServer();
    if (existsSync(join(root, "server.sock"))) throw new Error(`rex-restore e2e: the private server socket remains; kept ${root}`);
    rmSync(root, { recursive: true, force: true });
    console.log(`rex-restore: removed private fixture ${root}`);
    root = "";
    server = undefined;
  }, 50_000);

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
    server = startServer();
    await waitFor(serverReady, 20_000, "the server that holds the side pane");
    const run = spawn(process.execPath, [cliBuild("production"), PROJECT, "--layout", "restore"], { cwd: join(root, "project"), env: env(), stdio: ["ignore", "pipe", "pipe"] });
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
    server = startServer();
    await waitFor(serverReady, 20_000, "the server again");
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
    server = startServer();
    await waitFor(serverReady, 20_000, "the server that trusts the root program");
    await shellsReady();
    writeTo(sessionId, rootBlockId, `${command.join(" ")}\r`);
    await waitFor(() => rexCall(["block", "call", "-s", sessionId, "-b", rootBlockId, "program_resume_records"]).stdout.includes('"chosen":true'), 10_000, "Rex to record the root program");
    writeFileSync(join(root, ".zshrc"), shellStartup);
    await stopServer();
    server = startServer();
    await waitFor(serverReady, 20_000, "the server that starts the root program again");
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
    server = startServer();
    await waitFor(serverReady, 20_000, "the server after its next restart");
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
    server = startServer();
    await waitFor(serverReady, 20_000, "the restarted server");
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

  it("types nothing into a program that a ksh function runs, or that the user started with exec", async () => {
    launchWithShell("/bin/ksh");
    const { sessionId, rootBlockId } = before.rex;
    // A job that the startup files leave in the background shares the group of ksh, as the program of a function does.
    writeFileSync(join(root, ".kshrc"), "/bin/sleep 300 &\n");
    await restartServer();
    await waitFor(() => foreground(sessionId, rootBlockId) === "ksh", 20_000, "the ksh prompt");
    await new Promise((done) => setTimeout(done, 1000));
    const preview = summon(PROJECT, "--layout", "restore", "--dry-run");
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toMatch(/restarts editor, side$/m);
    // What a user starts later than 10 s after the shell came up is no part of its startup.
    await new Promise((done) => setTimeout(done, 10_500));
    const refuses = (program: RegExp): void => {
      const refused = summon(PROJECT, "--layout", "restore");
      expect(refused.status, refused.stdout + refused.stderr).toBe(2);
      expect(refused.stderr).toMatch(program);
      for (const block of before.rex.blocks) expectPaneToOmit(sessionId, block.blockId, ".setup.");
    };
    await new Promise((done) => setTimeout(done, 1000));
    writeTo(sessionId, rootBlockId, "f() { cat -u; echo end; }; f\r");
    await waitFor(() => paneContains(sessionId, rootBlockId, "; f"), 5000, "the function");
    await new Promise((done) => setTimeout(done, 1000));
    refuses(/its root pane runs a shell command\./);
    writeTo(sessionId, rootBlockId, "\u0004");
    await waitFor(() => paneContains(sessionId, rootBlockId, "end\n"), 5000, "the end of the function");
    writeTo(sessionId, rootBlockId, "g() { vi -u NONE -i NONE; echo closed; }; g\r");
    await new Promise((done) => setTimeout(done, 2000));
    refuses(/its root pane runs a shell command\./);
    writeTo(sessionId, rootBlockId, ":q!\r");
    await waitFor(() => paneContains(sessionId, rootBlockId, "closed\n"), 5000, "the end of the editor");
    // ksh refuses exec while a job runs.
    writeTo(sessionId, rootBlockId, "kill %1; wait; exec sh -c 'cat -u; echo end'\r");
    await new Promise((done) => setTimeout(done, 1500));
    refuses(/its root pane runs a shell command\./);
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
