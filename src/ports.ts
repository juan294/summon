import { note, noteChange } from "./ui/output.js";
import { promises as fsPromises } from "node:fs";
import { join } from "node:path";
import { readCappedRegularFile, readKVFromString, listProjects } from "./config.js";
import { readAllStatuses } from "./status.js";
import type { ResolvedStatus } from "./status.js";
import { isRunningState } from "./status-record.js";
import type { WorkspaceState } from "./status-record.js";
import { isTrustedContent, leadsToNoFile, portTrustLookup, readSummonFile, SummonError, SummonFileRefusedError } from "./trust.js";
import { getErrorMessage, runPool, IO_CONCURRENCY } from "./utils.js";
import type { LivePort, LivePortsResult, LivePortsStatus } from "./backends/port.js";
import { escapeControlChars } from "./ui/sanitize.js";

export interface PortAssignment {
  port: number;
  project: string;
  source: "config" | "env" | "package.json" | "framework-default";
  state: WorkspaceState;
}

const PORT_ENV_KEYS = ["PORT", "DEV_PORT", "API_PORT", "VITE_PORT", "NEXT_PORT", "DB_PORT"];

const DEV_SERVER_NAMES = new Set([
  "vite", "next", "nuxt", "astro", "remix", "webpack", "parcel",
  "serve", "http-server", "fastapi", "uvicorn", "flask", "django",
  "rails", "puma", "spring", "nodemon", "ts-node", "tsx", "deno", "bun",
]);

const RUNNER_PREFIXES = new Set(["npx", "pnpm", "yarn", "bunx", "node", "bun", "deno"]);

function isDevServerScript(script: string): boolean {
  const tokens = script.trim().split(/\s+/);
  for (const token of tokens) {
    if (token.startsWith("-")) continue;
    const name = token.split("/").pop() ?? token;
    if (DEV_SERVER_NAMES.has(name)) return true;
    if (!RUNNER_PREFIXES.has(name)) return false;
  }
  return false;
}

const FRAMEWORK_DEFAULTS: ReadonlyArray<{ pattern: string; port: number; name: string }> = [
  { pattern: "next.config", port: 3000, name: "Next.js" },
  { pattern: "vite.config", port: 5173, name: "Vite" },
  { pattern: "nuxt.config", port: 3000, name: "Nuxt" },
  { pattern: "remix.config", port: 3000, name: "Remix" },
  { pattern: "astro.config", port: 4321, name: "Astro" },
  { pattern: "svelte.config", port: 5173, name: "SvelteKit" },
];

// matchAll uses its own iterator for each script.
// BE-H2 (#591): capture the full non-whitespace token so that "3000abc" is captured as-is
// and rejected by the strict /^\d+$/ check below (not silently truncated to 3000).
const PORT_FLAG_RE = /(?:-p|--port)[=\s]+(\S+)/g;

// Extensions to probe when detecting framework config files.
const EXTENSIONS = [".js", ".mjs", ".ts", ".cjs"];

function fixedPort(raw: string | undefined): number | undefined {
  if (!raw || !/^\d+$/.test(raw)) return undefined;
  const port = Number(raw);
  return port >= 1 && port <= 65535 ? port : undefined;
}

/** A name in the listing without a file behind it: a broken link, or one that leads to itself. */
const LINK_TARGET_MISSING = "file or link target is missing";

/** Why a project file was not read, in the refusal's own words (display-safe). */
function sourceReadReason(error: unknown): string {
  if (error instanceof SummonFileRefusedError) return error.reason;
  if (leadsToNoFile(error)) return LINK_TARGET_MISSING;
  const system = error instanceof SummonError ? error.cause : error; // readSummonFile adds what a launch must say
  const { code } = system as NodeJS.ErrnoException;
  return code === "EACCES" || code === "EPERM" ? "permission denied" : escapeControlChars(getErrorMessage(system));
}

export async function detectProjectPorts(
  projectName: string,
  projectDir: string,
  state: WorkspaceState,
): Promise<PortAssignment[]> {
  const result = await projectClaims(projectName, projectDir, state, isTrustedContent);
  reportRefusals(result.notes);
  return result.assignments;
}

export interface ClaimNote {
  project: string;
  source: "directory" | ".summon" | "trust.json" | "package.json";
  reason: string;
}

function reportRefusals(notes: ClaimNote[]): void {
  for (const { project, source, reason } of notes) {
    if (source === ".summon" && reason !== UNTRUSTED) {
      note(`${escapeControlChars(project)}: .summon not read (${reason}); its port claims are skipped`);
    }
  }
}

function packageScripts(raw: string): unknown[] {
  const pkg: unknown = JSON.parse(raw);
  if (pkg && typeof pkg === "object" && !Array.isArray(pkg)) {
    if (!("scripts" in pkg)) return [];
    const { scripts } = pkg;
    if (scripts && typeof scripts === "object" && !Array.isArray(scripts)) return Object.values(scripts);
  }
  throw new Error("invalid package or scripts");
}

const UNTRUSTED = "not trusted";

async function projectClaims(projectName: string, projectDir: string, state: WorkspaceState, trusted: ReturnType<typeof portTrustLookup>) {
  const assignments: PortAssignment[] = [];
  const notes: ClaimNote[] = [];
  const omit = (source: ClaimNote["source"], reason: string) => notes.push({ project: projectName, source, reason });
  const seenPorts = new Set<number>();
  const add = (port: number | undefined, source: PortAssignment["source"]) => {
    if (port === undefined || seenPorts.has(port)) return;
    seenPorts.add(port);
    assignments.push({ port, project: projectName, source, state });
  };

  let entries: Set<string> | undefined;
  try {
    entries = new Set(await fsPromises.readdir(projectDir));
  } catch {
    omit("directory", "missing or inaccessible");
  }

  // An inaccessible listing can still allow reads by name. A listed but missing target can be a broken symlink.
  try {
    const content = readSummonFile(projectDir);
    if (content !== null) {
      const match = trusted(projectDir, content);
      if (match === undefined) omit("trust.json", "trust database unavailable");
      else if (!match) omit(".summon", UNTRUSTED);
      else {
        const config = readKVFromString(content);
        for (const key of PORT_ENV_KEYS) add(fixedPort(config.get(`env.${key}`)), "config");
      }
    } else if (entries?.has(".summon")) throw new Error(LINK_TARGET_MISSING);
  } catch (error) {
    const reason = sourceReadReason(error);
    omit(".summon", reason);
  }

  try {
    const raw = readCappedRegularFile(join(projectDir, "package.json"), reason => new Error(reason));
    if (raw !== null) {
      const scripts = packageScripts(raw);
      if (scripts.some(script => typeof script !== "string")) omit("package.json", "invalid package or scripts");
      for (const script of scripts) {
        if (typeof script !== "string" || !isDevServerScript(script)) continue;
        for (const match of script.matchAll(PORT_FLAG_RE)) add(fixedPort(match[1]), "package.json");
      }
    } else if (entries?.has("package.json")) omit("package.json", LINK_TARGET_MISSING);
  } catch (error) {
    omit("package.json", error instanceof SyntaxError ? "invalid JSON" : sourceReadReason(error));
  }

  for (const fw of FRAMEWORK_DEFAULTS) {
    if (seenPorts.has(fw.port)) continue;
    if (EXTENSIONS.some(ext => entries?.has(fw.pattern + ext))) add(fw.port, "framework-default");
  }
  return { assignments, notes };
}

/** The macOS ephemeral range starts here: agents and helpers listen above it, dev servers below (owner decision D1). */
export const EPHEMERAL_FROM = 49152;

/** A live port with the workspace it was read from. */
export interface LivePortRow extends LivePort {
  project: string;
  state: WorkspaceState;
  /** In the ephemeral range; `summon ports` hides it unless a project claims the port. */
  ephemeral: boolean;
}

/** A port a running workspace holds while another project claims it: that project's server cannot start. */
export interface HeldConflict {
  port: number;
  holder: string;
  pane: string;
  process: string | null;
  claimants: Array<{ project: string; source: PortAssignment["source"] }>;
}

/** Why a running workspace's live ports are missing or incomplete. */
export interface LiveNote {
  project: string;
  status: Exclude<LivePortsStatus, "ok">;
  reason: string;
}

export interface PortsReport {
  assignments: PortAssignment[];
  /** Ports claimed (statically) by more than one project. */
  conflicts: Map<number, string[]>;
  /** How many registered projects were read (an empty result means something different with none). */
  projectCount: number;
  /** Live ports of running workspaces, sorted by port. */
  live: LivePortRow[];
  held: HeldConflict[];
  notes: LiveNote[];
  claimNotes?: ClaimNote[];
  /** Running workspaces whose backend has live ports (Rex). */
  liveWorkspaces: number;
  /** Of those, the ones read completely or partially. */
  readWorkspaces: number;
}

async function readLive(statuses: readonly ResolvedStatus[]): Promise<Pick<PortsReport, "live" | "notes" | "liveWorkspaces" | "readWorkspaces">> {
  // D6: a restored workspace's commands are not running, so its live ports are not read; a note says how to restart them.
  const running = statuses.filter((status) => isRunningState(status.state));
  // A Rex workspace that could not be verified may hold ports nobody read; one recorded as ended holds none.
  const notes: LiveNote[] = statuses.filter((status) => status.state === "unknown" && status.backend === "rex" && !status.endedAt)
    .map((status) => ({ project: status.project, status: "unavailable", reason: status.reason ?? "could not be verified" }));
  for (const status of statuses) {
    if (status.state === "restored") notes.push({ project: status.project, status: "unavailable", reason: `workspace restored; its commands are not running; run summon ${status.project}` });
  }
  if (running.length === 0) return { live: [], notes, liveWorkspaces: 0, readWorkspaces: 0 };
  // Loaded only when a workspace runs: the backends are not part of a static-only read.
  const [{ workspaceBackendFor }, { createLiveBudget }] = await Promise.all([import("./backends/workspace.js"), import("./backends/live-budget.js")]);
  const readable = running.flatMap((status) => {
    const read = workspaceBackendFor(status.backend).livePorts;
    if (read) return [{ status, read }];
    notes.push({ project: status.project, status: "unsupported", reason: `Ghostty does not report live ports for ${status.project}` });
    return [];
  });
  const budget = createLiveBudget();
  const results = await runPool(readable, IO_CONCURRENCY, async ({ status, read }): Promise<LivePortsResult> => {
    try {
      return await read(status.project, status, budget);
    } catch (error) {
      return { status: "unavailable", ports: [], reason: getErrorMessage(error) };
    }
  });
  const live: LivePortRow[] = [];
  let readWorkspaces = 0;
  results.forEach((result, index) => {
    const { status } = readable[index]!;
    if (result.status === "ok" || result.status === "partial") readWorkspaces++;
    if (result.status !== "ok") notes.push({ project: status.project, status: result.status, reason: result.reason ?? result.status });
    for (const port of result.ports) live.push({ ...port, project: status.project, state: status.state, ephemeral: port.port >= EPHEMERAL_FROM });
  });
  live.sort((a, b) => a.port - b.port || a.project.localeCompare(b.project) || a.address.localeCompare(b.address));
  return { live, notes, liveWorkspaces: readable.length, readWorkspaces };
}

/** Held conflicts: one per port, holder and pane (a server bound on two addresses is one holder). */
function heldConflicts(live: readonly LivePortRow[], assignments: readonly PortAssignment[]): HeldConflict[] {
  const held: HeldConflict[] = [];
  const seen = new Set<string>();
  for (const row of live) {
    const claimants = assignments.filter((a) => a.port === row.port && a.project !== row.project).map((a) => ({ project: a.project, source: a.source }));
    const key = `${row.port}\n${row.project}\n${row.pane}`;
    if (claimants.length === 0 || seen.has(key)) continue;
    seen.add(key);
    held.push({ port: row.port, holder: row.project, pane: row.pane, process: row.process, claimants });
  }
  return held;
}

/** `<pane> (<process>)`, display-safe; the process is left out when the server cannot tell. */
export function holderLabel(pane: string, process: string | null): string {
  return escapeControlChars(process ? `${pane} (${process})` : pane);
}

/** The line `summon ports` and `summon doctor` print for a held conflict. */
export function heldLine(held: HeldConflict): string {
  const claimants = held.claimants.map((c) => `${c.project} (${c.source})`);
  const who = claimants.length === 1 ? `${claimants[0]} claims it` : `${claimants.slice(0, -1).join(", ")} and ${claimants.at(-1)} claim it`;
  return `Port ${held.port} is held by ${escapeControlChars(held.holder)}/${holderLabel(held.pane, held.process)}; ${escapeControlChars(who)}`;
}

/**
 * One line per reason: the projects whose live ports are incomplete, and the API note once (it names no project).
 * N3: a project with several notes for one reason (one per unverified launch) is named once, with its count.
 */
export function liveNoteLines(notes: readonly LiveNote[]): string[] {
  const byReason = new Map<string, Map<string, number>>();
  for (const note of notes) {
    const key = note.status === "unsupported" ? `\u0000${note.reason}` : note.reason;
    const counts = byReason.get(key) ?? new Map<string, number>();
    counts.set(note.project, (counts.get(note.project) ?? 0) + 1);
    byReason.set(key, counts);
  }
  const named = (counts: Map<string, number>): string =>
    [...counts].map(([project, count]) => (count > 1 ? `${project} ×${count}` : project)).join(", ");
  return [...byReason].map(([key, counts]) => key.startsWith("\u0000")
    ? escapeControlChars(key.slice(1))
    : `live ports incomplete for ${escapeControlChars(named(counts))} (${escapeControlChars(key)})`);
}

/** Refused .summon reads already have a single stderr notice. Group the projects affected by one trust failure. */
export function claimNoteLines(notes: ClaimNote[] = []): string[] {
  const lines: string[] = [];
  const affected: string[] = [];
  for (const { project, source, reason } of notes) {
    if (source === "trust.json") affected.push(project);
    else if (source !== ".summon" || reason === UNTRUSTED) lines.push(`${project}: ${source} claims skipped (${reason})`);
  }
  if (affected.length) lines.push(`.summon claims skipped for ${affected.join(", ")}`);
  return lines.map(line => escapeControlChars(line));
}

export async function detectAllPorts(): Promise<PortsReport> {
  const projects = listProjects();
  const statuses = readAllStatuses({ batch: true, onChange: noteChange });
  const statusMap = new Map(statuses.map((status) => [status.project, status.state]));

  const entries = [...projects];
  const trusted = portTrustLookup();
  const [perProject, liveRead] = await Promise.all([
    runPool(entries, IO_CONCURRENCY, ([name, dir]) => projectClaims(name, dir, statusMap.get(name) ?? "stopped", trusted)),
    readLive(statuses),
  ]);
  const allAssignments = perProject.flatMap(r => r.assignments);
  const claimNotes = perProject.flatMap(r => r.notes);
  reportRefusals(claimNotes);

  // Sort by port number
  allAssignments.sort((a, b) => a.port - b.port);

  // Build conflict map
  const portProjects = new Map<number, string[]>();
  for (const a of allAssignments) {
    const list = portProjects.get(a.port) ?? [];
    list.push(a.project);
    portProjects.set(a.port, list);
  }
  const conflicts = new Map<number, string[]>();
  for (const [port, projs] of portProjects) {
    if (projs.length > 1) conflicts.set(port, projs);
  }

  return { assignments: allAssignments, conflicts, projectCount: entries.length, ...(claimNotes.length ? { claimNotes } : {}), ...liveRead, held: heldConflicts(liveRead.live, allAssignments) };
}
