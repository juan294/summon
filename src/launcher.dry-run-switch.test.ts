import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import { cliBuild } from "./fixtures/cli-builds.js";

/**
 * R2 K2: a launch dry run takes the real run's "switch to the running workspace" decision, read-only, before the
 * editor check. The built CLI runs against a fake `rex` that answers only the reads (`whoami`, `ls`, `session.view`)
 * and fails any other operation; nothing here reaches a real Rex server.
 */
const root = mkdtempSync(join(tmpdir(), "summon-dry-switch-"));
const home = join(root, "home");
const binDir = join(root, "bin");
const stateFile = join(root, "rex-state.json");
const logFile = join(root, "rex-log.jsonl");
const SERVER = `unix://${join(root, "fake.sock")}`;
const projectDir = join(root, "projects", "proj");
const otherCheckout = join(root, "other", "proj");
const SESSION = "session:0000aaaa-0000-0000-0000-0000000000a1";
const WINDOW = "window:0000aaaa-0000-0000-0000-0000000000a2";
const ROOT_BLOCK = "block:0000aaaa-0000-0000-0000-0000000000a3";

const FAKE_REX = String.raw`
const fs = require("node:fs");
const argv = process.argv.slice(2);
const rest = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--color" || a === "--timeout" || a === "-S" || a === "-C") { i++; continue; }
  if (a.startsWith("--autostart=")) continue;
  rest.push(a);
}
const input = rest[0] === "api" && rest[rest.length - 1] === "-" ? fs.readFileSync(0, "utf8") : undefined;
fs.appendFileSync(process.env.FAKE_REX_LOG, JSON.stringify(rest) + "\n");
const state = JSON.parse(fs.readFileSync(process.env.FAKE_REX_STATE, "utf8"));
const print = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const [cmd, , method] = rest;
if (cmd === "whoami") print({ host_id: "host-fake", endpoint: "fake" });
else if (cmd === "ls") print({ sessions: state.sessions.map((s) => ({ session_id: s, label: "proj" })) });
else if (cmd === "api" && method === "session.view") {
  const id = JSON.parse(input).session_id;
  if (!state.sessions.includes(id)) { process.stderr.write("Error: session_not_found: no such session\n"); process.exit(3); }
  print({ session_id: id, label: "proj", revision: 1, windows: [{ window_id: "${WINDOW}", label: "[proj]", layers: [{ layer_id: "layer:0000aaaa-0000-0000-0000-0000000000f1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: "${ROOT_BLOCK}", host_id: "host-fake" }] }] }] });
}
else { process.stderr.write("unexpected fake rex operation: " + rest.join(" ") + "\n"); process.exit(2); }
`;

function env(): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^(REX_|SUMMON_|GIT_)/.test(key)) result[key] = value;
  // The fake is first on PATH, so no installed `rex` is ever run.
  return { ...result, HOME: home, PATH: `${binDir}:${process.env["PATH"] ?? ""}`, SHELL: "/bin/zsh", NO_COLOR: "1", TERM_PROGRAM: "rex", REX_SERVER: SERVER, REX_BIN_DIR: binDir, FAKE_REX_STATE: stateFile, FAKE_REX_LOG: logFile };
}

function summon(cwd: string, ...args: string[]) {
  const run = spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd, env: env(), encoding: "utf8", input: "", timeout: 30_000 });
  if (run.error) throw run.error;
  return run;
}

/** Every file under the sandbox home with its size and mtime: a dry run must leave it as it was. */
function snapshot(dir = home): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return [`${path}/`, ...snapshot(path)];
    const stat = statSync(path);
    return [`${path} ${stat.size} ${stat.mtimeMs}`];
  }).sort();
}

const rexOps = () => readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => (JSON.parse(line) as string[]).slice(0, 3).join(" "));

beforeAll(() => {
  mkdirSync(binDir, { recursive: true });
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(otherCheckout, { recursive: true });
  writeFakeRex(join(binDir, "rex"), FAKE_REX);
  writeFileSync(stateFile, JSON.stringify({ sessions: [SESSION] }));
  writeFileSync(logFile, "");
  // Registered with no editor configured anywhere: the K2 report's case.
  expect(summon(projectDir, "add", "proj", projectDir).status).toBe(0);
  const statusDir = join(home, ".config", "summon", "status");
  mkdirSync(statusDir, { recursive: true });
  writeFileSync(join(statusDir, "proj.json"), JSON.stringify({
    project: "proj", directory: projectDir, pid: 1, startedAt: "2026-12-08T08:00:00.000Z", layout: "default", panes: ["editor"],
    source: "summon", version: 1, launchId: "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f", backend: "rex",
    rex: { server: SERVER, hostId: "host-fake", sessionId: SESSION, windowId: WINDOW, rootBlockId: ROOT_BLOCK, blocks: [{ name: "editor", blockId: ROOT_BLOCK, label: "editor · vim" }] },
  }));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  writeFileSync(stateFile, JSON.stringify({ sessions: [SESSION] }));
  writeFileSync(logFile, "");
});

describe("a launch dry run on a running Rex workspace (R2 K2)", () => {
  it.each([["by name", ["proj"]], ["by path", ["."]]])("previews the switch %s, exits 0 with no editor configured, and only reads", (_label, target) => {
    const before = snapshot();
    const run = summon(projectDir, ...target, "--dry-run");
    expect(run.status, run.stderr).toBe(0);
    const lines = run.stdout.split("\n");
    expect(lines[0]).toBe("-- summon dry-run: a real run switches to [proj] and launches nothing");
    // A path target is the working directory as the process sees it (macOS: /private/var for /var).
    expect(lines[1]).toMatch(/^-- Target: (\/private)?\/.*\/projects\/proj$/);
    expect(lines.slice(2)).toEqual(["-- Backend: rex", `-- Server: ${SERVER}`, `-- Session: ${SESSION} (use --new-window for a fresh one)`, ""]);
    expect(run.stderr).not.toContain("No editor configured");
    // The reads a real run's decision makes, and nothing else: no client listing, focus, select or launcher-tab close.
    expect(rexOps()).toEqual(["ls --json", "api call session.view"]);
    expect(snapshot()).toEqual(before);
  });

  it("--new-window previews a launch, which then needs an editor, as the real run does", () => {
    const before = snapshot();
    const refused = summon(projectDir, "proj", "--new-window", "--dry-run");
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("No editor configured");
    const run = summon(projectDir, "proj", "--new-window", "--editor", "vim", "--dry-run");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('"initial_windows"');
    expect(run.stdout).not.toContain("a real run switches");
    expect(rexOps()).not.toContain("api call session.view");
    expect(snapshot()).toEqual(before);
  });

  it("a checkout of the same name elsewhere is refused with the real run's exit code and reason", () => {
    const before = snapshot();
    const dry = summon(otherCheckout, ".", "--dry-run");
    expect(dry.status).toBe(2);
    expect(dry.stdout).toMatch(/^-- summon dry-run: a real run refuses: Workspace \[proj\] belongs to /);
    expect(dry.stdout).not.toContain('"initial_windows"');
    expect(snapshot()).toEqual(before);
    const real = summon(otherCheckout, ".", "--editor", "vim");
    expect(real.status).toBe(2);
    expect(real.stderr).toContain(dry.stdout.trim().replace("-- summon dry-run: a real run refuses: ", ""));
  });

  it("a session that has ended previews a launch", () => {
    writeFileSync(stateFile, JSON.stringify({ sessions: [] }));
    const run = summon(projectDir, "proj", "--editor", "vim", "--dry-run");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('"initial_windows"');
    expect(run.stdout).not.toContain("a real run switches");
  });
});
