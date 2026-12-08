import { EventEmitter } from "node:events";

type SyncRunner = (file: string, args: string[], options: Record<string, unknown>) => unknown;
type ExecFileCallback = (error: Error | null, stdout: string, stderr: string) => void;

/** The parts of a `ChildProcess` the Ghostty launch script run uses. */
export interface FakeChild extends EventEmitter {
  stdin: EventEmitter & { end(input?: string): void };
  /** The signals sent to the child. */
  kills: string[];
  kill(signal?: string): boolean;
}

/** A child whose stdin calls `onInput` with what was written; `kill` records the signal and calls `onKill`. */
export function fakeChild(onInput: (input: string) => void, onKill: (signal: string) => void = () => {}): FakeChild {
  const child = new EventEmitter() as FakeChild;
  const stdin = new EventEmitter() as FakeChild["stdin"];
  stdin.end = (input = "") => onInput(input);
  child.stdin = stdin;
  child.kills = [];
  child.kill = (signal = "SIGTERM") => {
    child.kills.push(signal);
    onKill(signal);
    return true;
  };
  return child;
}

/**
 * An asynchronous `execFile` over a synchronous `execFileSync` mock (R2 K4): suites that pin the launch script through
 * `execFileSync`'s contract keep doing so. The mock gets the execFile options plus the stdin `input`, one turn after the
 * input is written. Its return value is the child's stdout; an error it throws reaches the callback unchanged, so its
 * fields (`signal`, `code`, the message) are what a real execFile would report for that outcome.
 */
export function execFileFromSync(run: SyncRunner) {
  return (file: string, args: string[], options: Record<string, unknown>, callback: ExecFileCallback): FakeChild =>
    fakeChild((input) => {
      setImmediate(() => {
        let stdout: string;
        try {
          stdout = String(run(file, args, { ...options, input }) ?? "");
        } catch (error) {
          callback(error as Error, "", "");
          return;
        }
        callback(null, stdout, "");
      });
    });
}
