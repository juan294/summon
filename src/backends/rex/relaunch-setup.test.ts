import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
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
const { launchArtifactPaths, paneSetupInput, removePaneSetup, writePaneSetup } = await import("../../launch-identity.js");
const { relaunchRestored, paneSetupScriptsPreview } = await import("./relaunch.js");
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
    expect(lines[0]).toBe(`rm -f '${launchArtifactPaths("chapa", ID).paneSetup("editor")}'`);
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
        rex: { server: "unix:///tmp/rex.sock", hostId: "host-1", sessionId: SESSION, windowId: "window:1", rootBlockId: block(1), blocks },
      },
      panes: blocks.map((b) => ({ block: b, program: "zsh", shell: true, fish: false })),
    };
  }

  it("a pane the restored session lacks is named in a note and left out of the record, so the launch can still end", async () => {
    const [root, other] = startupPanes(input()).map((pane) => pane.name);
    const writes: string[] = [];
    const cli = { binary: "/mock/rex", server: "unix:///tmp/rex.sock", call: (op: string, argv: string[]) => { writes.push(argv[argv.indexOf("-b") + 1]!); return { ok: true, op, stdout: "{}", json: {} }; } } as unknown as import("./cli.js").RexCli;
    const result = await relaunchRestored(cli, target([root!]), input(), [root!, other!]);
    expect(result.panes).toEqual([root]);
    expect(result.identity.blocks.map((b) => b.name)).toEqual([root]);
    expect(writes).toEqual([block(1)]);
    expect(result.notices).toEqual([`not in the restored session: ${other}; summon chapa --new-window starts the full layout`]);
  });

  it("a layout whose first pane is not the restored root cannot restart there: the dry run says so as the real run does", () => {
    const [root, other] = startupPanes(input()).map((pane) => pane.name);
    const swapped = target([other!, root!]);
    expect(() => paneSetupScriptsPreview(swapped, input())).toThrow(`Workspace [chapa] was restored by Rex with root pane ${other}, but the layout now starts with ${root}. Run summon chapa --new-window for the new layout.`);
  });
});
