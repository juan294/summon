import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";
import * as nodeFs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Partial mock: keep readKVFile real, mock listProjects
vi.mock("./config.js", async (importOriginal) => {
  const original = (await importOriginal()) as typeof import("./config.js");
  return {
    ...original,
    listProjects: vi.fn().mockReturnValue([]),
    readKVFile: vi.fn(original.readKVFile),
  };
});

vi.mock("./status.js", () => ({
  readAllStatuses: vi.fn(() => []),
}));

// SE-L1: the real bounded .summon read; only the trust decision on the bytes read is a fixture.
vi.mock("./trust.js", async (original) => ({
  ...((await original()) as typeof import("./trust.js")),
  isTrustedContent: vi.fn(() => true),
  portTrustLookup: () => isTrustedContent,
}));

// Record backends: Rex reads live ports through `livePorts`; Ghostty has none.
const livePorts = vi.fn();
vi.mock("./backends/workspace.js", () => ({
  workspaceBackendFor: (backend: string | undefined) => (backend === "rex" ? { id: "rex", livePorts: (...args: unknown[]) => livePorts(...args) } : { id: "ghostty" }),
}));

const { detectProjectPorts, detectAllPorts } = await import("./ports.js");

const { listProjects, readKVFile } = await import("./config.js") as unknown as {
  listProjects: ReturnType<typeof vi.fn>;
  readKVFile: ReturnType<typeof vi.fn>;
};
const { readAllStatuses } = await import("./status.js") as unknown as {
  readAllStatuses: ReturnType<typeof vi.fn>;
};
const { isTrustedContent } = await import("./trust.js") as unknown as {
  isTrustedContent: ReturnType<typeof vi.fn>;
};

const TEST_DIR = join(tmpdir(), `summon-ports-test-${process.pid}`);

function projectDir(name: string): string {
  const dir = join(TEST_DIR, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

beforeEach(() => {
  mkdirSync(TEST_DIR, { recursive: true });
  listProjects.mockReturnValue([]);
  readAllStatuses.mockReturnValue([]);
  isTrustedContent.mockReturnValue(true);
  readKVFile.mockClear();
  livePorts.mockReset();
});

afterEach(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
});

describe("detectProjectPorts", () => {
  it("detects port from env.PORT in .summon file", async () => {
    const dir = projectDir("proj-a");
    writeFileSync(join(dir, ".summon"), "env.PORT=3000\n");

    const ports = await detectProjectPorts("proj-a", dir, "active");
    expect(ports).toEqual([
      { port: 3000, project: "proj-a", source: "config", state: "active" },
    ]);
  });

  it("detects multiple env port keys from .summon file", async () => {
    const dir = projectDir("proj-b");
    writeFileSync(join(dir, ".summon"), "env.PORT=3000\nenv.API_PORT=4000\n");

    const ports = await detectProjectPorts("proj-b", dir, "stopped");
    expect(ports).toHaveLength(2);
    expect(ports[0]).toMatchObject({ port: 3000, source: "config" });
    expect(ports[1]).toMatchObject({ port: 4000, source: "config" });
  });

  it("detects port from package.json -p flag", async () => {
    const dir = projectDir("proj-c");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { dev: "vite -p 8080" },
      }),
    );

    const ports = await detectProjectPorts("proj-c", dir, "unknown");
    expect(ports).toEqual([
      { port: 8080, project: "proj-c", source: "package.json", state: "unknown" },
    ]);
  });

  it("detects port from package.json --port flag", async () => {
    const dir = projectDir("proj-d");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { dev: "next dev --port 4200" },
      }),
    );

    const ports = await detectProjectPorts("proj-d", dir, "active");
    expect(ports).toEqual([
      { port: 4200, project: "proj-d", source: "package.json", state: "active" },
    ]);
  });

  it("detects port from package.json --port= flag (equals syntax)", async () => {
    const dir = projectDir("proj-eq");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { dev: "vite --port=9090" },
      }),
    );

    const ports = await detectProjectPorts("proj-eq", dir, "active");
    expect(ports).toEqual([
      { port: 9090, project: "proj-eq", source: "package.json", state: "active" },
    ]);
  });

  it("detects framework default for Next.js (next.config.js exists)", async () => {
    const dir = projectDir("proj-next");
    writeFileSync(join(dir, "next.config.js"), "module.exports = {};");

    const ports = await detectProjectPorts("proj-next", dir, "active");
    expect(ports).toEqual([
      { port: 3000, project: "proj-next", source: "framework-default", state: "active" },
    ]);
  });

  it("detects framework default for Vite (vite.config.ts exists)", async () => {
    const dir = projectDir("proj-vite");
    writeFileSync(join(dir, "vite.config.ts"), "export default {};");

    const ports = await detectProjectPorts("proj-vite", dir, "active");
    expect(ports).toEqual([
      { port: 5173, project: "proj-vite", source: "framework-default", state: "active" },
    ]);
  });

  it("detects framework default for Astro (astro.config.mjs exists)", async () => {
    const dir = projectDir("proj-astro");
    writeFileSync(join(dir, "astro.config.mjs"), "export default {};");

    const ports = await detectProjectPorts("proj-astro", dir, "active");
    expect(ports).toEqual([
      { port: 4321, project: "proj-astro", source: "framework-default", state: "active" },
    ]);
  });

  it("returns empty for project with no port signals", async () => {
    const dir = projectDir("proj-empty");

    const ports = await detectProjectPorts("proj-empty", dir, "unknown");
    expect(ports).toEqual([]);
  });

  it("ignores package.json files without scripts", async () => {
    const dir = projectDir("proj-no-scripts");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "proj-no-scripts" }));

    const ports = await detectProjectPorts("proj-no-scripts", dir, "unknown");

    expect(ports).toEqual([]);
  });

  it("explicit config takes priority over framework default (no duplicate)", async () => {
    const dir = projectDir("proj-dup");
    // .summon sets PORT=3000, and next.config.js exists (default 3000)
    writeFileSync(join(dir, ".summon"), "env.PORT=3000\n");
    writeFileSync(join(dir, "next.config.js"), "module.exports = {};");

    const ports = await detectProjectPorts("proj-dup", dir, "active");
    // Should only have one entry for port 3000, from config (not duplicated)
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ port: 3000, source: "config" });
  });

  it("deduplicates ports from different sources", async () => {
    const dir = projectDir("proj-dedup");
    // .summon sets PORT=8080, and package.json also has -p 8080
    writeFileSync(join(dir, ".summon"), "env.PORT=8080\n");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { dev: "serve -p 8080" },
      }),
    );

    const ports = await detectProjectPorts("proj-dedup", dir, "active");
    expect(ports).toHaveLength(1);
    expect(ports[0]).toMatchObject({ port: 8080, source: "config" });
  });

  it("ignores invalid JSON in package.json", async () => {
    const dir = projectDir("proj-bad-json");
    writeFileSync(join(dir, "package.json"), "{ broken json");

    const ports = await detectProjectPorts("proj-bad-json", dir, "unknown");
    expect(ports).toEqual([]);
  });

  it("ignores non-numeric port values in .summon", async () => {
    const dir = projectDir("proj-nan");
    writeFileSync(join(dir, ".summon"), "env.PORT=abc\n");

    const ports = await detectProjectPorts("proj-nan", dir, "active");
    expect(ports).toEqual([]);
  });

  it("accepts only complete decimal fixed ports from config and scripts", async () => {
    const dir = projectDir("port-range");
    writeFileSync(join(dir, ".summon"), "env.PORT=3000abc\nenv.DEV_PORT=65536\nenv.API_PORT=0001\nenv.DB_PORT=0\n");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: {
      dev: "vite --port 70000", api: "next --port 65535", other: "serve -p 1", auto: "serve -p 0",
    } }));
    writeFileSync(join(dir, "next.config.js"), "");
    expect(await detectProjectPorts("port-range", dir, "active")).toEqual([
      { port: 1, project: "port-range", source: "config", state: "active" },
      { port: 65535, project: "port-range", source: "package.json", state: "active" },
      { port: 3000, project: "port-range", source: "framework-default", state: "active" },
    ]);
  });

  it("skips .summon ports when its bytes are not trusted (#472: trust gate in ports pipeline)", async () => {
    const dir = projectDir("proj-untrusted");
    writeFileSync(join(dir, ".summon"), "env.PORT=9999\n");

    // Project directory is not trusted
    isTrustedContent.mockReturnValue(false);

    const ports = await detectProjectPorts("proj-untrusted", dir, "active");

    expect(ports.some((p) => p.port === 9999)).toBe(false);
    expect(isTrustedContent).toHaveBeenCalledWith(dir, "env.PORT=9999\n");
  });

  it("parses the .summon bytes it checked, never a second read (SE-L1)", async () => {
    const dir = projectDir("proj-read-once");
    const file = join(dir, ".summon");
    writeFileSync(file, "env.PORT=5555\n");
    // The file changes right after the trust check: the ports come from the checked bytes.
    isTrustedContent.mockImplementation((_dir: string, content: string) => {
      writeFileSync(file, "env.PORT=6666\n");
      return content === "env.PORT=5555\n";
    });

    const ports = await detectProjectPorts("proj-read-once", dir, "active");

    expect(ports.map((p) => p.port)).toEqual([5555]);
    const summonCalls = readKVFile.mock.calls.filter((args: unknown[]) => typeof args[0] === "string" && (args[0] as string).endsWith(".summon"));
    expect(summonCalls).toHaveLength(0);
  });

  // SE-L1: a refused or unreadable .summon gives no ports and does not throw; the other sources still report.
  describe("a refused .summon is named in one note (WB I7)", () => {
    let stderr: ReturnType<typeof vi.spyOn>;
    const notes = () => stderr.mock.calls.map((call: unknown[]) => String(call[0])).filter((text: string) => text.startsWith("summon: note:"));
    beforeEach(() => {
      stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    });
    afterEach(() => stderr.mockRestore());

    it.each([
      ["a directory", (file: string) => mkdirSync(file), "not a regular file"],
      ["a FIFO", (file: string) => execFileSync("/usr/bin/mkfifo", [file]), "not a regular file"],
      ["a device (symlink to /dev/zero)", (file: string) => symlinkSync("/dev/zero", file), "not a regular file"],
      ["an oversize file", (file: string) => writeFileSync(file, `env.PORT=3000\n${"#".repeat(1024 * 1024)}\n`), "larger than 1 MiB"],
    ])("%s: one note naming the project and the reason, and the other sources still report", async (_label, make, reason) => {
      const dir = projectDir("proj-refused");
      make(join(dir, ".summon"));
      writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 3100" } }));

      const ports = await detectProjectPorts("proj-refused", dir, "stopped");

      expect(ports.map((p) => p.port)).toEqual([3100]);
      const lines = notes();
      expect(lines).toHaveLength(1);
      expect(lines[0]).toBe(`summon: note: proj-refused: .summon not read (${reason}); its port claims are skipped\n`);
    });

    it("an unreadable regular file: the note says permission denied", async () => {
      const dir = projectDir("proj-eacces");
      writeFileSync(join(dir, ".summon"), "env.PORT=3000\n", { mode: 0o000 });
      await detectProjectPorts("proj-eacces", dir, "stopped");
      expect(notes()).toEqual(["summon: note: proj-eacces: .summon not read (permission denied); its port claims are skipped\n"]);
    });

    it("escapes control characters in the project name", async () => {
      const dir = projectDir("proj-escape");
      mkdirSync(join(dir, ".summon"));
      await detectProjectPorts("evil\x1b]0;x\x07", dir, "stopped");
      expect(notes()).toHaveLength(1);
      expect(notes()[0]).not.toContain("\x1b");
      expect(notes()[0]).not.toContain("\x07");
      expect(notes()[0]).toContain("evil\\u001b]0;x\\u0007");
    });

    it.each([
      ["no .summon", () => {}],
      ["a trusted regular .summon", (file: string) => writeFileSync(file, "env.PORT=3000\n")],
      ["an untrusted regular .summon", (file: string) => { writeFileSync(file, "env.PORT=3000\n"); isTrustedContent.mockReturnValue(false); }],
    ])("%s: no note", async (_label, make) => {
      const dir = projectDir("proj-quiet");
      make(join(dir, ".summon"));
      await detectProjectPorts("proj-quiet", dir, "stopped");
      expect(notes()).toEqual([]);
    });

    it("prints refusals in registry order even when the second directory is listed first", async () => {
      const first = projectDir("first");
      const second = projectDir("second");
      for (const dir of [first, second]) mkdirSync(join(dir, ".summon"));
      listProjects.mockReturnValue(new Map([["first", first], ["second", second]]));
      const listing = vi.spyOn(nodeFs.promises, "readdir")
        .mockImplementationOnce(() => new Promise(resolve => setImmediate(() => resolve([]))))
        .mockResolvedValueOnce([]);
      try {
        const report = await detectAllPorts();
        expect(report.claimNotes?.map(n => n.project)).toEqual(["first", "second"]);
        expect(notes()).toEqual([expect.stringContaining("first:"), expect.stringContaining("second:")]);
      } finally {
        listing.mockRestore();
      }
    });

    it("summon ports and doctor (detectAllPorts): one note per refused project, the others report", async () => {
      const refused = projectDir("proj-fifo");
      execFileSync("/usr/bin/mkfifo", [join(refused, ".summon")]);
      const fine = projectDir("proj-fine");
      writeFileSync(join(fine, ".summon"), "env.PORT=4100\n");
      listProjects.mockReturnValue(new Map([["proj-fifo", refused], ["proj-fine", fine]]));

      const report = await detectAllPorts();

      expect(report.assignments.map((a) => [a.project, a.port])).toEqual([["proj-fine", 4100]]);
      expect(notes()).toEqual(["summon: note: proj-fifo: .summon not read (not a regular file); its port claims are skipped\n"]);
    });
  });

  it("collects ports from multiple scripts in package.json", async () => {
    const dir = projectDir("proj-multi");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          dev: "vite --port 3000",
          api: "nodemon --port 4000",
        },
      }),
    );

    const ports = await detectProjectPorts("proj-multi", dir, "stopped");
    expect(ports).toHaveLength(2);
    expect(ports.map((p) => p.port)).toEqual(expect.arrayContaining([3000, 4000]));
  });

  it("uses fs.promises.readdir (single call) for framework file checks", async () => {
    const dir = projectDir("proj-parallel");
    writeFileSync(join(dir, "vite.config.ts"), "export default {};");

    const readdirSpy = vi.spyOn(nodeFs.promises, "readdir");

    const ports = await detectProjectPorts("proj-parallel", dir, "active");

    // readdir should have been called once (not 24 access probes)
    expect(readdirSpy).toHaveBeenCalledTimes(1);
    expect(ports).toEqual([
      { port: 5173, project: "proj-parallel", source: "framework-default", state: "active" },
    ]);

    readdirSpy.mockRestore();
  });

  it("detects framework default vite.config.ts → port 5173 via readdir path", async () => {
    const dir = projectDir("proj-vite-readdir");
    writeFileSync(join(dir, "vite.config.ts"), "export default {};");

    const ports = await detectProjectPorts("proj-vite-readdir", dir, "active");
    expect(ports).toEqual([
      { port: 5173, project: "proj-vite-readdir", source: "framework-default", state: "active" },
    ]);
  });

  it("returns no framework defaults when project dir has no config files (readdir-empty path)", async () => {
    // An empty project dir — readdir returns nothing, so no framework defaults
    const dir = projectDir("proj-no-config-files");
    // No files written — directory is empty

    const ports = await detectProjectPorts("proj-no-config-files", dir, "unknown");
    expect(ports).toEqual([]);
  });

  it("returns no framework defaults when project dir is unreadable (readdir-throw path)", async () => {
    const dir = "/nonexistent/path/that/does/not/exist";

    const ports = await detectProjectPorts("proj-bad-dir", dir, "unknown");
    expect(ports).toEqual([]);
  });

  it("parses both --port flags when two dev scripts each carry --port (PORT_FLAG_RE lastIndex reset)", async () => {
    const dir = projectDir("proj-two-scripts");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: {
          dev: "vite --port 3000",
          api: "nodemon --port 4000",
        },
      }),
    );

    const ports = await detectProjectPorts("proj-two-scripts", dir, "stopped");
    expect(ports).toHaveLength(2);
    expect(ports.map((p) => p.port).sort((a, b) => a - b)).toEqual([3000, 4000]);
  });
});

describe("detectAllPorts", () => {
  it("reports a project without a status record as stopped, never unknown (guide F5)", async () => {
    const dir = projectDir("proj-fresh");
    writeFileSync(join(dir, ".summon"), "env.PORT=3100\n");
    listProjects.mockReturnValue([["proj-fresh", dir]]);
    readAllStatuses.mockReturnValue([]);
    const { assignments, projectCount } = await detectAllPorts();
    expect(assignments.map((a) => [a.project, a.state])).toEqual([["proj-fresh", "stopped"]]);
    expect(projectCount).toBe(1);
  });

  it("returns empty when no projects registered", async () => {
    listProjects.mockReturnValue([]);
    const { assignments, conflicts, projectCount } = await detectAllPorts();
    expect(projectCount).toBe(0);
    expect(assignments).toEqual([]);
    expect(conflicts.size).toBe(0);
  });

  it("collects ports from all registered projects", async () => {
    const dirA = projectDir("proj-a");
    const dirB = projectDir("proj-b");
    writeFileSync(join(dirA, ".summon"), "env.PORT=3000\n");
    writeFileSync(join(dirB, ".summon"), "env.PORT=4000\n");
    listProjects.mockReturnValue([
      ["proj-a", dirA],
      ["proj-b", dirB],
    ]);

    const { assignments, conflicts } = await detectAllPorts();
    expect(assignments).toHaveLength(2);
    expect(assignments[0]!.port).toBe(3000); // sorted by port
    expect(assignments[1]!.port).toBe(4000);
    expect(conflicts.size).toBe(0);
  });

  it("marks projects active when status data says active", async () => {
    const dir = projectDir("proj-a");
    writeFileSync(join(dir, ".summon"), "env.PORT=3000\n");
    listProjects.mockReturnValue([["proj-a", dir]]);
    readAllStatuses.mockReturnValue([
      { project: "proj-a", state: "active" },
    ]);

    const { assignments } = await detectAllPorts();
    expect(assignments[0]!.state).toBe("active");
    // AR-M3: ports reads with reconciliation, as every status read did before the reader split.
    expect(readAllStatuses).toHaveBeenCalledWith({ batch: true, onChange: expect.any(Function) });
  });

  it("marks projects stopped when status data says stopped", async () => {
    const dir = projectDir("proj-a");
    writeFileSync(join(dir, ".summon"), "env.PORT=3000\n");
    listProjects.mockReturnValue([["proj-a", dir]]);
    readAllStatuses.mockReturnValue([
      { project: "proj-a", state: "stopped" },
    ]);

    const { assignments } = await detectAllPorts();
    expect(assignments[0]!.state).toBe("stopped");
  });

  it("sorts assignments by port number", async () => {
    const dirA = projectDir("proj-a");
    const dirB = projectDir("proj-b");
    writeFileSync(join(dirA, ".summon"), "env.PORT=9000\n");
    writeFileSync(join(dirB, ".summon"), "env.PORT=3000\n");
    listProjects.mockReturnValue([
      ["proj-a", dirA],
      ["proj-b", dirB],
    ]);

    const { assignments } = await detectAllPorts();
    expect(assignments[0]!.port).toBe(3000);
    expect(assignments[1]!.port).toBe(9000);
  });

  it("detects port conflicts between projects", async () => {
    const dirA = projectDir("proj-a");
    const dirB = projectDir("proj-b");
    writeFileSync(join(dirA, ".summon"), "env.PORT=3000\n");
    writeFileSync(join(dirB, ".summon"), "env.PORT=3000\n");
    listProjects.mockReturnValue([
      ["proj-a", dirA],
      ["proj-b", dirB],
    ]);

    const { assignments, conflicts } = await detectAllPorts();
    expect(assignments).toHaveLength(2);
    expect(conflicts.size).toBe(1);
    expect(conflicts.get(3000)).toEqual(["proj-a", "proj-b"]);
  });

  it("preserves derived state when conflicts are reported", async () => {
    const dirA = projectDir("proj-a");
    const dirB = projectDir("proj-b");
    writeFileSync(join(dirA, ".summon"), "env.PORT=3000\n");
    writeFileSync(join(dirB, ".summon"), "env.PORT=3000\n");
    listProjects.mockReturnValue([
      ["proj-a", dirA],
      ["proj-b", dirB],
    ]);
    readAllStatuses.mockReturnValue([
      { project: "proj-a", state: "active" },
      { project: "proj-b", state: "stopped" },
    ]);

    const { assignments, conflicts } = await detectAllPorts();
    expect(assignments.map((assignment) => assignment.state)).toEqual(["active", "stopped"]);
    expect(conflicts.get(3000)).toEqual(["proj-a", "proj-b"]);
  });

  it("handles projects with no ports", async () => {
    const dir = projectDir("proj-empty");
    listProjects.mockReturnValue([["proj-empty", dir]]);

    const { assignments, conflicts } = await detectAllPorts();
    expect(assignments).toEqual([]);
    expect(conflicts.size).toBe(0);
  });

  it("does not match git -p flag as a port", async () => {
    const dir = projectDir("proj-git");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { log: "git -p 0 log --oneline" },
      }),
    );

    const ports = await detectProjectPorts("proj-git", dir, "unknown");
    expect(ports).toEqual([]);
  });

  it("does not match -p inside a string literal in an echo command", async () => {
    const dir = projectDir("proj-echo");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { info: "echo 'serve --port 3000 in prod'" },
      }),
    );

    const ports = await detectProjectPorts("proj-echo", dir, "unknown");
    expect(ports).toEqual([]);
  });

  // BE-H2 (#591): strict numeric port parsing — "3000abc" must be rejected
  it("BE-H2: rejects port value '3000abc' (parseInt non-strict) from package.json", async () => {
    const dir = projectDir("proj-nonstrictport");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        scripts: { dev: "vite --port 3000abc" },
      }),
    );
    const ports = await detectProjectPorts("proj-nonstrictport", dir, "active");
    // "3000abc" must NOT produce port 3000 (strict numeric validation required)
    expect(ports.some((p) => p.port === 3000)).toBe(false);
  });

  // BE-H2 (#591): package.json size cap — files over 1MB must be skipped
  it("BE-H2: skips package.json files larger than 1MB", async () => {
    const dir = projectDir("proj-bigpkg");
    // Create a large package.json with a valid port in scripts (should be skipped due to size)
    const bigContent = JSON.stringify({
      scripts: { dev: "vite --port 7777" },
      padding: "x".repeat(1_100_000),
    });
    writeFileSync(join(dir, "package.json"), bigContent);

    const ports = await detectProjectPorts("proj-bigpkg", dir, "active");
    // File is over 1MB so it should be skipped — port 7777 must NOT appear
    expect(ports.some((p) => p.port === 7777)).toBe(false);
  });

  it("handles mix of conflicting and unique ports", async () => {
    const dirA = projectDir("proj-a");
    const dirB = projectDir("proj-b");
    const dirC = projectDir("proj-c");
    writeFileSync(join(dirA, ".summon"), "env.PORT=3000\nenv.API_PORT=4000\n");
    writeFileSync(join(dirB, ".summon"), "env.PORT=3000\n");
    writeFileSync(join(dirC, ".summon"), "env.PORT=5000\n");
    listProjects.mockReturnValue([
      ["proj-a", dirA],
      ["proj-b", dirB],
      ["proj-c", dirC],
    ]);

    const { assignments, conflicts } = await detectAllPorts();
    expect(assignments).toHaveLength(4); // 3000 (a), 4000 (a), 3000 (b), 5000 (c)
    expect(conflicts.size).toBe(1);
    expect(conflicts.get(3000)).toEqual(["proj-a", "proj-b"]);
    expect(conflicts.has(4000)).toBe(false);
    expect(conflicts.has(5000)).toBe(false);
  });
});

describe("four-state rows (plan P10, Phase 4)", () => {
  it("passes partial and unknown states through to the assignments", async () => {
    const dir = projectDir("proj-a");
    writeFileSync(join(dir, ".summon"), "env.PORT=3000\n");
    listProjects.mockReturnValue([["proj-a", dir]]);
    readAllStatuses.mockReturnValue([{ project: "proj-a", state: "partial" }]);
    expect((await detectAllPorts()).assignments[0]!.state).toBe("partial");
    readAllStatuses.mockReturnValue([{ project: "proj-a", state: "unknown" }]);
    expect((await detectAllPorts()).assignments[0]!.state).toBe("unknown");
  });
});


describe("live ports (plan 2026-11-19-rex-live-ports)", async () => {
  const { heldLine, liveNoteLines, EPHEMERAL_FROM } = await import("./ports.js");

  function claim(name: string, summon: string): string {
    const dir = projectDir(name);
    writeFileSync(join(dir, ".summon"), summon);
    return dir;
  }

  const port = (p: number, pane: string, process: string | null = "node", address = "127.0.0.1") => ({ port: p, address, pane, recorded: true, process, pid: process ? 7 : null });

  it("names an active Ghostty workspace with no live port reader while retaining its claims", async () => {
    const dir = claim("web", "env.PORT=3000\n");
    listProjects.mockReturnValue([["web", dir]]);
    readAllStatuses.mockReturnValue([{ project: "web", state: "active", backend: "ghostty" }]);
    const result = await detectAllPorts();
    expect(result.assignments).toEqual([{ port: 3000, project: "web", source: "config", state: "active" }]);
    expect(result).toMatchObject({ live: [], held: [], notes: [{ project: "web", status: "unsupported" }], liveWorkspaces: 0, readWorkspaces: 0 });
    expect(livePorts).not.toHaveBeenCalled();
  });

  it("keeps a verified holder and discloses a missing claimant until recovery", async () => {
    const api = projectDir("api");
    const web = projectDir("web");
    const write = (dir: string) => writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { invalid: null, dev: "vite --port 4545" } }));
    write(web);
    listProjects.mockReturnValue([["api", api], ["web", web]]);
    readAllStatuses.mockReturnValue([{ project: "api", state: "active", backend: "rex" }]);
    livePorts.mockResolvedValue({ status: "ok", ports: [port(4545, "server")] });
    const partial = await detectAllPorts();
    expect(partial.claimNotes).toMatchObject([{ project: "web", source: "package.json" }]);
    expect(partial.held).toMatchObject([{ holder: "api", port: 4545 }]);
    rmSync(web, { recursive: true });
    const missing = await detectAllPorts();
    expect(missing.claimNotes).toMatchObject([{ project: "web", source: "directory" }]);
    expect(missing.live).toHaveLength(1);
    expect(missing.held).toHaveLength(0);
    mkdirSync(web);
    writeFileSync(join(web, "package.json"), JSON.stringify({ scripts: { dev: "vite --port 4545" } }));
    const complete = await detectAllPorts();
    expect(complete).not.toHaveProperty("claimNotes");
    expect(complete.held).toEqual(partial.held);
  });

  it("reads only running Rex workspaces, with one budget for the whole command", async () => {
    readAllStatuses.mockReturnValue([
      { project: "api", state: "active", backend: "rex" },
      { project: "jobs", state: "partial", backend: "rex" },
      { project: "old", state: "stopped", backend: "rex" },
      { project: "lost", state: "unknown", backend: "rex" },
    ]);
    livePorts.mockResolvedValue({ status: "ok", ports: [] });
    const result = await detectAllPorts();
    expect(livePorts.mock.calls.map((c) => c[0])).toEqual(["api", "jobs"]);
    expect(livePorts.mock.calls[0]![2]).toBe(livePorts.mock.calls[1]![2]);
    expect(result).toMatchObject({ liveWorkspaces: 2, readWorkspaces: 2 });
  });

  it("returns live rows with their project and the ephemeral flag, sorted by port", async () => {
    readAllStatuses.mockReturnValue([{ project: "api", state: "active", backend: "rex" }]);
    livePorts.mockResolvedValue({ status: "ok", ports: [port(52206, "agent", "claude"), port(3000, "server")] });
    const { live } = await detectAllPorts();
    expect(live).toEqual([
      { ...port(3000, "server"), project: "api", state: "active", ephemeral: false },
      { ...port(52206, "agent", "claude"), project: "api", state: "active", ephemeral: true },
    ]);
    expect(EPHEMERAL_FROM).toBe(49152);
  });

  it("a port held in one workspace and claimed by another project is a held conflict; one claimed by its own project is not", async () => {
    const web = claim("web", "env.PORT=3000\n");
    const api = claim("api", "env.API_PORT=4000\n");
    listProjects.mockReturnValue([["web", web], ["api", api]]);
    readAllStatuses.mockReturnValue([{ project: "api", state: "active", backend: "rex" }]);
    livePorts.mockResolvedValue({ status: "ok", ports: [port(3000, "server"), port(3000, "server", "node", "::1"), port(4000, "worker")] });
    const { held, conflicts } = await detectAllPorts();
    expect(held).toEqual([{ port: 3000, holder: "api", pane: "server", process: "node", claimants: [{ project: "web", source: "config" }] }]);
    expect(conflicts.size).toBe(0);
    expect(heldLine(held[0]!)).toBe("Port 3000 is held by api/server (node); web (config) claims it");
    expect(heldLine({ ...held[0]!, process: null, claimants: [{ project: "web", source: "config" }, { project: "docs", source: "framework-default" }] }))
      .toBe("Port 3000 is held by api/server; web (config) and docs (framework-default) claim it");
  });

  it("turns results that are not ok into notes; readWorkspaces counts only ok and partial reads", async () => {
    readAllStatuses.mockReturnValue([
      { project: "a", state: "active", backend: "rex" },
      { project: "b", state: "active", backend: "rex" },
      { project: "c", state: "active", backend: "rex" },
    ]);
    livePorts.mockImplementation(async (project: string) => (project === "a"
      ? { status: "partial", ports: [port(3000, "server")], reason: "pane editor did not answer (Error: boom)" }
      : project === "b" ? { status: "unavailable", ports: [], reason: "timed out" } : { status: "unsupported", ports: [], reason: "this Rex server has no live ports (needs API 16 or later)" }));
    const { notes, live, readWorkspaces, liveWorkspaces } = await detectAllPorts();
    expect(notes).toEqual([
      { project: "a", status: "partial", reason: "pane editor did not answer (Error: boom)" },
      { project: "b", status: "unavailable", reason: "timed out" },
      { project: "c", status: "unsupported", reason: "this Rex server has no live ports (needs API 16 or later)" },
    ]);
    expect(live).toHaveLength(1);
    expect({ readWorkspaces, liveWorkspaces }).toEqual({ readWorkspaces: 1, liveWorkspaces: 3 });
  });

  it("a Rex workspace whose state is unknown is a note: its ports were not read", async () => {
    readAllStatuses.mockReturnValue([
      { project: "lost", state: "unknown", backend: "rex", reason: "server did not answer" },
      { project: "ended", state: "unknown", backend: "rex", reason: "server did not answer", endedAt: "2026-11-20T08:00:00.000Z" },
      { project: "old", state: "unknown", backend: "ghostty", reason: "legacy" },
    ]);
    const report = await detectAllPorts();
    expect(report.notes).toEqual([{ project: "lost", status: "unavailable", reason: "server did not answer" }]);
    expect(report).toMatchObject({ live: [], liveWorkspaces: 0, readWorkspaces: 0 });
  });

  it("D6: a restored Rex workspace is not read for live ports; a note says its commands are not running", async () => {
    readAllStatuses.mockReturnValue([{ project: "back", state: "restored", backend: "rex", reason: "restored by Rex after a server restart; run summon back to restart its commands" }]);
    const report = await detectAllPorts();
    expect(livePorts).not.toHaveBeenCalled();
    expect(report).toMatchObject({ live: [], liveWorkspaces: 0, readWorkspaces: 0 });
    expect(report.notes).toEqual([{ project: "back", status: "unavailable", reason: "workspace restored; its commands are not running; run summon back" }]);
    expect(liveNoteLines(report.notes)).toEqual(["live ports incomplete for back (workspace restored; its commands are not running; run summon back)"]);
  });

  it("a backend read that throws becomes a note, never a failed command", async () => {
    readAllStatuses.mockReturnValue([{ project: "a", state: "active", backend: "rex" }]);
    livePorts.mockRejectedValue(new Error("spawn EAGAIN"));
    expect((await detectAllPorts()).notes).toEqual([{ project: "a", status: "unavailable", reason: "spawn EAGAIN" }]);
  });

  it("note lines group projects by reason, print the API note once and escape control characters", () => {
    expect(liveNoteLines([
      { project: "a", status: "unavailable", reason: "timed out" },
      { project: "b", status: "unavailable", reason: "timed out" },
      { project: "c", status: "unsupported", reason: "this Rex server has no live ports (needs API 16 or later)" },
      { project: "d", status: "unsupported", reason: "this Rex server has no live ports (needs API 16 or later)" },
      { project: "e", status: "partial", reason: "bad\u001b[2Jreason" },
    ])).toEqual([
      "live ports incomplete for a, b (timed out)",
      "this Rex server has no live ports (needs API 16 or later)",
      "live ports incomplete for e (bad\\u001b[2Jreason)",
    ]);
  });

  it("names a project once per reason, with a count when several launches share it (N3)", () => {
    const unverified = { status: "unavailable" as const, reason: "unverified launch" };
    expect(liveNoteLines([
      { project: "p", ...unverified },
      { project: "p", ...unverified },
      { project: "q", ...unverified },
      { project: "p", ...unverified },
      { project: "p", ...unverified },
    ])).toEqual(["live ports incomplete for p ×4, q (unverified launch)"]);
  });
});
