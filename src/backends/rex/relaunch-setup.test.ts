import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeFakeRex } from "../../fixtures/fake-rex.js";

// D6 (R4): a relaunch writes each restored pane's setup script under STATUS_DIR and the pane's shell writes its
// markers and receipt under "$HOME/.config/summon/status", so this file puts both in one private home.
const HOME = join(realpathSync(tmpdir()), `summon-relaunch-setup-${process.pid}`);
vi.mock("../../paths.js", () => ({
  STATUS_DIR: join(HOME, ".config", "summon", "status"),
  CONFIG_DIR: join(HOME, ".config", "summon"),
}));

const { buildSessionCreateRequest, paneSetupScript, paneStartupLines, startupPanes } = await import("./layout.js");
const { claimSetupLine, launchArtifactPaths, paneSetupInput, readLaunchManifest, removePaneSetup, writeLaunchManifest, writePaneSetup } = await import("../../launch-identity.js");
const { endPreviousLaunch, justStarted, planRelaunch, relaunchRestored, relaunchPreview } = await import("./relaunch.js");
const { withOwnedRecord } = await import("../../status-record.js");
const { planLayout, getPreset } = await import("../../layout.js");
const { parseTreeDSL, resolveTreeCommands, buildTreePlan } = await import("../../tree.js");
import type { SessionCreateInput, RexBlockNode, RexLayoutNode } from "./layout.js";

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const DIR = "/Users/me/code/chapa";

function input(partial: Partial<SessionCreateInput> = {}): SessionCreateInput {
  return {
    layout: { kind: "traditional", plan: planLayout({ editor: "vim", ...getPreset("pair") }) },
    targetDir: DIR, project: "chapa", launchId: ID, loginShell: "/bin/zsh",
    envVars: { API_TOKEN: "s3cr3t-value" }, starshipConfigPath: "/tmp/star ship.toml", onStop: "echo bye", layoutLabel: "pair",
    ...partial,
  };
}

function blocks(node: RexLayoutNode): RexBlockNode["block"][] {
  return "block" in node ? [node.block] : [...blocks(node.split.before), ...blocks(node.split.after)];
}

beforeEach(() => rmSync(HOME, { recursive: true, force: true }));
afterEach(() => rmSync(HOME, { recursive: true, force: true }));

describe("D6 pane startup lines (shared by session.create and the relaunch)", () => {
  it("the create request's startup scripts are exactly the unset line plus paneStartupLines, pane by pane", () => {
    const build = buildSessionCreateRequest(input());
    const panes = startupPanes(input());
    expect(panes.map((pane) => pane.name)).toEqual(build.paneOrder);
    blocks(build.request.initial_windows[0].layout).forEach((block, i) => {
      const value = block.options.command.find((arg) => arg.startsWith("SUMMON_REX_STARTUP_"))!;
      const script = value.slice(value.indexOf("=") + 1);
      expect(script).toBe([`unset SUMMON_REX_STARTUP_${ID.replaceAll("-", "_")}`, ...paneStartupLines(input(), panes[i]!, i === 0, false)].join("\n"));
    });
  });

  it("startupPanes follows paneOrder on a tree layout, with each pane's directory and command", () => {
    const resolved = resolveTreeCommands(parseTreeDSL("a | (b / c)"), new Map([["a", "vim"], ["b", "npm run dev"], ["c", ""]]), new Map([["b", "web"]]), DIR);
    const tree = input({ layout: { kind: "tree", plan: buildTreePlan(resolved, {}) } });
    expect(startupPanes(tree)).toEqual([
      { name: "a", cwd: DIR, command: "vim" },
      { name: "b", cwd: join(DIR, "web"), command: "npm run dev" },
      { name: "c", cwd: DIR, command: "" },
    ]);
    expect(startupPanes(tree).map((pane) => pane.name)).toEqual(buildSessionCreateRequest(tree).paneOrder);
  });
});

describe("D6 pane setup scripts (R4)", () => {
  const [root, other] = startupPanes(input());

  it("bash and zsh: removes itself, exports the workspace environment, then the pane's startup lines", () => {
    const script = paneSetupScript(input(), root!, true, false);
    const lines = script.trimEnd().split("\n");
    const file = launchArtifactPaths("chapa", ID).paneSetup("editor");
    expect(lines[0]).toBe(`command rm '${file}' 2>/dev/null || [ -e '${file}' ] || return 0`);
    expect(lines.slice(1, 6)).toEqual([
      "export SUMMON_WORKSPACE='1'",
      "export SUMMON_TAB_TITLE='chapa'",
      "export STARSHIP_CONFIG='/tmp/star ship.toml'",
      "export API_TOKEN='s3cr3t-value'",
      `export SUMMON_LAUNCH_ID='${ID}'`,
    ]);
    expect(lines.slice(6)).toEqual(paneStartupLines(input(), root!, true, false).flatMap((line) => line.split("\n")));
    expect(script.endsWith("\n")).toBe(true);
    // A non-root pane writes only its own receipt: no markers, no trap.
    const plain = paneSetupScript(input(), other!, false, false);
    expect(plain).not.toContain(".pid");
    expect(plain).not.toContain("__summon_cleanup");
    expect(plain).toContain(`${ID}.pane.${other!.name}`);
  });

  it("fish: set -gx exports, the fish bootstrap and trap forms (text only)", () => {
    const script = paneSetupScript(input(), root!, true, true);
    expect(script).toContain("set -gx API_TOKEN 's3cr3t-value'\n");
    expect(script).toContain('"$fish_pid"');
    expect(script).toContain("function __summon_cleanup --on-event fish_exit --on-signal HUP;");
    expect(script).toContain("begin\n");
  });

  it("the typed data clears the line, names only the per-pane file and holds no value or command", () => {
    const path = launchArtifactPaths("chapa", ID).paneSetup("editor");
    expect(paneSetupInput("chapa", ID, "editor")).toBe(`\u0015 [ -r '${path}' ] && . '${path}'\n`);
    expect(paneSetupInput("chapa", ID, "editor", true)).toBe(`\u0015 test -r '${path}'; and source '${path}'\n`);
    for (const fish of [false, true]) {
      const data = paneSetupInput("chapa", ID, "editor", fish);
      expect(data).not.toContain("s3cr3t-value");
      expect(data).not.toContain("vim");
      expect(Buffer.byteLength(data)).toBeLessThan(1024); // the canonical tty line limit (MAX_CANON), as for initial_input
    }
    expect(() => paneSetupInput("chapa", ID, "../x")).toThrow("Invalid pane name");
  });

  it("is written 0600 in the 0700 launch directory and removed by removePaneSetup", () => {
    writePaneSetup("chapa", ID, "editor", paneSetupScript(input(), root!, true, false));
    const paths = launchArtifactPaths("chapa", ID);
    expect(statSync(paths.dir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.paneSetup("editor")).mode & 0o777).toBe(0o600);
    removePaneSetup("chapa", ID, "editor");
    removePaneSetup("chapa", ID, "shell"); // a missing file is fine
    expect(existsSync(paths.paneSetup("editor"))).toBe(false);
  });

  for (const shell of [["bash", "--norc", "--noprofile", "-i"], ["zsh", "-f", "-i"]] as const) {
    const available = spawnSync(shell[0], ["-c", "exit 0"]).status === 0;
    it.skipIf(!available)(`${shell[0]}: the typed line restarts the root pane: environment, markers, receipt, command, trap`, () => {
      const project = join(HOME, "project");
      mkdirSync(project, { recursive: true });
      const relaunch = input({ targetDir: project, loginShell: `/bin/${shell[0]}`, onStop: undefined, layout: { kind: "traditional", plan: planLayout({ editor: 'printf "<%s>\\n" "$API_TOKEN" "$SUMMON_LAUNCH_ID" "$PWD"', ...getPreset("minimal") }) } });
      const pane = startupPanes(relaunch)[0]!;
      writePaneSetup("chapa", ID, pane.name, paneSetupScript(relaunch, pane, true, false));
      // A stub rex first on PATH: the receipt never asks a live server (REX_SESSION is set anyway).
      const bin = join(HOME, "stub-bin");
      mkdirSync(bin, { recursive: true });
      writeFakeRex(join(bin, "rex"), "process.exit(1);\n");
      const launches = join(HOME, ".config", "summon", "status", "chapa.launches");
      // stdin is a pipe here, not a terminal, so no line editor reads Ctrl+U: the test types the line after it. The
      // private-server E2E (src/e2e/rex-restore.test.ts) types the whole data into a real Rex pane.
      const data = paneSetupInput("chapa", ID, pane.name);
      expect(data.startsWith("\u0015")).toBe(true);
      const typed = data.slice(1);
      const after = `[ -f "${launches}/${ID}.pid" ] && echo pid-written; cat "${launches}/${ID}.pane.${pane.name}"; exit\n`;
      const result = spawnSync(shell[0], shell.slice(1), {
        input: typed + after,
        encoding: "utf-8", cwd: HOME, timeout: 20_000,
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME, TERM: "dumb", REX_SESSION: "session:test", REX_BLOCK: "block:test" },
      });
      expect(result.stdout, result.stderr).toContain(`<s3cr3t-value>\n<${ID}>\n<${project}>\n`);
      expect(result.stdout).toContain("pid-written");
      expect(result.stdout).toContain("session:test\nblock:test\n");
      expect(existsSync(launchArtifactPaths("chapa", ID).paneSetup(pane.name))).toBe(false);
      // The new trap ran at exit: the markers are gone, the receipt stays (the restored-session rule, R1).
      expect(existsSync(join(launches, `${ID}.pid`))).toBe(false);
      expect(existsSync(join(launches, `${ID}.active`))).toBe(false);
      expect(readFileSync(join(launches, `${ID}.pane.${pane.name}`), "utf8")).toBe("session:test\nblock:test\n");
    });
  }
});

describe("a line that the next restart takes back (review D6 of v2.3.11)", () => {
  it.each([["zsh", ["/bin/zsh", "-f"]], ["bash", ["/bin/bash", "--norc"]], ["sh", ["/bin/sh"]]])("%s: a script that the shell opened before its file went runs nothing", (_name, shell) => {
    mkdirSync(HOME, { recursive: true });
    const file = join(HOME, "setup.editor");
    const run = (first: string): string => {
      writeFileSync(file, `${first}${claimSetupLine(file, false)}\necho ran\n`);
      return spawnSync(shell[0]!, [...shell.slice(1), "-c", `. '${file}'; echo "after $?"`], { encoding: "utf8", timeout: 10_000 }).stdout;
    };
    expect(run("")).toBe("ran\nafter 0\n");
    expect(existsSync(file)).toBe(false);
    expect(run(`/bin/rm '${file}'\n`)).toBe("after 0\n"); // the file goes after the shell opened it
  });
});

describe("D6 relaunch: the panes it types into and records", () => {
  const SESSION = "session:0000aaaa-0000-0000-0000-000000000001";
  const block = (n: number) => `block:0000aaaa-0000-0000-0000-0000000000${n.toString().padStart(2, "0")}`;
  type Target = import("./relaunch.js").RelaunchTarget;

  function target(names: string[]): Target {
    const blocks = names.map((name, i) => ({ name, blockId: block(i + 1), label: name }));
    return {
      record: {
        project: "chapa", directory: DIR, pid: 1, startedAt: "2026-12-10T09:00:00.000Z", layout: "pair", panes: names, source: "summon", version: 1,
        launchId: "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f", backend: "rex",
        rex: { server: "unix:///tmp/rex.sock", hostId: "host-1", sessionId: SESSION, windowId: "window:0000aaaa-0000-0000-0000-000000000099", rootBlockId: block(1), blocks },
      },
      panes: blocks.map((b) => ({ block: b, program: "zsh", shell: true, fish: false })),
    };
  }

  function treeInput(dsl: string): SessionCreateInput {
    const commands = new Map([["editor", "vim"]]);
    if (dsl.includes("side")) commands.set("side", "sleep 60");
    if (dsl.includes("shell")) commands.set("shell", "");
    const tree = resolveTreeCommands(parseTreeDSL(dsl), commands, new Map(), DIR);
    return input({ layout: { kind: "tree", plan: buildTreePlan(tree, {}) } });
  }

  it("previews and types only layout panes, and both runs name the restored shell outside the layout", async () => {
    const layout = treeInput("editor");
    const restored = target(["editor", "side"]);
    const preview = relaunchPreview(restored, layout);
    expect(preview.headerLines).toContain(`-- Restart: Rex session ${SESSION} (restored); restarts editor`);
    const cli = fakeCli({});
    const result = await relaunchRestored(cli, restored, layout, ["editor"]);
    expect(cli.written).toEqual([block(1)]);
    expect(preview.notes).toEqual(["not in this layout: side; they stay at their shell prompt (summon chapa --new-window starts the new layout)"]);
    expect(result.notices).toEqual(preview.notes);
  });

  it("both runs name an outside program once and leave its block alone", async () => {
    const layout = treeInput("editor");
    const restored = target(["editor", "side"]);
    Object.assign(restored.panes[1]!, { shell: false, program: "claude" });
    const preview = relaunchPreview(restored, layout);
    const cli = fakeCli({});
    const result = await relaunchRestored(cli, restored, layout, ["editor"]);
    expect(preview.notes).toEqual(["not in this layout: side (claude); left as is (summon chapa --new-window starts the new layout)"]);
    expect(preview.headerLines.join("\n")).not.toContain("side");
    expect(result.notices).toEqual(preview.notes);
    expect(cli.written).toEqual([block(1)]);
  });

  it("both runs name a layout pane absent from the record, and the new record leaves it out", async () => {
    const layout = treeInput("editor | side");
    const restored = target(["editor"]);
    const preview = relaunchPreview(restored, layout);
    const cli = fakeCli({});
    const result = await relaunchRestored(cli, restored, layout, ["editor", "side"]);
    expect(result.panes).toEqual(["editor"]);
    expect(result.identity.blocks.map((b) => b.name)).toEqual(["editor"]);
    expect(cli.written).toEqual([block(1)]);
    expect(result.notices).toEqual(["not recorded for the restored session: side; summon chapa --new-window starts the full layout"]);
    expect(preview.notes).toEqual(result.notices);
  });

  it("names a closed pane and one whose program cannot be read as not restarted; one that runs a program is left", async () => {
    const layout = treeInput("editor | side");
    const run = async (live: string[], side: Answer) => {
      const cli = fakeCli({ [block(2)]: side });
      const decision = planRelaunch(cli, target(["editor", "side"]).record, live, undefined);
      if (!decision.ok) throw new Error(decision.reason);
      const preview = relaunchPreview(decision.target, layout);
      const result = await relaunchRestored(cli, decision.target, layout, ["editor", "side"]);
      // Its manifest names them before the first line, for a launch that adopts it after an interrupt (N7 of the v2.3.11 recheck).
      expect(readLaunchManifest("chapa", layout.launchId)?.notRestarted ?? []).toEqual(result.notRestarted);
      return { preview: preview.notes, notices: result.notices, notRestarted: result.notRestarted };
    };
    const closed = ["closed in the restored session: side; summon chapa --new-window starts the full layout"];
    expect(await run(["editor"], { ok: false, reason: "gone", outcome: "none" })).toEqual({ preview: closed, notices: closed, notRestarted: ["side"] });
    expect(await run(["editor", "side"], { ok: false, reason: "timed out", outcome: "none" })).toMatchObject({ notices: ["left as is: side (its program could not be read)"], notRestarted: ["side"] });
    expect(await run(["editor", "side"], { ok: true, json: { foreground: { pid: 9, name: "vim" } } })).toMatchObject({ notRestarted: [] });
  });

  it("takes back the line of an interrupted restart that no shell has read, and refuses while one runs", async () => {
    const EARLIER = "2e2e2e2e-2e2e-4e2e-8e2e-2e2e2e2e2e2e";
    const layout = treeInput("editor");
    const restored = target(["editor"]);
    const paths = launchArtifactPaths("chapa", EARLIER);
    const attempt = (startedAt: string): void => writeLaunchManifest({ version: 1, launchId: EARLIER, project: "chapa", directory: DIR, layout: "x", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: restored.record.rex.server, startedAt, restarts: SESSION });
    withOwnedRecord("chapa", "replace", () => restored.record);
    attempt(new Date().toISOString());
    const refused = fakeCli({});
    await expect(relaunchRestored(refused, restored, layout, ["editor"])).rejects.toThrow("an interrupted restart of [chapa] is running in its root pane. Run summon chapa again to switch to it.");
    expect(refused.written).toEqual([]);
    expect(existsSync(launchArtifactPaths("chapa", ID).manifest)).toBe(false);
    writeFileSync(paths.paneSetup("editor"), "");
    const result = await relaunchRestored(fakeCli({}), restored, layout, ["editor"]);
    expect(result.removed).toEqual([EARLIER]);
    expect([existsSync(paths.paneSetup("editor")), existsSync(paths.manifest)]).toEqual([false, false]);
  });

  it("a layout whose first pane is not the restored root cannot restart there: the dry run says so as the real run does", () => {
    const [root, other] = startupPanes(input()).map((pane) => pane.name);
    const swapped = target([other!, root!]);
    expect(() => relaunchPreview(swapped, input())).toThrow(`Workspace [chapa] was restored by Rex with root pane ${other}, but the layout now starts with ${root}. Run summon chapa --new-window for the new layout.`);
  });

  type Cli = import("./cli.js").RexCli;
  type Answer = { ok: true; json: unknown } | { ok: false; reason: string; outcome: "none" | "unknown" };
  /** A fake `RexCli`: `process` answers per block, `write` per block (default: written). */
  function fakeCli(processes: Record<string, Answer>, writes: Record<string, Answer> = {}, swallowRoot = false, present: () => number[] | undefined = () => [1, 2, 3, 4, 5, 6]): Cli & { written: string[] } {
    const written: string[] = [];
    return {
      binary: "/mock/rex", server: "unix:///tmp/rex.sock", written,
      call(op: string, argv: string[]) {
        if (op === "session-view") {
          const numbers = present();
          if (!numbers) return { ok: false, op, kind: "unreachable", outcome: "none", reason: "server stopped", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
          const json = { session_id: SESSION, label: "chapa", revision: 1, windows: [{ window_id: "window:0000aaaa-0000-0000-0000-000000000099", label: "[chapa]", layers: [{ layer_id: "layer:1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: numbers.map((n) => ({ block_id: block(n), host_id: "host-1" })) }] }] };
          return { ok: true, op, stdout: JSON.stringify(json), json };
        }
        const blockId = argv[argv.indexOf("-b") + 1]!;
        const answer = op === "block-write" ? (writes[blockId] ?? { ok: true, json: {} }) : (processes[blockId] ?? { ok: true, json: { foreground: { pid: 7, name: "-zsh" } } });
        if (op === "block-write" && answer.ok) {
          written.push(blockId);
          if (blockId === block(1) && !swallowRoot) writeFileSync(launchArtifactPaths("chapa", ID).pane("editor").file, `${SESSION}\n${blockId}\n`);
        }
        return answer.ok ? { ok: true, op, stdout: JSON.stringify(answer.json), json: answer.json } : { ok: false, op, kind: "rejected", outcome: answer.outcome, reason: answer.reason, raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
      },
    } as unknown as Cli & { written: string[] };
  }
  const NEW_ID = ID;
  /** Every pane the fixtures name is still in the restored session. */
  const ALL = ["editor", "side", "sidebar", "shell", "right-1", "editor-2"];
  const names = () => startupPanes(input()).map((pane) => pane.name) as [string, string, ...string[]];

  it("refuses a root shell running a script and leaves a side pane running one alone", async () => {
    const layout = treeInput("editor | side");
    const restored = target(["editor", "side"]);
    const login = { pid: 3, name: "login" };
    const foreground = { pid: 8, name: "bash" };
    const script = { ok: true, json: { foreground, child: login, ancestors: [{ pid: 4, name: "zsh" }, login] } } as const;
    expect(planRelaunch(fakeCli({ [block(1)]: script }), restored.record, ALL)).toMatchObject({ ok: false, reason: expect.stringContaining("its root pane runs bash") });
    for (const ownShell of [{ foreground, child: login, ancestors: [login] }, { foreground, child: foreground, ancestors: [] }, { foreground }]) {
      const cli = fakeCli({ [block(1)]: { ok: true, json: ownShell }, [block(2)]: script });
      const decision = planRelaunch(cli, restored.record, ALL);
      if (!decision.ok) throw new Error(decision.reason);
      const result = await relaunchRestored(cli, decision.target, layout, ["editor", "side"]);
      expect(cli.written).toEqual([block(1)]);
      expect(result.notices).toEqual(["left as is: side runs bash"]);
    }
  });

  it("waits for a shell that Rex restored a moment ago: its startup files run helpers in the foreground (live gate of v2.3.11)", () => {
    const zsh = { foreground: { pid: 5, name: "zsh" }, child: { pid: 3 } };
    const grep = { foreground: { pid: 8, name: "grep" }, child: { pid: 3 } };
    const plan = (steps: object[], isNew: boolean) => {
      const processes: Record<string, Answer> = { [block(1)]: { ok: true, json: steps[0] } };
      let now = 0;
      const wait = { now: () => now, isNew: () => isNew, block: (ms: number) => { now += ms; processes[block(1)] = { ok: true, json: steps.length > 1 ? steps.splice(0, 1) && steps[0] : steps[0] }; } };
      return { decision: planRelaunch(fakeCli(processes), target(["editor"]).record, ALL, undefined, wait), waited: () => now };
    };
    expect(plan([grep, { child: { pid: 3 } }, zsh], true)).toMatchObject({ decision: { ok: true } });
    // Rex names nothing yet: two seconds at most.
    expect(plan([{}, zsh], false)).toMatchObject({ decision: { ok: true } });
    const unnamed = plan([{}], false);
    expect([unnamed.decision.ok, unnamed.waited()]).toEqual([false, 2100]);
    // A program in an older shell is one that somebody runs: no wait.
    const old = plan([grep, zsh], false);
    expect([old.decision, old.waited()]).toEqual([{ ok: false, reason: expect.stringContaining("its root pane runs grep") }, 0]);
    const endless = plan([grep], true);
    expect([endless.decision.ok, endless.waited()]).toEqual([false, 10_050]);
  });

  it("types into panes whose shells come back from a startup helper between the decision and the line", async () => {
    const processes: Record<string, Answer> = {};
    const cli = fakeCli(processes);
    const decision = planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined);
    if (!decision.ok) throw new Error(decision.reason);
    // Without a child to ask about, only the missing name is waited for.
    processes[block(1)] = processes[block(2)] = { ok: true, json: {} };
    let now = 0;
    const sleep = async (ms: number) => { now += ms; if (now > 400) for (const id of [block(1), block(2)]) delete processes[id]; };
    await relaunchRestored(cli, decision.target, treeInput("editor | side"), ["editor", "side"], { clock: { now: () => now, sleep }, intervalMs: 100, timeoutMs: 8000 }).catch(() => undefined);
    expect(cli.written).toContain(block(1));
  });

  it("delivers an interrupt that ends a pane's read before it starts another pane (O1 of the v2.3.11 charter on d46d0a8)", async () => {
    const order: string[] = [];
    const cli = fakeCli({});
    const decision = planRelaunch(cli, target(["editor", "side", "shell"]).record, ALL, undefined);
    if (!decision.ok) throw new Error(decision.reason);
    const call = cli.call.bind(cli);
    cli.call = ((op: string, argv: string[]) => {
      const pane = argv[argv.indexOf("-b") + 1];
      order.push(`${op} ${pane === block(2) ? "side" : pane === block(3) ? "shell" : "root"}`);
      if (op === "block-call" && pane === block(2)) {
        setImmediate(() => order.push("SIGINT"));
        return { ok: false, op, kind: "failed", outcome: "none", reason: "interrupted", raw: { code: null, signal: "SIGINT", timedOut: false, enoent: false, stdout: "", stderr: "" } };
      }
      return call(op as never, argv);
    }) as typeof cli.call;
    await relaunchRestored(cli, decision.target, treeInput("editor | side | shell"), ["editor", "side", "shell"]);
    expect(order.indexOf("SIGINT")).toBeGreaterThan(-1);
    expect(order.indexOf("SIGINT")).toBeLessThan(order.indexOf("block-call shell"));
  });

  // The v2.3.11 charter on 826130b: D2 (server stopped), D3 and D4 (a pane closed) while the restart waits for a pane.
  it("tells a pane that was closed meanwhile from one that does not answer, and a server that is gone from a restart", async () => {
    const silent: Answer = { ok: false, reason: "no such block", outcome: "none" };
    const layout = treeInput("editor | side");
    const restart = (present: number[] | undefined) => {
      const processes: Record<string, Answer> = {};
      const cli = fakeCli(processes, {}, false, () => present);
      const decision = planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined);
      if (!decision.ok) throw new Error(decision.reason);
      processes[block(2)] = silent;
      return relaunchRestored(cli, decision.target, layout, ["editor", "side"]);
    };
    expect(await restart([1])).toMatchObject({ notices: ["closed during the restart: side; summon chapa --new-window starts the full layout"], notRestarted: ["side"] });
    expect(await restart([1, 2])).toMatchObject({ notices: ["left as is: side (its program could not be read)"], notRestarted: ["side"] });
    // Returned with the identity of every pane, so the launch is recorded before the failure is reported (E1 on c5f5a0e).
    expect(await restart(undefined)).toMatchObject({
      failure: "could not finish the restart of [chapa] in its restored Rex session: server stopped. Not restarted: side. Run summon chapa again; if the workspace still runs, summon chapa --new-window starts the full layout",
      notices: [], panes: ["editor", "side"], identity: { blocks: [{ name: "editor" }, { name: "side" }] },
    });
    // The v2.3.11 charter on d3bc8df: F1 (gone after the last line), F2 (gone before the root pane ran its line).
    const all = () => target(["editor", "side"]);
    const gone = await relaunchRestored(fakeCli({}, {}, false, () => undefined), all(), layout, ["editor", "side"]);
    expect(gone).toMatchObject({ notRestarted: [], failure: "could not finish the restart of [chapa] in its restored Rex session: server stopped. Run summon chapa again; if the workspace still runs, summon chapa --new-window starts the full layout" });
    rmSync(launchArtifactPaths("chapa", ID).pane("editor").file);
    await expect(relaunchRestored(fakeCli({}, {}, true, () => undefined), all(), layout, ["editor", "side"], { clock: { now: () => Date.now(), sleep: async () => {} }, intervalMs: 1, timeoutMs: 5 }))
      .rejects.toThrow("server stopped. Its root pane did not run the restart line. Run summon chapa again.");
    // G1 of the charter on 342c36b: the root pane itself was closed before it ran its line.
    const brief = { clock: { now: () => Date.now(), sleep: async () => {} }, intervalMs: 1, timeoutMs: 5 };
    await expect(relaunchRestored(fakeCli({}, {}, true, () => [2]), all(), layout, ["editor", "side"], brief)).rejects.toThrow("the root pane of [chapa] was closed before it ran the restart line. Run summon chapa --new-window.");
    await expect(relaunchRestored(fakeCli({}, {}, true), all(), layout, ["editor", "side"], brief)).rejects.toThrow("Press Ctrl+C in that pane");
    // F3: Rex ran the line of the side pane and answered too late.
    const receipt = launchArtifactPaths("chapa", ID).pane("side").file;
    const slow = fakeCli({}, { [block(2)]: { ok: false, reason: "rex did not answer in time", outcome: "unknown" } });
    writeFileSync(receipt, `${SESSION}\n${block(2)}\n`);
    expect(await relaunchRestored(slow, all(), layout, ["editor", "side"])).toMatchObject({ notRestarted: [], notices: [] });
    rmSync(receipt);
    // E2 on c5f5a0e: closed between its read and its line.
    const late = fakeCli({}, { [block(2)]: silent }, false, () => [1]);
    expect(await relaunchRestored(late, target(["editor", "side"]), layout, ["editor", "side"])).toMatchObject({ notices: ["closed during the restart: side; summon chapa --new-window starts the full layout"], notRestarted: ["side"] });
    const plan = (present: number[], gone: number) => planRelaunch(fakeCli({ [block(gone)]: silent }, {}, false, () => present), target(["editor", "side"]).record, ALL, undefined);
    expect(plan([2], 1)).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane was closed. Run summon chapa --new-window." });
    expect(plan([1], 2)).toMatchObject({ ok: true, target: { panes: [{ shell: true }, { closed: true }] } });
  });

  it("justStarted reads the age of a process from ps", () => {
    expect(justStarted(process.pid, () => "   00:09\n")).toBe(true);
    for (const age of ["00:10", "01:00", "01:00:01", "02-01:00:01", ""]) expect(justStarted(process.pid, () => age)).toBe(false);
    expect(justStarted(process.pid, () => { throw new Error("no such process"); })).toBe(false);
  });

  it.each([
    { child: null, ancestors: [] },
    { child: {}, ancestors: [{ pid: 3 }] },
    { child: { pid: 0 }, ancestors: [{ pid: 3 }] },
    { child: { pid: 3 }, ancestors: null },
    { child: { pid: 3 }, ancestors: [{}] },
  ])("falls back to the shell name when Rex supplies unusable ancestry %#", (ancestry) => {
    const cli = fakeCli({ [block(1)]: { ok: true, json: { foreground: { pid: 7, name: "zsh" }, ...ancestry } } });
    expect(planRelaunch(cli, target(["editor"]).record, ALL)).toMatchObject({ ok: true });
  });

  it("planRelaunch refuses a record without a root pane, and a root pane whose program cannot be read, naming the way on", () => {
    const [root, other] = names();
    const noRoot = target([root, other]);
    noRoot.record.rex.rootBlockId = block(9);
    expect(planRelaunch(fakeCli({}), noRoot.record, ALL, undefined)).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane is not recorded. Run summon chapa --new-window." });
    const unreadable = fakeCli({ [block(1)]: { ok: false, reason: "timed out", outcome: "none" } });
    expect(planRelaunch(unreadable, target([root, other]).record, ALL, undefined)).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane's program could not be read (timed out). Retry, or run summon chapa --new-window." });
    // A non-root pane whose program cannot be read is planned as left, never typed into.
    const planned = planRelaunch(fakeCli({ [block(2)]: { ok: true, json: { foreground: {} } } }), target([root, other]).record, ALL, undefined);
    expect(planned.ok && planned.target.panes.map((pane) => [pane.block.name, pane.shell, pane.unreadable])).toEqual([[root, true, undefined], [other, false, "Rex named no foreground program"]]);
  });

  // v2.3.3 known issue (S3): the side panes are read after the root pane, and a slow read leaves time to start a program there.
  it.each([
    ["a program", { ok: true, json: { foreground: { pid: 11, name: "vim" } } }, "its root pane runs vim. Close that program and retry"],
    ["another shell syntax", { ok: true, json: { foreground: { pid: 9, name: "fish" } } }, "its root pane runs fish. Close that program and retry"],
    ["unreadable", { ok: false, reason: "timed out", outcome: "none" }, "its root pane's program could not be read (timed out). Retry"],
  ] as const)("types nothing and removes its files when the root pane becomes %s after the decision", async (_label, current, expected) => {
    const panes = ["editor", "side"];
    const processes: Record<string, Answer> = {};
    const cli = fakeCli(processes);
    const decision = planRelaunch(cli, target(panes).record, ALL, undefined);
    if (!decision.ok) throw new Error(decision.reason);
    processes[block(1)] = current;
    const paths = launchArtifactPaths("chapa", ID);
    await expect(relaunchRestored(cli, decision.target, treeInput("editor | side"), panes)).rejects.toThrow(expected);
    expect(cli.written).toEqual([]);
    for (const file of [paths.manifest, paths.paneSetup("editor"), paths.paneSetup("side")]) expect(existsSync(file)).toBe(false);
  });

  it("waits for the root receipt before writing any other pane and retains the files on timeout", async () => {
    const layout = treeInput("editor | side");
    const cli = fakeCli({}, {}, true);
    let now = 0;
    const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
    const paths = launchArtifactPaths("chapa", ID);
    await expect(relaunchRestored(cli, target(["editor", "side"]), layout, ["editor", "side"], { clock, timeoutMs: 200, intervalMs: 100 })).rejects.toThrow("it may be at a continuation prompt");
    expect(now).toBe(200);
    expect(cli.written).toEqual([block(1)]);
    for (const file of [paths.manifest, paths.paneSetup("editor"), paths.paneSetup("side")]) expect(existsSync(file)).toBe(true);
  });

  it.each([
    ["vim", { ok: true, json: { foreground: { pid: 11, name: "vim" } } }, "side runs vim"],
    ["fish", { ok: true, json: { foreground: { pid: 9, name: "fish" }, child: { pid: 9 }, ancestors: [] } }, "side runs fish"],
    ["unreadable", { ok: false, reason: "timed out", outcome: "none" }, "side (its program could not be read)"],
  ] as const)("leaves side untouched when its foreground becomes %s during the receipt wait", async (_label, current, expectedNote) => {
    const panes = ["editor", "side"];
    const processes: Record<string, Answer> = {};
    const cli = fakeCli(processes, {}, true);
    const paths = launchArtifactPaths("chapa", ID);
    let now = 0;
    const clock = {
      now: () => now,
      sleep: async (ms: number) => {
        now += ms;
        processes[block(2)] = current;
        writeFileSync(paths.pane("editor").file, `${SESSION}\n${block(1)}\n`);
      },
    };
    const result = await relaunchRestored(cli, target(panes), treeInput("editor | side"), panes, { clock, timeoutMs: 200, intervalMs: 100 });
    expect(cli.written).toEqual([block(1)]);
    expect(result.notices).toContain(`left as is: ${expectedNote}`);
    expect(existsSync(paths.paneSetup("side"))).toBe(false);
  });

  it("a non-root write that fails is a note, its setup file goes, and the root restart stands; an unreadable pane is named", async () => {
    const [root, other, third] = names();
    expect(third).toBeDefined();
    const panes = [root, other, third!];
    const restored = target(panes);
    restored.panes[2] = { ...restored.panes[2]!, shell: false, program: undefined, unreadable: "timed out" } as never;
    const cli = fakeCli({}, { [block(2)]: { ok: false, reason: "Error: no open block has ID", outcome: "none" } });
    const result = await relaunchRestored(cli, restored, input(), panes);
    expect(cli.written).toEqual([block(1)]);
    expect(result.notices[0]).toBe(`could not restart pane ${other} (Error: no open block has ID); it stays at its shell prompt`);
    expect(existsSync(launchArtifactPaths("chapa", NEW_ID).paneSetup(other))).toBe(false);
    expect(existsSync(launchArtifactPaths("chapa", NEW_ID).paneSetup(root))).toBe(true);
    expect(result.notices).toContain(`left as is: ${third} (its program could not be read)`);
  });

  it("a setup file that cannot be written fails the restart before anything is typed and names any file it could not remove", async () => {
    const [root, other] = names();
    mkdirSync(launchArtifactPaths("chapa", NEW_ID).paneSetup(root), { recursive: true }); // a directory where the file goes
    const cli = fakeCli({});
    const paths = launchArtifactPaths("chapa", NEW_ID);
    // The path that blocks the write cannot be removed either: the manifest stays (it goes last) and the error names it.
    await expect(relaunchRestored(cli, target([root, other]), input(), [root, other])).rejects.toThrow(
      new RegExp(`^could not write the setup files of \\[chapa\\]: .*; could not remove the files of failed launch ${NEW_ID}: .*; summon clean chapa --orphans names it$`),
    );
    expect(cli.written).toEqual([]);
    expect(existsSync(paths.manifest)).toBe(true);
  });

  it("endPreviousLaunch removes the earlier launch's receipts without its manifest, only when the record is the new launch, and names a file it cannot remove", () => {
    const [root, other] = names();
    const previous = target([root, other]).record;
    const prev = launchArtifactPaths("chapa", previous.launchId!);
    mkdirSync(prev.dir, { recursive: true });
    const receipts = [prev.pane(root).file, prev.pane(other).file];
    for (const file of receipts) writeFileSync(file, `${SESSION}\n${block(1)}\n`);
    const recordFile = join(HOME, ".config", "summon", "status", "chapa.json");
    // The record still names the earlier launch: nothing is removed.
    writeFileSync(recordFile, JSON.stringify(previous));
    expect(endPreviousLaunch("chapa", NEW_ID, previous)).toEqual({ removed: [] });
    expect(receipts.every((file) => existsSync(file))).toBe(true);
    // The new launch is the record: the receipts go (paneOrder from the record's blocks, root first).
    writeFileSync(recordFile, JSON.stringify({ ...previous, launchId: NEW_ID }));
    chmodSync(prev.dir, 0o500);
    try {
      expect(endPreviousLaunch("chapa", NEW_ID, previous).failure).toMatch(new RegExp(`^could not remove the files of the earlier launch ${previous.launchId} of \\[chapa\\]: .*EACCES.*; summon clean chapa --orphans removes them$`));
    } finally {
      chmodSync(prev.dir, 0o700);
    }
    expect(endPreviousLaunch("chapa", NEW_ID, previous)).toEqual({ removed: [] });
    expect(receipts.some((file) => existsSync(file))).toBe(false);
  });

  it("endPreviousLaunch removes an unconfirmed restart of the same session, and keeps one that ran, one of another session and the new launch", () => {
    const [root, other] = names();
    const previous = target([root, other]).record;
    const recordFile = join(HOME, ".config", "summon", "status", "chapa.json");
    mkdirSync(join(HOME, ".config", "summon", "status"), { recursive: true });
    writeFileSync(recordFile, JSON.stringify({ ...previous, launchId: NEW_ID }));
    const relaunch = (launchId: string, restarts: string, server = previous.rex.server) => {
      writeLaunchManifest({ version: 1, launchId, project: "chapa", directory: DIR, layout: "pair", panes: [root, other], paneOrder: [root, other], blockLabels: {}, backend: "rex", server, startedAt: new Date().toISOString(), restarts });
      writePaneSetup("chapa", launchId, root, "true\n");
    };
    const stuck = "2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a";
    const ran = "3b3b3b3b-3b3b-4b3b-8b3b-3b3b3b3b3b3b";
    const elsewhere = "4c4c4c4c-4c4c-4c4c-8c4c-4c4c4c4c4c4c";
    const otherServer = "5d5d5d5d-5d5d-4d5d-8d5d-5d5d5d5d5d5d";
    relaunch(stuck, SESSION);
    relaunch(ran, SESSION);
    writeFileSync(launchArtifactPaths("chapa", ran).pane(root).file, `${SESSION}\n${block(1)}\n`);
    relaunch(elsewhere, "session:0000bbbb-0000-0000-0000-000000000001");
    relaunch(otherServer, SESSION, "unix:///tmp/other.sock");
    relaunch(NEW_ID, SESSION);
    expect(endPreviousLaunch("chapa", NEW_ID, previous)).toEqual({ removed: [stuck] });
    expect(readLaunchManifest("chapa", stuck)).toBeNull();
    expect(existsSync(launchArtifactPaths("chapa", stuck).paneSetup(root))).toBe(false);
    for (const kept of [ran, elsewhere, otherServer, NEW_ID]) expect(readLaunchManifest("chapa", kept)?.launchId).toBe(kept);
  });
});
