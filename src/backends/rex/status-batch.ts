import { REX_READ_TIMEOUT_MS } from "./cli.js";
import type { RexCli } from "./cli.js";
import { asRecord, isKindId } from "./types.js";
import { mostSevereProgramStatus, parseSessionView, viewBlockIds } from "./status.js";
import type { ProgramStatus, SessionListing, SessionView } from "./status.js";

// A connection must attach before it can read another session. No implicit targets,
// commands or interpolated script text. Only the requested identities go to stdin.
const STATUS_SCRIPT = `
local listing = assert(rex.call("session.list"))
local live, rows = {}, {}
local queries, historical, controls = rex.args.queries or {}, {}, {}
for _, id in ipairs(queries) do historical[id] = true end
-- An empty object can look like an empty array in Lua. Let the ordinary
-- listing handle a server with no sessions rather than guessing.
local sessions = assert(listing.sessions)
assert(type(sessions) == "table" and #sessions > 0)
for i, s in pairs(sessions) do
  assert(type(i) == "number" and i >= 1 and i <= #sessions)
  assert(type(s.session_id) == "string" and not live[s.session_id])
  live[s.session_id] = true
end
local function read(row)
  if not live[row.sid] then row.absent = true; return end
  local a = assert(rex.call("session.attach", {session_id=row.sid}))
  local v = a.view or a
  if not v.session_id then v = assert(rex.call("session.view", {session_id=row.sid})) end
  assert(v.session_id == row.sid)
  row.view = v
  for _, w in ipairs(v.windows or {}) do
    for _, layer in ipairs(w.layers or {}) do
      for _, block in ipairs(layer.blocks or {}) do
        if block.block_id == row.bid then
          if #queries > 0 and #controls < 2 and not historical[row.bid] then table.insert(controls, row.bid) end
          local ok, p = pcall(rex.call, "block.method", {session_id=row.sid, block_id=row.bid, method="program_status"})
          -- Rex 1.0.1 encodes an empty Lua table as {}, even for arrays.
          if not ok or type(p) ~= "table" then row.programFailed = true
          elseif type(p.records) == "table" and next(p.records) == nil then row.emptyProgram = true
          else row.program = p end
          return
        end
      end
    end
  end
end
for _, requested in ipairs(rex.args.rows) do
  local row = {sid=requested.sid, bid=requested.bid}
  if pcall(read, row) then table.insert(rows, row) end
end
local reply = {version=1, rows=rows, results={}}
if #queries > 0 then
  reply.unavailable = true
  if #controls == 2 then
    for _, id in ipairs(controls) do table.insert(queries, id) end
    local ok, resolved = pcall(rex.call, "target.resolve", {kinds={"session"}, queries=queries})
    if ok and type(resolved) == "table" and resolved.results then
      reply.results = resolved.results
      reply.unavailable = nil
    end
  end
end
return reply
`;

export interface BatchTarget {
  sid: string;
  bid: string;
  history?: readonly string[];
}

export interface BatchObservation {
  /** null is explicit absence. A missing map entry means use ordinary resolution. */
  view: SessionView | null;
  program?: ProgramStatus;
  programFailed?: boolean;
}

export function serializeBatch(input: unknown): string | undefined {
  const json = JSON.stringify(input);
  return Buffer.byteLength(json) <= 64 * 1024 ? json : undefined;
}

function observation(row: Record<string, unknown>, sid: string, bid: string): BatchObservation | undefined {
  if (row["absent"] === true) return row["view"] === undefined ? { view: null } : undefined;
  const view = parseSessionView(row["view"]);
  if (!view || view.sessionId !== sid) return;
  if (!viewBlockIds(view).has(bid)) return { view };
  if (row["emptyProgram"] === true && row["programFailed"] === undefined && row["program"] === undefined) return { view };
  const reply = asRecord(row["program"]);
  const records = reply?.["records"];
  if (row["programFailed"] || row["emptyProgram"] || !Array.isArray(records) || records.some(item => !asRecord(item))) return { view, programFailed: true };
  const program = mostSevereProgramStatus(reply);
  return program ? { view, program } : { view };
}

// Rex can answer not_found for invalid selectors too. Only query full block UUIDs.
function fullBlockId(id: string): boolean {
  return /^block:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id);
}

/**
 * A row whose session, root and earlier roots are in their full form: the only kind a read may hold. The caller leaves
 * any other row to the ordinary reader, alone (known issue S4 of v2.3.7: it took the server's other rows along).
 */
export function batchable({ sid, bid, history }: BatchTarget): boolean {
  return isKindId(sid, "session") && fullBlockId(bid) && !history?.some(id => !fullBlockId(id));
}

/** Reconstruct the controls independently from validated views. A wrong control
 * blocks all historical shortcuts. An unkeyed result invalidates the envelope. */
function closedRoots(
  result: Record<string, unknown>, rows: readonly BatchTarget[], queries: string[], observations: Map<string, BatchObservation>,
): Set<string> | undefined {
  const closed = new Set<string>();
  const answers = result["results"];
  const unavailable = result["unavailable"];
  if (unavailable !== undefined && (unavailable !== true || !queries.length)) return;
  if (!queries.length || unavailable) {
    // Both [] and Rex's empty Lua table {} mean no results. A stray
    // answer is a protocol error even when we had no history to verify.
    if (answers && typeof answers === "object" && Object.keys(answers).length === 0) return closed;
    return;
  }
  if (!Array.isArray(answers) || answers.length !== queries.length + 2) return;
  const present = new Set<string>();
  const controls: BatchTarget[] = [];
  for (const row of rows) {
    const view = observations.get(row.sid)?.view;
    if (!view) continue;
    const ids = viewBlockIds(view);
    for (const id of ids) present.add(id);
    if (controls.length < 2 && ids.has(row.bid) && !queries.includes(row.bid)) controls.push(row);
  }
  if (controls.length !== 2) return;
  for (const [i, query] of queries.entries()) {
    const answer = asRecord(answers[i]);
    if (answer?.["query"] !== query) return;
    // Match the exact negative observed with the ordinary block inspector.
    if (answer["status"] === "not_found" && answer["target"] === undefined && !present.has(query)
      && answer["reason"] === `no open block has ID "${query}"`) closed.add(query);
  }
  let verified = true;
  for (const [i, control] of controls.entries()) {
    const answer = asRecord(answers[queries.length + i]);
    if (answer?.["query"] !== control.bid) return;
    const target = asRecord(answer["target"]);
    if (answer["status"] !== "resolved" || target?.["kind"] !== "session" || target["session_id"] !== control.sid) verified = false;
  }
  return verified ? closed : new Set();
}

/** The bounds of one read: the sessions it reads and the earlier roots it looks up. Its reply then fits the 1 MiB output limit. */
const MAX_ROWS = 64;
const MAX_QUERIES = 128;
/** Rex's own deadline for a read on a server that answers at its usual pace. */
const QUICK_READ_MS = 1000;

/**
 * Rex's own deadline for a read on a server that is slow for every call: one second for each two calls that the
 * ordinary reader makes in its place (one `session.view` for each session, one lookup for each earlier root), from one
 * second up to the deadline of one ordinary read. Each of those calls is as slow, so a combined read cut off sooner
 * would cost more than it saves (known issue S4 of v2.3.8). Whole seconds: `rex --timeout` takes seconds.
 */
function slowReadDeadlineMs(sessions: number, roots: number): number {
  return Math.min(REX_READ_TIMEOUT_MS, 1000 * Math.max(1, Math.ceil((sessions + roots) / 2)));
}

/**
 * How a read learns the pace of its server: the ordinary reader's listing of it and a monotonic clock. That reader
 * lists the server before its first row, so after a failed combined read the listing is the same call made sooner, unless the read is tried again (below).
 * A listing that takes a second or more is taken to mean a server slow for every call. A server still busy with the
 * read that was cut off, or a loaded Mac, can also list that slowly: the read is then tried once more in vain, at most
 * eight seconds and a quarter, on a server where the ordinary reader needs a second or more for each of its calls.
 * A listing that takes the longer deadline or more gives no retry, and in slow mode a later read whose longer deadline
 * is not above that time is not sent: a read costs at least one call, so it is taken to run out of time as well
 * (charter slow-retry F1 of v2.3.10). This assumes a server whose cost is per call. A server still busy with the read
 * that was cut off can list slowly for that reason alone; its rows then go to the ordinary reader, as in 2.3.8.
 * A retry runs after that listing, so the listing is dropped first (`forget`): the ordinary reader lists the server
 * again after the retry, as it listed after the combined read in 2.3.9. A session that ends during the retry then
 * reads stopped, not unknown (charter status-parity F1 of v2.3.10).
 */
export interface BatchPace {
  list(cli: RexCli): SessionListing;
  forget(cli: RexCli): void;
  now?: () => number;
}
const SLOW_LISTING_MS = 1000;

/**
 * Every failure of a read means the ordinary reader, so nothing waits for Rex's own report of a timeout: a server
 * that does not answer costs this deadline and a quarter of a second, not the two seconds of grace of other calls.
 */
const READ_GRACE_MS = 250;

function distinctHistory(rows: readonly BatchTarget[]): string[] {
  return [...new Set(rows.flatMap(r => r.history ?? []))];
}

const historyOf = (row: BatchTarget): number => row.history?.length ?? 0;

/**
 * A server's rows as reads of at most 64 sessions and 128 earlier roots each. A row with more earlier roots than one
 * read holds is the ordinary reader's. One read takes the others, in the caller's order, when they fit. Otherwise they
 * go to the fewest reads that can hold them, dealt in turn with the most earlier roots first, so the sessions and the
 * roots spread evenly. A read still over its bound gives up its row with the most earlier roots, and a read needs two
 * sessions: a row left over either way joins the first read that has room for it, and is the ordinary reader's when
 * none has (review finding A3: it took the rows dealt beside it along).
 */
function reads(rows: readonly BatchTarget[]): BatchTarget[][] {
  const fitting = rows.filter(row => historyOf(row) <= MAX_QUERIES);
  const wanted = Math.max(Math.ceil(fitting.length / MAX_ROWS), Math.ceil(distinctHistory(fitting).length / MAX_QUERIES));
  const count = Math.max(1, Math.min(wanted, Math.floor(fitting.length / 2)));
  const groups: BatchTarget[][] = Array.from({ length: count }, () => []);
  const dealt = count === 1 ? fitting : [...fitting].sort((x, y) => historyOf(y) - historyOf(x));
  dealt.forEach((row, i) => groups[i % count]!.push(row));
  const left: BatchTarget[] = [];
  for (const group of groups) {
    while (distinctHistory(group).length > MAX_QUERIES) {
      const most = Math.max(...group.map(historyOf));
      left.push(...group.splice(group.findIndex(row => historyOf(row) === most), 1));
    }
    if (group.length === 1) left.push(...group.splice(0));
  }
  for (const row of left) {
    const home = groups.find(group => group.length < MAX_ROWS && distinctHistory([...group, row]).length <= MAX_QUERIES);
    if (home) home.push(row);
    else groups.push([row]);
  }
  return groups.filter(group => group.length >= 2);
}

const slowDeadlineOf = (rows: readonly BatchTarget[]): number => slowReadDeadlineMs(rows.length, distinctHistory(rows).length);

/**
 * One read in one process; `"timeout"` when it ran past its deadline, `undefined` when the call failed otherwise or its
 * reply cannot be trusted as a whole.
 */
function readOnce(cli: RexCli, rows: readonly BatchTarget[], slow: boolean): Map<string, BatchObservation> | "timeout" | undefined {
  const expected = new Map(rows.map(({ sid, bid }) => [sid, bid]));
  const queries = distinctHistory(rows);
  const input = serializeBatch({ rows: rows.map(({ sid, bid }) => ({ sid, bid })), ...(queries.length ? { queries } : {}) });
  if (!input) return;
  const reply = cli.call("status-batch", ["do", "-e", STATUS_SCRIPT, "--args", "-", "--json"], { input, timeoutMs: slow ? slowDeadlineOf(rows) : QUICK_READ_MS, graceMs: READ_GRACE_MS });
  // Not for a connection that rex gave up on (exit 4, "timed out after 1s"): that server delays every answer, and the
  // script waits for one answer per call, so a longer read runs out of time too (8 sessions, 0.5 s per answer: 58 s with
  // the retry, 52 s without).
  if (!reply.ok && reply.kind === "timeout") return "timeout";
  const result = reply.ok ? asRecord(reply.json) : undefined;
  if (result?.["version"] !== 1 || !Array.isArray(result["rows"])) return;
  const observations = new Map<string, BatchObservation>();
  for (const item of result["rows"] as unknown[]) {
    const row = asRecord(item);
    const sid = row?.["sid"];
    const bid = row?.["bid"];
    if (!row || typeof sid !== "string" || typeof bid !== "string" || expected.get(sid) !== bid) return;
    expected.delete(sid);
    const value = observation(row, sid, bid);
    if (value) observations.set(sid, value);
  }
  const closed = closedRoots(result, rows, queries, observations);
  if (!closed) return;
  for (const { sid, history } of rows) {
    if (history?.some(id => !closed.has(id))) observations.delete(sid);
  }
  return observations;
}

/**
 * A speculative read. Never use these results to establish ownership or remove files.
 *
 * A session, a root or an earlier root that is not in its full form (`batchable`; the status reader never passes such
 * a row), and a session or a root that two rows share, end the read for the whole endpoint before anything is sent
 * (P2-R1). The rows then go out in as many reads as their number needs. Apart from the one retry below, a read that fails is not followed by another one: what was read stays, and the other rows go to the
 * ordinary reader at once.
 *
 * Each read waits one second, as a server that answers at its usual pace needs, so a server that does not answer costs
 * that second before the ordinary reader takes over (2.3.9 waited up to eight: charter status-deadline F1 of v2.3.9).
 * A read that runs past it lists the server once through `pace`: when that listing is slow too, the server is slow for
 * every call, and this read and the ones after it get the deadline of the calls they replace. When the listing fails
 * or is quick, or that deadline is one second as well (two sessions, no earlier root), the read is not tried again.
 */
export function batchStatus(cli: RexCli, rows: readonly BatchTarget[], pace?: BatchPace): Map<string, BatchObservation> {
  const observations = new Map<string, BatchObservation>();
  if (rows.length < 2 || !cli.server.startsWith("unix://")) return observations;
  const sessions = new Set<string>();
  const roots = new Set<string>();
  for (const { sid, bid, history } of rows) {
    if (!batchable({ sid, bid, history }) || sessions.has(sid) || roots.has(bid)) return observations;
    sessions.add(sid);
    roots.add(bid);
  }
  let slow = false;
  // In slow mode, how long one listing of the server took.
  let callMs = 0;
  for (const part of reads(rows)) {
    if (slow && slowDeadlineOf(part) <= callMs) continue;
    let read = readOnce(cli, part, slow);
    // Once the server is known to be slow, a read past the longer deadline ends the reads like any other failure.
    if (read === "timeout" && !slow && pace && slowDeadlineOf(part) > QUICK_READ_MS) {
      const now = pace.now ?? (() => performance.now());
      const started = now();
      const listed = pace.list(cli).ok;
      callMs = now() - started;
      // A retry costs at least one more call: when one listing takes the longer deadline or more, the retry is taken
      // to run out of time too.
      slow = listed && callMs >= SLOW_LISTING_MS && callMs < slowDeadlineOf(part);
      if (slow) {
        pace.forget(cli);
        read = readOnce(cli, part, true);
      }
    }
    if (!read || read === "timeout") break;
    for (const [sid, value] of read) observations.set(sid, value);
  }
  return observations;
}
