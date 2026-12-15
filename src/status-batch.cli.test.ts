import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliBuild } from "./fixtures/cli-builds.js";
import { writeFakeRex } from "./fixtures/fake-rex.js";
import type { ResolvedStatus } from "./status.js";

let home: string;
let dir: string;
const endpoint = "unix:///private/tmp/test-status.sock";
const child = "--internal-monitor-read";
const program = { state: "blocked", app: "fixture", kind: "question", title: "Test", msg: "Continue?" };

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "status-batch-"));
  dir = join(home, ".config", "summon", "status");
  mkdirSync(dir, { recursive: true });
  writeFakeRex(join(home, "rex"), String.raw`
const fs = require("node:fs");
const args = process.argv.slice(2);
const [cmd,sub,method] = args.slice(7);
const {HOME,MODE} = process.env;
const dir = HOME+"/.config/summon/status/";
const records = fs.readdirSync(dir).filter(n=>n.endsWith(".json")).flatMap(n=>{
  try { return [JSON.parse(fs.readFileSync(dir+n))]; } catch { return []; }
}).filter(r=>r.rex && !r.endedAt && r.rex.server===args[6]);
if(fs.existsSync(HOME+"/new-session")) {
  const extra=JSON.parse(fs.readFileSync(HOME+"/new-session"));
  if(!records.some(r=>r.launchId===extra.launchId)) records.push(extra);
}
const answer = x=>console.log(JSON.stringify(x));
const input = ()=>JSON.parse(fs.readFileSync(0,"utf8"));
fs.appendFileSync(HOME+"/calls",cmd+" "+args[6]+"\n");
if(args[4]!=="--autostart=false" || args[5]!=="-S") process.exit(2);
const program = {records:[{state:"working"},JSON.parse(process.env.PROGRAM)]};
if(MODE==="failure") process.exit(4);
function view(sid){
  const r=records.find(r=>r.rex.sessionId===sid);
  const closed=r.project==="beta" || (MODE==="receipt" && cmd!=="do" && r.project==="alpha");
  const blocks=r.rex.blocks.slice(closed?1:0).map(b=>({block_id:b.blockId,host_id:"local"}));
  return {session_id:sid,revision:1,windows:[{window_id:r.rex.windowId,layers:[{blocks}]}]};
}
if(cmd==="do"){
  const req=input();
  if(["legacy","publish","adopt"].includes(MODE)) process.exit(2);
  if(MODE==="malformed") { console.log("{"); process.exit(); }
  if(MODE==="stall"){
    fs.writeFileSync(HOME+"/waiting",String(process.pid));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);
  }
  const rows=req.rows.map(({sid,bid})=>records.some(r=>r.rex.sessionId===sid)
    ? {sid,bid,view:view(sid),program} : {sid,bid,absent:true});
  const first=records.find(r=>r.project==="alpha");
  const path=dir+"alpha.json";
  const row=rows.find(r=>r.sid===first?.rex.sessionId);
  if(MODE==="program") delete row.program;
  if(MODE==="empty") { delete row.program; row.emptyProgram=true; }
  if(MODE==="absent") { delete row.view; delete row.program; row.absent=true; }
  if(MODE==="same") {
    first.rex.blocks[1].name="console";
    first.panes[1]="console";
    fs.writeFileSync(path,JSON.stringify(first));
  }
  if(MODE==="ghost") fs.writeFileSync(path,JSON.stringify({...first,backend:"ghostty",rex:undefined}));
  if(MODE==="unreadable") fs.writeFileSync(path,"{");
  if(MODE==="removed") fs.unlinkSync(path);
  if(MODE==="receipt") fs.writeFileSync(dir+"alpha.launches/"+first.launchId+".pane.editor",first.rex.sessionId+"\n"+first.rex.rootBlockId+"\n");
  if(MODE==="warning") fs.writeFileSync(path,JSON.stringify({...first,native:"invalid"}));
  if(MODE==="held") {
    fs.mkdirSync(dir+"alpha.launch.lock");
    fs.writeFileSync(dir+"alpha.launch.lock/"+process.ppid+"-"+require("node:crypto").randomUUID()+".owner","");
  }
  if(MODE==="broken-lock") fs.writeFileSync(dir+"alpha.launch.lock","broken");
  if(MODE==="partial") rows.splice(rows.indexOf(row),1);
  if(MODE==="over" || MODE==="exact"){
    const raw=JSON.stringify({version:1,rows});
    process.stdout.write(raw.padEnd(1048576+Number(MODE==="over")));
    return;
  }
  answer({version:1,rows});
} else if(cmd==="ls"){
  if(MODE==="adopt" && fs.existsSync(HOME+"/pending-session")) fs.renameSync(HOME+"/pending-session",HOME+"/new-session");
  if(MODE==="publish" && !fs.existsSync(HOME+"/published")) {
    const r=records.find(r=>r.project==="zulu");
    const uuid=()=>require("node:crypto").randomUUID();
    const replacement={...r,launchId:uuid(),rex:{...r.rex,sessionId:"session:"+uuid()}};
    fs.writeFileSync(HOME+"/published",JSON.stringify(replacement));
    fs.writeFileSync(dir+"zulu.json",JSON.stringify(replacement));
  }
  answer({sessions:records.map(r=>({session_id:r.rex.sessionId}))});
}
else if(method==="session.view") answer(view(input().session_id));
else if(cmd==="block" && args.at(-1)==="program_status") answer(program);
else process.exit(2);
`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

function seed(project: string, server = endpoint) {
  const blocks = ["editor", "shell"].map(name => ({ name, label: name, blockId: "block:" + randomUUID() }));
  const r = {
    project, directory: home, pid: process.pid, version: 1, source: "summon", startedAt: new Date().toISOString(),
    layout: "pair", panes: ["editor", "shell"], launchId: randomUUID(), backend: "rex",
    rex: { server, hostId: "local", sessionId: "session:" + randomUUID(), windowId: "window:" + randomUUID(), rootBlockId: blocks[0]!.blockId, blocks },
  };
  writeFileSync(join(dir, project + ".json"), JSON.stringify(r));
  return r;
}

function manifest(r: ReturnType<typeof seed>) {
  const prefix = join(dir, r.project + ".launches", r.launchId);
  mkdirSync(join(dir, r.project + ".launches"), { recursive: true });
  writeFileSync(prefix + ".json", JSON.stringify({ ...r, paneOrder: r.panes,
    blockLabels: { editor: "editor", shell: "shell" }, server: r.rex.server }));
  return prefix;
}

function calls() {
  return readFileSync(join(home, "calls"), "utf8").split("\n").filter(Boolean);
}

function run(args: string[], mode = "") {
  writeFileSync(join(home, "calls"), "");
  const entry = cliBuild("production");
  const tty = mode === "tty";
  const result = spawnSync(tty ? "python3" : entry, tty
    ? ["-c", "import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))", entry, ...args] : args,
  { cwd: home, encoding: "utf8", timeout: 15000, env: {
    ...process.env, HOME: home, PATH: home + ":" + process.env["PATH"], NO_COLOR: "1", MODE: mode, PROGRAM: JSON.stringify(program),
  } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return { stdout: result.stdout, stderr: result.stderr, calls: calls() };
}

it("reads two sessions once and preserves active and partial rows in the production CLI", () => {
  const a = seed("alpha");
  const b = seed("beta");
  for (const args of [["status", "--once"], ["status"], [child]]) {
    const { stdout, calls } = run(args);
    if (args[0] === child) {
      expect(JSON.parse(stdout)).toMatchObject([
        { project:"alpha", state:"active", programStatus:program, liveBlocks:["editor","shell"] },
        { project:"beta", state:"partial", liveBlocks:["shell"], reason:"root pane closed" },
      ]);
    } else {
      expect(stdout).toMatch(/⚠● alpha.*active/);
      expect(stdout).toMatch(/beta.*partial/);
      expect(stdout).toBe(run(args, "legacy").stdout);
    }
    expect(calls).toEqual(["do " + endpoint]);
    for (const r of [a,b]) expect(readFileSync(join(dir, r.project + ".json"), "utf8")).toBe(JSON.stringify(r));
  }
  const tty = run(["status", "--once"], "tty");
  expect(tty.stdout).toMatch(/⚠● alpha.*active/);
  expect(tty.calls).toEqual(["do " + endpoint]);
});

it("keeps single and Ghostty-only reads ordinary", () => {
  const a = seed("alpha");
  expect(run([child]).calls).toEqual(["ls ", "api ", "block "].map(c=>c+endpoint));
  writeFileSync(join(dir,"alpha.json"), JSON.stringify({ ...a, backend:"ghostty", rex:undefined }));
  const read = run([child]);
  expect(read.calls).toEqual([]);
  expect((JSON.parse(read.stdout) as ResolvedStatus[])[0]?.backend).toBe("ghostty");
});

function readChild(mode = "") {
  const { stdout, calls, stderr } = run([child], mode);
  const rows = JSON.parse(stdout) as ResolvedStatus[];
  return { rows, stderr, calls, ops: calls.map(line => line.split(" ")[0]) };
}

it("keeps the selection visible in a real dashboard and restores the terminal on quit", () => {
  seed("alpha");
  seed("beta");
  const drive = String.raw`
import os, pty, re, sys
screen = bytearray()
stage = 0
def read_frame(fd):
    global stage
    chunk = os.read(fd, 65536)
    screen.extend(chunk)
    if stage == 0 and b"beta" in screen:
        os.write(fd, b"j")
    elif stage == 1 and re.search(rb">[^\r\n]{0,20}beta", screen):
        os.rename("beta-ready", ".config/summon/status/beta.json")
        os.write(fd, b"\r")
    elif stage == 2 and b"Press any key" in screen:
        os.write(fd, b"x")
    elif stage == 3 and b"beta" in screen:
        os.write(fd, b"q")
    else:
        return chunk
    screen.clear()
    stage += 1
    return chunk
sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:], master_read=read_frame)))
`;
  // The selected project loses its Rex identity between render and Enter.
  const b = JSON.parse(readFileSync(join(dir, "beta.json"), "utf8"));
  writeFileSync(join(home, "beta-ready"), JSON.stringify({ ...b, rex: undefined, launchId: randomUUID() }));
  const result = spawnSync("python3", ["-c", drive, cliBuild("production"), "status"], {
    cwd: home, encoding: "utf8", timeout: 10000, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOME: home, PATH: home + ":" + process.env["PATH"], PROGRAM: JSON.stringify(program), SUMMON_NO_VISIBILITY: "1", NO_COLOR: "1" },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(/>⚠● alpha/);
  expect(result.stdout).toMatch(/> . beta.*partial/);
  expect(result.stdout).toContain("Opening beta...");
  expect(result.stdout).toContain("Focus failed");
  expect(result.stdout).toContain("Rex identity");
  expect(result.stdout).toContain("\x1b[?1049l");
  expect(calls()).toEqual(["do " + endpoint]);
});

it("aborts the actual batch subprocess and refreshes successfully in a new child", async () => {
  seed("alpha");
  seed("beta");
  const { readStatusesInChild } = await import("./monitor.js");
  const env = { HOME: home, SUMMON_MONITOR_REX_BINARY: join(home, "rex"), PROGRAM: JSON.stringify(program) };
  const controller = new AbortController();
  const args = [cliBuild("production"), child];
  const waiting = join(home, "waiting");
  const pending = readStatusesInChild(process.execPath, args, controller.signal, { ...env, MODE: "stall" });
  try {
    await vi.waitFor(() => expect(existsSync(waiting)).toBe(true), { timeout: 5000 });
  } finally { controller.abort(); }
  await expect(pending).rejects.toThrow("SIGTERM");
  const pid = Number(readFileSync(waiting, "utf8"));
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(/ESRCH/), { timeout: 5000 });
  expect(await readStatusesInChild(process.execPath, args, undefined, env)).toMatchObject([
    { state: "active", programStatus: program }, { state: "partial" },
  ]);
  expect(calls()).toEqual(["do " + endpoint, "do " + endpoint]);
});

it("keeps identical IDs on distinct servers separate and leaves remote sessions on ordinary reads", () => {
  const a = seed("alpha");
  seed("beta");
  const local = "unix:///private/tmp/other.sock";
  const remote = "tcp://example.invalid:7070";
  for (const [server, name] of [[local, "second"], [remote, "third"]] as const) {
    const other = seed(name, server);
    writeFileSync(join(dir, name + ".json"), JSON.stringify({ ...other, rex: { ...a.rex, server } }));
    seed(name + "-pair", server);
  }
  const result = readChild();
  expect(result.calls.filter(c => c.startsWith("do ")).sort()).toEqual([endpoint, local].map(s => "do " + s).sort());
  expect(result.calls.filter(c => c.endsWith(remote))).toEqual(["ls", "api", "block", "api", "block"].map(c => c + " " + remote));
  expect(result.rows).toHaveLength(6);
  expect(result.rows.filter(r => r.rex?.sessionId === a.rex.sessionId).map(r => r.rex?.server).sort()).toEqual([endpoint, local, remote].sort());
});

it("reads 64 records at the exact output limit and skips a 65th before attempting Lua", () => {
  for (let i = 0; i < 64; i++) seed("project-" + i);
  const max = readChild("exact");
  expect(max.ops).toEqual(["do"]);
  expect(max.rows.filter(r => r.programStatus?.state === "blocked")).toHaveLength(64);
  seed("extra");
  // Fail the ordinary listing so this also proves the whole group shares one ordinary attempt.
  const skipped = readChild("failure");
  expect(skipped.ops).toEqual(["ls"]);
  expect(skipped.rows.filter(r => r.state === "unknown")).toHaveLength(65);
});

it.each(["legacy", "malformed", "over", "stall"])("falls back once on %s and recovers on the next read", (mode) => {
  seed("alpha");
  seed("beta");
  const read = readChild(mode);
  expect(read.ops).toEqual(["do", "ls", "api", "block", "api"]);
  expect(read.rows).toMatchObject([{ state: "active", programStatus: program }, { state: "partial" }]);
  expect(read.stderr).toBe("");
  expect(readChild().ops).toEqual(["do"]);
});

it("shows only ordinary errors and never publishes an end on server failure", () => {
  const records = [seed("alpha"), seed("beta")];
  const failed = readChild("failure");
  expect(failed.ops).toEqual(["do", "ls"]);
  for (const row of failed.rows) {
    expect(row).toMatchObject({ state: "unknown", cause: "rex", reason: expect.any(String) });
    expect(row.notices).toBeUndefined();
  }
  for (const r of records) expect(readFileSync(join(dir, r.project + ".json"), "utf8")).toBe(JSON.stringify(r));
  expect(readChild().ops).toEqual(["do"]);
});

it.each(["failed batch", "warnings only"])("re-lists a replacement published after another project's listing (%s)", (mode) => {
  for (const r of [seed("alpha"), seed("zulu")]) {
    if (mode === "warnings only") writeFileSync(join(dir, r.project + ".json"), JSON.stringify({ ...r, native: "invalid" }));
  }
  const result = readChild("publish");
  const published = readFileSync(join(home, "published"), "utf8");
  const { rex, launchId } = JSON.parse(published);
  expect(result.rows.find(row => row.project === "zulu")).toMatchObject({ state: "active", rex, launchId });
  const initial = mode === "failed batch" ? ["do"] : [];
  expect(result.ops).toEqual([...initial, "ls", "api", "block", "ls", "api", "block"]);
  expect(readFileSync(join(dir, "zulu.json"), "utf8")).toBe(published);
});

it.each(["recorded", "manifest-only"])("re-lists a live session adopted after another ordinary listing (%s)", (kind) => {
  seed("alpha");
  seed("bravo");
  const next = seed("zulu");
  const prefix = manifest(next);
  writeFileSync(prefix + ".pid", String(process.pid));
  writeFileSync(prefix + ".active", next.launchId);
  for (const b of next.rex.blocks) writeFileSync(prefix + ".pane." + b.name, next.rex.sessionId + "\n" + b.blockId + "\n");
  writeFileSync(join(home, "pending-session"), JSON.stringify(next));
  const path = join(dir, "zulu.json");
  if (kind === "recorded") writeFileSync(path, JSON.stringify({ ...seed("zulu"), endedAt: new Date().toISOString() }));
  else rmSync(path);
  const result = readChild("adopt");
  const row = result.rows.find(r => r.project === "zulu");
  expect(row?.notices).toContainEqual(expect.stringContaining("adopted earlier launch " + next.launchId));
  expect(row).toMatchObject({ state: "active", launchId: next.launchId, programStatus: program });
  expect(JSON.parse(readFileSync(path, "utf8")).endedAt).toBeUndefined();
  expect(existsSync(prefix + ".pane.editor")).toBe(true);
});

it("rechecks the current root receipt before showing a speculative live root", () => {
  const a = seed("alpha");
  seed("beta");
  const prefix = manifest(a);
  const result = readChild("receipt");
  expect(result.ops).toEqual(["do", "ls", "api"]);
  expect(result.rows.find(r => r.project === "alpha")).toMatchObject({ state: "partial", liveBlocks: ["shell"] });
  expect(existsSync(prefix + ".pane.editor")).toBe(true);
});

it("retries cleanup for an ended record without touching other generations or repeating the end", () => {
  const a = seed("alpha");
  seed("beta");
  const ended = JSON.stringify({ ...a, endedAt: new Date().toISOString() });
  const path = join(dir, "alpha.json");
  writeFileSync(path, ended);
  const prefix = manifest(a);
  const artifact = prefix + ".setup";
  const other = join(dir, "alpha.launches", randomUUID() + ".active");
  writeFileSync(other, "keep");
  mkdirSync(artifact);
  const first = readChild();
  expect(first.ops).toEqual(["do", "ls"]);
  expect(first.rows.find(r => r.project === "alpha")?.notices).toContainEqual(expect.stringContaining("could not be removed"));
  expect(readFileSync(path, "utf8")).toBe(ended);
  rmSync(artifact, { recursive: true });
  writeFileSync(artifact, a.launchId);
  expect(readChild().ops).toEqual(["do", "ls"]);
  expect(existsSync(artifact)).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(ended);
  expect(readFileSync(other, "utf8")).toBe("keep");
  expect(readChild().ops).toEqual(["do"]);
});

it("retries only failed programs and treats a verified empty response as final", () => {
  seed("alpha");
  seed("beta");
  const retry = readChild("program");
  expect(retry.ops).toEqual(["do", "block"]);
  expect(retry.rows[0]?.programStatus).toEqual(program);
  const empty = readChild("empty");
  expect(empty.ops).toEqual(["do"]);
  expect(empty.rows[0]?.programStatus).toBeUndefined();
  expect(readChild().rows[0]?.programStatus).toEqual(program);
});

it.each(["same", "partial", "absent", "held", "broken-lock"])("checks %s through ordinary reads before acting", (mode) => {
  const a = seed("alpha");
  seed("beta");
  const result = readChild(mode);
  expect(result.ops).toEqual(["do", "ls", "api", "block"]);
  expect(result.rows[0]).toMatchObject({ state: "active", liveBlocks: ["editor", mode === "same" ? "console" : "shell"] });
  if (mode !== "same") expect(readFileSync(join(dir,"alpha.json"), "utf8")).toBe(JSON.stringify(a));
  const lock = join(dir, "alpha.launch.lock");
  if (existsSync(lock)) rmSync(lock, { recursive: true });
  expect(readChild().ops).toEqual(["do"]);
});

it.each(["ghost", "unreadable", "removed"])("uses a fresh file after the record becomes %s during a batch", (mode) => {
  const a = seed("alpha");
  seed("beta");
  manifest(a);
  const row = readChild(mode).rows.find(r => r.project === "alpha");
  if (mode === "ghost") expect(row?.backend).toBe("ghostty");
  if (mode === "unreadable") expect(row).toMatchObject({ state: "unknown", cause: "record-unreadable" });
  if (mode === "removed") expect(row).toMatchObject({ state: "unknown", reason: "unverified launch", launchId: a.launchId });
});

it("preserves ordinary warnings if a newly invalid field parses to the same record", () => {
  seed("alpha");
  seed("beta");
  const changed = readChild("warning");
  const ordinary = readChild();
  expect(ordinary.stderr.match(/invalid native identity/g)).toHaveLength(2);
  expect(changed.stderr).toBe(ordinary.stderr);
  expect(changed.ops).toEqual(["do", "ls", "api", "block"]);
});

it("prints interleaved warnings once, in ordinary order", () => {
  const a = seed("alpha");
  for (const project of ["a-future", "c-future"]) {
    writeFileSync(join(dir, project + ".json"), JSON.stringify({ version: 2 }));
  }
  writeFileSync(join(dir, "b-invalid.json"), JSON.stringify({ ...a, project: "b-invalid", backend: "other", rex: undefined }));
  seed("beta");
  const result = readChild();
  expect(result.ops).toEqual(["do"]);
  expect(result.stderr).toBe(readChild("legacy").stderr);
  expect(result.stderr.trim().split("\n").map(line => line.split("/").at(-1)?.split(".")[0])).toEqual(["a-future", "b-invalid", "c-future"]);
});

it("requires explicit opt-in, reconciliation, program data and debug off for each read", async () => {
  seed("alpha");
  seed("beta");
  vi.resetModules();
  vi.stubEnv("HOME", home);
  vi.stubEnv("PROGRAM", JSON.stringify(program));
  vi.stubEnv("MODE", "");
  const { readAllStatuses, seedRexBinaryPath } = await import("./status.js");
  seedRexBinaryPath(join(home, "rex"));
  const batch = { batch: true, programStatus: true };
  for (const opts of [{ programStatus: true }, { batch: true }, { ...batch, reconcile: false }, batch]) {
    vi.stubEnv("SUMMON_DEBUG", opts === batch ? "1" : "0");
    writeFileSync(join(home, "calls"), "");
    expect(readAllStatuses(opts)).toHaveLength(2);
    expect(calls()[0]).toBe("ls " + endpoint);
  }
  vi.stubEnv("SUMMON_DEBUG", "0");
  for (const mode of ["", "program", "same", "absent", "partial", "held"]) {
    vi.stubEnv("MODE", mode);
    writeFileSync(join(home, "calls"), "");
    expect(readAllStatuses(batch)).toMatchObject([{ state: "active", programStatus: program }, { state: "partial" }]);
    expect(calls()[0]).toBe("do " + endpoint);
  }
});
