import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// SE-M2 follow-up: the Ghostty sweep removes the setup script of a launch whose root shell never read it.
const TEST_STATUS_DIR = join(tmpdir(), `summon-ghostty-workspace-test-${process.pid}`);
vi.mock("../../paths.js", () => ({ STATUS_DIR: TEST_STATUS_DIR, CONFIG_DIR: join(tmpdir(), `summon-ghostty-workspace-config-${process.pid}`), SNAPSHOTS_DIR: join(tmpdir(), `summon-ghostty-workspace-snapshots-${process.pid}`) }));

const { GhosttyWorkspace } = await import("./workspace.js");
const { launchArtifactPaths, writeLaunchManifest } = await import("../../launch-identity.js");

const CURRENT = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const OLD = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
const FRESH = "2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f";
const REX = "3f3f3f3f-3f3f-4f3f-8f3f-3f3f3f3f3f3f";
const HOUR = 60 * 60_000; // far past the bound (10 minutes)

function writeSetup(launchId: string, ageMs: number): string {
  const path = launchArtifactPaths("chapa", launchId).setup;
  mkdirSync(launchArtifactPaths("chapa", launchId).dir, { recursive: true });
  writeFileSync(path, "export SECRET='x'\n", { mode: 0o600 });
  const when = (Date.now() - ageMs) / 1000;
  utimesSync(path, when, when);
  return path;
}

describe("GhosttyWorkspace sweep of unread setup scripts (SE-M2)", () => {
  let stdout: string[];
  beforeEach(() => {
    stdout = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { stdout.push(String(chunk)); return true; });
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { stdout.push(args.join(" ")); });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(TEST_STATUS_DIR, { recursive: true, force: true });
  });

  it("removes the setup script of an earlier launch that has no pid and is older than the bound", () => {
    const old = writeSetup(OLD, HOUR);
    GhosttyWorkspace.sweepLaunches!("chapa", CURRENT);
    expect(existsSync(old)).toBe(false);
  });

  it("keeps a fresh setup script (a launch in progress), the current launch's script, and a Rex launch's files", () => {
    const fresh = writeSetup(FRESH, 5_000);
    const current = writeSetup(CURRENT, HOUR);
    const rex = writeSetup(REX, HOUR);
    writeLaunchManifest({ version: 1, launchId: REX, project: "chapa", directory: "/tmp/chapa", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "rex", server: "unix:///tmp/rex.sock", startedAt: "2026-10-29T08:00:00.000Z" });
    GhosttyWorkspace.sweepLaunches!("chapa", CURRENT);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(current)).toBe(true);
    expect(existsSync(rex)).toBe(true);
  });

  it("does not count a setup script as a launch file pair, and --orphans reports it on its own line", () => {
    writeSetup(OLD, HOUR);
    expect(GhosttyWorkspace.sweepLaunches!("chapa", CURRENT)).toBe(0);
    writeSetup(OLD, HOUR);
    expect(GhosttyWorkspace.reviewLaunches!("chapa", CURRENT)).toBe(1);
    expect(stdout.join("")).toContain("1 unread Ghostty setup script of [chapa] removed.");
    expect(stdout.join("")).not.toContain("file pair");
  });
});
