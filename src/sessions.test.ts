import { describe, it, expect, vi, beforeEach, afterAll } from "vitest";
import * as fs from "node:fs";
import { execFileSync } from "node:child_process";
import { SESSIONS_DIR as TEST_SESSIONS_DIR } from "./paths.js";

vi.mock("./paths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./paths.js")>();
  const { mkdtempSync } = await vi.importActual<typeof import("node:fs")>("node:fs");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  return { ...real, SESSIONS_DIR: mkdtempSync(join(tmpdir(), "summon-session-test-")) };
});

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, readFileSync: vi.fn(fs.readFileSync), writeFileSync: vi.fn(fs.writeFileSync), renameSync: vi.fn(fs.renameSync), statSync: vi.fn(fs.statSync), openSync: vi.fn(fs.openSync), fstatSync: vi.fn(fs.fstatSync), readSync: vi.fn(fs.readSync) };
});

// Mock node:path so we can spy on resolve for the traversal-guard test
vi.mock("node:path", async () => {
  const real = await vi.importActual<typeof import("node:path")>("node:path");
  return {
    ...real,
    resolve: vi.fn((...args: string[]) => real.resolve(...args)),
    join: vi.fn((...args: string[]) => real.join(...args)),
  };
});

// Import mocked path.resolve so traversal-guard tests can override it
import { resolve as pathResolve } from "node:path";
import { spawnFifoWriter } from "./fixtures/blocked-fifo-writer.js";

import {
  isValidSessionName,
  sessionPath,
  listSessions,
  readSession,
  writeSession,
  deleteSession,
} from "./sessions.js";

const { statSync: realStatSync } = await vi.importActual<typeof import("node:fs")>("node:fs");

/** What the path check of session `name` sees; every other path is read for real. */
function pathCheckSees(name: string, stat: { isFile(): boolean; size: number }): void {
  const path = sessionPath(name);
  vi.mocked(fs.statSync).mockImplementation(((at: string, options: undefined) => at === path ? stat : realStatSync(at, options)) as unknown as typeof fs.statSync);
}

beforeEach(() => {
  vi.mocked(fs.renameSync).mockReset();
  vi.mocked(fs.statSync).mockReset();
  fs.rmSync(TEST_SESSIONS_DIR, { recursive: true, force: true });
  fs.mkdirSync(TEST_SESSIONS_DIR);
});

afterAll(() => fs.rmSync(TEST_SESSIONS_DIR, { recursive: true, force: true }));

describe("isValidSessionName", () => {
  it("accepts valid names", () => {
    expect(isValidSessionName("foo")).toBe(true);
    expect(isValidSessionName("my-session")).toBe(true);
    expect(isValidSessionName("MySession1")).toBe(true);
    expect(isValidSessionName("a")).toBe(true);
  });

  it("rejects invalid names", () => {
    expect(isValidSessionName("")).toBe(false);
    expect(isValidSessionName("1foo")).toBe(false);
    expect(isValidSessionName("foo bar")).toBe(false);
    expect(isValidSessionName("foo/bar")).toBe(false);
    expect(isValidSessionName("foo=bar")).toBe(false);
  });
});

describe("sessionPath", () => {
  it("returns path under SESSIONS_DIR for valid name", () => {
    const p = sessionPath("mysession");
    expect(p).toBe(`${TEST_SESSIONS_DIR}/mysession`);
  });

  it("rejects names with invalid characters", () => {
    expect(() => sessionPath("foo bar")).toThrow("Invalid session name");
    expect(() => sessionPath("foo=bar")).toThrow("Invalid session name");
    expect(() => sessionPath("")).toThrow("Invalid session name");
  });

  it("rejects names containing /", () => {
    expect(() => sessionPath("foo/bar")).toThrow("Invalid session name");
  });

  it("rejects names with ..", () => {
    expect(() => sessionPath("..")).toThrow("Invalid session name");
  });
});

describe("writeSession + readSession round-trip", () => {
  it("preserves project order", () => {
    writeSession("mywork", ["projectA", "projectB", "projectC"]);
    const result = readSession("mywork");
    expect(result).toEqual(["projectA", "projectB", "projectC"]);
  });

  it("returns null for non-existent session", () => {
    expect(readSession("nonexistent")).toBeNull();
  });

  it("strips # comments and blank lines", () => {
    const filePath = `${TEST_SESSIONS_DIR}/commented`;
    fs.writeFileSync(filePath, "# this is a comment\nprojectA\n\nprojectB\n# another comment\nprojectC\n");
    const result = readSession("commented");
    expect(result).toEqual(["projectA", "projectB", "projectC"]);
  });

  it("handles CRLF line endings and preserves order", () => {
    const filePath = `${TEST_SESSIONS_DIR}/crlf-session`;
    fs.writeFileSync(filePath, "projectA\r\nprojectB\r\nprojectC\r\n");
    const result = readSession("crlf-session");
    expect(result).toEqual(["projectA", "projectB", "projectC"]);
  });

  it("handles CR-only line endings", () => {
    const filePath = `${TEST_SESSIONS_DIR}/cr-session`;
    fs.writeFileSync(filePath, "projectA\rprojectB\rprojectC\r");
    const result = readSession("cr-session");
    expect(result).toEqual(["projectA", "projectB", "projectC"]);
  });
});

describe("listSessions", () => {
  it("returns empty array when SESSIONS_DIR does not exist", () => {
    fs.rmdirSync(TEST_SESSIONS_DIR);
    expect(listSessions()).toEqual([]);
  });

  it("returns sorted session names", () => {
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/zebra`, "projA\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/alpha`, "projB\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/mango`, "projC\n");
    const result = listSessions();
    expect(result).toEqual(["alpha", "mango", "zebra"]);
  });

  // BE-M4 #605: orphaned .tmp and dotfiles must not appear in session list
  it("filters out .tmp files (BE-M4 #605)", () => {
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/mywork`, "projA\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/mywork.12345.abc.tmp`, "projA\n");
    const result = listSessions();
    expect(result).toEqual(["mywork"]);
    expect(result).not.toContain("mywork.12345.abc.tmp");
  });

  it("filters out dotfiles (BE-M4 #605)", () => {
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/mywork`, "projA\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/.DS_Store`, "");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/.hidden`, "");
    const result = listSessions();
    expect(result).toEqual(["mywork"]);
    expect(result.some(n => n.startsWith("."))).toBe(false);
  });
});

describe("deleteSession", () => {
  it("returns true when session exists and deletes it", () => {
    writeSession("todelete", ["projA"]);
    expect(readSession("todelete")).not.toBeNull();
    const result = deleteSession("todelete");
    expect(result).toBe(true);
    expect(readSession("todelete")).toBeNull();
  });

  it("returns false when session does not exist", () => {
    expect(deleteSession("doesnotexist")).toBe(false);
  });
});

describe("writeSession validation", () => {
  it("rejects project names containing =", () => {
    expect(() => writeSession("s", ["valid", "bad=name"])).toThrow("Invalid project name");
  });

  it("rejects project names containing spaces", () => {
    expect(() => writeSession("s", ["valid", "bad name"])).toThrow("Invalid project name");
  });

  it("round trips valid project names and rejects an invalid leading hyphen", () => {
    const names = ["api.v2", "2demo", "_tools"];
    writeSession("s", names);
    expect(readSession("s")).toEqual(names);
    expect(() => writeSession("s", ["-invalid"])).toThrow("Invalid project name");
    expect(readSession("s")).toEqual(names);
  });

  it("reports an unlink failure without losing the saved group", () => {
    writeSession("group", ["api"]);
    fs.chmodSync(TEST_SESSIONS_DIR, 0o500);
    try {
      expect(() => deleteSession("group")).toThrow();
      expect(readSession("group")).toEqual(["api"]);
    } finally {
      fs.chmodSync(TEST_SESSIONS_DIR, 0o700);
    }
    expect(deleteSession("group")).toBe(true);
  });

  it("creates SESSIONS_DIR with mode 0o700 and file with mode 0o600", () => {
    writeSession("newses", ["projA"]);
    expect(fs.statSync(TEST_SESSIONS_DIR).mode & 0o777).toBe(0o700);
    expect(fs.statSync(sessionPath("newses")).mode & 0o777).toBe(0o600);
  });

  it("reads a session file that is a symlink (a dotfiles checkout); only replacing it is refused", () => {
    const target = pathResolve(TEST_SESSIONS_DIR, "..", `summon-session-link-target-${process.pid}`);
    fs.writeFileSync(target, "api\nweb\n");
    fs.mkdirSync(TEST_SESSIONS_DIR, { recursive: true });
    fs.symlinkSync(target, sessionPath("linked"));
    try {
      expect(listSessions()).toContain("linked");
      expect(readSession("linked")).toEqual(["api", "web"]);
      expect(() => writeSession("linked", ["worker"])).toThrow(`${sessionPath("linked")} is a symbolic link, so Summon does not replace it. Edit the file it leads to or remove the link, then retry.`);
      expect(fs.readFileSync(target, "utf8")).toBe("api\nweb\n");
    } finally {
      fs.rmSync(sessionPath("linked"), { force: true });
      fs.rmSync(target, { force: true });
    }
  });

  it("refuses an existing session symlink and preserves its target", () => {
    const target = sessionPath("other");
    fs.writeFileSync(target, "original");
    fs.symlinkSync(target, sessionPath("newses"));
    expect(() => writeSession("newses", ["projA"])).toThrow();
    expect(fs.lstatSync(sessionPath("newses")).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(target, "utf8")).toBe("original");
  });

  it("preserves the entire previous list during and after a failed write", () => {
    writeSession("work", ["original", "list"]);
    let seen: string[] | null = null;
    vi.mocked(fs.writeFileSync).mockImplementationOnce(() => {
      seen = readSession("work");
      throw new Error("write failed");
    });
    expect(() => writeSession("work", ["next"])).toThrow("write failed");
    expect(seen).toEqual(["original", "list"]);
    expect(readSession("work")).toEqual(["original", "list"]);
    expect(fs.readdirSync(TEST_SESSIONS_DIR)).toEqual(["work"]);
  });

  it("removes only its staging file when publication fails", () => {
    writeSession("work", ["original"]);
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/other.tmp`, "other writer");
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("rename failed"); });
    expect(() => writeSession("work", ["next"])).toThrow("rename failed");
    expect(readSession("work")).toEqual(["original"]);
    expect(fs.readdirSync(TEST_SESSIONS_DIR).sort()).toEqual(["other.tmp", "work"]);
  });
});

// QA-L2 #555: Traversal rejection — second guard in sessionPath (lines 16-18 of sessions.ts)
// The regex already blocks slashes and "..", but the path-resolution guard is defense-in-depth.
// We force resolve() to return a path outside SESSIONS_DIR to exercise that branch.
describe("sessionPath traversal guard (QA-L2 #555)", () => {
  it("throws 'Invalid session path' when resolve() escapes SESSIONS_DIR", () => {
    // Override resolve for the call made inside sessionPath to simulate a traversal escape.
    // The mocked node:path wraps the real module with a vi.fn, so mockReturnValueOnce only
    // affects the next call — which is the resolve(join(SESSIONS_DIR, name)) call inside
    // sessionPath(). SESSIONS_DIR_RESOLVED was already computed at module init using the real
    // resolve, so the guard comparison still works correctly.
    vi.mocked(pathResolve).mockReturnValueOnce("/etc/passwd");

    expect(() => sessionPath("validname")).toThrow("Invalid session path");
  });

  it("does NOT throw for a legitimately valid session name", () => {
    // Sanity-check: ensure the mock override is scoped (mockReturnValueOnce is consumed).
    // A real valid name must still resolve inside the sessions dir and not throw.
    expect(() => sessionPath("validname")).not.toThrow();
  });
});

// SE-L3 (#741): a session file is Summon's own config. A symlink to a regular file stays supported (dotfiles, documented
// in the user manual), but what the link reaches is checked like `.summon`: not a FIFO, device or directory, at most
// 1 MiB, and every line a project name, so a foreign file is refused by line number and never printed raw.
describe("readSession refuses what is not a session file (SE-L3, #741)", () => {
  const outside = (label: string) => pathResolve(TEST_SESSIONS_DIR, "..", `summon-session-${label}-${process.pid}`);

  it("refuses a symlink to a directory, naming the file", () => {
    const target = outside("dir");
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(target, sessionPath("todir"));
    try {
      expect(() => readSession("todir")).toThrow(`Session file ${sessionPath("todir")} is not a regular file`);
    } finally {
      fs.rmSync(sessionPath("todir"), { force: true });
      fs.rmSync(target, { recursive: true, force: true });
    }
  });

  it("refuses a symlink to a FIFO without reading from it", () => {
    const fifo = outside("fifo");
    fs.rmSync(fifo, { force: true });
    execFileSync("mkfifo", [fifo]);
    fs.symlinkSync(fifo, sessionPath("tofifo"));
    // A writer, so an unguarded read returns its line instead of blocking the test worker forever.
    const writer = spawnFifoWriter(fifo, "api\n");
    try {
      expect(() => readSession("tofifo")).toThrow(`Session file ${sessionPath("tofifo")} is not a regular file`);
    } finally {
      writer.kill("SIGKILL");
      fs.rmSync(sessionPath("tofifo"), { force: true });
      fs.rmSync(fifo, { force: true });
    }
  });

  it("refuses a FIFO swapped in after the path check, from the opened file, without blocking", () => {
    const fifo = outside("swap");
    fs.rmSync(fifo, { force: true });
    execFileSync("mkfifo", [fifo]);
    fs.symlinkSync(fifo, sessionPath("swapped"));
    // The path check saw a regular file; the FIFO is what the open reaches (the swap race).
    pathCheckSees("swapped", { isFile: () => true, size: 4 });
    const writer = spawnFifoWriter(fifo, "api\n");
    try {
      expect(() => readSession("swapped")).toThrow(`Session file ${sessionPath("swapped")} is not a regular file`);
    } finally {
      writer.kill("SIGKILL");
      fs.rmSync(sessionPath("swapped"), { force: true });
      fs.rmSync(fifo, { force: true });
    }
  });

  it("refuses a socket swapped in after the path check, whose open fails, like .summon (EOPNOTSUPP, ENXIO)", () => {
    fs.writeFileSync(sessionPath("socket"), "api\n");
    for (const code of ["EOPNOTSUPP", "ENXIO"]) {
      // The path check saw a regular file; the open reaches a socket, which cannot be opened.
      vi.mocked(fs.openSync).mockImplementationOnce(() => {
        throw Object.assign(new Error(`${code}: operation not supported on socket`), { code });
      });
      expect(() => readSession("socket")).toThrow(`Session file ${sessionPath("socket")} is not a regular file. A session must be a regular file (a symlink to one is fine).`);
    }
  });

  it("refuses a file that grew past 1 MiB after the checks, reading at most 1 MiB + 1 byte", () => {
    fs.writeFileSync(sessionPath("grown"), "api\n".repeat(300_000));
    // Both checks saw a 4-byte file; the file holds 1.2 MB when it is read.
    const small = { isFile: () => true, size: 4 };
    pathCheckSees("grown", small);
    vi.mocked(fs.fstatSync).mockImplementationOnce((() => small) as unknown as typeof fs.fstatSync);
    vi.mocked(fs.readSync).mockClear();
    expect(() => readSession("grown")).toThrow(`Session file ${sessionPath("grown")} is larger than 1 MiB`);
    // readSync(fd, buffer, offset, length, position): the fourth argument is the byte count asked for.
    const requested = vi.mocked(fs.readSync).mock.calls.reduce((sum, call) => sum + Number((call as unknown[])[3]), 0);
    expect(requested).toBeLessThanOrEqual(1_048_577);
  });

  it("refuses with a SummonError, so the top level prints no debug hint (like an untrusted .summon)", async () => {
    const { SummonError } = await import("./trust.js");
    fs.writeFileSync(sessionPath("foreign2"), "api\nbad line\n");
    let caught: unknown;
    try {
      readSession("foreign2");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SummonError);
  });

  it("refuses a file larger than 1 MiB", () => {
    fs.writeFileSync(sessionPath("huge"), "api\n".repeat(300_000));
    expect(() => readSession("huge")).toThrow(`Session file ${sessionPath("huge")} is larger than 1 MiB`);
  });

  it("refuses a line that is not a project name, by line number, without echoing it", () => {
    fs.writeFileSync(sessionPath("foreign"), "# comment\napi\n\u001b]0;pwned\u0007\nweb\n");
    let message = "";
    try {
      readSession("foreign");
    } catch (error) {
      message = (error as Error).message;
    }
    // W3-S P: the rule is said in validation.ts's words (PROJECT_NAME_RULE), as `summon add` and a project argument say it.
    expect(message).toBe(`Session file ${sessionPath("foreign")}, line 3: not a project name. Names must start with a letter, digit, or underscore, contain only letters, digits, and "_.-", and be 1-64 chars.`);
    expect(message).not.toContain("pwned");
  });

  it("accepts every registrable project name: a leading digit or underscore, dots (invariant)", () => {
    fs.writeFileSync(sessionPath("names"), "1api\n_tools\nmy.app\nweb-2\n");
    expect(readSession("names")).toEqual(["1api", "_tools", "my.app", "web-2"]);
  });

  it("lists only names that are valid session names, so none is printed raw", () => {
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/ok`, "api\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/bad name`, "api\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/evil\u001b[31m`, "api\n");
    fs.writeFileSync(`${TEST_SESSIONS_DIR}/1digit`, "api\n");
    expect(listSessions()).toEqual(["ok"]);
  });
});

// QA-L2 #555: readSession non-ENOENT rethrow (lines 32-34 of sessions.ts)
// When readFileSync throws something other than ENOENT (e.g. EACCES permission denied),
// readSession must throw it, in words (sessions-tabs F9) — it must not swallow the error or return null.
describe("readSession non-ENOENT rethrow (QA-L2 #555)", () => {
  it("throws an EACCES permission denied error with the path and what to do", () => {
    // SE-L3: the file exists (readSession checks it before reading); the read itself fails.
    fs.writeFileSync(sessionPath("mysession"), "api\n");
    const permError = Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    vi.mocked(fs.readSync).mockImplementationOnce(() => {
      throw permError;
    });

    expect(() => readSession("mysession")).toThrow(`Session file ${sessionPath("mysession")} cannot be read (EACCES: permission denied). Fix the permissions of ${sessionPath("mysession")}, then retry.`);
  });

  it("rethrows a generic Error with no .code property", () => {
    fs.writeFileSync(sessionPath("mysession"), "api\n");
    const genericError = new Error("Unexpected I/O failure");
    vi.mocked(fs.readSync).mockImplementationOnce(() => {
      throw genericError;
    });

    expect(() => readSession("mysession")).toThrow(genericError);
  });

  it("still returns null for a genuine ENOENT (regression guard)", () => {
    // Ensure the ENOENT swallow is unaffected by the non-ENOENT rethrow branch.
    // The default mock readFileSync already throws ENOENT for missing keys, so this
    // verifies the happy-path ENOENT branch still returns null.
    expect(readSession("doesnotexist")).toBeNull();
  });
});
