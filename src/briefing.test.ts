import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./config.js", async (importOriginal) => {
  const original = (await importOriginal()) as typeof import("./config.js");
  return { ...original, listProjects: vi.fn().mockReturnValue([]) };
});
vi.mock("./status.js", async (importOriginal) => {
  const original = (await importOriginal()) as typeof import("./status.js");
  return {
    ...original,
    readAllStatuses: vi.fn().mockReturnValue([]),
    getGitBranch: vi.fn().mockReturnValue(null),
  };
});
// briefing.ts uses execFileAsync = promisify(execFile).
// Node's real execFile has util.promisify.custom that resolves { stdout, stderr }.
// Our mock must replicate this: we attach [util.promisify.custom] to a proxy function
// whose behavior is controlled by a queue, so that promisify(execFile) produces a
// function that resolves with { stdout, stderr } on each call.
//
// The shim below mirrors the mockReturnValue / mockReturnValueOnce / mockImplementation
// surface used by existing test code.

import { promisify as _promisify } from "node:util";

let _mockExecFileDefault: string | Error = "";
const _mockExecFileQueue: Array<string | Error> = [];
// Override fn: when set, used instead of queue/default.
// QA-L1 #613: typed as () => unknown so callers can return a string stdout value
// or throw; the return is honored below. Returning void/undefined yields { stdout: "", stderr: "" }.
let _mockExecFileOverride: (() => unknown) | null = null;

// This is the actual async impl captured by promisify.custom.
// It delegates to queue/default/override, so it remains live even after
// promisify(execFile) has been called in briefing.ts.
// Recorded calls from _execFileCustomImpl — used to verify call arguments in tests
const _execFileCustomCalls: unknown[][] = [];

const _execFileCustomImpl = async (...args: unknown[]): Promise<{ stdout: string; stderr: string }> => {
  _execFileCustomCalls.push(args);
  if (_mockExecFileOverride !== null) {
    // QA-L1 #613: honor the override's return value.
    // If it returns a string, use it as stdout. If it throws, let the error propagate.
    // If it returns void/undefined/non-string, fall back to empty stdout.
    const overrideResult = _mockExecFileOverride();
    const stdout = typeof overrideResult === "string" ? overrideResult : "";
    return { stdout, stderr: "" };
  }
  const val = _mockExecFileQueue.length > 0 ? _mockExecFileQueue.shift()! : _mockExecFileDefault;
  if (val instanceof Error) {
    throw val;
  }
  return { stdout: val, stderr: "" };
};

const mockExecFile = vi.fn();
(mockExecFile as unknown as Record<symbol, unknown>)[_promisify.custom] = _execFileCustomImpl;

// Compatibility shim: mirrors vi.fn()'s mockReturnValue / mockReturnValueOnce / mockImplementation.
const execFileSync = {
  mockReturnValue(val: string) {
    _mockExecFileDefault = val;
    _mockExecFileQueue.length = 0;
    _mockExecFileOverride = null;
  },
  mockReturnValueOnce(val: string | Error) {
    _mockExecFileQueue.push(val);
    _mockExecFileOverride = null;
    return execFileSync; // chainable
  },
  mockImplementation(impl: () => unknown) {
    _mockExecFileQueue.length = 0;
    _mockExecFileOverride = impl;
  },
  get mock() { return mockExecFile.mock; },
};

vi.mock("node:child_process", async (importOriginal) => {
  const original = (await importOriginal()) as typeof import("node:child_process");
  return {
    ...original,
    execFile: mockExecFile,
  };
});

const {
  isAgentCommit,
  collectGitData,
  resetGitDataCache,
  collectBriefingData,
  formatProjectBriefing,
  formatBriefingHeader,
  formatBriefingSummary,
  formatFullBriefing,
  generateRecommendation,
  runBriefing,
} = await import("./briefing.js");
import type { ProjectBriefing, BriefingSummary, CommitSummary } from "./briefing.js";

// AR-M1 #603: import resetGitOutputCache to reset the lazy execFileAsync in utils.ts
// so that each test gets a fresh promisified function from the current mock.
const { resetGitOutputCache } = await import("./utils.js");
const { getDisplayWidth } = await import("./ui/width.js");

const { listProjects } = await import("./config.js") as unknown as {
  listProjects: ReturnType<typeof vi.fn>;
};
const { readAllStatuses, getGitBranch } = await import("./status.js") as unknown as {
  readAllStatuses: ReturnType<typeof vi.fn>;
  getGitBranch: ReturnType<typeof vi.fn>;
};
// execFileSync is defined above as a shim wrapping mockExecFile (execFile callback mock).
// It exposes mockReturnValue / mockReturnValueOnce / mockImplementation / mock
// for backward-compatible test usage.

// --- Test helpers ---

function makeBriefing(overrides?: Partial<ProjectBriefing>): ProjectBriefing {
  return {
    name: "myapp",
    directory: "/tmp/myapp",
    state: "active",
    uptime: 3600000,
    gitBranch: "main",
    overnightCommits: [],
    dirtyFiles: [],
    lastSession: null,
    ...overrides,
  };
}

function makeCommit(overrides?: Partial<CommitSummary>): CommitSummary {
  return {
    hash: "abc1234",
    subject: "feat: add login",
    author: "Juan",
    isAgent: false,
    ...overrides,
  };
}

/** `git log --format=%H%x00%an%x00%s` output for the given commits. */
function logLines(...commits: Array<[hash: string, author: string, subject: string]>): string {
  return commits.map((fields) => fields.join("\0")).join("\n");
}

function makeSummary(overrides?: Partial<BriefingSummary>): BriefingSummary {
  return {
    totalProjects: 3,
    activeCount: 1,
    unverifiedCount: 0,
    totalOvernightCommits: 5,
    historyIncomplete: false,
    recommendation: null,
    allClean: false,
    ...overrides,
  };
}

// --- isAgentCommit ---

describe("isAgentCommit", () => {
  it("detects Claude co-authored commits via message", () => {
    expect(isAgentCommit("Juan", "feat: add auth\n\nCo-Authored-By: Claude")).toBe(true);
  });

  it("detects Copilot author name", () => {
    expect(isAgentCommit("Copilot", "fix: typo")).toBe(true);
  });

  it("detects 'agent' in author name", () => {
    expect(isAgentCommit("my-agent-bot", "refactor: cleanup")).toBe(true);
  });

  it("detects 'bot' in author name", () => {
    expect(isAgentCommit("dependabot", "chore: bump dep")).toBe(true);
  });

  it("returns false for human commits", () => {
    expect(isAgentCommit("Juan", "feat: manual change")).toBe(false);
  });

  it("returns false for empty strings", () => {
    expect(isAgentCommit("", "")).toBe(false);
  });

  it("is case-insensitive for author", () => {
    expect(isAgentCommit("CLAUDE", "some commit")).toBe(true);
  });

  it("is case-insensitive for message", () => {
    expect(isAgentCommit("Juan", "fix: thing\n\nco-authored-by: COPILOT")).toBe(true);
  });
});

// --- generateRecommendation ---

describe("generateRecommendation", () => {
  it("returns null when no projects have issues", () => {
    const projects = [makeBriefing()];
    expect(generateRecommendation(projects)).toBe(null);
  });

  it("prioritizes stale active workspaces (long uptime + dirty)", () => {
    const stale = makeBriefing({
      name: "stale-app",
      state: "active",
      uptime: 10 * 3600000, // 10 hours
      dirtyFiles: ["file.ts"],
    });
    const agentWork = makeBriefing({
      name: "agent-app",
      overnightCommits: [makeCommit({ isAgent: true })],
    });
    expect(generateRecommendation([stale, agentWork])).toBe(
      "stale-app (long-running, uncommitted changes)",
    );
  });

  it("recommends projects with agent commits second", () => {
    const agentWork = makeBriefing({
      name: "agent-app",
      overnightCommits: [makeCommit({ isAgent: true, subject: "feat: automated" })],
    });
    const dirty = makeBriefing({
      name: "dirty-app",
      dirtyFiles: ["src/index.ts"],
    });
    expect(generateRecommendation([agentWork, dirty])).toBe(
      "agent-app (agent commits to review)",
    );
  });

  it("recommends dirty projects third", () => {
    const dirty = makeBriefing({
      name: "dirty-app",
      dirtyFiles: ["file.ts"],
    });
    const clean = makeBriefing({ name: "clean-app" });
    expect(generateRecommendation([clean, dirty])).toBe(
      "dirty-app (uncommitted changes)",
    );
  });

  it("returns null for empty project list", () => {
    expect(generateRecommendation([])).toBe(null);
  });

  it("does not flag stale if uptime is under 8 hours", () => {
    const project = makeBriefing({
      state: "active",
      uptime: 7 * 3600000,
      dirtyFiles: ["file.ts"],
    });
    // Should match dirty but not stale
    expect(generateRecommendation([project])).toBe("myapp (uncommitted changes)");
  });

  it("does not flag stale if no dirty files", () => {
    const project = makeBriefing({
      state: "active",
      uptime: 10 * 3600000,
      dirtyFiles: [],
    });
    expect(generateRecommendation([project])).toBe(null);
  });
});

// --- collectGitData ---

describe("collectGitData", () => {
  beforeEach(() => {
    resetGitDataCache();
    // AR-M1 #603: reset the lazy execFileAsync so tests pick up fresh mock state
    resetGitOutputCache();
    getGitBranch.mockReturnValue(null);
    execFileSync.mockReturnValue("");
  });

  it("returns branch from getGitBranch", async () => {
    getGitBranch.mockReturnValue("develop");
    const result = await collectGitData("/tmp/myapp");
    expect(result.branch).toBe("develop");
  });

  it("returns null branch when getGitBranch returns null", async () => {
    getGitBranch.mockReturnValue(null);
    const result = await collectGitData("/tmp/myapp");
    expect(result.branch).toBeNull();
  });

  it("parses overnight commits from git log output", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync
      .mockReturnValueOnce(logLines(["abc123", "Juan", "feat: add auth"], ["def456", "Claude", "fix: typo"]))
      .mockReturnValueOnce(""); // git status --porcelain

    const result = await collectGitData("/tmp/myapp");
    expect(result.commits).toHaveLength(2);
    expect(result.commits![0]!.hash).toBe("abc123");
    expect(result.commits![0]!.subject).toBe("feat: add auth");
    expect(result.commits![0]!.author).toBe("Juan");
    expect(result.commits![0]!.isAgent).toBe(false);
    expect(result.commits![1]!.isAgent).toBe(true); // "Claude" matches agent pattern
  });

  it("keeps a '|' in a subject out of the author (SE-M1)", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync
      .mockReturnValueOnce(logLines(["abc123", "Juan", "feat: a | b|Claude"]))
      .mockReturnValueOnce("");

    const result = await collectGitData("/tmp/myapp");
    expect(result.commits).toEqual([{ hash: "abc123", subject: "feat: a | b|Claude", author: "Juan", isAgent: false }]);
  });

  it("asks git for a separator a subject cannot hold (SE-M1)", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");
    await collectGitData("/tmp/separator");
    const logCall = _execFileCustomCalls.find((call) => (call[1] as string[]).includes("log"));
    expect(logCall?.[1]).toContain("--format=%H%x00%an%x00%s");
  });

  it("returns empty commits when git log returns empty", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");

    const result = await collectGitData("/tmp/myapp");
    expect(result.commits).toEqual([]);
  });

  it("marks failed Git reads as unavailable", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockImplementation(() => { throw new Error("not a git repo"); });

    const result = await collectGitData("/tmp/myapp");
    expect(result.commits).toBeNull();
    expect(result.dirty).toBeNull();
  });

  it("consumes copy and rename sources and retries a truncated status", async () => {
    getGitBranch.mockReturnValue("main");
    const dir = "/tmp/retry-status";
    for (const bad of [" M cut", "R  destination\0", "?? \0", "bad data\0"]) {
      execFileSync.mockReturnValueOnce("").mockReturnValueOnce(bad);
      expect((await collectGitData(dir)).dirty).toBeNull();
    }
    execFileSync.mockReturnValueOnce("").mockReturnValueOnce("C  copy\0from\0R  renamed\0to\0 M spaced \0");
    expect((await collectGitData(dir)).dirty).toEqual(["copy", "renamed", "spaced "]);
  });

  it("retries a missing branch even when both other reads completed", async () => {
    getGitBranch.mockReturnValueOnce(null).mockReturnValue("main");
    execFileSync.mockReturnValue("");
    expect((await collectGitData("/tmp/branch-retry")).branch).toBeNull();
    expect((await collectGitData("/tmp/branch-retry")).branch).toBe("main");
  });

  it("does not start a child after the briefing deadline or cache an expired result", async () => {
    getGitBranch.mockReturnValue(null);
    const before = _execFileCustomCalls.length;
    expect(await collectGitData("/tmp/expired", performance.now() - 1)).toEqual({ branch: null, commits: null, dirty: null });
    expect(_execFileCustomCalls).toHaveLength(before);
    getGitBranch.mockReturnValue("main");
    expect(await collectGitData("/tmp/expired")).toEqual({ branch: "main", commits: [], dirty: [] });
  });

  it("parses dirty files from git status --porcelain", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync
      .mockReturnValueOnce("") // git log
      .mockReturnValueOnce("M  src/index.ts\0?? new-file.ts\0");

    const result = await collectGitData("/tmp/myapp");
    expect(result.dirty).toEqual(["src/index.ts", "new-file.ts"]);
  });

  it("returns empty dirty when status is clean", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");

    const result = await collectGitData("/tmp/myapp");
    expect(result.dirty).toEqual([]);
  });

  it("returns cached data on second call for same directory", async () => {
    getGitBranch.mockReturnValue("develop");
    execFileSync
      .mockReturnValueOnce(logLines(["abc123", "Juan", "feat: add auth"]))
      .mockReturnValueOnce(" M src/index.ts\0");

    const first = await collectGitData("/tmp/cached-project");
    const callsAfterFirst = getGitBranch.mock.calls.length;

    const second = await collectGitData("/tmp/cached-project");
    const callsAfterSecond = getGitBranch.mock.calls.length;

    // Second call should not invoke any git commands
    expect(callsAfterSecond).toBe(callsAfterFirst);
    // Should return identical data
    expect(second).toEqual(first);
    expect(second.branch).toBe("develop");
    expect(second.commits).toHaveLength(1);
  });

  it("does not use cache for different directories", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");

    await collectGitData("/tmp/project-a");
    const callsAfterFirst = getGitBranch.mock.calls.length;

    await collectGitData("/tmp/project-b");
    const callsAfterSecond = getGitBranch.mock.calls.length;

    // Second call with different directory should invoke git commands
    expect(callsAfterSecond).toBeGreaterThan(callsAfterFirst);
  });

  it("resetGitDataCache clears the cache", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");

    await collectGitData("/tmp/reset-test");
    const callsAfterFirst = getGitBranch.mock.calls.length;

    resetGitDataCache();

    await collectGitData("/tmp/reset-test");
    const callsAfterSecond = getGitBranch.mock.calls.length;

    // After reset, same directory should invoke git commands again
    expect(callsAfterSecond).toBeGreaterThan(callsAfterFirst);
  });
});

// --- collectBriefingData ---

describe("collectBriefingData", () => {
  beforeEach(() => {
    resetGitDataCache();
    resetGitOutputCache(); // AR-M1 #603
    listProjects.mockReturnValue([]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue(null);
    execFileSync.mockReturnValue("");
  });

  it.each(["history", "status"])("preserves the other read when %s is unavailable", async (failed) => {
    listProjects.mockReturnValue([["app", "/tmp/app"]]);
    const failure = new Error("Git read failed");
    execFileSync.mockReturnValueOnce(failed === "history" ? failure : logLines(["abc", "Juan", "Reviewed commit"]))
      .mockReturnValueOnce(failed === "status" ? failure : "?? local.txt\0");

    const { projects, summary } = await collectBriefingData();
    const output = formatFullBriefing(projects, summary);
    expect(output).toContain(failed === "history" ? "Commit history unavailable" : "Working tree status unavailable");
    expect(output).toContain(failed === "history" ? "1 modified file" : "Reviewed commit");
    expect(output).not.toContain("All projects clean");
  });

  it("returns empty projects when none registered", async () => {
    const { projects, summary } = await collectBriefingData();
    expect(projects).toEqual([]);
    expect(summary.totalProjects).toBe(0);
    expect(summary.activeCount).toBe(0);
    expect(summary.totalOvernightCommits).toBe(0);
  });

  it("builds briefing from registered projects and statuses", async () => {
    listProjects.mockReturnValue([["myapp", "/tmp/myapp"]]);
    readAllStatuses.mockReturnValue([
      { project: "myapp", state: "active", uptime: 3_600_000 },
    ]);
    getGitBranch.mockReturnValue("develop");
    execFileSync.mockReturnValue("");

    const { projects, summary } = await collectBriefingData();
    expect(projects).toHaveLength(1);
    expect(projects[0]!.name).toBe("myapp");
    expect(projects[0]!.state).toBe("active");
    expect(projects[0]!.gitBranch).toBe("develop");
    expect(summary.totalProjects).toBe(1);
    expect(summary.activeCount).toBe(1);
    // AR-M3: the briefing reads with reconciliation, as every status read did before the reader split.
    expect(readAllStatuses).toHaveBeenCalledWith({ batch: true, onChange: expect.any(Function) });
  });

  it("reports a project with no record as stopped, not as unverified", async () => {
    listProjects.mockReturnValue([["myapp", "/tmp/myapp"]]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");

    const { projects, summary } = await collectBriefingData();
    expect(projects[0]!.state).toBe("stopped");
    expect(projects[0]!.uptime).toBeNull();
    expect(summary.unverifiedCount).toBe(0);
  });

  it("counts overnight commits in summary", async () => {
    listProjects.mockReturnValue([["myapp", "/tmp/myapp"]]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue("main");
    execFileSync
      .mockReturnValueOnce(logLines(["abc", "Juan", "feat: something"], ["def", "Juan", "fix: other"]))
      .mockReturnValueOnce("");

    const { summary } = await collectBriefingData();
    expect(summary.totalOvernightCommits).toBe(2);
  });

  it("generates recommendation when appropriate", async () => {
    listProjects.mockReturnValue([["dirtyapp", "/tmp/dirtyapp"]]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue("main");
    execFileSync
      .mockReturnValueOnce("")
      .mockReturnValueOnce(" M dirty-file.ts\0");

    const { summary } = await collectBriefingData();
    expect(summary.recommendation).toBe("dirtyapp (uncommitted changes)");
  });
});

// --- formatProjectBriefing ---

describe("formatProjectBriefing", () => {
  // Disable color for predictable test output
  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "1");
  });

  it("renders active project with branch", () => {
    const output = formatProjectBriefing(makeBriefing({ name: "myapp", gitBranch: "develop" }));
    expect(output).toContain("myapp");
    expect(output).toContain("active");
    expect(output).toContain("develop");
  });

  it("renders stopped project state", () => {
    const output = formatProjectBriefing(makeBriefing({ state: "stopped", uptime: null }));
    expect(output).toContain("stopped");
  });

  it("shows overnight commits with agent tags", () => {
    const commits = [
      makeCommit({ subject: "feat: add auth", isAgent: false }),
      makeCommit({ subject: "fix: typo", isAgent: true }),
    ];
    const output = formatProjectBriefing(makeBriefing({ overnightCommits: commits }));
    expect(output).toContain("2 commits since yesterday");
    expect(output).toContain("feat: add auth");
    expect(output).toContain("(you)");
    expect(output).toContain("fix: typo");
    expect(output).toContain("(agent)");
  });

  it("shows '+ N more' when commits exceed 5", () => {
    const commits = Array.from({ length: 8 }, (_, i) =>
      makeCommit({ subject: `commit ${i + 1}` }),
    );
    const output = formatProjectBriefing(makeBriefing({ overnightCommits: commits }));
    expect(output).toContain("8 commits since yesterday");
    expect(output).toContain("+ 3 more");
  });

  it("shows no new commits message", () => {
    const output = formatProjectBriefing(makeBriefing({ overnightCommits: [] }));
    expect(output).toContain("No new commits");
  });

  it("shows dirty file count", () => {
    const output = formatProjectBriefing(
      makeBriefing({ dirtyFiles: ["a.ts", "b.ts", "c.ts"] }),
    );
    expect(output).toContain("3 modified files (uncommitted)");
  });

  it("shows clean working tree", () => {
    const output = formatProjectBriefing(makeBriefing({ dirtyFiles: [] }));
    expect(output).toContain("Clean working tree");
  });

  it("shows uptime warning for long-running workspaces", () => {
    const output = formatProjectBriefing(
      makeBriefing({ state: "active", uptime: 12 * 3600000 }),
    );
    expect(output).toContain("12h");
  });

  it("shows singular commit text for 1 commit", () => {
    const commits = [makeCommit()];
    const output = formatProjectBriefing(makeBriefing({ overnightCommits: commits }));
    expect(output).toContain("1 commit since yesterday");
  });

  it("shows singular file text for 1 dirty file", () => {
    const output = formatProjectBriefing(makeBriefing({ dirtyFiles: ["one.ts"] }));
    expect(output).toContain("1 modified file (uncommitted)");
  });

  it("escapes control and bidi characters in commit subjects and the branch (SE-M1)", () => {
    const output = formatProjectBriefing(makeBriefing({
      gitBranch: "main\u202Eevil",
      overnightCommits: [makeCommit({ subject: "fix: \x1b]0;pwned\x07 title\x1b[2K" })],
    }));
    // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
    expect(output).not.toMatch(/[\x1b\x07\u202e]/);
    expect(output).toContain("main\\u202eevil");
    expect(output).toContain("fix: \\u001b]0;pwned\\u0007 title\\u001b[2K");
  });

  it("prints other unicode in subjects and branches unchanged (SE-M1)", () => {
    const output = formatProjectBriefing(makeBriefing({
      gitBranch: "feature/caf\u00e9-\u4e2d\u6587",
      overnightCommits: [makeCommit({ subject: "docs: \u2728 na\u00efve \u65e5\u672c" })],
    }));
    expect(output).toContain("feature/caf\u00e9-\u4e2d\u6587");
    expect(output).toContain("docs: \u2728 na\u00efve \u65e5\u672c");
  });

  it("handles project with no git branch", () => {
    const output = formatProjectBriefing(makeBriefing({ gitBranch: null }));
    expect(output).not.toContain("Branch:");
  });

  it("shows lastSession when present and not long-running", () => {
    const output = formatProjectBriefing(
      makeBriefing({ state: "stopped", uptime: null, lastSession: "2h ago" }),
    );
    expect(output).toContain("Last session:");
    expect(output).toContain("2h ago");
  });

  it("replaces last tree character when no lastSession and not long-running", () => {
    const output = formatProjectBriefing(
      makeBriefing({ state: "stopped", uptime: null, lastSession: null }),
    );
    // Should end tree with └─ not ├─
    expect(output).toContain("\u2514\u2500");
  });
});

// --- formatBriefingHeader ---

describe("formatBriefingHeader", () => {
  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "1");
  });

  it("contains 'summon briefing' text", () => {
    const output = formatBriefingHeader();
    expect(output).toContain("summon briefing");
  });

  it("contains date information", () => {
    const output = formatBriefingHeader();
    // Should contain the current year
    expect(output).toContain(String(new Date().getFullYear()));
  });

  it("uses box-drawing characters", () => {
    const output = formatBriefingHeader();
    expect(output).toMatch(/[═╔╗╚╝║]/);
  });
});

// --- formatBriefingSummary ---

describe("formatBriefingSummary", () => {
  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "1");
  });

  it("shows project and commit counts", () => {
    const summary = makeSummary({ totalProjects: 3, activeCount: 1, totalOvernightCommits: 5 });
    const output = formatBriefingSummary(summary);
    expect(output).toContain("3 projects");
    expect(output).toContain("1 active");
    expect(output).toContain("5 overnight commits");
  });

  it("counts one project and one commit in the singular", () => {
    const output = formatBriefingSummary(makeSummary({ totalProjects: 1, activeCount: 1, totalOvernightCommits: 1 }));
    expect(output.split("\n")).toContain("  1 project \u00B7 1 active \u00B7 1 overnight commit");
  });

  it("shows recommendation when present", () => {
    const summary = makeSummary({ recommendation: "myapp (agent commits to review)" });
    const output = formatBriefingSummary(summary);
    expect(output).toContain("Start with:");
    expect(output).toContain("myapp (agent commits to review)");
  });

  it("omits recommendation when null", () => {
    const summary = makeSummary({ recommendation: null });
    const output = formatBriefingSummary(summary);
    expect(output).not.toContain("Start with:");
  });
});

// --- formatFullBriefing ---

describe("formatFullBriefing", () => {
  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "1");
  });

  it("combines header, projects, and summary", () => {
    const projects = [
      makeBriefing({ name: "alpha" }),
      makeBriefing({ name: "beta", state: "stopped", uptime: null }),
    ];
    const summary = makeSummary({ totalProjects: 2 });
    const output = formatFullBriefing(projects, summary);
    expect(output).toContain("summon briefing");
    expect(output).toContain("alpha");
    expect(output).toContain("beta");
    expect(output).toContain("2 projects");
  });

  it("renders empty project list gracefully", () => {
    const summary = makeSummary({ totalProjects: 0, activeCount: 0, totalOvernightCommits: 0 });
    const output = formatFullBriefing([], summary);
    expect(output).toContain("summon briefing");
    expect(output).toContain("0 projects");
  });
});

// --- BE-M16: gitSafeEnv passed to execFileSync ---

describe("collectGitData gitSafeEnv", () => {
  beforeEach(() => {
    resetGitDataCache();
    resetGitOutputCache(); // AR-M1 #603
    getGitBranch.mockReturnValue(null);
    execFileSync.mockReturnValue("");
  });

  it("passes gitSafeEnv as env option to execFile calls", async () => {
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");
    vi.stubEnv("GIT_DIR", "/some/bad/git/dir");
    _execFileCustomCalls.length = 0; // reset call log
    await collectGitData("/tmp/env-test");
    // execFileAsync calls go through _execFileCustomImpl (via promisify.custom)
    expect(_execFileCustomCalls.length).toBeGreaterThan(0);
    for (const call of _execFileCustomCalls) {
      const opts = call[2] as Record<string, unknown>;
      expect(opts).toBeDefined();
      expect(opts).toHaveProperty("env");
      const env = opts["env"] as Record<string, string | undefined>;
      expect(env["GIT_DIR"]).toBeUndefined();
    }
  });
});

// --- BE-M15: parallel project processing ---

describe("collectBriefingData parallel processing", () => {
  beforeEach(() => {
    resetGitDataCache();
    resetGitOutputCache(); // AR-M1 #603
    listProjects.mockReturnValue([]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue(null);
    execFileSync.mockReturnValue("");
  });

  it("processes multiple projects and returns all in result", async () => {
    listProjects.mockReturnValue([
      ["alpha", "/tmp/alpha"],
      ["beta", "/tmp/beta"],
      ["gamma", "/tmp/gamma"],
    ]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");
    const { projects } = await collectBriefingData();
    expect(projects).toHaveLength(3);
    const names = projects.map(p => p.name);
    expect(names).toContain("alpha");
    expect(names).toContain("beta");
    expect(names).toContain("gamma");
  });

  it("preserves deterministic order (sorted by name) for multiple projects", async () => {
    listProjects.mockReturnValue([
      ["zebra", "/tmp/zebra"],
      ["alpha", "/tmp/alpha"],
      ["mango", "/tmp/mango"],
    ]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");
    const { projects } = await collectBriefingData();
    expect(projects.map(p => p.name)).toEqual(["alpha", "mango", "zebra"]);
  });
});

// --- BE-M18: cache max age ---

describe("cache max age (BE-M18)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetGitDataCache();
    resetGitOutputCache(); // AR-M1 #603
    getGitBranch.mockReturnValue(null);
    execFileSync.mockReturnValue("");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("bypasses cache after MAX_CACHE_AGE_MS has elapsed", async () => {
    const dir = "/tmp/cache-age-test";
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");
    await collectGitData(dir);
    const callsAfterFirst = getGitBranch.mock.calls.length;
    await collectGitData(dir);
    expect(getGitBranch.mock.calls.length).toBe(callsAfterFirst);
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    await collectGitData(dir);
    expect(getGitBranch.mock.calls.length).toBeGreaterThan(callsAfterFirst);
  });
});

// --- #479: warning glyph in dirty file output ---

describe("formatProjectBriefing dirty file glyph (#479)", () => {
  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "1");
  });

  it("prefixes dirty file warning with ⚠ glyph (color-independent signal)", () => {
    const output = formatProjectBriefing(makeBriefing({ dirtyFiles: ["src/index.ts"] }));
    expect(output).toContain("⚠");
  });
});

// --- QA-L1 #613: promisify.custom shim honors override return value ---

describe("execFile shim mockImplementation return value (QA-L1 #613)", () => {
  beforeEach(() => {
    resetGitDataCache();
    resetGitOutputCache(); // AR-M1 #603
    getGitBranch.mockReturnValue("main");
  });

  it("honors string return from mockImplementation override as stdout", async () => {
    // When the override returns a string, gitLines should use it as stdout.
    execFileSync.mockImplementation(() => logLines(["abc123", "Author", "feat: test"]));
    const result = await collectGitData("/tmp/qa-l1-test");
    // The override returns the log line format; we expect commits to be parsed
    expect(result.commits?.length).toBeGreaterThanOrEqual(1);
  });

  it("still propagates thrown errors from mockImplementation override", async () => {
    execFileSync.mockImplementation(() => { throw new Error("simulated failure"); });
    const result = await collectGitData("/tmp/qa-l1-throw-test");
    expect(result.commits).toBeNull();
    expect(result.dirty).toBeNull();
  });
});

// --- runBriefing ---

describe("runBriefing", () => {
  beforeEach(() => {
    resetGitDataCache();
    resetGitOutputCache(); // AR-M1 #603
    listProjects.mockReturnValue([]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue(null);
    execFileSync.mockReturnValue("");
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("prints empty message when no projects registered", async () => {
    await runBriefing();
    expect(console.log).toHaveBeenCalledWith(
      "No projects registered. Use 'summon add <name> <path>' to register projects.",
    );
  });

  it("prints full briefing when projects exist", async () => {
    listProjects.mockReturnValue([["myapp", "/tmp/myapp"]]);
    readAllStatuses.mockReturnValue([
      { project: "myapp", state: "active", uptime: 60_000 },
    ]);
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");

    await runBriefing();
    const output = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(output).toContain("summon briefing");
    expect(output).toContain("myapp");
  });
});

describe("four-state rows (plan P10, Phase 4)", () => {
  it("lists unknown workspaces as unverified with the reason and counts partial as active", async () => {
    listProjects.mockReturnValue([["rexapp", "/tmp/rexapp"], ["half", "/tmp/half"]]);
    readAllStatuses.mockReturnValue([
      { project: "rexapp", state: "unknown", uptime: null, reason: "server unreachable" },
      { project: "half", state: "partial", uptime: 3_600_000, reason: "root pane closed" },
    ]);
    getGitBranch.mockReturnValue("develop");
    execFileSync.mockReturnValue("");
    const { projects, summary } = await collectBriefingData();
    const byName = new Map(projects.map((p) => [p.name, p]));
    expect([...byName.values()].map((p) => [p.name, p.state, p.reason]).sort()).toEqual([["half", "partial", "root pane closed"], ["rexapp", "unknown", "server unreachable"]]);
    expect(summary.activeCount).toBe(1);
    expect(summary.unverifiedCount).toBe(1);
    expect(formatProjectBriefing(byName.get("rexapp")!)).toContain("unverified (server unreachable)");
    expect(formatProjectBriefing(byName.get("half")!)).toContain("partial");
    expect(formatBriefingSummary(summary)).toContain("1 unverified");
  });

  it("D6: lists a restored workspace with its hint, not as active", async () => {
    listProjects.mockReturnValue([["back", "/tmp/back"]]);
    readAllStatuses.mockReturnValue([{ project: "back", state: "restored", uptime: null, reason: "restored by Rex after a server restart; run summon back to restart its commands" }]);
    getGitBranch.mockReturnValue("develop");
    execFileSync.mockReturnValue("");
    const { projects, summary } = await collectBriefingData();
    expect(summary.activeCount).toBe(0);
    const text = formatProjectBriefing(projects[0]!);
    expect(text).toContain("\u25D0");
    expect(text).toContain("restored (restored by Rex after a server restart; run summon back to restart its commands)");
    expect(text).not.toContain("active");
  });
});


describe("the briefing fits its terminal", () => {
  beforeEach(() => {
    vi.stubEnv("NO_COLOR", "1");
    resetGitDataCache();
    resetGitOutputCache();
  });
  const REASON = "restored by Rex after a server restart; run summon back to restart its commands";
  const projects = [
    makeBriefing({ name: "a-project-with-quite-a-long-name", state: "stopped", uptime: null }),
    makeBriefing({ name: "back", state: "restored", uptime: null, reason: REASON, gitBranch: null, overnightCommits: null, dirtyFiles: null }),
    makeBriefing({ name: "web", uptime: 12 * 3600000, dirtyFiles: ["a", "b"], overnightCommits: [
      makeCommit({ subject: "feat(search): keep the last query while the index is built again", isAgent: true }),
      makeCommit({ subject: "docs: 日本語の説明を追加して、 例を新しくしました" }),
    ] }),
  ];
  const summary = makeSummary({ unverifiedCount: 12, totalOvernightCommits: 120, historyIncomplete: true, recommendation: "web (long-running, uncommitted changes)" });
  const words = (text: string) => text.replace(/[\u2500-\u257f]+/g, " ").split(/\s+/).filter(Boolean).join(" ");

  it.each([40, 60, 80])("at %i columns no line is wider, and no word is lost", (width) => {
    const output = formatFullBriefing(projects, summary, width);
    expect(output.split("\n").filter((line) => getDisplayWidth(line) > width)).toEqual([]);
    const body = (text: string) => words(text.split("\n").slice(3).join("\n"));
    expect(body(output)).toBe(body(formatFullBriefing(projects, summary)));
    expect(output).not.toMatch(/ $/m);
  });

  it("does not cut a word that is longer than a line, so a branch can be copied", () => {
    const branch = "feature/a-branch-name-that-is-longer-than-forty-columns";
    expect(formatProjectBriefing(makeBriefing({ gitBranch: branch }), 40).split("\n").slice(1, 3)).toEqual(["  \u251C\u2500 Branch:", `  \u2502  ${branch}`]);
  });

  it("keeps the tree and the aligned states at 40 columns", () => {
    expect(formatProjectBriefing(projects[2]!, 40)).toBe([
      "  \u25CF web                       active",
      "  \u251C\u2500 Branch: main",
      "  \u251C\u2500 2 commits since yesterday",
      "  \u2502   \u2022 feat(search): keep the last",
      "  \u2502     query while the index is built",
      "  \u2502     again (agent)",
      "  \u2502   \u2022 docs: 日本語の説明を追加して、",
      "  \u2502     例を新しくしました (you)",
      "  \u251C\u2500 \u26A0 2 modified files (uncommitted)",
      "  \u2514\u2500 Workspace running for 12h",
    ].join("\n"));
    expect(formatProjectBriefing(projects[1]!, 40).split("\n").slice(0, 4)).toEqual([
      "  \u25D0 back                      restored",
      "    (restored by Rex after a server",
      "    restart; run summon back to restart",
      "    its commands)",
    ]);
    expect(formatProjectBriefing(projects[0]!, 40).split("\n").slice(0, 2)).toEqual(["  \u25CB a-project-with-quite-a-long-name", "    stopped"]);
  });

  it("uses the columns of the terminal, and its full layout when the output is no terminal", async () => {
    listProjects.mockReturnValue([["web", "/tmp/web"]]);
    readAllStatuses.mockReturnValue([]);
    getGitBranch.mockReturnValue("main");
    execFileSync.mockReturnValue("");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const columns = Object.getOwnPropertyDescriptor(process.stdout, "columns");
    const longest = async (value: number | undefined) => {
      Object.defineProperty(process.stdout, "columns", { value, configurable: true });
      log.mockClear();
      await runBriefing();
      return Math.max(...log.mock.calls.flat().join("\n").split("\n").map((line) => getDisplayWidth(line)));
    };
    try {
      expect(await longest(40)).toBe(40);
      expect(await longest(undefined)).toBe(51);
    } finally {
      if (columns) Object.defineProperty(process.stdout, "columns", columns); else delete (process.stdout as { columns?: number }).columns;
      log.mockRestore();
    }
  });
});
