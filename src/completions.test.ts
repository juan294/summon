import { describe, test, expect, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateZshCompletion, generateBashCompletion, generateFishCompletion, SUBCOMMAND_SPECS, COMMAND_FLAG_SPECS } from "./completions.js";
import { SUBCOMMAND_NAMES } from "./commands/subcommand-names.js";
import { VALID_KEYS, CLI_FLAGS, LAYOUT_NAME_RE } from "./config.js";
import { PROJECT_NAME_RE } from "./validation.js";
import { getPresetNames } from "./layout.js";

describe("generateZshCompletion", () => {
  test("returns a string starting with #compdef summon", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/^#compdef summon/);
  });

  test("contains all subcommands", () => {
    const result = generateZshCompletion();
    for (const cmd of ["add", "remove", "list", "set", "config", "setup", "completions"]) {
      expect(result).toContain(cmd);
    }
  });

  test("contains all config keys", () => {
    const result = generateZshCompletion();
    for (const key of VALID_KEYS) {
      expect(result).toContain(key);
    }
  });

  test("uses dynamic command substitution for layout presets instead of hardcoded list", () => {
    const result = generateZshCompletion();
    expect(result).toContain("summon layout list");
    // Should NOT contain hardcoded preset names in the layout completion section
    expect(result).not.toMatch(/layout_presets=\([^)]*\bsplit\b/);
    expect(result).not.toMatch(/layout_presets=\([^)]*\bgrid\b/);
  });

  test("reads projects file from ~/.config/summon/projects", () => {
    const result = generateZshCompletion();
    expect(result).toContain(".config/summon/projects");
  });

  test("contains all CLI flags", () => {
    const result = generateZshCompletion();
    for (const flag of CLI_FLAGS) {
      expect(result).toContain(flag);
    }
  });

  test("contains _summon function definition", () => {
    const result = generateZshCompletion();
    expect(result).toContain("_summon()");
  });

  test("has starship preset value completion via starship CLI", () => {
    const result = generateZshCompletion();
    expect(result).toContain("starship preset --list");
    expect(result).toContain("starship_preset");
  });
});

describe("generateBashCompletion", () => {
  test("contains complete -F registration", () => {
    const result = generateBashCompletion();
    expect(result).toContain("complete -F _summon summon");
  });

  test("contains all subcommands", () => {
    const result = generateBashCompletion();
    for (const cmd of ["add", "remove", "list", "set", "config", "setup", "completions"]) {
      expect(result).toContain(cmd);
    }
  });

  test("contains all config keys", () => {
    const result = generateBashCompletion();
    for (const key of ["editor", "sidebar", "panes", "editor-size", "shell", "layout", "auto-resize"]) {
      expect(result).toContain(key);
    }
  });

  test("uses dynamic command substitution for layout presets instead of hardcoded list", () => {
    const result = generateBashCompletion();
    expect(result).toContain("summon layout list");
    // Should NOT contain hardcoded preset names in the layout_presets definition
    expect(result).not.toMatch(/layout_presets="[^"]*\bsplit\b/);
    expect(result).not.toMatch(/layout_presets="[^"]*\bgrid\b/);
  });

  test("reads projects file from ~/.config/summon/projects", () => {
    const result = generateBashCompletion();
    expect(result).toContain(".config/summon/projects");
  });

  test("contains all CLI flags", () => {
    const result = generateBashCompletion();
    for (const flag of CLI_FLAGS) {
      expect(result).toContain(flag);
    }
  });

  test("contains _summon function definition", () => {
    const result = generateBashCompletion();
    expect(result).toContain("_summon()");
  });

  test("has starship preset value completion via starship CLI", () => {
    const result = generateBashCompletion();
    expect(result).toContain("starship preset --list");
    expect(result).toContain("starship-preset");
  });
});

describe("layout subcommand completions", () => {
  test("zsh output contains layout in subcommands list", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/'layout:/);
  });

  test("bash output contains layout in subcommands list", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/subcommands="[^"]*\blayout\b/);
  });

  test("zsh layout completion includes actions", () => {
    const result = generateZshCompletion();
    for (const action of ["create", "save", "list", "show", "delete", "edit"]) {
      expect(result).toMatch(new RegExp(`layout\\).*${action}`, "s"));
    }
  });

  test("bash layout completion includes actions", () => {
    const result = generateBashCompletion();
    for (const action of ["create", "save", "list", "show", "delete", "edit"]) {
      expect(result).toMatch(new RegExp(`layout\\).*${action}`, "s"));
    }
  });

  // show/delete/edit act on custom layouts only (presets are rejected), so they complete
  // with the runtime custom-layout list, never the presets.
  test("zsh layout show/delete/edit complete with dynamic custom layout names", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/layout\)[\s\S]*?show\|delete\|edit\)\s*compadd -a custom_layouts/);
  });

  test("bash layout show/delete/edit complete with dynamic custom layout names", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/layout\)[\s\S]*?show\|delete\|edit\)\s*COMPREPLY=\(\$\(compgen -W "\$custom_layouts"/);
  });
});

describe("subcommand-specific flag completions", () => {
  test("zsh doctor completion includes --fix flag", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/doctor\)[\s\S]*?compadd\s+--\s+--fix/);
  });

  test("zsh keybindings completion includes --vim flag", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/keybindings\)[\s\S]*?compadd\s+--\s+rex --vim --detach-tab/);
  });

  test("bash doctor completion includes --fix flag", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/doctor\)[\s\S]*?compgen\s+-W\s+"--fix"/);
  });

  test("bash keybindings completion includes --vim flag", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/keybindings\)[\s\S]*?compgen\s+-W\s+"rex --vim --detach-tab"/);
  });

  test("fish keybindings completion offers rex as the first argument", () => {
    expect(generateFishCompletion()).toContain(
      "complete -c summon -n '__fish_seen_subcommand_from keybindings' -n '__fish_is_nth_token 2' -a 'rex' -d 'Rex palette action'",
    );
  });
});

describe("bash _init_completion portability", () => {
  test("bash completion has fallback when _init_completion is unavailable", () => {
    const result = generateBashCompletion();
    // Should check for _init_completion and provide a fallback
    expect(result).toContain("type _init_completion &>/dev/null");
    expect(result).toContain('local cur="${COMP_WORDS[COMP_CWORD]}"');
    expect(result).toContain('local prev="${COMP_WORDS[COMP_CWORD-1]}"');
  });

  test("bash completion still uses _init_completion when available", () => {
    const result = generateBashCompletion();
    expect(result).toContain("_init_completion || return");
  });
});

describe("freeze subcommand completions", () => {
  // freeze rejects reserved preset names, so it offers existing custom layouts only.
  test("bash freeze completes with custom layout names", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/freeze\)\s*COMPREPLY=\(\$\(compgen -W "\$custom_layouts"/);
  });

  test("zsh freeze completes with custom layout names", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/freeze\)\s*compadd -a custom_layouts/);
  });
});

describe("export subcommand completions", () => {
  test("bash export completes with file paths", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/export\)[\s\S]*?compgen\s+-f/);
  });

  test("zsh export completes with file paths", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/export\)[\s\S]*?_files/);
  });
});

describe("generateFishCompletion", () => {
  test("name filter patterns hold no fish-quote specials, so one escaping level is enough", () => {
    for (const re of [LAYOUT_NAME_RE, PROJECT_NAME_RE]) {
      expect(re.source).not.toMatch(/['\\]/);
    }
  });

  test("a backslash in a filter is escaped for fish before the quote", () => {
    const result = generateFishCompletion();
    // Every `-a '...'` value that carries a filter must not end a fish single-quoted string early: no unescaped `'`
    // and no lone `\` before the closing quote.
    const filterLines = result.split("\n").filter((l) => l.includes("command grep -E"));
    expect(filterLines.length).toBeGreaterThan(0);
    for (const line of filterLines) {
      const arg = line.slice(line.indexOf("-a '") + 4, line.lastIndexOf("' -d"));
      expect(arg.replaceAll("\\\\", "").replaceAll("\\'", "")).not.toMatch(/['\\]/);
    }
  });

  test("returns a string containing 'complete -c summon'", () => {
    const result = generateFishCompletion();
    expect(result).toContain("complete -c summon");
  });

  test("contains all subcommands with descriptions", () => {
    const result = generateFishCompletion();
    for (const cmd of ["add", "remove", "list", "set", "config", "setup", "completions"]) {
      expect(result).toContain(`-a '${cmd}'`);
    }
  });

  test("uses __fish_use_subcommand for subcommand completion", () => {
    const result = generateFishCompletion();
    expect(result).toContain("__fish_use_subcommand");
  });

  test("contains --help and --version flags", () => {
    const result = generateFishCompletion();
    expect(result).toContain("-l help");
    expect(result).toContain("-l version");
  });

  test("contains layout flag with presets", () => {
    const result = generateFishCompletion();
    expect(result).toContain("-l layout");
    for (const preset of ["minimal", "full", "pair", "cli", "btop"]) {
      expect(result).toContain(preset);
    }
  });

  test("contains common flags", () => {
    const result = generateFishCompletion();
    expect(result).toContain("-l auto-resize");
    expect(result).toContain("-l no-auto-resize");
    expect(result).toContain("-l clean");
    expect(result).toContain("-l no-clean");
    expect(result).toContain("-l dry-run");
    expect(result).toContain("-l env");
  });

  test("starts with fish comment header", () => {
    const result = generateFishCompletion();
    expect(result).toMatch(/^# summon fish completion/);
  });

  test("includes custom layout names in layout preset list", async () => {
    const config = await import("./config.js");
    const spy = vi.spyOn(config, "listCustomLayouts").mockReturnValue(["mywork", "devops"]);

    const result = generateFishCompletion();
    expect(result).toContain("mywork");
    expect(result).toContain("devops");

    spy.mockRestore();
  });
});

describe("session subcommand completions", () => {
  test("zsh output contains session in subcommands list", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/'session:/);
  });

  test("bash output contains session in subcommands list", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/subcommands="[^"]*\bsession\b/);
  });

  test("fish output contains session subcommand", () => {
    const result = generateFishCompletion();
    expect(result).toContain("session");
  });

  test("zsh session completion includes add remove list show subcommands", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/session\)[\s\S]*?add\b[\s\S]*?remove\b[\s\S]*?list\b[\s\S]*?show\b/);
  });

  test("bash session completion includes add remove list show subcommands", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/session\)[\s\S]*?add\b[\s\S]*?remove\b[\s\S]*?list\b[\s\S]*?show\b/);
  });

  test("zsh completion includes sessions directory for name expansion", () => {
    const result = generateZshCompletion();
    expect(result).toContain(".config/summon/sessions");
  });

  test("bash completion includes sessions directory for name expansion", () => {
    const result = generateBashCompletion();
    expect(result).toContain(".config/summon/sessions");
  });

  test("--all flag appears in zsh session completion", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/session\)[\s\S]*?--all/);
  });

  test("--all flag appears in bash session completion", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/session\)[\s\S]*?--all/);
  });

  test("--new-tab flag appears in all shells", () => {
    expect(generateZshCompletion()).toContain("--new-tab");
    expect(generateBashCompletion()).toContain("--new-tab");
    expect(generateFishCompletion()).toContain("new-tab");
  });
});

describe("trust subcommand in completions (FE-H2 #359)", () => {
  test("zsh completions include trust subcommand", () => {
    const result = generateZshCompletion();
    expect(result).toContain("trust");
  });

  test("bash completions include trust subcommand", () => {
    const result = generateBashCompletion();
    expect(result).toContain("trust");
  });

  test("fish completions include trust subcommand", () => {
    const result = generateFishCompletion();
    expect(result).toContain("trust");
  });
});

describe("fish in completions subcommand suggestions (FE-H2 #527)", () => {
  test("zsh completions subcommand suggests fish as a shell target", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/completions\)[\s\S]*?compadd\b.*\bfish\b/);
  });

  test("bash completions subcommand suggests fish as a shell target", () => {
    const result = generateBashCompletion();
    expect(result).toMatch(/completions\)[\s\S]*?compgen\s+-W\s+"[^"]*\bfish\b/);
  });
});

describe("missing flag completions in zsh (FE-M3 #539)", () => {
  test("zsh _arguments block includes --new-tab", () => {
    const result = generateZshCompletion();
    expect(result).toContain("--new-tab[");
  });

  test("zsh _arguments block includes --no-project-config", () => {
    const result = generateZshCompletion();
    expect(result).toContain("--no-project-config[");
  });

  test("zsh trust completion offers directory path completion", () => {
    const result = generateZshCompletion();
    expect(result).toMatch(/trust\)[\s\S]*?_directories/);
  });
});

describe("layout list --names for completions (FE-M4 #388)", () => {
  test("bash completions use 'summon layout list --names' for layout presets", () => {
    const result = generateBashCompletion();
    expect(result).toContain("summon layout list --names");
  });

  test("zsh completions use 'summon layout list --names' for layout presets", () => {
    const result = generateZshCompletion();
    expect(result).toContain("summon layout list --names");
  });
});

describe("fish completions setup snippet (UX-M8 #397)", () => {
  test("fish completions include fish shell setup snippet hint", () => {
    const result = generateFishCompletion();
    // `eval (... | psub)` hands eval a temp file path, not the script; fish sources stdin.
    expect(result).toContain("# Setup: summon completions fish | source");
    expect(result).not.toContain("psub");
  });
});

describe("custom layout completions", () => {
  test("zsh completions use dynamic command substitution for --layout (includes custom layouts at completion time)", () => {
    const result = generateZshCompletion();
    // Dynamic substitution means custom layouts are resolved at completion time, not bake-time
    expect(result).toContain("summon layout list");
    expect(result).toContain("layout_presets");
  });

  test("bash completions use dynamic command substitution for --layout (includes custom layouts at completion time)", () => {
    const result = generateBashCompletion();
    // Dynamic substitution means custom layouts are resolved at completion time, not bake-time
    expect(result).toContain("summon layout list");
    expect(result).toContain("layout_presets");
  });

  test("zsh completions reference layout_presets dynamically in set layout value completions", () => {
    const result = generateZshCompletion();
    // The layout_presets variable should be used in the set layout case
    expect(result).toMatch(/layout\b[\s\S]*?compadd -a layout_presets/);
  });

  test("includes --clean and --no-clean in zsh completions", () => {
    const result = generateZshCompletion();
    expect(result).toContain("--clean[");
    expect(result).toContain("--no-clean[");
  });

  test("includes clean key in bash config key completions", () => {
    const result = generateBashCompletion();
    expect(result).toContain("clean");
  });

  test("includes --clean and --no-clean in bash flag completions", () => {
    const result = generateBashCompletion();
    expect(result).toContain("--clean");
    expect(result).toContain("--no-clean");
  });

  test("completions still use dynamic layout resolution regardless of custom layout list", () => {
    const zsh = generateZshCompletion();
    const bash = generateBashCompletion();
    // Both shells should use command substitution to resolve layouts at completion time
    expect(zsh).toContain("summon layout list");
    expect(bash).toContain("summon layout list");
  });
});

describe("FE-M2 (#583) — CLI_FLAGS parity across shells", () => {
  test("CLI_FLAGS includes --no-project-config", () => {
    expect(CLI_FLAGS).toContain("--no-project-config");
  });

  test("bash completion offers every flag in CLI_FLAGS", () => {
    const bash = generateBashCompletion();
    for (const flag of CLI_FLAGS) {
      expect(bash, `bash completion missing: ${flag}`).toContain(flag);
    }
  });

  test("fish completion offers --no-project-config", () => {
    const fish = generateFishCompletion();
    expect(fish).toContain("no-project-config");
  });

  test("fish completion offers --verbose", () => {
    const fish = generateFishCompletion();
    expect(fish).toContain("verbose");
  });

  test("fish completion offers --once (status flag)", () => {
    const fish = generateFishCompletion();
    expect(fish).toContain("once");
  });
});

describe("FE-S2 (#444) — declarative spec: all shells derive from same source", () => {
  // Each long flag in CLI_FLAGS must appear in every shell's output.
  // Fish uses '-l longname' format; zsh uses '--longname[...]' format.
  // Short flags (-h, -v, etc.) in CLI_FLAGS are expressed as '-s X' in fish
  // and '{-h,--help}' in zsh — both present, just in shell-native form.
  const longFlags = CLI_FLAGS.filter(f => f.startsWith("--"));
  const shortFlags = CLI_FLAGS.filter(f => /^-[a-z]$/.test(f));

  test("zsh completion offers every long flag in CLI_FLAGS", () => {
    const zsh = generateZshCompletion();
    for (const flag of longFlags) {
      expect(zsh, `zsh completion missing: ${flag}`).toContain(flag);
    }
  });

  test("zsh completion offers every short flag in CLI_FLAGS", () => {
    const zsh = generateZshCompletion();
    for (const flag of shortFlags) {
      // Short flags appear in zsh as part of '{-X,--long}' alternation blocks
      expect(zsh, `zsh completion missing short: ${flag}`).toContain(flag);
    }
  });

  test("fish completion offers every long flag in CLI_FLAGS", () => {
    const fish = generateFishCompletion();
    for (const flag of longFlags) {
      // fish uses '-l flagname' (without --)
      const longName = flag.slice(2);
      expect(fish, `fish completion missing: ${flag}`).toContain(longName);
    }
  });

  test("fish completion offers every short flag in CLI_FLAGS via -s notation", () => {
    const fish = generateFishCompletion();
    for (const flag of shortFlags) {
      // Fish expresses short flags as '-s X'
      const letter = flag.slice(1);
      expect(fish, `fish completion missing short: ${flag}`).toContain(`-s ${letter}`);
    }
  });

  test("subcommand list is consistent across bash, zsh, and fish", () => {
    const bash = generateBashCompletion();
    const zsh = generateZshCompletion();
    const fish = generateFishCompletion();
    // Extract subcommand names from each shell's output
    const bashMatch = bash.match(/local subcommands="([^"]+)"/);
    expect(bashMatch, "bash subcommands variable not found").toBeTruthy();
    const bashSubs = new Set(bashMatch![1]!.split(/\s+/).filter(Boolean));
    // Verify representative subcommands appear in all three shells
    for (const sub of bashSubs) {
      expect(zsh, `zsh missing subcommand: ${sub}`).toContain(sub);
      expect(fish, `fish missing subcommand: ${sub}`).toContain(sub);
    }
  });

  test("adding a subcommand to SUBCOMMAND_SPECS drives all three shell outputs", () => {
    // Indirect test: verify the known complete subcommand set is present in all shells
    const knownSubcommands = [
      "add", "remove", "list", "set", "config", "setup", "completions",
      "doctor", "open", "status", "switch", "snapshot", "briefing", "ports",
      "export", "freeze", "keybindings", "layout", "session", "trust", "clean",
    ];
    const bash = generateBashCompletion();
    const zsh = generateZshCompletion();
    const fish = generateFishCompletion();
    for (const sub of knownSubcommands) {
      expect(bash, `bash missing subcommand: ${sub}`).toContain(sub);
      expect(zsh, `zsh missing subcommand: ${sub}`).toContain(sub);
      expect(fish, `fish missing subcommand: ${sub}`).toContain(sub);
    }
  });
});

describe("P2 native command completion behavior",()=>{
 test("bash completes registered projects for inspect/focus and JSON flag",async()=>{
  const {spawnSync}=await import("node:child_process");
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import("node:fs");
  const {tmpdir}=await import("node:os");const {join}=await import("node:path");
  const home=mkdtempSync(join(tmpdir(),"summon-completion-"));
  mkdirSync(join(home,".config/summon"),{recursive:true});writeFileSync(join(home,".config/summon/projects"),"demo=/tmp/demo\n");
  try {
   for(const command of ["inspect","focus","title"]){
    const script=generateBashCompletion()+`\n_init_completion(){ words=("\${COMP_WORDS[@]}"); cword=$COMP_CWORD; cur=\${COMP_WORDS[COMP_CWORD]}; prev=\${COMP_WORDS[COMP_CWORD-1]}; }\nsummon(){ :; }\nCOMP_WORDS=(summon ${command} de); COMP_CWORD=2; _summon; printf '%s\\n' "\${COMPREPLY[@]}"`;
    const result=spawnSync("bash",["-c",script],{encoding:"utf8",env:{...process.env,HOME:home}});
    expect(result.status).toBe(0);expect(result.stdout.trim()).toBe("demo");
   }
   expect(generateZshCompletion()).toContain("--json");expect(generateZshCompletion()).toContain("--json[Print JSON (inspect, list, ports)]");expect(generateFishCompletion()).toContain("Print JSON (inspect, list, ports)");expect(generateFishCompletion()).toContain("-l json");
  } finally {rmSync(home,{recursive:true,force:true});}
 });
});


describe("P4 title/detach completions",()=>{
 test("all shells expose title flags and explicit detach option",()=>{
  for(const script of [generateBashCompletion(),generateZshCompletion(),generateFishCompletion()])for(const token of ["title","set","reset","detach-tab"])expect(script).toContain(token);
  expect(generateFishCompletion()).toMatch(/title.*-l set -r/);
 });
});

describe("clean completions and boolean config values (F17, F18)", () => {
  async function bashComplete(words: string[]): Promise<string[]> {
    const { spawnSync } = await import("node:child_process");
    const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const home = mkdtempSync(join(tmpdir(), "summon-completion-"));
    mkdirSync(join(home, ".config/summon"), { recursive: true });
    writeFileSync(join(home, ".config/summon/projects"), "demo=/tmp/demo\n");
    try {
      const script = generateBashCompletion() + `\n_init_completion(){ words=("\${COMP_WORDS[@]}"); cword=$COMP_CWORD; cur=\${COMP_WORDS[COMP_CWORD]}; prev=\${COMP_WORDS[COMP_CWORD-1]}; }\nsummon(){ :; }\nCOMP_WORDS=(${words.join(" ")}); COMP_CWORD=${words.length - 1}; _summon; printf '%s\\n' "\${COMPREPLY[@]}"`;
      const result = spawnSync("bash", ["-c", script], { encoding: "utf8", env: { ...process.env, HOME: home } });
      expect(result.status).toBe(0);
      return result.stdout.split("\n").filter(Boolean);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  test("bash completes project names and --orphans after clean", async () => {
    expect(await bashComplete(["summon", "clean", "de"])).toEqual(["demo"]);
    expect(await bashComplete(["summon", "clean", "--o"])).toEqual(["--orphans"]);
    expect(await bashComplete(["summon", "clean", "demo", "--o"])).toEqual(["--orphans"]);
  });

  test("bash completes true/false for a boolean config key", async () => {
    expect(await bashComplete(["summon", "set", "auto-resize", "t"])).toEqual(["true"]);
  });

  test("zsh completes project names and --orphans after clean", () => {
    const script = generateZshCompletion();
    expect(script).toContain("        clean)\n          compadd -a project_names\n          compadd -- --orphans\n          ;;");
  });

  test("zsh and bash compare the config key itself, not the literal text \\${words[2]}", () => {
    for (const script of [generateZshCompletion(), generateBashCompletion()]) {
      expect(script).toContain('"${words[2]}" == "auto-resize"');
      expect(script).not.toContain('"\\${words[2]}"');
    }
  });

  test("fish completes project names and --orphans after clean", () => {
    const script = generateFishCompletion();
    expect(script).toMatch(/__fish_seen_subcommand_from inspect focus title open switch clean' -a/);
    expect(script).toMatch(/__fish_seen_subcommand_from clean' -l orphans/);
  });
});

// FE-M3: every shell must offer the built-in presets wherever a layout value is completed,
// plus custom layouts. Presets are embedded statically; zsh and bash look up custom layouts
// at completion time.
describe("layout preset parity across shells (FE-M3)", () => {
  const words = (list: string | undefined) => (list ?? "").split(/\s+/).filter(Boolean);

  const layoutValues: Record<string, () => string[]> = {
    zsh: () => words(/local -a layout_presets=\(([^)]*)\)/.exec(generateZshCompletion())?.[1]),
    bash: () => words(/local layout_presets="([^"]*)"/.exec(generateBashCompletion())?.[1]),
    fish: () => words(/-l layout -s l -d '[^']*' -a '([^']*)'/.exec(generateFishCompletion())?.[1]),
    "fish set layout": () =>
      words(/-n '__fish_seen_subcommand_from layout' -a '([^']*)'/.exec(generateFishCompletion())?.[1]),
  };

  test.each(Object.keys(layoutValues))("%s offers every built-in preset", (shell) => {
    const values = layoutValues[shell]!();
    for (const preset of getPresetNames()) {
      expect(values).toContain(preset);
    }
  });

  test("zsh and bash keep the runtime custom-layout lookup in the layout values", () => {
    expect(generateZshCompletion()).toContain(
      'local -a custom_layouts=(${(f)"$(summon layout list --names 2>/dev/null)"})',
    );
    expect(layoutValues["zsh"]!()).toContain("$custom_layouts");
    expect(generateBashCompletion()).toContain("custom_layouts=$(summon layout list --names 2>/dev/null | command grep -E '^[a-zA-Z][a-zA-Z0-9_-]*$')");
    expect(layoutValues["bash"]!()).toContain("$custom_layouts");
  });

  test("bash filters names with the grep binary, never a user's grep alias or function", () => {
    // An alias such as grep='grep --color=always' would put escape codes into the candidates.
    const script = generateBashCompletion();
    expect(script).toMatch(/\| command grep -E /);
    expect(script).not.toMatch(/\| grep /);
  });

  test("fish offers custom layouts for --layout and set layout", async () => {
    const config = await import("./config.js");
    const spy = vi.spyOn(config, "listCustomLayouts").mockReturnValue(["mywork"]);
    try {
      expect(layoutValues["fish"]!()).toContain("mywork");
      expect(layoutValues["fish set layout"]!()).toContain("mywork");
    } finally {
      spy.mockRestore();
    }
  });

  test("custom-only positions never offer presets", () => {
    for (const script of [generateZshCompletion(), generateBashCompletion()]) {
      const custom = /custom_layouts=(.*)/.exec(script)?.[1] ?? "";
      for (const preset of getPresetNames()) {
        expect(custom).not.toMatch(new RegExp(`\\b${preset}\\b`));
      }
    }
  });

  // Runs the generated bash script for real with a stub `summon` that reports one custom layout.
  describe("bash completion at runtime", () => {
    function complete(...line: string[]): string[] {
      const home = mkdtempSync(join(tmpdir(), "summon-completion-"));
      try {
        const program = [
          generateBashCompletion(),
          'summon() { [[ "$*" == "layout list --names" ]] && echo mywork; }',
          `COMP_WORDS=(${line.map((w) => `'${w}'`).join(" ")})`,
          "COMP_CWORD=$(( ${#COMP_WORDS[@]} - 1 ))",
          "_summon",
          'printf "%s\\n" "${COMPREPLY[@]}"',
        ].join("\n");
        const out = execFileSync("bash", ["--norc", "--noprofile", "-c", program], {
          encoding: "utf8",
          env: { PATH: process.env["PATH"] ?? "", HOME: home },
        });
        return words(out);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }

    test("--layout offers presets and custom layouts", () => {
      expect(complete("summon", "--layout", "").sort()).toEqual([...getPresetNames(), "mywork"].sort());
    });

    test("set layout offers presets and custom layouts", () => {
      expect(complete("summon", "set", "layout", "").sort()).toEqual([...getPresetNames(), "mywork"].sort());
    });

    test("layout delete offers custom layouts only", () => {
      expect(complete("summon", "layout", "delete", "")).toEqual(["mywork"]);
    });
  });
});

// FE-M3 (#728): the three shells offer the same completions. Fish completes the launch target
// (projects and directories) on the first word only, and gains the command-specific lines zsh
// and bash have; bash offers a command's own flag also when the word starts with a dash.
describe("completion parity across shells (FE-M3 #728)", () => {
  function bash(...line: string[]): string[] {
    const home = mkdtempSync(join(tmpdir(), "summon-completion-"));
    try {
      const program = [
        generateBashCompletion(),
        "summon() { :; }",
        `COMP_WORDS=(${line.map((w) => `'${w}'`).join(" ")})`,
        "COMP_CWORD=$(( ${#COMP_WORDS[@]} - 1 ))",
        "_summon",
        'printf "%s\\n" "${COMPREPLY[@]}"',
      ].join("\n");
      const out = execFileSync("bash", ["--norc", "--noprofile", "-c", program], {
        encoding: "utf8",
        env: { PATH: process.env["PATH"] ?? "", HOME: home },
      });
      return out.split("\n").filter(Boolean);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  }

  test.each([
    [["summon", "doctor", "--f"], "--fix"],
    [["summon", "keybindings", "--v"], "--vim"],
    [["summon", "session", "--a"], "--all"],
  ])("bash %j offers %s after a dash", (line, flag) => {
    expect(bash(...line)).toContain(flag);
  });

  test("bash keeps the launch flags beside a command flag", () => {
    expect(bash("summon", "keybindings", "--d")).toContain("--detach-tab");
    expect(bash("summon", "doctor", "--v")).toContain("--verbose");
  });

  test("bash offers a command flag only after its own command", () => {
    const launch = bash("summon", "--f");
    expect(launch).toContain("--font-size");
    expect(launch).not.toContain("--fix");
    expect(bash("summon", "--a")).not.toContain("--all");
    expect(bash("summon", "doctor", "--v")).not.toContain("--vim");
    expect(bash("summon", "clean", "--o")).toEqual(["--orphans"]);
  });

  test("command flags stay out of CLI_FLAGS (they are not launch flags)", () => {
    for (const flag of ["--fix", "--vim", "--all"]) expect(CLI_FLAGS).not.toContain(flag);
  });

  const fishLines = () => generateFishCompletion().split("\n");
  const fishLine = (pattern: RegExp) => fishLines().find((line) => pattern.test(line));

  test("fish completes projects and directories on the first word", () => {
    expect(fishLine(/-n '__fish_use_subcommand' -a '\(cut -d= -f1 ~\/\.config\/summon\/projects 2>\/dev\/null \| command grep -E /)).toBeDefined();
    expect(fishLine(/-n '__fish_use_subcommand' -a '\(__fish_complete_directories\)'/)).toBeDefined();
  });

  test("fish completes projects after remove, but not after session remove", () => {
    expect(
      fishLine(/__fish_seen_subcommand_from remove' -n 'not __fish_seen_subcommand_from session' -a '\(cut -d= -f1/),
    ).toBeDefined();
  });

  test("fish keeps file completion off except where a path is expected", () => {
    expect(fishLines()).toContain("complete -c summon -f");
    const pathLines = fishLines().filter((line) => /__fish_complete_directories|\s-F(\s|$)/.test(line));
    expect(pathLines.length).toBeGreaterThan(0);
    for (const line of pathLines) {
      expect(line, line).toMatch(/-n '(__fish_use_subcommand|__fish_seen_subcommand_from (add|trust|export))'/);
    }
  });

  test.each([
    ["snapshot actions", /__fish_seen_subcommand_from snapshot' -n '__fish_is_nth_token 2' -a 'save show clear'/],
    ["layout actions", /__fish_seen_subcommand_from layout' -n '__fish_is_nth_token 2' -a 'create save list show delete edit'/],
    ["completions shells", /__fish_seen_subcommand_from completions' -n '__fish_is_nth_token 2' -a 'zsh bash fish'/],
    ["session show/remove names", /__fish_seen_subcommand_from session' -n '__fish_seen_subcommand_from show remove' -n '__fish_is_nth_token 3' -a '\(ls ~\/\.config\/summon\/sessions 2>\/dev\/null \| command grep -E /],
    ["session names to launch", /__fish_seen_subcommand_from session' -n '__fish_is_nth_token 2' -a '\(ls ~\/\.config\/summon\/sessions 2>\/dev\/null \| command grep -E /],
    ["doctor --fix", /__fish_seen_subcommand_from doctor' -l fix /],
    ["keybindings --vim", /__fish_seen_subcommand_from keybindings' -l vim /],
    ["session --all", /__fish_seen_subcommand_from session' -l all /],
    ["add directory", /__fish_seen_subcommand_from add' -n '__fish_is_nth_token 3' -n 'not __fish_seen_subcommand_from session' -a '\(__fish_complete_directories\)'/],
    ["trust directory", /__fish_seen_subcommand_from trust' -a '\(__fish_complete_directories\)'/],
    ["export file", /__fish_seen_subcommand_from export' -F/],
  ])("fish completes %s", (_name, pattern) => {
    expect(fishLine(pattern)).toBeDefined();
  });

  test("fish offers --fix and --vim only after their command", () => {
    for (const [flag, command] of [["fix", "doctor"], ["vim", "keybindings"], ["all", "session"]] as const) {
      const lines = fishLines().filter((line) => line.includes(` -l ${flag} `));
      expect(lines.length, flag).toBe(1);
      expect(lines[0]).toContain(`__fish_seen_subcommand_from ${command}'`);
    }
  });

  test("fish completes custom layout names after layout show/delete/edit and freeze", async () => {
    const config = await import("./config.js");
    const spy = vi.spyOn(config, "listCustomLayouts").mockReturnValue(["mywork"]);
    try {
      expect(fishLine(/__fish_seen_subcommand_from layout' -n '__fish_seen_subcommand_from show delete edit' -n '__fish_is_nth_token 3' -a 'mywork'/)).toBeDefined();
      expect(fishLine(/__fish_seen_subcommand_from freeze' -n '__fish_is_nth_token 2' -a 'mywork'/)).toBeDefined();
    } finally {
      spy.mockRestore();
    }
  });
});

// FE-M3 follow-up (#728): a name Summon never writes (a file placed by hand) never runs as code. Fish
// interpolates custom layout names when the script is generated; bash's `compgen -W` expands each
// word, so a `$(...)` in a layout, session or project name would run at completion time.
describe("completion names are filtered before they reach an evaluating context (FE-M3 #728)", () => {
  const hostile = ["x';touch /tmp/summon-p;'", "$(id)", "(id)", "a b"];

  test("fish keeps only valid custom layout names", async () => {
    const config = await import("./config.js");
    const spy = vi.spyOn(config, "listCustomLayouts").mockReturnValue(["mywork", ...hostile]);
    try {
      const fish = generateFishCompletion();
      expect(fish).toContain("mywork");
      for (const name of hostile) expect(fish).not.toContain(name);
    } finally {
      spy.mockRestore();
    }
  });

  test("fish emits no empty candidate lines when there are no custom layouts", async () => {
    const config = await import("./config.js");
    const spy = vi.spyOn(config, "listCustomLayouts").mockReturnValue([]);
    try {
      expect(generateFishCompletion()).not.toContain("-a ''");
    } finally {
      spy.mockRestore();
    }
  });

  test("bash never runs a command substitution from a layout, session or project name", () => {
    const home = mkdtempSync(join(tmpdir(), "summon-completion-"));
    const marker = join(home, "pwned");
    const payload = "$(touch pwned)"; // no slash: it is also a file name; bash runs in `home`
    try {
      execFileSync("mkdir", ["-p", join(home, ".config/summon/sessions")]);
      execFileSync("touch", [join(home, ".config/summon/sessions", "daily"), join(home, ".config/summon/sessions", payload)]);
      execFileSync("bash", ["-c", 'printf "%s\\n" "demo=/tmp/demo" "$1=/tmp/x" > "$2"', "_", payload, join(home, ".config/summon/projects")]);
      const run = (...line: string[]): string[] => {
        const program = [
          generateBashCompletion(),
          `summon() { [[ "$*" == "layout list --names" ]] && printf '%s\\n' mywork "$PAYLOAD"; }`,
          `COMP_WORDS=(${line.map((w) => `'${w}'`).join(" ")})`,
          "COMP_CWORD=$(( ${#COMP_WORDS[@]} - 1 ))",
          "_summon",
          'printf "%s\\n" "${COMPREPLY[@]}"',
        ].join("\n");
        const out = execFileSync("bash", ["--norc", "--noprofile", "-c", program], {
          encoding: "utf8",
          env: { PATH: process.env["PATH"] ?? "", HOME: home, PAYLOAD: payload },
          cwd: home,
        });
        return out.split("\n").filter(Boolean);
      };
      expect(run("summon", "layout", "delete", "")).toEqual(["mywork"]);
      expect(run("summon", "session", "show", "")).toEqual(["daily"]);
      expect(run("summon", "inspect", "")).toEqual(["demo"]);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("zsh session names (FE-M3 #728 follow-up)", () => {
  // The script's own session block, run in a real zsh: it offers the names `summon session list` shows, nothing else.
  test("offers only valid session names, never a control character or a name session list hides", () => {
    const home = mkdtempSync(join(tmpdir(), "summon-completion-zsh-"));
    try {
      const dir = join(home, ".config/summon/sessions");
      execFileSync("mkdir", ["-p", dir]);
      for (const name of ["daily", "team-2", "1abc", "a.b", "bad\u001b[2Jname", "$(touch pwned)"]) writeFileSync(join(dir, name), "demo\n");
      const script = generateZshCompletion();
      const block = script.match(/^ {2}local sessions_dir=.*?^ {2}fi$/ms)?.[0];
      expect(block, "the session block of the zsh script").toBeDefined();
      const out = execFileSync("zsh", ["-f", "-c", `${block}\nprint -rl -- $session_names`], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: home }, cwd: home });
      expect(out.split("\n").filter(Boolean).sort()).toEqual(["daily", "team-2"]);
      expect(existsSync(join(home, "pwned"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("fish session names (FE-M3 #728 follow-up)", () => {
  /** The `-a` argument of a fish `complete` line, unquoted as fish reads a single-quoted string (only \' and \\ are escapes). */
  function fishArgument(line: string): string {
    const start = line.indexOf(" -a '") + " -a '".length;
    let value = "";
    for (let i = start; i < line.length; i++) {
      const char = line[i]!;
      if (char === "\\" && (line[i + 1] === "'" || line[i + 1] === "\\")) value += line[++i];
      else if (char === "'") return value;
      else value += char;
    }
    throw new Error(`unterminated argument: ${line}`);
  }

  // No fish on the CI image: the candidate command fish would run is unquoted as fish does and run in sh (it uses no
  // fish-only syntax). A real fish run is part of the release gate.
  test("both session lines offer only valid session names, never a control character or a name session list hides", () => {
    const home = mkdtempSync(join(tmpdir(), "summon-completion-fish-"));
    try {
      const dir = join(home, ".config/summon/sessions");
      execFileSync("mkdir", ["-p", dir]);
      for (const name of ["daily", "team-2", "1abc", "a.b", "bad\u001b[2Jname", "$(touch pwned)"]) writeFileSync(join(dir, name), "demo\n");
      const lines = generateFishCompletion().split("\n").filter((line) => line.includes("-d 'Session'"));
      expect(lines).toHaveLength(2);
      for (const line of lines) {
        const command = fishArgument(line);
        expect(command.startsWith("(") && command.endsWith(")"), command).toBe(true);
        const out = execFileSync("sh", ["-c", command.slice(1, -1)], { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: home }, cwd: home });
        expect(out.split("\n").filter(Boolean).sort()).toEqual(["daily", "team-2"]);
      }
      expect(existsSync(join(home, "pwned"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("zsh and fish project names (FE-M3 #728 follow-up)", () => {
  /** A projects file with valid names and hand-written lines a shell menu must not offer. */
  function projectsHome(): string {
    const home = mkdtempSync(join(tmpdir(), "summon-completion-projects-"));
    execFileSync("mkdir", ["-p", join(home, ".config/summon")]);
    const names = ["demo", "1abc", "a.b", "bad\u001b[2Jname", "$(touch pwned)", "-x", "with space"];
    writeFileSync(join(home, ".config/summon/projects"), names.map((name) => `${name}=/tmp/x\n`).join(""));
    return home;
  }
  const run = (shell: string, args: string[], home: string): string[] =>
    execFileSync(shell, args, { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: home }, cwd: home }).split("\n").filter(Boolean).sort();

  // The names bash offers (PROJECT_NAME_RE): every registrable name, and nothing a hand edit added.
  const VALID = ["1abc", "a.b", "demo"];

  test("zsh offers only valid project names", () => {
    const home = projectsHome();
    try {
      const script = generateZshCompletion();
      const file = script.match(/^ {2}local projects_file=.*$/m)?.[0];
      const block = script.match(/^ {2}local -a project_names=\(\).*?^ {2}fi$/ms)?.[0];
      expect(file && block, "the project block of the zsh script").toBeTruthy();
      expect(run("zsh", ["-f", "-c", `${file}\n${block}\nprint -rl -- $project_names`], home)).toEqual(VALID);
      expect(existsSync(join(home, "pwned"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  // No fish on the CI image: each candidate command is unquoted as fish reads a single-quoted string and run in sh.
  test("every fish project line offers only valid project names", () => {
    const home = projectsHome();
    try {
      const lines = generateFishCompletion().split("\n").filter((line) => line.includes("-d 'Project'"));
      expect(lines.length).toBeGreaterThan(0);
      for (const line of lines) {
        const start = line.indexOf(" -a '") + " -a '".length;
        let command = "";
        for (let i = start; line[i] !== "'"; i++) command += line[i] === "\\" && (line[i + 1] === "'" || line[i + 1] === "\\") ? line[++i] : line[i];
        expect(command.startsWith("(") && command.endsWith(")"), command).toBe(true);
        expect(run("sh", ["-c", command.slice(1, -1)], home), line).toEqual(VALID);
      }
      expect(existsSync(join(home, "pwned"))).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("completion tables follow the CLI", () => {
  test("SUBCOMMAND_SPECS names every dispatch subcommand once, and nothing else", () => {
    const names = SUBCOMMAND_SPECS.map((spec) => spec.name);
    expect(new Set(names).size).toBe(names.length);
    expect([...names].sort()).toEqual([...SUBCOMMAND_NAMES].sort());
  });

  /** The commands src/index.ts accepts each single-command flag with (read as text: importing the entry point runs the CLI). */
  function indexFlagOwners(): Map<string, string[]> {
    const source = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
    const setOf = (constant: string): string[] => {
      const match = source.match(new RegExp(`const ${constant} = new Set\\(\\[([^\\]]*)\\]\\)`));
      if (!match) throw new Error(`${constant} not found in src/index.ts`);
      return [...match[1]!.matchAll(/"([\w-]+)"/g)].map((m) => m[1]!);
    };
    const all = source.match(/parsed\.values\.all && parsed\.subcommand && parsed\.subcommand !== "([\w-]+)"/);
    if (!all) throw new Error("the --all owner check was not found in src/index.ts");
    return new Map([["vim", setOf("VIM_ALLOWED_SUBCOMMANDS")], ["fix", setOf("FIX_ALLOWED_SUBCOMMANDS")], ["all", [all[1]!]]]);
  }

  test("COMMAND_FLAG_SPECS offers each command flag after exactly the commands index.ts accepts it with", () => {
    const offered = new Map<string, string[]>();
    for (const spec of COMMAND_FLAG_SPECS) offered.set(spec.long, [...(offered.get(spec.long) ?? []), spec.command].sort());
    const accepted = new Map([...indexFlagOwners()].map(([flag, owners]) => [flag, [...owners].sort()]));
    expect(offered).toEqual(accepted);
  });
});
