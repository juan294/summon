import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "../fixtures/cli-builds.js";
import { fakeTab, fakeTerminalId } from "../fixtures/fake-osascript.js";
import { ghosttySandbox, oneWindow, typed } from "../fixtures/ghostty-sandbox.js";
import type { GhosttySandbox } from "../fixtures/ghostty-sandbox.js";

// `summon session` through the bundled CLI under a synthetic HOME, against a model of Ghostty behind a fake `osascript`.
const HAS_CHFLAGS = spawnSync("/usr/bin/chflags", ["nouchg", "/nonexistent-summon-probe"], { stdio: "ignore" }).error === undefined;
let tempRoot = "";
let caseIndex = 0;
let root = "";
let sandbox: GhosttySandbox;

beforeAll(() => { tempRoot = mkdtempSync(join(tmpdir(), "summon-session-cli-")); });
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));
beforeEach(() => {
  root = join(tempRoot, `case-${caseIndex++}`);
  sandbox = ghosttySandbox(root, cliBuild("unsplit"), ["alpha", "beta", "gamma"]);
  sandbox.config();
  sandbox.ghostty.seed(oneWindow(fakeTab("tab", 1)));
});

const session = (name: string, ...projects: string[]) => writeFileSync(join(sandbox.summonDir, "sessions", name), `${projects.join("\n")}\n`);
const layout = (name: string, ...lines: string[]) => {
  mkdirSync(join(sandbox.summonDir, "layouts"), { recursive: true });
  writeFileSync(join(sandbox.summonDir, "layouts", name), [...lines, ""].join("\n"));
};
/** Per window, which project each tab was built for; `-` is a tab nothing was typed into. */
const places = (): string[][] => sandbox.ghostty.read().windows.map((window) => window.tabs.map((tab) => {
  const text = typed(tab).join("\n");
  return ["alpha", "beta", "gamma"].filter((name) => text.includes(join(root, name))).join("+") || "-";
}));

describe("where a launch opens (sessions-tabs F2)", () => {
  it.each([
    ["new-window=true", "--new-tab", [["-", "alpha"]]],
    ["new-tab=true", "--new-window", [["-"], ["alpha"]]],
  ])("with %s in the config, %s wins", async (key, flag, expected) => {
    sandbox.config(key);
    const result = await sandbox.run(["alpha", flag]);
    expect([result.status, result.stderr]).toEqual([0, "Summoning alpha…\n✓ Workspace ready.\n"]);
    expect(places()).toEqual(expected);
  });

  it.each(["machine config", "layout"])("a session opens its first project in a new window for new-window=true in the %s, and the others as tabs", async (where) => {
    if (where === "layout") {
      layout("wide", "new-window=true");
      sandbox.config("layout=wide");
    } else {
      sandbox.config("new-window=true");
    }
    const result = await sandbox.run(["session", "--all"]);
    expect(result.status, result.stderr).toBe(0);
    expect(places()).toEqual([["-"], ["alpha", "beta", "gamma"]]);
  });

  it("two opposite config keys are refused by their names, before on-start runs", async () => {
    const ran = join(root, "ran");
    sandbox.config("new-window=true", "new-tab=true", `on-start=/usr/bin/touch ${ran}`);
    const result = await sandbox.run(["alpha"]);
    expect([result.status, result.stderr]).toEqual([1, "summon: error: new-window and new-tab are both true in the config. Set one of them to false, or pass --new-window or --new-tab.\n"]);
    expect(() => readFileSync(ran)).toThrow("ENOENT");
    expect(places()).toEqual([["-"]]);
    // A flag decides, also over both keys.
    expect((await sandbox.run(["alpha", "--new-tab"])).status).toBe(0);
    expect(places()).toEqual([["-", "alpha"]]);
  });
});

it("a flag wins over a project's own .summon; a layout chosen by flag is still the lowest layer (sessions-tabs F11)", async () => {
  layout("mine", "panes=4");
  writeFileSync(join(root, "beta", ".summon"), "layout=mine\nstarship-preset=nerd-font-symbols\n");
  writeFileSync(join(root, "gamma", ".summon"), "panes=3\n");
  for (const name of ["beta", "gamma"]) expect((await sandbox.run(["trust", join(root, name)])).status).toBe(0);
  const headers = async (key: string, ...flags: string[]) => {
    const { stdout } = await sandbox.run(["session", "--all", "--dry-run", ...flags]);
    return stdout.split("\n").filter((line) => line.startsWith(`-- ${key}: `)).map((line) => /^-- [\w ]+: ([\w-]+)/.exec(line)?.[1]);
  };
  expect(await headers("Layout")).toEqual(["2", "4", "3"]); // editor panes of alpha, beta, gamma
  expect(await headers("Layout", "--panes", "1")).toEqual(["1", "1", "1"]);
  expect(await headers("Layout", "--layout", "minimal")).toEqual(["1", "1", "3"]);
  expect(await headers("Starship preset")).toEqual(["nerd-font-symbols"]);
  expect(await headers("Starship preset", "--starship-preset", "tokyo-night")).toEqual(["tokyo-night", "tokyo-night", "tokyo-night"]);
});

describe("a stopped session says what was launched and where it stopped (sessions-tabs F3)", () => {
  const UNSAFE = "sidebar=sidebar | cat";
  const untilBeta = ["Session stopped at beta [2/3].", "Already launched: alpha", "Not started: gamma", ""].join("\n");

  it("a command that needs a confirmation without a terminal exits 2 and names the project", async () => {
    writeFileSync(join(root, "beta", ".summon"), `${UNSAFE}\n`);
    expect((await sandbox.run(["trust", join(root, "beta")])).status).toBe(0);
    const result = await sandbox.run(["session", "--all"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("summon: error: dangerous shell commands require interactive confirmation but stdin is not a TTY.\n");
    expect(result.stderr.endsWith(untilBeta), result.stderr).toBe(true);
    expect(places()).toEqual([["alpha"]]);
  });

  it("a declined command exits 130", async () => {
    writeFileSync(join(root, "beta", ".summon"), `${UNSAFE}\n`);
    expect((await sandbox.run(["trust", join(root, "beta")])).status).toBe(0);
    const result = await sandbox.run(["session", "--all"], { answers: ["n"] });
    expect(result.status, result.stdout).toBe(130);
    expect(result.stdout.replaceAll("\r\n", "\n")).toContain(`Aborted.\n${untilBeta}`);
  });

  it("a failed script exits 1", async () => {
    sandbox.ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { beta: "boom" } });
    const result = await sandbox.run(["session", "--all"]);
    expect(result.status).toBe(1);
    expect(result.stderr.endsWith(untilBeta), result.stderr).toBe(true);
  });

  it("names the projects before it that were skipped or whose tab did not open", async () => {
    writeFileSync(join(root, "alpha", ".summon"), "panes=1\n"); // not trusted
    sandbox.ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { gamma: "boom" } });
    const skipped = await sandbox.run(["session", "--all"]);
    expect(skipped.stderr.endsWith("Session stopped at gamma [3/3].\nAlready launched: beta\nSkipped (untrusted): alpha\n"), skipped.stderr).toBe(true);

    rmSync(join(root, "alpha", ".summon"));
    sandbox.ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { beta: "summon-newtab-failed (-2700)", gamma: "boom" } });
    const failed = await sandbox.run(["session", "--all"]);
    expect(failed.stderr.endsWith("Session stopped at gamma [3/3].\nAlready launched: alpha\nFailed (tab did not open): beta\n"), failed.stderr).toBe(true);
  });

  // Review finding R10 of v2.3.13: all launches in Ghostty share this lock, so the next project cannot start either.
  it("a launch lock that cannot be used stops the session, it does not skip every project", async () => {
    sandbox.ghostty.seed(oneWindow(fakeTab("tab", 1)));
    mkdirSync(join(sandbox.summonDir, "status"), { recursive: true });
    writeFileSync(join(sandbox.summonDir, "status", ".ghostty.launch.lock"), "");
    for (const flags of [[], ["--dry-run"]]) {
      const result = await sandbox.run(["session", "--all", ...flags]);
      expect(result.status).toBe(2);
      expect((result.stdout + result.stderr).match(/\.ghostty\.launch\.lock is not a directory/g)).toHaveLength(1);
      expect(result.stderr.endsWith("Session stopped at alpha [1/3].\nNot started: beta, gamma\n"), result.stderr).toBe(true);
      expect(result.stdout + result.stderr).not.toContain("Skipped");
    }
    expect(sandbox.ghostty.read().log ?? []).toEqual([]);
  });

  it("the first project says that nothing was launched before it", async () => {
    sandbox.ghostty.seed({ ...oneWindow(fakeTab("tab", 1)), fail: { alpha: "boom" } });
    const result = await sandbox.run(["session", "--all"]);
    expect(result.stderr.endsWith("Session stopped at alpha [1/3].\nNot started: beta, gamma\n"), result.stderr).toBe(true);
  });
});

/** Under Rex: a server that answers and has no session. */
const underRex = () => {
  sandbox.executable("rex", `#!${process.execPath}
const a = process.argv.slice(2).join(" ");
if (a.includes("whoami")) console.log(JSON.stringify({ host_id: "host-1", api_revision: 31, rex_version: "1.0.1" }));
else if (/\\bls\\b/.test(a)) console.log(JSON.stringify({ sessions: [] }));
else process.exit(1);
`);
  return { env: { TERM_PROGRAM: "rex", REX_BIN_DIR: join(root, "bin"), REX_SERVER: `unix://${join(root, "s.sock")}` } };
};

it("a project that Rex refuses stops the session with exit 2 and names the project (sessions-tabs F3)", async () => {
  mkdirSync(join(sandbox.summonDir, "status"));
  writeFileSync(join(sandbox.summonDir, "status", "beta.json"), JSON.stringify({ project: "beta", directory: join(root, "beta"), pid: 1, startedAt: "2026-12-27T10:00:00.000Z", layout: "default", panes: ["editor"], source: "summon", version: 1, backend: "rex", rex: "damaged" }));
  const result = await sandbox.run(["session", "--all", "--dry-run"], underRex());
  expect(result.status, result.stderr).toBe(2);
  expect(result.stdout).toContain("-- summon dry-run: a real run refuses: ");
  expect(result.stderr.endsWith("Session stopped at beta [2/3].\nAlready previewed: alpha\nNot started: gamma\n"), result.stderr).toBe(true);
  // Each step of a launch reads the record; its damage is said once.
  expect(result.stderr.match(/invalid Rex identity discarded/g)).toHaveLength(1);
});

describe("a Rex preview of a project that the session already previewed (sessions-tabs F13)", () => {
  const creates = (stdout: string) => stdout.split('"initial_windows"').length - 1;

  it("says that a real run switches to it, also under another name of the directory", async () => {
    session("twice", "alpha", "beta", "alpha", "again");
    writeFileSync(join(sandbox.summonDir, "projects"), `alpha=${join(root, "alpha")}\nbeta=${join(root, "beta")}\nagain=${join(root, "beta")}\n`);
    const result = await sandbox.run(["session", "twice", "--dry-run"], underRex());
    expect(result.status, result.stderr).toBe(0);
    expect(creates(result.stdout)).toBe(2);
    expect(result.stdout.match(/^-- summon dry-run: a real run switches to .*$/gm)).toEqual([
      "-- summon dry-run: a real run switches to [alpha] and launches nothing",
      "-- summon dry-run: a real run switches to [beta] and launches nothing",
    ]);
    expect(result.stdout).toContain("Session complete: 4 dry runs printed.");
  });

  it("a Ghostty session opens the project again, and its preview says so", async () => {
    session("twice", "alpha", "alpha");
    const result = await sandbox.run(["session", "twice", "--dry-run"]);
    expect(result.stdout.match(/^-- Layout: /gm)).toHaveLength(2);
    expect(result.stdout).not.toContain("a real run switches");
  });
});

describe("the nested-splits question (sessions-tabs F4)", () => {
  const NESTED = "nest splits inside this pane";
  const inside = { env: { SUMMON_WORKSPACE: "1" } };

  it("a session asks once, for the project that opens in the pane", async () => {
    const result = await sandbox.run(["session", "--all"], { ...inside, answers: ["y"] });
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout.split(NESTED)).toHaveLength(2);
    expect(places()).toEqual([["alpha", "beta", "gamma"]]);
  });

  it("a launch in a new tab does not ask", async () => {
    const result = await sandbox.run(["alpha", "--new-tab"], { ...inside, answers: [] });
    expect(result.status, result.stdout).toBe(0);
    expect(result.stdout).not.toContain(NESTED);
  });
});

describe("clean in a layout (sessions-tabs F12)", () => {
  /** How many of the two restored panes after the first are still open. */
  const panes = () => sandbox.ghostty.read().windows[0]!.tabs[0]!.terminals.filter(({ id }) => id === fakeTerminalId(2) || id === fakeTerminalId(3)).length;
  const restored = () => sandbox.ghostty.seed(oneWindow(fakeTab("tab", 1, 2, 3)));

  it.each([
    ["the layout alone", [], [], 0],
    ["clean=false in the machine config", ["clean=false"], [], 2],
    ["--no-clean", [], ["--no-clean"], 2],
  ])("%s decides", async (_name, config, flags, left) => {
    layout("tidy", "clean=true", "panes=1");
    sandbox.config("layout=tidy", ...config);
    restored();
    const result = await sandbox.run(["alpha", ...flags]);
    expect(result.status, result.stderr).toBe(0);
    expect(panes()).toBe(left);
  });

  it.each([
    ["the machine config", () => sandbox.config("clean=true"), true],
    ["the layout in use", () => { layout("tidy", "clean=true"); sandbox.config("layout=tidy"); }, true],
    ["the layout, with clean=false in the machine config", () => { layout("tidy", "clean=true"); sandbox.config("layout=tidy", "clean=false"); }, false],
  ])("summon freeze saves clean from %s", async (_name, prepare, saved) => {
    prepare();
    const result = await sandbox.run(["freeze", "frozen"]);
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(sandbox.summonDir, "layouts", "frozen"), "utf8").split("\n").includes("clean=true")).toBe(saved);
  });

  it("clean=false in a layout leaves clean=true of the machine config in force", async () => {
    layout("untidy", "clean=false");
    sandbox.config("layout=untidy", "clean=true");
    restored();
    expect((await sandbox.run(["alpha"])).status).toBe(0);
    expect(panes()).toBe(0);
  });
});

describe("words that a session command does not use (sessions-tabs F5)", () => {
  it.each([
    [["work", "--all"], '--all launches every registered project and takes no name, but got "work".'],
    [["work", "typo"], 'summon session <name> takes one name, but got "typo" too.'],
    [["list", "junk"], 'summon session list takes no name, but got "junk".'],
    [["show", "work", "junk"], 'summon session show takes one name, but got "junk" too.'],
    [["remove", "work", "other"], 'summon session remove takes one name, but got "other" too.'],
    [["remove", "work", "--all"], '--all launches every registered project and takes no name, but got "remove".'],
  ])("%j is a usage error that does nothing", async (args, message) => {
    session("work", "alpha");
    session("other", "beta");
    const result = await sandbox.run(["session", ...args]);
    expect([result.status, result.stdout, result.stderr]).toEqual([1, "", `summon: error: ${message}\nRun 'summon session --help' for usage information.\n`]);
    expect(places()).toEqual([["-"]]);
    expect(readdirSync(join(sandbox.summonDir, "sessions")).sort()).toEqual(["other", "work"]);
  });
});

describe("saving over a session (sessions-tabs F6)", () => {
  const saved = (name: string) => readFileSync(join(sandbox.summonDir, "sessions", name), "utf8");

  it("says that it replaced the session and prints the old list", async () => {
    session("work", "alpha", "beta");
    const result = await sandbox.run(["session", "add", "work", "gamma"]);
    expect([result.status, result.stdout, result.stderr]).toEqual([0, "✓ Session replaced: work (1 project(s): gamma)\n  Before: alpha, beta\n", ""]);
    expect(saved("work")).toBe("gamma\n");
    const fresh = await sandbox.run(["session", "add", "home", "alpha"]);
    expect(fresh.stdout).toBe("✓ Session saved: home (1 project(s): alpha)\n");
  });

  it("says why an old list that it cannot read is not shown", async () => {
    session("work", "alpha", "not a name");
    const result = await sandbox.run(["session", "add", "work", "gamma"]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toMatch(/^✓ Session replaced: work \(1 project\(s\): gamma\)\n {2}Before: not readable \(Session file .*\/work, line 2: not a project name\..*\)\n$/);
  });

  it("names the session as it is stored when only the letter case differs", async (ctx) => {
    session("work", "alpha", "beta");
    if (!existsSync(join(sandbox.summonDir, "sessions", "WORK"))) return ctx.skip("this disk tells letter case apart");
    const result = await sandbox.run(["session", "add", "Work", "gamma"]);
    expect(result.stdout).toBe("✓ Session replaced: work (1 project(s): gamma)\n  Before: alpha, beta\n");
    expect(readdirSync(join(sandbox.summonDir, "sessions"))).toEqual(["work"]);
    expect((await sandbox.run(["session", "remove", "WORK"])).stdout).toBe("✓ Removed session: work\n");
  });
});

describe("readable session errors", () => {
  const RULE = "Names must start with a letter and contain only letters, digits, hyphens, and underscores.";

  it("a project removed while the session runs is named, with the way out (sessions-tabs F7)", async () => {
    const registry = join(sandbox.summonDir, "projects");
    const hook = sandbox.executable("forget", `#!/bin/sh\n/usr/bin/sed -i.bak '/^beta=/d' '${registry}'\n`);
    sandbox.config(`on-start=${hook}`);
    const result = await sandbox.run(["session", "--all"]);
    expect(result.status).toBe(1);
    expect(result.stderr.endsWith([
      "summon: error: launching beta: it is not a registered project any more. Register it again with summon add beta <path>, or leave it out of the session.",
      "Session stopped at beta [2/3].", "Already launched: alpha", "Not started: gamma", "",
    ].join("\n")), result.stderr).toBe(true);
  });

  it.each(["launch", "show", "remove", "add"])("%s prints the naming rule for an invalid name (sessions-tabs F8)", async (action) => {
    const args = action === "launch" ? ["2demo"] : action === "add" ? ["add", "2demo", "alpha"] : [action, "2demo"];
    const result = await sandbox.run(["session", ...args]);
    expect([result.status, result.stderr]).toEqual([1, `summon: error: Invalid session name: "2demo". ${RULE}\n`]);
  });

  describe("a session file that cannot be used (sessions-tabs F9)", () => {
    const sessions = () => join(sandbox.summonDir, "sessions");
    const file = () => join(sessions(), "work");
    const broken = () => `summon: error: ${file()} is a symbolic link that leads to no file. Restore that file or remove the link, then retry.\n`;
    const actions = { launch: ["work"], show: ["show", "work"], add: ["add", "work", "alpha"], remove: ["remove", "work"] };
    const outcome = async (action: keyof typeof actions) => {
      const { status, stderr } = await sandbox.run(["session", ...actions[action]]);
      expect(readdirSync(sessions()).filter((name) => name.startsWith("."))).toEqual([]);
      return [status, stderr];
    };

    it.each(["missing", "work"])("a link that leads to %s", async (target) => {
      symlinkSync(join(sessions(), target), file());
      for (const action of ["launch", "show", "add"] as const) expect(await outcome(action)).toEqual([1, broken()]);
      expect(lstatSync(file()).isSymbolicLink()).toBe(true);
      expect(await outcome("remove")).toEqual([0, ""]);
    });

    it("a link to a session file is not replaced", async () => {
      session("shared", "beta");
      symlinkSync(join(sessions(), "shared"), file());
      expect(await outcome("add")).toEqual([1, `summon: error: ${file()} is a symbolic link, so Summon does not replace it. Edit the file it leads to or remove the link, then retry.\n`]);
      expect(readFileSync(join(sessions(), "shared"), "utf8")).toBe("beta\n");
    });

    it("a directory in its place", async () => {
      mkdirSync(file());
      const inTheWay = `summon: error: ${file()} is a directory, not a file. Move it away, then retry.\n`;
      for (const action of ["add", "remove"] as const) expect(await outcome(action)).toEqual([1, inTheWay]);
      const unread = `summon: error: Session file ${file()} is not a regular file. A session must be a regular file (a symlink to one is fine).\n`;
      for (const action of ["launch", "show"] as const) expect(await outcome(action)).toEqual([1, unread]);
    });

    it("a file without read permission", async () => {
      session("work", "alpha");
      chmodSync(file(), 0o000);
      const denied = `summon: error: Session file ${file()} cannot be read (EACCES: permission denied). Fix the permissions of ${file()}, then retry.\n`;
      for (const action of ["launch", "show"] as const) expect(await outcome(action)).toEqual([1, denied]);
    });

    it("a protected sessions directory", async () => {
      session("work", "alpha");
      chmodSync(sessions(), 0o500);
      try {
        expect(await outcome("remove")).toEqual([1, `summon: error: Session file ${file()} cannot be removed (EACCES: permission denied). Fix the permissions of ${sessions()}, then retry.\n`]);
        chmodSync(sessions(), 0o600);
        const { status, stderr } = await sandbox.run(["session", "show", "work"]);
        expect([status, stderr]).toEqual([1, `summon: error: Session file ${file()} cannot be read (EACCES: permission denied). Fix the permissions of ${sessions()}, then retry.\n`]);
      } finally {
        chmodSync(sessions(), 0o700);
      }
    });

    // Recheck findings N2 and N3 of v2.3.13. "Locked" in the Finder is the flag uchg.
    it.skipIf(!HAS_CHFLAGS)("a locked file", async () => {
      session("work", "alpha");
      execFileSync("/usr/bin/chflags", ["uchg", file()]);
      try {
        const denied = (use: string) => `summon: error: Session file ${file()} cannot be ${use} (EPERM: operation not permitted). If the file or its directory is locked, unlock both with chflags nouchg '${sessions()}' '${file()}', then retry.\n`;
        expect(await outcome("add")).toEqual([1, denied("saved")]);
        expect(await outcome("remove")).toEqual([1, denied("removed")]);
      } finally {
        execFileSync("/usr/bin/chflags", ["nouchg", file()]);
      }
      expect(readFileSync(file(), "utf8")).toBe("alpha\n");
    });

    it.skipIf(!HAS_CHFLAGS)("a locked directory", async () => {
      execFileSync("/usr/bin/chflags", ["uchg", sessions()]);
      try {
        expect(await outcome("add")).toEqual([1, `summon: error: Session file ${file()} cannot be saved (EPERM: operation not permitted). If the directory is locked, unlock it with chflags nouchg '${sessions()}', then retry.\n`]);
      } finally {
        execFileSync("/usr/bin/chflags", ["nouchg", sessions()]);
      }
      expect(await outcome("add")).toEqual([0, ""]);
    });

    it("a replaced file that could not be read needs no repair any more", async () => {
      session("work", "alpha");
      chmodSync(file(), 0o000);
      const { status, stdout } = await sandbox.run(["session", "add", "work", "beta"]);
      expect(status).toBe(0);
      expect(stdout).toContain(`  Before: not readable (Session file ${file()} cannot be read (EACCES: permission denied).)\n`);
      expect(readFileSync(file(), "utf8")).toBe("beta\n");
    });

    it("no sessions directory can be made", async () => {
      rmSync(sessions(), { recursive: true });
      writeFileSync(sessions(), "");
      for (const args of [["list"], ["work"], ["show", "work"], ["add", "work", "alpha"], ["remove", "work"]]) {
        const { status, stderr } = await sandbox.run(["session", ...args]);
        expect([args, status, stderr]).toEqual([args, 1, `summon: error: ${sessions()} is not a directory, so Summon has no place for its sessions. Move it away, then retry.\n`]);
      }
    });
  });
});
