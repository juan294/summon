// Known issue S4 (v2.3.4, charter F2): a status read hung when a launch's `.active` marker was a named pipe. Every read
// of a file in Summon's own state directory now refuses a file that is not regular, without opening it.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockedFifoWriter } from "./fixtures/blocked-fifo-writer.js";

const root = vi.hoisted(() => ({ dir: "" }));
vi.mock("./paths.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("./paths.js")>();
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  const os = await vi.importActual<typeof import("node:os")>("node:os");
  const path = await vi.importActual<typeof import("node:path")>("node:path");
  root.dir = fs.mkdtempSync(path.join(os.tmpdir(), "summon-status-fifo-"));
  const config = path.join(root.dir, "config");
  return { ...real, CONFIG_DIR: config, STATUS_DIR: path.join(root.dir, "status"), SNAPSHOTS_DIR: path.join(config, "snapshots"), TRUST_FILE: path.join(config, "trust.json") };
});
/** Every path the code under test opens (a pass-through spy). */
const opened = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  const spied = (name: "openSync" | "readFileSync") => (path: unknown, ...rest: unknown[]) => { opened.push(String(path)); return (real[name] as (...args: unknown[]) => unknown)(path, ...rest); };
  return { ...real, openSync: spied("openSync"), readFileSync: spied("readFileSync") };
});

const { writeStatus, launchLiveness, launchRestored } = await import("./status-record.js");
const { readProjectStatus } = await import("./status.js");
const { launchArtifactPaths, listLaunchManifests, writeLaunchManifest } = await import("./launch-identity.js");
const { readPaneFile } = await import("./backends/rex/launch.js");
const { readRegularFile } = await import("./utils.js");
const { listConfig, listProjects, resetConfigCache } = await import("./config.js");
const { clearTrustCache, isTrusted } = await import("./trust.js");
const { readSnapshot } = await import("./snapshot.js");
type LaunchManifest = import("./launch-identity.js").LaunchManifest;

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const ID2 = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
const statusDir = () => join(root.dir, "status");
const paths = (launchId = ID) => launchArtifactPaths("demo", launchId);
const ghosttyRecord = () => ({ project: "demo", directory: "/tmp/demo", pid: process.pid, startedAt: "2026-10-29T09:00:00.000Z", layout: "minimal", panes: ["editor"], source: "summon" as const, version: 1 as const, launchId: ID, backend: "ghostty" as const });
const manifest = (launchId: string): LaunchManifest => ({ version: 1, launchId, project: "demo", directory: "/tmp/demo", layout: "minimal", panes: ["editor"], paneOrder: ["editor"], blockLabels: { editor: "editor" }, backend: "ghostty", startedAt: "2026-10-29T08:00:00.000Z" });

/** Runs `read` against a FIFO at `path` that a writer is blocked on; the read must not open it and must come back at once. */
async function withPipeAt<T>(path: string, read: () => T): Promise<T> {
  const writer = await blockedFifoWriter(path);
  try {
    const result = read();
    expect(await writer.stillBlocked()).toBe(true);
    expect(opened).not.toContain(path);
    return result;
  } finally {
    writer.stop();
  }
}

beforeEach(() => {
  rmSync(statusDir(), { recursive: true, force: true });
  mkdirSync(paths().dir, { recursive: true });
  opened.length = 0;
});
afterEach(() => rmSync(statusDir(), { recursive: true, force: true }));
afterAll(() => rmSync(root.dir, { recursive: true, force: true }));

describe("a status read never opens a state file that is not a regular file", () => {
  it("reads a Ghostty workspace as active from regular liveness files", () => {
    writeStatus(ghosttyRecord());
    writeFileSync(paths().pid, `${process.pid}\n`);
    writeFileSync(paths().active, `${ID}\n`);
    expect(launchLiveness("demo", ID)).toBe("alive");
    expect(readProjectStatus("demo")).toMatchObject({ project: "demo", state: "active" });
  });

  it("the `.active` marker as a named pipe: the launch is not alive, and the status read returns", async () => {
    writeStatus(ghosttyRecord());
    writeFileSync(paths().pid, `${process.pid}\n`);
    expect(await withPipeAt(paths().active, () => launchLiveness("demo", ID))).toBe("unknown");
    rmSync(paths().active);
    expect(await withPipeAt(paths().active, () => readProjectStatus("demo"))).toMatchObject({ project: "demo", state: "stopped" });
    rmSync(paths().active);
    expect(await withPipeAt(paths().active, () => launchRestored("demo", ID, "editor"))).toBe(false);
    // A marker in place that is no file says nothing about a stop: a running workspace read as restored.
    writeFileSync(paths().pane("editor").file, "session\nblock\n");
    rmSync(paths().active);
    rmSync(paths().pid);
    expect(launchRestored("demo", ID, "editor")).toBe(true);
    opened.length = 0;
    expect(await withPipeAt(paths().pid, () => launchRestored("demo", ID, "editor"))).toBe(false);
  });

  it("the `.pid` file as a named pipe: the launch is not alive", async () => {
    writeStatus(ghosttyRecord());
    writeFileSync(paths().active, `${ID}\n`);
    expect(await withPipeAt(paths().pid, () => launchLiveness("demo", ID))).toBe("unknown");
    rmSync(paths().pid);
    expect(await withPipeAt(paths().pid, () => readProjectStatus("demo"))).toMatchObject({ project: "demo", state: "stopped" });
  });

  it("the record file as a named pipe reads as an unreadable record, with its fix", async () => {
    const status = await withPipeAt(join(statusDir(), "demo.json"), () => readProjectStatus("demo"));
    expect(status).toMatchObject({ project: "demo", state: "unknown", reason: "record unreadable; launch demo again to replace it" });
  });

  it("a launch manifest as a named pipe is skipped, and the other launches are listed", async () => {
    writeLaunchManifest(manifest(ID2));
    const listed = await withPipeAt(paths().manifest, () => listLaunchManifests("demo"));
    expect(listed.map((m) => m.launchId)).toEqual([ID2]);
  });

  it("a pane file as a named pipe reads as malformed, as any pane file that cannot be read", async () => {
    const pane = paths().pane("editor").file;
    expect(readPaneFile(pane)).toBe("absent");
    expect(await withPipeAt(pane, () => readPaneFile(pane))).toBe("malformed");
  });
});

// Review finding A2: the files in the config directory were still read with a blocking open.
describe("a named pipe in the config directory", () => {
  const configDir = () => join(root.dir, "config");
  beforeEach(() => {
    rmSync(configDir(), { recursive: true, force: true });
    mkdirSync(join(configDir(), "snapshots"), { recursive: true });
    resetConfigCache();
    clearTrustCache();
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([["projects", () => listProjects()], ["config", () => listConfig()]] as const)("the %s file is refused with its path, as a directory there is", async (name, read) => {
    const file = join(configDir(), name);
    const refusal = await withPipeAt(file, () => { try { read(); return "read"; } catch (error) { return (error as Error).message; } });
    expect(refusal).toBe(`${file} is not a regular file`);
  });

  it("the trust database reads as empty with a warning, so a .summon file there is not trusted", async () => {
    const project = join(root.dir, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, ".summon"), "editor=vim\n");
    const warnings: string[] = [];
    const file = join(configDir(), "trust.json");
    expect(await withPipeAt(file, () => {
      // From here on: making the pipe forwards an empty stderr of mkfifo.
      vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => { warnings.push(String(chunk)); return true; });
      return isTrusted(project);
    })).toBe(false);
    expect(warnings).toEqual([`summon: warning: could not read trust database at ${file}: ${file} is not a regular file. Back up the trust database, restore access or remove obsolete entries, then retry summon trust <directory>. No project is trusted until then.\n`]);
  });

  it("a snapshot reads as absent", async () => {
    const file = join(configDir(), "snapshots", "demo.json");
    writeFileSync(file, JSON.stringify({ project: "demo", directory: root.dir, timestamp: "2026-10-29T09:00:00.000Z", layout: "minimal", git: { branch: "main", dirty: [], recentCommits: [] }, version: 1 }));
    expect(readSnapshot("demo")).toMatchObject({ project: "demo", layout: "minimal" });
    rmSync(file);
    opened.length = 0;
    expect(await withPipeAt(file, () => readSnapshot("demo"))).toBeNull();
  });
});

describe("readRegularFile", () => {
  const file = () => join(statusDir(), "file");

  it("reads a regular file, also through a symlink, and throws ENOENT for a missing one as readFileSync does", () => {
    writeFileSync(file(), "content\n");
    expect(readRegularFile(file())).toBe("content\n");
    symlinkSync(file(), `${file()}.link`);
    expect(readRegularFile(`${file()}.link`)).toBe("content\n");
    expect(() => readRegularFile(join(statusDir(), "missing"))).toThrow(expect.objectContaining({ code: "ENOENT" }));
  });

  it("refuses a directory, a symlink to a device and a file over the cap without opening them", () => {
    writeFileSync(file(), "x".repeat(65));
    symlinkSync("/dev/zero", `${file()}.dev`);
    expect(() => readRegularFile(statusDir())).toThrow("is a directory, not a file. Move it away, then retry.");
    expect(() => readRegularFile(`${file()}.dev`)).toThrow("not a regular file");
    expect(() => readRegularFile(file(), 64)).toThrow("larger than 64 bytes");
    expect(readRegularFile(file(), 65)).toBe("x".repeat(65));
    expect(opened.filter((path) => path !== file())).toEqual([]);
  });
});
