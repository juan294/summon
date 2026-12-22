import { beforeEach, describe, expect, it, vi } from "vitest";

const mockWriteFileSync = vi.fn();
const mockOpenSync = vi.fn((..._args: unknown[]) => 42);
const mockFchmodSync = vi.fn();
const mockCloseSync = vi.fn();
const mockListConfig = vi.fn();
const mockRemoveConfig = vi.fn();
const mockSaveCustomLayout = vi.fn();
const mockSetConfig = vi.fn();
const mockConfigHasKey = vi.fn((_key: string) => false);
const mockIsCustomLayout = vi.fn();
const mockResolveConfig = vi.fn();
const mockOptsToConfigMap = vi.fn();
const mockReadTrustedSummonFile = vi.fn((..._args: unknown[]): string | undefined => "panes=3\n");
const mockValidateFloatFlag = vi.fn();
const mockValidateIntFlag = vi.fn();
const mockExitWithUsageHint = vi.fn((message?: string, _command?: string) => {
  throw new Error(`usage:${message ?? ""}`);
});
const mockValidateLayoutNameOrExit = vi.fn();
const mockValidateLayoutOrExit = vi.fn();

vi.mock("node:fs", () => ({
  writeFileSync: (...args: unknown[]) => mockWriteFileSync(...args),
  openSync: (...args: unknown[]) => mockOpenSync(...args),
  fchmodSync: (...args: unknown[]) => mockFchmodSync(...args),
  closeSync: (...args: unknown[]) => mockCloseSync(...args),
}));

vi.mock("../config.js", () => ({
  BOOLEAN_KEYS: new Set(["auto-resize", "new-window", "fullscreen", "maximize", "float"]),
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
  listConfig: (...args: unknown[]) => mockListConfig(...args),
  removeConfig: (...args: unknown[]) => mockRemoveConfig(...args),
  saveCustomLayout: (...args: unknown[]) => mockSaveCustomLayout(...args),
  setConfig: (...args: unknown[]) => mockSetConfig(...args),
  configHasKey: (key: string) => mockConfigHasKey(key),
  isCustomLayout: (...args: unknown[]) => mockIsCustomLayout(...args),
  isStoredLayout: (...args: unknown[]) => mockIsCustomLayout(...args),
  brokenLayoutLink: () => undefined,
  readCustomLayout: () => new Map(),
}));

vi.mock("../layout.js", () => ({
  PANES_DEFAULT: 2,
  PANES_MIN: 1,
  EDITOR_SIZE_DEFAULT: 75,
  EDITOR_SIZE_MIN: 10,
  EDITOR_SIZE_MAX: 90,
}));

// The pure value rules (control characters, the env denylist) are the real ones; only the config resolution is mocked.
vi.mock("../config-resolve.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config-resolve.js")>()),
  resolveConfig: (...args: unknown[]) => mockResolveConfig(...args),
  optsToConfigMap: (...args: unknown[]) => mockOptsToConfigMap(...args),
  readTrustedSummonFile: (...args: unknown[]) => mockReadTrustedSummonFile(...args),
}));

vi.mock("../validation.js", () => ({
  ENV_KEY_RE: /^[A-Za-z_][A-Za-z0-9_]*$/,
  validateFloatFlag: (...args: unknown[]) => mockValidateFloatFlag(...args),
  validateIntFlag: (...args: unknown[]) => mockValidateIntFlag(...args),
}));

vi.mock("../utils.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils.js")>();
  return {
    ...actual,
    SAFE_COMMAND_RE: /^[A-Za-z0-9._-]+$/,
    exitWithUsageHint: (message?: string, command?: string) => mockExitWithUsageHint(message, command),
  };
});

vi.mock("./layout-support.js", () => ({
  validateLayoutNameOrExit: (...args: unknown[]) => mockValidateLayoutNameOrExit(...args),
  validateLayoutOrExit: (...args: unknown[]) => mockValidateLayoutOrExit(...args),
}));

const mockIsValidPreset = vi.fn((name: string) => /^[A-Za-z0-9._-]+$/.test(name));
vi.mock("../starship.js", () => ({
  isValidPreset: (name: string) => mockIsValidPreset(name),
}));

const {
  handleConfigCommand,
  handleExportCommand,
  handleFreezeCommand,
  handleSetCommand,
} = await import("./config.js");

function makeContext(overrides: Partial<Parameters<typeof handleSetCommand>[0]> = {}) {
  return {
    parsed: { values: {}, positionals: [], args: [] },
    values: {},
    subcommand: "set",
    args: [],
    overrides: {},
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockListConfig.mockReturnValue(new Map<string, string>());
  mockResolveConfig.mockReturnValue({ opts: { panes: 3 } });
  mockOptsToConfigMap.mockReturnValue(new Map([["panes", "3"]]));
  mockIsCustomLayout.mockReturnValue(false);
});

describe("handleSetCommand", () => {
  it("requires a config key", async () => {
    await expect(handleSetCommand(makeContext())).rejects.toThrow(
      "usage:Usage: summon set <key> [value]",
    );
  });

  it("points an unknown key to summon set --help (UX-L1 #729)", async () => {
    await expect(handleSetCommand(makeContext({ args: ["unknown", "x"] }))).rejects.toThrow("usage:");
    expect(mockExitWithUsageHint).toHaveBeenLastCalledWith(expect.stringContaining('Unknown config key "unknown"'), "set");
  });

  it("rejects unknown keys", async () => {
    await expect(handleSetCommand(makeContext({ args: ["unknown", "x"] }))).rejects.toThrow(
      'usage:Unknown config key "unknown". Valid keys: editor, sidebar, panes, editor-size, shell, layout, auto-resize, starship-preset, new-window, fullscreen, maximize, float, font-size, on-start, on-stop, env.<KEY>',
    );
  });

  it("validates environment variable names", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);

    await expect(handleSetCommand(makeContext({ args: ["env.BAD-NAME", "1"] }))).rejects.toThrow("exit:1");
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain('invalid environment variable name "BAD-NAME".');
    expect(allWrites).toContain("summon: error:");
    writeSpy.mockRestore();
  });

  it("accepts valid environment variable config keys", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await handleSetCommand(makeContext({ args: ["env.PORT", "3000"] }));

    expect(mockSetConfig).toHaveBeenCalledWith("env.PORT", "3000");
    expect(logSpy).toHaveBeenCalledWith("Set env.PORT → 3000");
  });

  it("validates numeric, layout, boolean, float, and preset values", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);

    await handleSetCommand(makeContext({ args: ["panes", "4"] }));
    await handleSetCommand(makeContext({ args: ["editor-size", "70"] }));
    await handleSetCommand(makeContext({ args: ["layout", "pair"] }));
    await handleSetCommand(makeContext({ args: ["font-size", "14.5"] }));
    await expect(handleSetCommand(makeContext({ args: ["auto-resize", "maybe"] }))).rejects.toThrow("exit:1");
    await expect(handleSetCommand(makeContext({ args: ["starship-preset", "bad preset"] }))).rejects.toThrow("exit:1");

    expect(mockValidateIntFlag).toHaveBeenNthCalledWith(1, "panes", "4", 1);
    expect(mockValidateIntFlag).toHaveBeenNthCalledWith(2, "editor-size", "70", 10, 90);
    expect(mockValidateLayoutOrExit).toHaveBeenCalledWith("pair", "layout", "set");
    expect(mockValidateFloatFlag).toHaveBeenCalledWith("font-size", "14.5");
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain('auto-resize must be "true" or "false", got "maybe".');
    expect(allWrites).toContain('invalid starship preset name "bad preset".');
    writeSpy.mockRestore();
  });

  it("rejects unknown starship preset when isValidPreset returns false", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    mockIsValidPreset.mockReturnValueOnce(false);

    await expect(handleSetCommand(makeContext({ args: ["starship-preset", "unknown-preset"] }))).rejects.toThrow("exit:1");
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain('invalid starship preset name "unknown-preset".');
    expect(allWrites).toContain("summon: error:");
    writeSpy.mockRestore();
  });

  it("rejects empty command values for command-like keys", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);

    await expect(handleSetCommand(makeContext({ args: ["editor", ""] }))).rejects.toThrow("exit:1");
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("editor cannot be set to an empty string.");
    expect(allWrites).toContain("summon: error:");
    expect(allWrites).toContain("To reset to default, run: summon set editor (without a value)");
    writeSpy.mockRestore();
  });

  it.each(["sidebar", "shell", "on-start", "on-stop"])(
    "rejects empty command values for %s",
    async (key) => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
        throw new Error(`exit:${code}`);
      }) as never);

      await expect(handleSetCommand(makeContext({ args: [key, ""] }))).rejects.toThrow("exit:1");
    },
  );

  it("sets config values when a value is provided", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await handleSetCommand(makeContext({ args: ["editor", "nvim"] }));

    expect(mockSetConfig).toHaveBeenCalledWith("editor", "nvim");
    expect(logSpy).toHaveBeenCalledWith("Set editor → nvim");
  });

  it("removes config values when no value is provided", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await handleSetCommand(makeContext({ args: ["editor"] }));

    expect(mockRemoveConfig).toHaveBeenCalledWith("editor");
    expect(logSpy).toHaveBeenCalledWith("Removed editor (will use default)");
  });
});

describe("handleConfigCommand", () => {
  it("prints effective defaults when config is empty", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await handleConfigCommand(makeContext({ subcommand: "config" }));

    expect(logSpy).toHaveBeenCalledWith("No machine config set. Effective defaults:");
    expect(logSpy).toHaveBeenCalledWith("  panes → 2");
    expect(logSpy).toHaveBeenCalledWith("\nCustomize with: summon set <key> <value>");
  });

  it("prints an editing hint after defaults", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await handleConfigCommand(makeContext({ subcommand: "config" }));

    const calls = logSpy.mock.calls.map((c) => c[0] as string);
    const hintIndex = calls.findIndex((c) => c.includes("Edit:") && c.includes("~/.config/summon/config"));
    expect(hintIndex).toBeGreaterThan(-1);
    expect(calls[hintIndex]).toMatch(/summon set <key> <value>/);
    expect(calls[hintIndex]).not.toContain("summon config set");
  });

  it("prints stored config entries including unknown and empty values", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListConfig.mockReturnValue(new Map([
      ["editor", ""],
      ["auto-resize", ""],
      ["panes", "4"],
      ["unknown", "mystery"],
    ]));

    await handleConfigCommand(makeContext({ subcommand: "config" }));

    expect(logSpy).toHaveBeenCalledWith("Machine config:");
    expect(logSpy).toHaveBeenCalledWith("  editor → (plain shell)");
    expect(logSpy).toHaveBeenCalledWith("  auto-resize → (empty)");
    expect(logSpy).toHaveBeenCalledWith("  panes → 4");
    expect(logSpy).toHaveBeenCalledWith("  unknown → mystery  (unknown key — will be ignored)");
    expect(logSpy).toHaveBeenCalledWith("    Remove with: summon set unknown");
  });

  // WB D2 follow-up: a value stored before `summon set` refused control characters (2.2.2) is shown escaped.
  it("shows stored keys and values with control and bidi characters escaped", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListConfig.mockReturnValue(new Map([
      ["editor", "vi\u001b]0;PWN\u0007m"],
      ["env.NAME", "a\u202eb"],
      ["bad\u001bkey", "x\u009b"],
    ]));

    await handleConfigCommand(makeContext({ subcommand: "config" }));

    const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(output).toContain("  editor → vi\\u001b]0;PWN\\u0007m");
    expect(output).toContain("  env.NAME → a\\u202eb");
    expect(output).toContain("  bad\\u001bkey → x\\u009b  (unknown key — will be ignored)");
    // V7a: the escaped key names a different key, so the hint points to the file.
    expect(output).toContain("    Remove the entry from ~/.config/summon/config.");
    expect(output).not.toContain("Remove with: summon set bad");
    // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
    expect(output).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
  });

  it("shows a file removal hint for each invalid env name and a command for a valid denylisted name", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListConfig.mockReturnValue(new Map([
      ["env.K\x1bEY", "v"], ["env.T\tAB", "v"], ["env.REX_SERVER", "v"],
    ]));
    await handleConfigCommand(makeContext({ subcommand: "config" }));
    const lines = log.mock.calls.map(([line]) => String(line)).join("\n");
    for (const name of ["env.K\\u001bEY", "env.T\\u0009AB"]) {
      expect(lines).toContain(`  ${name} → v  (invalid name — every launch ignores it)\n    Remove the entry from ~/.config/summon/config.`);
    }
    expect(lines).toContain("  env.REX_SERVER → v  (denylisted — every launch ignores it)\n    Remove with: summon set env.REX_SERVER");
  });

  it("prints an editing hint after stored config entries", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListConfig.mockReturnValue(new Map([["panes", "4"]]));

    await handleConfigCommand(makeContext({ subcommand: "config" }));

    const calls = logSpy.mock.calls.map((c) => c[0] as string);
    const hintIndex = calls.findIndex((c) => c.includes("Edit:") && c.includes("~/.config/summon/config"));
    expect(hintIndex).toBeGreaterThan(-1);
    expect(calls[hintIndex]).toMatch(/summon set <key> <value>/);
    expect(calls[hintIndex]).not.toContain("summon config set");
  });
});

/** Silence stderr and console.log, and turn process.exit into a thrown `exit:<code>`; returns the captured output. */
function captureExit() {
  const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
    throw new Error(`exit:${code}`);
  }) as never);
  return { stderr: () => writeSpy.mock.calls.map((c) => String(c[0])).join(""), logSpy };
}

describe("summon set: values a launch would refuse (WB D2, D3)", () => {
  it.each([
    ["editor", "vi\u001bm", "\\u001b"],
    ["sidebar", "less\nrm -rf x", "\\u000a"],
    ["on-start", "echo\rhi", "\\u000d"],
    ["env.PORT", "30\u007f00", "\\u007f"],
    ["shell", "htop\u009b", "\\u009b"],
  ])("refuses %s with a control character, stores nothing and echoes nothing raw", async (key, value, escaped) => {
    const { stderr, logSpy } = captureExit();
    await expect(handleSetCommand(makeContext({ args: [key, value] }))).rejects.toThrow("exit:1");
    expect(mockSetConfig).not.toHaveBeenCalled();
    expect(logSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain("summon: error:");
    expect(stderr()).toContain(`contains the control character ${escaped}`);
    // Each write is one line: apart from its final newline, no control character (LF included) reaches the terminal.
    const writes = (process.stderr.write as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]).replace(/\n$/, ""));
    expect(writes.length).toBeGreaterThan(0);
    // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
    for (const line of writes) expect(line).not.toMatch(/[\u0000-\u0008\u000a-\u001f\u007f-\u009f]/);
  });

  it("keeps a tab (the launch-time rule allows it) and stores the value as given", async () => {
    captureExit();
    await handleSetCommand(makeContext({ args: ["editor", "vim\t-p"] }));
    expect(mockSetConfig).toHaveBeenCalledWith("editor", "vim\t-p");
  });

  it.each(["env.REX_SERVER", "env.SUMMON_TAB_TITLE", "env.DYLD_INSERT_LIBRARIES", "env.NODE_OPTIONS"])(
    "refuses the denylisted %s with the launch-time reason",
    async (key) => {
      const { stderr } = captureExit();
      await expect(handleSetCommand(makeContext({ args: [key, "x"] }))).rejects.toThrow("exit:1");
      expect(mockSetConfig).not.toHaveBeenCalled();
      expect(stderr()).toContain(`env var key "${key.slice(4)}" is denylisted`);
      expect(stderr()).toContain("every launch ignores it");
    },
  );

  it("still removes a denylisted env key that is stored (no value)", async () => {
    const { logSpy } = captureExit();
    await handleSetCommand(makeContext({ args: ["env.REX_SERVER"] }));
    expect(mockRemoveConfig).toHaveBeenCalledWith("env.REX_SERVER");
    expect(logSpy).toHaveBeenCalledWith("Removed env.REX_SERVER (will use default)");
  });

  it("allows env keys that only look like denylisted ones (REXX, SUMMON)", async () => {
    captureExit();
    await handleSetCommand(makeContext({ args: ["env.REXX", "1"] }));
    await handleSetCommand(makeContext({ args: ["env.SUMMON", "1"] }));
    expect(mockSetConfig.mock.calls).toEqual([["env.REXX", "1"], ["env.SUMMON", "1"]]);
  });
});

describe("summon config advice works (WB M2)", () => {
  it("summon set <unknown key> without a value removes the key the config file holds", async () => {
    const { logSpy } = captureExit();
    mockConfigHasKey.mockImplementation((key) => key === "bogus-key");
    await handleSetCommand(makeContext({ args: ["bogus-key"] }));
    expect(mockRemoveConfig).toHaveBeenCalledWith("bogus-key");
    expect(logSpy).toHaveBeenCalledWith("Removed bogus-key");
  });

  it("an unknown key that is not stored, or given a value, is still refused", async () => {
    captureExit();
    mockConfigHasKey.mockImplementation((key) => key === "bogus-key");
    await expect(handleSetCommand(makeContext({ args: ["other-key"] }))).rejects.toThrow('usage:Unknown config key "other-key"');
    await expect(handleSetCommand(makeContext({ args: ["bogus-key", "1"] }))).rejects.toThrow('usage:Unknown config key "bogus-key"');
    expect(mockRemoveConfig).not.toHaveBeenCalled();
    expect(mockSetConfig).not.toHaveBeenCalled();
  });

  it("summon config with arguments is a usage error pointing to summon set", async () => {
    captureExit();
    await expect(handleConfigCommand(makeContext({ subcommand: "config", args: ["set", "editor", "nano"] }))).rejects.toThrow("usage:");
    expect(mockExitWithUsageHint).toHaveBeenLastCalledWith(expect.stringContaining("summon set <key> <value>"), "set");
    expect(mockSetConfig).not.toHaveBeenCalled();
  });
});

describe("handleFreezeCommand", () => {
  it("requires a layout name", async () => {
    await expect(handleFreezeCommand(makeContext({ args: [] }))).rejects.toThrow("usage:");
  });

  // UX-L1 (#729): the usage line carries the summon: error: prefix and points to freeze --help.
  it("reports a missing name through the usage hint only", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(handleFreezeCommand(makeContext({ args: [] }))).rejects.toThrow("usage:Usage: summon freeze <name>");
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("rejects freezing over an existing custom layout", async () => {
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`exit:${code}`);
    }) as never);
    mockIsCustomLayout.mockReturnValue(true);

    await expect(handleFreezeCommand(makeContext({ args: ["team"] }))).rejects.toThrow("exit:1");
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain('Layout "team" already exists. Delete it first: summon layout delete team');
    expect(allWrites).toContain("summon: error:");
    writeSpy.mockRestore();
  });

  it("freezes the resolved config into a custom layout", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    await handleFreezeCommand(makeContext({ args: ["team"] }));

    expect(mockValidateLayoutNameOrExit).toHaveBeenCalledWith("team");
    expect(mockReadTrustedSummonFile).toHaveBeenCalledWith(process.cwd(), {});
    expect(mockResolveConfig).toHaveBeenCalledWith(process.cwd(), {}, "panes=3\n");
    expect(mockOptsToConfigMap).toHaveBeenCalledWith({ panes: 3 });
    expect(mockSaveCustomLayout).toHaveBeenCalledWith("team", new Map([["panes", "3"]]));
    expect(logSpy).toHaveBeenCalledWith(
      'Frozen current config as layout "team". Launch with: summon . --layout team',
    );
  });
});

describe("handleFreezeCommand trust (SE-M1)", () => {
  it("refuses an untrusted .summon before resolving or saving anything", async () => {
    mockIsCustomLayout.mockReturnValue(false);
    mockReadTrustedSummonFile.mockImplementationOnce(() => { throw new Error("This project has a .summon file."); });
    await expect(handleFreezeCommand(makeContext({ args: ["team"] }))).rejects.toThrow("This project has a .summon file.");
    expect(mockResolveConfig).not.toHaveBeenCalled();
    expect(mockSaveCustomLayout).not.toHaveBeenCalled();
  });

  it("honors --no-project-config", async () => {
    mockIsCustomLayout.mockReturnValue(false);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    await handleFreezeCommand(makeContext({ args: ["team"], overrides: { "no-project-config": "true" } }));
    logSpy.mockRestore();
    expect(mockReadTrustedSummonFile).toHaveBeenCalledWith(process.cwd(), { "no-project-config": "true" });
    expect(mockResolveConfig).toHaveBeenCalledWith(process.cwd(), { "no-project-config": "true" }, "panes=3\n");
  });
});

describe("handleExportCommand", () => {
  it("writes only the header when all stored settings are unsafe to export", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    mockListConfig.mockReturnValue(new Map([
      ["sidebar", "lazy\u001b]0;TITLE\u0007git"],
      ["editor", "vi\u202em"],
      ["font-size", "12\u009b"],
      ["env.BAD\u2066NAME", "x"],
    ]));

    await handleExportCommand(makeContext());

    const text = stdout.mock.calls.map(([line]) => String(line)).join("");
    expect(text.trimEnd().split("\n")).toEqual([
      "# Summon workspace configuration",
      "# Generated by: summon export",
      expect.stringMatching(/^# Generated on: /),
    ]);
    const warnings = stderr.mock.calls.map(([line]) => String(line));
    expect(warnings).toHaveLength(4);
    expect(warnings).toContain("summon: warning: skipped sidebar: its value has the control character \\u001b, which every launch refuses. Replace it with summon set sidebar <value>.\n");
    expect(warnings).toContainEqual(expect.stringContaining("summon set editor <value>"));
    expect(warnings).toContainEqual(expect.stringContaining("summon set font-size <value>"));
    expect(warnings).toContainEqual(expect.stringContaining("env.BAD\\u2066NAME"));
    for (const raw of ["\u001b", "\u0007", "\u009b", "\u202e", "\u2066"]) {
      expect(warnings.join("")).not.toContain(raw);
    }
  });

  it("skips denylisted env keys with a warning and keeps the others (WB D3)", async () => {
    const outSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const errSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    mockListConfig.mockReturnValue(new Map([
      ["editor", "nvim"],
      ["env.PORT", "3000"],
      ["env.REX_SERVER", "http://x"],
      ["env.SUMMON_TAB_TITLE", "evil"],
    ]));

    await handleExportCommand(makeContext());

    const output = outSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(output).toContain("env.PORT=3000");
    expect(output).not.toContain("REX_SERVER");
    expect(output).not.toContain("SUMMON_TAB_TITLE");
    const warnings = errSpy.mock.calls.map((c) => String(c[0])).join("");
    expect(warnings).toContain('summon: warning: skipped denylisted env var key "REX_SERVER"');
    expect(warnings).toContain('summon: warning: skipped denylisted env var key "SUMMON_TAB_TITLE"');
  });

  it("prints commented defaults when config is empty", async () => {
    const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);

    await handleExportCommand(makeContext());

    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining("# No machine config set. All values use defaults."));
    expect(writeSpy).toHaveBeenCalledWith(expect.stringContaining("# editor=vim"));
  });

  it("writes exported config to the provided output path", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    mockListConfig.mockReturnValue(new Map([
      ["editor", "nvim"],
      ["panes", "4"],
      ["env.PORT", "3000"],
    ]));

    await handleExportCommand(makeContext({ args: ["./out.summon"] }));

    expect(mockOpenSync).toHaveBeenCalledWith(
      `${process.cwd()}/out.summon`,
      "w",
      0o600,
    );
    expect(mockFchmodSync).toHaveBeenCalledWith(42, 0o600);
    expect(mockWriteFileSync).toHaveBeenCalledWith(
      42,
      expect.stringContaining("editor=nvim"),
    );
    expect(mockWriteFileSync).toHaveBeenCalledWith(
      42,
      expect.stringContaining("env.PORT=3000"),
    );
    expect(mockFchmodSync.mock.invocationCallOrder[0]).toBeLessThan(
      mockWriteFileSync.mock.invocationCallOrder[0]!,
    );
    expect(mockCloseSync).toHaveBeenCalledWith(42);
    expect(logSpy).toHaveBeenCalledWith(`Exported to: ${process.cwd()}/out.summon`);
  });
});
