/**
 * The Rex half of a status read (AR-M1, moved from status.ts): a Rex record's state through `recordedSessionState` (never a
 * sidecar), late adoption and the other reconciling steps when the read asks for them, and the shared pre-flight of
 * the Rex workspace commands. The generic reader (status.ts) reaches it through the record port.
 */
import { accessSync, constants, lstatSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { MAX_STATE_FILE_BYTES } from "../../utils.js";
import { launchArtifactPaths, listLaunchManifests } from "../../launch-identity.js";
import type { LaunchManifest } from "../../launch-identity.js";
import { batchStatus, batchable } from "./status-batch.js";
import type { BatchObservation } from "./status-batch.js";
import { createRexCli, discoverRex } from "./cli.js";
import type { RexCli } from "./cli.js";
import { checkRestored, SESSION_GONE, NO_LIVE_PANES, listingAfterRead, programFields, programStatusOf, recordedSessionState, sessionListings } from "./status.js";
import type { ProgramStatus, RexSessionState, SessionListings } from "./status.js";
import { rootOf, type RexIdentity } from "./types.js";
import { ENDED_OUTSIDE, endsLaunch, needsReconciliation, adoptOnce, reconcileStoppedLaunch, refreshUnverifiedPanes } from "./reconcile.js";
import type { EndBudget } from "./reconcile.js";
import { launchLockHold, adoptDeps, adoptionPreview, adoptionRemovals, closedRootNotice, earlierLaunchOwner, forecastAdoption, planAdoption, readPaneFile } from "./launch.js";
import { launchFilesUnreachable, liveUptime, ownDirectory, pendingSetupFiles, readStatusRecord, rexIdentityMissing, unknownRow, unverifiedMessage, unverifiedPanes } from "../../status-record.js";
import type { RexWorkspaceStatus, WorkspaceStatus } from "../../status-record.js";
import type { ResolvedStatus } from "../../status.js";
import type { NativeFailure, StatusCandidate, StatusRead } from "../port.js";

const REX_CLI_MISSING = "rex CLI not found; open the Rex app once or set REX_BIN_DIR.";

function noLongerExistsMessage(project: string, reason: string | undefined): string {
  return `[${project}] no longer exists in Rex (${reason ?? "session gone"}); launch it again with summon ${project}.`;
}

let rexBinaryMemo: string | null | undefined;

/** The `rex` binary, discovered once per process and shared by every row of a read (the location does not move mid-run). */
export function rexBinaryPath(): string | null {
  if (rexBinaryMemo === undefined) rexBinaryMemo = discoverRex().path;
  return rexBinaryMemo;
}

/** Use a `rex` binary already resolved by the parent process (the monitor's child read, PE-H1) instead of looking it up. */
export function seedRexBinaryPath(path: string): void {
  rexBinaryMemo = path;
}

/** The `rex` binary or a failed exit 2 with the install hint (commands only). */
export function requireRexBinary(): string {
  const binary = rexBinaryPath();
  if (binary) return binary;
  process.stderr.write(`summon: error: ${REX_CLI_MISSING}\n`);
  process.exit(2);
}

/** @internal test hook */
export function resetRexBinaryMemo(): void {
  rexBinaryMemo = undefined;
}

/**
 * Per-read Rex state (plan P10 "grouped by server"): each server is listed once per read and each project is adopted
 * at most once; `readAllStatuses` shares one read across its rows, with one Git time for the workspaces it ends.
 */
interface RexReadState {
  listings: SessionListings;
  adopted: Set<string>;
  failedOrigins: Set<string>;
  ending: EndBudget;
}

function rexState(read: StatusRead): RexReadState {
  return read.scratch<RexReadState>("rex", () => ({ listings: sessionListings(), adopted: new Set(), failedOrigins: new Set(), ending: {} }));
}

interface Candidate {
  record: RexWorkspaceStatus;
  manifests: LaunchManifest[];
  receipts: string;
  history: EarlierRoot[];
}

interface EarlierRoot {
  launchId: string;
  file: string;
  bid: string;
  /** The project and directory in the launch's manifest: whose launch a note names (`earlierLaunchOwner`). */
  project: string;
  directory: string;
}

/** The only history we can settle without the adoption planner is a list of
 * block-only receipts whose roots the server later confirms are closed. */
function earlierRoots(record: RexWorkspaceStatus, manifests: LaunchManifest[]): EarlierRoot[] | undefined {
  const history: EarlierRoot[] = [];
  for (const manifest of manifests) {
    if (manifest.restarts !== undefined) return;
    if (manifest.launchId === record.launchId) continue;
    // Its files go once that session is gone (`planAdoption`): a closed root block alone does not settle it.
    if (manifest.session !== undefined) return;
    const root = manifest.paneOrder[0];
    if (!root || manifest.backend !== "rex" || manifest.server !== record.rex.server) return;
    const file = launchArtifactPaths(record.project, manifest.launchId).pane(root).file;
    try {
      if (!lstatSync(file).isFile()) return;
    } catch { return; }
    let bid: string | undefined;
    const pane = readPaneFile(file, id => { bid = id; return undefined; });
    // A selector that is not a full block ID is never sent in a combined read (Rex can answer not_found for it):
    // `prepareRexStatuses` leaves this project to the ordinary reader (`batchable`).
    if (pane !== "unresolved" || !bid) return;
    history.push({ launchId: manifest.launchId, file, bid, project: manifest.project, directory: manifest.directory });
  }
  return history;
}

/** Detect replaced or edited receipts without opening a file that could be a FIFO.
 * The ordinary reader still decides what the markers mean. */
function receiptStamp(record: RexWorkspaceStatus, history: EarlierRoot[]): string | undefined {
  const root = rootOf(record.rex);
  if (!record.launchId || !root) return;
  const paths = launchArtifactPaths(record.project, record.launchId);
  const needsReceipt = record.rex.originInstanceId !== undefined ? paths.pane(root.name).file : undefined;
  const files = [paths.pid, paths.active, paths.paneSetup(root.name), ...record.panes.map(name => paths.pane(name).file), ...history.map(h => h.file)];
  const stamps: string[] = [];
  try {
    if (needsReceipt && !lstatSync(paths.dir).isDirectory()) return;
    for (const path of files) {
      const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
      if (stat && !stat.isFile()) return;
      // Check on entry and revalidation. Only the ordinary reader handles uncertain startup evidence.
      if (needsReceipt) {
        if (!stat && path === needsReceipt) return;
        if (stat && stat.size > MAX_STATE_FILE_BYTES) return;
        if (stat) accessSync(path, constants.R_OK);
      }
      stamps.push(stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}` : "");
    }
  } catch { return; }
  return stamps.join("|");
}

/** Rows that need adoption, mapping repair or cleanup must go through the ordinary reader.
 * Never share a speculative negative with the reconciliation or launch listing cache. */
export function prepareRexStatuses(records: StatusCandidate[], read: StatusRead) {
  // Even an ineligible record lets us detect publication after an ordinary listing.
  const originals = new Map(records.map(({ name, record }) => [name, record]));
  const groups = new Map<string, Candidate[]>();
  const prepared = new Map<string, Candidate & { observation: BatchObservation; cli: RexCli }>();
  for (const { record, warned } of records) {
    if (warned || !record.rex || !record.launchId || record.pendingPredecessor || pendingSetupFiles(record).length > 0 || unverifiedPanes(record) !== 0) continue;
    const { server } = record.rex;
    if (!server.startsWith("unix://")) continue;
    if (launchLockHold(record.project).kind !== "free") continue;
    const manifests = listLaunchManifests(record.project);
    // The preview planner can forecast a different record when an earlier launch exists.
    if (!read.options.reconcile && manifests.some(m => m.launchId !== record.launchId)) continue;
    const history = earlierRoots(record, manifests);
    if (!history) continue;
    // An ID that is not in its full form: this project alone is the ordinary reader's (known issue S4 of v2.3.7).
    if (!batchable({ sid: record.rex.sessionId, bid: record.rex.rootBlockId, history: history.map(h => h.bid) })) continue;
    const receipts = receiptStamp(record, history);
    if (receipts === undefined) continue;
    const group = groups.get(server) ?? [];
    group.push({ record, manifests, receipts, history });
    groups.set(server, group);
  }

  for (const [server, group] of groups) {
    if (group.length < 2) continue;
    const binary = rexBinaryPath();
    if (!binary) break;
    const targets = group.map(({ record: { rex }, history }) => ({
      sid: rex.sessionId, bid: rex.rootBlockId, history: history.map(h => h.bid),
    }));
    const cli = createRexCli(binary, server);
    // The listing is the ordinary reader's own (`listings.of`), which that reader would take next. A row whose session
    // is missing from it still lists the server again (BE-M1): the listing can predate that row's record. A retry
    // drops it (`forget`), so the ordinary reader lists after the retry.
    const { listings } = rexState(read);
    const observations = batchStatus(cli, targets, { list: (c) => listings.of(c), forget: (c) => listings.forget(c.server) });
    for (const candidate of group) {
      const observation = observations.get(candidate.record.rex.sessionId);
      if (observation) prepared.set(candidate.record.project, { ...candidate, observation, cli });
    }
  }

  return ({ name, record: current, warned }: StatusCandidate): ResolvedStatus | undefined => {
    if (!current.rex) return;
    // Even when the batch failed, another fallback may have listed this server
    // before a replacement session was published. Never end it on that evidence.
    const project = current.project;
    if (!isDeepStrictEqual(current, originals.get(name))) {
      rexState(read).listings.forget(current.rex.server);
      return;
    }
    const saved = prepared.get(project);
    if (!saved || warned || saved.receipts !== receiptStamp(current, saved.history)) return;
    if (!isDeepStrictEqual(saved.manifests, listLaunchManifests(project))) return;
    // batchStatus retained this row only if every one of its historical IDs
    // was confirmed closed. Rebind those answers to the original files.
    for (const { file, bid } of saved.history) {
      if (readPaneFile(file, id => id === bid ? null : undefined) !== "block-gone") return;
    }
    if (launchLockHold(project).kind !== "free") return;
    const { view, program, programFailed } = saved.observation;
    const state = view
      ? checkRestored(saved.cli, view, current, project, rexState(read))
      : { state: "stopped" as const, reason: SESSION_GONE, liveBlocks: [] };
    if (!read.options.reconcile && state.state !== "active") return;
    if (state.state === "stopped" && needsReconciliation(project, current, state.reason === SESSION_GONE)) return;
    // The same note as the ordinary reader prints (`planAdoption`): each launch under the project that owns it.
    let own: { directory: string | undefined } | undefined;
    const ownDirectoryOnce = (): string | undefined => (own ??= { directory: ownDirectory(project, current) }).directory;
    const notices = saved.history.map(h => closedRootNotice(earlierLaunchOwner(project, h, ownDirectoryOnce), h.launchId));
    if (state.state !== "active") return statusRow(current, state, notices);
    const { sessionId, rootBlockId } = current.rex;
    // A read that did not ask for the program status (`ports`, `briefing`) gets none, as from the ordinary reader.
    if (!read.options.programStatus) return statusRow(current, state, notices);
    const report = programFailed ? programStatusOf(saved.cli, sessionId, rootBlockId) : program;
    return statusRow(current, state, notices, report);
  };
}

/**
 * A Rex record's state: late adoption first when the read reconciles (P13), then one generation resolved at a time.
 * A re-read that shows another launch's generation (published while this one was refreshed or reconciled) resolves
 * that generation afresh instead of pairing its record with the state probed for the old one; a second supersession
 * is `unknown`.
 */
export function resolveRexStatus(projectName: string, record: WorkspaceStatus, read: StatusRead, carried: string[] = []): ResolvedStatus {
  // An identity that parseWorkspaceStatus discarded cannot be verified; adoption would read it back through this resolver.
  if (!record.rex) return unknownRow(record, rexIdentityMissing(projectName), carried);
  const binary = rexBinaryPath();
  if (!binary) return unknownRow(record, REX_CLI_MISSING, carried);
  const state = rexState(read);
  let current: WorkspaceStatus = record;
  const notices = [...carried];
  if (read.options.reconcile) {
    // A manifest-only project was already adopted by the discovery pass. Both
    // that record and one adopted below can postdate this read's first listing.
    const wasUnrecorded = state.adopted.has(projectName);
    notices.push(...adoptOnce(projectName, binary, state, read.options.onChange));
    if (notices.length > carried.length) current = readStatusRecord(projectName) ?? record;
    if (current.rex && (wasUnrecorded || current.launchId !== record.launchId || current.rex.sessionId !== record.rex.sessionId)) {
      state.listings.forget(current.rex.server);
    }
  } else {
    // R2 K1: a read that writes nothing resolves the record late adoption would publish, in memory only.
    current = previewOnce(projectName, binary, state, read.options.onChange).record ?? record;
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    // The newer generation belongs to whichever backend launched it.
    if (current.backend !== "rex") return read.resolveRecord(projectName, current, notices);
    const resolved = resolveRexGeneration(projectName, current, binary, read, state, notices);
    if (resolved.kind === "resolved") return resolved.status;
    current = resolved.record;
    // The newer generation's session was created before its record: its server is listed again.
    if (current.rex) state.listings.forget(current.rex.server);
  }
  return unknownRow(current, "the record changed while it was read; retry", notices);
}

type GenerationResult = { kind: "resolved"; status: ResolvedStatus } | { kind: "superseded"; record: WorkspaceStatus };

/**
 * One generation of a Rex record: when the read reconciles, the pane-file refresh for a record with
 * unverified panes (P13 next-read recovery, whatever state the probe then finds); the state probe
 * over that identity; then, when the read reconciles, the end of a stopped launch. Every re-read
 * after a generation-bound write must still carry this generation; otherwise the newer record is
 * handed back unresolved.
 */
function resolveRexGeneration(projectName: string, record: WorkspaceStatus, binary: string, read: StatusRead, state: RexReadState, notices: string[]): GenerationResult {
  let current = record;
  if (read.options.reconcile) {
    const refreshed = refreshUnverifiedPanes(projectName, current, notices, binary);
    if (refreshed.kind === "superseded") return refreshed;
    current = refreshed.record;
  }
  const identity = current.rex;
  if (!identity) return { kind: "resolved", status: unknownRow(current, rexIdentityMissing(projectName), notices) };
  const cli = createRexCli(binary, identity.server);
  // D6: a session Rex restored after a server restart reads `restored` (its launch markers are gone).
  // Nothing is ended or removed on the word of one listing: it can predate this record (F1), or answer without a
  // session that is live (charter slow-retry of v2.3.10). A session that is missing is listed once more.
  const listed = needsReconciliation(projectName, current, true)
    ? listingAfterRead(state.listings, cli, identity.sessionId) : state.listings.of(cli);
  const probed = recordedSessionState(cli, { rex: identity, launchId: current.launchId }, projectName, listed, state);
  // A launch can publish while the instance probe waits. Forecast adoptions have no creation stamp.
  if (identity.originInstanceId !== undefined) {
    const latest = readStatusRecord(projectName);
    if (!latest) return { kind: "resolved", status: unknownRow(current, "the record changed while it was read; retry", notices) };
    if (!isDeepStrictEqual(latest, current)) return { kind: "superseded", record: latest };
  }
  // Blocks remain and a recorded pane is unverified: one of them may be ours, so the launch is not ended here (P13 next-read recovery).
  const unverified = probed.reason === NO_LIVE_PANES ? unverifiedPanes(current) : 0;
  const reason = unverified > 0 ? `${probed.reason}; ${unverified} pane${unverified === 1 ? "" : "s"} unverified` : probed.reason;
  if (read.options.reconcile) {
    const ended = reconcileStoppedLaunch(projectName, current, probed, unverified, notices, read.options.onChange, state.ending);
    if (ended.kind === "superseded") return ended;
    current = ended.record;
  } else if (read.options.onChange && !current.endedAt && endsLaunch(projectName, current, probed, unverified)) {
    read.options.onChange(`${projectName}: ${ENDED_OUTSIDE}`, { routine: true });
  }
  // `active` is exactly "the root block is present" (state table); the program status is read on request only.
  const programStatus = read.options.programStatus && probed.state === "active" ? programStatusOf(cli, identity.sessionId, identity.rootBlockId) : undefined;
  return { kind: "resolved", status: statusRow(current, probed, notices, programStatus, reason) };
}

function statusRow(current: WorkspaceStatus, probed: RexSessionState, notices: string[], programStatus?: ProgramStatus | null, reason = probed.reason): ResolvedStatus {
  const unreachable = probed.state === "active" && current.launchId ? launchFilesUnreachable(current.project) : undefined;
  if (unreachable !== undefined) notices = [...notices, unreachable];
  return {
    ...current,
    state: probed.state,
    uptime: liveUptime(probed.state, current.startedAt),
    ...(reason ? { reason } : {}),
    ...(probed.state === "unknown" ? { cause: "rex" as const } : {}),
    ...(notices.length > 0 ? { notices } : {}),
    liveBlocks: probed.liveBlocks,
    ...programFields(programStatus),
  };
}

/**
 * Launches with a manifest but no record (P13): one late-adoption attempt per project and read. A reconciling read
 * adopts (the reader then reads the published record); one that writes nothing returns the record adoption would
 * publish, in memory only (R2 K1). `attempted` is false without a `rex` binary, so the reader looks for no adopted record.
 */
export function adoptUnrecordedRex(projectName: string, read: StatusRead): { attempted: boolean; notices: string[]; record?: WorkspaceStatus; removes?: string[] } {
  const binary = rexBinaryPath();
  if (!binary) return { attempted: false, notices: [] };
  const state = rexState(read);
  if (read.options.reconcile) return { attempted: true, notices: adoptOnce(projectName, binary, state, read.options.onChange) };
  return { attempted: true, notices: [], ...previewOnce(projectName, binary, state, read.options.onChange) };
}

/**
 * R2 K1: late adoption's decision without its writes, at most once per project and read (the `adopted` set of a
 * reconciling read). The adoption shares the read's listings, so it lists no server the read would not list.
 */
function previewOnce(projectName: string, binary: string, state: RexReadState, onChange: StatusRead["options"]["onChange"]): { record?: WorkspaceStatus; removes?: string[] } {
  if (state.adopted.has(projectName)) return {};
  state.adopted.add(projectName);
  const plan = planAdoption(projectName, adoptDeps(binary, state.listings, state.failedOrigins));
  if (onChange) for (const { text, done, routine } of forecastAdoption(projectName, plan).notices) if (done) onChange(text, { routine: routine === true });
  const record = adoptionPreview(plan);
  return { ...(record ? { record } : {}), removes: adoptionRemovals(plan) };
}

// --- Rex workspace commands: the shared pre-flight (plan P10 reader rules) ---

export type RexCommandGate =
  | { ok: true; cli: RexCli; identity: RexIdentity; liveBlocks: string[] }
  | { ok: false; failure: NativeFailure };

/**
 * Before `focus`, `inspect` or `title` touch a Rex workspace: `unknown` is never acted on,
 * `stopped` says "launch again", and the CLI must be installed. Returns the bound CLI.
 */
export function rexCommandGate(project: string, status: ResolvedStatus): RexCommandGate {
  const identity = status.rex;
  if (!identity) return { ok: false, failure: { kind: "unavailable", code: "unavailable", reason: unverifiedMessage(project, "the record has no Rex identity", "rex") } };
  if (status.state === "unknown") return { ok: false, failure: { kind: "unavailable", code: "unavailable", reason: unverifiedMessage(project, status.reason, "rex") } };
  if (status.state === "stopped") return { ok: false, failure: { kind: "unavailable", code: "missing", reason: noLongerExistsMessage(project, status.reason) } };
  const binary = rexBinaryPath();
  if (!binary) return { ok: false, failure: { kind: "unavailable", code: "unavailable", reason: REX_CLI_MISSING } };
  return { ok: true, cli: createRexCli(binary, identity.server), identity, liveBlocks: status.liveBlocks ?? [] };
}
