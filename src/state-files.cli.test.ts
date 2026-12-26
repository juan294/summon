import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "./fixtures/cli-builds.js";
import { writeFakeRex } from "./fixtures/fake-rex.js";

// Charter state-files of v2.3.11: the bundled CLI against damaged or misplaced state files under a synthetic HOME. The
// fake `rex` answers whoami and an empty list and records everything else, so no launch can reach a real terminal.
let root = "";
let cli = "";
let count = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "summon-state-files-")));
  cli = cliBuild("unsplit");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function sandbox() {
  const base = join(root, String(count++));
  const config = join(base, "home", ".config", "summon");
  const status = join(config, "status");
  const project = join(base, "p");
  const marker = join(base, "on-start-ran");
  const calls = join(base, "calls");
  mkdirSync(status, { recursive: true });
  mkdirSync(project);
  mkdirSync(join(base, "bin"));
  writeFakeRex(join(base, "bin", "rex"), `const a = process.argv.slice(2).join(" ");
require("node:fs").appendFileSync(${JSON.stringify(calls)}, a + "\\n");
if (a.includes("whoami")) console.log(JSON.stringify({ host_id: "host-1", api_revision: 31, rex_version: "1.0.1" }));
else if (/\\bls\\b/.test(a)) console.log(JSON.stringify({ sessions: [] }));
else process.exit(1);
`);
  const runIn = (terminal: "rex" | "ghostty", ...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: base, encoding: "utf8", input: "", timeout: 20_000,
      env: { HOME: join(base, "home"), PATH: `${join(base, "bin")}:/usr/bin:/bin`, REX_BIN_DIR: join(base, "bin"), SHELL: "/bin/zsh", TERM_PROGRAM: terminal, REX_SERVER: `unix://${join(base, "s.sock")}`, NO_COLOR: "1" },
    });
    return { status: result.status, out: result.stdout + result.stderr };
  };
  const run = (...args: string[]) => runIn("rex", ...args);
  const created = () => existsSync(calls) && readFileSync(calls, "utf8").includes("session.create");
  /** A launch and its dry run refuse with `reason`, before on-start and before a session. */
  const refuses = (reason: string) => {
    const args = [project, "--editor", "sleep 1", "--layout", "minimal"];
    const dry = run(...args, "--dry-run");
    expect(dry).toEqual({ status: 2, out: expect.stringContaining(`a real run refuses: ${reason}`) });
    const real = run(...args, "--on-start", `touch ${marker}`);
    expect(real).toEqual({ status: 2, out: expect.stringContaining(`summon: error: ${reason}`) });
    expect([existsSync(marker), created()]).toEqual([false, false]);
  };
  return { base, config, status, project, run, runIn, refuses };
}

describe("a launch refuses before on-start when it could not save its status", () => {
  it.each(["p.json.lock", "p.launch.lock"])("something else in the place of %s", (name) => {
    const { status, refuses } = sandbox();
    const lock = join(status, name);
    writeFileSync(lock, "");
    refuses(`${lock} is not a directory, so it cannot serve as a lock.`);
    rmSync(lock);
    symlinkSync(join(status, "missing"), lock);
    refuses(`${lock} is a symbolic link, so it cannot serve as a lock.`);
    rmSync(lock);
    mkdirSync(lock);
    writeFileSync(join(lock, ".DS_Store"), "");
    refuses(`${lock} is a lock with content that Summon does not recognize (.DS_Store).`);
  });

  it("the status directory is a file, a link that leads nowhere, or not writable", () => {
    const { status, refuses } = sandbox();
    chmodSync(status, 0o500);
    refuses(`the status directory ${status} cannot be used (EACCES). Fix its permissions, then retry.`);
    chmodSync(status, 0o700);
    rmSync(status, { recursive: true });
    writeFileSync(status, "");
    refuses(`${status} is not a directory, so Summon has no place for its status records.`);
    rmSync(status);
    symlinkSync(join(status, "..", "missing"), status);
    refuses(`${status} is a symbolic link that leads to no directory`);
  });

  it("a file in the place of the launch files; a record that links to a directory is replaced instead", () => {
    const { base, status, project, run, refuses } = sandbox();
    writeFileSync(join(status, "p.launches"), "");
    refuses(`${join(status, "p.launches")} is not a directory, so Summon has no place for the launch files of [p].`);
    rmSync(join(status, "p.launches"));
    symlinkSync(base, join(status, "p.json"));
    expect(run(project, "--editor", "sleep 1", "--layout", "minimal", "--dry-run").status).toBe(0);
  });
});

describe("a launch forecasts and refuses what the v2.3.11 review found", () => {
  it("the status directory cannot be created, or the launch files cannot be written", () => {
    const { config, status, refuses } = sandbox();
    const launches = join(status, "p.launches");
    mkdirSync(launches, { mode: 0o500 });
    refuses(`the launch files of [p] in ${launches} cannot be used (EACCES). Fix its permissions, then retry.`);
    rmSync(status, { recursive: true });
    chmodSync(config, 0o500);
    try {
      refuses(`the status directory ${status} cannot be created: ${config} is not writable. Fix its permissions, then retry.`);
    } finally {
      chmodSync(config, 0o700);
    }
  });

  it.each(["p.json.lock", "p.launch.lock"])("a stale %s that cannot be removed; the names in a lock are printed escaped", (name) => {
    const { status, refuses, project, run: runHere } = sandbox();
    const launchDry = () => runHere(project, "--editor", "sleep 1", "--layout", "minimal", "--dry-run").status;
    const lock = join(status, name);
    mkdirSync(lock);
    const dead = spawnSync("/usr/bin/true").pid;
    writeFileSync(join(lock, `${dead}-0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f.owner`), "");
    chmodSync(lock, 0o500);
    try {
      refuses(`${lock} is a stale lock that cannot be removed (EACCES).`);
    } finally {
      chmodSync(lock, 0o700);
    }
    // An empty lock is an interrupted release: it goes without access to it, so both runs go on.
    rmSync(lock, { recursive: true });
    mkdirSync(lock, { mode: 0o500 });
    expect(launchDry()).toBe(0);
    const { config, run } = sandbox();
    mkdirSync(join(config, "config.lock"));
    writeFileSync(join(config, "config.lock", "\u001b[31mZ"), "");
    expect(run("set", "panes", "2")).toEqual({ status: 1, out: expect.stringContaining("(\\u001b[31mZ)") });
  });

  it.each(["p.json", "p.launch.lock"])("summon session skips a project that %s blocks and goes on with the next one", (name) => {
    const { base, status, config, project, run } = sandbox();
    const other = join(base, "q");
    mkdirSync(other);
    writeFileSync(join(config, "projects"), `p=${project}\nq=${other}\n`);
    writeFileSync(join(config, "config"), "editor=sleep 1\nlayout=minimal\n");
    if (name === "p.json") mkdirSync(join(status, name));
    else writeFileSync(join(status, name), "");
    const { status: code, out } = run("session", "--all", "--dry-run");
    expect(code).toBe(0);
    expect(out).toContain(`[1/2] Skipped p \u2014 its launch could not be recorded.\n  ${join(status, name)} is ${name === "p.json" ? "a directory" : "not a directory"}`);
    expect(out).toContain("[2/2] Dry run printed for q");
    expect(out).toContain("1 skipped (blocked state files): p.");
  });
});

describe("what the v2.3.11 recheck found", () => {
  it("a grant preserves an unreadable linked trust map until its owner restores access (R2)", () => {
    const { base, config, project, run } = sandbox();
    writeFileSync(join(project, ".summon"), "editor=vim\n");
    const target = join(base, "trust-target.json");
    const other = "a".repeat(64);
    const prior = JSON.stringify({ other });
    writeFileSync(target, prior, { mode: 0o000 });
    const link = join(config, "trust.json");
    symlinkSync(target, link);
    expect(run("trust", project)).toEqual({ status: 1, out: expect.stringContaining("restore access") });
    expect(lstatSync(target).mode & 0o777).toBe(0);
    chmodSync(target, 0o600);
    expect(readFileSync(target, "utf8")).toBe(prior);
    expect(run("trust", project)).toMatchObject({ status: 0 });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(lstatSync(target).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ other, [project]: expect.any(String) });
  });

  it("a config or projects link that leads nowhere, to itself or to a directory is named by a read (R3, R4)", () => {
    const { base, config, run } = sandbox();
    const link = join(config, "projects");
    for (const target of [join(base, "missing"), link]) {
      symlinkSync(target, link);
      const { status, out } = run("list");
      expect(status).toBe(0);
      expect(out.split(`${link} is a symbolic link that leads to no file.`)).toHaveLength(2);
      expect(run("add", "x", base)).toEqual({ status: 1, out: expect.stringContaining(`${link} is a symbolic link that leads to no file.`) });
      rmSync(link);
    }
    symlinkSync(base, link);
    expect(run("list")).toEqual({ status: 1, out: expect.stringContaining(`${link} is a symbolic link to a directory (${base})`) });
  });

  it("an unusable layouts directory is the reason given for a custom layout (R5)", () => {
    const { config, project, run } = sandbox();
    const layouts = join(config, "layouts");
    writeFileSync(join(config, "config"), "editor=sleep 1\nlayout=mine\n");
    const checks = (reason: string) => {
      expect(run(project, "--dry-run")).toEqual({ status: 0, out: expect.stringContaining(`Layout "mine" cannot be used: ${reason}`) });
      for (const args of [["set", "layout", "mine"], [project, "--layout", "mine", "--dry-run"], ["layout", "list"], ["layout", "show", "mine"]]) {
        const { status, out } = run(...args);
        expect([args, status]).toEqual([args, 1]);
        expect(out).toContain(reason);
        expect(out).not.toContain("not a valid layout name");
      }
      expect(run(project, "--layout", "minimal", "--dry-run").status).toBe(0);
    };
    writeFileSync(layouts, "");
    checks(`${layouts} is not a directory`);
    rmSync(layouts);
    mkdirSync(layouts, { mode: 0o000 });
    try {
      checks(`the layouts directory ${layouts} cannot be read (EACCES).`);
    } finally {
      chmodSync(layouts, 0o700);
    }
    writeFileSync(join(layouts, "mine"), "editor=vim\n");
    const target = join(config, "linked-target");
    writeFileSync(target, "editor=vim\n");
    symlinkSync(target, join(layouts, "linked"));
    chmodSync(layouts, 0o300);
    try {
      expect(run("doctor").out).toContain(`the layouts directory ${layouts} cannot be read (EACCES).`);
      expect(run("layout", "save", "third").status).toBe(0);
    } finally {
      chmodSync(layouts, 0o700);
    }
    chmodSync(layouts, 0o500);
    try {
      const reason = `the layouts directory ${layouts} cannot be written (EACCES). Fix its permissions, then retry.`;
      for (const args of [["layout", "save", "other"], ["layout", "delete", "mine"], ["freeze", "other"]]) {
        expect([args, run(...args)]).toEqual([args, { status: 1, out: expect.stringContaining(reason) }]);
      }
      expect(run("doctor").out).toContain(reason);
      expect(run("layout", "save", "linked").status).toBe(0);
      expect(readFileSync(target, "utf8")).toContain("editor=sleep 1");
      expect(run(project, "--dry-run").status).toBe(0);
    } finally {
      chmodSync(layouts, 0o700);
    }
  });

  it("summon doctor names what makes every launch refuse (R6)", () => {
    const { status, run, runIn } = sandbox();
    expect(run("doctor").out).toContain("State files can be written");
    // Only a Rex launch needs its own files (N4).
    mkdirSync(join(status, "c.launches"), { mode: 0o500 });
    expect(run("doctor").out).toContain(`the launch files of [c] in ${join(status, "c.launches")} cannot be used (EACCES).`);
    expect(runIn("ghostty", "doctor").out).toContain("State files can be written");
    mkdirSync(join(status, "a.json"));
    writeFileSync(join(status, "b.launches"), "");
    const { out } = run("doctor");
    expect(out).toContain(`${join(status, "a.json")} is a directory, so the status of [a] cannot be saved.`);
    expect(out).toContain(`${join(status, "b.launches")} is not a directory, so Summon has no place for the launch files of [b].`);
    chmodSync(status, 0o500);
    try {
      expect(run("doctor").out).toContain(`the status directory ${status} cannot be used (EACCES).`);
      chmodSync(status, 0o000); // the lock check names it, so no empty section follows
      const { out: named } = run("doctor");
      expect(named).toContain(status);
      expect(named).not.toContain("Checking state files...");
    } finally {
      chmodSync(status, 0o700);
    }
  });

  it("set, add and trust say what to do about a lock without permission or one that cannot be removed (R7)", () => {
    const { config, project, run } = sandbox();
    writeFileSync(join(project, ".summon"), "editor=vim\n");
    const dead = spawnSync("/usr/bin/true").pid;
    for (const [file, args] of [["config", ["set", "panes", "2"]], ["projects", ["add", "x", project]], ["trust.json", ["trust", project]]] as const) {
      const lock = join(config, `${file}.lock`);
      mkdirSync(lock);
      writeFileSync(join(lock, `${dead}-0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f.owner`), "");
      try {
        for (const [mode, reason] of [[0o500, `${lock} is a stale lock that cannot be removed (EACCES).`], [0o000, `lock unreadable: ${lock} (EACCES).`]] as const) {
          chmodSync(lock, mode);
          expect(run(...args)).toEqual({ status: 1, out: expect.stringContaining(`${reason} Fix its permissions or remove it, then retry.`) });
        }
      } finally {
        chmodSync(lock, 0o700);
      }
      expect(run(...args)).toMatchObject({ status: 0 });
    }
  });

  it("launch files that cannot be reached do not end the status of the other projects (N1)", () => {
    const { base, status, config, project, run } = sandbox();
    writeFileSync(join(config, "projects"), `p=${project}\n`);
    const id = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
    const block = "block:0000aaaa-0000-0000-0000-000000000001";
    const session = "session:0000aaaa-0000-0000-0000-000000000001";
    writeFileSync(join(status, "p.json"), JSON.stringify({ version: 1, project: "p", directory: project, pid: 1, startedAt: new Date().toISOString(), layout: "minimal", panes: ["editor"], source: "summon", launchId: id, backend: "rex", rex: { server: `unix://${join(base, "s.sock")}`, hostId: "host-1", sessionId: session, windowId: "window:0000aaaa-0000-0000-0000-000000000002", rootBlockId: block, blocks: [{ name: "editor", blockId: block, label: "editor" }] } }));
    writeFakeRex(join(base, "bin", "rex"), `const a = process.argv.slice(2).join(" ");
if (a.includes("whoami")) console.log(JSON.stringify({ host_id: "host-1", api_revision: 31, rex_version: "1.0.1" }));
else if (/\\bls\\b/.test(a)) console.log(JSON.stringify({ sessions: [{ session_id: ${JSON.stringify(session)}, label: "p" }] }));
else if (a.includes("session.view")) console.log(JSON.stringify({ session_id: ${JSON.stringify(session)}, label: "p", revision: 3, windows: [{ window_id: "window:0000aaaa-0000-0000-0000-000000000002", label: "[p]", layers: [{ layer_id: "layer:1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: ${JSON.stringify(block)}, host_id: "host-1" }] }] }] }));
else process.exit(1);
`);
    const launches = join(status, "p.launches");
    writeFileSync(launches, "");
    const read = () => {
      const { status: code, out } = run("status", "--once");
      expect([code, out]).toEqual([0, expect.stringMatching(/p\s.*active/)]);
      expect(out.replace(/\s+/g, " ")).toContain("Until then Summon cannot tell whether Rex restored the workspace without its commands."); // N3
    };
    read();
    rmSync(launches);
    mkdirSync(launches, { mode: 0o000 });
    try { read(); } finally { chmodSync(launches, 0o700); }
  });
});

describe("a write through a symbolic link", () => {
  it("keeps the target's mode, sweeps beside the link too, and names a link to a directory", () => {
    const { base, config, project, run } = sandbox();
    const dotfile = join(base, "dot-config");
    writeFileSync(dotfile, "panes=2\n", { mode: 0o644 });
    chmodSync(dotfile, 0o644);
    symlinkSync(dotfile, join(config, "config"));
    const left = join(config, `config.${spawnSync("/usr/bin/true").pid}.0123456789ab.tmp`);
    writeFileSync(left, "");
    expect(run("set", "panes", "3").status).toBe(0);
    expect(readFileSync(dotfile, "utf8")).toContain("panes=3");
    expect(lstatSync(dotfile).mode & 0o777).toBe(0o644);
    expect([lstatSync(join(config, "config")).isSymbolicLink(), existsSync(left)]).toEqual([true, false]);
    symlinkSync(base, join(config, "trust.json"));
    writeFileSync(join(project, ".summon"), "panes=2\n");
    expect(run("trust", project)).toEqual({ status: 1, out: expect.stringContaining(`${join(config, "trust.json")} is a symbolic link to a directory (${base}), not to a file.`) });
  });
});

describe("a record that cannot be examined", () => {
  it("reads unknown in a workspace command, never as a raw file system error", () => {
    const { status, run } = sandbox();
    symlinkSync("p.json", join(status, "p.json"));
    for (const command of ["focus", "inspect", "clean"]) {
      expect(run(command, "p")).toEqual({ status: 2, out: expect.stringContaining("[p] could not be verified: record unreadable") });
    }
    chmodSync(status, 0o000);
    try {
      expect(run("focus", "p")).toEqual({ status: 2, out: expect.stringContaining(`record unreadable; fix the permissions of '${status}'`) });
      expect(run("status", "--once")).toEqual({ status: 1, out: expect.stringContaining(`the status directory ${status} cannot be read (EACCES). Fix its permissions, then retry.`) });
    } finally {
      chmodSync(status, 0o700);
    }
  });

  it("is unknown, not stopped, in summon status when it is a named pipe or a link to itself", () => {
    const { status, run } = sandbox();
    spawnSync("mkfifo", [join(status, "pipe.json")]);
    symlinkSync("loop.json", join(status, "loop.json"));
    const { out } = run("status", "--once");
    for (const name of ["pipe", "loop"]) expect(out.split("\n").find((line) => line.includes(name))).toContain("unknown");
  });

  it("gives advice that works when a file is in the place of the status directory", () => {
    const { status, run } = sandbox();
    rmSync(status, { recursive: true });
    writeFileSync(status, "");
    expect(run("focus", "p").out).toContain(`'${status}' is not a directory, move it away`);
    rmSync(status);
    symlinkSync(join(status, "..", "gone"), status);
    expect(run("focus", "p").out).toContain(`'${status}' is not a directory, move it away`);
    expect(run("status", "--once").out).toContain(`${status} is a symbolic link that leads to no directory`);
    rmSync(status);
    writeFileSync(status, "");
    expect(run("doctor").out).toContain(`${status} is not a directory, so Summon has no place for its status records. Move it away, then retry.`);
  });
});

describe("a write of a user's file", () => {
  it("never replaces a file that is too large to read by what was read of it", () => {
    const { config, project, run } = sandbox();
    const large = `old=/old\n${"#".repeat(1_100_000)}\n`;
    for (const [name, ...command] of [["projects", "add", "a", project], ["config", "set", "panes", "2"]] as const) {
      writeFileSync(join(config, name), large);
      const result = run(...command);
      expect(result).toEqual({ status: 1, out: expect.stringContaining(`${join(config, name)} is larger than 1 MiB, so Summon does not change it.`) });
      expect(readFileSync(join(config, name), "utf8")).toBe(large);
    }
  });

  it("keeps a line it ignores, wherever the changed key is", () => {
    const { config, run } = sandbox();
    writeFileSync(join(config, "config"), "# mine\nsidebar: lazygit\npanes=1\nshell: x\n");
    expect(run("set", "panes", "2").status).toBe(0);
    expect(readFileSync(join(config, "config"), "utf8")).toBe("# mine\nsidebar: lazygit\npanes=2\nshell: x\n");
    expect(run("set", "panes").status).toBe(0);
    expect(readFileSync(join(config, "config"), "utf8")).toBe("sidebar: lazygit\nshell: x\n");
  });

  it("writes through a symbolic link and refuses one that leads nowhere", () => {
    const { base, config, project, run } = sandbox();
    const dotfiles = join(base, "dotfiles");
    mkdirSync(dotfiles);
    mkdirSync(join(config, "layouts"));
    writeFileSync(join(project, ".summon"), "editor=vim\n");
    const commands = { config: ["set", "panes", "2"], projects: ["add", "a", project], "trust.json": ["trust", project], "layouts/mine": ["layout", "save", "mine"] };
    for (const [name, command] of Object.entries(commands)) {
      const target = join(dotfiles, name.replace("/", "-"));
      const before = name === "trust.json" ? "{}" : "";
      writeFileSync(target, before);
      symlinkSync(target, join(config, name));
      const result = run(...command);
      expect(result.status, result.out).toBe(0);
      expect(lstatSync(join(config, name)).isSymbolicLink()).toBe(true);
      expect(readFileSync(target, "utf8")).not.toBe(before);
      rmSync(target);
      expect(run(...command)).toEqual({ status: 1, out: expect.stringContaining(`${join(config, name)} is a symbolic link that leads to no file. Restore that file or remove the link, then retry.`) });
      expect(lstatSync(join(config, name)).isSymbolicLink()).toBe(true);
      rmSync(join(config, name));
    }
  });

  it("removes every abandoned temporary file it can, also after one it cannot", () => {
    const { config, run } = sandbox();
    const abandoned = (hex: string) => join(config, `config.99999999.${hex.repeat(12)}.tmp`);
    mkdirSync(abandoned("a"));
    writeFileSync(abandoned("b"), "");
    expect(run("set", "panes", "2").status).toBe(0);
    expect(readdirSync(config).filter((name) => name.endsWith(".tmp"))).toEqual([`config.99999999.${"a".repeat(12)}.tmp`]);
  });
});

describe("summon doctor", () => {
  it("names a link in the place of a lock, and leaves names Summon never locks alone", () => {
    const { config, status, run } = sandbox();
    for (const foreign of [join(config, "package.json.lock"), join(config, "my.launch.lock"), join(status, "config.lock")]) writeFileSync(foreign, "");
    mkdirSync(join(config, "flake.lock"));
    expect(run("doctor").out).toContain("No stale lock files");
    symlinkSync(join(config, "missing"), join(config, "config.lock"));
    expect(run("doctor").out).toContain(`${join(config, "config.lock")} is a symbolic link, so it cannot serve as a lock.`);
  });

  it("goes on to the locks and ports when the configuration cannot be read", () => {
    const { config, run } = sandbox();
    mkdirSync(join(config, "config"));
    const { status, out } = run("doctor");
    expect(status).toBe(2);
    expect(out.match(/Could not read the configuration/g)).toHaveLength(1);
    expect(out).toContain("Checking lock files");
    expect(out).toContain("Checking live ports");
  });
});

describe("summon layout with damaged layouts", () => {
  it("names each one, tells why it cannot be used, and offers only usable names", () => {
    const { config, project, run } = sandbox();
    const layouts = join(config, "layouts");
    mkdirSync(join(layouts, "folder"), { recursive: true });
    writeFileSync(join(layouts, "good"), "editor=vim\n");
    writeFileSync(join(layouts, "typo"), "editor: vim\n");
    writeFileSync(join(layouts, "a\u001b[31mb"), "");
    symlinkSync(join(layouts, "missing"), join(layouts, "dangling"));
    symlinkSync("loop", join(layouts, "loop"));
    const list = run("layout", "list").out;
    for (const name of ["dangling", "loop"]) expect(list).toContain(`layout ${name} could not be read: ${join(layouts, name)} is a symbolic link that leads to no file.`);
    expect(list).toContain("ignored malformed config line in layout typo: editor: vim");
    expect(run("layout", "list", "--names").out).toBe("good\ntypo\n");
    expect(run("layout", "show", "dangling").out).toContain("leads to no file");
    expect(run("set", "layout", "dangling")).toEqual({ status: 1, out: expect.stringContaining("leads to no file") });
    expect(run("completions", "fish").out).not.toContain("dangling");
    expect(run("set", "layout", "folder")).toEqual({ status: 1, out: expect.stringContaining("layout folder could not be read: ") });
    // A configured layout that is not there now (dotfiles not mounted) does not stop a launch, as in v2.3.10.
    writeFileSync(join(config, "config"), "editor=sleep 1\nlayout=dangling\n");
    expect(run(project, "--dry-run")).toEqual({ status: 0, out: expect.stringMatching(/Layout "dangling" cannot be used: .* leads to no file\. .* Using defaults\./) });
    expect(run("layout", "delete", "folder").out).toContain(`${join(layouts, "folder")} is a directory, not a file.`);
    chmodSync(join(layouts, "typo"), 0o000);
    expect(run("layout", "list", "--names").out).toBe("good\n");
    chmodSync(join(layouts, "typo"), 0o600);
    expect(run("layout", "delete", "dangling").status).toBe(0);
    const unknown = run(".", "--layout", "nope").out;
    expect(unknown).toContain("Custom layouts:");
    expect(unknown).not.toContain("\u001b[31m");
  });

  it("says what to move when layouts is not a directory", () => {
    const { config, run } = sandbox();
    writeFileSync(join(config, "layouts"), "");
    expect(run("set", "layout", "pair").status).toBe(0);
    expect(run("completions", "fish").status).toBe(0);
    for (const args of [["list"], ["save", "x"], ["show", "x"], ["delete", "x"]]) {
      expect(run("layout", ...args)).toEqual({ status: 1, out: expect.stringContaining(`${join(config, "layouts")} is not a directory, so Summon has no place for its layouts.`) });
    }
  });
});
