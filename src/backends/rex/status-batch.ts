import type { RexCli } from "./cli.js";
import { asRecord, isKindId } from "./types.js";
import { mostSevereProgramStatus, parseSessionView, viewBlockIds } from "./status.js";
import type { ProgramStatus, SessionView } from "./status.js";

// A connection must attach before it can read another session. No implicit targets,
// commands or interpolated script text. Only the requested identities go to stdin.
const STATUS_SCRIPT = `
local listing = assert(rex.call("session.list"))
local live, rows = {}, {}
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
return {version=1, rows=rows}
`;

export interface BatchTarget {
  sid: string;
  bid: string;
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

/** A speculative read. Never use these results to establish ownership or remove files. */
export function batchStatus(cli: RexCli, rows: readonly BatchTarget[]): Map<string, BatchObservation> {
  if (rows.length < 2 || rows.length > 64 || !cli.server.startsWith("unix://")) return new Map();
  const expected = new Map<string, string>();
  const roots = new Set<string>();
  for (const { sid, bid } of rows) {
    if (!isKindId(sid, "session") || !isKindId(bid, "block") || expected.has(sid) || roots.has(bid)) return new Map();
    expected.set(sid, bid);
    roots.add(bid);
  }
  const input = serializeBatch({ rows });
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
  return observations;
}
