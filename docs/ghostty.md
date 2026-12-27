# Ghostty compatibility and workflows

Summon supports Ghostty 1.3.1 and later on macOS. Ghostty 1.4.0 is the recommended security baseline. Run `summon doctor` to see the installed version, detected capabilities and effective configuration.

Summon also runs workspaces in Rex (beta). The backend is detected from the terminal that runs `summon`, so nothing on this page changes when Ghostty is the terminal in use; what differs under Rex (detection, session and pane mapping, already-running behavior, `summon clean`, per-launch files) is documented in [Summon under Rex](rex.md).

## Compatibility

| Runtime | Behavior | Validation |
|---|---|---|
| Ghostty 1.3.1 | Existing workspace launches remain supported. Doctor recommends upgrading; newer actions require their actual capabilities. | Compatibility fixtures cover older CLI/dictionary behavior and launch defaults. A native 1.3.1 runtime was unavailable; it has not been tested here. |
| Ghostty 1.4.0 | Supports native pane observations, title overrides, optional tab detachment and `+ssh`, subject to capability checks. Visibility reporting is negotiated with the terminal. | Native macOS fixtures cover exact focus, observations, title read/set/reset, detachment and visibility/mode restoration. |
| Missing application or unavailable probe | Doctor reports FAIL or UNAVAILABLE with recovery guidance. Explicit native commands cannot claim success without a confirmed target and capability. | Missing, malformed, denied and timeout cases have regression coverage. |

Capabilities come from the installed scripting dictionary, action list and terminal replies. A version number alone does not establish support or permission. New explicit commands return 0 on success, 1 for invalid usage/input, and 2 for an unavailable target or capability.

## Login shells

Summon types into the first pane of a Ghostty workspace, because that pane is a shell that already runs. It types one line that loads a private per-launch setup file (the workspace environment, the liveness files and the cleanup trap) and then the `cd` and the pane's command. The syntax follows your login shell, chosen by the same rule as under Rex: `$SHELL` when it is an existing absolute path, else zsh. A shell whose path ends in `/fish` gets the fish form; every other shell gets the bash and zsh form. If Ghostty's `command` setting starts a different shell than `$SHELL`, set `SHELL` to match. The fish form is checked as generated text only; it has not yet been run in a real fish session under Ghostty. The setup file removes itself when the shell reads it. If the pane closes before that, `summon clean` or `summon clean --orphans` removes the file once it is older than ten minutes, also for the current launch. The typed line loads the file only when the file can be read: ` [ -r '<path>' ] && . '<path>'` in bash and zsh, ` test -r '<path>'; and source '<path>'` in fish. A launch interrupted while its script runs (Ctrl+C, SIGINT, SIGTERM or SIGHUP, sent to the process group or only to the `summon` process, for example SIGHUP when the terminal that runs `summon` closes) stops the script at once (osascript gets SIGTERM, then SIGKILL after 0.5 s), removes the file and then ends by that signal; it closes nothing it opened. If the script had already typed the line into a root pane in another window or tab (for example one that `--new-window` opened), that abandoned pane prints no error, because the file is gone, and runs without the workspace variables and the cleanup trap; close it by hand. A signal that arrives after the script finished successfully does not stop the launch: the workspace is recorded, the file stays for the root shell, and then Summon ends by that signal. `--dry-run` shows the content of the file after the script as comment lines, under `-- Root pane setup file: a real launch writes these lines to <path> (mode 600), the root pane sources it and its first line removes it; a dry run writes nothing.`, with control characters escaped.

## Diagnose effective configuration

```bash
summon doctor
summon doctor --verbose
summon doctor --fix
```

Doctor reads effective configuration through Ghostty's CLI, including defaults. An absent setting in your config file can already have the recommended effective value. The report includes shell integration, command notifications, scrollback compression, hyperlinks, clipboard access, window resizing and screen-checksum reporting. Security preferences are advisory; doctor does not change those protections automatically or print the full environment/configuration.

`--fix` can append the existing shell-integration and notification recommendations only when their effective values need correction, their keys are absent from an existing writable target, and the configuration source is unambiguous. It backs up the file and reads the effective configuration again. It preserves explicit values, including deliberate disablement. Includes, another configuration source, unavailable evidence or a missing target require manual review/edit/reload instead of speculative writes.

An upgrade warning alone does not fail the command. Unresolved failures or unavailable diagnostic evidence return exit code 2, including command, permission and port failures that remain after a configuration fix. Repair the reported cause and run doctor again; probe failures are retried on the next invocation.

When System Events does not answer the Accessibility check within 2 seconds, doctor prints `Accessibility permission could not be checked (System Events did not answer); a launch will report it if it is missing` as INFO, which is neither a pass nor a failure. A launch also goes on in that case, and a real denial is reported when the workspace script runs. A check that answers with a denial still stops the launch before any window opens.

When a launch fails, Summon closes only what that launch created: the window opened by `--new-window` or the tab opened by `--new-tab`, found by its id. It never closes your own front window. A launch into an existing window closes nothing, and any splits it already added there stay, so close them by hand.

## Inspect and focus existing panes

```bash
summon inspect myapp
summon inspect myapp --json
summon focus myapp
summon focus myapp shell
```

`inspect` reads stored workspace state and current per-pane terminal ID, title, foreground PID and TTY without activating Ghostty. An unavailable foreground PID/TTY is `null` in JSON. These are observations; the root-shell marker/PID still determines workspace liveness.

New launches capture exact native terminal IDs. `focus myapp` selects the recorded root; an optional pane name selects that exact recorded pane. Use `inspect` to find valid names. Native IDs last for the lifetime of their surfaces, not across closure or application restarts. Focus resolves the containing tab/window at the time of the action, so a moved pane can still be selected.

Old status records remain readable but may lack native identity. Closed panes, legacy records or unavailable permissions produce guidance and exit 2; focus never guesses by title/directory or automatically launches another workspace. Select the workspace in Ghostty, or explicitly relaunch when you are ready to capture fresh identity. For permission failures, run doctor and review System Settings > Privacy & Security > Automation and Accessibility.

`summon open myapp` and its alias `summon switch myapp` act on that project directly: a running workspace is focused, a stopped one launches, and one whose liveness cannot be read is refused with the reason (exit 2). Without a name both show an interactive picker. Selecting an active row focuses its recorded root; selecting a stopped row launches it. The status dashboard uses the same active/stopped distinction for Enter. Use `summon focus myapp` for a direct named target, or `summon myapp` for an explicit launch.

## Read, set and reset titles

```bash
summon title myapp
summon title myapp --set 'API development'
summon title myapp --reset
summon title myapp shell --set 'Remote shell'
summon title myapp shell --reset
```

Without a pane argument, title commands target the tab currently containing the recorded root. With a pane argument, they target that pane. Reading shows the override, or `(no title override)` when it is empty. Reset clears the override and lets Ghostty choose the title again. Project names and stored pane keys remain unchanged.

Titles accept ordinary Unicode and emoji up to 256 codepoints. Empty `--set`, control characters and bidi override/isolate characters are rejected; use `--reset` to clear an override. `--set` and `--reset` are mutually exclusive.

A mutation is confirmed by reading the resulting override. If the outcome is unknown after a timeout, read the title before retrying; Summon does not automatically repeat the mutation. Unsupported properties and missing targets exit 2 without a guessed selection.

## Clear restored panes

When Ghostty restores a multi-pane tab from a previous session, a launch from that tab builds the new layout inside the first pane. To close the other panes first, enable clean for one launch or for every launch:

```bash
summon <project> --clean     # this launch
summon set clean true        # every launch
summon <project> --no-clean  # skip it once when enabled in config
```

Clean is off by default. A layout can also set `clean`. When enabled, Summon counts the panes in the front window's selected tab, prints `Clearing <n> stale panes from previous session...`, builds the workspace in that tab and closes every counted pane except the first. It closes only the panes that it counted, by their terminal IDs, also when you select another tab before the workspace is built. When that tab was closed or its panes changed since, the launch stops with exit 1 before it closes or types anything. When the panes cannot be read, Summon says so and closes none. Clean does nothing inside a running Summon workspace (`SUMMON_WORKSPACE` is set), when opening a new tab or window, or when the tab has one pane. Later projects in a session open in separate tabs and leave the first tab intact. A dry run skips the pane count and shows a close step only for an explicit `--clean`, with a note that a real launch closes the counted panes by their IDs. Rex ignores clean.

A program in a closed pane, such as LazyGit or vim, receives SIGHUP. Save your work before launching with clean from a restored tab.

## The tab that a launch uses

A launch into the current tab reads the selected tab when it starts and builds the workspace there, on the first pane of that tab. It stays there when you select another tab while it waits for a prompt, an `on-start` command, an install or another launch. This is true inside a Summon workspace too. Without clean it closes nothing, and other panes that you open or close in that tab do not matter. When the first pane was closed meanwhile, the launch stops with exit 1 before it splits or types anything. When the tab cannot be read, clean closes nothing and the launch uses the tab that is selected when it builds the workspace. When Ghostty does not run yet, a launch with clean starts it after the project, trust, setup and nested-workspace questions, and before the command check, the `on-start` command and an install, because the panes that Ghostty restores are the ones to close. A launch without clean starts it after all its prompts. A dry run does not read the tab.

## Several launches at once

Summon runs one Ghostty launch script at a time. A second `summon` command that starts meanwhile prints `waiting for another summon launch in Ghostty to finish.` and continues when the first script has ended. Each launch builds in the tab from which it was started, or in its own new tab or window. Two launches from the same tab still build in the same tab: add `--new-tab` to one of them. `summon doctor` names a launch lock that a stopped process left behind. A lock that cannot be used stops a launch with exit 2 before any prompt and before `on-start`, and it stops a whole session, because no project can start.

## Optional detach binding

```bash
summon keybindings --detach-tab
summon keybindings --vim --detach-tab
```

These commands print the normal navigation snippet with one additional binding:

```ini
keybind = summon-nav:n = move_tab_to_new_window
```

After installing the snippet and its activation binding in your Ghostty config, `n` in `summon-nav` moves the whole current tab to a new window. This does not detach one pane. The command checks action support before printing a snippet and never edits global configuration. Without `--detach-tab`, generated output remains unchanged. Drag handles remain a separate user preference.

## Visibility-aware status monitor

The interactive monitor negotiates terminal visibility reports. A reported hidden state pauses regular status reads, PID/Git work and frames while input remains responsive. A visible report refreshes the current state immediately. Unknown visibility is treated as visible.

If reporting is unsupported or replies are lost, the monitor returns to normal three-second polling. The footer does not change; the `?` help adds a line saying that the monitor refreshes every 3 seconds, also while it is hidden, and `SUMMON_DEBUG=1` logs the fallback to stderr. A bounded watchdog also recovers from a lost visible report. Help/error overlays are not dismissed by protocol replies, and leaving the monitor restores the visibility mode it changed.

To use ordinary polling explicitly:

```bash
SUMMON_NO_VISIBILITY=1 summon status
```

`status --once` and non-TTY output do not negotiate visibility. Regular status refreshes, briefing and ports do not query the native pane inventory; native actions run on demand.

Validation distinguishes deterministic behavior from native observations. A 30-second controlled test verifies zero new status reads, Git subprocesses and frames after existing fetches settle while hidden. A native minimize/restore trace also showed no frames during a reported hidden interval of 1.722 seconds; duration is informational, and no minimum hidden duration is assumed. Background tabs have reported conservative visible state in some native contexts and hidden state in others, so tab selection alone does not guarantee work suppression. These checks are not CPU or battery benchmarks.

## Opt-in SSH pane recipes

Ghostty 1.4 adds `ghostty +ssh`. Summon passes this explicit pane command through its existing command handling; it does not replace ordinary `ssh` commands automatically. `dev-host` below is an example SSH alias, not a host contacted during validation.

For a local editor and a remote shell pane, put this in the project's `.summon` (an empty `sidebar=` counts as unset, so the machine config or the default `lazygit` applies; pass `--sidebar ""` for a plain-shell sidebar on one launch):

```ini
layout=cli
editor=vi
shell=ghostty +ssh -- dev-host
```

When Ghostty's CLI is absent from PATH, use this shell command instead:

```ini
shell=env '/Applications/Ghostty.app/Contents/MacOS/ghostty' +ssh -- dev-host
```

The existing command resolver looks up the first executable by name. `env` allows the quoted bundle path to remain an argument; a quoted absolute bundle path as the first `.summon` executable is not supported. Use the installed bundle path shown by `summon doctor --verbose` if your application lives elsewhere.

For a tree layout, create the named layout file `~/.config/summon/layouts/ssh-dev`:

```ini
tree=editor | remote / shell
pane.editor=vi
pane.remote=ghostty +ssh -- dev-host
pane.shell=
```

Then select it in the project's `.summon`:

```ini
layout=ssh-dev
```

This creates an editor on the left and remote/plain-shell panes stacked on the right. Every bare name has a definition; the empty `pane.shell=` deliberately opens a plain shell. Tree definitions belong in the named layout file, not directly in `.summon`. For the bundle fallback, replace the remote definition with:

```ini
pane.remote=env '/Applications/Ghostty.app/Contents/MacOS/ghostty' +ssh -- dev-host
```

Review the project configuration and any named layout before trusting or launching them. Trust records the exact project `.summon` contents; editing that file requires renewed trust. Preview without opening a connection or writing workspace status artifacts:

```bash
summon trust .
summon . --dry-run
```

### Remote setup and fallback

The installed `ghostty +ssh --help` describes two default setup steps: request forwarding of `COLORTERM`, `TERM_PROGRAM` and `TERM_PROGRAM_VERSION`, and install Ghostty's terminfo entry on the remote host using `tic`. Successful terminfo installation is cached. Environment forwarding requires the remote server to accept those variables, for example with:

```text
AcceptEnv COLORTERM TERM_PROGRAM TERM_PROGRAM_VERSION
```

To skip terminfo installation while retaining environment forwarding:

```ini
shell=ghostty +ssh --terminfo=false -- dev-host
```

In this case the remote session uses `TERM=xterm-256color`. If a terminfo install fails, Ghostty prints a warning and continues with that fallback. Disabling both setup steps leaves `TERM` unchanged:

```ini
shell=ghostty +ssh --terminfo=false --forward-env=false -- dev-host
```

These are ordinary remote shell sessions. They do not provide reconnect or remote-session persistence. The recipes are validated through parsing and dry-run generation; validation does not establish an SSH connection or change a remote host.

## Inherited terminal improvements

Ghostty upgrades can improve terminal rendering, I/O, resizing and scrollback behavior independently of Summon. Retain default scrollback compression unless your workload provides a reason to change it; compression is not a reason to configure unlimited history or increase pane defaults. Summon has not attributed a CPU/battery percentage to this integration or changed launch delays on that basis.
