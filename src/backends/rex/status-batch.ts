import { REX_READ_TIMEOUT_MS } from "./cli.js";
import type { RexCli } from "./cli.js";
import { asRecord, isKindId } from "./types.js";
import { mostSevereProgramStatus, parseSessionView, viewBlockIds } from "./status.js";
import type { ProgramStatus, SessionView } from "./status.js";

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
/**
 * Rex's own deadline for one read: one second for each two calls that the ordinary reader makes in its place (one
 * `session.view` for each session, one lookup for each earlier root), from one second up to the deadline of one
 * ordinary read. A server that is slow for every call is as slow for each of those calls, so a combined read cut off
 * sooner would cost more than it saves (known issue S4 of v2.3.8). Whole seconds: `rex --timeout` takes seconds.
 */
function readDeadlineMs(sessions: number, roots: number): number {
  return Math.min(REX_READ_TIMEOUT_MS, 1000 * Math.max(1, Math.ceil((sessions + roots) / 2)));
}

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

/** One read in one process; `undefined` when the call failed or its reply cannot be trusted as a whole. */
function readOnce(cli: RexCli, rows: readonly BatchTarget[]): Map<string, BatchObservation> | undefined {
  const expected = new Map(rows.map(({ sid, bid }) => [sid, bid]));
  const queries = distinctHistory(rows);
  const input = serializeBatch({ rows: rows.map(({ sid, bid }) => ({ sid, bid })), ...(queries.length ? { queries } : {}) });
  if (!input) return;
  const reply = cli.call("status-batch", ["do", "-e", STATUS_SCRIPT, "--args", "-", "--json"], { input, timeoutMs: readDeadlineMs(rows.length, queries.length), graceMs: READ_GRACE_MS });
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
 * (P2-R1). The rows then go out in as many reads as their number needs. A read that fails is not followed by another one: what was read stays, and the other rows go to the
 * ordinary reader at once.
 */
export function batchStatus(cli: RexCli, rows: readonly BatchTarget[]): Map<string, BatchObservation> {
  const observations = new Map<string, BatchObservation>();
  if (rows.length < 2 || !cli.server.startsWith("unix://")) return observations;
  const sessions = new Set<string>();
  const roots = new Set<string>();
  for (const { sid, bid, history } of rows) {
    if (!batchable({ sid, bid, history }) || sessions.has(sid) || roots.has(bid)) return observations;
    sessions.add(sid);
    roots.add(bid);
  }
  for (const part of reads(rows)) {
    const read = readOnce(cli, part);
    if (!read) break;
    for (const [sid, value] of read) observations.set(sid, value);
  }
  return observations;
}
