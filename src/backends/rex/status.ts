import { accessSync, constants, lstatSync } from "node:fs";
import { launchArtifactPaths } from "../../launch-identity.js";
import { readRegularFile } from "../../utils.js";
import { rawResult, whoamiOf } from "./cli.js";
import type { RexCli } from "./cli.js";
import { classifyRexFailure, ranOutOfTime } from "./errors.js";
import { appUnavailable, multipleAppsNotice, pickAppClient, showInApp } from "./app.js";
import { REX_LABEL_MAX, asRecord, parseInstanceId, rootOf } from "./types.js";
import { launchRestored } from "../../status-record.js";
import { isDisplaySafe } from "../../ui/sanitize.js";
import type { RexFailure, RexIdentity, RexResult } from "./types.js";
// The workspace commands print one way for both backends (the port's result types).
import type { FocusResult, LivePortsStatus, NativeFailure, TitleOperation, TitleResult, TitleScope } from "../port.js";
import { NO_PORTS_METHOD_RE, PORTS_CALL_TIMEOUT_MS, PORTS_DESCRIBE_ARGV, PORTS_TIMED_OUT, PORTS_UNREADABLE, PORTS_UNSUPPORTED, failedReply, parsePortsReply, summarizePortReplies } from "./ports-reply.js";
import type { PaneReply, ReplyPort } from "./ports-reply.js";

/**
 * Rex workspace state (plan P10, §3 state table). Every read targets the recorded server
 * explicitly, never starts a server, and keeps `unknown` distinct from `stopped`.
 */

export interface RexSessionSummary {
  sessionId: string;
  label: string;
}

export interface SessionWindowView {
  windowId: string;
  label: string;
  /** Block ids across the window's layers, in layout order. */
  blockIds: string[];
  /** `host_id` per block, aligned with `blockIds` (empty string when the server omitted it). */
  hostIds: string[];
}

export interface SessionView {
  sessionId: string;
  label: string;
  revision: number;
  windows: SessionWindowView[];
}

/** `restored` (D6): the root block is present but its launch's markers are gone, so Rex brought the session back after a server restart with fresh shells. */
export type RexWorkspaceState = "active" | "partial" | "restored" | "stopped" | "unknown";

/** The `stopped` reason that confirms the session is gone on the record's server. */
export const SESSION_GONE = "Rex session no longer exists";

/** The `stopped` reason when the session still has blocks, none of them a recorded pane. */
export const NO_LIVE_PANES = "no live panes";

export interface RexSessionState {
  state: RexWorkspaceState;
  reason?: string;
  /** Recorded pane names whose block is present in the view. */
  liveBlocks: string[];
}

/** An answer whose shape Summon cannot read is `malformed`, classified like any other failure. */
function malformed(result: Extract<RexResult, { ok: true }>): RexFailure {
  return classifyRexFailure(result.op, rawResult({ code: 0, stdout: result.stdout, malformed: true })) as RexFailure;
}

/** `rex ls --json` (non-mutating; the bound CLI's read defaults: autostart off, 3 s). */
export function listSessions(cli: RexCli): { ok: true; sessions: RexSessionSummary[] } | RexFailure {
  const result = cli.call("ls", ["ls", "--json"]);
  if (!result.ok) return result;
  const raw = result.json && typeof result.json === "object" ? (result.json as Record<string, unknown>)["sessions"] : undefined;
  if (!Array.isArray(raw)) return malformed(result);
  const sessions: RexSessionSummary[] = [];
  for (const item of raw as unknown[]) {
    if (!item || typeof item !== "object") return malformed(result);
    const { session_id, label } = item as Record<string, unknown>;
    if (typeof session_id !== "string") return malformed(result);
    // A session id that would not print as plain text is no session Summon created: skip it.
    if (!isDisplaySafe(session_id)) continue;
    sessions.push({ sessionId: session_id, label: typeof label === "string" ? label : "" });
  }
  return { ok: true, sessions };
}

/** An optional list field: null or absent is empty, an array is itself, anything else is malformed (undefined). */
function nullableArray(value: unknown): unknown[] | undefined {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? (value as unknown[]) : undefined;
}

export function parseSessionView(json: unknown): SessionView | undefined {
  if (!json || typeof json !== "object") return;
  const raw = json as Record<string, unknown>;
  if (typeof raw["session_id"] !== "string" || typeof raw["revision"] !== "number") return;
  const windowsRaw = nullableArray(raw["windows"]);
  if (!windowsRaw) return;
  const windows: SessionWindowView[] = [];
  for (const item of windowsRaw) {
    if (!item || typeof item !== "object") return;
    const w = item as Record<string, unknown>;
    if (typeof w["window_id"] !== "string") return;
    const blockIds: string[] = [];
    const hostIds: string[] = [];
    // Null or absent `layers`/`blocks` mean "none"; any other non-array shape is malformed. A
    // malformed view must never read as an empty session: `summon clean` destroys on that reading.
    const layers = nullableArray(w["layers"]);
    if (!layers) return;
    for (const layer of layers) {
      const record = asRecord(layer);
      if (!record) return;
      const blocks = nullableArray(record["blocks"]);
      if (!blocks) return;
      for (const item of blocks) {
        const block = asRecord(item);
        if (!block || typeof block["block_id"] !== "string") return;
        const hostId = block["host_id"];
        blockIds.push(block["block_id"]);
        hostIds.push(typeof hostId === "string" ? hostId : "");
      }
    }
    windows.push({ windowId: w["window_id"], label: typeof w["label"] === "string" ? w["label"] : "", blockIds, hostIds });
  }
  return { sessionId: raw["session_id"], label: typeof raw["label"] === "string" ? raw["label"] : "", revision: raw["revision"], windows };
}

/** The `session.view` call for one session (non-mutating; read defaults); the readers differ only in what they parse. */
function callSessionView(cli: RexCli, sessionId: string): RexResult {
  return cli.call("session-view", ["api", "call", "session.view", "-"], { input: JSON.stringify({ session_id: sessionId }) });
}

/** `api call session.view -` for one session, parsed into windows and their blocks. */
export function viewSession(cli: RexCli, sessionId: string): { ok: true; view: SessionView } | RexFailure {
  const result = callSessionView(cli, sessionId);
  if (!result.ok) return result;
  const view = parseSessionView(result.json);
  return view?.sessionId === sessionId ? { ok: true, view } : malformed(result);
}

/** Where one block sits in its window: the layer, and whether that layer is the tiled one or minimized. */
export interface BlockLayer {
  layerId: string;
  tiled: boolean;
  minimized: boolean;
}

/**
 * Block id to layer for every block of a `session.view` answer (separate from `parseSessionView`, whose flattened
 * `blockIds` the state table, `clean` and the launcher-tab check read). A kind other than `tiled` is not tiled and a
 * state other than `minimized` is normal, as the API says to draw what it does not know. A layer without a string
 * layer id is skipped (the id's format is not checked here, so the tiled flag never depends on it); a shape that
 * cannot be read is `undefined`, never an empty map.
 */
export function parseBlockLayers(json: unknown): Map<string, BlockLayer> | undefined {
  const raw = asRecord(json);
  if (!raw) return;
  const windows = nullableArray(raw["windows"]);
  if (!windows) return;
  const result = new Map<string, BlockLayer>();
  for (const item of windows) {
    const window = asRecord(item);
    if (!window) return;
    const layers = nullableArray(window["layers"]);
    if (!layers) return;
    for (const entry of layers) {
      const layer = asRecord(entry);
      if (!layer) return;
      const blocks = nullableArray(layer["blocks"]);
      if (!blocks) return;
      const layerId = layer["layer_id"];
      const tiled = layer["kind"] === "tiled";
      const minimized = layer["state"] === "minimized";
      for (const blockItem of blocks) {
        const block = asRecord(blockItem);
        if (!block || typeof block["block_id"] !== "string") return;
        if (typeof layerId === "string") result.set(block["block_id"], { layerId, tiled, minimized });
      }
    }
  }
  return result;
}

/** `session.view` read for the layer of each block. */
export function blockLayers(cli: RexCli, sessionId: string): { ok: true; layers: Map<string, BlockLayer> } | RexFailure {
  const result = callSessionView(cli, sessionId);
  if (!result.ok) return result;
  const layers = parseBlockLayers(result.json);
  return layers ? { ok: true, layers } : malformed(result);
}

export function viewBlockIds(view: SessionView): Set<string> {
  return new Set(view.windows.flatMap((w) => w.blockIds));
}

export type SessionListing = ReturnType<typeof listSessions>;

/** One `rex ls` answer per server, shared by the liveness probes of one launch (PE-L1) or of one status read. */
export interface SessionListings {
  of(cli: RexCli): SessionListing;
  /** The server was listed already: its answer is older than anything the caller reads from here on. */
  has(server: string): boolean;
  /** List the server again; a failed call answers only this caller and leaves the earlier answer for the others. */
  refresh(cli: RexCli): SessionListing;
  /** Keep an answer another listing of this read got for the server. */
  keep(server: string, listed: SessionListing): void;
  /** Drop a server's answer, so its next `of` lists it again (a session created since must be seen). */
  forget(server: string): void;
}

/**
 * Listings for a step that must not reuse an earlier answer (late adoption) but shares the read's `known` ones when a
 * server ran out of time: each further call to it would wait as long again, once for every row (charter slow-retry of
 * v2.3.10). Any other failure is tried again.
 */
export function listingsAfterTimeout(known: SessionListings): SessionListings {
  return sessionListings((cli) => {
    if (known.has(cli.server)) {
      const earlier = known.of(cli);
      if (!earlier.ok && ranOutOfTime(earlier)) return earlier;
      return listSessions(cli);
    }
    const listed = listSessions(cli);
    if (!listed.ok && ranOutOfTime(listed)) known.keep(cli.server, listed);
    return listed;
  });
}

/**
 * Every probe still views the session itself, so the probes of one launch can share a listing taken moments earlier: a
 * session that ended since reads as gone on its view, and a session another launch created since is simply not seen. It never stands in for `createWorkspace`'s `before` snapshot, which is listed
 * just before `session.create` (P13): nothing reuses a listing across that mutation.
 */
export function sessionListings(list: (cli: RexCli) => SessionListing = listSessions): SessionListings {
  const byServer = new Map<string, SessionListing>();
  return {
    of(cli) {
      let listed = byServer.get(cli.server);
      if (!listed) { listed = list(cli); byServer.set(cli.server, listed); }
      return listed;
    },
    has: (server) => byServer.has(server),
    refresh(cli) {
      const listed = list(cli);
      if (listed.ok) byServer.set(cli.server, listed);
      return listed;
    },
    keep(server, listed) {
      byServer.set(server, listed);
    },
    forget(server) {
      byServer.delete(server);
    },
  };
}

/**
 * BE-M1: the listing a "session gone" decision may use. A memoized listing can predate the record or pane-file read
 * that named the session (another launch creates its session, then publishes it), so a session absent from it is
 * listed once more. A present session costs nothing extra.
 */
export function listingAfterRead(listings: SessionListings, cli: RexCli, sessionId: string): SessionListing {
  const listed = listings.of(cli);
  if (!listed.ok || listed.sessions.some((s) => s.sessionId === sessionId)) return listed;
  return listings.refresh(cli);
}

/** The reason and hint of a `restored` workspace (D6). */
export function RESTORED_REASON(project: string): string {
  return `restored by Rex after a server restart; run summon ${project} to restart its commands`;
}

interface RestoreChecks {
  /** Shared within one status read only. Successful probes never cross records. */
  failedOrigins?: Set<string>;
  restored?: typeof launchRestored;
}

type RecordedLaunch = { rex: RexIdentity; launchId?: string };

/** Rex can restore the same session and blocks without running the pane commands again. */
export function recordedSessionState(
  cli: RexCli, record: RecordedLaunch, project: string, listed?: SessionListing, checks: RestoreChecks = {},
): RexSessionState {
  return sessionState(cli, record.rex, project, listed, view => checkRestored(cli, view, record, project, checks));
}

/** Only positive absence permits an instance comparison. A link, special file or read error is inconclusive. */
function rootEvidence(project: string, launchId: string, root: string) {
  try {
    const paths = launchArtifactPaths(project, launchId);
    const dir = lstatSync(paths.dir);
    if (!dir.isDirectory()) return;
    accessSync(paths.dir, constants.R_OK | constants.X_OK);
    let present = false;
    for (const file of [paths.pane(root).file, paths.pid, paths.active, paths.paneSetup(root)]) {
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile()) return;
      readRegularFile(file);
      present = true;
    }
    return { present, dev: dir.dev, ino: dir.ino };
  } catch { return; }
}

/** Only a matching live root with no startup evidence needs the extra probe. Local evidence wins a race with it. */
export function checkRestored(
  cli: RexCli, view: SessionView, { rex, launchId }: RecordedLaunch, project: string,
  { failedOrigins, restored = launchRestored }: RestoreChecks = {},
): RexSessionState {
  const base = stateFromView(view, rex, project);
  const root = rootOf(rex)?.name;
  if (base.state !== "active" || !launchId || !root) return base;
  const restarted: RexSessionState = { state: "restored", reason: RESTORED_REASON(project), liveBlocks: base.liveBlocks };
  const local = () => restored(project, launchId, root) ? restarted : base;
  if (rex.originInstanceId === undefined) return local();

  const unknown = (reason: string): RexSessionState => ({ state: "unknown", reason, liveBlocks: base.liveBlocks });
  const files = "could not verify the launch files. Check the files and retry with summon status --once";
  const before = rootEvidence(project, launchId, root);
  if (!before) return unknown(files);
  if (before.present) return local();

  const origin = parseInstanceId(rex.originInstanceId);
  if (!origin) return unknown(`the server that created these panes was not confirmed. Check the panes in Rex. To keep them and start a separate workspace, run summon ${project} --new-window`);
  const unavailable = "could not verify the Rex server instance. Retry with summon status --once";
  if (cli.server !== rex.server || !rex.server.startsWith("unix://") || view.sessionId !== rex.sessionId ||
    view.windows.some(w => w.blockIds.some((id, i) => id === rex.rootBlockId && w.hostIds[i] && w.hostIds[i] !== rex.hostId)) ||
    failedOrigins?.has(rex.server)) return unknown(unavailable);
  const current = whoamiOf(cli, { graceMs: 0 });
  if (!current.answers || !current.instanceId) failedOrigins?.add(rex.server);
  const after = rootEvidence(project, launchId, root);
  if (!after || after.dev !== before.dev || after.ino !== before.ino) return unknown(files);
  if (after.present) return local();
  if (!current.answers || !current.instanceId || current.hostId !== rex.hostId) return unknown(unavailable);
  return current.instanceId === origin ? base : restarted;
}

/**
 * The P10 state table over `ls` and `session.view`; `cli` must be bound to `identity.server`.
 * A caller that resolves several records on one server passes its own `listSessions` answer. Without one, a session is
 * gone only when two listings in a row lack it (`listingAfterRead`): one answer that lacks a live session would
 * otherwise end its launch (`summon clean`). A session that ends between the listing and its view is not found by the
 * view; one more listing then confirms that it is gone.
 */
export function sessionState(
  cli: RexCli, identity: RexIdentity, project: string, listed: SessionListing = listingAfterRead(sessionListings(), cli, identity.sessionId),
  classify = (view: SessionView) => stateFromView(view, identity, project),
): RexSessionState {
  if (!listed.ok) return { state: "unknown", reason: listed.reason, liveBlocks: [] };
  const lacks = (sessions: readonly RexSessionSummary[]): boolean => !sessions.some((s) => s.sessionId === identity.sessionId);
  const gone: RexSessionState = { state: "stopped", reason: SESSION_GONE, liveBlocks: [] };
  if (lacks(listed.sessions)) return gone;
  const look = (): RexSessionState => {
    const viewed = viewSession(cli, identity.sessionId);
    if (viewed.ok) return classify(viewed.view);
    if (viewed.kind === "not-found") {
      const again = listSessions(cli);
      if (again.ok && lacks(again.sessions)) return gone;
    }
    return { state: "unknown", reason: viewed.reason, liveBlocks: [] };
  };
  // Charter status-truth F1 of v2.3.11: one view without the panes ended a live launch. As for the list, two must agree.
  const state = look();
  return state.state === "stopped" && state !== gone ? look() : state;
}

export function stateFromView(view: SessionView, identity: RexIdentity, project: string): RexSessionState {
  const present = viewBlockIds(view);
  if (present.size === 0) return { state: "stopped", reason: `empty Rex session remains; run summon clean ${project}`, liveBlocks: [] };
  const liveBlocks = identity.blocks.filter((b) => present.has(b.blockId)).map((b) => b.name);
  if (present.has(identity.rootBlockId)) return { state: "active", liveBlocks };
  if (liveBlocks.length > 0) return { state: "partial", reason: "root pane closed", liveBlocks };
  return { state: "stopped", reason: NO_LIVE_PANES, liveBlocks: [] };
}

// --- Phase 4: workspace commands under Rex (focus, inspect, title) ---

type BlockTarget = { ok: true; blockId: string; name: string } | { ok: false; failure: NativeFailure };

/** A named pane's block: unknown names and panes without a block (unverified after recovery) are refused. */
function blockOfPane(identity: RexIdentity, panes: readonly string[], project: string, paneName: string): BlockTarget {
  if (!panes.includes(paneName)) return { ok: false, failure: { kind: "unavailable", code: "missing", reason: `Unknown pane. Valid panes: ${panes.join(", ")}. Run summon inspect ${project}.` } };
  const block = identity.blocks.find((b) => b.name === paneName);
  if (!block) return { ok: false, failure: { kind: "unavailable", code: "missing", reason: `pane ${paneName} could not be verified after recovery; run summon inspect ${project}` } };
  return { ok: true, blockId: block.blockId, name: block.name };
}

function failed(result: RexFailure): NativeFailure {
  return { kind: "failed", code: "unavailable", reason: result.reason };
}

function focusTarget(identity: RexIdentity, panes: readonly string[], project: string, liveBlocks: readonly string[], paneName?: string): BlockTarget {
  if (paneName !== undefined) {
    const target = blockOfPane(identity, panes, project, paneName);
    if (!target.ok) return target;
    if (!liveBlocks.includes(target.name)) return { ok: false, failure: { kind: "unavailable", code: "missing", reason: `pane ${target.name} is closed in Rex; run summon inspect ${project}` } };
    return target;
  }
  const root = rootOf(identity);
  const target = root && liveBlocks.includes(root.name) ? root : identity.blocks.find((block) => liveBlocks.includes(block.name));
  return target ? { ok: true, ...target } : { ok: false, failure: { kind: "unavailable", code: "missing", reason: `no live pane to focus; run summon inspect ${project}` } };
}

/**
 * A preview makes the same pane and app choices, skipping the two mutations in a real focus.
 * The app clients are listed first, so a refusal for want of an app sends no focus (O1).
 */
export function focusRex(cli: RexCli, identity: RexIdentity, panes: readonly string[], project: string, liveBlocks: readonly string[], paneName?: string, preferSession?: string, mode: "focus" | "preview" = "focus"): FocusResult {
  const target = focusTarget(identity, panes, project, liveBlocks, paneName);
  if (!target.ok) return target.failure;
  const pick = pickAppClient(cli, preferSession);
  if (pick.kind !== "chosen") return { kind: "failed", code: "unavailable", reason: appUnavailable(pick, project) };
  if (mode === "focus") {
    const focused = cli.call("focus", ["focus", "-s", identity.sessionId, target.blockId]);
    if (!focused.ok) return failed(focused);
    const selected = showInApp(cli, pick.choice, identity.sessionId, identity.windowId);
    if (!selected.ok) return failed(selected);
    if (selected.refused !== undefined) return { kind: "focused", terminalId: target.blockId, notice: multipleAppsNotice(selected.choice, selected.refused) };
  }
  return { kind: "focused", terminalId: target.blockId };
}

export interface RexInspectPane {
  name: string;
  blockId: string | null;
  pid: number | null;
  /** Rex does not expose the tty; always null (printed UNAVAILABLE). */
  tty: null;
  title: string | null;
  directory: string | null;
  availability: "available" | "closed" | "unverified";
  /** Live ports of an available pane (every one, the ephemeral range included); absent when not read. */
  ports?: ReplyPort[];
}

export interface RexInspectResult {
  availability: "available" | "unavailable";
  reason?: string;
  panes: RexInspectPane[];
  /** A process or title read failed independently of pane presence. */
  detailsUnavailable?: true;
  /** The root pane's most severe program status, when its programs report one. */
  programStatus?: ProgramStatus;
  programUnavailable?: true;
  /** Set when the live ports are not complete: some missing, or no such read on this server. */
  portsStatus?: Exclude<LivePortsStatus, "ok" | "unavailable">;
  /** A ports read failed or was not made: another one can tell more. Not set when Rex answered and says itself that it cannot see everything. */
  portsUnread?: true;
  portsReason?: string;
}

/** Current labels from `block ls` for the session. */
function blockLabels(cli: RexCli, sessionId: string): { ok: true; labels: Map<string, string> } | RexFailure {
  const listed = cli.call("block-ls", ["block", "ls", "-s", sessionId, "--json"]);
  if (!listed.ok) return listed;
  const raw = asRecord(listed.json)?.["blocks"];
  if (!Array.isArray(raw)) return malformed(listed);
  const labels = new Map<string, string>();
  for (const item of raw as unknown[]) {
    const block = asRecord(item);
    if (typeof block?.["block_id"] === "string" && typeof block["label"] === "string") labels.set(block["block_id"], block["label"]);
  }
  return { ok: true, labels };
}

/** `block call <method>` for one block; `timeoutMs` replaces the CLI's default timeout. */
export function blockCall(cli: RexCli, sessionId: string, blockId: string, method: string, timeoutMs?: number): RexResult {
  return cli.call("block-call", ["block", "call", "-s", sessionId, "-b", blockId, method], timeoutMs === undefined ? undefined : { timeoutMs });
}

/** The JSON object of an answered call; undefined for a failure or a call not made. */
export function answer(result: RexResult | undefined): Record<string, unknown> | undefined {
  return result?.ok ? asRecord(result.json) : undefined;
}

/** The per-pane reads of `inspect`; after one times out, no later pane is asked for it (PE-M1). */
type PaneRead = "process" | "title" | "ports";

interface ReadTimeout {
  pane: string;
  reason: string;
  /** Later panes not asked for this read. */
  skipped: number;
}

/** `block call <read>` for one pane, or undefined once a call of that read timed out (the pane is counted as skipped). */
function paneReads(cli: RexCli, sessionId: string) {
  const timeouts = new Map<PaneRead, ReadTimeout>();
  const problems: string[] = [];
  return {
    problems,
    timeouts: timeouts as ReadonlyMap<PaneRead, ReadTimeout>,
    call(read: PaneRead, pane: string, blockId: string, timeoutMs?: number): RexResult | undefined {
      const stop = timeouts.get(read);
      if (stop) { stop.skipped += 1; return undefined; }
      const result = blockCall(cli, sessionId, blockId, read, timeoutMs);
      if (!result.ok) {
        if (ranOutOfTime(result)) timeouts.set(read, { pane, reason: result.reason, skipped: 0 });
        else if (read !== "ports") problems.push(`pane ${pane} did not answer the ${read} read (${result.reason})`);
      }
      return result;
    },
  };
}

function processId(info: Record<string, unknown> | undefined): number | null {
  const pid = info?.["pid"];
  return typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0 ? pid : null;
}

function notAsked(timeout: ReadTimeout | undefined): string | undefined {
  if (!timeout || timeout.skipped === 0) return undefined;
  return `${timeout.skipped} later ${timeout.skipped === 1 ? "pane was" : "panes were"} not asked`;
}

/**
 * Rows for every recorded pane: presence from the reader's `liveBlocks` (the `session.view`
 * the state came from), pid and cwd from `block call process`, title from `block call title`,
 * live ports from `block call ports` (summed up as `summon ports` does, AR-M1). A read that times
 * out is not made again for later panes, and the reason says so (PE-M1).
 */
export function inspectRex(cli: RexCli, identity: RexIdentity, panes: readonly string[], project: string, liveBlocks: readonly string[]): RexInspectResult {
  const rows: RexInspectPane[] = [];
  const reads = paneReads(cli, identity.sessionId);
  const portReplies: PaneReply[] = [];
  /** D1 of AR-M1: decided once, on the first "no method" answer, by the probe `summon ports` uses. */
  let serverPorts: "unknown" | "has" | "lacks" = "unknown";
  const closed: string[] = [];
  const unverified: string[] = [];
  for (const name of panes) {
    const block = identity.blocks.find((b) => b.name === name);
    if (!block) {
      unverified.push(name);
      rows.push({ name, blockId: null, pid: null, tty: null, title: null, directory: null, availability: "unverified" });
      continue;
    }
    if (!liveBlocks.includes(name)) {
      closed.push(name);
      rows.push({ name, blockId: block.blockId, pid: null, tty: null, title: null, directory: null, availability: "closed" });
      continue;
    }
    const processRead = reads.call("process", name, block.blockId);
    const process = answer(processRead);
    const foreground = asRecord(process?.["foreground"]);
    const child = asRecord(process?.["child"]);
    const foregroundPid = processId(foreground);
    const childPid = processId(child);
    const pid = foregroundPid ?? childPid;
    const directory = typeof foreground?.["cwd"] === "string" ? foreground["cwd"] : null;
    if (processRead?.ok && (!process || !("foreground" in process || "child" in process)
      || (process["foreground"] != null && foregroundPid === null)
      || (process["child"] != null && childPid === null)
      || (foreground?.["cwd"] != null && directory === null))) {
      reads.problems.push(`pane ${name} returned an invalid process reply`);
    }
    const titleRead = reads.call("title", name, block.blockId);
    const titled = answer(titleRead);
    const title = typeof titled?.["title"] === "string" ? titled["title"] : null;
    if (titleRead?.ok && title === null) reads.problems.push(`pane ${name} returned an invalid title reply`);
    const portsAnswer = serverPorts === "lacks" ? undefined : reads.call("ports", name, block.blockId, PORTS_CALL_TIMEOUT_MS);
    const ports = panePorts(portsAnswer, name, portReplies);
    if (serverPorts === "unknown" && portsAnswer && !portsAnswer.ok && NO_PORTS_METHOD_RE.test(portsAnswer.reason)) serverPorts = serverHasPorts(cli);
    rows.push({ name, blockId: block.blockId, pid, tty: null, title, directory, availability: "available", ...(ports ? { ports } : {}) });
  }
  // Availability follows the recorded blocks (all present = available); unverified panes and unanswered reads are reported, not counted.
  const problems: string[] = [];
  if (closed.length > 0) problems.push(`${closed.length} recorded ${closed.length === 1 ? "pane is" : "panes are"} closed in Rex (${closed.join(", ")})`);
  if (unverified.length > 0) problems.push(`${unverified.length} ${unverified.length === 1 ? "pane" : "panes"} could not be verified after recovery (${unverified.join(", ")}); run summon ${project} --new-window to relaunch`);
  for (const read of ["process", "title"] as const) {
    const timeout = reads.timeouts.get(read);
    if (timeout) reads.problems.push([`pane ${timeout.pane} did not answer the ${read} read (${timeout.reason})`, notAsked(timeout)].filter(Boolean).join("; "));
  }
  problems.push(...reads.problems);
  const root = rows.find((row) => row.blockId === identity.rootBlockId && row.availability === "available");
  const programStatus = root ? programStatusOf(cli, identity.sessionId, identity.rootBlockId) : undefined;
  return {
    availability: closed.length > 0 ? "unavailable" : "available",
    ...(problems.length > 0 ? { reason: problems.join("; ") } : {}),
    ...(reads.problems.length > 0 ? { detailsUnavailable: true } : {}),
    panes: rows,
    ...programFields(programStatus),
    ...portsNote(serverPorts === "lacks", portReplies, reads.timeouts.get("ports")),
  };
}

/** One `api describe` of the ports method (2 s): only a server that does not know it (`not-found`) lacks it; a failed probe decides nothing. */
function serverHasPorts(cli: RexCli): "has" | "lacks" {
  const described = cli.call("api-describe", PORTS_DESCRIBE_ARGV, { timeoutMs: PORTS_CALL_TIMEOUT_MS });
  return !described.ok && described.kind === "not-found" ? "lacks" : "has";
}

/** One pane's `ports` answer (undefined: not asked after a timeout), kept for the summary; the pane's ports when it answered. */
function panePorts(result: RexResult | undefined, pane: string, replies: PaneReply[]): ReplyPort[] | undefined {
  if (!result) return undefined;
  if (!result.ok) {
    // WB I4: a timeout reads as `summon ports` reads it.
    replies.push(failedReply(pane, result));
    return undefined;
  }
  const parsed = parsePortsReply(result.json);
  if (parsed.reason === PORTS_UNREADABLE) {
    replies.push({ pane, failed: parsed.reason });
    return undefined;
  }
  replies.push({ pane, parsed });
  return parsed.status === "unsupported" ? undefined : parsed.ports;
}

/** The live-ports note of `inspect`: unsupported when the server lacks the method, else the shared summary (AR-M1), in inspect's two JSON values, plus the panes not asked. */
function portsNote(serverLacksPorts: boolean, replies: readonly PaneReply[], timeout: ReadTimeout | undefined): Pick<RexInspectResult, "portsStatus" | "portsReason" | "portsUnread"> {
  if (serverLacksPorts) return { portsStatus: "unsupported", portsReason: PORTS_UNSUPPORTED };
  const outcome = summarizePortReplies(replies);
  if (outcome.status === "unsupported") return { portsStatus: "unsupported", portsReason: outcome.reason ?? PORTS_UNSUPPORTED };
  const detail = timeout && outcome.reason === PORTS_TIMED_OUT ? `pane ${timeout.pane} timed out` : outcome.reason;
  const reason = [detail, notAsked(timeout)].filter((part): part is string => Boolean(part)).join("; ");
  const unread = timeout !== undefined || replies.some((reply) => "failed" in reply);
  return reason ? { portsStatus: "partial", portsReason: reason, ...(unread ? { portsUnread: true } : {}) } : {};
}

/**
 * Pane labels through `session.set_block_label` (reset restores the recorded label); the tab is
 * the session's window through `session.set_window_label` (reset restores `[project]`).
 */
export function titleRex(cli: RexCli, identity: RexIdentity, panes: readonly string[], project: string, scope: TitleScope, operation: TitleOperation, paneName?: string): TitleResult {
  // Rex refuses a longer label with its own request error; Ghostty takes 256, which the shared check allows.
  // Rex trims a title, so one of spaces only would leave none; Ghostty keeps it.
  if (operation.kind === "set" && operation.text.trim() === "") return { kind: "failed", code: "unavailable", reason: "Empty title is invalid; use --reset to clear the override." };
  if (operation.kind === "set" && [...operation.text].length > REX_LABEL_MAX) return { kind: "failed", code: "unavailable", reason: `Rex accepts a title of at most ${REX_LABEL_MAX} characters` };
  if (scope === "pane") {
    const resolved = blockOfPane(identity, panes, project, paneName ?? panes[0] ?? "");
    if (!resolved.ok) return resolved.failure;
    const recorded = identity.blocks.find((b) => b.blockId === resolved.blockId)?.label ?? "";
    if (operation.kind === "read") {
      const listed = blockLabels(cli, identity.sessionId);
      if (!listed.ok) return failed(listed);
      return { kind: "title", terminalId: resolved.blockId, scope, override: listed.labels.get(resolved.blockId) ?? "" };
    }
    const label = operation.kind === "set" ? operation.text : recorded;
    const result = cli.call("block-label", ["api", "call", "session.set_block_label", "-"], { input: JSON.stringify({ session_id: identity.sessionId, block_id: resolved.blockId, label }) });
    if (!result.ok) return failed(result);
    return { kind: "title", terminalId: resolved.blockId, scope, override: label };
  }
  if (operation.kind === "read") {
    const viewed = viewSession(cli, identity.sessionId);
    if (!viewed.ok) return failed(viewed);
    const window = viewed.view.windows.find((w) => w.windowId === identity.windowId);
    return { kind: "title", terminalId: identity.windowId, scope, override: window?.label ?? "" };
  }
  const label = operation.kind === "set" ? operation.text : `[${project}]`;
  const result = cli.call("window-rename", ["api", "call", "session.set_window_label", "-"], { input: JSON.stringify({ session_id: identity.sessionId, window_id: identity.windowId, label }) });
  if (!result.ok) return failed(result);
  return { kind: "title", terminalId: identity.windowId, scope, override: label };
}

// --- Program status (Rex-only advantage, OSC 7501; plan Phase 5) ---

export type ProgramState = "blocked" | "error" | "working" | "done" | "idle";

export interface ProgramStatus {
  state: ProgramState;
  /** What a blocked program waits for (`permission`, `question`, `auth`), when reported. */
  kind?: string;
  app?: string;
  title?: string;
  msg?: string;
}

const PROGRAM_SEVERITY: Record<ProgramState, number> = { blocked: 4, error: 3, working: 2, done: 1, idle: 0 };

function programState(value: unknown): ProgramState {
  return value === "blocked" || value === "error" || value === "working" || value === "done" ? value : "idle";
}

/** The most severe record a block's programs reported (`blocked` > `error` > `working` > `done` > `idle`), or nothing. */
export function mostSevereProgramStatus(json: unknown): ProgramStatus | undefined {
  const records = asRecord(json)?.["records"];
  if (!Array.isArray(records)) return undefined;
  let best: ProgramStatus | undefined;
  for (const item of records as unknown[]) {
    const record = asRecord(item);
    if (!record) continue;
    const status: ProgramStatus = { state: programState(record["state"]) };
    for (const key of ["kind", "app", "title", "msg"] as const) {
      if (typeof record[key] === "string" && record[key] !== "") status[key] = record[key] as string;
    }
    if (!best || PROGRAM_SEVERITY[status.state] > PROGRAM_SEVERITY[best.state]) best = status;
  }
  return best;
}

/** A valid empty list has no report. A failed or malformed read is unavailable for this observation. */
export function parseProgramReport(reply: unknown): ProgramStatus | null | undefined {
  const records = asRecord(reply)?.["records"];
  if (!Array.isArray(records) || records.some(item => !asRecord(item))) return null;
  return mostSevereProgramStatus(reply);
}

export function programFields(report: ProgramStatus | null | undefined) {
  if (report === null) return { programUnavailable: true as const };
  return report ? { programStatus: report } : {};
}

export function programStatusOf(cli: RexCli, sessionId: string, blockId: string): ProgramStatus | null | undefined {
  return parseProgramReport(answer(blockCall(cli, sessionId, blockId, "program_status")));
}

