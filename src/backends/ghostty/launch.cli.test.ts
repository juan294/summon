import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "../../fixtures/cli-builds.js";
import { fakeTab, fakeTerminalId } from "../../fixtures/fake-osascript.js";
import type { FakeGhostty } from "../../fixtures/fake-osascript.js";
import { ghosttySandbox, ids, oneWindow, typed } from "../../fixtures/ghostty-sandbox.js";
import type { GhosttySandbox } from "../../fixtures/ghostty-sandbox.js";

// Real launches through the bundled CLI under a synthetic HOME, against a model of Ghostty behind a fake `osascript`:
// which panes of which tab a launch closes, builds in and types into.
let tempRoot = "";
let caseIndex = 0;
let root = "";
let sandbox: GhosttySandbox;
let ghostty: GhosttySandbox["ghostty"];

beforeAll(() => { tempRoot = mkdtempSync(join(tmpdir(), "summon-ghostty-cli-")); });
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));
beforeEach(() => {
  root = join(tempRoot, `case-${caseIndex++}`);
  sandbox = ghosttySandbox(root, cliBuild("unsplit"), ["alpha", "beta"]);
  ghostty = sandbox.ghostty;
});

const run = (...args: string[]) => sandbox.run(args);

// Review of v2.3.13: the launch built a workspace, although no pane can start in a file.
describe("a file in the place of the project directory", () => {
  it.each<[string, (file: string) => string[]]>([
    ["a path", (file) => [file]],
    ["a dry run", (file) => [file, "--dry-run"]],
    ["a registered name", () => ["filed"]],
    ["summon open", () => ["open", "filed"]],
  ])("is refused before anything is built: %s", async (_name, args) => {
    const file = join(root, "file");
    writeFileSync(file, "");
    writeFileSync(join(sandbox.summonDir, "projects"), `filed=${file}\n`);
    sandbox.config();
    ghostty.seed(oneWindow(fakeTab("own", 1)));
    const before = ghostty.read();
    const result = await run(...args(file));
    expect([result.status, result.stdout]).toEqual([1, ""]);
    expect(result.stderr).toContain(`summon: error: Not a directory: ${file}\n`);
    expect(ghostty.read()).toEqual(before);
    expect(existsSync(join(sandbox.summonDir, "status"))).toBe(false);
  });

  it.each([["a file", "Not a directory"], ["nothing", "Directory not found"]])("is named without raw control characters when the path leads to %s", async (found, reason) => {
    const path = join(root, "esc\u001b[31mred");
    if (found === "a file") writeFileSync(path, "");
    sandbox.config();
    const result = await run(path);
    expect([result.status, result.stdout]).toEqual([1, ""]);
    expect(result.stderr).toContain(`summon: error: ${reason}: ${join(root, "esc")}\\u001b[31mred\n`);
    expect(result.stderr).not.toContain("\u001b");
  });
});

describe("clean closes only the panes that Summon counted (sessions-tabs F1)", () => {
  it("builds in the counted tab and leaves the tab that is selected meanwhile alone", async () => {
    sandbox.config("clean=true", sandbox.onStart("state.windows[0].selected = 1;"));
    ghostty.seed(oneWindow(fakeTab("counted", 1, 2, 3), fakeTab("other", 11, 12)));
    const result = await run("alpha");
    expect(result).toMatchObject({ status: 0 });
    const [counted, other] = ghostty.read().windows[0]!.tabs;
    expect(ids(other!)).toEqual([fakeTerminalId(11), fakeTerminalId(12)]);
    expect(typed(other!)).toEqual([]);
    expect(ids(counted!)[0]).toBe(fakeTerminalId(1));
    expect(ids(counted!)).not.toContain(fakeTerminalId(2));
    expect(ids(counted!)).not.toContain(fakeTerminalId(3));
    expect(counted!.terminals[0]!.typed.join("\n")).toContain(join(root, "alpha"));
    expect(result.stdout).toContain("Clearing 2 stale panes");
  });

  it("keeps a workspace out of the newly selected tab when the counted tab has one pane", async () => {
    sandbox.config("clean=true", sandbox.onStart("state.windows[0].selected = 1;"));
    ghostty.seed(oneWindow(fakeTab("counted", 1), fakeTab("other", 11)));
    expect(await run("alpha")).toMatchObject({ status: 0 });
    const [counted, other] = ghostty.read().windows[0]!.tabs;
    expect(typed(other!)).toEqual([]);
    expect(ids(other!)).toEqual([fakeTerminalId(11)]);
    expect(counted!.terminals.length).toBeGreaterThan(1);
  });

  it.each([
    ["is closed", "state.windows[0].tabs.shift();"],
    ["gets another pane", "state.windows[0].tabs[0].terminals.push({ id: 'AAAAAAAA-0000-4000-8000-000000000099', typed: [] });"],
  ])("stops before it closes or types anything when the counted tab %s meanwhile", async (_name, change) => {
    sandbox.config("clean=true", sandbox.onStart(change));
    ghostty.seed(oneWindow(fakeTab("counted", 1, 2, 3), fakeTab("other", 11, 12)));
    const result = await run("alpha");
    expect(result.status).toBe(1);
    const { tabs } = ghostty.read().windows[0]!;
    const other = tabs.at(-1)!;
    expect(ids(other)).toEqual([fakeTerminalId(11), fakeTerminalId(12)]);
    if (tabs.length === 2) expect(ids(tabs[0]!)).toEqual([1, 2, 3, 99].map(fakeTerminalId));
    expect(tabs.flatMap(typed)).toEqual([]);
    expect(result.stderr).toContain("Nothing was closed or typed.");
    expect(result.stderr).not.toContain("summon-tab-changed");
    expect(result.stderr.match(/summon: error:/g)).toHaveLength(1);
  });

  // Recheck finding N1 (S3) of v2.3.13: the tab was read only after these questions.
  it.each<[string, string[], Record<string, string>, number[]]>([
    ["the trust question, with clean", ["clean=true"], {}, [1]],
    ["the trust question, without clean", [], {}, [1, 2, 3]],
    ["the question about a nested workspace", ["clean=true"], { SUMMON_WORKSPACE: "1" }, [1, 2, 3]],
  ])("builds in the first tab when another one is selected during %s", async (question, config, env, kept) => {
    sandbox.config(...config);
    if (question.startsWith("the trust")) writeFileSync(join(root, "alpha", ".summon"), "editor=editor\n");
    ghostty.seed(oneWindow(fakeTab("first", 1, 2, 3), fakeTab("other", 11, 12, 13)));
    const result = await sandbox.run(["alpha"], { env, answers: ["y"], whileAsked: () => {
      const state = ghostty.read();
      state.windows[0]!.selected = 1;
      ghostty.seed(state);
    } });
    expect(result.status, result.stdout).toBe(0);
    const [first, other] = ghostty.read().windows[0]!.tabs;
    expect(ids(other!)).toEqual([11, 12, 13].map(fakeTerminalId));
    expect(typed(other!)).toEqual([]);
    expect(ids(first!).filter((id) => [1, 2, 3].map(fakeTerminalId).includes(id))).toEqual(kept.map(fakeTerminalId));
    expect(typed(first!).join("\n")).toContain(join(root, "alpha"));
    expect(ghostty.read().log!.filter((script) => script.includes("SUMMON_TAB_V1"))).toHaveLength(1);
  });

  // Second recheck of v2.3.13 (sessions-tabs M1): a failed read was repeated after the question, in the other tab.
  it.each<[string, Partial<ReturnType<typeof ghostty.read>>, number[]]>([
    ["cannot be read, so nothing is closed", { ...oneWindow(fakeTab("first", 1, 2, 3), fakeTab("other", 11, 12, 13)), fail: { probe: "timeout" } }, [11, 12, 13]],
    ["does not exist, because Ghostty does not run, so the restored panes are closed", { front: 0, windows: [], restores: oneWindow(fakeTab("other", 11, 12, 13)).windows }, [11]],
  ])("with clean, when the tab at the question %s", async (_case, before, kept) => {
    sandbox.config("clean=true");
    writeFileSync(join(root, "alpha", ".summon"), "editor=editor\n");
    ghostty.seed({ front: 0, windows: [], ...before });
    const result = await sandbox.run(["alpha"], { answers: ["y"], whileAsked: () => {
      const { fail: _fail, ...state } = ghostty.read();
      if (state.windows[0]) state.windows[0].selected = 1;
      ghostty.seed(state);
    } });
    expect(result.status, result.stdout).toBe(0);
    const other = ghostty.read().windows[0]!.tabs.find((tab) => tab.id === "other")!;
    expect(ids(other).filter((id) => [11, 12, 13].map(fakeTerminalId).includes(id))).toEqual(kept.map(fakeTerminalId));
    expect(result.stdout.includes("so clean closes none")).toBe(kept.length === 3);
  });

  it("does not repeat a failed read at the next question", async () => {
    sandbox.config();
    writeFileSync(join(root, "alpha", ".summon"), "editor=editor\n");
    ghostty.seed({ ...oneWindow(fakeTab("first", 1)), fail: { probe: "timeout" } });
    const result = await sandbox.run(["alpha"], { env: { SUMMON_WORKSPACE: "1" }, answers: ["y", "y"] });
    expect(result.status, result.stdout).toBe(0);
    expect(ghostty.read().log!.filter((script) => script.includes("SUMMON_TAB_V1"))).toHaveLength(1);
  });

  it.each<[string, string[], number]>([["open", ["open"], 1], ["open, without a launch", ["open", "--dry-run"], 0]])("builds in the first tab when another one is selected during the question of summon %s", async (_case, args, counts) => {
    sandbox.config("clean=true");
    ghostty.seed(oneWindow(fakeTab("first", 1, 2, 3), fakeTab("other", 11, 12, 13)));
    const result = await sandbox.run(args, { answers: ["1"], whileAsked: () => {
      const state = ghostty.read();
      state.windows[0]!.selected = 1;
      ghostty.seed(state);
    } });
    expect(result.status, result.stdout).toBe(0);
    const [first, other] = ghostty.read().windows[0]!.tabs;
    expect(ids(other!)).toEqual([11, 12, 13].map(fakeTerminalId));
    expect(typed(first!).length > 0).toBe(counts > 0);
    expect((ghostty.read().log ?? []).filter((script) => script.includes("SUMMON_TAB_V1"))).toHaveLength(counts);
  });

  it("builds in the first tab when another one is selected during the first-run setup", async () => {
    rmSync(join(sandbox.summonDir, "config"), { force: true });
    rmSync(join(sandbox.summonDir, "projects"));
    for (const tool of ["vim", "lazygit"]) sandbox.executable(tool, "#!/bin/sh\n");
    ghostty.seed(oneWindow(fakeTab("first", 1, 2, 3), fakeTab("other", 11, 12, 13)));
    const result = await sandbox.run([join(root, "alpha"), "--clean"], { answers: Array<string>(12).fill(""), whileAsked: () => {
      const state = ghostty.read();
      state.windows[0]!.selected = 1;
      ghostty.seed(state);
    } });
    expect(result.status, result.stdout).toBe(0);
    const [first, other] = ghostty.read().windows[0]!.tabs;
    expect(ids(other!)).toEqual([11, 12, 13].map(fakeTerminalId));
    expect(typed(first!).join("\n")).toContain(join(root, "alpha"));
  });

  it("an untrusted project file off a terminal asks nothing, so Ghostty is not asked either", async () => {
    writeFileSync(join(root, "alpha", ".summon"), "editor=editor\n");
    ghostty.seed(oneWindow(fakeTab("first", 1, 2)));
    expect(await run("alpha")).toMatchObject({ status: 1 });
    expect(ghostty.read().log ?? []).toEqual([]);
  });

  it("a dry run asks the trust question, and Ghostty nothing", async () => {
    sandbox.config("clean=true");
    writeFileSync(join(root, "alpha", ".summon"), "editor=editor\n");
    ghostty.seed(oneWindow(fakeTab("first", 1, 2)));
    const result = await sandbox.run(["alpha", "--dry-run"], { answers: ["y"] });
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toContain("Trust this file and continue?");
    expect(ghostty.read().log ?? []).toEqual([]);
  });

  it("closes nothing when the panes of the tab cannot be read", async () => {
    sandbox.config("clean=true");
    ghostty.seed({ ...oneWindow(fakeTab("tab", 1, 2, 3)), fail: { probe: "no" } });
    const result = await run("alpha");
    expect(result.status).toBe(0);
    expect(ids(ghostty.read().windows[0]!.tabs[0]!).slice(0, 3)).toEqual([1, 2, 3].map(fakeTerminalId));
    expect(result.stderr).toContain("closes none");
  });

  it.each([1, 3])("two launches at once in a tab with %i pane(s): one builds, the other stops", async (panes) => {
    sandbox.config("clean=true", sandbox.meet());
    ghostty.seed(oneWindow(fakeTab("tab", ...Array.from({ length: panes }, (_, i) => i + 1))));
    const results = await Promise.all([run("alpha"), run("beta")]);
    expect(results.map((result) => result.status).sort()).toEqual([0, 1]);
    const winner = results[0].status === 0 ? "alpha" : "beta";
    const loser = winner === "alpha" ? "beta" : "alpha";
    const [tab] = ghostty.read().windows[0]!.tabs;
    expect(typed(tab!).join("\n")).toContain(join(root, winner));
    expect(typed(tab!).join("\n")).not.toContain(join(root, loser));
    expect(results.find((result) => result.status === 1)!.stderr).toContain("Nothing was closed or typed.");
    expect(readdirSync(join(root, "home", ".config", "summon", "status")).filter((name) => name.endsWith(".lock"))).toEqual([]);
  });

  it("two new tabs at once: each project gets its own", async () => {
    sandbox.config(sandbox.meet());
    ghostty.seed(oneWindow(fakeTab("tab", 1)));
    const results = await Promise.all([run("alpha", "--new-tab"), run("beta", "--new-tab")]);
    expect(results.map((result) => result.status)).toEqual([0, 0]);
    const { tabs } = ghostty.read().windows[0]!;
    expect(tabs).toHaveLength(3);
    for (const tab of tabs.slice(1)) {
      const text = typed(tab).join("\n");
      expect([text.includes(join(root, "alpha")), text.includes(join(root, "beta"))].filter(Boolean)).toHaveLength(1);
    }
    expect(existsSync(join(root, "ghostty.json.busy"))).toBe(false);
  });
});

// Review Z1: the launch took what was in front after its keystroke. A window or tab that the user clicked at that moment
// got the panes, and was closed when the launch failed.
describe("--new-window and --new-tab use what they open, not what comes forward at that moment", () => {
  const seed = (comesForward: FakeGhostty["comesForward"], fail?: Record<string, string>) => ghostty.seed({
    front: 0,
    windows: [{ id: "w1", selected: 0, tabs: [fakeTab("a", 1), fakeTab("b", 2)] }, { id: "w2", selected: 0, tabs: [fakeTab("c", 3), fakeTab("d", 4)] }],
    comesForward,
    ...(fail && { fail }),
  });
  const own = (state: FakeGhostty) => state.windows.map((window) => window.tabs.filter((tab) => /^[abcd]$/.test(tab.id)));

  it.each<[string, string, NonNullable<FakeGhostty["comesForward"]>]>([
    ["a window after Cmd+N", "--new-window", { when: "after", window: 1, tab: 1 }],
    ["a window after Cmd+T", "--new-tab", { when: "after", window: 1, tab: 1 }],
    ["a tab of the same window after Cmd+T", "--new-tab", { when: "after", window: 0, tab: 1 }],
    ["a window before Cmd+T", "--new-tab", { when: "before", window: 1, tab: 0 }],
  ])("%s", async (_name, flag, comesForward) => {
    sandbox.config();
    seed(comesForward);
    const before = own(ghostty.read());
    expect(await run("alpha", flag)).toMatchObject({ status: 0 });
    const after = ghostty.read();
    expect(own(after).slice(0, 2)).toEqual(before);
    const opened = flag === "--new-window" ? after.windows[2]!.tabs : after.windows[0]!.tabs.slice(2);
    expect(opened).toHaveLength(1);
    expect(opened[0]!.terminals.length).toBeGreaterThan(1);
    expect(typed(opened[0]!).join("\n")).toContain(join(root, "alpha"));

    // The same, and then the launch fails: only what it opened is closed.
    seed(comesForward, { alpha: "boom" });
    expect(await run("alpha", flag)).toMatchObject({ status: 1 });
    expect(ghostty.read().windows.map((window) => window.tabs)).toEqual(before);
  });

  it.each([["--new-window", "window"], ["--new-tab", "tab"]])("%s stops when the new one closes again at once", async (flag, kind) => {
    sandbox.config();
    seed({ when: "after", window: 0, tab: 1, closes: true });
    const before = own(ghostty.read());
    const result = await run("alpha", flag);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`summon: error: Ghostty did not open a new ${kind} after multiple attempts.`);
    expect(ghostty.read().windows.map((window) => window.tabs)).toEqual(before);
  });

  it.each([[[]], [["--new-tab"]]])("a Ghostty without a window is named, with what to do (%j)", async (flags) => {
    sandbox.config();
    ghostty.seed({ front: 0, windows: [] });
    const result = await run("alpha", ...flags);
    expect(result.stderr).toContain("summon: error: Ghostty has no open window. Open one and run summon again, or use --new-window.\n");
    expect(result.stderr).not.toMatch(/-17\d\d/);
    expect(result.status).not.toBe(0);
    expect(ghostty.read().windows).toEqual([]);
    expect(await run("alpha", "--new-window")).toMatchObject({ status: 0 });
  });

  // Ghostty with macos-applescript = false answers every question with an empty list, also when it has windows.
  it.each([[[]], [["--new-tab"]], [["--new-window"]]])("a Ghostty with AppleScript switched off still names its setting (%j)", async (flags) => {
    sandbox.config();
    ghostty.seed({ front: 0, windows: [], fail: { alpha: "Ghostty got an error: AppleScript is disabled by the macos-applescript configuration. (-1743)" } });
    const result = await run("alpha", ...flags);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("AppleScript is disabled by the macos-applescript configuration. (-1743)");
    expect(result.stderr).not.toContain("no open window");
  });
});

describe("a launch into the current tab stays in the tab that was selected when it started", () => {
  /** The user, or the launch it waits for, selects the second tab. */
  const selectOther = () => {
    const state = ghostty.read();
    state.windows[0]!.selected = 1;
    ghostty.seed(state);
  };
  const expectFirstTab = (project: string) => {
    const [first, other] = ghostty.read().windows[0]!.tabs;
    expect(typed(other!)).toEqual([]);
    expect(ids(other!)).toEqual([fakeTerminalId(11)]);
    expect(first!.terminals[0]!.typed.join("\n")).toContain(join(root, project));
  };

  it.each([
    ["direct", ["beta"]],
    ["with clean", ["beta", "--clean"]],
    ["as the first of a session", ["session", "--all"]],
  ])("while it waits for another launch, and it says that it waits (%s)", async (_name, args) => {
    sandbox.config();
    ghostty.seed(oneWindow(fakeTab("first", 1), fakeTab("other", 11)));
    const result = await sandbox.run(args, { onOutput: sandbox.heldLock(selectOther) });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("summon: note: waiting for another summon launch in Ghostty to finish.\n");
    expectFirstTab(args[0] === "session" ? "alpha" : "beta");
  });

  it("while an install that it offered runs", async () => {
    const files = [join(root, "ghostty.json"), join(root, "bin", "lazygit")].map((file) => JSON.stringify(file));
    sandbox.executable("brew", `#!${process.execPath}
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(${files[0]}, "utf8"));
state.windows[0].selected = 1;
fs.writeFileSync(${files[0]}, JSON.stringify(state));
fs.writeFileSync(${files[1]}, "#!/bin/sh\\n", { mode: 0o755 });
`);
    sandbox.config("sidebar=lazygit");
    ghostty.seed(oneWindow(fakeTab("first", 1), fakeTab("other", 11)));
    const result = await sandbox.run(["alpha"], { answers: ["y"] });
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).toContain("Running: brew install lazygit");
    expectFirstTab("alpha");
  });
});

describe("Ghostty does not run when the launch starts (review finding R9 of v2.3.13)", () => {
  const launch = async (...config: string[]) => {
    sandbox.config(...config, sandbox.onStart("state.log = [...(state.log ?? []), state.restores ? 'off' : 'on'];"));
    ghostty.seed({ front: 0, windows: [], restores: oneWindow(fakeTab("restored", 1, 2, 3)).windows });
    const result = await sandbox.run(["alpha"], { env: { TERM_PROGRAM: "Apple_Terminal" } });
    expect(result.status, result.stderr).toBe(0);
    const { log, windows } = ghostty.read();
    const [restored] = windows[0]!.tabs;
    expect(restored!.terminals[0]!.typed.join("\n")).toContain(join(root, "alpha"));
    return { result, atOnStart: log!.find((line) => line === "on" || line === "off"), left: [1, 2, 3].map(fakeTerminalId).filter((id) => ids(restored!).includes(id)) };
  };

  it("with clean the panes that it restores are closed", async () => {
    const { result, left } = await launch("clean=true");
    expect(result.stdout).toContain("Clearing 2 stale panes");
    expect(result.stderr).not.toContain("closes none");
    expect(left).toEqual([fakeTerminalId(1)]);
  });

  it("without clean it starts after on-start, and its panes stay", async () => {
    expect(await launch()).toMatchObject({ atOnStart: "off", left: [1, 2, 3].map(fakeTerminalId) });
  });
});

describe("a launch without clean stays in the tab that was selected before on-start", () => {
  const counts = () => (ghostty.read().log ?? []).filter((script) => script.includes("SUMMON_TAB_V1")).length;

  it.each([
    ["", []],
    [" inside a workspace, where clean does nothing", ["clean=true"]],
  ])("the user selects another tab meanwhile%s", async (where, config) => {
    sandbox.config(...config, sandbox.onStart("state.windows[0].selected = 1;"));
    ghostty.seed(oneWindow(fakeTab("first", 1, 2, 3), fakeTab("other", 11, 12)));
    expect(await sandbox.run(["alpha"], { env: where ? { SUMMON_WORKSPACE: "1" } : {} })).toMatchObject({ status: 0 });
    const [first, other] = ghostty.read().windows[0]!.tabs;
    expect(typed(other!)).toEqual([]);
    expect(ids(other!)).toEqual([fakeTerminalId(11), fakeTerminalId(12)]);
    expect(first!.terminals[0]!.typed.join("\n")).toContain(join(root, "alpha"));
    expect(ids(first!).slice(0, 3)).toEqual([1, 2, 3].map(fakeTerminalId)); // clean is off: nothing is closed
  });

  it("the user splits or closes other panes of the tab meanwhile, which is no reason to stop", async () => {
    sandbox.config(sandbox.onStart("state.windows[0].tabs[0].terminals.splice(1, 1, { id: 'AAAAAAAA-0000-4000-8000-000000000099', typed: [] });"));
    ghostty.seed(oneWindow(fakeTab("first", 1, 2)));
    expect(await run("alpha")).toMatchObject({ status: 0 });
    const [first] = ghostty.read().windows[0]!.tabs;
    expect(ids(first!).slice(0, 2)).toEqual([1, 99].map(fakeTerminalId));
    expect(first!.terminals[0]!.typed.join("\n")).toContain(join(root, "alpha"));
    expect(first!.terminals[1]!.typed).toEqual([]);
  });

  it("stops before it types or splits anything when the first pane closes meanwhile", async () => {
    sandbox.config(sandbox.onStart("state.windows[0].tabs[0].terminals.shift();"));
    ghostty.seed(oneWindow(fakeTab("first", 1, 2), fakeTab("other", 11)));
    const result = await run("alpha");
    expect(result.status).toBe(1);
    expect(ghostty.read().windows[0]!.tabs.map(ids)).toEqual([[fakeTerminalId(2)], [fakeTerminalId(11)]]);
    expect(ghostty.read().windows[0]!.tabs.flatMap(typed)).toEqual([]);
    expect(result.stderr).toContain("Nothing was closed or typed.");
    expect(result.stderr.match(/summon: error:/g)).toHaveLength(1);
  });

  it("uses the selected tab as before when the tab cannot be read", async () => {
    sandbox.config(sandbox.onStart("state.windows[0].selected = 1;"));
    ghostty.seed({ ...oneWindow(fakeTab("first", 1), fakeTab("other", 11)), fail: { probe: "no" } });
    const result = await run("alpha");
    expect(result.status).toBe(0);
    expect(typed(ghostty.read().windows[0]!.tabs[1]!).join("\n")).toContain(join(root, "alpha"));
    expect(result.stderr).not.toContain("closes none");
  });

  it("reads the tab once, and never for a launch in a new tab or window", async () => {
    const hook = sandbox.onStart("");
    const calls = async (config: string[], ...flags: string[]) => {
      sandbox.config(...config);
      ghostty.seed(oneWindow(fakeTab("first", 1)));
      expect((await run("alpha", ...flags)).status).toBe(0);
      return [ghostty.read().log!.length, counts()];
    };
    expect(await calls([])).toEqual([3, 1]); // the tab, the Accessibility check and the launch script
    expect(await calls([hook])).toEqual([3, 1]);
    expect(await calls([hook], "--new-tab")).toEqual([2, 0]);
    expect(await calls([hook], "--new-window")).toEqual([2, 0]);
  });
});

describe("a failed Ghostty script is reported once, in readable words (sessions-tabs F10)", () => {
  const HELP = "Check that Ghostty is running and has access in System Settings > Privacy & Security (Accessibility and Automation), or run summon doctor.";

  it("shows the script's error once, without the rollback mark or the osascript command", async () => {
    sandbox.config();
    ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { alpha: "Ghostty got an error: boom (-2700)" } });
    const result = await run("alpha", "--new-tab");
    expect(result.status).toBe(1);
    expect(result.stderr).toBe(`Summoning alpha…\nsummon: error: Failed to execute workspace script: Ghostty got an error: boom (-2700). ${HELP}\nRe-run with SUMMON_DEBUG=1 for full details.\n`);
    // The mark still does its work: the tab the launch opened is closed again.
    expect(ghostty.read().windows[0]!.tabs.map((tab) => tab.id)).toEqual(["tab"]);
  });

  it("a session names the project once, with the same error", async () => {
    sandbox.config();
    ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { alpha: "Ghostty got an error: boom (-2700)" } });
    const result = await run("session", "--all");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`summon: error: launching alpha: Failed to execute workspace script: Ghostty got an error: boom (-2700). ${HELP}\n`);
    expect(result.stderr.match(/boom/g)).toHaveLength(1);
  });

  it("an index that is not there (-1719) is no permission problem, and the new tab is closed again", async () => {
    sandbox.config();
    ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { alpha: "System Events got an error: Can’t get window 1 of process \"Ghostty\". Invalid index. (-1719)" } });
    const result = await run("alpha", "--new-tab");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(`Invalid index. (-1719). ${HELP}\n`);
    expect(ghostty.read().windows[0]!.tabs.map((tab) => tab.id)).toEqual(["tab"]);
  });

  it("a missing Accessibility permission is one line that says what to do", async () => {
    sandbox.config();
    ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { access: "osascript is not allowed assistive access. (-1719)" } });
    const result = await run("alpha");
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("summon: error: Accessibility permission is required to launch workspaces. Find Ghostty in System Settings > Privacy & Security > Accessibility and enable it, or run summon doctor to check all permissions.\n");
  });

  it("a tab that does not open gives one readable line", async () => {
    sandbox.config();
    ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { beta: "summon-newtab-failed (-2700)" } });
    const session = await run("session", "--all");
    expect(session.status).toBe(0);
    expect(session.stderr).toBe("Summoning alpha…\n✓ Workspace ready.\nSummoning beta…\nsummon: warning: [2/2] beta: tab failed to open — continuing.\n");
    const direct = await run("beta", "--new-tab");
    expect(direct.status).toBe(1);
    expect(direct.stderr).toBe("Summoning beta…\nsummon: error: Ghostty did not open a new tab after multiple attempts.\nRe-run with SUMMON_DEBUG=1 for full details.\n");
  });
});

describe("a launch lock that cannot be used is found before anything runs", () => {
  const lock = () => join(sandbox.summonDir, "status", ".ghostty.launch.lock");
  const ran = () => existsSync(join(root, "ran"));

  it.each([
    ["a file in its place", () => writeFileSync(lock(), ""), "is not a directory, so it cannot serve as a lock. Make sure no summon process is running, then remove it by hand."],
    ["a foreign file in it", () => { mkdirSync(lock()); writeFileSync(join(lock(), "notes.txt"), ""); }, "notes.txt"],
  ])("%s", async (_name, damage, reason) => {
    sandbox.config(`on-start=/usr/bin/touch ${join(root, "ran")}`);
    ghostty.seed(oneWindow(fakeTab("tab", 1)));
    mkdirSync(join(sandbox.summonDir, "status"), { recursive: true });
    damage();
    for (const flags of [[], ["--dry-run"]]) {
      const result = await run("alpha", ...flags);
      expect(result.status).toBe(2);
      expect(result.stdout + result.stderr).toContain(reason);
      expect(result.stderr).not.toContain("waiting for another");
    }
    expect(ran()).toBe(false);
    expect(typed(ghostty.read().windows[0]!.tabs[0]!)).toEqual([]);
  });

  it("the lock of a launch that was killed stops nothing", async () => {
    sandbox.config(`on-start=/usr/bin/touch ${join(root, "ran")}`);
    ghostty.seed(oneWindow(fakeTab("tab", 1)));
    mkdirSync(lock(), { recursive: true });
    writeFileSync(join(lock(), "99999999-00000000-0000-4000-8000-000000000000.owner"), "");
    expect(await run("alpha")).toMatchObject({ status: 0 });
    expect(ran()).toBe(true);
    expect(existsSync(lock())).toBe(false);
  });
});

it("a waiting launch of a session keeps its progress line apart from the other lines", async () => {
  sandbox.config();
  ghostty.seed(oneWindow(fakeTab("tab", 1)));
  const release = sandbox.heldLock();
  let due = 0;
  // The spinner of the session draws every 80 ms: keep the lock for some frames.
  const onOutput = (output: string) => {
    if (due || !output.includes("waiting for another")) return;
    due = Date.now();
    setTimeout(() => release(output), 400);
  };
  const result = await sandbox.run(["session", "--all"], { answers: [], env: { NO_COLOR: "", FORCE_COLOR: "1" }, onOutput });
  expect(result.status, result.stdout).toBe(0);
  expect(result.stdout).toContain("[1/2] Summoning alpha...");
  expect(result.stdout).toContain("Summoning alpha…");
  // On screen, the label must follow a line end or an erased line, never the frame before it.
  expect(result.stdout).not.toMatch(/\.\.\.(?:Summoning|summon:)/);
});
