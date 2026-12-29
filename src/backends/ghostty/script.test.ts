import { describe, it, expect, vi } from "vitest";
import { generateAppleScript, generateTreeAppleScript, generateFocusScript } from "./script.js";
import * as scriptModule from "./script.js";
import { planLayout, getPreset } from "../../layout.js";
import { collectLeaves, buildTreePlan } from "../../tree.js";
import type { TreeLayoutPlan, LayoutNode } from "../../tree.js";
import { ghosttyRootSetup, launchArtifactPaths, resolveLoginShell, rootSetupLine } from "../../launch-identity.js";
import { escapeAppleScript } from "../../shell-escape.js";

/** Fixed launch id for script expectations (plan P12: every per-launch path carries it). */
const LAUNCH_ID = "0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f";

describe("generateAppleScript", () => {
  it("generates valid AppleScript structure", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/project");

    expect(script).toContain('tell application "Ghostty"');
    expect(script).toContain("new surface configuration");
    expect(script).not.toContain("new window");
    expect(script).toContain("front window");
    expect(script).toContain("selected tab");
    expect(script).toContain("end tell");
  });

  it("sets working directory", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/Users/me/code/myapp");

    expect(script).toContain('set initial working directory of cfg to "/Users/me/code/myapp"');
  });

  it("repairs cleanup directory and log permissions before running on-stop (in the root-pane setup script)", () => {
    const setup = ghosttyRootSetup({ projectName: "project", launchId: LAUNCH_ID, targetDir: "/tmp/project", onStop: "echo done", envVars: undefined, starshipConfigPath: null, layoutLabel: "default", loginShell: "/bin/zsh" });

    expect(setup).toMatch(/chmod 700 .*\.config\/summon.*\.config\/summon\/logs/);
    expect(setup).toMatch(/chmod 600 .*cleanup-project\.log/);
    expect(setup.indexOf("chmod 600")).toBeLessThan(setup.indexOf("echo done"));
  });

  it("full preset creates correct splits", () => {
    const plan = planLayout(getPreset("full"));
    const script = generateAppleScript(plan, "/tmp");

    // 2 right splits: sidebar + right column
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    expect(rightSplits).toBe(2);

    // 2 down splits: paneLeft2 + shell pane
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(2);

    expect(script).toContain("paneSidebar");
    expect(script).toContain("paneRightCol");
    expect(script).toContain("paneLeft2");
  });

  it("minimal preset creates minimal splits", () => {
    const plan = planLayout(getPreset("minimal"));
    const script = generateAppleScript(plan, "/tmp");

    // Only 1 right split: sidebar
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    expect(rightSplits).toBe(1);

    // No down splits
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(0);

    // No right column
    expect(script).not.toContain("paneRightCol");
  });

  it("pair preset creates correct splits", () => {
    const plan = planLayout(getPreset("pair"));
    const script = generateAppleScript(plan, "/tmp");

    // 2 right splits: sidebar + right column
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    expect(rightSplits).toBe(2);

    // 1 down split: shell below right column editor
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(1);

    expect(script).toContain("paneSidebar");
    expect(script).toContain("paneRightCol");
  });

  it("sends editor command to root pane via input text", () => {
    const plan = planLayout({ editor: "vim" });
    const script = generateAppleScript(plan, "/tmp");

    // Root pane gets command via input text (buffered until summon exits)
    expect(script).toContain('input text "vim" to paneRoot');
    expect(script).toContain('send key "enter" to paneRoot');
  });

  it("sends cd to root pane before editor command", () => {
    const plan = planLayout({ editor: "vim" });
    const script = generateAppleScript(plan, "/Users/me/code/myapp");

    // Root pane must cd into the project directory first (single-quoted to prevent shell expansion)
    expect(script).toContain("input text \"cd '/Users/me/code/myapp'\" to paneRoot");
    const cdIndex = script.indexOf("input text \"cd '/Users/me/code/myapp'\" to paneRoot");
    const editorIndex = script.indexOf('input text "vim" to paneRoot');
    expect(cdIndex).toBeLessThan(editorIndex);
  });

  it("sets sidebar command on config before split", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp");

    // Sidebar command set on cfg via initial input before the split creates the pane
    const expected = 'set initial input of cfg to "lazygit\\n"';
    expect(script).toContain(expected);
    const cmdIndex = script.indexOf(expected);
    const splitIndex = script.indexOf("paneSidebar to split");
    expect(cmdIndex).toBeLessThan(splitIndex);
  });

  it("sets editor command on config for split editor panes", () => {
    const plan = planLayout({ ...getPreset("pair"), editor: "vim" });
    const script = generateAppleScript(plan, "/tmp");

    // Right column editor gets command via initial input
    const expected = 'set initial input of cfg to "vim\\n"';
    expect(script).toContain(expected);
    const cmdIndex = script.indexOf(expected);
    const splitIndex = script.indexOf("paneRightCol to split");
    expect(cmdIndex).toBeLessThan(splitIndex);
  });

  it("sends custom shell command via initial input", () => {
    const plan = planLayout({ shell: "npm run dev" });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain('set initial input of cfg to "npm run dev\\n"');
  });

  it("does not use delay for pane initialization when auto-resize is off", () => {
    const plan = planLayout({ autoResize: false });
    const script = generateAppleScript(plan, "/tmp");

    // No fixed delay — commands set via config, not input text
    expect(script).not.toContain("delay");
  });

  it("includes resize by default with editorSize > 50", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain("-- Resize editor/sidebar split");
    expect(script).toContain("perform action resizeAction on paneRoot");
  });

  it("skips command for plain shell pane", () => {
    const plan = planLayout({ shell: "true", editor: "vim" });
    const script = generateAppleScript(plan, "/tmp");

    // Root pane gets cd + editor command via input text
    // Sidebar and right editor get commands via config
    // Shell pane has no command (plain shell) — gets clear instead
    const inputTexts = (script.match(/input text/g) ?? []).length;
    expect(inputTexts).toBe(5); // env export + cd + clear + editor on root pane + clear on shell pane
  });

  it("skips command for empty editor", () => {
    const plan = planLayout({ editor: "" });
    const script = generateAppleScript(plan, "/tmp");

    // No editor commands sent to root pane
    expect(script).not.toContain('input text "" to paneRoot');
  });

  it("btop preset uses secondary editor in right column via initial input", () => {
    const plan = planLayout({ ...getPreset("btop"), editor: "vim" });
    const script = generateAppleScript(plan, "/tmp");

    // Left column root pane gets primary editor via input text
    expect(script).toContain('input text "vim" to paneRoot');

    // Right column gets secondary editor (btop) via initial input
    expect(script).toContain('set initial input of cfg to "btop\\n"');
  });

  it("focuses root pane", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain("focus paneRoot");
  });

  it("uses current tab in front window instead of new window", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain("front window");
    expect(script).toContain("selected tab");
    expect(script).not.toContain("new window");
  });

  it("initial-input panes inherit working directory from surface config", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/project");

    // Initial input commands should NOT embed cd — the working directory is
    // set on surface config instead
    const initialInputLines = script.split("\n").filter((l) => l.includes("set initial input of cfg to"));
    expect(initialInputLines.length).toBeGreaterThan(0);
    for (const line of initialInputLines) {
      if (line.includes('""')) continue; // skip cleared initial input
      expect(line).not.toContain("cd ");
    }
    // Working directory is set once on the surface config
    expect(script).toContain('set initial working directory of cfg to "/tmp/project"');
  });

  it("escapes special characters in paths and commands", () => {
    const plan = planLayout({ editor: 'vim "test"', sidebarCommand: "path\\to\\bin" });
    const script = generateAppleScript(plan, '/Users/me/my "project"');

    expect(script).toContain('my \\"project\\"');
    expect(script).toContain('vim \\"test\\"');
    expect(script).toContain("path\\\\to\\\\bin");
  });

  it("escapes newlines and carriage returns in commands", () => {
    const plan = planLayout({ editor: "vim", sidebarCommand: "cmd\ninjection\rtest" });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain("cmd\\ninjection\\rtest");
    expect(script).not.toContain("\n" + "injection");
  });

  it("generates resize commands when autoResize is enabled", () => {
    const plan = planLayout({ autoResize: true, editorSize: 85 });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain("-- Resize editor/sidebar split");
    expect(script).toContain("delay 0.3");
    expect(script).toContain('tell application "System Events"');
    expect(script).toContain('tell process "Ghostty"');
    expect(script).toContain("set windowSize to size of front window");
    expect(script).toContain("set windowWidth to item 1 of windowSize");
    expect(script).toContain("set resizeAmount to round (windowWidth * 0.35)");
    expect(script).toContain('set resizeAction to "resize_split:right," & (resizeAmount as text)');
    expect(script).toContain("perform action resizeAction on paneRoot");
  });

  it("does not generate resize commands when autoResize is disabled", () => {
    const plan = planLayout({ editorSize: 85, autoResize: false });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).not.toContain("resize_split");
    expect(script).not.toContain("perform action resizeAction");
  });

  it("uses paneRoot for resize when no right column exists", () => {
    const plan = planLayout({ autoResize: true, editorSize: 80, editorPanes: 1, shell: "false" });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain("perform action resizeAction on paneRoot");
  });

  it("resizes before editor column split for equal columns", () => {
    const plan = planLayout({ autoResize: true, editorSize: 75 });
    const script = generateAppleScript(plan, "/tmp");

    const resizeIndex = script.indexOf("perform action resizeAction");
    const rightColIndex = script.indexOf("paneRightCol to split");
    expect(resizeIndex).toBeGreaterThan(-1);
    expect(rightColIndex).toBeGreaterThan(-1);
    expect(resizeIndex).toBeLessThan(rightColIndex);
  });

  it("does not generate resize commands when editorSize is 50", () => {
    const plan = planLayout({ autoResize: true, editorSize: 50 });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).not.toContain("resize_split");
  });

  it("cli preset creates shell-only right column with no editor panes", () => {
    const plan = planLayout(getPreset("cli"));
    const script = generateAppleScript(plan, "/tmp");

    // 2 right splits: sidebar + right column (shell-only)
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    expect(rightSplits).toBe(2);

    // No down splits — single shell pane, no editors in right column
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(0);

    // Right column exists but has no editor panes
    expect(script).toContain("paneRightCol");
    expect(script).not.toContain("paneRight2");

    // Shell pane uses cleared initial input (plain shell, shell="true")
    expect(script).toContain('set initial input of cfg to ""');
  });

  it("preserves single quotes in initial input commands", () => {
    const plan = planLayout({ sidebarCommand: "cmd 'arg'" });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain('set initial input of cfg to "cmd \'arg\'\\n"');
  });

  it("preserves shell syntax in root pane editor command", () => {
    // User-authored commands are preserved exactly as typed.
    const plan1 = planLayout({ editor: "vim $HOME" });
    const script1 = generateAppleScript(plan1, "/tmp");
    expect(script1).toContain('input text "vim $HOME" to paneRoot');

    // Backtick command substitution is preserved too.
    const plan2 = planLayout({ editor: "vim `whoami`" });
    const script2 = generateAppleScript(plan2, "/tmp");
    expect(script2).toContain('input text "vim `whoami`" to paneRoot');

    // Quoted arguments and shell syntax stay intact.
    const plan3 = planLayout({ editor: "vim $(rm -rf /)" });
    const script3 = generateAppleScript(plan3, "/tmp");
    expect(script3).toContain('input text "vim $(rm -rf /)" to paneRoot');
  });

  it("preserves single quotes in root pane editor command arguments", () => {
    const plan = planLayout({ editor: "cmd 'arg'" });
    const script = generateAppleScript(plan, "/tmp");
    expect(script).toContain('input text "cmd \'arg\'" to paneRoot');
  });

  it("leaves plain editor command without arguments unchanged", () => {
    const plan = planLayout({ editor: "claude" });
    const script = generateAppleScript(plan, "/tmp");
    expect(script).toContain('input text "claude" to paneRoot');
  });

  it("preserves quoted multi-word arguments", () => {
    const plan = planLayout({ editor: 'grep "hello world" file.txt' });
    const script = generateAppleScript(plan, "/tmp");

    expect(script).toContain(
      'input text "grep \\"hello world\\" file.txt" to paneRoot',
    );
  });

  it("escapes shell metacharacters in targetDir cd command", () => {
    const plan = planLayout();

    // $() command substitution should not expand
    const script1 = generateAppleScript(plan, "/Users/me/$(whoami)/project");
    expect(script1).toContain("cd '/Users/me/$(whoami)/project'");
    expect(script1).not.toContain('cd "');

    // Backtick command substitution should not expand
    const script2 = generateAppleScript(plan, "/Users/me/`id`/project");
    expect(script2).toContain("cd '/Users/me/`id`/project'");

    // Single quotes in path are POSIX-escaped (backslash doubled by escapeAppleScript)
    const script3 = generateAppleScript(plan, "/Users/me/it's a project");
    expect(script3).toContain("cd '/Users/me/it'\\\\''s a project'");
  });

  it("clears initial input for right column when both editors are empty", () => {
    const plan = planLayout({ editorPanes: 2, editor: "", secondaryEditor: "" });
    const script = generateAppleScript(plan, "/tmp");

    // With both editors empty, secondaryCmd is "" (falsy), so clearInitialInput is called
    // before the right column split
    const lines = script.split("\n");
    const clearIndex = lines.findIndex((l) => l.includes('set initial input of cfg to ""'));
    const rightColIndex = lines.findIndex((l) => l.includes("paneRightCol to split"));
    expect(clearIndex).toBeGreaterThan(-1);
    expect(rightColIndex).toBeGreaterThan(-1);
    expect(clearIndex).toBeLessThan(rightColIndex);
  });

  it("sets shell command via initial input for shell-only right column", () => {
    // editorPanes=1 → rightColumnEditorCount=0, shell="npm run dev" → shellCommand="npm run dev"
    const plan = planLayout({ editorPanes: 1, shell: "npm run dev" });
    const script = generateAppleScript(plan, "/tmp");

    // Right column exists only for shell, and shell has a specific command
    expect(script).toContain("paneRightCol");
    // The shell command should be set via initial input before the right column split
    expect(script).toContain('set initial input of cfg to "npm run dev\\n"');
    const cmdIndex = script.indexOf("npm run dev");
    const splitIndex = script.indexOf("paneRightCol to split");
    expect(cmdIndex).toBeLessThan(splitIndex);
  });

  it("skips sidebar initial input when sidebarCommand is empty", () => {
    const plan = planLayout({ sidebarCommand: "" });
    const script = generateAppleScript(plan, "/tmp");

    // The sidebar split should still happen
    expect(script).toContain("paneSidebar to split paneRoot direction right");

    // No "set initial input of cfg" should appear before the sidebar split line,
    // because an empty sidebarCommand means the initial input is skipped.
    const lines = script.split("\n");
    const sidebarSplitIndex = lines.findIndex((l) => l.includes("paneSidebar to split"));
    expect(sidebarSplitIndex).toBeGreaterThan(-1);

    // Find any "set initial input of cfg" lines before the sidebar split
    const initialInputBeforeSidebar = lines
      .slice(0, sidebarSplitIndex)
      .filter((l) => l.includes("set initial input of cfg to"));
    expect(initialInputBeforeSidebar).toHaveLength(0);
  });

  it("skips shell pane when hasShell is false in multi-editor right column", () => {
    // editorPanes=2 → rightColumnEditorCount=1, shell="false" → hasShell=false
    const plan = planLayout({ editorPanes: 2, shell: "false" });
    const script = generateAppleScript(plan, "/tmp");

    // Right column should exist (for the editor), but no shell pane split
    expect(script).toContain("paneRightCol");
    // No paneRight2 (shell pane) should exist since hasShell is false
    expect(script).not.toContain("paneRight2");
    // No down splits: leftColumnCount=1 (no paneLeft2), no shell pane
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(0);
  });

  it("clears initial input for shell pane when hasShell is true without shellCommand", () => {
    // pair preset: editorPanes=2 → rightColumnEditorCount=1, shell="true" → hasShell=true, shellCommand=null
    const plan = planLayout({ ...getPreset("pair"), shell: "true" });
    const script = generateAppleScript(plan, "/tmp");

    // The shell pane at the bottom of the right column should get clearInitialInput()
    // which produces: set initial input of cfg to ""
    const lines = script.split("\n");

    // Find the shell pane split (paneRight2, since rightColumnEditorCount=1 → nextRight starts at 2)
    const shellSplitIdx = lines.findIndex((l) => l.includes("paneRight2 to split"));
    expect(shellSplitIdx).toBeGreaterThan(-1);

    // The clearInitialInput should appear before this split
    const clearIdx = lines.findIndex(
      (l, i) => i < shellSplitIdx && l.includes('set initial input of cfg to ""'),
    );
    expect(clearIdx).toBeGreaterThan(-1);
    expect(clearIdx).toBeLessThan(shellSplitIdx);
  });

  it("multi-pane right column creates additional down splits", () => {
    const plan = planLayout({ editorPanes: 4 });
    const script = generateAppleScript(plan, "/tmp");

    // 2 right splits: sidebar + right column
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    expect(rightSplits).toBe(2);

    // 2 down splits: paneLeft2 + paneRight2 (2 editors per column)
    // Plus 1 shell pane = 3 down splits total
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(3);

    expect(script).toContain("paneRight2");
    expect(script).toContain("paneLeft2");
    // Shell pane at bottom of right column
    expect(script).toContain("paneRight3");
  });

  it("multi-pane right column with secondary editor sets command on additional down-splits", () => {
    // editorPanes=4 → leftColumnCount=2, rightColumnEditorCount=2
    // secondaryEditor="btop" → secondaryCmd="btop" (overrides fallback to editor)
    // Exercises the branch: rightColumnEditorCount > 1 && secondaryCmd (script.ts ~line 293)
    const plan = planLayout({ editorPanes: 4, editor: "vim", secondaryEditor: "btop" });
    const script = generateAppleScript(plan, "/tmp");

    // Right column first pane (paneRightCol) gets btop via initial input
    expect(script).toContain("paneRightCol to split paneRoot direction right");

    // Additional right column editor (paneRight2) created with a down split
    expect(script).toContain("paneRight2 to split paneRightCol direction down");

    // Multiple right-column down-splits: paneRight2 (editor) + paneRight3 (shell)
    const rightDownSplits = (script.match(/paneRight\d+ to split .+ direction down/g) ?? []);
    expect(rightDownSplits.length).toBeGreaterThanOrEqual(2);

    // The btop command should be set on initial input for the additional editor panes
    expect(script).toContain('set initial input of cfg to "btop\\n"');

    // Titles reflect the secondary editor command
    expect(script).toContain('set_surface_title:editor \u00B7 btop" on paneRightCol');
    expect(script).toContain('set_surface_title:editor \u00B7 btop" on paneRight2');
  });

  it("multi-pane right column with no secondary editor uses role-only title", () => {
    // rightColumnEditorCount=2 (editorPanes=4) with both editor and secondaryEditor empty.
    // Exercises the falsy secondaryCmd branch in emitRightColumnSplits (script.ts line 293).
    const plan = planLayout({ editorPanes: 4, editor: "", secondaryEditor: "" });
    const script = generateAppleScript(plan, "/tmp");

    // Right column panes still exist with down splits
    expect(script).toContain("paneRight2");
    expect(script).toContain("paneRightCol");

    // With empty secondaryCmd, the title shows just "editor" (no " · cmd" suffix)
    expect(script).toContain('perform action "set_surface_title:editor" on paneRight2');
  });

  it("multi-pane left column with no editor command uses role-only title", () => {
    // leftColumnCount=2 (editorPanes=3) with empty editor command.
    // Exercises the falsy editorCmd branch in emitEditorColumnSplits (script.ts line 329).
    const plan = planLayout({ editorPanes: 3, editor: "" });
    const script = generateAppleScript(plan, "/tmp");

    // Left column split still exists
    expect(script).toContain("paneLeft2");

    // With empty editorCmd, the title shows just "editor" (no " · cmd" suffix)
    expect(script).toContain('perform action "set_surface_title:editor" on paneLeft2');
  });

  // --- Pane & tab title tests ---

  it("sets pane titles for default layout", () => {
    const plan = planLayout({ editor: "vim" });
    const script = generateAppleScript(plan, "/tmp/myproject");

    // Tab title from basename of target dir
    expect(script).toContain('perform action "set_tab_title:myproject" on paneRoot');
    // Comment marker
    expect(script).toContain("-- Set pane and tab titles");
    // Surface titles for all 4 panes (root, sidebar, right col editor, shell)
    expect(script).toContain('perform action "set_surface_title:editor \u00B7 vim" on paneRoot');
    expect(script).toContain('perform action "set_surface_title:sidebar \u00B7 lazygit" on paneSidebar');
    expect(script).toContain('perform action "set_surface_title:editor \u00B7 vim" on paneRightCol');
    expect(script).toContain('perform action "set_surface_title:shell" on paneRight2');
  });

  it("pane titles appear before focus", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/myproject");

    const titlesIndex = script.indexOf("-- Set pane and tab titles");
    const focusIndex = script.indexOf("focus paneRoot");
    expect(titlesIndex).toBeGreaterThan(-1);
    expect(focusIndex).toBeGreaterThan(-1);
    expect(titlesIndex).toBeLessThan(focusIndex);
  });

  it("minimal preset sets only root and sidebar titles", () => {
    const plan = planLayout({ ...getPreset("minimal"), editor: "vim" });
    const script = generateAppleScript(plan, "/tmp/proj");

    expect(script).toContain('perform action "set_surface_title:editor \u00B7 vim" on paneRoot');
    expect(script).toContain('perform action "set_surface_title:sidebar \u00B7 lazygit" on paneSidebar');
    // No right column panes
    expect(script).not.toContain("set_surface_title:editor" + '" on paneRightCol');
    expect(script).not.toContain("set_surface_title:shell" + '" on paneRight');
  });

  it("full preset sets titles for all panes", () => {
    const plan = planLayout({ ...getPreset("full"), editor: "vim" });
    const script = generateAppleScript(plan, "/tmp/proj");

    expect(script).toContain('perform action "set_surface_title:editor \u00B7 vim" on paneRoot');
    expect(script).toContain('perform action "set_surface_title:sidebar \u00B7 lazygit" on paneSidebar');
    expect(script).toContain('perform action "set_surface_title:editor \u00B7 vim" on paneRightCol');
    expect(script).toContain('perform action "set_surface_title:editor \u00B7 vim" on paneLeft2');
    expect(script).toContain('perform action "set_surface_title:shell" on paneRight2');
  });

  it("btop preset shows secondary editor in right column title", () => {
    const plan = planLayout(getPreset("btop"));
    const script = generateAppleScript(plan, "/tmp/proj");

    expect(script).toContain('perform action "set_surface_title:editor \u00B7 btop" on paneRightCol');
  });

  it("custom shell command appears in server title", () => {
    const plan = planLayout({ shell: "npm run dev" });
    const script = generateAppleScript(plan, "/tmp/proj");

    expect(script).toContain('perform action "set_surface_title:shell \u00B7 npm run dev" on paneRight2');
  });

  it("tab title uses basename of target directory", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/Users/me/code/my-app");

    expect(script).toContain('perform action "set_tab_title:my-app" on paneRoot');
  });

  it("escapes special characters in titles", () => {
    const plan = planLayout({ editor: 'vim "test"', sidebarCommand: "path\\to" });
    const script = generateAppleScript(plan, "/tmp/proj");

    expect(script).toContain('set_surface_title:editor \u00B7 vim \\"test\\"');
    expect(script).toContain('set_surface_title:sidebar \u00B7 path\\\\to');
  });

  it("empty sidebar command shows role only in title", () => {
    const plan = planLayout({ sidebarCommand: "" });
    const script = generateAppleScript(plan, "/tmp/proj");

    // Sidebar title should be just "sidebar" without " · "
    expect(script).toContain('perform action "set_surface_title:sidebar" on paneSidebar');
    expect(script).not.toContain('set_surface_title:sidebar \u00B7');
  });

  it("cli preset shell-only right column gets server title", () => {
    const plan = planLayout(getPreset("cli"));
    const script = generateAppleScript(plan, "/tmp/proj");

    expect(script).toContain('perform action "set_surface_title:shell" on paneRightCol');
  });

  // --- SUMMON_WORKSPACE marker ---

  it("always includes SUMMON_WORKSPACE=1 in surface config env vars", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/proj", null);
    expect(script).toContain('"SUMMON_WORKSPACE=1"');
    expect(script).toContain("set environment variables of cfg to");
  });

  // --- Starship config injection tests ---

  describe("starship config injection", () => {
    const configPath = "/Users/me/.config/summon/starship/tokyo-night.toml";

    it("no STARSHIP_CONFIG references when starshipConfigPath is omitted", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj");
      expect(script).not.toContain("STARSHIP_CONFIG");
    });

    it("no STARSHIP_CONFIG references when starshipConfigPath is null", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj", null);
      expect(script).not.toContain("STARSHIP_CONFIG");
    });

    it("sets environment variables on surface config", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj", configPath);
      expect(script).toContain(`set environment variables of cfg to {"SUMMON_WORKSPACE=1", "STARSHIP_CONFIG=${configPath}"}`);
    });

    it("root pane receives export STARSHIP_CONFIG before cd (non-new-window)", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj", configPath);
      const exportIdx = script.indexOf("export STARSHIP_CONFIG=");
      const cdIdx = script.indexOf("cd '/tmp/proj'");
      expect(exportIdx).toBeGreaterThan(-1);
      expect(cdIdx).toBeGreaterThan(-1);
      expect(exportIdx).toBeLessThan(cdIdx);
    });

    it("root pane receives export even in new-window mode (Cmd+N doesn't apply cfg)", () => {
      const plan = planLayout({ newWindow: true });
      const script = generateAppleScript(plan, "/tmp/proj", configPath);
      const exportIdx = script.indexOf("export STARSHIP_CONFIG=");
      expect(exportIdx).toBeGreaterThan(-1);
    });

    it("initial-input panes do NOT embed exports (env on surface config)", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj", configPath);
      // initial input should NOT contain export STARSHIP_CONFIG
      const lines = script.split("\n");
      const initialInputLines = lines.filter((l) => l.includes("set initial input of cfg to"));
      for (const line of initialInputLines) {
        expect(line).not.toContain("export STARSHIP_CONFIG");
      }
    });

    it("interactive shell panes do NOT receive export keystroke (inherit from cfg)", () => {
      const plan = planLayout(getPreset("cli"));
      const script = generateAppleScript(plan, "/tmp/proj", configPath);
      // paneRightCol is an interactive shell (no command)
      // It inherits env vars from surface config, no input text needed
      const lines = script.split("\n");
      const exportToShellPane = lines.some(
        (l) => l.includes("input text") && l.includes("export STARSHIP_CONFIG") && l.includes("paneRightCol"),
      );
      expect(exportToShellPane).toBe(false);
    });

    it("starshipConfigPath with spaces is properly escaped in surface config", () => {
      const pathWithSpaces = "/Users/me/my config/starship/tokyo night.toml";
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj", pathWithSpaces);
      expect(script).toContain("STARSHIP_CONFIG=");
      expect(script).toContain("my config/starship/tokyo night.toml");
    });

    it("starshipConfigPath with single quotes is properly escaped", () => {
      const pathWithQuote = "/Users/me/it's/starship.toml";
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj", pathWithQuote);
      expect(script).toContain("STARSHIP_CONFIG=");
      expect(script).toContain("starship.toml");
    });

    it("interactive shell panes receive clear even without starship config", () => {
      const plan = planLayout(getPreset("cli"));
      const script = generateAppleScript(plan, "/tmp/proj");
      // No starship config, but interactive shell pane should still get clear
      const lines = script.split("\n");
      const clearLine = lines.some(
        (l) => l.includes('input text "clear"') && l.includes("paneRightCol"),
      );
      expect(clearLine).toBe(true);
    });

    it("panes with initial input do not receive clear", () => {
      const plan = planLayout(getPreset("pair"));
      const script = generateAppleScript(plan, "/tmp/proj", configPath);
      // paneSidebar and paneRightCol have commands — they are NOT interactive
      // Only paneRight2 (plain shell) should get clear
      expect(script).not.toContain('input text "clear" to paneSidebar');
      expect(script).not.toContain('input text "clear" to paneRightCol');
      const lines = script.split("\n");
      const clearShell = lines.some(
        (l) => l.includes('input text "clear"') && l.includes("paneRight2"),
      );
      expect(clearShell).toBe(true);
    });

    it("all existing tests pass with starshipConfigPath omitted (backward compat)", () => {
      // Default call without starshipConfigPath should produce same structure
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/proj");
      expect(script).toContain('tell application "Ghostty"');
      expect(script).toContain("end tell");
      expect(script).not.toContain("STARSHIP_CONFIG");
    });
  });

  it("initial input ends with newline", () => {
    const plan = planLayout({ sidebarCommand: "lazygit" });
    const script = generateAppleScript(plan, "/tmp");

    // Every non-empty initial input must end with \\n so the command executes
    const initialInputLines = script.split("\n").filter(
      (l) => l.includes("set initial input of cfg to") && !l.includes('""'),
    );
    expect(initialInputLines.length).toBeGreaterThan(0);
    for (const line of initialInputLines) {
      expect(line).toMatch(/\\n"$/);
    }
  });

  it("initial input is shell-agnostic (no shell wrapping)", () => {
    const plan = planLayout({ sidebarCommand: "lazygit", shell: "npm run dev" });
    const script = generateAppleScript(plan, "/tmp");

    // No shell binary paths or shell flags should appear in the generated script
    expect(script).not.toContain("/bin/bash");
    expect(script).not.toContain("/bin/zsh");
    expect(script).not.toContain("-lic");
    expect(script).not.toContain("-lc");
  });

  describe("window management flags", () => {
    describe("new-window flag", () => {
      it("uses System Events Cmd+N when newWindow=true", () => {
        const plan = planLayout({ newWindow: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain('tell application "System Events"');
        expect(script).toContain('keystroke "n" using command down');
        expect(script).toContain("delay 0.5");
        expect(script).toContain("set win to front window");
        expect(script).not.toContain("make new window");
      });

      it("uses front window without new window when newWindow=false (default)", () => {
        const plan = planLayout();
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain("set win to front window");
        expect(script).not.toContain('keystroke "n" using command down');
      });

      it("verifies new-window creation via count of windows", () => {
        const plan = planLayout({ newWindow: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain("count of windows");
        expect(script).toContain('error "summon-newwindow-failed"');
        expect(script).toContain("set win to front window");
      });
    });

    describe("new-tab flag", () => {
      it("emits Cmd+T System Events keystroke when newTab=true", () => {
        const plan = planLayout({ newTab: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain('keystroke "t" using command down');
        expect(script).toContain("set paneRoot to terminal 1 of summonTab");
      });

      it("anchors new-tab to summonWin and verifies tab count", () => {
        const plan = planLayout({ newTab: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain("set summonWin to front window");
        expect(script).toContain("count of tabs of summonWin");
        expect(script).toContain('error "summon-newtab-failed"');
        expect(script).toContain("set frontmost to true");
        expect(script.match(/error "summon-newtab-failed"/g)).toHaveLength(2); // no new tab, or a new one that closed at once
      });

      it("does not emit summonWin anchor when newTab=false (default regression guard)", () => {
        const plan = planLayout();
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).not.toContain("set summonWin to front window");
        expect(script).not.toContain('error "summon-newtab-failed"');
      });

      it("does not emit Cmd+N when newTab=true", () => {
        const plan = planLayout({ newTab: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).not.toContain('keystroke "n" using command down');
      });

      it("does not bind paneRoot via selected tab of win when newTab=true", () => {
        const plan = planLayout({ newTab: true });
        const script = generateAppleScript(plan, "/tmp/test");
        // paneRoot must be bound via front window (not the `win` variable that
        // newWindow path uses) since newTab doesn't set `win`.
        expect(script).not.toContain("set paneRoot to terminal 1 of selected tab of win");
      });

      it("does not emit Cmd+T when newTab=false (default regression guard)", () => {
        const plan = planLayout();
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).not.toContain('keystroke "t" using command down');
      });

      it("throws when both newWindow and newTab are true", () => {
        expect(() => planLayout({ newWindow: true, newTab: true })).toThrow(
          "new-window and new-tab are both true in the config",
        );
      });
    });

    describe("fullscreen flag", () => {
      it("generates toggle_fullscreen when fullscreen=true", () => {
        const plan = planLayout({ fullscreen: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain('perform action "toggle_fullscreen" on paneRoot');
      });

      it("omits fullscreen action when fullscreen=false (default)", () => {
        const plan = planLayout();
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).not.toContain("toggle_fullscreen");
      });
    });

    describe("maximize flag", () => {
      it("generates toggle_maximize when maximize=true", () => {
        const plan = planLayout({ maximize: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain('perform action "toggle_maximize" on paneRoot');
      });

      it("skips maximize when fullscreen is also true", () => {
        const plan = planLayout({ fullscreen: true, maximize: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain("toggle_fullscreen");
        expect(script).not.toContain("toggle_maximize");
      });

      it("omits maximize action when maximize=false (default)", () => {
        const plan = planLayout();
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).not.toContain("toggle_maximize");
      });
    });

    describe("float flag", () => {
      it("generates toggle_window_float_on_top when float=true", () => {
        const plan = planLayout({ float: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain('perform action "toggle_window_float_on_top" on paneRoot');
      });

      it("combines with fullscreen", () => {
        const plan = planLayout({ fullscreen: true, float: true });
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).toContain("toggle_fullscreen");
        expect(script).toContain("toggle_window_float_on_top");
      });

      it("omits float action when float=false (default)", () => {
        const plan = planLayout();
        const script = generateAppleScript(plan, "/tmp/test");
        expect(script).not.toContain("toggle_window_float_on_top");
      });
    });
  });

  describe("user environment variables", () => {
    it("sets user env vars on surface config", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp", null,
        { NODE_ENV: "development", DEBUG: "true" });
      expect(script).toContain("NODE_ENV=development");
      expect(script).toContain("DEBUG=true");
      expect(script).toContain("set environment variables of cfg to");
    });

    it("merges user env vars with Starship env var", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp", "/path/starship.toml",
        { NODE_ENV: "development" });
      expect(script).toContain("STARSHIP_CONFIG=/path/starship.toml");
      expect(script).toContain("NODE_ENV=development");
    });

    it("sends shell-quoted export to root pane (non-new-window)", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp", null,
        { NODE_ENV: "development" });
      // Value should be shell-quoted
      expect(script).toContain("export NODE_ENV='development'");
    });

    it("shell-quotes env values with metacharacters", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp", null,
        { FOO: "bar; rm -rf /" });
      // Metacharacters should be safely quoted
      expect(script).toContain("export FOO='bar; rm -rf /'");
      expect(script).not.toContain('export FOO=bar; rm -rf /');
    });

    it("exports env vars to root pane in new-window mode (Cmd+N doesn't apply cfg)", () => {
      const plan = planLayout({ newWindow: true });
      const script = generateAppleScript(plan, "/tmp", null,
        { NODE_ENV: "development" });
      expect(script).toContain("export NODE_ENV=");
    });

    it("always includes SUMMON_WORKSPACE even when no user env vars configured", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp");
      expect(script).toContain('"SUMMON_WORKSPACE=1"');
      expect(script).not.toContain("NODE_ENV");
    });
  });

  describe("font-size flag", () => {
    it("sets font size on surface config when fontSize specified", () => {
      const plan = planLayout({ fontSize: 14 });
      const script = generateAppleScript(plan, "/tmp/test");
      expect(script).toContain("set font size of cfg to 14");
    });

    it("supports decimal font sizes", () => {
      const plan = planLayout({ fontSize: 13.5 });
      const script = generateAppleScript(plan, "/tmp/test");
      expect(script).toContain("set font size of cfg to 13.5");
    });

    it("omits font size when fontSize is null (default)", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp/test");
      expect(script).not.toContain("font size");
    });
  });

  // Review Z1: a window or tab of the user that came forward after the keystroke was taken for the new one: the panes were
  // built in it, and the rollback of a later error closed it.
  describe("the window or tab that the keystroke opened, not the one in front", () => {
    const block = (options: Parameters<typeof planLayout>[0], from: string, to: string): string[] => {
      const lines = generateAppleScript(planLayout(options), "/tmp").split("\n").map((line) => line.trim());
      expect(lines).toContain(from);
      return lines.slice(lines.indexOf(from), lines.indexOf(to, lines.indexOf(from)) + 1);
    };

    it("--new-window reads the window IDs first, and takes a window that was not among them", () => {
      expect(block({ newWindow: true }, "set summonWindowsBefore to -1", "end try")).toEqual([
        "set summonWindowsBefore to -1", "try", "set summonIdsBefore to id of every window", "set summonWindowsBefore to count of summonIdsBefore", "end try",
      ]);
      expect(block({ newWindow: true }, "set win to front window", "set paneRoot to terminal 1 of selected tab of win")).toEqual([
        "set win to front window",
        "if summonWindowsBefore is not -1 and summonIdsBefore contains (id of win as text) then",
        "set summonIdsNow to id of every window",
        "repeat with summonId in summonIdsNow",
        "if summonIdsBefore does not contain (summonId as text) then set win to window id (summonId as text)",
        "end repeat",
        'if summonIdsBefore contains (id of win as text) then error "summon-newwindow-failed"',
        "end if",
        'set summonRollback to ""',
        "try",
        'if summonWindowsBefore is not -1 and summonIdsBefore does not contain (id of win as text) then set summonRollback to "window:" & (id of win as text)',
        "end try",
        "try",
        "set paneRoot to terminal 1 of selected tab of win",
      ]);
    });

    it("--new-tab brings its window forward for the keystroke, and takes a tab that was not there", () => {
      expect(block({ newTab: true }, "set summonTabsBefore to -1", "end try")).toEqual([
        "set summonTabsBefore to -1", "try", "set summonIdsBefore to id of every tab of summonWin", "set summonTabsBefore to count of summonIdsBefore", "end try",
      ]);
      expect(block({ newTab: true }, "activate window summonWin", 'keystroke "t" using command down')).toEqual([
        "activate window summonWin", 'tell application "System Events"', 'tell process "Ghostty"', 'keystroke "t" using command down',
      ]);
      expect(block({ newTab: true }, "set summonTab to selected tab of summonWin", "set paneRoot to terminal 1 of summonTab")).toEqual([
        "set summonTab to selected tab of summonWin",
        "if summonTabsBefore is not -1 and summonIdsBefore contains (id of summonTab as text) then",
        "set summonIdsNow to id of every tab of summonWin",
        "repeat with summonId in summonIdsNow",
        "if summonIdsBefore does not contain (summonId as text) then set summonTab to tab id (summonId as text) of summonWin",
        "end repeat",
        'if summonIdsBefore contains (id of summonTab as text) then error "summon-newtab-failed"',
        "end if",
        'set summonRollback to ""',
        "try",
        'if summonTabsBefore is not -1 and summonIdsBefore does not contain (id of summonTab as text) then set summonRollback to "tab:" & (id of summonTab as text)',
        "end try",
        "try",
        "set paneRoot to terminal 1 of summonTab",
      ]);
    });

    it("the default mode opens nothing and asks nothing of this", () => {
      expect(generateAppleScript(planLayout(), "/tmp")).not.toMatch(/summonIds|activate window/);
      expect(generateAppleScript(planLayout({ newWindow: true }), "/tmp")).not.toContain("activate window");
    });
  });

  describe("launchTab (sessions-tabs F1)", () => {
    const IDS = [1, 2, 3].map((n) => `AAAAAAAA-0000-4000-8000-00000000000${n}`);
    const tree = buildTreePlan({ type: "pane", name: "main", command: "vim" }, { launchTab: { panes: IDS, clean: true } });
    it.each([
      ["traditional", "paneRoot", () => generateAppleScript(planLayout({ launchTab: { panes: IDS, clean: true }, autoResize: false }), "/tmp")],
      ["tree", "pane_main", () => generateTreeAppleScript(tree, "/tmp")],
    ])("a %s launch checks the counted tab first, closes only its other panes and never reads the selection", (_name, root, generate) => {
      const lines = generate().split("\n").map((line) => line.trim());
      const at = (line: string): number => {
        expect(lines).toContain(line);
        return lines.indexOf(line);
      };
      expect(at(`set summonPanes to {"${IDS[0]}", "${IDS[1]}", "${IDS[2]}"}`)).toBeLessThan(at('if not summonTabFound then error "summon-tab-changed"'));
      expect(at('if not summonTabFound then error "summon-tab-changed"')).toBeLessThan(at(`close terminal id "${IDS[2]}"`));
      expect(lines.filter((line) => line.startsWith("close "))).toEqual([`close terminal id "${IDS[2]}"`, `close terminal id "${IDS[1]}"`]);
      expect(at(`close terminal id "${IDS[1]}"`)).toBeLessThan(at(`set ${root} to terminal id "${IDS[0]}"`));
      expect(lines.findIndex((line) => line.startsWith("input text"))).toBeGreaterThan(at(`set ${root} to terminal id "${IDS[0]}"`));
      expect(lines.filter((line) => /selected tab|front window/.test(line))).toEqual([]);
    });

    // Found in the release gate: `repeat with t in tabs of w` holds "item 2 of every tab of item 1 of every window", so a
    // window that came forward during the search failed the launch (-1719). One question is answered from one state.
    it.each([[true, "is equal to"], [false, "contains"]])("asks for the panes of every tab in one question, never by position (clean: %s)", (clean, match) => {
      const lines = generateAppleScript(planLayout({ launchTab: { panes: IDS, clean }, autoResize: false }), "/tmp").split("\n").map((line) => line.trim());
      const search = lines.slice(lines.indexOf("set summonTabFound to false"), lines.indexOf('if not summonTabFound then error "summon-tab-changed"'));
      expect(search).toEqual([
        "set summonTabFound to false",
        "set summonTabs to id of every terminal of every tab of every window",
        "repeat with summonWindow in summonTabs",
        "repeat with summonTab in summonWindow",
        "set liveIds to contents of summonTab",
        `if liveIds ${match} summonPanes then set summonTabFound to true`,
        "end repeat",
        "end repeat",
      ]);
      expect(lines.filter((line) => /\b(in|of) (windows|tabs)\b/.test(line))).toEqual([]);
    });

    it("the tab comes forward before auto-resize measures the front window", () => {
      const lines = generateAppleScript(planLayout({ launchTab: { panes: IDS, clean: false }, autoResize: true }), "/tmp").split("\n").map((line) => line.trim());
      const measured = lines.findIndex((line) => line.includes("System Events"));
      expect(measured).toBeGreaterThan(-1);
      expect(lines.indexOf("focus paneRoot")).toBeGreaterThan(lines.indexOf(`set paneRoot to terminal id "${IDS[0]}"`));
      expect(lines.indexOf("focus paneRoot")).toBeLessThan(measured);
    });

    it("a tab with one pane is checked too, and nothing is closed", () => {
      const script = generateAppleScript(planLayout({ launchTab: { panes: IDS.slice(0, 1), clean: true } }), "/tmp");
      expect(script).toContain('error "summon-tab-changed"');
      expect(script).not.toMatch(/^\s*close /m);
    });

    it("without clean, only the first pane must still be there, and nothing is closed", () => {
      const lines = generateAppleScript(planLayout({ launchTab: { panes: IDS, clean: false }, autoResize: false }), "/tmp").split("\n").map((line) => line.trim());
      expect(lines).toContain(`set summonPanes to {"${IDS[0]}"}`);
      expect(lines).toContain("if liveIds contains summonPanes then set summonTabFound to true");
      expect(lines).toContain(`set paneRoot to terminal id "${IDS[0]}"`);
      expect(lines.filter((line) => /^close |selected tab|front window/.test(line))).toEqual([]);
    });

    it.each([{ newTab: true }, { newWindow: true }])("%o opens its own place and leaves the counted panes alone", (placement) => {
      const script = generateAppleScript(planLayout({ launchTab: { panes: IDS, clean: true }, ...placement }), "/tmp");
      expect(script).not.toContain(IDS[0]);
      expect(script).not.toMatch(/^\s*close /m);
    });
  });

  describe("cleanRestoredPanes", () => {
    it("emits close-prelude when cleanRestoredPanes=true", () => {
      const plan = planLayout({ cleanRestoredPanes: true });
      const script = generateAppleScript(plan, "/tmp");
      expect(script).toContain("-- Clear restored panes from previous Ghostty session");
      expect(script).toContain("set targetTab to selected tab of front window");
      expect(script).toContain("repeat while (count of terminals of targetTab) > 1");
      expect(script).toContain("close last terminal of targetTab");
      expect(script).toContain("end repeat");
    });

    it("omits close-prelude when cleanRestoredPanes=false (default)", () => {
      const plan = planLayout({ cleanRestoredPanes: false });
      const script = generateAppleScript(plan, "/tmp");
      expect(script).not.toContain("Clear restored panes");
      expect(script).not.toContain("close last terminal");
    });

    it("omits close-prelude by default (no flag)", () => {
      const plan = planLayout();
      const script = generateAppleScript(plan, "/tmp");
      expect(script).not.toContain("close last terminal");
    });

    it("omits close-prelude when newWindow=true to avoid closing unrelated windows (BE-L2 #496)", () => {
      // When --new-window is used, summon opens a brand-new Ghostty window via Cmd+N.
      // Running the close prelude would close panes in the PREVIOUS front window, which
      // belongs to an unrelated session. The fix: never emit the close prelude when
      // newWindow=true — there are no stale panes to clean in a fresh window.
      const plan = planLayout({ cleanRestoredPanes: true, newWindow: true });
      const script = generateAppleScript(plan, "/tmp");
      expect(script).not.toContain("close last terminal");
      expect(script).not.toContain("Clear restored panes");
      // New-window keystroke should still be present
      expect(script).toContain('keystroke "n" using command down');
    });

    it("still emits close-prelude when cleanRestoredPanes=true and newWindow=false (default)", () => {
      // In the default mode (no --new-window), summon reuses the front tab.
      // Closing stale panes is safe because the front tab IS the target.
      const plan = planLayout({ cleanRestoredPanes: true, newWindow: false });
      const script = generateAppleScript(plan, "/tmp");
      expect(script).toContain("-- Clear restored panes from previous Ghostty session");
      expect(script).toContain("set targetTab to selected tab of front window");
      expect(script).toContain("close last terminal of targetTab");
    });
  });

});

describe("generateTreeAppleScript", () => {
  function makePlan(tree: LayoutNode, overrides?: Partial<TreeLayoutPlan>): TreeLayoutPlan {
    // Default focusPane to the first leaf name
    const defaultFocus = (function getFirst(n: LayoutNode): string {
      return n.type === "pane" ? n.name : getFirst(n.first);
    })(tree);
    return {
      tree,
      leaves: collectLeaves(tree),
      focusPane: defaultFocus,
      autoResize: false,
      editorSize: 75,
      fontSize: null,
      newWindow: false,
      newTab: false,
      fullscreen: false,
      maximize: false,
      float: false,
      cleanRestoredPanes: false,
      ...overrides,
    };
  }

  // --- Structure Tests ---

  it("single pane — no splits, root pane gets command", () => {
    const plan = makePlan({ type: "pane", name: "editor", command: "claude" });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('tell application "Ghostty"');
    expect(script).toContain("end tell");
    // No splits
    expect(script).not.toContain("direction right");
    expect(script).not.toContain("direction down");
    // Root pane gets command via input text
    expect(script).toContain('input text "claude" to pane_editor');
  });

  it("two panes right split — a | b", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: { type: "pane", name: "editor", command: "claude" },
      second: { type: "pane", name: "sidebar", command: "lazygit" },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // 1 right split
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    expect(rightSplits).toBe(1);
    expect(script).not.toContain("direction down");

    // Split creates pane_sidebar from pane_editor
    expect(script).toContain("set pane_sidebar to split pane_editor direction right");
    // Root pane gets command via input text
    expect(script).toContain('input text "claude" to pane_editor');
  });

  it("two panes down split — a / b", () => {
    const plan = makePlan({
      type: "split", direction: "down",
      first: { type: "pane", name: "main", command: "claude" },
      second: { type: "pane", name: "server", command: "npm run dev" },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // 1 down split
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(downSplits).toBe(1);
    expect(script).not.toContain("direction right");

    expect(script).toContain("set pane_server to split pane_main direction down");
  });

  it("three panes — a | (b / c)", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: { type: "pane", name: "editor", command: "claude" },
      second: {
        type: "split", direction: "down",
        first: { type: "pane", name: "git", command: "lazygit" },
        second: { type: "pane", name: "server", command: "npm run dev" },
      },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // 1 right + 1 down
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(rightSplits).toBe(1);
    expect(downSplits).toBe(1);

    // Right split creates pane_git (first leaf of second child)
    expect(script).toContain("set pane_git to split pane_editor direction right");
    // Down split creates pane_server from pane_git
    expect(script).toContain("set pane_server to split pane_git direction down");
  });

  it("four panes grid — (a / b) | (c / d)", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: {
        type: "split", direction: "down",
        first: { type: "pane", name: "a", command: "cmd-a" },
        second: { type: "pane", name: "b", command: "cmd-b" },
      },
      second: {
        type: "split", direction: "down",
        first: { type: "pane", name: "c", command: "cmd-c" },
        second: { type: "pane", name: "d", command: "cmd-d" },
      },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // 1 right + 2 down
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(rightSplits).toBe(1);
    expect(downSplits).toBe(2);

    expect(script).toContain("pane_a");
    expect(script).toContain("pane_b");
    expect(script).toContain("pane_c");
    expect(script).toContain("pane_d");
  });

  it("deep nesting — (a / b / c) | (d / e)", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: {
        type: "split", direction: "down",
        first: { type: "pane", name: "a", command: "cmd-a" },
        second: {
          type: "split", direction: "down",
          first: { type: "pane", name: "b", command: "cmd-b" },
          second: { type: "pane", name: "c", command: "cmd-c" },
        },
      },
      second: {
        type: "split", direction: "down",
        first: { type: "pane", name: "d", command: "cmd-d" },
        second: { type: "pane", name: "e", command: "cmd-e" },
      },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // 1 right + 3 down
    const rightSplits = (script.match(/direction right/g) ?? []).length;
    const downSplits = (script.match(/direction down/g) ?? []).length;
    expect(rightSplits).toBe(1);
    expect(downSplits).toBe(3);
  });

  // --- Feature Tests ---

  it("auto-resize with editorSize > 50", () => {
    const plan = makePlan(
      {
        type: "split", direction: "right",
        first: { type: "pane", name: "editor", command: "claude" },
        second: { type: "pane", name: "sidebar", command: "lazygit" },
      },
      { autoResize: true, editorSize: 75 },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain("-- Resize editor/sidebar split");
    expect(script).toContain('tell application "System Events"');
    expect(script).toContain("set resizeAmount to round (windowWidth * 0.25)");
    expect(script).toContain("perform action resizeAction on pane_editor");
  });

  it("no auto-resize when disabled", () => {
    const plan = makePlan(
      {
        type: "split", direction: "right",
        first: { type: "pane", name: "editor", command: "claude" },
        second: { type: "pane", name: "sidebar", command: "lazygit" },
      },
      { autoResize: false, editorSize: 75 },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).not.toContain("resize_split");
    expect(script).not.toContain("System Events");
  });

  it("new window mode", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { newWindow: true },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('keystroke "n" using command down');
    expect(script).toContain("set win to front window");
    expect(script).not.toContain("make new window");
  });

  describe("new-tab flag (tree generator)", () => {
    const newTabScript = generateTreeAppleScript(
      makePlan({ type: "pane", name: "editor", command: "claude" }, { newTab: true }),
      "/tmp/project",
    );

    it("emits Cmd+T keystroke", () => {
      expect(newTabScript).toContain('keystroke "t" using command down');
      expect(newTabScript).toContain("set pane_editor to terminal 1 of summonTab");
    });

    it("anchors to summonWin and verifies tab count", () => {
      expect(newTabScript).toContain("set summonWin to front window");
      expect(newTabScript).toContain("count of tabs of summonWin");
      expect(newTabScript).toContain('error "summon-newtab-failed"');
    });

    it("does not emit Cmd+N", () => {
      expect(newTabScript).not.toContain('keystroke "n" using command down');
    });

    it("does not bind root pane via selected tab of win", () => {
      expect(newTabScript).not.toContain("set pane_editor to terminal 1 of selected tab of win");
    });
  });

  it("new window mode verifies creation via count of windows (tree generator)", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { newWindow: true },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain("count of windows");
    expect(script).toContain('error "summon-newwindow-failed"');
    expect(script).toContain("set win to front window");
  });

  it("new tab mode does not emit Cmd+T when newTab=false (regression guard)", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).not.toContain('keystroke "t" using command down');
  });

  it("throws when both newWindow and newTab are true in buildTreePlan", () => {
    const tree: LayoutNode = { type: "pane", name: "editor", command: "claude" };
    expect(() => buildTreePlan(tree, { newWindow: true, newTab: true })).toThrow(
      "new-window and new-tab are both true in the config",
    );
  });

  it("fullscreen mode", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { fullscreen: true },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('perform action "toggle_fullscreen" on pane_editor');
  });

  it("maximize mode", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { maximize: true },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('perform action "toggle_maximize" on pane_editor');
  });

  it("float mode", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { float: true },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('perform action "toggle_window_float_on_top" on pane_editor');
  });

  it("font size", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { fontSize: 14 },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain("set font size of cfg to 14");
  });

  it("always includes SUMMON_WORKSPACE=1 in surface config env vars", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('"SUMMON_WORKSPACE=1"');
    expect(script).toContain("set environment variables of cfg to");
  });

  it("env vars on surface config", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project", null,
      { NODE_ENV: "development", DEBUG: "true" });

    expect(script).toContain("set environment variables of cfg to");
    expect(script).toContain("NODE_ENV=development");
    expect(script).toContain("DEBUG=true");
  });

  it("per-pane cwd: config pane uses resolved cwd", () => {
    const tree: LayoutNode = {
      type: "split",
      direction: "right",
      first: { type: "pane", name: "editor", command: "vim", cwd: "./frontend" },
      second: { type: "pane", name: "backend", command: "npm run dev", cwd: "./api" },
    };
    const plan = makePlan(tree);
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // Non-root pane (backend) should have resolved cwd
    expect(script).toContain("/tmp/project/api");
    // Root pane (editor) should cd to resolved cwd
    expect(script).toContain("/tmp/project/frontend");
  });

  it("per-pane cwd: missing cwd defaults to targetDir", () => {
    const tree: LayoutNode = {
      type: "split",
      direction: "right",
      first: { type: "pane", name: "editor", command: "vim" },
      second: { type: "pane", name: "backend", command: "npm run dev" },
    };
    const plan = makePlan(tree);
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // Both panes should use targetDir (no custom cwd)
    expect(script).toContain("cd '/tmp/project'");
    expect(script).not.toContain("/tmp/project/api");
  });

  it("per-pane cwd: relative cwd resolved against targetDir", () => {
    const tree: LayoutNode = {
      type: "pane",
      name: "editor",
      command: "vim",
      cwd: "../other",
    };
    const plan = makePlan(tree);
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // Relative cwd should resolve against targetDir
    expect(script).toContain("/tmp/other");
  });

  it("env exports for root pane in non-new-window mode", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project", null,
      { NODE_ENV: "development" });

    // Root pane should get export command via input text
    expect(script).toContain("export NODE_ENV='development'");
  });

  it("env exports for root pane in new-window mode", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
      { newWindow: true },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project", null,
      { NODE_ENV: "development" });

    // Root pane gets env exports via input text (keystroke new window doesn't carry cfg)
    expect(script).toContain("export NODE_ENV='development'");
  });

  it("pane titles with name and command", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: { type: "pane", name: "editor", command: "claude" },
      second: { type: "pane", name: "sidebar", command: "lazygit" },
    });
    const script = generateTreeAppleScript(plan, "/tmp/myproject");

    expect(script).toContain('perform action "set_surface_title:editor \u00B7 claude" on pane_editor');
    expect(script).toContain('perform action "set_surface_title:sidebar \u00B7 lazygit" on pane_sidebar');
    // Tab title uses basename
    expect(script).toContain('perform action "set_tab_title:myproject" on pane_editor');
  });

  it("hyphenated pane names use underscores in AppleScript variables", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: { type: "pane", name: "my-editor", command: "claude" },
      second: { type: "pane", name: "my-sidebar", command: "lazygit" },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // AppleScript variable uses underscore
    expect(script).toContain("pane_my_editor");
    expect(script).toContain("pane_my_sidebar");
    // But title uses the original name
    expect(script).toContain("set_surface_title:my-editor");
    expect(script).toContain("set_surface_title:my-sidebar");
  });

  it("pane with empty command — title shows name only", () => {
    const plan = makePlan(
      { type: "pane", name: "shell", command: "" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('perform action "set_surface_title:shell" on pane_shell');
    expect(script).not.toContain("set_surface_title:shell \u00B7");
  });

  it("non-root pane command uses initial input", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: { type: "pane", name: "editor", command: "claude" },
      second: { type: "pane", name: "sidebar", command: "lazygit" },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // The sidebar's command should be set on cfg via initial input before the split
    expect(script).toContain('set initial input of cfg to "lazygit\\n"');
  });

  it("empty command on second child clears initial input", () => {
    const plan = makePlan({
      type: "split", direction: "right",
      first: { type: "pane", name: "editor", command: "claude" },
      second: { type: "pane", name: "shell", command: "" },
    });
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // Empty command → clearInitialInput
    const lines = script.split("\n");
    const clearIdx = lines.findIndex((l) => l.includes('set initial input of cfg to ""'));
    const splitIdx = lines.findIndex((l) => l.includes("pane_shell to split"));
    expect(clearIdx).toBeGreaterThan(-1);
    expect(splitIdx).toBeGreaterThan(-1);
    expect(clearIdx).toBeLessThan(splitIdx);
  });

  it("root pane cd appears before root pane command", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/Users/me/code/myapp");

    const cdIdx = script.indexOf("input text \"cd '/Users/me/code/myapp'\" to pane_editor");
    const cmdIdx = script.indexOf('input text "claude" to pane_editor');
    expect(cdIdx).toBeGreaterThan(-1);
    expect(cmdIdx).toBeGreaterThan(-1);
    expect(cdIdx).toBeLessThan(cmdIdx);
  });

  it("focus is set on root pane", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain("focus pane_editor");
  });

  it("front window used when not new window", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain("set win to front window");
    expect(script).not.toContain("make new window");
  });

  it("starship config path sets environment variable", () => {
    const plan = makePlan(
      { type: "pane", name: "editor", command: "claude" },
    );
    const configPath = "/Users/me/.config/summon/starship/tokyo-night.toml";
    const script = generateTreeAppleScript(plan, "/tmp/project", configPath);

    expect(script).toContain(`STARSHIP_CONFIG=${configPath}`);
    expect(script).toContain("set environment variables of cfg to");
  });

  it("preserves multi-argument root pane command text", () => {
    const plan = makePlan(
      { type: "pane", name: "server", command: "npm run dev" },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    expect(script).toContain('input text "npm run dev" to pane_server');
  });

  it("auto-resize only applies to first root-level right-split", () => {
    // The outermost split is right, so resize should apply
    const plan = makePlan(
      {
        type: "split", direction: "down",
        first: { type: "pane", name: "a", command: "cmd-a" },
        second: { type: "pane", name: "b", command: "cmd-b" },
      },
      { autoResize: true, editorSize: 75 },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // Root split is down, not right — no resize
    expect(script).not.toContain("resize_split");
  });

  it("resize appears after the first right-split", () => {
    const plan = makePlan(
      {
        type: "split", direction: "right",
        first: { type: "pane", name: "editor", command: "claude" },
        second: {
          type: "split", direction: "down",
          first: { type: "pane", name: "git", command: "lazygit" },
          second: { type: "pane", name: "server", command: "npm run dev" },
        },
      },
      { autoResize: true, editorSize: 75 },
    );
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // Resize should appear after the first right-split
    const splitIdx = script.indexOf("direction right");
    const resizeIdx = script.indexOf("perform action resizeAction");
    expect(splitIdx).toBeGreaterThan(-1);
    expect(resizeIdx).toBeGreaterThan(-1);
    expect(resizeIdx).toBeGreaterThan(splitIdx);
  });

  it("per-pane cwd updates initial working directory before split", () => {
    const tree: LayoutNode = {
      type: "split",
      direction: "right",
      first: { type: "pane", name: "editor", command: "vim" },
      second: { type: "pane", name: "backend", command: "npm run dev", cwd: "./api" },
    };
    const plan = makePlan(tree);
    const script = generateTreeAppleScript(plan, "/tmp/project");

    // The working directory should be updated before the split
    const lines = script.split("\n");
    const cwdIdx = lines.findIndex((l) => l.includes('set initial working directory of cfg to "/tmp/project/api"'));
    const splitIdx = lines.findIndex((l) => l.includes("pane_backend to split"));
    expect(cwdIdx).toBeGreaterThan(-1);
    expect(splitIdx).toBeGreaterThan(-1);
    expect(cwdIdx).toBeLessThan(splitIdx);
  });

  describe("cleanRestoredPanes", () => {
    const singlePane: LayoutNode = { type: "pane", name: "editor", command: "vim" };

    it("emits close-prelude in tree generator when cleanRestoredPanes=true", () => {
      const plan = makePlan(singlePane, { cleanRestoredPanes: true });
      const script = generateTreeAppleScript(plan, "/tmp/project");
      expect(script).toContain("close last terminal of targetTab");
      expect(script).toContain("repeat while (count of terminals of targetTab) > 1");
    });

    it("omits close-prelude in tree generator when cleanRestoredPanes=false", () => {
      const plan = makePlan(singlePane, { cleanRestoredPanes: false });
      const script = generateTreeAppleScript(plan, "/tmp/project");
      expect(script).not.toContain("close last terminal");
    });

    it("omits close-prelude in tree generator when newWindow=true even if cleanRestoredPanes=true (BE-L2 #496)", () => {
      // --new-window opens a fresh Ghostty window; there are no stale panes to clean.
      // Running the prelude would close panes in the previous (unrelated) front window.
      const plan = makePlan(singlePane, { cleanRestoredPanes: true, newWindow: true });
      const script = generateTreeAppleScript(plan, "/tmp/project");
      expect(script).not.toContain("close last terminal");
      expect(script).not.toContain("Clear restored panes");
      // New-window keystroke should still appear
      expect(script).toContain('keystroke "n" using command down');
    });

    it("buildTreePlan defaults cleanRestoredPanes to false", () => {
      const plan = buildTreePlan(singlePane, {});
      expect(plan.cleanRestoredPanes).toBe(false);
    });

    it("buildTreePlan propagates cleanRestoredPanes=true", () => {
      const plan = buildTreePlan(singlePane, { cleanRestoredPanes: true });
      expect(plan.cleanRestoredPanes).toBe(true);
    });
  });
});

describe("tab title", () => {
  it("generateAppleScript includes project name in tab title when provided", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/test", null, undefined, "myapp", LAUNCH_ID);
    expect(script).toContain("set_tab_title:[myapp]");
  });

  it("generateAppleScript falls back to directory basename when no projectName", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/test");
    expect(script).toContain("set_tab_title:test");
  });

  it("generateTreeAppleScript includes project name in tab title", () => {
    const tree: LayoutNode = {
      type: "split",
      direction: "right",
      first: { type: "pane", name: "a", command: "vim" },
      second: { type: "pane", name: "b", command: "bash" },
    };
    const leaves = collectLeaves(tree);
    const plan: TreeLayoutPlan = {
      tree,
      leaves,
      focusPane: "a",
      autoResize: false,
      editorSize: 75,
      fontSize: null,
      newWindow: false,
      newTab: false,
      fullscreen: false,
      maximize: false,
      float: false,
      cleanRestoredPanes: false,
    };
    const script = generateTreeAppleScript(plan, "/tmp/test", null, undefined, "myproject", LAUNCH_ID);
    expect(script).toContain("set_tab_title:[myproject]");
  });

  it("sets SUMMON_TAB_TITLE env var when projectName provided", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/test", null, undefined, "myapp", LAUNCH_ID);
    expect(script).toContain("SUMMON_TAB_TITLE=myapp");
  });

  it("does not set SUMMON_TAB_TITLE when no projectName", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/test");
    expect(script).not.toContain("SUMMON_TAB_TITLE");
  });
});

/** The text typed into a pane: every `input text` payload sent to `pane`, AppleScript escaping undone. */
function typedInto(script: string, pane: string): string[] {
  const typed: string[] = [];
  for (const line of script.split("\n")) {
    const match = /^\s*input text "(.*)" to (\S+)$/.exec(line);
    if (match && match[2] === pane) typed.push(match[1]!.replace(/\\(["\\])/g, "$1"));
  }
  return typed;
}

function twoPaneTree(): TreeLayoutPlan {
  const tree: LayoutNode = {
    type: "split",
    direction: "right",
    first: { type: "pane", name: "a", command: "vim" },
    second: { type: "pane", name: "b", command: "bash" },
  };
  return {
    tree,
    leaves: collectLeaves(tree),
    focusPane: "a",
    autoResize: false,
    editorSize: 75,
    fontSize: null,
    newWindow: false,
    newTab: false,
    fullscreen: false,
    maximize: false,
    float: false,
    cleanRestoredPanes: false,
  };
}

describe("root pane setup of a tracked launch (SE-M2)", () => {
  const ENV = { API_TOKEN: "s3cr3t-value", QUOTED: `it's "x" \\ $y` };

  it("types one fixed line that sources the per-launch setup script, then cd and clear", () => {
    const script = generateAppleScript(planLayout(), "/tmp/test", "/tmp/star.toml", ENV, "myapp", LAUNCH_ID, "/bin/zsh");
    expect(typedInto(script, "paneRoot")).toEqual([rootSetupLine("myapp", LAUNCH_ID), "cd '/tmp/test'", "clear"]);
    const path = launchArtifactPaths("myapp", LAUNCH_ID).setup;
    expect(rootSetupLine("myapp", LAUNCH_ID)).toBe(` [ -r '${path}' ] && . '${path}'`);
  });

  it("never types an environment value, the bootstrap, the trap or the on-stop hook into any pane", () => {
    for (const script of [
      generateAppleScript(planLayout({ newWindow: true }), "/tmp/test", "/tmp/star.toml", ENV, "myapp", LAUNCH_ID, "/bin/zsh"),
      generateTreeAppleScript(twoPaneTree(), "/tmp/test", "/tmp/star.toml", ENV, "myapp", LAUNCH_ID, "/bin/zsh"),
    ]) {
      const typed = script.split("\n").filter((line) => line.includes("input text") || line.includes("initial input")).join("\n");
      for (const forbidden of ["s3cr3t-value", "QUOTED", "export ", "STARSHIP_CONFIG", "__summon_cleanup", "echo bye", "printf"]) {
        expect(typed).not.toContain(forbidden);
      }
    }
  });

  it("the tree root pane sources its setup before its cd and command", () => {
    const script = generateTreeAppleScript(twoPaneTree(), "/tmp/test", null, ENV, "myproject", LAUNCH_ID, "/bin/zsh");
    const rootVar = script.match(/set (\S+) to terminal 1 of selected tab of win/)![1]!;
    expect(typedInto(script, rootVar)).toEqual([rootSetupLine("myproject", LAUNCH_ID), "cd '/tmp/test'", "clear", "vim"]);
  });

  it("an untracked script (no project) keeps typing its exports and has no setup line or trap", () => {
    const script = generateAppleScript(planLayout(), "/tmp/test", null, { NODE_ENV: "dev" }, undefined, undefined, "/bin/zsh");
    expect(typedInto(script, "paneRoot")).toEqual(["export SUMMON_WORKSPACE='1'", "export NODE_ENV='dev'", "cd '/tmp/test'", "clear"]);
    expect(script).not.toContain("__summon_cleanup");
    expect(script).not.toContain(".setup");
  });

  it("requires a launchId when projectName is provided", () => {
    expect(() => generateAppleScript(planLayout(), "/tmp/test", null, undefined, "myapp")).toThrow("launchId is required");
  });

  it("quotes the setup path whatever the project name holds", () => {
    for (const projectName of ['my"app', "my`app`", "my$app", "my\\app", "it's"]) {
      const script = generateAppleScript(planLayout(), "/tmp/p", null, undefined, projectName, LAUNCH_ID, "/bin/zsh");
      expect(typedInto(script, "paneRoot")[0]).toBe(rootSetupLine(projectName, LAUNCH_ID));
      expect(script).toContain(`input text "${escapeAppleScript(rootSetupLine(projectName, LAUNCH_ID))}" to paneRoot`);
    }
  });

  it("quotes a target directory holding a double quote in the typed cd", () => {
    const script = generateAppleScript(planLayout(), '/tmp/a"b', null, undefined, "proj", LAUNCH_ID, "/bin/zsh");
    expect(script).toContain(`input text "cd '/tmp/a\\"b'" to paneRoot`);
  });
});

describe("login shell form of the typed lines (BE-M3)", () => {
  const FISH = "/opt/homebrew/bin/fish";

  it("bash and zsh produce the same script, the one the default SHELL gives", () => {
    vi.stubEnv("SHELL", "/bin/zsh");
    try {
      const cases: Array<(shell?: string) => string> = [
        (shell) => generateAppleScript(planLayout(getPreset("full")), "/tmp/my dir", "/tmp/star.toml", { A: "b" }, "myapp", LAUNCH_ID, shell),
        (shell) => generateAppleScript(planLayout(), "/tmp/it's here!\\x", null, { A: "b\\c" }, undefined, undefined, shell),
        (shell) => generateTreeAppleScript(twoPaneTree(), "/tmp/test", null, undefined, "myapp", LAUNCH_ID, shell),
      ];
      for (const make of cases) {
        expect(make("/bin/bash")).toBe(make("/bin/zsh"));
        expect(make(undefined)).toBe(make("/bin/zsh"));
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a fish login shell gets `source` and fish quoting in the typed lines (generated text only; fish is not run here)", () => {
    const script = generateAppleScript(planLayout(), "/tmp/a\\b c", null, undefined, "myapp", LAUNCH_ID, FISH);
    expect(typedInto(script, "paneRoot")).toEqual([rootSetupLine("myapp", LAUNCH_ID, true), "cd '/tmp/a\\\\b c'", "clear"]);
    expect(rootSetupLine("myapp", LAUNCH_ID, true).startsWith(" test -r '")).toBe(true);
    expect(rootSetupLine("myapp", LAUNCH_ID, true)).toContain("; and source '");
  });

  it("an untracked fish script types `set -gx` exports", () => {
    const script = generateAppleScript(planLayout(), "/tmp/test", null, { NODE_ENV: "dev" }, undefined, undefined, FISH);
    expect(typedInto(script, "paneRoot").slice(0, 2)).toEqual(["set -gx SUMMON_WORKSPACE '1'", "set -gx NODE_ENV 'dev'"]);
  });

  it("follows $SHELL by default, like the Rex path", () => {
    vi.stubEnv("SHELL", FISH);
    try {
      // resolveLoginShell falls back to zsh for a SHELL that does not exist; this Mac may not have fish.
      const expected = resolveLoginShell().endsWith("/fish");
      const script = generateAppleScript(planLayout(), "/tmp/test", null, undefined, "myapp", LAUNCH_ID);
      expect(typedInto(script, "paneRoot")[0]).toBe(rootSetupLine("myapp", LAUNCH_ID, expected));
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("generateFocusScript", () => {
  it("generates exact UUID targeting and validates the input", () => {
    const id="00000000-0000-4000-8000-000000000001";
    const script = generateFocusScript(id);
    expect(script).toContain('tell application "Ghostty"');
    expect(script).toContain(id);
    expect(script).toContain("focused terminal");
    expect(()=>generateFocusScript('[my "app]')).toThrow("identity");
  });
});

// AR-L5 options object overload has been removed (AR-M2 #373) — the half-finished
// refactor was dead code; all callers in launcher.ts use the positional form.

// --- PE-L4 (removed): tab-title escapeAppleScript was previously memoized with module-global
// state (_tabTitleEscapeCache). The cache has been removed (fixes BE-H2 + BE-L2) — script.ts
// now calls escapeAppleScript(title) directly on each invocation to preserve the pure-function
// architecture invariant documented in CLAUDE.md.

describe("escapeTabTitle — no module-global mutable state (BE-H2, BE-L2)", () => {
  it("repeated generateAppleScript calls with the same tab title produce identical output (cache not needed)", () => {
    const plan = planLayout(getPreset("full"));
    const script1 = generateAppleScript(plan, "/tmp/proj", null, undefined, "stable-title", LAUNCH_ID);
    const script2 = generateAppleScript(plan, "/tmp/proj", null, undefined, "stable-title", LAUNCH_ID);
    // Pure function: same inputs → same outputs, no state required
    expect(script1).toBe(script2);
    expect(script1).toContain("set_tab_title:[stable-title]");
  });

  it("tab title is correctly escaped on each call without caching", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/proj", null, undefined, 'my"app', LAUNCH_ID);
    // projectName wraps in brackets: [my"app] → escapeAppleScript → [my\"app]
    expect(script).toContain('set_tab_title:[my\\"app]');
  });
});

// --- SE-S1: fuzz test for escapeAppleScript ---

describe("escapeAppleScript — fuzz / property tests (SE-S1)", () => {
  // Helper: check that the output of escapeAppleScript never contains an
  // unescaped double-quote (i.e. a " not preceded by \)
  function hasUnescapedDoubleQuote(s: string): boolean {
    // Walk the string; a " is unescaped if the number of immediately preceding
    // backslashes is even (0, 2, 4, …)
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '"') {
        let backslashes = 0;
        let j = i - 1;
        while (j >= 0 && s[j] === "\\") { backslashes++; j--; }
        if (backslashes % 2 === 0) return true;
      }
    }
    return false;
  }

  const edgeCases: Array<[string, string]> = [
    ["empty string", ""],
    ["plain ascii", "hello world"],
    ["double quote", '"'],
    ["backslash", "\\"],
    ["backslash then quote", '\\"'],
    ["newline", "\n"],
    ["carriage return", "\r"],
    ["null byte", "\x00"],
    ["DEL char (0x7F)", "\x7F"],
    ["all control chars 0-31", Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("")],
    ["emoji", "😀🎉🔥"],
    ["RTL text", "\u202e right-to-left override"],
    ["combining chars", "é (é with combining accent)"],
    ["unicode high plane", "😀"],
    ["tab character", "\t"],
    ["mixed special", '"hello"\n\\world\r\x00'],
    ["many backslashes", "\\\\\\\\"],
    ["many quotes", '""""""""'],
    ["interleaved backslashes and quotes", '\\"\\"\\"'],
  ];

  for (const [label, input] of edgeCases) {
    it(`output never contains unescaped double-quote: ${label}`, async () => {
      const { escapeAppleScript } = await import("../../shell-escape.js");
      const result = escapeAppleScript(input);
      expect(hasUnescapedDoubleQuote(result)).toBe(false);
    });
  }

  it("fuzz: 1000 random strings with printable ASCII and control chars", async () => {
    const { escapeAppleScript } = await import("../../shell-escape.js");

    // Deterministic pseudo-random generator (LCG) — no external deps
    let seed = 0xDEADBEEF;
    function nextInt(max: number): number {
      seed = (seed * 1664525 + 1013904223) & 0xFFFFFFFF;
      return Math.abs(seed) % max;
    }

    const charset = [
      ...Array.from({ length: 95 }, (_, i) => String.fromCharCode(i + 32)), // printable ASCII
      ...Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)),       // control chars 0-31
      "\x7F",                                                                  // DEL
      "😀", "🔥", "\u202e", "é", "😀",                             // unicode
    ];

    for (let t = 0; t < 1000; t++) {
      const len = nextInt(80);
      const chars: string[] = [];
      for (let i = 0; i < len; i++) {
        chars.push(charset[nextInt(charset.length)] ?? "");
      }
      const input = chars.join("");
      const result = escapeAppleScript(input);
      if (hasUnescapedDoubleQuote(result)) {
        throw new Error(`escapeAppleScript produced unescaped double-quote for input: ${JSON.stringify(input)}`);
      }
    }
  });
});

describe("AR-M2: generateAppleScript is pure stateless (no cache)", () => {
  it("clearScriptCache is NOT exported (AR-M2 #544)", () => {
    expect((scriptModule as Record<string, unknown>)["clearScriptCache"]).toBeUndefined();
  });

  it("returns identical output for identical inputs (deterministic)", () => {
    const plan = planLayout();
    const r1 = generateAppleScript(plan, "/tmp/project");
    const r2 = generateAppleScript(plan, "/tmp/project");
    expect(r1).toBe(r2);
  });

  it("returns different output for different targetDir", () => {
    const plan = planLayout();
    const r1 = generateAppleScript(plan, "/tmp/project-a");
    const r2 = generateAppleScript(plan, "/tmp/project-b");
    expect(r1).not.toBe(r2);
  });
});

// --- #563: escapeTabTitle removal — tab titles still correctly escaped after inlining escapeAppleScript ---
// escapeTabTitle was a one-line alias over escapeAppleScript — removing it is a pure refactor.
// These tests capture the pre-refactor output and assert byte-identical post-refactor behaviour.

describe("#563: escapeTabTitle removed — inlined escapeAppleScript produces identical output", () => {
  it("plain project name tab title is unchanged", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/proj", null, undefined, "myapp", LAUNCH_ID);
    expect(script).toContain('perform action "set_tab_title:[myapp]" on paneRoot');
  });

  it("project name with double-quote is correctly escaped in tab title (same as pre-refactor)", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/proj", null, undefined, 'my"app', LAUNCH_ID);
    // escapeAppleScript turns " into \" — identical to what escapeTabTitle produced
    expect(script).toContain('perform action "set_tab_title:[my\\"app]" on paneRoot');
  });

  it("project name with backslash is correctly escaped in tab title (same as pre-refactor)", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/proj", null, undefined, "my\\app", LAUNCH_ID);
    expect(script).toContain('perform action "set_tab_title:[my\\\\app]" on paneRoot');
  });

  it("tab title falls back to basename when projectName is omitted (same as pre-refactor)", () => {
    const plan = planLayout();
    const script = generateAppleScript(plan, "/tmp/my-project");
    expect(script).toContain('perform action "set_tab_title:my-project" on paneRoot');
  });

  it("generateTreeAppleScript tab title escaping is identical to generateAppleScript (same shared emitTitles)", () => {
    // Both generators call emitTitles → same tab title value (set_tab_title: action content)
    const tree: LayoutNode = {
      type: "split",
      direction: "right",
      first: { type: "pane", name: "editor", command: "vim" },
      second: { type: "pane", name: "shell", command: "" },
    };
    const plan = buildTreePlan(tree);
    const projectName = "myproject";

    // generateAppleScript path — assert tab title value (no special chars, straightforward)
    const tradPlan = planLayout({ editor: "vim" });
    const tradScript = generateAppleScript(tradPlan, "/tmp/proj", null, undefined, projectName, LAUNCH_ID);

    // generateTreeAppleScript path
    const treeScript = generateTreeAppleScript(plan, "/tmp/proj", null, undefined, projectName, LAUNCH_ID);

    // Both must contain the same set_tab_title action value: [myproject]
    // (pane var differs: paneRoot vs pane_editor — that's intentional, not a title difference)
    expect(tradScript).toContain('perform action "set_tab_title:[myproject]"');
    expect(treeScript).toContain('perform action "set_tab_title:[myproject]"');
  });
});

// --- #604 / #437 / #450: pipeline unification — TreePlanOptions exported from tree.ts ---

describe("#604 / #437 / #450: TreePlanOptions exported from tree.ts", () => {
  it("TreePlanOptions is usable from tree.ts via buildTreePlan (interface export proof)", () => {
    // TreePlanOptions is a TS interface (no runtime representation), but we can verify
    // the export contract is in place by calling buildTreePlan with a fully-typed opts object.
    // If TreePlanOptions were not exported, the type import in launcher.ts would fail tsc.
    const tree: LayoutNode = {
      type: "pane",
      name: "editor",
      command: "vim",
    };
    // Passing a full set of opts verifies the interface shape is correct
    const plan = buildTreePlan(tree, {
      autoResize: false,
      editorSize: 70,
      fontSize: 14,
      newWindow: false,
      newTab: false,
      fullscreen: false,
      maximize: false,
      float: false,
      cleanRestoredPanes: false,
    });
    expect(plan.autoResize).toBe(false);
    expect(plan.editorSize).toBe(70);
    expect(plan.fontSize).toBe(14);
    expect(plan.newWindow).toBe(false);
    expect(plan.fullscreen).toBe(false);
    expect(plan.maximize).toBe(false);
    expect(plan.float).toBe(false);
    expect(plan.cleanRestoredPanes).toBe(false);
  });
});

describe("typed paths reject control characters (SE-L1)", () => {
  it("rejects a control character in the project directory the root pane cds into", () => {
    expect(() => generateAppleScript(planLayout(), "/tmp/a\u001b[201~b")).toThrow(/contains a control character/);
  });

  it("rejects a control character in a tree root pane's cwd", () => {
    const plan = buildTreePlan({ type: "pane", name: "editor", command: "nvim", cwd: "sub\u0003dir" });
    expect(() => generateTreeAppleScript(plan, "/tmp/project")).toThrow(/contains a control character/);
  });

  it("keeps a printable directory with ! and quotes working, single-quoted", () => {
    const script = generateAppleScript(planLayout(), "/tmp/it's here!");
    expect(script).toContain(`input text "cd '/tmp/it'\\\\''s here!'" to paneRoot`);
  });
});
