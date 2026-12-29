import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockLaunch = vi.fn();
const mockListProjects = vi.fn();
const mockGetProject = vi.fn();
const mockListSessions = vi.fn();
const mockReadSession = vi.fn();
const mockWriteSession = vi.fn();
const mockDeleteSession = vi.fn();
const mockIsValidSessionName = vi.fn();

vi.mock("../launcher.js", () => ({
  launch: (...args: unknown[]) => mockLaunch(...args),
}));

const mockResolveBackendForLaunch = vi.fn((): unknown => ({ ok: true, backend: "ghostty", placement: "outside", notices: [] }));
const mockShowRecordedWorkspace = vi.fn((..._args: unknown[]): unknown => ({ shown: true, clientId: "client:app" }));
vi.mock("../backend.js", async (original) => ({ ...(await original<typeof import("../backend.js")>()), resolveBackendForLaunch: () => mockResolveBackendForLaunch() }));
vi.mock("../backends/rex/launch.js", () => ({ showRecordedWorkspace: (...args: unknown[]) => mockShowRecordedWorkspace(...args) }));
const mockStartLauncherTabWatch = vi.fn();
vi.mock("../backends/rex/launcher-tab.js", () => ({ startLauncherTabWatch: (...args: unknown[]) => mockStartLauncherTabWatch(...args) }));

vi.mock("../config.js", () => ({
  listProjects: (...args: unknown[]) => mockListProjects(...args),
  getProject: (...args: unknown[]) => mockGetProject(...args),
}));

// UX-M3: suggestion ranking reads launch recency; never from the real ~/.config/summon.
vi.mock("../status-record.js", async (original) => ({ ...(await original<typeof import("../status-record.js")>()), readStatusRecord: () => null }));

vi.mock("../sessions.js", () => ({
  listSessions: (...args: unknown[]) => mockListSessions(...args),
  readSession: (...args: unknown[]) => mockReadSession(...args),
  writeSession: (...args: unknown[]) => mockWriteSession(...args),
  deleteSession: (...args: unknown[]) => mockDeleteSession(...args),
  isValidSessionName: (...args: unknown[]) => mockIsValidSessionName(...args),
  storedSessionName: () => undefined,
}));

const { handleSessionCommand } = await import("./session.js");

function makeContext(overrides: {
  args?: string[];
  values?: Record<string, unknown>;
  overrides?: Record<string, unknown>;
} = {}) {
  return {
    parsed: { values: {}, positionals: [], args: [] },
    values: overrides.values ?? {},
    subcommand: "session",
    args: overrides.args ?? [],
    overrides: overrides.overrides ?? {},
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockLaunch.mockReset();
  mockLaunch.mockResolvedValue("launched");
  mockListSessions.mockReturnValue([]);
  mockListProjects.mockReturnValue(new Map<string, string>());
  mockGetProject.mockReturnValue(undefined);
  mockIsValidSessionName.mockReturnValue(true);
});

describe("session add", () => {
  it("calls writeSession when all projects exist in registry", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { a: "/tmp/a", b: "/tmp/b", c: "/tmp/c" };
      return map[name];
    });

    await handleSessionCommand(makeContext({ args: ["add", "foo", "a", "b", "c"] }));

    expect(mockWriteSession).toHaveBeenCalledWith("foo", ["a", "b", "c"]);
    logSpy.mockRestore();
  });

  it("errors when a project is not in registry (calls process.exit(1))", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockGetProject.mockReturnValue(undefined);

    await expect(
      handleSessionCommand(makeContext({ args: ["add", "foo", "bogus"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockWriteSession).not.toHaveBeenCalled();
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("bogus");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });

  // UX-M3: an unknown project gets the closest registered names, right after the error.
  it("suggests close registered names for each unknown project, before the register hint", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockListProjects.mockReturnValue(new Map([["chapa", "/w/chapa"], ["summon", "/w/summon"]]));

    await expect(handleSessionCommand(makeContext({ args: ["add", "foo", "chpaa"] }))).rejects.toThrow("process.exit:1");
    expect(writeSpy.mock.calls.map((c) => String(c[0]))).toEqual([
      "summon: error: Unknown project(s): chpaa\n",
      "Did you mean: chapa?\n",
      "Register them with: summon add <name> <path>\n",
    ]);

    writeSpy.mockClear();
    await expect(handleSessionCommand(makeContext({ args: ["add", "foo", "chpaa", "sumon", "zzzzzz"] }))).rejects.toThrow("process.exit:1");
    expect(writeSpy.mock.calls.map((c) => String(c[0]))).toEqual([
      "summon: error: Unknown project(s): chpaa, sumon, zzzzzz\n",
      "For chpaa, did you mean: chapa?\n",
      "For sumon, did you mean: summon?\n",
      "Register them with: summon add <name> <path>\n",
    ]);
    expect(mockWriteSession).not.toHaveBeenCalled();
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });

  it("errors because 'all' is a reserved name", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockGetProject.mockReturnValue("/tmp/proj");

    await expect(
      handleSessionCommand(makeContext({ args: ["add", "all", "proj"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockWriteSession).not.toHaveBeenCalled();
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("reserved");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session list", () => {
  it("lists saved sessions", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListSessions.mockReturnValue(["alpha", "beta"]);

    await handleSessionCommand(makeContext({ args: ["list"] }));

    expect(mockListSessions).toHaveBeenCalled();
    const allLogs = logSpy.mock.calls.map((c) => c[0] as string).join("\n");
    expect(allLogs).toContain("alpha");
    expect(allLogs).toContain("beta");
    logSpy.mockRestore();
  });

  it("prints 'No saved sessions.' when empty", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListSessions.mockReturnValue([]);

    await handleSessionCommand(makeContext({ args: ["list"] }));

    expect(logSpy).toHaveBeenCalledWith("No sessions found.");
    expect(logSpy).toHaveBeenCalledWith("Run `summon session add <name> <project> [...]` to create one.");
    logSpy.mockRestore();
  });
});

describe("session show", () => {
  it("prints projects from readSession in order", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockReadSession.mockReturnValue(["api", "web", "worker"]);

    await handleSessionCommand(makeContext({ args: ["show", "myteam"] }));

    expect(logSpy).toHaveBeenNthCalledWith(1, "api");
    expect(logSpy).toHaveBeenNthCalledWith(2, "web");
    expect(logSpy).toHaveBeenNthCalledWith(3, "worker");
    logSpy.mockRestore();
  });
});

describe("session launch <name>", () => {
  it("calls launch 3 times in order; first has no new-tab, second+third have new-tab: 'true'", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockReadSession.mockReturnValue(["api", "web", "worker"]);
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" };
      return map[name];
    });
    mockLaunch.mockResolvedValue("launched");

    await handleSessionCommand(makeContext({ args: ["myteam"] }));

    expect(mockLaunch).toHaveBeenCalledTimes(3);
    const calls = mockLaunch.mock.calls;
    expect(calls[0]).toEqual(["/tmp/api", expect.objectContaining({ "new-tab": undefined })]);
    expect(calls[1]).toEqual(["/tmp/web", expect.objectContaining({ "new-tab": "true" })]);
    expect(calls[2]).toEqual(["/tmp/worker", expect.objectContaining({ "new-tab": "true" })]);
    logSpy.mockRestore();
  });

  it("errors when session is empty (readSession returns [])", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockReadSession.mockReturnValue([]);

    await expect(
      handleSessionCommand(makeContext({ args: ["empty-session"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockLaunch).not.toHaveBeenCalled();
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("empty");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });

  it("aborts if second project launch rejects — third project never called — exits 1", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);

    mockReadSession.mockReturnValue(["api", "web", "worker"]);
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" };
      return map[name];
    });
    mockLaunch
      .mockResolvedValueOnce("launched")
      .mockRejectedValueOnce(new Error("osascript failed"))
      .mockResolvedValueOnce("launched");

    await expect(
      handleSessionCommand(makeContext({ args: ["myteam"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockLaunch).toHaveBeenCalledTimes(2);
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("osascript failed");
    mockExit.mockRestore();
    writeSpy.mockRestore();
    logSpy.mockRestore();
  });
});

describe("session launch --all", () => {
  it("uses listProjects() keys", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListProjects.mockReturnValue(new Map([["api", "/tmp/api"], ["web", "/tmp/web"]]));
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web" };
      return map[name];
    });
    mockLaunch.mockResolvedValue("launched");

    await handleSessionCommand(makeContext({ values: { all: true }, args: [] }));

    expect(mockLaunch).toHaveBeenCalledTimes(2);
    expect(mockLaunch).toHaveBeenCalledWith("/tmp/api", expect.anything());
    expect(mockLaunch).toHaveBeenCalledWith("/tmp/web", expect.anything());
    logSpy.mockRestore();
  });

  it("exits with error when registry is empty", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockListProjects.mockReturnValue(new Map());

    await expect(
      handleSessionCommand(makeContext({ values: { all: true }, args: [] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockLaunch).not.toHaveBeenCalled();
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session launch — skip untrusted projects and continue", () => {
  it("skips a project that fails the trust gate and continues with the rest", async () => {
    const { UntrustedSummonError } = await import("../trust.js");
    const { writingRoutine } = await import("../ui/output.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const routineDuringWrite: boolean[] = [];
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => {
      routineDuringWrite.push(writingRoutine());
      return true;
    });

    mockListProjects.mockReturnValue(
      new Map([
        ["api", "/tmp/api"],
        ["web", "/tmp/web"],
        ["worker", "/tmp/worker"],
      ]),
    );
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" };
      return map[name];
    });
    // Second project is untrusted; first and third succeed.
    mockLaunch
      .mockResolvedValueOnce("launched")
      .mockRejectedValueOnce(new UntrustedSummonError("/tmp/web", "editor=vim\n", false))
      .mockResolvedValueOnce("launched");

    await handleSessionCommand(makeContext({ values: { all: true }, args: [] }));

    // All three were attempted; the untrusted one was skipped, not fatal.
    expect(mockLaunch).toHaveBeenCalledTimes(3);
    // UX-L1 (#729): the skip lines use the summon: warning: voice. They stay unmarked (not routine),
    // so the Rex launcher-tab watch (D1) keeps the tab open for the user to read them.
    expect(warnSpy).not.toHaveBeenCalled();
    const stderr = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(stderr).toContain("summon: warning: [2/3] Skipped web \u2014 untrusted .summon file.\n  Run 'summon trust /tmp/web' to allow it, then re-run.\n");
    expect(routineDuringWrite).not.toContain(true);
    const allLogs = logSpy.mock.calls.map((c) => c[0] as string).join("\n");
    expect(allLogs).toContain("Session incomplete");

    logSpy.mockRestore();
    warnSpy.mockRestore();
    writeSpy.mockRestore();
  });

  it("skips a project whose .summon is refused (not a regular file, too large) and reports it (SE-L1 #726)", async () => {
    const { SummonFileRefusedError } = await import("../trust.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${String(code)}`); });
    try {
      mockListProjects.mockReturnValue(new Map([["api", "/tmp/api"], ["web", "/tmp/web"], ["worker", "/tmp/worker"]]));
      mockGetProject.mockImplementation((name: string) => ({ api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" } as Record<string, string>)[name]);
      mockLaunch
        .mockResolvedValueOnce("launched")
        .mockRejectedValueOnce(new SummonFileRefusedError("/tmp/web/.summon", "not a regular file"))
        .mockRejectedValueOnce(new SummonFileRefusedError("/tmp/worker/.summon", "larger than 1 MiB"));

      await handleSessionCommand(makeContext({ values: { all: true }, args: [] }));

      expect(exitSpy).not.toHaveBeenCalled();
      expect(mockLaunch).toHaveBeenCalledTimes(3);
      const stderr = writeSpy.mock.calls.map((c) => String(c[0])).join("");
      expect(stderr).toContain("summon: warning: [2/3] Skipped web \u2014 refused .summon file.\n  /tmp/web/.summon: not a regular file. A .summon must be a regular file of at most 1 MiB (a symlink to one is fine).\n");
      expect(stderr).toContain("summon: warning: [3/3] Skipped worker \u2014 refused .summon file.\n  /tmp/worker/.summon: larger than 1 MiB.");
      const logs = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logs).toContain("Session incomplete: 1 launched, 2 skipped (refused .summon): web, worker.");
    } finally {
      logSpy.mockRestore();
      writeSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });

  // SE-L1/SE-L3 follow-up: only an untrusted .summon is skipped as untrusted; another SummonError is a launch failure.
  it("a SummonError that is not an untrusted .summon is not skipped as untrusted: it fails the run as any error does", async () => {
    const { SummonError } = await import("../trust.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${String(code)}`); });
    try {
      mockListProjects.mockReturnValue(new Map([["api", "/tmp/api"], ["web", "/tmp/web"]]));
      mockGetProject.mockImplementation((name: string) => ({ api: "/tmp/api", web: "/tmp/web" } as Record<string, string>)[name]);
      mockLaunch.mockResolvedValueOnce("launched").mockRejectedValueOnce(new SummonError("the session file is refused"));

      await expect(handleSessionCommand(makeContext({ values: { all: true }, args: [] }))).rejects.toThrow("exit 1");

      const stderr = writeSpy.mock.calls.map((c) => String(c[0])).join("");
      expect(stderr).toContain("summon: error: launching web: the session file is refused\n");
      expect(stderr).toContain("Already launched: api");
      expect(stderr).not.toContain("Skipped web");
      expect(stderr).not.toContain("summon trust");
    } finally {
      logSpy.mockRestore();
      writeSpy.mockRestore();
      exitSpy.mockRestore();
    }
  });
});

describe("session launch — skip tab-open failures and continue", () => {
  it("skips a project whose tab failed to open and continues with the rest", async () => {
    const { TabOpenError } = await import("../errors.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    mockListProjects.mockReturnValue(
      new Map([
        ["api", "/tmp/api"],
        ["web", "/tmp/web"],
        ["worker", "/tmp/worker"],
      ]),
    );
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" };
      return map[name];
    });
    // Second project fails with TabOpenError; first and third succeed.
    mockLaunch
      .mockResolvedValueOnce("launched")
      .mockRejectedValueOnce(new TabOpenError("Ghostty did not open a new tab."))
      .mockResolvedValueOnce("launched");

    await handleSessionCommand(makeContext({ values: { all: true }, args: [] }));

    // All three were attempted; the failed one was skipped, not fatal.
    expect(mockLaunch).toHaveBeenCalledTimes(3);
    expect(warnSpy).not.toHaveBeenCalled();
    const stderr = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(stderr).toContain("summon: warning: [2/3] web: tab failed to open \u2014 continuing.\n");
    const allLogs = logSpy.mock.calls.map((c) => c[0] as string).join("\n");
    expect(allLogs).toContain("Session incomplete");
    expect(allLogs).toContain("failed (tab did not open)");

    logSpy.mockRestore();
    warnSpy.mockRestore();
    writeSpy.mockRestore();
  });

  it("non-TabOpenError rejections still abort with process.exit(1)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);

    mockListProjects.mockReturnValue(new Map([["api", "/tmp/api"], ["web", "/tmp/web"]]));
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web" };
      return map[name];
    });
    mockLaunch
      .mockResolvedValueOnce("launched")
      .mockRejectedValueOnce(new Error("osascript failed"));

    await expect(
      handleSessionCommand(makeContext({ values: { all: true }, args: [] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockLaunch).toHaveBeenCalledTimes(2);
    mockExit.mockRestore();
    writeSpy.mockRestore();
    logSpy.mockRestore();
  });

  it("a user cancel during a launch exits 130 without an error line, like everywhere else (UX-L3)", async () => {
    const { PromptCancelled } = await import("../utils.js");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockListProjects.mockReturnValue(new Map([["api", "/tmp/api"], ["web", "/tmp/web"], ["worker", "/tmp/worker"]]));
    mockGetProject.mockImplementation((name: string) => ({ api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" } as Record<string, string>)[name]);
    mockLaunch
      .mockResolvedValueOnce("launched")
      .mockRejectedValueOnce(new PromptCancelled("Launch aborted by user (nested workspace)."));

    await expect(
      handleSessionCommand(makeContext({ values: { all: true }, args: [] })),
    ).rejects.toThrow("process.exit:130");

    // The cancel stops the run: the remaining project is not launched, and no error is printed for it.
    expect(mockLaunch).toHaveBeenCalledTimes(2);
    const stderr = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(stderr).not.toContain("summon: error:");
    expect(stderr).toContain("Already launched: api");
    mockExit.mockRestore();
    writeSpy.mockRestore();
    logSpy.mockRestore();
  });
});

describe("session launch --new-window <name>", () => {
  it("first call has new-window: 'true' and no new-tab; second call has new-tab: 'true' and no new-window key", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockReadSession.mockReturnValue(["api", "web"]);
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web" };
      return map[name];
    });
    mockLaunch.mockResolvedValue("launched");

    await handleSessionCommand(
      makeContext({ args: ["myteam"], overrides: { "new-window": "true" } }),
    );

    expect(mockLaunch).toHaveBeenCalledTimes(2);
    const calls = mockLaunch.mock.calls;

    // First call: new-window present, new-tab absent/undefined
    expect(calls[0]![1]).toMatchObject({ "new-window": "true" });
    expect(calls[0]![1]["new-tab"]).toBeUndefined();

    // Second call: new-tab present, new-window absent (key deleted)
    expect(calls[1]![1]).toMatchObject({ "new-tab": "true" });
    expect(Object.prototype.hasOwnProperty.call(calls[1]![1], "new-window")).toBe(false);

    logSpy.mockRestore();
  });
});

describe("session launch with no name and no --all", () => {
  it("prints usage and lists saved sessions then exits 1", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockListSessions.mockReturnValue(["alpha", "beta"]);

    await expect(
      handleSessionCommand(makeContext({ args: [] })),
    ).rejects.toThrow("process.exit:1");

    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toContain("Usage:");
    expect(allErrors).toContain("alpha");
    expect(allErrors).toContain("beta");
    expect(mockLaunch).not.toHaveBeenCalled();
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });

  it("prints usage and 'no saved sessions' message when list is empty then exits 1", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockListSessions.mockReturnValue([]);

    await expect(
      handleSessionCommand(makeContext({ args: [] })),
    ).rejects.toThrow("process.exit:1");

    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toContain("Usage:");
    expect(allErrors).toContain("No sessions found");
    expect(mockLaunch).not.toHaveBeenCalled();
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session launch <name> — session not found", () => {
  it("errors when readSession returns null", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockReadSession.mockReturnValue(null);

    await expect(
      handleSessionCommand(makeContext({ args: ["nonexistent"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockLaunch).not.toHaveBeenCalled();
    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toContain("nonexistent");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session launch — unknown projects in session", () => {
  it("errors when a project in the session is not registered", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockReadSession.mockReturnValue(["api", "unknown-proj"]);
    mockGetProject.mockImplementation((name: string) => {
      return name === "api" ? "/tmp/api" : undefined;
    });

    await expect(
      handleSessionCommand(makeContext({ args: ["myteam"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockLaunch).not.toHaveBeenCalled();
    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toContain("unknown-proj");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session remove", () => {
  it("calls deleteSession and confirms removal", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockDeleteSession.mockReturnValue(true);

    await handleSessionCommand(makeContext({ args: ["remove", "myteam"] }));

    expect(mockDeleteSession).toHaveBeenCalledWith("myteam");
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("myteam"));
    logSpy.mockRestore();
  });

  it("errors when session does not exist", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockDeleteSession.mockReturnValue(false);

    await expect(
      handleSessionCommand(makeContext({ args: ["remove", "ghost"] })),
    ).rejects.toThrow("process.exit:1");

    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toContain("ghost");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });

  it("errors when no name is provided", async () => {
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(
      handleSessionCommand(makeContext({ args: ["remove"] })),
    ).rejects.toThrow("process.exit");

    mockExit.mockRestore();
  });

  it("rejects invalid session name in remove without calling deleteSession (#532 BE-M2)", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockIsValidSessionName.mockReturnValue(false);

    await expect(
      handleSessionCommand(makeContext({ args: ["remove", "../../evil"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockDeleteSession).not.toHaveBeenCalled();
    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toMatch(/invalid|not found/i);
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session show — not found", () => {
  it("errors when session does not exist", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockReadSession.mockReturnValue(null);

    await expect(
      handleSessionCommand(makeContext({ args: ["show", "ghost"] })),
    ).rejects.toThrow("process.exit:1");

    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toContain("ghost");
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });

  it("errors when no name is provided to show", async () => {
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(
      handleSessionCommand(makeContext({ args: ["show"] })),
    ).rejects.toThrow("process.exit");

    mockExit.mockRestore();
  });

  it("rejects invalid session name in show without calling readSession (#532 BE-M2)", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    mockIsValidSessionName.mockReturnValue(false);

    await expect(
      handleSessionCommand(makeContext({ args: ["show", "../../evil"] })),
    ).rejects.toThrow("process.exit:1");

    expect(mockReadSession).not.toHaveBeenCalled();
    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allErrors).toMatch(/invalid|not found/i);
    mockExit.mockRestore();
    writeSpy.mockRestore();
  });
});

describe("session add — no args", () => {
  it("errors when no name is provided", async () => {
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(
      handleSessionCommand(makeContext({ args: ["add"] })),
    ).rejects.toThrow("process.exit");

    expect(mockWriteSession).not.toHaveBeenCalled();
    mockExit.mockRestore();
  });

  it("errors when name is given but no projects", async () => {
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await expect(
      handleSessionCommand(makeContext({ args: ["add", "myteam"] })),
    ).rejects.toThrow("process.exit");

    expect(mockWriteSession).not.toHaveBeenCalled();
    mockExit.mockRestore();
  });
});

describe("session launch — partial failure shows already-launched list", () => {
  it("reports already-launched projects when first succeeds and second fails", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const mockExit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error("process.exit:" + code);
    }) as never);

    mockReadSession.mockReturnValue(["api", "web"]);
    mockGetProject.mockImplementation((name: string) => {
      const map: Record<string, string> = { api: "/tmp/api", web: "/tmp/web" };
      return map[name];
    });
    mockLaunch
      .mockResolvedValueOnce("launched")
      .mockRejectedValueOnce(new Error("osascript timeout"));

    await expect(
      handleSessionCommand(makeContext({ args: ["myteam"] })),
    ).rejects.toThrow("process.exit:1");

    const allErrors = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    // Should mention the already-launched project
    expect(allErrors).toContain("api");
    mockExit.mockRestore();
    writeSpy.mockRestore();
    logSpy.mockRestore();
  });
});

describe("session launch — spinner", () => {
  it("keeps the metacharacter question visible until the user answers", async () => {
    const { confirmDangerousCommands } = await import("../launch-guards.js");
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const stdin = Object.getOwnPropertyDescriptor(process, "stdin")!;
    const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const output = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const warning = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    Object.defineProperty(process, "stdin", { configurable: true, value: input });
    Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    vi.stubEnv("SUMMON_NO_SPINNER", undefined);
    vi.useFakeTimers();
    try {
      mockReadSession.mockReturnValue(["api"]);
      mockGetProject.mockReturnValue("/tmp/api");
      mockLaunch.mockImplementation(async () => {
        await confirmDangerousCommands([["on-stop", "echo a && echo b"]]);
        return "launched";
      });

      const run = handleSessionCommand(makeContext({ args: ["relsess"] }));
      await vi.waitFor(() => expect(output).toHaveBeenCalledWith("Continue with on-stop? [y/N/s(kip pane)] "));
      output.mockClear();
      vi.advanceTimersByTime(1500);
      const writesWhileWaiting = output.mock.calls.slice();
      input.write("y\n");
      await run;
      expect(writesWhileWaiting).toEqual([]);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      Object.defineProperty(process, "stdin", stdin);
      if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
      else Reflect.deleteProperty(process.stdout, "isTTY");
      input.destroy();
      warning.mockRestore();
      output.mockRestore();
    }
  });

  it("non-TTY static mode: prints label once, no animation interval (#615)", async () => {
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    Object.defineProperty(process.stdout, "isTTY", { value: false, configurable: true });

    mockReadSession.mockReturnValue(["api"]);
    mockGetProject.mockReturnValue("/tmp/api");
    mockLaunch.mockResolvedValue("launched");

    await handleSessionCommand(makeContext({ args: ["mysession"] }));

    // No animation interval should have been started
    expect(setIntervalSpy).not.toHaveBeenCalled();
    // Label is printed once as a plain line
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(allWrites).toContain("Summoning api");

    writeSpy.mockRestore();
    logSpy.mockRestore();
    setIntervalSpy.mockRestore();
    Object.defineProperty(process.stdout, "isTTY", { value: undefined, configurable: true });
  });

  it("static mode: NO_COLOR set — prints label once, no setInterval animation (#615)", async () => {
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    // Simulate a TTY so the isTTY guard doesn't short-circuit
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    const origNoColor = process.env["NO_COLOR"];
    process.env["NO_COLOR"] = "1";

    mockReadSession.mockReturnValue(["api"]);
    mockGetProject.mockReturnValue("/tmp/api");
    mockLaunch.mockResolvedValue("launched");

    await handleSessionCommand(makeContext({ args: ["mysession"] }));

    // No animation interval should have been started
    expect(setIntervalSpy).not.toHaveBeenCalled();
    // The label should have been printed to stderr or stdout exactly once (static line)
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(allWrites).toContain("Summoning api");

    writeSpy.mockRestore();
    logSpy.mockRestore();
    setIntervalSpy.mockRestore();
    Object.defineProperty(process.stdout, "isTTY", { value: undefined, configurable: true });
    if (origNoColor === undefined) {
      delete process.env["NO_COLOR"];
    } else {
      process.env["NO_COLOR"] = origNoColor;
    }
  });

  it("static mode: SUMMON_NO_SPINNER set — prints label once, no setInterval animation (#615)", async () => {
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    const origNoSpinner = process.env["SUMMON_NO_SPINNER"];
    process.env["SUMMON_NO_SPINNER"] = "1";

    mockReadSession.mockReturnValue(["api"]);
    mockGetProject.mockReturnValue("/tmp/api");
    mockLaunch.mockResolvedValue("launched");

    await handleSessionCommand(makeContext({ args: ["mysession"] }));

    expect(setIntervalSpy).not.toHaveBeenCalled();
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(allWrites).toContain("Summoning api");

    writeSpy.mockRestore();
    logSpy.mockRestore();
    setIntervalSpy.mockRestore();
    Object.defineProperty(process.stdout, "isTTY", { value: undefined, configurable: true });
    if (origNoSpinner === undefined) {
      delete process.env["SUMMON_NO_SPINNER"];
    } else {
      process.env["SUMMON_NO_SPINNER"] = origNoSpinner;
    }
  });
});

describe("session launch under Rex (plan P11)", () => {
  const REX = { ok: true, backend: "rex", placement: "inside-rex", server: "unix:///tmp/rex.sock", rexBinary: "/usr/local/bin/rex", notices: [] };
  // Inside-rex detection is mocked; the caller's session must be controlled here too (the suite may run inside a Rex terminal).
  let inheritedRexSession: string | undefined;
  let inheritedRexBlock: string | undefined;
  beforeEach(() => {
    inheritedRexSession = process.env["REX_SESSION"];
    inheritedRexBlock = process.env["REX_BLOCK"];
    delete process.env["REX_SESSION"];
    delete process.env["REX_BLOCK"];
    mockResolveBackendForLaunch.mockReturnValue(REX);
    mockShowRecordedWorkspace.mockReturnValue({ shown: true, clientId: "client:app" });
    mockGetProject.mockImplementation((name: string) => ({ api: "/tmp/api", web: "/tmp/web", worker: "/tmp/worker" } as Record<string, string>)[name]);
  });
  afterEach(() => {
    if (inheritedRexSession === undefined) delete process.env["REX_SESSION"]; else process.env["REX_SESSION"] = inheritedRexSession;
    if (inheritedRexBlock === undefined) delete process.env["REX_BLOCK"]; else process.env["REX_BLOCK"] = inheritedRexBlock;
  });

  it("creates one session per project without new-tab and shows the first launched project at the end", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockReadSession.mockReturnValue(["api", "web", "worker"]);
    mockLaunch.mockResolvedValue("launched");
    await handleSessionCommand(makeContext({ args: ["myteam"], overrides: { "new-window": "true" } }));
    expect(mockLaunch).toHaveBeenCalledTimes(3);
    for (const call of mockLaunch.mock.calls) expect(call[1]["new-tab"]).toBeUndefined();
    expect(mockLaunch.mock.calls[0]![1]["new-window"]).toBe("true");
    expect(mockLaunch.mock.calls[1]![1]["new-window"]).toBeUndefined();
    expect(mockShowRecordedWorkspace).toHaveBeenCalledTimes(1);
    expect(mockShowRecordedWorkspace).toHaveBeenCalledWith("api", "/usr/local/bin/rex", undefined);
    logSpy.mockRestore();
  });

  it("watches stderr from the start of a Rex session run, before any project is skipped, and never for a dry run (D1)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockReadSession.mockReturnValue(["api"]);
    mockLaunch.mockImplementation(async () => { expect(mockStartLauncherTabWatch).toHaveBeenCalledWith(REX); return "launched"; });
    mockStartLauncherTabWatch.mockClear();
    await handleSessionCommand(makeContext({ args: ["solo"] }));
    expect(mockStartLauncherTabWatch).toHaveBeenCalledTimes(1);
    mockStartLauncherTabWatch.mockClear();
    mockLaunch.mockResolvedValue("dry-run");
    await handleSessionCommand(makeContext({ args: ["solo"], overrides: { dryRun: true } }));
    expect(mockStartLauncherTabWatch).not.toHaveBeenCalled();
    logSpy.mockRestore();
  });

  it("passes the caller's own Rex session to the final show (P7) and skips the show on a dry run (P2)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockReadSession.mockReturnValue(["api", "web"]);
    mockLaunch.mockResolvedValue("launched");
    process.env["REX_SESSION"] = "session:caller";
    try {
      await handleSessionCommand(makeContext({ args: ["pair"] }));
      expect(mockShowRecordedWorkspace).toHaveBeenCalledWith("api", "/usr/local/bin/rex", "session:caller");
      mockShowRecordedWorkspace.mockClear();
      await handleSessionCommand(makeContext({ args: ["pair"], overrides: { dryRun: true } }));
      expect(mockLaunch).toHaveBeenCalledTimes(4);
      expect(mockLaunch.mock.calls[3]![1]["dryRun"]).toBe(true);
      expect(mockShowRecordedWorkspace).not.toHaveBeenCalled();
    } finally {
      logSpy.mockRestore();
    }
  });

  it("one untrusted project does not stop the others, and the first launched one is shown", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { UntrustedSummonError } = await import("../trust.js");
    mockReadSession.mockReturnValue(["api", "web", "worker"]);
    mockLaunch.mockRejectedValueOnce(new UntrustedSummonError("/tmp/api", "editor=vim\n", false)).mockResolvedValue("launched");
    await handleSessionCommand(makeContext({ args: ["myteam"] }));
    expect(mockLaunch).toHaveBeenCalledTimes(3);
    expect(mockShowRecordedWorkspace).toHaveBeenCalledWith("web", "/usr/local/bin/rex", undefined);
    logSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("does not select again for a single project and reports a failed show as a note", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    mockReadSession.mockReturnValue(["api"]);
    mockLaunch.mockResolvedValue("launched");
    await handleSessionCommand(makeContext({ args: ["solo"] }));
    expect(mockShowRecordedWorkspace).not.toHaveBeenCalled();

    mockReadSession.mockReturnValue(["api", "web"]);
    mockShowRecordedWorkspace.mockReturnValue({ shown: false, reason: "no Rex app is connected" });
    await handleSessionCommand(makeContext({ args: ["pair"] }));
    expect(errSpy.mock.calls.map((c) => String(c[0])).join("")).toContain("summon: note: could not show [api] in Rex: no Rex app is connected");
    logSpy.mockRestore();
    errSpy.mockRestore();
  });
});

describe("session launch reports what each project did (F19)", () => {
  function setup(): ReturnType<typeof vi.spyOn> {
    mockReadSession.mockReturnValue(["api", "web"]);
    mockGetProject.mockImplementation((name: string) => ({ api: "/tmp/api", web: "/tmp/web" } as Record<string, string>)[name]);
    return vi.spyOn(console, "log").mockImplementation(() => {});
  }

  it("says Switched to, not Launched, for a workspace that was already running", async () => {
    const logSpy = setup();
    mockLaunch.mockResolvedValueOnce("launched").mockResolvedValueOnce("switched");

    await handleSessionCommand(makeContext({ args: ["myteam"] }));

    const logs = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(logs).toContain("[1/2] Launched api");
    expect(logs).toContain("[2/2] Switched to web");
    expect(logs.some((l: string) => l.includes("Session complete: 1 launched, 1 switched."))).toBe(true);
    logSpy.mockRestore();
  });

  it("reports a restarted workspace in the project line and session total", async () => {
    const logSpy = setup();
    mockReadSession.mockReturnValue(["api"]);
    mockLaunch.mockResolvedValueOnce("restarted");
    try {
      await handleSessionCommand(makeContext({ args: ["myteam"] }));
      const lines = logSpy.mock.calls.map(([line]: unknown[]) => String(line));
      expect(lines).toContain("[1/1] Restarted api");
      expect(lines.join("\n")).toContain("Session complete: 1 restarted.");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("counts an unshown workspace and continues to the next project", async () => {
    const logSpy = setup();
    mockLaunch.mockResolvedValueOnce("unshown").mockResolvedValueOnce("launched");
    try {
      await handleSessionCommand(makeContext({ args: ["myteam"] }));
      const logs = logSpy.mock.calls.map(([line]: unknown[]) => String(line));
      expect(logs).toContain("[1/2] Already running, could not show api");
      expect(logs).toContain("[2/2] Launched web");
      expect(logs.join("\n")).toContain("Session complete: 1 launched, 1 already running but not shown.");
      expect(logs.join("\n")).not.toContain("switched");
    } finally {
      logSpy.mockRestore();
    }
  });

  it.each([false, true])("paces live session launches only (dry run %s)", async (dryRun) => {
    const log = setup();
    mockReadSession.mockReturnValue(["api", "web", "worker", "tools"]);
    mockGetProject.mockImplementation((name: string) => "/tmp/" + name);
    mockLaunch.mockResolvedValue(dryRun ? "dry-run" : "launched");
    const timers = vi.spyOn(globalThis, "setTimeout");
    try {
      await handleSessionCommand(makeContext({ args: ["myteam"], overrides: { dryRun } }));
      expect(timers.mock.calls.filter(([, ms]) => ms === 200)).toHaveLength(dryRun ? 0 : 3);
    } finally {
      timers.mockRestore();
      log.mockRestore();
    }
  });

  it("names all skipped projects even when none succeeded", async () => {
    const { ProjectBlockedError } = await import("../errors.js");
    const log = setup();
    const warnings = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    mockLaunch.mockRejectedValue(new ProjectBlockedError("blocked"));
    try {
      await handleSessionCommand(makeContext({ args: ["myteam"] }));
      expect(log.mock.calls.flat().join("\n")).toContain("Session incomplete: 0 launched, 2 skipped (blocked state files): api, web.");
    } finally {
      warnings.mockRestore();
      log.mockRestore();
    }
  });

  it.each([
    ["dry-run", "Already previewed"],
    ["restarted", "Already restarted"],
    ["switched", "Already switched to"],
    ["unshown", "Running but not shown"],
  ] as const)("reports a prior %s accurately after a fatal error", async (outcome, label) => {
    const log = setup();
    const errors = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exit = vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
    mockLaunch.mockResolvedValueOnce(outcome).mockRejectedValueOnce(new Error("missing directory"));
    try {
      await expect(handleSessionCommand(makeContext({ args: ["myteam"], overrides: { dryRun: outcome === "dry-run" } }))).rejects.toThrow("exit 1");
      const lines = errors.mock.calls.map(call => String(call[0])).join("");
      expect(lines).toContain(`${label}: api`);
      expect(lines).not.toContain("Already launched");
    } finally {
      errors.mockRestore();
      exit.mockRestore();
      log.mockRestore();
    }
  });

  it("does not claim a launch for a dry run", async () => {
    const logSpy = setup();
    mockLaunch.mockResolvedValue("dry-run");

    await handleSessionCommand(makeContext({ args: ["myteam"], overrides: { dryRun: true } }));

    const logs = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(logs).toContain("[1/2] Dry run printed for api");
    expect(logs.some((l: string) => l.includes("Launched"))).toBe(false);
    expect(logs.some((l: string) => l.includes("Session complete: 2 dry runs printed."))).toBe(true);
    logSpy.mockRestore();
  });
});
