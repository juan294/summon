# User Manual

Complete usage reference for summon.

## Prerequisites

- **Node.js >= 22.12**
- **macOS** (AppleScript is macOS-only)
- One of these terminals:
  - **[Ghostty](https://ghostty.org) 1.3.1+** with AppleScript enabled (default)
  - **Rex** (beta) with its `rex` CLI. Open the Rex app once so it installs its CLI.

Summon detects the terminal on each launch. There is no flag and no config key for it. The terminal that runs Summon decides:

| Where `summon` runs | Terminal used |
|---|---|
| Inside Rex (`TERM_PROGRAM=rex`) | Rex, on the server the terminal inherited (`REX_SERVER`, else the default socket). If the `rex` CLI is not found: Ghostty when installed (with a notice), otherwise the launch fails |
| Inside Ghostty (`TERM_PROGRAM=ghostty`) | Ghostty. Inherited `REX_*` variables are ignored |
| Inside another terminal (iTerm, Apple Terminal, VS Code, ...) | Ghostty when installed, otherwise Rex when its CLI is found |
| No `TERM_PROGRAM` (scripts, launchd, editors) | Rex when an inherited `REX_SERVER` answers `rex whoami`; otherwise Ghostty when installed, otherwise Rex when its CLI is found |

Summon looks for the `rex` CLI on `PATH`, then in `REX_BIN_DIR`, then inside `Rex.app` and `Rex Beta.app` under `/Applications` and `~/Applications`. `summon doctor` prints the terminal this shell launches in, and every `--dry-run` prints it on its `-- Backend:` line. See [Summon under Rex](rex.md) for the full Rex contract.

### Ghostty Configuration

With Ghostty, ensure AppleScript is enabled in your Ghostty config (it's on by default):

```
# ~/.config/ghostty/config
macos-applescript = true
```

On first use, macOS will prompt you to grant Automation permissions for your terminal to control Ghostty.

## Installation

```bash
npm i -g summon-ws
```

This installs the `summon` command.

## Updating

```bash
npm i -g summon-ws
```

Check your current version:

```bash
summon --version
```

## First Launch — Setup Wizard

The first time you run `summon` or `summon <path>` in a terminal (when no config file exists at `~/.config/summon/config`), an interactive setup wizard launches automatically. Other commands, such as `summon list` or `summon add`, do not use it up: the config file is created only when a setting is saved (by the wizard or by `summon set`) or when you press Ctrl+C at one of the wizard's prompts, so the first-run wizard stays skipped. If a later interactive launch needs an editor and none is configured, Summon shows “No editor configured” and opens setup to choose one. You can also set one with `summon set editor <command>`. Ctrl+C pressed between prompts, while Summon is still loading, ends Summon before the skip is recorded, and the wizard shows again on the next run. Run `summon setup` to start it again. A scripted or piped run never starts the wizard:

```bash
cd ~/code/myapp
summon .
```

The wizard walks you through five choices:

1. **Layout** — choose from 5 presets (minimal, pair, full, cli, btop) with ASCII diagrams
2. **Editor** — pick from detected editors (vim, nvim, emacs, claude, etc.) or enter a custom command
3. **Sidebar** — pick from detected tools (lazygit, gitui, tig, btop, etc.) or enter a custom command
4. **Shell pane** — plain shell, disabled, or a custom command (e.g. `npm run dev`)
5. **Starship prompt theme** — choose a Starship preset for per-workspace prompt theming (requires [Starship](https://starship.rs) installed). Color palette swatches are shown for presets with custom colors. Includes a "Random (surprise me!)" option.

At any choice, type `b`, `back` or `0` (any letter case) and press Enter to go back to the previous choice. Press `Ctrl+C` to exit the wizard without saving.

After confirming, the wizard:
- Saves your choices to `~/.config/summon/config`
- Checks that your chosen tools are installed (shows install hints for missing ones)
- Under Rex, skips the Ghostty install and Accessibility checks
- Continues to launch your workspace with the new settings

You can re-run the wizard anytime with `summon setup`.

### Skipping the wizard

The wizard only auto-triggers when:
- No config file exists, stdin and stdout are both terminals, and you run `summon` alone or `summon <path>`

A scripted or piped run never starts the wizard. With no editor from any source, it exits 1 with ``No editor configured. Run `summon setup` interactively or use: summon set editor <command>``. A dry run (`--dry-run`) never starts the wizard either, also in a terminal, and saves nothing: with no editor from any source it exits 1 with the same error. A Rex workspace that a real run switches to or refuses is the exception, as in a real run: the dry run previews that switch (exit 0) or refusal (exit 2) before the editor check. To skip the wizard, set the values directly:

```bash
summon set editor vim
summon set sidebar lazygit
summon set layout pair
summon .
```

### After setup

```bash
# Navigate between panes
#   Use Ghostty's native split navigation keybindings
#   Default: Ctrl+Shift+Arrow keys (or your custom keybindings)

# Zoom a pane
#   Use Ghostty's toggle_split_zoom keybinding
```

Under Rex, use Rex's own pane navigation, configured in `~/.config/rex/init.lua`.

## Command Reference

### `summon <target>`

Launch a workspace. The target can be:

- `.` -- current directory
- An absolute path (`/home/you/project`) or home-relative path (`~/project`)
- A registered project name (see `summon add`)

```bash
summon .
summon ~/code/myapp
summon myapp
```

A path to a registered project's directory launches under the registered name, also when you type it in another letter case or through a symlink. Any other directory takes its name from the folder name as stored on disk.

Under Rex the workspace opens in its own session. When you typed `summon` in a tab with a single pane, Summon closes that tab once the workspace is shown, so no empty launcher tab stays behind (the session it was in ends too when that was its only tab). Tabs with splits, workspace tabs and failed launches are left alone, and so is any launch that printed a note or a warning for you to read, ran an `on-start` hook, or installed a missing tool. See [Summon under Rex](rex.md#seeing-a-workspace-in-the-app).

### `summon add <name> <path>`

Register a project name mapped to a directory path. Paths support `~` expansion.

When the name is also a Summon command (for example `status`), Summon registers it but warns that `summon <name>` runs the command. Launch that project with `summon open <name>`.

Give projects names that differ by more than letter case. On a case-insensitive disk (the macOS default), `App` and `app` share one workspace record, so Summon can track only one of their workspaces at a time.

```bash
summon add myapp ~/code/myapp
summon add api ~/code/backend/api
```

### `summon remove <name>`

Remove a registered project.

```bash
summon remove myapp
```

### `summon list`

List all registered projects.

```bash
$ summon list
Registered projects:
  myapp → ~/code/myapp
  api → ~/code/backend/api
```

### `summon setup`

Launch the interactive setup wizard. Guides you through choosing your preferred layout, editor, sidebar, shell, and Starship prompt theme configuration.

```bash
summon setup
```

The wizard:
- Shows all 5 layout presets with ASCII diagrams
- Detects which editors and sidebar tools are installed on your system
- Lets you enter custom commands for any pane
- Offers Starship prompt theme selection with color palette swatches (if Starship is installed)
- Validates chosen tools and shows install hints for missing ones
- Saves settings to `~/.config/summon/config`

Requires an interactive terminal (TTY). In non-interactive environments, configure manually with `summon set`.

Under Rex, the wizard says that Rex was detected and skips the Ghostty install and Accessibility checks.

### `summon set <key> [value]`

Set a machine-level config value. Omit the value to remove the key, so the default applies again (for example, the sidebar default is `lazygit`). An empty value (`""`) is refused for `editor`, `sidebar`, `shell`, `on-start` and `on-stop`. For a plain-shell sidebar on one launch, pass `--sidebar ""`.

```bash
summon set editor vim           # use vim as the editor
summon set sidebar              # remove the sidebar key: back to the default (lazygit)
summon set panes 4              # four editor panes
summon set editor-size 80       # editor grid takes 80% width
summon set shell false         # disable the shell pane
summon set shell "npm run dev" # run a command in the shell pane
summon set layout minimal       # default to the minimal preset
summon set starship-preset tokyo-night  # per-workspace Starship prompt theme
summon set font-size 14                # font size for panes
summon set on-start "npm install"      # run before workspace creation
summon set new-window true             # always open in a new window
summon set env.API_URL http://localhost:3000  # per-workspace env var
```

`summon set` refuses a value that holds a control character, such as an escape sequence, exits 1 and stores nothing. The error shows the value escaped and says `Config values must be printable text on one line (a tab is allowed).` A newline is refused in a command too, because the config file keeps one value per line. At launch, the rules differ by kind: an env value must be printable text on one line (a tab is allowed), and a command must be printable text (a tab or a line break is allowed). Under Rex, a pane command may not hold a tab either; that refusal has its own message (see [Summon under Rex](rex.md)). It also refuses an `env.<KEY>` that every launch ignores (see [Per-Workspace Environment Variables](#per-workspace-environment-variables)) with `env var key "<KEY>" is denylisted: every launch ignores it, so it is not saved.` and exit 1. Without a value, `summon set env.<KEY>` still removes such a key.

A key that is not a config key is refused with the list of valid keys. The one exception is removal: when the config file holds an unknown key, `summon set <key>` without a value removes it, as `summon config` suggests.

### `summon config`

Show current machine configuration. Keys and values are shown with control characters escaped. A key that is not a config key is marked `(unknown key — will be ignored)`, followed by `Remove with: summon set <key>`. When the key holds a control character, or is an `env.<KEY>` with an invalid name, the hint is `Remove the entry from ~/.config/summon/config.` instead, because the key shown escaped cannot be typed back. `summon config` takes no arguments: with any, it exits 1 and points to `summon set <key> <value>`.

```bash
$ summon config
Machine config:
  editor → vim
  sidebar → lazygit
  panes → 2
  editor-size → 75
```

### `summon open [project]`

With a project name, Summon focuses a running workspace or launches a stopped one. To restart a restored Rex workspace in place, run `summon open <project>` from another Rex session outside the workspace with the original layout. If Summon selects Ghostty, it can open a separate workspace there. If Summon cannot verify the workspace, `summon open` gives the reason and exits 2 without launching. For an unreadable record the reason gives the fix, `run summon '<directory>' to replace it`. A name that is not registered exits 1 with the closest registered names. `summon switch` is an alias.

Without a name: lists all projects with their state and prompts you to pick one by number; the pick is handled the same way. Any CLI flags passed are forwarded to a launch. Enter `0` to cancel and exit without launching (exit code 130).

With `--dry-run`, the picker shows the same rows in the same order. A running workspace with a verified target previews a switch, even with `--new-window`. A workspace from another checkout or an `unknown` one previews the refusal and exits 2. A stopped workspace previews a launch. For a restored workspace, the same command from another Rex session previews an in-place restart by default. If Summon selects Ghostty, it previews a Ghostty launch. A Ghostty marker alone cannot identify a terminal. Without the recorded terminal ID the preview refuses with exit 2. A recorded target lets Summon forecast the switch without asking Ghostty whether it can accept it. The dry run checks each workspace as the real picker does. Under Rex it uses read-only calls, so a session that ended outside Summon shows as stopped and previews a launch. It writes nothing. When the real picker would first adopt a launch whose answer was lost (a launch with no record, or a newer lost-answer launch over an older stopped record), the dry run applies that adoption in memory only, so its rows, states, numbering and decision match the real picker's.

```bash
summon open myapp
summon open
summon open --layout minimal
```

### `summon export [path]`

Export the resolved configuration as a `.summon` file. Writes to stdout by default, or to a file path if provided.

```bash
summon export                    # print to stdout
summon export .summon            # write to file
```

An `env.<KEY>` that every launch ignores is not exported: Summon skips it with `summon: warning: skipped denylisted env var key "<KEY>"; every launch ignores it.`

### `summon doctor [--fix] [--verbose]`

Check your terminal setup: the Ghostty config for recommended settings, macOS Accessibility permission, and the Rex installation. The Ghostty checks report on:

- `notify-on-command-finish = unfocused` — notifications for long commands
- `shell-integration = detect` — shell integration for status tracking
- Accessibility permission — required for pane resizing via System Events

When System Events does not answer the Accessibility check within 2 seconds, doctor prints `INFO  Accessibility permission could not be checked (System Events did not answer); a launch will report it if it is missing`. This counts as neither a pass nor a failure.

When Rex is installed and Ghostty is not, the Ghostty checks are reported as not applicable and do not count as issues.

The `Checking Rex...` section reports on:

- Where the `rex` CLI was found, or every location searched (the section is then not applicable)
- `rex version`
- Whether the Rex server answers at the socket this shell would use. A failure counts as an issue only when Rex is the backend of this shell; otherwise it is informational.
- The connected Rex apps
- The backend this shell launches in, with its placement and server
- The Ghostty-only settings in your machine config that Rex ignores, when there are any (`INFO  Rex ignores these Ghostty settings from your config: ...`)

The `Checking lock files...` section looks at the lock directories under `~/.config/summon` and its `status` folder. It prints `No stale lock files` when there is nothing to report. Otherwise it names each `Stale lock` (its owner process is gone, its owner token is more than 60 seconds old, or 5 minutes for a Rex launch lock `<project>.launch.lock`, or its release was interrupted) and each `Unrecognized lock`, which you remove by hand after you make sure no summon process is running. Without `--fix` this check changes nothing.

Exits with code 2 if any issues are found, 0 when all clear. The report is written to stdout, so `summon doctor > report.txt` captures it. Warnings stay on stderr.

With `--fix`, automatically adds missing Ghostty settings to `~/.config/ghostty/config` (backs up the config with a timestamp first) and removes stale locks (`Removed stale lock ...`). An unrecognized lock is left in place.

`summon doctor --verbose` shows the Summon and Node.js versions, config directory, detected Ghostty binary path and trust database summary.

For a reachable Rex server, `--verbose` also shows the values it can verify for physical memory use in MiB, threads, open files and sessions. If the server reports an API revision below 75, Summon shows a version notice and skips the request. If the revision is missing or invalid, Summon tries once. If diagnostics are unavailable, run `summon doctor --verbose` again for a fresh reading. These details do not affect the check totals, exit code or repairs. Plain `summon doctor` skips this request.

```bash
summon doctor              # check for issues
summon doctor --fix        # add missing Ghostty settings, remove stale locks
summon doctor --verbose    # include diagnostic info in output
```

### `summon freeze <name>`

Snapshot the current resolved configuration (CLI + project + machine) as a reusable custom layout. Useful for capturing your current setup so you can reproduce it anywhere.

```bash
summon freeze mysetup             # save current config as "mysetup"
summon . --layout mysetup         # launch with the frozen layout
```

### `summon keybindings [--vim]`

Generate Ghostty key table configuration for workspace pane navigation. Output can be appended to `~/.config/ghostty/config`.

```bash
summon keybindings                # arrow-key navigation
summon keybindings --vim          # hjkl navigation
summon keybindings >> ~/.config/ghostty/config
```

The generated key table provides:
- Directional pane navigation (arrow keys or hjkl)
- Numeric pane jumping (1-9)
- Zoom toggle (`z`)
- Escape to exit key table

Rex key bindings are not generated: `summon keybindings` without `rex` produces Ghostty configuration only. Configure Rex pane navigation in `~/.config/rex/init.lua`. `summon keybindings rex` prints the Rex palette action "Summon: Open workspace…"; see [docs/rex.md](rex.md).

### `summon layout <action>`

Manage custom layouts. See [Custom Layouts](#custom-layouts) for full details on the tree DSL and layout file format.

```bash
summon layout create my-layout     # interactive builder wizard
summon layout save my-layout       # save current machine config as a layout
summon layout list                 # list all custom layouts
summon layout show my-layout       # show a layout's contents
summon layout delete my-layout     # delete a custom layout
summon layout edit my-layout       # open layout file in $EDITOR
```

| Action | Description |
|---|---|
| `create <name>` | Interactive visual builder with a template gallery, arrow-key grid sculptor, and live preview. Choose a grid shape or build from scratch with unlimited columns and panes. Generates a tree DSL expression and saves the layout. Requires a TTY. |
| `save <name>` | Saves the current machine config (from `summon set`) as a custom layout file. Useful for capturing your current setup as a reusable layout. |
| `list` | Lists all saved custom layouts with a summary of their settings, with control characters in names and values escaped. `list --names` prints one name per line, for shell completion, and only names that layout commands accept. |
| `show <name>` | Displays the full contents of a custom layout file, with control characters escaped. |
| `delete <name>` | Permanently removes a custom layout. |
| `edit <name>` | Opens the layout file in your `$EDITOR` (falls back to `vi`). Useful for hand-editing the tree expression or pane commands. |

Layout names must start with a letter and contain only letters, digits, hyphens, and underscores. Built-in preset names (`minimal`, `full`, `pair`, `cli`, `btop`) cannot be used as custom layout names.

### `summon status [--once]`

Interactive workspace status dashboard showing all registered projects with real-time updates. Displays project name, state, uptime, and current git branch.

A Ghostty workspace is `active` or `stopped` (or `unknown` when its status record file cannot be read). A Rex workspace has one of five states, with a reason when it is not `active`:

| State | Meaning |
|---|---|
| `active` | The Rex session exists and the root pane's block is present (other recorded panes may be closed) |
| `partial` | The session exists, but the root pane's block is gone while other recorded panes are alive (for example, after `exit` in the root shell) |
| `restored` | Rex brought the session back after a server restart with fresh shells. The reason is `restored by Rex after a server restart; run summon <project> to restart its commands`. The session stays open but does not count as active. `summon ports` reads no live ports for it. From another Rex session outside the workspace, `summon <project>`, `summon open <project>` or Enter in the monitor restarts commands at shell prompts. Running programs stay in place. The root pane can keep a program Rex resumed, such as Claude Code. Any other program there blocks the restart with exit 2. See [Summon under Rex](rex.md#launching-a-project-that-is-already-running). |
| `stopped` | The session no longer exists, or it exists with no live recorded pane (reason `empty Rex session remains; run summon clean <project>` or `no live panes`) |
| `unknown` | Summon could not verify the workspace. The `rex` CLI may be missing, the server may have failed to answer or sent an invalid reply, or the Rex identity or launch files may be unreadable. Summon can also fail to confirm the original or current server instance. `summon open` and `summon focus` refuse with exit 2. On either backend, a newer Summon may have written a status record this version cannot read. Follow the hint `record unreadable; run summon '<directory>' to replace it`. If the recorded path is relative or unsafe to display, the hint uses the project's registered directory. If neither path is usable, the hint is `record unreadable; launch <project> again to replace it` |

If a local Rex workspace seems slow to start, run `summon status --once`. Even before the root pane writes its first startup receipt, Summon can report `restored` if it confirms that a new server instance brought back the same session and root pane. For `restored`, run `summon <project>` from another Rex session outside the workspace. Repeat `--layout <name>` if you used it for the original launch. If the original server is still running, the workspace can stay `active` while its commands start.

For `unknown`, follow the reason shown. If Summon cannot read the launch files, check the files and their permissions. If it cannot verify the current Rex server, wait for the server to respond. Then retry `summon status --once`.

If Summon never confirmed the server that created the panes, another server check cannot recover that information. Check the panes in Rex. If they are still starting, wait for the root pane's receipt and check status again. To keep the panes and start a separate workspace, run `summon <project> --new-window` in Rex.

A registered project that was never launched has no record and is `stopped`. For a Rex workspace, a glyph before the project name shows the program status that the root pane's program announced through OSC 7501 (`blocked`, `error`, `working`, `done`). In status and the project picker, `?` beside the dot means the program report was unavailable. The workspace can still be active. A blank column can mean idle or no report. A later read tries again. The name column fits the longest project name. When the terminal is too narrow for a name, `summon status --once` and the picker print the full name on a line below the row, and the dashboard names the selected project above the key list, in full or by its end. A Rex workspace that ended outside Summon (for example, `rex kill`) is reconciled on the next status read. Summon attempts a snapshot, marks the record as ended and removes the launch files. If Git is unavailable, the previous snapshot stays in place. A storage failure can be retried on a later read. When several workspaces ended, one read gives their Git reads five seconds together and ends at least one of them. A workspace that it had no time for stays open with a note, and the next read continues. `summon status --once` (and `summon status` with piped output) prints one notice for what its own read ended; `summon open`, `summon inspect`, `summon focus` and `summon title` print it on stderr.

```bash
summon status                     # interactive TUI with auto-refresh
summon status --once              # print status table once and exit
```

The TUI refreshes every 3 seconds and supports keyboard navigation:
- `↑`/`↓` or `j`/`k` — navigate projects (arrow keys also work when the terminal is in application cursor mode)
- Press `Enter` to focus an active or partial workspace, restart a restored workspace from another Rex session or launch a stopped one. For `unknown`, the monitor shows the reason and refuses to open it.
- `r` — force refresh
- `?` — show the key bindings and the state legend (when the terminal cannot report that the monitor is hidden, the help also says that it refreshes every 3 seconds even then)
- `q` — quit

Any key, such as Esc, closes the help screen and an error screen and returns to the dashboard. A terminal narrower than 60 columns or shorter than 5 rows shows a one-line message instead of the dashboard until it is resized. When a status read takes longer than one refresh, the header shows `updating…`; after a failed read it shows `last updated Ns ago` (for example `last updated 12s ago`) instead of showing old rows silently.

When stdout is not a TTY (e.g., piped), `--once` mode is used automatically.

When the dashboard ends by a signal, it first restores the terminal: it shows the cursor, leaves the alternate screen and turns raw mode off. SIGINT exits 130, SIGTERM 143, and a hangup (SIGHUP, for example when its terminal window closes) 129.

### `summon switch [project]`

`summon switch` is an alias for `summon open`. Give a project name or pick one interactively. To restart a restored workspace in place, run it from another Rex session with the original layout.

```bash
summon switch myapp
summon switch
```

### `summon briefing`

Morning briefing across all registered projects. Shows overnight commits, dirty files, workspace status, and prioritized recommendations.

```bash
summon briefing
```

After reading workspace status, Summon gives Git five seconds across the project list. When a Rex workspace has ended and Git is slow, the status read itself can take about 15 seconds. An unavailable branch, history or working tree is marked separately. A slow repository can leave later projects unread. Run `summon briefing` again after restoring access. A branch without a commit has no new commits, and a bare repository has a clean working tree. When Git lists more changed files than Summon reads (16 MiB of names), the briefing says so instead of a count.

The briefing wraps its lines to the width of the terminal, down to 40 columns. A word that is longer than a line, such as a long branch name, is not cut. Piped output is not wrapped.

The briefing detects agent commits (Claude, Copilot, etc.) via regex heuristics and highlights them separately. Workspaces in the `unknown` state (a Rex workspace whose liveness could not be read, or any workspace whose status record file cannot be read) are listed as unverified.

### `summon ports`

Detect and display port assignments across all registered projects. Scans `.summon` env vars, `package.json` scripts, and framework config files (Next.js, Vite, Nuxt, Remix, Astro, SvelteKit defaults). Highlights port conflicts when multiple projects use the same port.

```bash
summon ports
```

A project whose `.summon` Summon refuses to read (not a regular file, larger than 1 MiB, or permission denied) is named in one note on stderr, `summon: note: <project>: .summon not read (<reason>); its port claims are skipped`, and the other projects are still reported. `summon ports --json` keeps stdout pure JSON. `summon doctor` prints the same note in its port check. A missing optional file is normal. If a directory is unavailable, an input is invalid or a `.summon` is untrusted, the report identifies the omission. JSON includes `claimNotes` only for missing claim data. Each entry gives the project, source and reason. Live read problems remain in `notes`. The report keeps confirmed conflicts and limits any all-clear to the sources it read. Restore access or trust the reviewed configuration and run the command again.

### `summon session`

Launch multiple registered projects at once: one Ghostty tab per project, or one Rex session per project under Rex.

A *session* is a named list of registered project names stored at `~/.config/summon/sessions/<name>`. The order of projects in the file defines the launch order (the tab order under Ghostty). The file can be a symlink, for example into a dotfiles checkout: `list`, `show` and a launch read it, and `summon session add` refuses to replace it and names the link. The file (or the file the symlink points to) must be a regular file of at most 1 MiB with one project name per line; `#` comment lines and blank lines are skipped. Summon refuses any other file with an error that names the file, and the line number for a line that is not a project name. `summon session list` shows only files whose names are valid session names. When the sessions directory or a session file cannot be used, the error gives its path and what to do.

A session name starts with a letter and contains only letters, digits, hyphens and underscores. On a disk that ignores letter case (the macOS default), `Work` and `work` are one session, which keeps the name of the first save.

```bash
# Save a session
summon session add daily api web worker

# Launch it — opens 3 tabs in the current Ghostty window (3 sessions under Rex)
summon session daily

# Launch every registered project
summon session --all
```

Under Ghostty, the first project uses the selected tab unless you request `--new-tab` or `--new-window`. Each later project opens a new tab. Summon verifies the Cmd+T keystroke against Ghostty’s tab count before building the panes. Opening a new tab or window skips `--clean` on the original tab. If a tab cannot open, the session reports the failure and continues with the remaining projects. Launch is otherwise sequential. A failed launch script, a missing directory or a file in its place, a project that is no longer registered, a refusal or a declined prompt stops the session.

Under Rex, each project gets its own session. A project whose session is already running is switched to (`Switched to <project>`) instead of launched again. When more than one project succeeded, Summon shows the first project's session again at the end. The summary counts launches, restarts, switches, workspaces that could not be shown and previews.

`summon session --all --dry-run` skips the pause between live launches. A saved group accepts all registered project names, including `api.v2`, `2demo` and `_tools`. A skipped project or failed tab produces `Session incomplete` with the reasons and affected names. These best-effort runs still exit 0. Review the summary and retry only the affected projects after resolving the cause. If Rex cannot confirm a new launch, the group stops with exit 1. A retry that still cannot verify that launch stops with exit 2. Cancellation exits 130.

When a session stops before its end, stderr says where: `Session stopped at <project> [2/3].`, then the projects that are already launched (`Already launched: <names>`), the ones that were skipped or whose tab did not open (`Skipped (<reason>): <names>`, `Failed (tab did not open): <names>`) and the ones that were not started (`Not started: <names>`). The exit code is the one of the project that stopped it (see [Exit Codes](#exit-codes)). A signal that ends Summon outside a prompt prints no such lines.

CLI flags on `summon session` apply to every project and win over that project's `.summon` file, as in a single launch (for example `--starship-preset` or `--panes`). `--layout` replaces the layout that the `.summon` file names; keys that the file sets itself, such as `panes`, still win over the values in a layout. `--new-window`, or `new-window=true` in the config of the first project, opens the first project in a new window; the remaining projects open as tabs in that window. Under Rex, `--new-window` applies to the first project only: it gets a fresh session, and the other projects launch or switch as usual. When a session names the same project or directory twice, a dry run shows the second one as a switch, as a real run does.

| Subcommand | Description |
|---|---|
| `summon session add <name> <p1> <p2> ...` | Save a session. An existing session of that name is replaced without a prompt: Summon says so and prints the old project list (`Before: ...`) |
| `summon session remove <name>` | Delete a session |
| `summon session list` | List saved sessions |
| `summon session show <name>` | Print a session's project list |
| `summon session --all` | Launch every registered project |

A word that a `session` command does not use, such as a second name, is a usage error (exit 1) before anything is launched, saved or removed.

Reserved names (cannot be used as session names): `add`, `remove`, `list`, `show`, `all`.

### `summon snapshot <action>`

Manage workspace context snapshots. Save the current project state (git branch, dirty files, recent commits, layout name) and restore it later.

```bash
summon snapshot save [project]    # save a snapshot of current state
summon snapshot show <project>    # display a saved snapshot
summon snapshot clear <project>   # remove a saved snapshot
```

Snapshots are stored as JSON files in `~/.config/summon/snapshots/`. Summon saves the current branch, changed paths and recent commits together, whatever your Git settings for color, decoration, signatures, quoting and log encoding are. `status.showUntrackedFiles` still decides whether new files are listed. A directory outside Git or a branch without a first commit is skipped. A bare repository has no changed paths. A working tree that Git calls bare because of a wrong `core.bare` setting is a failed read. A failed read or a snapshot larger than 1 MiB leaves the previous file intact. A file name that is not valid UTF-8 is stored in quotes with octal escapes, as Git prints it (`"caf\351.txt"`). Without `--layout`, `save` takes the layout name from the workspace record, then from the snapshot that it replaces, and otherwise `unknown`. `clear` exits with 1 when it cannot remove the snapshot. Check the timestamp in `summon snapshot show <project>`.

If a workspace ended while Git was unavailable, Summon cannot reconstruct the missed state. The notice gives the time of the last snapshot, and says so when that snapshot is the one the cleanup trap of the same launch saved. The dashboard and the shell cleanup trap can finish without a visible notice. Restore access, then run `summon snapshot save <project> --dir <directory>` to record the current state and check it with `summon snapshot show <project>`. A capture for a workspace that ended (by its cleanup trap or by a status read) never replaces a snapshot that was saved after its own Git reads began. If writing the snapshot failed, fix storage access and run `summon status --once` to retry reconciliation.

### `summon clean <project> [--orphans]`

If a create reply was lost, wait for the panes to start and run `summon status --once`. Check the original Rex session before requesting another one. If Rex shows no session for that launch, run the `rm` command at the end of the refusal, and the next launch works again. Cleanup cannot prove that a command never ran. A record without valid Rex identity cannot be cleaned.

Close a project's empty Rex session and remove the files of its launch. `summon status` recommends it with the reason `empty Rex session remains; run summon clean <project>`.

`summon clean <project>` closes the recorded Rex session only when Summon's own check (`session.view`) shows it empty: no blocks at all. The check runs twice, the second time immediately before the close. After the close, Summon attempts a snapshot, marks the record as ended and removes the launch files, in that order. A storage failure is reported and retried on the next status read. If Git data is unavailable, Summon skips that capture and finishes cleanup.

It refuses with exit code 2 when the session cannot be verified (for example, the Rex server does not answer) or still has panes. The refusal names the recorded panes that are alive and counts the unrecorded blocks. A project with no workspace record (or with a record file that cannot be read) also exits 2. For a Ghostty workspace there is nothing to close.

Rex has no conditional destroy. Anything added to the session between the second check and the close is closed with it; the command says so in its output.

With `--orphans`, Summon reviews every earlier launch of the project (every launch other than the current one):

- If the server or session conflicts with the recorded restart, or Summon cannot verify a pending restart, it can leave the files in place without suggesting `rex kill`. An empty listing from a different server cannot prove the session ended. Check the panes in Rex and run `summon status --once`.
- A launch whose session the server confirms gone has its files removed. A file that cannot be removed is reported, and the next `summon clean --orphans` finds the launch again.
- A launch that another Summon process is still starting (it holds the project's launch lock) is printed as in progress and left in place. A launch lock that cannot be read counts as held: such a launch is printed as `launch lock unreadable: <path>; left in place.` Before it removes files, Summon lists the server's sessions once more.
- Summon closes a separate session that it confirms is empty and removes its files.
- A separate session with verified live blocks is left alone, and Summon prints the exact `rex kill` command.
- A launch that another Summon command removed while the review ran is printed as `another command removed it during the review; nothing left to do.`
- A launch that ended before it had a Rex session, for example after Ctrl+C at the start, has its files removed once it is older than five minutes and Rex lists sessions of which none can belong to it, by name or by creation time.
- Any other launch that never confirmed its session, that left an unreadable pane file or a root pane file that leads to another session, or whose launch file Summon cannot read, parse or understand, is left in place as evidence. Summon names the Rex sessions that can be its workspace, also when they were renamed, and prints the exact `rm` command. When one of these sessions is the workspace, close it first with `rex kill <session>`. Summon never deletes these files itself. It prints no command while the Summon process that started the launch is alive (suspended with Ctrl+Z, for example), or while the `rex` process of a killed launch still runs, because that process can still create the session: it prints the PID instead. It prints none either when your usual Rex server does not list its sessions. While a live Summon process holds the project's launch lock, such a launch may be the one it is starting: Summon prints it as in progress (`a launch of [<project>] is in progress; left in place.`) with no `rm` command. `summon status --once` names it the same way.

On a case-insensitive disk, a project whose name differs only in letter case keeps its earlier launches in the same directory. `--orphans` leaves those alone and prints `<n> earlier launch belongs to [<other>] (<directory>), whose name differs from [<project>] only in letter case. Run summon clean <other> --orphans to review it.` When the workspace record belongs to the other project, `--orphans` still reviews the earlier launches of the name you type, adopts none of them and prints `Workspace [<other>] belongs to <directory>. Register <your directory> under a different name with 'summon add <name> <path>'. Summon reviews the earlier launches of [<project>] and adopts none.` It exits 2 with the first two sentences when the name you type has no earlier launch of its own.

When the project's record is from an older Summon or its record file cannot be read, `--orphans` reviews nothing: Summon cannot tell which launch is the current one, so it prints a note with the command that replaces the record (for an unreadable record, `run summon '<directory>' to replace it, then review its launches`). When the directory with the launch files cannot be listed, it names the directory and exits 2.

Both forms also remove the liveness files of earlier Ghostty launches whose recorded process is proven dead, and the unread first-pane setup file of any Ghostty launch, the current one included, once it is older than ten minutes (`--orphans` says how many it removed). Nothing else removes such a file later. A Ghostty launch whose script run is interrupted (Ctrl+C, or a closed terminal) removes its own setup file at once (see [Ghostty compatibility](ghostty.md#login-shells)). A Rex record, and every `--orphans` review, needs the `rex` CLI; without it the command exits 2.

```bash
summon clean myapp                # close the empty Rex session of myapp
summon clean myapp --orphans      # review earlier launches of myapp
```

### CLI Flags

Flags override both machine and per-project config for a single launch.

| Flag | Description |
|---|---|
| `-l`, `--layout <name>` | Use a layout preset (`minimal`, `full`, `pair`, `cli`, `btop`) or a custom layout name |
| `-e`, `--editor <cmd>` | Override editor command |
| `-p`, `--panes <n>` | Override number of editor panes |
| `--editor-size <n>` | Override editor width percentage |
| `-s`, `--sidebar <cmd>` | Override sidebar command |
| `--shell <value>` | Shell pane: `true`, `false`, or a command |
| `--auto-resize` | Resize sidebar to match editor-size (default: on) |
| `--no-auto-resize` | Disable auto-resize |
| `--starship-preset <preset>` | Starship prompt preset name (per-workspace) |
| `--font-size <n>` | Override font size for workspace panes (ignored under Rex) |
| `--env KEY=VALUE` | Set environment variable for all panes (repeatable) |
| `--on-start <cmd>` | Run a command in the target directory before workspace creation |
| `--new-window` | Open workspace in a new Ghostty window. Under Rex, create a fresh session (shown in the current window) instead of switching to the running one |
| `--new-tab` | Open workspace in a new Ghostty tab (no separate meaning under Rex) |
| `--clean` | Auto-close stale panes from a prior Ghostty session (default: off; ignored under Rex) |
| `--no-clean` | Skip auto-close of Ghostty-restored panes |
| `--fullscreen` | Start workspace in fullscreen mode (ignored under Rex) |
| `--maximize` | Start workspace maximized (ignored under Rex) |
| `--float` | Float workspace window on top (ignored under Rex) |
| `--no-project-config` | Skip the `.summon` file (do not require trust) |
| `-n`, `--dry-run` | Print the generated AppleScript (Ghostty) or Rex `session.create` request without executing. Its header lines include `-- Backend:` and `-- Launch:`. It previews launches only (a launch target, `open`, `switch` and a session launch). Every other command refuses it with exit 1 and changes nothing. It never starts the setup wizard. With no editor from any source it exits 1 with `No editor configured`. Under Rex, a dry run can preview a switch (exit 0, no editor needed) or a refusal (exit 2). It prints the request only for a new session. For a restored workspace, run the preview from another Rex session with the original layout to see which commands would restart in place. A direct launch with `--new-window` for the same checkout previews a new session. It prints the notices of that decision as `summon: note: a real run reports: <text>` |
| `-h`, `--help` | Show help message |
| `-v`, `--version` | Show version number |

```bash
summon . --layout minimal
summon . -l pair --shell "npm run dev"
summon . --editor vim --panes 2
```

## Shell Completions

Summon supports tab completion for project names, subcommands, flags, config keys, and layout presets.

### Setup

#### zsh (macOS default)

Add to your `~/.zshrc`:

```bash
eval "$(summon completions zsh)"
```

Then reload: `source ~/.zshrc`

#### bash

Add to your `~/.bashrc` or `~/.bash_profile`:

```bash
eval "$(summon completions bash)"
```

Then reload: `source ~/.bashrc`

#### fish

Add to your `~/.config/fish/config.fish`:

```fish
summon completions fish | source
```

### What gets completed

- `summon <TAB>` — subcommands, registered project names, directories
- `summon remove <TAB>` — registered project names
- `summon set <TAB>` — config keys
- `summon set layout <TAB>` — built-in presets and custom layouts
- `summon set starship-preset <TAB>` — Starship preset names (dynamic)
- `summon --layout <TAB>` — built-in presets and custom layouts
- `summon --starship-preset <TAB>` — Starship preset names (dynamic)
- `summon --<TAB>` — all CLI flags
- `summon inspect|focus|title <TAB>`: registered project names
- `summon session <TAB>`, `summon session show|remove <TAB>`: saved session names

`summon open <TAB>`, `summon switch <TAB>` and `summon clean <TAB>` complete registered project names, and `summon clean` also completes `--orphans`. A command's own flag completes after that command in every shell: `summon doctor --fix`, `summon keybindings --vim` and `summon session --all`. `summon layout show|delete|edit <TAB>` and `summon freeze <TAB>` complete custom layout names only, because those commands reject the built-in presets. In zsh and bash, `summon set <boolean key> <TAB>` also completes `true` and `false`.

zsh and bash read custom layouts each time you press Tab. Fish lists only the custom layouts that existed when the script was generated, so after `summon layout save <name>`, regenerate it (open a new fish shell, or run `summon completions fish | source` again).

Project names are read dynamically from `~/.config/summon/projects`,
so newly added projects are immediately completable. Only names Summon accepts are offered: a hand-edited project or session name with other characters (such as a quote or `$(...)`) is left out, and so is such a layout name in every shell: `summon layout list --names`, which zsh and bash read, prints only names that layout commands accept.

## Layout Presets

Presets are named shortcuts for common layout configurations.

| Preset | Editor panes | Shell pane | Description |
|---|---|---|---|
| `full` | 3 | yes (shell) | Multi-agent coding + shell |
| `pair` | 2 | yes (shell) | Two editors + shell |
| `minimal` | 1 | no | Simple editor + sidebar |
| `cli` | 1 | yes (shell) | CLI tool development -- editor + shell |
| `btop` | 2 | yes (shell) | System monitoring -- editor + btop + shell |

Use a preset via CLI flag, per-project config, or machine config:

```bash
# CLI flag (one-time)
summon . --layout minimal

# Per-project config (in .summon)
layout=minimal

# Machine config (persistent default)
summon set layout pair
```

Individual keys override preset values. For example, `--layout minimal --shell true` gives you 1 editor pane but keeps the shell pane.

## Custom Layouts

When the built-in presets don't fit your workflow, custom layouts let you define exactly which panes appear, where they go, and what command each one runs.

### Overview

A custom layout is a named file stored at `~/.config/summon/layouts/<name>`. It uses the same `key=value` format as other config files, with two special keys:

- **`tree`** — a tree DSL expression that describes the split structure
- **`pane.<name>`** — assigns a command to a named pane in the tree

When you launch with `--layout <custom-name>`, summon parses the tree expression, resolves each pane name to its command, and builds the workspace accordingly.

### Tree DSL Syntax

The tree DSL is a compact notation for describing split layouts:

| Symbol | Meaning |
|---|---|
| `\|` | Split right (creates a new column to the right) |
| `/` | Split down (stacks panes vertically within a column) |
| `( )` | Grouping (overrides default precedence) |
| `"cmd"` | Inline command (quoted string — the pane runs this command directly) |
| `name` | Named pane (resolved from a `pane.<name>` definition) |

**Precedence:** `/` binds tighter than `|`. This means `a | b / c` is parsed as `a | (b / c)` — a left column with `a`, and a right column with `b` on top and `c` below.

**Associativity:** Both operators are left-associative. `a | b | c` is parsed as `(a | b) | c`.

### Named Panes

Named panes are bare identifiers in the tree expression. Each one must have a corresponding `pane.<name>` definition in the layout file that specifies the command to run.

```ini
# ~/.config/summon/layouts/my-layout
tree=editor | shell / logs
pane.editor=vim
pane.shell=zsh
pane.logs=tail -f /var/log/system.log
```

This creates three panes:

```
+---------------------+---------------------+
|                     |        shell        |
|       editor        +---------------------+
|                     |        logs         |
+---------------------+---------------------+
```

Pane names must start with a letter or underscore and contain only letters, digits, underscores, and hyphens.

A pane command starts with a command on your PATH (`pane.enhance=gh-glance`) or a full path to an executable (`pane.enhance=/opt/homebrew/bin/gh-glance`). Summon does not accept `~/` or relative paths (`./bin/tool`, `bin/tool`). Before a Ghostty launch, Summon checks each command and stops with the fix if one is missing; `--dry-run` prints a `summon: note:` line on stderr for each command that a real launch would reject (or offer to install). Under Rex, Summon does not check pane commands: a missing command shows its error in the pane.

#### Per-Pane Working Directories

Each named pane can have its own working directory via `pane.<name>.cwd`. Paths are resolved relative to the target directory:

```ini
tree=editor | backend
pane.editor=vim
pane.editor.cwd=./frontend
pane.backend=npm run dev
pane.backend.cwd=./api
```

Panes without a `cwd` key default to the target directory.

#### Background Panes (Rex)

Under Rex, a pane that only runs a background program opens minimized, as a capsule over the workspace, and keeps running. Summon picks these panes by their command (`npm run dev`, `pnpm dev`, `tail -f ...`, `docker compose up`, `vite`, `nodemon` and similar); `pane.<name>.background` overrides the choice either way:

```ini
tree=editor | server
pane.editor=nvim
pane.server=make serve
pane.server.background=true
```

`pane.server.background=false` keeps a pane that the command table would minimize. A pane such as `pane.backend=npm run dev` in the per-pane directory example above opens minimized under Rex for the same reason. The first pane and a pane without a command are never minimized. Click the capsule or run `summon focus <project> <pane>` to show a minimized pane. Ghostty ignores the key and keeps a normal split. The commands, the notes Summon prints when a pane cannot be minimized, and the limits are in [Summon under Rex](rex.md#background-panes).

### Inline Commands

Instead of named panes, you can embed commands directly in the tree expression using quoted strings. The pane is auto-named from the first word of the command.

```ini
tree="vim" | "npm run dev" / "tail -f logs"
```

This is equivalent to the named panes example above, but without needing separate `pane.*` definitions. Inline commands are convenient for quick layouts where you don't need to reference panes by name.

If two inline commands share the same first word, the second is auto-suffixed to avoid name collisions. For example, `"claude" | "claude"` produces panes named `claude` and `claude_2`.

### Mixing Named and Inline Panes

You can mix named panes with inline commands in the same tree expression:

```ini
tree=editor | "npm run dev" / "tail -f logs"
pane.editor=vim
```

Named panes need a `pane.*` definition; inline commands do not.

### Parentheses for Grouping

By default, `/` binds tighter than `|`. Use parentheses to override this when you need a horizontal split inside a vertical stack:

```ini
# Without parens: a | (b / c)  →  two columns
tree=a | b / c

# With parens: (a | b) / c  →  two rows, top row split horizontally
tree=(a | b) / c
```

A more complex example — two rows, each split into columns:

```ini
tree=(editor | sidebar) / (shell | logs)
pane.editor=vim
pane.sidebar=lazygit
pane.shell=zsh
pane.logs=tail -f app.log
```

```
+---------------------+---------------------+
|       editor        |       sidebar       |
+---------------------+---------------------+
|        shell        |        logs         |
+---------------------+---------------------+
```

### Examples

**Two-pane side-by-side (editor + sidebar):**

```ini
tree=editor | sidebar
pane.editor=vim
pane.sidebar=lazygit
```

**Three-pane with stacked right column:**

```ini
tree=editor | terminal / logs
pane.editor=vim
pane.terminal=zsh
pane.logs=tail -f /tmp/app.log
```

**Four-pane grid:**

```ini
tree=(top-left | top-right) / (bottom-left | bottom-right)
pane.top-left=claude
pane.top-right=nvim
pane.bottom-left=npm run dev
pane.bottom-right=lazygit
```

**All-inline for quick prototyping:**

```ini
tree="claude" | ("npm run dev" / "npm test -- --watch")
```

### Layout File Options

Custom layout files also support the same global options as presets. These are applied when the layout is used:

```ini
tree=editor | sidebar
pane.editor=vim
pane.sidebar=lazygit
editor-size=70
new-window=true
```

Supported options: `editor-size`, `auto-resize`, `font-size`, `new-window`, `new-tab`, `clean`, `fullscreen`, `maximize`, `float`. As with every layout key, a flag, `.summon` or the machine config wins over the layout.

### Using a Custom Layout

Once saved, use a custom layout the same way you would use a preset:

```bash
# CLI flag (one-time)
summon . --layout my-layout

# Per-project config (in .summon)
layout=my-layout

# Machine config (persistent default)
summon set layout my-layout
```

## Shell Pane

The shell pane sits at the bottom of the right column. It supports three modes:

| Value | Behavior |
|---|---|
| `true` (default) | Plain shell -- you run commands manually |
| `false` (or `--shell ""` for one launch) | No shell pane at all. An empty `shell=` in config or `.summon` counts as unset, so the next source (machine config, then the layout, then the default) applies |
| Any other string | Runs that command automatically (e.g. `npm run dev`) |

```bash
# Disable the shell pane
summon . --shell false

# Run a command automatically
summon . --shell "npm run dev"

# Persistent config
summon set shell "python -m http.server"
```

## Pre-Launch Hooks

The `on-start` option runs a command in the target directory before the workspace opens. If it fails, Summon prints `summon: warning: on-start command failed; continuing workspace launch` and opens the workspace anyway. Under Ghostty, a launch into the current tab builds in the tab that was selected before the command started, so you can work in another tab while it runs (see [docs/ghostty.md](ghostty.md#the-tab-that-a-launch-uses)).

```bash
# Install deps before launching
summon . --on-start "npm install"

# Pull latest code and build
summon . --on-start "git pull --rebase && npm run build"

# Start background services
summon . --on-start "docker compose up -d"
```

Persistent via config:

```bash
summon set on-start "npm install"
```

Or per-project in `.summon`:

```ini
on-start=npm install && npm run build
```

This ensures every `summon myapp` starts with fresh dependencies and a clean build. If `npm install` or `npm run build` fails, Summon prints the on-start warning and still opens the workspace, so read the hook's output before you rely on the panes.

## Per-Workspace Environment Variables

Set environment variables that propagate to all panes in the workspace.

```bash
# Single variable
summon . --env NODE_ENV=development

# Multiple variables
summon . --env NODE_ENV=development --env PORT=3000 --env DEBUG=true
```

Persistent via config:

```bash
summon set env.NODE_ENV development
summon set env.API_URL http://localhost:3000
```

Or per-project in `.summon`:

```ini
env.NODE_ENV=development
env.PORT=3000
env.DATABASE_URL=postgres://localhost/myapp
```

Use cases:

- **Runtime config per project** — each project's `.summon` file carries its own environment, so `summon api` and `summon frontend` launch with different `PORT`, `NODE_ENV`, etc.
- **API keys for dev tools** — pass keys to panes without adding them to your shell profile
- **Tool configuration** — set tool-specific vars per workspace

Environment variables are layered: CLI flags override `.summon`, which overrides machine config.

**Environment values run before the shell starts.** Summon applies `env.<KEY>` values (from machine config, a trusted `.summon` file and `--env`) to each pane before its login shell starts, so a variable can change what the shell and the tools in it run. This is true for every pane under Rex and for every Ghostty pane except the first. The first Ghostty pane is a shell that already runs (the front window, or the window or tab Summon opened), so Summon writes its values to a private per-launch file (mode 600, in a directory only you can read) and types one short line that loads it; the file deletes itself when the shell reads it. In that pane the values are set after the shell's startup files and before the pane's command, and they are never typed, so they do not appear in shell history. Summon ignores the keys that load startup files, run a command or inject options, and prints `summon: warning: ignoring denylisted env var key "<KEY>" from <source>.` for each one: `ENV`, `BASH_ENV`, `SHELL`, `PS1`, `PROMPT`, `PROMPT_COMMAND`, `CDPATH`, `IFS`, `NODE_OPTIONS`, `PERL5OPT`, `RUBYOPT`, `PYTHONSTARTUP`, `PAGER`, `EDITOR`, `VISUAL`, `GIT_EDITOR`, `GIT_PAGER`, `GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`, `GIT_ASKPASS`, `SSH_ASKPASS`, `LESSOPEN`, `LESSCLOSE`, and every key that starts with `DYLD_`, `LD_` or `GIT_CONFIG`. It also ignores every key that starts with `REX_` or `SUMMON_`, with the same warning: Summon and Rex set these in each pane (`SUMMON_WORKSPACE`, `REX_SESSION`, `REX_SERVER` and others), and Summon reads them to find its own workspace, so a configured value would hide or break it. `summon set env.<KEY>` refuses every denylisted key, and `summon export` leaves them out with a warning. `HOME` stays allowed. `PATH`, `PYTHONPATH` and `ZDOTDIR` also stay allowed because users set them on purpose, but they change what runs: `PATH` and `PYTHONPATH` decide which programs and Python modules the panes find, and `ZDOTDIR` decides which zsh startup files run. Review them in a trusted `.summon` file just as you review its commands.

## Window Management

Control how the workspace window behaves on launch.

```bash
# Open in a new window (keeps your current window untouched)
summon . --new-window

# Start in fullscreen
summon . --fullscreen

# Maximize (fills screen but keeps title bar)
summon . --maximize

# Float on top of other windows
summon . --float

# Combine: new floating window
summon . --new-window --float
```

Persistent via config or `.summon`:

```bash
summon set new-window true
summon set fullscreen true
```

```ini
# ~/code/dashboard/.summon
new-window=true
float=true
```

If both `--fullscreen` and `--maximize` are set, fullscreen takes priority.

`--new-window` wins over `new-tab=true` in config, and `--new-tab` wins over `new-window=true`. Both flags in one command are an error. Both keys set to `true` in config are an error too, unless a flag decides.

Under Rex, `maximize`, `float`, `fullscreen`, `font-size` and `clean` have no equivalent. Each one given as a flag (`--maximize`, `--float`, `--fullscreen`, `--font-size`, `--clean`) prints one notice (`Rex cannot honor <key>; ignored`) and the launch continues. The same keys in config (machine config, `.summon` or a layout) are Ghostty preferences: Rex ignores them silently, so one config works in both terminals. `new-window=true` in config is ignored the same way under Rex. `summon doctor` names the ones set in your machine config.

Under Rex, `summon <project> --new-window` creates a fresh session for the same checkout. Rex opens new windows with their own session and does not let a client move a session into another window, so Summon shows the new session in the current window with a notice. When Summon verifies that the earlier session is live, it says once that the session stays open and gives the `rex kill` command to close it. If the root pane is present but its commands are unverified, the session stays open. The notice omits the close command and says `Summon could not verify its commands. Check the panes in Rex.` `--new-tab` has no separate meaning under Rex because a workspace is always one session in the current window.

## Font Size

Override the font size for all panes in a workspace.

```bash
summon . --font-size 18
```

Persistent via config or `.summon`:

```bash
summon set font-size 14
```

```ini
# ~/code/presentation/.summon
font-size=24
```

Useful for presentations, pairing sessions, or projects where you want a different density than your global Ghostty setting. Under Rex, `font-size` is ignored: the `--font-size` flag prints a notice, and a config value is ignored silently.

## Per-project Config

Place a `.summon` file in your project root to override machine-level config for that project. The file uses `key=value` format:

```ini
# ~/code/myapp/.summon
layout=pair
shell=npm run dev
```

```ini
# ~/code/cli-tool/.summon
layout=minimal
editor=vim
```

```ini
# ~/code/api/.summon
shell=npm run dev
on-start=npm install
env.PORT=3000
env.NODE_ENV=development
```

### Config Resolution Order

When summon launches, config values are resolved in this order (first wins):

1. **CLI flags** (`--layout`, `--editor`, etc.)
2. **Project config** (`.summon` in the target directory)
3. **Machine config** (`~/.config/summon/config`)
4. **Preset expansion** (if a `layout` key resolved above)
5. **Built-in defaults** (`panes=2`, `sidebar=lazygit`, etc.)

## Config Reference

| Key | Type | Default | Description |
|---|---|---|---|
| `editor` | string | *(set during setup)* | Command launched in each editor pane. An empty value counts as unset; with no editor from any source, `summon` starts the setup wizard. |
| `sidebar` | string | `lazygit` | Command launched in the sidebar pane. An empty value counts as unset, so the default applies. For a plain-shell sidebar on one launch, pass `--sidebar ""`. |
| `panes` | integer | `2` | Number of editor panes. |
| `editor-size` | integer | `75` | Width percentage allocated to the editor grid. The sidebar gets the remainder. |
| `shell` | string | `true` | Shell pane toggle: `true` (shell), `false` (none), or a command to run. |
| `layout` | string | | Default layout preset (`minimal`, `full`, `pair`, `cli`, `btop`) or a custom layout name. |
| `auto-resize` | boolean | `true` | Auto-resize sidebar to match editor-size. |
| `starship-preset` | string | | Starship prompt theme preset. When set, each workspace launches with `STARSHIP_CONFIG` pointing to a cached preset TOML file at `~/.config/summon/starship/<preset>.toml`. Requires [Starship](https://starship.rs) installed. If Starship does not answer within 5 seconds or fails, Summon prints a warning and launches without it. Summon writes the preset from Starship's output in one step, so an interrupted launch never leaves a partial file; a cached file that is empty or cut short is generated again. |
| `font-size` | number | | Font size for workspace panes (in points). Ignored under Rex. |
| `on-start` | string | | Command to run in the target directory before workspace creation. |
| `on-stop` | string | | Command to run after workspace closes. It runs once per workspace end, in the workspace's first pane shell (your functions and aliases work), with its output in `~/.config/summon/logs/cleanup-<project>.log`. |
| `clean` | boolean | `false` | Auto-close stale panes from a prior Ghostty session before building a new layout. Set to `true` to enable globally (or pass `--clean` per launch). A layout can set it too. Ignored under Rex. |
| `new-window` | boolean | `false` | Open workspace in a new Ghostty window instead of reusing the front window. Under Rex, a new session is shown in the current window; only the `--new-window` flag skips the switch to a running session. |
| `new-tab` | boolean | `false` | Open workspace in a new Ghostty tab instead of reusing the front tab. No separate meaning under Rex. |
| `fullscreen` | boolean | `false` | Start workspace in fullscreen mode. Ignored under Rex. |
| `maximize` | boolean | `false` | Start workspace maximized. Ignored under Rex. |
| `float` | boolean | `false` | Float workspace window on top of other windows. Ignored under Rex. |
| `env.<KEY>` | string | | Per-workspace environment variable passed to all panes. Set via `summon set env.KEY value`. |

Machine config: `~/.config/summon/config`
Project config: `.summon` (in project root)
Project mappings: `~/.config/summon/projects`

All files use `key=value` format, one entry per line.

## Layout Diagrams

### full preset / panes=3

```
+-------------------- 75% ---------------------+------ 25% ------+
|                    |                          |                 |
|    editor (1)      |    editor (3)            |    sidebar      |
|                    |                          |                 |
+--------------------+--------------------------+                 |
|                    |                          |                 |
|    editor (2)      |    shell                 |                 |
|                    |                          |                 |
+--------------------+--------------------------+-----------------+
      left col             right col                sidebar
```

### pair preset / panes=2

```
+-------------------- 75% ---------------------+------ 25% ------+
|                    |                          |                 |
|                    |    editor (2)            |                 |
|    editor (1)      |                          |    sidebar      |
|                    +--------------------------+                 |
|                    |                          |                 |
|                    |    shell                 |                 |
|                    |                          |                 |
+--------------------+--------------------------+-----------------+
      left col             right col                sidebar
```

### minimal preset / panes=1

```
+-------------------- 75% ---------------------+------ 25% ------+
|                                              |                 |
|                                              |                 |
|                                              |                 |
|    editor (1)                                |    sidebar      |
|                                              |                 |
|                                              |                 |
|                                              |                 |
+----------------------------------------------+-----------------+
```

## Differences from tmux-based Tools

| Feature | tmux-based (termplex) | Ghostty-native (summon) |
|---|---|---|
| Pane rendering | tmux draws pane borders | Ghostty native splits |
| Session persistence | Yes (detach/reattach) | No under Ghostty (close = gone); under Rex the server keeps the session, and `summon open` shows it again |
| Mouse/scrollback | tmux mouse mode | Native Ghostty |
| Colors/rendering | tmux passthrough | Direct GPU rendering |
| Navigation | tmux keybindings | Ghostty split keybindings |
| Platform | Anywhere tmux runs | macOS only |

## Environment Variables

| Variable | Description |
|---|---|
| `SHELL` | Your login shell. Under Rex, each pane starts this shell. Under Ghostty, panes run in the shell Ghostty starts, and `SHELL` only decides whether the lines Summon types into the first pane, and the setup file they load, use the fish form (a path ending in `/fish`) or the bash and zsh form. Summon uses `/bin/zsh` if `SHELL` is unset, relative or points to a missing path. For a new workspace on a local Rex socket, Summon checks that the selected shell is an executable file with no `=` in its path before `on-start` and checks the same path again after the hook. If the check fails, set `SHELL` to an executable login shell such as `/bin/zsh` and retry. Switches and restarts use the existing shells. |
| `NO_COLOR` | When set to a non-empty value, disables all ANSI colors. Follows the [NO_COLOR](https://no-color.org) standard. |
| `FORCE_COLOR` | Any value except `0` or `false` turns ANSI colors on, and `0` or `false` turns them off, whether or not the output is a terminal. Without it, stdout and stderr each get color only when that stream is a terminal. A non-empty `NO_COLOR` wins over it. |
| `COLORTERM` | When set to `truecolor` or `24bit`, the setup wizard shows colored palette swatches for Starship presets. |
| `STARSHIP_CONFIG` | Set automatically by summon when `starship-preset` is configured. Points each workspace to a cached preset TOML file. Do not set manually. |
| `SUMMON_WORKSPACE` | Set to `1` in all panes inside a summon workspace. Used to detect nested launches — if you run `summon` inside an existing workspace, you'll see a warning prompt suggesting `--new-tab` or `--new-window` instead. There is no warning when the project opens in a new tab or window, or when the backend is Rex, because a Rex launch creates its own session. |
| `SUMMON_DEBUG` | Set to `1` to enable debug output. Each message is timestamped and written to stderr only; Summon does not write debug output to a file. Useful for diagnosing launch issues or AppleScript failures. |
| `SUMMON_NO_CACHE` | No effect. It disabled a cross-invocation read cache (`~/.config/summon/cache.json`), which is gone: machine config and the project registry are read from disk on every invocation. An old `cache.json` is no longer read, and you can delete it. |
| `SUMMON_NO_SPINNER` | When set (to any value), launch progress is printed as plain lines instead of an animated spinner. In a terminal, a plain line is cut to the terminal width (also with `NO_COLOR`); a pipe or a file gets the whole line. |
| `SUMMON_NO_VISIBILITY` | Set to `1` to keep normal status-monitor polling instead of negotiating terminal visibility reports. |
| `EDITOR` | Editor used by `summon layout edit` to open a custom layout file. Falls back to `vi` if unset. |
| `XDG_CONFIG_HOME` | Read by `summon doctor --fix`. When it points anywhere other than `~/.config`, doctor does not edit the Ghostty config, because Ghostty may load another file. |
| `TERM_PROGRAM` | Set by your terminal. Summon reads it to pick the backend: `rex` selects Rex, `ghostty` selects Ghostty (see [Prerequisites](#prerequisites)). |
| `REX_SERVER` | The Rex server that a Rex terminal exports. Inside a Rex terminal, Summon launches on this server (else on the default socket, `~/Library/Application Support/rex/server.sock`). With no `TERM_PROGRAM`, it counts only when `rex whoami` answers on it. Inside Ghostty or another terminal it is ignored. |
| `REX_BIN_DIR` | A directory that contains the `rex` CLI. Summon looks for `rex` there after `PATH` and before the Rex app bundles. |

## Exit Codes

| Code | Meaning |
|---|---|
| `0` | Success |
| `1` | Usage error or configuration error (bad flag, invalid value, unknown project, etc.), or a launch failure (no supported terminal found, Accessibility permission denied, etc.) |
| `2` | A guard failure or refusal, for example: commands with shell metacharacters that cannot be confirmed without a TTY, `summon doctor` found issues, a Rex workspace that cannot be verified (Rex server not answering, or a record whose Rex identity cannot be read), the `rex` CLI missing for a command that needs it, or `summon clean` refusing a session that still has panes |
| `130` | User cancelled — Ctrl+C or EOF at a prompt (and Escape or Ctrl+D at a yes/no key prompt), `n` at a launch confirmation (nested workspace, install, dangerous commands), or `0` in the `summon open` picker (128 + SIGINT). Declining to save or overwrite a custom layout exits 0; declining "Save these settings?" in the wizard starts it over |

If you see an unexpected error, re-run with `SUMMON_DEBUG=1` for full diagnostics:

```bash
SUMMON_DEBUG=1 summon .
```

Debug output is timestamped and written to stderr only. To keep it, redirect stderr, for example `SUMMON_DEBUG=1 summon . 2> summon-debug.log`.

## Troubleshooting

### Ghostty not found

```
summon: error: Neither Ghostty.app nor the Rex CLI was found. Install Ghostty (https://ghostty.org) or Rex and retry.
```

A launch needs Ghostty or Rex. Summon checks for Ghostty in `/Applications/Ghostty.app` and `~/Applications/Ghostty.app` (Homebrew), and for the `rex` CLI on `PATH`, in `REX_BIN_DIR`, and inside `Rex.app` and `Rex Beta.app` under `/Applications` and `~/Applications`. Install either one. With only Rex installed, Summon uses Rex and does not need Ghostty. `--dry-run` does not fail here: it prints the Ghostty script with a notice.

Commands that need the Rex CLI and cannot find it (for example, `summon clean`) print `rex CLI not found; open the Rex app once or set REX_BIN_DIR.` and exit 2.

### macOS Automation permission

With Ghostty, on first use macOS will ask you to grant permission for your terminal to control Ghostty via AppleScript. Go to System Settings > Privacy & Security > Automation and ensure your terminal is allowed to control Ghostty.

### Unknown project name

```
summon: error: "myap" is not a known command or registered project. Try: summon --help
Did you mean: myapp?
To register as a project: summon add myap /path/to/project
Or see available:         summon list
```

This appears when the first argument is neither a known subcommand nor a registered project. The `Did you mean` line comes right after the error when registered names or subcommands are close to the argument: up to three names, the most recently launched project first. A project matches by prefix, subsequence or a small edit distance. A subcommand matches only by prefix or one edit (a typo such as `summon stauts` or `summon sesion`), and is shown as `summon <command>`. When a subcommand is the best match, the `summon add` hint is left out, and the `summon list` hint is left out when `summon list` is itself the suggestion. The exit code is still 1, and Summon does not run or launch the suggestion. `summon open`, `remove`, `session add` and `session <name>` print the same `Did you mean` line for a project name that is not registered. `summon focus`, `inspect`, `title` and `clean` print it only when the name is not registered and has no status record (Summon has never launched it); they keep exit code 2. Fix the name, register the project with `summon add myapp /path/to/project`, list registered projects with `summon list`, or pass a direct path (e.g. `summon ~/code/myapp`) instead.

### Config file location

All config files are at `~/.config/summon/`:

```
~/.config/summon/
  config      machine-level settings
  projects    project name -> path mappings
  trust.json  SHA-256 hashes of trusted .summon files
  layouts/    custom layout files (one file per layout)
  starship/   cached Starship preset TOML files (auto-generated)
  status/     workspace status JSON per project, plus <project>.launches/ with
              per-launch manifests, pane files, liveness (.pid, .active) files
              and, until the first Ghostty pane reads it, that pane's setup
              file (.setup)
  snapshots/  context snapshot JSON files per project
  logs/       cleanup-<project>.log: on-stop command output, written by the
              cleanup trap when a workspace closes (debug output is not logged here)
```

Per-project config lives in your project root as `.summon`.

Files are plain text (`key=value` format) and safe to edit manually.

## Security — Trust and Shell Metacharacter Detection

### `.summon` File Trust Gate

For a Rex launch, Summon checks the project's launch lock before asking whether to trust its `.summon` file. If permissions prevent reading the lock, both a launch and its dry run exit with code 2 and print the lock path. Fix its permissions or remove it, then retry. To show an already running workspace while the lock is unreadable, use `summon focus <project>`, `summon open <project>` or Enter on its running monitor row.

Before a project's `.summon` file is acted upon, its SHA-256 hash must be recorded as trusted. This is a direnv-style model. A launch with an untrusted file says why: `This project has a .summon file.` when it was never trusted, or `This project's .summon file changed since you trusted it.` (for example after `git pull`). On a terminal, summon then shows the file (control characters escaped) and asks:

```
Trust this file and continue? [y/N]
```

`y` trusts exactly the content shown and continues (launches, or prints the `--dry-run` script). Any other answer trusts nothing and launches nothing:

| Key | Direct launch, `--dry-run`, `summon open` and the picker | Enter in `summon status` |
|-----|-----------------------------------------------------------|--------------------------|
| `n` or Enter | Nothing more is printed; exit 130 | `Launch cancelled.` and `Trust declined. Nothing was trusted.`, then any key returns to the dashboard |
| Escape, Ctrl+C or Ctrl+D | Nothing more is printed; exit 130 | `Launch cancelled.` and `Nothing was trusted.`, then any key returns to the dashboard |

Other keys are ignored until you answer. A `y` or `n` followed only by Enter in one read (a paste, or automation that sends both at once) counts as that key; longer text is ignored. The status monitor asks on the normal screen after it closes the dashboard. Without a terminal (scripts, CI) nothing is asked: the launch fails with exit 1, as before. `summon session` (a named session or `--all`) never asks; it skips the untrusted project and continues. You can also grant trust explicitly:

```bash
summon trust .                    # trust the .summon file in current directory
summon trust ~/code/myapp         # trust a specific project
```

Trust is stored in `~/.config/summon/trust.json` and revoked automatically if the `.summon` file content changes. If the JSON is damaged, Summon warns that a new grant replaces it and drops all other grants. An unreadable or oversized database blocks new grants. Summon also refuses a grant that would take the file over 1,048,576 bytes, including the final newline. Each refusal gives the path of the file and one instruction that fits the cause: restore access to it, move away what is not a file, or back it up and remove the entries of projects that you no longer use. The `SHA-256` line of `summon trust` is the hash that was stored. `trust.json`, `config`, `projects` and layouts can be symbolic links (for example into a dotfiles checkout): Summon writes to the target and keeps the link, and refuses to write when the link leads to no file. Re-run `summon trust <dir>` after any edit.

A `.summon` must be a regular file of at most 1 MiB. A symlink to such a file is fine (for example from a dotfiles repository). Summon refuses a `.summon` that is a directory, a FIFO, a device or a socket, or that is larger than 1 MiB, without reading it, and `summon trust` refuses it too. `summon session` skips such a project like an untrusted one and lists it as `skipped (refused .summon)`.

Summon refuses a command or env value that contains a control character, from any source (flag, machine config, `.summon` or a layout), with an error that names the key and its source and states the rule: an env value must be printable text on one line, and a command may also hold a line break. A tab is allowed in both, except in a pane command under Rex (see [Summon under Rex](rex.md)). `summon set` refuses such a value before it stores it (see [`summon set`](#summon-set-key-value)).

### Shell Metacharacter Detection

When summon reads a `.summon` file from a project directory, it checks the command keys (`editor`, `sidebar`, `shell`, `on-start`) for shell metacharacters: `;`, `|`, `&`, `` ` ``, `$(`, `${`, `<`, `>`.

If any are found, summon lists the suspicious commands, then asks about each one in turn:

```
summon: warning: config contains commands with shell metacharacters:
  shell = npm run dev && echo "done"
Continue with shell? [y/N/s(kip pane)]
```

The warning lists every flagged command once, and each question names the key it asks about. Choose `y` to run that command, or `s` to skip that pane and continue with the others. `n`, Enter or any other answer aborts the launch: summon prints `Aborted.` and exits 130 (user cancelled).

This protects against accidentally executing unreviewed commands from cloned repositories. The behavior depends on the environment:

| Context | Behavior |
|---|---|
| Interactive terminal (TTY) | Prompts for confirmation (default: no) |
| Non-interactive (CI, piped) | Refuses to execute, exits with code 2 |
| `--dry-run` | Skipped (no commands are executed) |
| CLI flags | Not checked (you typed them yourself) |
| Machine config | Not checked (you set them via `summon set`) |
| `on-start` (any source) | Always checked (runs via shell execution) |

`.summon` project files are checked for all command keys. The `on-start` value is additionally checked regardless of source (CLI, machine config, or project file) since it executes via shell.
