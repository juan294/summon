import { bold, cyan, dim } from "../ui/ansi.js";
import { VALID_KEYS } from "../config.js";

// eslint-disable-next-line no-control-regex
const ANSI_STRIP_RE = /\x1b\[[0-9;]*m/g;

function visibleLen(s: string): number {
  return s.replace(ANSI_STRIP_RE, "").length;
}

function wrapHelpLine(s: string, maxVisible: number): string {
  if (maxVisible <= 0) return "";
  if (visibleLen(s) <= maxVisible) return s;

  // Find the indent of the description column by scanning the plain text:
  // lines look like "  --flag <arg>          Description text"
  // We find the position where the description starts (after the leading spaces +
  // flag + padding) so the continuation line aligns there.
  const plain = s.replace(ANSI_STRIP_RE, "");
  // Detect the description column: find the last run of 2+ spaces after non-space content
  const descColMatch = plain.match(/^(\s*\S.*?\s{2,})/);
  const descCol = descColMatch ? descColMatch[1]!.length : 0;
  const indent = " ".repeat(descCol);

  const lines: string[] = [];
  let remaining = s;

  while (visibleLen(remaining) > maxVisible) {
    // Find split point at maxVisible visible chars
    let visible = 0;
    let i = 0;
    let lastSpaceI = -1;

    while (i < remaining.length && visible < maxVisible) {
      if (remaining[i] === "\x1b") {
        // Skip ANSI escape sequence
        const end = remaining.indexOf("m", i);
        if (end !== -1) {
          i = end + 1;
          continue;
        }
      }
      if (remaining[i] === " ") {
        lastSpaceI = i;
      }
      visible++;
      i++;
    }

    // Split at last space if found, otherwise hard-break at i
    const splitAt = lastSpaceI !== -1 ? lastSpaceI : i;
    lines.push(remaining.slice(0, splitAt));
    remaining = indent + remaining.slice(splitAt).trimStart();
  }

  lines.push(remaining);
  return lines.join("\n");
}

async function buildHelp(): Promise<string> {
  // When stdout is not a TTY (e.g. piped), use a generous default so help text is not truncated
  const termWidth = Math.min(process.stdout.columns || 120, 120);
  const h = (s: string) => bold(cyan(s));
  const cmd = (s: string) => cyan(s);
  const note = (s: string) => dim(s);
  // Wrap a line to fit within terminal width, accounting for ANSI codes
  const wrap = (s: string): string => wrapHelpLine(s, termWidth);

  // PE-L1 (#553): lazy-import setup-gallery only when help is actually requested
  // FE-L2 (#552): build layout lines dynamically from LAYOUT_INFO (removes hardcoded duplicate block)
  const { LAYOUT_INFO } = await import("../setup-gallery.js");
  const commandGroups: Array<[string, Array<[string, string]>]> = [
    ["LAUNCH", [
      ["summon <target>", `Launch workspace (project name, path, or '.')`],
      ["summon title <project> [pane]", `Read/set/reset native titles`],
      ["summon focus <project> [pane]", `Focus an exact existing pane`],
      ["summon inspect <project>", `Inspect native panes (--json)`],
      ["summon open [project]", `Focus a running workspace or launch a stopped one ${note("(alias: switch; no name: pick)")}`],
    ]],
    ["SESSIONS", [
      ["summon session <name>", `Launch a saved multi-project session`],
      ["summon session --all", `Launch every registered project`],
      ["summon session add <name> ...", `Save a session (replaces one of that name)`],
      ["summon session remove <name>", `Delete a session`],
      ["summon session list", `List saved sessions`],
      ["summon session show <name>", `Print the project list for a session`],
    ]],
    ["PROJECTS", [
      ["summon add <name> <path>", `Register a project name -> path mapping`],
      ["summon remove <name>", `Remove a registered project`],
      ["summon list", `List all registered projects (--json)`],
    ]],
    ["CONFIG", [
      ["summon set <key> [value]", `Set a machine-level config value`],
      ["summon config", `Show current machine configuration`],
      ["summon setup", `Configure workspace defaults interactively`],
      ["summon freeze <name>", `Save current resolved config as a reusable layout`],
      ["summon export [path]", `Export config as a .summon project file`],
    ]],
    ["LAYOUT", [
      ["summon layout <action>", `Manage custom layouts (create, save, list, show, delete, edit)`],
      ["summon keybindings", `Generate Ghostty key table for workspace navigation`],
      ["summon keybindings --vim", `Use vim-style keys (hjkl) instead of arrows`],
      ["summon keybindings rex", `Print the Rex palette action that opens a workspace`],
    ]],
    ["MONITORING", [
      ["summon status", `Interactive workspace status dashboard`],
      ["summon status --once", `Print status table once and exit`],
      ["summon briefing", `Morning briefing across all projects`],
      ["summon ports", `Show port assignments and detect conflicts (--json)`],
      ["summon snapshot <action>", `Manage context snapshots (save, show, clear)`],
    ]],
    ["TOOLS", [
      ["summon doctor", `Check terminal setup (Ghostty config, Rex server)`],
      ["summon doctor --fix", `Auto-add missing settings, remove stale locks (backs up first)`],
      ["summon completions <shell>", `Generate shell completion script (zsh, bash, fish)`],
      ["summon trust [path]", `Trust the .summon file in the given directory (default: current)`],
      ["summon clean <project>", `Close an empty Rex session and clear its launch files (--orphans: earlier launches)`],
    ]],
  ];
  // UX-L2 (#730): every command description starts at one column, two spaces past the longest
  // name. Names keep single spaces, so wrapHelpLine finds the column at the first 2+ space gap.
  const nameWidth = Math.max(...commandGroups.flatMap(([, rows]) => rows.map(([name]) => name.length)));
  const commandLines = commandGroups.flatMap(([heading, rows]) => [
    h(heading),
    ...rows.map(([name, desc]) => wrap(`  ${cmd(name)}${" ".repeat(nameWidth - name.length + 2)}${desc}`)),
    "",
  ]);

  const layoutLines = Object.entries(LAYOUT_INFO).map(([name, info]) => {
    const nameCol = name.padEnd(14);
    return wrap(`  ${nameCol}${info.desc}`);
  });

  return [
    wrap(`${bold(`summon v${__VERSION__}`)} ${note("-- Launch multi-pane terminal workspaces (Ghostty or Rex)")}`),
    "",
    wrap(`${bold("Usage:")} summon <command|target> [options]`),
    "",
    ...commandLines,
    bold("Options:"),
    wrap(`  -h, --help                  Show this help message`),
    wrap(`  -v, --version               Show version number`),
    wrap(`  -l, --layout <name>         Use a layout preset or custom layout`),
    wrap(`                              ${note("Tree layout DSL: summon <path> --layout 'root(left right)'")}`),
    wrap(`  -e, --editor <cmd>          Override editor command`),
    wrap(`  -p, --panes <n>             Override number of editor panes`),
    wrap(`  --editor-size <n>           Override editor width %`),
    wrap(`  -s, --sidebar <cmd>         Override sidebar command`),
    wrap(`  --shell <value>             Shell pane: true, false, or a command`),
    wrap(`  --auto-resize               Resize sidebar to match editor-size (default: on)`),
    wrap(`  --no-auto-resize            Disable auto-resize`),
    wrap(`  --clean                     Auto-close stale panes from prior Ghostty session (default: off)`),
    wrap(`  --no-clean                  Skip auto-close of Ghostty-restored panes`),
    wrap(`  --starship-preset <preset>  Starship prompt preset name (per-workspace)`),
    wrap(`  --env <KEY=VALUE>           Set environment variable (repeatable; e.g. --env PORT=3000)`),
    wrap(`  --font-size <n>             Override font size for workspace panes`),
    wrap(`  --on-start <cmd>            Run command before workspace creation`),
    wrap(`  --new-window                Open workspace in a new terminal window (a fresh session under Rex)`),
    wrap(`  --new-tab                   Open workspace in a new terminal tab`),
    wrap(`  --no-project-config         Skip the .summon file (do not require trust)`),
    wrap(`  --fullscreen                Start workspace in fullscreen mode`),
    wrap(`  --maximize                  Start workspace maximized`),
    wrap(`  --float                     Float workspace window on top`),
    wrap(`  -n, --dry-run               Print the generated launch script or request without launching`),
    wrap(`                              ${note("Launches only (a target, open, switch, a session); other commands refuse it")}`),
    wrap(`                              ${note("A running Rex workspace: previews the real run's switch, or its refusal (exit 2)")}`),
    "",
    bold("Config keys:") + note(" (set via 'summon set <key> <value>' or in .summon file)"),
    wrap(`  editor          Command for coding panes (set during setup)`),
    wrap(`  secondary-editor  Alternate editor command for secondary panes`),
    wrap(`  sidebar         Command for sidebar pane (default: lazygit)`),
    wrap(`  panes           Number of editor panes (default: 2)`),
    wrap(`  editor-size     Width % for editor grid (default: 75)`),
    wrap(`  shell           Shell pane: true, false, or command (default: true)`),
    wrap(`  layout          Default layout preset or custom layout name`),
    wrap(`  auto-resize     Resize sidebar to match editor-size (default: on)`),
    wrap(`  clean           Auto-close Ghostty-restored panes on launch (default: off)`),
    wrap(`  starship-preset Starship prompt theme preset (per-workspace)`),
    wrap(`  new-window      Open workspace in a new window (default: false)`),
    wrap(`  new-tab         Open workspace in a new tab (default: false)`),
    wrap(`  fullscreen      Start workspace in fullscreen (default: false)`),
    wrap(`  maximize        Start workspace maximized (default: false)`),
    wrap(`  float           Float workspace window on top (default: false)`),
    wrap(`  font-size       Font size in points for workspace panes`),
    wrap(`  on-start        Command to run before workspace launches`),
    "",
    bold("Config-only keys") + note(" (no CLI flag):"),
    wrap(`  on-stop         Command to run when workspace exits (available as config key only)`),
    wrap(`  env.<KEY>       Environment variable passed to all panes (e.g. env.PORT=3000)`),
    "",
    bold("Layouts:"),
    ...layoutLines,
    "",
    bold("Per-project config:"),
    wrap(`  Place a .summon file in your project root with key=value pairs.`),
    wrap(`  Project config overrides machine config; CLI flags override both.`),
    wrap(`  Custom layouts support tree DSL syntax for advanced pane arrangements.`),
    wrap(`  Example: summon <path> --layout 'root(left right)'`),
    wrap(`  Note: .summon files can specify commands that will be executed.`),
    wrap(`  Review .summon files before running summon in untrusted directories.`),
    "",
    note("Requires: macOS and either Ghostty 1.3.1+ (1.4.0 recommended security baseline) or Rex (beta)"),
    "",
    bold("Examples:"),
    wrap(`  summon .                        Launch workspace in current directory`),
    wrap(`  summon myapp                    Launch workspace for registered project`),
    wrap(`  summon add myapp ~/code/app     Register a project`),
    wrap(`  summon set editor vim           Set the editor command`),
    wrap(`  summon . --layout minimal       Launch with minimal preset`),
    wrap(`  summon . --shell "npm run dev"  Launch with custom shell command`),
    wrap(`  summon doctor                   Check terminal setup`),
    wrap(`  summon freeze mysetup           Save current config as reusable layout`),
    "",
    note("Run 'summon <command> --help' for details on each command."),
    note("Docs & more: https://github.com/juan294/summon#readme"),
  ].join("\n");
}

const SUBCOMMAND_HELP: Record<string, string> = {
  add: `Usage: summon add <name> <path>

Register a project directory with a short name for quick launching.`,

  remove: `Usage: summon remove <name>

Remove a previously registered project by name.`,

  set: `Usage: summon set <key> [value]

Set a machine-level config value. Omit value to remove the key (resets to default).

Valid keys: ${VALID_KEYS.join(", ")}, env.<KEY>`,

  list: `Usage: summon list [--json]

List all registered projects and their paths.

  --json    Print one JSON array of {"name", "directory"} objects, in registry order`,

  config: `Usage: summon config

Show all current machine-level configuration values.`,

  setup: `Usage: summon setup

Interactively configure your workspace defaults (editor, sidebar, layout, shell).
Settings are saved to ~/.config/summon/config.
You can also set individual values with: summon set <key> <value>`,

  completions: `Usage: summon completions <shell>

Generate shell completion script. Supported shells: zsh, bash, fish.

Setup (add to your shell config):
  zsh:   eval "$(summon completions zsh)"
  bash:  eval "$(summon completions bash)"
  fish:  summon completions fish | source`,

  title: `Usage: summon title <project> [pane] [--set <text> | --reset]

Read a title override, set it with --set, or clear it with --reset.
Default target: the current tab containing the recorded root (the window label under Rex). An explicit pane targets that pane (its block label under Rex).
Titles support ordinary Unicode up to 256 codepoints; controls and bidi overrides are rejected.
Unavailable capability or target exits 2. After an unknown mutation outcome, read the title before retrying.`,

  inspect: `Usage: summon inspect <project> [--json]

Read stored workspace state and exact native pane observations without activating the terminal (Ghostty terminal ids, or Rex block ids).
Legacy records require an explicit relaunch to capture native identity. Unavailable targets exit 2.`,

  clean: `Usage: summon clean <project> [--orphans]

Close the project's Rex session when Summon's own check shows it empty (no blocks), then
try to save a snapshot, mark the record ended and remove this launch's files.
If Git data is unavailable, that capture is skipped. Storage failures are retried
on the next status read. Refuses (exit 2) when
the session cannot be verified or still has panes, naming them. Rex has no conditional destroy:
anything added to the session between the check and the close is closed with it.

Options:
  --orphans  Review launches other than the current one: adopt or remove what the server
             confirms, close empty sessions, name what is left with the exact command that
             ends it, unless its launcher is still alive (never deletes an unreadable or
             unconfirmed launch file).`,

  focus: `Usage: summon focus <project> [pane]

Focus the recorded root or a named native pane by exact UUID.
Use summon inspect <project> to list valid names. Closed or legacy targets exit 2; no automatic relaunch.`,

  status: `Usage: summon status [--once]

Show workspace status across all registered projects.
Launches an interactive TUI dashboard with live refresh.

Options:
  --once  Print status table once and exit (non-interactive)

In TUI mode: ↑↓/jk navigate, Enter focuses active projects, restarts restored (Rex) ones or launches stopped ones, r refreshes,
? shows help (any key, such as Esc, closes the help and error screens), q quits.
Automatically uses --once when stdout is not a TTY (e.g., piped output).`,

  open: `Usage: summon open [project]

Without a project: interactively select a registered project, with status indicators.
With a project: act on it directly. A running workspace is focused (switched to), one Rex
restored after a server restart has its commands restarted in that session, a stopped one
launches a new workspace with the flags given, and one whose liveness cannot be read
(Rex server not answering) is refused with the reason (exit 2).`,

  switch: `Usage: summon switch [project]

Alias for 'summon open'. Switch to a running workspace or launch a stopped one.`,

  snapshot: `Usage: summon snapshot <save|show|clear> [project]

Manage workspace context snapshots.

Actions:
  save [--dir <path>] [--project <name>] [--layout <name>] [--launch <id>]
        Save a snapshot of the current project state. Without --layout it keeps the
        layout name of the workspace, else that of the last snapshot. --launch <id>
        (used by the workspace cleanup trap) saves only for the same open launch, and
        never over a snapshot that was saved after its Git reads began.
  show <project>    Display a saved snapshot
  clear <project>   Remove a saved snapshot`,

  ports: `Usage: summon ports [--json]

Show port assignments across all registered projects.
Detects ports from .summon env vars, package.json scripts, and framework defaults.
Highlights port conflicts when multiple projects use the same port.

Under Rex, the ports that running workspaces listen on are read live, with the
pane and the process that holds each one. A port that another project claims is
a conflict. Live ports from 49152 up (agents and helpers) are hidden unless a
project claims them; summon inspect <project> lists them.

  --json    Print the claims, every live port, the conflicts and the notes as one JSON object`,

  briefing: `Usage: summon briefing

Generate a structured morning report across all registered projects.
Shows overnight commits, dirty files, workspace status, and a prioritized
recommendation for where to start.`,

  doctor: `Usage: summon doctor [--fix] [--verbose]

Check your Ghostty configuration for recommended settings, and the Rex CLI, server and app
when Rex is installed. Exits with code 2 if issues are found.

Options:
  --fix      Auto-add missing recommended settings (backs up config first) and remove stale locks
  --verbose  Show config paths, versions, trust database details and available Rex server diagnostics`,

  export: `Usage: summon export [path]

Export current config as a .summon project file.
Writes to stdout by default. Optionally specify a path argument.

Examples:
  summon export > .summon          Write to .summon in current directory
  summon export .summon            Same, using path argument`,

  keybindings: `Usage: summon keybindings [--vim] [--detach-tab]
       summon keybindings rex

Generate Ghostty key table configuration for workspace pane navigation.
Output can be appended to ~/.config/ghostty/config.
Rex pane navigation is not generated: it lives in ~/.config/rex/init.lua (see docs/rex.md).

rex  Print the Rex palette action "Summon: Open workspace…" (a Lua file).
     Save it as ~/.config/rex/summon-workspace.lua, add require("summon-workspace")
     to ~/.config/rex/init.lua, then run: rex config reload

Options:
  --vim         Use vim-style keys (hjkl) instead of arrow keys
  --detach-tab  Add summon-nav:n = move_tab_to_new_window (Ghostty 1.4+ capability required).
                Moves the whole tab into its own window. Drag handles remain a Ghostty user
                preference. Only prints a snippet; no configuration file is changed.`,

  freeze: `Usage: summon freeze <name>

Save current resolved config (CLI + project + machine) as a reusable custom layout.

Examples:
  summon freeze mysetup         Save current config as "mysetup"
  summon . --layout mysetup     Launch with frozen layout`,

  layout: `Usage: summon layout <action> [name]

Manage custom layouts.

Actions:
  create <name>   Interactively build a custom layout
  save <name>     Save current machine config as a custom layout
  list            List all custom layouts
  show <name>     Show a custom layout's contents
  delete <name>   Delete a custom layout
  edit <name>     Open a custom layout file in your editor

Layout names must start with a letter and contain only letters, digits,
hyphens, and underscores. Built-in preset names cannot be used.`,

  session: `Usage: summon session <name>
          summon session --all
          summon session add <name> <project> [<project> ...]
          summon session remove <name>
          summon session list
          summon session show <name>

Launch a saved multi-project session. Each project opens in its own terminal tab (one Rex session per project under Rex).

Actions:
  <name>              Launch the named session
  --all               Launch every registered project
  add <name> ...      Save a session; replaces one of that name and prints its old projects
  remove <name>       Delete a saved session
  list                List all saved sessions
  show <name>         Print the project list for a session

Session names must start with a letter and contain only letters, digits, hyphens, and underscores.
Reserved names: add, remove, list, show, all.`,

  trust: `Usage: summon trust [path]

Mark the .summon file in the given directory as trusted.
Defaults to the current directory if no path is given.

A launch never runs an untrusted .summon file. On a terminal it shows the file and asks
"Trust this file and continue? [y/N]"; without a terminal it fails with exit 1, and
'summon session' skips the project. Running this command approves the file's
current contents.

Example:
  summon trust         Trust .summon in current directory
  summon trust ~/app   Trust .summon in ~/app`,
};

export async function showHelp(): Promise<void> {
  console.log(await buildHelp());
}

export function hasSubcommandHelp(subcommand: string): boolean {
  return Object.hasOwn(SUBCOMMAND_HELP, subcommand);
}

export function showSubcommandHelp(subcommand: string): void {
  console.log(SUBCOMMAND_HELP[subcommand]);
}
