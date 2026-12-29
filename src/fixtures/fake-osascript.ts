import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** One Ghostty terminal in the model: what Summon typed into it. */
export interface FakeTerminal { id: string; typed: string[] }
export interface FakeTab { id: string; terminals: FakeTerminal[] }
export interface FakeGhostty {
  /** Index of the front window and, per window, of its selected tab. */
  front: number;
  windows: Array<{ id: string; selected: number; tabs: FakeTab[] }>;
  /** Ghostty does not run: the windows that it restores when a script starts it with a `tell`. */
  restores?: FakeGhostty["windows"];
  /** What fails, and the text it fails with: a project's launch script, `probe` (the count) or `access` (the Accessibility check). */
  fail?: Record<string, string>;
  /** The window, and its tab, that comes forward right before or after the keystroke that opens one, as when the user clicks it; `closes`: the new one closes at once. */
  comesForward?: { when: "before" | "after"; window: number; tab: number; closes?: boolean };
  next?: number;
  /** Every script that ran, in order. */
  log?: string[];
}

/** A terminal UUID that says where it came from. */
export const fakeTerminalId = (n: number): string => `AAAAAAAA-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const fakeTab = (id: string, ...terminals: number[]): FakeTab =>
  ({ id, terminals: terminals.map((n) => ({ id: fakeTerminalId(n), typed: [] })) });

/**
 * A stand-in for `osascript` with a small model of Ghostty's windows, tabs and terminals in a JSON file. It runs the
 * lines of the launch script that select, close, split and type, one script at a time as Ghostty handles events, and
 * never starts another program. A line it does not know changes nothing.
 */
const BODY = String.raw`
const fs = require("node:fs");
const STATE = process.env.FAKE_GHOSTTY;
const args = process.argv.slice(2);
const script = args[0] === "-e" ? args[1] : fs.readFileSync(0, "utf8");
const pause = new Int32Array(new SharedArrayBuffer(4));
const load = () => JSON.parse(fs.readFileSync(STATE, "utf8"));
function exclusively(action) {
  for (;;) {
    try { fs.mkdirSync(STATE + ".busy"); break; } catch { Atomics.wait(pause, 0, 0, 2); }
  }
  try { return action(); } finally { fs.rmdirSync(STATE + ".busy"); }
}
function step(change) {
  return exclusively(() => {
    const state = load();
    const result = change(state);
    fs.writeFileSync(STATE + ".new", JSON.stringify(state));
    fs.renameSync(STATE + ".new", STATE);
    return result;
  });
}
function die(message) {
  process.stderr.write("execution error: " + message + "\n");
  process.exit(1);
}
const selected = (state) => { const w = state.windows[state.front]; return w && w.tabs[w.selected]; };
const tabs = (state) => state.windows.flatMap((w) => w.tabs);
const click = (state, when) => { const at = state.comesForward; if (at?.when === when) { state.front = at.window; state.windows[at.window].selected = at.tab; } };
const windowOf = (state, id) => state.windows.find((w) => w.id === id);
const tabOf = (state, id) => tabs(state).find((t) => t.terminals.some((p) => p.id === id));
const missing = (id) => "Ghostty got an error: Can’t get terminal id \"" + id + "\". (-1728)";

const project = /set_tab_title:\[([^\]]+)\]/.exec(script)?.[1];
const failure = step((state) => {
  (state.log ??= []).push(script);
  return state.fail?.[project ?? (/of (every terminal|terminals|selected tab)/.test(script) ? "probe" : "")];
});
if (args[0] === "-e" && !script.includes('"Ghostty"')) {
  // The Accessibility check asks System Events, not Ghostty.
  const denied = load().fail?.access;
  if (denied) die(denied);
  console.log("true");
  process.exit(0);
}
// A script starts an application with a tell, and not with a question whether it runs.
if (load().restores) {
  if (/ is not running then return "SUMMON_TAB_V1"/.test(script)) { console.log("SUMMON_TAB_V1"); process.exit(0); }
  step((state) => { state.windows = state.restores; delete state.restores; });
}
if (project === undefined) {
  if (failure) die(failure);
  const tab = selected(load());
  if (script.includes("return count of windows")) { console.log(String(load().windows.length)); process.exit(0); }
  if (/close (window w|tab t)/.test(script)) {
    const id = /is "([^"]*)"/.exec(script)[1];
    step((state) => {
      for (const w of state.windows) { w.tabs = w.tabs.filter((t) => t.id !== id); w.selected = Math.min(w.selected, w.tabs.length - 1); }
      state.windows = state.windows.filter((w) => w.id !== id && w.tabs.length > 0);
      state.front = Math.min(state.front, state.windows.length - 1);
    });
  } else if (!tab) die("Ghostty got an error: Can’t get window 1. (-1728)");
  else if (script.includes("SUMMON_TAB_V1")) console.log(["SUMMON_TAB_V1", ...tab.terminals.map((p) => p.id)].join("\n"));
  else console.log(String(tab.terminals.length));
  process.exit(0);
}

const vars = {};
let counted = [], exact = true, created = "";
const fail = (message) => die(created ? message + " [summon-rollback " + created + "]" : message);
for (const raw of script.split("\n")) {
  const line = raw.trim();
  let match;
  if ((match = /^delay ([\d.]+)$/.exec(line))) { Atomics.wait(pause, 0, 0, Number(match[1]) * 1000); continue; }
  // A tab or window that does not open fails at its keystroke, a switched-off AppleScript at the first command, any other failure at the first split.
  if (failure && (failure.startsWith("summon-new") ? /^keystroke "/ : failure.includes("(-1743)") ? /^set cfg to / : / to split \S+ direction /).test(line)) fail(failure);
  const error = step((state) => {
    const add = (tab) => { const p = { id: "BBBBBBBB-0000-4000-8000-" + String(state.next = (state.next ?? 0) + 1).padStart(12, "0"), typed: [] }; tab.terminals.push(p); return p.id; };
    const close = (id) => { const tab = tabOf(state, id); if (!tab) return missing(id); tab.terminals = tab.terminals.filter((p) => p.id !== id); };
    if (line === "close last terminal of targetTab") { const tab = selected(state); while (tab.terminals.length > 1) tab.terminals.pop(); }
    else if ((match = /^set summonPanes to \{(.*)\}$/.exec(line))) counted = match[1].split(", ").map((id) => id.slice(1, -1));
    else if ((match = /^if liveIds (is equal to|contains) summonPanes then /.exec(line))) exact = match[1] !== "contains";
    else if (line.endsWith('error "summon-tab-changed"')) {
      const live = tabs(state).map((t) => t.terminals.map((p) => p.id));
      if (!live.some((all) => exact ? all.join() === counted.join() : counted.every((id) => all.includes(id)))) return "summon-tab-changed (-2700)";
    }
    else if ((match = /^close terminal id "([^"]+)"$/.exec(line))) return close(match[1]);
    else if (/^keystroke "[nt]"/.test(line)) {
      const n = state.next = (state.next ?? 0) + 1;
      const tab = { id: "new-tab-" + n, terminals: [] };
      add(tab);
      if (line.startsWith('keystroke "n"')) { state.windows.push({ id: "new-window-" + n, selected: 0, tabs: [tab] }); state.front = state.windows.length - 1; }
      else { const w = state.windows[state.front]; w.tabs.push(tab); w.selected = w.tabs.length - 1; }
      if (state.comesForward?.closes) {
        for (const w of state.windows) w.tabs = w.tabs.filter((t) => t !== tab);
        state.windows = state.windows.filter((w) => w.tabs.length > 0);
      }
      click(state, "after");
    }
    else if (/^tell process "Ghostty" to set frontmost to true$/.test(line)) click(state, "before");
    // Windows and tabs are held by their ids, as in Ghostty.
    else if ((match = /^set (win|summonWin) to front window$/.exec(line))) vars[match[1]] = state.windows[state.front]?.id;
    else if (line === "activate window summonWin" && !vars.summonWin) return "Can’t make missing value into type specifier. (-1700)";
    else if (line === "activate window summonWin") state.front = state.windows.findIndex((w) => w.id === vars.summonWin);
    else if (line === "set summonTab to selected tab of summonWin") { const w = windowOf(state, vars.summonWin); vars.summonTab = w.tabs[w.selected].id; }
    else if ((match = /^set (summonIdsBefore|summonIdsNow) to id of every (window|tab of summonWin)$/.exec(line))) vars[match[1]] = (match[2] === "window" ? state.windows : windowOf(state, vars.summonWin)?.tabs ?? []).map((x) => x.id);
    else if ((match = /^if summonIdsBefore does not contain \(summonId as text\) then set (win|summonTab) to /.exec(line))) {
      if (vars.summonIdsBefore.includes(vars[match[1]])) vars[match[1]] = vars.summonIdsNow.findLast((id) => !vars.summonIdsBefore.includes(id)) ?? vars[match[1]];
    }
    else if ((match = /^if summonIdsBefore contains \(id of (win|summonTab) as text\) then error "([\w-]+)"$/.exec(line))) {
      if (vars.summonIdsBefore.includes(vars[match[1]])) return match[2] + " (-2700)";
    }
    else if ((match = /then set summonRollback to "(window|tab):" & \(id of (\w+) as text\)$/.exec(line))) {
      if (!vars.summonIdsBefore.includes(vars[match[2]])) created = match[1] + ":" + vars[match[2]];
    }
    else if ((match = /^set (\w+) to terminal 1 of selected tab of win$/.exec(line))) { const w = windowOf(state, vars.win); if (!w) return "Ghostty got an error: Can’t get window 1. (-1728)"; vars[match[1]] = w.tabs[w.selected].terminals[0].id; }
    else if ((match = /^set (\w+) to terminal 1 of summonTab$/.exec(line))) vars[match[1]] = tabs(state).find((t) => t.id === vars.summonTab).terminals[0].id;
    else if ((match = /^set (\w+) to terminal id "([^"]+)"$/.exec(line))) vars[match[1]] = match[2];
    // Focusing a terminal brings its tab and window forward.
    else if ((match = /^focus (\w+)$/.exec(line))) {
      const tab = tabOf(state, vars[match[1]]);
      if (!tab) return missing(vars[match[1]]);
      state.front = state.windows.findIndex((w) => w.tabs.includes(tab));
      state.windows[state.front].selected = state.windows[state.front].tabs.indexOf(tab);
    }
    else if ((match = /^set (\w+) to split (\w+) direction /.exec(line))) { const tab = tabOf(state, vars[match[2]]); if (!tab) return missing(vars[match[2]]); vars[match[1]] = add(tab); }
    else if ((match = /^input text "(.*)" to (\w+)$/.exec(line))) { const tab = tabOf(state, vars[match[2]]); if (!tab) return missing(vars[match[2]]); tab.terminals.find((p) => p.id === vars[match[2]]).typed.push(match[1]); }
  });
  if (error) fail(error);
}
const capture = [...script.matchAll(/^ *set summonCapture to summonCapture & linefeed & \(id of (\w+) as text\)$/gm)];
console.log(["SUMMON_NATIVE_V1", ...capture.map(([, name]) => vars[name])].join("\n"));
`;

/** Write the fake `osascript` into `bin` (to be put first on PATH) and return how to seed and read its Ghostty. */
export function writeFakeOsascript(bin: string, stateFile: string): { env: Record<string, string>; seed(state: FakeGhostty): void; read(): FakeGhostty } {
  mkdirSync(bin, { recursive: true });
  const file = join(bin, "osascript");
  writeFileSync(file, `#!${process.execPath}\n${BODY}`);
  chmodSync(file, 0o755);
  return {
    env: { FAKE_GHOSTTY: stateFile },
    seed: (state) => writeFileSync(stateFile, JSON.stringify(state)),
    read: () => JSON.parse(readFileSync(stateFile, "utf-8")) as FakeGhostty,
  };
}
