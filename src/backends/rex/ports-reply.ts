/**
 * The terminal `ports` reply (API revision 16 and later) as Summon reads it, and the one rule that sums up the replies
 * of a workspace: a leaf module, so `inspect`'s status code reads ports the way `summon ports` and `summon doctor` do
 * without loading the side-by-side live read (backends/rex/ports.ts). AR-M1.
 */
import { basename } from "node:path";
import type { LivePort, LivePortsStatus } from "../port.js";
import { asRecord } from "./types.js";
import type { RexFailure } from "./types.js";

export const PORTS_METHOD = "com.superlogical.terminal.ports";
/** Rex's own `--timeout` for one `ports` call; a healthy server answers in about 25 ms (measured 2026-11-19). */
export const PORTS_CALL_TIMEOUT_MS = 2000;
export const PORTS_UNSUPPORTED = "this Rex server has no live ports (needs API 16 or later)";
/** A server that has the method, asked about a pane that cannot answer it. */
export const PANE_PORTS_UNSUPPORTED = "this pane does not support live ports";
export const PORTS_TIMED_OUT = "timed out";
const PARTIAL_PROCESSES = "some processes could not be read; a port may be missing";
const TRUNCATED = "more ports than one reply holds; some are not shown";
const UNREADABLE = "unreadable ports reply";
/** The capability probe: one `api describe` of the method per server (`summon ports`, `doctor`) or per `inspect` that met a "no method" answer. */
export const PORTS_DESCRIBE_ARGV: readonly string[] = ["api", "describe", PORTS_METHOD];

/** What a server without the method answers to `block call <block> ports` (preview.19, 2026-11-17). */
export const NO_PORTS_METHOD_RE = /has no method "ports"/;

/** One port as a reply gives it, before it is placed on a pane. */
export type ReplyPort = Omit<LivePort, "pane" | "recorded">;

export interface ParsedPorts {
  status: Exclude<LivePortsStatus, "unavailable">;
  ports: ReplyPort[];
  reason?: string;
}

function processLabel(entry: Record<string, unknown> | undefined): string | null {
  if (!entry) return null;
  for (const key of ["script", "argv0", "name"]) {
    const value = entry[key];
    if (typeof value === "string" && value !== "") return value.includes("/") ? basename(value) || value : value;
  }
  return null;
}

/**
 * One `block call ports` answer. The schema's rules: an unknown `status` is `partial`; an entry with a protocol
 * other than `tcp` is skipped; a missing `pid` means the holder is unknown (and the reply partial); a truncated
 * reply lists only some ports.
 */
export function parsePortsReply(json: unknown): ParsedPorts {
  const reply = asRecord(json);
  const rawPorts = reply?.["ports"];
  if (!reply || !Array.isArray(rawPorts)) return { status: "partial", ports: [], reason: UNREADABLE };
  const processes = new Map<number, Record<string, unknown>>();
  if (Array.isArray(reply["processes"])) {
    for (const item of reply["processes"] as unknown[]) {
      const entry = asRecord(item);
      if (entry && Number.isInteger(entry["pid"])) processes.set(entry["pid"] as number, entry);
    }
  }
  const reasons = new Set<string>();
  let status: ParsedPorts["status"] = reply["status"] === "ok" || reply["status"] === "unsupported" ? reply["status"] : "partial";
  if (status === "partial") reasons.add(PARTIAL_PROCESSES);
  const ports: ReplyPort[] = [];
  for (const item of rawPorts as unknown[]) {
    const entry = asRecord(item);
    const port = entry?.["port"];
    if (!entry || entry["protocol"] !== "tcp" || typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535 || typeof entry["address"] !== "string") continue;
    const pid = Number.isInteger(entry["pid"]) ? (entry["pid"] as number) : null;
    if (pid === null) {
      status = "partial";
      reasons.add(PARTIAL_PROCESSES);
    }
    ports.push({ port, address: entry["address"], process: pid === null ? null : processLabel(processes.get(pid)), pid });
  }
  if (reply["truncated"] === true) {
    status = "partial";
    reasons.add(TRUNCATED);
  }
  if (status === "unsupported") return { status, ports: [], reason: PANE_PORTS_UNSUPPORTED };
  return { status, ports, ...(reasons.size > 0 ? { reason: [...reasons].join("; ") } : {}) };
}


/** One pane's answer to `ports`: a failed call, the server's "no such method" answer, or a reply. */
export type PaneReply =
  | { pane: string; failed: string }
  | { pane: string; noMethod: true }
  | { pane: string; parsed: ParsedPorts };

/**
 * One pane's failed `ports` call as a reply (WB I4: `inspect` and `ports` decide it alike): the server's "no method"
 * answer, a timeout, or another failure with `reason` (the failure's own unless the caller words it).
 */
export function failedReply(pane: string, failure: Pick<RexFailure, "kind" | "reason">, reason: string = failure.reason): PaneReply {
  if (NO_PORTS_METHOD_RE.test(failure.reason)) return { pane, noMethod: true };
  return { pane, failed: failure.kind === "timeout" ? PORTS_TIMED_OUT : reason };
}

/** One note that names its panes: `pane a <one>`, or `2 panes <many> (a, b)`; `many` is `one` unless the verb changes. */
function panesNote(panes: readonly string[], one: string, many: string = one): string {
  return panes.length === 1 ? `pane ${panes[0]} ${one}` : `${panes.length} panes ${many} (${[...new Set(panes)].join(", ")})`;
}

/**
 * The status of a workspace's live ports from the answers of its panes (AR-M1: `inspect`, `ports` and `doctor` share
 * it). A pane without the method or that answers unsupported is named; the server has no live ports only when every
 * pane that answered lacks the method and nothing else went wrong. A pane that did not answer in time (`failed:
 * PORTS_TIMED_OUT`, whether the deadline or Rex's own timeout ended it) is named too, unless no pane answered at all:
 * then the read just timed out (WB I4: one wording for `inspect` and `ports`).
 */
export function summarizePortReplies(replies: readonly PaneReply[]): { status: LivePortsStatus; reason?: string } {
  const reasons = new Set<string>();
  const timedOut: string[] = [];
  const unsupported: string[] = [];
  let read = 0;
  let noMethod = 0;
  for (const reply of replies) {
    if ("failed" in reply) {
      if (reply.failed === PORTS_TIMED_OUT) timedOut.push(reply.pane);
      else reasons.add(`pane ${reply.pane} did not answer (${reply.failed})`);
    } else if ("noMethod" in reply) {
      unsupported.push(reply.pane);
      noMethod++;
    } else if (reply.parsed.status === "unsupported") {
      unsupported.push(reply.pane);
    } else {
      read++;
      if (reply.parsed.reason) reasons.add(reply.parsed.reason);
    }
  }
  if (read === 0 && unsupported.length > 0 && noMethod === unsupported.length && reasons.size === 0 && timedOut.length === 0) return { status: "unsupported", reason: PORTS_UNSUPPORTED };
  const onlyTimeouts = read === 0 && unsupported.length === 0 && reasons.size === 0;
  const notes = [
    ...(timedOut.length === 0 ? [] : [onlyTimeouts ? PORTS_TIMED_OUT : panesNote(timedOut, "did not answer in time")]),
    ...reasons,
    ...(unsupported.length === 0 ? [] : [panesNote(unsupported, "does not support live ports", "do not support live ports")]),
  ];
  if (notes.length === 0) return { status: "ok" };
  return { status: read === 0 ? "unavailable" : "partial", reason: notes.join("; ") };
}
