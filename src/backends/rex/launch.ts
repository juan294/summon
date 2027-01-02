import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { launchArtifactFiles, launchArtifactPaths, launchFileList, launchFilesOf, launchIdsOf, listLaunchManifests, listUnusableManifests, livingLauncher, noteSession, readLaunchManifest, writeLaunchManifest } from "../../launch-identity.js";
import type { LaunchArtifactPaths, LaunchFileSet, LaunchManifest, UnusableManifest } from "../../launch-identity.js";
import { STATUS_DIR } from "../../paths.js";
import { LAUNCH_LOCK_STALE_MS, ghosttyLiveness, isLiveState, launchLiveness, launchLockFile, launchOwner, launchRestored, listStatusDir, ownDirectory, pendingSetupFiles, readBatchRecord, readRecordFile, readStatusRecord, recordOf, recordUnreadable, removeOwnedLaunchFiles, removeLaunchFileSet, rexIdentityMissing, unverifiedPanes, withOwnedRecord } from "../../status-record.js";
import { deliverPendingSignals, inspectLock } from "../../file-lock.js";
import { awakeMsSince, lastSystemSleep, parseSleepStamp, totalSleepMs, type SystemSleep } from "../../system-sleep.js";
import type { ConditionalRecordExpectation, LaunchOwnership, LaunchRemoval, OwnedLaunchRemoval, OwnedRecordOutcome } from "../../status-record.js";
import type { RecordFile, RexWorkspaceStatus, WorkspaceState, WorkspaceStatus } from "../../status-record.js";
import { alreadyForecast, err, note } from "../../ui/output.js";
import { sameProjectDirectory, workspaceDirectoryConflict } from "../../project-directory.js";
import { shellQuote } from "../../shell-escape.js";
import { getErrorMessage, readRegularFile } from "../../utils.js";
import { escapeControlChars } from "../../ui/sanitize.js";
import { truncate } from "../../ui/width.js";
import { PROJECT_NAME_RE } from "../../validation.js";
import { createRexCli, resolveBlockSession, rexKill, whoamiOf } from "./cli.js";
import type { RexCli } from "./cli.js";
import { appUnavailable, multipleAppsNotice, pickAppClient, pollUntil, realClock, showInApp, waitForAppClient } from "./app.js";
import type { PollOptions } from "./app.js";
import { NO_LIVE_PANES, listSessions, listingAfterRead, recordedSessionState, sessionListings, viewBlockIds, viewSession } from "./status.js";
import type { SessionListing, SessionListings, SessionView } from "./status.js";
import { isKindId, rootOf } from "./types.js";
import type { RexBlockIdentity, RexFailure, RexIdentity } from "./types.js";
import type { SessionCreateRequest } from "./layout.js";
import { minimizePanes, minimizePanesForLaunch } from "./minimize.js";
import type { MinimizeTarget } from "./minimize.js";
import { needsPredecessor, planRelaunch, predecessorFiles, realPaneWait } from "./relaunch.js";
import type { RelaunchTarget } from "./relaunch.js";

// The background-pane pass lives in minimize.ts; its entry points are part of this module's surface (the launch and adoption call it).
export { floatBounds, minimizePanes } from "./minimize.js";
export type { MinimizeResult, MinimizeTarget } from "./minimize.js";

/**
 * Rex workspace creation and recovery (plan D4, P7, P9, P13).
 *
 * `createWorkspace` is the state machine of phase-3.md: manifest first, one `session.create`,
 * then either the server's ids or, after an unknown outcome, the ids the panes published
 * themselves (token and pane files). `adoptOrphans` is the two-pass late adoption; it never
 * mutates when any lookup answered `unknown`.
 */

// --- Pane files (P13) ---

export interface PaneFile {
  sessionId: string;
  blockId: string;
}

export type PaneFileRead = PaneFile | "absent" | "malformed" | "unresolved" | "block-gone";
type BlockSessionLookup = (blockId: string) => ReturnType<typeof resolveBlockSession>;

/** A blank session line is a preview.23 receipt. Resolve its block on the manifest's server. */
export function readPaneFile(path: string, lookup?: BlockSessionLookup): PaneFileRead {
  let raw: string;
  try {
    raw = readRegularFile(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "malformed";
  }
  const [sessionId, blockId] = raw.split("\n");
  if (!isKindId(blockId, "block")) return "malformed";
  if (sessionId === "") {
    const owner = lookup?.(blockId);
    if (owner === null) return "block-gone";
    return owner ? { sessionId: owner, blockId } : "unresolved";
  }
  return isKindId(sessionId, "session") ? { sessionId, blockId } : "malformed";
}

export interface PaneMapping {
  /** Pane name to block id, from the panes' own files, in `paneOrder`. */
  blocks: Map<string, string>;
  missing: string[];
  malformed: string[];
  /** Files whose session line differs from the confirmed session. */
  foreign: string[];
}

export function readPaneMapping(manifest: LaunchManifest, root: PaneFile, lookup?: BlockSessionLookup): PaneMapping {
  const paths = launchArtifactPaths(manifest.project, manifest.launchId);
  const mapping: PaneMapping = { blocks: new Map(), missing: [], malformed: [], foreign: [] };
  for (const name of manifest.paneOrder) {
    const read = name === manifest.paneOrder[0] ? root : readPaneFile(paths.pane(name).file, lookup);
    if (read === "absent" || read === "unresolved" || read === "block-gone") mapping.missing.push(name);
    else if (read === "malformed") mapping.malformed.push(name);
    else if (read.sessionId !== root.sessionId) mapping.foreign.push(name);
    else mapping.blocks.set(name, read.blockId);
  }
  return mapping;
}

export interface UnusablePanes {
  /** Panes whose file names no block. */
  unreadable: string[];
  /** Panes whose file leads to a session that is not this launch's. */
  foreign: string[];
  /** The root pane is one of `foreign`: its session is never adopted, ended or offered for closing. */
  strayRoot: boolean;
  /** The root pane's file, with the session from `rootLookup` when it names only a block. */
  root: PaneFileRead;
}

/**
 * The panes whose own file cannot confirm the launch. The launch file says which session is the launch's; without that,
 * the root pane's file does, unless another workspace owns that session. A root file without a session line names only a
 * block: `rootLookup` says in which session that is now.
 */
export function unusablePanes(project: string, manifest: LaunchManifest, rootLookup?: BlockSessionLookup): UnusablePanes {
  const paths = launchArtifactPaths(project, manifest.launchId);
  const panes = manifest.paneOrder.map((name, i) => ({ name, file: readPaneFile(paths.pane(name).file, i === 0 ? rootLookup : undefined) }));
  const known = launchSession(manifest);
  let others: Set<string> | undefined;
  const ofAnother = (sessionId: string): boolean => (others ??= claimedSessions({ project }).sessions).has(sessionId);
  const root = panes[0]?.file ?? "malformed";
  const own = known ?? (typeof root === "object" && !ofAnother(root.sessionId) ? root.sessionId : undefined);
  const foreign = panes.filter(({ file }) => typeof file === "object" && (own === undefined ? ofAnother(file.sessionId) : file.sessionId !== own)).map(({ name }) => name);
  return { unreadable: panes.filter(({ file }) => file === "malformed").map(({ name }) => name), foreign, strayRoot: foreign[0] !== undefined && foreign[0] === panes[0]?.name, root };
}

/**
 * Rex shows that the session belongs to another workspace, although no file says so: a window has the name that Summon
 * gives the workspace of another project it knows, and none has this project's. The word of the launch file goes first.
 */
export function leadsAstray(project: string, manifest: LaunchManifest, view: SessionView): boolean {
  if (launchSession(manifest) !== undefined) return false;
  const named = view.windows.flatMap(({ label }) => /^\[(.+)\]$/.exec(label)?.[1] ?? []).filter((name) => PROJECT_NAME_RE.test(name));
  return !named.some((name) => name.toLowerCase() === project.toLowerCase())
    && named.some((name) => ["json", "launches"].some((kind) => existsSync(join(STATUS_DIR, `${name}.${kind}`))));
}

/** Wait for the root pane's file (the ownership token). */
export async function waitForToken(paths: LaunchArtifactPaths, rootName: string, options: PollOptions, lookup?: BlockSessionLookup): Promise<PaneFileRead> {
  let lastRead: PaneFileRead = "absent";
  await pollUntil(() => {
    lastRead = readPaneFile(paths.pane(rootName).file, lookup);
    return lastRead === "absent" || lastRead === "unresolved" ? undefined : lastRead;
  }, options);
  return lastRead;
}

// --- Client actions ---

// --- createWorkspace ---

export interface CreatedIds {
  sessionId: string;
  windowId: string;
  rootBlockId: string;
  hostId: string;
  originInstanceId?: string | null;
  blocks: RexBlockIdentity[];
  /** Panes whose file had not appeared when the session was adopted (filled in later by `refreshPaneMapping`). */
  unverified: string[];
  /** Background panes now floating minimized (absent when none), from `manifest.minimize`. */
  minimized?: string[];
}

export type LaunchOutcome =
  | { kind: "created"; ids: CreatedIds; clientId: string; notices: string[] }
  | { kind: "created-unselected"; ids: CreatedIds; notices: string[] }
  | { kind: "unknown"; reason: string; candidates: string[] | "unlisted"; notices: string[] }
  | { kind: "failed"; reason: string; failure: RexFailure; notices: string[] };

export interface CreateContext {
  /** Bound to the manifest's server. */
  cli: RexCli;
  /** The server's host id (from `whoami`, probed before the call). */
  hostId: string;
  instanceId?: string;
  /** Session or block selector of the calling Rex terminal, for app preference (P7). */
  callerSession?: string;
  /** `--new-window`: a fresh session (the P2 switch is skipped) shown in the current window, with a notice (P9 fallback). */
  newWindow: boolean;
  app: { discover: () => string | null; open: (bundlePath: string) => boolean };
  /** Throws when this launch has lost the project's launch lock; asked right before the create is sent. */
  confirmLock?: () => void;
  /** Replaces the transient progress line (UX-M1); never a notice. */
  progress?: (label: string) => void;
  clock?: PollOptions["clock"];
  tokenTimeoutMs?: number;
  clientTimeoutMs?: number;
  intervalMs?: number;
}

interface CreateAnswer {
  sessionId: string;
  windowId: string;
  blockIds: string[];
}

function parseCreateAnswer(json: unknown): CreateAnswer | undefined {
  if (!json || typeof json !== "object") return;
  const raw = json as Record<string, unknown>;
  const windows = raw["initial_windows"];
  if (!isKindId(raw["session_id"], "session") || !Array.isArray(windows) || windows.length === 0) return;
  const first = windows[0] as Record<string, unknown>;
  if (!first || typeof first !== "object" || !isKindId(first["window_id"], "window") || !Array.isArray(first["block_ids"])) return;
  const blockIds = (first["block_ids"] as unknown[]).filter((id): id is string => isKindId(id, "block"));
  if (blockIds.length !== (first["block_ids"] as unknown[]).length) return;
  return { sessionId: raw["session_id"], windowId: first["window_id"], blockIds };
}

/**
 * The identity's blocks, in builder order, for the panes Summon shows: a command-less sidebar
 * block exists in Rex and in `paneOrder` but has no pane name, and `parseRexIdentity` rejects a
 * block the record's `panes` do not name. Creation and late adoption share this one policy.
 */
function blockIdentities(manifest: LaunchManifest, blocks: Map<string, string>): RexBlockIdentity[] {
  const result: RexBlockIdentity[] = [];
  for (const name of manifest.paneOrder) {
    const blockId = blocks.get(name);
    if (blockId !== undefined && manifest.panes.includes(name)) result.push({ name, blockId, label: manifest.blockLabels[name] ?? "" });
  }
  return result;
}

/** The window that shows `rootBlockId`, else the one labelled `[project]`, else the first. */
function windowFor(view: SessionView, project: string, rootBlockId: string): SessionView["windows"][number] | undefined {
  return view.windows.find((w) => w.blockIds.includes(rootBlockId)) ?? view.windows.find((w) => w.label === `[${project}]`) ?? view.windows[0];
}

function unverifiedNotice(unverified: string[]): string {
  return unverified.length === 1
    ? `1 pane is unverified (${unverified[0]})`
    : `${unverified.length} panes are unverified (${unverified.join(", ")})`;
}

/** Remove every file of a launch (the manifest before the root pane's file; see `removeLaunchFileSet`); the caller holds the status lock. */
function removeManifestFiles(manifest: LaunchManifest): LaunchRemoval {
  return removeLaunchFileSet(launchArtifactFiles(manifest.project, manifest.launchId, manifest.paneOrder));
}

/** The end of a notice about files a launch left behind: the command that lists them. */
function cleanHint(project: string): string {
  return `summon clean ${project} --orphans names it`;
}

export function closedRootNotice(project: string, id: string): string {
  return `earlier launch ${id} of ${project} has a closed root block without a recorded session; ${cleanHint(project)}`;
}

/** Remove the files of a launch whose `session.create` definitely created nothing, under the status lock; a failure is returned as a notice. */
function removeFailedLaunch(manifest: LaunchManifest): string | undefined {
  let failures: string[] = [];
  try {
    const { afterErrors } = withOwnedRecord(manifest.project, "replace", () => null, () => {
      failures = removeManifestFiles(manifest).failures;
    });
    failures = [...failures, ...afterErrors.map((error) => error.message)];
  } catch (error) {
    failures = [getErrorMessage(error)];
  }
  return failures.length > 0 ? `could not remove the files of failed launch ${manifest.launchId}: ${failures[0]}; ${cleanHint(manifest.project)}` : undefined;
}

/**
 * After a create that Rex answered with an error of its own (no free pty, for example): two listings in a row, one is
 * never enough, show no session of the project's name that was not there before. The server ended the request, so none
 * can come later.
 */
function madeNoSession(cli: RexCli, project: string, before: ReadonlySet<string> | null): boolean {
  const none = (): boolean => {
    const listed = listSessions(cli);
    return listed.ok && !listed.sessions.some((s) => s.label === project && !before?.has(s.sessionId));
  };
  return none() && none();
}

export async function createWorkspace(manifest: LaunchManifest, request: SessionCreateRequest, ctx: CreateContext): Promise<LaunchOutcome> {
  const clock = ctx.clock ?? realClock;
  const intervalMs = ctx.intervalMs ?? 250;
  const tokenTimeoutMs = ctx.tokenTimeoutMs ?? 8000;
  const clientTimeoutMs = ctx.clientTimeoutMs ?? 8000;
  const { cli } = ctx;
  const project = manifest.project;
  const notices: string[] = [];

  const paths = launchArtifactPaths(project, manifest.launchId);
  const rootName = manifest.paneOrder[0];
  if (rootName === undefined) throw new Error("Rex launch: the manifest has no panes");

  // 0. BEFORE: sessions that exist now; failure tolerated.
  const before = listSessions(cli);
  const ids0 = before.ok ? new Set(before.sessions.map((s) => s.sessionId)) : null;

  // Both CLI calls block Node. Honor an interrupt from the listing before creating
  // anything, and one from creation before changing or showing the new session.
  await deliverPendingSignals();
  // 1. Manifest before any mutation (P13): only this launch knows its id. Not earlier: a manifest without a sent create
  // makes each later launch refuse until it is cleared.
  writeLaunchManifest(manifest);
  try {
    ctx.confirmLock?.();
  } catch (error) {
    // Another launch took the lock over meanwhile: nothing was sent, so nothing may tell it to wait for this one.
    removeFailedLaunch(manifest);
    throw error;
  }
  const created = cli.call("session-create", ["api", "call", "session.create", "-"], { input: JSON.stringify(request), timeoutMs: 10_000, autostart: true, env: { [CREATE_MARK]: manifest.launchId } });
  const answer = created.ok ? parseCreateAnswer(created.json) : undefined;
  // Noted at once: a workspace can be closed before its root pane reports, and its record can be missing or replaced by then.
  if (answer) noteSession(project, manifest.launchId, answer.sessionId);
  // BE-M1: no session exists (`none`, `rolled-back`), so the manifest would only report this launch forever and make the
  // next one refuse. Removed before a pending interrupt ends this process.
  const nothingMade = !created.ok && (created.outcome !== "unknown" || (created.kind === "rejected" && madeNoSession(cli, project, ids0)));
  const leftover = nothingMade ? removeFailedLaunch(manifest) : undefined;
  await deliverPendingSignals();
  let ids: CreatedIds | undefined;
  /** Block id per pane name, from the create answer or else the panes' own files and the fresh layout's block order (for the background panes). */
  let paneBlocks: ReadonlyMap<string, string> | undefined;
  let unknownReason: string;
  if (created.ok) {
    if (answer && answer.blockIds.length === manifest.paneOrder.length) {
      const blocks = new Map(manifest.paneOrder.map((name, i) => [name, answer.blockIds[i]!]));
      paneBlocks = blocks;
      ids = { sessionId: answer.sessionId, windowId: answer.windowId, rootBlockId: answer.blockIds[0]!, hostId: ctx.hostId, blocks: blockIdentities(manifest, blocks), unverified: [] };
      // Creation allows autostart. The preflight instance alone cannot identify the server that created the panes.
      if (ctx.instanceId && cli.server.startsWith("unix://")) {
        const after = whoamiOf(cli, { graceMs: 0 });
        await deliverPendingSignals();
        ids.originInstanceId = after.answers && after.hostId === ctx.hostId && after.instanceId === ctx.instanceId ? ctx.instanceId : null;
      }
    }
    unknownReason = answer
      ? `session.create answered with ${answer.blockIds.length} blocks for ${manifest.paneOrder.length} panes`
      : "session.create answered with an unexpected shape";
  } else if (nothingMade) {
    if (leftover) notices.push(leftover);
    return { kind: "failed", reason: created.reason, failure: created, notices };
  } else {
    unknownReason = created.reason;
  }

  // 5. TOKEN: the panes prove what was created.
  if (!ids) {
    const unknown = (detail: string): LaunchOutcome => {
      let candidates: string[] | "unlisted" = "unlisted";
      const after = ids0 ? listSessions(cli) : null;
      if (ids0 && after?.ok) candidates = after.sessions.filter((s) => !ids0.has(s.sessionId) && s.label === project).map((s) => s.sessionId);
      return { kind: "unknown", reason: `${unknownReason}; ${detail}`, candidates, notices };
    };
    const lookup: BlockSessionLookup = (blockId) => resolveBlockSession(cli, blockId);
    const token = await waitForToken(paths, rootName, { timeoutMs: tokenTimeoutMs, intervalMs, clock }, lookup);
    if (token === "absent") return unknown(`no pane file confirmed the session within ${Math.round(tokenTimeoutMs / 1000)} s`);
    if (token === "block-gone") return unknown("the root block closed before its session could be verified");
    if (token === "unresolved") return unknown("the session owning the root block could not be verified");
    if (token === "malformed") return unknown("the root pane file is unreadable");
    const viewed = viewSession(cli, token.sessionId);
    if (!viewed.ok) return unknown(`the token names ${token.sessionId} but session.view failed: ${viewed.reason}`);
    const view = viewed.view;
    const window = windowFor(view, project, token.blockId);
    if (view.label !== project || !window || !view.windows.some((w) => w.label === `[${project}]`)) {
      return unknown(`token named an unexpected session (${token.sessionId}, label "${escapeControlChars(view.label)}")`);
    }
    const mapping = readPaneMapping(manifest, token, lookup);
    if (mapping.foreign.length > 0 || mapping.malformed.length > 0) {
      return unknown(`pane files do not belong to the confirmed session or are unreadable (${[...mapping.foreign, ...mapping.malformed].join(", ")})`);
    }
    ids = { sessionId: token.sessionId, windowId: window.windowId, rootBlockId: token.blockId, hostId: ctx.hostId, blocks: blockIdentities(manifest, mapping.blocks), unverified: mapping.missing };
    // A pane whose file has not appeared is found by its place in the fresh layout: a new session lists its blocks in the build's order (verified on a nested layout, plan E10), trusted only while the count and the root agree.
    const positional = window.blockIds.length === manifest.paneOrder.length && window.blockIds[0] === token.blockId ? window.blockIds : undefined;
    paneBlocks = new Map(manifest.paneOrder.flatMap((name, i): Array<[string, string]> => {
      const blockId = mapping.blocks.get(name) ?? positional?.[i];
      return blockId ? [[name, blockId]] : [];
    }));
    // A command-less sidebar block has no display pane; it is not worth a notice.
    const shown = mapping.missing.filter((name) => manifest.panes.includes(name));
    if (shown.length > 0) notices.push(unverifiedNotice(shown));
  }

  // 5b. BACKGROUND PANES (D1, D2): float and minimize them now, before any app draws the session. Presentation only (D5).
  const targets: MinimizeTarget[] = [];
  for (const name of manifest.minimize ?? []) {
    const blockId = paneBlocks?.get(name);
    if (blockId) targets.push({ name, blockId });
    else notices.push(`pane ${name} stays in the layout as a normal split (its block was not confirmed)`);
  }
  if (targets.length > 0) {
    // Up to about 80 s under the launch lock when Rex is slow: the transient line says what the wait is for.
    ctx.progress?.(`Summoning ${project}… minimizing background panes`);
    const minimized = await minimizePanesForLaunch(cli, ids.sessionId, targets);
    notices.push(...minimized.notices);
    if (minimized.minimized.length > 0) ids = { ...ids, minimized: minimized.minimized };
  }

  // 6. CLIENT (P7): one listing; apps attached to the caller's session are preferred, else every app.
  let pick = pickAppClient(cli, ctx.callerSession);
  await deliverPendingSignals();
  if (pick.kind === "none") {
    const bundle = ctx.app.discover();
    if (bundle) ctx.progress?.(`Summoning ${project}… opening the Rex app`);
    if (bundle && ctx.app.open(bundle)) {
      await clock.sleep(intervalMs);
      pick = await waitForAppClient(cli, ctx.callerSession, { timeoutMs: clientTimeoutMs, intervalMs, clock });
      await deliverPendingSignals();
    }
  }
  if (pick.kind !== "chosen") {
    notices.push(`Created in Rex but ${appUnavailable(pick, project)}, or run summon open ${project}`);
    return { kind: "created-unselected", ids, notices };
  }

  // 7. SELECT in the chosen app, else in the next one that takes it.
  const shown = showInApp(cli, pick.choice, ids.sessionId, ids.windowId);
  await deliverPendingSignals();
  if (shown.ok && shown.choice.others.length > 0) notices.push(multipleAppsNotice(shown.choice, shown.refused));

  // 8. --new-window (P9 fallback, verified on the owner's machine on 2026-10-29): `client.window.new`
  // opens a window holding a fresh server-chosen session and `session.select` does not move the
  // new session into it, so the new session is shown in the current window with one notice.
  if (ctx.newWindow) notices.push(`Rex shows [${project}] in the current window; --new-window opens a new session, not a new window`);

  if (!shown.ok) {
    notices.push(`Created in Rex but could not show it (${shown.reason}); pick [${project}] in Rex or run summon open ${project}`);
    return { kind: "created-unselected", ids, notices };
  }
  return { kind: "created", ids, clientId: shown.choice.chosen.clientId, notices };
}

// --- refreshPaneMapping (current generation) ---

export interface PaneRefresh {
  notices: string[];
  /** The record on disk may differ from the one given: a locked write happened, or the lock found another generation. */
  changed: boolean;
}

/** The read half of `refreshPaneMapping`: what it would add, and the defective pane files it reports. */
export interface PaneAdditions {
  notices: string[];
  /** The blocks of panes whose file appeared after adoption, labelled from the manifest, in the record's pane order. */
  additions: RexBlockIdentity[];
}

/**
 * Read the pane files of the record's unverified panes. Writes nothing: a dry run (R2 K2) applies the additions to a
 * copy, `refreshPaneMapping` under the lock. Malformed or foreign files are reported, never deleted.
 */
export function paneMappingAdditions(record: RexWorkspaceStatus, lookup?: BlockSessionLookup): PaneAdditions {
  const identity = record.rex;
  if (!record.launchId) return { notices: [], additions: [] };
  const known = new Set(identity.blocks.map((b) => b.name));
  const missing = record.panes.filter((name) => !known.has(name));
  if (missing.length === 0) return { notices: [], additions: [] };
  const paths = launchArtifactPaths(record.project, record.launchId);
  const notices: string[] = [];
  const found: Array<[name: string, blockId: string]> = [];
  for (const name of missing) {
    const read = readPaneFile(paths.pane(name).file, lookup);
    if (read === "absent" || read === "unresolved" || read === "block-gone") continue;
    if (read === "malformed") notices.push(`pane ${name} of ${record.project} has an unreadable pane file; ${cleanHint(record.project)}`);
    else if (read.sessionId !== identity.sessionId) notices.push(`pane ${name} of ${record.project} has a pane file from another session; ${cleanHint(record.project)}`);
    else found.push([name, read.blockId]);
  }
  if (found.length === 0) return { notices, additions: [] };
  // The manifest is read only for the labels of the panes found (the common case finds none).
  const labels = readLaunchManifest(record.project, record.launchId)?.blockLabels ?? {};
  return { notices, additions: found.map(([name, blockId]) => ({ name, blockId, label: labels[name] ?? "" })) };
}

/**
 * Fill in the blocks of panes whose file appeared after adoption, under the lock with the
 * record's own generation.
 */
export function refreshPaneMapping(record: RexWorkspaceStatus, lookup?: BlockSessionLookup): PaneRefresh {
  const { notices, additions } = paneMappingAdditions(record, lookup);
  if (additions.length === 0 || !record.launchId) return { notices, changed: false };
  const { outcome } = withOwnedRecord(record.project, { launchId: record.launchId }, (current) => {
    if (!current?.rex) return null;
    const present = new Set(current.rex.blocks.map((b) => b.name));
    const added = additions.filter((block) => !present.has(block.name));
    if (added.length === 0) return null;
    return { ...current, rex: { ...current.rex, blocks: [...current.rex.blocks, ...added] } };
  });
  return { notices, changed: outcome !== "unchanged" };
}

// --- adoptOrphans (P13 late adoption, two passes) ---

export interface AdoptDeps {
  /** A CLI bound to a manifest's or record's server. */
  cliFor: (server: string) => RexCli;
  /** Liveness of a Ghostty record of the project. */
  ghosttyState: (project: string) => WorkspaceState;
  /** The launch's shared listings (PE-L1); without it the call lists each server once for itself. */
  listings?: SessionListings;
  /** Shared with the status read that is adopting. A launch or explicit cleanup starts fresh. */
  failedOrigins?: Set<string>;
  /** Replaces the launch's transient line while the adoption minimizes background panes (up to about 80 s when Rex is slow); never a notice. */
  progress?: (label: string) => void;
  /** When the Mac last slept, for the age of an expired launch lock (`launchLockHold`); the kernel is asked without it. */
  lastSleep?: () => SystemSleep | undefined;
  /** The Mac's total sleep since it started, for the same age (`launchLockHold`); the kernel is asked without it. */
  totalSleep?: () => number | undefined;
  /** The caller holds the project's launch lock itself, so no other launch is in progress. */
  ownsLock?: boolean;
}

export function adoptDeps(binary: string, listings?: SessionListings, failedOrigins?: Set<string>): AdoptDeps {
  return {
    ...(listings ? { listings } : {}),
    ...(failedOrigins ? { failedOrigins } : {}),
    cliFor: (server) => createRexCli(binary, server),
    ghosttyState: (project) => {
      const record = readStatusRecord(project);
      return record ? ghosttyLiveness(project, record) : "stopped";
    },
  };
}

/** What the adoption does with an earlier launch's background panes (D9): the ones its pane files name, and the ones they do not name yet. */
interface PendingMinimize {
  /** The manifest's server, narrowed to a string (`LaunchManifest.server` is optional; an orphan always has one). */
  server: string;
  minimize: MinimizeTarget[];
  unconfirmed: string[];
}

/** One earlier launch's fate in PASS 1 (`planAdoption`). */
export type Decision =
  | { kind: "report"; notice: string }
  | RemoveDecision
  | { kind: "remove-setups"; files: string[] }
  | AdoptDecision;

/** `restarted`: a later launch restarted its session. `uncreated`: it ended before Rex had a session for it (`neverCreated`). */
type RemoveDecision = { kind: "remove"; manifest: Pick<LaunchManifest, "launchId" | "paneOrder">; restarted?: true; uncreated?: true; unfinished?: true };

/**
 * The project an earlier launch found in `project`'s launches directory belongs to, for every note about it and for the
 * record that adopts it (both status readers use it): a name in another letter case shares this directory, and the name
 * typed may only resemble it (charter apps-names, v2.3.7). A registration may have changed the spelling since; a name
 * of another directory never takes the launch over. `directory` (the project's own, `ownDirectory` outside a launch)
 * is asked only for a launch that spells the name otherwise.
 */
export function earlierLaunchOwner(project: string, launch: Pick<LaunchManifest, "project" | "directory">, directory: () => string | undefined): string {
  return launch.project === project ? project : launchOwner(project, launch, directory());
}

/** `hold`: the launch lock was not free when PASS 1 read it, so a launch in progress may own this session (charter F1). */
type AdoptDecision = { kind: "adopt"; manifest: LaunchManifest; record: WorkspaceStatus; sessionId: string; notRestarted?: string[]; previous?: RemoveDecision["manifest"]; hold?: BlockingHold } & PendingMinimize;

/** The project's launch lock as the BE-M1 rule reads it. `unreadable` (R2 K5) counts as held: nothing is removed. */
export type LaunchLockHold = { kind: "free" } | { kind: "held" } | { kind: "unreadable"; path: string; code: string | undefined };

/** A lock that keeps an earlier launch's files in place. */
export type BlockingHold = Exclude<LaunchLockHold, { kind: "free" }>;

/**
 * BE-M1: a launch of the project holds its launch lock from the manifest write to the record's publication, so while
 * the lock is live no earlier launch is removed as gone. An expired or dead lock allows the removal; a lock that cannot
 * be read counts as live (the next read decides), and is named as unreadable (R2 K5). An owner that was suspended past
 * the bound (the Mac slept) can resume and keep an expired lock that nobody recovered (file-lock.ts). What a reader did
 * meanwhile stands: it removes only the files of a session that is gone, and the resumed launch publishes its own
 * record over one that a reader adopted for it.
 *
 * Known issue S4 of v2.3.7: right after the Mac wakes, that owner has not renewed its lock yet (it renews between its
 * calls to Rex, not on a timer), and a read in that moment took its launch for an earlier one. So a reader counts the
 * age of an expired lock in awake time (`awakeMsSince`, from the kernel's last sleep, asked only for a lock that reads
 * expired): within the bound, the owner had no time to renew and the lock is held. An owner that stays silent for the
 * bound in awake time is expired as before. This is the readers' rule only: a second launch still recovers the lock by
 * its plain age (`recoverStaleLock`), and the first launch then stops at its next renewal. A caller that forecasts
 * what a launch does (the dry run's wait note) passes a `lastSleep` and a `totalSleep` that know no sleep.
 *
 * Known issue S4 of v2.3.8: the kernel reports only its last sleep, so after several sleeps that rule counted the
 * earlier ones as awake time. A launch of 2.3.9 or later writes the Mac's total sleep into its token when it takes and
 * renews the lock (`sleepStamp`); the sleep since the renewal is then the total now less that one, for any number of
 * sleeps (`lockAwakeMs`). An empty token (an older owner), an unknown total, or a total that does not fit the lock's
 * age keeps the last-sleep rule. A stamp is not tied to a boot: after a restart the owner's PID is gone and the lock
 * reads dead before this rule applies; a reused PID with a matching total could read held for at most the bound in
 * awake time, which only keeps files in place.
 */
export function launchLockHold(project: string, lastSleep: () => SystemSleep | undefined = lastSystemSleep, totalSleep: () => number | undefined = totalSleepMs): LaunchLockHold {
  const path = `${launchLockFile(project, { readOnly: true })}.lock`;
  try {
    const state = inspectLock(path, LAUNCH_LOCK_STALE_MS);
    if (state.kind === "live") return { kind: "held" };
    // Content that Summon does not recognize proves nothing about a launch, so the files stay (as for an unreadable lock).
    if (state.kind === "unrecognized") return { kind: "unreadable", path, code: undefined };
    // A token dated in the future is never the mark of a sleep: only a positive age is counted again.
    const asleep = state.kind === "expired" && state.ageMs > 0 && lockAwakeMs(join(path, state.token), state, lastSleep, totalSleep) <= LAUNCH_LOCK_STALE_MS;
    return asleep ? { kind: "held" } : { kind: "free" };
  } catch (error) {
    return { kind: "unreadable", path, code: (error as NodeJS.ErrnoException).code };
  }
}

/**
 * The awake time since an expired token's renewal: its wall age less the sleep since then, from the owner's total
 * sleep in the token and the total now; otherwise from the kernel's last sleep (`awakeMsSince`). The token is read
 * only here, for a lock that reads expired; one that cannot be read gives the last-sleep rule.
 */
function lockAwakeMs(token: string, state: { ageMs: number; renewedAt: number }, lastSleep: () => SystemSleep | undefined, totalSleep: () => number | undefined): number {
  let stamped: number | undefined;
  // The token itself, never a file that a symbolic link in its place names.
  try { if (lstatSync(token).isFile()) stamped = parseSleepStamp(readRegularFile(token, 64)); } catch { /* gone or not a regular file */ }
  const now = stamped === undefined ? undefined : totalSleep();
  if (stamped !== undefined && now !== undefined && now >= stamped && now - stamped <= state.ageMs) return state.ageMs - (now - stamped);
  return awakeMsSince(state.renewedAt, lastSleep());
}

/** `launchLockHold(project)` read at most once by the returned function: one adoption pass, one `clean --orphans` review. */
export function launchLockOnce(project: string, lastSleep?: () => SystemSleep | undefined, totalSleep?: () => number | undefined): () => LaunchLockHold {
  let hold: LaunchLockHold | undefined;
  return () => (hold ??= launchLockHold(project, lastSleep, totalSleep));
}

/**
 * WB L2, R2 K5: the words for a launch left alone because of the project's launch lock (`project` as the caller shows
 * it): a launch in progress, or a lock path that cannot be read (display-safe).
 */
export function leftForLock(project: string, hold: BlockingHold): string {
  return hold.kind === "held" ? `a launch of ${project} is in progress; left in place` : `launch lock unreadable: ${escapeControlChars(hold.path)}; left in place`;
}

/** What became of an earlier launch's session, as the BE-M1 rule decides it (adoption and the `clean --orphans` review both use it). */
export type EarlierSessionFate =
  | { kind: "unlisted"; reason: string }
  | { kind: "gone" }
  | { kind: "in-progress"; hold: BlockingHold }
  | { kind: "unreadable"; reason: string }
  | { kind: "present"; view: SessionView };

/**
 * BE-M1: the session is gone only when a listing taken after the pane-file read lacks it (or a missing view is
 * confirmed by a fresh listing) and no launch of the project holds its lock; a launch in progress may own it, so its files stay.
 */
export function earlierSessionFate(project: string, listings: SessionListings, cli: RexCli, sessionId: string, lock: () => LaunchLockHold = () => launchLockHold(project)): EarlierSessionFate {
  const listed = listingAfterRead(listings, cli, sessionId);
  if (!listed.ok) return { kind: "unlisted", reason: listed.reason };
  const gone = (): EarlierSessionFate => {
    const hold = lock();
    return hold.kind === "free" ? { kind: "gone" } : { kind: "in-progress", hold };
  };
  if (!listed.sessions.some((s) => s.sessionId === sessionId)) return gone();
  const viewed = viewSession(cli, sessionId);
  if (!viewed.ok) {
    if (viewed.kind === "not-found") {
      const again = listings.refresh(cli);
      if (!again.ok) return { kind: "unlisted", reason: again.reason };
      if (!again.sessions.some(s => s.sessionId === sessionId)) return gone();
    }
    return { kind: "unreadable", reason: viewed.reason };
  }
  return { kind: "present", view: viewed.view };
}

/** The time since the launch wrote its manifest; NaN for a date that cannot be read. */
function manifestAgeMs(manifest: Pick<LaunchManifest, "startedAt">): number {
  return Date.now() - Date.parse(manifest.startedAt);
}

/** When Rex created a session: its ids are UUIDv7, whose first 48 bits are the time. NaN for an id of another form. */
function sessionCreatedAt(sessionId: string): number {
  const uuid = /^session:([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-/.exec(sessionId);
  return uuid ? Number.parseInt(`${uuid[1]}${uuid[2]}`, 16) : NaN;
}

/** A launch sends `session.create` right after its manifest: a session created later than this is another launch's. */
const CREATED_WITHIN_MS = 60_000;

/** A process that still lives holds the project's launch lock, also when the lock has expired (a launcher stopped with Ctrl+Z). */
function launcherAlive(project: string): boolean {
  try {
    return ["live", "expired", "unrecognized"].includes(inspectLock(`${launchLockFile(project, { readOnly: true })}.lock`, LAUNCH_LOCK_STALE_MS).kind);
  } catch {
    return true; // a lock that cannot be read proves nothing
  }
}

/**
 * Charter locks-reads O3 of v2.3.7: a launch interrupted before `session.create` reached Rex left a manifest that every
 * read reported until the user removed it by hand. The caller has read the launch lock free and the root pane's file
 * absent. When the launch is also old (a root pane writes its file within seconds), no launcher lives, and Rex lists,
 * twice in a row, no session that may be this launch's, there is nothing to adopt or to close. A session may be its own
 * because the manifest names it, under the project's name, or, renamed since, by the time it was created; the launch is
 * then reported as before. A relaunch (`restarts`) has its own rules.
 */
function neverCreated(project: string, manifest: LaunchManifest, recordedSession: string | undefined, listings: SessionListings, cliOf: () => RexCli): boolean {
  if (manifest.restarts !== undefined || !(manifestAgeMs(manifest) > LAUNCH_LOCK_STALE_MS) || launcherAlive(project) || livingLauncher(manifest) !== undefined) return false;
  const startedAt = Date.parse(manifest.startedAt);
  const mayBeItsOwn = (s: { sessionId: string; label: string }): boolean =>
    s.sessionId === manifest.session || s.sessionId !== recordedSession && (s.label === manifest.project || Math.abs(sessionCreatedAt(s.sessionId) - startedAt) < CREATED_WITHIN_MS);
  // An empty listing proves nothing here: a server that is up with no session at all may still be restoring them.
  const noneOfIts = (listed: SessionListing): boolean => listed.ok && listed.sessions.length > 0 && !listed.sessions.some(mayBeItsOwn);
  const cli = cliOf();
  return noneOfIts(listings.of(cli)) && noneOfIts(listings.refresh(cli));
}

/** A server on this Mac shares its clock, so a session created before the launch started is another's; the second covers rounding. */
function createdBefore(sessionId: string, manifest: LaunchManifest, server: string): boolean {
  return server.startsWith("unix://") && sessionCreatedAt(sessionId) < Date.parse(manifest.startedAt) - 1000;
}

/**
 * For a create process without `CREATE_MARK` (a launch of 2.3.10 or older): how long after its manifest a launch can still
 * start it (one `rex` call that ran to its limit, a loaded Mac).
 */
const CREATE_STARTS_WITHIN_MS = 20_000;

/** A system tool's answer; undefined when it finds nothing, fails or does not answer. */
const systemAnswer = (file: string, args: string[]): string | undefined => {
  try {
    return execFileSync(file, args, { encoding: "utf8", timeout: 2000, env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return undefined;
  }
};

/** Names the launch in the environment of its `session.create` process, so a later launch knows whose process is left. */
const CREATE_MARK = "SUMMON_REX_CREATE";

/** A `rex` process that can still create the session of a launch whose launcher was killed. */
export interface OrphanedCreate {
  pid: number;
  launchId: string;
}

/**
 * The `rex` process of a `session.create` of this project whose launcher was killed (its parent is then launchd), if
 * one still runs. Its environment names its launch (`CREATE_MARK`). One without that name is this project's only when it
 * started right after a launch of the project whose root pane has not reported yet; a start time that cannot be read
 * leaves the process in.
 */
export function orphanedCreate(project: string, ask: (file: string, args: string[]) => string | undefined = systemAnswer): OrphanedCreate | undefined {
  const recorded = readStatusRecord(project)?.launchId;
  const launches = listLaunchManifests(project).filter((manifest) => {
    const root = manifest.paneOrder[0];
    return manifest.backend === "rex" && manifest.restarts === undefined && manifest.launchId !== recorded && root !== undefined
      && !existsSync(launchArtifactPaths(project, manifest.launchId).pane(root).file);
  });
  if (launches.length === 0) return undefined;
  const pids = (ask("/usr/bin/pgrep", ["-P", "1", "-U", String(process.getuid?.() ?? 0), "-f", "api call session[.]create -$"]) ?? "").split("\n").map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 1);
  for (const pid of pids) {
    // `-E` adds the environment to the command. It can hold secrets: only the mark is read, and nothing is kept or printed.
    const answer = (ask("/bin/ps", ["-Eww", "-o", "lstart=", "-o", "command=", "-p", String(pid)]) ?? "").trim();
    const mark = new RegExp(` ${CREATE_MARK}=(\\S+)`).exec(answer)?.[1];
    // `ps` gives whole seconds, in 24 characters.
    const startedAt = Date.parse(answer.slice(0, 24));
    const launch = launches.find((manifest) => {
      if (mark !== undefined) return manifest.launchId === mark;
      const at = Date.parse(manifest.startedAt);
      return Number.isNaN(startedAt) || (startedAt >= at - 1000 && startedAt <= at + CREATE_STARTS_WITHIN_MS);
    });
    if (launch) return { pid, launchId: launch.launchId };
  }
  return undefined;
}

/** A wait as steps: it yields the pause (ms) before its next look, and returns what it found. */
type Waits<T> = Generator<number, T, void>;

/** Run a wait with a blocking `wait`; with null, only look: a wait that would start has called its `onWait` by then. */
function walkWaits<T>(waits: Waits<T>, wait: ((ms: number) => void) | null): T | undefined {
  for (;;) {
    const step = waits.next();
    if (step.done) return step.value;
    if (!wait) return undefined;
    wait(step.value);
  }
}

/** The create call ends by its own 10 s limit; a little more covers its start. */
const ORPHANED_CREATE_WAIT_MS = 12_000;

/** What a wait says once, before it starts: the launches it waits for. */
type OnWait = (launchIds: string[]) => void;

/**
 * Charter launch-recovery F7 of v2.3.11: `kill -9` on a launcher leaves its `rex` process, which can still create the
 * session after a repeat found none. The process itself is the sign: the dead lock goes with the first launch that takes
 * it over. A launch that finds its workspace running switches to it and creates nothing, so it does not wait. Returns why
 * the launch must stop when that process outlasts its own limit; `wait` null only looks.
 */
export function awaitOrphanedCreate(project: string, cliFor: AdoptDeps["cliFor"], onWait: OnWait, wait: ((ms: number) => void) | null = blockFor, find: () => OrphanedCreate | undefined = () => orphanedCreate(project)): string | undefined {
  return walkWaits(orphanedCreateWaits(project, cliFor, onWait, find), wait);
}

/** The recorded session still exists (or Rex could not tell, which refuses the launch): this launch creates none. */
function hasRecordedSession(project: string, cliFor: AdoptDeps["cliFor"]): boolean {
  const record = readStatusRecord(project);
  return record?.backend === "rex" && record.rex !== undefined && recordedSessionState(cliFor(record.rex.server), { rex: record.rex, launchId: record.launchId }, project).state !== "stopped";
}

/** `summon <project>` from `targetDir` will only show the recorded workspace, for which it writes nothing. */
export function findsRunning(project: string, targetDir: string, cliFor: AdoptDeps["cliFor"]): boolean {
  const record = readStatusRecord(project);
  return record?.backend === "rex" && record.rex !== undefined && sameProjectDirectory(record.directory, targetDir)
    && isLiveState(recordedSessionState(cliFor(record.rex.server), { rex: record.rex, launchId: record.launchId }, project).state);
}

function* orphanedCreateWaits(project: string, cliFor: AdoptDeps["cliFor"], onWait: OnWait, find: () => OrphanedCreate | undefined): Waits<string | undefined> {
  let left = find();
  if (left === undefined || hasRecordedSession(project, cliFor)) return undefined;
  onWait([left.launchId]);
  // The looks take time too, more than the pauses on a loaded Mac: the limit is on the clock, and on the pauses when the clock moves back.
  const startedAt = Date.now();
  for (let waited = 0; left !== undefined && Math.max(waited, Date.now() - startedAt) < ORPHANED_CREATE_WAIT_MS; waited += 250) {
    yield 250;
    left = find();
  }
  return left && `an earlier launch of ${project} was killed, and the rex process that it started (${left.pid}) still runs and can still create a session. Wait until it ends, or stop it with kill ${left.pid}, then retry.`;
}

/** How long after its start an interrupted launch is waited for, and how long a launch waits in all (`awaitInterruptedLaunch`). */
const INTERRUPTED_LAUNCH_MS = 30_000;
const INTERRUPTED_WAIT_MS = 5000;
const pause = new Int32Array(new SharedArrayBuffer(4));
const blockFor = (ms: number): void => { Atomics.wait(pause, 0, 0, ms); };

/**
 * Charter locks-reads O2 of v2.3.7: Ctrl+C right after `session.create`, then the same command again, gave a second
 * session, because the first one's root pane had not written its file yet and late adoption could not see it. A launch
 * therefore waits, at most five seconds in all, for the file of a launch that started moments ago and holds no lock any
 * more, while Rex has a session of its project's name that no record or pane file names. It blocks (`beforeLaunch` is
 * synchronous); Ctrl+C still ends the command, which holds no lock here. `onWait` runs once, before a wait; a dry run
 * passes no `wait`, so it only learns that a real run would wait.
 *
 * A restart (`restarts`) types one line into a pane that exists: it is waited for only while that line runs, when its
 * setup file is gone and its receipt has not come. A line that no shell has read yet is taken back by the next restart
 * (`relaunchRestored`).
 */
export function awaitInterruptedLaunch(project: string, deps: Pick<AdoptDeps, "cliFor">, onWait: OnWait = () => {}, wait: ((ms: number) => void) | null = blockFor): void {
  walkWaits(interruptedLaunchWaits(project, deps, onWait), wait);
}

function* interruptedLaunchWaits(project: string, deps: Pick<AdoptDeps, "cliFor" | "ownsLock">, onWait: OnWait): Waits<void> {
  const record = readStatusRecord(project);
  const launches = listLaunchManifests(project).flatMap((manifest) => {
    const root = manifest.paneOrder[0];
    return manifest.backend === "rex" && manifest.server && root !== undefined
      ? [{ manifest, server: manifest.server, file: launchArtifactPaths(project, manifest.launchId).pane(root).file, setup: launchArtifactPaths(project, manifest.launchId).paneSetup(root) }] : [];
  });
  const recent = launches.filter(({ manifest, file }) => {
    const age = manifestAgeMs(manifest);
    return manifest.launchId !== record?.launchId && age >= 0 && age < INTERRUPTED_LAUNCH_MS && !existsSync(file);
  });
  if (recent.length === 0 || (!deps.ownsLock && launchLockHold(project).kind !== "free")) return;
  const waiting = recent.filter(({ manifest }) => manifest.restarts === undefined);
  const restarting = recent.filter(({ manifest, setup }) => manifest.restarts !== undefined && manifest.restarts === record?.rex?.sessionId && !existsSync(setup));
  const found = [...new Set(waiting.map(({ server }) => server))].flatMap((server) => {
    const listed = listSessions(deps.cliFor(server));
    if (!listed.ok) return [];
    return listed.sessions.filter((s) => waiting.some(({ manifest, server: on }) => on === server && s.label === manifest.project && !createdBefore(s.sessionId, manifest, server))).map((s) => s.sessionId);
  });
  // A pane file can hold a block without its session (the pane could not ask Rex): Rex is asked once per block.
  const owners = new Map<string, ReturnType<typeof resolveBlockSession>>();
  const ownerOf = (server: string) => (blockId: string): ReturnType<typeof resolveBlockSession> => {
    if (!owners.has(blockId)) owners.set(blockId, resolveBlockSession(deps.cliFor(server), blockId));
    return owners.get(blockId);
  };
  const unnamed = (): boolean => {
    const named = new Set([record?.rex?.sessionId, ...launches.map(({ file, server }) => {
      const pane = readPaneFile(file, ownerOf(server));
      return typeof pane === "string" ? undefined : pane.sessionId;
    })]);
    return found.some((id) => !named.has(id));
  };
  const pending = (): boolean => restarting.some(({ file }) => !existsSync(file)) || (waiting.some(({ file }) => !existsSync(file)) && unnamed());
  if (!pending()) return;
  onWait([...waiting, ...restarting].filter(({ file }) => !existsSync(file)).map(({ manifest }) => manifest.launchId));
  for (let waited = 0; waited < INTERRUPTED_WAIT_MS && pending(); waited += 100) yield 100;
}

/** Both waits for a launch that holds the lock itself. They leave the event loop free, so Ctrl+C ends the launch at once. */
export async function awaitDiedLauncher(project: string, cliFor: AdoptDeps["cliFor"], onWait: OnWait, find: () => OrphanedCreate | undefined = () => orphanedCreate(project)): Promise<string | undefined> {
  const walk = async <T>(waits: Waits<T>): Promise<T> => {
    for (;;) {
      const step = waits.next();
      if (step.done) return step.value;
      await new Promise((resolve) => setTimeout(resolve, step.value));
    }
  };
  let said = false;
  const sayOnce: OnWait = (launchIds) => {
    if (!said) onWait(launchIds);
    said = true;
  };
  const unfinished = await walk(orphanedCreateWaits(project, cliFor, sayOnce, find));
  if (unfinished === undefined) await walk(interruptedLaunchWaits(project, { cliFor, ownsLock: true }, sayOnce));
  return unfinished;
}

/**
 * Remove every file of an earlier launch whose session is confirmed gone, under the status lock
 * when the caller's record expectation still holds. Failures are returned, never
 * hidden: the manifest stays when another file could not go (`removeLaunchFileSet`).
 */
export function removeOrphanLaunch(project: string, expected: ConditionalRecordExpectation, manifest: LaunchManifest): OwnedLaunchRemoval {
  return removeOwnedLaunchFiles(project, expected, launchArtifactFiles(project, manifest.launchId, manifest.paneOrder));
}

/**
 * The one failed removal no retry can finish: the root token left after its manifest went. The
 * sentence says so; the command removes exactly that file (literal shell quoting: the path holds
 * the user's home directory) and is printed on its own line, last, with nothing after it.
 */
export function strandedTokenNotice(removal: LaunchRemoval): { sentence: string; command: string } | undefined {
  if (!removal.stranded) return undefined;
  return {
    sentence: `the root pane file could not be removed after the manifest went (${removal.failures[0]}); the file is inert and no review will find it`,
    command: `rm -f ${shellQuote(removal.stranded)}`,
  };
}

/** A notice (a complete sentence) whose recovery command is its last line, with nothing after it. */
export function withRecoveryCommand(text: string, command: string): string {
  return `${text} Remove it with:\n  ${command}`;
}

/** A launch without a confirmed session: its manifest, or the file in that place that Summon cannot use. */
export type UnverifiedLaunch = LaunchManifest | UnusableManifest;

/** The launches whose manifest cannot be used, without the recorded workspace's own: the record tells what became of that one. */
export function unusableLaunches(project: string): UnusableManifest[] {
  const unusable = listUnusableManifests(project);
  if (unusable.length === 0) return [];
  const record = readStatusRecord(project);
  const predecessor = record?.rex && record.pendingPredecessor?.launchId;
  return unusable.filter(({ launchId }) => launchId !== record?.launchId && launchId !== predecessor);
}

/**
 * After a launch replaced the record of a workspace that had ended: its files go when its manifest cannot be used (only
 * that record told that it ended, and the next launch would refuse) or its root pane never reported (it was closed
 * before). A workspace that still has its session (`--new-window` beside it) keeps them,
 * and so does one that can still have a pane that its record does not know.
 */
export function forgetEndedLaunch(project: string, launchId: string, replaced: WorkspaceStatus, cliFor: AdoptDeps["cliFor"]): void {
  const id = replaced.launchId;
  if (!replaced.rex || id === undefined || id === launchId) return;
  const rootName = readLaunchManifest(project, id)?.paneOrder[0];
  if (rootName !== undefined ? existsSync(launchArtifactPaths(project, id).pane(rootName).file) : !listUnusableManifests(project).some((unusable) => unusable.launchId === id)) return;
  const { state, reason } = recordedSessionState(cliFor(replaced.rex.server), { rex: replaced.rex, launchId: id }, project);
  if (state !== "stopped" || hasUnverifiedLiveBlocks(replaced, reason)) return;
  const removal = removeOwnedLaunchFiles(project, { launchId }, { liveness: launchFilesOf(project, id), panes: [] });
  if (removal.outcome === "removed" && removal.failures[0]) note(`could not remove the files of ended launch ${id}: ${removal.failures[0]}`);
}

/** The process that can still create the session of a launch: its launcher, or when the launch names none (2.3.12 or older) the holder of the launch lock. */
function possibleLauncher(project: string, launch: UnverifiedLaunch): { pid: number; named: boolean } | undefined {
  if (!("problem" in launch)) {
    // Its root pane named the session, so it is there (or was): a launcher that lives on, such as the monitor, makes no other.
    const [rootName] = launch.paneOrder;
    if (launch.restarts === undefined && rootName !== undefined && existsSync(launchArtifactPaths(project, launch.launchId).pane(rootName).file)) return undefined;
    if (launch.launcherPid !== undefined) {
      const pid = livingLauncher(launch);
      return pid === undefined ? undefined : { pid, named: true };
    }
  }
  try {
    const state = inspectLock(`${launchLockFile(project, { readOnly: true })}.lock`, LAUNCH_LOCK_STALE_MS);
    if (state.kind !== "live" && state.kind !== "expired") return undefined;
    const pid = livingLauncher({ launcherPid: state.pid, startedAt: new Date(state.renewedAt).toISOString() });
    return pid === undefined ? undefined : { pid, named: false };
  } catch {
    return undefined; // the launch refuses such a lock itself
  }
}

/** The session of a launch as its launch file names it: the one that Rex made for it, or the one that it restarts. */
const launchSession = (manifest: LaunchManifest): string | undefined => manifest.session ?? manifest.restarts;

/** A negative listing on another endpoint cannot settle a restart, even before its root reports. */
export function conflictsWithSession(identity: RexIdentity | undefined, manifest: LaunchManifest, root: PaneFileRead): boolean {
  const reported = typeof root === "object" ? root.sessionId : undefined;
  const named = launchSession(manifest);
  if (manifest.restarts && (manifest.restarts !== named || (reported && manifest.restarts !== reported))) return true;
  return !!identity && identity.server !== manifest.server && (identity.sessionId === named || identity.sessionId === reported);
}

/** An original create cannot have superseded a restart of its own session. A partial view cannot prove completion. */
export function restartPending(identity: RexIdentity | undefined, manifest: LaunchManifest): boolean {
  return identity?.originInstanceId !== undefined && manifest.restarts === identity.sessionId;
}

/** Recheck the latest pending restart before planning any input, even if adoption could not run. */
function earlierRestart(project: string, identity: RexIdentity, recordedId: string | undefined, cliFor: AdoptDeps["cliFor"]) {
  for (const manifest of listLaunchManifests(project).reverse()) {
    if (manifest.backend !== "rex" || !manifest.restarts || manifest.launchId === recordedId) continue;
    const { launchId, server } = manifest;
    const name = manifest.paneOrder[0];
    const lookup: BlockSessionLookup = id => server ? resolveBlockSession(cliFor(server), id) : undefined;
    const root = name === undefined ? "malformed" : readPaneFile(launchArtifactPaths(project, launchId).pane(name).file, lookup);
    const reported = typeof root === "object" ? root.sessionId : undefined;
    if (identity.sessionId !== manifest.restarts && identity.sessionId !== manifest.session && identity.sessionId !== reported) continue;
    if (conflictsWithSession(identity, manifest, root)) return { launchId, conflict: true };
    if (launchLiveness(project, launchId) === "alive") return { launchId, conflict: false };
  }
}

/**
 * The sessions that the status records and the launch files name, without those of one project (in any letter case) or
 * of one launch. `paneFiles`: the pane files of launches whose launch file names no session.
 */
function claimedSessions(without: { project?: string; launchId?: string }): { sessions: Set<string>; paneFiles: string[] } {
  const sessions = new Set<string>();
  const paneFiles: string[] = [];
  for (const { name: entry } of listStatusDir()) {
    const [, project, kind] = /^(.+)\.(json|launches)$/.exec(entry) ?? [];
    if (project === undefined || project.toLowerCase() === without.project?.toLowerCase()) continue;
    if (kind === "json") {
      const record = recordOf(readBatchRecord(project, "prepare").file);
      if (record?.rex) sessions.add(record.rex.sessionId);
      continue;
    }
    let names: string[] = [];
    try { names = readdirSync(join(STATUS_DIR, entry)); } catch { /* it names none */ }
    const settled = without.launchId === undefined ? [] : [without.launchId];
    for (const id of launchIdsOf(names, ".json")) {
      const manifest = id === without.launchId ? null : readLaunchManifest(project, id);
      const session = manifest ? launchSession(manifest) : undefined;
      if (session !== undefined) { sessions.add(session); settled.push(id); }
    }
    paneFiles.push(...names.filter((name) => name.includes(".pane.") && !name.endsWith(".tmp") && !settled.some((id) => name.startsWith(id))).map((name) => join(STATUS_DIR, entry, name)));
  }
  return { sessions, paneFiles };
}

/** The sessions that a status record, or a file of another launch, names: each belongs to a workspace that Summon knows. */
function ownedSessions(launchId: string): Set<string> {
  const { sessions, paneFiles } = claimedSessions({ launchId });
  for (const file of paneFiles) {
    const pane = readPaneFile(file);
    if (typeof pane !== "string") sessions.add(pane.sessionId);
  }
  return sessions;
}

const sessionName = ({ sessionId, label }: { sessionId: string; label: string }): string => `${sessionId} "${truncate(escapeControlChars(label), 60)}"`;

/** The most sessions a message names. */
const NAMED_SESSIONS = 5;

/**
 * The listed sessions that can be the workspace of a launch without a confirmed one, the nearest to its start first: no
 * other workspace owns them, and they have the project's name, or were created after the launch started (its session can
 * have another name since). A server that is not on this Mac has another clock, so its times exclude none. A file that
 * cannot be used has no start time: the time it was made stands for it, less the minute in which a launch that lost its
 * answer writes it again (`forgetLauncher`). It can have been written much later, so the sessions that the launch's own
 * pane files name are possible at any time.
 */
function possibleSessions(project: string, launch: UnverifiedLaunch, sessions: readonly { sessionId: string; label: string }[], server: string): string[] {
  const owned = ownedSessions(launch.launchId);
  const unusable = "problem" in launch;
  const made = unusable ? lstatSync(launch.file, { throwIfNoEntry: false }) : undefined;
  const startedAt = unusable ? Math.min(made?.birthtimeMs ?? NaN, made?.mtimeMs ?? NaN) : Date.parse(launch.startedAt);
  const after = (sessionId: string): number => sessionCreatedAt(sessionId) - startedAt;
  const reported = new Set(unusable ? launchFilesOf(project, launch.launchId).filter((file) => basename(file).includes(".pane.")).flatMap((file) => {
    const pane = readPaneFile(file);
    return typeof pane === "string" ? [] : [pane.sessionId];
  }) : []);
  const possible = sessions.filter(({ sessionId, label }) => !owned.has(sessionId)
    && (reported.has(sessionId) || !server.startsWith("unix://") || after(sessionId) >= (unusable ? -60_000 : -1000) || label === (unusable ? project : launch.project)));
  // A session of an id without a time sorts last.
  const distance = (sessionId: string): number => { const ms = reported.has(sessionId) ? -1 : Math.abs(after(sessionId)); return Number.isNaN(ms) ? Infinity : ms; };
  possible.sort((a, b) => distance(a.sessionId) < distance(b.sessionId) ? -1 : 1);
  const named = possible.slice(0, NAMED_SESSIONS).map(sessionName);
  return possible.length > named.length ? [...named, `${possible.length - named.length} more`] : named;
}

/** How to go on from a launch without a confirmed session: what to look at first, and the command that ends it when that can be advised. */
export interface UnverifiedAdvice {
  text: string;
  command?: string;
}

/** Without a receipt, these files can be the only thing keeping a retry from running the root command twice. */
function runningRestartAdvice(project: string, launch: UnverifiedLaunch): UnverifiedAdvice | undefined {
  if ("problem" in launch || !launch.restarts) return undefined;
  const root = launch.paneOrder[0];
  const paths = launchArtifactPaths(project, launch.launchId);
  // A shell claims the setup file before writing its pid, active marker and receipt.
  const age = manifestAgeMs(launch);
  const pending = root !== undefined && (existsSync(paths.paneSetup(root))
    || (age >= 0 && age < INTERRUPTED_LAUNCH_MS && !existsSync(paths.pane(root).file)));
  const alive = launchLiveness(project, launch.launchId) === "alive";
  if (!alive && !pending) return undefined;
  const state = alive ? "is running" : "may still start";
  return { text: `The restart ${state}. Keep these files to prevent a second start. Check the panes in Rex. If the receipt arrives, run summon status --once.` };
}

/**
 * Charter launch-retry F4 and F5 of v2.3.13: removing the files of a launch removes the only trace of its session. So
 * no command is given while its launcher lives, or the `rex` process that a killed launcher left (`orphanedCreate`), and
 * none without the sessions that can be its own. No command either while Rex lists the session that the launch file
 * names: once it is closed, the next read removes the files. `cli` is the launch's server; `needed`: the caller cannot go on without
 * that server anyway, so it waits for one that does not answer. Another server can be gone for good, and must not block
 * the project for ever.
 */
export function unverifiedAdvice(project: string, launch: UnverifiedLaunch, cli: RexCli | undefined, needed: boolean, again: string, unusable = (): string | undefined => unusablePane(project, launch, cli)): UnverifiedAdvice {
  const restart = runningRestartAdvice(project, launch);
  if (restart) return restart;
  const launcher = possibleLauncher(project, launch);
  if (launcher) {
    const who = launcher.named ? `The Summon process that started it (PID ${launcher.pid}) still runs or is suspended, and can still create its session.`
      : `A Summon process that launches [${project}] (PID ${launcher.pid}) still runs or is suspended. It can be the one that started this launch, and still create its session.`;
    return { text: `${who} Let it finish (fg continues it) or end it with kill -9 ${launcher.pid}, then ${again}.` };
  }
  const left = orphanedCreate(project);
  if (left?.launchId === launch.launchId) return { text: `The rex process that it started (PID ${left.pid}) still runs and can still create its session. Wait a few seconds until it ends, then ${again}.` };
  const files = "problem" in launch ? launchFilesOf(project, launch.launchId) : launchFileList(launchArtifactFiles(project, launch.launchId, launch.paneOrder)).filter((file) => existsSync(file));
  const command = `rm -f ${files.map((file) => shellQuote(file)).join(" ")}`;
  if (!cli) return { text: "It names no server, so its sessions could not be listed.", command };
  const listed = listSessions(cli);
  // The pane can finish starting while Rex lists sessions.
  const started = runningRestartAdvice(project, launch);
  if (started) return started;
  if (!listed.ok) {
    const text = `The sessions on ${escapeControlChars(cli.server)} could not be listed (${listed.reason}).`;
    return needed ? { text: `${text} Open the Rex app, then ${again}.` } : { text, command };
  }
  const own = "problem" in launch ? undefined : listed.sessions.find(({ sessionId }) => sessionId === launch.session);
  if (own && !ownedSessions(launch.launchId).has(own.sessionId)) {
    const kill = rexKill(cli.server, own.sessionId);
    const how = unusable() === undefined ? `Wait until its panes have started, or close it with ${kill}` : `Close it with ${kill}`;
    return { text: `Its session in Rex is ${sessionName(own)}. ${how}, then ${again}.` };
  }
  // The launch file names a session that Rex no longer lists: no other one is the workspace.
  const sessions = "problem" in launch || launch.session === undefined || own ? possibleSessions(project, launch, listed.sessions, cli.server) : [];
  return { text: sessions.length > 0 ? `Sessions in Rex that can be its workspace: ${sessions.join(", ")}. If one of them is, close it first with ${rexKill(cli.server, "<session>")}.` : "", command };
}

/** A pane file that cannot confirm the launch, however long its panes run. */
function unusablePane(project: string, launch: UnverifiedLaunch, cli: RexCli | undefined): string | undefined {
  if ("problem" in launch) return undefined;
  const { unreadable, foreign, strayRoot, root } = unusablePanes(project, launch, (blockId) => cli && resolveBlockSession(cli, blockId));
  let name = unreadable[0] ?? foreign[0];
  // The other panes are measured by the root's file, so Rex is asked about that one first.
  if (unreadable.length === 0 && !strayRoot && cli && typeof root === "object" && launchSession(launch) === undefined) {
    const viewed = viewSession(cli, root.sessionId);
    if (viewed.ok && leadsAstray(project, launch, viewed.view)) name = launch.paneOrder[0];
  }
  return name === undefined ? undefined : launchArtifactPaths(project, launch.launchId).pane(name).file;
}

/** What a launch says when an earlier one may have a session that nothing confirms; the command, when there is one, comes last. */
export function unverifiedLaunchRefusal(project: string, launch: UnverifiedLaunch, server: string, cliFor: AdoptDeps["cliFor"]): string {
  const at = "problem" in launch ? server : launch.server;
  const cli = at === undefined ? undefined : cliFor(at);
  const unusable = unusablePane(project, launch, cli);
  const advice = unverifiedAdvice(project, launch, cli, at === server, "retry", () => unusable);
  return [
    "problem" in launch
      ? `Earlier Rex launch ${launch.launchId} of [${project}] cannot be verified: ${escapeControlChars(launch.file)} ${launch.problem}.${launch.fix ? ` ${launch.fix} and retry.` : ""}`
      : `Earlier Rex launch ${launch.launchId} of [${project}] is unconfirmed on ${escapeControlChars(at ?? "an unknown Rex server")}. ${unusable === undefined ? "Wait for startup, run summon status --once and retry after confirmation." : `Summon cannot use its pane file ${escapeControlChars(unusable)}.`}`,
    `Only use summon ${project} --new-window if you accept a possible duplicate.`,
    ...(advice.text ? [advice.text] : []),
    ...(advice.command ? [`If Rex shows no session for it, remove its files and retry: ${advice.command}`] : []),
  ].join(" ");
}

function strandedLine(removal: LaunchRemoval): string | undefined {
  const stranded = strandedTokenNotice(removal);
  return stranded && withRecoveryCommand(`${stranded.sentence}.`, stranded.command);
}

function hostIdOf(view: SessionView, cli: RexCli): string | undefined {
  const fromView = view.windows.flatMap((w) => w.hostIds).find((id) => id !== "");
  if (fromView) return fromView;
  const who = whoamiOf(cli);
  return who.answers ? who.hostId : undefined;
}

function extraSessionNotice(project: string, sessionId: string, { launchId, server }: { launchId: string; server?: string | undefined }): string {
  return `extra Rex session [${project}] ${sessionId} from earlier launch ${launchId}; ${server === undefined ? `rex kill ${sessionId}` : rexKill(server, sessionId)} closes it`;
}

/**
 * Verify every orphan (no mutation), then adopt at most one and remove confirmed-gone launches, under the lock.
 * `reportLeftovers: false` leaves out the notes that `summon clean --orphans` repeats in its review of each
 * launch right after (F12); a fact the review does not check (foreign pane files) is still reported.
 * `forLaunch: true` (the launch path) leaves out what the launch itself makes moot: a live session beside a live
 * record that the record's own `--new-window` launch already announced (`keeps` in its manifest, see `keptSession`;
 * F12), and the note about a record from an older Summon, which the launch replaces (D2). Any other extra session is
 * still reported, and status always says both.
 */
export function adoptOrphans(project: string, deps: AdoptDeps, options: { reportLeftovers?: boolean; forLaunch?: boolean; owns?: LaunchOwnership } = {}): string[] {
  return adoptEarlierLaunches(project, deps, options).map((notice) => notice.text);
}

/** `adoptOrphans` with each notice as an object: a status read tells apart what it did (`done`) from what it only found. */
export function adoptEarlierLaunches(project: string, deps: AdoptDeps, options: AdoptOptions = {}): LaunchNotice[] {
  return adoptNotices(project, deps, options).notices;
}

/** A notice of the launch path; `routine` is housekeeping that does not keep the D1 launcher tab open. */
export interface LaunchNotice {
  text: string;
  routine?: true;
  /** It names a change this pass made; no later read says it again. */
  done?: true;
}

interface LaunchEvidence {
  /** A prior create without a verified outcome may still start its panes. */
  pendingCreate?: LaunchManifest;
}

interface AdoptionResult extends LaunchEvidence {
  notices: LaunchNotice[];
  /** A verified workspace of another checkout prevents recovery of an unreadable record. */
  refusal?: string;
}

/** `adoptOrphans` with `forLaunch: true`, each notice marked routine at its source (D1): a gone session's files removed. */
export function adoptOrphansForLaunch(project: string, deps: AdoptDeps, targetDir: string): AdoptionResult {
  return adoptNotices(project, deps, { forLaunch: true, targetDir });
}

/** Notices that are not routine. */
function plain(texts: string[]): LaunchNotice[] {
  return texts.map((text) => ({ text }));
}

function adoptNotices(project: string, deps: AdoptDeps, options: AdoptOptions): AdoptionResult {
  const plan = planAdoption(project, deps, options);
  if (plan.kind === "settled") return plan;
  const result = applyAdoption(project, plan, deps, options);
  return plan.pendingCreate ? { ...result, pendingCreate: plan.pendingCreate } : result;
}

interface AdoptOptions {
  reportLeftovers?: boolean;
  forLaunch?: boolean;
  targetDir?: string;
  /**
   * `summon clean --orphans` (known issue S4 of v2.3.6): only the launches of the project named, never those of a
   * project whose name differs only in letter case (`launchOwnership`, decided by the command before it adopts or
   * removes anything). A status read leaves this out: it handles every launch in the directory, each under its own name.
   */
  owns?: LaunchOwnership;
}

/**
 * PASS 1 of late adoption (R2 K1): what it would do, read and decided without writing. `settled` holds the notices of
 * a call that adopts and removes nothing (an older record, a launch that could not be verified, nothing to do); a
 * `plan` holds the decisions PASS 2 (`applyAdoption`) carries out under the lock, against the generation read here.
 */
export type AdoptionPlan = LaunchEvidence & (
  | { kind: "settled"; notices: LaunchNotice[] }
  | { kind: "plan"; file: RecordFile; gen: string | null; decisions: Decision[] });

/**
 * PASS 1 (R2 K1): verify every orphan and decide its fate. It reads the record, the manifests, the pane files, the
 * launch lock and Rex (`ls`, `session.view`, a block's session, `whoami`), and writes nothing: no record, no file, no
 * Rex change. Its only state is the `deps` the caller passes (a shared listing included), so a read that must not
 * write can call it alone and use `adoptionPreview` on the result.
 */
export function planAdoption(project: string, deps: AdoptDeps, options: AdoptOptions = {}): AdoptionPlan {
  const reportLeftovers = options.reportLeftovers ?? true;
  const file = readRecordFile(project);
  const current = recordOf(file);
  if (current && !current.launchId && !options.forLaunch) return { kind: "settled", notices: plain([`${project} has a record from an older Summon; run summon ${project} to replace it`]) };
  const gen = current?.launchId ?? null;
  // One `ls` per server for the whole call, the current record included (PE-L1).
  const listings = deps.listings ?? sessionListings();
  const allManifests = listLaunchManifests(project);
  const currentManifest = gen ? allManifests.find((manifest) => manifest.launchId === gen) : undefined;
  const identity = current?.rex;
  const pendingPrevious = current?.rex && current.pendingPredecessor;
  // The project's own directory, read only when a launch here spells the name in another letter case.
  let directory: { path: string | undefined } | undefined;
  const directoryOf = (): string | undefined => (directory ??= { path: options.targetDir ?? ownDirectory(project, current) }).path;
  const considered = options.owns ? allManifests.filter(options.owns) : allManifests;
  const earlier = considered.filter(m => m.launchId !== gen && m.launchId !== pendingPrevious?.launchId && m.backend === "rex");
  const manifests = earlier.filter((m): m is LaunchManifest & { server: string } => m.server !== undefined);
  // Only a launch needs this evidence. A failed PASS 1 can suppress even a verified adoption.
  const pending = options.forLaunch ? new Set(earlier.filter(m => !m.restarts && earlierLaunchOwner(project, m, directoryOf) === project)) : undefined;
  const evidence = (): LaunchEvidence => {
    const pendingCreate = pending?.values().next().value;
    return pendingCreate ? { pendingCreate } : {};
  };
  const settled = (notices: LaunchNotice[]): AdoptionPlan => ({ kind: "settled", notices, ...evidence() });
  if (current && !current.launchId) return settled([]);
  // Retry any private setup files that the adoption of an interrupted restart left. Before v2.3.12 its record had no block for those panes.
  const unmapped = identity && current && unverifiedPanes(current) > 0 && currentManifest?.backend === "rex"
    && currentManifest.restarts === identity.sessionId && currentManifest.server === identity.server
    ? currentManifest.paneOrder.filter((name) => !identity.blocks.some((block) => block.name === name))
      .map(launchArtifactPaths(project, currentManifest.launchId).paneSetup).filter(existsSync)
    : [];
  const pendingSetups = [...new Set([...unmapped, ...pendingSetupFiles(current)])];
  if (!pendingPrevious && manifests.length === 0 && pendingSetups.length === 0) return settled([]);
  const announced = new Set(options.forLaunch ? currentManifest?.keeps ?? [] : []);

  // PASS 1: the current record.
  let live = false;
  /** D6: the current record's Rex session, and whether Rex restored it after a server restart (R3). */
  let recorded: { sessionId: string; server: string; restored: boolean } | undefined;
  if (current) {
    if (current.backend === "rex") {
      // A Rex record whose identity was discarded cannot be verified (and must never reach the Ghostty resolver, which reads Rex records through this function).
      if (!current.rex) return settled(plain([`${project} record has no Rex identity; nothing adopted or removed`]));
      const cli = deps.cliFor(current.rex.server);
      // A live record that one listing lacks would be replaced by the launch adopted below: it is listed once more.
      const state = recordedSessionState(cli, current, project, listingAfterRead(listings, cli, current.rex.sessionId), deps);
      if (state.state === "unknown") return settled(plain([`${project} could not be verified on ${current.rex.server}: ${state.reason ?? "unknown"}; nothing adopted or removed`]));
      // A remaining block may belong to an unmapped pane. No adoption path can replace this record yet.
      live = isLiveState(state.state) || hasUnverifiedLiveBlocks(current, state.reason);
      recorded = { sessionId: current.rex.sessionId, server: current.rex.server, restored: state.state === "restored" };
    } else {
      const state = deps.ghosttyState(project);
      if (state === "unknown") return settled(plain([`${project} could not be verified; nothing adopted or removed`]));
      live = isLiveState(state);
    }
  }

  // PASS 1: every other launch.
  const decisions: Decision[] = pendingSetups.length ? [{ kind: "remove-setups", files: pendingSetups }] : [];
  if (pendingPrevious) decisions.unshift({ kind: "remove", manifest: pendingPrevious, restarted: true });
  const unknowns: string[] = [];
  // `repeated`: the `clean --orphans` review says the same about this launch, so `reportLeftovers: false` drops it.
  const report = (notice: string, repeated = true): void => { if (reportLeftovers || !repeated) decisions.push({ kind: "report", notice }); };
  const lock = deps.ownsLock ? (): LaunchLockHold => ({ kind: "free" }) : launchLockOnce(project, deps.lastSleep, deps.totalSleep);
  // Charter F1 (v2.3.5): whether a launch published its record since PASS 1 read it. Read once, only after the lock read
  // free: a launch that held the lock when the manifests were listed has then published (or failed).
  let movedSinceRead: boolean | undefined;
  const publishedSinceRead = (): boolean => (movedSinceRead ??= (recordOf(readRecordFile(project))?.launchId ?? null) !== gen);
  for (const manifest of manifests) {
    const id = manifest.launchId;
    const ownerName = earlierLaunchOwner(project, manifest, directoryOf);
    const rootName = manifest.paneOrder[0];
    const paths = launchArtifactPaths(project, id);
    const lookup: BlockSessionLookup = (blockId) => resolveBlockSession(deps.cliFor(manifest.server), blockId);
    const root = rootName === undefined ? "malformed" : readPaneFile(paths.pane(rootName).file, lookup);
    if (conflictsWithSession(identity, manifest, root)) {
      if (typeof root === "object" && manifest.restarts && manifest.restarts !== root.sessionId) {
        report(`earlier launch ${id} of ${ownerName} has pane files that do not belong to its session (${rootName}); ${cleanHint(ownerName)}`);
      } else report(`earlier launch ${id} of ${ownerName}: the server or session does not match the recorded restart; left in place`);
      continue;
    }
    if (root === "unresolved") { unknowns.push(`earlier launch ${id} of ${ownerName} could not be verified on ${manifest.server}: the root block could not be resolved; nothing adopted or removed`); continue; }
    // Charter finding apps-names F1 (v2.3.7): another command removed this launch after its manifest was listed here. A
    // removal takes the manifest before the root pane's file (`removeLaunchFileSet`), so a root file that is gone
    // together with the manifest is a removed launch, never one that did not confirm its session: nothing to say.
    if (root === "absent" && !existsSync(paths.manifest)) { pending?.delete(manifest); continue; }
    const mapping = typeof root === "string" ? undefined : readPaneMapping(manifest, root, lookup);
    // WB L2: while a launch of the project holds its lock, a launch without a confirmed session may be that one.
    const restartingRecorded = recorded?.restored && manifest.restarts === recorded.sessionId && manifest.server === recorded.server;
    if (root === "absent" && restartingRecorded && options.forLaunch) continue;
    const unusable = unusablePanes(project, manifest, () => typeof root === "object" ? root.sessionId : undefined);
    const sessionUnconfirmed = mapping === undefined || mapping.malformed.length > 0 || unusable.strayRoot;
    const hold = sessionUnconfirmed || restartingRecorded ? lock() : undefined;
    if (hold && hold.kind !== "free") { report(`earlier launch ${id} of ${ownerName}: ${leftForLock(project, hold)}`); continue; }
    // The launch file names the session: once that is gone, a root pane that never answered, or whose block closed with it, has nothing left.
    const named = launchSession(manifest);
    if ((root === "absent" || root === "block-gone") && isKindId(named, "session") && earlierSessionFate(project, listings, deps.cliFor(manifest.server), named, lock).kind === "gone") { pending?.delete(manifest); decisions.push({ kind: "remove", manifest }); continue; }
    if (root === "block-gone") { report(closedRootNotice(ownerName, id)); continue; }
    if (root === "absent" && neverCreated(project, manifest, recorded?.sessionId, listings, () => deps.cliFor(manifest.server))) { pending?.delete(manifest); decisions.push({ kind: "remove", manifest, uncreated: true }); continue; }
    if (root === "absent") { report(`earlier launch ${id} of ${ownerName} never confirmed its session; ${cleanHint(ownerName)}`); continue; }
    if (root === "malformed" || mapping === undefined || mapping.malformed.length > 0) { report(`earlier launch ${id} of ${ownerName} left an unreadable pane file (${unusable.unreadable.join(", ") || "root"}); ${cleanHint(ownerName)}`); continue; }
    if (unusable.strayRoot) { report(`earlier launch ${id} of ${ownerName} has pane files that do not belong to its session (${unusable.foreign.join(", ")}); ${cleanHint(ownerName)}`); continue; }
    const cli = deps.cliFor(manifest.server);
    const fate = earlierSessionFate(project, listings, cli, root.sessionId, lock);
    if (fate.kind === "unlisted" || fate.kind === "unreadable") { unknowns.push(`earlier launch ${id} could not be verified on ${manifest.server}: ${fate.reason}; nothing adopted or removed`); continue; }
    // A launch in progress may own the session: its files stay until a later read (BE-M1). An unreadable lock keeps
    // them too, and says so: no later read removes them until the lock is fixed (R2 K5).
    if (fate.kind === "in-progress") { if (fate.hold.kind === "unreadable") report(`earlier launch ${id} of ${ownerName}: ${leftForLock(project, fate.hold)}`); continue; }
    if (fate.kind === "gone") { pending?.delete(manifest); decisions.push({ kind: "remove", manifest }); continue; }
    if (rootName !== undefined && leadsAstray(project, manifest, fate.view)) {
      const owner = lock();
      report(owner.kind === "free" ? `earlier launch ${id} of ${ownerName} has pane files that do not belong to its session (${rootName}); ${cleanHint(ownerName)}` : `earlier launch ${id} of ${ownerName}: ${leftForLock(project, owner)}`);
      continue;
    }
    if (mapping.foreign.length > 0) { report(`earlier launch ${id} of ${ownerName} has pane files that do not belong to its session (${mapping.foreign.join(", ")}); ${cleanHint(ownerName)}`, false); continue; }
    // D6 (R3): a launch of the recorded session itself is a relaunch of it. Interrupted before it published (the
    // record still reads restored), it is adopted; once a later launch of that session is the record, its files are left over.
    const sameSession = recorded?.sessionId === root.sessionId && recorded.server === manifest.server;
    if (sameSession && recorded?.restored === false) {
      if (restartPending(identity, manifest)) report(`earlier launch ${id} of ${ownerName}: restart not verified; left in place. Retry with summon status --once`);
      else decisions.push({ kind: "remove", manifest, restarted: true });
      continue;
    }
    // Its root is not running: the restart ended before all its files were written, or Rex restarted once more. An
    // adoption would record only the panes that have a receipt; the current record names them all and still reads restored.
    if (sameSession && rootName !== undefined && launchRestored(project, id, rootName)) { decisions.push({ kind: "remove", manifest, unfinished: true }); continue; }
    if (!sameSession && live) {
      pending?.delete(manifest);
      if (announced.has(id)) continue;
      // Charter F1 (v2.3.5): a --new-window launch owns a live session before it publishes its record, and holds the
      // launch lock until then. While the lock is held, or the record moved since it was read, `rex kill` could end the
      // workspace being started: say nothing; the next read decides. An unreadable lock is named, as elsewhere (R2 K5).
      const owner = lock();
      if (owner.kind === "unreadable") report(`earlier launch ${id} of ${ownerName}: ${leftForLock(project, owner)}`);
      else if (owner.kind === "free" && !publishedSinceRead()) report(extraSessionNotice(ownerName, root.sessionId, manifest));
      continue;
    }
    const window = windowFor(fate.view, project, root.blockId);
    if (!window) { report(`earlier launch ${id} of ${ownerName} left an empty Rex session ${root.sessionId}; ${rexKill(manifest.server, root.sessionId)} closes it`); continue; }
    const hostId = hostIdOf(fate.view, cli);
    if (!hostId) { unknowns.push(`earlier launch ${id} could not be verified on ${manifest.server}: no host id; nothing adopted or removed`); continue; }
    // An interrupted relaunch: the record it replaces names the block of each pane that did not restart, and without
    // them the next restart would leave those panes out (F5 of the v2.3.12 charter).
    const blocks = new Map(mapping.blocks);
    const inSession = viewBlockIds(fate.view);
    if (sameSession) for (const { name, blockId } of current?.rex?.blocks ?? []) if (!blocks.has(name) && inSession.has(blockId)) blocks.set(name, blockId);
    const record: WorkspaceStatus = {
      project: ownerName,
      directory: manifest.directory,
      pid: process.pid,
      startedAt: manifest.startedAt,
      layout: manifest.layout,
      panes: [...manifest.panes],
      source: "summon",
      version: 1,
      launchId: id,
      backend: "rex",
      rex: { server: manifest.server, hostId, sessionId: root.sessionId, windowId: window.windowId, rootBlockId: root.blockId, blocks: blockIdentities(manifest, blocks) },
    };
    // The background panes the launch meant to minimize (D9): the ones whose block its own files prove, and the ones it cannot name yet.
    const minimize: MinimizeTarget[] = [];
    const unconfirmed: string[] = [];
    for (const name of manifest.minimize ?? []) {
      const pane = mapping.blocks.get(name);
      if (pane) minimize.push({ name, blockId: pane });
      else unconfirmed.push(name);
    }
    // An interrupted relaunch: a pane whose setup file is still there never ran its line, and one its manifest names never had a line.
    const notRestarted = sameSession ? manifest.paneOrder.filter((name) => !mapping.blocks.has(name) && (manifest.notRestarted?.includes(name) || existsSync(paths.paneSetup(name)))) : [];
    const previousManifest = currentManifest?.backend === "rex" ? currentManifest : null;
    const previous = sameSession && recorded?.restored && current?.rex ? predecessorFiles(project, current, previousManifest) : undefined;
    if (previous && current?.rex && needsPredecessor(current, previousManifest)) record.pendingPredecessor = previous;
    if (notRestarted.length > 0) record.pendingSetups = notRestarted;
    const owner = lock();
    // Its session is proven: a launch that is not comes first when a refusal names one.
    if (pending?.delete(manifest)) pending.add(manifest);
    decisions.push({ kind: "adopt", manifest, record, ...(previous ? { previous } : {}), sessionId: root.sessionId, server: manifest.server, minimize, unconfirmed, ...(notRestarted.length > 0 ? { notRestarted } : {}), ...(owner.kind !== "free" ? { hold: owner } : {}) });
  }

  const reports = decisions.filter((d): d is Extract<Decision, { kind: "report" }> => d.kind === "report").map((d) => d.notice);
  if (unknowns.length > 0) return settled(plain([...unknowns, ...reports]));
  // The forecast has no creation stamp of its own. Check the original before handing it to a reader or a launch.
  if (identity?.originInstanceId !== undefined && !isDeepStrictEqual(readStatusRecord(project), current)) {
    return settled(plain([`${project} changed during verification. Retry with summon status --once`]));
  }
  return { kind: "plan", file, gen, decisions, ...evidence() };
}

/** Prefer the oldest live orphan of the requested checkout. A launch may repair an unreadable record only for that checkout. */
function chooseAdoption(plan: Extract<AdoptionPlan, { kind: "plan" }>, targetDir?: string): { chosen?: AdoptDecision; refusal?: string } {
  const adopts = plan.decisions.filter((d): d is AdoptDecision => d.kind === "adopt");
  const oldest = adopts[0];
  if (oldest && targetDir !== undefined) {
    const match = adopts.find((d) => sameProjectDirectory(d.manifest.directory, targetDir));
    if (match) return { chosen: match };
    if (plan.file.kind === "unreadable") return { refusal: workspaceDirectoryConflict(oldest.manifest.project, oldest.manifest.directory, targetDir) };
  }
  return { chosen: oldest };
}

/**
 * The record a read would adopt: the oldest live orphan. A read never recovers an unreadable file; only a launch of the
 * matching checkout does, and its forecast is `previewAdoptionForLaunch` (V9).
 */
export function adoptionPreview(plan: AdoptionPlan): WorkspaceStatus | undefined {
  if (plan.kind === "settled" || plan.file.kind === "unreadable") return undefined;
  return chooseAdoption(plan).chosen?.record;
}

/** The launches whose files a reconciling read would remove, for a read that writes nothing. */
export function adoptionRemovals(plan: AdoptionPlan): string[] {
  if (plan.kind === "settled" || plan.file.kind === "unreadable") return [];
  return plan.decisions.flatMap((decision) => decision.kind === "remove" ? [decision.manifest.launchId] : []);
}

/**
 * The writes of PASS 2, given as steps so that the forecast of a dry run (R2-S2) walks the plan with the same code and
 * texts as the real pass (`walkAdoption`). `expected` is the record generation the write requires.
 */
interface AdoptionSteps {
  remove(files: LaunchFileSet, expected: ConditionalRecordExpectation, predecessorId?: string): OwnedLaunchRemoval;
  /** A null record only checks the expectation, leaving the current file alone. */
  publish(record: WorkspaceStatus | null, expected: ConditionalRecordExpectation): OwnedRecordOutcome;
  /** The minimize step's notices (D9); called only for an adopted launch with panes to minimize. */
  minimize(decision: AdoptDecision): string[];
}

/** PASS 2: the plan's mutations in startedAt order, each under the lock with the generation PASS 1 read. */
function applyAdoption(project: string, plan: Extract<AdoptionPlan, { kind: "plan" }>, deps: AdoptDeps, options: AdoptOptions): AdoptionResult {
  return walkAdoption(project, plan, options, {
    remove: (files, expected, predecessorId) => removeOwnedLaunchFiles(project, expected, files, predecessorId),
    publish: (record, expected) => withOwnedRecord(project, expected, () => record).outcome,
    minimize: (decision) => {
      deps.progress?.(`Summoning ${project}… minimizing background panes`);
      return minimizePanes(deps.cliFor(decision.server), decision.sessionId, decision.minimize, { onlyTiled: true }).notices;
    },
  });
}

/**
 * PASS 2's walk over the plan, its notices and where it stops, with the writes left to `steps`. R2-S2 D1: once the
 * chosen launch is adopted, the record carries its launch id, so later writes of the same pass expect that id (the
 * adoption's own write is not another launch); a launch that publishes meanwhile still supersedes the pass.
 */
function walkAdoption(project: string, plan: Extract<AdoptionPlan, { kind: "plan" }>, options: AdoptOptions, steps: AdoptionSteps): AdoptionResult {
  const { file, decisions } = plan;
  const reportLeftovers = options.reportLeftovers ?? true;
  const notices: LaunchNotice[] = [];
  const recovering = options.forLaunch && options.targetDir !== undefined && file.kind === "unreadable";
  let expected: ConditionalRecordExpectation = recovering
    ? { unreadable: true }
    : { launchId: plan.gen };
  // Whether this pass already adopted or removed something: a later superseded write then says "nothing more".
  let acted = false;
  // BE-L1: a record file that does not parse refuses every write but a launch's; no other launch is involved.
  const superseded = (): LaunchNotice => ({
    text: file.kind === "unreadable" && !recovering
      ? `${project} ${recordUnreadable(project, file.directory)}; nothing adopted or removed until then`
      : `another launch of ${project} published meanwhile; nothing ${acted ? "more " : ""}adopted or removed`,
  });
  const { chosen, refusal } = chooseAdoption(plan, options.targetDir);
  if (refusal) {
    // A newer record wins even when this pass only intends to refuse a namesake.
    if (steps.publish(null, expected) === "superseded") return { notices: [superseded()] };
    return { notices, refusal };
  }
  function removeEarlier({ manifest, restarted, uncreated, unfinished }: RemoveDecision): boolean {
    const why = restarted ? "Summon restarted its Rex session" : unfinished ? "its restart did not finish" : uncreated ? "it ended before it had a Rex session" : "its Rex session is gone";
    const removal = steps.remove(launchArtifactFiles(project, manifest.launchId, manifest.paneOrder), expected, manifest.launchId);
    if (removal.outcome === "superseded") { notices.push(superseded()); return false; }
    if (removal.recordNotice) {
      acted = true;
      notices.push({ text: removal.recordNotice, done: true });
      return true;
    }
    if (removal.failures.length === 0) {
      acted = true;
      notices.push({ text: `removed the files of earlier launch ${manifest.launchId} (${why})`, routine: true, done: true });
    } else {
      notices.push({ text: `could not remove the files of earlier launch ${manifest.launchId} (${why}): ${strandedLine(removal) ?? `${removal.failures[0]}; ${cleanHint(project)}`}` });
    }
    return true;
  }
  function removeSetups(files: string[]): boolean {
    const removal = steps.remove({ liveness: files, panes: [] }, expected);
    if (removal.outcome === "superseded") { notices.push(superseded()); return false; }
    if (removal.failures.length) notices.push({ text: `could not remove the setup files of the interrupted restart: ${removal.failures[0]}; summon status retries the cleanup` });
    else acted = true;
    return true;
  }
  for (const decision of decisions) {
    if (decision.kind === "report") { notices.push({ text: decision.notice }); continue; }
    if (decision.kind === "remove-setups") { if (!removeSetups(decision.files)) return { notices }; continue; }
    if (decision.kind === "remove") { if (!removeEarlier(decision)) return { notices }; continue; }
    if (decision !== chosen) {
      // Charter F1: while a launch may own the session (the lock was not free), no `rex kill` advice.
      if (!reportLeftovers) continue;
      if (decision.hold?.kind === "unreadable") notices.push({ text: `earlier launch ${decision.manifest.launchId} of ${decision.record.project}: ${leftForLock(project, decision.hold)}` });
      else if (!decision.hold) notices.push({ text: extraSessionNotice(decision.record.project, decision.sessionId, decision.manifest) });
      continue;
    }
    if (steps.publish(decision.record, expected) === "superseded") { notices.push(superseded()); return { notices }; }
    expected = { launchId: decision.manifest.launchId };
    acted = true;
    // The project that owns the launch, which the name typed may only resemble (known issue S4 of v2.3.6).
    notices.push({ text: `adopted earlier launch ${decision.manifest.launchId} of ${decision.record.project} (Rex session ${decision.sessionId})`, done: true });
    if (decision.notRestarted) {
      notices.push({ text: `its restart was interrupted: ${decision.notRestarted.join(", ")} did not restart; summon ${project} --new-window starts the full layout`, done: true });
      if (!removeSetups(decision.notRestarted.map(launchArtifactPaths(project, decision.manifest.launchId).paneSetup))) return { notices };
    }
    if (decision.previous && !removeEarlier({ kind: "remove", manifest: decision.previous, restarted: true })) return { notices };
    // A launch whose answer was lost left its background panes tiled: finish the job once. A pane that floats already is left alone (D9).
    notices.push(...plain(decision.unconfirmed.map((name) => `pane ${name} stays in the layout as a normal split (its block was not confirmed)`)));
    if (decision.minimize.length > 0) notices.push(...plain(steps.minimize(decision)));
  }
  return { notices };
}

// --- Showing a recorded workspace (P2 switch, `summon session`) ---

export type ShowResult = { shown: true; clientId: string } | { shown: false; reason: string };

/**
 * Select the recorded session in an app client chosen as at creation (P7: the caller's attached
 * app when `callerSession` names one, else the newest, with the same notice when several are
 * connected); for a partial workspace focus the first live pane first.
 */
export function showWorkspace(cli: RexCli, record: RexWorkspaceStatus, liveBlocks: string[] = [], callerSession?: string): ShowResult {
  const identity = record.rex;
  const pick = pickAppClient(cli, callerSession);
  if (pick.kind !== "chosen") return { shown: false, reason: appUnavailable(pick, record.project) };
  const firstLive = identity.blocks.find((b) => liveBlocks.includes(b.name));
  if (firstLive && !liveBlocks.includes(identity.blocks[0]?.name ?? "")) {
    const focused = cli.call("focus", ["focus", "-s", identity.sessionId, firstLive.blockId]);
    if (!focused.ok) note(`could not focus pane ${firstLive.name} (${focused.reason})`);
  }
  const shown = showInApp(cli, pick.choice, identity.sessionId, identity.windowId);
  if (!shown.ok) return { shown: false, reason: shown.reason };
  if (shown.choice.others.length > 0) note(multipleAppsNotice(shown.choice, shown.refused));
  return { shown: true, clientId: shown.choice.chosen.clientId };
}

function hasUnverifiedLiveBlocks(record: WorkspaceStatus, reason: string | undefined): boolean {
  return reason === NO_LIVE_PANES && unverifiedPanes(record) > 0;
}

/** The P2 decision; `relaunch` (D6) is the Rex backend's own: it carries what the decision found, and the port sees `proceed`. */
export type SwitchDecision = import("../port.js").LaunchDecision | { kind: "relaunch"; target: RelaunchTarget };

export interface SwitchDeps {
  targetDir: string;
  cliFor: (server: string) => RexCli;
  /** Session or block selector of the calling Rex terminal (P7). */
  callerSession?: string | undefined;
  /** The launch's shared listings (PE-L1). */
  listings?: SessionListings | undefined;
  /**
   * R2 K2: decide as a real run does, read-only: pane files found since adoption are applied to a copy, and a switch is
   * returned with its preview instead of focusing or selecting anything.
   */
  dryRun?: boolean;
  /** R2-S2, dry run only: the record late adoption would publish (`previewAdoptionForLaunch`); the decision is taken on it. */
  record?: WorkspaceStatus | undefined;
  /** Called while the decision waits for restored shells that are still starting. */
  onShellWait?: (() => void) | undefined;
}

/** What a launch's late adoption would report and publish (R2-S2), decided without a write. */
export interface AdoptionForecast extends LaunchEvidence {
  refusal?: string;
  /** The texts `adoptOrphansForLaunch` would print, in its order. */
  notices: string[];
  /** The record it would publish; none when it adopts nothing. */
  record?: WorkspaceStatus;
}

/** R2-S2: a notice a real run prints, as a dry run shows it. */
export function realRunReports(text: string): void {
  if (!alreadyForecast(text)) note(`a real run reports: ${text}`);
}

/**
 * R2-S2: `adoptOrphansForLaunch` forecast read-only, for a launch dry run. PASS 1 (`planAdoption`) runs as in the real
 * launch, with the same reads; PASS 2 is walked by the same code (`walkAdoption`) with steps that write nothing and
 * succeed as the plan expects (a removal's file failure and the minimize step's answers cannot be known without the
 * writes; the minimize step is never sent).
 */
export function previewAdoptionForLaunch(project: string, deps: AdoptDeps, targetDir: string): AdoptionForecast {
  const options: AdoptOptions = { forLaunch: true, targetDir };
  const { notices, ...rest } = forecastAdoption(project, planAdoption(project, deps, options), options);
  return { ...rest, notices: notices.map((notice) => notice.text) };
}

/** PASS 2 of a plan without its writes: what a reconciling read or a launch would say and publish. */
export function forecastAdoption(project: string, plan: AdoptionPlan, options: AdoptOptions = {}): Omit<AdoptionForecast, "notices"> & { notices: LaunchNotice[] } {
  if (plan.kind === "settled") return { notices: plan.notices, ...(plan.pendingCreate ? { pendingCreate: plan.pendingCreate } : {}) };
  let record: WorkspaceStatus | null = null;
  const result = walkAdoption(project, plan, options, {
    remove: () => ({ outcome: "removed", failures: [] }),
    publish: (next) => {
      record = next;
      return next ? "written" : "unchanged";
    },
    minimize: () => [],
  });
  return { ...result, ...(plan.pendingCreate ? { pendingCreate: plan.pendingCreate } : {}), ...(record ? { record } : {}) };
}

/**
 * Plan P2: a live recorded Rex workspace is shown instead of created, unless --new-window asks
 * for a fresh one. A Rex record that cannot be verified (identity discarded by the parser, or the
 * server not answering) is `unknown` and refuses an ordinary launch (P10); --new-window stays the
 * explicit way to replace it.
 */
export function maybeSwitchToExisting(project: string, newWindow: boolean, deps: SwitchDeps): SwitchDecision {
  let record = (deps.dryRun ? deps.record : undefined) ?? readStatusRecord(project);
  if (!record || record.backend !== "rex") return { kind: "proceed" };
  const sameDirectory = sameProjectDirectory(record.directory, deps.targetDir);
  if (sameDirectory && newWindow) return { kind: "proceed" };
  // The project that owns the record, which the name typed may only resemble: as `open`, `inspect` and `clean` name it.
  const { project: owner, directory } = record;
  const conflict = () => workspaceDirectoryConflict(owner, directory, deps.targetDir);
  if (!record.rex) {
    return { kind: "refused", reason: sameDirectory ? `${project} is recorded in Rex but ${rexIdentityMissing(project)}` : conflict() };
  }
  let identity = record.rex;
  if (sameDirectory) {
    const lookup = (blockId: string) => resolveBlockSession(deps.cliFor(identity.server), blockId);
    if (deps.dryRun) {
      // R2 K2: the pane files a real run would record, applied to a copy.
      const { notices, additions } = paneMappingAdditions(record, lookup);
      for (const line of notices) realRunReports(line);
      identity = { ...identity, blocks: [...identity.blocks, ...additions] };
    } else {
      const refreshed = refreshPaneMapping(record, lookup);
      for (const line of refreshed.notices) note(line);
      if (refreshed.changed) {
        const latest = readStatusRecord(project);
        if (!latest?.rex || latest.launchId !== record.launchId) return { kind: "refused", reason: `Workspace [${project}] changed while its panes were read. Retry the launch.` };
        record = latest;
        identity = latest.rex;
      }
    }
  }
  const cli = deps.cliFor(identity.server);
  // Another launch can publish this record after adoption first listed the server.
  const listed = deps.listings && listingAfterRead(deps.listings, cli, identity.sessionId);
  const state = recordedSessionState(cli, { rex: identity, launchId: record.launchId }, project, listed);
  if (identity.originInstanceId !== undefined && !isDeepStrictEqual(readStatusRecord(project), record)) {
    return { kind: "refused", reason: `Workspace [${project}] changed while Rex was answering. Retry the launch.` };
  }
  if (state.state === "unknown") return { kind: "refused", reason: `${project} is recorded in Rex but could not be verified on ${identity.server}: ${state.reason ?? "unknown"}. Open the Rex app and retry, or run summon doctor.` };
  if (state.state === "stopped" && (sameDirectory || !hasUnverifiedLiveBlocks(record, state.reason))) return { kind: "proceed" };
  if (!sameDirectory) return { kind: "refused", reason: conflict() };
  // D6 (R5, R6): a restored session is restarted in place, never replaced; a root pane that runs a program refuses.
  if (state.state === "restored") {
    const restart = earlierRestart(project, identity, record.launchId, deps.cliFor);
    if (restart?.conflict) return { kind: "refused", reason: `Restart ${restart.launchId} has conflicting server or session information. Check the panes in Rex, or run summon ${project} --new-window.` };
    if (!restart) {
      const planned = planRelaunch(cli, { ...record, rex: identity }, state.liveBlocks, undefined, { ...realPaneWait, onWait: deps.onShellWait });
      if (!planned.ok) return { kind: "refused", reason: planned.reason };
      return { kind: "relaunch", target: planned.target };
    }
    const message = `its restart ${restart.launchId} is running but not adopted yet; summon status retries the adoption`;
    if (deps.dryRun) realRunReports(message);
    else note(message);
  }
  // The switch starts nothing in the panes that are gone (D4 of the v2.3.11 charter on 826130b).
  if (state.state === "partial") {
    const message = `the root pane of ${project} is closed; summon ${project} --new-window starts the full layout`;
    if (deps.dryRun) realRunReports(message);
    else note(message, { routine: true });
  }
  // R2 K2: a dry run shows, focuses and selects nothing; the launcher prints the preview. R2-S2: it lists the app
  // clients as the real show does (a read), so it previews the real outcome when none is connected.
  if (deps.dryRun) {
    const preview = [`-- Server: ${identity.server}`, `-- Session: ${identity.sessionId} (use --new-window for a fresh one)`];
    const pick = pickAppClient(cli, deps.callerSession);
    if (pick.kind !== "chosen") return { kind: "unshown", preview: [...preview, `-- Not shown: ${appUnavailable(pick, project)}, or run summon open ${project}`] };
    const { choice } = pick;
    if (choice.others.length > 0) realRunReports(multipleAppsNotice(choice));
    return { kind: "switched", preview };
  }
  const shown = showWorkspace(cli, { ...record, rex: identity }, state.liveBlocks, deps.callerSession);
  // D1: the switch line is routine (the launcher tab may close); the failure below is for the user to read.
  if (!shown.shown) {
    err(`Workspace [${project}] is already running in Rex but could not be shown (${shown.reason}); run summon open ${project}`);
    return { kind: "unshown" };
  }
  err(`Workspace [${project}] is already running in Rex; switched to it (use --new-window for a fresh one)`, { routine: true });
  return { kind: "switched" };
}

/**
 * `--new-window` beside a live recorded session (F12): the earlier session stays open and later launches
 * switch to the new one. Said once, after that launch; `keeps` (the earlier launch and those it had
 * announced) goes into the new manifest so a later launch does not repeat it.
 */
export function keptSession(project: string, cliFor: (server: string) => RexCli, listings?: SessionListings): { notice: string; keeps: string[] } | undefined {
  const record = readStatusRecord(project);
  // Only a Rex record carries a Rex identity (AR-L2).
  if (!record?.rex) return;
  const cli = cliFor(record.rex.server);
  const state = recordedSessionState(cli, record, project, listings && listingAfterRead(listings, cli, record.rex.sessionId));
  const root = rootOf(record.rex);
  const unresolved = state.state === "unknown" && root && state.liveBlocks.includes(root.name);
  if (!isLiveState(state.state) && !unresolved) return;
  const id = record.rex.sessionId;
  const keeps = record.launchId ? [record.launchId, ...(readLaunchManifest(project, record.launchId)?.keeps ?? [])] : [];
  if (unresolved) return { notice: `the earlier [${project}] session ${id} stays open. Summon could not verify its commands. Check the panes in Rex.`, keeps };
  return { notice: `the earlier [${project}] session ${id} stays open; summon ${project} now switches to this one, and ${rexKill(cli.server, id)} closes the earlier one`, keeps };
}

/** Show a project's recorded Rex workspace (used by `summon session` to return to the first project). */
export function showRecordedWorkspace(project: string, binary: string, callerSession?: string): ShowResult {
  const record = readStatusRecord(project);
  if (!record?.rex) return { shown: false, reason: `${project} has no Rex record` };
  return showWorkspace(createRexCli(binary, record.rex.server), record, [], callerSession);
}
