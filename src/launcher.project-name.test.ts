// UX-M2: resolveProjectName against a real directory tree (launcher.test.ts mocks node:fs wholesale, so it cannot see
// letter case or symlinks). Only the registry is a fixture.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const registry = new Map<string, string>();
vi.mock("./config.js", async (original) => ({
  ...(await original<typeof import("./config.js")>()),
  listProjects: () => new Map(registry),
}));

const { resolveProjectName } = await import("./launcher.js");

const root = realpathSync(mkdtempSync(join(tmpdir(), "summon-project-name-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "Code", "App"), { recursive: true });
symlinkSync(join(root, "Code"), join(root, "link"));
// The same probe as project-directory.test.ts: the default macOS volume ignores letter case.
const caseInsensitive = statSync(join(root, "CODE"), { throwIfNoEntry: false }) !== undefined;

beforeEach(() => registry.clear());

describe("resolveProjectName (UX-M2): one project, one name however the path is typed", () => {
  it.skipIf(!caseInsensitive)("finds the registered name for a path typed in another letter case", () => {
    registry.set("my-app", join(root, "Code", "App"));
    expect(resolveProjectName(join(root, "code", "app"))).toBe("my-app");
    expect(resolveProjectName(join(root, "CODE", "APP"))).toBe("my-app");
  });

  it("finds the registered name through a symlink, and the registered path may be the symlink", () => {
    registry.set("my-app", join(root, "Code", "App"));
    expect(resolveProjectName(join(root, "link", "App"))).toBe("my-app");
    registry.clear();
    registry.set("linked", join(root, "link", "App"));
    expect(resolveProjectName(join(root, "Code", "App"))).toBe("linked");
  });

  it("prefers an exact registered path over another name for the same directory", () => {
    registry.set("via-link", join(root, "link", "App"));
    registry.set("direct", join(root, "Code", "App"));
    expect(resolveProjectName(join(root, "Code", "App"))).toBe("direct");
    expect(resolveProjectName(join(root, "link", "App"))).toBe("via-link");
  });

  it.skipIf(!caseInsensitive)("derives an unregistered name from the letter case on disk", () => {
    expect(resolveProjectName(join(root, "code", "app"))).toBe("App");
    expect(resolveProjectName(join(root, "Code", "App"))).toBe("App");
  });

  it("keeps a registered path that no longer exists: it still matches exactly", () => {
    registry.set("gone", join(root, "Gone"));
    expect(resolveProjectName(join(root, "Gone"))).toBe("gone");
  });

  it("gives a different checkout its own name", () => {
    mkdirSync(join(root, "Other", "App"), { recursive: true });
    registry.set("my-app", join(root, "Code", "App"));
    expect(resolveProjectName(join(root, "Other", "App"))).toBe("App");
  });
});
