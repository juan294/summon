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
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd: base, encoding: "utf8", input: "", timeout: 20_000,
      env: { HOME: join(base, "home"), PATH: `${join(base, "bin")}:/usr/bin:/bin`, REX_BIN_DIR: join(base, "bin"), SHELL: "/bin/zsh", TERM_PROGRAM: "rex", REX_SERVER: `unix://${join(base, "s.sock")}`, NO_COLOR: "1" },
    });
    return { status: result.status, out: result.stdout + result.stderr };
  };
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
  return { base, config, status, project, run, refuses };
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

describe("a record that cannot be examined", () => {
  it("reads unknown in a workspace command, never as a raw file system error", () => {
    const { status, run } = sandbox();
    symlinkSync("p.json", join(status, "p.json"));
    for (const command of ["focus", "inspect", "clean"]) {
      expect(run(command, "p")).toEqual({ status: 2, out: expect.stringContaining("[p] could not be verified: record unreadable") });
    }
    chmodSync(status, 0o000);
    try {
      expect(run("focus", "p")).toEqual({ status: 2, out: expect.stringContaining("record unreadable") });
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
    const { config, run } = sandbox();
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
    expect(run("layout", "delete", "folder").out).toContain(`${join(layouts, "folder")} is a directory, not a file.`);
    expect(run("layout", "delete", "dangling").status).toBe(0);
    const unknown = run(".", "--layout", "nope").out;
    expect(unknown).toContain("Custom layouts:");
    expect(unknown).not.toContain("\u001b[31m");
  });

  it("says what to move when layouts is not a directory", () => {
    const { config, run } = sandbox();
    writeFileSync(join(config, "layouts"), "");
    for (const args of [["list"], ["save", "x"], ["show", "x"]]) {
      expect(run("layout", ...args)).toEqual({ status: 1, out: expect.stringContaining(`${join(config, "layouts")} is not a directory, so Summon has no place for its layouts.`) });
    }
  });
});
