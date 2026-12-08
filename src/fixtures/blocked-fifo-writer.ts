import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

/** A FIFO at `path` with a writer blocked in open(2) on it: SE-L1 tests prove a check refuses the FIFO without opening it. */
export interface BlockedFifoWriter {
  /** The writer is still blocked: no reader opened the FIFO. */
  stillBlocked(): Promise<boolean>;
  /** Ends the writer (always call it). */
  stop(): void;
}

const turn = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Make a FIFO at `path` and start a writer that blocks until a reader opens it, then touches `<path>.written`. */
export async function blockedFifoWriter(path: string): Promise<BlockedFifoWriter> {
  execFileSync("/usr/bin/mkfifo", [path]);
  const marker = `${path}.written`;
  const child: ChildProcess = spawn("/bin/sh", ["-c", 'echo hello > "$1" && : > "$2"', "sh", path, marker], { stdio: "ignore" });
  await turn(150); // the writer is now blocked in open(2)
  return {
    async stillBlocked() {
      await turn(150); // a released writer has written and touched the marker by now
      return child.exitCode === null && child.signalCode === null && !existsSync(marker);
    },
    stop() {
      child.kill("SIGKILL");
    },
  };
}
