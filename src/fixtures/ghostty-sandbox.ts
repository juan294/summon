import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFakeOsascript } from "./fake-osascript.js";
import type { FakeGhostty, FakeTab } from "./fake-osascript.js";

export interface CliRun { status: number | null; stdout: string; stderr: string }

export interface GhosttySandbox {
  /** The directory that holds `home`, `bin` and one folder per registered project. */
  root: string;
  summonDir: string;
  ghostty: ReturnType<typeof writeFakeOsascript>;
  /** Write the machine config; the editor and the sidebar are commands that exist. */
  config(...lines: string[]): void;
  executable(name: string, body: string): string;
  /** An `on-start` line whose hook changes the Ghostty model (`state`) while the launch waits for it, as the user does. */
  onStart(change: string): string;
  /** An `on-start` line whose hook waits until two launches run it. */
  meet(): string;
  /**
   * Hold the launch lock as another launch does. The result is for `run`: when that launch says that it waits, `meanwhile`
   * runs and the lock is released.
   */
  heldLock(meanwhile?: () => void): (output: string) => void;
  /**
   * `answers`: run on a terminal of `columns` (80) and answer each question in turn; without them stdin is empty and no terminal.
   * `onOutput` gets all output so far, each time more arrives. `whileAsked` runs while the first question waits for its answer.
   */
  run(args: string[], options?: { env?: Record<string, string>; answers?: string[]; columns?: number; onOutput?: (output: string) => void; whileAsked?: () => void }): Promise<CliRun>;
}

/**
 * Runs a program on a real terminal and gives each question (`[y/N`, the picker) the next answer, or Ctrl+C when none is
 * left. stdout and stderr arrive as one text. The answers wait as long as the hold file exists.
 */
const TERMINAL = `
import json, os, pty, re, sys, threading, time
answers = json.loads(sys.argv[1])
hold = sys.argv[2]
seen = b""
def reply(fd, text):
    while os.path.exists(hold):
        time.sleep(0.005)
    os.write(fd, text)
def read(fd):
    global seen
    chunk = os.read(fd, 65536)
    if not chunk:
        raise OSError("the program ended")  # Python 3.9 waits for ever at the end of a macOS terminal
    seen += chunk
    while re.search(rb"\\[y/N|\\[Y/n|to cancel\\)|\\(default: \\d+\\): ", seen):
        seen = re.split(rb"\\[y/N|\\[Y/n|to cancel\\)|\\(default: \\d+\\): ", seen, maxsplit=1)[1]
        text = answers.pop(0).encode() + b"\\r" if answers else b"\\x03"
        if os.path.exists(hold):
            threading.Thread(target=reply, args=(fd, text)).start()  # the question must reach the test first
        else:
            os.write(fd, text)
    return chunk
sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[3:], master_read=read)))
`;

/** A synthetic HOME with a fake `osascript` first on PATH: the bundled CLI launches into a model of Ghostty. */
export function ghosttySandbox(root: string, cli: string, projects: readonly string[]): GhosttySandbox {
  const home = join(root, "home");
  const bin = join(root, "bin");
  const summonDir = join(home, ".config", "summon");
  mkdirSync(join(home, "Applications", "Ghostty.app"), { recursive: true });
  mkdirSync(join(summonDir, "sessions"), { recursive: true });
  const ghostty = writeFakeOsascript(bin, join(root, "ghostty.json"));
  const executable = (name: string, body: string): string => {
    const file = join(bin, name);
    writeFileSync(file, body);
    chmodSync(file, 0o755);
    return file;
  };
  const nodeHook = (name: string, body: string): string => `on-start=${executable(name, `#!${process.execPath}\nconst fs = require("node:fs");\n${body}\n`)}`;
  for (const name of ["editor", "sidebar"]) executable(name, "#!/bin/sh\n");
  for (const name of projects) mkdirSync(join(root, name));
  writeFileSync(join(summonDir, "projects"), projects.map((name) => `${name}=${join(root, name)}\n`).join(""));
  return {
    root,
    summonDir,
    ghostty,
    executable,
    config: (...lines) => writeFileSync(join(summonDir, "config"), ["editor=editor", "sidebar=sidebar", ...lines, ""].join("\n")),
    onStart: (change) => nodeHook("change", [
      `const file = ${JSON.stringify(join(root, "ghostty.json"))};`,
      'const state = JSON.parse(fs.readFileSync(file, "utf8"));',
      change,
      "fs.writeFileSync(file, JSON.stringify(state));",
    ].join("\n")),
    meet: () => nodeHook("meet", [
      `fs.writeFileSync(${JSON.stringify(join(root, "arrived-"))} + process.pid, "");`,
      `while (fs.readdirSync(${JSON.stringify(root)}).filter((name) => name.startsWith("arrived-")).length < 2) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);`,
    ].join("\n")),
    heldLock: (meanwhile) => {
      const lock = join(summonDir, "status", ".ghostty.launch.lock");
      mkdirSync(lock, { recursive: true });
      writeFileSync(join(lock, `${process.pid}-${randomUUID()}.owner`), "");
      return (output) => {
        if (!output.includes("waiting for another summon launch in Ghostty") || !existsSync(lock)) return;
        meanwhile?.();
        rmSync(lock, { recursive: true });
      };
    },
    run: (args, options = {}) => new Promise((resolve) => {
      const env = { PATH: `${bin}:/usr/bin:/bin`, HOME: home, SHELL: "/bin/zsh", TERM_PROGRAM: "ghostty", NO_COLOR: "1", TMPDIR: tmpdir(), ...ghostty.env, ...options.env };
      const command = [process.execPath, cli, ...args];
      const hold = join(root, "hold");
      if (options.whileAsked) writeFileSync(hold, "");
      const seen = (output: string): void => {
        options.onOutput?.(output);
        if (!options.whileAsked || !/\[y\/N|to cancel\)|\(default: \d+\): /.test(output) || !existsSync(hold)) return;
        options.whileAsked();
        rmSync(hold);
      };
      if (options.answers) {
        command.unshift("/usr/bin/python3", "-c", TERMINAL, JSON.stringify(options.answers), hold, "/bin/sh", "-c", 'stty columns "$0"; exec "$@"', String(options.columns ?? 80));
      }
      const child = spawn(command[0]!, command.slice(1), { cwd: root, env, stdio: ["ignore", "pipe", "pipe"], timeout: 25_000 });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => { stdout += String(chunk); seen(stdout + stderr); });
      child.stderr.on("data", (chunk) => { stderr += String(chunk); seen(stdout + stderr); });
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    }),
  };
}

export const ids = (tab: FakeTab): string[] => tab.terminals.map((terminal) => terminal.id);
export const typed = (tab: FakeTab): string[] => tab.terminals.flatMap((terminal) => terminal.typed);
export const oneWindow = (...tabs: FakeTab[]): FakeGhostty => ({ front: 0, windows: [{ id: "w1", selected: 0, tabs }] });
