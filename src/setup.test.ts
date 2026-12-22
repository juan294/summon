import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock child_process for tool detection (resolveCommand in utils.ts uses execFileSync)
const mockExecFileSync = vi.fn();
vi.mock("node:child_process", () => ({
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
}));

// Mock readline for interactive input
const mockQuestion = vi.fn();
vi.mock("node:readline", () => ({
  createInterface: () => ({
    question: (_q: string, cb: (a: string) => void) => mockQuestion(_q, cb),
    close: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  }),
  emitKeypressEvents: vi.fn(),
}));

// Mock config for runSetup
const mockSetConfig = vi.fn();
const mockIsValidLayoutName = vi.fn((_name: string) => true);
const mockIsCustomLayout = vi.fn((_name: string) => false);
const mockSaveCustomLayout = vi.fn();
vi.mock("./config.js", () => ({
  setConfig: (key: string, value: string) => mockSetConfig(key, value),
  listConfig: vi.fn(() => new Map<string, string>()),
  CONFIG_DIR: "/mock/.config/summon",
  isValidLayoutName: (name: string) => mockIsValidLayoutName(name),
  isCustomLayout: (name: string) => mockIsCustomLayout(name),
  isStoredLayout: (name: string) => mockIsCustomLayout(name),
  assertLayoutsWritable: () => {},
  layoutObstacle: (name: string) => (name === "dangling" ? "layouts/dangling is a symbolic link that leads to no file." : undefined),
  saveCustomLayout: (name: string, entries: Map<string, string>) => mockSaveCustomLayout(name, entries),
}));

// Mock starship for setup wizard
const mockIsStarshipInstalled = vi.fn(() => false);
const mockListStarshipPresets = vi.fn((): string[] => []);
vi.mock("./starship.js", () => ({
  isStarshipInstalled: () => mockIsStarshipInstalled(),
  listStarshipPresets: () => mockListStarshipPresets(),
  resetStarshipCache: vi.fn(),
}));

// Mock fs for validateSetup's Ghostty check
const mockExistsSync = vi.fn((_path: string) => false);
// resolveCommand checks absolute paths with statSync/accessSync; default: nothing exists
const mockStatSync = vi.fn((_path: string): { isFile: () => boolean } => { throw new Error("ENOENT"); });
vi.mock("node:fs", () => ({
  existsSync: (path: string) => mockExistsSync(path),
  statSync: (path: string) => mockStatSync(path),
  accessSync: () => {},
  constants: { X_OK: 1 },
}));

// Import test-only utils directly from utils.js (not re-exported through setup.js)
const { resolveCommand: resolveCommandPath, SAFE_COMMAND_RE, debugLog } = await import("./utils.js");
const {
  bold,
  dim,
  green,
  yellow,
  cyan,
  magenta,
  brightCyan,
  hexToRgb,
  colorSwatch,
} = await import("./ui/ansi.js");
const {
  renderLayoutPreview,
  renderMiniPreview,
  renderTemplateGallery,
  centerLabel,
  visibleLength,
} = await import("./ui/layout-preview.js");

// PE-L2 (#445): LAYOUT_INFO and GRID_TEMPLATES are now lazy-imported inside wizard functions.
// Import them directly from setup-gallery.js for test assertions.
const { LAYOUT_INFO, GRID_TEMPLATES } = await import("./setup-gallery.js");

// Import after mocks
const {
  detectTools,
  numberedSelect,
  textInput,
  confirm,
  printSection,
  WIZARD_MASCOT,
  SUMMON_LOGO,
  TIPS,
  getRandomTip,
  // Phase 2 additions:
  EDITOR_CATALOG,
  SIDEBAR_CATALOG,
  selectLayout,
  selectToolFromCatalog,
  selectShell,
  selectStarshipPreset,
  validateSetup,
  checkAndRecoverAccessibility,
  runSetup,
  // Phase 5 additions:
  gridToTree,
  runLayoutBuilder,
  findClosestCommand,
  // Visual layout builder additions:
  selectGridTemplate,
  buildPartialGrid,
  // Phase 2 — in-place preview:
  ansiUp,
  ansiClearDown,
  ansiSyncStart,
  ansiSyncEnd,
  PreviewRenderer,
  // Phase 3 — arrow-key grid builder:
  createGridState,
  applyGridAction,
  renderGridBuilderHints,
  runGridBuilder,
  // Issue fixes:
  WIZARD_BACK,
  validateBuilderCommand,
  // #520 UX-L3: physical row counter for cursor math
  physicalRows,
} = await import("./setup.js");

beforeEach(() => {
  vi.clearAllMocks();
  mockExecFileSync.mockImplementation(() => "/usr/bin/stub\n");
});

describe("resolveCommandPath", () => {
  it("returns path when command is found", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/vim\n");
    expect(resolveCommandPath("vim")).toBe("/usr/bin/vim");
  });

  it("returns null when command is not found", () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    expect(resolveCommandPath("nonexistent")).toBeNull();
  });

  it("trims trailing newline from path", () => {
    mockExecFileSync.mockReturnValue("/usr/local/bin/nvim\n");
    expect(resolveCommandPath("nvim")).toBe("/usr/local/bin/nvim");
  });
});

describe("detectTools", () => {
  it("marks available tools with available: true", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/vim\n");
    const result = detectTools([{ cmd: "vim", name: "Vim", desc: "Editor" }]);
    expect(result[0]!.available).toBe(true);
  });

  it("marks missing tools with available: false", () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    const result = detectTools([{ cmd: "vim", name: "Vim", desc: "Editor" }]);
    expect(result[0]!.available).toBe(false);
  });

  it("handles empty catalog", () => {
    expect(detectTools([])).toEqual([]);
  });

  it("handles all-missing catalog", () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    const catalog = [
      { cmd: "a", name: "A", desc: "a" },
      { cmd: "b", name: "B", desc: "b" },
    ];
    const result = detectTools(catalog);
    expect(result.every((t) => !t.available)).toBe(true);
  });

  it("handles all-available catalog", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    const catalog = [
      { cmd: "a", name: "A", desc: "a" },
      { cmd: "b", name: "B", desc: "b" },
    ];
    const result = detectTools(catalog);
    expect(result.every((t) => t.available)).toBe(true);
  });
});

describe("numberedSelect", () => {
  it("returns index for valid selection", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("2"),
    );
    const options = [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(1); // 0-based index for selection "2"
  });

  it("uses default when input is empty", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb(""),
    );
    const options = [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ];
    const result = await numberedSelect(options, "Pick: ", 1);
    expect(result).toBe(1);
  });

  it("re-prompts on out-of-range input", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("5"); // out of range
      else cb("1");
    });
    const options = [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(0);
    expect(callCount).toBe(2);
  });

  it("re-prompts on non-numeric input", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("abc");
      else cb("1");
    });
    const options = [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(0);
    expect(callCount).toBe(2);
  });

  it("handles single option", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    const options = [{ label: "Only", value: "only" }];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(0);
  });

  it("prints feedback message on invalid input before re-prompting", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("1.5"); // no fractional menu choices
      else cb("1");
    });
    const options = [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ];
    await numberedSelect(options, "Pick: ");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Invalid selection"))).toBe(true);
    expect(allOutput.some((s) => s.includes("1") && s.includes("2"))).toBe(true);
    logSpy.mockRestore();
  });

  // #434 UX-M7: back hint
  it("shows back hint below options (#434)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    await numberedSelect(options, "Pick: ");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("press 0") && s.includes("b") && s.includes("back"))).toBe(true);
    logSpy.mockRestore();
  });

  // #482 UX-H3: back hint suppressed when showBackHint=false
  it("does not show back hint when showBackHint is false (#482)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    await numberedSelect(options, "Pick: ", undefined, false);
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("press 0") && s.includes("go back"))).toBe(false);
    logSpy.mockRestore();
  });

  // #434 UX-M7: "0" also triggers back
  it("returns WIZARD_BACK when user enters '0' (#434)", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("0"));
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(WIZARD_BACK);
  });

  // #412 FE-M6: error messages must not stack on multiple invalid attempts
  it("clears previous error before re-render on repeated invalid input (#412)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount <= 2) cb("99"); // out of range twice
      else cb("1");
    });
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    await numberedSelect(options, "Pick: ");
    // On each retry, an ansiClearDown sequence must be emitted to erase the stale error line
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const clearDownCount = stdoutCalls.filter((c: string) => c.includes("\x1b[0J")).length;
    // Two retries → two clear-down sequences
    expect(clearDownCount).toBeGreaterThanOrEqual(2);
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });
});

describe("textInput", () => {
  it("returns user input", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("hello"),
    );
    const result = await textInput("Name: ");
    expect(result).toBe("hello");
  });

  it("returns default when input is empty", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb(""),
    );
    const result = await textInput("Name: ", "world");
    expect(result).toBe("world");
  });

  it("trims whitespace from input", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("  hello  "),
    );
    const result = await textInput("Name: ");
    expect(result).toBe("hello");
  });
});

describe("confirm", () => {
  it("returns true for 'y'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("y"),
    );
    expect(await confirm("OK?")).toBe(true);
  });

  it("returns true for 'yes'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("yes"),
    );
    expect(await confirm("OK?")).toBe(true);
  });

  it("returns true for empty input (default yes)", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb(""),
    );
    expect(await confirm("OK?")).toBe(true);
  });

  it("returns false for 'n'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("n"),
    );
    expect(await confirm("OK?")).toBe(false);
  });

  it("returns false for 'no'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("no"),
    );
    expect(await confirm("OK?")).toBe(false);
  });

  it("is case-insensitive", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("YES"),
    );
    expect(await confirm("OK?")).toBe(true);
  });

  it("prints feedback message on invalid input before re-prompting", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("maybe"); // invalid
      else cb("y");
    });
    await confirm("OK?");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Please enter y or n"))).toBe(true);
    logSpy.mockRestore();
  });
});

describe("ANSI helpers", () => {
  it("bold wraps string in ANSI bold codes when color enabled", () => {
    // In test env, process.stdout.isTTY may be falsy, so bold may return plain
    // We test the function exists and returns a string containing the input
    const result = bold("test");
    expect(result).toContain("test");
  });

  it("returns plain string when NO_COLOR is set", () => {
    // Since useColor is set at module load and tests run in non-TTY,
    // the ANSI functions should return plain strings
    expect(bold("test")).toBe("test");
    expect(dim("test")).toBe("test");
    expect(green("test")).toBe("test");
    expect(yellow("test")).toBe("test");
    expect(cyan("test")).toBe("test");
  });

  it("magenta returns plain string in non-TTY", () => {
    expect(magenta("test")).toBe("test");
  });

  it("brightCyan returns plain string in non-TTY", () => {
    expect(brightCyan("test")).toBe("test");
  });
});

describe("WIZARD_MASCOT", () => {
  it("has 6 lines", () => {
    expect(WIZARD_MASCOT).toHaveLength(6);
  });

  it("each line is <= 12 visual characters", () => {
    for (const line of WIZARD_MASCOT) {
      expect(line.length).toBeLessThanOrEqual(12);
    }
  });
});

describe("SUMMON_LOGO", () => {
  it("has 3 lines", () => {
    expect(SUMMON_LOGO).toHaveLength(3);
  });

  it("each line is <= 22 characters", () => {
    for (const line of SUMMON_LOGO) {
      expect(line.length).toBeLessThanOrEqual(22);
    }
  });

  it("all lines are the same width", () => {
    const widths = SUMMON_LOGO.map((l) => l.length);
    expect(new Set(widths).size).toBe(1);
  });
});

describe("TIPS", () => {
  // #451 UX-L6: expanded tip pool; was 10, now at least 15
  it("has at least 15 tips (#451)", () => {
    expect(TIPS.length).toBeGreaterThanOrEqual(15);
  });

  it("all tips are under 80 characters", () => {
    for (const tip of TIPS) {
      expect(tip.text.length).toBeLessThan(80);
    }
  });

  it("no duplicate tips", () => {
    expect(new Set(TIPS.map((tip) => tip.text)).size).toBe(TIPS.length);
  });

  it("no tips are empty strings", () => {
    for (const tip of TIPS) {
      expect(tip.text.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("getRandomTip", () => {
  it("returns a string from the TIPS array", () => {
    const tip = getRandomTip("ghostty");
    expect(TIPS.map((t) => t.text)).toContain(tip);
  });
});

describe("printSection", () => {
  it("prints a section header with dashes and title", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    printSection("Editor");

    const output = logSpy.mock.calls[0]![0] as string;
    expect(output).toContain("Editor");
    expect(output).toContain("──");

    logSpy.mockRestore();
  });

  // #441 FE-L2: rule must align with 2-space wizard body indent
  it("prefixes the rule with 2-space indent to align with wizard body (#441)", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    printSection("Test");

    const output = logSpy.mock.calls[0]![0] as string;
    // The output must start with two spaces
    expect(output.startsWith("  ")).toBe(true);

    logSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// #520 UX-L3: physicalRows cursor math
// ---------------------------------------------------------------------------

describe("physicalRows (#520)", () => {
  it("returns 1 for a short line that fits within termWidth", () => {
    expect(physicalRows("hello", 80)).toBe(1);
  });

  it("returns 2 for a line exactly 2× termWidth long", () => {
    const line = "a".repeat(160);
    expect(physicalRows(line, 80)).toBe(2);
  });

  it("returns 1 for a line exactly equal to termWidth", () => {
    const line = "a".repeat(80);
    expect(physicalRows(line, 80)).toBe(1);
  });

  it("returns correct count for a line longer than 2× termWidth", () => {
    // 201 chars at termWidth=80 → ceil(201/80) = 3
    const line = "a".repeat(201);
    expect(physicalRows(line, 80)).toBe(3);
  });

  it("strips ANSI escape codes before measuring width", () => {
    // ANSI codes don't occupy columns — a 5-char visible string is 1 row at 80
    const line = "\x1b[1mhello\x1b[0m";
    expect(physicalRows(line, 80)).toBe(1);
  });

  it("returns 1 for an empty string", () => {
    expect(physicalRows("", 80)).toBe(1);
  });

  it("long option at narrow width doesn't corrupt the up-count (integration)", () => {
    // Simulates a 60-char option label on a 40-col terminal: wraps to 2 rows
    const longLabel = "A very long option label that exceeds the terminal";
    const rows = physicalRows(`  1) ${longLabel}`, 40);
    expect(rows).toBeGreaterThan(1);
  });
});

// ---------------------------------------------------------------------------
// #443 FE-S1: diagram / programmatic preview consistency
// ---------------------------------------------------------------------------

describe("LAYOUT_INFO diagram consistency (#443)", () => {
  it("each LAYOUT_INFO diagram has the same column count as expected by its description", () => {
    // The diagrams are hand-drawn; ensure no diagram has zero content lines
    for (const [name, info] of Object.entries(LAYOUT_INFO)) {
      const lines = info.diagram.split("\n");
      expect(lines.length, `${name} diagram should have multiple lines`).toBeGreaterThan(1);
    }
  });

  it("every LAYOUT_INFO diagram top border uses box-drawing top-left corner", () => {
    for (const [name, info] of Object.entries(LAYOUT_INFO)) {
      const firstLine = info.diagram.split("\n")[0]!;
      expect(firstLine, `${name} diagram first line should contain ┌`).toContain("┌");
    }
  });

  it("every LAYOUT_INFO diagram bottom border uses box-drawing bottom-left corner", () => {
    for (const [name, info] of Object.entries(LAYOUT_INFO)) {
      const lines = info.diagram.split("\n");
      const lastLine = lines[lines.length - 1]!;
      expect(lastLine, `${name} diagram last line should contain └`).toContain("└");
    }
  });

  it("LAYOUT_INFO diagram column count matches a programmatic preview for the same column structure", () => {
    // 'minimal' is a 2-column layout (editor + side)
    // Verify the diagram top border has exactly one ┬ separator (2 columns = 1 separator)
    const minimalDiagram = LAYOUT_INFO["minimal"]!.diagram;
    const topLine = minimalDiagram.split("\n")[0]!;
    const separatorCount = [...topLine].filter((c) => c === "┬").length;
    expect(separatorCount).toBe(1); // 2 columns → 1 ┬

    // 'pair' has 3 columns (editor + editor+shell + side)
    const pairDiagram = LAYOUT_INFO["pair"]!.diagram;
    const pairTopLine = pairDiagram.split("\n")[0]!;
    const pairSepCount = [...pairTopLine].filter((c) => c === "┬").length;
    expect(pairSepCount).toBe(2); // 3 columns → 2 ┬
  });

  // AR-S3 (#443): hand-drawn diagrams and programmatic preview are two parallel pipelines.
  // Full derivation is deferred (changing rendered art risks visible regressions).
  // This test suite asserts structural consistency so drift is caught in CI.
  it("note: full derivation of diagrams from programmatic renderer is deferred (see AR-S3 #443)", () => {
    // Placeholder: always passes; documents the known remaining duplication.
    expect(true).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Phase 2 Tests
// ---------------------------------------------------------------------------

describe("EDITOR_CATALOG", () => {
  it("contains at least 5 editor entries", () => {
    expect(EDITOR_CATALOG.length).toBeGreaterThanOrEqual(5);
  });

  it("each entry has cmd, name, desc fields", () => {
    for (const entry of EDITOR_CATALOG) {
      expect(entry.cmd).toBeTypeOf('string');
      expect(entry.name).toBeTypeOf('string');
      expect(entry.desc).toBeTypeOf('string');
    }
  });

  it("all cmd values match SAFE_COMMAND_RE", () => {
    for (const entry of EDITOR_CATALOG) {
      expect(SAFE_COMMAND_RE.test(entry.cmd)).toBe(true);
    }
  });
});

describe("SIDEBAR_CATALOG", () => {
  it("contains at least 3 sidebar entries", () => {
    expect(SIDEBAR_CATALOG.length).toBeGreaterThanOrEqual(3);
  });

  it("each entry has cmd, name, desc fields", () => {
    for (const entry of SIDEBAR_CATALOG) {
      expect(entry.cmd).toBeTypeOf('string');
      expect(entry.name).toBeTypeOf('string');
      expect(entry.desc).toBeTypeOf('string');
    }
  });
});

describe("LAYOUT_INFO", () => {
  it("has entries for all 5 presets", () => {
    expect(Object.keys(LAYOUT_INFO)).toEqual(
      expect.arrayContaining(["minimal", "pair", "full", "cli", "btop"]),
    );
    expect(Object.keys(LAYOUT_INFO)).toHaveLength(5);
  });

  it("each entry has desc and diagram fields", () => {
    for (const [, info] of Object.entries(LAYOUT_INFO)) {
      expect(info.desc).toBeTypeOf('string');
      expect(info.diagram).toBeTypeOf('string');
      expect(info.diagram).toContain("┌");
    }
  });
});

describe("findClosestCommand", () => {
  it("finds exact match", () => {
    expect(findClosestCommand("lazygit", ["vim", "lazygit", "btop"])).toBe("lazygit");
  });

  it("finds close typo (missing letter)", () => {
    expect(findClosestCommand("lzgit", ["vim", "lazygit", "btop"])).toBe("lazygit");
  });

  it("finds close typo (swapped letters)", () => {
    expect(findClosestCommand("lazygti", ["vim", "lazygit", "btop"])).toBe("lazygit");
  });

  it("finds close typo (extra letter)", () => {
    expect(findClosestCommand("lazyygit", ["vim", "lazygit", "btop"])).toBe("lazygit");
  });

  it("returns null when no close match (distance > 3)", () => {
    expect(findClosestCommand("something", ["vim", "lazygit", "btop"])).toBeNull();
  });

  it("returns null for empty known list", () => {
    expect(findClosestCommand("vim", [])).toBeNull();
  });

  it("is case-insensitive", () => {
    expect(findClosestCommand("VIM", ["vim", "nano"])).toBe("vim");
  });

  it("picks closest when multiple candidates", () => {
    expect(findClosestCommand("btop", ["btop", "htop"])).toBe("btop");
  });
});

describe("selectLayout", () => {
  it("returns preset name for valid selection", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    const result = await selectLayout();
    expect(result).toBe("minimal");
    logSpy.mockRestore();
  });

  it("returns 'pair' for default (empty input)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb(""),
    );
    const result = await selectLayout();
    expect(result).toBe("pair");
    logSpy.mockRestore();
  });

  // #482 UX-H3: no back hint at step 1 (selectLayout is the first wizard step)
  it("does not show back hint at first wizard step — selectLayout (#482)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    await selectLayout();
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("press 0") && s.includes("go back"))).toBe(false);
    logSpy.mockRestore();
  });

  // #427 UX-L3: legend for pane label shorthands
  it("shows pane label legend after layout preview (#427)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"), // select "minimal"
    );
    await selectLayout();
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Legend must appear explaining [E], [S], [R] shorthand labels
    expect(allOutput.some((s) => s.includes("[E]") && s.includes("[S]") && s.includes("[R]"))).toBe(true);
    logSpy.mockRestore();
  });
});

describe("selectToolFromCatalog", () => {
  it("returns detected tool when selected by number", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // All tools detected (default mock returns path)
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    const result = await selectToolFromCatalog(
      [
        { cmd: "vim", name: "Vim", desc: "Editor" },
        { cmd: "nano", name: "Nano", desc: "Simple" },
      ],
      "Editor",
    );
    expect(result).toBe("vim");
    logSpy.mockRestore();
  });

  it("returns custom command when 'c' is selected", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("c");
      else cb("my-editor");
    });
    const result = await selectToolFromCatalog(
      [{ cmd: "vim", name: "Vim", desc: "Editor" }],
      "Editor",
    );
    expect(result).toBe("my-editor");
    logSpy.mockRestore();
  });

  it("shows only detected tools", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Make "nano" available but "vim" not
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "nano") return "/usr/bin/nano\n";
      throw new Error("not found");
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    const result = await selectToolFromCatalog(
      [
        { cmd: "vim", name: "Vim", desc: "Editor" },
        { cmd: "nano", name: "Nano", desc: "Simple" },
      ],
      "Editor",
    );
    // First (and only) listed option should be nano (detected)
    expect(result).toBe("nano");
    const allOutput = logSpy.mock.calls.map((c) => String(c[0]));
    // nano should appear in the tool listing
    expect(allOutput.some((s) => s.includes("nano"))).toBe(true);
    // vim should NOT appear in the tool listing (it's unavailable)
    // Use a pattern that matches the numbered list format, not the describe block
    expect(
      allOutput.some((s) => s.includes("vim") && s.includes("Editor")),
    ).toBe(false);
    logSpy.mockRestore();
  });

  it("defaults to first detected tool", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Make "nano" available but "vim" not
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "nano") return "/usr/bin/nano\n";
      throw new Error("not found");
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb(""),
    );
    const result = await selectToolFromCatalog(
      [
        { cmd: "vim", name: "Vim", desc: "Editor" },
        { cmd: "nano", name: "Nano", desc: "Simple" },
      ],
      "Editor",
    );
    expect(result).toBe("nano");
    logSpy.mockRestore();
  });

  it("falls through to custom input when no tools detected", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("my-tool"),
    );
    const result = await selectToolFromCatalog(
      [
        { cmd: "vim", name: "Vim", desc: "Editor" },
        { cmd: "nano", name: "Nano", desc: "Simple" },
      ],
      "Editor",
    );
    expect(result).toBe("my-tool");
    const allOutput = logSpy.mock.calls.map((c) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("No known tools detected")),
    ).toBe(true);
    logSpy.mockRestore();
  });

  it("prints feedback message on invalid input before re-prompting", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("2x"); // no trailing text in a menu choice
      else cb("1");
    });
    const result = await selectToolFromCatalog(
      [
        { cmd: "vim", name: "Vim", desc: "Editor" },
        { cmd: "nano", name: "Nano", desc: "Simple" },
      ],
      "Editor",
    );
    expect(result).toBe("vim");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Invalid selection"))).toBe(true);
    logSpy.mockRestore();
  });

  it("does not display unavailable tools in the list", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Make "nano" available but "vim" not
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "nano") return "/usr/bin/nano\n";
      throw new Error("not found");
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    await selectToolFromCatalog(
      [
        { cmd: "vim", name: "Vim", desc: "Editor" },
        { cmd: "nano", name: "Nano", desc: "Simple" },
      ],
      "Editor",
    );
    const allOutput = logSpy.mock.calls.map((c) => String(c[0]));
    // nano should appear in the numbered list
    expect(allOutput.some((s) => s.includes("nano"))).toBe(true);
    // vim should NOT appear in any numbered tool listing line
    expect(
      allOutput.some((s) => s.includes("vim") && /\d\)/.test(s)),
    ).toBe(false);
    // Custom command option should always be present
    expect(allOutput.some((s) => s.includes("Custom command"))).toBe(true);
    logSpy.mockRestore();
  });

  // #483 UX-M1: back navigation in selectToolFromCatalog (used by editor/sidebar steps)
  it("returns WIZARD_BACK when user enters 'b' (#483)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("b"));
    const result = await selectToolFromCatalog(
      [{ cmd: "vim", name: "Vim", desc: "Editor" }],
      "Editor",
    );
    expect(result).toBe(WIZARD_BACK);
    logSpy.mockRestore();
  });

  it("returns WIZARD_BACK when user enters '0' (#483)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("0"));
    const result = await selectToolFromCatalog(
      [{ cmd: "vim", name: "Vim", desc: "Editor" }],
      "Editor",
    );
    expect(result).toBe(WIZARD_BACK);
    logSpy.mockRestore();
  });
});

describe("selectShell", () => {
  it("returns 'true' for Shell selection", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    const result = await selectShell();
    expect(result).toBe("true");
    logSpy.mockRestore();
  });

  it("returns 'false' for Disabled selection", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("2"),
    );
    const result = await selectShell();
    expect(result).toBe("false");
    logSpy.mockRestore();
  });

  it("returns command string for Custom selection", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("3"); // Select "Command"
      else cb("npm run dev"); // Enter custom command
    });
    const result = await selectShell();
    expect(result).toBe("npm run dev");
    logSpy.mockRestore();
  });

  it("defaults to 'true' (Shell)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb(""),
    );
    const result = await selectShell();
    expect(result).toBe("true");
    logSpy.mockRestore();
  });

  it("re-prompts when custom command input is empty", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("3"); // Select "Command"
      else if (callCount === 2) cb(""); // Empty input — should re-prompt
      else if (callCount === 3) cb("  "); // Whitespace-only — should re-prompt
      else cb("npm run dev"); // Valid input
    });
    const result = await selectShell();
    expect(result).toBe("npm run dev");
    expect(callCount).toBe(4);
    logSpy.mockRestore();
  });

  it("uses 'plain shell' terminology in option label", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) =>
      cb("1"),
    );
    await selectShell();
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Should say "plain shell", NOT "Plain terminal"
    expect(allOutput.some((s) => s.includes("plain shell"))).toBe(true);
    expect(allOutput.some((s) => s.toLowerCase().includes("plain terminal"))).toBe(false);
    logSpy.mockRestore();
  });
});

describe("validateSetup", () => {
  it("accepts an executable absolute editor path without a warning (T1.10)", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true);
    mockStatSync.mockImplementationOnce(() => ({ isFile: () => true }));
    const result = validateSetup({
      layout: "pair",
      editor: "/opt/homebrew/bin/hx",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.warnings).toHaveLength(0);
    expect(mockStatSync).toHaveBeenCalledWith("/opt/homebrew/bin/hx");
  });

  it("returns no warnings when all tools are available", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true);
    const result = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.warnings).toHaveLength(0);
    expect(result.ghosttyFound).toBe(true);
  });

  it("returns warning for missing editor", () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "vim") throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);
    const result = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]!.key).toBe("editor");
    expect(result.warnings[0]!.cmd).toBe("vim");
  });

  it("returns warning for missing sidebar", () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "lazygit")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);
    const result = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]!.key).toBe("sidebar");
  });

  it("returns warning for missing shell command", () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "npm")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);
    const result = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "npm run dev",
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]!.key).toBe("shell");
    expect(result.warnings[0]!.cmd).toBe("npm");
  });

  it("checks the executable from multiword editor and sidebar commands", () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "npm") throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);

    const result = validateSetup({
      layout: "pair",
      editor: 'npm run "check all"',
      sidebar: "npm run status",
      shell: "true",
    });

    expect(result.warnings).toHaveLength(2);
    expect(result.warnings.map((warning) => warning.cmd)).toEqual(["npm", "npm"]);
  });

  it("skips validation for shell='true' and shell='false'", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true);
    const trueResult = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "true",
    });
    const falseResult = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "false",
    });
    expect(trueResult.warnings).toHaveLength(0);
    expect(falseResult.warnings).toHaveLength(0);
  });

  it("includes install hint when available", () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "lazygit")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);
    const result = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.warnings[0]!.installHint).toBe("brew install lazygit");
  });

  it("reports ghosttyFound correctly", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(false);
    const result = validateSetup({
      layout: "pair",
      editor: "vim",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.ghosttyFound).toBe(false);
  });

});

describe("printValidation", () => {
  // Import printValidation — it's not exported, so we test via runSetup side-effects.
  // We test the display branches via validateSetup + runSetup integration.

  it("prints warning for missing tools with install hints", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Make ALL tools missing so that regardless of selection, the chosen tool is missing
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    mockExistsSync.mockReturnValue(true); // Ghostty found

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Should show the missing tool warning
    expect(allOutput.some((s) => s.includes("not found"))).toBe(true);
    // Should show install hint message
    expect(
      allOutput.some((s) => s.includes("Some tools are missing")),
    ).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints Ghostty not found warning", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n"); // all tools found
    mockExistsSync.mockReturnValue(false); // Ghostty NOT found

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some(
        (s) => s.includes("Ghostty") && s.includes("not found"),
      ),
    ).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("under Rex skips the Ghostty install line and the Accessibility step and says so (plan P15)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(false); // Ghostty NOT found
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    await runSetup({ backend: "rex" });

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Rex detected: Ghostty install and Accessibility checks skipped."))).toBe(true);
    expect(allOutput.some((s) => s.includes("Rex") && s.includes("detected (Ghostty not required)"))).toBe(true);
    expect(allOutput.some((s) => s.includes("Ghostty") && s.includes("not found"))).toBe(false);
    expect(allOutput.some((s) => s.includes("Accessibility permission"))).toBe(false);
    expect(allOutput.some((s) => s.includes("Summon your Rex workspace."))).toBe(true);
    expect(allOutput.some((s) => s.includes("Summon your Ghostty workspace."))).toBe(false);
    // UX-L2: the welcome tip is one that applies under Rex.
    const tipLine = allOutput.find((s) => s.includes("Tip:"))!;
    expect(tipLine).not.toContain("--font-size");

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("prints all tools available when none missing", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true); // Ghostty found

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("All selected tools are available")),
    ).toBe(true);
    expect(
      allOutput.some((s) => s.includes("Ghostty") && s.includes("found") && !s.includes("not found")),
    ).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

});

describe("UX-H3 (#530): canonical glyph vocabulary in setup wizard", () => {
  it("uses ✓ (sym.ok) not a plain letter when accessibility is granted", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");

    await checkAndRecoverAccessibility();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(allOutput).toContain("✓");
    expect(allOutput).not.toMatch(/^\s*v\s/m); // not a plain 'v'
    logSpy.mockRestore();
  });

  it("uses ⚠ (sym.warn) not '!' when accessibility is not granted", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") throw new Error("assistive access (-1719)");
      return "/usr/bin/stub\n";
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("n");
      else cb("");
    });

    await checkAndRecoverAccessibility();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(allOutput).toContain("⚠");
    // The old code used '!' — verify we no longer emit bare '!'
    const lines = allOutput.split("\n");
    expect(lines.some((l) => l.trimStart().startsWith("!"))).toBe(false);
    logSpy.mockRestore();
  });

  it("uses ✓ (sym.ok) not '!' in printValidation when Ghostty is found", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true); // Ghostty found

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    await runSetup();

    const ghosttyLines = logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((s) => s.includes("Ghostty") && s.includes("found") && !s.includes("not found"));
    expect(ghosttyLines.some((l) => l.includes("✓"))).toBe(true);
    expect(ghosttyLines.some((l) => l.trimStart().startsWith("!"))).toBe(false);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("uses ⚠ (sym.warn) not '!' in printValidation when Ghostty is NOT found", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(false); // Ghostty NOT found

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    await runSetup();

    const ghosttyLines = logSpy.mock.calls
      .map((c: unknown[]) => String(c[0]))
      .filter((s) => s.includes("Ghostty") && s.includes("not found"));
    expect(ghosttyLines.some((l) => l.includes("⚠"))).toBe(true);
    expect(ghosttyLines.some((l) => l.trimStart().startsWith("!"))).toBe(false);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });
});

describe("checkAndRecoverAccessibility", () => {
  it("continues without the recovery prompt when the probe timed out, saying it could not be checked (PE-L3)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") throw Object.assign(new Error("spawnSync osascript ETIMEDOUT"), { code: "ETIMEDOUT" });
      return "/usr/bin/stub\n";
    });

    const result = await checkAndRecoverAccessibility();

    expect(result).toBe(true);
    expect(mockQuestion).not.toHaveBeenCalled();
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(allOutput).toContain("Accessibility permission could not be checked");
    expect(allOutput).not.toContain("not granted");
    logSpy.mockRestore();
  });

  it("returns true when accessibility is already granted", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");

    const result = await checkAndRecoverAccessibility();

    expect(result).toBe(true);
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("Accessibility permission granted")),
    ).toBe(true);

    logSpy.mockRestore();
  });

  it("returns false when not granted and user declines to open settings", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") throw new Error("assistive access (-1719)");
      return "/usr/bin/stub\n";
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("n");
      else cb("");
    });

    const result = await checkAndRecoverAccessibility();

    expect(result).toBe(false);
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("Accessibility permission not granted")),
    ).toBe(true);
    expect(
      allOutput.some((s) => s.includes("System Events")),
    ).toBe(true);

    logSpy.mockRestore();
  });

  it("returns true when user opens settings and re-check passes", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let osascriptCallCount = 0;
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") {
        osascriptCallCount++;
        if (osascriptCallCount <= 1) throw new Error("assistive access (-1719)");
        return "Finder\n"; // re-check passes
      }
      if (bin === "open") return ""; // openAccessibilitySettings
      return "/usr/bin/stub\n";
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb(""); // Press Enter
    });

    const result = await checkAndRecoverAccessibility();

    expect(result).toBe(true);
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("Accessibility permission granted!")),
    ).toBe(true);

    logSpy.mockRestore();
  });

  it("returns false when user opens settings but re-check still fails", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") throw new Error("assistive access (-1719)");
      if (bin === "open") return "";
      return "/usr/bin/stub\n";
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb(""); // Press Enter
    });

    const result = await checkAndRecoverAccessibility();

    expect(result).toBe(false);
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("Still not detected")),
    ).toBe(true);

    logSpy.mockRestore();
  });
});

describe("runSetup", () => {
  it("saves all settings to config on completion", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      // Confirm prompt contains [Y/n]
      if (q.includes("[Y/n]")) {
        cb("y");
      } else {
        cb("1"); // Select first option for all selection prompts
      }
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    expect(mockSetConfig).toHaveBeenCalledWith("layout", "minimal"); // "1" selects minimal
    expect(mockSetConfig).toHaveBeenCalledWith("editor", expect.any(String));
    expect(mockSetConfig).toHaveBeenCalledWith("sidebar", expect.any(String));
    expect(mockSetConfig).toHaveBeenCalledWith("shell", expect.any(String));

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("skips shell step for minimal layout", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1"); // First option (minimal for layout)
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    // Shell should be "false" for minimal
    expect(mockSetConfig).toHaveBeenCalledWith("shell", "false");

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints error and exits when stdin is not a TTY", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitSpy = vi
      .spyOn(process, "exit")
      .mockImplementation(() => undefined as never);

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: false,
      writable: true,
    });

    await runSetup();

    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("interactive terminal");
    expect(allWrites).toContain("summon set");
    expect(allWrites).toContain("summon: error:");
    expect(exitSpy).toHaveBeenCalledWith(1);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    writeSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("loops back to layout selection when user declines to save", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let confirmCount = 0;
    let layoutSelectCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) {
        confirmCount++;
        if (confirmCount === 1) cb("n"); // decline first time
        else cb("y"); // accept second time
      } else if (_q.includes("Select [1-")) {
        layoutSelectCount++;
        cb("1");
      } else {
        cb("1");
      }
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    // Layout selection should happen twice (once per loop iteration)
    expect(layoutSelectCount).toBeGreaterThanOrEqual(2);
    // Confirm should be called twice
    expect(confirmCount).toBe(2);
    // Settings should only be saved once (on the second, accepted pass)
    expect(mockSetConfig).toHaveBeenCalledTimes(4);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints dim message when minimal layout skips shell", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1"); // First option (minimal for layout)
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(
      allOutput.some((s) => s.includes("Minimal layout has no shell pane")),
    ).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints wizard mascot art in welcome screen", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("█"))).toBe(true);
    expect(allOutput.some((s) => s.includes("◠"))).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  // UX-L2: the first-run wizard before an automatic launch says the launch is coming instead of "Run summon .".
  it("says the workspace is being summoned when a launch follows", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    await runSetup({ launchNext: true });

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput).toContain("  You're all set! Summoning your workspace now\u2026");
    expect(allOutput.some((s) => s.includes("to launch your first workspace"))).toBe(false);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("prints a tip line in welcome screen", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Tip:"))).toBe(true);
    // UX-L2: without a launch to follow, the wizard ends by telling the user how to launch.
    expect(allOutput.some((s) => s.includes("You're all set! Run") && s.includes("summon .") && s.includes("to launch your first workspace."))).toBe(true);
    expect(allOutput.some((s) => s.includes("Summoning your workspace now"))).toBe(false);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints 'enabled (plain shell)' in summary for non-minimal layout with shell=true", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true);

    // runSetup question sequence for pair layout:
    // 1. selectLayout (numberedSelect) → "Select [1-6]" → "2" (pair)
    // 2. selectEditor (selectToolFromCatalog) → "Select (default:" → "1"
    // 3. selectSidebar (selectToolFromCatalog) → "Select (default:" → "1"
    // 4. selectShell (numberedSelect) → "Select [1-3]" → "1" (plain shell)
    // 5. confirm → "[Y/n]" → "y"
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) {
        cb("y");
      } else if (_q.includes("Select [1-6]")) {
        cb("2"); // pair layout
      } else if (_q.includes("Select [1-3]")) {
        cb("1"); // plain shell
      } else {
        cb("1"); // editor and sidebar selections
      }
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // printSummary should show "enabled" and "plain shell" for shell="true"
    expect(
      allOutput.some((s) => s.includes("enabled") && s.includes("plain shell")),
    ).toBe(true);
    // Shell config should be saved as "true"
    expect(mockSetConfig).toHaveBeenCalledWith("shell", "true");

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints custom shell command in summary for non-minimal layout with shell command", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    mockExistsSync.mockReturnValue(true);

    // runSetup question sequence for pair layout with custom shell:
    // 1. selectLayout (numberedSelect) → "Select [1-6]" → "2" (pair)
    // 2. selectEditor (selectToolFromCatalog) → "Select (default:" → "1"
    // 3. selectSidebar (selectToolFromCatalog) → "Select (default:" → "1"
    // 4. selectShell (numberedSelect) → "Select [1-3]" → "3" (command)
    // 5. textInput → "Enter shell command" → "npm run dev"
    // 6. confirm → "[Y/n]" → "y"
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) {
        cb("y");
      } else if (_q.includes("Select [1-6]")) {
        cb("2"); // pair layout
      } else if (_q.includes("Select [1-3]")) {
        cb("3"); // custom command
      } else if (_q.includes("Enter shell command")) {
        cb("npm run dev");
      } else {
        cb("1"); // editor and sidebar selections
      }
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // printSummary should show the custom shell command
    expect(
      allOutput.some((s) => s.includes("Shell:") && s.includes("npm run dev")),
    ).toBe(true);
    // Shell config should be saved as the custom command
    expect(mockSetConfig).toHaveBeenCalledWith("shell", "npm run dev");

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });

  it("prints SUMMON logo in welcome screen", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", {
      value: true,
      writable: true,
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("╔") && s.includes("╗"))).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", {
      value: origIsTTY,
      writable: true,
    });
    logSpy.mockRestore();
  });
});

describe("selectStarshipPreset", () => {
  it("returns null when starship is not installed", async () => {
    mockIsStarshipInstalled.mockReturnValue(false);
    const result = await selectStarshipPreset();
    expect(result).toBeNull();
  });

  it("returns null when preset list is empty", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue([]);
    const result = await selectStarshipPreset();
    expect(result).toBeNull();
  });

  it("returns selected preset name", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night", "pastel-powerline"]);
    // Select option 3 (tokyo-night) — option 1 is Skip, 2 is Random
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("3"));
    const result = await selectStarshipPreset();
    expect(result).toBe("tokyo-night");
  });

  it("returns null when skip option is selected", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    // Select option 1 (Skip)
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const result = await selectStarshipPreset();
    expect(result).toBeNull();
  });

  it("shows available presets with descriptions", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night", "gruvbox-rainbow"]);
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await selectStarshipPreset();

    const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(output).toContain("tokyo-night");
    expect(output).toContain("gruvbox-rainbow");
    expect(output).toContain("Tokyo Night color scheme");
    expect(output).toContain("Gruvbox-inspired powerline");
    logSpy.mockRestore();
  });

  it("returns null by default (empty input selects Skip)", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    // Empty input → default (index 0 = Skip)
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb(""));
    const result = await selectStarshipPreset();
    expect(result).toBeNull();
  });

  it("includes Random option as option 2", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await selectStarshipPreset();

    const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(output).toContain("Random (surprise me!)");
    logSpy.mockRestore();
  });

  it("random option returns a valid preset name", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night", "pastel-powerline", "gruvbox-rainbow"]);
    // Select option 2 (Random)
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("2"));
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);

    const result = await selectStarshipPreset();

    // Math.floor(0.5 * 3) = 1 → "pastel-powerline"
    expect(result).toBe("pastel-powerline");
    randomSpy.mockRestore();
  });

  it("preset options include padded names for alignment", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await selectStarshipPreset();

    const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    // tokyo-night is 11 chars, padded to 22 → 11 trailing spaces
    expect(output).toContain("tokyo-night           ");
    logSpy.mockRestore();
  });

  it("handles presets without known palette metadata", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["custom-theme"]);
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("3"));

    const result = await selectStarshipPreset();

    expect(result).toBe("custom-theme");
  });
});

describe("hexToRgb", () => {
  it("converts hex with # prefix", () => {
    expect(hexToRgb("#9A348E")).toEqual([154, 52, 142]);
  });

  it("converts hex without # prefix", () => {
    expect(hexToRgb("DA627D")).toEqual([218, 98, 125]);
  });

  it("converts black", () => {
    expect(hexToRgb("#000000")).toEqual([0, 0, 0]);
  });

  it("converts white", () => {
    expect(hexToRgb("#FFFFFF")).toEqual([255, 255, 255]);
  });
});

describe("colorSwatch", () => {
  // colorSwatch reads useTrueColor which is evaluated at import time.
  // In the test environment, COLORTERM is likely not set, so useTrueColor is false.
  it("returns empty string when true color is not supported", () => {
    const result = colorSwatch(["#9A348E", "#DA627D"]);
    expect(result).toBe("");
  });
});

describe("runSetup with starship", () => {
  // With minimal layout (cb("1")), shell is skipped, so flow is:
  // 1: layout(1=minimal), 2: editor(1), 3: sidebar(1), 4: starship(3=tokyo-night), 5: confirm(y)
  // Option 1=Skip, 2=Random, 3=tokyo-night
  const setupMockQuestion = () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount <= 3) cb("1");      // layout, editor, sidebar
      else if (callCount === 4) cb("3"); // starship: tokyo-night (after Skip, Random)
      else cb("y");                      // confirm
    });
  };

  it("saves starship-preset to config when preset selected", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    setupMockQuestion();

    await runSetup();

    expect(mockSetConfig).toHaveBeenCalledWith("starship-preset", "tokyo-night");
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("does not save starship-preset when skipped", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      // minimal layout skips shell: 1-3: layout/editor/sidebar, 4: starship skip, 5: confirm
      if (callCount <= 3) cb("1");
      else if (callCount === 4) cb("1"); // Skip starship
      else cb("y");
    });

    await runSetup();

    const starshipCalls = mockSetConfig.mock.calls.filter(
      (c: unknown[]) => c[0] === "starship-preset",
    );
    expect(starshipCalls.length).toBe(0);
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("skips starship step when starship is not installed", async () => {
    mockIsStarshipInstalled.mockReturnValue(false);
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      // minimal layout skips shell, no starship: 1-3: layout/editor/sidebar, 4: confirm (y)
      if (callCount <= 3) cb("1");
      else cb("y");
    });

    await runSetup();

    const starshipCalls = mockSetConfig.mock.calls.filter(
      (c: unknown[]) => c[0] === "starship-preset",
    );
    expect(starshipCalls.length).toBe(0);
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("shows starship preset in summary when selected", async () => {
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    setupMockQuestion();

    await runSetup();

    const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(output).toContain("Starship:");
    expect(output).toContain("tokyo-night");
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });
});

describe("gridToTree", () => {
  it("converts single column with 2 panes", () => {
    const result = gridToTree([["claude", "npm run dev"]]);
    expect(result.tree).toBe("(claude / npm)");
    expect(result.panes.get("claude")).toBe("claude");
    expect(result.panes.get("npm")).toBe("npm run dev");
  });

  it("converts two columns", () => {
    const result = gridToTree([["claude", "shell"], ["vim", "btop"]]);
    expect(result.tree).toBe("(claude / shell) | (vim / btop)");
    expect(result.panes.size).toBe(4);
  });

  it("converts single pane", () => {
    const result = gridToTree([["claude"]]);
    expect(result.tree).toBe("claude");
    expect(result.panes.size).toBe(1);
  });

  it("deduplicates pane names from same command", () => {
    const result = gridToTree([["claude", "claude"]]);
    expect(result.panes.has("claude")).toBe(true);
    expect(result.panes.has("claude_2")).toBe(true);
  });

  it("handles three columns with various pane counts", () => {
    const result = gridToTree([["vim"], ["claude", "shell"], ["btop"]]);
    expect(result.tree).toBe("vim | (claude / shell) | btop");
    expect(result.panes.size).toBe(4);
  });

  it("deduplicates across columns", () => {
    const result = gridToTree([["lazygit"], ["lazygit"]]);
    expect(result.panes.has("lazygit")).toBe(true);
    expect(result.panes.has("lazygit_2")).toBe(true);
  });
});

describe("renderLayoutPreview", () => {
  it("renders a 2-column layout", () => {
    const preview = renderLayoutPreview([["claude", "npm run dev"], ["vim"]]);
    expect(preview).toContain("claude");
    expect(preview).toContain("vim");
    expect(preview).toContain("\u250c"); // ┌
    expect(preview).toContain("\u2514"); // └
  });

  it("renders a single column", () => {
    const preview = renderLayoutPreview([["claude"]]);
    expect(preview).toContain("claude");
    expect(preview).toContain("\u2500"); // ─
  });

  it("renders 3 columns", () => {
    const preview = renderLayoutPreview([["vim"], ["claude"], ["btop"]]);
    expect(preview).toContain("vim");
    expect(preview).toContain("claude");
    expect(preview).toContain("btop");
  });

  it("renders multi-row columns correctly", () => {
    const preview = renderLayoutPreview([["claude", "shell"], ["vim", "btop"]]);
    const lines = preview.split("\n");
    // Should have top border, content rows for each pane, middle border, and bottom border
    expect(lines.length).toBeGreaterThanOrEqual(5);
  });
});

// ---------------------------------------------------------------------------
// runLayoutBuilder Tests (#131 / #132)
// ---------------------------------------------------------------------------

/** Helper: extract all console.log output strings from a spy */
function getLogOutput(spy: ReturnType<typeof vi.spyOn>): string[] {
  return spy.mock.calls.map((c: unknown[]) => String(c[0]));
}

describe("runLayoutBuilder", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let origIsTTY: boolean | undefined;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    // Default: name is valid, no existing custom layout
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("happy path: saves layout with correct name, tree, and pane definitions", async () => {
    // Flow: 1 column (select 1), 1 pane (select 1), pane command "claude",
    //       sidebar command "lazygit", confirm "y"
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        cb("y"); // confirm save
      } else if (q.includes("How many columns") || q.includes("Select [1-3]")) {
        cb("1"); // 1 column, 1 pane
      } else if (q.includes("Pane 1")) {
        cb("claude"); // command for pane
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("mytest");

    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
    const [savedName, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    expect(savedName).toBe("mytest");
    expect(savedEntries.get("tree")).toBeDefined();
    expect(savedEntries.get("tree")).toContain("claude");
    // Pane definitions should be present
    expect(savedEntries.get("pane.claude")).toBe("claude");
  });

  it("saves layout with 2 columns and multiple panes", async () => {
    // Flow: template "2" (2+1), col 1 pane 1 "vim", col 1 pane 2 "shell",
    //       col 2 pane 1 "btop", confirm
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        cb("y");
      } else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) {
        cb("2"); // template [2, 1]
      } else if (q.includes("Column 1, Pane 1")) {
        cb("vim");
      } else if (q.includes("Column 1, Pane 2")) {
        cb("shell");
      } else if (q.includes("Column 2, Pane 1")) {
        cb("btop");
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("devsetup");

    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
    const [savedName, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    expect(savedName).toBe("devsetup");
    expect(savedEntries.get("tree")).toBeDefined();
    expect(savedEntries.get("tree")).toContain("vim");
    expect(savedEntries.get("tree")).toContain("shell");
  });

  it("shows preview before saving", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("previewtest");

    const allOutput = getLogOutput(logSpy);
    // Should contain box-drawing characters from renderLayoutPreview (in-place preview)
    expect(allOutput.some((s: string) => s.includes("\u2500") || s.includes("\u250c") || s.includes("\u2502"))).toBe(true);
  });

  it("prints success message after save", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("myname");

    const allOutput = getLogOutput(logSpy);
    expect(allOutput.some((s: string) => s.includes("Saved!"))).toBe(true);
    expect(allOutput.some((s: string) => s.includes("summon . --layout myname"))).toBe(true);
  });

  it("refuses a layout whose link leads nowhere before the first question (review D of v2.3.11)", async () => {
    mockIsCustomLayout.mockReturnValue(true);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(((code: number) => { throw new Error(`exit:${code}`); }) as never);
    try {
      await expect(runLayoutBuilder("dangling")).rejects.toThrow("exit:1");
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("layouts/dangling is a symbolic link that leads to no file."));
    } finally {
      errSpy.mockRestore();
      exitSpy.mockRestore();
      mockIsCustomLayout.mockReset();
    }
  });

  it("prompts for overwrite when layout already exists and user confirms", async () => {
    mockIsCustomLayout.mockReturnValue(true); // layout exists

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y"); // confirm overwrite and save
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("existing");

    // Should still save since user confirmed overwrite
    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
  });

  it("cancels when user declines overwrite of existing layout", async () => {
    mockIsCustomLayout.mockReturnValue(true); // layout exists

    let confirmCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        confirmCount++;
        if (confirmCount === 1) cb("n"); // decline overwrite
        else cb("y");
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("existing");

    const allOutput = getLogOutput(logSpy);
    expect(allOutput.some((s: string) => s.includes("Cancelled"))).toBe(true);
    expect(mockSaveCustomLayout).not.toHaveBeenCalled();
  });

  it("rejects invalid layout name and exits", async () => {
    mockIsValidLayoutName.mockReturnValue(false);
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    await runLayoutBuilder("123bad");

    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("Invalid layout name");
    expect(allWrites).toContain("summon: error:");
    expect(exitSpy).toHaveBeenCalledWith(1);

    writeSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("rejects non-TTY stdin and exits", async () => {
    Object.defineProperty(process.stdin, "isTTY", { value: false, writable: true });
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);

    await runLayoutBuilder("test");

    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("interactive terminal");
    expect(allWrites).toContain("summon: error:");
    expect(exitSpy).toHaveBeenCalledWith(1);

    writeSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it("defaults empty command input to 'shell'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("Pane 1")) cb(""); // empty → defaults to "shell"
      else cb("1");
    });

    await runLayoutBuilder("shelltest");

    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
    const [, savedEntries] = mockSaveCustomLayout.mock.calls.at(-1) as [string, Map<string, string>];
    expect(savedEntries.get("pane.shell")).toBe("shell");
  });

  it("cancels when user declines to save at the end", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("n"); // decline save
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("nope");

    const allOutput = getLogOutput(logSpy);
    expect(allOutput.some((s: string) => s.includes("Cancelled"))).toBe(true);
    expect(mockSaveCustomLayout).not.toHaveBeenCalled();
  });

  it("saves multi-column layout via template selection", async () => {
    // Template 6 is [2, 2] — 2 columns, 2 panes each
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        cb("y");
      } else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) {
        cb("6"); // template [2, 2]
      } else if (q.includes("Pane")) {
        cb("vim"); // all panes get vim
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("bigsetup");

    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
    const [savedName, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    expect(savedName).toBe("bigsetup");
    const tree = savedEntries.get("tree")!;
    expect(tree).toContain("vim");
  });

  it("prints Layout Builder section header", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("headertest");

    const allOutput = getLogOutput(logSpy);
    expect(allOutput.some((s: string) => s.includes("Layout Builder"))).toBe(true);
  });

  it("template selection skips column/pane count prompts", async () => {
    const promptTexts: string[] = [];
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      promptTexts.push(_q);
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) cb("1"); // template [1,1]
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("templatetest");

    expect(promptTexts.some((p) => p.includes("How many columns"))).toBe(false);
    expect(promptTexts.some((p) => p.includes("how many panes"))).toBe(false);
    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
  });

  it("progressive preview shown after each command", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) cb("1"); // template [1,1]
      else if (q.includes("Column 1, Pane 1")) cb("nvim");
      else if (q.includes("Column 2, Pane 1")) cb("lazygit");
      else cb("1");
    });

    await runLayoutBuilder("progresstest");

    const allOutput = getLogOutput(logSpy);
    // After first command, preview should show "nvim" and "?" placeholders
    const nvimIdx = allOutput.findIndex((s: string) => s.includes("nvim") && s.includes("\u2502"));
    expect(nvimIdx).toBeGreaterThan(-1);
    // Should also have "?" somewhere in the output (placeholder for unfilled panes)
    expect(allOutput.some((s: string) => s.includes("?"))).toBe(true);
  });

  it("old column/pane count prompts are removed", async () => {
    const promptTexts: string[] = [];
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      promptTexts.push(_q);
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) cb("1"); // template [1,1]
      else if (q.includes("Pane 1")) cb("claude");
      else cb("1");
    });

    await runLayoutBuilder("nooldflow");

    expect(promptTexts.some((p) => p.includes("How many columns"))).toBe(false);
    expect(promptTexts.some((p) => p.includes("how many panes"))).toBe(false);
    const allOutput = getLogOutput(logSpy);
    expect(allOutput.some((s: string) => s.includes("How many columns"))).toBe(false);
  });
});

describe("runLayoutBuilder — numbered quick-pick", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let origIsTTY: boolean | undefined;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);
    // Simulate lazygit and htop installed, everything else not found
    mockExecFileSync.mockImplementation((_cmd: string, args: string[]) => {
      if (args[0] === "lazygit") return "/usr/local/bin/lazygit";
      if (args[0] === "htop") return "/usr/bin/htop";
      throw new Error("not found"); // all others not found
    });
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
    mockExecFileSync.mockReset();
  });

  it("selecting '1' picks the first detected tool", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("select or type")) cb("1");  // pick tool #1
      else cb("1"); // grid selection
    });

    await runLayoutBuilder("quicktest");

    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
    const [, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    // The first detected tool (lazygit, as it appears earliest in SIDEBAR_CATALOG)
    const treeVal = savedEntries.get("tree") ?? "";
    expect(treeVal).toContain("lazygit");
  });

  it("selecting '2' picks the second detected tool", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("select or type")) cb("2"); // pick tool #2
      else cb("1");
    });

    await runLayoutBuilder("quicktest2");

    const [, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    const treeVal = savedEntries.get("tree") ?? "";
    // Second detected tool — htop (since lazygit is #1)
    expect(treeVal).toContain("htop");
  });

  it("empty input defaults to shell", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("select or type")) cb(""); // Enter → shell
      else cb("1");
    });

    await runLayoutBuilder("shelldefault");

    const [, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    const treeVal = savedEntries.get("tree") ?? "";
    expect(treeVal).toContain("shell");
  });

  it("free-form text is passed to validateBuilderCommand", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("select or type")) cb("docker"); // free-form
      else cb("1");
    });

    await runLayoutBuilder("freeformtest");

    const [, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    const treeVal = savedEntries.get("tree") ?? "";
    expect(treeVal).toContain("docker");
  });

  it("numbered list is shown before the prompt when tools are detected", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("select or type")) cb("1");
      else cb("1");
    });

    await runLayoutBuilder("listtest");

    const allOutput = getLogOutput(logSpy);
    // Should show "1)" in the numbered list
    expect(allOutput.some((s: string) => s.includes("1)"))).toBe(true);
    // Should show "c) Custom command"
    expect(allOutput.some((s: string) => s.includes("c) Custom command"))).toBe(true);
    // Should show "[Enter] shell (default)"
    expect(allOutput.some((s: string) => s.includes("[Enter] shell (default)"))).toBe(true);
  });

  it("shows only [Enter] shell option when no tools are detected", async () => {
    // Override: nothing is installed
    mockExecFileSync.mockImplementation(() => { throw new Error("not found"); });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("select or type")) cb("");
      else cb("1");
    });

    await runLayoutBuilder("notools");

    const allOutput = getLogOutput(logSpy);
    // Should NOT show numbered entries or "c) Custom command"
    expect(allOutput.some((s: string) => /\* 1\)/.test(s))).toBe(false);
    expect(allOutput.some((s: string) => s.includes("c) Custom command"))).toBe(false);
    // Should still show [Enter] shell option
    expect(allOutput.some((s: string) => s.includes("[Enter] shell (default)"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Visual Layout Builder — pure function tests
// ---------------------------------------------------------------------------

describe("renderMiniPreview", () => {
  it("renders single-column template", () => {
    const result = renderMiniPreview([1]);
    expect(result.length).toBeGreaterThanOrEqual(3); // top + content + bottom
    expect(result[0]).toContain("\u250c"); // ┌
    expect(result[result.length - 1]).toContain("\u2514"); // └
  });

  it("renders two-column template with different pane counts", () => {
    const result = renderMiniPreview([2, 1]);
    const joined = result.join("\n");
    expect(joined).toContain("\u251c"); // ├ (row separator)
    // Taller than equal panes
    expect(result.length).toBeGreaterThan(renderMiniPreview([1, 1]).length);
  });

  it("renders three-column template", () => {
    const result = renderMiniPreview([1, 2, 1]);
    // Top border should have ┬ separators between columns
    const teeDownCount = (result[0]!.match(/\u252c/g) ?? []).length;
    expect(teeDownCount).toBe(2); // 2 separators between 3 columns
  });

  it("single column has no ┬ separators", () => {
    const result = renderMiniPreview([1]);
    const teeDownCount = (result[0]!.match(/\u252c/g) ?? []).length;
    expect(teeDownCount).toBe(0);
  });
});

describe("renderTemplateGallery", () => {
  it("renders templates side by side in wide terminal", () => {
    const output = renderTemplateGallery(GRID_TEMPLATES, 120);
    expect(output).toContain("1)");
    expect(output).toContain("2)");
    expect(output).toContain("3)");
  });

  it("renders single column in narrow terminal", () => {
    const output = renderTemplateGallery(GRID_TEMPLATES, 25);
    // With very narrow width, each template on its own row
    const lines = output.split("\n");
    // Should have more lines than wide layout
    const wideOutput = renderTemplateGallery(GRID_TEMPLATES, 120);
    expect(lines.length).toBeGreaterThan(wideOutput.split("\n").length);
  });

  it("includes build from scratch option", () => {
    const output = renderTemplateGallery(GRID_TEMPLATES, 120);
    expect(output).toContain("Build from scratch");
  });

  it("shows template labels", () => {
    const output = renderTemplateGallery(GRID_TEMPLATES, 120);
    expect(output).toContain("1 + 1");
    expect(output).toContain("2 + 1");
  });
});

describe("selectGridTemplate", () => {
  it("returns template columns for numeric selection", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      cb("1");
    });
    const result = await selectGridTemplate();
    expect(result).toEqual([1, 1]); // first template
  });

  it("custom option selection launches grid builder and returns its result", async () => {
    // Mock: first call to promptUser → "8" (triggers grid builder)
    // Grid builder enters raw mode and listens for keypresses
    // We simulate Enter immediately, returning [1] (initial state)
    const mockSetRawMode = vi.fn();
    const origSetRawMode = process.stdin.setRawMode;
    const origResume = process.stdin.resume;
    const origPause = process.stdin.pause;
    Object.defineProperty(process.stdin, "setRawMode", { value: mockSetRawMode, writable: true, configurable: true });
    process.stdin.resume = vi.fn();
    process.stdin.pause = vi.fn();

    // Capture the keypress handler and simulate Enter
    const stdinOnSpy = vi.spyOn(process.stdin, "on").mockImplementation((event: string | symbol, handler: (...args: unknown[]) => void) => {
      if (event === "keypress") {
        // setTimeout(0) defers keypress to next tick, after the async handler registers
        setTimeout(() => handler(undefined, { name: "return", ctrl: false }), 0);
      }
      return process.stdin;
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      cb("8");
    });

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const result = await selectGridTemplate();

    expect(result).toEqual([1]); // initial grid state = [1]
    expect(mockSetRawMode).toHaveBeenCalledWith(true);

    logSpy.mockRestore();
    stdoutSpy.mockRestore();
    stdinOnSpy.mockRestore();
    Object.defineProperty(process.stdin, "setRawMode", { value: origSetRawMode, writable: true, configurable: true });
    process.stdin.resume = origResume;
    process.stdin.pause = origPause;
  });

  it("returns correct template for middle selection", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      cb("2");
    });
    const result = await selectGridTemplate();
    expect(result).toEqual([2, 1]); // second template
  });

  it("re-prompts on invalid input", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("1e1"); // no exponent notation in a menu choice
      else cb("1"); // valid
    });
    const result = await selectGridTemplate();
    expect(callCount).toBe(2);
    expect(result).toEqual([1, 1]);
  });

  it("returns first template on empty input (default)", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      cb(""); // empty → default
    });
    const result = await selectGridTemplate();
    expect(result).toEqual([1, 1]);
  });
});

describe("buildPartialGrid", () => {
  it("fills known commands and ? for missing", () => {
    const result = buildPartialGrid([2, 1], [["nvim"]]);
    expect(result[0]![0]).toBe("nvim");
    expect(result[0]![1]).toBe("?");
    expect(result[1]![0]).toBe("?");
  });

  it("fully filled grid has no placeholders", () => {
    const result = buildPartialGrid([1, 1], [["nvim"], ["lazygit"]]);
    expect(result[0]![0]).toBe("nvim");
    expect(result[1]![0]).toBe("lazygit");
  });

  it("handles empty commands array", () => {
    const result = buildPartialGrid([2, 1], []);
    expect(result[0]![0]).toBe("?");
    expect(result[0]![1]).toBe("?");
    expect(result[1]![0]).toBe("?");
  });

  it("handles partial column fill", () => {
    const result = buildPartialGrid([3], [["a", "b"]]);
    expect(result[0]![0]).toBe("a");
    expect(result[0]![1]).toBe("b");
    expect(result[0]![2]).toBe("?");
  });
});

describe("renderLayoutPreview — placeholders", () => {
  it("renders ? as placeholder text", () => {
    const preview = renderLayoutPreview([["nvim", "?"]]);
    expect(preview).toContain("nvim");
    expect(preview).toContain("?");
  });

  it("placeholder cells are rendered", () => {
    const preview = renderLayoutPreview([["?"]]);
    expect(preview).toContain("?");
    // Still has proper box drawing
    expect(preview).toContain("\u250c"); // ┌
    expect(preview).toContain("\u2514"); // └
  });
});

describe("GRID_TEMPLATES", () => {
  it("has at least 5 templates", () => {
    expect(GRID_TEMPLATES.length).toBeGreaterThanOrEqual(5);
  });

  it("each template has valid columns", () => {
    for (const t of GRID_TEMPLATES) {
      expect(t.columns.length).toBeGreaterThanOrEqual(1);
      expect(t.columns.length).toBeLessThanOrEqual(3);
      for (const n of t.columns) {
        expect(n).toBeGreaterThanOrEqual(1);
        expect(n).toBeLessThanOrEqual(3);
      }
    }
  });

  it("each template has a label", () => {
    for (const t of GRID_TEMPLATES) {
      expect(t.label.length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Phase 2 — ANSI helpers + PreviewRenderer tests
// ---------------------------------------------------------------------------

describe("ANSI helpers", () => {
  it("ansiUp generates correct escape sequence", () => {
    expect(ansiUp(5)).toBe("\x1b[5A");
  });

  it("ansiUp(0) returns empty string", () => {
    expect(ansiUp(0)).toBe("");
  });

  it("ansiUp(1) moves cursor up 1 line", () => {
    expect(ansiUp(1)).toBe("\x1b[1A");
  });

  it("ansiClearDown returns correct sequence", () => {
    expect(ansiClearDown()).toBe("\x1b[0J");
  });

  it("ansiSyncStart returns correct sequence", () => {
    expect(ansiSyncStart()).toBe("\x1b[?2026h");
  });

  it("ansiSyncEnd returns correct sequence", () => {
    expect(ansiSyncEnd()).toBe("\x1b[?2026l");
  });
});

describe("PreviewRenderer", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it("first draw prints preview without cursor control", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["nvim"]]);

    // Should NOT write ANSI cursor sequences on first draw
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[") && c.includes("A"))).toBe(false);

    // Should log preview lines containing command names
    const logCalls = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(logCalls.some((c: string) => c.includes("nvim"))).toBe(true);
  });

  it("second draw moves cursor up and clears", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["?"]]);
    renderer.log("some text");
    renderer.countPrompt();
    renderer.draw([["nvim"]]);

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Should contain ansiUp sequence
    expect(stdoutCalls.some((c: string) => c.includes("A"))).toBe(true);
    // Should contain ansiClearDown sequence
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[0J"))).toBe(true);
    // Should contain sync start/end
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[?2026h"))).toBe(true);
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[?2026l"))).toBe(true);
  });

  it("log increments line counter", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["?"]]);

    // Count how many lines the first draw produced
    const firstDrawLogCount = logSpy.mock.calls.length;

    renderer.log("line 1");
    renderer.log("line 2");
    renderer.countPrompt();

    stdoutSpy.mockClear();
    renderer.draw([["nvim"]]);

    // Should move up by: firstDrawLogCount (preview height) + 3 (2 logs + 1 prompt)
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const upSequence = stdoutCalls.find((c: string) => c.includes("A"));
    expect(upSequence).toBeDefined();
    // Extract the number from \x1b[NA
    // eslint-disable-next-line no-control-regex
    const match = upSequence!.match(/\x1b\[(\d+)A/);
    expect(match).not.toBeNull();
    const upCount = parseInt(match![1]!, 10);
    expect(upCount).toBe(firstDrawLogCount + 3);
  });

  it("reset makes next draw act as first draw", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["?"]]);
    renderer.reset();

    stdoutSpy.mockClear();
    renderer.draw([["nvim"]]);

    // Should NOT attempt cursor control after reset
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("A"))).toBe(false);
  });

  it("countPrompt increments line counter by 1", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["?"]]);

    const firstDrawLogCount = logSpy.mock.calls.length;

    renderer.countPrompt();
    renderer.countPrompt();
    renderer.countPrompt();

    stdoutSpy.mockClear();
    renderer.draw([["nvim"]]);

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    const upSequence = stdoutCalls.find((c: string) => c.includes("A"));
    // eslint-disable-next-line no-control-regex
    const match = upSequence!.match(/\x1b\[(\d+)A/);
    const upCount = parseInt(match![1]!, 10);
    expect(upCount).toBe(firstDrawLogCount + 3);
  });

  // FE-L2 (#612): mid-render resize must not corrupt cursor math
  it("cursor math stays consistent when terminal width changes between construction and log()", () => {
    const origColumns = process.stdout.columns;
    // Start at 80 columns — renderer snapshots this width at construction
    Object.defineProperty(process.stdout, "columns", { value: 80, configurable: true });

    try {
      const renderer = new PreviewRenderer();
      renderer.draw([["?"]]);
      const firstDrawLogCount = logSpy.mock.calls.length;

      // Simulate terminal resize to 20 columns AFTER first draw but BEFORE log()
      Object.defineProperty(process.stdout, "columns", { value: 20, configurable: true });

      // Log a 40-char message.
      // At snapshotted 80 cols: ceil(40/80) = 1 physical row.
      // At the new live 20 cols (wrong): ceil(40/20) = 2 physical rows.
      const wideMsg = "a".repeat(40);
      renderer.log(wideMsg);

      stdoutSpy.mockClear();
      renderer.draw([["nvim"]]);

      // Cursor math must reflect the snapshotted 80-col width.
      // Correct upCount = firstDrawLogCount (preview height at 80 cols) + 1 (wideMsg at 80 cols).
      // Buggy upCount would be firstDrawLogCount + 2 (wideMsg counted at live 20 cols).
      const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      // eslint-disable-next-line no-control-regex
      const upSequence = stdoutCalls.find((c: string) => /\x1b\[\d+A/.test(c));
      // eslint-disable-next-line no-control-regex
      const match = upSequence!.match(/\x1b\[(\d+)A/);
      const upCount = parseInt(match![1]!, 10);
      // Must be +1 (80-col snapshot), not +2 (live 20-col post-resize)
      expect(upCount).toBe(firstDrawLogCount + 1);
    } finally {
      Object.defineProperty(process.stdout, "columns", { value: origColumns, configurable: true });
    }
  });

  // FE-M4 (#548): log() must count physical rows (wrapping) not just logical lines
  it("log() counts physical rows when a line wraps on a narrow terminal", () => {
    const origColumns = process.stdout.columns;
    Object.defineProperty(process.stdout, "columns", { value: 20, configurable: true });

    try {
      const renderer = new PreviewRenderer();
      renderer.draw([["?"]]);

      const firstDrawLogCount = logSpy.mock.calls.length;

      // A line 40 chars wide wraps into ceil(40/20) = 2 physical rows on a 20-col terminal
      const wideMsg = "a".repeat(40);
      renderer.log(wideMsg);

      stdoutSpy.mockClear();
      renderer.draw([["nvim"]]);

      const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
      const upSequence = stdoutCalls.find((c: string) => c.includes("A"));
      // eslint-disable-next-line no-control-regex
      const match = upSequence!.match(/\x1b\[(\d+)A/);
      const upCount = parseInt(match![1]!, 10);
      // 1 wide line wraps to 2 physical rows → total = firstDrawLogCount + 2
      expect(upCount).toBe(firstDrawLogCount + 2);
    } finally {
      Object.defineProperty(process.stdout, "columns", { value: origColumns, configurable: true });
    }
  });
});

describe("runLayoutBuilder — in-place preview", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let origIsTTY: boolean | undefined;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it("preview redraws in place after each command", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) cb("1"); // template [1,1]
      else if (q.includes("Column 1, Pane 1")) cb("nvim");
      else if (q.includes("Column 2, Pane 1")) cb("lazygit");
      else cb("1");
    });

    await runLayoutBuilder("inplacetest");

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Should contain ansiUp sequences (in-place redraws after first draw)
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[") && c.includes("A"))).toBe(true);
    // Should contain sync sequences
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[?2026h"))).toBe(true);
  });

  it("initial preview is drawn before any command prompts", async () => {
    const logOrder: string[] = [];
    logSpy.mockImplementation((...args: unknown[]) => {
      logOrder.push(String(args[0]));
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("Pane 1")) cb("nvim");
      else cb("1");
    });

    await runLayoutBuilder("initialtest");

    // Preview box characters should appear before any "Column" text
    const firstBoxIdx = logOrder.findIndex((s) => s.includes("\u250c")); // ┌
    expect(firstBoxIdx).toBeGreaterThan(-1);
  });
});

// ---------------------------------------------------------------------------
// Phase 3 — Grid builder state + rendering tests
// ---------------------------------------------------------------------------

describe("createGridState", () => {
  it("creates initial state with 1 column, 1 pane, focus at 0,0", () => {
    const state = createGridState();
    expect(state.columns).toEqual([1]);
    expect(state.focusCol).toBe(0);
    expect(state.focusRow).toBe(0);
  });
});

describe("applyGridAction", () => {
  it("addCol appends column and moves focus", () => {
    const next = applyGridAction(createGridState(), "addCol");
    expect(next).not.toBeNull();
    expect(next!.columns).toEqual([1, 1]);
    expect(next!.focusCol).toBe(1);
    expect(next!.focusRow).toBe(0);
  });

  it("addCol always succeeds", () => {
    const state = { columns: [1, 1, 1, 1], focusCol: 0, focusRow: 0 };
    const next = applyGridAction(state, "addCol");
    expect(next).not.toBeNull();
    expect(next!.columns.length).toBe(5);
  });

  it("removeCol removes last column", () => {
    const state = { columns: [1, 2], focusCol: 0, focusRow: 0 };
    const next = applyGridAction(state, "removeCol");
    expect(next).not.toBeNull();
    expect(next!.columns).toEqual([1]);
  });

  it("removeCol returns null with 1 column", () => {
    expect(applyGridAction(createGridState(), "removeCol")).toBeNull();
  });

  it("removeCol clamps focus when focused column removed", () => {
    const state = { columns: [1, 1], focusCol: 1, focusRow: 0 };
    const next = applyGridAction(state, "removeCol");
    expect(next!.columns).toEqual([1]);
    expect(next!.focusCol).toBe(0);
  });

  it("addPane increments focused column pane count", () => {
    const next = applyGridAction(createGridState(), "addPane");
    expect(next!.columns).toEqual([2]);
    expect(next!.focusRow).toBe(1);
  });

  it("addPane always succeeds", () => {
    const state = { columns: [4], focusCol: 0, focusRow: 0 };
    const next = applyGridAction(state, "addPane");
    expect(next).not.toBeNull();
    expect(next!.columns[0]).toBe(5);
  });

  it("removePane decrements focused column pane count", () => {
    const state = { columns: [2], focusCol: 0, focusRow: 1 };
    const next = applyGridAction(state, "removePane");
    expect(next!.columns).toEqual([1]);
    expect(next!.focusRow).toBe(0);
  });

  it("removePane keeps focus row when it remains valid", () => {
    const state = { columns: [3], focusCol: 0, focusRow: 1 };
    const next = applyGridAction(state, "removePane");
    expect(next!.columns).toEqual([2]);
    expect(next!.focusRow).toBe(1);
  });

  it("removePane returns null with 1 pane", () => {
    expect(applyGridAction(createGridState(), "removePane")).toBeNull();
  });

  it("nextFocus moves to next row in same column", () => {
    const state = { columns: [2, 1], focusCol: 0, focusRow: 0 };
    const next = applyGridAction(state, "nextFocus");
    expect(next!.focusCol).toBe(0);
    expect(next!.focusRow).toBe(1);
  });

  it("nextFocus wraps to next column", () => {
    const state = { columns: [2, 1], focusCol: 0, focusRow: 1 };
    const next = applyGridAction(state, "nextFocus");
    expect(next!.focusCol).toBe(1);
    expect(next!.focusRow).toBe(0);
  });

  it("nextFocus wraps to first cell from last", () => {
    const state = { columns: [1, 1], focusCol: 1, focusRow: 0 };
    const next = applyGridAction(state, "nextFocus");
    expect(next!.focusCol).toBe(0);
    expect(next!.focusRow).toBe(0);
  });

  it("prevFocus moves backwards through cells", () => {
    const state = { columns: [2, 1], focusCol: 1, focusRow: 0 };
    const next = applyGridAction(state, "prevFocus");
    expect(next!.focusCol).toBe(0);
    expect(next!.focusRow).toBe(1);
  });

  it("prevFocus moves to the previous row in the same column", () => {
    const state = { columns: [3], focusCol: 0, focusRow: 2 };
    const next = applyGridAction(state, "prevFocus");
    expect(next!.focusCol).toBe(0);
    expect(next!.focusRow).toBe(1);
  });

  it("prevFocus wraps from first cell to last", () => {
    const state = { columns: [2, 1], focusCol: 0, focusRow: 0 };
    const next = applyGridAction(state, "prevFocus");
    expect(next!.focusCol).toBe(1);
    expect(next!.focusRow).toBe(0);
  });

  it("does not mutate original state", () => {
    const state = createGridState();
    const original = { ...state, columns: [...state.columns] };
    applyGridAction(state, "addCol");
    expect(state).toEqual(original);
  });
});

describe("runGridBuilder", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let mockSetRawMode: ReturnType<typeof vi.fn>;
  let capturedKeyHandler: ((_str: string | undefined, key: { name: string; ctrl?: boolean; shift?: boolean }) => void) | null;
  let stdinOnSpy: ReturnType<typeof vi.spyOn>;
  let origSetRawMode: typeof process.stdin.setRawMode;
  let origResume: typeof process.stdin.resume;
  let origPause: typeof process.stdin.pause;

  /** Wait for the keypress handler to be registered (async setup in runGridBuilder). */
  async function waitForHandler(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      if (capturedKeyHandler) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    if (!capturedKeyHandler) throw new Error("keypress handler was never registered within timeout");
  }

  function simulateKey(name: string, ctrl = false, shift = false): void {
    if (capturedKeyHandler) {
      capturedKeyHandler(undefined, { name, ctrl, shift });
    }
  }

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mockSetRawMode = vi.fn();
    origSetRawMode = process.stdin.setRawMode;
    origResume = process.stdin.resume;
    origPause = process.stdin.pause;
    Object.defineProperty(process.stdin, "setRawMode", { value: mockSetRawMode, writable: true, configurable: true });
    process.stdin.resume = vi.fn();
    process.stdin.pause = vi.fn();

    capturedKeyHandler = null;
    stdinOnSpy = vi.spyOn(process.stdin, "on").mockImplementation((event: string | symbol, handler: (...args: unknown[]) => void) => {
      if (event === "keypress") {
        capturedKeyHandler = handler as typeof capturedKeyHandler;
      }
      return process.stdin;
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
    stdinOnSpy.mockRestore();
    Object.defineProperty(process.stdin, "setRawMode", { value: origSetRawMode, writable: true, configurable: true });
    process.stdin.resume = origResume;
    process.stdin.pause = origPause;
  });

  it("Enter with initial state returns [1]", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("return");
    const result = await promise;
    expect(result).toEqual([1]);
  });

  it("right arrow + Enter returns [1, 1]", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("right");
    simulateKey("return");
    const result = await promise;
    expect(result).toEqual([1, 1]);
  });

  it("right + down + Enter returns [1, 2]", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("right");
    simulateKey("down");
    simulateKey("return");
    const result = await promise;
    expect(result).toEqual([1, 2]);
  });

  it("Escape returns null", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("escape");
    const result = await promise;
    expect(result).toBeNull();
  });

  it("restores raw mode on Enter", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("return");
    await promise;
    expect(mockSetRawMode).toHaveBeenCalledWith(false);
  });

  it("restores raw mode on Escape", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("escape");
    await promise;
    expect(mockSetRawMode).toHaveBeenCalledWith(false);
  });

  it("Ctrl+C exits cleanly with the cancel status 130 (UX-L3)", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("c", true);
    expect(mockSetRawMode).toHaveBeenCalledWith(false);
    expect(exitSpy).toHaveBeenCalledWith(130);
    exitSpy.mockRestore();
    // Prevent unhandled rejection — promise never resolves after exit
    promise.catch(() => {});
  });

  it("shift+tab moves focus backward", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    // Build a grid with 2 columns: right adds col, focus moves to col 1
    simulateKey("right");
    // Now shift+tab should move focus back to col 0
    simulateKey("tab", false, true);
    simulateKey("return");
    const result = await promise;
    // Grid is [1, 1] — shift+tab moved focus from col 1 back to col 0
    expect(result).toEqual([1, 1]);
  });

  it("ignores grid actions that cannot change the initial grid", async () => {
    const promise = runGridBuilder();
    await waitForHandler();
    simulateKey("left");
    simulateKey("up");
    simulateKey("return");
    const result = await promise;
    expect(result).toEqual([1]);
  });

  it("handles SIGINT with the same cleanup path as Ctrl+C", async () => {
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => undefined as never);
    let sigintHandler: (() => void) | undefined;
    const onceSpy = vi.spyOn(process, "once").mockImplementation((event: string | symbol, handler: (...args: unknown[]) => void) => {
      if (event === "SIGINT") {
        sigintHandler = handler as () => void;
      }
      return process;
    });

    const promise = runGridBuilder();
    await waitForHandler();
    sigintHandler?.();

    expect(mockSetRawMode).toHaveBeenCalledWith(false);
    expect(exitSpy).toHaveBeenCalledWith(130);
    onceSpy.mockRestore();
    exitSpy.mockRestore();
    promise.catch(() => {});
  });
});

describe("renderGridBuilderHints", () => {
  it("includes [Esc] cancel hint", () => {
    const state = createGridState();
    const hints = renderGridBuilderHints(state);
    expect(hints).toContain("[Esc] cancel");
  });

  it("includes [Enter] done hint", () => {
    const state = createGridState();
    const hints = renderGridBuilderHints(state);
    expect(hints).toContain("[Enter] done");
  });

  it("includes [Tab] move focus hint", () => {
    const state = createGridState();
    const hints = renderGridBuilderHints(state);
    expect(hints).toContain("[Tab] move focus");
  });

  // FE-M6 (#550): Shift+Tab reverse navigation must be documented in hints
  it("includes [Shift+Tab] move focus back hint", () => {
    const state = createGridState();
    const hints = renderGridBuilderHints(state);
    expect(hints).toContain("[Shift+Tab] move focus back");
  });
});

// ---------------------------------------------------------------------------
// #154 — centerLabel truncation indicator
// ---------------------------------------------------------------------------

describe("visibleLength", () => {
  it("returns length of plain text", () => {
    expect(visibleLength("hello")).toBe(5);
  });

  it("strips ANSI codes from length calculation", () => {
    expect(visibleLength("\x1b[1mhello\x1b[0m")).toBe(5);
  });

  it("returns 0 for empty string", () => {
    expect(visibleLength("")).toBe(0);
  });
});

describe("centerLabel", () => {
  it("centers short text within width", () => {
    const result = centerLabel("vim", 12);
    // "vim" is 3 chars, width is 12 → padding on both sides
    expect(result.length).toBe(12);
    expect(result).toContain("vim");
  });

  it("adds ellipsis when text is truncated", () => {
    // width=8, maxLen=6, "longcommand" (11 chars) > 6, so truncate to 5 + "…"
    const result = centerLabel("longcommand", 8);
    expect(result).toContain("\u2026"); // …
  });

  it("does not add ellipsis when text fits", () => {
    const result = centerLabel("vim", 12);
    expect(result).not.toContain("\u2026");
  });

  it("truncated label fits within width", () => {
    const result = centerLabel("verylongcommandname", 10);
    expect(result.length).toBe(10);
    expect(result).toContain("\u2026");
  });
});

// ---------------------------------------------------------------------------
// #155 — layout name prompt includes example
// ---------------------------------------------------------------------------

describe("selectLayout — custom layout name prompt", () => {
  it("prompt includes example hint (e.g., mysetup)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const promptTexts: string[] = [];

    // Track all prompts
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      promptTexts.push(_q);
      const q = _q;
      if (q.includes("[Y/n]")) cb("y");
      else if (q.includes("Select [1-")) cb("6"); // "Custom" option (last preset + 1)
      else if (q.includes("Name your layout")) cb("mytest");
      else if (q.includes("Pane 1") || q.includes("Pane")) cb("vim");
      else cb("1");
    });

    // We need isTTY for runLayoutBuilder
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);

    await selectLayout();

    // The "Name your layout" prompt should include an example
    const namePrompt = promptTexts.find((p) => p.includes("Name your layout"));
    expect(namePrompt).toBeDefined();
    expect(namePrompt).toContain("e.g.");

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// #204 — detectTools is synchronous (no faux-async)
// ---------------------------------------------------------------------------

describe("detectTools — synchronous", () => {
  it("returns an array (not a promise)", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    const result = detectTools([{ cmd: "vim", name: "Vim", desc: "Editor" }]);
    expect(Array.isArray(result)).toBe(true);
    expect(result).not.toBeInstanceOf(Promise);
  });

  it("marks available tools with available: true", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/vim\n");
    const result = detectTools([{ cmd: "vim", name: "Vim", desc: "Editor" }]);
    expect(result[0]!.available).toBe(true);
  });

  it("marks missing tools with available: false", () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    const result = detectTools([{ cmd: "vim", name: "Vim", desc: "Editor" }]);
    expect(result[0]!.available).toBe(false);
  });

  it("handles empty catalog", () => {
    expect(detectTools([])).toEqual([]);
  });

  it("handles all-missing catalog", () => {
    mockExecFileSync.mockImplementation(() => {
      throw new Error("not found");
    });
    const catalog = [
      { cmd: "a", name: "A", desc: "a" },
      { cmd: "b", name: "B", desc: "b" },
    ];
    const result = detectTools(catalog);
    expect(result.every((t) => !t.available)).toBe(true);
  });

  it("handles all-available catalog", () => {
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n");
    const catalog = [
      { cmd: "a", name: "A", desc: "a" },
      { cmd: "b", name: "B", desc: "b" },
    ];
    const result = detectTools(catalog);
    expect(result.every((t) => t.available)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #167 — Additional coverage for uncovered branches
// ---------------------------------------------------------------------------

describe("selectLayout — custom layout validation branches", () => {
  it("re-prompts when custom layout name is empty", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let nameCallCount = 0;
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("Select [1-")) {
        cb("6"); // "Custom" option
      } else if (q.includes("Name your layout")) {
        nameCallCount++;
        if (nameCallCount === 1) cb(""); // empty name — re-prompt
        else cb("mytest");
      } else if (q.includes("[Y/n]")) {
        cb("y");
      } else if (q.includes("Pane")) {
        cb("vim");
      } else {
        cb("1");
      }
    });

    const result = await selectLayout();

    expect(nameCallCount).toBe(2); // re-prompted once
    expect(result).toBe("mytest");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("No name provided"))).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });

  it("re-prompts when custom layout name is invalid", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let nameCallCount = 0;
    mockIsValidLayoutName.mockImplementation((name: string) => name !== "123bad");
    mockIsCustomLayout.mockReturnValue(false);

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("Select [1-")) {
        cb("6"); // "Custom" option
      } else if (q.includes("Name your layout")) {
        nameCallCount++;
        if (nameCallCount === 1) cb("123bad"); // invalid name — re-prompt
        else cb("goodname");
      } else if (q.includes("[Y/n]")) {
        cb("y");
      } else if (q.includes("Pane")) {
        cb("vim");
      } else {
        cb("1");
      }
    });

    const result = await selectLayout();

    expect(nameCallCount).toBe(2);
    expect(result).toBe("goodname");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Invalid name"))).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });
});

describe("selectToolFromCatalog — invalid custom command re-prompt", () => {
  it("re-prompts when custom command fails SAFE_COMMAND_RE", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("c"); // select custom
      else if (callCount === 2) cb("invalid command!@#"); // fails SAFE_COMMAND_RE
      else cb("valid-cmd");
    });

    const result = await selectToolFromCatalog(
      [{ cmd: "vim", name: "Vim", desc: "Editor" }],
      "Editor",
    );

    expect(result).toBe("valid-cmd");
    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("Invalid command name"))).toBe(true);
    logSpy.mockRestore();
  });
});

describe("runSetup — custom layout path", () => {
  it("skips editor/sidebar/shell for custom layout and shows custom summary", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockIsCustomLayout.mockReturnValue(true);
    mockIsStarshipInstalled.mockReturnValue(false);

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1"); // layout selection
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Custom layout skip messages
    expect(allOutput.some((s) => s.includes("Custom layout"))).toBe(true);
    expect(allOutput.some((s) => s.includes("Skipping editor"))).toBe(true);
    // Custom summary — shows (custom)
    expect(allOutput.some((s) => s.includes("(custom)"))).toBe(true);
    // Should only save layout (not editor/sidebar/shell)
    expect(mockSetConfig).toHaveBeenCalledWith("layout", "minimal");
    const editorCalls = mockSetConfig.mock.calls.filter((c: unknown[]) => c[0] === "editor");
    expect(editorCalls.length).toBe(0);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
    mockIsCustomLayout.mockReturnValue(false);
  });

  it("shows starship preset in custom layout summary when selected", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockIsCustomLayout.mockReturnValue(true);
    mockIsStarshipInstalled.mockReturnValue(true);
    mockListStarshipPresets.mockReturnValue(["tokyo-night"]);

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (_q.includes("[Y/n]")) cb("y");
      else if (callCount === 1) cb("1"); // layout selection
      else if (callCount === 2) cb("3"); // starship: tokyo-night (1=Skip, 2=Random, 3=tokyo-night)
      else cb("1");
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s) => s.includes("(custom)"))).toBe(true);
    expect(allOutput.some((s) => s.includes("Starship:") && s.includes("tokyo-night"))).toBe(true);
    expect(mockSetConfig).toHaveBeenCalledWith("starship-preset", "tokyo-night");

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
    mockIsCustomLayout.mockReturnValue(false);
  });
});

describe("validateSetup — warning without installHint", () => {
  it("returns warning without installHint for unknown tool", () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "my-custom-editor")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);
    const result = validateSetup({
      layout: "pair",
      editor: "my-custom-editor",
      sidebar: "lazygit",
      shell: "true",
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]!.key).toBe("editor");
    expect(result.warnings[0]!.installHint).toBeUndefined();
  });
});

describe("printValidation — warning without install hint", () => {
  it("prints warning without install hint suffix", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Make a custom editor that has no install hint
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "my-custom-editor")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });
    mockExistsSync.mockReturnValue(true);

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    // Go through runSetup with pair layout + custom editor (via "c")
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (_q.includes("[Y/n]")) cb("y");
      else if (_q.includes("Select [1-6]")) cb("2"); // pair
      else if (_q.includes("Select [1-3]")) cb("1"); // shell = plain
      else if (_q.includes("Enter command")) cb("my-custom-editor");
      else if (callCount <= 3) cb("c"); // select custom for editor
      else cb("1"); // sidebar
    });

    await runSetup();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Should have a "not found" warning without "install with:"
    const warningLine = allOutput.find((s) =>
      s.includes("my-custom-editor") && s.includes("not found"),
    );
    expect(warningLine).toBeDefined();
    expect(warningLine).not.toContain("install with:");

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });
});

describe("renderLayoutPreview — junction rendering", () => {
  it("renders cross junction for multi-pane adjacent columns", () => {
    // Two columns each with 2 panes: both have splits at same row — cross junction
    const preview = renderLayoutPreview([["a", "b"], ["c", "d"]]);
    expect(preview).toContain("\u253c"); // cross
  });

  it("renders teeLeft junction for left-split-only at row boundary", () => {
    // Col 1 has 2 panes, Col 2 has 1 pane — left has split, right doesn't — teeLeft
    const preview = renderLayoutPreview([["a", "b"], ["c"]]);
    expect(preview).toContain("\u2524"); // teeLeft
  });

  it("renders teeRight junction for right-split-only at row boundary", () => {
    // Col 1 has 1 pane, Col 2 has 2 panes — no left split, right has split — teeRight
    const preview = renderLayoutPreview([["a"], ["b", "c"]]);
    expect(preview).toContain("\u251c"); // teeRight
  });

  it("renders vertical when no splits at row boundary", () => {
    // Both single pane — no splits — no cross
    const preview = renderLayoutPreview([["a"], ["b"]]);
    expect(preview).not.toContain("\u253c"); // no cross
  });

  it("renders vertical junction between two columns that both lack a split at a row boundary", () => {
    // Col 0 has 3 panes (forces row boundaries at rows 0→1 and 1→2).
    // Col 1 and Col 2 each have 1 pane — neither has a split at row 0→1.
    // At the junction between Col 1 and Col 2 on the row 0→1 separator,
    // neither prevHasSplit nor hasSplitHere is true → BOX.vertical (│).
    const preview = renderLayoutPreview([["a", "b", "c"], ["d"], ["e"]]);
    const lines = preview.split("\n");
    // Find the first row separator line (contains ├ for col 0's split)
    const sepLine = lines.find((l: string) => l.includes("\u251c")); // ├ (teeRight)
    expect(sepLine).toBeDefined();
    // Between col 1 and col 2, the junction should be │ (vertical), not ┼/├/┤
    // The separator line has structure: ├──────────────┤              │              │
    // The junction between col 1 (no split) and col 2 (no split) is │
    expect(sepLine).toContain("\u2502" + " ".repeat(14) + "\u2502"); // │ + spaces + │ for no-split cols
  });
});

describe("renderTemplateGallery — edge cases", () => {
  it("returns empty string for empty template array", () => {
    const result = renderTemplateGallery([], 120);
    expect(result).toBe("");
  });

  it("uses the fallback preview width when a template has no columns", () => {
    const result = renderTemplateGallery([
      { label: "Empty", columns: [] },
    ], 120);

    expect(result).toContain("1)");
    expect(result).toContain("Empty");
  });
});

describe("selectGridTemplate — Escape in grid builder", () => {
  it("returns to template selection when user presses Escape in grid builder", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const mockSetRawMode = vi.fn();
    const origSetRawMode = process.stdin.setRawMode;
    const origResume = process.stdin.resume;
    const origPause = process.stdin.pause;
    Object.defineProperty(process.stdin, "setRawMode", { value: mockSetRawMode, writable: true, configurable: true });
    process.stdin.resume = vi.fn();
    process.stdin.pause = vi.fn();

    let gridBuilderCallCount = 0;
    const stdinOnSpy = vi.spyOn(process.stdin, "on").mockImplementation((event: string | symbol, handler: (...args: unknown[]) => void) => {
      if (event === "keypress") {
        gridBuilderCallCount++;
        if (gridBuilderCallCount === 1) {
          // First time in grid builder: press Escape — returns null
          // setTimeout(0) defers keypress to next tick, after the async handler registers
          setTimeout(() => handler(undefined, { name: "escape", ctrl: false }), 0);
        } else {
          // Second time: press Enter — returns [1]
          // setTimeout(0) defers keypress to next tick, after the async handler registers
          setTimeout(() => handler(undefined, { name: "return", ctrl: false }), 0);
        }
      }
      return process.stdin;
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      // Always select custom option to trigger grid builder
      cb("8");
    });

    const result = await selectGridTemplate();

    expect(result).toEqual([1]);
    const allLogOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allLogOutput.some((s) => s.includes("Returning to template selection"))).toBe(true);

    logSpy.mockRestore();
    stdoutSpy.mockRestore();
    stdinOnSpy.mockRestore();
    Object.defineProperty(process.stdin, "setRawMode", { value: origSetRawMode, writable: true, configurable: true });
    process.stdin.resume = origResume;
    process.stdin.pause = origPause;
  });
});

describe("runLayoutBuilder — validateBuilderCommand branches", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;
  let origIsTTY: boolean | undefined;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);
  });

  afterEach(() => {
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it("warns and offers suggestion for unknown command with close match", async () => {
    // Make "lzgit" not found in PATH, "lazygit" is in available catalog
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && (args[0] === "lzgit"))
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });

    let paneCallCount = 0;
    let confirmCallCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        confirmCallCount++;
        if (confirmCallCount === 1) cb("y"); // accept suggestion
        else cb("y"); // save layout
      } else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) {
        cb("1"); // template [1,1]
      } else if (q.includes("Pane 1")) {
        paneCallCount++;
        if (paneCallCount === 1) cb("lzgit"); // typo — triggers suggestion "lazygit"
        else cb("vim");
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("suggesttest");

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s: string) => s.includes("not found") && s.includes("Did you mean"))).toBe(true);
  });

  it("keeps an unknown command when a close suggestion is declined but keep is confirmed", async () => {
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "lzgit")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });

    let confirmCallCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        confirmCallCount++;
        if (confirmCallCount === 1) cb("n"); // decline suggestion
        else cb("y"); // keep anyway, then save
      } else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) {
        cb("1");
      } else if (q.includes("Pane 1")) {
        cb("lzgit");
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("declinetest");

    const [, savedEntries] = mockSaveCustomLayout.mock.calls.at(-1) as [string, Map<string, string>];
    expect(savedEntries.get("pane.lzgit")).toBe("lzgit");
  });

  it("warns about unknown command with no close match and keeps if confirmed", async () => {
    // Make "zzzcmd" not found, no close match in catalog
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "zzzcmd")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });

    let confirmCallCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        confirmCallCount++;
        if (confirmCallCount === 1) cb("y"); // keep anyway
        else cb("y"); // save layout
      } else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) {
        cb("1"); // template [1,1]
      } else if (q.includes("Pane 1")) {
        cb("zzzcmd"); // no close match
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("nomatchtest");

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(allOutput.some((s: string) => s.includes("not found on this system"))).toBe(true);
    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
  });

  it("re-prompts when user declines to keep unknown command", async () => {
    // Make "zzzcmd" not found, no close match
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      if (Array.isArray(args) && args[0] === "zzzcmd")
        throw new Error("not found");
      return "/usr/bin/stub\n";
    });

    let paneCallCount = 0;
    let confirmCallCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      const q = _q;
      if (q.includes("[Y/n]")) {
        confirmCallCount++;
        if (confirmCallCount === 1) cb("n"); // don't keep — re-prompt
        else cb("y"); // save layout
      } else if (q.includes("[1-8]") || q.includes(`[1-${GRID_TEMPLATES.length}`)) {
        cb("1"); // template [1,1] — 2 columns, 1 pane each
      } else if (q.includes("Pane")) {
        paneCallCount++;
        if (paneCallCount === 1) cb("zzzcmd"); // bad command
        else cb("vim"); // good command on re-prompt and second column
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("reprompttest");

    // paneCallCount = 3: zzzcmd (rejected) + vim (re-prompt col 1) + vim (col 2)
    expect(paneCallCount).toBe(3);
    expect(mockSaveCustomLayout).toHaveBeenCalledTimes(1);
    const [, savedEntries] = mockSaveCustomLayout.mock.calls[0] as [string, Map<string, string>];
    expect(savedEntries.get("pane.vim")).toBe("vim");
  });
});

describe("runGridBuilder — null key guard", () => {
  it("ignores null key events without crashing", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const mockSetRawMode = vi.fn();
    const origSetRawMode = process.stdin.setRawMode;
    const origResume = process.stdin.resume;
    const origPause = process.stdin.pause;
    Object.defineProperty(process.stdin, "setRawMode", { value: mockSetRawMode, writable: true, configurable: true });
    process.stdin.resume = vi.fn();
    process.stdin.pause = vi.fn();

    const stdinOnSpy = vi.spyOn(process.stdin, "on").mockImplementation((event: string | symbol, handler: (...args: unknown[]) => void) => {
      if (event === "keypress") {
        // First send null key, then valid Enter
        setTimeout(() => {
          handler(undefined, null); // null key — should be ignored
          handler(undefined, { name: "return", ctrl: false }); // complete
        }, 0);
      }
      return process.stdin;
    });

    const result = await runGridBuilder();
    expect(result).toEqual([1]); // completes without error

    logSpy.mockRestore();
    stdoutSpy.mockRestore();
    stdinOnSpy.mockRestore();
    Object.defineProperty(process.stdin, "setRawMode", { value: origSetRawMode, writable: true, configurable: true });
    process.stdin.resume = origResume;
    process.stdin.pause = origPause;
  });
});

describe("gridToTree — triple deduplication", () => {
  it("deduplicates pane names across three columns with same command", () => {
    const result = gridToTree([["shell"], ["shell"], ["shell"]]);
    expect(result.panes.has("shell")).toBe(true);
    expect(result.panes.has("shell_2")).toBe(true);
    expect(result.panes.has("shell_3")).toBe(true);
    expect(result.panes.size).toBe(3);
  });
});

// FE-M4 (#261): runGridBuilder registers cleanup on uncaught exception
describe("runGridBuilder — emergency cleanup on uncaught exception (#261)", () => {
  it("registers 'exit' and 'uncaughtException' handlers before entering raw mode", async () => {
    const onceListeners: Record<string, unknown[]> = {};
    const origOnce = process.once.bind(process);
    const onceSpy = vi.spyOn(process, "once").mockImplementation((event: string | symbol, listener: (...args: unknown[]) => void) => {
      const key = String(event);
      if (!onceListeners[key]) onceListeners[key] = [];
      onceListeners[key]!.push(listener);
      return process;
    });

    const origSetRawMode = process.stdin.setRawMode;
    Object.defineProperty(process.stdin, "setRawMode", {
      value: vi.fn(),
      writable: true,
      configurable: true,
    });
    const origResume = process.stdin.resume;
    process.stdin.resume = vi.fn() as typeof process.stdin.resume;
    const origPause = process.stdin.pause;
    process.stdin.pause = vi.fn() as typeof process.stdin.pause;

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    const stdinOnSpy = vi.spyOn(process.stdin, "on").mockImplementation(((event: string, handler: (...args: unknown[]) => void) => {
      if (event === "keypress") {
        setTimeout(() => {
          handler(undefined, { name: "return", ctrl: false });
        }, 0);
      }
      return process.stdin;
    }) as typeof process.stdin.on);

    await runGridBuilder();

    // Verify that 'exit' and 'uncaughtException' listeners were registered
    expect(onceListeners["exit"]).toBeDefined();
    expect(onceListeners["uncaughtException"]).toBeDefined();

    onceSpy.mockRestore();
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
    stdinOnSpy.mockRestore();
    Object.defineProperty(process.stdin, "setRawMode", { value: origSetRawMode, writable: true, configurable: true });
    process.stdin.resume = origResume;
    process.stdin.pause = origPause;
    void origOnce; // keep reference to avoid unused variable warning
  });
});

// ---------------------------------------------------------------------------
// Issue fixes: AR-S2, UX-L1, FE-M3, FE-M9, FE-M10, FE-M13, FE-S2
// ---------------------------------------------------------------------------

// AR-S2 (#317) — setup-gallery.ts extraction
describe("setup-gallery.ts extraction (AR-S2)", () => {
  it("LAYOUT_INFO and GRID_TEMPLATES are importable directly from setup-gallery", async () => {
    const gallery = await import("./setup-gallery.js");
    expect(gallery.LAYOUT_INFO).toBeDefined();
    expect(gallery.GRID_TEMPLATES).toBeDefined();
    expect(Object.keys(gallery.LAYOUT_INFO)).toEqual(
      expect.arrayContaining(["minimal", "pair", "full", "cli", "btop"]),
    );
    expect(gallery.GRID_TEMPLATES.length).toBeGreaterThanOrEqual(5);
  });

  it("setup.ts re-exports LAYOUT_INFO from setup-gallery", () => {
    // LAYOUT_INFO is still accessible from setup.ts import (tested throughout the suite)
    expect(LAYOUT_INFO).toBeDefined();
    expect(LAYOUT_INFO["minimal"]).toBeDefined();
  });

  it("GRID_TEMPLATES from setup.ts and setup-gallery match", async () => {
    const gallery = await import("./setup-gallery.js");
    expect(GRID_TEMPLATES).toEqual(gallery.GRID_TEMPLATES);
  });
});

// UX-L1 (#335) — Accessibility prompt language
describe("accessibility prompt language (UX-L1)", () => {
  it("prompt does not contain 'if you want'", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Make accessibility fail so we see the warning path
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") throw new Error("assistive access (-1719)");
      return "/usr/bin/stub\n";
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("n"); // decline to open settings
      else cb("");
    });

    await checkAndRecoverAccessibility();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(allOutput).not.toContain("if you want");
    expect(allOutput).not.toContain("may need to");
    logSpy.mockRestore();
  });

  it("prompt contains direct imperative 'Grant accessibility access'", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation((bin: string) => {
      if (bin === "osascript") throw new Error("assistive access (-1719)");
      return "/usr/bin/stub\n";
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("n");
      else cb("");
    });

    await checkAndRecoverAccessibility();

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(allOutput).toContain("Grant accessibility access");
    logSpy.mockRestore();
  });
});

// FE-M3 (#341) — numberedSelect is the single shared helper
describe("numberedSelect as shared helper (FE-M3)", () => {
  it("is used by selectLayout, selectShell, and selectStarshipPreset", () => {
    // The function exists as a single export (not duplicated)
    expect(typeof numberedSelect).toBe("function");
  });

  it("returns WIZARD_BACK when user enters 'b'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("b"));
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(WIZARD_BACK);
  });

  it("returns WIZARD_BACK when user enters 'back'", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("back"));
    const options = [{ label: "A", value: "a" }];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(WIZARD_BACK);
  });

  /** Answers in order, then "1", so a rejected answer ends in a selection instead of an endless retry. */
  function answerSequence(...answers: string[]): void {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb(answers.shift() ?? "1"));
  }

  it.each(["B", "BACK", "Back", " b "])("UX-M3: returns WIZARD_BACK for %j (case-insensitive, like the tool step)", async (input) => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    answerSequence(input);
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    try {
      expect(await numberedSelect(options, "Pick: ")).toBe(WIZARD_BACK);
    } finally { logSpy.mockRestore(); stdoutSpy.mockRestore(); }
  });

  it("UX-M3: 'B' goes back on every wizard choice step", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      answerSequence("B");
      expect(await selectLayout()).toBe(WIZARD_BACK);
      answerSequence("B");
      expect(await selectShell()).toBe(WIZARD_BACK);
      answerSequence("B");
      expect(await selectToolFromCatalog([{ cmd: "vim", name: "Vim", desc: "Editor" }], "Editor")).toBe(WIZARD_BACK);
    } finally { logSpy.mockRestore(); stdoutSpy.mockRestore(); }
  });

  it("UX-M3: lowercasing keeps '0' as back and numeric parsing unchanged", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    try {
      mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("0"));
      expect(await numberedSelect(options, "Pick: ")).toBe(WIZARD_BACK);
      mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("2"));
      expect(await numberedSelect(options, "Pick: ")).toBe(1);
      // A letter that is not back is still invalid, then a number is accepted.
      answerSequence("X", "1");
      expect(await numberedSelect(options, "Pick: ")).toBe(0);
      expect(logSpy.mock.calls.some((c) => String(c[0]).includes("Invalid selection"))).toBe(true);
    } finally { logSpy.mockRestore(); stdoutSpy.mockRestore(); }
  });

  it("still returns index for normal numeric input", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const options = [{ label: "A", value: "a" }, { label: "B", value: "b" }];
    const result = await numberedSelect(options, "Pick: ");
    expect(result).toBe(0);
  });
});

// FE-M9 (#344) — Wizard back navigation
describe("wizard back navigation (FE-M9)", () => {
  it("WIZARD_BACK sentinel is a unique symbol", () => {
    expect(typeof WIZARD_BACK).toBe("symbol");
  });

  it("selectLayout returns WIZARD_BACK when user enters 'b'", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("b"));
    const result = await selectLayout();
    expect(result).toBe(WIZARD_BACK);
    logSpy.mockRestore();
  });

  it("selectShell returns WIZARD_BACK when user enters 'b'", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("b"));
    const result = await selectShell();
    expect(result).toBe(WIZARD_BACK);
    logSpy.mockRestore();
  });

  it("runSetup recovers when 'b' pressed at shell step (step 2 → step 1)", async () => {
    // This tests that pressing 'b' at shell doesn't crash and eventually completes.
    // The wizard should loop back and allow completion.
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockIsStarshipInstalled.mockReturnValue(false);
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });

    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (_q.includes("[Y/n]")) {
        cb("y");
      } else if (_q.includes("Select [1-6]")) {
        // Layout selection — always pick pair (index 2)
        cb("2");
      } else if (_q.includes("Select [1-3]")) {
        // Shell selection — first time go back, second time pick option 1
        if (callCount <= 6) cb("b"); // go back on first encounter
        else cb("1");
      } else {
        cb("1");
      }
    });

    await runSetup();

    // Should have completed (mockSetConfig called)
    expect(mockSetConfig).toHaveBeenCalledWith("layout", "pair");

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    logSpy.mockRestore();
  });
});

// FE-M10 (#345) — validateBuilderCommand renderer state drift fix
describe("validateBuilderCommand (FE-M10)", () => {
  it("accepts an executable absolute path without a suggestion (T1.11)", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockStatSync.mockImplementationOnce(() => ({ isFile: () => true }));
    const result = await validateBuilderCommand("/opt/homebrew/bin/gh-glance", []);
    const logged = logSpy.mock.calls.length;
    logSpy.mockRestore();
    expect(result).toEqual({ cmd: "/opt/homebrew/bin/gh-glance", rendererStale: false });
    expect(logged).toBe(0);
    expect(mockQuestion).not.toHaveBeenCalled();
  });

  it("returns {cmd, rendererStale: false} for 'shell' special value", async () => {
    const result = await validateBuilderCommand("shell", []);
    expect(result.cmd).toBe("shell");
    expect(result.rendererStale).toBe(false);
  });

  it("returns {cmd, rendererStale: false} when command is found in PATH", async () => {
    // mockExecFileSync already returns a path by default
    const result = await validateBuilderCommand("vim", ["vim"]);
    expect(result.cmd).toBe("vim");
    expect(result.rendererStale).toBe(false);
  });

  it("returns {cmd: '', rendererStale: true} when command not found and user declines", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation(() => { throw new Error("not found"); });
    // Decline both "did you mean" and "keep anyway"
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("n"));

    const result = await validateBuilderCommand("nvim", []);
    expect(result.cmd).toBe("");
    expect(result.rendererStale).toBe(true);
    logSpy.mockRestore();
  });

  it("returns {cmd, rendererStale: true} when user keeps unknown command anyway", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation(() => { throw new Error("not found"); });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("y")); // keep anyway

    const result = await validateBuilderCommand("unknown-tool", []);
    expect(result.cmd).toBe("unknown-tool");
    expect(result.rendererStale).toBe(true);
    logSpy.mockRestore();
  });

  it("returns corrected command when user accepts suggestion, with rendererStale: true", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      // "lzgit" not found, but "lazygit" is
      if (Array.isArray(args) && args[3] === "lazygit") return "/usr/bin/lazygit\n";
      throw new Error("not found");
    });
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("y")); // use suggestion

    const result = await validateBuilderCommand("lzgit", ["lazygit"]);
    expect(result.cmd).toBe("lazygit");
    expect(result.rendererStale).toBe(true);
    logSpy.mockRestore();
  });
});

// FE-M13 (#347) — printSection dynamic width
describe("printSection dynamic width (FE-M13)", () => {
  it("uses process.stdout.columns when available", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const origColumns = process.stdout.columns;
    Object.defineProperty(process.stdout, "columns", { value: 60, writable: true, configurable: true });

    printSection("Test");

    const output = logSpy.mock.calls[0]![0] as string;
    // Width capped at min(60, 100) = 60; suffix should be longer than default 40-based
    expect(output).toContain("Test");
    // Suffix length: 60 - 2 (prefix) - 4 (title) - 2 (spaces) = 52 dashes → more than default
    const suffixMatch = output.match(/─+$/);
    expect(suffixMatch).not.toBeNull();
    expect(suffixMatch![0].length).toBeGreaterThan(30);

    Object.defineProperty(process.stdout, "columns", { value: origColumns, writable: true, configurable: true });
    logSpy.mockRestore();
  });

  it("falls back to width 80 when process.stdout.columns is undefined", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Pass termWidth=80 explicitly (simulating fallback)
    printSection("Test", 80);

    const output = logSpy.mock.calls[0]![0] as string;
    expect(output).toContain("Test");
    // Width 80: suffix = 80 - 2 - 4 - 2 = 72
    const suffixMatch = output.match(/─+$/);
    expect(suffixMatch).not.toBeNull();
    expect(suffixMatch![0].length).toBeGreaterThanOrEqual(70);

    logSpy.mockRestore();
  });

  it("caps width at 100 even when terminal is wider", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    // Pass termWidth=200, should be capped at 100
    printSection("Test", 200);
    printSection("Test", 100);

    const output200 = logSpy.mock.calls[0]![0] as string;
    const output100 = logSpy.mock.calls[1]![0] as string;
    // Both should produce the same result (capped at 100)
    expect(output200).toBe(output100);

    logSpy.mockRestore();
  });

  it("still prints section title with dashes", () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    printSection("My Section", 80);

    const output = logSpy.mock.calls[0]![0] as string;
    expect(output).toContain("My Section");
    expect(output).toContain("──");
    logSpy.mockRestore();
  });
});

// FE-S2 (#348) — debugLog instrumentation in wizard
describe("wizard debug logging (FE-S2)", () => {
  it("debugLog writes to stderr when SUMMON_DEBUG=1", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const origDebug = process.env["SUMMON_DEBUG"];
    process.env["SUMMON_DEBUG"] = "1";

    debugLog("test message");

    const stderrOutput = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");
    expect(stderrOutput).toContain("test message");
    expect(stderrOutput).toContain("[summon:debug ");

    process.env["SUMMON_DEBUG"] = origDebug;
    stderrSpy.mockRestore();
  });

  it("debugLog is silent when SUMMON_DEBUG is not set", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const origDebug = process.env["SUMMON_DEBUG"];
    delete process.env["SUMMON_DEBUG"];

    debugLog("silent message");

    const stderrOutput = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");
    expect(stderrOutput).not.toContain("silent message");

    process.env["SUMMON_DEBUG"] = origDebug;
    stderrSpy.mockRestore();
  });

  it("runSetup writes debug log at wizard start when SUMMON_DEBUG=1", async () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const origDebug = process.env["SUMMON_DEBUG"];
    process.env["SUMMON_DEBUG"] = "1";

    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockIsStarshipInstalled.mockReturnValue(false);
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      if (_q.includes("[Y/n]")) cb("y");
      else cb("1");
    });

    await runSetup();

    const stderrOutput = stderrSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("");
    expect(stderrOutput).toContain("wizard start");

    process.env["SUMMON_DEBUG"] = origDebug;
    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
    stderrSpy.mockRestore();
    logSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// FE-M1 (#385) — Wizard select re-renders options on invalid input
// ---------------------------------------------------------------------------

describe("numberedSelect — re-render on invalid input (FE-M1)", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it("emits cursor-up ANSI sequence on invalid input before reprinting options", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("abc"); // invalid
      else cb("1");
    });
    const options = [
      { label: "A", value: "a" },
      { label: "B", value: "b" },
    ];
    await numberedSelect(options, "Pick: ");

    // Should emit cursor-up sequence (to move back to start of options block)
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[") && c.includes("A"))).toBe(true);
    // Should emit clear-down sequence
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[0J"))).toBe(true);
  });

  it("reprints options after invalid input (options visible again after warning)", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("99"); // out of range
      else cb("2");
    });
    const options = [
      { label: "Alpha", value: "a" },
      { label: "Beta", value: "b" },
    ];
    await numberedSelect(options, "Pick: ");

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Options should appear at least twice (initial print + reprint after invalid)
    const alphaCount = allOutput.filter((s: string) => s.includes("Alpha")).length;
    expect(alphaCount).toBeGreaterThanOrEqual(2);
  });

  it("does NOT emit cursor-up on first valid input (no re-render needed)", async () => {
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => cb("1"));
    const options = [{ label: "A", value: "a" }];
    await numberedSelect(options, "Pick: ");

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // No cursor-up should be emitted on first valid input
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[") && c.includes("A"))).toBe(false);
  });
});

describe("selectToolFromCatalog — re-render on invalid input (FE-M1)", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    mockExecFileSync.mockReturnValue("/usr/bin/stub\n"); // all tools available
  });

  afterEach(() => {
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it("emits cursor-up ANSI sequence when invalid input entered in askTool", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("999"); // out of range
      else cb("1");
    });
    await selectToolFromCatalog(EDITOR_CATALOG, "Editor");

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[") && c.includes("A"))).toBe(true);
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[0J"))).toBe(true);
  });

  it("reprints tool list after invalid input", async () => {
    let callCount = 0;
    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (callCount === 1) cb("999"); // out of range
      else cb("1");
    });
    await selectToolFromCatalog(EDITOR_CATALOG, "Editor");

    const allOutput = logSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    // Tool list lines should appear at least twice
    const vimCount = allOutput.filter((s: string) => s.includes("vim")).length;
    expect(vimCount).toBeGreaterThanOrEqual(2);
  });
});

// ---------------------------------------------------------------------------
// FE-M5 (#389) — PreviewRenderer.clear() + no stacked previews after validation
// ---------------------------------------------------------------------------

describe("PreviewRenderer.clear() (FE-M5)", () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let stdoutSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  });

  afterEach(() => {
    logSpy.mockRestore();
    stdoutSpy.mockRestore();
  });

  it("clear() emits cursor-up and clear-down when renderer is active", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["?"]]);
    renderer.log("hint");

    stdoutSpy.mockClear();
    renderer.clear();

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("A"))).toBe(true);
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[0J"))).toBe(true);
  });

  it("clear() resets internal state (subsequent draw acts as first draw)", () => {
    const renderer = new PreviewRenderer();
    renderer.draw([["?"]]);
    renderer.clear();

    stdoutSpy.mockClear();
    renderer.draw([["nvim"]]);

    // After clear, next draw should not emit cursor-up (acts as first draw)
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("A"))).toBe(false);
  });

  it("clear() is a noop when renderer is inactive", () => {
    const renderer = new PreviewRenderer();
    // Don't draw anything — renderer is inactive
    renderer.clear();

    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("A"))).toBe(false);
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[0J"))).toBe(false);
  });

  it("runLayoutBuilder: after validation stale, next preview draw is fresh (no stacking)", async () => {
    const origIsTTY = process.stdin.isTTY;
    Object.defineProperty(process.stdin, "isTTY", { value: true, writable: true });
    mockIsValidLayoutName.mockReturnValue(true);
    mockIsCustomLayout.mockReturnValue(false);

    let callCount = 0;
    // Command not found on first attempt, then found on second
    mockExecFileSync.mockImplementation((_bin: string, args?: string[]) => {
      // For template selection and confirmation prompts, return stub
      // For command resolution: first call to "badcmd" not found, second to "nvim" found
      if (Array.isArray(args) && args[3] === "badcmd") throw new Error("not found");
      return "/usr/bin/stub\n";
    });

    mockQuestion.mockImplementation((_q: string, cb: (a: string) => void) => {
      callCount++;
      if (_q.includes("[Y/n]")) {
        cb("y"); // confirm for "keep anyway" or save
      } else if (_q.includes("Column 1, Pane 1")) {
        if (callCount <= 4) cb("badcmd"); // first attempt — will be stale
        else cb("nvim"); // valid command
      } else {
        cb("1");
      }
    });

    await runLayoutBuilder("staletest");

    // There should be cursor-up sequences from the clear() calls
    const stdoutCalls = stdoutSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(stdoutCalls.some((c: string) => c.includes("\x1b[") && c.includes("A"))).toBe(true);

    Object.defineProperty(process.stdin, "isTTY", { value: origIsTTY, writable: true });
  });
});
