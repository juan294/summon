import { ON_STOP_NOTICE, forgetLauncher, listLaunchManifests, readLaunchManifest, resolveLoginShell } from "../../launch-identity.js";
import { isExecutableFile } from "../../utils.js";
import { dirname, resolve } from "node:path";
import { traditionalPaneNames } from "../../layout.js";
import type { PlannedLayout } from "../../tree.js";
import { isStaticLaunchSpinner, staticProgressLine, transientLine } from "../../ui/progress.js";
import type { TransientLine } from "../../ui/progress.js";
import type { BackendLaunchContext, BackendLaunchResult, LaunchDecision, LaunchRefusal, TerminalBackend } from "../port.js";
import { REX_UNHONORED_FLAGS } from "../../backend.js";
import type { LaunchContext } from "../../backend.js";
import type { CLIOverrides } from "../../config-resolve.js";
import type { LaunchManifest } from "../../launch-identity.js";
import { LAUNCH_LOCK_STALE_MS, launchLockFile, readStatusRecord } from "../../status-record.js";
import { concernsLock, inspectLock, lockDenied, lockObstacle, lockPermissionFix, recoverStaleLock, withFileLockAsync } from "../../file-lock.js";
import { sleepStamp, totalSleepMs } from "../../system-sleep.js";
import { note, out, warn } from "../../ui/output.js";
import { escapeControlChars } from "../../ui/sanitize.js";
import { SummonError } from "../../errors.js";
import { sym } from "../../ui/symbols.js";
import { createRexCli, probeWhoami } from "./cli.js";
import type { RexCli } from "./cli.js";
import type { PollOptions } from "./app.js";
import { discoverRexApp, openRexApp } from "./app.js";
import { buildSessionCreateRequest } from "./layout.js";
import { adoptDeps, adoptOrphansForLaunch, awaitDiedLauncher, awaitInterruptedLaunch, awaitOrphanedCreate, createWorkspace, findsRunning, forgetEndedLaunch, keptSession, launchLockHold, maybeSwitchToExisting, previewAdoptionForLaunch, realRunReports, showRecordedWorkspace, showWorkspace, unusableLaunches, unverifiedLaunchRefusal } from "./launch.js";
import { endPreviousLaunch, needsPredecessor, predecessorFiles, relaunchPreview, relaunchRestored, restartObstacle, rootRestarts, unconfirmedRestarts } from "./relaunch.js";
import type { RelaunchTarget } from "./relaunch.js";
import type { CreateContext, LaunchOutcome, SwitchDecision, SwitchDeps, UnverifiedLaunch } from "./launch.js";
import { sessionListings } from "./status.js";
import type { SessionListings } from "./status.js";
import { closeLauncherTabAfterRexLaunch, startLauncherTabWatch } from "./launcher-tab.js";
import type { RexIdentity } from "./types.js";

const removedRestartNotice = (id: string) => `removed the files of an earlier restart ${id} that never ran`;

/** Detection row the Rex backend is built from (plan P5: server and binary come from detection). */
type RexLaunchContext = Extract<LaunchContext, { backend: "rex" }>;

export interface RexBackendDeps {
  cliFor?: (binary: string, server: string) => RexCli;
  probeWhoami?: typeof probeWhoami;
  createWorkspace?: typeof createWorkspace;
  keptSession?: typeof keptSession;
  app?: CreateContext["app"];
  receiptWait?: PollOptions;
  /** Session or block selector of the calling Rex terminal (P7). */
  callerSession?: string | undefined;
  /**
   * `--new-window` given on the command line. A config `new-window=true` (the plan's `newWindow`) is a Ghostty
   * preference with no meaning under Rex (`GHOSTTY_ONLY_CONFIG_KEYS`), where the P2 switch already follows the flag only (UX-H1).
   */
  newWindow?: boolean;
  /** The launch's shared session listings (PE-L1), for the kept-session check; `createWorkspace` lists for itself (P13). */
  listings?: SessionListings | undefined;
  /** BE-L1: runs `action` holding the project's launch lock (default: `rexLaunchLock`). */
  launchLock?: <T>(project: string, action: () => Promise<T>) => Promise<T>;
}

/**
 * BE-L1: a waiter gives up after this long without progress of the launch it waits for (each renewal of that launch's
 * token starts the wait again, so a slow launch that still works is waited for). It exceeds the launch lock's stale bound
 * (LAUNCH_LOCK_STALE_MS, measured from the last progress), so the lock of a launcher that hangs or is suspended (Ctrl-Z)
 * is taken over before a waiter gives up.
 */
const LAUNCH_LOCK_TIMEOUT_MS = LAUNCH_LOCK_STALE_MS + 30_000;

function permissionRefusal(path: string, code: string | undefined): LaunchRefusal | undefined {
  const fix = lockPermissionFix(code);
  if (fix === undefined) return undefined;
  return { kind: "refused", reason: `launch lock unreadable: ${escapeControlChars(path)} (${code}). ${fix}` };
}

/** Why the launch lock can never be taken: no permission, or something no wait can end (a file or a link in its place, foreign content). */
function lockRefusal(hold: ReturnType<typeof launchLockHold>): LaunchRefusal | undefined {
  if (hold.kind !== "unreadable") return undefined;
  const denied = permissionRefusal(hold.path, hold.code);
  if (denied) return denied;
  const reason = lockObstacle(hold.path, { staleMs: LAUNCH_LOCK_STALE_MS });
  return reason === undefined ? undefined : { kind: "refused", reason: escapeControlChars(reason) };
}

/**
 * The launch lock as a real run takes it over, by its plain age (`withFileLockAsync`): the readers' rule for a lock that
 * expired while the Mac slept does not apply, so the kernel is never asked here.
 */
const plainLockHold = (project: string) => launchLockHold(project, () => undefined, () => undefined);

/**
 * N1, N2: the launch lock as a decision to launch finds it, before the prompts and on-start. An unreadable lock refuses
 * both a real run and a dry run (the late check in `rexLaunchLock` stays: a prompt can wait minutes). A lock another
 * launch holds is the real run's to wait on; a dry run cannot settle that race, so it says what the real run does.
 */
function lockDecision(project: string, decision: LaunchDecision, dryRun: boolean): LaunchDecision {
  if (decision.kind !== "proceed") return decision;
  const hold = plainLockHold(project);
  if (hold.kind === "unreadable") return lockRefusal(hold) ?? decision;
  if (hold.kind === "held" && dryRun) note(`a real run waits for the launch of ${project} in progress, then checks whether it can safely launch`);
  return decision;
}

/**
 * The per-project launch lock (BE-L1): held from the decision under the lock through `session.create` to the record's
 * publication, never across a prompt or on-start. A second launcher of the same project waits here, with a transient
 * progress line on stdout (never stderr, so the D1 watch does not count it).
 */
async function rexLaunchLock(project: string, action: (refresh: () => void) => Promise<LaunchDecision>): Promise<LaunchDecision> {
  const file = launchLockFile(project);
  const lock = `${file}.lock`;
  const line = transientLine();
  let acquired = false;
  try {
    return await withFileLockAsync(file, async (refresh) => {
      acquired = true;
      line.clear();
      return action(refresh);
    }, {
      timeoutMs: LAUNCH_LOCK_TIMEOUT_MS,
      staleMs: LAUNCH_LOCK_STALE_MS,
      // The Mac's total sleep, so a reader counts the lock's age in awake time across several sleeps (`launchLockHold`).
      stamp: () => sleepStamp(totalSleepMs()),
      releaseOnSignals: true,
      timeoutMessage: `Timed out waiting for another summon launch of ${project} to finish. Retry when it is done; summon doctor names a lock that stays.`,
      onWait: () => showWait(line, `Summoning ${project}… waiting for another launch of ${project}`),
    });
  } catch (error) {
    if (acquired) throw error;
    const cause = error as NodeJS.ErrnoException;
    const readingDirectory = cause.syscall === "scandir" && cause.path === lock;
    const readingOwner = cause.syscall === "lstat" && cause.path !== undefined && dirname(cause.path) === lock;
    if (readingDirectory || readingOwner) {
      const refusal = permissionRefusal(lock, cause.code);
      if (refusal) return refusal;
    }
    const denied = concernsLock(lock, error) ? lockDenied(lock, error) : undefined;
    if (denied !== undefined) return { kind: "refused", reason: escapeControlChars(denied) };
    throw error;
  } finally {
    line.clear();
  }
}

/** A terminal without animation (NO_COLOR) got nothing, so a wait looked like a hang (charter locks-reads O11 of v2.3.7): it gets one plain line. */
function showWait(line: TransientLine, label: string): void {
  const still = process.stdout.isTTY && isStaticLaunchSpinner() ? staticProgressLine(label) : "";
  if (still) out(still);
  else line.show(label);
}

/**
 * A launcher that was killed leaves its launch lock. A launch that adopts or switches to the workspace never takes the
 * lock, so `summon doctor` reported it as stale until some later launch did (charter locks-reads O1 of v2.3.7). Only a
 * lock whose owner is proven gone; a lock that cannot be read is named by the launch itself (`lockDecision`).
 */
function removeDeadLaunchLock(project: string): void {
  try {
    const lock = `${launchLockFile(project)}.lock`;
    if (inspectLock(lock, LAUNCH_LOCK_STALE_MS).kind === "dead") recoverStaleLock(lock, LAUNCH_LOCK_STALE_MS);
  } catch { /* the launch reports a lock it cannot use */ }
}

/**
 * Plan P8: flags Rex cannot honor are deliberate limitations, one stderr line each. Only flags given on the
 * command line are named (UX-H1): the same keys in config are Ghostty preferences, silent under Rex like `clean=true`.
 */
function rexLimitationNotices(overrides: CLIOverrides): string[] {
  return REX_UNHONORED_FLAGS
    .filter((flag) => (flag === "font-size" ? overrides[flag] !== undefined : overrides[flag] === "true"))
    .map((flag) => `Rex cannot honor ${flag}; ignored`);
}

export function unreachableMessage(server: string, reason: string): string {
  return `Rex server at ${server} is not reachable (${reason}). Open the Rex app and retry, or run summon doctor.`;
}

export function unknownOutcomeMessage(project: string, server: string, launchId: string, candidates: string[] | "unlisted", reason: string): string {
  const seen = candidates === "unlisted" ? "unknown (the session list could not be read)" : candidates.length === 0 ? "none" : candidates.join(", ");
  return `Rex did not confirm the workspace (${reason}). Request ${launchId} on ${escapeControlChars(server)}. Sessions that appeared meanwhile: ${seen}. Check the Rex picker for [${project}]. Wait for startup, run summon status --once and retry after confirmation.`;
}

/**
 * Rex adapter (plan D4, P13, P15): one `session.create` per launch, identity from the server's
 * answer or from the panes' own files, app selection through P7. Throws on `failed` and
 * `unknown` outcomes (nothing recorded); returns the identity otherwise.
 */
export function createRexBackend(context: RexLaunchContext, deps: RexBackendDeps = {}): TerminalBackend {
  // Dependencies are read when a step runs, not here: building the backend for a dry run or a session loads nothing it does not use.
  const cliFor = (binary: string, server: string): RexCli => (deps.cliFor ?? createRexCli)(binary, server);
  let refreshLaunchLock: (() => void) | undefined;
  const serverCli = (server: string): RexCli => {
    const cli = cliFor(context.rexBinary, server);
    const refresh = refreshLaunchLock;
    if (!refresh) return cli;
    return {
      ...cli,
      call(...args) {
        refresh();
        const result = cli.call(...args);
        refresh();
        return result;
      },
    };
  };
  const underLaunchLock = deps.launchLock ?? ((project: string, action: () => Promise<LaunchDecision>) =>
    rexLaunchLock(project, async (refresh) => {
      refreshLaunchLock = refresh;
      try {
        return await action();
      } finally {
        refreshLaunchLock = undefined;
      }
    }));
  const newWindow = deps.newWindow === true;
  /** The record generation `beforeLaunch` decided on (BE-L1); `undefined` until it ran. */
  let decidedOn: string | null | undefined;
  /** D6: set by a `relaunch` decision (the restored record and its panes' programs); the launch step then restarts it. */
  let relaunch: RelaunchTarget | undefined;
  /** The launches that `beforeLaunch` decided on; `undefined` until it ran. */
  let decidedLaunches: ReadonlySet<string> | undefined;
  /** The launches that `beforeLaunch` found, decided or not. */
  let presentLaunches: ReadonlySet<string> = new Set();

  /**
   * A launch that waited for the lock of another launcher gets it also when that launcher was killed, whose session may
   * exist or still be created. Under the lock, such a launch is waited for and adopted as `beforeLaunch` does, so the
   * decision that follows switches to it instead of creating a second session.
   */
  async function recheckEarlierLaunches(project: string, targetDir: string): Promise<LaunchDecision | undefined> {
    if (newWindow) return;
    const recorded = readStatusRecord(project)?.launchId;
    const earlier = listLaunchManifests(project).filter(m => m.backend === "rex" && m.launchId !== recorded);
    if (!earlier.length && !unusableLaunches(project).length) return;
    // A receipt may arrive while the user is in a prompt without changing any manifest ID.
    const wait = earlier.some(m => !decidedLaunches?.has(m.launchId));
    const waitLine = transientLine();
    const onWait = (): void => showWait(waitLine, `Summoning ${project}… waiting for its interrupted launch`);
    let unfinished: string | undefined;
    try {
      if (wait) unfinished = await awaitDiedLauncher(project, serverCli, onWait);
    } finally {
      waitLine.clear();
    }
    if (unfinished !== undefined) return { kind: "refused", reason: unfinished };
    const listings = sessionListings();
    const adopted = adoptOrphansForLaunch(project, { ...adoptDeps(context.rexBinary, listings), ownsLock: true }, targetDir);
    if (adopted.refusal) return { kind: "refused", reason: adopted.refusal };
    // `beforeLaunch` named the launches that it left in place: only what changed about them is said here.
    for (const notice of adopted.notices) {
      if (notice.done || ![...presentLaunches].some((id) => notice.text.includes(id))) note(notice.text, { routine: notice.routine === true });
    }
    return decideExisting(project, { targetDir, listings }, () => adopted.pendingCreate ?? unusableLaunches(project)[0]);
  }

  /** The port's view of a decision: a relaunch is a launch (`proceed`) whose target this backend keeps. */
  const settle = (decision: SwitchDecision): LaunchDecision => {
    relaunch = decision.kind === "relaunch" ? decision.target : undefined;
    return decision.kind === "relaunch" ? { kind: "proceed" } : decision;
  };

  // Rex starts /usr/bin/env. It can accept the create even if env cannot execute the local shell.
  // Pin the original path so removing it during on-start cannot silently select a different shell.
  let loginShell: string | undefined;
  function checkFreshShell(): void {
    if (relaunch || !context.server.startsWith("unix://")) return;
    loginShell ??= resolveLoginShell();
    if (loginShell.includes("=")) {
      throw new SummonError(`/usr/bin/env treats the login shell path ${escapeControlChars(loginShell)} as an assignment. Set SHELL to a path without '=', for example /bin/zsh, and retry.`);
    }
    if (!isExecutableFile(loginShell)) {
      throw new SummonError(`Cannot execute login shell ${escapeControlChars(loginShell)}. Set SHELL to an executable login shell, for example /bin/zsh, and retry.`);
    }
  }

  /** The `session.create` input for a planned layout (a real launch and the dry run build it the same way). */
  function requestInput(layout: PlannedLayout, ctx: BackendLaunchContext, starshipConfigPath: string | null) {
    return {
      layout,
      targetDir: ctx.targetDir,
      project: ctx.projectName,
      launchId: ctx.launchId,
      envVars: ctx.envVars,
      starshipConfigPath,
      onStop: ctx.onStop,
      layoutLabel: ctx.layoutLabel,
      background: ctx.paneBackground,
      ...(!relaunch && loginShell ? { loginShell } : {}),
    };
  }

  /** O2 of the v2.3.11 charter on d46d0a8: the wait for restored shells that still start says so, once where nothing animates. */
  let shellWaitSaid = false;
  function sayShellWait(project: string, line: TransientLine, dryRun = false): void {
    if (shellWaitSaid) return;
    shellWaitSaid = true;
    if (dryRun) note(`waiting for the restored shells of ${project} to start`);
    else showWait(line, `Summoning ${project}… waiting for its restored shells to start`);
  }

  /** `unverified`: the earlier launch that keeps this one from creating a session; left out while another launcher holds the lock. */
  function decideExisting(project: string, options: Omit<SwitchDeps, "cliFor" | "callerSession" | "onShellWait">, unverified?: () => UnverifiedLaunch | undefined): LaunchDecision {
    const line = transientLine();
    try {
      const decision = maybeSwitchToExisting(project, newWindow, { ...options, cliFor: serverCli, callerSession: deps.callerSession, onShellWait: () => sayShellWait(project, line, options.dryRun === true) });
      const earlier = decision.kind === "proceed" && !newWindow ? unverified?.() : undefined;
      if (earlier) return { kind: "refused", reason: unverifiedLaunchRefusal(project, earlier, context.server, serverCli) };
      return settle(decision);
    } finally {
      line.clear();
      shellWaitSaid &&= isStaticLaunchSpinner() || options.dryRun === true;
    }
  }

  /**
   * D6 (R3, R7): restart the pane commands in the restored session the decision under the launch lock found, then show
   * it as a switch does. The launcher publishes the record with the new launch id; `exclusiveLaunch` then ends the
   * previous launch's files.
   */
  let restartFailure: string | undefined;
  async function relaunchRex(target: RelaunchTarget, layout: PlannedLayout, ctx: BackendLaunchContext, panes: string[]): Promise<BackendLaunchResult> {
    const project = ctx.projectName;
    const cli = serverCli(target.record.rex.server);
    for (const message of ctx.paneBackgroundWarnings ?? []) warn(message);
    const progress = transientLine();
    progress.show(`Summoning ${project}… restarting its restored Rex session`);
    const result = await relaunchRestored(cli, target, requestInput(layout, ctx, ctx.resolveStarship()), panes, deps.receiptWait, () => sayShellWait(project, progress)).finally(() => progress.clear());
    for (const id of result.removed) note(removedRestartNotice(id), { routine: true });
    for (const line of result.routine) note(line, { routine: true });
    for (const line of result.notices) note(line);
    restartFailure = result.failure;
    const shown = result.failure ? undefined : showWorkspace(cli, { ...target.record, rex: result.identity }, [], deps.callerSession);
    if (shown && !shown.shown) note(`Restarted in Rex but could not show it (${shown.reason}); pick [${project}] in Rex or run summon open ${project}`);
    // A workspace without one of its panes is not wholly restarted: the last line says so too (charter rex-restored-relaunch of v2.3.2).
    if (!result.failure) out(result.notRestarted.length === 0
      ? result.restarted.length === 0
        ? `${sym.ok} Workspace [${project}] is tracked again in its restored Rex session; no pane needed a restart.`
        : `${sym.ok} Workspace [${project}] restarted in its restored Rex session.`
      : `${sym.warn} Workspace [${project}] restarted in its restored Rex session, without ${result.notRestarted.join(", ")}.`);
    const previous = target.record;
    const manifest = previous.launchId ? readLaunchManifest(project, previous.launchId) : null;
    const pendingPredecessor = needsPredecessor(previous, manifest) ? predecessorFiles(project, previous, manifest) : undefined;
    return { backend: "rex", rex: result.identity, panes: result.panes, restarted: true, ...(pendingPredecessor ? { pendingPredecessor } : {}) };
  }

  async function launchRex(layout: PlannedLayout, ctx: BackendLaunchContext): Promise<BackendLaunchResult> {
    checkFreshShell();
    const panes = layout.kind === "tree" ? [...layout.plan.leaves] : traditionalPaneNames(layout.plan);
    // Said after the last decision (F7 of the v2.3.12 charter). A kept root program has no trap: `relaunchRestored` says that the hook will not run.
    if (ctx.onStop && (!relaunch || rootRestarts(relaunch))) note(ON_STOP_NOTICE, { routine: true });
    if (relaunch) return relaunchRex(relaunch, layout, ctx, panes);
    const cli = serverCli(context.server);
    const create = deps.createWorkspace ?? createWorkspace;
    const app = deps.app ?? { discover: discoverRexApp, open: openRexApp };
    const who = (deps.probeWhoami ?? probeWhoami)(context.rexBinary, context.server);
    if (!who.answers) throw new Error(unreachableMessage(context.server, who.reason));
    const build = buildSessionCreateRequest(requestInput(layout, ctx, ctx.resolveStarship()));
    // Read before the new record replaces the earlier one (F12).
    const kept = newWindow ? (deps.keptSession ?? keptSession)(ctx.projectName, serverCli, deps.listings) : undefined;
    const manifest: LaunchManifest = {
      version: 1,
      launchId: ctx.launchId,
      project: ctx.projectName,
      directory: resolve(ctx.targetDir),
      layout: ctx.layoutLabel,
      panes,
      paneOrder: build.paneOrder,
      blockLabels: build.labels,
      backend: "rex",
      server: context.server,
      startedAt: new Date().toISOString(),
      launcherPid: process.pid,
      ...(kept && kept.keeps.length > 0 ? { keeps: kept.keeps } : {}),
      ...(build.minimize.length > 0 ? { minimize: build.minimize } : {}),
    };
    for (const message of ctx.paneBackgroundWarnings ?? []) warn(message);
    // A background=true the layout cannot honor is said before anything is created (the launch goes on).
    for (const name of build.ignoredBackground) {
      note(`pane ${name} cannot be minimized (the first pane and a pane without a command stay in the layout); pane.${name}.background ignored`);
    }
    // UX-M1: creation, the pane-file wait and opening the app can take many seconds. The line is on stdout,
    // so it never counts as something to read for the launcher tab (D1), and it is cleared before any output.
    const progress = transientLine();
    progress.show(`Summoning ${ctx.projectName}…`);
    let outcome: LaunchOutcome;
    try {
      outcome = await create(manifest, build.request, {
        cli,
        hostId: who.hostId,
        instanceId: who.instanceId ?? undefined,
        ...(deps.callerSession ? { callerSession: deps.callerSession } : {}),
        newWindow,
        app,
        ...(refreshLaunchLock ? { confirmLock: refreshLaunchLock } : {}),
        progress: progress.show,
      });
    } finally {
      progress.clear();
    }
    for (const line of outcome.notices) note(line);
    if (outcome.kind === "failed") throw new Error(outcome.failure.hint ? `${outcome.reason}. ${outcome.failure.hint}` : outcome.reason);
    if (outcome.kind === "unknown") throw new Error(unknownOutcomeMessage(ctx.projectName, context.server, ctx.launchId, outcome.candidates, outcome.reason));
    if (kept) note(kept.notice);
    const minimized = outcome.ids.minimized ?? [];
    out(minimized.length > 0
      ? `${sym.ok} Workspace [${ctx.projectName}] created in Rex (minimized: ${minimized.join(", ")}; summon focus ${ctx.projectName} ${minimized[0]} shows one).`
      : `${sym.ok} Workspace [${ctx.projectName}] created in Rex.`);
    // `ids.blocks` names only the panes Summon shows (createWorkspace applies the display-pane policy).
    const identity: RexIdentity = {
      server: context.server,
      hostId: outcome.ids.hostId,
      ...(outcome.ids.originInstanceId !== undefined ? { originInstanceId: outcome.ids.originInstanceId } : {}),
      sessionId: outcome.ids.sessionId,
      windowId: outcome.ids.windowId,
      rootBlockId: outcome.ids.rootBlockId,
      blocks: outcome.ids.blocks,
    };
    return { backend: "rex", rex: identity };
  }

  return {
    id: "rex",
    // A Rex launch creates its own session and never splits the caller's pane (F14); every project of a session is its own session (P11).
    splitsCallerWindow: false,
    opensSessionTabs: false,

    findsRunning(project, targetDir) {
      return !newWindow && findsRunning(project, targetDir, serverCli);
    },

    preflight(project, { dryRun }) {
      const refusal = lockRefusal(launchLockHold(project));
      if (refusal) return refusal;
      // A stale lock goes now, so one that cannot be removed refuses before on-start; a dry run only looks.
      const reason = lockObstacle(`${launchLockFile(project, { readOnly: true })}.lock`, { staleMs: LAUNCH_LOCK_STALE_MS, recover: !dryRun });
      return reason === undefined ? undefined : { kind: "refused", reason: escapeControlChars(reason), unlessRunning: true };
    },

    /**
     * P13 late adoption, then the P2 reuse decision: both before the wizard, the pane probe and on-start, so a switch
     * never reruns them. D1: anything printed from here that the user must read keeps the launcher tab open.
     * A session the record's --new-window launch announced is not repeated on every launch (F12); status still names it.
     * PE-L1: one `rex ls` per server serves both steps. The kept-session check in the launch runs after the wizard and
     * on-start, so it lists afresh rather than reuse a listing that may be minutes old.
     * R2 K2: a dry run takes the same P2 decision read-only (reads only: `rex ls`, `session.view`, pane files, the app
     * client listing), with no launcher-tab watch; a switch comes back with its preview. R2-S2: late adoption is
     * forecast, not run (it writes): its notices are printed here as a real run's report, as the real path prints the
     * adoption's own, and the decision is taken on the record it would publish.
     */
    beforeLaunch(project: string, targetDir: string, options = {}): LaunchDecision {
      if (options.dryRun) {
        let waitedFor: string[] = [];
        const waits = (launchIds: string[]): void => {
          waitedFor = launchIds;
          note(`a real run first waits for the interrupted launch of ${project}, then checks whether it can safely launch`);
        };
        if (!newWindow) awaitOrphanedCreate(project, serverCli, waits, null);
        if (waitedFor.length === 0) awaitInterruptedLaunch(project, { cliFor: serverCli }, waits, null);
        // As in the real run, a launch that another launcher's lock may still cover is not judged here.
        const free = plainLockHold(project).kind === "free";
        const listings = sessionListings();
        const adoption = previewAdoptionForLaunch(project, adoptDeps(context.rexBinary, listings), targetDir);
        if (adoption.refusal) return { kind: "refused", reason: adoption.refusal };
        // What the read finds about a launch that the real run waits for is not what that run will find.
        for (const text of adoption.notices) if (!waitedFor.some((id) => text.includes(id))) realRunReports(text);
        // Nor is one that the real run first waits for: its create can still be running, and the refusal's command would remove the only trace of it.
        const unverified = free && waitedFor.length === 0 ? () => adoption.pendingCreate ?? unusableLaunches(project)[0] : undefined;
        return lockDecision(project, decideExisting(project, { targetDir, listings, dryRun: true, record: adoption.record }, unverified), true);
      }
      startLauncherTabWatch(context);
      const waitLine = transientLine();
      let waiting = false;
      const onWait = (): void => {
        if (!waiting) showWait(waitLine, `Summoning ${project}… waiting for its interrupted launch`);
        waiting = true;
      };
      // A fresh session is asked for: waiting for another one would change nothing.
      const unfinished = newWindow ? undefined : awaitOrphanedCreate(project, serverCli, onWait);
      if (unfinished === undefined) {
        removeDeadLaunchLock(project);
        awaitInterruptedLaunch(project, { cliFor: serverCli }, onWait);
      }
      waitLine.clear();
      if (unfinished !== undefined) return { kind: "refused", reason: unfinished };
      // Launches that exist while no launcher holds the lock are decided here; any other is decided under the lock (D3 of the v2.3.11 review).
      const present = listLaunchManifests(project).map(({ launchId }) => launchId);
      presentLaunches = new Set(present);
      const free = launchLockHold(project).kind === "free";
      decidedLaunches = free ? presentLaunches : new Set();
      const listings = sessionListings();
      // An adoption that minimizes background panes can take a while when Rex is slow: the transient line says so, and is gone before any notice.
      const progress = transientLine();
      let adopted: ReturnType<typeof adoptOrphansForLaunch>;
      try {
        adopted = adoptOrphansForLaunch(project, { ...adoptDeps(context.rexBinary, listings), progress: progress.show }, targetDir);
      } finally {
        progress.clear();
      }
      if (adopted.refusal) return { kind: "refused", reason: adopted.refusal };
      for (const notice of adopted.notices) note(notice.text, { routine: notice.routine === true });
      decidedOn = readStatusRecord(project)?.launchId ?? null;
      return lockDecision(project, decideExisting(project, { targetDir, listings }, free ? () => adopted.pendingCreate ?? unusableLaunches(project)[0] : undefined), false);
    },

    /**
     * BE-L1: the P2 decision above ran before the prompts and on-start, without a lock. Under the project's launch lock
     * it is made again only when the record changed since (another launch published meanwhile, or nothing was decided),
     * so a second concurrent launch switches to the first one's workspace instead of creating a second session.
     */
    async exclusiveLaunch(project: string, targetDir: string, create: (verifyOwnership?: () => void) => Promise<void>, launchId?: string): Promise<LaunchDecision> {
      return underLaunchLock(project, async (): Promise<LaunchDecision> => {
        const checked = await recheckEarlierLaunches(project, targetDir);
        if (checked && checked.kind !== "proceed") return checked;
        // D6: a relaunch is always decided again here: the panes' programs may have changed during the prompts.
        if (!checked && (decidedOn === undefined || relaunch || (readStatusRecord(project)?.launchId ?? null) !== decidedOn)) {
          const decision = decideExisting(project, { targetDir });
          if (decision.kind !== "proceed") return decision;
        }
        const restarted = relaunch;
        const replaced = restarted ? null : readStatusRecord(project);
        try {
          await create(refreshLaunchLock);
        } catch (error) {
          if (launchId) forgetLauncher(project, launchId);
          throw error;
        }
        if (replaced && launchId) forgetEndedLaunch(project, launchId, replaced, serverCli);
        if (restarted && launchId) {
          const cleanup = endPreviousLaunch(project, launchId, restarted.record);
          for (const id of cleanup.removed) note(removedRestartNotice(id), { routine: true });
          if (cleanup.failure) note(cleanup.failure);
        }
        if (restartFailure) throw new SummonError(restartFailure);
        return { kind: "proceed" };
      });
    },

    checkLayout(paneNames) {
      checkFreshShell();
      // D6 (R-4): refuse a layout the restored session cannot restart before the prompts and on-start, not inside create.
      const obstacle = relaunch && restartObstacle(relaunch, paneNames());
      if (obstacle) throw new SummonError(obstacle);
    },
    announcesOnStop: true,
    applyLaunchOptions({ overrides, dryRun }) {
      if (dryRun) return;
      for (const line of rexLimitationNotices(overrides)) note(line);
    },

    launch: launchRex,

    /**
     * Plan P2, Phase 2: the `session.create` request a real run would send, with the pane order its `block_ids` arrive
     * in on the header. Reached only when the read-only switch decision of `beforeLaunch` is a launch (R2 K2).
     * Rex does not resolve commands before launch (plan D5), so there are no command notes.
     */
    dryRun(layout, ctx, starshipConfigPath, headerLines) {
      // D6 (R6): a relaunch previews the restart and the setup scripts it would write; it types and writes nothing.
      if (relaunch) {
        const preview = relaunchPreview(relaunch, requestInput(layout, ctx, starshipConfigPath));
        headerLines.push(...preview.headerLines);
        const cleanup = unconfirmedRestarts(ctx.projectName, ctx.launchId, relaunch.record)
          .map(({ launchId }) => `a real run reports: ${removedRestartNotice(launchId)}`);
        return { body: preview.body, notes: [...preview.notes, ...cleanup] };
      }
      const { request, paneOrder, minimize, autodetected } = buildSessionCreateRequest(requestInput(layout, ctx, starshipConfigPath));
      headerLines.push(`-- Server: ${context.server}`);
      headerLines.push(`-- Pane order (block_ids): ${paneOrder.join(", ")}`);
      if (minimize.length > 0) headerLines.push(`-- Minimized after create (float_block, set_layer_state): ${minimize.join(", ")}`);
      if (autodetected.length > 0) headerLines.push("-- Keep one in the layout with pane.<name>.background=false");
      return { body: JSON.stringify(request, null, 2), notes: [] };
    },

    watchOutput() {
      startLauncherTabWatch(context);
    },
    afterSuccess() {
      closeLauncherTabAfterRexLaunch(context);
    },
    showAgain(project: string) {
      const shown = showRecordedWorkspace(project, context.rexBinary, deps.callerSession);
      if (!shown.shown) note(`could not show [${project}] in Rex: ${shown.reason}`);
    },
  };
}
