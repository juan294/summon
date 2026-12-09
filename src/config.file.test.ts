// W3-S K review (K reverted): config reads on the real file system under a sandbox HOME. An absent config or projects
// file is an empty map; a config directory that is a regular file fails with ENOTDIR. A guard for any later change to
// how readKVFile and readKVCached stat their file (statSync's throwIfNoEntry hides ENOTDIR as well as ENOENT).
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const home = realpathSync(mkdtempSync(join(tmpdir(), "summon-config-file-")));
afterAll(() => rmSync(home, { recursive: true, force: true }));
// paths.ts reads the home directory when it loads: stub HOME before importing config.ts.
vi.stubEnv("HOME", home);
const { listConfig, listProjects, resetConfigCache } = await import("./config.js");
const configDir = join(home, ".config", "summon");

beforeEach(() => {
  rmSync(join(home, ".config"), { recursive: true, force: true });
  resetConfigCache();
});

describe("config reads on the real file system", () => {
  it("reads an absent projects or config file as empty and sees the file once it appears", () => {
    mkdirSync(configDir, { recursive: true });
    expect(listProjects().size).toBe(0);
    expect(listConfig().size).toBe(0);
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
