import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { execSync } from "node:child_process";
import { assertOnePlacement, planLayout, traditionalPaneNames } from "./layout.js";
import type { LayoutOptions } from "./layout.js";
import { listProjects } from "./config.js";
import { COMMAND_CONFIG_KEYS, readTrustedSummonFile, resolveConfig } from "./config-resolve.js";
import type { CLIOverrides, CommandConfigKey, ResolvedConfig } from "./config-resolve.js";
import { launchFilesUnreachable, publishFailureReason, publishStatus, readStatusRecord, statusObstacle } from "./status-record.js";
import type { WorkspaceStatus } from "./status-record.js";
import { ON_STOP_NOTICE, newLaunchId } from "./launch-identity.js";
import { resolveBackendForLaunch } from "./backend.js";
import type { LaunchContext } from "./backend.js";
import type { BackendId } from "./backend-detect.js";
import type { BackendLaunchResult, LaunchDecision, LaunchPlace, TerminalBackend } from "./backends/port.js";
import { createTerminalBackend } from "./backends/select.js";
import { markAttention } from "./ui/attention.js";
import { resolveTreeCommands as resolveTreeCmds, buildTreePlan, collectLeaves, findPaneByName } from "./tree.js";
import type { PlannedLayout, TreePlanOptions } from "./tree.js";
import { getErrorMessage, SUMMON_WORKSPACE_ENV, promptUser, isDebug, isInteractiveTerminal, PromptCancelled } from "./utils.js";
import { commandFixHint, ensureCommand } from "./command-install.js";
import { printDryRun, printDryRunRefusal, printDryRunSwitch } from "./dry-run.js";
import type { DryRunInputs } from "./dry-run.js";
import { fail, err, note, warn } from "./ui/output.js";
import { confirmDangerousCommands } from "./launch-guards.js";
import { PROJECT_NAME_RE, sanitizeProjectName } from "./validation.js";
import { canonicalDirectory, isNoDirectory, registeredProjectName } from "./project-directory.js";
import { isStarshipInstalled, ensurePresetConfig } from "./starship.js";
import { SummonError, UntrustedSummonError } from "./trust.js";
import { ProjectBlockedError } from "./errors.js";
import { escapeControlChars } from "./ui/sanitize.js";
// command-spec is a pure utility module with no imports from this file.
// Dependency direction: launcher -> command-spec (one-way, no circular risk).
import { commandExecutable, replaceCommandExecutable } from "./command-spec.js";

/**
 * Resolve a human-readable project name from a target directory. UX-M2: the registered name however the path is typed
 * (letter case, symlinks); otherwise a valid `recordedName` (UX-M1); otherwise the directory's name as stored on disk.
 */
export function resolveProjectName(targetDir: string, recordedName?: string): string {
  const registered = registeredProjectName(targetDir, listProjects());
  if (registered !== undefined) return registered;
  // UX-M1: an unregistered workspace picked by its record keeps the recorded name when it is a valid project name.
  if (recordedName !== undefined && PROJECT_NAME_RE.test(recordedName)) return recordedName;
  const derived = basename(canonicalDirectory(targetDir));
  if (PROJECT_NAME_RE.test(derived)) return derived;
  const sanitized = sanitizeProjectName(derived);
  warn(
    // WB M1: the directory name is user text; escaped so a control or bidi character cannot drive the terminal.
    `Project name "${escapeControlChars(derived)}" contains unsupported characters; using "${sanitized}" for tab title and status tracking.`,
  );
  return sanitized;
}

/**
 * The commands of a launch by config key, in the order the metacharacter prompt lists them: the pane commands, then
 * on-start and on-stop, then the tree's panes. Flag values ("true"/"false") and empty commands are left out.
 */
function launchCommands(config: Pick<ResolvedConfig, "opts" | "onStart" | "onStop" | "treeLayout">): Array<[string, string]> {
  const { opts, onStart, onStop, treeLayout } = config;
  const commands: Array<[string, string]> = [];
  const maybePush = (key: string, value: string | null | undefined) => {
    if (!value || value === "true" || value === "false") return;
    commands.push([key, value]);
  };
  const byKey: Record<CommandConfigKey, string | null | undefined> = {
    editor: opts.editor,
    sidebar: opts.sidebarCommand,
    "secondary-editor": opts.secondaryEditor,
    shell: opts.shell,
    "on-start": onStart,
    "on-stop": onStop,
  };
  for (const key of COMMAND_CONFIG_KEYS) maybePush(key, byKey[key]);
  if (treeLayout) {
    for (const paneName of collectLeaves(treeLayout.tree)) {
      const inlineCommand = findPaneByName(treeLayout.tree, paneName)?.command;
      maybePush(`pane.${paneName}`, inlineCommand || treeLayout.panes.get(paneName));
    }
  }
  return commands;
}

/**
 * SE-L2, v2.2.2 known issue 4: Rex refuses a launch with a tab in a pane command, or the later switch to that workspace
 * breaks, so a Rex launch refuses it first. Ghostty accepts the tab, and on-start and on-stop do not run in a Rex pane.
 * WB I3: a SummonError, like the `.summon` and session refusals: the message says what to change, so no debug hint.
 */
function refuseRexPaneTabs(config: ResolvedConfig, backend: BackendId): void {
  if (backend !== "rex") return;
  const paneCommands = launchCommands({ ...config, onStart: undefined, onStop: undefined });
  const key = paneCommands.find(([, command]) => command.includes("\t"))?.[0];
  if (key !== undefined) throw new SummonError(`Rex does not accept a tab in a pane command (${key}). Replace the tab with spaces.`);
}

/**
 * Warn the user if they're launching from inside an existing summon workspace.
 * Returns true if the user chose to abort.
 */
async function warnIfNested(
  opts: Partial<LayoutOptions>,
  dryRun: boolean | undefined,
  backend: TerminalBackend,
  beforeQuestion: () => void,
): Promise<boolean> {
  // Only a backend that splits the caller's window can nest (a Rex launch creates its own session, F14), and only in
  // the caller's tab.
  if (!backend.splitsCallerWindow || !process.env[SUMMON_WORKSPACE_ENV] || opts.newWindow || opts.newTab || dryRun || !process.stdin.isTTY) {
    return false;
  }
  beforeQuestion();
  warn("You're inside an existing summon workspace.");
  err("Launching here will nest splits inside this pane, which can get messy.");
  err("Tip: Use --new-tab or --new-window to open in a separate tab or window instead.\n");
  const answer = (await promptUser("Continue anyway? [y/N] ")).toLowerCase();
  return answer !== "y";
}

/**
 * Execute the on-start hook command before workspace creation.
 *
 * Security note: This is the only production use of `execSync` (shell mode).
 * All other command execution uses `execFileSync` to avoid shell injection.
 * `execSync` is required here because on-start values are user-authored shell
 * commands that intentionally rely on shell features (pipes, redirects, etc.).
 *
 * The mitigation chain:
 * 1. `confirmDangerousCommands()` warns interactively when shell metacharacters
 *    are detected, giving the user a chance to abort.
 * 2. In non-TTY mode, commands containing metacharacters are refused outright.
 * 3. CLI-sourced `--on-start` values are explicitly user-provided and thus
 *    inherently trusted (same trust model as any shell command the user types).
 * 4. The feature is documented in `--help` so users understand the behavior.
 */
function executeOnStart(onStart: string, targetDir: string): void {
  // SE-L3: suppress the on-start command echo to prevent sensitive commands from
  // leaking to stdout in non-debug mode. Gate behind SUMMON_DEBUG for diagnostics.
  // Note: on-start/on-stop hooks inherit the full launcher environment by design
  // (intentional, matching shell exec behavior). This is a known difference from
  // pane env (which is scrubbed by ENV_DENYLIST_PREFIXES/ENV_DENYLIST_EXACT in config-resolve.ts).
  if (isDebug()) {
    process.stderr.write(`[debug] Running on-start: ${onStart}\n`);
  }
  // QA-M3: the hook keeps the terminal (an interactive hook needs its TTY), so the D1 watch cannot see what it prints:
  // the launcher tab stays for its output.
  markAttention();
  try {
    execSync(onStart, { cwd: targetDir, encoding: "utf-8", stdio: "inherit" });
  } catch (error) {
    // BE-M3 (#594): non-zero exit is non-fatal — warn and continue the launch.
    // A hard abort (e.g. for SIGINT/SIGKILL) is unlikely from a hook and would be
    // surfaced via the stderr inherited above; treating all failures as warnings
    // allows pre-flight checks to fail gracefully without killing the workspace.
    if (isDebug()) err(`[debug] on-start command failed: ${onStart} — ${getErrorMessage(error)}`);
    else warn("on-start command failed; continuing workspace launch");
  }
}

/**
 * Adapter: the LayoutOptions fields relevant to buildTreePlan, in one place (#604 / #437 / #450, closes AR-L1 #318).
 * The `satisfies` guard provides compile-time exhaustiveness: if a new field is added to TreePlanOptions without
 * updating this adapter, tsc fails here.
 */
export function layoutOptsToTreePlanOpts(opts: Partial<LayoutOptions>): TreePlanOptions {
  return {
    autoResize: opts.autoResize,
    editorSize: opts.editorSize,
    fontSize: opts.fontSize,
    newWindow: opts.newWindow,
    newTab: opts.newTab,
    fullscreen: opts.fullscreen,
    maximize: opts.maximize,
    float: opts.float,
    cleanRestoredPanes: opts.cleanRestoredPanes,
    launchTab: opts.launchTab,
  } satisfies TreePlanOptions;
}
/** The planned layout of either kind and its pane names, as recorded. */
function planWorkspace(
  treeLayout: ResolvedConfig["treeLayout"],
  opts: Partial<LayoutOptions>,
  targetDir: string,
): { layout: PlannedLayout; paneNames: string[] } {
  if (treeLayout) {
    const resolvedTree = resolveTreeCmds(treeLayout.tree, treeLayout.panes, treeLayout.paneCwds, resolve(targetDir));
    const plan = buildTreePlan(resolvedTree, layoutOptsToTreePlanOpts(opts));
    return { layout: { kind: "tree", plan }, paneNames: plan.leaves };
  }
  const plan = planLayout(opts);
  return { layout: { kind: "traditional", plan }, paneNames: traditionalPaneNames(plan) };
}

/** The status record of a launch, in the key order on disk; each backend's record keeps only its own identity (AR-L2). */
function launchRecord(fields: Pick<WorkspaceStatus, "project" | "directory" | "pid" | "startedAt" | "layout" | "panes">, launchId: string, launched: BackendLaunchResult): WorkspaceStatus {
  return launched.backend === "rex"
    ? { ...fields, ...(launched.panes ? { panes: launched.panes } : {}), source: "summon", version: 1, launchId, backend: "rex", ...(launched.rex ? { rex: launched.rex } : {}), ...(launched.pendingPredecessor ? { pendingPredecessor: launched.pendingPredecessor } : {}) }
    : { ...fields, ...(launched.native ? { native: launched.native } : {}), source: "summon", version: 1, launchId, backend: "ghostty" };
}

/**
 * A launch over a live workspace of another backend replaces the record; that workspace stays (plan §6), and its
 * backend says so. The record backend is loaded only when such a record exists.
 */
async function noteOtherBackendStillRunning(project: string, backend: BackendId): Promise<void> {
  const record = readStatusRecord(project);
  if (!record || (record.backend ?? "ghostty") === backend) return;
  const { workspaceBackendFor } = await import("./backends/workspace.js");
  const notice = workspaceBackendFor(record.backend).stillRunningNotice?.(project, record);
  if (notice) note(notice);
}

/**
 * Backend for this launch. A dry run executes nothing, so it keeps working on a machine
 * with neither terminal (CI, another terminal without Ghostty): it falls back to the Ghostty
 * generator with a notice instead of failing. A real launch fails naming both terminals.
 */
function resolveLaunchBackend(dryRun: boolean | undefined): LaunchContext {
  const detection = resolveBackendForLaunch();
  if (detection.ok) return detection;
  if (!dryRun) throw new Error(detection.reason);
  return { ok: true, backend: "ghostty", placement: "outside", notices: [...detection.notices, `${detection.reason} Dry run continues with the Ghostty script.`] };
}

function refuseLaunch(reason: string, dryRun: boolean): never {
  if (dryRun) printDryRunRefusal(reason);
  else fail(reason);
  process.exit(2);
}

/** What a launch did: created a workspace, tried to show a live Rex workspace, or printed a dry run. */
export type LaunchOutcome = "launched" | "restarted" | "switched" | "unshown" | "dry-run";

/**
 * `skippable`: a project whose own state files block it throws `ProjectBlockedError` instead of ending the process.
 * `previewed`: the projects a session's dry run previewed as launches, where its real run switches to a project that is
 * already open (Rex); a repeat is then previewed as that switch.
 */
interface LaunchOptions { projectName?: string; skippable?: boolean; previewed?: Set<string>; place?: LaunchPlace }

/** Launch once. Named sessions use this entry point and skip projects that require trust. */
export async function launch(targetDir: string, cliOverrides?: CLIOverrides, options: LaunchOptions = {}): Promise<LaunchOutcome> {
  const attempt = prepareLaunch(targetDir, cliOverrides, { ...options, skippable: true });
  return attempt();
}

/** Resolve terminal and project once. Each attempt rechecks the lock and reads the current .summon bytes. */
export function prepareLaunch(targetDir: string, cliOverrides?: CLIOverrides, options: LaunchOptions = {}): () => Promise<LaunchOutcome> {
  if (!existsSync(targetDir)) throw new Error(`Directory not found: ${escapeControlChars(targetDir)}`);
  if (isNoDirectory(targetDir)) throw new Error(`Not a directory: ${escapeControlChars(targetDir)}`);
  const launchContext = resolveLaunchBackend(cliOverrides?.dryRun);
  for (const notice of launchContext.notices) err(notice);
  const projectName = resolveProjectName(targetDir, options.projectName);
  const held: HeldPlace = { place: options.place };
  return () => launchWorkspace(targetDir, projectName, launchContext, cliOverrides, options, held);
}

/** Where the launch builds, kept from one attempt to the next: the trust question comes between two of them (`withTrustPrompt`). */
interface HeldPlace { place: LaunchPlace }

/** The place for a caller that asks its own questions before `prepareLaunch` (the first-run setup, the project picker); it goes into the launch as `place`. */
export async function selectedLaunchPlace(): Promise<LaunchPlace> {
  const context = resolveBackendForLaunch();
  return context.ok ? (await createTerminalBackend(context)).launchPlace?.() : undefined;
}

async function launchWorkspace(targetDir: string, projectName: string, launchContext: LaunchContext, cliOverrides: CLIOverrides | undefined, { skippable, previewed }: LaunchOptions, held: HeldPlace): Promise<LaunchOutcome> {
  const dryRun = cliOverrides?.dryRun === true;
  const backend: TerminalBackend = await createTerminalBackend(launchContext, { newWindow: cliOverrides?.["new-window"] === "true" });
  const unsaved = statusObstacle(projectName, { dryRun, launchFiles: backend.id === "rex" });
  const refusal = backend.preflight?.(projectName, { dryRun });
  const obstacle = unsaved ?? refusal?.reason;
  const blocked = (reason: string): never => {
    // A session goes on with its next project only when that one can start.
    if (skippable && !refusal?.everyProject) throw new ProjectBlockedError(escapeControlChars(reason));
    return refuseLaunch(escapeControlChars(reason), dryRun);
  };
  if (obstacle !== undefined && ((refusal && !refusal.unlessRunning) || !backend.findsRunning?.(projectName, targetDir))) blocked(obstacle);

  const beforeQuestion = (): void => {
    if (!dryRun && held.place === undefined) held.place = backend.launchPlace?.();
  };
  const readProjectFile = (): string | undefined => {
    try {
      return readTrustedSummonFile(targetDir, cliOverrides ?? {});
    } catch (error) {
      if (error instanceof UntrustedSummonError && !skippable && isInteractiveTerminal()) beforeQuestion();
      throw error;
    }
  };

  // Trust gate before any .summon value is used: one read, hashed and parsed from the same bytes.
  // SummonError is rethrown so callers (e.g. `session --all`) can choose to skip
  // an untrusted project and continue with the rest, instead of terminating the
  // whole process. The top-level direct-launch entry catches SummonError and
  // converts it to a clean exit 1 with the user-facing message.
  let config = resolveConfig(targetDir, cliOverrides ?? {}, readProjectFile());
  refuseRexPaneTabs(config, launchContext.backend);
  const launchId = newLaunchId();
  // Rex: late adoption and the P2 switch, before the wizard, the pane probe and on-start, so a switch never reruns them.
  // R2 K2: a dry run takes the same decision read-only (adoption forecast, not run; no show; nothing written) and exits
  // as the real run would: a switch, or a running workspace no app can show (R2-S2), is previewed with exit 0, a
  // refusal exits 2, and only a launch goes on to the editor check.
  const before: LaunchDecision = backend.beforeLaunch?.(projectName, targetDir, { dryRun }) ?? { kind: "proceed" };
  if (before.kind === "refused") refuseLaunch(before.reason, dryRun);
  if (obstacle !== undefined) {
    // The workspace ended since it was found running: this would be a launch after all.
    if (before.kind === "proceed") blocked(obstacle);
    note(escapeControlChars(launchFilesUnreachable(projectName) ?? obstacle));
  }
  if (dryRun) {
    const repeat = previewed?.has(projectName) === true;
    if (before.kind !== "proceed" || repeat) {
      printDryRunSwitch(projectName, targetDir, backend, before.kind === "proceed" ? { kind: "switched" } : before);
      return "dry-run";
    }
  } else {
    if (before.kind === "unshown") return "unshown";
    if (before.kind === "switched") {
      backend.afterSuccess?.();
      return "switched";
    }
    await noteOtherBackendStillRunning(projectName, backend.id);
  }

  // If no editor is configured from any source and this isn't a tree layout
  // (which defines its own pane commands), redirect to the setup wizard.
  if (!config.opts.editor && !config.treeLayout) {
    // UX-L5 (#744): a terminal at both ends, like the first-run gate; a scripted or piped run gets the error below.
    // WB I6/D4: a dry run never starts the wizard (it would save settings) and refuses like a non-interactive run,
    // so it never previews a launch the real run would refuse.
    if (isInteractiveTerminal() && !dryRun) {
      beforeQuestion();
      console.log("No editor configured. Let's set up your workspace.\n");
      const { runSetup } = await import("./setup.js");
      await runSetup({ backend: launchContext.backend });
      // Re-resolve config after setup saved new values. `.summon` is read and checked again (SE-M1):
      // the wizard can wait for minutes, and only bytes that pass the trust check are acted on.
      config = resolveConfig(targetDir, cliOverrides ?? {}, readProjectFile());
      refuseRexPaneTabs(config, launchContext.backend);
    } else {
      throw new Error("No editor configured. Run `summon setup` interactively or use: summon set editor <command>");
    }
  }

  const { opts, starshipPreset, onStart, onStop, envVars, treeLayout, paneBackground, paneBackgroundWarnings } = config;
  assertOnePlacement(opts); // before any prompt and on-start
  backend.checkLayout?.(() => planWorkspace(treeLayout, opts, targetDir).paneNames);

  if (await warnIfNested(opts, dryRun, backend, beforeQuestion)) {
    // UX-L3: declining is a user cancel: exit 130, without an error line or the debug hint.
    throw new PromptCancelled("Launch aborted by user (nested workspace).");
  }
  // Ghostty: the tab to build in, read now unless a question came first (decideLaunchTab); Rex: one P8 notice per flag it cannot honor.
  backend.applyLaunchOptions({ opts, overrides: cliOverrides ?? {}, dryRun, ...(held.place === undefined ? {} : { place: held.place }) });

  let effectiveOnStart = onStart;
  let effectiveOnStop = onStop;

  if (!dryRun) {
    const decision = await confirmDangerousCommands(launchCommands({ opts, onStart, onStop, treeLayout }));
    const { skipped } = decision;

    // Apply skip decisions: remove skipped panes from layout (UX-S2 #340)
    if (skipped.size > 0) {
      if (skipped.has("editor")) opts.editor = undefined;
      if (skipped.has("sidebar")) opts.sidebarCommand = undefined;
      if (skipped.has("secondary-editor")) opts.secondaryEditor = undefined;
      if (skipped.has("shell")) opts.shell = undefined;
      if (skipped.has("on-start")) effectiveOnStart = undefined;
      if (skipped.has("on-stop")) effectiveOnStop = undefined;
      if (treeLayout) {
        for (const key of skipped) {
          if (key.startsWith("pane.")) {
            const paneName = key.slice(5);
            treeLayout.panes.set(paneName, "");
            const pane = findPaneByName(treeLayout.tree, paneName);
            if (pane) pane.command = "";
          }
        }
      }
    }
  }

  if (effectiveOnStart && !dryRun) {
    executeOnStart(effectiveOnStart, targetDir);
  }

  // SE-M1 (#595): surface on-stop command at launch time so users know it will run on exit.
  // on-stop is embedded in the AppleScript's EXIT trap and runs silently; a launch-time notice
  // makes the hook visible without requiring users to inspect the generated script.
  if (effectiveOnStop && !dryRun && !backend.announcesOnStop) {
    // UX-H1: repeated on every launch with a hook (from the user's own config or a `.summon` trusted by content hash; one
    // with shell metacharacters still gets the interactive warning), so it is routine for the D1 launcher-tab watch.
    note(ON_STOP_NOTICE, { routine: true });
  }

  // Cache resolved command paths so the same binary is only looked up once
  const resolvedCache = new Map<string, string>();
  const ensureAndResolve = async (cmdString: string, configKey: string): Promise<string> => {
    const binary = commandExecutable(cmdString);
    if (!binary) {
      return cmdString;
    }

    const cached = resolvedCache.get(binary);
    if (cached) {
      return replaceCommandExecutable(cmdString, cached);
    }

    const resolvedBinary = await ensureCommand(binary, commandFixHint(configKey, treeLayout?.layoutName));
    resolvedCache.set(binary, resolvedBinary);
    return replaceCommandExecutable(cmdString, resolvedBinary);
  };

  const resolveStarship = (): string | null => {
    if (!starshipPreset) return null;
    if (isStarshipInstalled()) {
      try {
        return ensurePresetConfig(starshipPreset);
      } catch (error) {
        warn(`Failed to set up Starship preset "${starshipPreset}": ${getErrorMessage(error)}`);
      }
    } else {
      warn(`starship-preset is set to "${starshipPreset}" but Starship is not installed. Skipping.`);
      err("Install Starship: https://starship.rs");
    }
    return null;
  };

  const layoutLabel = treeLayout ? "custom" : (cliOverrides?.layout ?? "default");
  const inputs: DryRunInputs = {
    ctx: {
      targetDir,
      envVars: Object.keys(envVars).length > 0 ? envVars : undefined,
      projectName,
      onStop: effectiveOnStop,
      launchId,
      layoutLabel,
      ensureAndResolve,
      resolveStarship,
      ...(paneBackground ? { paneBackground } : {}),
      ...(paneBackgroundWarnings ? { paneBackgroundWarnings } : {}),
    },
    backend,
    starshipPreset,
  };
  // The backend launch and the status publication. A dry run prints instead and publishes nothing.
  let outcome: LaunchOutcome = "launched";
  const createAndPublish = async (verifyOwnership?: () => void): Promise<void> => {
    const { layout, paneNames } = planWorkspace(treeLayout, opts, targetDir);
    if (dryRun) {
      printDryRun(layout, inputs);
      return;
    }
    const launched = await backend.launch(layout, inputs.ctx);
    if (launched.backend === "rex" && launched.restarted) outcome = "restarted";

    // Write workspace status for monitoring features
    const fields = {
      project: projectName,
      directory: resolve(targetDir),
      pid: process.pid,
      startedAt: new Date().toISOString(),
      layout: layoutLabel,
      panes: paneNames,
    };
    const status = launchRecord(fields, launchId, launched);

    // A user-initiated launch always publishes (expectation "replace", plan P12); a failed write
    // discards only the record observed under the publication's own lock.
    const published = verifyOwnership ? publishStatus(status, verifyOwnership) : publishStatus(status);
    const why = published === "published" ? "" : ` (${escapeControlChars(publishFailureReason())})`;
    if (published === "discarded") {
      warn(`workspace launched, but status could not be saved${why}; exact targeting is unavailable. Run summon doctor.`);
    } else if (published === "unsaved") {
      warn(`workspace launched, but status could not be saved or invalidated${why}. Previous metadata may remain and target an older workspace; select the workspace manually in ${launched.backend === "rex" ? "Rex" : "Ghostty"} and run summon doctor before using exact commands.`);
    }
  };

  if (dryRun) {
    await createAndPublish();
    previewed?.add(projectName);
    return "dry-run";
  }
  // BE-L1: a backend may serialize creation and publication per project (Rex), after every prompt and on-start; under
  // its lock it can find that a concurrent launch won and switch to that workspace instead.
  const decision: LaunchDecision = backend.exclusiveLaunch
    ? await backend.exclusiveLaunch(projectName, targetDir, createAndPublish, launchId)
    : (await createAndPublish(), { kind: "proceed" });
  if (decision.kind === "refused") refuseLaunch(decision.reason, false);
  if (decision.kind === "unshown") return "unshown";
  backend.afterSuccess?.();
  return decision.kind === "switched" ? "switched" : outcome;
}
