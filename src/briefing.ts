import { noteChange } from "./ui/output.js";
import { listProjects } from "./config.js";
import { readAllStatuses, getGitBranch } from "./status.js";
import type { ResolvedStatus } from "./status.js";
import { isRunningState } from "./status-record.js";
import type { WorkspaceState } from "./status-record.js";
import { bold, dim, green, yellow, cyan } from "./ui/ansi.js";
import { escapeControlChars } from "./ui/sanitize.js";
import { getDisplayWidth } from "./ui/width.js";
import { sym } from "./ui/symbols.js";
import { stateColor, styledDot } from "./ui/state-style.js";
import { WORKING_TREE_QUERY, dirtyPaths, gitFailure, gitOutput, hasWorkingTree, runPool, IO_CONCURRENCY } from "./utils.js";

// --- Types ---

export interface CommitSummary {
  hash: string;
  subject: string;
  author: string;
  isAgent: boolean;
}

export interface ProjectBriefing {
  name: string;
  directory: string;
  state: WorkspaceState;
  uptime: number | null;
  /** Why the state is `unknown` or `partial` (Rex), when known. */
  reason?: string;
  gitBranch: string | null;
  overnightCommits: CommitSummary[] | null;
  dirtyFiles: string[] | null;
  /** Git named more changed files than Summon reads; `dirtyFiles` is null. */
  tooManyDirty?: boolean;
  lastSession: string | null;
}

export interface BriefingSummary {
  totalProjects: number;
  activeCount: number;
  /** Workspaces whose liveness could not be read (Rex `unknown`), listed as unverified. */
  unverifiedCount: number;
  totalOvernightCommits: number;
  historyIncomplete: boolean;
  recommendation: string | null;
  allClean: boolean;
}

// --- Agent commit detection heuristic ---

const AGENT_AUTHOR_RE = /claude|copilot|agent|bot/i;
const AGENT_MESSAGE_RE = /co-authored-by:.*(claude|copilot|agent)/i;

export function isAgentCommit(author: string, message: string): boolean {
  return AGENT_AUTHOR_RE.test(author) || AGENT_MESSAGE_RE.test(message);
}

// --- Git data collection ---

type GitData = { branch: string | null; commits: CommitSummary[] | null; dirty: string[] | null; tooManyDirty?: boolean };
type GitCacheEntry = { data: GitData; timestamp: number };

const MAX_CACHE_AGE_MS = 10 * 60 * 1000; // 10 minutes

const gitDataCache = new Map<string, GitCacheEntry>();

export function resetGitDataCache(): void {
  gitDataCache.clear();
}

/**
 * SE-M1: the fields are split on NUL, which git cannot store in an author or subject, and the subject comes last, so
 * any text in it stays in it. The subject is kept raw: agent detection reads it, and display escapes it. A branch
 * without a commit has an empty history, and only this error names it.
 */
async function gitLog(directory: string, deadline?: number): Promise<{ commits: CommitSummary[] | null; emptyBranch?: string }> {
  let raw: string;
  try {
    raw = await gitOutput(directory, ["log", "--no-show-signature", "--encoding=UTF-8", "--format=%H%x00%an%x00%s", "--since=yesterday 00:00"], { deadline });
  } catch (error) {
    const failure = gitFailure(error);
    return failure.kind === "no-commits" ? { commits: [], emptyBranch: failure.branch } : { commits: null };
  }
  const commits = (raw ? raw.split("\n") : []).map(line => {
    const [hash = "", author = "", ...rest] = line.split("\0");
    const subject = rest.join("\0");
    return { hash, subject, author, isAgent: isAgentCommit(author, subject) };
  });
  return { commits };
}

async function gitStatus(directory: string, deadline?: number): Promise<Pick<GitData, "dirty" | "tooManyDirty">> {
  try {
    return { dirty: dirtyPaths(await gitOutput(directory, ["status", "--porcelain=v1", "-z"], { raw: true, deadline })) };
  } catch (error) {
    if (gitFailure(error).kind === "too-large") return { dirty: null, tooManyDirty: true };
    if ((error as { code?: unknown }).code !== 128) return { dirty: null };
  }
  try {
    // A bare repository has no working tree, so nothing in it can be dirty.
    const [bare, ...tree] = (await gitOutput(directory, ["rev-parse", "--is-bare-repository", ...WORKING_TREE_QUERY], { deadline })).split("\n");
    return { dirty: bare === "true" && !hasWorkingTree(tree.join("\n")) ? [] : null };
  } catch {
    return { dirty: null };
  }
}

export async function collectGitData(directory: string, deadline?: number): Promise<GitData> {
  const cached = gitDataCache.get(directory);
  if (cached && Date.now() - cached.timestamp <= MAX_CACHE_AGE_MS) return cached.data;

  const [head, { commits, emptyBranch }, status] = await Promise.all([
    getGitBranch(directory, deadline),
    gitLog(directory, deadline),
    gitStatus(directory, deadline),
  ]);

  const branch = emptyBranch ?? head;
  const result: GitData = { branch, commits, ...status };
  if (branch && commits && status.dirty) gitDataCache.set(directory, { data: result, timestamp: Date.now() });
  return result;
}

// --- Prioritization ---

const hasChanges = (p: ProjectBriefing): boolean => p.tooManyDirty === true || (p.dirtyFiles?.length ?? 0) > 0;

export function generateRecommendation(projects: ProjectBriefing[]): string | null {
  // Priority order:
  // 1. Active + dirty + long uptime (>8h) = stale
  const stale = projects.find(
    p => p.state === "active" && hasChanges(p) && p.uptime !== null && p.uptime > 8 * 3600000,
  );
  if (stale) return `${stale.name} (long-running, uncommitted changes)`;

  // 2. Project with overnight agent commits
  const agentWork = projects.find(p => p.overnightCommits?.some(c => c.isAgent));
  if (agentWork) return `${agentWork.name} (agent commits to review)`;

  // 3. Project with uncommitted changes
  const dirty = projects.find(hasChanges);
  if (dirty) return `${dirty.name} (uncommitted changes)`;

  return null;
}

// --- Collect all briefing data ---

export async function collectBriefingData(): Promise<{ projects: ProjectBriefing[]; summary: BriefingSummary }> {
  const registeredProjects = listProjects();
  const statuses = readAllStatuses({ batch: true, onChange: noteChange });
  const statusMap = new Map<string, ResolvedStatus>();
  for (const s of statuses) statusMap.set(s.project, s);

  const sortedProjects = [...registeredProjects].sort(([a], [b]) => a.localeCompare(b));
  const deadline = performance.now() + 5000;
  const projects = await runPool(sortedProjects, IO_CONCURRENCY, async ([name, directory]) => {
    const status = statusMap.get(name);
    const gitData = await collectGitData(directory, deadline);
    return {
      name,
      directory,
      state: status?.state ?? "stopped", // no record: never launched, nothing to verify
      uptime: status?.uptime ?? null,
      ...(status?.reason ? { reason: status.reason } : {}),
      gitBranch: gitData.branch,
      overnightCommits: gitData.commits,
      dirtyFiles: gitData.dirty,
      ...(gitData.tooManyDirty ? { tooManyDirty: true } : {}),
      lastSession: null, // Phase 5 integration point
    } satisfies ProjectBriefing;
  });

  const activeCount = projects.filter(p => isRunningState(p.state)).length;
  const unverifiedCount = projects.filter(p => p.state === "unknown").length;
  const totalOvernightCommits = projects.reduce((sum, p) => sum + (p.overnightCommits?.length ?? 0), 0);
  const allClean = projects.length > 0 && projects.every(
    p => p.gitBranch !== null && p.dirtyFiles?.length === 0 && p.overnightCommits?.length === 0,
  );

  return {
    projects,
    summary: {
      totalProjects: projects.length,
      activeCount,
      unverifiedCount,
      totalOvernightCommits,
      historyIncomplete: projects.some(p => p.overnightCommits === null),
      recommendation: generateRecommendation(projects),
      allClean,
    },
  };
}

// --- Formatting (pure functions) ---

/** `style` on each word, so a line break between two words leaves no style open. */
const styled = (text: string, style: (word: string) => string): string[] => text.split(" ").map((word) => word && style(word));

/**
 * `words` on as many lines as `width` columns need: the first line starts with `first`, the others with `rest`. A word
 * longer than a line stays whole, so a branch, a path or a command can be copied.
 */
function fit(first: string, rest: string, words: string[], width: number): string[] {
  // eslint-disable-next-line no-control-regex -- styles take no columns
  const columns = (text: string) => getDisplayWidth(text.replace(/\x1b\[[0-9;]*m/g, ""));
  const lines: string[] = [];
  let line = first + (words[0] ?? "");
  for (const word of words.slice(1)) {
    if (columns(line) + 1 + columns(word) <= width) line += ` ${word}`;
    else {
      lines.push(line.trimEnd());
      line = rest + word;
    }
  }
  return [...lines, line];
}

/** One line of a project's tree: its words, and lines of its own below it. */
interface TreeItem { words: string[]; bullets?: string[][] }

/**
 * SE-M1: names, branches, subjects and reasons come from disk or from repositories; each is escaped as it is shown.
 * `width` is the terminal's; without one (piped output) nothing is wrapped.
 */
export function formatProjectBriefing(project: ProjectBriefing, width = Infinity): string {
  const plain = (text: string): string[] => text.split(" ");
  const name = escapeControlChars(project.name);
  // UX-M2 (#601): use canonical sym glyphs so dots are consistent with ports/monitor outputs.
  const dot = styledDot(project.state);
  // D6: a restored session is not running its commands; the hint says how to restart them.
  const state = project.state === "restored" ? yellow("restored") : project.state === "unknown" ? dim("unverified") : stateColor(project.state)(project.state);
  const reason = project.reason && (project.state === "restored" || project.state === "unknown") ? styled(`(${escapeControlChars(project.reason)})`, dim) : [];
  // The state column leaves room for the longest state and gives way on a narrow terminal.
  const gap = Math.max(1, Math.min(40, width - 14) - getDisplayWidth(name));
  const lines = fit(`  ${dot} `, "    ", [...`${bold(name)}${" ".repeat(gap)}${state}`.split(" "), ...reason], width);

  const items: TreeItem[] = [
    { words: project.gitBranch ? ["Branch:", ...styled(escapeControlChars(project.gitBranch), cyan)] : plain("Branch unavailable") },
  ];

  if (project.overnightCommits === null) {
    items.push({ words: plain("Commit history unavailable") });
  } else if (project.overnightCommits.length > 0) {
    const count = project.overnightCommits.length;
    const bullets = project.overnightCommits.slice(0, 5).map((c) => ["\u2022", ...plain(escapeControlChars(c.subject)), dim(c.isAgent ? "(agent)" : "(you)")]);
    if (count > 5) bullets.push(styled(`+ ${count - 5} more`, dim));
    items.push({ words: plain(`${count} commit${count !== 1 ? "s" : ""} since yesterday`), bullets });
  } else {
    items.push({ words: plain("No new commits") });
  }

  if (project.tooManyDirty) {
    items.push({ words: styled(`${sym.warn} Too many modified files to count (uncommitted)`, yellow) });
  } else if (project.dirtyFiles === null) {
    items.push({ words: plain("Working tree status unavailable") });
  } else if (project.dirtyFiles.length > 0) {
    const count = project.dirtyFiles.length;
    items.push({ words: styled(`${sym.warn} ${count} modified file${count !== 1 ? "s" : ""} (uncommitted)`, yellow) });
  } else {
    items.push({ words: plain("Clean working tree") });
  }

  // Uptime warning for long-running workspaces
  if (project.state === "active" && project.uptime !== null && project.uptime > 8 * 3600000) {
    items.push({ words: [...plain("Workspace running for"), yellow(`${Math.floor(project.uptime / 3600000)}h`)] });
  } else if (project.lastSession) {
    items.push({ words: [...plain("Last session:"), ...styled(project.lastSession, dim)] });
  }

  items.forEach(({ words, bullets = [] }, index) => {
    const last = index === items.length - 1;
    const below = last ? "     " : "  \u2502  ";
    lines.push(...fit(`  ${last ? "\u2514" : "\u251C"}\u2500 `, below, words, width));
    for (const bullet of bullets) lines.push(...fit(`${below} `, `${below}   `, bullet, width));
  });

  return lines.join("\n");
}

export function formatBriefingHeader(width = Infinity): string {
  const title = (weekday?: "short") => `summon briefing \u2014 ${new Date().toLocaleDateString("en-US", { weekday, month: "short", day: "numeric", year: "numeric" })}`;
  // The box takes 8 columns more than its title; the day of the week goes first.
  const full = title("short");
  const shown = full.length + 8 <= width ? full : title();
  const border = "\u2550".repeat(shown.length + 4);
  return `  \u2554${border}\u2557\n  \u2551  ${bold(shown)}  \u2551\n  \u255A${border}\u255D`;
}

export function formatBriefingSummary(summary: BriefingSummary, width = Infinity): string {
  const lines: string[] = [];
  const sep = dim("\u2500".repeat(Math.min(48, Math.max(0, width - 2))));
  lines.push(`  ${sep}`);
  const counts = [
    `${summary.totalProjects} project${summary.totalProjects === 1 ? "" : "s"}`,
    `${summary.activeCount} active`,
    ...(summary.unverifiedCount > 0 ? [`${summary.unverifiedCount} unverified`] : []),
    `${summary.totalOvernightCommits} ${summary.historyIncomplete ? "known " : ""}overnight commit${summary.totalOvernightCommits === 1 ? "" : "s"}`,
  ];
  // A count stays on one line.
  lines.push(...fit("  ", "  ", counts.map((count, i) => (i === 0 ? count : `\u00B7 ${count}`)), width));
  if (summary.allClean) {
    lines.push(`  ${green(sym.ok)} All projects clean`);
  }
  if (summary.recommendation) {
    lines.push("", ...fit("  ", "  ", ["Start", "with:", ...styled(escapeControlChars(summary.recommendation), bold)], width));
  }
  return lines.join("\n");
}

export function formatFullBriefing(projects: ProjectBriefing[], summary: BriefingSummary, width = Infinity): string {
  const parts = [formatBriefingHeader(width), ""];
  for (const p of projects) {
    parts.push(formatProjectBriefing(p, width));
    parts.push("");
  }
  parts.push(formatBriefingSummary(summary, width));
  return parts.join("\n");
}

// --- Entry point ---

export async function runBriefing(): Promise<void> {
  const { projects, summary } = await collectBriefingData();
  if (projects.length === 0) {
    console.log("No projects registered. Use 'summon add <name> <path>' to register projects.");
    return;
  }
  console.log(formatFullBriefing(projects, summary, process.stdout.columns || Infinity));
}
