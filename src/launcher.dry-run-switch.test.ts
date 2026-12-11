import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import { cliBuild } from "./fixtures/cli-builds.js";

/**
 * R2 K2: a launch dry run takes the real run's "switch to the running workspace" decision, read-only, before the
 * editor check. The built CLI runs against a fake `rex` that answers the reads (`whoami`, `ls`, `session.view`, the app
 * client listing) and the select of a real switch, and fails any other operation; nothing here reaches a real Rex
 * server (the fake is first on PATH and REX_SERVER names a socket that does not exist).
 * R2-S2: late adoption forecast before the decision, the app clients listed, and a real run's notices reported.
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
else if (cmd === "api" && method === "client.list") print({ clients: state.clients ?? [{ client_id: "client:app", connected_at: "2026-12-08T08:00:00Z", connection_state: "connected", info: { kind: "app", label: "Rex" }, session_ids: [] }] });
else if (cmd === "do" && rest[1] === "session.select") print({});
else if (cmd === "api" && method === "session.view") {
  const id = JSON.parse(input).session_id;
  if (!state.sessions.includes(id)) { process.stderr.write("Error: session_not_found: no such session\n"); process.exit(3); }
  print({ session_id: id, label: "proj", revision: 1, windows: [{ window_id: "${WINDOW}", label: "[proj]", layers: [{ layer_id: "layer:0000aaaa-0000-0000-0000-0000000000f1", kind: "tiled", bounds: [0, 0, 1, 1], layout: null, blocks: [{ block_id: "${ROOT_BLOCK}", host_id: "host-fake" }] }] }] });
}
else { process.stderr.write("unexpected fake rex operation: " + rest.join(" ") + "\n"); process.exit(2); }
`;

function env(homeDir: string): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) if (!/^(REX_|SUMMON_|GIT_)/.test(key)) result[key] = value;
  // The fake is first on PATH, so no installed `rex` is ever run.
  return { ...result, HOME: homeDir, PATH: `${binDir}:${process.env["PATH"] ?? ""}`, SHELL: "/bin/zsh", NO_COLOR: "1", TERM_PROGRAM: "rex", REX_SERVER: SERVER, REX_BIN_DIR: binDir, FAKE_REX_STATE: stateFile, FAKE_REX_LOG: logFile };
}

function summonIn(homeDir: string, cwd: string, ...args: string[]) {
  const run = spawnSync(process.execPath, [cliBuild("production"), ...args], { cwd, env: env(homeDir), encoding: "utf8", input: "", timeout: 30_000 });
  if (run.error) throw run.error;
  return run;
}

function summon(cwd: string, ...args: string[]) {
  return summonIn(home, cwd, ...args);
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
    // The reads a real run's decision makes, and nothing else: no focus, select or launcher-tab close (R2-S2: the
    // client listing is the real show's read).
    expect(rexOps()).toEqual(["ls --json", "api call session.view", "api call client.list"]);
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

  // R2-S2 (b): the real switch lists the app clients and ends "unshown" when none is connected (exit 0).
  it("with no connected Rex app previews the real run's unshown outcome and reason, exits 0 and only reads", () => {
    writeFileSync(stateFile, JSON.stringify({ sessions: [SESSION], clients: [] }));
    const before = snapshot();
    const run = summon(projectDir, "proj", "--dry-run");
    expect(run.status, run.stderr).toBe(0);
    const reason = "no Rex app is connected; open Rex and pick [proj]";
    expect(run.stdout.split("\n")).toEqual([
      "-- summon dry-run: a real run finds [proj] running but cannot show it, and launches nothing",
      `-- Target: ${projectDir}`,
      "-- Backend: rex",
      `-- Server: ${SERVER}`,
      `-- Session: ${SESSION} (use --new-window for a fresh one)`,
      `-- Not shown: ${reason}, or run summon open proj`,
      "",
    ]);
    expect(rexOps()).toEqual(["ls --json", "api call session.view", "api call client.list"]);
    expect(snapshot()).toEqual(before);
    const real = summon(projectDir, "proj");
    expect(real.status, real.stderr).toBe(0);
    expect(real.stderr).toContain(`Workspace [proj] is already running in Rex but could not be shown (${reason}); run summon open proj`);
  });

  it("a session that has ended previews a launch", () => {
    writeFileSync(stateFile, JSON.stringify({ sessions: [] }));
    const run = summon(projectDir, "proj", "--editor", "vim", "--dry-run");
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain('"initial_windows"');
    expect(run.stdout).not.toContain("a real run switches");
  });
});

// R2-S2 (a, c): a launch whose session.create answer was lost (its session runs, its root pane wrote its file, no
// record was published). The real launch adopts it, then switches to it; the dry run forecasts the adoption read-only.
describe("a launch dry run over a lost answer the real run adopts (R2-S2)", () => {
  const lostHome = join(root, "home-lost");
  const LOST = "00000000-0000-4000-8000-0000000000d1";
  const launches = join(lostHome, ".config", "summon", "status", "proj.launches");

  beforeAll(() => {
    mkdirSync(launches, { recursive: true });
    expect(summonIn(lostHome, projectDir, "add", "proj", projectDir).status).toBe(0);
    writeFileSync(join(launches, `${LOST}.json`), JSON.stringify({
      version: 1, launchId: LOST, project: "proj", directory: projectDir, layout: "default", panes: ["editor"], paneOrder: ["editor"],
      blockLabels: { editor: "editor · vim" }, backend: "rex", server: SERVER, startedAt: new Date(Date.now() - 30_000).toISOString(),
    }));
    writeFileSync(join(launches, `${LOST}.pane.editor`), `${SESSION}\n${ROOT_BLOCK}\n`);
    // The root shell runs (D6): its bootstrap wrote the markers before the receipt; this test process stands in for it.
    writeFileSync(join(launches, `${LOST}.pid`), `${process.pid}\n`);
    writeFileSync(join(launches, `${LOST}.active`), `${LOST}\n`);
  });

  it("previews the switch the real run makes after adopting, reports the adoption as a real run's note, and writes nothing", () => {
    const before = snapshot(lostHome);
    const dry = summonIn(lostHome, projectDir, "proj", "--dry-run");
    expect(dry.status, dry.stderr).toBe(0);
    expect(dry.stdout.split("\n")[0]).toBe("-- summon dry-run: a real run switches to [proj] and launches nothing");
    expect(dry.stdout).toContain(`-- Session: ${SESSION} (use --new-window for a fresh one)`);
    expect(dry.stderr).toBe(`summon: note: a real run reports: adopted earlier launch ${LOST} of proj (Rex session ${SESSION})\n`);
    expect(snapshot(lostHome)).toEqual(before);
    const dryOps = rexOps();
    expect(dryOps).not.toContain("do session.select");

    writeFileSync(logFile, "");
    const real = summonIn(lostHome, projectDir, "proj");
    expect(real.status, real.stderr).toBe(0);
    expect(real.stderr).toContain(`summon: note: adopted earlier launch ${LOST} of proj (Rex session ${SESSION})`);
    expect(real.stderr).toContain("Workspace [proj] is already running in Rex; switched to it");
    expect(existsSync(join(lostHome, ".config", "summon", "status", "proj.json"))).toBe(true);
    // Every Rex operation of the dry run is one the real run also makes.
    const realOps = new Set(rexOps());
    expect(dryOps.filter((op) => !realOps.has(op))).toEqual([]);
  });
});
