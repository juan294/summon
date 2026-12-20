import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A FIFO at `path` with a writer blocked in open(2) on it: SE-L1 tests prove a check refuses the FIFO without opening it. */
export interface BlockedFifoWriter {
  /** The writer is still blocked: no reader opened the FIFO. */
  stillBlocked(): Promise<boolean>;
  /** Ends the writer (always call it). */
  stop(): void;
}

const turn = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The writer process: touches `ready` when given, opens `path` for writing (on a FIFO this blocks in open(2) until a
 * reader opens it), writes `text`, then touches `written` when given. An empty argument means "not given".
 */
const WRITER = `
const fs = require("node:fs");
const [path, text, ready, written] = process.argv.slice(1);
if (ready) fs.writeFileSync(ready, "");
fs.writeFileSync(path, text);
if (written) fs.writeFileSync(written, "");
`;

/**
 * Start a process that writes `text` to `path`. No shell runs: the paths are plain arguments of a Node process, so a
 * path never becomes part of a command line (CodeQL js/shell-command-injection-from-environment).
 */
export function spawnFifoWriter(path: string, text: string, markers: { ready?: string; written?: string } = {}): ChildProcess {
  return spawn(process.execPath, ["-e", WRITER, path, text, markers.ready ?? "", markers.written ?? ""], { stdio: "ignore" });
}

/** Make a FIFO at `path` and start a writer that blocks until a reader opens it, then touches `<path>.written`. */
export async function blockedFifoWriter(path: string): Promise<BlockedFifoWriter> {
  execFileSync("/usr/bin/mkfifo", [path]);
  const written = `${path}.written`;
  // The ready file lives outside the directory under test, where a listing could take it for a state file.
  const scratch = mkdtempSync(join(tmpdir(), "summon-fifo-writer-"));
  const ready = join(scratch, "ready");
  const child = spawnFifoWriter(path, "hello\n", { ready, written });
  for (let waited = 0; !existsSync(ready) && child.exitCode === null && waited < 10_000; waited += 10) await turn(10);
  await turn(50); // the open(2) follows the ready file at once: the writer is now blocked in it
  return {
    async stillBlocked() {
      await turn(150); // a released writer has written and touched the marker by now
      return child.exitCode === null && child.signalCode === null && !existsSync(written);
    },
    stop() {
      child.kill("SIGKILL");
      rmSync(scratch, { recursive: true, force: true });
    },
  };
}
