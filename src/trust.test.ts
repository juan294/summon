import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHash } from "node:crypto";
import { TRUST_FILE as PATH_TRUST_FILE, CONFIG_DIR as PATH_CONFIG_DIR } from "./paths.js";

// Mock node:fs
const mockExistsSync = vi.fn();
const mockReadFileSync = vi.fn();
const mockWriteFileSync = vi.fn();
const mockMkdirSync = vi.fn();
const mockRealpathSync = vi.fn();
const mockStatSync = vi.fn();

const mockRenameSync = vi.fn();

// SE-L1: trust.ts reads .summon through a descriptor (readSummonFile). The fake descriptor serves what mockReadFileSync
// returns for the path, after the same existence check; trust.file.test.ts covers the real descriptor reads.
const openFiles = new Map<number, { data: Buffer; position: number }>();
let nextFd = 100;
function fakeOpen(path: string): number {
  if (!mockExistsSync(path)) throw Object.assign(new Error(`ENOENT: no such file, open '${path}'`), { code: "ENOENT" });
  const content = mockReadFileSync(path, "utf-8") as string | undefined;
  openFiles.set(nextFd, { data: Buffer.from(content ?? ""), position: 0 });
  return nextFd++;
}
function fakeRead(fd: number, buffer: Buffer, offset: number, length: number): number {
  const file = openFiles.get(fd)!;
  const copied = file.data.copy(buffer, offset, file.position, Math.min(file.data.length, file.position + length));
  file.position += copied;
  return copied;
}

vi.mock("node:fs", () => ({
  constants: { O_RDONLY: 0, O_NONBLOCK: 0x4, O_NOCTTY: 0x20000 },
  openSync: (path: string) => fakeOpen(path),
  fstatSync: (fd: number) => ({ isFile: () => true, size: openFiles.get(fd)!.data.length }),
  readSync: (fd: number, buffer: Buffer, offset: number, length: number) => fakeRead(fd, buffer, offset, length),
  closeSync: (fd: number) => { openFiles.delete(fd); },
  existsSync: (path: string) => mockExistsSync(path),
  lstatSync: () => undefined, // nothing at the path; trust.file.test.ts covers a symlink on the real file system
  readdirSync: () => [],
  readFileSync: (path: string, encoding: string) => mockReadFileSync(path, encoding),
  writeFileSync: (path: string, data: string, opts: string | object) => mockWriteFileSync(path, data, opts),
  renameSync: (src: string, dest: string) => mockRenameSync(src, dest),
  mkdirSync: (path: string, opts: unknown) => mockMkdirSync(path, opts),
  realpathSync: (path: string) => mockRealpathSync(path),
  // readSummonFile stats the path before it opens it (SE-L1): a mocked stat is a regular file unless it says otherwise.
  statSync: (path: string) => ({ isFile: () => true, ...(mockStatSync(path) as object) }),
}));

// Mock node:os
vi.mock("node:os", () => ({
  homedir: () => "/home/testuser",
}));

// SE-L5: a pass-through lock that records when the trust DB transaction starts and ends.
const lockEvents = vi.hoisted(() => [] as string[]);
vi.mock("./file-lock.js", () => ({
  withFileLock: <T>(file: string, label: string, action: () => T): T => {
    // W3-S G: the caller names its lock for the timeout message.
    lockEvents.push(`lock ${file}`, `label ${label}`);
    try { return action(); } finally { lockEvents.push(`unlock ${file}`); }
  },
}));

// Import after mocks
const { hashSummonFile, isTrusted, trustProject, assertTrusted, assertTrustedContent, handleTrustCommand, SummonError, UntrustedSummonError, withTrustPrompt, clearTrustCache } = await import("./trust.js");
const { PromptCancelled, exitCodeFor, CANCELLED_EXIT_CODE } = await import("./utils.js");

const TRUST_FILE = "/home/testuser/.config/summon/trust.json";

/** Helper: compute expected sha256 hex of content */
function sha256(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

beforeEach(() => {
  vi.clearAllMocks();
  clearTrustCache();
  lockEvents.length = 0;
  // Default: realpathSync resolves to the same path (simulates absolute paths that exist)
  mockRealpathSync.mockImplementation((p: string) => p);
  // Default: statSync returns a fake mtime
  mockStatSync.mockImplementation(() => ({ mtimeMs: 1000 }));
  // Default: renameSync is a no-op (the atomic write pattern just moves .tmp to final path)
  mockRenameSync.mockImplementation(() => {});
});

describe("SummonError", () => {
  it("is an instance of Error", () => {
    const err = new SummonError("test message");
    expect(err).toBeInstanceOf(Error);
    expect(err).toBeInstanceOf(SummonError);
  });

  it("has name SummonError", () => {
    const err = new SummonError("test message");
    expect(err.name).toBe("SummonError");
  });

  it("preserves the message", () => {
    const err = new SummonError("something went wrong");
    expect(err.message).toBe("something went wrong");
  });
});

describe("hashSummonFile", () => {
  it("returns null when no .summon file exists", () => {
    mockExistsSync.mockReturnValue(false);
    expect(hashSummonFile("/some/dir")).toBeNull();
  });

  it("returns a sha256 hex string when .summon exists", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue("editor = vim\n");
    const result = hashSummonFile("/some/dir");
    expect(result).toMatch(/^[a-f0-9]{64}$/);
  });

  it("returns same hash for same content", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue("editor = vim\n");
    const h1 = hashSummonFile("/dir1");
    const h2 = hashSummonFile("/dir2");
    expect(h1).toBe(h2);
  });

  it("returns different hash for different content", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync
      .mockReturnValueOnce("editor = vim\n")
      .mockReturnValueOnce("editor = nano\n");
    const h1 = hashSummonFile("/dir1");
    const h2 = hashSummonFile("/dir2");
    expect(h1).not.toBe(h2);
  });

  it("reads from <dir>/.summon path", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue("");
    hashSummonFile("/my/project");
    expect(mockReadFileSync).toHaveBeenCalledWith("/my/project/.summon", "utf-8");
  });

  it("returns hash matching manual sha256 calculation", () => {
    const content = "editor = vim\nsidebar = lazygit\n";
    const expected = sha256(content);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(content);
    expect(hashSummonFile("/proj")).toBe(expected);
  });
});

describe("isTrusted", () => {
  it("returns true when no .summon file exists", () => {
    mockExistsSync.mockReturnValue(false);
    expect(isTrusted("/some/dir")).toBe(true);
  });

  it("returns false when .summon exists but trust.json does not exist", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      if (p === TRUST_FILE) return false;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");
    expect(isTrusted("/some/dir")).toBe(false);
  });

  it("returns false when .summon exists and hash doesn't match", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return "editor = vim\n";
      // trust.json with wrong hash
      return JSON.stringify({ "/some/dir": "deadbeef" });
    });
    expect(isTrusted("/some/dir")).toBe(false);
  });

  it("returns true when .summon hash matches stored hash", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ "/some/dir": hash });
    });
    expect(isTrusted("/some/dir")).toBe(true);
  });

  it("returns false when trust.json is malformed JSON", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return "editor = vim\n";
      return "not-json{{{";
    });
    expect(isTrusted("/some/dir")).toBe(false);
  });

  it("returns false when trust.json contains an array (wrong shape)", () => {
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return "editor = vim\n";
      return JSON.stringify([]);
    });
    expect(isTrusted("/some/dir")).toBe(false);
  });

  it("computes and stores the same hash for matching content", () => {
    const content = "editor = vim\nsidebar = lazygit\n";
    const expectedHash = sha256(content);

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ "/proj": expectedHash });
    });

    expect(isTrusted("/proj")).toBe(true);
  });
});

describe("trustProject", () => {
  it("writes the hash to trust.json (via atomic tmp+rename)", () => {
    const content = "editor = vim\n";
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      if (p === TRUST_FILE) return false;
      return false;
    });
    mockReadFileSync.mockReturnValue(content);

    trustProject("/myproject");

    expect(mockMkdirSync).toHaveBeenCalledWith(
      "/home/testuser/.config/summon",
      { recursive: true, mode: 0o700 },
    );
    // Atomic write: writeFileSync goes to a unique temp path (pid + random hex suffix)
    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("/myproject"),
      { encoding: "utf-8", mode: 0o600 },
    );
    const writtenTmpPath = (mockWriteFileSync.mock.calls[0] as [string, ...unknown[]])[0];
    expect(writtenTmpPath.startsWith(`${TRUST_FILE}.`)).toBe(true);
    expect(writtenTmpPath.slice(TRUST_FILE.length + 1)).toMatch(/^[0-9]+\.[0-9a-f]+\.tmp$/);
    // renameSync moves the unique temp path to the final path
    expect(mockRenameSync).toHaveBeenCalledWith(writtenTmpPath, TRUST_FILE);
  });

  it("no-ops when no .summon file exists", () => {
    mockExistsSync.mockReturnValue(false);
    trustProject("/myproject");
    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });

  it("merges with existing trust database", () => {
    const content = "editor = vim\n";
    const existingHash = sha256("other content\n");
    const existingDb = JSON.stringify({ "/other": existingHash });

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return existingDb;
    });

    trustProject("/myproject");

    const written = mockWriteFileSync.mock.calls[0]![1] as string;
    const parsed = JSON.parse(written) as Record<string, string>;
    expect(parsed["/other"]).toBe(existingHash);
    expect(typeof parsed["/myproject"]).toBe("string");
    expect(parsed["/myproject"]).toHaveLength(64); // sha256 hex
  });

  it("overwrites stale hash when content changes", () => {
    const oldContent = "editor = vim\n";
    const newContent = "editor = nano\n";
    const oldHash = sha256(oldContent);
    const existingDb = JSON.stringify({ "/proj": oldHash });

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return newContent;
      return existingDb;
    });

    trustProject("/proj");

    const written = mockWriteFileSync.mock.calls[0]![1] as string;
    const parsed = JSON.parse(written) as Record<string, string>;
    const newHash = sha256(newContent);
    expect(parsed["/proj"]).toBe(newHash);
    expect(parsed["/proj"]).not.toBe(oldHash);
  });
});

describe("assertTrusted", () => {
  it("does not throw when no .summon file exists", () => {
    mockExistsSync.mockReturnValue(false);
    expect(() => assertTrusted("/some/dir")).not.toThrow();
  });

  it("throws SummonError when .summon exists but is not trusted", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false; // trust.json doesn't exist
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    expect(() => assertTrusted("/some/dir")).toThrow(SummonError);
  });

  it("throws with the correct message mentioning summon trust command", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    expect(() => assertTrusted("/some/dir")).toThrow(/summon trust \/some\/dir/);
  });

  it("throws with message mentioning --no-project-config", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    expect(() => assertTrusted("/some/dir")).toThrow(/--no-project-config/);
  });

  // U3-F follow-up: the file that appears after readTrustedSummonFile found none reaches this check. It throws the
  // class the trust prompt and `session --all` key on, with exactly the bytes it checked, so trusting it trusts those.
  it("throws UntrustedSummonError carrying the checked bytes, so session --all skips it and the prompt can trust it", () => {
    mockExistsSync.mockImplementation((p: string) => p.endsWith(".summon"));
    mockReadFileSync.mockReturnValue("editor = vim\n");
    let caught: unknown;
    try { assertTrusted("/some/dir"); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(UntrustedSummonError);
    expect(caught).toMatchObject({ dir: "/some/dir", content: "editor = vim\n", changed: false });
  });

  it("does not throw when .summon exists and is trusted", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ "/some/dir": hash });
    });

    expect(() => assertTrusted("/some/dir")).not.toThrow();
  });
});

// W3-S B: assertTrusted reads .summon once and checks those bytes, so the bytes it reports are the bytes it checked and
// no second read can see a different file.
describe("assertTrusted reads .summon once", () => {
  const summonReads = () => mockReadFileSync.mock.calls.filter((call) => String(call[0]).endsWith(".summon")).length;

  it("passes a .summon whose content is trusted, after one read", () => {
    const content = "editor = vim\n";
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => (p.endsWith(".summon") ? content : JSON.stringify({ "/some/dir": sha256(content) })));
    expect(() => assertTrusted("/some/dir")).not.toThrow();
    expect(summonReads()).toBe(1);
  });

  it("refuses an untrusted .summon after one read, carrying exactly the bytes it read", () => {
    const reads = ["editor = vim\n", "editor = trusted-later\n"];
    mockExistsSync.mockImplementation((p: string) => p.endsWith(".summon") || p === TRUST_FILE);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return reads.shift();
      // Only the second version is trusted: a second read would pass the check with bytes nobody reported.
      return JSON.stringify({ "/some/dir": sha256("editor = trusted-later\n") });
    });
    let caught: unknown;
    try { assertTrusted("/some/dir"); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(UntrustedSummonError);
    expect(caught).toMatchObject({ content: "editor = vim\n", changed: true });
    expect(summonReads()).toBe(1);
  });
});

describe("path normalization", () => {
  it("trusting via relative path (.) is found when queried with absolute path", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    const absPath = "/home/testuser/myproject";

    // realpathSync resolves "." to the absolute path
    mockRealpathSync.mockImplementation((p: string) => {
      if (p === ".") return absPath;
      return p;
    });

    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      if (p === TRUST_FILE) return false; // no existing trust.json before write
      return false;
    });
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      // After trust is written, simulate reading it back
      return JSON.stringify({ [absPath]: hash });
    });

    // Trust via relative path "."
    trustProject(".");

    // Verify the DB was written with the absolute key
    const written = mockWriteFileSync.mock.calls[0]![1] as string;
    const parsed = JSON.parse(written) as Record<string, string>;
    expect(parsed[absPath]).toBe(hash);
    expect(parsed["."]).toBeUndefined();

    // Now isTrusted with the absolute path should return true
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ [absPath]: hash });
    });

    expect(isTrusted(absPath)).toBe(true);
  });

  it("trusting via absolute path is found when queried with relative path (.)", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    const absPath = "/home/testuser/myproject";

    // realpathSync normalizes both absolute path and "." to absPath
    mockRealpathSync.mockImplementation((p: string) => {
      if (p === "." || p === absPath) return absPath;
      return p;
    });

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ [absPath]: hash });
    });

    // isTrusted with "." should normalize to absPath and find the trust entry
    expect(isTrusted(".")).toBe(true);
  });
});

describe("isTrusted mtime memoization", () => {
  it("does not rehash on second call when mtime is unchanged", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    mockStatSync.mockReturnValue({ mtimeMs: 5000 });
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ "/proj": hash });
    });
    mockExistsSync.mockReturnValue(true);

    isTrusted("/proj");
    isTrusted("/proj");

    // readFileSync for .summon should be called only once (second call hits cache)
    const summonCalls = mockReadFileSync.mock.calls.filter((args: unknown[]) => typeof args[0] === "string" && args[0].endsWith(".summon"));
    expect(summonCalls.length).toBe(1);
  });

  it("rehashes when mtime changes", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    mockStatSync.mockReturnValueOnce({ mtimeMs: 5000 }).mockReturnValueOnce({ mtimeMs: 6000 });
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ "/proj": hash });
    });
    mockExistsSync.mockReturnValue(true);

    isTrusted("/proj");
    isTrusted("/proj");

    const summonCalls = mockReadFileSync.mock.calls.filter((args: unknown[]) => typeof args[0] === "string" && args[0].endsWith(".summon"));
    expect(summonCalls.length).toBe(2);
  });

  it("returns true immediately when file does not exist (no statSync call)", () => {
    mockExistsSync.mockReturnValue(false);

    expect(isTrusted("/proj")).toBe(true);
    expect(mockStatSync).not.toHaveBeenCalled();
    expect(mockReadFileSync).not.toHaveBeenCalled();
  });
});

describe("isTrusted TOCTOU branch", () => {
  it("returns true when statSync throws ENOENT (file vanished between existsSync and statSync)", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    const enoentError = Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" });
    mockStatSync.mockImplementation(() => { throw enoentError; });

    expect(isTrusted("/some/dir")).toBe(true);
  });
});

describe("assertTrustedContent", () => {
  it("does not throw when content hash matches stored trust entry", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ "/some/dir": hash }));

    expect(() => assertTrustedContent("/some/dir", content)).not.toThrow();
  });

  it("throws SummonError when content hash does not match stored trust entry", () => {
    const content = "editor = vim\n";
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ "/some/dir": "wronghash" }));

    expect(() => assertTrustedContent("/some/dir", content)).toThrow(SummonError);
  });

  it("throws SummonError when directory has no entry in the trust database", () => {
    const content = "editor = vim\n";
    mockExistsSync.mockReturnValue(false);

    expect(() => assertTrustedContent("/some/dir", content)).toThrow(SummonError);
  });

  it("throws with message mentioning summon trust command", () => {
    const content = "editor = vim\n";
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ "/some/dir": "wronghash" }));

    expect(() => assertTrustedContent("/some/dir", content)).toThrow(/summon trust \/some\/dir/);
  });

  it("resolves symlinked targetDir to realpath before lookup (#471: /tmp -> /private/tmp)", () => {
    // Simulate: trustProject stored the key as the real path "/private/tmp/myproject"
    // but assertTrustedContent is called with the symlinked path "/tmp/myproject"
    const content = "editor = vim\n";
    const hash = sha256(content);
    const realPath = "/private/tmp/myproject";
    const symlinkPath = "/tmp/myproject";

    // realpathSync resolves symlinkPath -> realPath
    mockRealpathSync.mockImplementation((p: string) => {
      if (p === symlinkPath) return realPath;
      return p;
    });

    // Trust database has the real path as key
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockReturnValue(JSON.stringify({ [realPath]: hash }));

    // This should NOT throw: symlinked path should normalize to realPath for lookup
    expect(() => assertTrustedContent(symlinkPath, content)).not.toThrow();
  });
});

// SE-L3 #610: assertTrusted and assertTrustedContent must agree for a trusted file.
// This consistency test guards against the two entrypoints diverging in their trust decision.
describe("SE-L3 #610: assertTrusted and assertTrustedContent consistency", () => {
  it("both functions pass (do not throw) for a trusted file", () => {
    const content = "editor = vim\nsidebar = lazygit\n";
    const hash = sha256(content);

    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ "/some/dir": hash });
    });

    // assertTrustedContent: receives the pre-read content bytes
    expect(() => assertTrustedContent("/some/dir", content)).not.toThrow();
    // assertTrusted: re-reads from disk internally (mocked to return same content)
    expect(() => assertTrusted("/some/dir")).not.toThrow();
  });

  it("both functions throw for an untrusted file (hash mismatch)", () => {
    const content = "editor = vim\n";

    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false; // trust.json absent → untrusted
    });
    mockReadFileSync.mockReturnValue(content);

    expect(() => assertTrustedContent("/some/dir", content)).toThrow(SummonError);
    expect(() => assertTrusted("/some/dir")).toThrow(SummonError);
  });
});

describe("assertTrusted fail-closed", () => {
  it.each([
    ["EIO", "EIO: i/o error, read", /^\/some\/dir\/\.summon cannot be read \(EIO: i\/o error\)\. Restore access to it, then retry\.$/],
    [undefined, "out of memory", /^out of memory$/],
    ["EACCES", "EACCES: permission denied, open '/some/dir/.summon'", /^\/some\/dir\/\.summon cannot be read \(EACCES: permission denied\)\. Restore access to it, then retry\.$/],
  ])("throws when .summon cannot be read (%s)", (code, message, said) => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false; // trust.json doesn't exist
    });

    const permError = Object.assign(new Error(message), { code });
    mockReadFileSync.mockImplementation((_p: string) => {
      throw permError;
    });

    expect(() => assertTrusted("/some/dir")).toThrow(said);
  });

  // Review of v2.3.13: a network volume that does not answer made the launch go on without the project settings.
  it.each([["EIO", true], ["ESTALE", true], ["ETIMEDOUT", true], ["ENOENT", false], ["ENOTDIR", false], ["ELOOP", false]])("when the check for .summon fails with %s: refused %s", (code, refused) => {
    mockExistsSync.mockReturnValue(false);
    mockStatSync.mockImplementation(() => { throw Object.assign(new Error(`${code}: why, stat '/some/dir/.summon'`), { code }); });
    const check = () => assertTrusted("/some/dir");
    if (refused) expect(check).toThrow(new SummonError(`/some/dir/.summon cannot be read (${code}: why). Restore access to it, then retry.`));
    else expect(check).not.toThrow();
  });
});

// BE-M3 #492: saveTrustDb should use atomic write (write .tmp then rename)
describe("saveTrustDb atomic write (BE-M3 #492)", () => {
  it("does not call writeFileSync with the final path directly (uses tmp then rename)", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    trustProject("/myproject");

    // The write should NOT go directly to TRUST_FILE
    // Instead it should go to TRUST_FILE + ".tmp" and then renameSync
    const directWrites = mockWriteFileSync.mock.calls.filter(
      (args: unknown[]) => args[0] === TRUST_FILE,
    );
    expect(directWrites.length).toBe(0);
  });

  it("writes to a .tmp file and renames to final path", () => {
    const mockRenameSync = vi.fn();
    vi.doMock("node:fs", async () => {
      const original = await vi.importActual<typeof import("node:fs")>("node:fs");
      return { ...original, renameSync: mockRenameSync };
    });

    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    trustProject("/myproject");

    // Verify the write went to the .tmp path
    const tmpWrites = mockWriteFileSync.mock.calls.filter(
      (args: unknown[]) => typeof args[0] === "string" && String(args[0]).endsWith(".tmp"),
    );
    expect(tmpWrites.length).toBeGreaterThan(0);
  });
});

// BE-M4 #493: loadTrustDb should warn to stderr for corrupt JSON (not silent)
describe("loadTrustDb corrupt JSON warning (BE-M4 #493)", () => {
  it("logs a warning to stderr when trust.json contains malformed JSON", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      // trust.json exists but contains invalid JSON
      mockExistsSync.mockImplementation((p: string) => {
        if (p === TRUST_FILE) return true;
        if (p.endsWith(".summon")) return true;
        return false;
      });
      mockReadFileSync.mockImplementation((p: string) => {
        if (p === TRUST_FILE) return "not valid json {{{";
        return "editor = vim\n"; // .summon content
      });

      // Calling isTrusted will trigger loadTrustDb
      isTrusted("/some/dir");

      const stderrCalls = stderrSpy.mock.calls.map((c) => String(c[0]));
      const hasWarning = stderrCalls.some((msg) => msg.includes(TRUST_FILE) || msg.includes("trust") || msg.includes("corrupt") || msg.includes("warn"));
      expect(hasWarning).toBe(true);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  // Charter finding locks-reads F1 (v2.3.7): each read of an unreadable database printed the warning again, so
  // `summon doctor --verbose` and a dry run said it twice and `summon ports` once for each project.
  it("says it once while the database stays unreadable, and again when it changed or was readable in between", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      let content = "not valid json {{{";
      mockExistsSync.mockImplementation((p: string) => p === TRUST_FILE || p.endsWith(".summon"));
      mockReadFileSync.mockImplementation((p: string) => (p === TRUST_FILE ? content : "editor = vim\n"));
      const warnings = (): string[] => stderrSpy.mock.calls.map((c) => String(c[0])).filter((line) => line.includes("trust database"));
      // One refusal reads the database twice (the check, then whether the project was trusted before).
      const refuse = (dir: string): void => expect(() => assertTrustedContent(dir, "editor = vim\n")).toThrow(UntrustedSummonError);

      refuse("/some/dir");
      refuse("/other/dir");
      expect(warnings()).toHaveLength(1);
      expect(warnings()[0]).toContain(`could not read trust database at ${TRUST_FILE}`);

      content = "[]"; // another fault: said
      refuse("/some/dir");
      expect(warnings()).toHaveLength(2);
      expect(warnings()[1]).toContain("has an unexpected shape");

      content = "{}"; // readable: nothing to say, and the next fault is news again
      refuse("/some/dir");
      expect(warnings()).toHaveLength(2);
      content = "[]";
      refuse("/some/dir");
      expect(warnings()).toHaveLength(3);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("does NOT warn to stderr for ENOENT (missing trust.json is normal)", () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      // trust.json does not exist
      mockExistsSync.mockReturnValue(false);

      isTrusted("/some/dir"); // returns true when no .summon file

      expect(stderrSpy).not.toHaveBeenCalled();
      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      stderrSpy.mockRestore();
      consoleErrorSpy.mockRestore();
    }
  });
});

// SE-L2 #495: assertTrusted must fail closed on non-OS errors (e.g. TypeError)
describe("assertTrusted non-ENOENT fail-closed (SE-L2 #495)", () => {
  it("does NOT grant trust when isTrusted throws a TypeError (non-OS error)", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });

    // Simulate a TypeError (no .code property) when reading .summon
    mockReadFileSync.mockImplementation(() => {
      throw new TypeError("Cannot read properties of undefined");
    });

    // Should NOT pass silently — must throw (fail closed)
    expect(() => assertTrusted("/some/dir")).toThrow();
  });

  it("does NOT treat code===undefined as trusted (fail-closed fix)", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });

    // Non-OS error with no .code property
    const noCodeErr = new Error("Something unexpected");
    // (no .code set — this is the non-OS error case)
    mockReadFileSync.mockImplementation(() => {
      throw noCodeErr;
    });

    // This must NOT silently return (which would be fail-open)
    expect(() => assertTrusted("/some/dir")).toThrow();
  });

  it("returns without throwing for ENOENT on the .summon file (legitimate absent file)", () => {
    // .summon exists according to existsSync, but then vanishes (TOCTOU)
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });

    const enoentErr = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    mockStatSync.mockImplementation(() => { throw enoentErr; });

    // ENOENT from statSync means file vanished → safe to return without trusting/throwing
    expect(() => assertTrusted("/some/dir")).not.toThrow();
  });
});

describe("handleTrustCommand", () => {
  it("exits with error when no .summon file exists", () => {
    mockExistsSync.mockReturnValue(false);
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => { throw new Error("exit"); });
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(() => handleTrustCommand("/some/dir")).toThrow("exit");
    expect(exitSpy).toHaveBeenCalledWith(1);
    const allWrites = writeSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(allWrites).toContain("No .summon file found");
    expect(allWrites).toContain("summon: error:");

    exitSpy.mockRestore();
    writeSpy.mockRestore();
  });

  it("prints confirmation when .summon file is trusted", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    handleTrustCommand("/myproject");

    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Trusted .summon file"));
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("SHA-256"));
    logSpy.mockRestore();
  });

  it("writes to trust.json when trusting a project", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    handleTrustCommand("/myproject");

    expect(mockWriteFileSync).toHaveBeenCalled();
    logSpy.mockRestore();
  });
});

// BE-L1 #545: trust.ts must import TRUST_FILE and CONFIG_DIR from paths.ts
// The canonical constants in paths.ts must resolve to the same value as what trust.ts uses.
describe("BE-L1 #545: TRUST_FILE and CONFIG_DIR match paths.ts exports", () => {
  it("TRUST_FILE used by trust.ts matches the canonical export from paths.ts", () => {
    // paths.ts is the single source of truth for path constants.
    // The path mocked in the test (TRUST_FILE constant) must equal what paths.ts exports.
    // Since vi.mock("node:os") sets homedir() -> "/home/testuser", both should resolve
    // to the same value when paths.ts also uses homedir() at module load time.
    // This test locks in that trust.ts imports from paths.ts (not a local re-derivation).
    expect(TRUST_FILE).toBe(PATH_TRUST_FILE);
  });

  it("CONFIG_DIR used by trust.ts (via saveTrustDb mkdirSync) matches paths.ts export", () => {
    // When trustProject runs, mkdirSync is called with CONFIG_DIR.
    // If trust.ts imports CONFIG_DIR from paths.ts, this will equal PATH_CONFIG_DIR.
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      return false;
    });
    mockReadFileSync.mockReturnValue("editor = vim\n");

    trustProject("/myproject");

    expect(mockMkdirSync).toHaveBeenCalledWith(
      PATH_CONFIG_DIR,
      expect.objectContaining({ recursive: true }),
    );
  });
});

// BE-H1 (#590): isTrusted path normalization — .summon path must use realpath not raw dir
describe("BE-H1 (#590): isTrusted uses normalizedDir for .summon path (symlink consistency)", () => {
  it("isTrusted reads .summon via the realpath, not the symlink path", () => {
    const symlinkDir = "/tmp/myproject";
    const realDir = "/private/tmp/myproject";
    const content = "editor = vim\n";
    const hash = sha256(content);

    // realpathSync maps symlink → real
    mockRealpathSync.mockImplementation((p: string) => {
      if (p === symlinkDir) return realDir;
      return p;
    });

    // Track which paths existsSync and readFileSync are called with
    const existsPaths: string[] = [];
    const readPaths: string[] = [];

    mockExistsSync.mockImplementation((p: string) => {
      existsPaths.push(p);
      return p.endsWith(".summon") || p === `${realDir}/.summon`;
    });

    mockReadFileSync.mockImplementation((p: string) => {
      readPaths.push(p);
      if (p.endsWith(".summon")) return content;
      return JSON.stringify({ [realDir]: hash });
    });

    isTrusted(symlinkDir);

    // All .summon reads must use the realpath, NOT the symlink path
    const summonExistsCalls = existsPaths.filter(p => p.includes(".summon"));
    const summonReadCalls = readPaths.filter(p => p.includes(".summon"));
    for (const p of [...summonExistsCalls, ...summonReadCalls]) {
      expect(p.startsWith(realDir)).toBe(true);
      expect(p.startsWith(symlinkDir)).toBe(false);
    }
  });
});

// SE-L1 #556: corrupt/unreadable trust.json must return false (fail-closed)
describe("SE-L1 #556: corrupt trust.json fail-closed invariant", () => {
  it("isTrusted returns false when trust.json contains invalid JSON (fail-closed)", () => {
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      if (p === TRUST_FILE) return true;
      return false;
    });
    mockReadFileSync.mockImplementation((p: string) => {
      if (p === TRUST_FILE) return "not-valid-json{{{";
      return "editor = vim\n"; // .summon content
    });

    // Corrupt trust.json must never grant trust — must return false
    expect(isTrusted("/some/dir")).toBe(false);
  });

  it("isTrusted returns false when trust.json is an empty object {} (no entry for path)", () => {
    const content = "editor = vim\n";
    // Simulate a previously-trusted path: the DB is now empty (e.g. after a reset or corruption)
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      if (p === TRUST_FILE) return true;
      return false;
    });
    mockReadFileSync.mockImplementation((p: string) => {
      if (p === TRUST_FILE) return JSON.stringify({}); // empty — no entries
      return content;
    });

    // File has a .summon, but there is no entry in the DB — must be blocked (fail-closed)
    expect(isTrusted("/previously/trusted/dir")).toBe(false);
  });

  it("isTrusted returns false when trust.json is valid JSON but contains a different path's hash", () => {
    const content = "editor = vim\n";
    const hash = sha256(content);
    // DB has the hash under a DIFFERENT directory key
    mockExistsSync.mockImplementation((p: string) => {
      if (p.endsWith(".summon")) return true;
      if (p === TRUST_FILE) return true;
      return false;
    });
    mockReadFileSync.mockImplementation((p: string) => {
      if (p === TRUST_FILE) return JSON.stringify({ "/other/dir": hash });
      return content;
    });

    // Our target dir is NOT in the DB — must be blocked
    expect(isTrusted("/our/dir")).toBe(false);
  });
});

/** The trust DB as last written through the atomic tmp+rename (null when nothing was written). */
function writtenTrustDb(): Record<string, unknown> | null {
  const call = mockWriteFileSync.mock.calls.at(-1) as [string, string] | undefined;
  return call ? JSON.parse(call[1]) as Record<string, unknown> : null;
}

/** A trust DB in trust.json and `.summon` content on disk. */
function onDisk(db: Record<string, unknown> | null, summon = "editor = vim\n"): void {
  mockExistsSync.mockImplementation((p: string) => p.endsWith(".summon") || (p === TRUST_FILE && db !== null));
  mockReadFileSync.mockImplementation((p: string) => (p === TRUST_FILE ? JSON.stringify(db) : summon));
}

describe("UX-M4: the trust message says when a trusted .summon changed", () => {
  it("assertTrustedContent: a stored hash for the directory means the file changed since it was trusted", () => {
    onDisk({ "/some/dir": sha256("editor = nvim\n") });
    expect(() => assertTrustedContent("/some/dir", "editor = vim\n")).toThrow(/changed since you trusted it/);
    expect(() => assertTrustedContent("/some/dir", "editor = vim\n")).toThrow(/summon trust \/some\/dir.*--no-project-config/s);
  });

  it("assertTrustedContent: never trusted keeps the original message", () => {
    onDisk({ "/other": sha256("x") });
    let caught: unknown;
    try { assertTrustedContent("/some/dir", "editor = vim\n"); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(SummonError);
    expect((caught as Error).message).toBe("This project has a .summon file.\nRun 'summon trust /some/dir' to allow it, or use --no-project-config to skip it.");
  });

  it("assertTrusted: a changed file says so too", () => {
    onDisk({ "/some/dir": sha256("editor = nvim\n") });
    expect(() => assertTrusted("/some/dir")).toThrow(/changed since you trusted it/);
  });

  it("the error carries the exact bytes that were checked, and whether they changed", () => {
    onDisk({ "/some/dir": sha256("old\n") });
    let caught: unknown;
    try { assertTrustedContent("/some/dir", "editor = vim\n"); } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(UntrustedSummonError);
    expect(caught).toMatchObject({ dir: "/some/dir", content: "editor = vim\n", changed: true });
  });
});

describe("BE-L3: trust values must be strings", () => {
  it("a non-string value counts as never trusted, not as a changed file", () => {
    onDisk({ "/some/dir": 42 });
    expect(() => assertTrustedContent("/some/dir", "editor = vim\n")).toThrow(/^This project has a \.summon file\./);
  });

  it("trustProject keeps the hashes and drops the other entries", () => {
    onDisk({ "/a": sha256("a"), "/b": { nested: true }, "/c": null, "/d": 7, "/e": "", "/f": " ", "/g": "aaaa", "/h": sha256("h").toUpperCase() });
    trustProject("/myproject");
    expect(writtenTrustDb()).toEqual({ "/a": sha256("a"), "/myproject": sha256("editor = vim\n") });
  });
});

describe("UX-M4: withTrustPrompt offers to trust and launch on a TTY", () => {
  const checked = "editor = vim\n";
  /** An attempt that fails the trust gate until the checked bytes are trusted, then launches. */
  function gatedLaunch() {
    return vi.fn(async () => {
      assertTrustedContent("/proj", checked);
      return "launched" as const;
    });
  }
  function io(answer: boolean | Error, interactive = true) {
    const output: string[] = [];
    const confirm = vi.fn(async () => { if (answer instanceof Error) throw answer; return answer; });
    return { output, confirm, io: { interactive, confirm, write: (text: string) => { output.push(text); } } };
  }
  /** After a trust write, trust.json holds what was written. */
  function persistTrustWrites(): void {
    mockRenameSync.mockImplementation(() => {
      const db = writtenTrustDb();
      onDisk(db, "editor = something else on disk now\n");
    });
  }

  it("non-TTY: rethrows the untrusted error unchanged, asks nothing and writes nothing", async () => {
    onDisk(null);
    const attempt = gatedLaunch();
    const t = io(true, false);
    await expect(withTrustPrompt(attempt, t.io)).rejects.toThrow(/^This project has a \.summon file\./);
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.output).toEqual([]);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });

  it("yes: shows the file, trusts exactly the bytes that were checked (not the file now on disk) and launches once more", async () => {
    onDisk(null, "editor = something else on disk now\n");
    persistTrustWrites();
    const attempt = gatedLaunch();
    const t = io(true);
    await expect(withTrustPrompt(attempt, t.io)).resolves.toBe("launched");
    expect(t.confirm).toHaveBeenCalledWith("Trust this file and continue?");
    const shown = t.output.join("");
    expect(shown).toContain("/proj/.summon is not trusted yet");
    expect(shown).toContain("editor = vim");
    expect(writtenTrustDb()).toEqual({ "/proj": sha256(checked) });
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("a changed file is introduced as changed since you trusted it", async () => {
    onDisk({ "/proj": sha256("editor = nvim\n") });
    persistTrustWrites();
    const t = io(true);
    await withTrustPrompt(gatedLaunch(), t.io);
    expect(t.output.join("")).toContain("/proj/.summon changed since you trusted it");
  });

  it("no: a user cancel (exit 130) that trusts nothing and launches nothing more", async () => {
    onDisk(null);
    const attempt = gatedLaunch();
    const t = io(false);
    const result = withTrustPrompt(attempt, t.io);
    await expect(result).rejects.toBeInstanceOf(PromptCancelled);
    expect(exitCodeFor(await result.catch((error: unknown) => error))).toBe(CANCELLED_EXIT_CODE);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
    expect(attempt).toHaveBeenCalledTimes(1);
  });

  it("Ctrl+C or Escape at the prompt is the same cancel", async () => {
    onDisk(null);
    const t = io(new PromptCancelled());
    await expect(withTrustPrompt(gatedLaunch(), t.io)).rejects.toBeInstanceOf(PromptCancelled);
    expect(mockWriteFileSync).not.toHaveBeenCalled();
  });

  // Review of e9b60b2: the monitor is one process. Its second trust prompt came without the warning, although a yes
  // there replaces the damaged database. Each prompted attempt says the fault once.
  it("a damaged trust database is named once at each prompt of one process", async () => {
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    try {
      mockExistsSync.mockImplementation((p: string) => p === TRUST_FILE);
      mockReadFileSync.mockImplementation(() => '{ "/one": "aaaa", ');
      const warnings = (): number => stderrSpy.mock.calls.filter((c) => String(c[0]).includes("trust database")).length;
      await expect(withTrustPrompt(gatedLaunch(), io(false).io)).rejects.toBeInstanceOf(PromptCancelled);
      expect(warnings()).toBe(1);
      await expect(withTrustPrompt(gatedLaunch(), io(false).io)).rejects.toBeInstanceOf(PromptCancelled);
      expect(warnings()).toBe(2);
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it("asks once: a second trust failure (the file changed again) is rethrown", async () => {
    onDisk(null);
    const attempt = vi.fn(async () => { assertTrustedContent("/proj", `editor = ${attempt.mock.calls.length}\n`); });
    const t = io(true);
    await expect(withTrustPrompt(attempt, t.io)).rejects.toBeInstanceOf(SummonError);
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(attempt).toHaveBeenCalledTimes(2);
  });

  it("session --all invariant: the untrusted error is still a SummonError, which session --all skips without asking", () => {
    expect(new UntrustedSummonError("/proj", "x", false)).toBeInstanceOf(SummonError);
  });

  it("an error without checked bytes (assertTrusted) is rethrown without a prompt", async () => {
    const t = io(true);
    await expect(withTrustPrompt(async () => { throw new SummonError("plain"); }, t.io)).rejects.toThrow("plain");
    expect(t.confirm).not.toHaveBeenCalled();
  });

  it("other errors pass through untouched", async () => {
    const t = io(true);
    await expect(withTrustPrompt(async () => { throw new Error("boom"); }, t.io)).rejects.toThrow("boom");
    expect(t.confirm).not.toHaveBeenCalled();
  });

  it("invisible format characters in the shown file are escaped, so no text hides in it", async () => {
    const hidden = "editor = vim\u2060\u2064\ufeff\u00ad\u2028\u2029x\n";
    onDisk(null);
    const t = io(false);
    await expect(withTrustPrompt(async () => { assertTrustedContent("/proj", hidden); }, t.io)).rejects.toBeInstanceOf(PromptCancelled);
    const shown = t.output.join("");
    expect(shown).not.toMatch(/[\u2060-\u2064\ufeff\u00ad\u2028\u2029]/);
    expect(shown).toContain("  editor = vim\\u2060\\u2064\\ufeff\\u00ad\\u2028\\u2029x");
  });

  it("control and bidi characters in the shown file are escaped, never sent to the terminal", async () => {
    const hostile = "editor = vim\x1b]0;pwned\x07\u202e\u200b\tx\r\nsidebar = htop\n";
    onDisk(null);
    const t = io(false);
    await expect(withTrustPrompt(async () => { assertTrustedContent("/proj", hostile); }, t.io)).rejects.toBeInstanceOf(PromptCancelled);
    const shown = t.output.join("");
    // eslint-disable-next-line no-control-regex -- the point is to find raw control characters
    expect(shown).not.toMatch(/[\x1b\x07\u202e\u200b\r]/);
    // Line by line: each line is escaped and indented, a tab stays a tab, and CRLF reads as one line break.
    expect(shown).toContain("  editor = vim\\u001b]0;pwned\\u0007\\u202e\\u200b\tx\n  sidebar = htop");
  });
});

describe("SE-L5: a trust grant is one locked read-modify-write of trust.json", () => {
  it.each(["trustProject", "withTrustPrompt"] as const)("%s reads, merges and publishes trust.json inside withFileLock(TRUST_FILE)", async (entry) => {
    const other = { "/other": sha256("other\n") };
    mockExistsSync.mockReturnValue(true);
    mockReadFileSync.mockImplementation((p: string) => {
      if (p !== TRUST_FILE) return "editor = vim\n";
      lockEvents.push("read db");
      return JSON.stringify(other);
    });
    mockRenameSync.mockImplementation((_from: string, to: string) => { lockEvents.push(`publish ${to}`); });
    if (entry === "trustProject") {
      trustProject("/proj");
    } else {
      let attempts = 0;
      await withTrustPrompt(async () => {
        if (attempts++ === 0) assertTrustedContent("/proj", "editor = vim\n");
      }, { interactive: true, confirm: async () => true, write: () => {} });
    }
    const start = lockEvents.indexOf(`lock ${TRUST_FILE}`);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(lockEvents.slice(start)).toEqual([`lock ${TRUST_FILE}`, "label trust", "read db", `publish ${TRUST_FILE}`, `unlock ${TRUST_FILE}`]);
    expect(writtenTrustDbAfterLock()).toEqual({ ...other, "/proj": sha256("editor = vim\n") });
  });

  function writtenTrustDbAfterLock(): Record<string, string> {
    const call = mockWriteFileSync.mock.calls.find((args: unknown[]) => String(args[0]).startsWith(`${TRUST_FILE}.`));
    return JSON.parse(String(call![1])) as Record<string, string>;
  }
});
