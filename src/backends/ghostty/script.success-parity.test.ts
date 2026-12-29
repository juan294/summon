import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateAppleScript, generateTreeAppleScript } from "./script.js";
import { planLayout, getPreset } from "../../layout.js";
import { buildTreePlan } from "../../tree.js";
import type { LayoutNode } from "../../tree.js";

/**
 * BE-M2 / SE-L1 success-path guard: every Ghostty script mode, as generated at develop 890db69
 * (src/fixtures/dry-run-ghostty-modes-890db69.txt), must come out unchanged except for these
 * deliberate edits:
 *   - the root pane's typed setup (SE-L1 quoting of the trap, then SE-M2: one sourced setup line instead of the typed
 *     exports, bootstrap and trap), compared as <ROOT SETUP> here and pinned in script.test.ts and launch-identity.test.ts;
 *   - in --new-window and --new-tab modes only, the BE-M2 rollback mark: the lines that record the
 *     created window or tab id and the outer try that reports it on failure. Default mode (reused
 *     window) gets no rollback lines at all;
 *   - in the same two modes, the ids read before the keystroke and the search for the window or tab that was not among
 *     them (review Z1), and for --new-tab the window that is brought forward for the keystroke.
 */
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const FIXTURE = join(PROJECT_ROOT, "src", "fixtures", "dry-run-ghostty-modes-890db69.txt");
const LAUNCH_ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";
const TARGET = "/tmp/my project";

function tree(newWindow: boolean, newTab: boolean) {
  const layout: LayoutNode = {
    type: "split",
    direction: "right",
    first: { type: "pane", name: "editor", command: "nvim" },
    second: {
      type: "split",
      direction: "down",
      first: { type: "pane", name: "shell", command: "" },
      second: { type: "pane", name: "logs", command: "tail -f log", cwd: "logs" },
    },
  };
  return buildTreePlan(layout, { newWindow, newTab, autoResize: true, editorSize: 70 });
}

const CASES: Array<{ name: string; mode: "default" | "newWindow" | "newTab"; script: () => string }> = [
  { name: "traditional default", mode: "default", script: () => generateAppleScript(planLayout(), TARGET, null, undefined, "myapp", LAUNCH_ID) },
  { name: "traditional default full untracked", mode: "default", script: () => generateAppleScript(planLayout(getPreset("full")), TARGET) },
  { name: "traditional default clean-restored", mode: "default", script: () => generateAppleScript(planLayout({ cleanRestoredPanes: true }), TARGET, "/tmp/star.toml", { FOO: "bar" }, "myapp", LAUNCH_ID) },
  { name: "traditional new-window", mode: "newWindow", script: () => generateAppleScript(planLayout({ newWindow: true, fullscreen: true }), TARGET, null, undefined, "myapp", LAUNCH_ID) },
  { name: "traditional new-tab", mode: "newTab", script: () => generateAppleScript(planLayout({ ...getPreset("full"), newTab: true }), TARGET, null, undefined, "myapp", LAUNCH_ID) },
  { name: "tree default", mode: "default", script: () => generateTreeAppleScript(tree(false, false), TARGET, null, undefined, "myapp", LAUNCH_ID) },
  { name: "tree new-window", mode: "newWindow", script: () => generateTreeAppleScript(tree(true, false), TARGET, null, undefined, "myapp", LAUNCH_ID) },
  { name: "tree new-tab", mode: "newTab", script: () => generateTreeAppleScript(tree(false, true), TARGET) },
];

/** The lines BE-M2 adds in --new-window / --new-tab mode, exactly. */
const ROLLBACK_MARK_LINES: Record<"newWindow" | "newTab", string[]> = {
  newWindow: [
    '    set summonRollback to ""',
    "    try",
    '        if summonWindowsBefore is not -1 and summonIdsBefore does not contain (id of win as text) then set summonRollback to "window:" & (id of win as text)',
    "    end try",
    "    try",
  ],
  newTab: [
    '    set summonRollback to ""',
    "    try",
    '        if summonTabsBefore is not -1 and summonIdsBefore does not contain (id of summonTab as text) then set summonRollback to "tab:" & (id of summonTab as text)',
    "    end try",
    "    try",
  ],
};
/** The lines review Z1 changed in the same modes: [now, at 890db69]. */
const OPENED_LINES: Record<"newWindow" | "newTab", Array<[string[], string[]]>> = {
  newWindow: [
    [
      ["        set summonIdsBefore to id of every window", "        set summonWindowsBefore to count of summonIdsBefore"],
      ["        set summonWindowsBefore to count of windows"],
    ],
    [
      [
        "    if summonWindowsBefore is not -1 and summonIdsBefore contains (id of win as text) then",
        "        set summonIdsNow to id of every window",
        "        repeat with summonId in summonIdsNow",
        "            if summonIdsBefore does not contain (summonId as text) then set win to window id (summonId as text)",
        "        end repeat",
        '        if summonIdsBefore contains (id of win as text) then error "summon-newwindow-failed"',
        "    end if",
      ],
      [],
    ],
  ],
  newTab: [
    [
      ["        set summonIdsBefore to id of every tab of summonWin", "        set summonTabsBefore to count of summonIdsBefore"],
      ["        set summonTabsBefore to count of tabs of summonWin"],
    ],
    [["        activate window summonWin"], []],
    [
      [
        "    set summonTab to selected tab of summonWin",
        "    if summonTabsBefore is not -1 and summonIdsBefore contains (id of summonTab as text) then",
        "        set summonIdsNow to id of every tab of summonWin",
        "        repeat with summonId in summonIdsNow",
        "            if summonIdsBefore does not contain (summonId as text) then set summonTab to tab id (summonId as text) of summonWin",
        "        end repeat",
        '        if summonIdsBefore contains (id of summonTab as text) then error "summon-newtab-failed"',
        "    end if",
      ],
      [],
    ],
  ],
};
const ROLLBACK_HANDLER_LINES = [
  "    on error summonErr number summonErrNum",
  '        error summonErr & " [summon-rollback " & summonRollback & "]" number summonErrNum',
  "    end try",
];

function pinned(): Map<string, string> {
  const map = new Map<string, string>();
  for (const block of readFileSync(FIXTURE, "utf-8").split(/^=== /m).filter(Boolean)) {
    const newline = block.indexOf("\n");
    map.set(block.slice(0, newline), block.slice(newline + 1).replace(/\n$/, ""));
  }
  return map;
}

/**
 * SE-M2: a tracked root pane used to get typed exports, the bootstrap and the trap; it now gets one line that sources
 * its setup script (pinned in script.test.ts and launch-identity.test.ts). A run of those typed lines, each an
 * `input text` plus its Enter, becomes one <ROOT SETUP> line; a run of exports alone (untracked) stays as it is.
 */
function collapseRootSetup(lines: string[]): { lines: string[]; collapsed: number } {
  const SETUP = /^\s*input text "(export |mkdir -p \\"\$HOME\/\.config\/summon\/status|__summon_cleanup\(\)| \[ -r ')/; // R2 K3: the setup line loads the file only when readable
  const PART = /^\s*input text "( \[ -r '|mkdir -p \\"\$HOME\/\.config\/summon\/status|__summon_cleanup\(\))/;
  const out: string[] = [];
  let collapsed = 0;
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j + 1 < lines.length && SETUP.test(lines[j]!) && /^\s*send key "enter" to /.test(lines[j + 1]!)) j += 2;
    const run = lines.slice(i, j);
    if (run.some((line) => PART.test(line))) {
      out.push("<ROOT SETUP>");
      collapsed++;
      i = j;
    } else {
      out.push(lines[i]!);
      i++;
    }
  }
  return { lines: out, collapsed };
}

/** Replace one exact contiguous run of lines; fails the test when it is absent. */
function replaceRun(lines: string[], run: string[], by: string[] = []): string[] {
  for (let i = 0; i + run.length <= lines.length; i++) {
    if (run.every((line, j) => lines[i + j] === line)) return [...lines.slice(0, i), ...by, ...lines.slice(i + run.length)];
  }
  throw new Error(`lines not found:\n${run.join("\n")}`);
}

describe("Ghostty success-path script parity with develop 890db69 (BE-M2, SE-L1)", () => {
  const fixture = pinned();

  it("the fixture holds every case", () => {
    expect([...fixture.keys()]).toEqual(CASES.map((c) => c.name));
  });

  it.each(CASES)("$name: unchanged apart from the root pane setup and the rollback mark", ({ name, mode, script }) => {
    let lines = script().split("\n");
    if (mode === "default") {
      expect(lines.join("\n")).not.toContain("summonRollback");
    } else {
      lines = replaceRun(lines, ROLLBACK_MARK_LINES[mode]);
      for (const [now, before] of OPENED_LINES[mode]) lines = replaceRun(lines, now, before);
      if (mode === "newTab") lines = lines.map((line) => line.replace(/ to terminal 1 of summonTab$/, " to terminal 1 of selected tab of summonWin"));
      // The handler closes the outer try right before the final `end tell`.
      expect(lines.slice(-4, -1)).toEqual(ROLLBACK_HANDLER_LINES);
      lines = [...lines.slice(0, -4), ...lines.slice(-1)];
    }
    const current = collapseRootSetup(lines);
    const pinnedLines = collapseRootSetup(fixture.get(name)!.split("\n"));
    expect(current.collapsed).toBe(pinnedLines.collapsed);
    expect(current.lines).toEqual(pinnedLines.lines);
  });
});
