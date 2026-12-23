import { execFileSync } from "node:child_process";
import { SummonError } from "../../errors.js";
import { existsSync, unlinkSync } from "node:fs";
import { basename, resolve } from "node:path";
import { launchArtifactFiles, launchArtifactPaths, listLaunchManifests, matchesLaunchProject, paneSetupInput, readLaunchManifest, removePaneSetup, writeLaunchManifest, writePaneReceipt, writePaneSetup, writeResumedRoot } from "../../launch-identity.js";
import type { LaunchManifest } from "../../launch-identity.js";
import { deliverPendingSignals } from "../../file-lock.js";
import { launchLiveness, removeOwnedLaunchFiles } from "../../status-record.js";
import type { PendingPredecessor, RexWorkspaceStatus } from "../../status-record.js";
import { escapeControlChars, isDisplaySafe } from "../../ui/sanitize.js";
import { getErrorMessage } from "../../utils.js";
import { pollUntil, realClock } from "./app.js";
import type { PollOptions, WaitClock } from "./app.js";
import type { RexCli } from "./cli.js";
import { buildSessionCreateRequest, paneSetupScript, startupPanes } from "./layout.js";
import type { SessionCreateInput, StartupPane } from "./layout.js";
import { answer, blockCall, viewBlockIds, viewSession } from "./status.js";
import { ranOutOfTime } from "./errors.js";
import { asRecord } from "./types.js";
import type { RexBlockIdentity, RexFailure, RexIdentity } from "./types.js";

/**
 * D6 relaunch (owner decision 2026-12-10, plan R3-R7): after a Rex server restart, Rex restores a workspace session with
 * the same blocks, each a fresh login shell at a prompt (`restored`, Phase 2). `summon <project>` then restarts the
 * pane commands in those panes instead of making a second session: each pane's startup lines go to a 0600 setup file and
 * Summon types only the short line that sources it (`block call write`). It types only into a pane whose foreground
 * program is a shell (R5). The root pane carries the bootstrap and the cleanup trap, so it must be at its shell, with one
 * exception (plan 2026-12-23): Rex can start a program again after a restart, such as Claude Code. A root pane whose
 * program has such a resume record keeps it, and Summon writes the launch files that its shell would have written. That
 * pane has no trap, so the next status read ends the launch and saves its snapshot, and on-stop does not run.
 */

/** Login shells a restored pane can run. */
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "dash", "ksh"]);

/** One recorded pane of a restored session and its foreground program, as `block call process` reads it. */
interface RestoredPane {
  block: RexBlockIdentity;
  /** The foreground's process name, display-safe; undefined when it could not be read. */
  program?: string;
  /** Why the program could not be read; with a program, why Rex could not say whether it started it again. */
  unreadable?: string;
  /** Its shell waits for one key, as for a question in its startup files: a typed line would answer it. */
  waitsForKey?: true;
  /** The pane was closed in the restored session. */
  closed?: true;
  /** The pane is at a shell prompt: a relaunch types into it. */
  shell: boolean;
  /** Rex started the program again, or holds a resume record for it: the pid of the pane's own process, which lives as long as the pane. */
  resumed?: number;
  fish: boolean;
}

/** What the relaunch decision found (R5): the restored record, and each recorded pane's program. */
export interface RelaunchTarget {
  record: RexWorkspaceStatus;
  panes: RestoredPane[];
}

function processPid(info: unknown): number | undefined {
  const pid = asRecord(info)?.["pid"];
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
}

/** How long a new shell can take for its startup files, and how long Rex can take to name a program in a new pane. */
const SHELL_START_MS = 10_000;
/** How long after a program started Rex can still be about to write its resume record (measured: at most 1 s). */
const RECORD_LAG_MS = 3000;
const UNNAMED_WAIT_MS = 2000;

/** The answer of a macOS tool; it throws when the tool fails. */
const systemAnswer = (file: string, args: string[]): string => execFileSync(file, args, { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"] });

/** The age that `ps` gives (`[[days-]hours:]minutes:seconds`) in ms; NaN when it gives none. */
function ageMs(etime: string): number {
  const [, days = "0", hours = "0", minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(etime.trim()) ?? [];
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

/** The process may have started less than `withinMs` ago. `ps` counts whole seconds, so `00:10` can be 9.1 s; no answer is no. */
export function justStarted(pid: number, ask = systemAnswer, withinMs = SHELL_START_MS): boolean {
  try {
    return ageMs(ask("/bin/ps", ["-o", "etime=", "-p", String(pid)])) <= withinMs;
  } catch { return false; }
}

/** What macOS says about the shell of a pane. */
export interface ShellState {
  /** Rex runs it only to start the program of the pane again (`sh -ilc ...`): it never comes to a prompt, and a plain shell replaces it when the program ends. */
  resumes: boolean;
  /**
   * Its terminal is in line mode, or it gives each key at once and still shows it, as for a question that takes one key.
   * A shell that edits the line itself (zsh, bash, fish, and ksh with an editing mode) does neither at its prompt.
   */
  mode?: "line" | "key";
  /** It runs a command or a program itself, so it is not at a prompt, although Rex can name it as the foreground program. */
  runs?: true;
  /** macOS gave no answer in time, so nothing says that a typed line is safe. */
  unread?: true;
}

/** The shell is run with a command: `-c` is among its options, before the first other argument (`login` itself has none there). */
function runsCommand(args: string[]): boolean {
  const end = args.findIndex((arg) => !/^[-+]/.test(arg));
  return args.slice(0, end < 0 ? undefined : end).some((arg) => /^-[A-Za-z]*c$/.test(arg));
}

/** One process of a terminal: its name without path and login dash, its age, and whether it is in the group that gets the keys. */
function terminalProcess(line: string): { pid: number; parent: number; front: boolean; age: number; name: string; args: string[] } {
  const [pid, parent, group, foreground, etime = "", command = "", ...args] = line.trim().split(/\s+/);
  return { pid: Number(pid), parent: Number(parent), front: group === foreground, age: ageMs(etime), name: basename(command).replace(/^-/, ""), args };
}

/** The state of the shell that `child`, the pane's own process, is or runs. */
export function shellState(child: number, ask = systemAnswer): ShellState {
  const state: ShellState = { resumes: false };
  try {
    const tty = ask("/bin/ps", ["-o", "tty=", "-p", String(child)]).trim();
    if (!/^ttys\d+$/.test(tty)) return state;
    const processes = ask("/bin/ps", ["-ww", "-t", tty, "-o", "pid=,ppid=,pgid=,tpgid=,etime=,args="]).split("\n").filter((line) => line.trim() !== "").map(terminalProcess);
    // Rex starts every pane through a bash with `-c`, which becomes the login shell some milliseconds later (`rex-login`).
    const shell = processes.find(({ pid, parent, name, args }) => (pid === child || parent === child) && SHELLS.has(name) && !args.includes("rex-login"));
    const command = shell && runsCommand(shell.args) ? shell : undefined;
    // The word that Rex gives such a shell as its name. Without it the user started the command, with `exec`.
    state.resumes = command?.args.includes("rex-run") ?? false;
    const modes = ask("/bin/stty", ["-a", "-f", `/dev/${tty}`]).split(/\s+/);
    if (modes.includes("icanon")) state.mode = "line";
    else if (modes.includes("echo")) state.mode = "key";
    // ksh runs the program of a function in its own process group (measured), so Rex names ksh; other shells give it a group.
    // What the startup files of ksh start is in that group too, also a job that they leave: it is about as old as the shell.
    if (command || (shell?.name === "ksh" && processes.some((process) => process.front && process.parent === shell.pid && shell.age - process.age > SHELL_START_MS))) state.runs = true;
  } catch (error) {
    // With an exit status the tool did answer: the process ended.
    if (typeof (error as { status?: unknown }).status !== "number") state.unread = true;
  }
  return state;
}

/** Rex can start the pane's foreground program again after a restart: one of its resume records names that very process. A text is the reason why Rex could not say. */
function hasResumeRecord(cli: RexCli, sessionId: string, block: RexBlockIdentity, foreground: number): boolean | string {
  const result = blockCall(cli, sessionId, block.blockId, "program_resume_records");
  if (!result.ok) return / has no method /.test(result.reason) ? false : result.reason;
  const records = answer(result)?.["records"];
  return Array.isArray(records) && records.some((record) => processPid(asRecord(record)?.["owner"]) === foreground);
}

/** How messages name a program that Rex started again and neither names itself nor has a record for. */
const RESUMED_PROGRAM = "the program that Rex started again";
/** How messages name what a shell runs itself: Rex names only the shell. */
const SHELL_COMMAND = "a shell command";

/**
 * A pane that Rex restored a moment ago still runs the startup files of its shell, and the helpers they start (`grep`,
 * `brew`) are then its foreground program (the live gate of v2.3.11). So a pane that is not at its shell is read again
 * while its shell is that new. The startup files that run in the shell itself make it look like a shell at its prompt,
 * but Rex starts the program it resumes right after them, and that program would get the typed line: a new shell that
 * does not edit the line itself is read again too (dash never does). A shell that asks for one key can wait for hours, so
 * no line is typed into it at any age. A program with a resume record is no startup helper: it ends the wait. The record
 * comes a moment after the program, so a program that is itself new is read again also when its shell is not new, or no
 * longer. In sh, dash and ksh Rex runs a shell only to start the program, and that shell says so by itself: Rex can then
 * name the shell or `login` as the foreground program (v2.3.12 charter). A shell whose state macOS did not give is read
 * again too, and gets no line without it. Neither does a shell that runs a command itself, which Rex can name as the
 * foreground program. It yields the pause (ms) before each next look.
 */
function* paneReads(cli: RexCli, sessionId: string, block: RexBlockIdentity, { now, isNew, shellState }: Pick<PaneWait, "now" | "isNew" | "shellState">): Generator<number, RestoredPane, void> {
  const startedAt = now();
  /** When the shell was first seen as no longer new. */
  let settledAt: number | undefined;
  for (;;) {
    const result = blockCall(cli, sessionId, block.blockId, "process");
    if (!result.ok) return { block, unreadable: result.reason, shell: false, fish: false };
    const processInfo = answer(result);
    const pane = readPane(block, processInfo);
    const child = processPid(processInfo?.["child"]);
    const foreground = processPid(processInfo?.["foreground"]);
    const recorded = !pane.shell && pane.program !== undefined && child !== undefined && foreground !== undefined && hasResumeRecord(cli, sessionId, block, foreground);
    if (recorded === true) return { ...pane, resumed: child };
    const shell = child === undefined ? undefined : shellState(child);
    if (shell?.resumes) return { block, program: RESUMED_PROGRAM, shell: false, fish: false, resumed: child };
    const waited = now() - startedAt;
    const isNewShell = child !== undefined && waited < SHELL_START_MS && isNew(child);
    if (!isNewShell) settledAt ??= startedAt + waited;
    const settling = settledAt !== undefined && startedAt + waited - settledAt < RECORD_LAG_MS;
    // Rex names a shell that runs a command by the shell or, after `exec`, by login.
    const busy = shell?.runs && (pane.shell || pane.program === "login") ? "command" : !pane.shell || /^-?dash$/.test(pane.program ?? "") ? undefined : shell?.mode;
    const starting = shell?.unread ? isNewShell || settling
      : pane.shell ? isNewShell && busy !== undefined
      : child === undefined ? pane.program === undefined && waited < UNNAMED_WAIT_MS
      : isNewShell || (settling && foreground !== undefined && isNew(foreground, RECORD_LAG_MS));
    if (!starting) {
      if (pane.shell && shell?.unread) return { block, unreadable: "macOS did not report the state of its shell in time", shell: false, fish: false };
      if (busy === "command") return { block, program: SHELL_COMMAND, shell: false, fish: false };
      if (busy === "key") return { block, waitsForKey: true, unreadable: "its shell waits for a key", shell: false, fish: false };
      return typeof recorded === "string" ? { ...pane, unreadable: recorded } : pane;
    }
    yield 150;
  }
}

const pause = new Int32Array(new SharedArrayBuffer(4));
/** The time a pane read takes (tests inject a fake); `onWait` is called before each pause. */
export interface PaneWait { now: () => number; block: (ms: number) => void; isNew: (pid: number, withinMs?: number) => boolean; shellState: (child: number) => ShellState; onWait?: (() => void) | undefined }
export const realPaneWait: PaneWait = { now: () => Date.now(), block: (ms) => { Atomics.wait(pause, 0, 0, ms); }, isNew: (pid, withinMs) => justStarted(pid, systemAnswer, withinMs), shellState: (child) => shellState(child) };

/** `block call process` for one recorded pane: its foreground program and whether it is a shell. */
function restoredPane(cli: RexCli, sessionId: string, block: RexBlockIdentity, wait: PaneWait): RestoredPane {
  const reads = paneReads(cli, sessionId, block, wait);
  for (;;) {
    const step = reads.next();
    if (step.done) return step.value;
    wait.onWait?.();
    wait.block(step.value);
  }
}

/** The same read during the restart. An interrupt also ends the `rex` call it hits: it is delivered before that answer counts, so no further pane starts. */
async function restoredPaneNow(cli: RexCli, sessionId: string, block: RexBlockIdentity, clock: WaitClock, onWait: () => void): Promise<RestoredPane> {
  const reads = paneReads(cli, sessionId, block, { ...realPaneWait, now: clock.now });
  for (;;) {
    const step = reads.next();
    await deliverPendingSignals();
    if (step.done) return step.value;
    onWait();
    await clock.sleep(step.value);
  }
}

function readPane(block: RexBlockIdentity, processInfo: ReturnType<typeof answer>): RestoredPane {
  const foreground = asRecord(processInfo?.["foreground"]);
  const name = foreground?.["name"];
  if (typeof name !== "string" || name === "" || !isDisplaySafe(name)) return { block, unreadable: "Rex named no foreground program", shell: false, fish: false };
  const base = name.replace(/^-/, "");
  const childPid = processPid(processInfo?.["child"]);
  const ancestors = processInfo?.["ancestors"];
  // Older Rex lacks usable ancestry. A known ancestor other than the child identifies a nested program.
  const nested = childPid !== undefined && foreground?.["pid"] !== childPid && Array.isArray(ancestors)
    && ancestors.some((ancestor) => {
      const pid = processPid(ancestor);
      return pid !== undefined && pid !== childPid;
    });
  return { block, program: name, shell: SHELLS.has(base) && !nested, fish: base === "fish" };
}

/** A pane that a relaunch can start from: at its shell prompt, or with a program that Rex resumed. */
function carriesLaunch(root: RestoredPane): boolean {
  return root.shell || root.resumed !== undefined;
}

function rootOf(identity: RexIdentity): RexBlockIdentity | undefined {
  return identity.blocks.find((block) => block.blockId === identity.rootBlockId);
}

/** A pane that did not answer because it was closed meanwhile (D3, D4 of the v2.3.11 charter on 826130b): Rex still has the session, without its block. */
function markClosed(cli: RexCli, sessionId: string, pane: RestoredPane): RestoredPane {
  if (pane.shell || pane.program !== undefined) return pane;
  const viewed = viewSession(cli, sessionId);
  return viewed.ok && !viewBlockIds(viewed.view).has(pane.block.blockId) ? { block: pane.block, closed: true, shell: false, fish: false } : pane;
}

/** Rex, or the session, is no longer there. A slow answer says neither. */
function isGone(failure: RexFailure): boolean {
  return failure.kind === "not-found" || (failure.kind === "unreachable" && !ranOutOfTime(failure));
}

/** What a pane that is left as is does, for the preview; `unread` when nothing is known. */
function paneActivity(pane: RestoredPane, unread: string): string {
  return pane.program ?? (pane.waitsForKey ? "its shell waits for a key" : unread);
}

/** The refusal while a shell asks for one key: a line would be the answer, and a pane that is left has no other way to its command (G2 of the v2.3.12 recheck). */
function keyRefusal(project: string, who: string): string {
  return `Workspace [${project}] was restored by Rex, but ${who} for a key, for example the answer to a question in its startup files. Answer it and retry, or run summon ${project} --new-window.`;
}

/** Why a root pane that is not at a shell prompt refuses the relaunch, and the ways on. */
function rootRefusal(project: string, root: RestoredPane): string {
  if (root.closed) return `Workspace [${project}] was restored by Rex, but its root pane was closed. Run summon ${project} --new-window.`;
  if (root.waitsForKey) return keyRefusal(project, "the shell of its root pane waits");
  if (root.program && root.unreadable) return `Workspace [${project}] was restored by Rex, but Rex could not say whether it started ${root.program} in its root pane again (${escapeControlChars(root.unreadable)}). Retry, or run summon ${project} --new-window.`;
  return root.program
    ? `Workspace [${project}] was restored by Rex, but its root pane runs ${root.program}. Close that program and retry, or run summon ${project} --new-window.`
    : `Workspace [${project}] was restored by Rex, but its root pane's program could not be read (${escapeControlChars(root.unreadable ?? "unknown")}). Retry, or run summon ${project} --new-window.`;
}

/**
 * The relaunch decision (R5), reads only: each recorded pane's foreground program, the root pane first. A root pane that
 * runs a program without a resume record refuses the relaunch, naming the program and the two ways on; so does a Summon that runs inside one of
 * the restored panes (`callerBlock`, the caller's `REX_BLOCK`): Rex reports Summon itself as that pane's program, and a
 * line typed there would reach Summon, not the shell. The caller decided that the record is `restored` (Phase 2), which
 * needs a named root pane; a record without one is never relaunched. `liveBlocks` are the recorded panes the session
 * still has: a pane that was closed is not asked for its program.
 */
export function planRelaunch(cli: RexCli, record: RexWorkspaceStatus, liveBlocks: readonly string[], callerBlock = process.env["REX_BLOCK"], wait: PaneWait = realPaneWait): { ok: true; target: RelaunchTarget } | { ok: false; reason: string } {
  const project = record.project;
  const identity = record.rex;
  const root = rootOf(identity);
  if (!root) return { ok: false, reason: `Workspace [${project}] was restored by Rex, but its root pane is not recorded. Run summon ${project} --new-window.` };
  const caller = identity.blocks.find((block) => block.blockId === callerBlock);
  if (caller) return { ok: false, reason: `Workspace [${project}] was restored by Rex, and this summon runs in its pane ${caller.name}. Run summon ${project} from a Rex tab outside the workspace, or run summon ${project} --new-window.` };
  const rootPane = markClosed(cli, identity.sessionId, restoredPane(cli, identity.sessionId, root, wait));
  if (!carriesLaunch(rootPane)) return { ok: false, reason: rootRefusal(project, rootPane) };
  const panes = identity.blocks.map((block) => {
    if (block === root) return rootPane;
    return liveBlocks.includes(block.name) ? markClosed(cli, identity.sessionId, restoredPane(cli, identity.sessionId, block, wait)) : { block, closed: true as const, shell: false, fish: false };
  });
  return { ok: true, target: { record, panes } };
}

interface TypedPane { pane: StartupPane; restored: RestoredPane; isRoot: boolean }

/** The restored root pane of a planned relaunch. */
function rootPaneOf(target: RelaunchTarget): RestoredPane {
  const root = target.panes.find((pane) => pane.block.blockId === target.record.rex.rootBlockId);
  if (!root) throw new SummonError(layoutRootMismatch(target, undefined) ?? "");
  return root;
}

/** Whether the relaunch restarts the root pane's shell, which then gets the cleanup trap; false when it keeps the program that Rex started again. */
export function rootRestarts(target: RelaunchTarget): boolean {
  return rootPaneOf(target).shell;
}

/** R-4: the refusal when the layout's first pane is not the restored root (only there can the bootstrap run); else undefined. */
export function layoutRootMismatch(target: RelaunchTarget, firstPane: string | undefined): string | undefined {
  const project = target.record.project;
  const restoredRoot = rootOf(target.record.rex)?.name;
  if (firstPane !== undefined && firstPane === restoredRoot) return undefined;
  return `Workspace [${project}] was restored by Rex with root pane ${restoredRoot ?? "(unknown)"}, but the layout now starts with ${firstPane ?? "no pane"}. Run summon ${project} --new-window for the new layout.`;
}

/** Why this layout cannot restart in the restored session: another root pane, or a pane whose shell asks for one key; else undefined. Asked before `on-start`: a question that comes later leaves its pane alone. */
export function restartObstacle(target: RelaunchTarget, paneNames: readonly string[]): string | undefined {
  const mismatch = layoutRootMismatch(target, paneNames[0]);
  if (mismatch) return mismatch;
  const waiting = target.panes.filter((pane) => pane.waitsForKey && paneNames.includes(pane.block.name)).map((pane) => pane.block.name);
  if (waiting.length === 0) return undefined;
  return keyRefusal(target.record.project, waiting.length === 1 ? `the shell of pane ${waiting[0]} waits` : `the shells of panes ${waiting.join(", ")} wait`);
}

/**
 * The panes a relaunch types into, in the layout's order: the restored ones at a shell. The layout's first pane must be
 * the restored root, which carries the bootstrap and the trap: it is the first of the list, or not in it when its program
 * was resumed. The real run and its dry run share this list.
 */
function restartPanes(target: RelaunchTarget, input: SessionCreateInput): { typed: TypedPane[]; left: RestoredPane[]; notes: string[] } {
  const planned = startupPanes(input);
  const byName = new Map(target.panes.map((pane) => [pane.block.name, pane]));
  const mismatch = layoutRootMismatch(target, planned[0]?.name);
  if (mismatch) throw new SummonError(mismatch);
  const root = rootPaneOf(target);
  const typed = planned.flatMap((pane) => { const restored = byName.get(pane.name); return restored?.shell ? [{ pane, restored, isRoot: restored === root }] : []; });
  const project = target.record.project;
  const plannedNames = new Set(planned.map((pane) => pane.name));
  const left = target.panes.filter((pane) => !pane.shell && !pane.closed && plannedNames.has(pane.block.name));
  const closed = target.panes.filter((pane) => pane.closed && plannedNames.has(pane.block.name)).map((pane) => pane.block.name);
  const outside = target.panes.filter((pane) => !pane.closed && !plannedNames.has(pane.block.name));
  const missing = planned.filter((pane) => pane.command !== "" && !byName.has(pane.name)).map((pane) => pane.name);
  const notes: string[] = [];
  if (outside.length) {
    const names = outside.map((pane) => pane.shell ? pane.block.name : `${pane.block.name} (${paneActivity(pane, "unreadable")})`);
    const effect = outside.every((pane) => pane.shell) ? "they stay at their shell prompt" : "left as is";
    notes.push(`not in this layout: ${names.join(", ")}; ${effect} (summon ${project} --new-window starts the new layout)`);
  }
  if (missing.length) notes.push(`not recorded for the restored session: ${missing.join(", ")}; summon ${project} --new-window starts the full layout`);
  if (closed.length) notes.push(`closed in the restored session: ${closed.join(", ")}; summon ${project} --new-window starts the full layout`);
  if (root.resumed !== undefined && input.onStop) notes.push(`on-stop will not run for this restart: the root pane keeps ${root.program ?? "its program"}, so it has no cleanup trap`);
  return { typed, left, notes };
}

/** R6: preview the same ordered writes, setup scripts and layout differences as the real restart. */
export function relaunchPreview(target: RelaunchTarget, input: SessionCreateInput) {
  const { typed, left, notes } = restartPanes(target, input);
  const identity = target.record.rex;
  const restarts = typed.map(({ pane }) => pane.name);
  const leaves = left.map((pane) => `${pane.block.name} (${paneActivity(pane, "unreadable")})`);
  const headerLines = [
    `-- Server: ${identity.server}`,
    `-- Restart: Rex session ${identity.sessionId} (restored); restarts ${restarts.join(", ") || "nothing"}${leaves.length > 0 ? `; leaves ${leaves.join(", ")}` : ""}`,
  ];
  const body = typed.map(({ pane, restored, isRoot }) => `# pane ${pane.name} (${restored.block.blockId})\n${paneSetupScript(input, pane, isRoot, restored.fish)}`).join("\n");
  return { headerLines, body, notes };
}

interface RelaunchResult {
  /** The identity the launcher records with the new launch id: the restored session, its blocks for the panes shown. */
  identity: RexIdentity;
  /** The pane names the record lists: the launcher's panes that the restored session has. */
  panes: string[];
  /** The panes whose line ran or was sent. */
  restarted: string[];
  /** The panes of the layout that did not restart: no line could be sent, the program could not be read, or the session lacks them. One that runs a program is left on purpose. */
  notRestarted: string[];
  /** Lines with nothing to act on, printed as routine notes. */
  routine: string[];
  notices: string[];
  /** Earlier restarts that never ran, whose files are gone. */
  removed: string[];
  /** Rex stopped answering, or lost the session, before every pane was restarted: reported once the launch is recorded. */
  failure?: string;
}

/** The `block call write` of one typed line (R4). The data comes on stdin, never in argv. */
function typeInto(cli: RexCli, sessionId: string, blockId: string, data: string) {
  return cli.call("block-write", ["block", "call", "-s", sessionId, "-b", blockId, "write", "-"], { input: JSON.stringify({ data }) });
}

/** Remove every file of a relaunch that typed nothing (its manifest last); a failure is a notice. */
function removeFailedRelaunch(manifest: LaunchManifest): string | undefined {
  const removal = removeOwnedLaunchFiles(manifest.project, "replace", launchArtifactFiles(manifest.project, manifest.launchId, manifest.paneOrder));
  const failure = removal.outcome === "removed" && removal.failures[0];
  return failure ? `could not remove the files of failed launch ${manifest.launchId}: ${failure}; summon clean ${manifest.project} --orphans names it` : undefined;
}

/**
 * Charter launch-recovery F3 of v2.3.11: after Ctrl+C on a restart, the line it typed can still wait in the root pane
 * while its shell starts. A second line would then reach the program that the first one starts. The typed line sources a
 * file only when it can be read, and the script removes that file first, so removing the file here makes the waiting
 * line do nothing. A file that is gone already was sourced: that restart runs, and the next launch adopts it. Returns the
 * attempts whose files are removed.
 */
function takeBackUnreadLines(target: RelaunchTarget, launchId: string): string[] {
  const { record } = target;
  const { project } = record;
  const removed: string[] = [];
  for (const attempt of unconfirmedRestarts(project, launchId, record)) {
    const root = attempt.paneOrder[0];
    if (root === undefined || !record.launchId) continue;
    const ageMs = Date.now() - Date.parse(attempt.startedAt);
    try {
      unlinkSync(launchArtifactPaths(project, attempt.launchId).paneSetup(root));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (ageMs >= 0 && ageMs < RESTART_RUNNING_MS) throw new SummonError(`an interrupted restart of [${project}] is running in its root pane. Run summon ${project} again to switch to it.`);
    }
    // Its other files go too, so a later launch does not take the missing setup file for a restart that runs. What cannot go is tried again at the end.
    const result = removeOwnedLaunchFiles(project, { launchId: record.launchId }, launchArtifactFiles(project, attempt.launchId, attempt.paneOrder), attempt.launchId);
    if (result.outcome === "removed" && result.failures.length === 0) removed.push(attempt.launchId);
  }
  return removed;
}

/** How long after its start a restart whose line ran can still be about to write its receipt. */
const RESTART_RUNNING_MS = 30_000;

/** Why the root pane cannot go on, when Rex or the pane itself is gone (F2 of the v2.3.11 charter on d3bc8df, F9 of the v2.3.12 charter); undefined while both are there. */
function rootGone(cli: RexCli, project: string, sessionId: string, root: RestoredPane, { unfinished, closed }: { unfinished: string; closed: string }): SummonError | undefined {
  const viewed = viewSession(cli, sessionId);
  if (!viewed.ok) return new SummonError(`could not finish the restart of [${project}] in its restored Rex session: ${viewed.reason}.${unfinished} Run summon ${project} again.`);
  if (!viewBlockIds(viewed.view).has(root.block.blockId)) return new SummonError(`the root pane of [${project}] was closed ${closed}. Run summon ${project} --new-window.`);
  return undefined;
}

/** Type the root pane's line and wait until its shell wrote the launch files. It throws when the line was not sent, or did not run in time. */
async function restartRoot(cli: RexCli, manifest: LaunchManifest, sessionId: string, root: RestoredPane, receiptWait: PollOptions): Promise<void> {
  const { project, launchId } = manifest;
  const rootWrite = typeInto(cli, sessionId, root.block.blockId, paneSetupInput(project, launchId, root.block.name, root.fish));
  if (!rootWrite.ok) {
    if (rootWrite.outcome !== "none") {
      throw new SummonError(`could not confirm the restart of [${project}] in its restored Rex session: ${rootWrite.reason}. If its root pane restarted, the next summon status adopts it; otherwise retry, and summon clean ${project} --orphans removes the files of launch ${launchId}`);
    }
    const leftover = removeFailedRelaunch(manifest);
    throw new SummonError(`could not restart [${project}] in its restored Rex session: ${rootWrite.reason}${leftover ? `; ${leftover}` : ""}`);
  }
  // An interrupt during the write ends the relaunch here: the root pane restarts, the record still names the earlier
  // launch, and the next status read adopts this one from its receipt (P13).
  await deliverPendingSignals();
  const receipt = launchArtifactPaths(project, launchId).pane(root.block.name).file;
  const ran = await pollUntil(() => existsSync(receipt) ? true : undefined, receiptWait);
  // Its line ran, for its markers are there, but its shell could not write the receipt (G5 of the v2.3.12 recheck).
  if (!ran && launchLiveness(project, launchId) === "alive") return writePaneReceipt(project, launchId, root.block.name, { sessionId, blockId: root.block.blockId });
  if (!ran) {
    throw rootGone(cli, project, sessionId, root, { unfinished: " Its root pane did not run the restart line.", closed: "before it ran the restart line" }) ?? new SummonError(`the root pane of [${project}] did not run the restart line within ${receiptWait.timeoutMs / 1000} s; it may be at a continuation prompt (for example after an unclosed quote) or at a question in its startup files. Press Ctrl+C in that pane, then run summon ${project} again.`);
  }
}

/**
 * The relaunch itself (R3, R4), under the launch lock: the launch id is the launcher's new one. It writes the manifest
 * (P13: the new receipts prove the session again, so an interrupted relaunch is adopted later), every setup file, then
 * types the root pane's line first. A failure there that typed nothing removes this launch's files and keeps the record
 * (the session is untouched). A write whose outcome is unknown (a timeout) keeps them: the line may have arrived, and
 * then the next status read adopts this launch from its receipt. A root pane whose program Rex resumed gets no line:
 * Summon writes its launch files (`writeResumedRoot`). A later pane that fails is named and left.
 * `panes` are the pane names the launcher planned (its `paneNames`).
 */
export async function relaunchRestored(cli: RexCli, target: RelaunchTarget, input: SessionCreateInput, panes: string[], receiptWait: PollOptions = { clock: realClock, intervalMs: 100, timeoutMs: 8000 }, onShellWait: () => void = () => {}): Promise<RelaunchResult> {
  const { project, launchId } = input;
  const identity = target.record.rex;
  const { typed, left, notes } = restartPanes(target, input);
  const restoredNames = new Set(identity.blocks.map((block) => block.name));
  // A pane the restored session lacks is not recorded: it would stay unverified and keep the launch from ending.
  const recorded = panes.filter((name) => restoredNames.has(name));
  const { paneOrder, labels } = buildSessionCreateRequest(input);
  const blockOf = new Map(identity.blocks.map((block) => [block.name, block]));
  const leftRunning = (name: string): boolean => left.some((pane) => pane.program !== undefined && pane.block.name === name);
  // Written before the first line, so a launch that adopts this restart after an interrupt can name them too.
  const neverTyped = panes.filter((name) => !typed.some(({ pane }) => pane.name === name) && !leftRunning(name));
  const manifest: LaunchManifest = {
    version: 1,
    launchId,
    project,
    directory: resolve(input.targetDir),
    layout: input.layoutLabel ?? "unknown",
    panes: recorded,
    paneOrder,
    // The restored blocks keep the labels Rex restored; a pane that has no block keeps the planned label.
    blockLabels: Object.fromEntries(paneOrder.map((name) => [name, blockOf.get(name)?.label ?? labels[name] ?? ""])),
    backend: "rex",
    server: identity.server,
    startedAt: new Date().toISOString(),
    restarts: identity.sessionId,
    ...(neverTyped.length > 0 ? { notRestarted: neverTyped } : {}),
  };
  const removed = takeBackUnreadLines(target, launchId);
  const root = rootPaneOf(target);
  // The decision read the root pane first, then every other pane: a program may have started in it since (v2.3.3 S3).
  // No file is written before this read: an interrupt during it leaves nothing that the next run could take for a restart.
  const rootNow = markClosed(cli, identity.sessionId, await restoredPaneNow(cli, identity.sessionId, root.block, receiptWait.clock, onShellWait));
  // It can still carry the launch, but in the other way than the one decided: the next run decides again.
  if (carriesLaunch(rootNow) && rootNow.shell !== root.shell) throw new SummonError(`the root pane of [${project}] changed while it restarted. Run summon ${project} again.`);
  if (!carriesLaunch(rootNow) || rootNow.fish !== root.fish) throw new SummonError(rootRefusal(project, rootNow));
  writeLaunchManifest(manifest);

  const notices: string[] = [];
  const routine: string[] = [];
  const restarted = new Set<string>();
  try {
    for (const { pane, restored, isRoot } of typed) writePaneSetup(project, launchId, pane.name, paneSetupScript(input, pane, isRoot, restored.fish));
  } catch (error) {
    const leftover = removeFailedRelaunch(manifest);
    throw new Error(`could not write the setup files of [${project}]: ${getErrorMessage(error)}${leftover ? `; ${leftover}` : ""}`, { cause: error });
  }
  if (rootNow.resumed !== undefined) {
    try {
      writeResumedRoot(project, launchId, root.block.name, { sessionId: identity.sessionId, blockId: root.block.blockId }, rootNow.resumed);
    } catch (error) {
      const leftover = removeFailedRelaunch(manifest);
      const gone = rootGone(cli, project, identity.sessionId, root, { unfinished: "", closed: "during its restart" });
      throw new SummonError(`${gone?.message ?? `could not track the root pane of [${project}] in its restored Rex session: ${getErrorMessage(error)}. Run summon ${project} again.`}${leftover ? ` Also, ${leftover}.` : ""}`);
    }
  } else {
    await restartRoot(cli, manifest, identity.sessionId, root, receiptWait);
    restarted.add(root.block.name);
  }
  // Their setup files stay until the end: an adoption after an interrupt names a pane by them.
  const unsent: string[] = [];
  const unwritten: Array<{ block: RexBlockIdentity; reason: string }> = [];
  for (const { pane, restored, isRoot } of typed) {
    if (isRoot) continue;
    // The receipt wait and earlier writes can outlast the first process check. The setup syntax must still match.
    const current = await restoredPaneNow(cli, identity.sessionId, restored.block, receiptWait.clock, onShellWait);
    if (!current.shell || current.fish !== restored.fish) {
      unsent.push(pane.name);
      left.push(current);
      continue;
    }
    const written = typeInto(cli, identity.sessionId, restored.block.blockId, paneSetupInput(project, launchId, pane.name, restored.fish));
    if (!written.ok) {
      unsent.push(pane.name);
      unwritten.push({ block: restored.block, reason: written.reason });
      continue;
    }
    restarted.add(pane.name);
  }
  for (const name of unsent) removePaneSetup(project, launchId, name);
  // A line that was sent can still go to a question, or wait for a slow shell: only the receipt says that the pane ran it
  // (G3 of the v2.3.12 recheck). The setup file stays, because the slow shell needs it.
  const unanswered = (): string[] => [...restarted].filter((name) => !existsSync(launchArtifactPaths(project, launchId).pane(name).file));
  await pollUntil(() => unanswered().length === 0 ? true : undefined, receiptWait);
  const unrun = typed.filter(({ pane }) => unanswered().includes(pane.name)).map(({ restored }) => restored.block);
  for (const { name } of unrun) restarted.delete(name);
  // Rex can run a line and answer too late: the pane's receipt says that it ran (F3 of the v2.3.11 charter on d3bc8df).
  for (const { block } of unwritten) if (existsSync(launchArtifactPaths(project, launchId).pane(block.name).file)) restarted.add(block.name);
  // A Rex that no longer answers, or that lost the session, is no restart (D2 of the v2.3.11 charter on 826130b). It is
  // returned, not thrown: only a published record keeps the panes that did not restart for the next run (E1 on c5f5a0e).
  // With every line sent, only a Rex or a session that is gone counts, not a slow answer (F1 on d3bc8df).
  const viewed = viewSession(cli, identity.sessionId);
  const missed = [...unsent, ...unrun.map(({ name }) => name)].filter((name) => !leftRunning(name) && !restarted.has(name));
  const failure = !viewed.ok && (missed.length > 0 || isGone(viewed))
    ? `could not finish the restart of [${project}] in its restored Rex session: ${viewed.reason}.${missed.length > 0 ? ` Not restarted: ${missed.join(", ")}.` : ""} Run summon ${project} again; if the workspace still runs, summon ${project} --new-window starts the full layout`
    : undefined;
  const present = viewed.ok ? viewBlockIds(viewed.view) : undefined;
  const isClosed = (block: RexBlockIdentity): boolean => present !== undefined && !present.has(block.blockId);
  const silent = left.filter((pane) => pane.program === undefined);
  const closed = [...silent.map((pane) => pane.block), ...unwritten.map(({ block }) => block), ...unrun].filter((block) => isClosed(block) && !restarted.has(block.name));
  if (closed.length > 0) notices.push(`closed during the restart: ${closed.map((block) => block.name).join(", ")}; summon ${project} --new-window starts the full layout`);
  // The failure names the panes that did not answer.
  if (!failure) for (const { block, reason } of unwritten) if (!isClosed(block) && !restarted.has(block.name)) notices.push(`could not restart pane ${block.name} (${reason}); it stays at its shell prompt`);
  if (!failure) for (const block of unrun) if (!isClosed(block)) notices.push(`${block.name} did not run its restart line within ${receiptWait.timeoutMs / 1000} s: its shell may still be starting, or a question in its startup files took the line. If it stays empty, summon ${project} --new-window starts the full layout`);
  const stay = left.filter((pane) => pane.program !== undefined || (!failure && !isClosed(pane.block)));
  if (stay.length > 0) {
    const descriptions = stay.map((pane) => pane.program ? `${pane.block.name} runs ${pane.program}` : `${pane.block.name} (${paneActivity(pane, "its program could not be read")})`);
    // A program that Rex started again is where it was before the server restart: nothing to act on, so the launcher tab may close (D1).
    (stay.every((pane) => pane.resumed !== undefined) ? routine : notices).push(`left as is: ${descriptions.join(", ")}${stay.some((pane) => pane.waitsForKey) ? `; after the answer, summon ${project} --new-window starts the full layout` : ""}`);
  }
  notices.push(...notes);
  return { identity: { ...identity, blocks: identity.blocks.filter((block) => recorded.includes(block.name)) }, panes: recorded, restarted: [...restarted], notRestarted: panes.filter((name) => !restarted.has(name) && !leftRunning(name)), routine, notices, removed, ...(failure ? { failure } : {}) };
}

/** The newest live restart of the same session, if adoption has yet to publish it. */
export function runningRestart(project: string, identity: RexIdentity, recordedId: string | undefined): LaunchManifest | undefined {
  return listLaunchManifests(project).reverse().find((manifest) => manifest.backend === "rex" && manifest.launchId !== recordedId && manifest.restarts === identity.sessionId
    && manifest.server === identity.server && launchLiveness(project, manifest.launchId) === "alive");
}

/** The previous launch's own pane order, even when its manifest was lost. */
export function predecessorFiles(project: string, previous: RexWorkspaceStatus, manifest: LaunchManifest | null): PendingPredecessor | undefined {
  if (!previous.launchId || !matchesLaunchProject(project, previous.project)) return undefined;
  const root = rootOf(previous.rex)?.name;
  const paneOrder = manifest?.paneOrder ?? [...new Set([...(root ? [root] : []), ...previous.panes, ...previous.rex.blocks.map((block) => block.name)])];
  return { project, launchId: previous.launchId, paneOrder };
}

/** Candidates for a successful restart's cleanup. The preview and the removal use the same receipt and liveness checks. */
export function unconfirmedRestarts(project: string, launchId: string, previous: RexWorkspaceStatus): LaunchManifest[] {
  if (!previous.launchId || !matchesLaunchProject(project, previous.project)) return [];
  return listLaunchManifests(project).filter((manifest) => {
    if (manifest.backend !== "rex" || manifest.restarts !== previous.rex.sessionId || manifest.server !== previous.rex.server
      || manifest.launchId === launchId || manifest.launchId === previous.launchId) return false;
    const root = manifest.paneOrder[0];
    return !(root && existsSync(launchArtifactPaths(project, manifest.launchId).pane(root).file))
      && launchLiveness(project, manifest.launchId) !== "alive";
  });
}

/** Once the new generation owns the record, remove its predecessor and unconfirmed attempts to restart that session. */
export function endPreviousLaunch(project: string, launchId: string, previous: RexWorkspaceStatus): { removed: string[]; failure?: string } {
  const removed: string[] = [];
  const predecessor = previous.launchId && predecessorFiles(project, previous, readLaunchManifest(project, previous.launchId));
  if (!predecessor) return { removed };
  const failed: string[] = [];
  const recordNotices: string[] = [];
  const unconfirmed = unconfirmedRestarts(project, launchId, previous);
  for (const attempt of [predecessor, ...unconfirmed]) {
    const result = removeOwnedLaunchFiles(project, { launchId }, launchArtifactFiles(project, attempt.launchId, attempt.paneOrder), attempt.launchId);
    if (result.outcome === "superseded") break;
    if (result.recordNotice) recordNotices.push(result.recordNotice);
    else if (result.failures.length) failed.push(`could not remove the files of the earlier launch ${attempt.launchId} of [${project}]: ${result.failures[0]}`);
    else if (attempt !== predecessor) removed.push(attempt.launchId);
  }
  if (failed.length) recordNotices.push(`${failed.join("; ")}; summon clean ${project} --orphans removes them`);
  return { removed, ...(recordNotices.length ? { failure: recordNotices.join("; ") } : {}) };
}
