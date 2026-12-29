import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { cliBuild } from "../fixtures/cli-builds.js";

/**
 * Rex CLI end-to-end suite (docs/release/rex-e2e-guide.md §2.2). Gated like rex-native:
 *   SUMMON_REX_E2E=1 runs (skips without prerequisites); SUMMON_REX_E2E_REQUIRED=1 fails instead.
 * Unlike rex-native, every step runs a private production CLI build as a child process under a
 * sandbox HOME with the environment a Rex terminal exports, so the dispatch, exit codes and printed
 * messages are the ones the owner sees. The pane shells resolve `$HOME` themselves (bootstrap and trap
 * are typed shell text), so the sandbox is handed to them through the `env.HOME` config key; without it
 * their pane files would land in the real home. Projects are named `e2e-<suffix>-<name>` (the status
 * table shows 16 characters). The suite records every session it creates and, at the end, kills those
 * plus any session labelled with its prefix, then proves they are gone; when that proof fails the
 * sandbox is kept with a `RECOVERY.json` naming the sessions, and the suite fails. An interrupted run
 * leaves its sessions and its `summon-rex-cli-*` temp directory (afterAll does not run): kill and
 * remove them by hand. Run the Rex suites one at a time: they share the server.
 */

const { destroySessions, rexGate, sleep, until } = await import("./rex-harness.js");
const { discoverRex, createRexCli, defaultRexServer } = await import("../backends/rex/cli.js");
const { listSessions, viewSession } = await import("../backends/rex/status.js");
const harness = rexGate(process.env, "rex-cli e2e", { window: true });
const { prereq } = harness;

const root = fileURLToPath(new URL("../../", import.meta.url));
let dist = "";
const DEAD_SERVER = "unix:///tmp/summon-e2e-none.sock";
const PANES = ["editor", "sidebar", "right-1", "shell"];
/** A value with every character the env wrapper and the config file must carry literally. */
const SPELL = "it's \"magic\" $HOME `tick` \\back ünï 50% done";

interface Record_ { launchId?: string; backend?: string; panes?: string[]; endedAt?: string; rex?: { server: string; sessionId: string; windowId: string; rootBlockId: string; blocks: Array<{ name: string; blockId: string; label: string }> } }
interface Run { status: number | null; stdout: string; stderr: string; out: string }

let home = "";
let server = "";
let binary = "";
let cli: ReturnType<typeof createRexCli>;
let suffix = "";
/** Every session this run created (the teardown proves each one gone). */
const owned = new Set<string>();
const name = (topic: string) => `e2e-${suffix}-${topic}`;
const statusDir = () => join(home, ".config", "summon", "status");
const launchesDirOf = (project: string) => join(statusDir(), `${project}.launches`);
const snapshotOf = (project: string) => join(home, ".config", "summon", "snapshots", `${project}.json`);
const badbinLog = () => join(home, "badbin.log");
const rexShimDir = () => join(home, "rexshim");
const rexShimLog = () => join(home, "rexshim.log");
const projectDir = (topic: string) => (topic === "five" ? join(home, "projects", "odd dir's", name(topic)) : join(home, "projects", name(topic)));
const readRecord = (project: string): Record_ | null => {
  const file = join(statusDir(), `${project}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record_) : null;
};
const writeRecord = (project: string, record: Record_) => writeFileSync(join(statusDir(), `${project}.json`), JSON.stringify(record, null, 2) + "\n");

function childEnv(extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  // GIT_* is stripped so a run under the pre-commit hook never points the projects' git at the repository.
  for (const [key, value] of Object.entries(process.env)) if (!/^(REX_|SUMMON_|GIT_)/.test(key)) env[key] = value;
  Object.assign(env, { HOME: home, TERM_PROGRAM: "rex", REX_SERVER: server, REX_BIN_DIR: dirname(binary), SHELL: "/bin/zsh", NO_COLOR: "1" });
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function summon(args: string[], opts: { env?: Record<string, string | undefined>; stdin?: string } = {}): Run {
  const result = spawnSync(process.execPath, [dist, ...args], { env: childEnv(opts.env), encoding: "utf8", input: opts.stdin ?? "", timeout: 90_000 });
  if (result.error) throw result.error;
  return { status: result.status, stdout: result.stdout, stderr: result.stderr, out: result.stdout + result.stderr };
}
/** The environment of a run whose `rex` is the shim that withholds the `session.create` answer (C21). */
const withheldAnswer = () => ({ PATH: `${rexShimDir()}:${process.env.PATH ?? ""}` });

/** The record a launch just wrote; its session joins the teardown list. */
function launched(project: string): Record_ {
  const record = readRecord(project);
  if (!record?.rex) throw new Error(`no Rex record for ${project} after its launch`);
  owned.add(record.rex.sessionId);
  return record;
}
/** The record a previous scenario must have left; a clear failure instead of a null dereference. */
const requireRecord = (project: string): Record_ => {
  const record = readRecord(project);
  if (!record?.rex) throw new Error(`no Rex record for ${project}: an earlier scenario did not complete`);
  return record;
};
const windowLabel = (sessionId: string): string | undefined => {
  const viewed = viewSession(cli, sessionId);
  return viewed.ok ? viewed.view.windows[0]?.label : undefined;
};
/** A lookup that did not answer is an error, never "absent": a poll must not pass on a server hiccup. */
function sessionExists(sessionId: string): boolean {
  const listed = listSessions(cli);
  if (!listed.ok) throw new Error(`session list unavailable: ${listed.reason}`);
  return listed.sessions.some((s) => s.sessionId === sessionId);
}
/**
 * Block ids of a session as the server lists them now (every window); empty only for a session confirmed
 * gone; undefined when `session.view` did not answer while the session is listed (the server times out
 * a view while it tears a session down), which a poll retries and an assertion fails on.
 */
function liveBlocks(sessionId: string): string[] | undefined {
  const viewed = viewSession(cli, sessionId);
  if (viewed.ok) return viewed.view.windows.flatMap((w) => w.blockIds);
  return sessionExists(sessionId) ? undefined : [];
}
const noLiveBlocks = (sessionId: string) => (liveBlocks(sessionId)?.length === 0 ? true : undefined);
function rawView(sessionId: string): Record<string, unknown> {
  const raw = cli.call("session-view", ["api", "call", "session.view", "-"], { input: JSON.stringify({ session_id: sessionId }) });
  if (!raw.ok) throw new Error(`session.view of ${sessionId} failed: ${raw.reason}`);
  return (raw as { json: Record<string, unknown> }).json;
}
/** The layers of the session's first window as the server reports them: kind, state (absent when normal) and block ids. */
function layersOf(sessionId: string): Array<{ kind: string; state?: string; blocks: string[] }> {
  const windows = rawView(sessionId)["windows"] as Array<Record<string, unknown>>;
  const layers = (windows[0]?.["layers"] ?? []) as Array<Record<string, unknown>>;
  return layers.map((layer) => ({
    kind: String(layer["kind"]),
    ...(typeof layer["state"] === "string" ? { state: layer["state"] } : {}),
    blocks: ((layer["blocks"] ?? []) as Array<Record<string, unknown>>).map((b) => String(b["block_id"])),
  }));
}
/** What a block shows now (the terminal's screen and scrollback as text). */
function blockText(sessionId: string, blockId: string): string {
  const shown = cli.call("block-call", ["block", "call", "-s", sessionId, "-b", blockId, "format"]);
  return shown.ok && shown.json && typeof (shown.json as Record<string, unknown>)["content"] === "string" ? String((shown.json as Record<string, unknown>)["content"]) : "";
}
function blockLabels(sessionId: string): Set<string> {
  const windows = rawView(sessionId)["windows"] as Array<Record<string, unknown>>;
  const layers = windows.flatMap((w) => w["layers"] as Array<Record<string, unknown>>);
  return new Set(layers.flatMap((layer) => (layer["blocks"] as Array<Record<string, unknown>>).map((b) => String(b["label"]))));
}
/** The block the server reports as focused in the session's first window (`focused_block_id`). */
function focusedBlock(sessionId: string): string | undefined {
  const windows = rawView(sessionId)["windows"] as Array<Record<string, unknown>>;
  const focused = windows[0]?.["focused_block_id"];
  return typeof focused === "string" ? focused : undefined;
}
/** Type into a block (a write the server did not answer in time is retried: the server is slow while sessions change). */
async function typeInto(sessionId: string, blockId: string, data: string): Promise<void> {
  let last = "";
  for (let attempt = 0; attempt < 3; attempt++) {
    const written = cli.call("block-call", ["block", "call", "-s", sessionId, "-b", blockId, "write", JSON.stringify({ data })]);
    if (written.ok) return;
    last = written.reason;
    await sleep(500);
  }
  throw new Error(`block write to ${blockId} failed three times: ${last}`);
}
/** `rex kill` and the proof that the session is gone; a kill that timed out after doing its work passes on that proof. */
async function killConfirmed(sessionId: string): Promise<void> {
  const killed = cli.call("kill", ["kill", sessionId]);
  if (!killed.ok && killed.kind !== "not-found" && killed.kind !== "timeout") throw new Error(`rex kill ${sessionId}: ${killed.reason}`);
  await until(() => (sessionExists(sessionId) ? undefined : true), 5000, `${sessionId} gone`);
}
const rowOf = (out: string, project: string) => out.split("\n").find((line) => line.includes(project)) ?? "";
/** Sessions labelled `project`: other suites and the owner create sessions on the same server meanwhile. */
const ownSessions = (project: string): number => sessionsLabelled(project).length;
const sessionsLabelled = (project: string): string[] => {
  const listed = listSessions(cli);
  if (!listed.ok) throw new Error(`session list unavailable: ${listed.reason}`);
  return listed.sessions.filter((s) => s.label === project).map((s) => s.sessionId);
};
const ghosttyInstalled = existsSync("/Applications/Ghostty.app") || existsSync(join(homedir(), "Applications", "Ghostty.app"));
/** Like `toContain`, with the whole text in the failure message (vitest shortens long strings). */
const contains = (text: string, needle: string | RegExp) => {
  const found = typeof needle === "string" ? text.includes(needle) : needle.test(text);
  expect(found, `expected ${JSON.stringify(needle instanceof RegExp ? String(needle) : needle)} in:\n${text}`).toBe(true);
};
/** A TCP port below the ephemeral range (49152) that nothing on 127.0.0.1 listens on now. */
async function freePort(): Promise<number> {
  for (let attempt = 0; attempt < 50; attempt++) {
    const port = 41000 + Math.floor(Math.random() * 8000);
    const free = await new Promise<boolean>((resolve) => {
      const probe = createServer();
      probe.once("error", () => resolve(false));
      probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
    });
    if (free) return port;
  }
  throw new Error("no free port below 49152 after 50 tries");
}
/** Wait for the launch files of `launchId` to be exactly `expected` (poll: the panes write them). */
const launchFiles = (project: string, launchId: string): string[] => (existsSync(launchesDirOf(project)) ? readdirSync(launchesDirOf(project)).filter((f) => f.startsWith(launchId)) : []);

describe("rex cli e2e", () => {
  beforeAll(() => {
    if (prereq) return;
    binary = discoverRex().path!;
    server = defaultRexServer();
    cli = createRexCli(binary, server);
    suffix = Math.random().toString(16).slice(2, 6);
    home = mkdtempSync(join(tmpdir(), "summon-rex-cli-"));
    mkdirSync(join(home, ".config", "summon", "layouts"), { recursive: true });
    // Own a copy so failed cleanup can retain both sessions/snapshot writers and their executable.
    const candidate = join(home, "candidate");
    cpSync(dirname(cliBuild("production")), candidate, { recursive: true });
    dist = realpathSync(join(candidate, "index.js"));
    // `eight` is registered and never launched (C19). `five` lives under a directory with a space and a quote (C22).
    for (const topic of ["one", "two", "three", "four", "five", "six", "seven", "eight", "ten"]) {
      const dir = projectDir(topic);
      mkdirSync(dir, { recursive: true });
      // A git repository with a commit (the snapshot reads HEAD), so a trap or a reconciliation writes a real snapshot.
      const git = (args: string[]) => execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", ...args], { cwd: dir, env: childEnv(), encoding: "utf8", timeout: 10_000 });
      git(["init", "-q"]);
      git(["commit", "-q", "--allow-empty", "-m", "init"]);
      expect(summon(["add", name(topic), dir]).status).toBe(0);
    }
    // A wrong `summon` on the panes' PATH (first in `env.PATH`; a login zsh's path_helper may still put a global
    // one ahead of it): the cleanup trap must run the binary that created the launch (guide §4 F4), never the
    // `summon` found by name. Every call the shim receives is logged; C10a records what the pane resolves.
    const badbin = join(home, "badbin");
    mkdirSync(badbin);
    writeFileSync(join(badbin, "summon"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "$HOME/badbin.log"\nexit 1\n`);
    chmodSync(join(badbin, "summon"), 0o755);
    // A `rex` that forwards every call to the real CLI and withholds the answer of `session.create` (C21).
    mkdirSync(rexShimDir());
    writeFileSync(join(rexShimDir(), "rex"), [
      "#!/bin/sh",
      `REAL=${JSON.stringify(binary)}`,
      'for a in "$@"; do',
      '  if [ "$a" = "session.create" ]; then',
      '    "$REAL" "$@" >/dev/null 2>&1',
      `    printf '%s\\n' "$*" >> ${JSON.stringify(rexShimLog())}`,
      "    exit 1",
      "  fi",
      "done",
      'exec "$REAL" "$@"',
      "",
    ].join("\n"));
    chmodSync(join(rexShimDir(), "rex"), 0o755);
    // A custom tree layout with a per-pane working directory (C22).
    mkdirSync(join(projectDir("five"), "api"));
    writeFileSync(join(home, ".config", "summon", "layouts", "cwdtree"), "tree=editor | worker\npane.editor=sleep 300\npane.worker=sleep 300\npane.worker.cwd=./api\n");
    // Background panes (C23): the log follower is in the command table, so no key is needed; `bgkeep` opts out.
    writeFileSync(join(home, "bg.log"), "first line\n");
    const bgTree = `tree=editor | logs\npane.editor=sleep 300\npane.logs=tail -f ${join(home, "bg.log")}\n`;
    writeFileSync(join(home, ".config", "summon", "layouts", "bgtree"), bgTree);
    writeFileSync(join(home, ".config", "summon", "layouts", "bgkeep"), `${bgTree}pane.logs.background=false\n`);
    for (const [key, value] of [["editor", "sleep 300"], ["sidebar", "sleep 300"], ["shell", "true"], ["layout", "pair"], ["env.HOME", home], ["env.PATH", `${badbin}:${process.env.PATH ?? ""}`], ["env.SPELL", SPELL]]) {
      const set = summon(["set", key!, value!]);
      expect(set.status, set.out).toBe(0);
    }
  });

  afterAll(async () => {
    if (!home) return;
    const failures: string[] = [];
    const listed = listSessions(cli);
    if (listed.ok) {
      for (const session of listed.sessions) if (session.label.startsWith(`e2e-${suffix}-`)) owned.add(session.sessionId);
    } else {
      failures.push(`could not list sessions (${listed.reason}); sessions labelled e2e-${suffix}-* may remain`);
    }
    failures.push(...await destroySessions(cli, [...owned]));
    let snapshotWriters: string[] = [];
    // Detached snapshot writers must finish before their sandbox and private CLI build go away.
    try {
      await until(() => {
        const processes = execFileSync("ps", ["-axo", "command="], { encoding: "utf8", timeout: 5000, maxBuffer: 4 * 1024 * 1024 });
        snapshotWriters = processes.split("\n").filter((line) => line.includes(" snapshot save ") && line.includes(`${home}/projects/`));
        return snapshotWriters.length === 0 ? true : undefined;
      }, 30_000, "this sandbox's snapshot writers to exit");
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
    if (failures.length === 0) {
      rmSync(home, { recursive: true, force: true });
      return;
    }
    // C20: a cleanup that cannot be verified fails the suite and keeps what the owner needs to finish it.
    writeFileSync(join(home, "RECOVERY.json"), JSON.stringify({ server, prefix: `e2e-${suffix}-`, sessions: [...owned], candidate: dist, snapshotWriters, failures, hint: `rex -S '${server}' kill <session>` }, null, 2) + "\n");
    throw new Error(`rex-cli e2e: cleanup not verified; sandbox kept at ${home} (see RECOVERY.json):\n${failures.join("\n")}`);
  }, 120_000); // a dozen kills plus the absence poll exceed vitest's 10 s hook default on a loaded machine

  it("prerequisites are present", (ctx) => {
    if (!harness.gate(ctx)) return;
    expect(prereq).toBeNull();
    expect(existsSync(dist)).toBe(true);
  });

  it("C1-C8: launch, status, inspect, focus, title, switch, dry run and flags on a switch", { timeout: 180_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const one = name("one");
    const two = name("two");

    // C1 launch.
    const launch = summon([one]);
    expect(launch.status, launch.out).toBe(0);
    const record = launched(one);
    expect(record.backend).toBe("rex");
    expect(record.panes).toEqual(PANES);
    const sessionId = record.rex!.sessionId;
    const launchId = record.launchId!;
    expect(record.rex!.server).toBe(server);
    const viewed = viewSession(cli, sessionId);
    expect(viewed.ok && viewed.view.label, viewed.ok ? "" : `session.view failed: ${viewed.reason}`).toBe(one);
    expect(viewed.ok && viewed.view.windows[0]!.label).toBe(`[${one}]`);
    await until(() => (PANES.every((pane) => launchFiles(one, launchId).includes(`${launchId}.pane.${pane}`)) ? true : undefined), 8000, "the four pane files");

    // C2 status --once: one active; a registered project that was never launched has no record and reads
    // `stopped` with its directory (guide §4 F5: `unknown` is reserved for a liveness that could not be read).
    const status = summon(["status", "--once"]);
    expect(status.status, status.out).toBe(0);
    contains(rowOf(status.stdout, one), /active/);
    contains(rowOf(status.stdout, two), /stopped\s+—\s+\//);

    // C3 inspect, text and JSON.
    const inspect = summon(["inspect", one]);
    expect(inspect.status, inspect.out).toBe(0);
    contains(inspect.stdout, `${one}: active (available, Rex)`);
    // Block id instead of a terminal id, the shell's pid from the server, and the tty never available under Rex.
    const editorLine = inspect.stdout.split("\n").find((line) => line.trim().startsWith("editor ")) ?? "";
    expect(editorLine.trim().split(/\s+/).slice(0, 5), editorLine).toEqual(["editor", record.rex!.rootBlockId, "PID", expect.stringMatching(/^\d+$/), "UNAVAILABLE"]);
    const inspected = JSON.parse(summon(["inspect", one, "--json"]).stdout) as { backend: string; panes: Array<{ name: string; blockId?: string }> };
    expect(inspected.backend).toBe("rex");
    expect(inspected.panes.map((p) => p.name)).toEqual(PANES);
    expect(inspected.panes.find((p) => p.name === "editor")?.blockId).toBe(record.rex!.rootBlockId);
    for (const pane of inspected.panes) expect(pane.blockId, pane.name).toMatch(/^block:/);

    // C4 focus a pane: the server's `focused_block_id` moves to that pane's block and back; an unknown pane name exits 2.
    const blockOf = new Map(record.rex!.blocks.map((b) => [b.name, b.blockId]));
    const focused = summon(["focus", one, "sidebar"]);
    expect(focused.status, focused.out).toBe(0);
    expect(focusedBlock(sessionId)).toBe(blockOf.get("sidebar"));
    const refocused = summon(["focus", one, "editor"]);
    expect(refocused.status, refocused.out).toBe(0);
    expect(focusedBlock(sessionId)).toBe(record.rex!.rootBlockId);
    const missing = summon(["focus", one, "nope"]);
    expect(missing.status, missing.out).toBe(2);
    contains(missing.stderr, `Unknown pane. Valid panes: editor, sidebar, right-1, shell. Run summon inspect ${one}.`);

    // C5 title: window label by default, a block label for a pane; reset restores both.
    expect(summon(["title", one, "--set", "Spell book"]).status).toBe(0);
    expect(windowLabel(sessionId)).toBe("Spell book");
    const read = summon(["title", one]);
    expect(read.status, read.out).toBe(0);
    contains(read.stdout, "Spell book");
    expect(summon(["title", one, "--reset"]).status).toBe(0);
    expect(windowLabel(sessionId)).toBe(`[${one}]`);
    expect(summon(["title", one, "sidebar", "--set", "Grimoire"]).status).toBe(0);
    expect(blockLabels(sessionId).has("Grimoire")).toBe(true);
    expect(summon(["title", one, "sidebar", "--reset"]).status).toBe(0);
    expect(blockLabels(sessionId).has("sidebar · sleep 300")).toBe(true);
    expect(blockLabels(sessionId).has("Grimoire")).toBe(false);

    // C6 relaunch switches; nothing new.
    const again = summon([one]);
    expect(again.status, again.out).toBe(0);
    expect(again.stderr).toContain(`Workspace [${one}] is already running in Rex; switched to it (use --new-window for a fresh one)`);
    expect(readRecord(one)!.launchId).toBe(launchId);
    expect(ownSessions(one)).toBe(1);

    // C7 dry run: the switch a real run makes, previewed (R2 K2); with --new-window the request. No mutation
    // (revision and focused block unchanged; the app's selection is not readable through the API and stays a
    // visual check, guide M1.3).
    const before = viewSession(cli, sessionId);
    const focusBefore = focusedBlock(sessionId);
    const preview = summon([one, "--dry-run"]);
    expect(preview.status, preview.out).toBe(0);
    contains(preview.stdout, `-- summon dry-run: a real run switches to [${one}] and launches nothing`);
    contains(preview.stdout, "-- Backend: rex");
    contains(preview.stdout, `-- Session: ${sessionId} (use --new-window for a fresh one)`);
    expect(preview.stdout).not.toContain('"initial_windows"');
    const dry = summon([one, "--new-window", "--dry-run"]);
    expect(dry.status, dry.out).toBe(0);
    contains(dry.stdout, "-- Backend: rex");
    contains(dry.stdout, '"initial_windows"');
    const after = viewSession(cli, sessionId);
    expect(after.ok && before.ok && after.view.revision).toBe(before.ok ? before.view.revision : -1);
    expect(focusedBlock(sessionId)).toBe(focusBefore);
    expect(readRecord(one)!.launchId).toBe(launchId);

    // C8 flags Rex cannot honor on a switch: nothing is created, so nothing is printed (guide §4 F7);
    // the notices of a creation are checked in C15.
    const flagged = summon([one, "--maximize", "--float", "--fullscreen", "--font-size", "14"]);
    expect(flagged.status, flagged.out).toBe(0);
    contains(flagged.stderr, "switched to it");
    expect(flagged.stderr).not.toContain("Rex cannot honor");
    expect(readRecord(one)!.launchId).toBe(launchId);
  });

  it("C9-C11: clean refuses a live session; a kill outside Summon fires the trap, which saves the snapshot itself; the next read reconciles", { timeout: 120_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const one = name("one");
    const record = requireRecord(one);
    const sessionId = record.rex!.sessionId;
    const launchId = record.launchId!;

    // C9 refuse with panes alive.
    const refused = summon(["clean", one]);
    expect(refused.status, refused.out).toBe(2);
    // Pane names come in builder order (paneOrder), not display order.
    contains(refused.stderr, `[${one}] still has live panes (editor, right-1, shell, sidebar); not cleaned. Close them or run rex kill ${sessionId} yourself.`);
    expect(sessionExists(sessionId)).toBe(true);

    // C10a the trap: `rex kill` ends the root shell, whose EXIT trap saves the snapshot and removes the liveness
    // markers before any Summon reader runs. A wrong `summon` is first on the panes' PATH (badbin): the trap must
    // reach the binary that created the launch (guide §4 F4), so the snapshot appears and badbin is never called.
    expect(existsSync(snapshotOf(one))).toBe(false);
    // Positive control: what the root pane's shell resolves `summon` to. It is never the candidate (the candidate
    // is a private build, not a `summon` on any PATH), so a trap that used the name would run another Summon or
    // the shim (a login zsh's path_helper puts /etc/paths ahead of `env.PATH`, so a global `summon` may come
    // first and the shim is a fallback). The interrupt ends the editor's `sleep`; the typed line runs at the
    // prompt that follows (the interrupt flushes pending input, so the line goes in a second write). The file
    // is read only once it has content (`>>` creates it before the write lands).
    await typeInto(sessionId, record.rex!.rootBlockId, "\u0003");
    await sleep(1000);
    await typeInto(sessionId, record.rex!.rootBlockId, `functions __summon_cleanup > "$HOME/trap-command.log"; command -v summon >> "$HOME/which.log"; printf 'done\\n' >> "$HOME/which.log"\n`);
    const which = await until(() => {
      const file = join(home, "which.log");
      if (!existsSync(file)) return undefined;
      const lines = readFileSync(file, "utf8").split("\n");
      return lines.includes("done") ? lines[0]! : undefined;
    }, 8000, "the pane's command -v summon");
    expect(readFileSync(join(home, "trap-command.log"), "utf8")).toContain(dist);
    expect(which, "the pane resolves summon to some binary").toMatch(/^\//);
    const resolved = (() => { try { return realpathSync(which); } catch { return which; } })();
    expect(resolved).not.toBe(realpathSync(dist));
    expect(resolved.startsWith(root), `${which} resolves to ${resolved}, inside the candidate's tree`).toBe(false);
    // ...and that Summon, given the trap's exact command line under a scratch home, writes no snapshot there:
    // so a trap that called `summon` by name could not have produced the file the assertion below finds.
    const scratch = join(home, "scratch-home");
    mkdirSync(scratch, { recursive: true });
    const other = spawnSync(which, ["snapshot", "save", "--dir", projectDir("one"), "--project", one, "--layout", "default", "--launch", launchId], { env: { ...childEnv(), HOME: scratch }, encoding: "utf8", timeout: 30_000 });
    expect(existsSync(join(scratch, ".config", "summon", "snapshots", `${one}.json`)), `${which} wrote the snapshot (status ${other.status}): ${other.stdout}${other.stderr}`).toBe(false);
    console.log(`C10a: the root pane resolves summon to ${which}${resolved !== which ? ` (${resolved})` : ""}; with the trap's flags it exited ${other.status} and wrote nothing`);
    // A slow Git status must outlive Rex's terminal teardown, not depend on machine load. Git asks this hook twice (its
    // versions 2 and 1), 3 s in all: past Summon's 5 s limit for one Git command nothing would be saved.
    const slowMonitor = join(home, "slow-fsmonitor.sh");
    writeFileSync(slowMonitor, "#!/bin/sh\nsleep 1.5\nexit 1\n");
    chmodSync(slowMonitor, 0o755);
    writeFileSync(join(projectDir("one"), "unsaved.txt"), "");
    execFileSync("git", ["-C", projectDir("one"), "config", "core.fsmonitor", slowMonitor], { env: childEnv() });
    await killConfirmed(sessionId);
    await until(() => (existsSync(snapshotOf(one)) && !launchFiles(one, launchId).some((f) => f.endsWith(".pid") || f.endsWith(".active")) ? true : undefined), 8000, "the trap's snapshot and marker removal");
    const snapshot = JSON.parse(readFileSync(snapshotOf(one), "utf8")) as { project?: string; directory?: string; layout?: string; git?: { dirty?: string[] } };
    expect(snapshot.project).toBe(one);
    expect(snapshot.git?.dirty, "the slow status was read to its end").toContain("unsaved.txt");
    expect(snapshot.directory).toBe(projectDir("one"));
    // The label the launch hands the trap: the CLI `--layout` value, else `default` (both backends; the config's `pair` is not named).
    expect(snapshot.layout).toBe("default");
    expect(existsSync(badbinLog()), existsSync(badbinLog()) ? readFileSync(badbinLog(), "utf8") : "").toBe(false);

    // C10b one status read reconciles the ended launch (it re-saves the snapshot and reports it).
    const status = summon(["status", "--once"]);
    expect(status.status, status.out).toBe(0);
    contains(rowOf(status.stdout, one), /stopped/);
    contains(rowOf(status.stdout, one), "Rex session no longer exists");
    // `--once` prints the reconciliation notice under the row, on stdout.
    contains(status.stdout, "note: workspace ended outside Summon; snapshot saved ");
    expect(readRecord(one)!.endedAt).toBeDefined();
    expect(launchFiles(one, launchId)).toEqual([]);
    const second = summon(["status", "--once"]);
    expect(second.out).not.toContain("workspace ended outside Summon");

    // C11 clean after the session is gone.
    const cleaned = summon(["clean", one]);
    expect(cleaned.status, cleaned.out).toBe(0);
    expect(cleaned.stdout).toContain(`Rex session for [${one}] is already gone; nothing to close.`);
  });

  it("C12: a workspace whose shells all exit ends (destroyed, or left empty and closed by clean); a real empty session is closed by clean", { timeout: 120_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const two = name("two");
    expect(summon([two]).status).toBe(0);
    const launch = launched(two);
    const sessionId = launch.rex!.sessionId;
    const blocks = liveBlocks(sessionId) ?? [];
    expect(blocks).toHaveLength(4);
    // Observed on Rex 0.0.1793131181-gdd9a20 (guide §4 F6): when every shell of a session shown in the app exits,
    // the session is usually destroyed within a few seconds, and sometimes stays as an empty session. Both are
    // legitimate ends; the read must report the one that happened. This branch is disjunctive on purpose: the
    // empty-session path is pinned unconditionally below (C12b). The interrupt flushes pending input, so "exit"
    // goes in a second write.
    const foregroundName = (blockId: string): string => {
      const result = cli.call("block-call", ["block", "call", "-s", sessionId, "-b", blockId, "process"]);
      const json = result.ok ? result.json as { foreground?: { name?: string } } : undefined;
      return typeof json?.foreground?.name === "string" ? basename(json.foreground.name) : "";
    };
    const shellBlock = launch.rex!.blocks.find((block) => block.name === "shell")!.blockId;
    await until(() => blocks.every((id) => foregroundName(id) === (id === shellBlock ? "zsh" : "sleep")) ? true : undefined, 8000, "the pane commands to start");
    for (const blockId of blocks) await typeInto(sessionId, blockId, "\u0003");
    await until(() => blocks.every((id) => foregroundName(id) === "zsh") ? true : undefined, 8000, "the interrupted commands to return to their shells");
    for (const blockId of blocks) await typeInto(sessionId, blockId, "exit\n");
    await until(() => noLiveBlocks(sessionId), 10_000, "every shell to exit");
    let destroyed = false;
    try {
      await until(() => (sessionExists(sessionId) ? undefined : true), 5000, "destruction");
      destroyed = true;
    } catch { /* the session stayed, empty */ }
    const status = summon(["status", "--once"]);
    contains(rowOf(status.stdout, two), /stopped/);
    if (destroyed) {
      contains(rowOf(status.stdout, two), "Rex session no longer exists");
      contains(status.stdout, "note: workspace ended outside Summon");
    } else {
      contains(rowOf(status.stdout, two), "empty Rex session remains");
      const closed = summon(["clean", two]);
      expect(closed.status, closed.out).toBe(0);
      contains(closed.stdout, `Closed empty Rex session [${two}] (${sessionId}).`);
      expect(sessionExists(sessionId)).toBe(false);
    }
    expect(readRecord(two)!.endedAt).toBeDefined();

    // An empty session does exist when no app shows it: a session whose only program exited. Point the
    // record at one (same shape as the record a launch wrote) to exercise the P17 close on a real server.
    // `--shell none` starts the program directly (no login shell startup in the way); it exits at once.
    const made = execFileSync(binary, ["-S", server, "--autostart=false", "new", `${two}-empty`, "--json", "--shell", "none", "--", "/bin/sh", "-c", "exit 0"], { encoding: "utf8", timeout: 15_000 });
    const json = JSON.parse(made) as { session_id: string; initial_windows: Array<{ window_id: string; block_ids: string[] }> };
    const emptyId = json.session_id;
    owned.add(emptyId);
    await until(() => noLiveBlocks(emptyId), 15_000, "the probe program to exit");
    expect(sessionExists(emptyId)).toBe(true);
    const rootBlockId = json.initial_windows[0]!.block_ids[0]!;
    const rex = { ...launch.rex!, sessionId: emptyId, windowId: json.initial_windows[0]!.window_id, rootBlockId, blocks: [{ name: "editor", blockId: rootBlockId, label: "editor" }] };
    writeRecord(two, { ...launch, panes: ["editor"], endedAt: undefined, rex });
    const empty = summon(["status", "--once"]);
    contains(rowOf(empty.stdout, two), /stopped/);
    contains(rowOf(empty.stdout, two), "empty Rex session remains");
    // The read marks the record ended (the session is empty); the close itself is clean's job.
    expect(readRecord(two)!.endedAt).toBeDefined();
    const cleaned = summon(["clean", two]);
    expect(cleaned.status, cleaned.out).toBe(0);
    contains(cleaned.stdout, `Closed empty Rex session [${two}] (${emptyId}). Rex has no conditional destroy: anything added to it after the check was closed with it.`);
    expect(sessionExists(emptyId)).toBe(false);
  });

  it("C13-C14: --new-window leaves an earlier session for the orphan review; an unconfirmed launch is printed with its rm line", { timeout: 180_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const three = name("three");
    expect(summon([three]).status).toBe(0);
    const first = launched(three).rex!.sessionId;
    const fresh = summon([three, "--new-window"]);
    expect(fresh.status, fresh.out).toBe(0);
    expect(fresh.stderr).toContain(`Rex shows [${three}] in the current window; --new-window opens a new session, not a new window`);
    const second = launched(three).rex!.sessionId;
    expect(second).not.toBe(first);
    expect(sessionExists(first)).toBe(true);

    // C13 the earlier session still has blocks: named, not touched.
    const review = summon(["clean", "--orphans", three]);
    expect(review.status, review.out).toBe(0);
    expect(review.out).toContain(`Rex session ${first} still has 4 blocks; close it yourself with: rex -S '${server}' kill ${first}`);
    expect(sessionExists(first)).toBe(true);
    await killConfirmed(first);
    const removed = summon(["clean", "--orphans", three]);
    expect(removed.status, removed.out).toBe(0);
    // Adoption runs before the review (clean.ts) and, with a live current record, removes the files of a launch
    // whose session is gone itself; the review then has nothing left to report.
    contains(removed.out, "removed the files of earlier launch ");
    contains(removed.out, " (its Rex session is gone)");
    contains(removed.out, `No earlier launches of [${three}] left to review.`);

    // C14 a manifest that never confirmed its session: printed with the exact rm line, kept.
    const launchId = randomUUID();
    const manifestPath = join(launchesDirOf(three), `${launchId}.json`);
    writeFileSync(manifestPath, JSON.stringify({
      version: 1, launchId, project: three, directory: projectDir("three"), layout: "pair",
      panes: PANES, paneOrder: PANES, blockLabels: {}, backend: "rex", server, startedAt: new Date().toISOString(),
    }, null, 2) + "\n");
    const unconfirmed = summon(["clean", "--orphans", three]);
    expect(unconfirmed.status, unconfirmed.out).toBe(0);
    contains(unconfirmed.out, `launch ${launchId} of [${three}]`);
    expect(unconfirmed.out).toContain("never confirmed its session; left in place as evidence.");
    const rmLine = unconfirmed.out.split("\n").find((line) => line.includes("rm -f"))!;
    expect(rmLine).toMatch(/^\s*rm -f '[^']*'$/);
    expect(rmLine).toContain(basename(manifestPath));
    expect(existsSync(manifestPath)).toBe(true);
    expect(sessionExists(second)).toBe(true);
  });

  it("C8 and C15: flag notices on a creation; a record whose server is unreachable is unknown and only --new-window replaces it", { timeout: 120_000 }, (ctx) => {
    if (!harness.gate(ctx)) return;
    const four = name("four");
    // C8 (creation path): one notice per flag Rex cannot honor, and the launch continues.
    const created = summon([four, "--maximize", "--float", "--fullscreen", "--font-size", "14"]);
    expect(created.status, created.out).toBe(0);
    for (const flag of ["maximize", "float", "fullscreen", "font-size"]) contains(created.stderr, `Rex cannot honor ${flag}; ignored`);
    const record = launched(four);
    const first = record.rex!.sessionId;
    writeRecord(four, { ...record, rex: { ...record.rex!, server: DEAD_SERVER } });
    const status = summon(["status", "--once"]);
    contains(rowOf(status.stdout, four), /unknown/);
    const focus = summon(["focus", four]);
    expect(focus.status, focus.out).toBe(2);
    contains(focus.stderr, `[${four}] could not be verified`);
    const launch = summon([four]);
    expect(launch.status, launch.out).toBe(2);
    contains(launch.stderr, "could not be verified");
    expect(readRecord(four)!.rex!.sessionId).toBe(first);
    const replaced = summon([four, "--new-window"]);
    expect(replaced.status, replaced.out).toBe(0);
    const after = launched(four);
    expect(after.rex!.sessionId).not.toBe(first);
    expect(after.rex!.server).toBe(server);
    expect(sessionExists(after.rex!.sessionId)).toBe(true);
  });

  it("C16: a named session creates one Rex session per project and a dry run creates none", { timeout: 180_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const one = name("one");
    const two = name("two");
    expect(summon(["session", "add", "trio", one, two]).status).toBe(0);
    // Precondition, independent of what earlier scenarios left: neither project has a live session, so the
    // named session must create one per project (a live one would be switched to instead).
    for (const project of [one, two]) for (const id of sessionsLabelled(project)) await killConfirmed(id);
    expect(summon(["status", "--once"]).status).toBe(0);
    for (const project of [one, two]) expect(readRecord(project)?.endedAt ?? "no record", project).toBeTruthy();
    const before = { one: sessionsLabelled(one), two: sessionsLabelled(two) };
    expect(before).toEqual({ one: [], two: [] });
    const dry = summon(["session", "trio", "--dry-run"]);
    expect(dry.status, dry.out).toBe(0);
    expect(dry.stdout.split("-- Backend: rex")).toHaveLength(3);
    expect({ one: sessionsLabelled(one), two: sessionsLabelled(two) }).toEqual(before);
    const run = summon(["session", "trio"]);
    expect(run.status, run.out).toBe(0);
    contains(run.stdout, `[1/2] Launched ${one}`);
    contains(run.stdout, `[2/2] Launched ${two}`);
    for (const [project, earlier] of [[one, before.one], [two, before.two]] as const) {
      const record = launched(project);
      expect(record.backend).toBe("rex");
      expect(record.endedAt).toBeUndefined();
      expect(sessionsLabelled(project).filter((id) => !earlier.includes(id))).toEqual([record.rex!.sessionId]);
    }
    // Which session the app shows at the end (the first one, plan P11) is not readable through the API
    // (`client.inspect` lists attached sessions, not the shown one): guide M7.1 checks it by eye.
  });

  it("C17: doctor reports the Rex section from a Rex shell", { timeout: 60_000 }, (ctx) => {
    if (!harness.gate(ctx)) return;
    // The doctor report is written to stdout; its exit code reflects unrelated checks (ports, commands).
    // The app client line needs a labelled app (the prerequisite check only needs a connected one).
    const doctor = summon(["doctor"]);
    contains(doctor.stdout, "Checking Rex...");
    contains(doctor.stdout, `Rex CLI found at ${binary}`);
    contains(doctor.stdout, `Rex server reachable at ${server}`);
    expect(doctor.stdout).toMatch(/app client client:\S+ .* connected/);
    contains(doctor.stdout, "this shell launches in rex");
  });

  it("C18: the detection table through --dry-run", { timeout: 120_000 }, (ctx) => {
    if (!harness.gate(ctx)) return;
    const one = name("one");
    const backendOf = (env: Record<string, string | undefined>) => {
      const run = summon([one, "--dry-run"], { env });
      expect(run.status, run.out).toBe(0);
      return run.stdout.split("\n").find((line) => line.startsWith("-- Backend:"));
    };
    // Rows 3 and 5 fall through to Ghostty only when it is installed (else Rex, whose CLI is present).
    const fallback = ghosttyInstalled ? "-- Backend: ghostty" : "-- Backend: rex";
    expect(backendOf({ TERM_PROGRAM: "rex" })).toBe("-- Backend: rex");
    expect(backendOf({ TERM_PROGRAM: "ghostty" })).toBe("-- Backend: ghostty");
    expect(backendOf({ TERM_PROGRAM: "iTerm.app" })).toBe(fallback);
    expect(backendOf({ TERM_PROGRAM: undefined })).toBe("-- Backend: rex");
    expect(backendOf({ TERM_PROGRAM: undefined, REX_SERVER: DEAD_SERVER })).toBe(fallback);
  });

  it("C21: a lost session.create answer is recovered from the panes' own files, within the launch or on the next read, without a duplicate", { timeout: 180_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const six = name("six");
    const seven = name("seven");

    // C21a the answer is withheld but the panes start promptly: the launch confirms the session through the
    // root pane's file (token) and maps the panes from their files; a pane whose file was late is filled in
    // by the next read. One session, the launch of the one manifest.
    const prompt = summon([six], { env: withheldAnswer() });
    if (prompt.status === 0) {
      contains(prompt.stdout, `Workspace [${six}] created in Rex.`);
    } else {
      // A loaded server can answer the confirming session.view after Summon's 8 s read timeout (observed at a
      // 15-minute load of 34, 2026-10-31). The launch then takes the documented unknown path: nothing recorded,
      // the session named; the next launch adopts it. Only that cause is accepted here.
      contains(prompt.stderr, /session\.view failed: .*timed out/);
      expect(readRecord(six)).toBeNull();
      const adopted = summon([six]);
      expect(adopted.status, adopted.out).toBe(0);
    }
    expect(readFileSync(rexShimLog(), "utf8").trim().split("\n")).toHaveLength(1);
    const six1 = launched(six);
    expect(sessionsLabelled(six)).toEqual([six1.rex!.sessionId]);
    const manifests = readdirSync(launchesDirOf(six)).filter((f) => f.endsWith(".json"));
    expect(manifests).toEqual([`${six1.launchId}.json`]);
    const read = summon(["status", "--once"]);
    contains(rowOf(read.stdout, six), /active/);
    const inspected = JSON.parse(summon(["inspect", six, "--json"]).stdout) as { panes: Array<{ name: string; blockId?: string }> };
    expect(inspected.panes.map((p) => p.name)).toEqual(PANES);
    for (const pane of inspected.panes) expect(pane.blockId, `${pane.name} mapped`).toMatch(/^block:/);
    expect(new Set(inspected.panes.map((p) => p.blockId))).toEqual(new Set(liveBlocks(six1.rex!.sessionId)));

    // C21b the answer is withheld and every pane's zsh is slow (ZDOTDIR with a gated .zshenv longer than
    // the 8 s token wait): the launch ends with the unknown outcome, names the session that appeared and
    // records nothing. Once the panes have written their files the next `summon <p>` adopts that session
    // (manifest plus pane files, plan P13) and switches to it: one session, no duplicate.
    const slowZdot = join(home, "slow-zdot");
    mkdirSync(slowZdot);
    const gate = join(slowZdot, "hold");
    writeFileSync(gate, "");
    writeFileSync(join(slowZdot, ".zshenv"), 'while [[ -e "$ZDOTDIR/hold" ]]; do sleep 0.2; done\n');
    const interrupted = [seven, "--env", `ZDOTDIR=${slowZdot}`];
    let lost;
    try {
      lost = summon(interrupted, { env: withheldAnswer() });
      expect(lost.status, lost.out).toBe(1);
      const pending = sessionsLabelled(seven);
      for (const id of pending) owned.add(id);
      expect(pending).toHaveLength(1);
      const retry = summon(interrupted, { env: withheldAnswer() });
      const remaining = sessionsLabelled(seven);
      for (const id of remaining) owned.add(id);
      expect(retry.status, retry.out).toBe(2);
      contains(retry.stderr, "summon status --once");
      expect(remaining).toEqual(pending);
    } finally {
      rmSync(gate, { force: true });
    }
    const appeared = sessionsLabelled(seven);
    expect(appeared).toHaveLength(1);
    owned.add(appeared[0]!);
    contains(lost.stderr, `Rex did not confirm the workspace (rex exited with status 1; no pane file confirmed the session within 8 s). Request `);
    contains(lost.stderr, `Sessions that appeared meanwhile: ${appeared[0]}. Check the Rex picker for [${seven}]. Wait for startup, run summon status --once and retry after confirmation.`);
    expect(readRecord(seven)).toBeNull();
    const manifestId = readdirSync(launchesDirOf(seven)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
    expect(manifestId).toHaveLength(1);
    await until(() => (PANES.every((pane) => launchFiles(seven, manifestId[0]!).includes(`${manifestId[0]}.pane.${pane}`)) ? true : undefined), 20_000, "the slow panes' files");
    const adopted = summon([seven]);
    expect(adopted.status, adopted.out).toBe(0);
    contains(adopted.stderr, `Workspace [${seven}] is already running in Rex; switched to it`);
    const record = launched(seven);
    expect(record.launchId).toBe(manifestId[0]);
    expect(record.rex!.sessionId).toBe(appeared[0]);
    expect(record.rex!.blocks.map((b) => b.name).sort()).toEqual([...PANES].sort());
    expect(sessionsLabelled(seven)).toEqual(appeared);
    const status = summon(["status", "--once"]);
    contains(rowOf(status.stdout, seven), /active/);
  });

  it("C22: environment values and a quoted path reach the panes literally, a tree pane starts in its own directory, and a warm cache follows config changes", { timeout: 120_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const five = name("five");
    const dir = projectDir("five");
    // Every pane's zsh logs the value and its working directory while reading .zshenv, before any typed input.
    const zdot = join(home, "zdot");
    mkdirSync(zdot);
    const log = join(zdot, "startup.log");
    writeFileSync(join(zdot, ".zshenv"), `print -r -- "$SPELL|$PWD" >> ${JSON.stringify(log)}\n`);
    const launch = summon([five, "--layout", "cwdtree", "--env", `ZDOTDIR=${zdot}`]);
    expect(launch.status, launch.out).toBe(0);
    const record = launched(five);
    expect(record.panes).toEqual(["editor", "worker"]);
    const lines = await until(() => {
      if (!existsSync(log)) return undefined;
      const seen = readFileSync(log, "utf8").trim().split("\n");
      return seen.length >= 2 ? seen : undefined;
    }, 10_000, "two startup lines");
    await sleep(1000); // a third line would mean a pane started twice
    expect(readFileSync(log, "utf8").trim().split("\n")).toHaveLength(2);
    // The pane starts in the configured directory as written (Rex sets the block's cwd; zsh reports it as given).
    expect(new Set(lines)).toEqual(new Set([`${SPELL}|${dir}`, `${SPELL}|${join(dir, "api")}`]));
    expect(blockLabels(record.rex!.sessionId).has("editor · sleep 300")).toBe(true);

    // No persistent cache since PE-M1: nothing writes cache.json, and a config change and a registry change are
    // seen by the next read.
    const cacheFile = join(home, ".config", "summon", "cache.json");
    expect(summon(["list"]).status).toBe(0);
    expect(summon([five, "--dry-run"]).status).toBe(0);
    expect(existsSync(cacheFile)).toBe(false);
    expect(summon(["set", "editor", "sleep 301"]).status).toBe(0);
    // "one" is running (C16): --new-window previews the request instead of the switch (R2 K2).
    const dry = summon([name("one"), "--new-window", "--dry-run"]);
    expect(dry.status, dry.out).toBe(0);
    contains(dry.stdout, "editor · sleep 301");
    expect(dry.stdout).not.toContain("editor · sleep 300");
    expect(summon(["set", "editor", "sleep 300"]).status).toBe(0);
    const nine = name("nine");
    mkdirSync(join(home, "projects", nine));
    expect(summon(["add", nine, join(home, "projects", nine)]).status).toBe(0);
    contains(summon(["list"]).stdout, nine);
  });

  it("C23: a background pane opens minimized with no key, keeps running, shows again on focus; background=false keeps it in the layout", { timeout: 240_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const ten = name("ten");

    // The dry run says what a launch would do and creates nothing.
    const dry = summon([ten, "--layout", "bgtree", "--dry-run"]);
    expect(dry.status, dry.out).toBe(0);
    contains(dry.stdout, "-- Minimized after create (float_block, set_layer_state): logs");
    contains(dry.stdout, "-- Keep one in the layout with pane.<name>.background=false");
    expect(sessionsLabelled(ten)).toEqual([]);

    // The log follower is in the command table: it opens minimized, and the launch says so.
    const launch = summon([ten, "--layout", "bgtree"]);
    expect(launch.status, launch.out).toBe(0);
    contains(launch.stdout, `Workspace [${ten}] created in Rex (minimized: logs; summon focus ${ten} logs shows one).`);
    const record = launched(ten);
    const sessionId = record.rex!.sessionId;
    const logs = record.rex!.blocks.find((b) => b.name === "logs")!.blockId;
    const layers = layersOf(sessionId);
    expect(layers.filter((l) => l.kind === "tiled").map((l) => l.blocks)).toEqual([[record.rex!.rootBlockId]]);
    expect(layers.filter((l) => l.kind === "floating")).toEqual([{ kind: "floating", state: "minimized", blocks: [logs] }]);

    // It keeps running while minimized: a line appended to the file reaches the block (the shell may need a while to start).
    const marker = `e2e-marker-${suffix}`;
    await until(() => {
      appendFileSync(join(home, "bg.log"), `${marker}\n`);
      return blockText(sessionId, logs).includes(marker) ? true : undefined;
    }, 60_000, "the followed line in the minimized block");
    contains(rowOf(summon(["status", "--once"]).stdout, ten), /active/);
    const inspected = JSON.parse(summon(["inspect", ten, "--json"]).stdout) as { panes: Array<{ name: string; availability?: string }> };
    expect(inspected.panes.map((p) => [p.name, p.availability])).toEqual([["editor", "available"], ["logs", "available"]]);

    // summon focus shows it again: the layer is back to normal.
    const focus = summon(["focus", ten, "logs"]);
    expect(focus.status, focus.out).toBe(0);
    expect(layersOf(sessionId).filter((l) => l.kind === "floating")).toEqual([{ kind: "floating", blocks: [logs] }]);

    // background=false keeps the same command in the layout (--new-window: the first session stays open for the teardown).
    const kept = summon([ten, "--layout", "bgkeep", "--new-window"]);
    expect(kept.status, kept.out).toBe(0);
    expect(kept.stdout).not.toContain("minimized:");
    const keptRecord = launched(ten);
    expect(keptRecord.rex!.sessionId).not.toBe(sessionId);
    const keptLayers = layersOf(keptRecord.rex!.sessionId);
    expect(keptLayers.filter((l) => l.kind === "floating")).toEqual([]);
    expect(keptLayers.find((l) => l.kind === "tiled")!.blocks).toHaveLength(2);
  });

  it("C24: a pane's dev server is a live port with its pane and process; another project's claim on it is a held conflict in ports, ports --json, inspect and doctor", { timeout: 180_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const holder = name("eleven");
    const claimant = name("twelve");
    // A free port below the ephemeral range: listen on 0 would give an ephemeral one, so probe a random one.
    const port = await freePort();
    for (const project of [holder, claimant]) mkdirSync(join(home, "projects", project), { recursive: true });
    writeFileSync(join(home, "projects", claimant, "package.json"), JSON.stringify({ scripts: { dev: `vite --port ${port}` } }));
    expect(summon(["add", holder, join(home, "projects", holder)]).status).toBe(0);
    expect(summon(["add", claimant, join(home, "projects", claimant)]).status).toBe(0);
    writeFileSync(join(home, ".config", "summon", "layouts", "porttree"), `tree=editor | server\npane.editor=sleep 300\npane.server=/usr/bin/python3 -m http.server ${port} --bind 127.0.0.1\n`);

    // The server pane opens minimized (python -m http.server is a background command): ports are read from it all the same.
    const launch = summon([holder, "--layout", "porttree"]);
    expect(launch.status, launch.out).toBe(0);
    const record = launched(holder);

    type PortsJson = { live: Array<{ port: number; project: string; pane: string; process: string | null; ephemeral: boolean }>; conflicts: Array<{ kind: string; port: number; holder?: string; claimants?: Array<{ project: string }> }> };
    // The pane's shell starts the server a moment after the launch; the server sees the port within a second of activity.
    const json = await until(() => {
      const read = JSON.parse(summon(["ports", "--json"]).stdout) as PortsJson;
      return read.live.some((l) => l.port === port && l.project === holder) ? read : undefined;
    }, 15_000, `port ${port} live in ${holder}`);
    const row = json.live.find((l) => l.port === port && l.project === holder)!;
    expect(row).toMatchObject({ pane: "server", ephemeral: false });
    expect(row.process ?? "", JSON.stringify(row)).toMatch(/^(Python|python3?(\.\d+)?)$/);
    expect(json.conflicts).toContainEqual(expect.objectContaining({ kind: "held", port, holder, claimants: [expect.objectContaining({ project: claimant })] }));

    const text = summon(["ports"]);
    expect(text.status, text.out).toBe(0);
    // The table cuts a project name at 16 characters; e2e-<4 hex>-twelve is 15, so the whole name shows.
    expect(claimant.length).toBeLessThanOrEqual(16);
    contains(text.stdout, new RegExp(`${port}\\s+${claimant}\\s+package\\.json.*held by ${holder}/server`));
    contains(text.stdout, `Port ${port} is held by ${holder}/server (${row.process}); ${claimant} (package.json) claims it`);

    const inspected = JSON.parse(summon(["inspect", holder, "--json"]).stdout) as { panes: Array<{ name: string; ports?: Array<{ port: number }> }> };
    expect(inspected.panes.find((p) => p.name === "server")!.ports!.map((p) => p.port)).toContain(port);
    expect(record.rex!.blocks.some((b) => b.name === "server")).toBe(true);

    // A held conflict is a failed check, so doctor exits 2 whatever its other checks find; the report is on stdout.
    const doctor = summon(["doctor"]);
    expect(doctor.status, doctor.out).toBe(2);
    const heldFail = doctor.stdout.split("\n").find((line) => line.includes(`Port ${port} is held by ${holder}/server (${row.process}); ${claimant} (package.json) claims it`));
    expect(heldFail, doctor.stdout).toMatch(/FAIL/);
  });

  it("C19: summon open <project> focuses a live workspace, launches a stopped or never-launched one, refuses an unknown one and names a mistyped project", { timeout: 180_000 }, async (ctx) => {
    if (!harness.gate(ctx)) return;
    const one = name("one");
    const two = name("two");
    const four = name("four");
    const eight = name("eight");
    const live = requireRecord(one);
    expect(live.endedAt).toBeUndefined();
    const opened = summon(["open", one]);
    expect(opened.status, opened.out).toBe(0);
    contains(opened.stdout, `Switched to [${one}]`);
    expect(opened.stdout).not.toContain("Select [");
    // The same through the alias.
    const switched = summon(["switch", one]);
    expect(switched.status, switched.out).toBe(0);
    contains(switched.stdout, `Switched to [${one}]`);
    // A stopped project (its session killed outside Summon and reconciled) is launched again with its flags.
    const ended = requireRecord(two);
    await killConfirmed(ended.rex!.sessionId);
    contains(rowOf(summon(["status", "--once"]).stdout, two), /stopped/);
    const relaunched = summon(["open", two, "--float"]);
    expect(relaunched.status, relaunched.out).toBe(0);
    contains(relaunched.stdout, `Workspace [${two}] created in Rex.`);
    contains(relaunched.stderr, "Rex cannot honor float; ignored");
    const fresh = launched(two);
    expect(fresh.launchId).not.toBe(ended.launchId);
    expect(fresh.endedAt).toBeUndefined();
    // A registered project that was never launched (no record) is launched too (guide §4 F5).
    expect(readRecord(eight)).toBeNull();
    const first = summon(["open", eight]);
    expect(first.status, first.out).toBe(0);
    contains(first.stdout, `Workspace [${eight}] created in Rex.`);
    expect(launched(eight).backend).toBe("rex");
    // A record whose server does not answer is unknown: refused with the reason, nothing launched.
    const record = requireRecord(four);
    // `four` has two sessions since C15 (the orphan of the dead-server record and its replacement): none is added.
    const fourBefore = sessionsLabelled(four);
    writeRecord(four, { ...record, rex: { ...record.rex!, server: DEAD_SERVER } });
    try {
      const refused = summon(["open", four]);
      expect(refused.status, refused.out).toBe(2);
      contains(refused.stderr, `[${four}] could not be verified`);
      expect(readRecord(four)!.rex!.sessionId).toBe(record.rex!.sessionId);
      expect(sessionsLabelled(four)).toEqual(fourBefore);
    } finally {
      writeRecord(four, record);
    }
    // A name that is not registered: exit 1 with the closest registered names.
    const typo = summon(["open", `e2e-${suffix}-on`]);
    expect(typo.status, typo.out).toBe(1);
    contains(typo.stderr, `"e2e-${suffix}-on" is not a registered project`);
    contains(typo.stderr, `Did you mean: ${one}`);
  });
});
