import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { STATUS_DIR } from "./paths.js";
import { atomicWrite, debugLog, confinedPath, getErrorMessage, matchesProjectEntry, readRegularFile, CONTROL_CHARS_RE, SUMMON_WORKSPACE_ENV } from "./utils.js";
import { shellDoubleQuote, shellQuote } from "./shell-escape.js";
import { selfInvocation } from "./self.js";

export { clearSelfInvocation, registerSelfInvocation } from "./self.js";
import { isBackendId } from "./backend-detect.js";
import type { BackendId } from "./backend-detect.js";
import { PANE_NAME_RE } from "./tree.js";
import { ENV_KEY_RE } from "./validation.js";
import { escapeControlChars } from "./ui/sanitize.js";

/**
 * Per-launch identity and artifacts (plan P12, P13).
 *
 * Every launch owns a UUID v4. Its liveness sidecars, manifest and pane files live under
 * `STATUS_DIR/<project>.launches/<launchId>.*`, so a cleanup trap from one launch can never
 * remove another launch's files, and the shared record `<project>.json` is written only by
 * Node code under the status lock (see `withOwnedRecord` in status-record.ts).
 */

export const LAUNCH_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function newLaunchId(): string {
  return randomUUID();
}

export function isLaunchId(value: unknown): value is string {
  return typeof value === "string" && LAUNCH_ID_RE.test(value);
}

function assertLaunchId(launchId: string): void {
  if (!LAUNCH_ID_RE.test(launchId)) throw new Error(`Invalid launch id: "${launchId}"`);
}

/** Pane names are identifiers (the tree DSL pattern), never paths, so a pane file cannot escape its launch directory. */
function assertPaneName(paneName: string): void {
  if (!PANE_NAME_RE.test(paneName)) throw new Error(`Invalid pane name: ${JSON.stringify(paneName)}`);
}

// --- Artifact paths (Node side) ---

export interface LaunchArtifactPaths {
  /** `STATUS_DIR/<project>.launches` */
  dir: string;
  /** Rex manifest written by the launcher before `session.create` (P13). */
  manifest: string;
  /** `"$$"` of the root shell; written by the bootstrap, removed by the trap. */
  pid: string;
  /** Holds the launch id; written by the bootstrap, removed by the trap. */
  active: string;
  /** Ghostty root-pane setup script: exports, bootstrap and trap; written 0600 by the launch, removed by its first line (SE-M2). */
  setup: string;
  /** Per-pane `<session ID>\n<REX_BLOCK>\n` file and its atomic-publication temp name. */
  pane(name: string): { file: string; tmp: string };
  /** D6 (Rex relaunch): a restored pane's setup script, written 0600 by the relaunch, removed by its own first line. */
  paneSetup(name: string): string;
}

/** Directory holding every per-launch artifact of a project; path-confined to STATUS_DIR. */
export function launchesDir(project: string): string {
  return confinedPath(STATUS_DIR, `${project}.launches`, "status");
}

/** Whether the requested project's launches directory belongs to the project named in stored metadata. */
export function matchesLaunchProject(project: string, stored: string): boolean {
  return matchesProjectEntry(project, stored, launchesDir(project), ".launches");
}

export function launchArtifactPaths(project: string, launchId: string): LaunchArtifactPaths {
  assertLaunchId(launchId);
  const dir = launchesDir(project);
  return {
    dir,
    manifest: join(dir, `${launchId}.json`),
    pid: join(dir, `${launchId}.pid`),
    active: join(dir, `${launchId}.active`),
    setup: join(dir, `${launchId}.setup`),
    pane(name: string) {
      const file = confinedPath(dir, `${launchId}.pane.${name}`, "pane");
      return { file, tmp: `${file}.tmp` };
    },
    paneSetup(name: string) {
      return confinedPath(dir, `${launchId}.setup.${name}`, "pane setup");
    },
  };
}

/** The files a launch generation may own, grouped by what they prove (see `removeLaunchFileSet`). */
export interface LaunchFileSet {
  /** The liveness sidecars (pid, active marker) and the setup scripts (Ghostty root pane, Rex relaunch panes). */
  liveness: string[];
  /** Rex pane files and their temp names, except the root pane's file. */
  panes: string[];
  /** The Rex manifest: what makes the launch discoverable; absent when it must stay. */
  manifest?: string;
  /** The root pane's file: the proof of which session the launch created (P13 token); absent when it must stay. */
  token?: string;
}

/**
 * Every file a launch generation may own: the liveness sidecars and the Ghostty root pane's setup script (it holds no proof
 * and goes whenever the sidecars go), and (Rex) the pane files, the manifest and the token.
 */
export function launchArtifactFiles(project: string, launchId: string, paneOrder: readonly string[]): LaunchFileSet {
  const paths = launchArtifactPaths(project, launchId);
  const [rootName] = paneOrder;
  return {
    liveness: [paths.pid, paths.active, paths.setup, ...paneOrder.map((name) => paths.paneSetup(name))],
    panes: paneOrder.flatMap((name, i) => (i === 0 ? [paths.pane(name).tmp] : [paths.pane(name).file, paths.pane(name).tmp])),
    manifest: paths.manifest,
    token: rootName === undefined ? undefined : paths.pane(rootName).file,
  };
}

/** The set as one list (listing, presence checks). */
export function launchFileList(files: LaunchFileSet): string[] {
  return [...files.liveness, ...files.panes, files.manifest, files.token].filter((file): file is string => file !== undefined);
}

// --- Workspace environment (both backends) ---

/** `KEY=VALUE` pairs every workspace pane starts with: marker, tab title, Starship, user vars. */
export function buildEnvVarsList(
  starshipConfigPath: string | null | undefined,
  envVars: Record<string, string> | undefined,
  projectName?: string,
): string[] {
  const allEnvVars: string[] = [`${SUMMON_WORKSPACE_ENV}=1`];
  if (projectName) {
    allEnvVars.push(`SUMMON_TAB_TITLE=${projectName}`);
  }
  if (starshipConfigPath) {
    allEnvVars.push(`STARSHIP_CONFIG=${starshipConfigPath}`);
  }
  if (envVars) {
    for (const [key, value] of Object.entries(envVars)) {
      allEnvVars.push(`${key}=${value}`);
    }
  }
  return allEnvVars;
}

/**
 * A path that is typed into a pane's line editor (the root pane's `cd`, the trap's snapshot save).
 * Control characters could act as editing keys there or end a bracketed paste, so they are refused
 * (SE-L1); the caller still quotes the path.
 */
export function typedPath(path: string): string {
  if (CONTROL_CHARS_RE.test(path)) {
    // JSON.stringify escapes C0 controls but not C1 or bidi characters; escape those too for display.
    throw new Error(`Path contains a control character and cannot be typed into a terminal safely: ${escapeControlChars(JSON.stringify(path))}`);
  }
  return path;
}

// --- Login shell (both backends) ---

const FALLBACK_LOGIN_SHELL = "/bin/zsh";

/** Says at launch that the cleanup trap will run the on-stop hook; the launcher prints it, or the backend (`announcesOnStop`). */
export const ON_STOP_NOTICE = "on-stop will run on workspace exit.";

/** `$SHELL` when it is an absolute existing path, else `/bin/zsh`. */
export function resolveLoginShell(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string {
  const shell = env["SHELL"];
  if (shell && shell.startsWith("/") && exists(shell)) return shell;
  return FALLBACK_LOGIN_SHELL;
}

/** Whether the shell fragments for a login shell use the fish form (both backends use this one rule). */
export function isFishShell(loginShell: string): boolean {
  return loginShell.endsWith("/fish");
}

// --- Shell fragments (Ghostty sources them from the root pane's setup file, Rex evals them from an environment value; `$HOME` resolves inside the shell) ---
//
// Every interpolating line in this section is checked by src/shell-escape.lint.test.ts
// (shell-fragment region rule): user text goes through shellDoubleQuote or shellQuote, pane names are
// validated against PANE_NAME_RE, and the launch id through shellLaunchId, which asserts
// LAUNCH_ID_RE (hex and dashes only) before it is interpolated.

const SHELL_STATUS_DIR = "$HOME/.config/summon/status";

/** A launch id that is safe to interpolate: validated, so it can only contain `[0-9a-f-]`. */
function shellLaunchId(launchId: string): string {
  assertLaunchId(launchId);
  return launchId;
}

/** Quoted launch directory of a project. */
function shellLaunchDir(project: string): string {
  return `"${SHELL_STATUS_DIR}/${shellDoubleQuote(project)}.launches"`;
}

/** Quoted path of this launch's pid or active file. */
function shellArtifact(project: string, launchId: string, suffix: "pid" | "active"): string {
  return `"${SHELL_STATUS_DIR}/${shellDoubleQuote(project)}.launches/${shellLaunchId(launchId)}.${suffix}"`;
}

/** Quoted pane file and its temp name (atomic publication, P13). */
function shellPaneFile(project: string, launchId: string, paneName: string): { file: string; tmp: string } {
  assertPaneName(paneName);
  const path = `${SHELL_STATUS_DIR}/${shellDoubleQuote(project)}.launches/${shellLaunchId(launchId)}.pane.${shellDoubleQuote(paneName)}`;
  return { file: `"${path}"`, tmp: `"${path}.tmp"` }; // lint-allow-escape: path is the checked line above
}

/**
 * The command that runs `summon snapshot save` from the trap: the node binary and script this
 * process was started with (registered by the CLI entry), so the binary that created the launch
 * is the one that saves its snapshot, whatever `summon` is on the pane's PATH at exit time.
 * Listed in SHELL_FRAGMENT_SAFE_CALL of src/shell-escape.lint.test.ts: both paths are single-quoted
 * here, so the interactive shell's history expansion (`!`) never applies to them (SE-L1).
 */
function summonCommand(fish = false): string {
  const self = selfInvocation();
  if (!self) return "summon";
  // Rex can terminate descendants of the pane before a slow snapshot finishes. Let the short
  // launcher exit so the snapshot is reparented, in its own process group with no terminal IO.
  const detach = 'require("node:child_process").spawn(process.execPath,process.argv.slice(1),{detached:true,stdio:"ignore"}).unref()';
  return `${shellQuote(typedPath(self.execPath), fish)} -e ${shellQuote(detach, fish)} -- ${shellQuote(typedPath(self.script), fish)}`;
}

/** Quoted cleanup log file of a project. */
function shellLogFile(project: string): string {
  return `"$HOME/.config/summon/logs/cleanup-${shellDoubleQuote(project)}.log"`;
}

/**
 * Root-pane bootstrap: publish this launch's pid and active marker under its own directory.
 * A Rex root pane also publishes its pane file, the ownership token (P13), appended by backends/rex/layout.ts.
 */
export function bootstrapLine(project: string, launchId: string, fish = false): string {
  return `mkdir -p ${shellLaunchDir(project)} && chmod 700 ${shellLaunchDir(project)} && printf '%s\\n' "${fish ? "$fish_pid" : "$$"}" > ${shellArtifact(project, launchId, "pid")} && printf '%s\\n' '${shellLaunchId(launchId)}' > ${shellArtifact(project, launchId, "active")}`;
}

/**
 * Save the owning session while the block is alive, so its receipt survives a closed pane.
 * Preview.23 supplies only the block. If the lookup fails, the reader can retry using that block.
 */
export function paneFileLine(project: string, launchId: string, paneName: string, fish = false): string {
  const { file, tmp } = shellPaneFile(project, launchId, paneName);
  // Use the same receipt format for every interactive shell. plutil ships with macOS. A second try replaces the file of the
  // first also when the startup files set `noclobber`, which fish does not have.
  const receipt = [
    'session=$REX_SESSION',
    'if [ -z "$session" ]; then session=$(rex --autostart=false --timeout 2s -S "$REX_SERVER" block inspect -s "$REX_BLOCK" "$REX_BLOCK" --json 2>/dev/null | /usr/bin/plutil -extract session_id raw -o - - 2>/dev/null); fi',
    'printf "%s\\n%s\\n" "$session" "$REX_BLOCK"',
  ].join("; ");
  return `/bin/sh -c ${shellQuote(receipt, fish)} ${fish ? ">" : ">|"} ${tmp} && mv -f ${tmp} ${file}`; // lint-allow-escape: both paths come from shellPaneFile
}

export interface CleanupTrapOptions {
  fish?: boolean;
  /** Trusted shell fragment from validated config; run in the pane's own shell through `eval` of one single-quoted argument. */
  onStop?: string;
  targetDir?: string;
  layout?: string;
}

/**
 * Root-pane EXIT/HUP trap: removal of this launch's own pid and active files only, then on-stop
 * (logged), then `summon snapshot save --launch <id>`. The pane files, the manifest, the shared
 * record and the legacy `<project>.active`/`.pid` paths are never named here (P12).
 *
 * SE-L1: the trap runs inside the root pane with the project directory as cwd and the pane's
 * login environment. The paths in this line are single-quoted, and paths with control characters
 * are refused (typedPath). `onStop` comes from a trusted `.summon` file (trust gate) and has passed
 * confirmDangerousCommands. It runs
 * in the pane's own shell, so the user's functions and aliases stay available, through `eval` of one
 * single-quoted argument: the whole hook (pipes, `;`, redirects) is one command for the guard and
 * the log redirect. Nothing types this line into an interactive shell (Ghostty sources it from a
 * file, Rex evals it from an environment value), so history expansion never applies; the quoting
 * also keeps `!` literal where a test types it. Its output goes to the cleanup log, never to the terminal.
 *
 * BE-M2: on a hangup the bash/zsh trap runs twice in the same shell (HUP, then EXIT). The second run
 * repairs a first run cut short, so the removal and the snapshot stay repeatable, but on-stop runs
 * only in the first: that run sets the shell variable `__summon_onstop` before it starts the hook.
 * The guard lives in the shell, so nothing outside it (a status read that removes this launch's
 * files between the two runs) can re-arm it. A hook killed mid-run is not run again. The fish
 * function erases itself, so it runs once anyway.
 *
 * The trap runs after `rex kill` or a window close, when the pane's pty is already hung up. Node
 * aborts at startup when a standard descriptor is such a pty (PlatformInit saves the tty modes of
 * fds 0-2; tcgetattr fails with EIO), so the snapshot save and the on-stop hook get `/dev/null` as
 * stdin and stdout and never inherit the terminal (observed on Rex and Node 24, guide §4 F9).
 *
 * The terminal kills the pane's processes shortly after the hangup (about 2 s on Rex), so the trap
 * can be cut short under load. The registered CLI starts its snapshot in a detached process
 * which survives pane teardown; the library fallback still uses summon on PATH. The liveness
 * files go first: they are what a stale reader would
 * trust (a reused pid could look alive). The snapshot checks ownership against the record, not
 * these files, and Rex reconciliation saves one when the trap never got there (F21).
 */
export function cleanupTrapLine(project: string, launchId: string, options: CleanupTrapOptions = {}): string {
  assertLaunchId(launchId);
  const parts: string[] = [
    `rm -f ${shellArtifact(project, launchId, "pid")} ${shellArtifact(project, launchId, "active")} 2>/dev/null`,
    // SE-L3: mode 700 restricts the log directory to the owning user, like STATUS_DIR.
    'mkdir -p "$HOME/.config/summon" "$HOME/.config/summon/logs"',
    'chmod 700 "$HOME/.config/summon" "$HOME/.config/summon/logs"',
  ];

  if (options.onStop) {
    parts.push(`: >> ${shellLogFile(project)}`);
    parts.push(`chmod 600 ${shellLogFile(project)}`);
    const hook = `eval ${shellQuote(options.onStop, options.fish)} </dev/null >> ${shellLogFile(project)} 2>&1`;
    // BE-M2: bash/zsh run the trap twice; the guard, set before the hook starts, lets only the first run start it.
    parts.push(options.fish ? hook : `[ -n "\${__summon_onstop-}" ] || { __summon_onstop=1; ${hook}; }`); // lint-allow-escape: hook is the checked line above; the rest is fixed text
  }

  if (options.targetDir) {
    parts.push(
      `${summonCommand(options.fish)} snapshot save`
      + ` --dir ${shellQuote(typedPath(options.targetDir), options.fish)}`
      + ` --project "${shellDoubleQuote(project)}"`
      + ` --layout "${shellDoubleQuote(options.layout ?? "unknown")}"`
      + ` --launch '${shellLaunchId(launchId)}'`
      + ` </dev/null >/dev/null 2>&1`,
    );
  }

  if (options.fish) {
    return `function __summon_cleanup --on-event fish_exit --on-signal HUP; functions -e __summon_cleanup; ${parts.join("; ")}; end`; // lint-allow-escape: same checked cleanup commands in fish function syntax
  }
  return `__summon_cleanup() { ${parts.join("; ")}; }; trap '__summon_cleanup' EXIT HUP`; // lint-allow-escape: composition of the individually checked parts above
}

/** One `KEY=VALUE` pair of buildEnvVarsList as an export line; the key is an identifier (ENV_KEY_RE), the value single-quoted. */
export function exportLine(envVar: string, fish = false): string {
  const eqIdx = envVar.indexOf("=");
  const key = envVar.slice(0, eqIdx);
  // The message names the key only: the value may be a secret.
  if (eqIdx < 0 || !ENV_KEY_RE.test(key)) throw new Error("Invalid environment variable: " + JSON.stringify(eqIdx < 0 ? "(no =)" : key));
  const value = envVar.slice(eqIdx + 1);
  return fish ? `set -gx ${key} ${shellQuote(value, true)}` : `export ${key}=${shellQuote(value)}`;
}

/**
 * The Ghostty root pane's setup script for a launch: the workspace environment, the bootstrap and the cleanup trap, in
 * the login shell's form (BE-M3). SE-M2: the root pane is an existing shell, so its workspace setup is sourced from this
 * per-launch script instead of typed: the environment values never reach the shell's history, and the long bootstrap
 * and trap lines never cross a terminal's input queue. Its first line removes the file (the shell has it open), so it
 * lasts only until the root pane starts reading it.
 */
export function ghosttyRootSetup(input: {
  projectName: string;
  launchId: string;
  targetDir: string;
  onStop: string | undefined;
  envVars: Record<string, string> | undefined;
  starshipConfigPath: string | null;
  /** The launch's layout label (the record's `layout`); the trap's snapshot records it (WB L4). */
  layoutLabel: string;
  loginShell?: string;
}): string {
  const { projectName: project, launchId } = input;
  const fish = isFishShell(input.loginShell ?? resolveLoginShell());
  return [
    removeSetupLine(launchArtifactPaths(project, launchId).setup, fish),
    ...buildEnvVarsList(input.starshipConfigPath, input.envVars, project).map((envVar) => exportLine(envVar, fish)),
    bootstrapLine(project, launchId, fish),
    cleanupTrapLine(project, launchId, { onStop: input.onStop, targetDir: input.targetDir, layout: input.layoutLabel, fish }),
    "",
  ].join("\n");
}

/**
 * The one fixed line typed into the Ghostty root pane to run its setup script; the leading space keeps it out of
 * history where the shell ignores such lines. R2 K3: it loads the file only when it is readable, so a pane abandoned
 * by an interrupted launch (which removed the file) prints nothing instead of a "no such file" error.
 */
export function rootSetupLine(project: string, launchId: string, fish = false): string {
  return sourceSetupLine(launchArtifactPaths(project, launchId).setup, fish);
}

/** The first line of a setup script: it removes itself before anything else runs. */
export function removeSetupLine(setupPath: string, fish: boolean): string {
  return `rm -f ${shellQuote(typedPath(setupPath), fish)}`;
}

/**
 * The first line of a restored pane's setup script (D6): it removes the file, and stops the script when the file is gone
 * already. The next restart takes back a line that no shell has read by removing the file (`takeBackUnreadLines`), and a
 * shell can have opened it just before; only one of the two removals succeeds, so either the script runs or it was taken back.
 */
export function claimSetupLine(setupPath: string, fish: boolean): string {
  const path = typedPath(setupPath);
  return fish
    ? `command rm ${shellQuote(path, true)} 2>/dev/null; or test -e ${shellQuote(path, true)}; or return 0`
    : `command rm ${shellQuote(path)} 2>/dev/null || [ -e ${shellQuote(path)} ] || return 0`;
}

/** The fixed line that sources a setup script when it is readable (Ghostty root pane, Rex relaunch panes). */
function sourceSetupLine(setupPath: string, fish: boolean): string {
  const path = typedPath(setupPath);
  return fish
    ? ` test -r ${shellQuote(path, true)}; and source ${shellQuote(path, true)}`
    : ` [ -r ${shellQuote(path)} ] && . ${shellQuote(path)}`;
}

/** D6: the line that sources a restored pane's setup script (`rootSetupLine` for any pane of a Rex relaunch). */
function paneSetupLine(project: string, launchId: string, paneName: string, fish = false): string {
  assertPaneName(paneName);
  return sourceSetupLine(launchArtifactPaths(project, launchId).paneSetup(paneName), fish);
}

/**
 * D6: what a relaunch types into a restored pane through `block call write`: Ctrl+U first (it clears a half-typed line
 * in zsh, bash and fish), then the source line and Enter. It holds no environment value and no pane command.
 */
export function paneSetupInput(project: string, launchId: string, paneName: string, fish = false): string {
  return "\u0015" + paneSetupLine(project, launchId, paneName, fish) + "\n";
}

/** Write a launch's file readable by its owner only, in the launch directory (mode 700). */
function writeLaunchFile(project: string, launchId: string, file: string, content: string): void {
  const paths = launchArtifactPaths(project, launchId);
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  chmodSync(paths.dir, 0o700);
  atomicWrite(file, content, { mode: 0o600 });
}

/** Write the root pane's setup script, readable by its owner only, in the launch directory (mode 700). */
export function writeRootSetup(project: string, launchId: string, content: string): void {
  writeLaunchFile(project, launchId, launchArtifactPaths(project, launchId).setup, content);
}

/** Remove a setup script the root pane never ran (failed launch); a missing file is fine. */
export function removeRootSetup(project: string, launchId: string): void {
  rmSync(launchArtifactPaths(project, launchId).setup, { force: true });
}

/** D6: write a restored pane's setup script (0600, launch directory 700). */
export function writePaneSetup(project: string, launchId: string, paneName: string, content: string): void {
  writeLaunchFile(project, launchId, launchArtifactPaths(project, launchId).paneSetup(paneName), content);
}

/** When the process started, as `ps` prints it (whole seconds); undefined when no such process is there or `ps` cannot say. */
export function processStartedAt(pid: number): string | undefined {
  try {
    // Fixed locale and zone: the text must compare equal in every later read.
    return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"], env: { LC_ALL: "C", TZ: "UTC" } }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The files that a root shell's startup lines write (`bootstrapLine`, `paneFileLine`), written by Summon for a root pane
 * that runs a program: `pid` is the pane's own process. No trap in that pane removes them, so the pid file also holds
 * the start time of the process: after a reboot another process can have its pid (`launchLiveness`). The receipt goes
 * first: a crash before the last file then leaves a launch that reads restored, and the next run restarts it.
 */
export function writeResumedRoot(project: string, launchId: string, paneName: string, block: { sessionId: string; blockId: string }, pid: number): void {
  const startedAt = processStartedAt(pid);
  if (startedAt === undefined) throw new Error("the start time of its process could not be read");
  const paths = launchArtifactPaths(project, launchId);
  writePaneReceipt(project, launchId, paneName, block);
  writeLaunchFile(project, launchId, paths.pid, [String(pid), startedAt, ""].join("\n"));
  writeLaunchFile(project, launchId, paths.active, launchId + "\n");
}

/** A pane's receipt (`paneFileLine`), written by Summon when no shell of the pane writes it. */
export function writePaneReceipt(project: string, launchId: string, paneName: string, { sessionId, blockId }: { sessionId: string; blockId: string }): void {
  writeLaunchFile(project, launchId, launchArtifactPaths(project, launchId).pane(paneName).file, [sessionId, blockId, ""].join("\n"));
}

/** D6: remove the setup scripts of panes that never ran them (failed relaunch); a missing file is fine. */
export function removePaneSetup(project: string, launchId: string, paneName: string): void {
  rmSync(launchArtifactPaths(project, launchId).paneSetup(paneName), { force: true });
}

// --- Launch manifest (Rex only; written before session.create, P13) ---

export interface LaunchManifest {
  version: 1;
  launchId: string;
  project: string;
  directory: string;
  layout: string;
  /** Summon display order. */
  panes: string[];
  /** Builder traversal order used to assign block ids. */
  paneOrder: string[];
  /** Expected block label per pane name. */
  blockLabels: Record<string, string>;
  backend: BackendId;
  server?: string;
  startedAt: string;
  /** Earlier launches whose live session this `--new-window` launch announced it leaves open (F12); later launches do not repeat them. */
  keeps?: string[];
  /**
   * Panes this launch minimizes after `session.create` (Rex background panes). Written before the create so that a
   * launch adopted later can finish the job. Advisory like `keeps`: names outside `paneOrder` are dropped.
   */
  minimize?: string[];
  /** D6: the restored Rex session this relaunch types into (no `session.create`). Advisory: a malformed value is dropped. */
  restarts?: string;
  /** The panes a relaunch types no line into although the layout has them (closed, or their program could not be read). Advisory like `keeps`. */
  notRestarted?: string[];
  /** The Summon process that works on this launch: while it lives (a suspended one too) the session can still be created. Gone once it gave up. */
  launcherPid?: number;
  /** The session Rex confirmed, noted when its record was replaced before its root pane reported: a later read can then tell that it ended. */
  session?: string;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** BE-L3: a list of pane identifiers (PANE_NAME_RE), so no stored name can turn a pane file path into another file. */
export function isPaneNameList(value: unknown): value is string[] {
  return isStringArray(value) && value.every((name) => PANE_NAME_RE.test(name));
}

/**
 * The `minimize` field of a parsed manifest: pane names that are in `paneOrder` and are not its first pane (which holds the
 * cleanup trap and is never minimized), or nothing (advisory, never a reason to reject the manifest).
 */
function minimizeOf(value: unknown, paneOrder: string[]): { minimize?: string[] } {
  if (!isPaneNameList(value)) return {};
  const names = value.filter((name) => paneOrder.includes(name) && name !== paneOrder[0]);
  return names.length > 0 ? { minimize: names } : {};
}

export function parseLaunchManifest(raw: unknown): LaunchManifest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const d = raw as Record<string, unknown>;
  if (d["version"] !== 1) return null;
  if (!isLaunchId(d["launchId"])) return null;
  if (typeof d["project"] !== "string" || typeof d["directory"] !== "string" || typeof d["layout"] !== "string") return null;
  if (!isPaneNameList(d["panes"]) || !isPaneNameList(d["paneOrder"])) return null;
  if (typeof d["blockLabels"] !== "object" || d["blockLabels"] === null || Array.isArray(d["blockLabels"])) return null;
  const labels = d["blockLabels"] as Record<string, unknown>;
  if (!Object.values(labels).every((label) => typeof label === "string")) return null;
  if (!isBackendId(d["backend"])) return null;
  if (d["server"] !== undefined && typeof d["server"] !== "string") return null;
  if (typeof d["startedAt"] !== "string" || Number.isNaN(Date.parse(d["startedAt"]))) return null;
  return {
    version: 1,
    launchId: d["launchId"],
    project: d["project"],
    directory: d["directory"],
    layout: d["layout"],
    panes: [...d["panes"]],
    paneOrder: [...d["paneOrder"]],
    blockLabels: { ...(labels as Record<string, string>) },
    backend: d["backend"],
    ...(typeof d["server"] === "string" ? { server: d["server"] } : {}),
    startedAt: d["startedAt"],
    // Advisory only: a malformed list is dropped, never the manifest.
    ...(isStringArray(d["keeps"]) ? { keeps: d["keeps"].filter((id) => isLaunchId(id)) } : {}),
    ...minimizeOf(d["minimize"], d["paneOrder"]),
    ...(typeof d["restarts"] === "string" ? { restarts: d["restarts"] } : {}),
    ...(isPaneNameList(d["notRestarted"]) ? { notRestarted: d["notRestarted"] } : {}),
    ...(Number.isSafeInteger(d["launcherPid"]) && (d["launcherPid"] as number) > 1 ? { launcherPid: d["launcherPid"] as number } : {}),
    ...(typeof d["session"] === "string" ? { session: d["session"] } : {}),
  };
}

export function writeLaunchManifest(manifest: LaunchManifest): void {
  const paths = launchArtifactPaths(manifest.project, manifest.launchId);
  mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  atomicWrite(paths.manifest, JSON.stringify(manifest, null, 2) + "\n", { mode: 0o600 });
}

/**
 * The launcher that wrote the manifest, while it lives and is another process. After a reboot its PID can name another
 * process, which then started after the manifest was written; a start time that cannot be read proves nothing.
 */
export function livingLauncher(manifest: Pick<LaunchManifest, "launcherPid" | "startedAt">, startOf: (pid: number) => string | undefined = processStartedAt): number | undefined {
  const pid = manifest.launcherPid;
  if (pid === undefined || pid === process.pid) return undefined;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return undefined;
  }
  return Date.parse(`${startOf(pid) ?? ""} UTC`) > Date.parse(manifest.startedAt) ? undefined : pid;
}

/** Write a launch's manifest again with a change; `change` gives undefined when there is none. Best effort. */
function amendManifest(project: string, launchId: string, change: (manifest: LaunchManifest) => LaunchManifest | undefined): void {
  try {
    const manifest = readLaunchManifest(project, launchId);
    const next = manifest && change(manifest);
    if (next) writeLaunchManifest(next);
  } catch (error) {
    debugLog(`the manifest of ${launchId} could not be changed`, error);
  }
}

/** The launcher gave the launch up but lives on (the monitor, a session of several projects): nothing more comes from it. */
export function forgetLauncher(project: string, launchId: string): void {
  amendManifest(project, launchId, ({ launcherPid, ...rest }) => launcherPid === undefined ? undefined : rest);
}

/** Note the session that only a replaced record named (`LaunchManifest.session`). */
export function noteSession(project: string, launchId: string, session: string): void {
  amendManifest(project, launchId, (manifest) => ({ ...manifest, session }));
}

/** Why a file in the place of a launch manifest cannot be used, in words that follow its path. */
interface ManifestProblem {
  problem: string;
  /** What makes the file usable again, when Summon knows it. */
  fix?: string;
}

/**
 * A manifest file as a reader finds it. Null: there is none, or it is none of this project's (Summon writes each one
 * under its own launch id, as a regular file and in one step).
 */
function loadManifestFile(file: string, project: string, launchId: string): LaunchManifest | ManifestProblem | null {
  let raw: string;
  try {
    if (!statSync(file).isFile()) return null;
    raw = readRegularFile(file);
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" ? null : { problem: `cannot be read (${code ?? getErrorMessage(error)})`, fix: "Make it readable" };
  }
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { problem: "is not valid JSON" };
  }
  const { version, launchId: named, project: owner } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (typeof owner === "string" && !matchesLaunchProject(project, owner)) return null;
  if (isLaunchId(named) && named !== launchId) return null;
  const manifest = parseLaunchManifest(data);
  if (manifest) return manifest;
  if (typeof version === "number" && version !== 1) return { problem: `has version ${version}, which this Summon does not know`, fix: "Use the Summon that wrote it" };
  return version === 1 || named === launchId ? { problem: "is not a launch file that Summon can use" } : null;
}

function readManifestFile(file: string, project: string, launchId: string): LaunchManifest | null {
  const found = loadManifestFile(file, project, launchId);
  if (found === null || !("problem" in found)) return found;
  debugLog(`launch manifest ${file} ${found.problem}`);
  return null;
}

export function readLaunchManifest(project: string, launchId: string): LaunchManifest | null {
  return readManifestFile(launchArtifactPaths(project, launchId).manifest, project, launchId);
}

/** A launch whose manifest is there but cannot be used: nobody can tell whether it has a session. */
export interface UnusableManifest extends ManifestProblem {
  launchId: string;
  file: string;
}

/** The launches of a project that `listLaunchManifests` leaves out because their manifest cannot be used. */
export function listUnusableManifests(project: string): UnusableManifest[] {
  const dir = launchesDir(project);
  return launchIdsOf(launchDirNames(dir), ".json").flatMap((launchId) => {
    const file = join(dir, `${launchId}.json`);
    const found = loadManifestFile(file, project, launchId);
    return found !== null && "problem" in found ? [{ launchId, file, ...found }] : [];
  });
}

/** Every file of one launch, for a launch whose manifest cannot name its panes. */
export function launchFilesOf(project: string, launchId: string): string[] {
  const dir = launchesDir(project);
  return launchDirNames(dir).filter((name) => name.startsWith(`${launchId}.`)).sort().map((name) => join(dir, name));
}

/** Why the launches of a project cannot be listed, for a reader that would otherwise find none. */
export function launchesHidden(project: string): string | undefined {
  const dir = launchesDir(project);
  try {
    readdirSync(dir);
    return undefined;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "EACCES" || code === "EPERM" ? `the launch files of [${project}] in ${escapeControlChars(dir)} cannot be listed (${code}). Fix its permissions, then retry.` : undefined;
  }
}

/** The names in a launches directory; none when it cannot be listed (`statusObstacle` refuses the launch then). */
function launchDirNames(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** The launch ids in launch-directory file names (launchesDir) that end in `suffix`, such as `.json` or `.pid`, in the given order. */
export function launchIdsOf(names: readonly string[], suffix: string): string[] {
  return names.flatMap((name) => {
    const launchId = name.endsWith(suffix) ? name.slice(0, -suffix.length) : "";
    return isLaunchId(launchId) ? [launchId] : [];
  });
}

/** Every valid manifest of a project, oldest first. */
export function listLaunchManifests(project: string): LaunchManifest[] {
  const dir = launchesDir(project);
  const manifests: LaunchManifest[] = [];
  for (const launchId of launchIdsOf(launchDirNames(dir), ".json")) {
    const manifest = readManifestFile(join(dir, `${launchId}.json`), project, launchId);
    if (manifest) manifests.push(manifest);
  }
  return manifests.sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
}
