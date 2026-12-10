import { afterAll, describe, expect, it } from "vitest";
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
  return { ...result, HOME: root, SHELL: "/bin/zsh", TERM_PROGRAM: "rex", REX_SERVER: endpoint(), NO_COLOR: "1", PATH: `${dirname(rex!)}:${process.env["PATH"] ?? ""}` };
}

function rexCall(args: string[], input?: string): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(rex!, ["--autostart=false", "--color", "never", "-S", endpoint(), ...args], { env: env(), encoding: "utf8", input, timeout: 20_000 });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

function summon(...args: string[]) {
  const run = spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd: join(root, "project"), env: env(), encoding: "utf8", input: "", timeout: 90_000 });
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
  return child;
}

async function stopServer(): Promise<void> {
  if (!server || server.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => server!.once("exit", () => resolve()));
  rexCall(["server", "stop"]);
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 15_000))]);
  if (server.exitCode === null) server.kill("SIGTERM");
}

const record = () => JSON.parse(readFileSync(join(statusDir(), `${PROJECT}.json`), "utf8")) as { launchId: string; rex: { sessionId: string; rootBlockId: string; blocks: Array<{ name: string; blockId: string }> } };
const capture = (sessionId: string, blockId: string) => rexCall(["capture", "-s", sessionId, "-b", blockId, "--trim"]).stdout;
const foreground = (sessionId: string, blockId: string): string | undefined => {
  const answer = rexCall(["block", "call", "-s", sessionId, "-b", blockId, "process"]);
  if (answer.status !== 0) return undefined;
  return (JSON.parse(answer.stdout) as { foreground?: { name?: string } }).foreground?.name;
};
const rowOf = (text: string) => text.split("\n").find((line) => line.includes(PROJECT)) ?? "";

afterAll(async () => {
  if (!root) return;
  await stopServer();
  if (!existsSync(join(root, "server.sock"))) rmSync(root, { recursive: true, force: true });
  else console.log(`rex-restore e2e: the private server socket remains; kept ${root}`);
});

describe("D6: a session Rex restored after a server restart is restarted in place (private server)", () => {
  it("launch, stop and restart the server, read restored, summon <p> reruns each pane command in the same session", async (ctx) => {
    if (mode === "off") return ctx.skip("SUMMON_REX_E2E not set");
    if (prereq && mode !== "required") return ctx.skip(prereq);
    if (prereq) throw new Error(`BLOCKED (SUMMON_REX_E2E_REQUIRED): ${prereq}`);

    root = realpathSync(mkdtempSync(join(tmpdir(), "summon-rex-restore-")));
    for (const dir of ["cfg", "state", "project", join(".config", "summon", "layouts")]) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, "cfg", "init.lua"), "");
    // The pane shells read this home's empty zsh files, not the owner's.
    for (const file of [".zshrc", ".zprofile", ".zshenv"]) writeFileSync(join(root, file), "");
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
    const before = record();
    const { sessionId } = before.rex;
    await waitFor(() => existsSync(join(launches(), `${before.launchId}.active`)), 20_000, "the first launch's markers");
    for (const block of before.rex.blocks) await waitFor(() => capture(sessionId, block.blockId).includes(`summon-ran-${block.name}-${before.launchId}`), 20_000, `pane ${block.name} to run`);

    // The restart: the trap removes the markers, the receipts stay; the session comes back with fresh shells.
    await stopServer();
    await waitFor(() => !existsSync(join(launches(), `${before.launchId}.active`)), 15_000, "the trap to remove the markers");
    server = startServer();
    await waitFor(serverReady, 20_000, "the restarted server");
    for (const block of before.rex.blocks) await waitFor(() => foreground(sessionId, block.blockId) === "zsh", 20_000, `pane ${block.name} to be a shell again`);
    const restored = summon("status", "--once");
    expect(rowOf(restored.stdout), restored.stdout + restored.stderr).toContain("restored");

    // A half-typed line in the root pane: the relaunch's Ctrl+U must clear it.
    expect(rexCall(["block", "call", "-s", sessionId, "-b", before.rex.rootBlockId, "write", JSON.stringify({ data: "half typed" })]).status).toBe(0);

    const relaunch = summon(PROJECT, "--layout", "restore");
    expect(relaunch.status, relaunch.stderr).toBe(0);
    expect(relaunch.stdout).toContain(`Workspace [${PROJECT}] restarted in its restored Rex session.`);
    const after = record();
    expect(after.launchId).not.toBe(before.launchId);
    expect(after.rex.sessionId).toBe(sessionId);
    await waitFor(() => existsSync(join(launches(), `${after.launchId}.active`)), 20_000, "the relaunch's markers");
    for (const block of after.rex.blocks) await waitFor(() => capture(sessionId, block.blockId).includes(`summon-ran-${block.name}-${after.launchId}`), 20_000, `pane ${block.name} to run again`);
    expect(capture(sessionId, after.rex.rootBlockId)).not.toContain("command not found");
    const running = summon("status", "--once");
    expect(rowOf(running.stdout), running.stdout + running.stderr).toContain("active");
    // One session, the restored one; the earlier launch's files are gone, no setup file is left.
    const listed = JSON.parse(rexCall(["ls", "--json"]).stdout) as { sessions: Array<{ session_id: string; label: string }> };
    expect(listed.sessions.filter((s) => s.label === PROJECT).map((s) => s.session_id)).toEqual([sessionId]);
    expect(readdirSync(launches()).filter((name) => name.startsWith(before.launchId) || name.includes(".setup."))).toEqual([]);

    expect(rexCall(["kill", sessionId]).status).toBe(0);
  }, 240_000);
});
