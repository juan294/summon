import { VALID_KEYS, CLI_FLAGS, BOOLEAN_KEYS, LAYOUT_NAME_RE, listCustomLayouts } from "./config.js";
import { PROJECT_NAME_RE } from "./validation.js";
import { getPresetNames } from "./layout.js";

// ---------------------------------------------------------------------------
// Declarative source-of-truth for subcommands and flags (#444 FE-S2)
// ---------------------------------------------------------------------------

/** Single subcommand descriptor used by all three shell generators. */
interface SubcommandSpec {
  name: string;
  desc: string;
}

/** Argument style for a flag that takes a value. */
type FlagArgKind =
  | "preset"        // layout: built-in presets plus custom layouts
  | "starship"      // starship preset (dynamic from starship CLI)
  | "shell-toggle"  // "true" or "false"
  | "value"         // arbitrary value (no completion)
  | "number"        // numeric value
  | "command";      // command string

/** Single flag descriptor used by all three shell generators. */
interface FlagSpec {
  long: string;               // e.g. "layout" (without --)
  short?: string;             // e.g. "l" (without -)
  desc: string;
  arg?: FlagArgKind;          // if present, flag takes an argument
  repeatable?: boolean;       // e.g. --env can be specified multiple times
}

/**
 * Canonical subcommand list.
 * Changing this table automatically updates bash, zsh, and fish.
 * completions.test.ts checks its names against SUBCOMMAND_NAMES (the dispatch registry), so a new command is never missed.
 */
export const SUBCOMMAND_SPECS: readonly SubcommandSpec[] = [
  { name: "add",          desc: "Register a project" },
  { name: "remove",       desc: "Remove a project" },
  { name: "list",         desc: "List registered projects" },
  { name: "set",          desc: "Set a config value" },
  { name: "config",       desc: "Show current config" },
  { name: "setup",        desc: "Interactive setup wizard" },
  { name: "completions",  desc: "Generate shell completions" },
  { name: "doctor",       desc: "Check terminal setup (Ghostty config, Rex server)" },
  { name: "open",         desc: "Focus a running workspace or launch a stopped one (no name: pick)" },
  { name: "inspect",      desc: "Inspect exact native workspace panes" },
  { name: "title",        desc: "Read, set or reset native titles" },
  { name: "focus",        desc: "Focus an existing workspace pane" },
  { name: "status",       desc: "Show workspace status across all projects" },
  { name: "switch",       desc: "Alias for open" },
  { name: "snapshot",     desc: "Manage context snapshots" },
  { name: "briefing",     desc: "Morning briefing across all projects" },
  { name: "ports",        desc: "Show port assignments across projects" },
  { name: "export",       desc: "Export config as .summon file" },
  { name: "freeze",       desc: "Save current config as a reusable layout" },
  { name: "keybindings",  desc: "Generate Ghostty key table or Rex palette action" },
  { name: "layout",       desc: "Manage custom layouts" },
  { name: "session",      desc: "Launch a saved multi-project session" },
  { name: "trust",        desc: "Trust the .summon file in a directory" },
  { name: "clean",        desc: "Close an empty Rex session and clear its files" },
];

/**
 * Canonical flag list.
 * Long names must match the entries in CLI_FLAGS (from config.ts).
 * All three shell generators derive their flag completions from this table.
 */
const FLAG_SPECS: FlagSpec[] = [
  { long: "help",              short: "h", desc: "Show help" },
  { long: "version",           short: "v", desc: "Show version" },
  { long: "layout",            short: "l", desc: "Layout preset or tree DSL", arg: "preset" },
  { long: "editor",            short: "e", desc: "Editor command",            arg: "command" },
  { long: "panes",             short: "p", desc: "Number of editor panes",    arg: "number" },
  { long: "editor-size",                   desc: "Editor width %",            arg: "number" },
  { long: "sidebar",           short: "s", desc: "Sidebar command",           arg: "command" },
  { long: "shell",                         desc: "Shell pane (true, false, or command)", arg: "shell-toggle" },
  { long: "auto-resize",                   desc: "Enable auto-resize" },
  { long: "no-auto-resize",                desc: "Disable auto-resize" },
  { long: "clean",                         desc: "Auto-close stale panes from prior session" },
  { long: "no-clean",                      desc: "Skip auto-close of Ghostty-restored panes" },
  { long: "starship-preset",               desc: "Starship prompt preset name", arg: "starship" },
  { long: "env",                           desc: "Set environment variable (KEY=VALUE)", arg: "value", repeatable: true },
  { long: "font-size",                     desc: "Font size in points",        arg: "number" },
  { long: "on-start",                      desc: "Run command before workspace creation", arg: "command" },
  { long: "new-window",                    desc: "Open in new window (new Rex session)" },
  { long: "new-tab",                       desc: "Open in a new terminal tab" },
  { long: "no-project-config",             desc: "Skip loading project-level config file" },
  { long: "fullscreen",                    desc: "Start in fullscreen mode" },
  { long: "maximize",                      desc: "Start maximized" },
  { long: "float",                         desc: "Float window on top" },
  { long: "dry-run",           short: "n", desc: "Print the launch script or request, or the switch a real run makes" },
  { long: "set",                           desc: "Set native title override", arg: "value" },
  { long: "reset",                         desc: "Clear native title override" },
  { long: "detach-tab",                    desc: "Add opt-in detach-tab navigation binding" },
  { long: "json",                          desc: "Print JSON (inspect, list, ports)" },
  { long: "verbose",                       desc: "Show verbose output (e.g. resolved config paths)" },
  // --once is a subcommand flag (status), included in CLI_FLAGS for bash completion
  { long: "once",                          desc: "Print status table once and exit" },
  // --orphans is a subcommand flag (clean), included in CLI_FLAGS like --once
  { long: "orphans",                       desc: "Review earlier launches (clean)" },
];

/**
 * Flags that only one subcommand reads (FE-M3 #728). They are not launch flags, so they stay out
 * of CLI_FLAGS and FLAG_SPECS; bash and fish offer each one only after its own command.
 * completions.test.ts checks the owners against the ones src/index.ts accepts without a warning.
 */
export const COMMAND_FLAG_SPECS: ReadonlyArray<{ command: string; long: string; desc: string }> = [
  { command: "doctor",      long: "fix", desc: "Apply recommended settings and remove stale locks" },
  { command: "keybindings", long: "vim", desc: "Use vim-style keys (hjkl)" },
  { command: "session",     long: "all", desc: "Launch every registered project" },
];

// Verify at module load that FLAG_SPECS covers all CLI_FLAGS entries.
// This is a development-time consistency guard — if CLI_FLAGS gains a new entry,
// FLAG_SPECS must be updated too (and vice versa).
/* istanbul ignore next */
if (process.env["NODE_ENV"] !== "test") {
  const specLongs = new Set(FLAG_SPECS.map(f => `--${f.long}`));
  const specShorts = new Set(FLAG_SPECS.filter(f => f.short).map(f => `-${f.short}`));
  for (const flag of CLI_FLAGS) {
    if (!specLongs.has(flag) && !specShorts.has(flag)) {
      process.stderr.write(
        `summon completions: FLAG_SPECS is missing entry for CLI_FLAGS "${flag}" — update FLAG_SPECS in completions.ts\n`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Shell-specific generators
// ---------------------------------------------------------------------------

/**
 * Built-in presets are embedded in every script; `summon layout list --names` prints only
 * custom layouts, so zsh and bash append its output at completion time (FE-M3).
 */
const PRESET_NAMES = getPresetNames().join(" ");

/**
 * FE-M3: bash's `compgen -W` expands every word (a `$(...)` in a name runs), so the bash script keeps only names
 * Summon itself accepts: layouts and sessions (LAYOUT_NAME_RE), projects (PROJECT_NAME_RE). The patterns are
 * valid POSIX extended regular expressions. zsh `compadd -a` and fish `(...)` candidates are never re-evaluated; zsh
 * and fish still apply the same session and project filters, so all three shells offer the same names (those
 * `summon session list` and `summon list` accept), never a hand-made name with control characters.
 */
const BASH_LAYOUT_FILTER = `command grep -E '${LAYOUT_NAME_RE.source}'`;
const BASH_PROJECT_FILTER = `command grep -E '${PROJECT_NAME_RE.source}'`;

export function generateZshCompletion(): string {
  const configKeys = VALID_KEYS.join(" ");
  const booleanKeyCheck = [...BOOLEAN_KEYS].map(k => `"\${words[2]}" == "${k}"`).join(" || ");

  // Build subcommand list from SUBCOMMAND_SPECS
  const subcommandLines = SUBCOMMAND_SPECS
    .map(s => `    '${s.name}:${s.desc}'`)
    .join("\n");

  // Build _arguments flag entries from FLAG_SPECS.
  // Flags with a short form use zsh brace-alternation: '(-s --long)'{-s,--long}'[desc]'
  const argLines = FLAG_SPECS.map(f => {
    const long = `--${f.long}`;

    if (f.arg === "preset") {
      if (f.short) {
        return `    '(-${f.short} ${long})'{-${f.short},${long}}'[${f.desc}]:preset:->layout_preset' \\`;
      }
      return `    '${long}[${f.desc}]:preset:->layout_preset' \\`;
    }
    if (f.arg === "starship") {
      return `    '${long}[${f.desc}]:preset:->starship_preset' \\`;
    }
    if (f.arg === "shell-toggle") {
      return `    '${long}[${f.desc}]:value:(true false)' \\`;
    }
    if (f.arg === "value") {
      const rep = f.repeatable ? "*" : "";
      return `    '${rep}${long}[${f.desc}]:var:' \\`;
    }
    if (f.arg === "command" || f.arg === "number") {
      const argLabel = f.arg === "number" ? "count" : "command";
      if (f.short) {
        return `    '(-${f.short} ${long})'{-${f.short},${long}}'[${f.desc}]:${argLabel}:' \\`;
      }
      return `    '${long}[${f.desc}]:${argLabel}:' \\`;
    }

    // Boolean flags (no argument)
    if (f.short) {
      return `    '(-${f.short} ${long})'{-${f.short},${long}}'[${f.desc}]' \\`;
    }
    return `    '${long}[${f.desc}]' \\`;
  }).join("\n");

  return `#compdef summon

_summon() {
  local -a subcommands=(
${subcommandLines}
  )

  local -a config_keys=(${configKeys})
  local -a custom_layouts=(\${(f)"$(summon layout list --names 2>/dev/null)"})
  local -a layout_presets=(${PRESET_NAMES} $custom_layouts)
  local projects_file="\${HOME}/.config/summon/projects"
  local sessions_dir="\${HOME}/.config/summon/sessions"
  local -a session_names=()
  if [[ -d "$sessions_dir" ]]; then
    session_names=(\${(f)"$(ls "$sessions_dir" 2>/dev/null | ${BASH_LAYOUT_FILTER})"})
  fi

  # Read project names dynamically
  local -a project_names=()
  if [[ -f "$projects_file" ]]; then
    project_names=(\${(f)"$(cut -d= -f1 "$projects_file" | ${BASH_PROJECT_FILTER})"})
  fi

  _arguments -C \\
${argLines}
    '1: :->cmd' \\
    '*::arg:->args'

  case "$state" in
    layout_preset)
      compadd -a layout_presets
      return
      ;;
    starship_preset)
      local -a starship_presets
      starship_presets=(\${(f)"$(starship preset --list 2>/dev/null)"})
      compadd -a starship_presets
      return
      ;;
    cmd)
      _describe 'command' subcommands
      compadd -a project_names
      _files -/
      ;;
    args)
      case "\${words[1]}" in
        remove|inspect|focus|title|open|switch)
          compadd -a project_names
          ;;
        clean)
          compadd -a project_names
          compadd -- --orphans
          ;;
        set)
          if (( CURRENT == 2 )); then
            compadd -a config_keys
          elif [[ "\${words[2]}" == "layout" ]]; then
            compadd -a layout_presets
          elif [[ ${booleanKeyCheck} ]]; then
            compadd true false
          elif [[ "\${words[2]}" == "starship-preset" ]]; then
            local -a sp=(\${(f)"$(starship preset --list 2>/dev/null)"})
            compadd -a sp
          fi
          ;;
        add)
          if (( CURRENT == 3 )); then
            _directories
          fi
          ;;
        completions)
          if (( CURRENT == 2 )); then
            compadd zsh bash fish
          fi
          ;;
        doctor)
          if (( CURRENT == 2 )); then
            compadd -- --fix
          fi
          ;;
        status)
          if (( CURRENT == 2 )); then
            compadd -- --once
          fi
          ;;
        snapshot)
          if (( CURRENT == 2 )); then
            compadd save show clear
          fi
          ;;
        keybindings)
          if (( CURRENT == 2 )); then
            compadd -- rex --vim --detach-tab
          fi
          ;;
        freeze)
          compadd -a custom_layouts
          ;;
        export)
          _files
          ;;
        trust)
          _directories
          ;;
        layout)
          if (( CURRENT == 2 )); then
            compadd create save list show delete edit
          elif (( CURRENT == 3 )); then
            case "\${words[2]}" in
              show|delete|edit)
                compadd -a custom_layouts
                ;;
            esac
          fi
          ;;
        session)
          if (( CURRENT == 2 )); then
            compadd -- --all add remove list show
            compadd -a session_names
          elif (( CURRENT == 3 )); then
            case "\${words[2]}" in
              show|remove)
                compadd -a session_names
                ;;
            esac
          fi
          ;;
      esac
      ;;
  esac
}

compdef _summon summon
`;
}

export function generateBashCompletion(): string {
  const configKeys = VALID_KEYS.join(" ");
  const flagsList = CLI_FLAGS.join(" ");
  const booleanKeyCheck = [...BOOLEAN_KEYS].map(k => `"\${words[2]}" == "${k}"`).join(" || ");

  // Build subcommand string from SUBCOMMAND_SPECS
  const subcommandList = SUBCOMMAND_SPECS.map(s => s.name).join(" ");
  // FE-M3: a command's own flag joins the launch flags when the word starts with a dash.
  const commandFlagCases = COMMAND_FLAG_SPECS
    .map(f => `      ${f.command}) command_flags="--${f.long}" ;;`)
    .join("\n");

  return `_summon() {
  local cur prev words cword
  if type _init_completion &>/dev/null; then
    _init_completion || return
  else
    COMPREPLY=()
    local cur="\${COMP_WORDS[COMP_CWORD]}"
    local prev="\${COMP_WORDS[COMP_CWORD-1]}"
    local words=("\${COMP_WORDS[@]}")
    local cword=$COMP_CWORD
  fi

  local subcommands="${subcommandList}"
  local config_keys="${configKeys}"
  local custom_layouts
  custom_layouts=$(summon layout list --names 2>/dev/null | ${BASH_LAYOUT_FILTER})
  local layout_presets="${PRESET_NAMES} $custom_layouts"
  local projects_file="\${HOME}/.config/summon/projects"
  local sessions_dir="\${HOME}/.config/summon/sessions"
  local session_names=""
  if [[ -d "$sessions_dir" ]]; then
    session_names=$(ls "$sessions_dir" 2>/dev/null | ${BASH_LAYOUT_FILTER})
  fi

  local project_names=""
  if [[ -f "$projects_file" ]]; then
    project_names=$(cut -d= -f1 "$projects_file" | ${BASH_PROJECT_FILTER})
  fi

  # Complete flags
  case "$prev" in
    -l|--layout)
      COMPREPLY=($(compgen -W "$layout_presets" -- "$cur"))
      return ;;
    --shell)
      COMPREPLY=($(compgen -W "true false" -- "$cur"))
      return ;;
    --starship-preset)
      local sp
      sp=$(starship preset --list 2>/dev/null)
      COMPREPLY=($(compgen -W "$sp" -- "$cur"))
      return ;;
    completions)
      COMPREPLY=($(compgen -W "zsh bash fish" -- "$cur"))
      return ;;
  esac

  if [[ "\${words[1]}" == "clean" && "$cur" == -* ]]; then
    COMPREPLY=($(compgen -W "--orphans" -- "$cur"))
    return
  fi

  if [[ "$cur" == -* ]]; then
    local command_flags=""
    case "\${words[1]}" in
${commandFlagCases}
    esac
    COMPREPLY=($(compgen -W "${flagsList} $command_flags" -- "$cur"))
    return
  fi

  # First positional: subcommands + project names + directories
  if (( cword == 1 )); then
    COMPREPLY=($(compgen -W "$subcommands $project_names" -- "$cur"))
    COMPREPLY+=($(compgen -d -- "$cur"))
    return
  fi

  # Context-specific completions
  case "\${words[1]}" in
    remove|inspect|focus|title|open|switch|clean)
      COMPREPLY=($(compgen -W "$project_names" -- "$cur"))
      ;;
    set)
      if (( cword == 2 )); then
        COMPREPLY=($(compgen -W "$config_keys" -- "$cur"))
      elif [[ "\${words[2]}" == "layout" ]]; then
        COMPREPLY=($(compgen -W "$layout_presets" -- "$cur"))
      elif [[ ${booleanKeyCheck} ]]; then
        COMPREPLY=($(compgen -W "true false" -- "$cur"))
      elif [[ "\${words[2]}" == "starship-preset" ]]; then
        local sp
        sp=$(starship preset --list 2>/dev/null)
        COMPREPLY=($(compgen -W "$sp" -- "$cur"))
      fi
      ;;
    add)
      if (( cword == 3 )); then
        COMPREPLY=($(compgen -d -- "$cur"))
      fi
      ;;
    status)
      COMPREPLY=($(compgen -W "--once" -- "$cur"))
      ;;
    snapshot)
      COMPREPLY=($(compgen -W "save show clear" -- "$cur"))
      ;;
    doctor)
      COMPREPLY=($(compgen -W "--fix" -- "$cur"))
      ;;
    keybindings)
      COMPREPLY=($(compgen -W "rex --vim --detach-tab" -- "$cur"))
      ;;
    freeze)
      COMPREPLY=($(compgen -W "$custom_layouts" -- "$cur"))
      ;;
    export)
      COMPREPLY=($(compgen -f -- "$cur"))
      ;;
    layout)
      if (( cword == 2 )); then
        COMPREPLY=($(compgen -W "create save list show delete edit" -- "$cur"))
      elif (( cword == 3 )); then
        case "\${words[2]}" in
          show|delete|edit)
            COMPREPLY=($(compgen -W "$custom_layouts" -- "$cur"))
            ;;
        esac
      fi
      ;;
    session)
      if (( cword == 2 )); then
        COMPREPLY=($(compgen -W "--all add remove list show $session_names" -- "$cur"))
      elif (( cword == 3 )); then
        case "\${words[2]}" in
          show|remove)
            COMPREPLY=($(compgen -W "$session_names" -- "$cur"))
            ;;
        esac
      fi
      ;;
  esac
}

complete -F _summon summon
`;
}

export function generateFishCompletion(): string {
  // FE-M3: the names are written into the sourced script, so a hand-made file name never reaches it.
  const customLayouts = listCustomLayouts().filter((name) => LAYOUT_NAME_RE.test(name)).join(" ");
  const layoutNames = [PRESET_NAMES, customLayouts].filter(Boolean).join(" ");
  const customLayoutLines = customLayouts
    ? `complete -c summon -n '__fish_seen_subcommand_from layout' -n '__fish_seen_subcommand_from show delete edit' -n '__fish_is_nth_token 3' -a '${customLayouts}' -d 'Custom layout'
complete -c summon -n '__fish_seen_subcommand_from freeze' -n '__fish_is_nth_token 2' -a '${customLayouts}' -d 'Custom layout'
`
    : "";
  const configKeys = VALID_KEYS.join(" ");
  // Inside the fish single-quoted `-a` argument, where only `\` and `'` are special, so both are escaped (`\` first).
  // The filters keep only the names Summon accepts (FE-M3 follow-up), as bash and zsh do. The name patterns hold
  // neither character (tested), so the nested quoting inside the command substitution needs no more escaping.
  const fishFilter = (filter: string): string => filter.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
  const projects = `(cut -d= -f1 ~/.config/summon/projects 2>/dev/null | ${fishFilter(BASH_PROJECT_FILTER)})`;
  const sessions = `(ls ~/.config/summon/sessions 2>/dev/null | ${fishFilter(BASH_LAYOUT_FILTER)})`;

  // Build subcommand completion lines from SUBCOMMAND_SPECS
  const subcommandLines = SUBCOMMAND_SPECS
    .map(s => `complete -c summon -n '__fish_use_subcommand' -a '${s.name}' -d '${s.desc}'`)
    .join("\n");

  // Build flag completion lines from FLAG_SPECS
  // --once is a status-specific flag — rendered with subcommand guard, not as a global flag.
  // --layout is rendered separately with preset values appended, so skip it here.
  const globalFlagLines = FLAG_SPECS
    .filter(f => !["once", "orphans", "layout", "set", "reset", "detach-tab"].includes(f.long))
    .map(f => {
      const short = f.short ? ` -s ${f.short}` : "";
      return `complete -c summon -l ${f.long}${short} -d '${f.desc}'`;
    })
    .join("\n");

  const commandFlagLines = COMMAND_FLAG_SPECS
    .map(f => `complete -c summon -n '__fish_seen_subcommand_from ${f.command}' -l ${f.long} -d '${f.desc}'`)
    .join("\n");

  // File completion stays off (-f) except on the first word (the launch target) and the
  // arguments that take a path: add <name> <path>, trust [path] and export [path] (FE-M3).
  return `# summon fish completion
# Setup: summon completions fish | source
complete -c summon -f
${subcommandLines}
complete -c summon -n '__fish_use_subcommand' -a '${projects}' -d 'Project'
complete -c summon -n '__fish_use_subcommand' -a '(__fish_complete_directories)'
${globalFlagLines}
${commandFlagLines}
complete -c summon -l layout -s l -d 'Layout preset or tree DSL' -a '${layoutNames}'
complete -c summon -n '__fish_seen_subcommand_from inspect focus title open switch clean' -a '${projects}' -d 'Project'
complete -c summon -n '__fish_seen_subcommand_from remove' -n 'not __fish_seen_subcommand_from session' -a '${projects}' -d 'Project'
complete -c summon -n '__fish_seen_subcommand_from add' -n '__fish_is_nth_token 3' -n 'not __fish_seen_subcommand_from session' -a '(__fish_complete_directories)'
complete -c summon -n '__fish_seen_subcommand_from trust' -a '(__fish_complete_directories)'
complete -c summon -n '__fish_seen_subcommand_from export' -F
complete -c summon -n '__fish_seen_subcommand_from title' -l set -r -d 'Set title override'
complete -c summon -n '__fish_seen_subcommand_from title' -l reset -d 'Clear title override'
complete -c summon -n '__fish_seen_subcommand_from keybindings' -l detach-tab -d 'Include detach-tab binding'
complete -c summon -n '__fish_seen_subcommand_from keybindings' -n '__fish_is_nth_token 2' -a 'rex' -d 'Rex palette action'
complete -c summon -n '__fish_seen_subcommand_from status' -l once -d 'Print status table once and exit'
complete -c summon -n '__fish_seen_subcommand_from clean' -l orphans -d 'Review earlier launches'
complete -c summon -n '__fish_seen_subcommand_from completions' -n '__fish_is_nth_token 2' -a 'zsh bash fish' -d 'Shell'
complete -c summon -n '__fish_seen_subcommand_from snapshot' -n '__fish_is_nth_token 2' -a 'save show clear' -d 'Snapshot action'
complete -c summon -n '__fish_seen_subcommand_from set' -n '__fish_is_nth_token 2' -a '${configKeys}' -d 'Config key'
complete -c summon -n '__fish_seen_subcommand_from set' -n '__fish_is_nth_token 3' -n '__fish_seen_subcommand_from layout' -a '${layoutNames}' -d 'Layout'
complete -c summon -n '__fish_seen_subcommand_from layout' -n '__fish_is_nth_token 2' -a 'create save list show delete edit' -d 'Layout action'
${customLayoutLines}complete -c summon -n '__fish_seen_subcommand_from session' -n 'not __fish_seen_subcommand_from add remove list show' -a 'add remove list show' -d 'Session action'
complete -c summon -n '__fish_seen_subcommand_from session' -n '__fish_is_nth_token 2' -a '${sessions}' -d 'Session'
complete -c summon -n '__fish_seen_subcommand_from session' -n '__fish_seen_subcommand_from show remove' -n '__fish_is_nth_token 3' -a '${sessions}' -d 'Session'
`;
}
