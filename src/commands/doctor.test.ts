import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  chmodSync,
  existsSync,
  utimesSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const exec = vi.hoisted(() => vi.fn());
// A pass-through rmdirSync that a test can make fail (doctor --fix reporting, BE-L2).
const rmdirFault = vi.hoisted(() => ({ path: "", code: "" }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    rmdirSync: (...args: Parameters<typeof fs.rmdirSync>) => {
      if (rmdirFault.path && String(args[0]) === rmdirFault.path) throw Object.assign(new Error(rmdirFault.code), { code: rmdirFault.code });
      return fs.rmdirSync(...args);
    },
  };
});
let home = "";
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => home,
}));
vi.mock("node:child_process", () => ({ execFileSync: exec }));
// Rex discovery is machine-dependent (the app bundle may exist on the developer's Mac): pin it.
const mockDiscoverRex = vi.hoisted(() => vi.fn((): { path: string | null; searched: string[] } => ({ path: null, searched: ["PATH", "/Applications/Rex Beta.app"] })));
vi.mock("../backends/rex/cli.js", async (original) => ({
  ...(await original<typeof import("../backends/rex/cli.js")>()),
  discoverRex: () => mockDiscoverRex(),
}));
// The live-ports counting test hands doctor a report; every other test reads ports for real.
const portsReport = vi.hoisted(() => ({ value: null as unknown }));
vi.mock("../ports.js", async (original) => {
  const actual = await original<typeof import("../ports.js")>();
  return { ...actual, detectAllPorts: async () => (portsReport.value as Awaited<ReturnType<typeof actual.detectAllPorts>> | null) ?? actual.detectAllPorts() };
});
home = mkdtempSync(join(tmpdir(), "summon-doctor-"));
const { handleDoctorCommand } = await import("./doctor.js");
const { resetConfigCache } = await import("../config.js");
const { GHOSTTY_PATHS } = await import("../utils.js");
const originalPaths = [...GHOSTTY_PATHS];
const app = join(home, "Applications/Ghostty.app");
const target = join(home, ".config/ghostty/config");
const scalarConfig =
  "shell-integration = detect\nnotify-on-command-finish = unfocused\nscrollback-compression = true\nlink-osc8 = true\nclipboard-read = ask\nclipboard-write = allow\nvt-window-resize-allowed = false\nvt-xt-checksum-report = false\n";
let effective = scalarConfig;
let reportSpy: ReturnType<typeof vi.spyOn>;
const context = (values = {}) => ({
  parsed: { values: {}, positionals: [], args: [] },
  values,
  subcommand: "doctor",
  args: [],
  overrides: {},
});
const output = () => reportSpy.mock.calls.flat().join("\n");
beforeEach(() => {
  vi.restoreAllMocks();
  vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
  rmSync(join(home, ".config"), { recursive: true, force: true });
  rmSync(join(home, "Library"), { recursive: true, force: true });
  mkdirSync(join(home, ".config/ghostty"), { recursive: true });
  mkdirSync(join(home, ".config/summon"), { recursive: true });
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents/Resources"), { recursive: true });
  writeFileSync(join(app, "Contents/MacOS/ghostty"), "");
  writeFileSync(
    join(app, "Contents/Resources/Ghostty.sdef"),
    '<class name="terminal"><property name="id"/><property name="pid"/><property name="tty"/><property name="name override" access="rw"/></class><class name="tab"><property name="name override" access="rw"/></class>',
  );
  writeFileSync(target, "# existing preferences\n");
  writeFileSync(join(home, ".config/summon/config"), "");
  writeFileSync(join(home, ".config/summon/projects"), "");
  GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, app);
  resetConfigCache();
  effective = scalarConfig;
  exec.mockReset();
  mockDiscoverRex.mockReturnValue({ path: null, searched: ["PATH", "/Applications/Rex Beta.app"] });
  exec.mockImplementation((binary: string, args: string[]) => {
    if (binary === "osascript") return "Finder";
    if (binary === "/usr/bin/which")
      return args[0] === "missing"
        ? (() => {
            throw new Error("missing");
          })()
        : "/usr/bin/nvim";
    if (binary === "/bin/ps") return join(app, "Contents/MacOS/ghostty");
    if (args[0] === "--version") return "Ghostty 1.4.0";
    if (args[0] === "+list-actions") return "move_tab_to_new_window";
    return readFileSync(target, "utf-8").includes("Added by summon")
      ? scalarConfig
      : effective;
  });
  reportSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => {
  GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, ...originalPaths);
  rmSync(home, { recursive: true, force: true });
});
Object.defineProperty(globalThis, "__VERSION__", {
  value: "test",
  configurable: true,
});
describe("doctor effective diagnostics", () => {
  it("uses defaults when an explicit file has no keys, without speculative fixes", async () => {
    await handleDoctorCommand(context({ fix: true }));
    expect(output()).toMatch(/checks passed/);
    expect(output()).toContain("Ghostty 1.4.0");
    expect(output()).toContain("nativeIdentity: supported");
    expect(readFileSync(target, "utf-8")).toBe("# existing preferences\n");
    expect(output()).toContain("scrollback-compression=true");
  });
  it("reports a timed-out accessibility probe as INFO, counted neither as a pass nor as a failure (PE-L3)", async () => {
    await handleDoctorCommand(context());
    const [, passed, total] = /(\d+)\/(\d+) checks passed\./.exec(output()) ?? [];
    reportSpy.mockClear();
    const answer = exec.getMockImplementation()!;
    exec.mockImplementation((binary: string, args: string[]) => {
      if (binary === "osascript" && String(args[1]).includes("System Events"))
        throw Object.assign(new Error("spawnSync osascript ETIMEDOUT"), { code: "ETIMEDOUT", signal: "SIGKILL" });
      return answer(binary, args);
    });
    await handleDoctorCommand(context());
    expect(output()).toContain("INFO  Accessibility permission could not be checked (System Events did not answer); a launch will report it if it is missing");
    expect(output()).not.toContain("Accessibility permission is granted");
    expect(output()).not.toContain("Accessibility permission is required");
    expect(output()).toContain(`${Number(passed) - 1}/${Number(total) - 1} checks passed.`);
  });
  it("warns on 1.3.1 while retaining success", async () => {
    exec.mockImplementationOnce(() => "Ghostty 1.3.1");
    await handleDoctorCommand(context());
    expect(output()).toContain("WARN");
    expect(output()).toContain("1.4.0 recommended");
  });
  it("does not claim the security baseline for prereleases", async () => {
    exec.mockImplementationOnce(() => "Ghostty 1.4.0-dev");
    await handleDoctorCommand(context());
    expect(output()).toContain("unverified security baseline");
  });
  it("classifies missing app as FAIL, unknown version as UNAVAILABLE and retries next invocation", async () => {
    GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, join(home, "missing.app"));
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain("FAIL");
    GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, app);
    exec.mockImplementationOnce(() => {
      throw new Error("timeout");
    });
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain("UNAVAILABLE");
    await handleDoctorCommand(context());
  });
  it("does not fix any key when another effective scalar is invalid", async () => {
    effective = scalarConfig
      .replace("detect", "none")
      .replace("link-osc8 = true", "link-osc8 = invalid");
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
      "exit:2",
    );
    expect(readFileSync(target, "utf-8")).toBe("# existing preferences\n");
    expect(output()).toContain("UNAVAILABLE");
  });
  it("unavailable dictionary/action evidence fails visibly rather than claiming success", async () => {
    writeFileSync(join(app, "Contents/Resources/Ghostty.sdef"), "");
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain("unavailable");
  });
  it("backs up an eligible existing target, appends only missing deficient settings and requeries", async () => {
    effective = scalarConfig
      .replace("detect", "none")
      .replace("unfocused", "never");
    await handleDoctorCommand(context({ fix: true }));
    expect(readFileSync(target, "utf-8")).toContain(
      "notify-on-command-finish = unfocused",
    );
    const backups = readdirSync(join(home, ".config/ghostty")).filter((n) =>
      n.includes(".bak."),
    );
    expect(backups).toHaveLength(1);
    expect(
      readFileSync(join(home, ".config/ghostty", backups[0]!), "utf-8"),
    ).toBe("# existing preferences\n");
    expect(
      exec.mock.calls.filter(([, args]) => args[0] === "+show-config"),
    ).toHaveLength(2);
  });
  it.each([
    "shell-integration = none\nnotify-on-command-finish = never\n",
    "config-file = extra.conf\n",
  ])("preserves explicit values/includes (%s)", async (content) => {
    writeFileSync(target, content);
    effective = scalarConfig
      .replace("detect", "none")
      .replace("unfocused", "never");
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
      "exit:2",
    );
    expect(readFileSync(target, "utf-8")).toBe(content);
    expect(output()).toMatch(/edit.*reload/i);
  });
  it.each([
    "Library/Application Support/com.mitchellh.ghostty/config",
    ".config/ghostty/config.ghostty",
  ])("refuses ambiguous second source %s", async (relative) => {
    const alternative = join(home, relative);
    mkdirSync(join(alternative, ".."), { recursive: true });
    writeFileSync(alternative, "shell-integration = none");
    effective = scalarConfig.replace("detect", "none");
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
      "exit:2",
    );
    expect(readFileSync(target, "utf-8")).toBe("# existing preferences\n");
  });
  it("refuses unknown app CLI overrides or XDG origins", async () => {
    effective = scalarConfig.replace("detect", "none");
    vi.stubEnv("XDG_CONFIG_HOME", join(home, "elsewhere"));
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
      "exit:2",
    );
    vi.stubEnv("XDG_CONFIG_HOME", join(home, ".config"));
    exec.mockImplementation((binary: string, args: string[]) =>
      binary === "/bin/ps"
        ? `${app}/Contents/MacOS/ghostty --config-file=other`
        : args[0] === "--version"
          ? "Ghostty 1.4.0"
          : args[0] === "+list-actions"
            ? "move_tab_to_new_window"
            : binary === "osascript"
              ? "Finder"
              : effective,
    );
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
      "exit:2",
    );
    expect(readFileSync(target, "utf-8")).toBe("# existing preferences\n");
  });
  it("never creates a missing target or fixes unreadable effective values", async () => {
    rmSync(target);
    effective = "env = TOKEN=secret\nshell-integration = invalid\n";
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
      "exit:2",
    );
    expect(readdirSync(join(home, ".config/ghostty"))).toEqual([]);
    expect(output()).not.toContain("secret");
    expect(output()).toContain("UNAVAILABLE");
  });
  it.each(["command", "port", "accessibility", "version"])(
    "--fix cannot clear an unrelated %s failure",
    async (kind) => {
      effective = scalarConfig.replace("detect", "none");
      if (kind === "command")
        writeFileSync(join(home, ".config/summon/config"), "editor=missing\n");
      if (kind === "port") {
        const projects = ["api", "web"].map((name) => {
          const dir = join(home, name);
          mkdirSync(dir, { recursive: true });
          writeFileSync(
            join(dir, "package.json"),
            JSON.stringify({ scripts: { dev: "vite --port 3000" } }),
          );
          return `${name}=${dir}`;
        });
        writeFileSync(
          join(home, ".config/summon/projects"),
          projects.join("\n"),
        );
      }
      if (kind === "version")
        exec.mockImplementationOnce(() => "malformed version");
      if (kind === "accessibility")
        exec.mockImplementation((binary: string, args: string[]) => {
          if (binary === "osascript") throw new Error("assistive access");
          if (binary === "/bin/ps") return `${app}/Contents/MacOS/ghostty`;
          if (args[0] === "--version") return "Ghostty 1.4.0";
          if (args[0] === "+list-actions") return "move_tab_to_new_window";
          return readFileSync(target, "utf-8").includes("Added by summon")
            ? scalarConfig
            : effective;
        });
      await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow(
        "exit:2",
      );
      expect(readFileSync(target, "utf-8")).toContain("Added by summon");
    },
  );
  it("reports configured executables and verbose trust/system details, on stdout only", async () => {
    writeFileSync(
      join(home, ".config/summon/config"),
      "editor=nvim --flag\nsidebar=lazygit\n",
    );
    writeFileSync(
      join(home, ".config/summon/trust.json"),
      JSON.stringify({ one: "a".repeat(64) }),
    );
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    await handleDoctorCommand(context({ verbose: true }));
    expect(output()).toContain('editor command "nvim" found');
    expect(output()).toContain("Summon version:");
    expect(output()).toContain("Node.js version:");
    expect(output()).toContain("Ghostty path:");
    expect(output()).toContain("1 project");
    expect(stderr).not.toHaveBeenCalled();
  });

  // Review finding A2: doctor read the trust database itself, with a blocking open. It now counts what trust.ts reads.
  it("counts the trusted projects as the trust check reads them: an entry that is no hash is not one", async () => {
    // Charter locks-reads O7 (v2.3.7): an empty string holds no hash either.
    writeFileSync(join(home, ".config/summon/trust.json"), JSON.stringify({ one: "a".repeat(64), two: "b".repeat(64), broken: 5, empty: "", blank: " ", text: "sha" }));
    await handleDoctorCommand(context({ verbose: true }));
    expect(output()).toContain("Trusted projects: 2 projects");
  });
});

describe("doctor Rex section (plan P15, Phase 3)", () => {
  const REX = "/Applications/Rex Beta.app/Contents/Helpers/Rex Server.rex/Contents/MacOS/rex";
  const rexAnswers = (reachable: boolean) => (binary: string, args: string[]) => {
    if (binary === REX) {
      if (args.includes("version")) return "rex 0.0.1793131181-gdd9a20\ncommit: dd9a201\napi: revision 7 (supports 0 to 7)\n";
      if (args.includes("whoami")) {
        if (!reachable) throw Object.assign(new Error("exit 4"), { status: 4, stderr: "Error: dial unix: connect: no such file\n" });
        return JSON.stringify({ host_id: "host-1" });
      }
      if (args.includes("client.list")) return JSON.stringify({ clients: [
        { client_id: "client:a", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Studio" } },
        { client_id: "client:b", connected_at: "2026-10-29T07:00:00Z", connection_state: "lost", info: { kind: "app" } },
      ] });
    }
    if (binary === "osascript") return "Finder";
    if (binary === "/usr/bin/which") return "/usr/bin/nvim";
    if (binary === "/bin/ps") return join(app, "Contents/MacOS/ghostty");
    if (args[0] === "--version") return "Ghostty 1.4.0";
    if (args[0] === "+list-actions") return "move_tab_to_new_window";
    return effective;
  };

  describe("optional Rex server diagnostics", () => {
    const instance = "5621764a-251f-4b85-ac04-6c04ece29191";
    const selected = "unix:///private/tmp/doctor-test.sock";
    const unavailable = "  INFO  Rex server diagnostics unavailable";
    const uses = "  INFO  Rex server uses ";
    const sample = { instance_id: instance, counts: { sessions: 1 } };
    const requests = () => exec.mock.calls.filter(([binary, args]) => binary === REX && args.includes("server.diagnostics"));
    const info = () => output().split("\n").filter((line: string) => line.startsWith(uses) || line.startsWith("  INFO  Rex server diagnostics"));
    const run = async (values = { verbose: true, fix: false }, failing = false) => {
      exec.mockClear();
      reportSpy.mockClear();
      const report = handleDoctorCommand(context(values));
      if (failing) await expect(report).rejects.toThrow("exit:2");
      else await report;
      const summary = String(output()).split("\n").filter(line => line.includes("checks passed"));
      expect(summary).toHaveLength(1);
      return summary[0]!;
    };
    function install(reply: () => string, metadata: object = { api_revision: 77, instance_id: instance }, versionFails = false) {
      const answers = rexAnswers(true);
      exec.mockImplementation((binary: string, args: string[]) => {
        if (binary === REX) {
          if (args.includes("whoami")) return JSON.stringify({ host_id: "host", ...metadata });
          if (args.includes("server.diagnostics")) return reply();
          if (versionFails && args.includes("version")) throw Object.assign(new Error("exit 1"), { status: 1, stderr: "bad version" });
        }
        return answers(binary, args);
      });
    }

    beforeEach(() => {
      vi.stubEnv("TERM_PROGRAM", "rex");
      vi.stubEnv("REX_SERVER", selected);
      GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, join(home, "missing.app"));
      mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    });

    it("performs a single bounded read on the selected server after the app check, including with --fix", async () => {
      install(() => JSON.stringify(sample), { api_revision: 75, instance_id: instance.toUpperCase() });
      for (const fix of [false, true]) {
        const plain = await run({ verbose: false, fix });
        expect(plain).toContain("5/5 checks passed.");
        expect(requests()).toHaveLength(0);
        expect(info()).toEqual([]);
        const verbose = await run({ verbose: true, fix });
        expect(verbose).toBe(plain);
        expect(info()).toEqual([uses + "1 session"]);
        expect(output()).toContain("app client client:a (Studio) connected");
        expect(output()).toContain("app client client:b lost");
        expect(output().indexOf("client:b lost")).toBeLessThan(output().indexOf(uses));
        expect(requests()).toEqual([[REX,
          ["--color", "never", "--timeout", "1s", "--autostart=false", "-S", selected, "api", "call", "server.diagnostics", "-"],
          expect.objectContaining({ input: "{}", stdio: ["pipe", "pipe", "pipe"], timeout: 1000, killSignal: "SIGKILL" }),
        ]]);
        expect(readFileSync(target, "utf8")).toBe("# existing preferences\n");
      }
    });

    it("uses the default socket under Ghostty when the server omits its API revision and instance", async () => {
      vi.stubEnv("TERM_PROGRAM", "ghostty");
      install(() => JSON.stringify({ counts: { sessions: 0 } }), {});
      await run();
      expect(requests().map(call => call[1][6])).toEqual([`unix://${home}/Library/Application%20Support/rex/server.sock`]);
      expect(info()).toEqual([uses + "0 sessions"]);
    });

    it("preserves host discovery but withholds samples when whoami supplies a malformed instance", async () => {
      install(() => JSON.stringify(sample), { api_revision: 77, instance_id: "unusable\u001b" });
      const plain = await run({ verbose: false, fix: false });
      expect(plain).toContain("5/5 checks passed.");
      expect(await run()).toBe(plain);
      expect(output()).toContain(`Rex server reachable at ${selected} (host host)`);
      expect(info()).toEqual([unavailable]);
      expect(output()).not.toContain("unusable");
      expect(requests()).toHaveLength(1);
    });

    it.each([0, 31, 69, 74])("does not call an older server at revision %i", async api_revision => {
      install(() => JSON.stringify(sample), { api_revision });
      expect(await run()).toContain("5/5 checks passed.");
      expect(info()).toEqual(["  INFO  Rex server diagnostics require API revision 75 or later"]);
      expect(requests()).toHaveLength(0);
    });

    it.each([
      [{ counts: { sessions: 0 }, process: { threads: 0, open_files: 0, memory_kind: "phys_footprint", memory_bytes: 0 } }, "0.00 MiB physical footprint, 0 threads, 0 open files, 0 sessions"],
      [{ counts: { sessions: 1 }, process: { threads: 1, open_files: 1, memory_kind: "rss", memory_bytes: 5555555 } }, "1 thread, 1 open file, 1 session"],
      [{ counts: { sessions: 17, clients: 888 }, process: { rss_bytes: 888, memory_kind: "phys_footprint", peak_memory_bytes: 888 }, queues: [888] }, "17 sessions"],
      [{ counts: {}, process: { threads: "1", memory_kind: "phys_footprint", memory_bytes: 1048576 } }, "1.00 MiB physical footprint"],
      [{ counts: { sessions: -1 }, process: { threads: 2, open_files: 1.5, memory_kind: "phys_footprint", memory_bytes: "10" } }, "2 threads"],
      [{ counts: { sessions: false }, process: { threads: Number.MAX_SAFE_INTEGER + 1, open_files: 1, memory_kind: "private\u001b", memory_bytes: 500 } }, "1 open file"],
      [{ counts: { sessions: Number.MAX_SAFE_INTEGER }, process: [] }, "9007199254740991 sessions"],
    ] as const)("formats only valid fields in order, preserving zeros (%#)", async (fields, formatted) => {
      install(() => JSON.stringify({ ...fields, instance_id: instance.toUpperCase() }));
      expect(await run()).toContain("5/5 checks passed.");
      expect(info()).toEqual([uses + formatted]);
      expect(requests()).toHaveLength(1);
    });

    it.each([
      "null", "[]", "{", "{}", JSON.stringify({ diagnostics: sample }),
      JSON.stringify({ instance_id: instance, process: { threads: 3 } }),
      JSON.stringify({ instance_id: instance, counts: [], process: { threads: 3 } }),
      JSON.stringify({ instance_id: instance, counts: { clients: 2, sessions: "private\u001b" } }),
      JSON.stringify({ ...sample, instance_id: undefined }),
      JSON.stringify({ ...sample, instance_id: "private\u001b" }),
      JSON.stringify({ ...sample, instance_id: "6721764a-251f-4b85-ac04-6c04ece29191" }),
    ])("discards unusable or mismatched samples without changing the result (%#)", async raw => {
      install(() => raw);
      expect(await run()).toContain("5/5 checks passed.");
      expect(info()).toEqual([unavailable]);
      expect(output()).not.toContain("private\u001b");
      expect(requests()).toHaveLength(1);
    });

    it.each([{ code: "ETIMEDOUT", signal: "SIGKILL" }, { code: "EACCES" }, { status: 3 }])("isolates a failed read and recovers on the next invocation (%#)", async error => {
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
      let failed = true;
      install(() => {
        if (failed) throw Object.assign(new Error("private reply"), error, { stderr: "Error: private reply\u001b[2J" });
        return JSON.stringify(sample);
      }, { api_revision: "31", instance_id: instance });
      const plain = await run({ verbose: false, fix: false });
      expect(await run()).toBe(plain);
      expect(info()).toEqual([unavailable]);
      expect(output()).not.toContain("private reply");
      expect(requests()).toHaveLength(1);
      failed = false;
      expect(await run()).toBe(plain);
      expect(info()).toEqual([uses + "1 session"]);
      expect(requests()).toHaveLength(1);
      expect(stderr).not.toHaveBeenCalled();
      stderr.mockRestore();
    });

    it("retains the independent failure and the same summary if diagnostics also fail", async () => {
      install(() => "broken", { api_revision: 77 }, true);
      const plain = await run({ verbose: false, fix: false }, true);
      expect(plain).toContain("4/5 checks passed");
      expect(plain).toContain("1 failed");
      expect(await run({ verbose: true, fix: true }, true)).toBe(plain);
      expect(info()).toEqual([unavailable]);
      expect(requests()).toHaveLength(1);
      expect(output()).toContain("Exit code 2: issues were found.");
      expect(output()).not.toContain("auto-fixable");
    });
  });

  it("says the Rex CLI is not found when it is absent", async () => {
    await handleDoctorCommand(context());
    expect(output()).toContain("Checking Rex...");
    expect(output()).toContain("Rex CLI not found (searched PATH, /Applications/Rex Beta.app); not applicable");
    await handleDoctorCommand(context({ verbose: true }));
    expect(exec.mock.calls.some(([, args]) => args.includes("server.diagnostics"))).toBe(false);
    expect(output()).not.toContain("Rex server diagnostics");
  });

  it("reports version, api revision, server, app clients with their state and this shell's backend", async () => {
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    exec.mockImplementation(rexAnswers(true));
    await handleDoctorCommand(context());
    expect(output()).toContain(`Rex CLI found at ${REX}`);
    expect(output()).toContain("rex 0.0.1793131181-gdd9a20 (api: revision 7 (supports 0 to 7))");
    expect(output()).toContain("Rex server reachable at unix://");
    expect(output()).toContain("app client client:a (Studio) connected");
    expect(output()).toContain("app client client:b lost");
    expect(output()).toContain("this shell launches in ghostty (placement outside)");
    expect(output()).toMatch(/checks passed/);
    const rexCalls = exec.mock.calls.filter((c) => c[0] === REX).map((c) => c[1] as string[]);
    expect(rexCalls.every((args) => args.includes("--autostart=false"))).toBe(true);
  });

  it("escapes control characters in the rex version lines and the app client fields (Strix CWE-150)", async () => {
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    const answers = rexAnswers(true);
    exec.mockImplementation((binary: string, args: string[]) => {
      if (binary === REX && args.includes("version")) return "rex 1\u001b]52;c;aGk=\u0007\napi: revision 7\u001b[2K\n";
      if (binary === REX && args.includes("client.list")) return JSON.stringify({ clients: [{ client_id: "client:a", connected_at: "2026-10-29T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Stu\u001b[2Kdio" } }] });
      return answers(binary, args);
    });
    await handleDoctorCommand(context());
    expect(output()).not.toContain("\u001b");
    expect(output()).toContain("rex 1\\u001b]52;c;aGk=\\u0007 (api: revision 7\\u001b[2K)");
    expect(output()).toContain("app client client:a (Stu\\u001b[2Kdio) connected");
  });

  // UX-L3 (#731): the report goes to stdout so `summon doctor > report.txt` and `| pbcopy` capture it;
  // the exit code still carries the result.
  it("writes the whole report, Rex section and exit-2 line included, on stdout and nothing on stderr", async () => {
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    exec.mockImplementation(rexAnswers(false));
    vi.stubEnv("TERM_PROGRAM", "rex");
    const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
    const stderrWrite = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await expect(handleDoctorCommand(context({ verbose: true }))).rejects.toThrow("exit:2");
      const stdout = output();
      expect(stdout).toContain("Checking Ghostty configuration...");
      expect(stdout).toContain("Checking Rex...");
      expect(stdout).toContain("FAIL  Rex server not reachable");
      expect(stdout).not.toContain("Rex server diagnostics");
      expect(exec.mock.calls.some(([, args]) => args.includes("server.diagnostics"))).toBe(false);
      expect(stdout).toContain("Summon version:");
      expect(stdout).toContain("Exit code 2: issues were found.");
      expect(stderr).not.toHaveBeenCalled();
      expect(stderrWrite).not.toHaveBeenCalled();
    } finally {
      stderr.mockRestore();
      stderrWrite.mockRestore();
    }
  });

  it("an unreachable server is informational under Ghostty and a failure when Rex is this shell's backend", async () => {
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    exec.mockImplementation(rexAnswers(false));
    await handleDoctorCommand(context());
    expect(output()).toContain("INFO  Rex server not reachable");
    await handleDoctorCommand(context({ verbose: true }));
    expect(exec.mock.calls.some(([, args]) => args.includes("server.diagnostics"))).toBe(false);
    expect(output()).not.toContain("Rex server diagnostics");

    reportSpy.mockClear();
    vi.stubEnv("TERM_PROGRAM", "rex");
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain("FAIL  Rex server not reachable");
    expect(output()).toContain("this shell launches in rex (placement inside-rex");
  });

  it("reads the config once, so an unknown key is warned about once (Rex checks and command checks share it)", async () => {
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    exec.mockImplementation(rexAnswers(true));
    writeFileSync(join(home, ".config/summon/config"), "editor=nvim\nmaximize=true\nbogus=1\n");
    resetConfigCache();
    const warns = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      await handleDoctorCommand(context());
      expect(warns.mock.calls.flat().filter((line) => String(line).includes("unknown config key: bogus"))).toHaveLength(1);
    } finally {
      warns.mockRestore();
    }
    expect(output()).toContain("Rex ignores these Ghostty settings from your config: maximize");
    expect(output()).toContain("Checking configured commands");
  });

  it("UX-H1: names once the Ghostty-only settings in config that Rex ignores silently, and only when some are set", async () => {
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    exec.mockImplementation(rexAnswers(true));
    writeFileSync(join(home, ".config/summon/config"), "editor=nvim\nmaximize=true\nfloat=false\nfont-size=14\nnew-window=true\n");
    resetConfigCache();
    await handleDoctorCommand(context());
    const lines = output().split("\n").filter((line: string) => line.includes("Rex ignores"));
    expect(lines).toEqual(["  INFO  Rex ignores these Ghostty settings from your config: maximize, font-size, new-window"]);

    reportSpy.mockClear();
    writeFileSync(join(home, ".config/summon/config"), "editor=nvim\nfloat=false\n");
    resetConfigCache();
    await handleDoctorCommand(context());
    expect(output()).not.toContain("Rex ignores");

    // Without Rex there is nothing to say.
    reportSpy.mockClear();
    mockDiscoverRex.mockReturnValue({ path: null, searched: ["PATH"] });
    writeFileSync(join(home, ".config/summon/config"), "editor=nvim\nmaximize=true\n");
    resetConfigCache();
    await handleDoctorCommand(context());
    expect(output()).not.toContain("Rex ignores");
  });

  it("marks the Ghostty checks not applicable, uncounted, when Ghostty is absent and Rex is present", async () => {
    GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, join(home, "missing.app"));
    mockDiscoverRex.mockReturnValue({ path: REX, searched: ["PATH"] });
    exec.mockImplementation(rexAnswers(true));
    try {
      await handleDoctorCommand(context());
    } finally {
      GHOSTTY_PATHS.splice(0, GHOSTTY_PATHS.length, app);
    }
    expect(output()).toContain("not applicable (Rex detected, Ghostty not installed)");
    expect(output()).not.toContain("Ghostty.app not found");
    expect(output()).not.toContain("Accessibility permission");
    expect(output()).toMatch(/\d+\/\d+ checks passed\./);
  });
});
describe("doctor configured commands", () => {
  it("accepts an executable absolute path for editor without calling which (T1.9)", async () => {
    const editor = join(home, "bin/hx");
    mkdirSync(join(home, "bin"), { recursive: true });
    writeFileSync(editor, "#!/bin/sh\n");
    chmodSync(editor, 0o755);
    writeFileSync(join(home, ".config/summon/config"), `editor=${editor}\n`);
    resetConfigCache();

    await handleDoctorCommand(context());

    expect(output()).toContain(`editor command "${editor}" found at ${editor}`);
    expect(exec).not.toHaveBeenCalledWith("/usr/bin/which", [editor], expect.anything());
  });
});

describe("doctor lock files (BE-L2, QA-L1)", () => {
  const summonDir = () => join(home, ".config/summon");
  const DEAD = 424242;
  function lock(path: string, entries: Array<{ name: string; ageMs?: number }>): string {
    mkdirSync(path, { recursive: true });
    for (const { name, ageMs = 0 } of entries) {
      writeFileSync(join(path, name), "");
      const seconds = (Date.now() - ageMs) / 1000;
      utimesSync(join(path, name), seconds, seconds);
    }
    return path;
  }
  const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
  beforeEach(() => {
    const kill = process.kill.bind(process);
    vi.spyOn(process, "kill").mockImplementation(((pid: number, signal?: string | number) => {
      if (pid === DEAD) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      return kill(pid, signal);
    }) as typeof process.kill);
  });

  it("reports a lock directory it cannot list and still inspects the other directory", async () => {
    const statusDir = join(summonDir(), "status");
    mkdirSync(summonDir(), { recursive: true });
    writeFileSync(statusDir, "not a directory");
    const dead = lock(join(summonDir(), "config.lock"), [{ name: `${DEAD}-${uuid}.owner` }]);
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain(`Could not check port conflicts: ${statusDir} is not a directory, so Summon has no place for its status records.`);
    expect(output()).toContain("checks passed");
    expect(output()).toContain(`Could not inspect lock directory ${statusDir}`);
    expect(output()).toContain(`Stale lock ${dead}`);
    expect(output()).not.toContain("No stale lock files");
  });

  it("O2: names the fix a launch prints for a lock it cannot read, and only a permissions fix for a directory it cannot list", async () => {
    const statusDir = join(summonDir(), "status");
    const unreadable = join(statusDir, "p.launch.lock");
    mkdirSync(statusDir, { recursive: true });
    mkdirSync(unreadable, { mode: 0o000 });
    try {
      await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
      expect(output()).toContain(`Could not inspect lock ${unreadable}`);
      expect(output()).toContain("    Fix its permissions or remove it, then retry.");
      chmodSync(unreadable, 0o700);
      chmodSync(statusDir, 0o000);
      reportSpy.mockClear();
      await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
      expect(output()).toContain(`Could not inspect lock directory ${statusDir}`);
      // A config or status directory holds every record: never advise removing it.
      expect(output()).toContain("    Fix its permissions, then retry.");
      expect(output()).not.toContain("remove it");
    } finally {
      chmodSync(statusDir, 0o700);
      chmodSync(unreadable, 0o700);
    }
  });

  it("names a file in the place of a lock, which blocks every write that needs it", async () => {
    mkdirSync(summonDir(), { recursive: true });
    writeFileSync(join(summonDir(), "config.lock"), "");
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain(`${join(summonDir(), "config.lock")} is not a directory, so it cannot serve as a lock.`);
    reportSpy.mockClear();
    unlinkSync(join(summonDir(), "config.lock"));
    writeFileSync(join(summonDir(), "starship.lock"), ""); // no lock of Summon's
    await handleDoctorCommand(context()).catch(() => {});
    expect(output()).toContain("No stale lock files");
    reportSpy.mockClear();
    writeFileSync(join(summonDir(), "config.lock"), "");
    await handleDoctorCommand(context()).catch(() => {});
    expect(output()).not.toContain("No stale lock files");
  });

  it("--fix reports a stale lock it could not remove instead of claiming it removed it", async () => {
    const dead = lock(join(summonDir(), "config.lock"), [{ name: `${DEAD}-${uuid}.owner` }]);
    rmdirFault.path = dead;
    rmdirFault.code = "ENOTEMPTY";
    try {
      await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow("exit:2");
    } finally {
      rmdirFault.path = "";
    }
    expect(output()).toContain(`Could not remove stale lock ${dead} (owner process ${DEAD} is gone)`);
    expect(output()).not.toContain("Removed stale lock");
  });

  it("passes when no lock is stale, and a live owner's lock is not a finding", async () => {
    lock(join(summonDir(), "trust.json.lock"), [{ name: `${process.pid}-${uuid}.owner` }]);
    await handleDoctorCommand(context({ fix: true }));
    expect(output()).toContain("No stale lock files");
    expect(output()).not.toContain("trust.json.lock");
    expect(existsSync(join(summonDir(), "trust.json.lock"))).toBe(true);
  });

  it("the lock of the Ghostty launch script has the shared bound, not that of a Rex launch", async () => {
    const hung = lock(join(summonDir(), "status/.ghostty.launch.lock"), [{ name: `${process.pid}-${uuid}.owner`, ageMs: 90_000 }]);
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain(`Stale lock ${hung} (owner token is 90 s old)`);
  });

  it("BE-L1: a live Rex launch lock older than STALE_LOCK_MS is not a finding; one past its own bound is", async () => {
    const slow = lock(join(summonDir(), "status/p.launch.lock"), [{ name: `${process.pid}-${uuid}.owner`, ageMs: 90_000 }]);
    await handleDoctorCommand(context());
    expect(output()).toContain("No stale lock files");
    expect(output()).not.toContain("p.launch.lock");
    await expect(handleDoctorCommand(context({ fix: true }))).resolves.toBeUndefined();
    expect(existsSync(slow)).toBe(true);
    rmSync(slow, { recursive: true });
    const hung = lock(join(summonDir(), "status/q.launch.lock"), [{ name: `${process.pid}-${uuid}.owner`, ageMs: 400_000 }]);
    reportSpy.mockClear();
    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    expect(output()).toContain(`Stale lock ${hung} (owner token is 400 s old)`);
    rmSync(hung, { recursive: true });
  });

  it("reports stale and unrecognized locks without changing them, and --fix removes only the stale ones", async () => {
    const dead = lock(join(summonDir(), "config.lock"), [{ name: `${DEAD}-${uuid}.owner` }]);
    const expired = lock(join(summonDir(), "status/p.json.lock"), [{ name: `${process.pid}-${uuid}.owner`, ageMs: 65_000 }]);
    const released = lock(join(summonDir(), "status/q.json.lock"), []);
    const unknown = lock(join(summonDir(), "projects.lock"), [{ name: "junk\u001b[31m" }]);
    const live = lock(join(summonDir(), "trust.json.lock"), [{ name: `${process.pid}-${uuid}.owner` }]);

    await expect(handleDoctorCommand(context())).rejects.toThrow("exit:2");
    const report = output();
    expect(report).toContain(`Stale lock ${dead} (owner process ${DEAD} is gone)`);
    expect(report).toContain(`Stale lock ${expired} (owner token is 65 s old)`);
    expect(report).toContain(`Stale lock ${released} (interrupted release)`);
    expect(report).toContain(`Unrecognized lock ${unknown} (junk\\u001b[31m)`);
    expect(report).not.toContain("\u001b[31m");
    expect(report).toContain("(3 auto-fixable with --fix)");
    for (const path of [dead, expired, released, unknown, live]) expect(existsSync(path)).toBe(true);

    reportSpy.mockClear();
    await expect(handleDoctorCommand(context({ fix: true }))).rejects.toThrow("exit:2");
    expect(output()).toContain(`Removed stale lock ${dead}`);
    expect(output()).toContain(`Removed stale lock ${expired}`);
    expect(output()).toContain(`Removed stale lock ${released}`);
    for (const path of [dead, expired, released]) expect(existsSync(path)).toBe(false);
    expect(readdirSync(unknown)).toEqual(["junk\u001b[31m"]);
    expect(existsSync(live)).toBe(true);

    rmSync(unknown, { recursive: true });
    reportSpy.mockClear();
    await handleDoctorCommand(context());
    expect(output()).toContain("No stale lock files");
  });
});

describe("doctor live ports (plan 2026-11-19-rex-live-ports)", () => {
  const report = (fields: Partial<import("../ports.js").PortsReport>): import("../ports.js").PortsReport => ({
    assignments: [], conflicts: new Map(), projectCount: 0, live: [], held: [], notes: [], liveWorkspaces: 0, readWorkspaces: 0, ...fields,
  });
  const live = (port: number) => ({ port, address: "127.0.0.1", project: "api", pane: "server", recorded: true, process: "node", pid: 7, state: "active" as const, ephemeral: false });

  it("fails once per held conflict, naming the holder and the claimant", async () => {
    const { livePortsCheck } = await import("./doctor.js");
    const held = [
      { port: 3000, holder: "api", pane: "server", process: "node", claimants: [{ project: "web", source: "package.json" as const }] },
      { port: 4000, holder: "api", pane: "worker", process: null, claimants: [{ project: "jobs", source: "config" as const }] },
    ];
    expect(livePortsCheck(report({ live: [live(3000), live(4000)], held, liveWorkspaces: 1, readWorkspaces: 1 }))).toEqual({
      counted: true,
      issues: 2,
      lines: [
        { level: "FAIL", text: "Port 3000 is held by api/server (node); web (package.json) claims it" },
        { level: "FAIL", text: "Port 4000 is held by api/worker; jobs (config) claims it" },
      ],
    });
  });

  it("never passes a held comparison with missing static claims", async () => {
    const { livePortsCheck } = await import("./doctor.js");
    const partial = report({
      live: [live(4545)], liveWorkspaces: 1, readWorkspaces: 1,
      claimNotes: [{ project: "web", source: "directory", reason: "unavailable" }],
    });
    const result = livePortsCheck(partial);
    expect(result.counted).toBe(false);
    expect(result.lines[0]?.level).toBe("INFO");
    partial.held = [{ port: 4545, holder: "api", pane: "server", process: "node", claimants: [{ project: "other", source: "package.json" }] }];
    expect(livePortsCheck(partial)).toMatchObject({ counted: true, issues: 1 });
  });

  it("passes with the count of live ports read when nothing is held", async () => {
    const { livePortsCheck } = await import("./doctor.js");
    expect(livePortsCheck(report({ live: [live(3000)], liveWorkspaces: 2, readWorkspaces: 2 }))).toEqual({
      counted: true, issues: 0, lines: [{ level: "PASS", text: "No running workspace holds a port another project claims (1 live port read)" }],
    });
  });

  it("reports an incomplete read as INFO, and with nothing read the check is not counted", async () => {
    const { livePortsCheck } = await import("./doctor.js");
    const partial = livePortsCheck(report({ live: [live(3000), live(3001)], notes: [{ project: "web", status: "unavailable", reason: "timed out" }], liveWorkspaces: 2, readWorkspaces: 1 }));
    expect(partial).toEqual({ counted: false, issues: 0, lines: [
      { level: "INFO", text: "Held port check incomplete (2 live ports read)" },
      { level: "INFO", text: "live ports incomplete for web (timed out)" },
    ] });
    const unknown = livePortsCheck(report({ notes: [{ project: "lost", status: "unavailable", reason: "server did not answer" }] }));
    expect(unknown).toEqual({ counted: false, issues: 0, lines: [{ level: "INFO", text: "live ports incomplete for lost (server did not answer)" }] });
    const none = livePortsCheck(report({ notes: [{ project: "web", status: "unsupported", reason: "this Rex server has no live ports (needs API 16 or later)" }], liveWorkspaces: 1, readWorkspaces: 0 }));
    expect(none).toEqual({ counted: false, issues: 0, lines: [{ level: "INFO", text: "this Rex server has no live ports (needs API 16 or later)" }] });
  });

  it("with no running Rex workspace says so and counts nothing", async () => {
    const { livePortsCheck } = await import("./doctor.js");
    expect(livePortsCheck(report({}))).toEqual({ counted: false, issues: 0, lines: [{ level: "INFO", text: "No running Rex workspace; live ports not checked" }] });
  });

  it("a held conflict is one failed check and one issue in the summary; none held is one more passed check", async () => {
    const summary = (): string => String(output()).split("\n").find((line: string) => /checks passed/.test(line)) ?? "";
    const counts = (line: string) => line.match(/(\d+)\/(\d+) checks passed/)!.slice(1).map(Number);
    await handleDoctorCommand(context());
    const [basePassed, baseTotal] = counts(summary());
    reportSpy.mockClear();
    try {
      const claimNotes = [{ project: "web", source: "directory" as const, reason: "missing" }];
      portsReport.value = report({ live: [live(3000)], liveWorkspaces: 1, readWorkspaces: 1, claimNotes });
      await handleDoctorCommand(context());
      expect(output()).toContain("web: directory claims skipped");
      expect(output()).toContain("Held port check incomplete");
      expect(counts(summary())).toEqual([basePassed! - 1, baseTotal! - 1]);
      reportSpy.mockClear();
      portsReport.value = report({ live: [live(3000)], liveWorkspaces: 1, readWorkspaces: 1 });
      await handleDoctorCommand(context()).catch(() => {});
      expect(output()).toContain("No running workspace holds a port another project claims (1 live port read)");
      expect(counts(summary())).toEqual([basePassed! + 1, baseTotal! + 1]);
      reportSpy.mockClear();
      portsReport.value = report({ live: [live(3000)], held: [{ port: 3000, holder: "api", pane: "server", process: "node", claimants: [{ project: "web", source: "package.json" }] }], liveWorkspaces: 1, readWorkspaces: 1 });
      await handleDoctorCommand(context()).catch(() => {});
      expect(output()).toContain("Port 3000 is held by api/server (node); web (package.json) claims it");
      expect(output()).toMatch(/FAIL\S*\s+Port 3000 is held by/);
      expect(counts(summary())).toEqual([basePassed, baseTotal! + 1]);
      expect(summary()).toContain(`${baseTotal! + 1 - basePassed!} failed`);
    } finally {
      portsReport.value = null;
    }
  });

  it("names a project whose .summon is refused and still checks the others (WB I7)", async () => {
    const refused = join(home, "proj-refused");
    mkdirSync(join(refused, ".summon"), { recursive: true });
    writeFileSync(join(home, ".config/summon/projects"), `proj-refused=${refused}\n`);
    resetConfigCache();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await handleDoctorCommand(context());
    const notes = stderr.mock.calls.map((call) => String(call[0])).filter((text) => text.startsWith("summon: note:"));
    expect(notes).toEqual(["summon: note: proj-refused: .summon not read (not a regular file); its port claims are skipped\n"]);
    expect(output()).toContain("Port claim check incomplete");
    expect(output()).not.toContain("No port conflicts");
  });

  // Charter finding locks-reads F1 (v2.3.7): the port check and the verbose count each read the trust database, and
  // each read printed its warning.
  it("prints the trust warning once when the trust database cannot be read, and counts no trusted project", async () => {
    const project = join(home, "proj-trust");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, ".summon"), "editor=vim\n");
    writeFileSync(join(home, ".config/summon/projects"), `proj-trust=${project}\n`);
    writeFileSync(join(home, ".config/summon/trust.json"), "not-valid-json{{{");
    resetConfigCache();
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    await handleDoctorCommand(context({ verbose: true }));
    const warnings = stderr.mock.calls.map((call) => String(call[0])).filter((text) => text.includes("trust database"));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`could not read trust database at ${join(home, ".config/summon/trust.json")}`);
    expect(output()).toContain("Trusted projects: 0 projects");
    expect(output()).toContain(".summon claims skipped for proj-trust");
    expect(output()).not.toContain("trust database unavailable");
  });

  it("the doctor run prints the live-ports section after the port conflicts and keeps the check count", async () => {
    await handleDoctorCommand(context());
    const text = output();
    expect(text).toContain("Checking live ports...");
    expect(text.indexOf("Checking live ports...")).toBeGreaterThan(text.indexOf("Checking port conflicts..."));
    expect(text).toContain("  INFO  No running Rex workspace; live ports not checked");
  });
});
