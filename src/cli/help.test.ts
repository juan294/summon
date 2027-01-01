import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../config.js", () => ({
  VALID_KEYS: [
    "editor",
    "sidebar",
    "panes",
    "editor-size",
    "shell",
    "layout",
    "auto-resize",
    "starship-preset",
    "new-window",
    "fullscreen",
    "maximize",
    "float",
    "font-size",
    "on-start",
    "on-stop",
  ],
}));

vi.mock("../setup-gallery.js", () => ({
  LAYOUT_INFO: {
    minimal: { desc: "Single editor + sidebar", diagram: "" },
    pair: { desc: "Two editors + sidebar + shell", diagram: "" },
    full: { desc: "Three editors + sidebar + shell", diagram: "" },
    cli: { desc: "Single editor + sidebar + shell", diagram: "" },
    btop: { desc: "Editor + system monitor + sidebar + shell", diagram: "" },
  },
}));

Object.defineProperty(globalThis, "__VERSION__", {
  value: "1.3.0",
  configurable: true,
});

const { showHelp, hasSubcommandHelp, showSubcommandHelp } = await import("./help.js");

beforeEach(() => {
  vi.clearAllMocks();
});

// --- PE-P1: help module exports ---

describe("help module exports", () => {
  it("showHelp logs help text to stdout", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await showHelp();

    const output = logSpy.mock.calls.map(c => c[0]).join("\n");
    expect(output).toContain("Usage:");
    expect(output).toContain("Options:");
    logSpy.mockRestore();
  });

  it("hasSubcommandHelp returns true for known subcommands", () => {
    expect(hasSubcommandHelp("add")).toBe(true);
    expect(hasSubcommandHelp("status")).toBe(true);
    expect(hasSubcommandHelp("trust")).toBe(true);
  });

  it("hasSubcommandHelp returns false for unknown subcommands", () => {
    expect(hasSubcommandHelp("unknown-cmd-xyz")).toBe(false);
    expect(hasSubcommandHelp("")).toBe(false);
  });

  it("showSubcommandHelp logs help text for known subcommand", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    showSubcommandHelp("add");

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Usage: summon add"));
    logSpy.mockRestore();
  });

  // FE-M3: `eval (... | psub)` hands eval a temp file path; fish must source the script from stdin.
  it("completions help gives working setup lines for every shell", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    showSubcommandHelp("completions");

    const text = String(logSpy.mock.calls[0]?.[0]);
    logSpy.mockRestore();
    expect(text).toContain('zsh:   eval "$(summon completions zsh)"');
    expect(text).toContain('bash:  eval "$(summon completions bash)"');
    expect(text).toContain("fish:  summon completions fish | source");
    expect(text).not.toContain("psub");
  });

  it("list help and the command overview document --json", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    showSubcommandHelp("list");
    const text = String(logSpy.mock.calls[0]?.[0]);
    await showHelp();
    const overview = logSpy.mock.calls.slice(1).flat().join("\n");
    logSpy.mockRestore();
    expect(text).toContain("Usage: summon list [--json]");
    expect(text).toContain('Print one JSON array of {"name", "directory"} objects, in registry order');
    expect(overview).toMatch(/summon list\S*\s+List all registered projects \(--json\)/);
  });

  it("ports help names --json and the live ports Rex adds (plan 2026-11-19-rex-live-ports)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    showSubcommandHelp("ports");
    const text = String(logSpy.mock.calls[0]?.[0]);
    await showHelp();
    const overview = logSpy.mock.calls.slice(1).flat().join("\n");
    logSpy.mockRestore();
    expect(text).toContain("Usage: summon ports [--json]");
    expect(text).toContain("Under Rex, the ports that running workspaces listen on are read live");
    expect(text).toContain("49152");
    expect(text).toContain("--json");
    expect(overview).toMatch(/summon ports\S*\s+Show port assignments and detect conflicts \(--json\)/);
  });

  it("keybindings help and the overview document the rex form", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    showSubcommandHelp("keybindings");
    const text = String(logSpy.mock.calls[0]?.[0]);
    await showHelp();
    const overview = logSpy.mock.calls.slice(1).flat().join("\n");
    logSpy.mockRestore();
    expect(text).toContain("summon keybindings rex");
    expect(text).toContain('require("summon-workspace")');
    expect(text).toContain("rex config reload");
    expect(overview).toMatch(/summon keybindings rex\S*\s+Print the Rex palette action that opens a workspace/);
  });

  it("showSubcommandHelp does not throw for unknown subcommand (graceful no-op)", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(() => showSubcommandHelp("not-a-real-subcommand")).not.toThrow();
    logSpy.mockRestore();
  });

  it("showHelp output contains version number", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await showHelp();

    const output = logSpy.mock.calls.map(c => c[0]).join("\n");
    expect(output).toContain("1.3.0");
    logSpy.mockRestore();
  });
});

// --- PE-P1: --version fast path (integration via index.test.ts covers the actual fast path) ---
// Unit-level: help.ts contains no version logic; these tests verify the help module is self-contained.

describe("help module is a leaf (no circular dependency)", () => {
  it("can be imported without importing parse.ts", async () => {
    // If help.ts accidentally re-imports parse.ts this would cause a cycle.
    // The fact that it loads here is sufficient — if there were a circular dep,
    // Vitest would throw or the mock chain would break.
    expect(typeof showHelp).toBe("function");
    expect(typeof hasSubcommandHelp).toBe("function");
    expect(typeof showSubcommandHelp).toBe("function");
  });
});

// UX-L2 (#730): help accuracy and layout.
describe("help accuracy and alignment (UX-L2 #730)", () => {
  // eslint-disable-next-line no-control-regex
  const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

  async function overview(): Promise<string> {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await showHelp();
    const text = plain(logSpy.mock.calls.map((c) => String(c[0])).join("\n"));
    logSpy.mockRestore();
    return text;
  }

  function subcommand(name: string): string {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    showSubcommandHelp(name);
    const text = String(logSpy.mock.calls[0]?.[0]);
    logSpy.mockRestore();
    return text;
  }

  /** The lines of a block that starts at `heading` and ends at the next blank line. */
  function block(text: string, heading: string): string[] {
    const lines = text.split("\n");
    const start = lines.findIndex((line) => line.startsWith(heading));
    expect(start, heading).toBeGreaterThanOrEqual(0);
    const end = lines.findIndex((line, i) => i > start && line.trim() === "");
    return lines.slice(start + 1, end === -1 ? undefined : end);
  }

  it("starts every command description in the overview at one column", async () => {
    const text = await overview();
    const commandSection = text.slice(text.indexOf("LAUNCH"), text.indexOf("Options:"));
    const rows = commandSection.split("\n").filter((line) => line.startsWith("  summon "));
    expect(rows.length).toBeGreaterThan(20);
    const columns = new Set(rows.map((line) => /^ {2}\S.*?\S {2,}(?=\S)/.exec(line)?.[0].length));
    expect([...columns]).toHaveLength(1);
    // wrapHelpLine finds the description by the first run of 2+ spaces, so a name has single spaces only.
    for (const row of rows) expect(row, row).toMatch(/^ {2}summon(?: \S+)*? {2,}\S/);
  });

  it("describes summon doctor as a check, not a fix", async () => {
    const text = await overview();
    expect(text).not.toContain("Check config and fix issues");
    expect(text).toMatch(/summon doctor {2,}Check terminal setup/);
  });

  it("places Rex server diagnostics under the existing verbose doctor flag", () => {
    const text = subcommand("doctor");
    expect(text).toContain("Usage: summon doctor [--fix] [--verbose]");
    expect(text.replace(/\s+/g, " ")).toMatch(/--verbose .*Rex server diagnostics/);
    expect(text).not.toContain("--diagnostics");
  });

  it("lists every settable config key in the overview", async () => {
    const { VALID_KEYS } = await vi.importActual<typeof import("../config.js")>("../config.js");
    const text = await overview();
    const keys = [...block(text, "Config keys:"), ...block(text, "Config-only keys")].map((line) => line.trim().split(/\s+/)[0]);
    for (const key of VALID_KEYS) expect(keys, key).toContain(key);
    expect(keys).toContain("new-tab");
    expect(keys).toContain("env.<KEY>");
  });

  it("set help lists env.<KEY> with the valid keys", () => {
    expect(subcommand("set")).toMatch(/Valid keys: .*, env\.<KEY>$/m);
  });

  it("keybindings help lists --detach-tab under Options", () => {
    const options = block(subcommand("keybindings"), "Options:");
    expect(options.some((line) => line.startsWith("  --vim "))).toBe(true);
    expect(options.some((line) => line.startsWith("  --detach-tab "))).toBe(true);
  });

  it("says --dry-run previews launches only", async () => {
    const text = await overview();
    const dryRun = text.slice(text.indexOf("-n, --dry-run"));
    expect(dryRun.slice(0, 200)).toMatch(/launch.*other commands refuse it/s);
  });

  it("says a --dry-run of a running workspace previews the real run's switch or refusal (R2-S2)", async () => {
    const text = await overview();
    const dryRun = text.slice(text.indexOf("-n, --dry-run"), text.indexOf("Config keys:"));
    expect(dryRun).toContain("A running Rex workspace: previews the real run's switch, or its refusal (exit 2)");
  });
});

// UX-L1 (#729): exitWithUsageHint turns "Usage: summon <command>" into "Run 'summon <command> --help'",
// so every such command must have its own help text.
describe("usage hints point to existing help (UX-L1 #729)", () => {
  it("every Usage: summon <command> passed to exitWithUsageHint has subcommand help", async () => {
    const { readdirSync, readFileSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
    const { join } = await import("node:path");
    const root = join(import.meta.dirname, "..");
    const files = (readdirSync(root, { recursive: true }) as string[])
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"));
    const commands = new Set<string>();
    for (const file of files) {
      const source = readFileSync(join(root, file), "utf8");
      for (const match of source.matchAll(/exitWithUsageHint\(\s*["`]Usage: summon ([a-z][a-z-]*)/g)) commands.add(match[1]!);
    }
    expect(commands.size).toBeGreaterThan(5);
    for (const command of commands) expect(hasSubcommandHelp(command), command).toBe(true);
  });
});
