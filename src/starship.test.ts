import { describe, it, expect, vi, beforeEach } from "vitest";

const mockExecFileSync = vi.fn();
vi.mock("node:child_process", () => ({
  execFileSync: (...args: unknown[]) => mockExecFileSync(...args),
}));

const mockResolveCommand = vi.fn();
vi.mock("./utils.js", async () => {
  const actual = await vi.importActual<typeof import("./utils.js")>("./utils.js");
  return { ...actual, resolveCommand: (...args: unknown[]) => mockResolveCommand(...args) };
});

const fsStore = new Map<string, string>();
const mockMkdirSync = vi.fn();
const mockWriteFileSync = vi.fn((path: string, content: string, _options?: unknown) => fsStore.set(path, content));
const mockRenameSync = vi.fn((from: string, to: string) => {
  fsStore.set(to, fsStore.get(from)!);
  fsStore.delete(from);
});
const enoent = (path: string) => Object.assign(new Error(`ENOENT: ${path}`), { code: "ENOENT" });
/** Open descriptors: the index is the fd, the entry the path it was opened on. */
const openFiles: string[] = [];
const contentOf = (fd: number) => Buffer.from(fsStore.get(openFiles[fd]!) ?? "");
vi.mock("node:fs", () => ({
  constants: { O_RDONLY: 0, O_NONBLOCK: 0x4, O_NOCTTY: 0x20000 },
  mkdirSync: (...args: unknown[]) => mockMkdirSync(...args),
  writeFileSync: (path: string, content: string, options: unknown) => mockWriteFileSync(path, content, options),
  renameSync: (from: string, to: string) => mockRenameSync(from, to),
  unlinkSync: (path: string) => fsStore.delete(path),
  openSync: (path: string) => {
    if (!fsStore.has(path)) throw enoent(path);
    return openFiles.push(path) - 1;
  },
  statSync: (path: string) => {
    if (!fsStore.has(path)) throw enoent(path);
    return { isFile: () => true, size: Buffer.byteLength(fsStore.get(path)!) };
  },
  fstatSync: (fd: number) => ({ isFile: () => true, size: contentOf(fd).length }),
  readSync: (fd: number, buffer: Buffer, offset: number, length: number, position: number) => contentOf(fd).copy(buffer, offset, position, position + length),
  closeSync: () => {},
}));

import {
  isStarshipInstalled,
  listStarshipPresets,
  isValidPreset,
  ensurePresetConfig,
  getPresetConfigPath,
  resetStarshipCache,
} from "./starship.js";

beforeEach(() => {
  vi.clearAllMocks();
  fsStore.clear();
  openFiles.length = 0;
  resetStarshipCache();
  mockResolveCommand.mockReturnValue(null);
});

describe("isStarshipInstalled", () => {
  it("returns true when resolveCommand finds starship", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    expect(isStarshipInstalled()).toBe(true);
    expect(mockResolveCommand).toHaveBeenCalledWith("starship");
  });

  it("returns false when resolveCommand returns null", () => {
    mockResolveCommand.mockReturnValue(null);
    expect(isStarshipInstalled()).toBe(false);
  });
});

describe("listStarshipPresets", () => {
  it("returns parsed preset names from starship CLI output", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("tokyo-night\npastel-powerline\ngruvbox-rainbow\n");
    const presets = listStarshipPresets();
    expect(presets).toEqual(["tokyo-night", "pastel-powerline", "gruvbox-rainbow"]);
    expect(mockExecFileSync).toHaveBeenCalledWith(
      "/usr/local/bin/starship",
      ["preset", "--list"],
      // BE-L2 (#740): bounded like every other non-interactive spawn (5 s, then SIGKILL).
      { encoding: "utf-8", timeout: 5000, killSignal: "SIGKILL" },
    );
  });

  it("returns empty array when starship not installed", () => {
    mockResolveCommand.mockReturnValue(null);
    expect(listStarshipPresets()).toEqual([]);
    expect(mockExecFileSync).not.toHaveBeenCalled();
  });

  it("returns empty array when starship command fails", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockImplementation(() => {
      throw new Error("command failed");
    });
    expect(listStarshipPresets()).toEqual([]);
  });

  it("filters empty lines from output", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("\ntokyo-night\n\npastel-powerline\n\n");
    expect(listStarshipPresets()).toEqual(["tokyo-night", "pastel-powerline"]);
  });
});

describe("isValidPreset", () => {
  beforeEach(() => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("tokyo-night\npastel-powerline\n");
  });

  it("returns true for valid preset name", () => {
    expect(isValidPreset("tokyo-night")).toBe(true);
  });

  it("returns false for name not in preset list", () => {
    expect(isValidPreset("nonexistent-preset")).toBe(false);
  });

  it("returns false for name failing SAFE_COMMAND_RE", () => {
    expect(isValidPreset("foo;rm -rf")).toBe(false);
  });

  it("returns true for safe name when starship not installed (preset list unavailable)", () => {
    mockResolveCommand.mockReturnValue(null);
    expect(isValidPreset("tokyo-night")).toBe(true);
  });
});

describe("ensurePresetConfig", () => {
  it("returns cached path when TOML already exists", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    const expectedPath = getPresetConfigPath("tokyo-night");
    fsStore.set(expectedPath, "# cached toml\n");
    const result = ensurePresetConfig("tokyo-night");
    expect(result).toBe(expectedPath);
    expect(mockExecFileSync).not.toHaveBeenCalled();
  });

  it("generates TOML via starship CLI when cache miss", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    const expectedPath = getPresetConfigPath("pastel-powerline");
    mockExecFileSync.mockReturnValue("# generated toml\n");
    const result = ensurePresetConfig("pastel-powerline");
    expect(result).toBe(expectedPath);
    expect(mockExecFileSync).toHaveBeenCalledWith(
      "/usr/local/bin/starship",
      ["preset", "pastel-powerline"],
      // BE-L2 (#740): the launch path waits on this call, under Rex inside the launch lock.
      { encoding: "utf-8", timeout: 5000, killSignal: "SIGKILL" },
    );
    expect(fsStore.get(expectedPath)).toBe("# generated toml\n");
  });

  it("names the timeout when starship does not answer in time (BE-L2, #740)", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockImplementation(() => {
      // The shape Node gives a killed execFileSync: code ETIMEDOUT, message "spawnSync <bin> ETIMEDOUT".
      throw Object.assign(new Error("spawnSync /usr/local/bin/starship ETIMEDOUT"), { code: "ETIMEDOUT" });
    });
    expect(() => ensurePresetConfig("slow-preset")).toThrow(
      'Failed to generate Starship preset "slow-preset": starship did not answer within 5 s',
    );
  });

  it("creates STARSHIP_DIR with mode 0o700 if missing", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("# toml\n");
    ensurePresetConfig("jetpack");
    expect(mockMkdirSync).toHaveBeenCalledWith(
      expect.stringContaining("starship"),
      { recursive: true, mode: 0o700 },
    );
  });

  it("throws if starship CLI fails", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockImplementation(() => {
      throw new Error("starship error");
    });
    expect(() => ensurePresetConfig("bad-preset")).toThrow(
      /Failed to generate Starship preset "bad-preset"/,
    );
  });

  it("writes no preset file when generation times out, so no later launch reuses a partial one", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    const expectedPath = getPresetConfigPath("half-written");
    mockExecFileSync.mockImplementation(() => {
      // starship printed part of the preset, then was killed
      throw Object.assign(new Error("spawnSync /usr/local/bin/starship ETIMEDOUT"), { code: "ETIMEDOUT", stdout: "# trunc" });
    });
    expect(() => ensurePresetConfig("half-written")).toThrow(/did not answer within 5 s/);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect([...fsStore.keys()]).toEqual([]);
    // The next launch generates it.
    mockExecFileSync.mockReturnValue("# full toml\n");
    expect(ensurePresetConfig("half-written")).toBe(expectedPath);
    expect(fsStore.get(expectedPath)).toBe("# full toml\n");
  });

  it("writes no preset file when starship fails after printing part of it", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    const expectedPath = getPresetConfigPath("broken");
    mockExecFileSync.mockImplementation(() => {
      throw Object.assign(new Error("starship error"), { status: 1, stdout: "# partial" });
    });
    expect(() => ensurePresetConfig("broken")).toThrow(/Failed to generate Starship preset "broken"/);
    expect(fsStore.has(expectedPath)).toBe(false);
    expect([...fsStore.keys()]).toEqual([]);
  });

  it("throws when starship exits 0 without output", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("");
    expect(() => ensurePresetConfig("ghost-preset")).toThrow(
      /did not produce a config file/,
    );
    expect([...fsStore.keys()]).toEqual([]);
  });

  it("sets 0o600 permissions on generated TOML file", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    const expectedPath = getPresetConfigPath("tokyo-night");
    mockExecFileSync.mockReturnValue("# generated toml\n");
    ensurePresetConfig("tokyo-night");
    // Written mode 600 to a temporary file, then renamed: the preset is never readable by others at its final path.
    const [tempPath, content, options] = mockWriteFileSync.mock.calls[0]!;
    expect(tempPath).not.toBe(expectedPath);
    expect(tempPath.startsWith(`${expectedPath}.${process.pid}.`)).toBe(true);
    expect(content).toBe("# generated toml\n");
    expect(options).toEqual({ mode: 0o600 });
    expect(mockRenameSync).toHaveBeenCalledWith(tempPath, expectedPath);
    expect(mockWriteFileSync.mock.invocationCallOrder[0]).toBeLessThan(mockRenameSync.mock.invocationCallOrder[0]!);
    expect(fsStore.get(expectedPath)).toBe("# generated toml\n");
  });

  it("throws for unsafe preset name (defense-in-depth)", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    expect(() => ensurePresetConfig("../../etc/evil")).toThrow(
      /Invalid Starship preset name/,
    );
    expect(mockExecFileSync).not.toHaveBeenCalled();
  });

  it("throws when starship is not installed", () => {
    mockResolveCommand.mockReturnValue(null);
    expect(() => ensurePresetConfig("tokyo-night")).toThrow(
      /Starship is not installed/,
    );
  });
});

describe("getPresetConfigPath", () => {
  it("returns correct path for preset name", () => {
    const result = getPresetConfigPath("tokyo-night");
    expect(result).toMatch(/starship\/tokyo-night\.toml$/);
  });

  it("path is under ~/.config/summon/starship/", () => {
    const result = getPresetConfigPath("gruvbox-rainbow");
    expect(result).toContain(".config/summon/starship/");
  });

  it("throws on path traversal attempt", () => {
    expect(() => getPresetConfigPath("../../etc/passwd")).toThrow(
      /Invalid preset path/,
    );
  });

  it("throws when traversal resolves to a sibling with the same prefix", () => {
    expect(() => getPresetConfigPath("../starship-evil")).toThrow(
      /Invalid preset path/,
    );
  });
});

describe("listStarshipPresets caching", () => {
  it("returns cached result on repeated calls without re-executing starship", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("tokyo-night\npastel-powerline\n");

    const first = listStarshipPresets();
    const second = listStarshipPresets();

    expect(first).toEqual(["tokyo-night", "pastel-powerline"]);
    expect(second).toEqual(first);
    // execFileSync should only be called once — second call uses cache
    expect(mockExecFileSync).toHaveBeenCalledTimes(1);
  });

  it("re-fetches after resetStarshipCache clears the preset cache", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("tokyo-night\n");

    const first = listStarshipPresets();
    expect(first).toEqual(["tokyo-night"]);

    resetStarshipCache();

    mockExecFileSync.mockReturnValue("tokyo-night\ngruvbox-rainbow\n");
    const second = listStarshipPresets();
    expect(second).toEqual(["tokyo-night", "gruvbox-rainbow"]);
    expect(mockExecFileSync).toHaveBeenCalledTimes(2);
  });

  it("does not cache empty results from missing starship", () => {
    mockResolveCommand.mockReturnValue(null);
    const first = listStarshipPresets();
    expect(first).toEqual([]);

    // Now starship becomes available
    resetStarshipCache();
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("tokyo-night\n");
    const second = listStarshipPresets();
    expect(second).toEqual(["tokyo-night"]);
  });
});

describe("starship path caching", () => {
  it("calls resolveCommand only once across multiple function calls", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    mockExecFileSync.mockReturnValue("tokyo-night\n");
    isStarshipInstalled();
    listStarshipPresets();
    isStarshipInstalled();
    expect(mockResolveCommand).toHaveBeenCalledTimes(1);
  });

  it("re-checks after resetStarshipCache", () => {
    mockResolveCommand.mockReturnValue("/usr/local/bin/starship");
    isStarshipInstalled();
    resetStarshipCache();
    isStarshipInstalled();
    expect(mockResolveCommand).toHaveBeenCalledTimes(2);
  });
});
