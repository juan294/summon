import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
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
const uncertainEndpoint=MODE==="different" && args[6]==="unix:///private/tmp/other.sock";
const dir = HOME+"/.config/summon/status/";
const gone = fs.existsSync(HOME+"/gone") && fs.readFileSync(HOME+"/gone","utf8");
const records = fs.readdirSync(dir).filter(n=>n.endsWith(".json")).flatMap(n=>{
  try { return [JSON.parse(fs.readFileSync(dir+n))]; } catch { return []; }
}).filter(r=>r.rex && (!r.endedAt || r.endedAt.startsWith("2026-12-16T00:00:00")) && r.rex.sessionId!==gone && r.rex.server===args[6] && !(MODE==="orphan-stop" && r.project==="alpha"));
if(fs.existsSync(HOME+"/new-session")) {
  const extra=JSON.parse(fs.readFileSync(HOME+"/new-session"));
  if(!records.some(r=>r.launchId===extra.launchId)) records.push(extra);
}
const answer = x=>console.log(JSON.stringify(x));
const input = ()=>JSON.parse(fs.readFileSync(0,"utf8"));
fs.appendFileSync(HOME+"/calls",cmd+" "+args[6]+"\n");
const count=c=>fs.readFileSync(HOME+"/calls","utf8").split("\n").filter(l=>l.startsWith(c+" ")).length;
if(MODE==="slow" || MODE==="slow-end" || (MODE==="slow-end-hang" && ["do","ls"].includes(cmd) && count(cmd)===1)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);
if(MODE==="slow-ls" && cmd==="ls") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,3200);
if(args[4]!=="--autostart=false" || args[5]!=="-S") process.exit(2);
const program = {records:[{state:"working"},JSON.parse(process.env.PROGRAM)]};
if(MODE==="failure") process.exit(4);
function view(sid){
  const r=records.find(r=>r.rex.sessionId===sid);
  const closed=r.project==="beta" || (MODE==="receipt" && cmd!=="do" && r.project==="alpha");
  const blocks=r.rex.blocks.slice(closed?1:0).map(b=>({block_id:b.blockId,host_id:"local"}));
  return {session_id:sid,revision:1,windows:[{window_id:r.rex.windowId,layers:[{blocks}]}]};
}
if(cmd==="whoami"){
  fs.appendFileSync(HOME+"/probes",JSON.stringify(args)+"\n");
  if(MODE==="publish-in-probe" || MODE==="publish-twice") {
    const r=records.find(r=>r.project==="alpha");
    const launchId=require("node:crypto").randomUUID();
    const replacement={...r,launchId,rex:{...r.rex,originInstanceId:MODE==="publish-twice"?r.rex.originInstanceId:null}};
    fs.writeFileSync(dir+"alpha.json",JSON.stringify(replacement));
    fs.writeFileSync(HOME+"/published",JSON.stringify(replacement));
  }
  if(MODE==="timeout-origin" && args[6].endsWith("test-status.sock") && !fs.existsSync(HOME+"/delayed")){
    fs.writeFileSync(HOME+"/delayed","");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5000);
  }
  answer({host_id:"local",instance_id:"11111111-2222-4333-8444-555555555555"});
} else if(cmd==="do"){
  const req=input();
  if(["legacy","publish","adopt","blank","blank-all"].includes(MODE)) process.exit(2);
  if(MODE==="malformed") { console.log("{"); process.exit(); }
  if(MODE==="slow-do" || MODE==="slow-ls") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);
  // The workspace gamma ends while the combined read is tried again; with slow-end-hang that retry then runs past its deadline.
  if((MODE==="slow-end" || MODE==="slow-end-hang") && count("do")===2) {
    const r=records.find(r=>r.project==="gamma");
    fs.writeFileSync(HOME+"/gone",r.rex.sessionId);
    records.splice(records.indexOf(r),1);
    if(MODE==="slow-end-hang") Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,4500);
  }
  if(MODE==="stall"){
    fs.writeFileSync(HOME+"/waiting",String(process.pid));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);
  }
  const rows=req.rows.map(({sid,bid})=>records.some(r=>r.rex.sessionId===sid)
    ? {sid,bid,view:view(sid),program} : {sid,bid,absent:true});
  const first=records.find(r=>r.project==="alpha");
  const path=dir+"alpha.json";
  const row=rows.find(r=>r.sid===first?.rex.sessionId);
  if(MODE==="removed-root") {
    for (const suffix of [".pid",".active",".pane.editor"]) fs.unlinkSync(dir+"alpha.launches/"+first.launchId+suffix);
  }
  if(MODE==="replace-origin") {
    const launchId=require("node:crypto").randomUUID();
    fs.writeFileSync(path,JSON.stringify({...first,launchId,rex:{...first.rex,originInstanceId:null}}));
  }
  if(MODE==="program" || MODE==="program-down") delete row.program;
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
    const raw=JSON.stringify({version:1,rows,results:[]});
    process.stdout.write(raw.padEnd(1048576+Number(MODE==="over")));
    return;
  }
  const queries=req.queries || [];
  const missing=query=>({query,status:"not_found",reason:'no open block has ID "'+query+'"'});
  const results=queries.map(missing);
  if(queries.length) {
    const controls=rows.filter(r=>r.view?.windows[0].layers[0].blocks.some(b=>b.block_id===r.bid) && !queries.includes(r.bid)).slice(0,2);
    for(const c of controls) results.push({query:c.bid,status:"resolved",target:{kind:"session",session_id:c.sid}});
    fs.appendFileSync(HOME+"/lookups",JSON.stringify(results.map(r=>r.query))+"\n");
    if(MODE==="ambiguous" || MODE==="orphan-stop" || uncertainEndpoint) results[0].status="ambiguous";
    if(MODE==="replacement" || MODE==="additional") {
      const {record,prefix}=JSON.parse(fs.readFileSync(HOME+"/next"));
      const last=record.rex.blocks.at(-1);
      fs.writeFileSync(prefix+".pane."+last.name,record.rex.sessionId+"\n"+last.blockId+"\n");
      fs.writeFileSync(path,JSON.stringify(record));
    }
    if(MODE==="scoped") results[results.length-1]=missing(results.at(-1).query);
    if(MODE==="all-missing") results.forEach((r,i)=>results[i]=missing(r.query));
    if(MODE==="reordered") results.reverse();
    if(MODE==="changed-manifest" || MODE==="same-receipt") {
      const {prefix, receipt}=JSON.parse(fs.readFileSync(HOME+"/earlier"));
      if(MODE==="changed-manifest") {
        const m=JSON.parse(fs.readFileSync(prefix+".json"));
        fs.writeFileSync(prefix+".json",JSON.stringify({...m,layout:"other"}));
      } else {
        fs.renameSync(receipt,receipt+".bak");
        fs.copyFileSync(receipt+".bak",receipt);
      }
    }
    if(MODE==="late") {
      const {record,prefix}=JSON.parse(fs.readFileSync(HOME+"/late"));
      fs.writeFileSync(HOME+"/new-session",JSON.stringify(record));
      for(const b of record.rex.blocks) fs.writeFileSync(prefix+".pane."+b.name,record.rex.sessionId+"\n"+b.blockId+"\n");
      fs.writeFileSync(prefix+".pid",String(process.ppid));
      fs.writeFileSync(prefix+".active",record.launchId);
    }
  }
  const unavailable=!!queries.length && (results.length<queries.length+2 || MODE==="unsupported");
  answer(unavailable ? {version:1,rows,results:{},unavailable:true} : {version:1,rows,results});
} else if(cmd==="ls"){
  if(MODE==="adopt" && fs.existsSync(HOME+"/pending-session")) fs.renameSync(HOME+"/pending-session",HOME+"/new-session");
  // One answer without any session, from a server that holds them all; "blank-all": every answer.
  if(MODE==="blank-all" || (MODE==="blank" && count("ls")===1)) { answer({sessions:[]}); process.exit(); }
  if(MODE==="relist-failure") {
    if(fs.existsSync(HOME+"/listed")) process.exit(4);
    fs.writeFileSync(HOME+"/listed","");
  }
  if(MODE==="start" && fs.existsSync(HOME+"/starting")) {
    // A launch publishes its files and record after this listing was taken.
    for(const [path,text] of JSON.parse(fs.readFileSync(HOME+"/starting"))) fs.writeFileSync(path,text);
    fs.unlinkSync(HOME+"/starting");
  }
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
else if(cmd==="block" && sub==="inspect") {
  const bid=args.at(-2);
  if(args.at(-3)!==bid) process.exit(2);
  fs.appendFileSync(HOME+"/inspections",bid+"\n");
  if(uncertainEndpoint || ["all-missing","scoped","orphan-stop"].includes(MODE)) process.exit(4);
  console.error("Error: session scope: no open block has ID "+bid);
  process.exit(3);
}
else if(cmd==="block" && args.at(-1)==="program_status") { if (MODE==="program-down") process.exit(4); answer(program); }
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

function history(r: ReturnType<typeof seed>, bid = "block:" + randomUUID(), order = 0) {
  const launchId = randomUUID();
  const prefix = manifest({ ...r, launchId, startedAt: new Date(1700000000000 + order * 1000).toISOString() });
  const receipt = prefix + ".pane.editor";
  writeFileSync(receipt, "\n" + bid + "\n");
  return { bid, receipt, prefix, launchId,
    notice: "earlier launch " + launchId + " of " + r.project + " has a closed root block without a recorded session; summon clean " + r.project + " --orphans names it" };
}

function calls() {
  return readFileSync(join(home, "calls"), "utf8").split("\n").filter(Boolean);
}

function run(args: string[], mode = "", status = 0) {
  writeFileSync(join(home, "calls"), "");
  const entry = cliBuild("production");
  const tty = mode === "tty";
  const result = spawnSync(tty ? "python3" : entry, tty
    ? ["-c", "import os,pty,sys; sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))", entry, ...args] : args,
  { cwd: home, encoding: "utf8", timeout: 15000, env: {
    ...process.env, HOME: home, PATH: home + ":" + process.env["PATH"], NO_COLOR: "1", MODE: mode, PROGRAM: JSON.stringify(program),
  } });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(status);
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

// Known issue S4 of v2.3.8: with a server that is slow for every call, the one-second deadline cut off a combined read
// that would have answered, and every row then paid the same slowness in separate calls. A combined read that runs past
// one second now lists the server: when the listing is slow as well, the read is tried again with the deadline of the
// calls it replaces (six sessions get three seconds, 1.5 s of margin under load). When the listing is quick, only the
// combined read was slow and the ordinary reader takes over at once, as in 2.3.8 (charter status-deadline F1 of v2.3.9).
const six = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"];
it.each([
  { mode: "slow", projects: six, combined: true },
  { mode: "slow-do", projects: six, combined: false },
  { mode: "slow-do", projects: ["alpha", "beta"], combined: false },
])("with $mode, reads $projects.length sessions in one combined read only when every call of the server is slow", ({ mode, projects, combined }) => {
  for (const project of projects) seed(project);
  const { calls, stdout } = run([child], mode);
  if (projects.length === 2) expect(calls[0]).toBe("do " + endpoint);
  else expect(calls.slice(0, 2)).toEqual(["do " + endpoint, "ls " + endpoint]);
  // The ordinary reader uses that listing: the server is listed once (2.3.8 listed it once as well).
  expect(calls.filter(call => call.startsWith("ls "))).toEqual(["ls " + endpoint]);
  if (combined) expect(calls).toEqual(["do ", "ls ", "do "].map(c => c + endpoint));
  else expect(calls.map(call => call.split(" ")[0])).toContain("api");
  // The same states and notes as the ordinary reader gives on the same server (the uptime moves between the reads).
  const rows = (out: string) => (JSON.parse(out) as ResolvedStatus[]).map(({ uptime: _uptime, ...row }) => row);
  expect(rows(stdout)).toEqual(rows(run([child], "legacy").stdout));
});

// Charter status-parity F1 of v2.3.10: the listing that decides the retry was taken before it. A session that ended
// during the retry was still in that listing, so the ordinary reader viewed a gone session and showed it unknown. The
// server is listed again after the retry, as 2.3.9 listed it after its combined read: the workspace reads stopped and
// its launch ends in the same read.
it.each([
  // The retry answers the other rows, and gamma, gone from its own first listing after it, lists once more.
  { mode: "slow-end", retry: "answers", listings: 3 },
  // Every row goes to the ordinary reader: its listing comes first, and gamma, gone from it, lists once more (BE-M1, as in 2.3.9).
  { mode: "slow-end-hang", retry: "runs past its deadline", listings: 3 },
])("shows a workspace that ends during a retry that $retry as stopped and ends its launch in the same read", ({ mode, listings }) => {
  for (const project of six) seed(project);
  const gamma = readFileSync(join(dir, "gamma.json"), "utf8");
  const prefix = manifest(JSON.parse(gamma) as ReturnType<typeof seed>);
  writeFileSync(prefix + ".active", JSON.parse(gamma).launchId);
  const { stdout, calls } = run(["status", "--once"], mode);
  expect(stdout).toMatch(/gamma.*stopped/);
  expect(stdout).toMatch(/alpha.*active/);
  expect(calls.slice(0, 3)).toEqual(["do ", "ls ", "do "].map(c => c + endpoint));
  expect(calls.filter(call => call.startsWith("ls "))).toEqual(Array.from({ length: listings }, () => "ls " + endpoint));
  expect(JSON.parse(readFileSync(join(dir, "gamma.json"), "utf8")).endedAt).toEqual(expect.any(String));
  expect(existsSync(prefix + ".active")).toBe(false);
});

// Charter slow-retry F1 of v2.3.10: six sessions get three seconds on retry, and a listing of 3.2 s says one call takes
// longer than that. The retry is skipped, and the ordinary reader uses that listing, as 2.3.8 did.
it("skips the retry when one listing takes longer than the retry's deadline", () => {
  for (const project of six) seed(project);
  const { calls, stdout } = run([child], "slow-ls");
  expect(calls.filter(call => call.startsWith("do "))).toEqual(["do " + endpoint]);
  expect(calls.filter(call => call.startsWith("ls "))).toEqual(["ls " + endpoint]);
  const rows = (out: string) => (JSON.parse(out) as ResolvedStatus[]).map(({ uptime: _uptime, ...row }) => row);
  expect(rows(stdout)).toEqual(rows(run([child], "legacy").stdout));
});

// Review R3 of 2026-12-23: the adoption of an interrupted restart could not remove a setup file, which holds the workspace environment.
it("leaves a record with a leftover setup file to the ordinary reader, which removes the file", () => {
  const alpha = seed("alpha");
  seed("beta");
  const pane = alpha.panes[0]!;
  const file = `${manifest(alpha)}.setup.${pane}`;
  writeFileSync(file, "private");
  writeFileSync(join(dir, "alpha.json"), JSON.stringify({ ...alpha, pendingSetups: [pane] }));
  const { stdout } = run(["status", "--once"]);
  expect(stdout).toMatch(/alpha.*active/);
  expect(existsSync(file)).toBe(false);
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

const instance = "11111111-2222-4333-8444-555555555555";
function stamped(project: string, originInstanceId: string | null, server = endpoint) {
  const record = seed(project, server);
  writeFileSync(join(dir, project + ".json"), JSON.stringify({ ...record, rex: { ...record.rex, originInstanceId } }));
  return { prefix: manifest(record), record };
}
function healthy(project: string) {
  const { prefix, record } = stamped(project, instance);
  writeFileSync(prefix + ".pid", String(process.pid));
  writeFileSync(prefix + ".active", record.launchId);
  for (const pane of record.rex.blocks) writeFileSync(prefix + ".pane." + pane.name, record.rex.sessionId + "\n" + pane.blockId + "\n");
  return prefix;
}

it("keeps a healthy stamped batch at one call and falls back only for a missing root receipt", () => {
  const prefixes = Array.from({ length: 17 }, (_, i) => healthy("live-" + i));
  for (const args of [[child], ["status", "--once"]]) expect(run(args).calls).toEqual(["do " + endpoint]);
  for (const suffix of [".pid", ".active", ".pane.editor"]) rmSync(prefixes[0]! + suffix);
  const mixed = readChild();
  expect(mixed.rows.filter(row => row.state === "active")).toHaveLength(17);
  expect(mixed.ops.filter(op => op === "do")).toHaveLength(1);
  expect(mixed.ops.filter(op => op === "api")).toHaveLength(1);
  expect(mixed.ops.filter(op => op === "whoami")).toHaveLength(1);
});

it("uses ordinary reads for a singleton next to a missing root and leaves questionable evidence alone", () => {
  healthy("good");
  const { prefix } = stamped("uncertain", null);
  const first = readChild();
  expect(first.ops).not.toContain("do");
  expect(first.rows.find(row => row.project === "uncertain")).toMatchObject({ state: "unknown", uptime: null });
  expect(first.rows.find(row => row.project === "good")?.state).toBe("active");
  symlinkSync(prefix + ".json", prefix + ".pane.editor");
  expect(readChild().rows.find(row => row.project === "uncertain")?.state).toBe("unknown");
  expect(existsSync(prefix + ".json")).toBe(true);
});

it.each([".pane.editor", ".setup.editor"])("requires an ordinary read when a stamped %s is unreadable, then batches it after repair", suffix => {
  const file = healthy("alpha") + suffix;
  healthy("other");
  if (!existsSync(file)) writeFileSync(file, "true\n");
  chmodSync(file, 0);
  const result = readChild();
  expect(result.rows.find(row => row.project === "alpha")).toMatchObject({ state: "unknown", uptime: null });
  expect(result.ops).not.toContain("do");
  chmodSync(file, 0o600);
  expect(readChild().ops).toEqual(["do"]);
});

it("rechecks a root that disappears during the batch, even when its side receipt remains", () => {
  const prefix = healthy("alpha");
  healthy("other");
  const result = readChild("removed-root");
  expect(result.rows.map(row => row.state)).toEqual(["active", "active"]);
  expect(result.ops.filter(op => op === "do")).toHaveLength(1);
  expect(result.ops.filter(op => op === "api")).toHaveLength(1);
  expect(result.ops.filter(op => op === "whoami")).toHaveLength(1);
  expect(existsSync(prefix + ".pane.shell")).toBe(true);
});

it("takes separate successful samples when all 17 root receipts are missing", () => {
  for (let i = 0; i < 17; i++) stamped("slow-" + i, i % 2 ? instance : randomUUID());
  const start = Date.now();
  const result = readChild();
  expect(result.ops).not.toContain("do");
  expect(result.ops.filter(op => op === "whoami")).toHaveLength(17);
  expect(result.rows.filter(row => row.state === "active")).toHaveLength(8);
  expect(result.rows.filter(row => row.state === "restored")).toHaveLength(9);
  console.log(`17 successful origin probes, ${Date.now() - start}ms for the full read`);
});

it("uses the current launch for the preview of a replacement published during a batch", () => {
  const prefix = healthy("alpha");
  healthy("other");
  const preview = run(["open", "--dry-run"], "replace-origin", 130);
  expect(preview.calls[0]).toBe("do " + endpoint);
  expect(preview.stdout).toMatch(/alpha.*unknown/);
  expect(preview.stdout).not.toMatch(/alpha.*active/);
  expect(existsSync(prefix + ".json")).toBe(true);
});

it.each(["publish-in-probe", "publish-twice"])("rejects a stale generation when the launch changes inside the instance probe (%s)", mode => {
  const { prefix } = stamped("alpha", instance);
  const file = join(dir, "alpha.json");
  const initial = readFileSync(file, "utf8");
  for (const args of [["open", "--dry-run"], [child]]) {
    writeFileSync(file, initial);
    const result = run(args, mode, args[0] === child ? 0 : 130);
    const fresh = readFileSync(join(home, "published"), "utf8");
    expect(result.stdout).toContain("unknown");
    expect(result.calls.filter(line => line === "whoami " + endpoint)).toHaveLength(mode === "publish-twice" ? 2 : 1);
    expect(readFileSync(file, "utf8")).toEqual(fresh);
    expect(existsSync(prefix + ".json")).toBe(true);
    if (args[0] === child) expect(JSON.parse(result.stdout)).toMatchObject([{ launchId: JSON.parse(fresh).launchId, state: "unknown", uptime: null }]);
  }
});

it("shares the timeout across preview and resolution, never into another preview", () => {
  const { record } = stamped("alpha", instance);
  const previous = history(record);
  stamped("slow", instance);
  const first = run(["open", "--dry-run"], "timeout-origin", 130);
  expect(first.calls.filter(line => line === "whoami " + endpoint)).toHaveLength(1);
  expect(first.stdout).toMatch(/alpha.*unknown/);
  expect(first.stdout).toMatch(/slow.*unknown/);
  const again = run(["open", "--dry-run"], "timeout-origin", 130);
  expect(again.calls.filter(line => line === "whoami " + endpoint)).toHaveLength(3);
  expect(again.stdout).toMatch(/alpha.*active/);
  expect(existsSync(previous.prefix + ".json")).toBe(true);
});

it("limits a failed origin probe to one per endpoint through adoption, then probes every missing row again", () => {
  const missing = Array.from({ length: 17 }, (_, i) => stamped("early" + i, instance));
  const previous = history(missing[0]!.record);
  const other = "unix:///private/tmp/other.sock";
  stamped("second", randomUUID(), other);
  healthy("ready-one");
  healthy("ready-two");
  const start = Date.now();
  const first = readChild("timeout-origin");
  const elapsed = Date.now() - start;
  expect(first.calls.filter(line => line === "whoami " + endpoint)).toHaveLength(1);
  expect(first.calls.filter(line => line === "whoami " + other)).toHaveLength(1);
  expect(first.rows.filter(row => row.state === "unknown")).toHaveLength(17);
  expect(first.rows.filter(row => row.state === "active")).toHaveLength(2);
  expect(first.rows.find(row => row.project === "second")).toMatchObject({ state: "restored", uptime: null });
  expect(first.rows.filter(row => row.state !== "active").every(row => !row.programStatus)).toBe(true);
  expect(existsSync(previous.prefix + ".json")).toBe(true);
  expect(readFileSync(join(home, "probes"), "utf8")).toContain('"--timeout","1s","--autostart=false","-S"');
  const retryStart = Date.now();
  const retry = readChild("timeout-origin");
  const count = retry.calls.filter(line => line === "whoami " + endpoint).length;
  console.log(`origin probes: timeout read ${elapsed}ms, recovered read ${Date.now() - retryStart}ms, ${count} successful calls on first endpoint`);
  // The earlier manifest needs an independent adoption decision before the final read.
  expect(count).toBe(18);
  expect(retry.rows.filter(row => row.state === "active")).toHaveLength(19);
});

it("retains two closed roots and their notices in a single cross-session lookup", () => {
  const a = seed("alpha");
  const b = seed("bravo");
  const first = history(a);
  const second = history(b);
  const result = readChild();
  for (const [r, old] of [[a, first], [b, second]] as const) {
    expect(result.rows.find(row => row.project === r.project)?.notices).toEqual([old.notice]);
    expect(readFileSync(old.receipt, "utf8")).toBe("\n" + old.bid + "\n");
    expect(existsSync(old.prefix + ".json")).toBe(true);
  }
  expect(result.ops).toEqual(["do"]);
  expect(JSON.parse(readFileSync(join(home, "lookups"), "utf8"))).toEqual([first.bid, second.bid, a.rex.rootBlockId, b.rex.rootBlockId]);
  const table = run(["status", "--once"]);
  expect(table.calls).toEqual(["do " + endpoint]);
  expect(table.stdout).toBe(run(["status", "--once"], "legacy").stdout);
});

it.each(["all-missing", "scoped", "ambiguous", "unsupported", "reordered", "over"])("rechecks every affected receipt after a %s response, then recovers", (mode) => {
  const a = seed("alpha");
  seed("bravo");
  const old = history(a);
  const result = readChild(mode);
  expect(result.ops.filter(op => op === "do")).toHaveLength(1);
  expect(result.ops).toContain("ls");
  expect(readFileSync(join(home, "inspections"), "utf8")).toBe(old.bid + "\n");
  const row = result.rows.find(r => r.project === "alpha");
  expect(row?.state).toBe("active");
  const uncertain = "earlier launch " + old.launchId + " of alpha could not be verified on " + endpoint
    + ": the root block could not be resolved; nothing adopted or removed";
  expect(row?.notices).toEqual(["all-missing", "scoped"].includes(mode) ? [uncertain] : [old.notice]);
  expect(readFileSync(old.receipt, "utf8")).toBe("\n" + old.bid + "\n");
  const retried = readChild();
  expect(retried.ops).toEqual(["do"]);
  expect(retried.rows.find(r => r.project === "alpha")?.notices).toEqual([old.notice]);
});

it("rechecks the historical receipt when there are fewer than two live controls", () => {
  const old = history(seed("alpha"));
  seed("beta"); // Only the second pane is present.
  const first = readChild();
  expect(first.ops[0]).toBe("do");
  expect(first.rows.find(r => r.project === "alpha")?.notices).toEqual([old.notice]);
  expect(readFileSync(join(home, "inspections"), "utf8")).toBe(old.bid + "\n");
  seed("charlie");
  expect(readChild().ops).toEqual(["do"]);
});

it.each(["changed-manifest", "same-receipt"])("rechecks a changed historical file (%s) even when the block id did not change", (mode) => {
  const old = history(seed("alpha"));
  seed("bravo");
  writeFileSync(join(home, "earlier"), JSON.stringify(old));
  const first = readChild(mode);
  expect(first.ops.slice(0, 2)).toEqual(["do", "ls"]);
  expect(first.rows.find(r => r.project === "alpha")?.notices).toEqual([old.notice]);
  expect(readFileSync(join(home, "inspections"), "utf8")).toBe(old.bid + "\n");
  expect(readChild().ops).toEqual(["do"]);
});

it.each(["current restart", "prior restart", "other endpoint", "invalid UUID", "unreadable", "missing", "session line", "symlink"])(
  "leaves a mixed history with a %s to ordinary recovery", async (mode) => {
    const r = seed("alpha");
    seed("bravo");
    const first = history(r);
    const old = history(r, undefined, 1);
    const prefix = mode === "current restart" ? manifest(r) : old.prefix;
    const file = prefix + ".json";
    const m = JSON.parse(readFileSync(file, "utf8"));
    if (mode.endsWith("restart")) writeFileSync(file, JSON.stringify({ ...m, restarts: r.rex.sessionId }));
    if (mode === "other endpoint") writeFileSync(file, JSON.stringify({ ...m, server: "unix:///private/tmp/other.sock" }));
    if (mode === "invalid UUID") writeFileSync(old.receipt, "\nblock:" + "0".repeat(36) + "\n");
    if (mode === "unreadable") writeFileSync(old.receipt, "invalid");
    if (mode === "missing") rmSync(old.receipt);
    if (mode === "session line") writeFileSync(old.receipt, r.rex.sessionId + "\n" + old.bid + "\n");
    if (mode === "symlink") {
      rmSync(old.receipt);
      symlinkSync(first.receipt, old.receipt);
    }
    const read = await inProcessReader();
    const rows = read({ batch: true, programStatus: true });
    expect(calls()[0]).toBe("ls " + endpoint);
    expect(rows.find(row => row.project === r.project)?.notices?.[0]).toBe(first.notice);
    expect(readFileSync(first.receipt, "utf8")).toBe("\n" + first.bid + "\n");
    // "missing": no root pane file, months old and no session of its name in Rex, so it never had one.
    expect(existsSync(old.prefix + ".json")).toBe(mode !== "session line" && mode !== "missing");
  },
);

// Known issue S4 of v2.3.7: a block selector that is not in its full form sent every workspace of the server to the
// ordinary reader. It is never sent in a combined read (P2-R1); the project that holds it is now the only one left out.
it("leaves only the project with a noncanonical block selector to the ordinary reader", () => {
  const first = history(seed("alpha"), "block:" + "0".repeat(36));
  const valid = history(seed("bravo"));
  seed("charlie");
  const result = readChild();
  expect(result.ops.filter(op => op === "do")).toHaveLength(1);
  // The ordinary reader looks up the selector of alpha; the combined read settled the earlier launch of bravo.
  expect(readFileSync(join(home, "inspections"), "utf8").trim().split("\n")).toEqual([first.bid]);
  const lookups = readFileSync(join(home, "lookups"), "utf8").trim().split("\n").map(line => JSON.parse(line) as string[]);
  expect(lookups).toHaveLength(1);
  expect(lookups[0]![0]).toBe(valid.bid); // then the two live roots that prove the lookup
  expect(lookups[0]).not.toContain(first.bid);
  expect(result.rows.find(row => row.project === "bravo")?.notices).toEqual([valid.notice]);
  expect(result.rows.find(row => row.project === "alpha")?.notices).toEqual([first.notice]);
  expect(result.rows.map(row => `${row.project} ${row.state}`).sort()).toEqual(["alpha active", "bravo active", "charlie active"]);
  writeFileSync(first.receipt, "\nblock:" + randomUUID() + "\n");
  expect(readChild().ops).toEqual(["do"]);
});

it("leaves only the project whose record holds a noncanonical root block to the ordinary reader", () => {
  const odd = seed("alpha");
  const bid = "block:" + "0".repeat(36);
  odd.rex.blocks[0]!.blockId = bid;
  odd.rex.rootBlockId = bid;
  writeFileSync(join(dir, "alpha.json"), JSON.stringify(odd));
  seed("bravo");
  seed("charlie");
  const result = readChild();
  expect(result.ops.filter(op => op === "do")).toHaveLength(1);
  expect(result.ops).toContain("ls"); // the ordinary reader, for alpha
  const states = new Map(result.rows.map(row => [row.project, row.state]));
  expect(states.get("bravo")).toBe("active");
  expect(states.get("charlie")).toBe("active");
  expect(states.has("alpha")).toBe(true);
});

// Review of 8d9804e: the combined read named an earlier launch by the record's project, the ordinary reader by the
// project that owns the launch. Both readers print the same note for the same state.
it("names an earlier launch of a name in another letter case as the ordinary reader does", ({ skip }) => {
  const a = seed("alpha");
  seed("bravo");
  mkdirSync(join(dir, "alpha.launches"), { recursive: true });
  if (!existsSync(join(dir, "ALPHA.launches"))) skip(); // a case-sensitive volume keeps them apart
  const launchId = randomUUID();
  const prefix = join(dir, "alpha.launches", launchId);
  writeFileSync(prefix + ".json", JSON.stringify({ ...a, project: "ALPHA", directory: "/elsewhere/ALPHA", launchId,
    startedAt: new Date(1700000000000).toISOString(), paneOrder: a.panes, blockLabels: { editor: "editor", shell: "shell" }, server: a.rex.server }));
  writeFileSync(prefix + ".pane.editor", "\nblock:" + randomUUID() + "\n");
  const note = "earlier launch " + launchId + " of ALPHA has a closed root block without a recorded session; summon clean ALPHA --orphans names it";
  const batched = readChild();
  expect(batched.ops).toEqual(["do"]);
  expect(batched.rows.find(row => row.project === "alpha")?.notices).toEqual([note]);
  expect(readChild("legacy").rows.find(row => row.project === "alpha")?.notices).toEqual([note]);
});

// Review of v2.3.13 (X1): the ordinary reader removes such a launch, the combined read kept a note about it for ever.
it("leaves an earlier launch whose file names its session to the ordinary reader", () => {
  const a = seed("alpha");
  seed("bravo");
  seed("charlie");
  const old = history(a);
  const file = old.prefix + ".json";
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), session: "session:" + randomUUID() }));
  const first = readChild().rows.find(row => row.project === "alpha");
  expect(first).toMatchObject({ state: "active", notices: ["removed the files of earlier launch " + old.launchId + " (its Rex session is gone)"] });
  expect(existsSync(file)).toBe(false);
  expect(existsSync(old.receipt)).toBe(false);
  const second = readChild();
  expect(second.ops).toEqual(["do"]);
  expect(second.rows.find(row => row.project === "alpha")?.notices ?? []).toEqual([]);
});

it("leaves two projects with noncanonical selectors out, and uses no combined read for the one that remains", () => {
  const first = history(seed("alpha"), "block:" + "0".repeat(36));
  const second = history(seed("bravo"), "block:" + "1".repeat(36));
  seed("charlie");
  const result = readChild();
  expect(result.ops).not.toContain("do");
  expect(readFileSync(join(home, "inspections"), "utf8").trim().split("\n")).toEqual([first.bid, second.bid]);
  expect(result.rows.map(row => `${row.project} ${row.state}`).sort()).toEqual(["alpha active", "bravo active", "charlie active"]);
});

it("keeps all manifest associations in order while deduplicating only the lookup", () => {
  const a = seed("alpha");
  const b = seed("bravo");
  const last = history(a, undefined, 2);
  const first = history(a, last.bid, 0);
  const middle = history(a, undefined, 1);
  const same = history(b, last.bid);
  const result = readChild();
  expect(result.ops).toEqual(["do"]);
  expect(result.rows.find(r => r.project === "alpha")?.notices).toEqual([first.notice, middle.notice, last.notice]);
  expect(result.rows.find(r => r.project === "bravo")?.notices).toEqual([same.notice]);
  expect(JSON.parse(readFileSync(join(home, "lookups"), "utf8"))).toEqual([first.bid, middle.bid, a.rex.rootBlockId, b.rex.rootBlockId]);
});

it("limits a server to 128 distinct historical blocks plus two controls in the production bundle", () => {
  const a = seed("alpha");
  seed("bravo");
  const receipts = Array.from({ length: 128 }, (_, i) => history(a, undefined, i));
  const max = readChild();
  expect(max.ops).toEqual(["do"]);
  expect(max.rows.find(r => r.project === "alpha")?.notices).toEqual(receipts.map(h => h.notice));
  expect(JSON.parse(readFileSync(join(home, "lookups"), "utf8"))).toHaveLength(130);
  history(a, undefined, 128);
  const overflow = readChild("failure");
  expect(overflow.ops).toEqual(["ls", "ls"]);
  for (const h of receipts) expect(existsSync(h.receipt)).toBe(true);
});

it("isolates identical historical and live ids on different endpoints", () => {
  const a = seed("alpha");
  const b = seed("bravo");
  const other = "unix:///private/tmp/other.sock";
  const c = { ...a, project: "charlie", rex: { ...a.rex, server: other } };
  const d = { ...b, project: "delta", rex: { ...b.rex, server: other } };
  for (const r of [c,d]) writeFileSync(join(dir, r.project + ".json"), JSON.stringify(r));
  const h1 = history(a);
  const h2 = history(c, h1.bid);
  const mixed = readChild("different");
  expect(mixed.calls.filter(call => call.endsWith(endpoint))).toEqual(["do " + endpoint]);
  expect(mixed.calls.filter(call => call.endsWith(other)).map(call => call.split(" ")[0])).toEqual(["do", "ls", "api", "block", "ls", "api", "block"]);
  expect(readFileSync(join(home, "inspections"), "utf8")).toBe(h2.bid + "\n");
  expect(mixed.rows.find(r => r.project === a.project)?.notices).toEqual([h1.notice]);
  expect(mixed.rows.find(r => r.project === c.project)?.notices).toEqual([
    "earlier launch " + h2.launchId + " of charlie could not be verified on " + other
      + ": the root block could not be resolved; nothing adopted or removed",
  ]);
  for (const h of [h1, h2]) {
    expect(readFileSync(h.receipt, "utf8")).toBe("\n" + h.bid + "\n");
    expect(existsSync(h.prefix + ".json")).toBe(true);
  }
  const result = readChild();
  expect(result.calls.sort()).toEqual([endpoint, other].map(s => "do " + s).sort());
  expect(result.rows.find(r => r.project === a.project)?.notices).toEqual([h1.notice]);
  expect(result.rows.find(r => r.project === c.project)?.notices).toEqual([h2.notice]);
});

it.each(["replacement", "additional"])("uses a %s Rex identity published during a valid historical batch", (mode) => {
  const replacement = seed("alpha");
  const previous = seed("alpha");
  const control = seed("bravo");
  const old = history(previous);
  const extra = { name: "console", label: "console", blockId: "block:" + randomUUID() };
  const record = mode === "replacement" ? replacement : {
    ...previous, panes: [...previous.panes, extra.name], rex: { ...previous.rex, blocks: [...previous.rex.blocks, extra] },
  };
  const prefix = join(dir, "alpha.launches", record.launchId);
  writeFileSync(join(home, "next"), JSON.stringify({ record, prefix }));
  const result = readChild(mode);
  expect(JSON.parse(readFileSync(join(home, "lookups"), "utf8"))).toEqual([old.bid, previous.rex.rootBlockId, control.rex.rootBlockId]);
  expect(result.ops).toEqual(["do", "ls", "api", "block", "ls", "api", "block"]);
  expect(readFileSync(join(home, "inspections"), "utf8")).toBe(old.bid + "\n");
  expect(result.rows.find(row => row.project === "alpha")).toMatchObject({
    backend: "rex", state: "active", launchId: record.launchId, rex: record.rex, liveBlocks: record.panes, notices: [old.notice],
  });
  const last = record.rex.blocks.at(-1)!;
  expect(readFileSync(prefix + ".pane." + last.name, "utf8")).toBe(record.rex.sessionId + "\n" + last.blockId + "\n");
  expect(readFileSync(old.receipt, "utf8")).toBe("\n" + old.bid + "\n");
  expect(readFileSync(join(dir, "alpha.json"), "utf8")).toBe(JSON.stringify(record));
  expect(existsSync(join(dir, "..", "snapshots", "alpha.json"))).toBe(false);
  expect(readChild().ops).toEqual(["do"]);
});

it("keeps earlier files on inconclusive lookup while independently ending the stopped current launch", () => {
  const a = seed("alpha");
  seed("bravo");
  seed("charlie");
  const current = manifest(a);
  const old = history(a);
  const result = readChild("orphan-stop");
  expect(result.ops).toEqual(["do", "ls", "ls", "block", "ls", "ls"]);
  expect(result.rows.find(r => r.project === "alpha")).toMatchObject({
    state: "stopped", endedAt: expect.any(String),
    notices: [expect.stringContaining("nothing adopted or removed"), expect.stringContaining("workspace ended outside Summon")],
  });
  expect(existsSync(current + ".json")).toBe(false);
  expect(existsSync(old.prefix + ".json")).toBe(true);
  expect(readFileSync(old.receipt, "utf8")).toBe("\n" + old.bid + "\n");
  const recovered = readChild();
  expect(recovered.ops).toEqual(["do"]);
  expect(recovered.rows.find(r => r.project === "alpha")?.notices).toEqual([old.notice]);
});

it("adopts a session that gains a session ID in its receipt after the batch listing without reporting the provisional closure", () => {
  const next = seed("alpha");
  const previous = seed("alpha");
  writeFileSync(join(dir, "alpha.json"), JSON.stringify({ ...previous, endedAt: new Date().toISOString() }));
  seed("bravo");
  seed("charlie");
  const old = history(previous, next.rex.rootBlockId);
  writeFileSync(join(home, "late"), JSON.stringify({ record: { ...next, launchId: old.launchId }, prefix: old.prefix }));
  const read = readChild("late");
  expect(read.ops[0]).toBe("do");
  expect(read.ops.filter(o => o === "ls")).toHaveLength(3);
  expect(read.rows.find(r => r.project === "alpha")).toMatchObject({
    state: "active", launchId: old.launchId, rex: next.rex, notices: [expect.stringContaining("adopted earlier launch")],
  });
  expect(readFileSync(old.receipt, "utf8")).toContain(next.rex.sessionId);
});

it.each(["held", "broken-lock"])("does not use a historical answer after a new %s lock", (mode) => {
  const old = history(seed("alpha"));
  seed("bravo");
  const result = readChild(mode);
  expect(result.ops[0]).toBe("do");
  expect(result.rows.find(row => row.project === "alpha")?.notices).toEqual([
    expect.stringContaining(mode === "held" ? "a launch of alpha is in progress" : "launch lock unreadable"),
  ]);
  expect(existsSync(old.receipt)).toBe(true);
  rmSync(join(dir, "alpha.launch.lock"), { recursive: true });
  const retried = readChild();
  expect(retried.ops).toEqual(["do"]);
  expect(retried.rows.find(row => row.project === "alpha")?.notices).toEqual([old.notice]);
});

it.each(["", "program-down"])("keeps selection and activity in a real dashboard and restores the terminal on quit (%s)", (mode) => {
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
    env: { ...process.env, MODE: mode, HOME: home, PATH: home + ":" + process.env["PATH"], PROGRAM: JSON.stringify(program), SUMMON_NO_VISIBILITY: "1", NO_COLOR: "1" },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toMatch(mode ? />\?● alpha.*active/ : />⚠● alpha.*active/);
  expect(result.stdout).toMatch(/> . beta.*partial/);
  expect(result.stdout).toContain("Opening beta...");
  expect(result.stdout).toContain("Focus failed");
  expect(result.stdout).toContain("Rex identity");
  expect(result.stdout).toContain("\x1b[?1049l");
  expect(calls()).toEqual(mode ? ["do " + endpoint, "block " + endpoint] : ["do " + endpoint]);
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

// Known issue S4 since v2.3.4: a 65th record sent every workspace of the server to separate calls.
it("reads 64 records at the exact output limit in one Lua call, and 65 records in two", () => {
  for (let i = 0; i < 64; i++) seed("project-" + i);
  const max = readChild("exact");
  expect(max.ops).toEqual(["do"]);
  expect(max.rows.filter(r => r.programStatus?.state === "blocked")).toHaveLength(64);
  seed("extra");
  const split = readChild();
  expect(split.ops).toEqual(["do", "do"]);
  expect(split.rows.filter(r => r.state === "active" && r.programStatus?.state === "blocked")).toHaveLength(65);
  // A failed call is not followed by a second one, and the whole group shares one ordinary attempt.
  const failed = readChild("failure");
  expect(failed.ops).toEqual(["do", "ls"]);
  expect(failed.rows.filter(r => r.state === "unknown")).toHaveLength(65);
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

it.each([
  // SUMMON_DEBUG sends these reads to the ordinary reader too, which is the one that lists the server first.
  { command: ["ports"], debug: "1" },
  { command: ["briefing"], debug: "1" },
  { command: ["briefing"], endedAt: "2026-12-16T00:00:00.000Z", debug: "1" },
  { command: ["status", "--once"], debug: "1" },
])("keeps a launch that starts after the first listing of summon $command (F1, endedAt $endedAt)", ({ command, debug = "0", endedAt }) => {
  seed("alpha");
  const path = join(dir, "zulu.json");
  const ended = JSON.stringify({ ...seed("zulu"), endedAt: new Date().toISOString() });
  const next = seed("zulu");
  writeFileSync(path, ended);
  mkdirSync(join(dir, "zulu.launches"));
  const prefix = join(dir, "zulu.launches", next.launchId);
  const published = [
    [prefix + ".json", JSON.stringify({ ...next, paneOrder: next.panes, blockLabels: { editor: "editor", shell: "shell" }, server: endpoint })],
    [prefix + ".pid", String(process.pid)],
    [prefix + ".active", next.launchId],
    ...next.rex.blocks.map(b => [prefix + ".pane." + b.name, next.rex.sessionId + "\n" + b.blockId + "\n"]),
    [path, JSON.stringify({ ...next, endedAt })],
  ] as [string, string][];
  writeFileSync(join(home, "starting"), JSON.stringify(published));
  writeFileSync(join(home, ".config", "summon", "projects"), "alpha=" + home + "\nzulu=" + home + "\n");
  vi.stubEnv("SUMMON_DEBUG", debug);
  const result = run(command, "start");
  expect(existsSync(join(home, "starting"))).toBe(false);
  for (const [file, text] of published) expect(existsSync(file) && readFileSync(file, "utf8"), file).toBe(text);
  expect(result.stdout + result.stderr).not.toContain("workspace ended outside Summon");
  if (command[0] !== "ports") expect(result.stdout).toMatch(/zulu.*active/);
});

// Charter slow-retry of v2.3.10: the first row of the ordinary reader took one empty listing as proof, ended the launch
// and removed its files, while the workspace was live.
it("one empty listing ends no launch, on a status read and in summon clean; two in a row do", () => {
  const seeded = [seed("alpha"), seed("bravo")];
  const prefixes = seeded.map(manifest);
  const records = () => seeded.map(r => readFileSync(join(dir, r.project + ".json"), "utf8"));
  const before = records();
  const read = readChild("blank");
  expect(read.ops.slice(0, 3)).toEqual(["do", "ls", "ls"]);
  expect(read.rows.map(row => row.state)).toEqual(["active", "active"]);
  // The workspace is live, so clean refuses it (exit 2) instead of ending its record.
  expect(run(["clean", "alpha"], "blank", 2).stdout).not.toContain("gone");
  expect(records()).toEqual(before);
  for (const prefix of prefixes) expect(existsSync(prefix + ".json")).toBe(true);
  expect(readChild("blank-all").rows.map(row => row.state)).toEqual(["stopped", "stopped"]);
  for (const prefix of prefixes) expect(existsSync(prefix + ".json")).toBe(false);
});

it("the read that removes a launch without a session shows no unverified workspace, and says what it removed", () => {
  const lost = seed("lost");
  seed("alpha");
  const prefix = manifest({ ...lost, startedAt: new Date(1700000000000).toISOString() });
  rmSync(join(dir, "lost.json"));
  const read = readChild();
  expect(read.rows.find(row => row.project === "lost")).toMatchObject({ state: "stopped", notices: [expect.stringContaining("it ended before it had a Rex session")] });
  expect(existsSync(prefix + ".json")).toBe(false);
  expect(readChild().rows.some(row => row.project === "lost")).toBe(false);
});

it("a directory in the place of a record is listed as an unreadable record that must be moved", () => {
  mkdirSync(join(dir, "alpha.json"));
  expect(readChild().rows).toMatchObject([{ project: "alpha", state: "unknown", reason: `record unreadable; move the directory '${join(dir, "alpha.json")}' away` }]);
});

it("ends a workspace whose session is gone from a second listing, then lists once per read", async () => {
  seed("alpha");
  const gone = seed("bravo");
  const prefix = manifest(gone);
  writeFileSync(prefix + ".active", gone.launchId);
  writeFileSync(join(home, "gone"), gone.rex.sessionId);
  const read = await inProcessReader();
  const listings = () => calls().filter(call => call.startsWith("ls ")).length;
  const bravo = () => {
    writeFileSync(join(home, "calls"), "");
    return read().find(row => row.project === "bravo");
  };
  expect(bravo()).toMatchObject({ state: "stopped", notices: [expect.stringMatching(/^workspace ended outside Summon/)] });
  expect(listings()).toBe(2);
  expect(JSON.parse(readFileSync(join(dir, "bravo.json"), "utf8")).endedAt).toEqual(expect.any(String));
  expect(existsSync(prefix + ".json")).toBe(false);
  expect(existsSync(prefix + ".active")).toBe(false);
  const next = bravo();
  expect(next?.state).toBe("stopped");
  expect(next?.notices).toBeUndefined();
  expect(listings()).toBe(1);
});

it("keeps the first listing for later rows when the second one fails", async () => {
  seed("alpha");
  const gone = JSON.stringify(seed("bravo"));
  writeFileSync(join(home, "gone"), JSON.parse(gone).rex.sessionId);
  seed("zulu");
  const read = await inProcessReader();
  vi.stubEnv("MODE", "relist-failure");
  const rows = read();
  expect(calls().filter(call => call.startsWith("ls "))).toHaveLength(2);
  expect(Object.fromEntries(rows.map(row => [row.project, row.state]))).toEqual({ alpha: "active", bravo: "unknown", zulu: "active" });
  expect(readFileSync(join(dir, "bravo.json"), "utf8")).toBe(gone);
  vi.stubEnv("MODE", "");
  expect(read().find(row => row.project === "bravo")?.state).toBe("stopped");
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
  expect(first.ops).toEqual(["do", "ls", "ls"]);
  expect(first.rows.find(r => r.project === "alpha")?.notices).toContainEqual(expect.stringContaining("could not be removed"));
  expect(readFileSync(path, "utf8")).toBe(ended);
  rmSync(artifact, { recursive: true });
  writeFileSync(artifact, a.launchId);
  expect(readChild().ops).toEqual(["do", "ls", "ls"]);
  expect(existsSync(artifact)).toBe(false);
  expect(readFileSync(path, "utf8")).toBe(ended);
  expect(readFileSync(other, "utf8")).toBe("keep");
  expect(readChild().ops).toEqual(["do"]);
});

it.each(["open", "open --dry-run", "switch", "switch --dry-run"])("reads the entire picker with one Rex call (%s)", (cmd) => {
  const args = cmd.split(" ");
  const members = Array.from({ length: 16 }, (_, i) => seed("p" + i.toString().padStart(3, "0")));
  writeFileSync(join(home, ".config", "summon", "projects"), members.map(r => r.project + "=" + home).join("\n"));
  const result = run(args, "", 130);
  expect(result.stdout).toContain("16 active / 16 total");
  expect(result.stdout.match(/p\d{3}/g)).toEqual(members.map(r => r.project));
  expect(result.stdout.match(/⚠● p/g)).toHaveLength(16);
  expect(result.calls).toEqual(["do " + endpoint]);
  for (const r of members) expect(readFileSync(join(dir, r.project + ".json"), "utf8")).toBe(JSON.stringify(r));
});

it("checks the selected record again before focus after a combined list", async () => {
  const a = seed("alpha");
  seed("beta");
  const picker = spawn(cliBuild("production"), ["open"], {
    cwd: home, timeout: 15_000,
    env: { ...process.env, HOME: home, PATH: home + ":" + process.env["PATH"], PROGRAM: JSON.stringify(program), NO_COLOR: "1" },
  });
  let screen = "";
  let errors = "";
  picker.stderr.on("data", chunk => { errors += String(chunk); });
  picker.stdout.on("data", chunk => {
    screen += String(chunk);
    if (!picker.stdin.writableEnded && screen.includes("interactive mode")) {
      writeFileSync(join(dir, "alpha.json"), JSON.stringify({ ...a, launchId: randomUUID(), rex: undefined }));
      picker.stdin.end("1\n");
    }
  });
  const exit = await new Promise((resolve, reject) => picker.once("error", reject).once("close", resolve));
  expect(screen).toMatch(/1\s+⚠● alpha/);
  expect(exit, errors).toBe(2);
  expect(errors).toContain("Rex identity");
  expect(calls()).toEqual(["do " + endpoint]);
});

it("excludes earlier launches from preview batches and does not reconcile", () => {
  const a = seed("alpha");
  seed("bravo");
  const old = history(a);
  const bytes = readFileSync(old.receipt);
  const preview = run(["open", "--dry-run"], "", 130);
  expect(preview.calls[0]).toBe("ls " + endpoint);
  expect(preview.calls).not.toContain("do " + endpoint);
  expect(readFileSync(old.receipt)).toEqual(bytes);
  expect(run(["open"], "", 130).calls).toEqual(["do " + endpoint]);
});

it("keeps unavailable program status separate from both liveness and idle", () => {
  seed("alpha");
  seed("beta");
  const failed = readChild("program-down");
  expect(failed.ops).toEqual(["do", "block"]);
  expect(failed.rows[0]).toMatchObject({ state: "active", programUnavailable: true });
  expect(failed.rows[0]?.programStatus).toBeUndefined();
  expect(failed.rows[1]).not.toHaveProperty("programUnavailable");
  for (const args of [["status", "--once"], ["open"], ["open", "--dry-run"]]) {
    const { stdout } = run(args, "program-down", args[0] === "status" ? 0 : 130);
    expect(stdout).toMatch(/\?● alpha.*active/);
    expect(stdout).toContain("? = program status unavailable");
  }
  expect(readChild("empty").rows[0]).not.toHaveProperty("programUnavailable");
  expect(readChild().rows[0]?.programStatus).toEqual(program);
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
  expect(ordinary.stderr.match(/invalid native identity/g)).toHaveLength(1);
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

async function inProcessReader() {
  vi.resetModules();
  vi.stubEnv("HOME", home);
  vi.stubEnv("PROGRAM", JSON.stringify(program));
  vi.stubEnv("MODE", "");
  vi.stubEnv("SUMMON_DEBUG", "0");
  const { readAllStatuses, seedRexBinaryPath } = await import("./status.js");
  seedRexBinaryPath(join(home, "rex"));
  return readAllStatuses;
}

it("confirms old blocks on each read and falls back without leaking notices on a failed control", async () => {
  const old = history(seed("alpha"));
  seed("bravo");
  const read = await inProcessReader();
  for (const mode of ["", "scoped", ""]) {
    vi.stubEnv("MODE", mode);
    writeFileSync(join(home, "calls"), "");
    const rows = read({ batch: true, programStatus: true });
    expect(rows.find(r => r.project === "alpha")?.notices).toEqual([mode ? expect.stringContaining("nothing adopted or removed") : old.notice]);
    if (mode) expect(calls()).toContain("ls " + endpoint);
    else expect(calls()).toEqual(["do " + endpoint]);
  }
});

it("requires explicit opt-in, reconciliation and debug off for each read, and reads program data only when asked", async () => {
  seed("alpha");
  seed("beta");
  const readAllStatuses = await inProcessReader();
  const batch = { batch: true, programStatus: true };
  for (const opts of [{ programStatus: true }, { ...batch, reconcile: false }, { batch: "preview" as const, programStatus: true }, batch]) {
    vi.stubEnv("SUMMON_DEBUG", opts === batch ? "1" : "0");
    writeFileSync(join(home, "calls"), "");
    expect(readAllStatuses(opts)).toHaveLength(2);
    expect(calls()[0]).toBe("ls " + endpoint);
  }
  vi.stubEnv("SUMMON_DEBUG", "0");
  // `ports` and `briefing` do not ask for the program status: the combined read answers them without one.
  writeFileSync(join(home, "calls"), "");
  const plain = readAllStatuses({ batch: true });
  expect(plain).toMatchObject([{ state: "active" }, { state: "partial" }]);
  expect(plain.some(row => row.programStatus || row.programUnavailable)).toBe(false);
  expect(calls()).toEqual(["do " + endpoint]);
  for (const mode of ["", "program", "same", "absent", "partial", "held"]) {
    vi.stubEnv("MODE", mode);
    writeFileSync(join(home, "calls"), "");
    expect(readAllStatuses(batch)).toMatchObject([{ state: "active", programStatus: program }, { state: "partial" }]);
    expect(calls()[0]).toBe("do " + endpoint);
  }
});
