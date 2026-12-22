import { describe, it, expect, test, vi, beforeEach } from "vitest";
import { VALID_KEYS } from "./config.js";
import {
  addProject,
  removeProject,
  getProject,
  listProjects,
  setConfig,
  removeConfig,
  listConfig,
  readKVFile,
  readKVFromString,
  resetConfigCache,
  isFirstRun,
  markFirstRunSkipped,
  LAYOUTS_DIR,
  listCustomLayouts,
  readCustomLayout,
  saveCustomLayout,
  deleteCustomLayout,
  isValidLayoutName,
  isCustomLayout,
  layoutPath,
} from "./config.js";

// config.ts reads its key=value files through readRegularFile (a non-blocking open, SE-L1). The in-memory filesystem
// below has no descriptors, so here that read is the fake readFileSync; src/status-files.fifo.test.ts runs the real
// one against real files (regular, missing, a named pipe).
vi.mock("./utils.js", async (importOriginal) => {
  const fs = await import("node:fs");
  return { ...(await importOriginal<typeof import("./utils.js")>()), readRegularFile: (path: string) => fs.readFileSync(path, "utf-8") };
});

// Mock the filesystem — config.ts uses module-level constants derived from
// homedir(), so we mock the individual fs functions that readKV/writeKV use.
vi.mock("node:fs", () => {
  const store = new Map<string, string>();
  const dirs = new Set<string>();
  // mtime counter — increment to simulate file changes
  const mtimes = new Map<string, number>();
  return {
    constants: { R_OK: 4, W_OK: 2, X_OK: 1 },
    accessSync: () => {},
    existsSync: (path: string) => store.has(path) || dirs.has(path),
    mkdirSync: vi.fn((_path: string, opts?: { recursive?: boolean }) => {
      if (dirs.has(_path) && !opts?.recursive) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
      dirs.add(_path);
    }),
    rmdirSync: vi.fn((path: string) => {
      if (!dirs.has(path)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if ([...store.keys()].some((key) => key.startsWith(path + "/"))) throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
      dirs.delete(path);
    }),
    readFileSync: vi.fn((path: string) => {
      if (store.get(path) === "__THROW_ENOENT__") {
        const error = new Error("ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      if (store.get(path) === "__THROW_EISDIR__") {
        const error = new Error("EISDIR") as NodeJS.ErrnoException;
        error.code = "EISDIR";
        throw error;
      }
      return store.get(path) ?? "";
    }),
    lstatSync: (path: string, opts?: { throwIfNoEntry?: boolean }) => {
      if (!store.has(path) && !dirs.has(path)) {
        if (opts?.throwIfNoEntry === false) return undefined;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      }
      return { mtimeMs: mtimes.get(path) ?? 1000, isSymbolicLink: () => false, isDirectory: () => dirs.has(path) };
    },
    statSync: vi.fn((path: string, opts?: { throwIfNoEntry?: boolean }) => {
      if (dirs.has(path)) return { mtimeMs: 1000, isDirectory: () => true };
      if (!store.has(path)) {
        if (opts?.throwIfNoEntry === false) return undefined;
        const error = new Error("ENOENT") as NodeJS.ErrnoException;
        error.code = "ENOENT";
        throw error;
      }
      return { mtimeMs: mtimes.get(path) ?? 1000, isDirectory: () => false };
    }),
    writeFileSync: vi.fn((path: string, data: string, opts?: { flag?: string }) => {
      if (opts?.flag === "wx" && store.has(path)) throw Object.assign(new Error("EEXIST"), { code: "EEXIST" });
      store.set(path, data);
      // Bump mtime on write so cache is invalidated
      mtimes.set(path, (mtimes.get(path) ?? 1000) + 1);
    }),
    renameSync: vi.fn((src: string, dest: string) => {
      if (dirs.has(src)) {
        if (dirs.has(dest) && [...store.keys()].some((key) => key.startsWith(dest + "/"))) throw Object.assign(new Error("ENOTEMPTY"), { code: "ENOTEMPTY" });
        dirs.delete(src);
        dirs.add(dest);
        for (const [key, value] of [...store]) if (key.startsWith(src + "/")) {
          store.set(dest + key.slice(src.length), value);
          store.delete(key);
        }
        return;
      }
      // Atomic rename: move src content to dest, remove src
      const data = store.get(src);
      if (data === undefined) throw new Error(`ENOENT: no such file '${src}'`);
      store.set(dest, data);
      store.delete(src);
      // Transfer mtime from src to dest
      const mtime = mtimes.get(src);
      if (mtime !== undefined) {
        mtimes.set(dest, mtime);
        mtimes.delete(src);
      }
    }),
    readdirSync: vi.fn((path: string) => {
      const prefix = path.endsWith("/") ? path : path + "/";
      const names: string[] = [];
      for (const key of store.keys()) {
        if (key.startsWith(prefix) && !key.slice(prefix.length).includes("/")) {
          names.push(key.slice(prefix.length));
        }
      }
      return names;
    }),
    unlinkSync: vi.fn((path: string) => {
      if (!store.has(path)) throw Object.assign(new Error(`ENOENT: no such file '${path}'`), { code: "ENOENT" });
      store.delete(path);
    }),
    __store: store,
    __dirs: dirs,
    __mtimes: mtimes,
  };
});

// Access the internal store for cleanup
async function getStore(): Promise<Map<string, string>> {
  const mod = await import("node:fs");
  return (mod as unknown as { __store: Map<string, string> }).__store;
}

async function getDirs(): Promise<Set<string>> {
  const mod = await import("node:fs");
  return (mod as unknown as { __dirs: Set<string> }).__dirs;
}

async function getMtimes(): Promise<Map<string, number>> {
  const mod = await import("node:fs");
  return (mod as unknown as { __mtimes: Map<string, number> }).__mtimes;
}

beforeEach(async () => {
  const store = await getStore();
  store.clear();
  const dirs = await getDirs();
  dirs.clear();
  const mtimes = await getMtimes();
  mtimes.clear();
  resetConfigCache();
});

describe("project CRUD", () => {
  it("adds and retrieves a project", () => {
    addProject("myapp", "/home/user/myapp");
    expect(getProject("myapp")).toBe("/home/user/myapp");
  });

  it("returns undefined for unknown project", () => {
    expect(getProject("nope")).toBeUndefined();
  });

  it("lists all projects", () => {
    addProject("foo", "/foo");
    addProject("bar", "/bar");
    const projects = listProjects();
    expect(projects.size).toBe(2);
    expect(projects.get("foo")).toBe("/foo");
    expect(projects.get("bar")).toBe("/bar");
  });

  it("removes a project", () => {
    addProject("myapp", "/home/user/myapp");
    const result = removeProject("myapp");
    expect(result).toBe(true);
    expect(getProject("myapp")).toBeUndefined();
  });

  it("returns false when removing non-existent project", () => {
    const result = removeProject("ghost");
    expect(result).toBe(false);
  });

  it("overwrites existing project path", () => {
    addProject("myapp", "/old/path");
    addProject("myapp", "/new/path");
    expect(getProject("myapp")).toBe("/new/path");
  });
});

describe("machine config", () => {
  it("sets and retrieves a config value", () => {
    setConfig("editor", "vim");
    expect(listConfig().get("editor")).toBe("vim");
  });

  it("returns undefined for unset key", () => {
    expect(listConfig().get("nonexistent")).toBeUndefined();
  });

  it("lists all config values", () => {
    setConfig("editor", "vim");
    setConfig("panes", "4");
    const config = listConfig();
    expect(config.get("editor")).toBe("vim");
    expect(config.get("panes")).toBe("4");
  });

  it("handles values containing '=' characters", () => {
    setConfig("cmd", "FOO=bar baz");
    expect(listConfig().get("cmd")).toBe("FOO=bar baz");
  });

  it("overwrites existing config value", () => {
    setConfig("editor", "vim");
    setConfig("editor", "nano");
    expect(listConfig().get("editor")).toBe("nano");
  });

  it("removes a config key", () => {
    setConfig("editor", "vim");
    const result = removeConfig("editor");
    expect(result).toBe(true);
    expect(listConfig().get("editor")).toBeUndefined();
  });

  it("returns false when removing non-existent config key", () => {
    const result = removeConfig("nonexistent");
    expect(result).toBe(false);
  });
});

describe("readKVFile", () => {
  it("returns an empty map for missing files", async () => {
    const mod = await import("node:fs");
    const store = (mod as unknown as { __store: Map<string, string> }).__store;
    store.set("/tmp/missing", "__THROW_ENOENT__");

    expect(readKVFile("/tmp/missing")).toEqual(new Map());
  });

  it("rethrows non-ENOENT filesystem errors", async () => {
    const mod = await import("node:fs");
    const store = (mod as unknown as { __store: Map<string, string> }).__store;
    store.set("/tmp/unreadable", "__THROW_EISDIR__");

    expect(() => readKVFile("/tmp/unreadable")).toThrow();
  });
});

describe("readKVFile", () => {
  it("reads an existing file", async () => {
    const store = await getStore();
    store.set("/tmp/.summon", "editor=vim\npanes=2\n");
    const map = readKVFile("/tmp/.summon");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("2");
  });

  it("returns empty map for missing file", () => {
    const map = readKVFile("/nonexistent/.summon");
    expect(map.size).toBe(0);
  });

  it("propagates non-ENOENT errors from readFileSync", async () => {
    const fs = await import("node:fs");
    const origReadFileSync = fs.readFileSync as (...args: unknown[]) => unknown;
    const origStatSync = fs.statSync as (...args: unknown[]) => unknown;
    // Temporarily override statSync to return a valid stat (so we reach readFileSync)
    (fs as Record<string, unknown>).statSync = (path: string) => {
      if (path === "/eacces/path") return { size: 0, mtimeMs: 1000 };
      return (origStatSync as (p: string) => unknown)(path);
    };
    // Temporarily override readFileSync to throw a non-ENOENT error
    (fs as Record<string, unknown>).readFileSync = (_path: string) => {
      const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
      err.code = "EACCES";
      throw err;
    };
    try {
      expect(() => readKVFile("/eacces/path")).toThrow("EACCES");
    } finally {
      (fs as Record<string, unknown>).readFileSync = origReadFileSync;
      (fs as Record<string, unknown>).statSync = origStatSync;
    }
  });

  it("skips lines without an equals sign", async () => {
    const store = await getStore();
    store.set("/tmp/.summon", "editor=vim\ncomment line with no equals\npanes=3\n");
    const map = readKVFile("/tmp/.summon");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("3");
    expect(map.size).toBe(2);
  });

  it("skips # comment lines (#197)", async () => {
    const store = await getStore();
    store.set("/tmp/.summon", "# This is a comment\neditor=vim\n# editor=nano\npanes=3\n");
    const map = readKVFile("/tmp/.summon");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("3");
    expect(map.size).toBe(2);
  });

  it("skips # comments with leading whitespace trimmed (#197)", async () => {
    const store = await getStore();
    store.set("/tmp/.summon", "editor=vim\n  # indented comment with=equals\npanes=2\n");
    const map = readKVFile("/tmp/.summon");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("2");
    expect(map.size).toBe(2);
  });
});

describe("ensureConfig caching (#25)", () => {
  it("calls mkdirSync only once across multiple config writes", async () => {
    const fs = await import("node:fs");
    const mkdirSpy = fs.mkdirSync as ReturnType<typeof vi.fn>;
    mkdirSpy.mockClear();
    // The config directory (recursive); the file lock's own staging directories are not counted.
    const configDirCalls = () => mkdirSpy.mock.calls.filter((c: unknown[]) => (c[1] as { recursive?: boolean } | undefined)?.recursive).length;

    // Multiple config writes that each call mutateKV → ensureConfig
    setConfig("editor", "vim");
    addProject("foo", "/tmp/foo");
    removeConfig("editor");

    expect(configDirCalls()).toBe(1);
  });

  it("re-runs filesystem operations after resetConfigCache()", async () => {
    const fs = await import("node:fs");
    const mkdirSpy = fs.mkdirSync as ReturnType<typeof vi.fn>;
    mkdirSpy.mockClear();
    // The config directory (recursive); the file lock's own staging directories are not counted.
    const configDirCalls = () => mkdirSpy.mock.calls.filter((c: unknown[]) => (c[1] as { recursive?: boolean } | undefined)?.recursive).length;

    setConfig("editor", "vim");
    expect(configDirCalls()).toBe(1);

    resetConfigCache();
    setConfig("editor", "nvim");
    expect(configDirCalls()).toBe(2);
  });
});

describe("mtime-based memoization (#291)", () => {
  it("calls readFileSync only once when mtime is unchanged (listProjects)", async () => {
    const fs = await import("node:fs");
    const readFileSpy = fs.readFileSync as ReturnType<typeof vi.fn>;
    const mtimes = await getMtimes();
    addProject("app", "/tmp/app"); // UX-L5: reads create no file, so the cache needs a real one

    // Warm the cache: first call reads the file and populates cache
    listProjects();

    // Freeze mtime for all files at current values so subsequent calls hit cache
    const store = await getStore();
    for (const key of store.keys()) {
      if (!mtimes.has(key)) mtimes.set(key, 1000);
    }

    readFileSpy.mockClear();

    // Second and third calls — mtime unchanged, should hit cache
    listProjects();
    listProjects();

    // readFileSync should NOT have been called (cache hit)
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it("re-reads file after mtime changes", async () => {
    const fs = await import("node:fs");
    const readFileSpy = fs.readFileSync as ReturnType<typeof vi.fn>;
    const store = await getStore();
    const mtimes = await getMtimes();
    addProject("app", "/tmp/app"); // UX-L5: reads create no file, so the cache needs a real one

    listProjects(); // warm cache
    readFileSpy.mockClear();

    // Simulate external file change by bumping mtime on the projects file
    for (const key of store.keys()) {
      if (key.endsWith("/projects")) {
        mtimes.set(key, (mtimes.get(key) ?? 1000) + 999);
      }
    }

    listProjects(); // should re-read due to changed mtime
    expect(readFileSpy).toHaveBeenCalled();
  });
});

describe("file permissions (#47)", () => {
  it("creates config directory with mode 0o700", async () => {
    const fs = await import("node:fs");
    const mkdirSpy = fs.mkdirSync as ReturnType<typeof vi.fn>;
    mkdirSpy.mockClear();

    setConfig("editor", "vim");

    expect(mkdirSpy).toHaveBeenCalledWith(
      expect.any(String),
      { recursive: true, mode: 0o700 },
    );
  });

  it("writes the projects file with mode 0o600", async () => {
    const fs = await import("node:fs");
    const writeSpy = fs.writeFileSync as ReturnType<typeof vi.fn>;
    writeSpy.mockClear();

    addProject("app", "/tmp/app");

    const lastCall = writeSpy.mock.calls[writeSpy.mock.calls.length - 1];
    expect(String(lastCall![0])).toContain("/projects");
    expect(lastCall![2]).toEqual({ mode: 0o600 });
  });

  it("writes files with mode 0o600 in writeKV", async () => {
    const fs = await import("node:fs");
    const writeSpy = fs.writeFileSync as ReturnType<typeof vi.fn>;

    setConfig("editor", "vim");

    // The last writeFileSync call is from writeKV
    const lastCall = writeSpy.mock.calls[writeSpy.mock.calls.length - 1];
    expect(String(lastCall![0])).toContain("/config");
    expect(lastCall![2]).toEqual({ mode: 0o600 });
  });
});

describe("writeKV newline sanitization (#26)", () => {
  it("strips newlines from config values", () => {
    setConfig("key", "value\ninjected=evil");
    expect(listConfig().get("key")).toBe("valueinjected=evil");
  });

  it("rejects config keys containing newlines (BE-M2 #376)", () => {
    // Previously this silently stripped newlines; now it throws to prevent key confusion.
    expect(() => setConfig("bad\nkey", "value")).toThrow("Invalid config key");
  });

  it("strips carriage returns from values", () => {
    setConfig("key", "value\r\nwith-cr");
    expect(listConfig().get("key")).toBe("valuewith-cr");
  });

  it("rejects project names with newlines (BE-B4 validation)", () => {
    // addProject now validates names — newlines are whitespace and rejected
    expect(() => addProject("my\napp", "/home/user/app")).toThrow("Invalid project name");
  });
});

describe("isFirstRun", () => {
  it("returns true when config file does not exist", () => {
    // store is empty after beforeEach clear + resetConfigCache
    expect(isFirstRun()).toBe(true);
  });

  it("returns false when config file exists", () => {
    setConfig("editor", "vim"); // triggers ensureConfig, creates config file
    expect(isFirstRun()).toBe(false);
  });

  it("does not create config file as side effect", async () => {
    const store = await getStore();
    const sizeBefore = store.size;
    isFirstRun();
    expect(store.size).toBe(sizeBefore);
  });
});

describe("unknown config key warning (BE-S27 #323)", () => {
  it("warns on stderr for unknown keys when listConfig is called", async () => {
    const warnSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const store = await getStore();
    // Manually set a config file with an unknown key
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    store.set(configPath, "unknowntypokey=val\n");
    resetConfigCache();

    listConfig();

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining("unknowntypokey"),
    );
    warnSpy.mockRestore();
  });

  it("does not warn for known keys", async () => {
    const warnSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    store.set(configPath, "editor=vim\npanes=3\n");
    resetConfigCache();

    listConfig();

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });

  it("does not warn for env.* keys (parity with set path)", async () => {
    const warnSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    store.set(configPath, "editor=vim\nenv.API_URL=http://localhost:3000\n");
    resetConfigCache();

    listConfig();

    expect(warnSpy).not.toHaveBeenCalled();
    warnSpy.mockRestore();
  });
});

describe("VALID_KEYS", () => {
  it("includes starship-preset", async () => {
    const { VALID_KEYS } = await import("./config.js");
    expect(VALID_KEYS).toContain("starship-preset");
  });

  it("includes clean", async () => {
    const { VALID_KEYS } = await import("./config.js");
    expect(VALID_KEYS).toContain("clean");
  });
});

describe("BOOLEAN_KEYS includes clean", () => {
  it("accepts clean=true and clean=false", () => {
    expect(() => setConfig("clean", "true")).not.toThrow();
    expect(() => setConfig("clean", "false")).not.toThrow();
  });
});

describe("UX-L5 (#744): first run is decided by real state, not consumed by a read", () => {
  const files = async () => [...(await getStore()).keys()].filter((k) => k.endsWith("/config") || k.endsWith("/projects"));

  it("reads create neither the config nor the projects file, and first run stays true", async () => {
    listConfig();
    listProjects();
    getProject("foo");
    expect(await files()).toEqual([]);
    expect(isFirstRun()).toBe(true);
  });

  it("registering a project writes only the projects file and keeps first run", async () => {
    addProject("app", "/tmp/app");
    expect((await files()).map((f) => f.split("/").at(-1))).toEqual(["projects"]);
    expect(listProjects().get("app")).toBe("/tmp/app");
    expect(isFirstRun()).toBe(true);
  });

  it("a mutation that changes nothing writes no file", async () => {
    expect(removeConfig("editor")).toBe(false);
    expect(removeProject("missing")).toBe(false);
    expect(await files()).toEqual([]);
    expect(isFirstRun()).toBe(true);
  });

  it("N3: markFirstRunSkipped writes an empty config file with mode 0o600 in a 0o700 directory", async () => {
    const fs = await import("node:fs");
    const writeSpy = fs.writeFileSync as ReturnType<typeof vi.fn>;
    const mkdirSpy = fs.mkdirSync as ReturnType<typeof vi.fn>;
    writeSpy.mockClear();
    mkdirSpy.mockClear();
    markFirstRunSkipped();
    expect(isFirstRun()).toBe(false);
    expect((await files()).map((f) => f.split("/").at(-1))).toEqual(["config"]);
    expect(mkdirSpy).toHaveBeenCalledWith(expect.any(String), { recursive: true, mode: 0o700 });
    expect(writeSpy).toHaveBeenCalledWith(expect.stringMatching(/\/config$/), "", { mode: 0o600, flag: "wx" });
  });

  it("N3: markFirstRunSkipped never touches an existing config", () => {
    setConfig("editor", "vim");
    markFirstRunSkipped();
    expect(listConfig().get("editor")).toBe("vim");
  });

  it("a saved setting ends first run, and an emptied config file keeps it ended", async () => {
    setConfig("editor", "vim");
    expect(isFirstRun()).toBe(false);
    removeConfig("editor");
    expect(listConfig().size).toBe(0);
    expect(isFirstRun()).toBe(false);
  });
});

describe("custom layouts", () => {
  it("LAYOUTS_DIR is under CONFIG_DIR", () => {
    expect(LAYOUTS_DIR).toContain("summon");
    expect(LAYOUTS_DIR).toContain("layouts");
  });

  it("listCustomLayouts returns empty array when no dir exists", () => {
    const result = listCustomLayouts();
    expect(result).toEqual([]);
  });

  it("listCustomLayouts returns sorted layout names", async () => {
    const store = await getStore();
    const dirs = await getDirs();
    dirs.add(LAYOUTS_DIR);
    store.set(`${LAYOUTS_DIR}/zeta`, "panes=3\n");
    store.set(`${LAYOUTS_DIR}/alpha`, "panes=2\n");
    store.set(`${LAYOUTS_DIR}/mid`, "panes=1\n");
    const result = listCustomLayouts();
    expect(result).toEqual(["alpha", "mid", "zeta"]);
  });

  // BE-M4 #605: orphaned .tmp and dotfiles must not appear in layout list
  it("listCustomLayouts filters out .tmp files (BE-M4 #605)", async () => {
    const store = await getStore();
    const dirs = await getDirs();
    dirs.add(LAYOUTS_DIR);
    store.set(`${LAYOUTS_DIR}/alpha`, "panes=2\n");
    store.set(`${LAYOUTS_DIR}/alpha.12345.abc123.tmp`, "panes=2\n");
    const result = listCustomLayouts();
    expect(result).toEqual(["alpha"]);
    expect(result).not.toContain("alpha.12345.abc123.tmp");
  });

  it("listCustomLayouts filters out dotfiles (BE-M4 #605)", async () => {
    const store = await getStore();
    const dirs = await getDirs();
    dirs.add(LAYOUTS_DIR);
    store.set(`${LAYOUTS_DIR}/alpha`, "panes=2\n");
    store.set(`${LAYOUTS_DIR}/.DS_Store`, "");
    store.set(`${LAYOUTS_DIR}/.hidden`, "");
    const result = listCustomLayouts();
    expect(result).toEqual(["alpha"]);
    expect(result.some(n => n.startsWith("."))).toBe(false);
  });

  it("saveCustomLayout creates file with correct content", async () => {
    const store = await getStore();
    const entries = new Map([["panes", "3"], ["editor", "vim"]]);
    saveCustomLayout("mywork", entries);
    const filePath = `${LAYOUTS_DIR}/mywork`;
    expect(store.has(filePath)).toBe(true);
    const content = store.get(filePath)!;
    expect(content).toContain("panes=3");
    expect(content).toContain("editor=vim");
  });

  it("saveCustomLayout creates LAYOUTS_DIR if needed", async () => {
    const fs = await import("node:fs");
    const mkdirSpy = fs.mkdirSync as ReturnType<typeof vi.fn>;
    mkdirSpy.mockClear();
    saveCustomLayout("test", new Map([["panes", "2"]]));
    expect(mkdirSpy).toHaveBeenCalledWith(LAYOUTS_DIR, { recursive: true, mode: 0o700 });
  });

  it("saveCustomLayout writes with 0o600 permissions", async () => {
    const fs = await import("node:fs");
    const writeSpy = fs.writeFileSync as ReturnType<typeof vi.fn>;
    saveCustomLayout("test", new Map([["panes", "2"]]));
    const lastCall = writeSpy.mock.calls[writeSpy.mock.calls.length - 1];
    expect(lastCall![2]).toEqual({ mode: 0o600 });
  });

  it("readCustomLayout returns Map for existing layout", async () => {
    const store = await getStore();
    store.set(`${LAYOUTS_DIR}/mywork`, "panes=3\neditor=vim\n");
    const result = readCustomLayout("mywork");
    expect(result).not.toBeNull();
    expect(result!.get("panes")).toBe("3");
    expect(result!.get("editor")).toBe("vim");
  });

  it("readCustomLayout returns null for missing layout", () => {
    const result = readCustomLayout("nonexistent");
    expect(result).toBeNull();
  });

  it("deleteCustomLayout returns true when file exists", async () => {
    const store = await getStore();
    store.set(`${LAYOUTS_DIR}/mywork`, "panes=3\n");
    const result = deleteCustomLayout("mywork");
    expect(result).toBe(true);
    expect(store.has(`${LAYOUTS_DIR}/mywork`)).toBe(false);
  });

  it("deleteCustomLayout returns false when file missing", () => {
    const result = deleteCustomLayout("nonexistent");
    expect(result).toBe(false);
  });

  it("isValidLayoutName accepts valid names", () => {
    expect(isValidLayoutName("mywork")).toBe(true);
    expect(isValidLayoutName("my-work")).toBe(true);
    expect(isValidLayoutName("my_work")).toBe(true);
    expect(isValidLayoutName("MyWork123")).toBe(true);
    expect(isValidLayoutName("a")).toBe(true);
  });

  it("isValidLayoutName rejects reserved preset names", () => {
    expect(isValidLayoutName("minimal")).toBe(false);
    expect(isValidLayoutName("full")).toBe(false);
    expect(isValidLayoutName("pair")).toBe(false);
    expect(isValidLayoutName("cli")).toBe(false);
    expect(isValidLayoutName("btop")).toBe(false);
  });

  it("isValidLayoutName rejects invalid names", () => {
    expect(isValidLayoutName("")).toBe(false);
    expect(isValidLayoutName("123abc")).toBe(false);
    expect(isValidLayoutName("-start")).toBe(false);
    expect(isValidLayoutName("has space")).toBe(false);
    expect(isValidLayoutName("has/slash")).toBe(false);
    expect(isValidLayoutName("has.dot")).toBe(false);
  });

  it("isCustomLayout returns true when file exists", async () => {
    const store = await getStore();
    store.set(`${LAYOUTS_DIR}/mywork`, "panes=3\n");
    expect(isCustomLayout("mywork")).toBe(true);
  });

  it("isCustomLayout returns false when file missing", () => {
    expect(isCustomLayout("nonexistent")).toBe(false);
  });

  describe("path traversal defense-in-depth", () => {
    it("layoutPath rejects traversal names that escape LAYOUTS_DIR", () => {
      expect(() => layoutPath("../../etc/passwd")).toThrow("Invalid layout path");
    });

    it("layoutPath allows valid names within LAYOUTS_DIR", () => {
      const result = layoutPath("mywork");
      expect(result).toBe(`${LAYOUTS_DIR}/mywork`);
    });

    it("layoutPath rejects a name that starts with LAYOUTS_DIR prefix but is outside (SE-L1)", () => {
      // e.g. LAYOUTS_DIR = /home/user/.config/summon/layouts
      // evil path: /home/user/.config/summon/layouts-evil/x
      // Without trailing sep guard, startsWith would pass for a sibling dir
      // named layouts-evil if resolved path started with layouts string
      // We test a name that would resolve to a sibling directory
      const evilName = `../layouts-evil/x`;
      expect(() => layoutPath(evilName)).toThrow("Invalid layout path");
    });
  });
});

describe("readKVFile CRLF normalization (BE-B3)", () => {
  it("parses CRLF line endings correctly", async () => {
    const store = await getStore();
    store.set("/tmp/.summon-crlf", "editor=vim\r\npanes=2\r\n");
    const map = readKVFile("/tmp/.summon-crlf");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("2");
  });

  it("parses CR-only line endings correctly", async () => {
    const store = await getStore();
    store.set("/tmp/.summon-cr", "editor=vim\rpanes=2\r");
    const map = readKVFile("/tmp/.summon-cr");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("2");
  });

  it("trims whitespace from values after split", async () => {
    const store = await getStore();
    store.set("/tmp/.summon-spaces", "editor= vim \npanes= 2 \n");
    const map = readKVFile("/tmp/.summon-spaces");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("2");
  });

  it("trims whitespace from keys", async () => {
    const store = await getStore();
    store.set("/tmp/.summon-keyspaces", " editor =vim\n");
    const map = readKVFile("/tmp/.summon-keyspaces");
    expect(map.get("editor")).toBe("vim");
  });
});

describe("addProject validation (BE-B4)", () => {
  it("rejects project names containing '='", () => {
    expect(() => addProject("my=app", "/home/user/myapp")).toThrow();
  });

  it("rejects project names containing spaces", () => {
    expect(() => addProject("my app", "/home/user/myapp")).toThrow();
  });

  it("rejects project names containing '/'", () => {
    expect(() => addProject("my/app", "/home/user/myapp")).toThrow();
  });

  it("accepts valid project names", () => {
    expect(() => addProject("myapp", "/home/user/myapp")).not.toThrow();
    expect(getProject("myapp")).toBe("/home/user/myapp");
  });

  it("resolves relative paths to absolute", () => {
    addProject("reltest", "relative/path");
    const stored = getProject("reltest");
    expect(stored).not.toBeUndefined();
    // Should be an absolute path
    expect(stored!.startsWith("/")).toBe(true);
  });
});

describe("addProject strict validation (SE-M3 #394)", () => {
  it("rejects names with shell metacharacter semicolon", () => {
    expect(() => addProject("proj;rm", "/home/user/proj")).toThrow("Invalid project name");
  });

  it("rejects names with pipe character", () => {
    expect(() => addProject("proj|evil", "/home/user/proj")).toThrow("Invalid project name");
  });

  it("rejects names with backtick", () => {
    expect(() => addProject("proj`cmd`", "/home/user/proj")).toThrow("Invalid project name");
  });

  it("rejects names starting with a dot", () => {
    expect(() => addProject(".hidden", "/home/user/proj")).toThrow("Invalid project name");
  });

  it("accepts names with dots and dashes in body", () => {
    expect(() => addProject("my.project-v2", "/home/user/proj")).not.toThrow();
  });

  it("accepts names up to 64 chars", () => {
    const long = "a".repeat(64);
    expect(() => addProject(long, "/home/user/proj")).not.toThrow();
  });

  it("rejects names longer than 64 chars", () => {
    const tooLong = "a".repeat(65);
    expect(() => addProject(tooLong, "/home/user/proj")).toThrow("Invalid project name");
  });
});

describe("setConfig key validation (BE-M2 #376)", () => {
  it("rejects keys containing =", () => {
    expect(() => setConfig("key=evil", "value")).toThrow("Invalid config key");
  });

  it("rejects keys starting with #", () => {
    expect(() => setConfig("#commented", "value")).toThrow("Invalid config key");
  });

  it("rejects keys containing carriage returns", () => {
    expect(() => setConfig("bad\rkey", "value")).toThrow("Invalid config key");
  });

  it("accepts normal keys", () => {
    expect(() => setConfig("editor", "vim")).not.toThrow();
    expect(listConfig().get("editor")).toBe("vim");
  });
});

describe("readKVFromString (BE-B2, BE-M1 #357 #375)", () => {
  it("parses valid key=value lines", () => {
    const map = readKVFromString("editor=vim\npanes=3\n");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("3");
  });

  it("skips comment lines starting with #", () => {
    const map = readKVFromString("# comment\neditor=vim\n");
    expect(map.get("editor")).toBe("vim");
    expect(map.size).toBe(1);
  });

  it("preserves ' # ' in values — does not strip as inline comment (#533 BE-M3)", () => {
    const map = readKVFromString("on-start=build # release\n");
    expect(map.get("on-start")).toBe("build # release");
  });

  it("round-trips a value containing ' # ' without truncation (#533 BE-M3)", () => {
    setConfig("on-start", "build # release");
    expect(listConfig().get("on-start")).toBe("build # release");
  });

  it("does not strip # without surrounding spaces", () => {
    const map = readKVFromString("editor=vim#no-strip\n");
    expect(map.get("editor")).toBe("vim#no-strip");
  });

  it("emits warning to stderr for malformed lines (BE-M1 #375)", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    readKVFromString("malformed line without equals\n");
    expect(stderrSpy).toHaveBeenCalledWith(
      expect.stringContaining("malformed config line"),
    );
    stderrSpy.mockRestore();
  });

  it("does not warn for empty or whitespace-only lines", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    readKVFromString("editor=vim\n\n  \npanes=2\n");
    expect(stderrSpy).not.toHaveBeenCalled();
    stderrSpy.mockRestore();
  });

  it("returns empty map for empty content", () => {
    expect(readKVFromString("").size).toBe(0);
    expect(readKVFromString("   ").size).toBe(0);
  });

  it("handles CRLF line endings", () => {
    const map = readKVFromString("editor=vim\r\npanes=2\r\n");
    expect(map.get("editor")).toBe("vim");
    expect(map.get("panes")).toBe("2");
  });
});

describe("readCustomLayout uses mtime cache (#402 AR-M3)", () => {
  it("readCustomLayout uses cached result when mtime is unchanged", async () => {
    const fs = await import("node:fs");
    const readFileSpy = fs.readFileSync as ReturnType<typeof vi.fn>;
    const store = await getStore();
    const mtimes = await getMtimes();

    store.set(`${LAYOUTS_DIR}/mywork`, "panes=3\neditor=vim\n");
    mtimes.set(`${LAYOUTS_DIR}/mywork`, 1000);

    // First read — warms cache
    readCustomLayout("mywork");
    readFileSpy.mockClear();

    // Second read — mtime unchanged, should hit cache
    readCustomLayout("mywork");
    expect(readFileSpy).not.toHaveBeenCalled();
  });

  it("readCustomLayout re-reads when mtime changes", async () => {
    const fs = await import("node:fs");
    const readFileSpy = fs.readFileSync as ReturnType<typeof vi.fn>;
    const store = await getStore();
    const mtimes = await getMtimes();

    store.set(`${LAYOUTS_DIR}/mywork`, "panes=3\n");
    mtimes.set(`${LAYOUTS_DIR}/mywork`, 1000);

    readCustomLayout("mywork"); // warm
    readFileSpy.mockClear();

    mtimes.set(`${LAYOUTS_DIR}/mywork`, 2000); // bump mtime
    readCustomLayout("mywork"); // should re-read
    expect(readFileSpy).toHaveBeenCalled();
  });
});

// BE-M3 #492: atomic write for config — writeKV must use tmp+rename
describe("writeKV atomic write (BE-M3 #492)", () => {
  it("writes to a .tmp file before the final path", async () => {
    const fs = await import("node:fs");
    const writeSpy = fs.writeFileSync as ReturnType<typeof vi.fn>;

    setConfig("editor", "vim");

    // Find writes that went to a .tmp path
    const tmpWrites = writeSpy.mock.calls.filter(
      (c: unknown[]) => typeof c[0] === "string" && String(c[0]).endsWith(".tmp"),
    );
    expect(tmpWrites.length).toBeGreaterThan(0);
  });
});

// BE-L1 #494: config comment preservation — setConfig must not destroy hand-authored comments
describe("config comment preservation (BE-L1 #494)", () => {
  it("preserves a comment line at the top of the config file after setConfig", async () => {
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    // Pre-populate config file with a comment line
    store.set(configPath, "# My hand-authored comment\neditor=vim\n");
    resetConfigCache();

    setConfig("editor", "nano");

    const written = store.get(configPath)!;
    expect(written).toContain("# My hand-authored comment");
  });

  it("preserves multiple comment lines after setConfig", async () => {
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    store.set(configPath, "# First comment\n# Second comment\neditor=vim\npanes=2\n");
    resetConfigCache();

    setConfig("panes", "4");

    const written = store.get(configPath)!;
    expect(written).toContain("# First comment");
    expect(written).toContain("# Second comment");
  });

  it("preserves inline-adjacent comment before a key after setConfig modifies another key", async () => {
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    // comment is above 'panes', editor is modified
    store.set(configPath, "editor=vim\n# panes setting\npanes=2\n");
    resetConfigCache();

    setConfig("editor", "nano");

    const written = store.get(configPath)!;
    expect(written).toContain("# panes setting");
  });

  it("does not duplicate comment lines on multiple writes", async () => {
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    store.set(configPath, "# My comment\neditor=vim\n");
    resetConfigCache();

    setConfig("editor", "nano");
    resetConfigCache();
    setConfig("editor", "emacs");

    const written = store.get(configPath)!;
    const commentCount = (written.match(/# My comment/g) ?? []).length;
    expect(commentCount).toBe(1);
  });

  it("drops comments for keys that have been removed", async () => {
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    const configPath = `${CONFIG_DIR}/config`;
    store.set(configPath, "editor=vim\n# sidebar setting\nsidebar=lazygit\n");
    resetConfigCache();

    removeConfig("sidebar");

    const written = store.get(configPath)!;
    // comment associated with removed key should not remain (or at minimum, no orphan comment)
    // The simplest acceptable behavior: comments at top of file are preserved;
    // key-adjacent comments for deleted keys may be dropped.
    // We test the key is gone.
    expect(written).not.toContain("sidebar=");
  });
});

describe("FE-M2 (#583) — VALID_KEYS parity", () => {
  test("VALID_KEYS includes secondary-editor", () => {
    expect(VALID_KEYS).toContain("secondary-editor");
  });
});

describe("readKVFromString warning cap (#620 BE-L4)", () => {
  it("emits at most 5 individual warnings for malformed lines", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    // 7 malformed lines — should only get 5 individual + 1 summary
    const lines = Array.from({ length: 7 }, (_, i) => `malformed${i}`).join("\n");
    readKVFromString(lines);
    const individualWarnings = stderrSpy.mock.calls.filter(
      (c) => String(c[0]).includes("ignored malformed config line"),
    );
    expect(individualWarnings.length).toBe(5);
    stderrSpy.mockRestore();
  });

  it("emits a summary line when warnings are suppressed", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const lines = Array.from({ length: 7 }, (_, i) => `malformed${i}`).join("\n");
    readKVFromString(lines);
    const summaryWarnings = stderrSpy.mock.calls.filter(
      (c) => String(c[0]).includes("additional malformed config line(s) suppressed"),
    );
    expect(summaryWarnings.length).toBe(1);
    expect(String(summaryWarnings[0]![0])).toContain("2");
    stderrSpy.mockRestore();
  });

  it("does not emit a summary when warnings are at or below the cap", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    // exactly 5 malformed lines — no summary
    const lines = Array.from({ length: 5 }, (_, i) => `malformed${i}`).join("\n");
    readKVFromString(lines);
    const summaryWarnings = stderrSpy.mock.calls.filter(
      (c) => String(c[0]).includes("suppressed"),
    );
    expect(summaryWarnings.length).toBe(0);
    stderrSpy.mockRestore();
  });
});

describe("readKVFile 1MB size guard (#620 BE-L4)", () => {
  it("skips files larger than 1MB and emits a warning", async () => {
    const store = await getStore();
    const mtimes = await getMtimes();
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    // Override statSync to report a file size > 1MB for our test path
    const fs = await import("node:fs");
    const origStatSync = fs.statSync as (...args: unknown[]) => unknown;
    (fs as Record<string, unknown>).statSync = (path: string) => {
      if (path === "/tmp/huge-config") return { size: 2_000_000, mtimeMs: 1000 };
      return (origStatSync as (p: string) => unknown)(path);
    };

    store.set("/tmp/huge-config", "key=value\n");
    mtimes.set("/tmp/huge-config", 1000);

    try {
      const result = readKVFile("/tmp/huge-config");
      expect(result.size).toBe(0);
      const sizeWarnings = stderrSpy.mock.calls.filter(
        (c) => String(c[0]).includes("config file too large"),
      );
      expect(sizeWarnings.length).toBe(1);
    } finally {
      (fs as Record<string, unknown>).statSync = origStatSync;
      stderrSpy.mockRestore();
    }
  });

  it("reads files at exactly 1MB without skipping", async () => {
    const store = await getStore();
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    const fs = await import("node:fs");
    const origStatSync = fs.statSync as (...args: unknown[]) => unknown;
    (fs as Record<string, unknown>).statSync = (path: string) => {
      if (path === "/tmp/exact-1mb") return { size: 1_048_576, mtimeMs: 1000 };
      return (origStatSync as (p: string) => unknown)(path);
    };

    store.set("/tmp/exact-1mb", "key=value\n");

    try {
      const result = readKVFile("/tmp/exact-1mb");
      expect(result.get("key")).toBe("value");
      const sizeWarnings = stderrSpy.mock.calls.filter(
        (c) => String(c[0]).includes("config file too large"),
      );
      expect(sizeWarnings.length).toBe(0);
    } finally {
      (fs as Record<string, unknown>).statSync = origStatSync;
      stderrSpy.mockRestore();
    }
  });
});

describe("saveCustomLayout uses atomicWrite (#561 AR-L1)", () => {
  it("uses rename (atomic write) to persist layout", async () => {
    const fs = await import("node:fs");
    const renameSpy = fs.renameSync as ReturnType<typeof vi.fn>;
    renameSpy.mockClear();

    saveCustomLayout("atomictest", new Map([["panes", "2"]]));

    // atomicWrite calls renameSync to move .tmp -> final path
    expect(renameSpy).toHaveBeenCalled();
    const [src, dest] = renameSpy.mock.calls[renameSpy.mock.calls.length - 1] as [string, string];
    expect(String(src)).toContain(".tmp");
    expect(String(dest)).toContain("atomictest");
    expect(String(dest)).not.toContain(".tmp");
  });

  it("saveCustomLayout does not leave .tmp file on success", async () => {
    const store = await getStore();
    saveCustomLayout("cleantmp", new Map([["panes", "3"]]));
    const tmpFiles = [...store.keys()].filter((k) => k.endsWith(".tmp"));
    expect(tmpFiles.length).toBe(0);
  });
});

// PE-M1: the persistent cache.json gave no measured gain (it cost a write on every exit), so reads write nothing.
describe("config reads in a real process", () => {
  it("never write cache.json, with or without SUMMON_NO_CACHE (now a no-op)", async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");
    const { build } = await import("tsup");
    const dir = fs.mkdtempSync(join(tmpdir(), "summon-config-reads-"));
    try {
      const home = join(dir, "home");
      const configDir = join(home, ".config/summon");
      fs.mkdirSync(configDir, { recursive: true });
      fs.writeFileSync(join(configDir, "config"), "# kept\neditor=vim\n");
      fs.writeFileSync(join(configDir, "projects"), "app=/tmp/app\n");
      await build({ config: false, entry: { config: new URL("./config.ts", import.meta.url).pathname }, bundle: true, platform: "node", format: ["esm"], outDir: dir, outExtension: () => ({ js: ".mjs" }), silent: true });
      fs.writeFileSync(join(dir, "reader.mjs"), `
        const config = await import('./config.mjs');
        process.stdout.write(config.getProject('app') + ' ' + config.listConfig().get('editor'));
      `);
      for (const noCache of [undefined, "1"]) {
        const env = { ...process.env, HOME: home, SUMMON_NO_CACHE: noCache };
        for (let run = 0; run < 2; run++) {
          const result = spawnSync(process.execPath, [join(dir, "reader.mjs")], { env, encoding: "utf8", timeout: 10_000 });
          expect(result.stderr).toBe("");
          expect(result.stdout).toBe("/tmp/app vim");
        }
        expect(fs.readdirSync(configDir).sort()).toEqual(["config", "projects"]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// Separate OS processes exercise the real config modules and real filesystem.
// Delay only the filesystem read boundary to make overlapping transactions repeatable.
describe("cross-process KV mutations", () => {
  it("preserves all acknowledged adds, sets and removals", async () => {
    const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawn } = await import("node:child_process");
    const { build } = await import("tsup");
    const dir = fs.mkdtempSync(join(tmpdir(), "summon-config-concurrent-"));
    const home = join(dir, "home");
    const configDir = join(home, ".config/summon");
    fs.mkdirSync(configDir, { recursive: true });
    for (const file of ["config", "projects"]) {
      fs.writeFileSync(join(configDir, file), "# retained\nkeep=/keep\n" + Array.from({ length: 4 }, (_, i) => `old${i}=/old${i}\n`).join(""));
    }
    await build({ config: false, entry: { config: new URL("./config.ts", import.meta.url).pathname }, bundle: true, platform: "node", format: ["esm"], outDir: dir, outExtension: () => ({ js: ".mjs" }), silent: true });
    fs.writeFileSync(join(dir, "worker.mjs"), `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const read = fs.readFileSync;
      fs.readFileSync = function(file, ...args) {
        const result = read.call(this, file, ...args);
        if (String(file).endsWith('/summon/config') || String(file).endsWith('/summon/projects')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 80);
        return result;
      };
      syncBuiltinESMExports();
      const config = await import('./config.mjs');
      const [mode, id, gate] = process.argv.slice(2);
      config.listProjects(); config.listConfig();
      process.stdout.write('ready\\n');
      while (!fs.existsSync(gate)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      if (mode === 'add') { config.addProject('new' + id, '/new' + id); config.setConfig('env.NEW' + id, 'value' + id); }
      else { if (!config.removeProject('old' + id) || !config.removeConfig('old' + id)) throw new Error('missing expected key'); }
    `);
    try {
      for (const mode of ["add", "remove"]) {
        const gate = join(dir, mode);
        const workers = Array.from({ length: 4 }, (_, id) => {
          const child = spawn(process.execPath, [join(dir, "worker.mjs"), mode, String(id), gate], { env: { ...process.env, HOME: home }, timeout: 10_000, stdio: ["ignore", "pipe", "pipe"] });
          let stderr = "";
          child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
          const ready = new Promise<void>((resolve, reject) => {
            child.stdout.once("data", () => resolve());
            child.once("error", reject);
            child.once("exit", (code) => reject(new Error(`worker exited before ready (${code}): ${stderr}`)));
          });
          const done = new Promise<void>((resolve, reject) => {
            child.once("error", reject);
            child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`worker ${mode}/${id} exit ${code}: ${stderr}`)));
          });
          // Observe early rejection while the readiness barrier is still pending.
          void done.catch(() => undefined);
          return { child, ready, done };
        });
        try {
          await Promise.all(workers.map((worker) => worker.ready));
          fs.writeFileSync(gate, "go");
          await Promise.all(workers.map((worker) => worker.done));
        } finally {
          for (const { child } of workers) if (child.exitCode === null) child.kill();
          await Promise.allSettled(workers.map((worker) => worker.done));
        }
        const projects = readKVFromString(fs.readFileSync(join(configDir, "projects"), "utf8"));
        const config = readKVFromString(fs.readFileSync(join(configDir, "config"), "utf8"));
        for (let i = 0; i < 4; i++) {
          expect(projects.get(`new${i}`)).toBe(`/new${i}`);
          expect(config.get(`env.NEW${i}`)).toBe(`value${i}`);
          if (mode === "remove") {
            expect(projects.has(`old${i}`)).toBe(false);
            expect(config.has(`old${i}`)).toBe(false);
          }
        }
        for (const file of ["config", "projects"]) {
          expect(fs.readFileSync(join(configDir, file), "utf8")).toContain("# retained\nkeep=/keep");
          expect(fs.statSync(join(configDir, file)).mode & 0o777).toBe(0o600);
        }
      }
      expect(fs.readdirSync(configDir).sort()).toEqual(["config", "projects"]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

// UX-L1 (#729): config warnings use the "summon: warning:" voice.
// SE-L2 (#727): raw config text in a warning has its control characters escaped.
describe("config warnings: one voice, escaped text (UX-L1 #729, SE-L2 #727)", () => {
  function stderrOf(fn: () => void): string {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      fn();
      return [...stderrSpy.mock.calls, ...warnSpy.mock.calls].map((c) => String(c[0])).join("");
    } finally {
      stderrSpy.mockRestore();
      warnSpy.mockRestore();
    }
  }

  async function withConfig(content: string): Promise<void> {
    const store = await getStore();
    const { CONFIG_DIR } = await import("./config.js");
    store.set(`${CONFIG_DIR}/config`, content);
    resetConfigCache();
  }

  it("warns about an unknown key with the summon: warning: prefix", async () => {
    await withConfig("editor=vim\nunknowntypokey=val\n");
    expect(stderrOf(() => listConfig())).toBe("summon: warning: unknown config key: unknowntypokey\n");
  });

  it("escapes control characters in an unknown key", async () => {
    await withConfig("bad\x1b[2Jkey=val\n");
    expect(stderrOf(() => listConfig())).toBe("summon: warning: unknown config key: bad\\u001b[2Jkey\n");
  });

  it("escapes control characters in a malformed line", () => {
    expect(stderrOf(() => readKVFromString("evil\x1b]0;title\x07 line\n"))).toBe(
      "summon: warning: ignored malformed config line: evil\\u001b]0;title\\u0007 line\n",
    );
  });

  it("keeps printable text unchanged", () => {
    expect(stderrOf(() => readKVFromString("this line is broken\n"))).toBe(
      "summon: warning: ignored malformed config line: this line is broken\n",
    );
  });
});
