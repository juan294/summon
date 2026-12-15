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

/** A speculative read. Never use these results to establish ownership or remove files. */
export function batchStatus(cli: RexCli, rows: readonly BatchTarget[]): Map<string, BatchObservation> {
  if (rows.length < 2 || rows.length > 64 || !cli.server.startsWith("unix://")) return new Map();
  const expected = new Map<string, string>();
  const roots = new Set<string>();
  for (const { sid, bid } of rows) {
    if (!isKindId(sid, "session") || !fullBlockId(bid) || expected.has(sid) || roots.has(bid)) return new Map();
    expected.set(sid, bid);
    roots.add(bid);
  }
  const queries = [...new Set(rows.flatMap(r => r.history ?? []))];
  if (queries.length > 128 || !queries.every(fullBlockId)) return new Map();
  const input = serializeBatch({ rows: rows.map(({ sid, bid }) => ({ sid, bid })), ...(queries.length ? { queries } : {}) });
  if (!input) return new Map();
  const reply = cli.call("status-batch", ["do", "-e", STATUS_SCRIPT, "--args", "-", "--json"], { input, timeoutMs: 1000 });
  const result = reply.ok ? asRecord(reply.json) : undefined;
  if (result?.["version"] !== 1 || !Array.isArray(result["rows"])) return new Map();
  const observations = new Map<string, BatchObservation>();
  for (const item of result["rows"] as unknown[]) {
    const row = asRecord(item);
    const sid = row?.["sid"];
    const bid = row?.["bid"];
    if (!row || typeof sid !== "string" || typeof bid !== "string" || expected.get(sid) !== bid) return new Map();
    expected.delete(sid);
    const value = observation(row, sid, bid);
    if (value) observations.set(sid, value);
  }
  const closed = closedRoots(result, rows, queries, observations);
  if (!closed) return new Map();
  for (const { sid, history } of rows) {
    if (history?.some(id => !closed.has(id))) observations.delete(sid);
  }
  return observations;
}
