import { existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { escapeControlChars, isDisplaySafe } from "../../ui/sanitize.js";
import { BUNDLE_NAMES, resolveBlockSession } from "./cli.js";
import type { RexCli } from "./cli.js";
import { isKindId } from "./types.js";
import type { RexFailure, RexResult } from "./types.js";

/**
 * Rex app clients (plan P7): deterministic choice of the app that shows a session, and the
 * open-and-wait fallback when none is connected.
 */

export interface AppClient {
  clientId: string;
  /** RFC 3339, as the server reports it. */
  connectedAt: string;
  /** `connected`, or `lost` while the server waits for a reconnect; a missing value counts as connected. */
  connectionState: string;
  label?: string;
  sessionIds: string[];
}

export interface AppClientChoice {
  chosen: AppClient;
  /** The other apps of the preferred set, newest first: the ones a several-apps notice names. */
  others: AppClient[];
  /**
   * Charter F1 (v2.3.6): the connected apps outside the preferred set, newest first. Only a caller inside Rex has
   * them (the apps not attached to its session). `showInApp` asks them after every preferred app refused; no notice
   * names them until one of them takes the session.
   */
  rest?: AppClient[];
}

export type AppPick =
  | { kind: "chosen"; choice: AppClientChoice }
  | { kind: "none" }
  | { kind: "failed"; reason: string };

export function appUnavailable(pick: Exclude<AppPick, { kind: "chosen" }>, project: string): string {
  if (pick.kind === "failed") return `the Rex app clients cannot be listed (${pick.reason.replace(/^Error: /, "")}); run summon doctor`;
  return `no Rex app is connected; open Rex and pick [${project}]`;
}

/** Clock seam for the wait loop (tests inject a fake). */
export interface WaitClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export const realClock: WaitClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface PollOptions {
  timeoutMs: number;
  intervalMs: number;
  clock: WaitClock;
}

/** Poll `read` every `intervalMs` until it yields a value or the deadline would pass before the next read. */
export async function pollUntil<T>(read: () => T | undefined, options: PollOptions): Promise<T | undefined> {
  const deadline = options.clock.now() + options.timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (options.clock.now() + options.intervalMs > deadline) return undefined;
    await options.clock.sleep(options.intervalMs);
  }
}

/** App clients from a `client.list` answer: kind `app`; `lost` clients are dropped unless `includeLost`. */
export function parseAppClients(json: unknown, options: { includeLost?: boolean } = {}): AppClient[] {
  if (!json || typeof json !== "object") return [];
  const clients = (json as Record<string, unknown>)["clients"];
  if (!Array.isArray(clients)) return [];
  const result: AppClient[] = [];
  for (const item of clients as unknown[]) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const info = raw["info"];
    const kind = info && typeof info === "object" ? (info as Record<string, unknown>)["kind"] : undefined;
    const connectionState = typeof raw["connection_state"] === "string" ? raw["connection_state"] : "connected";
    if (kind !== "app" || (connectionState === "lost" && !options.includeLost)) continue;
    if (typeof raw["client_id"] !== "string" || typeof raw["connected_at"] !== "string") continue;
    // Server text: an id Summon could not pass back as one argv element is dropped, and display
    // text is escaped before it reaches the terminal (like errors, pane titles, program status).
    if (!isDisplaySafe(raw["client_id"]) || raw["client_id"].startsWith("-")) continue;
    const label = (info as Record<string, unknown>)["label"];
    const sessionIds = Array.isArray(raw["session_ids"]) ? (raw["session_ids"] as unknown[]).filter((id): id is string => typeof id === "string") : [];
    result.push({ clientId: raw["client_id"], connectedAt: raw["connected_at"], connectionState: escapeControlChars(connectionState), ...(typeof label === "string" ? { label: escapeControlChars(label) } : {}), sessionIds });
  }
  return result;
}

/** `client.list { kinds: ["app"] }` on the bound server (one call; callers filter by session). */
export function listAppClients(cli: RexCli, options: { includeLost?: boolean } = {}): { ok: true; clients: AppClient[] } | RexFailure {
  const result = cli.call("client-ls", ["api", "call", "client.list", "-"], { input: JSON.stringify({ kinds: ["app"] }) });
  if (!result.ok) return result;
  return { ok: true, clients: parseAppClients(result.json, options) };
}

/** Newest `connected_at` first; equal timestamps resolve to the lexicographically smallest client id. */
function newestFirst(apps: readonly AppClient[]): AppClient[] {
  return [...apps].sort((a, b) => {
    const byTime = Date.parse(b.connectedAt) - Date.parse(a.connectedAt);
    if (byTime !== 0 && !Number.isNaN(byTime)) return byTime;
    return a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0;
  });
}

/**
 * Plan P7: the apps attached to the caller's canonical session ID when any, else every
 * app; within the set the newest `connected_at` wins and equal timestamps resolve to the
 * lexicographically smallest client id. The apps outside an attached set are kept as `rest`.
 */
export function chooseAppClient(all: readonly AppClient[], preferSession?: string): AppClientChoice | undefined {
  const attached = preferSession ? all.filter((c) => c.sessionIds.includes(preferSession)) : [];
  const preferred = newestFirst(attached.length > 0 ? attached : all);
  const chosen = preferred[0];
  if (!chosen) return undefined;
  const rest = attached.length > 0 ? newestFirst(all.filter((c) => !attached.includes(c))) : [];
  return { chosen, others: preferred.slice(1), ...(rest.length > 0 ? { rest } : {}) };
}

/** Show a session (and window) in an app client: `rex -C <client> do session.select …`. */
export function selectInApp(cli: RexCli, clientId: string, sessionId: string, windowId?: string): RexResult {
  const argv = ["-C", clientId, "do", "session.select", `session_id=${sessionId}`];
  if (windowId) argv.push(`window_id=${windowId}`);
  argv.push("--json");
  return cli.call("do-select", argv);
}

/** Where a session is shown: the app that took it, the other candidates, and why the preferred app did not take it. */
export type ShownInApp = { ok: true; choice: AppClientChoice; refused?: string };

/**
 * Show a session in the chosen app, else in the next candidate: an app with Remote Control off refuses every action
 * (known issue S3 of v2.3.4). The preferred apps come first, then the apps outside that set (`rest`, charter F1 of
 * v2.3.6): the only app attached to a caller inside Rex may be the one that refuses. When no app takes it, the
 * preferred app's failure is the answer. A timeout or a signal ends the walk: that app may still show the session, each
 * further app could hold the command as long again, and Ctrl+C must not move on to another app (rex's own exit on
 * Ctrl+C is classified as a signal).
 */
export function showInApp(cli: RexCli, choice: AppClientChoice, sessionId: string, windowId?: string): ShownInApp | RexFailure {
  const preferred = [choice.chosen, ...choice.others];
  const rest = choice.rest ?? [];
  let first: RexFailure | undefined;
  for (const app of [...preferred, ...rest]) {
    const selected = selectInApp(cli, app.clientId, sessionId, windowId);
    if (selected.ok) {
      // An app outside the preferred set took it: every preferred app refused, and the notice names them all.
      const taken: AppClientChoice = preferred.includes(app)
        ? { chosen: app, others: preferred.filter((other) => other !== app), ...(choice.rest ? { rest: choice.rest } : {}) }
        : { chosen: app, others: [...preferred, ...rest.filter((other) => other !== app)] };
      return { ok: true, choice: taken, ...(first ? { refused: first.reason } : {}) };
    }
    first ??= selected;
    if (selected.kind === "timeout" || selected.kind === "signal") break;
  }
  return first!;
}

function describeClient(choice: AppClientChoice): string {
  const { chosen } = choice;
  return chosen.label ? `${chosen.label} (${chosen.clientId})` : chosen.clientId;
}

/** `refused`: why the preferred app did not take the session (`showInApp`); it is then the first of `others`. */
export function multipleAppsNotice(choice: AppClientChoice, refused?: string): string {
  const others = choice.others.map((c, i) => (i === 0 && refused !== undefined ? `${c.clientId} (${refused})` : c.clientId));
  return `Several Rex apps are connected; using ${describeClient(choice)}, not ${others.join(", ")}`;
}

/** Resolve a caller's block selector only when the session preference can affect the choice. */
export function pickAppClient(cli: RexCli, callerSelector?: string): AppPick {
  const listed = listAppClients(cli);
  if (!listed.ok) return { kind: "failed", reason: listed.reason };
  const preferSession = listed.clients.length > 1 && isKindId(callerSelector, "block")
    ? resolveBlockSession(cli, callerSelector)
    : callerSelector;
  const choice = chooseAppClient(listed.clients, preferSession ?? undefined);
  return choice ? { kind: "chosen", choice } : { kind: "none" };
}

/** Poll `client.list` until an app client is connected or the deadline passes. */
export async function waitForAppClient(cli: RexCli, preferSession: string | undefined, options: PollOptions): Promise<AppPick> {
  let last: AppPick = { kind: "none" };
  await pollUntil(() => {
    last = pickAppClient(cli, preferSession);
    return last.kind === "chosen" ? last : undefined;
  }, options);
  return last;
}

/** First installed Rex app bundle: /Applications first, then ~/Applications (same bundles as the CLI search). */
export function discoverRexApp(exists: (path: string) => boolean = existsSync, home: string = homedir()): string | null {
  for (const dir of ["/Applications", join(home, "Applications")]) {
    for (const name of BUNDLE_NAMES) {
      const candidate = join(dir, name);
      if (exists(candidate)) return candidate;
    }
  }
  return null;
}

/** `open -a <bundle>`; false when launching failed (the caller reports and continues). */
export function openRexApp(bundlePath: string, exec: (file: string, args: string[], options: { stdio: "ignore"; timeout: number }) => unknown = execFileSync): boolean {
  try {
    exec("/usr/bin/open", ["-a", bundlePath], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}
