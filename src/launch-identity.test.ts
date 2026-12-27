import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
import { tmpdir } from "node:os";

const TEST_STATUS_DIR = join(tmpdir(), `summon-launch-identity-${process.pid}`);

vi.mock("./paths.js", () => ({
  STATUS_DIR: TEST_STATUS_DIR,
  CONFIG_DIR: join(tmpdir(), `summon-config-${process.pid}`),
}));

const {
  LAUNCH_ID_RE,
  newLaunchId,
  isLaunchId,
  launchArtifactPaths,
  launchArtifactFiles,
  launchFileList,
  launchesDir,
  bootstrapLine,
  paneFileLine,
  cleanupTrapLine,
  clearSelfInvocation,
  registerSelfInvocation,
  parseLaunchManifest,
  writeLaunchManifest,
  livingLauncher,
  readLaunchManifest,
  listLaunchManifests,
  ghosttyRootSetup,
  rootSetupLine,
  writeRootSetup,
  removeRootSetup,
  exportLine,
} = await import("./launch-identity.js");
import type { LaunchManifest } from "./launch-identity.js";

const ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const OTHER = "1a1a1a1a-1a1a-4a1a-9a1a-1a1a1a1a1a1a";

beforeEach(() => rmSync(TEST_STATUS_DIR, { recursive: true, force: true }));
afterEach(() => rmSync(TEST_STATUS_DIR, { recursive: true, force: true }));

describe("launch ids", () => {
  it("newLaunchId produces a UUID v4 that matches LAUNCH_ID_RE", () => {
    const id = newLaunchId();
    expect(id).toMatch(LAUNCH_ID_RE);
    expect(isLaunchId(id)).toBe(true);
    expect(newLaunchId()).not.toBe(id);
  });

  it("isLaunchId rejects uppercase, other versions and non-strings", () => {
    expect(isLaunchId(ID.toUpperCase())).toBe(false);
    expect(isLaunchId("0f0f0f0f-0f0f-1f0f-8f0f-0f0f0f0f0f0f")).toBe(false);
    expect(isLaunchId(42)).toBe(false);
  });
});

describe("launchArtifactPaths", () => {
  it("places every artifact under STATUS_DIR/<project>.launches", () => {
    const paths = launchArtifactPaths("chapa", ID);
    const dir = join(TEST_STATUS_DIR, "chapa.launches");
    expect(paths.dir).toBe(dir);
    expect(paths.manifest).toBe(join(dir, `${ID}.json`));
    expect(paths.pid).toBe(join(dir, `${ID}.pid`));
    expect(paths.active).toBe(join(dir, `${ID}.active`));
    expect(paths.pane("editor")).toEqual({ file: join(dir, `${ID}.pane.editor`), tmp: join(dir, `${ID}.pane.editor.tmp`) });
  });

  it("confines the project and pane names to STATUS_DIR", () => {
    expect(() => launchArtifactPaths("../../etc/evil", ID)).toThrow("Invalid status path");
    expect(() => launchesDir(`..${sep}x`)).toThrow("Invalid status path");
    expect(() => launchArtifactPaths("chapa", ID).pane("x/../../y")).toThrow("Invalid pane path");
  });

  it("rejects an invalid launch id", () => {
    expect(() => launchArtifactPaths("chapa", "not-a-uuid")).toThrow('Invalid launch id: "not-a-uuid"');
  });
});

describe("shell fragments", () => {
  const dir = `$HOME/.config/summon/status/chapa.launches`;

  it("bootstrapLine creates the launch dir and writes pid then active, every path carrying the launch id", () => {
    const line = bootstrapLine("chapa", ID);
    expect(line).toBe(
      `mkdir -p "${dir}" && chmod 700 "${dir}"`
      + ` && printf '%s\\n' "$$" > "${dir}/${ID}.pid"`
      + ` && printf '%s\\n' '${ID}' > "${dir}/${ID}.active"`,
    );
    const paths = line.match(/"\$HOME[^"]*"/g) ?? [];
    expect(paths.length).toBe(4);
    for (const p of paths.slice(2)) expect(p).toContain(ID);
  });

  it("paneFileLine names only that pane's file and its .tmp and publishes atomically", () => {
    const line = paneFileLine("chapa", ID, "sidebar");
    expect(line).toContain(
      ` >| "${dir}/${ID}.pane.sidebar.tmp"`
      + ` && mv -f "${dir}/${ID}.pane.sidebar.tmp" "${dir}/${ID}.pane.sidebar"`,
    );
    expect(line).not.toContain("pane.editor");
    expect(line).not.toContain(".pid");
    expect(line).not.toContain(".active");
  });

  it.runIf(process.platform === "darwin")("publishes a durable session ID when a new Rex terminal supplies only its block", () => {
    const home = TEST_STATUS_DIR;
    const paneDir = join(home, ".config/summon/status/chapa.launches");
    mkdirSync(paneDir, { recursive: true });
    const sessionId = "session:00000000-0000-0000-0000-000000000001";
    const blockId = "block:00000000-0000-0000-0000-000000000002";
    writeFileSync(join(home, "rex"), `#!/bin/sh\nprintf '%s\\n' '{"session_id":"${sessionId}"}'\n`, { mode: 0o700 });
    const env = { HOME: home, PATH: home + ":/usr/bin:/bin", REX_BLOCK: blockId, REX_SERVER: "unix:///fixture" };
    execFileSync("/bin/zsh", ["-fc", paneFileLine("chapa", ID, "editor")], { env });
    expect(readFileSync(join(paneDir, ID + ".pane.editor"), "utf8")).toBe(sessionId + "\n" + blockId + "\n");
  });

  it("routes names through shellDoubleQuote", () => {
    expect(bootstrapLine('my"proj', ID)).toContain('my\\"proj.launches');
    expect(paneFileLine('my"proj', ID, "editor")).toContain(`my\\"proj.launches/${ID}.pane.editor`);
  });

  it("cleanupTrapLine removes only its own pid and active files and passes --launch to snapshot save", () => {
    const line = cleanupTrapLine("chapa", ID, { onStop: "echo bye", targetDir: "/tmp/chapa", layout: "full" });
    expect(line.startsWith("__summon_cleanup() { ")).toBe(true);
    expect(line.endsWith("; }; trap '__summon_cleanup' EXIT HUP")).toBe(true);
    expect(line).toContain(`[ -n "\${__summon_onstop-}" ] || { __summon_onstop=1; eval 'echo bye' </dev/null >> "$HOME/.config/summon/logs/cleanup-chapa.log" 2>&1; }`);
    expect(line).toContain(`summon snapshot save --dir '/tmp/chapa' --project "chapa" --layout "full" --launch '${ID}' </dev/null >/dev/null 2>&1`);
    expect(line).toContain(`rm -f "${dir}/${ID}.pid" "${dir}/${ID}.active" 2>/dev/null`);
    // Never named: pane files, manifest, shared record, legacy paths.
    expect(line).not.toContain(".pane.");
    expect(line).not.toContain(`${ID}.json`);
    expect(line).not.toContain("chapa.json");
    expect(line).not.toContain("status/chapa.active");
    expect(line).not.toContain("status/chapa.pid");
    expect(line.indexOf("rm -f")).toBeLessThan(line.indexOf("echo bye"));
    expect(line.indexOf("echo bye")).toBeLessThan(line.indexOf("snapshot save"));
  });

  it("cleanupTrapLine detaches the snapshot save and the on-stop hook from the terminal", () => {
    // The trap runs after `rex kill` or a window close, when the pane's pty is already hung up. Node aborts at
    // startup (PlatformInit saves the tty modes of fds 0-2; tcgetattr fails with EIO) when any standard
    // descriptor is such a pty, so the programs the trap starts must not inherit them (guide §4 F9).
    const line = cleanupTrapLine("chapa", ID, { onStop: "echo bye", targetDir: "/tmp/chapa", layout: "full" });
    const parts = line.slice(line.indexOf("{ ") + 2, line.lastIndexOf("; }")).split("; ");
    const snapshotPart = parts.find((part) => part.includes("snapshot save"))!;
    expect(snapshotPart.endsWith(" </dev/null >/dev/null 2>&1")).toBe(true);
    expect(parts.some((part) => part.includes("eval 'echo bye' </dev/null >> \"$HOME/.config/summon/logs/cleanup-chapa.log\" 2>&1"))).toBe(true);
  });

  it("cleanupTrapLine removes the liveness files before the slower hook and snapshot (F21)", () => {
    // A terminal kills the pane's processes shortly after the hangup. Removing the pid and active
    // files first keeps liveness right even when the trap is cut short; the snapshot follows.
    const line = cleanupTrapLine("chapa", ID, { onStop: "echo bye", targetDir: "/tmp/chapa", layout: "full" });
    const parts = line.slice(line.indexOf("{ ") + 2, line.lastIndexOf("; }")).split("; ");
    const rmIndex = parts.findIndex((part) => part.startsWith("rm -f "));
    expect(rmIndex).toBeGreaterThanOrEqual(0);
    expect(rmIndex).toBeLessThan(parts.findIndex((part) => part.includes("echo bye")));
    expect(rmIndex).toBeLessThan(parts.findIndex((part) => part.includes("snapshot save")));
  });

  it("cleanupTrapLine evals on-stop in the pane shell as one single-quoted argument, so the guard and the log cover the whole hook", () => {
    const hook = `echo "it's done!" | tee -a /tmp/x; true`;
    expect(cleanupTrapLine("chapa", ID, { onStop: hook })).toContain(`__summon_onstop=1; eval 'echo "it'\\''s done!" | tee -a /tmp/x; true' </dev/null`);
    expect(cleanupTrapLine("chapa", ID, { onStop: "printf '%s\\n' a\\b", fish: true })).toContain(`; eval 'printf '\\''%s\\\\n'\\'' a\\\\b' </dev/null`);
    expect(cleanupTrapLine("chapa", ID, { onStop: hook })).not.toContain("/bin/sh -c");
  });

  it("cleanupTrapLine omits on-stop and snapshot parts when not configured", () => {
    const line = cleanupTrapLine("chapa", ID);
    expect(line).not.toContain("snapshot save");
    expect(line).not.toContain("cleanup-chapa.log");
    expect(line).toContain(`rm -f "${dir}/${ID}.pid"`);
  });

  it("paneFileLine rejects a pane name that is not an identifier (no paths, no traversal)", () => {
    for (const bad of ["../x", "a/b", "a b", "", "1abc"]) {
      expect(() => paneFileLine("chapa", ID, bad)).toThrow(`Invalid pane name: ${JSON.stringify(bad)}`);
    }
  });

  it("every fragment rejects an invalid launch id (ids are never user text)", () => {
    expect(() => bootstrapLine("chapa", "x")).toThrow("Invalid launch id");
    expect(() => paneFileLine("chapa", "x", "editor")).toThrow("Invalid launch id");
    expect(() => cleanupTrapLine("chapa", "x")).toThrow("Invalid launch id");
  });
});

function manifest(overrides: Partial<LaunchManifest> = {}): LaunchManifest {
  return {
    version: 1,
    launchId: ID,
    project: "chapa",
    directory: "/tmp/chapa",
    layout: "default",
    panes: ["editor", "sidebar"],
    paneOrder: ["editor", "sidebar"],
    blockLabels: { editor: "editor · nvim", sidebar: "sidebar · lazygit" },
    backend: "rex",
    server: "unix:///tmp/rex.sock",
    startedAt: "2026-10-29T10:00:00.000Z",
    ...overrides,
  };
}

describe("launchArtifactFiles", () => {
  it("groups the liveness sidecars, the pane files and the manifest, and lists them as one", () => {
    const paths = launchArtifactPaths("chapa", ID);
    const files = launchArtifactFiles("chapa", ID, ["editor", "shell"]);
    expect(files).toEqual({ liveness: [paths.pid, paths.active, paths.setup, paths.paneSetup("editor"), paths.paneSetup("shell")], panes: [paths.pane("editor").tmp, paths.pane("shell").file, paths.pane("shell").tmp], manifest: paths.manifest, token: paths.pane("editor").file });
    expect(launchFileList(files)).toEqual([...files.liveness, ...files.panes, paths.manifest, paths.pane("editor").file]);
    expect(launchFileList({ liveness: files.liveness, panes: [] })).toEqual(files.liveness);
  });
});

describe("launch manifests", () => {
  it("round-trips through write and read", () => {
    writeLaunchManifest(manifest());
    expect(readLaunchManifest("chapa", ID)).toEqual(manifest());
    expect(existsSync(join(TEST_STATUS_DIR, "chapa.launches", `${ID}.json`))).toBe(true);
    expect(readFileSync(launchArtifactPaths("chapa", ID).manifest, "utf-8").endsWith("\n")).toBe(true);
  });

  it("reads a manifest by another spelling only when the filesystem resolves that name to its project directory", () => {
    writeLaunchManifest(manifest());
    if (existsSync(join(TEST_STATUS_DIR, "CHAPA.launches"))) {
      expect(readLaunchManifest("CHAPA", ID)).toEqual(manifest());
      expect(listLaunchManifests("CHAPA")).toEqual([manifest()]);
    } else {
      const wrong = join(TEST_STATUS_DIR, "CHAPA.launches");
      mkdirSync(wrong);
      writeFileSync(join(wrong, `${ID}.json`), JSON.stringify(manifest()));
      expect(readLaunchManifest("CHAPA", ID)).toBeNull();
      expect(listLaunchManifests("CHAPA")).toEqual([]);
    }
  });

  it("resolves both spellings when a launch directory retained the first launch's mixed case", ({ skip }) => {
    const initialDir = join(TEST_STATUS_DIR, "Chapa.launches");
    mkdirSync(initialDir, { recursive: true });
    if (!existsSync(join(TEST_STATUS_DIR, "chapa.launches"))) skip();
    writeLaunchManifest(manifest());
    expect(readLaunchManifest("CHAPA", ID)).toEqual(manifest());
    expect(listLaunchManifests("CHAPA")).toEqual([manifest()]);
  });

  it("ignores a manifest filed under another project", () => {
    writeLaunchManifest(manifest());
    writeFileSync(launchArtifactPaths("chapa", ID).manifest, JSON.stringify(manifest({ project: "other" })));
    expect(readLaunchManifest("chapa", ID)).toBeNull();
    expect(listLaunchManifests("chapa")).toEqual([]);
  });

  it("returns null for a missing, malformed or mismatching manifest", () => {
    expect(readLaunchManifest("chapa", ID)).toBeNull();
    mkdirSync(join(TEST_STATUS_DIR, "chapa.launches"), { recursive: true });
    writeFileSync(join(TEST_STATUS_DIR, "chapa.launches", `${ID}.json`), "{not json");
    expect(readLaunchManifest("chapa", ID)).toBeNull();
    writeFileSync(join(TEST_STATUS_DIR, "chapa.launches", `${ID}.json`), JSON.stringify(manifest({ launchId: OTHER })));
    expect(readLaunchManifest("chapa", ID)).toBeNull();
  });

  it.each([
    ["version", { version: 2 }],
    ["launchId", { launchId: "nope" }],
    ["project", { project: 1 }],
    ["panes", { panes: ["a", 2] }],
    ["paneOrder", { paneOrder: "a" }],
    // BE-L3: a pane name is an identifier, never a path: `x/../<id>` would name a sibling launch's file.
    ["panes path", { panes: ["editor", `x/../${OTHER}`] }],
    ["paneOrder path", { paneOrder: ["editor", `x/../${OTHER}`] }],
    ["paneOrder empty name", { paneOrder: [""] }],
    ["blockLabels array", { blockLabels: ["a"] }],
    ["blockLabels value", { blockLabels: { a: 1 } }],
    ["backend", { backend: "zsh" }],
    ["server", { server: 5 }],
    ["startedAt", { startedAt: "yesterday" }],
  ])("parseLaunchManifest rejects an invalid %s", (_label, patch) => {
    expect(parseLaunchManifest({ ...manifest(), ...patch })).toBeNull();
  });

  it("parseLaunchManifest keeps the launch ids of keeps (F12) and drops a malformed list, never the manifest", () => {
    const other = "1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f";
    expect(parseLaunchManifest({ ...manifest(), keeps: [other, "not-an-id", 7] })).toEqual(manifest());
    expect(parseLaunchManifest({ ...manifest(), keeps: [other, "not-an-id"] })).toEqual({ ...manifest(), keeps: [other] });
    expect(parseLaunchManifest({ ...manifest(), keeps: "nope" })).toEqual(manifest());
  });

  it("parseLaunchManifest keeps restarts (the session a D6 relaunch types into) and drops a malformed one, never the manifest", () => {
    expect(parseLaunchManifest({ ...manifest(), restarts: "session:1" })).toEqual({ ...manifest(), restarts: "session:1" });
    expect(parseLaunchManifest({ ...manifest(), restarts: 7 })).toEqual(manifest());
  });

  it("parseLaunchManifest keeps minimize (the panes a launch minimizes) and drops anything unreadable, never the manifest", () => {
    expect(parseLaunchManifest({ ...manifest(), minimize: ["sidebar"] })).toEqual({ ...manifest(), minimize: ["sidebar"] });
    // A name outside paneOrder cannot name a pane of this launch.
    expect(parseLaunchManifest({ ...manifest(), minimize: ["sidebar", "ghost"] })).toEqual({ ...manifest(), minimize: ["sidebar"] });
    expect(parseLaunchManifest({ ...manifest(), minimize: ["ghost"] })).toEqual(manifest());
    expect(parseLaunchManifest({ ...manifest(), minimize: [] })).toEqual(manifest());
    expect(parseLaunchManifest({ ...manifest(), minimize: "sidebar" })).toEqual(manifest());
    expect(parseLaunchManifest({ ...manifest(), minimize: ["sidebar", 3] })).toEqual(manifest());
    // BE-L3: a pane name is an identifier, never a path.
    expect(parseLaunchManifest({ ...manifest(), minimize: [`x/../${OTHER}`] })).toEqual(manifest());
    // The first pane (it holds the cleanup trap and keeps the window visible) is never minimized, so a manifest cannot ask for it.
    expect(parseLaunchManifest({ ...manifest(), minimize: ["editor", "sidebar"] })).toEqual({ ...manifest(), minimize: ["sidebar"] });
    expect(parseLaunchManifest({ ...manifest(), minimize: ["editor"] })).toEqual(manifest());
  });

  it("parseLaunchManifest keeps the launcher's PID and drops one that no process can have, never the manifest", () => {
    expect(parseLaunchManifest({ ...manifest(), launcherPid: 4711 })).toEqual({ ...manifest(), launcherPid: 4711 });
    // 0 and negative PIDs address process groups, and 1 is launchd: a message must never advise to end one of them.
    for (const launcherPid of [1, 0, -4711, 4.5, "4711", null]) expect(parseLaunchManifest({ ...manifest(), launcherPid })).toEqual(manifest());
  });

  it("livingLauncher goes by the process and its start time", () => {
    const launch = (launcherPid?: number) => ({ startedAt: "2026-10-29T10:00:00.000Z", ...(launcherPid === undefined ? {} : { launcherPid }) });
    expect(livingLauncher(launch())).toBeUndefined();
    expect(livingLauncher(launch(process.pid), () => undefined)).toBeUndefined();
    expect(livingLauncher(launch(process.ppid), () => "Thu Oct 29 09:59:59 2026")).toBe(process.ppid);
    expect(livingLauncher(launch(process.ppid), () => "Thu Oct 29 10:00:01 2026")).toBeUndefined();
    expect(livingLauncher(launch(process.ppid), () => undefined)).toBe(process.ppid);
    expect(livingLauncher(launch(99_999_999), () => undefined)).toBeUndefined();
  });

  it("minimize round-trips through write and read", () => {
    writeLaunchManifest(manifest({ minimize: ["sidebar"] }));
    expect(readLaunchManifest("chapa", ID)).toEqual(manifest({ minimize: ["sidebar"] }));
  });

  it("parseLaunchManifest accepts a manifest without server and drops unknown keys", () => {
    const { server: _server, ...withoutServer } = manifest();
    expect(parseLaunchManifest({ ...withoutServer, extra: true })).toEqual(withoutServer);
    expect(parseLaunchManifest(null)).toBeNull();
  });

  it("listLaunchManifests returns valid manifests oldest first and ignores other files", () => {
    expect(listLaunchManifests("chapa")).toEqual([]);
    writeLaunchManifest(manifest({ launchId: OTHER, startedAt: "2026-10-29T11:00:00.000Z" }));
    writeLaunchManifest(manifest());
    const dir = join(TEST_STATUS_DIR, "chapa.launches");
    writeFileSync(join(dir, `${ID}.pid`), "123\n");
    writeFileSync(join(dir, "stray.json"), "{}");
    writeFileSync(join(dir, "2b2b2b2b-2b2b-4b2b-8b2b-2b2b2b2b2b2b.json"), "{broken");
    expect(listLaunchManifests("chapa").map((m) => m.launchId)).toEqual([ID, OTHER]);
  });
});

describe("the trap runs the binary that created the launch (guide F4)", () => {
  afterEach(() => clearSelfInvocation());

  it("types the registered node and script paths, single-quoted, instead of a bare summon", () => {
    registerSelfInvocation("/usr/local/bin/node", "/opt/my 'tools'/summon/dist/index.js");
    const line = cleanupTrapLine("chapa", ID, { targetDir: "/tmp/chapa", layout: "full" });
    expect(line).toContain(`-- '/opt/my '\\''tools'\\''/summon/dist/index.js' snapshot save --dir '/tmp/chapa' --project "chapa" --layout "full" --launch '${ID}' </dev/null >/dev/null 2>&1`);
    expect(line).toContain("'/usr/local/bin/node' -e ");
    expect(line).toContain('spawn(process.execPath,process.argv.slice(1),{detached:true,stdio:"ignore"}).unref()');
    expect(line).not.toMatch(/[;{] *summon snapshot/);
  });

  it("falls back to summon on PATH when no invocation is registered (library use, tests)", () => {
    const line = cleanupTrapLine("chapa", ID, { targetDir: "/tmp/chapa" });
    expect(line).toContain(`; summon snapshot save --dir '/tmp/chapa'`);
  });

  it("single-quotes paths so history expansion (!) and $ never apply in the interactive login shell (SE-L1)", () => {
    registerSelfInvocation("/opt/node!22/bin/node", "/opt/$HOME/summon!/index.js");
    const line = cleanupTrapLine("chapa", ID, { targetDir: "/tmp/wow!$x`y`" });
    expect(line).toContain(`-- '/opt/$HOME/summon!/index.js' snapshot save --dir '/tmp/wow!$x\`y\`' --project`);
  });

  it.each([
    ["the project directory", "/tmp/a\u001b[201~b", undefined],
    ["the project directory (newline)", "/tmp/a\nb", undefined],
    ["the node binary", "/tmp/chapa", "/usr/local/bin/no\u0007de"],
    ["the node binary (C1)", "/tmp/chapa", "/usr/local/bin/no\u009bde"],
  ])("rejects a control character in %s with a clear error (SE-L1)", (_label, targetDir, execPath) => {
    if (execPath) registerSelfInvocation(execPath, "/opt/summon/dist/index.js");
    expect(() => cleanupTrapLine("chapa", ID, { targetDir })).toThrow(/contains a control character/);
  });

  it("shows the refused path with control, C1 and bidi characters escaped (recheck N1)", () => {
    let message = "";
    try {
      cleanupTrapLine("chapa", ID, { targetDir: "/tmp/a\u001b\u0007\u009b‮b" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("contains a control character");
    const unsafe = [...message].filter((ch) => {
      const cp = ch.codePointAt(0) ?? 0;
      return cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069);
    });
    expect(unsafe).toEqual([]);
    expect(message).toContain("\\u202e");
  });

  it("ignores a registration without a script path", () => {
    registerSelfInvocation("/usr/local/bin/node", undefined);
    expect(cleanupTrapLine("chapa", ID, { targetDir: "/tmp/chapa" })).toContain("; summon snapshot save");
  });
});

describe("Ghostty root-pane setup script (SE-M2, BE-M3)", () => {
  const TRICKY = `it's "quoted" \\ back$slash \`tick\` !bang`;
  const setupInput = (loginShell: string) => ({
    projectName: "chapa",
    launchId: ID,
    targetDir: "/tmp/chapa",
    onStop: "echo bye",
    envVars: { API_TOKEN: "s3cr3t-value", TRICKY },
    starshipConfigPath: "/tmp/star ship.toml",
    layoutLabel: "default",
    loginShell,
  });

  it("is written 0600 inside the 0700 launch directory, and removed when the launch fails before the shell read it", () => {
    writeRootSetup("chapa", ID, ghosttyRootSetup(setupInput("/bin/zsh")));
    const paths = launchArtifactPaths("chapa", ID);
    expect(statSync(paths.dir).mode & 0o777).toBe(0o700);
    expect(statSync(paths.setup).mode & 0o777).toBe(0o600);
    removeRootSetup("chapa", ID);
    expect(existsSync(paths.setup)).toBe(false);
    removeRootSetup("chapa", ID); // a missing file is fine
  });

  it("the typed line names only the per-launch file, never a value, and loads it only when it is readable (R2 K3)", () => {
    const path = launchArtifactPaths("chapa", ID).setup;
    expect(rootSetupLine("chapa", ID)).toBe(` [ -r '${path}' ] && . '${path}'`);
    expect(rootSetupLine("chapa", ID, true)).toBe(` test -r '${path}'; and source '${path}'`);
  });

  it("holds the exports, then the bootstrap, then the trap, in the POSIX form for bash and zsh", () => {
    const script = ghosttyRootSetup(setupInput("/bin/zsh"));
    expect(ghosttyRootSetup(setupInput("/bin/bash"))).toBe(script);
    const lines = script.trimEnd().split("\n");
    expect(lines[0]).toBe(`rm -f '${launchArtifactPaths("chapa", ID).setup}'`);
    expect(lines.slice(1, 6)).toEqual([
      "export SUMMON_WORKSPACE='1'",
      "export SUMMON_TAB_TITLE='chapa'",
      "export STARSHIP_CONFIG='/tmp/star ship.toml'",
      "export API_TOKEN='s3cr3t-value'",
      `export TRICKY=${shellQuoteForTest(TRICKY)}`,
    ]);
    expect(lines[6]).toBe(bootstrapLine("chapa", ID));
    // WB L4: the trap's snapshot records the launch's layout, as the Rex trap does (never "unknown").
    expect(lines[7]).toBe(cleanupTrapLine("chapa", ID, { onStop: "echo bye", targetDir: "/tmp/chapa", layout: "default" }));
    expect(lines[7]).toContain(' --layout "default" ');
    expect(lines).toHaveLength(8);
  });

  it("the bash/zsh exports and bootstrap equal the lines Ghostty typed before (fixture 890db69); the trap is today's cleanupTrapLine", () => {
    const fixture = readFileSync(join(__dirname, "fixtures", "dry-run-ghostty-modes-890db69.txt"), "utf-8");
    const block = fixture.split(/^=== /m).find((b) => b.startsWith("traditional default clean-restored\n"))!;
    const typed = block.split("\n")
      .map((line) => /^\s*input text "(.*)" to paneRoot$/.exec(line)?.[1]?.replace(/\\(["\\])/g, "$1"))
      .filter((line): line is string => line !== undefined);
    const setup = ghosttyRootSetup({ projectName: "myapp", launchId: ID, targetDir: "/tmp/my project", onStop: undefined, envVars: { FOO: "bar" }, starshipConfigPath: "/tmp/star.toml", layoutLabel: "custom", loginShell: "/bin/zsh" })
      .trimEnd().split("\n");
    // typed before: 4 exports, the bootstrap, the trap, then cd and clear
    expect(typed[6]).toBe("cd '/tmp/my project'");
    expect(setup.slice(1, 6)).toEqual(typed.slice(0, 5));
    expect(typed[5]).toContain("__summon_cleanup()");
    expect(setup[6]).toBe(cleanupTrapLine("myapp", ID, { targetDir: "/tmp/my project", layout: "custom" }));
    expect(setup).toHaveLength(7);
  });

  it("uses the fish form when the login shell is fish (BE-M3; generated text only, fish itself is not run here)", () => {
    const script = ghosttyRootSetup(setupInput("/opt/homebrew/bin/fish"));
    expect(script).toContain("set -gx API_TOKEN 's3cr3t-value'\n");
    expect(script).toContain(`set -gx TRICKY ${shellQuoteForTest(TRICKY.replaceAll("\\", "\\\\"))}\n`);
    expect(script).toContain('"$fish_pid"');
    expect(script).not.toContain('"$$"');
    expect(script).toContain("function __summon_cleanup --on-event fish_exit --on-signal HUP;");
    expect(script).not.toContain("trap '__summon_cleanup'");
  });

  it("refuses an environment key that is not an identifier", () => {
    expect(() => exportLine("BAD KEY=x")).toThrow("Invalid environment variable");
    expect(() => exportLine("NOEQUALS")).toThrow("Invalid environment variable");
  });

  for (const shell of [["bash", "--norc", "--noprofile", "-i"], ["zsh", "-f", "-i"]] as const) {
    const available = spawnSync(shell[0], ["-c", "exit 0"]).status === 0;
    it.skipIf(!available)(`${shell[0]}: the typed line exports every value unchanged and removes the file (SE-M2)`, () => {
      const home = mkdtempSync(join(tmpdir(), "summon-setup-home-"));
      try {
        writeRootSetup("chapa", ID, ghosttyRootSetup(setupInput(`/bin/${shell[0]}`)));
        const input = [rootSetupLine("chapa", ID), 'printf "<%s>\\n" "$API_TOKEN" "$TRICKY" "$STARSHIP_CONFIG" "$SUMMON_WORKSPACE"', "exit", ""].join("\n");
        const result = spawnSync(shell[0], shell.slice(1), { input, encoding: "utf-8", env: { PATH: process.env["PATH"], HOME: home, TERM: "dumb" }, timeout: 20_000 });
        expect(result.stdout, result.stderr).toContain(`<s3cr3t-value>\n<${TRICKY}>\n</tmp/star ship.toml>\n<1>\n`);
        expect(existsSync(launchArtifactPaths("chapa", ID).setup)).toBe(false);
        // The bootstrap ran in that shell; its trap removed the sidecars again at exit.
        expect(existsSync(join(home, ".config", "summon", "status", "chapa.launches"))).toBe(true);
        expect(existsSync(join(home, ".config", "summon", "status", "chapa.launches", `${ID}.active`))).toBe(false);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }

  for (const shell of [["bash", "--norc", "--noprofile", "-i"], ["zsh", "-f", "-i"]] as const) {
    const available = spawnSync(shell[0], ["-c", "exit 0"]).status === 0;
    it.skipIf(!available)(`${shell[0]}: the typed line prints nothing when an interrupted launch already removed the file (R2 K3)`, () => {
      const home = mkdtempSync(join(tmpdir(), "summon-setup-home-"));
      try {
        writeRootSetup("chapa", ID, ghosttyRootSetup(setupInput(`/bin/${shell[0]}`)));
        removeRootSetup("chapa", ID); // what an interrupted launch does before the abandoned pane reads the line
        const input = [rootSetupLine("chapa", ID), 'printf "<%s>\\n" "${SUMMON_WORKSPACE-unset}"', "exit", ""].join("\n");
        const result = spawnSync(shell[0], shell.slice(1), { input, encoding: "utf-8", env: { PATH: process.env["PATH"], HOME: home, TERM: "dumb" }, timeout: 20_000 });
        expect(result.stdout, result.stderr).toContain("<unset>\n");
        expect(result.stderr).not.toMatch(/no such file|not found|can't open|cannot open/i);
        expect(result.stderr).not.toContain(launchArtifactPaths("chapa", ID).setup);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }

  for (const shell of [["bash", "--norc", "--noprofile", "-i"], ["zsh", "-f", "-i"]] as const) {
    const available = spawnSync(shell[0], ["-c", "exit 0"]).status === 0;
    it.skipIf(!available)(`${shell[0]}: an on-stop hook with ! and quotes, sourced from the setup file of an interactive shell, runs as written once (BE-M2, BE-M3)`, () => {
      const home = mkdtempSync(join(tmpdir(), "summon-setup-home-"));
      try {
        const onStop = `echo "it's done!" 'a!b' !! ; printf '%s\\n' "$(echo nested!)"`;
        writeRootSetup("chapa", ID, ghosttyRootSetup({ ...setupInput(`/bin/${shell[0]}`), onStop }));
        // The probe proves history expansion is on in this shell (zsh reports "event not found"; bash 3.2 needs set -H).
        // Between the two trap runs, remove every launch file as a reconciling status read does (U2-2 review race).
        const input = [shell[0] === "bash" ? "set -H" : "", 'echo "probe!probe"', rootSetupLine("chapa", ID), "__summon_cleanup", 'find "$HOME/.config/summon/status/chapa.launches" -mindepth 1 -delete', "exit", ""].join("\n");
        const result = spawnSync(shell[0], shell.slice(1), { input, encoding: "utf-8", env: { PATH: process.env["PATH"], HOME: home, TERM: "dumb" }, timeout: 20_000 });
        expect(result.stderr).toMatch(/event not found/);
        const log = readFileSync(join(home, ".config", "summon", "logs", "cleanup-chapa.log"), "utf-8");
        // The trap ran twice (explicit call, then exit) with the launch files removed in between; the hook ran once, with ! and quotes untouched.
        expect(log).toBe("it's done! a!b !!\nnested!\n");
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    });
  }
});

function shellQuoteForTest(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}
