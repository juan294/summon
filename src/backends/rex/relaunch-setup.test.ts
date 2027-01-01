import { spawn, spawnSync } from "node:child_process";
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
const { endPreviousLaunch, justStarted, planRelaunch, realPaneWait, relaunchRestored, restartObstacle, relaunchPreview, shellState } = await import("./relaunch.js");
const { launchLiveness, launchRestored, withOwnedRecord } = await import("../../status-record.js");
const { planLayout, getPreset } = await import("../../layout.js");
const { parseTreeDSL, resolveTreeCommands, buildTreePlan } = await import("../../tree.js");
const { classifyRexFailure } = await import("./errors.js");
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
      // And its launcher, so that nothing takes the restart for abandoned while this process lives.
      expect(readLaunchManifest("chapa", layout.launchId)).toMatchObject({ launcherPid: process.pid });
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
  const recordsOf = (argv: string[], answer: Answer): Answer => {
    if (argv.at(-1) !== "program_resume_records" || !answer.ok) return answer;
    const { records } = answer.json as { records?: unknown };
    return typeof records === "string" ? { ok: false, reason: records, outcome: "none" } : { ok: true, json: { records: records ?? [] } };
  };
  /**
   * A fake `RexCli`: `process` answers per block, `write` per block (default: written). `program_resume_records` answers
   * the `records` of the block's `process` answer: none by default, and a failed call when it is a text, the reason.
   */
  function fakeCli(processes: Record<string, Answer>, writes: Record<string, Answer> = {}, swallow: string[] = [], present: () => number[] | undefined = () => [1, 2, 3, 4, 5, 6]): Cli & { written: string[] } {
    const written: string[] = [];
    return {
      binary: "/mock/rex", server: "unix:///tmp/rex.sock", written,
      call(op: string, argv: string[], options?: { input?: string }) {
        if (op === "session-view") {
          const numbers = present();
          if (!numbers) return { ok: false, op, kind: "unreachable", outcome: "none", reason: "server stopped", raw: { code: 1, signal: null, timedOut: false, enoent: false, stdout: "", stderr: "" } };
          const json = { session_id: SESSION, label: "chapa", revision: 1, windows: [{ window_id: "window:0000aaaa-0000-0000-0000-000000000099", label: "[chapa]", layers: [{ layer_id: "layer:1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: numbers.map((n) => ({ block_id: block(n), host_id: "host-1" })) }] }] };
          return { ok: true, op, stdout: JSON.stringify(json), json };
        }
        const blockId = argv[argv.indexOf("-b") + 1]!;
        const answer = op === "block-write" ? (writes[blockId] ?? { ok: true, json: {} }) : recordsOf(argv, processes[blockId] ?? { ok: true, json: { foreground: { pid: 7, name: "-zsh" } } });
        if (op === "block-write" && answer.ok) {
          written.push(blockId);
          const pane = /\.setup\.([\w-]+)'/.exec(options?.input ?? "")?.[1];
          if (pane && !swallow.includes(pane)) writeFileSync(launchArtifactPaths("chapa", ID).pane(pane).file, `${SESSION}\n${blockId}\n`);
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

  // Plan 2026-12-23-rex-resumed-root-restart: after a server restart Rex starts Claude Code again in the root pane.
  describe("a root program that Rex resumed", () => {
    const panes = ["editor", "side"];
    const layout = () => treeInput("editor | side");
    const paths = () => launchArtifactPaths("chapa", ID);
    const claude = { pid: 4243, name: "claude" };
    const ON_STOP = "on-stop will not run for this restart: the root pane keeps claude, so it has no cleanup trap";
    /** The pane's own process is alive with a start time (this one), unless a case says otherwise. */
    const resumed = (child: object | undefined = { pid: process.pid }, records: unknown = [{ program: "claude", owner: { pid: claude.pid } }]): Answer =>
      ({ ok: true, json: { foreground: claude, child, ancestors: [{ pid: 4, name: "zsh" }], records } });
    const plan = (cli: Cli, names = panes) => {
      const decision = planRelaunch(cli, target(names).record, ALL, undefined);
      if (!decision.ok) throw new Error(decision.reason);
      return decision.target;
    };

    it("keeps running: Summon writes the launch files and types only into the side pane, and the dry run says the same", async () => {
      const cli = fakeCli({ [block(1)]: resumed() });
      const restored = plan(cli);
      const preview = relaunchPreview(restored, layout());
      expect(preview.headerLines).toContain(`-- Restart: Rex session ${SESSION} (restored); restarts side; leaves editor (claude)`);
      expect(preview.body).toContain("# pane side");
      expect(preview.body).not.toMatch(/# pane editor|trap|\.active/);
      expect(preview.notes).toEqual([ON_STOP]);
      expect(existsSync(paths().dir)).toBe(false);

      const result = await relaunchRestored(cli, restored, layout(), panes);
      expect(cli.written).toEqual([block(2)]);
      expect(readFileSync(paths().pane("editor").file, "utf8")).toBe(`${SESSION}\n${block(1)}\n`);
      expect(readFileSync(paths().active, "utf8")).toBe(`${ID}\n`);
      expect(readFileSync(paths().pid, "utf8")).toMatch(new RegExp(`^${process.pid}\n\\w{3} \\w{3} +\\d+ [\\d:]{8} \\d{4}\n$`));
      expect(launchLiveness("chapa", ID)).toBe("alive");
      expect([existsSync(paths().paneSetup("editor")), existsSync(paths().paneSetup("side"))]).toEqual([false, true]);
      expect(readFileSync(paths().paneSetup("side"), "utf8")).not.toContain("trap");
      expect(result).toMatchObject({ panes, restarted: ["side"], notRestarted: [], routine: ["left as is: editor runs claude"], notices: [ON_STOP] });
      expect(result.identity.blocks.map((b) => b.name)).toEqual(panes);
      expect(readLaunchManifest("chapa", ID)?.notRestarted).toBeUndefined();
    });

    it("says nothing about on-stop when none is set, and restarts nothing when every pane kept its program", async () => {
      const cli = fakeCli({ [block(1)]: resumed(), [block(2)]: resumed() });
      const restored = plan(cli);
      const quiet = { ...layout(), onStop: undefined };
      const preview = relaunchPreview(restored, quiet);
      expect(preview.headerLines).toContain(`-- Restart: Rex session ${SESSION} (restored); restarts nothing; leaves editor (claude), side (claude)`);
      expect([preview.body, preview.notes]).toEqual(["", []]);
      const result = await relaunchRestored(cli, restored, quiet, panes);
      expect(cli.written).toEqual([]);
      expect(result).toMatchObject({ restarted: [], notRestarted: [], routine: ["left as is: editor runs claude, side runs claude"], notices: [] });
      expect(launchLiveness("chapa", ID)).toBe("alive");
    });

    it.each([
      ["runs a program that Rex did not resume", { ok: true, json: { foreground: { pid: 9, name: "vim" } } } as Answer, "left as is: editor runs claude, side runs vim"],
      ["does not say what it runs", { ok: false, reason: "timed out", outcome: "none" } as Answer, "left as is: editor runs claude, side (its program could not be read)"],
    ])("is something to read when another pane %s", async (_label, side, line) => {
      const cli = fakeCli({ [block(1)]: resumed(), [block(2)]: side });
      const result = await relaunchRestored(cli, plan(cli), { ...layout(), onStop: undefined }, panes);
      expect(result).toMatchObject({ routine: [], notices: [line] });
    });

    // The preservation case (R5): only a record of exactly that process proves a program that Rex resumed.
    it.each([
      ["Rex has no record", resumed({ pid: 1 }, [])],
      ["the record names another process", resumed({ pid: 1 }, [{ program: "claude", owner: { pid: 9 } }])],
      ["Rex has no such method", resumed({ pid: 1 }, 'Error: block b28e57 has no method "program_resume_records"; methods: blob_read, clear')],
      ["Rex names no process of the pane", { ok: true, json: { foreground: claude, records: [{ owner: { pid: claude.pid } }] } } as Answer],
    ])("refuses as before when %s", (_label, root) => {
      const cli = fakeCli({ [block(1)]: root });
      expect(planRelaunch(cli, target(panes).record, ALL, undefined)).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane runs claude. Close that program and retry, or run summon chapa --new-window." });
      expect(existsSync(paths().dir)).toBe(false);
    });

    // Charter finding F8 of v2.3.12: the advice to close the program would end Claude Code for a Rex that did not answer.
    it("is not to be closed when Rex cannot say whether it resumed it; in a side pane it stays, by name", async () => {
      const silent = resumed({ pid: 1 }, "connection reset by peer");
      expect(planRelaunch(fakeCli({ [block(1)]: silent }), target(panes).record, ALL, undefined)).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but Rex could not say whether it started claude in its root pane again (connection reset by peer). Retry, or run summon chapa --new-window." });
      const cli = fakeCli({ [block(2)]: silent });
      expect(await relaunchRestored(cli, plan(cli), layout(), panes)).toMatchObject({ notices: ["left as is: side runs claude"], notRestarted: [] });
    });

    // Charter findings F1, F3 and F6 of v2.3.12: Rex names the shell or `login`, and often has no record.
    it.each([["bash", { pid: 5, name: "bash" }], ["dash", { pid: 5, name: "dash" }], ["login", { pid: process.pid, name: "login" }], ["a startup helper", { pid: 9, name: "grep" }]])("is recognized by the shell that Rex runs only to start it, when Rex names %s", async (_label, foreground) => {
      const child = { pid: process.pid, name: "login" };
      const pane: Answer = { ok: true, json: { foreground, child, ancestors: [child] } };
      const cli = fakeCli({ [block(1)]: pane, [block(2)]: pane });
      const now = { ...realPaneWait, isNew: () => true, block: () => { throw new Error("waited"); }, shellState: () => ({ resumes: true, mode: "line" as const }) };
      const decision = planRelaunch(cli, target(panes).record, ALL, undefined, now);
      if (!decision.ok) throw new Error(decision.reason);
      expect(relaunchPreview(decision.target, layout())).toMatchObject({ body: "", notes: ["on-stop will not run for this restart: the root pane keeps the program that Rex started again, so it has no cleanup trap"] });
      const spy = vi.spyOn(realPaneWait, "shellState").mockReturnValue({ resumes: true });
      try {
        const result = await relaunchRestored(cli, decision.target, layout(), panes);
        expect(result).toMatchObject({ restarted: [], notRestarted: [], routine: ["left as is: editor runs the program that Rex started again, side runs the program that Rex started again"] });
      } finally { spy.mockRestore(); }
      expect(cli.written).toEqual([]);
      expect(launchLiveness("chapa", ID)).toBe("alive");
    });

    it("still needs the layout to start with the restored root pane", () => {
      const swapped = plan(fakeCli({ [block(1)]: resumed() }));
      expect(() => relaunchPreview(swapped, treeInput("side | editor"))).toThrow("was restored by Rex with root pane editor, but the layout now starts with side");
    });

    it.each([
      ["a shell got its program back", {} as Record<string, Answer>, resumed()],
      ["the program ended", { [block(1)]: resumed() } as Record<string, Answer>, { ok: true, json: { foreground: { pid: 7, name: "zsh" } } } as Answer],
    ])("stops before it writes or types when the root pane changed since the decision: %s", async (_label, processes, later) => {
      const cli = fakeCli(processes);
      const restored = plan(cli);
      processes[block(1)] = later;
      await expect(relaunchRestored(cli, restored, layout(), panes)).rejects.toThrow("the root pane of [chapa] changed while it restarted. Run summon chapa again.");
      expect(cli.written).toEqual([]);
      for (const file of [paths().manifest, paths().pid, paths().active, paths().pane("editor").file, paths().paneSetup("editor"), paths().paneSetup("side")]) expect(existsSync(file)).toBe(false);
    });

    it("types nothing and leaves no file when the pane's process cannot be tracked", async () => {
      const cli = fakeCli({ [block(1)]: resumed({ pid: 999_999_999 }) });
      await expect(relaunchRestored(cli, plan(cli), layout(), panes)).rejects.toThrow("could not track the root pane of [chapa] in its restored Rex session");
      expect(cli.written).toEqual([]);
      for (const file of [paths().manifest, paths().pid, paths().active, paths().pane("editor").file, paths().paneSetup("side")]) expect(existsSync(file)).toBe(false);
      // Charter finding F9 of v2.3.12: the process is gone because Rex stopped, or because its pane was closed.
      let present = undefined as number[] | undefined;
      const ended = fakeCli({ [block(1)]: resumed({ pid: 999_999_999 }) }, {}, [], () => present);
      await expect(relaunchRestored(ended, plan(ended), layout(), panes)).rejects.toThrow("could not finish the restart of [chapa] in its restored Rex session: server stopped. Run summon chapa again.");
      present = [2];
      await expect(relaunchRestored(ended, plan(ended), layout(), panes)).rejects.toThrow("the root pane of [chapa] was closed during its restart. Run summon chapa --new-window.");
      expect(existsSync(paths().manifest)).toBe(false);
    });

    // Review of 2026-12-23: Ctrl+C there left a manifest without a root setup file, which reads as a restart that runs: the retries refused for 30 s.
    it("writes no file before it has read the root pane again, so an interrupt there leaves nothing", async () => {
      const files: boolean[] = [];
      const processes: Record<string, Answer> = {};
      Object.defineProperty(processes, block(1), { get: () => { files.push(existsSync(paths().dir)); return resumed(); } });
      const cli = fakeCli(processes);
      const restored = plan(cli);
      const decided = files.length;
      await relaunchRestored(cli, restored, layout(), panes);
      expect(files.length).toBeGreaterThan(decided);
      expect(files).not.toContain(true);
      expect(launchLiveness("chapa", ID)).toBe("alive");
    });

    it("a crash between its launch files reads restored, never running, so the next run restarts it", async () => {
      const cli = fakeCli({ [block(1)]: resumed() });
      await relaunchRestored(cli, plan(cli), layout(), panes);
      const written = [paths().pane("editor").file, paths().pid, paths().active].map((file) => statSync(file, { bigint: true }).mtimeNs);
      expect(written).toEqual([...written].sort((a, b) => Number(a - b)));
      expect(new Set(written).size).toBe(3);
      expect(launchRestored("chapa", ID, "editor")).toBe(false);
      rmSync(paths().active);
      expect(launchRestored("chapa", ID, "editor")).toBe(true);
      rmSync(paths().pid);
      expect(launchRestored("chapa", ID, "editor")).toBe(true);
    });
  });

  describe("a shell that still runs its startup files", () => {
    const zsh = (name = "zsh") => ({ foreground: { pid: 5, name }, child: { pid: 3 }, ancestors: [{ pid: 3 }] });
    const program = { foreground: { pid: 8, name: "claude" }, child: { pid: 3 }, ancestors: [{ pid: 5, name: "zsh" }, { pid: 3 }] };
    /** Each pause moves to the next answer; every process is new, or has the given age in ms. */
    const read = (steps: object[], mode: "line" | "key" | undefined, ages: Record<number, number> = {}) => {
      const processes: Record<string, Answer> = { [block(1)]: { ok: true, json: steps[0] } };
      let now = 0;
      const wait = { now: () => now, isNew: (pid: number, withinMs = 10_000) => now + (ages[pid] ?? 0) < withinMs, shellState: () => ({ resumes: false, ...(mode ? { mode } : {}) }), block: (ms: number) => { now += ms; if (steps.length > 1) steps.shift(); processes[block(1)] = { ok: true, json: steps[0] }; } };
      const decision = planRelaunch(fakeCli(processes), target(["editor"]).record, ALL, undefined, wait);
      return { root: decision.ok ? decision.target.panes[0] : decision.reason, waited: now };
    };

    it("is not a prompt: Rex starts the resumed program next, and a line typed now would reach it", () => {
      const steps = [zsh(), program, { ...program, records: [{ owner: { pid: 8 } }] }];
      expect(read(steps, "line")).toEqual({ root: expect.objectContaining({ program: "claude", shell: false, resumed: 3 }), waited: 300 });
    });

    it("that needed more than ten seconds has started its program, whose resume record follows: the program itself is new", () => {
      const recorded = { ...program, records: [{ owner: { pid: 8 } }] };
      expect(read([program, program, recorded], "line", { 3: 60_000 })).toEqual({ root: expect.objectContaining({ program: "claude", resumed: 3 }), waited: 300 });
      // A program that somebody runs has no record: it is waited for only while it is that new.
      expect(read([program], "line", { 3: 60_000 })).toEqual({ root: expect.stringContaining("its root pane runs claude"), waited: 3000 });
      expect(read([program], "line", { 3: 60_000, 8: 60_000 })).toMatchObject({ waited: 0 });
      // A loop of short commands is a new program at each read: the same limit holds for all of them together.
      expect(read([program], "line", { 3: 60_000, 8: -60_000 })).toMatchObject({ waited: 3000 });
    });

    it("does not delay the restart for a side pane whose program Rex has resumed", () => {
      let now = 0;
      const wait = { now: () => now, isNew: () => true, shellState: () => ({ resumes: false }), block: (ms: number) => { now += ms; } };
      const processes: Record<string, Answer> = { [block(2)]: { ok: true, json: { ...program, records: [{ owner: { pid: 8 } }] } } };
      expect(planRelaunch(fakeCli(processes), target(["editor", "side"]).record, ALL, undefined, wait)).toMatchObject({ ok: true, target: { panes: [{ shell: true }, { program: "claude", resumed: 3 }] } });
      expect(now).toBe(0);
    });

    it.runIf(process.platform === "darwin")("is not typed into either when it appears between the decision and the line", async () => {
      // A real process on a terminal in line mode, as a shell that runs its startup files (the macOS `script` and `stty`).
      const terminal = spawn("/usr/bin/script", ["-q", "/dev/null", "/bin/sleep", "30"], { stdio: "ignore" });
      try {
        let child = 0;
        await vi.waitFor(() => { child = Number(spawnSync("/usr/bin/pgrep", ["-P", String(terminal.pid)], { encoding: "utf8" }).stdout); expect(shellState(child)).toEqual({ resumes: false, mode: "line" }); }, 5000);
        const processes: Record<string, Answer> = {};
        const cli = fakeCli(processes);
        const decision = planRelaunch(cli, target(["editor"]).record, ALL, undefined);
        if (!decision.ok) throw new Error(decision.reason);
        const pane = (foreground: object) => ({ foreground, child: { pid: child }, ancestors: [{ pid: child }], records: [{ owner: { pid: 8 } }] });
        processes[block(1)] = { ok: true, json: pane({ pid: 5, name: "zsh" }) };
        let now = 0;
        const clock = { now: () => now, sleep: (ms: number) => { now += ms; processes[block(1)] = { ok: true, json: pane({ pid: 8, name: "claude" }) }; return Promise.resolve(); } };
        await expect(relaunchRestored(cli, decision.target, treeInput("editor"), ["editor"], { clock, intervalMs: 100, timeoutMs: 1000 })).rejects.toThrow("the root pane of [chapa] changed while it restarted");
        expect(cli.written).toEqual([]);
        // The real wait asks for the age it is given.
        expect([realPaneWait.isNew(child), realPaneWait.isNew(child, -1000)]).toEqual([true, false]);
      } finally { terminal.kill(); }
    });

    it("at its prompt is typed into at once, and so is dash, which leaves the terminal in line mode", () => {
      expect(read([zsh()], undefined)).toMatchObject({ root: { shell: true }, waited: 0 });
      expect(read([zsh("dash")], "line")).toMatchObject({ root: { shell: true }, waited: 0 });
    });

    it("counts as a prompt again once the shell is ten seconds old", () => {
      const { root, waited } = read([zsh()], "line");
      expect(root).toMatchObject({ shell: true });
      expect(waited).toBe(10_050);
    });

    // Charter finding F4 of v2.3.12: the time for the resume record counted from the first read, not from the end of the startup files.
    it("that needed almost ten seconds still leaves its program the time to get a resume record", () => {
      const recorded = { ...program, records: [{ owner: { pid: 8 } }] };
      const late = [...Array<object>(66).fill(zsh()), ...Array<object>(6).fill(program), recorded];
      expect(read(late, "line", { 8: -9900 })).toEqual({ root: expect.objectContaining({ program: "claude", resumed: 3 }), waited: 72 * 150 });
    });

    // Charter finding F2 of v2.3.12: `read -k 1`, as in the update question of oh-my-zsh, which waits until somebody answers it.
    it("asks for one key: nobody types into it, however old the shell is, and the refusal names the question", async () => {
      const question = "Workspace [chapa] was restored by Rex, but the shell of its root pane waits for a key, for example the answer to a question in its startup files. Answer it and retry, or run summon chapa --new-window.";
      expect(read([zsh()], "key")).toEqual({ root: question, waited: 10_050 });
      expect(read([zsh()], "key", { 3: 3_600_000 })).toEqual({ root: question, waited: 0 });
      const answered = { ...program, records: [{ owner: { pid: 8 } }] };
      expect(read([zsh(), answered], "key")).toMatchObject({ root: { program: "claude", resumed: 3 }, waited: 150 });
      // Finding G2 of the v2.3.12 recheck: a side pane that was left had no way to its command. Nothing starts before the answer.
      const at = (n: number): Answer => ({ ok: true, json: { ...zsh(), child: { pid: n }, ancestors: [{ pid: n }] } });
      const cli = fakeCli({ [block(1)]: at(11), [block(2)]: at(12), [block(3)]: at(13) });
      const waiting = (...pids: number[]) => ({ ...realPaneWait, isNew: () => false, shellState: (pid: number) => ({ resumes: false, ...(pids.includes(pid) ? { mode: "key" as const } : {}) }) });
      const plan3 = (...pids: number[]) => planRelaunch(cli, target(["editor", "side", "shell"]).record, ALL, undefined, waiting(...pids));
      const named = (who: string, waits = "waits") => ({ ok: false, reason: question.replace("the shell of its root pane waits", `the ${who} ${waits}`) });
      expect(plan3(11, 13)).toEqual(named("shell of its root pane"));
      const obstacle = (names: string[], ...pids: number[]) => {
        const planned = plan3(...pids);
        if (!planned.ok) throw new Error(planned.reason);
        return restartObstacle(planned.target, names);
      };
      expect(obstacle(["editor", "side", "shell"], 12)).toBe(named("shell of pane side").reason);
      expect(obstacle(["editor", "side", "shell"], 12, 13)).toBe(named("shells of panes side, shell", "wait").reason);
      expect(obstacle(["editor", "side", "shell"])).toBeUndefined();
      expect(obstacle(["editor", "shell"], 12)).toBeUndefined(); // This layout leaves the pane alone.
      const asked = plan3(12);
      if (!asked.ok) throw new Error(asked.reason);
      // Finding H3 of the second recheck: the question came during on-start, which must not run twice.
      expect(relaunchPreview(asked.target, treeInput("editor | side | shell")).headerLines.join()).toContain("restarts editor, shell; leaves side (its shell waits for a key)");
      const left = { notices: ["left as is: side (its shell waits for a key); after the answer, summon chapa --new-window starts the full layout"], notRestarted: ["side"] };
      expect(await relaunchRestored(cli, asked.target, treeInput("editor | side | shell"), ["editor", "side", "shell"])).toMatchObject(left);
      expect(cli.written).toEqual([block(1), block(3)]);
      cli.written.length = 0;
      rmSync(HOME, { recursive: true, force: true });
      // The question comes after the decision.
      const decision = plan3();
      if (!decision.ok) throw new Error(decision.reason);
      const layout = treeInput("editor | side | shell");
      expect(relaunchPreview(decision.target, layout).headerLines.join()).toContain("restarts editor, side, shell");
      const spy = vi.spyOn(realPaneWait, "shellState").mockImplementation(waiting(12).shellState);
      try {
        expect(await relaunchRestored(cli, decision.target, layout, ["editor", "side", "shell"])).toMatchObject(left);
      } finally { spy.mockRestore(); }
      expect(cli.written).toEqual([block(1), block(3)]);
    });

    // Findings G1 and G4 of the v2.3.12 recheck: a shell that runs a command itself is no prompt, and no program of Rex.
    it("that runs a command itself gets no line: the refusal says so, and a side pane stays by name", async () => {
      const cli = fakeCli({ [block(2)]: { ok: true, json: { ...zsh("ksh"), child: { pid: 6 }, ancestors: [{ pid: 6 }] } } });
      const wait = (pid?: number) => ({ ...realPaneWait, isNew: () => false, shellState: (child: number) => ({ resumes: false, mode: "line" as const, ...((pid ?? child) === child ? { runs: true as const } : {}) }) });
      expect(planRelaunch(fakeCli({ [block(1)]: { ok: true, json: zsh("dash") } }), target(["editor"]).record, ALL, undefined, wait())).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane runs a shell command. Close that program and retry, or run summon chapa --new-window." });
      // After `exec sh -c ...` Rex names login (finding H5 of the second recheck).
      const login = { ok: true, json: { foreground: { pid: 5, name: "login" }, child: { pid: 5 }, ancestors: [] } } as const;
      expect(planRelaunch(fakeCli({ [block(1)]: login }), target(["editor"]).record, ALL, undefined, wait())).toMatchObject({ reason: expect.stringContaining("its root pane runs a shell command.") });
      const unanswered = { ok: true, json: { ...login.json, records: "connection reset" } } as const;
      expect(planRelaunch(fakeCli({ [block(1)]: unanswered }), target(["editor"]).record, ALL, undefined, wait())).toMatchObject({ reason: expect.stringContaining("Rex could not say whether it started a shell command in its root pane again (connection reset). Retry") });
      // Also when the program is no shell, as after `exec tail` (finding J2 of the third recheck).
      expect(planRelaunch(fakeCli({ [block(1)]: login }), target(["editor"]).record, ALL, undefined, wait(6))).toMatchObject({ reason: expect.stringContaining("its root pane runs a shell command.") });
      const decision = planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined, wait(6));
      if (!decision.ok) throw new Error(decision.reason);
      const result = await relaunchRestored(cli, decision.target, treeInput("editor | side"), ["editor", "side"]);
      expect(result).toMatchObject({ notices: ["left as is: side runs a shell command"], notRestarted: [] });
      expect(cli.written).toEqual([block(1)]);
    });

    // Review R1 of 2026-12-23: Rex starts every pane through this bash, which has `-c` for some milliseconds.
    it("shellState does not take the login wrapper of a starting pane for a shell that starts a program again", () => {
      const wrapper = '/bin/bash --noprofile --norc -c name=$1; shift; exec -a "-$name" -- "$@" rex-login zsh /bin/zsh';
      const list = `  100   1 /usr/bin/login -flp me ${wrapper}\n  200 100 ${wrapper}\n`;
      expect(shellState(100, (file, asked) => file === "/bin/stty" ? "lflags: icanon echo" : asked.includes("tty=") ? "ttys013\n" : list)).toEqual({ resumes: false, mode: "line" });
    });

    // Review R4 of 2026-12-23: right after a reboot `ps` can need more than its second. Without its answer nothing says that a line is safe.
    it("whose state macOS does not give in time is read again, and never typed into unread", async () => {
      const cli = fakeCli({ [block(1)]: { ok: true, json: zsh() }, [block(2)]: { ok: true, json: { ...zsh(), child: { pid: 6 }, ancestors: [{ pid: 6 }] } } });
      let now = 0;
      const wait = (unreadUntil: number, only?: number) => ({ now: () => now, isNew: () => false, block: (ms: number) => { now += ms; }, shellState: (pid: number) => ({ resumes: false, ...(now < unreadUntil && (only ?? pid) === pid ? { unread: true as const } : {}) }) });
      expect(planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined, wait(450))).toMatchObject({ ok: true });
      expect(now).toBe(450);
      now = 0;
      expect(planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined, wait(Infinity))).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane's program could not be read (macOS did not report the state of its shell in time). Retry, or run summon chapa --new-window." });
      expect(now).toBe(3000);
      now = 0;
      const decision = planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined, wait(Infinity, 6));
      if (!decision.ok) throw new Error(decision.reason);
      const result = await relaunchRestored(cli, decision.target, treeInput("editor | side"), ["editor", "side"]);
      expect(result).toMatchObject({ notices: ["left as is: side (its program could not be read)"], notRestarted: ["side"] });
      expect(cli.written).toEqual([block(1)]);
    });

    it("shellState reads the terminal of the process: line mode, one key at a time, or neither at a prompt", () => {
      const state = (mode: string, tty = "ttys013 \n") => shellState(3, (file, args) => {
        if (file === "/bin/ps") return args.includes("tty=") ? tty : "    3 1 -zsh\n";
        expect([file, ...args]).toEqual(["/bin/stty", "-a", "-f", "/dev/ttys013"]);
        return mode;
      });
      const flags = (words: string) => `speed 9600 baud; 24 rows; 80 columns;\nlflags: ${words} echoe echok echoke -echonl echoctl\n`;
      expect(state(flags("icanon isig iexten echo"))).toEqual({ resumes: false, mode: "line" });
      expect(state(flags("icanon isig iexten -echo"))).toEqual({ resumes: false, mode: "line" }); // a password question
      expect(state(flags("-icanon isig iexten echo"))).toEqual({ resumes: false, mode: "key" });
      expect(state(flags("-icanon isig iexten -echo"))).toEqual({ resumes: false });
      expect(state(flags("icanon echo"), "??\n")).toEqual({ resumes: false });
      // A tool that says no is an answer: the process ended. One that ran out of time, or did not start, gave none (review R4).
      const fails = (status: number | null) => () => { throw Object.assign(new Error("failed"), { status }); };
      expect(shellState(3, fails(1))).toEqual({ resumes: false });
      expect(shellState(3, fails(null))).toEqual({ resumes: false, unread: true });
    });

    // Process lists of restored panes, measured on 2026-12-23 with Rex 1.0.1 and 1.1.0-preview.3 (the arguments in `ps`, shortened in the middle).
    it.each([
      [true, "sh, 1.0.1", "-sh +m -ilc \\set +a; \\set +m; \\trap : INT; (\\shift; case $1 in esac; \\exec \"$1\" -l rex-run /bin/sh cat -u"],
      [true, "sh, 1.1.0", "-sh +m -ilc \\set -- '/bin/sh' '/bin/cat' '-u'; \\set +a; \\set +m; \\exec \"$1\" -l rex-run"],
      [true, "dash", "-dash +m -ilc \\set +a; \\set +m; \\trap : INT; (\\shift; \\exec \"$@\") || :; \\exec \"$1\" -l rex-run /bin/dash cat -u"],
      [true, "ksh", "/bin/sh -c rex_s=$1; shift; trap : INT; (exec \"$@\") || :; exec \"$rex_s\" -l rex-run /bin/ksh"],
      [false, "zsh", "-zsh"],
      [false, "bash, which goes on after the program", "bash --rcfile /tmp/state -c/terminal/resume-jobs/resume-job-227224763/rc"],
      [false, "a shell after the program ended", "/bin/sh -l"],
      [false, "a shell with another option in capitals", "-sh -C"],
      // Finding G1 of the v2.3.12 recheck: programs that the user started with `exec` counted as started by Rex.
      [false, "a program with an option that ends in c", "tail -c 5 -f /dev/null"],
    ])("shellState knows a shell that Rex runs only to start a program (%s): %s", (resumes, _label, args) => {
      const login = '  100   1 /usr/bin/login -flp me /bin/bash --noprofile --norc -c name=$1; shift; exec -a "-$name" -- "$@" rex-login sh /bin/sh +m -ilc';
      // The last line is a script that somebody runs at the prompt: its parent is the shell, not the pane's own process.
      const list = `${login}\n  200 100 ${args}\n  300 200 bash -c sleep 9\n`;
      expect(shellState(100, (file, asked) => file === "/bin/stty" ? "lflags: -icanon -echo" : asked.includes("tty=") ? "ttys013\n" : list)).toEqual(resumes ? { resumes, runs: true } : { resumes });
    });

    // Findings H1, H2 and J1 of the v2.3.12 rechecks: in ksh, `ps` shows the program of a function as it shows slow startup files and the jobs they leave.
    it.each([
      [true, "a command that the user started with exec", ["  200 100 sh -c cat -u; echo end"]],
      [false, "ksh with a program that it started", ["  200 100 -ksh", "  300 200 /bin/sleep 300"]],
    ])("shellState knows a shell that runs a command itself (%s): %s", (runs, _label, rows) => {
      const list = ["  100   1 /usr/bin/login -flp me /bin/ksh", ...rows, ""].join("\n");
      expect(shellState(100, (file, asked) => file === "/bin/stty" ? "lflags: icanon echo" : asked.includes("tty=") ? "ttys013\n" : list)).toEqual({ resumes: false, mode: "line", ...(runs ? { runs } : {}) });
    });
  });

  it("waits for a shell that Rex restored a moment ago: its startup files run helpers in the foreground (live gate of v2.3.11)", () => {
    const zsh = { foreground: { pid: 5, name: "zsh" }, child: { pid: 3 } };
    const grep = { foreground: { pid: 8, name: "grep" }, child: { pid: 3 } };
    const plan = (steps: object[], isNew: boolean) => {
      const processes: Record<string, Answer> = { [block(1)]: { ok: true, json: steps[0] } };
      let now = 0;
      const wait = { now: () => now, isNew: () => isNew, shellState: () => ({ resumes: false }), block: (ms: number) => { now += ms; processes[block(1)] = { ok: true, json: steps.length > 1 ? steps.splice(0, 1) && steps[0] : steps[0] }; } };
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
    // Ten seconds for the startup files, and three for the resume record of a program that is new then.
    expect([endless.decision.ok, endless.waited()]).toEqual([false, 13_050]);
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
    cli.call = ((op: string, argv: string[], options?: object) => {
      const pane = argv[argv.indexOf("-b") + 1];
      order.push(`${op} ${pane === block(2) ? "side" : pane === block(3) ? "shell" : "root"}`);
      if (op === "block-call" && pane === block(2)) {
        setImmediate(() => order.push("SIGINT"));
        return { ok: false, op, kind: "failed", outcome: "none", reason: "interrupted", raw: { code: null, signal: "SIGINT", timedOut: false, enoent: false, stdout: "", stderr: "" } };
      }
      return call(op as never, argv, options);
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
      const cli = fakeCli(processes, {}, [], () => present);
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
    const gone = await relaunchRestored(fakeCli({}, {}, [], () => undefined), all(), layout, ["editor", "side"]);
    expect(gone).toMatchObject({ notRestarted: [], failure: "could not finish the restart of [chapa] in its restored Rex session: server stopped. Run summon chapa again; if the workspace still runs, summon chapa --new-window starts the full layout" });
    rmSync(launchArtifactPaths("chapa", ID).pane("editor").file);
    await expect(relaunchRestored(fakeCli({}, {}, ["editor"], () => undefined), all(), layout, ["editor", "side"], { clock: { now: () => Date.now(), sleep: async () => {} }, intervalMs: 1, timeoutMs: 5 }))
      .rejects.toThrow("server stopped. Its root pane did not run the restart line. Run summon chapa again.");
    // G1 of the charter on 342c36b: the root pane itself was closed before it ran its line.
    const brief = { clock: { now: () => Date.now(), sleep: async () => {} }, intervalMs: 1, timeoutMs: 5 };
    await expect(relaunchRestored(fakeCli({}, {}, ["editor"], () => [2]), all(), layout, ["editor", "side"], brief)).rejects.toThrow("the root pane of [chapa] was closed before it ran the restart line. Run summon chapa --new-window.");
    await expect(relaunchRestored(fakeCli({}, {}, ["editor"]), all(), layout, ["editor", "side"], brief)).rejects.toThrow("Press Ctrl+C in that pane");
    // F3: Rex ran the line of the side pane and answered too late.
    const receipt = launchArtifactPaths("chapa", ID).pane("side").file;
    const slow = fakeCli({}, { [block(2)]: { ok: false, reason: "rex did not answer in time", outcome: "unknown" } });
    writeFileSync(receipt, `${SESSION}\n${block(2)}\n`);
    expect(await relaunchRestored(slow, all(), layout, ["editor", "side"])).toMatchObject({ notRestarted: [], notices: [] });
    rmSync(receipt);
    // E2 on c5f5a0e: closed between its read and its line.
    const late = fakeCli({}, { [block(2)]: silent }, [], () => [1]);
    expect(await relaunchRestored(late, target(["editor", "side"]), layout, ["editor", "side"])).toMatchObject({ notices: ["closed during the restart: side; summon chapa --new-window starts the full layout"], notRestarted: ["side"] });
    const plan = (present: number[], gone: number) => planRelaunch(fakeCli({ [block(gone)]: silent }, {}, [], () => present), target(["editor", "side"]).record, ALL, undefined);
    expect(plan([2], 1)).toEqual({ ok: false, reason: "Workspace [chapa] was restored by Rex, but its root pane was closed. Run summon chapa --new-window." });
    expect(plan([1], 2)).toMatchObject({ ok: true, target: { panes: [{ shell: true }, { closed: true }] } });
  });

  // The v2.3.13 gate on ab28ceb: Rex named the helper of the side shell's startup files, and both had ended with the server before Summon asked for their age.
  it("names a pane as not restarted when the program it was seen to run ended with the server", async () => {
    const program = (name: string): Answer => {
      const { pid } = spawnSync("/bin/sh", ["-c", "exit 0"]);
      return { ok: true, json: { child: { pid }, foreground: { pid, name } } };
    };
    // The texts of rex 1.0.1. A server that stops can end the connection of a question it already took (exit 1).
    const views = {
      gone: { code: 4, stderr: "Error: no Rex server is running at /tmp/rex.sock, and autostart is disabled\n" },
      dropped: { code: 1, stderr: "Error: reading API control: reading control message: failed to get reader: failed to read frame header: EOF\n" },
      killed: { code: 3, stderr: 'Error: stream response "control-1" failed: session session:1 not found (status=404 code=session_not_found)\n' },
      slow: { code: null, signal: "SIGKILL" as const, timedOut: true, stderr: "" },
      slowConnection: { code: 4, stderr: "Error: connecting to Rex server unix:///tmp/rex.sock: timed out\n" },
      unstarted: { code: null, startError: "spawn EAGAIN", stderr: "" },
    };
    const restart = (view: keyof typeof views, before: Answer | undefined, now: Answer | undefined, panes = ["editor", "side"]) => {
      const processes: Record<string, Answer> = before ? { [block(2)]: before } : {};
      const cli = fakeCli(processes);
      const decision = planRelaunch(cli, target(["editor", "side"]).record, ALL, undefined);
      if (!decision.ok) throw new Error(decision.reason);
      if (now) processes[block(2)] = now;
      const call = cli.call.bind(cli);
      cli.call = ((op: string, argv: string[], options?: object) => op === "session-view"
        ? classifyRexFailure(op, { signal: null, timedOut: false, enoent: false, stdout: "", ...views[view] })
        : call(op as never, argv, options)) as typeof cli.call;
      return relaunchRestored(cli, decision.target, treeInput("editor | side"), panes);
    };
    const unreadable: Answer = { ok: false, reason: "no such block", outcome: "none" };
    for (const view of ["gone", "dropped", "killed"] as const) {
      expect(await restart(view, undefined, program("sleep")), view).toMatchObject({ failure: expect.stringMatching(/(?:no Rex server is running|EOF|not found).*\. Not restarted: side\. Run summon chapa again/), notices: [], notRestarted: ["side"] });
      // A pane that ran a program before the restart was never to get a line.
      expect(await restart(view, program("vim"), undefined), view).toMatchObject({ failure: expect.not.stringContaining("Not restarted"), notices: ["left as is: side runs vim"] });
      // One that could not be read then gets no line either.
      expect(await restart(view, unreadable, undefined), view).toMatchObject({ failure: expect.stringContaining(". Not restarted: side. Run"), notices: [], notRestarted: ["side"] });
      expect(await restart(view, undefined, undefined), view).toMatchObject({ failure: expect.not.stringContaining("Not restarted"), notRestarted: [] });
    }
    // A server that is only slow, or a rex that macOS could not start, can still run that program.
    for (const view of ["slow", "slowConnection", "unstarted"] as const) {
      const left = await restart(view, undefined, program("vim"));
      expect(left, view).toMatchObject({ notices: ["left as is: side runs vim"], notRestarted: [] });
      expect(left.failure, view).toBeUndefined();
      expect((await restart(view, undefined, undefined)).failure, view).toBeUndefined();
      const unread = await restart(view, unreadable, undefined);
      expect(unread, view).toMatchObject({ notices: ["left as is: side (its program could not be read)"], notRestarted: ["side"] });
      expect(unread.failure, view).toBeUndefined();
      // A pane without a command that the launcher does not count (a sidebar) got no line either.
      expect((await restart(view, undefined, unreadable, ["editor"])).failure, view).toContain(". Not restarted: side. Run");
    }
  });

  it("justStarted reads the age of a process from ps", () => {
    // `ps` counts in whole seconds, so 00:10 can be 9.1 s (charter finding F4 of v2.3.12: it typed at 9.4 s).
    for (const age of ["   00:09\n", "00:10"]) expect(justStarted(process.pid, () => age)).toBe(true);
    for (const age of ["00:11", "01:00", "01:00:01", "02-01:00:01", ""]) expect(justStarted(process.pid, () => age)).toBe(false);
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

  it.each([true, false])("a foreign view after a missing root receipt cannot confirm closure or permit a side write (empty %s)", async empty => {
    const cli = fakeCli({}, {}, ["editor"], () => empty ? [] : [1, 2]);
    const call = cli.call.bind(cli);
    cli.call = (op, argv, options) => {
      const result = call(op, argv, options);
      if (op === "session-view" && result.ok) {
        expect(cli.written).toEqual([block(1)]);
        return { ...result, json: { ...result.json as object, session_id: "session:0000aaaa-0000-0000-0000-000000000033" } };
      }
      return result;
    };
    let now = 0;
    const clock = { now: () => now, sleep: async (ms: number) => { now += ms; } };
    await expect(relaunchRestored(cli, target(["editor", "side"]), treeInput("editor | side"), ["editor", "side"], { clock, timeoutMs: 200, intervalMs: 100 })).rejects.toThrow("could not finish the restart");
    expect(now).toBe(200);
    expect(cli.written).toEqual([block(1)]);
    expect(readLaunchManifest("chapa", ID)).not.toBeNull();
  });

  it("waits for the root receipt before writing any other pane and retains the files on timeout", async () => {
    const layout = treeInput("editor | side");
    const cli = fakeCli({}, {}, ["editor"]);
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
    const cli = fakeCli(processes, {}, ["editor"]);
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

  // Finding G3 of the v2.3.12 recheck: a question that needs Enter took the line, and the launch reported a full restart.
  it("names a side pane that did not run its line; its setup file stays for a shell that is only slow", async () => {
    const panes = ["editor", "side", "shell"];
    let now = 0;
    const wait = { clock: { now: () => now, sleep: async (ms: number) => { now += ms; } }, intervalMs: 100, timeoutMs: 8000 };
    const layout = treeInput("editor | side | shell");
    expect(await relaunchRestored(fakeCli({}), target(panes), layout, panes, wait)).toMatchObject({ restarted: panes, notRestarted: [], notices: [] });
    expect(now).toBe(0);
    const again = (present?: () => number[] | undefined) => {
      for (const name of panes) rmSync(launchArtifactPaths("chapa", ID).pane(name).file, { force: true });
      return relaunchRestored(fakeCli({}, {}, ["side"], present), target(panes), layout, panes, wait);
    };
    const result = await again();
    expect(result).toMatchObject({ restarted: ["editor", "shell"], notRestarted: ["side"], notices: ["side did not run its restart line within 8 s: its shell may still be starting, or a question in its startup files took the line. If it stays empty, summon chapa --new-window starts the full layout"] });
    expect(now).toBe(8000);
    expect(existsSync(launchArtifactPaths("chapa", ID).paneSetup("side"))).toBe(true);
    // Closed, or Rex stopped, after the line was typed.
    expect(await again(() => [1, 3])).toMatchObject({ notRestarted: ["side"], notices: ["closed during the restart: side; summon chapa --new-window starts the full layout"] });
    const stopped = await again(() => undefined);
    expect(stopped).toMatchObject({ notices: [], failure: expect.stringContaining("server stopped. Not restarted: side.") });
  });

  // Finding G5 of the v2.3.12 recheck: the root pane ran, but dash could not start the command that writes its receipt.
  it("writes the receipt of a root pane that ran its line without one, and restarts the other panes", async () => {
    const paths = launchArtifactPaths("chapa", ID);
    let now = 0;
    const sleep = async (ms: number) => { now += ms; writeFileSync(paths.pid, `${process.pid}\n`); writeFileSync(paths.active, `${ID}\n`); };
    const cli = fakeCli({}, {}, ["editor"]);
    const result = await relaunchRestored(cli, target(["editor", "side"]), treeInput("editor | side"), ["editor", "side"], { clock: { now: () => now, sleep }, intervalMs: 100, timeoutMs: 8000 });
    expect(result).toMatchObject({ restarted: ["editor", "side"], notices: [] });
    expect(readFileSync(paths.pane("editor").file, "utf8")).toBe(`${SESSION}\n${block(1)}\n`);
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
