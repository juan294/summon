// W3-S K review: config reads on the real file system under a sandbox HOME. An absent config or projects file is an
// empty map and costs no thrown error; a config directory that is a regular file still fails with ENOTDIR, as before
// (statSync's throwIfNoEntry hides ENOTDIR as well as ENOENT, so it alone cannot tell the two apart).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Every error code a stat throws, so a test can show that an absent file was read without one.
const thrown = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const statSync = ((...args: Parameters<typeof fs.statSync>) => {
    try {
      return fs.statSync(...args);
    } catch (error) {
      thrown.push(String((error as NodeJS.ErrnoException).code));
      throw error;
    }
  }) as typeof fs.statSync;
  return { ...fs, statSync };
});

const home = realpathSync(mkdtempSync(join(tmpdir(), "summon-config-file-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
// paths.ts reads the home directory when it loads: stub HOME before importing config.ts.
vi.stubEnv("HOME", home);
const { listConfig, listProjects, resetConfigCache } = await import("./config.js");
const configDir = join(home, ".config", "summon");

beforeEach(() => {
  rmSync(join(home, ".config"), { recursive: true, force: true });
  resetConfigCache();
  thrown.length = 0;
});

describe("config reads on the real file system", () => {
  it("reads an absent projects or config file as empty, with no thrown error, and sees the file once it appears", () => {
    mkdirSync(configDir, { recursive: true });
    expect(listProjects().size).toBe(0);
    expect(listConfig().size).toBe(0);
    expect(thrown).toEqual([]);
    writeFileSync(join(configDir, "projects"), "api=/tmp/api\n");
    expect(listProjects().get("api")).toBe("/tmp/api");
  });

  it("reads an absent config directory as empty", () => {
    expect(listProjects().size).toBe(0);
    expect(listConfig().size).toBe(0);
  });

  it("fails with ENOTDIR when the config directory is a regular file", () => {
    mkdirSync(join(home, ".config"), { recursive: true });
    writeFileSync(configDir, "");
    expect(() => listProjects()).toThrow(`ENOTDIR: not a directory, stat '${join(configDir, "projects")}'`);
    expect(() => listConfig()).toThrow(`ENOTDIR: not a directory, stat '${join(configDir, "config")}'`);
  });
});
