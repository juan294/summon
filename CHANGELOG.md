# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.4.0] - 2027-01-01

### Added

- `summon doctor --verbose` now shows the Rex server's physical memory use in MiB and its thread, open file and session counts when available. Diagnostics require Rex API revision 75 or later. They do not affect check totals, exit codes or repairs. Plain `summon doctor` skips this request.

### Fixed

- If Rex restarts before the root pane reports that it started, Summon can now recognize the restored workspace. When it verifies that a new local server instance brought back the same session and root pane, `summon status --once` shows `restored`. Run `summon <project>` from a Rex tab outside the workspace with the original layout to restart eligible commands in the same panes. Older workspace records still use the original startup checks. No migration is needed.
- If a Rex restart is running without a usable startup receipt, `summon clean --orphans` keeps the files and no longer suggests removing them. This protects against running the command twice.
- Before creating a local Rex workspace, Summon checks that the selected login shell is an executable file and that its path contains no `=`. It checks the same path again after `on-start`. If either check fails, the error names the path so you can correct `SHELL` and retry.

### Known issues

- With ksh as the login shell, a program started by a shell function or a sourced file in a restored Rex pane can receive the restart command (G4, S4). Summon cannot reliably distinguish that program from a slow shell startup command. Exit the program before running `summon <project>`, or use `--new-window`.

## [2.3.13] - 2026-12-29

This patch prevents duplicate Rex sessions after a failed launch and keeps Ghostty launches in the tab they started from. It also protects your last saved snapshot and speeds up session previews and the Rex project picker.

### Fixed

- If Rex creates a workspace but loses the reply, an ordinary retry now looks for the original session. If Summon cannot verify the result, it stops, names the Rex sessions that can belong to that launch, also renamed ones, and gives the command that clears the attempt. When Rex had already answered, it names exactly the one session, and closing that session is enough. It gives no such command while the process that started the launch, or the `rex` process that it started, is alive. Two simultaneous launches can still both run `on-start`. Each `rex kill` command that Summon prints names the server when it is not the one of your terminal.
- A Rex launch that ends before Rex receives the request leaves nothing behind, so the next launch starts normally. This covers Ctrl+C before Summon asks for the session, a server that does not answer the connection and a `rex` that cannot start. The same is true when Rex answers with an error of its own, such as no free terminals, and made no session.
- A `rex` that crashes while it creates a workspace, a launch file that Summon cannot read, or a launch folder that it cannot list no longer leads to a second session. The next launch stops and says what to do. `summon clean <project> --orphans` lists such a launch file and says what makes it usable again when Summon knows it. `summon focus`, `summon inspect` and `summon title` point to that review.
- `summon open` and `summon switch` name `summon clean <project> --orphans` for a launch that Summon cannot verify.
- If Rex stops while Summon restarts a restored workspace, the error now also names a pane that Summon could not read or whose startup files still ran a program. Summon no longer reports a finished restart when Rex ends the connection during its last question.
- A damaged pane file that names the Rex session of another workspace no longer makes Summon take over that session or offer the command that closes it.
- `summon inspect` keeps the details it has already read when a Rex pane times out. It skips only that kind of read on later panes and tells you how to retry. An unreadable port list no longer looks empty.
- In Ghostty, `--clean` closes only the panes that Summon counted, and stops before it closes or types anything if that tab is gone or changed.
- A Ghostty launch into the current tab builds in the tab that was selected when it started. Before, it could type into another tab that you selected during a prompt, an `on-start` command or an install.
- In Ghostty, `--new-window` and `--new-tab` now use the window or tab that they open. If another window or tab came forward at that moment, Summon could build the workspace in it, and close it after an error.
- Switching to another Ghostty window at the moment when Summon looks for a tab no longer stops `summon focus`, `summon inspect` or `summon title`. After a failed launch, such a switch can no longer make Summon close a tab of the other window.
- `summon focus` on a workspace in a Ghostty window behind another one no longer changes the selected tab of the window in front.
- When Ghostty runs without an open window, a launch now says so and names `--new-window`, instead of a raw AppleScript error.
- Ghostty launches that start at the same time run one after the other, so two launches from different tabs, or with `--new-tab`, no longer mix their panes. Two launches from the same tab still share it.
- A failed Ghostty launch prints one readable error and closes the tab or window that it opened. An error about a missing window no longer asks for the Accessibility permission.
- In Ghostty, `--new-tab` leaves the original tab's panes alone even with `--clean`. The first project in a session now honors `--new-tab` too. `--new-tab` and `--new-window` override the opposite setting, and `new-window=true` in the config applies to the first project of a session.
- A layout can set `clean`, as the manual says, and `summon freeze` saves it. A project that opens in a new tab no longer asks the nested-workspace question.
- Saved sessions accept registered project names such as `api.v2` and `2demo`. If a project is skipped or a tab fails to open, the summary names the affected projects. These partial runs still exit 0. A session that stops says where it stopped, what was launched, skipped or failed, and what was not started.
- `summon session` refuses words that it does not use, so `summon session work --all` no longer launches every project. `summon session add` says when it replaces a session and shows the old list.
- Git snapshots preserve filenames, including leading spaces. A failed or oversized save leaves the previous snapshot intact. A delayed exit from a closed workspace can no longer overwrite a newer snapshot. Snapshots do not depend on your Git settings for color, decoration, signatures, quoting and log encoding, and file names that are not valid UTF-8 stay distinct.
- If Git is unavailable when a Rex workspace ends, cleanup can finish without a new snapshot. Summon cannot reconstruct the missed state. The notice gives the time of the last snapshot. Once Git responds, run `summon snapshot save <project> --dir <directory>` to save the current state. `summon open`, `summon inspect`, `summon focus` and `summon title` now print this notice too.
- `summon snapshot save` without `--layout` keeps the layout name of the workspace or of the last snapshot. `summon snapshot clear` exits 1 when it cannot remove a snapshot.
- A warning about a damaged status record is printed once in each command, not once for each time that the record is read.
- `summon ports` and `summon doctor` report incomplete checks when a source cannot be read. `summon ports --json` includes `claimNotes` for missing claims. `summon trust` refuses a change that would make its file too large to read, gives one instruction for each problem and prints the hash that it stored.
- A launch stops with exit 1 when it cannot read the `.summon` file of the project, and says so. Before, it ignored the project settings without a word when the directory of that file was closed or its volume did not answer.
- `summon <path>` refuses a file (`Not a directory`) instead of building a workspace in which no pane can start. `summon add` warns about such a path.
- The project picker, the dashboard and `summon ports` tell apart projects whose names differ only at the end. When a row of the dashboard cuts a name, the line above the keys names the selected project in full, or by its end when the terminal is too narrow.

### Changed

- `summon session --all --dry-run` skips the pause between launches. In a local eight-project test, the median preview took 146 ms, down from 1.57 seconds. Live launches keep their pacing.
- `summon open` and `summon switch` without a project name share a Rex status request across eligible workspaces. In a local test with 16 active workspaces on one server, the picker used one Rex process instead of 33. Selecting a project still checks its identity again.
- `summon ports` reads the trust file at most once per scan.
- After reading workspace status, `summon briefing` gives Git five seconds across all projects. It marks missing details as unavailable. Run it again when Git responds. It fits a 40-column terminal.
- When several Rex workspaces ended, a status read no longer waits up to five seconds for each. The next read continues with the rest. A notice names each workspace that waits and the command to run before you launch it again.

### Known issues

- With ksh as the login shell, a program started by a shell function or a sourced file in a restored Rex pane can receive the restart command (G4, S4). Summon cannot reliably distinguish that program from a slow shell startup command. Exit the program before running `summon <project>`, or use `--new-window`.

## [2.3.12] - 2026-12-23

This patch fixes the restart of a Rex workspace after a Rex server restart, when Rex has started Claude Code again in its root pane. Install it before you restart the Rex server for an update.

### Fixed

- `summon <project>` restarts a restored Rex workspace also when Rex has started the program of the root pane again after a server restart, such as Claude Code. Before, it refused, and the other panes stayed at an empty shell. The root pane keeps its program, the panes at a shell run their commands again, and the workspace is tracked as active. This works with zsh, bash, sh, dash and ksh as login shell. That root pane has no cleanup trap: the snapshot is saved by the next status read, and a launch with `on-stop` says that the hook will not run. The launcher tab closes after such a restart, unless there is something to read. A root pane that runs another program still refuses.
- `summon <project>` right after a Rex server restart no longer types into a shell that is still running its startup files; it waits up to 10 seconds for them (with dash only for the programs that they start). Rex starts the earlier program right after them, and that program could receive the line.
- A shell whose startup files ask for one key, such as an update question, no longer gets the restart line as its answer, except with dash, where Summon cannot see the question. Summon names the pane and asks you to answer the question first. When the question comes up later, during `on-start` or the restart, that pane is left alone and named. A pane whose question took the line, or whose shell was too slow, is now named instead of reported as restarted.
- With dash as login shell, a pane no longer counts as not started when dash failed to start one of its startup commands.
- A restored side pane whose program Rex has started again no longer delays the restart by up to 10 seconds.
- A Rex restart that was interrupted, and whose session Rex then restored once more, no longer loses panes. Summon recorded only the panes that had started, so the next `summon <project>` left the others out. It now discards the unfinished restart, or keeps every open pane in the record when the root pane had started, so the next `summon <project>` restarts every pane.

### Known issues

- With ksh as login shell, a program that a shell function or a sourced file (`. ./file`) runs in a restored pane can receive the restart line (S4, also in earlier versions). End it before `summon <project>`, or use `--new-window`.

## [2.3.11] - 2026-12-22

This release fixes everything that the audits of 2.3.0 to 2.3.10 noted and left open, including observations that were not listed as known issues.

### Fixed

- One answer from the Rex server without a live session no longer ends its launch. In 2.3.10 and older, when the combined read failed and the first session list came back empty, `summon status` showed that workspace as stopped, wrote the end into its record and removed its launch files; `summon clean <project>` did the same. One list that lacks a session is never enough now: a second answer from Rex must confirm that it is gone.
- The same rule holds for the view of one session: a single view without the panes of a workspace no longer ends its launch.
- A Rex session that closes while Summon reads it shows as stopped, not as unknown with a raw Rex error.
- Ctrl+C right after a Rex launch starts, then the same command again, no longer opens a second session: the second launch says that it waits, at most five seconds, until the first one can be adopted. A dry run says that a real run waits. After `kill -9` on a launcher, each later launch that would create a session also waits for the `rex` process that it left, and refuses when that process does not end. A launch that already waited for the killed launcher adopts its session instead of creating a second one.
- Ctrl+C while `summon <project>` restarts a restored workspace, then the same command again, no longer types a second restart line that the program in the root pane could receive as input.
- A launch that ended before it had a Rex session no longer leaves a note in every status read until its files are removed by hand. Summon removes them after five minutes, when Rex lists sessions and none of them can belong to that launch (by its name or by the time it was created). While Rex has no session at all, the note stays.
- `summon <project>` removes the launch lock of a killed launcher also when it only switches to the workspace, so `summon doctor` no longer reports it.
- `summon open <project>`, `summon ports` and `summon briefing` say on stderr what their status read changed: a launch adopted, ended or removed. `summon open --dry-run` forecasts it. `summon ports` no longer counts a launch that the same read removed.
- The notes about an earlier launch name a command that works: `summon clean <project> --orphans`.
- A launch that waits for another launch of the project says so in a terminal with `NO_COLOR` or `SUMMON_NO_SPINNER`.
- `summon <project>` right after a Rex server restart waits up to 10 seconds for shells that still run their startup files, and says so. Before, it could refuse because the root pane ran a program such as `grep`, or leave a pane out.
- When Rex stops during the restart of a restored workspace, Summon says so and no longer reports success. When the root pane of a workspace is closed, `summon <project>` says that `--new-window` starts the full layout.
- The animated progress line of `summon session` no longer draws over the line of a launch that waits.
- When a restored workspace restarts without some of its panes (the restart line could not be sent, the program could not be read, or the pane was closed), the last line names them, and a closed pane is reported as closed. The next launch names them too when Ctrl+C interrupted the restart. A restart that Rex refuses no longer ends with the hint about `SUMMON_DEBUG`.
- `summon clean --orphans` prints the `rm` command for a restart whose pane files belong to another session. Before, it sent you to `summon status`, which sent you back.
- A running Rex workspace no longer shows as restored when one of its marker files is a named pipe or a directory.
- `summon title --set` on Rex refuses a title of more than 128 characters, the limit of Rex, and a title of spaces only, with a clear message. Ghostty still takes 256.
- The refusal for a project name that differs only in letter case names the project that owns the workspace.
- The trust database counts only SHA-256 values as trusted projects. Its warning escapes control characters and says what to do, and that trusting a project replaces a damaged database. A symbolic link that leads to no file gives a warning too and is never replaced.
- A file in the place of a lock is named by the command that needs the lock and by `summon doctor`, which reported no stale locks. The same holds for a symbolic link there and for a lock that holds a file Summon did not write (such as `.DS_Store`), which made a launch wait for five and a half minutes. `summon doctor` leaves lock names alone that Summon does not use. `set`, `add` and `trust` say what to do about a lock without permission. An expired lock that macOS refuses to rename fails at once with the real error instead of a wait of up to five and a half minutes. A symbolic link in the place of a lock's token is not followed.
- A directory in the place of a config, trust or status file, and a file in the place of the status directory, give a message that says what to move. `summon status` shows a workspace whose status file is a directory as unknown, not as stopped, and a launch refuses, before `on-start` and also in a dry run, when it could not save the status of the workspace. `summon session` skips such a project with a warning and launches the others, and does the same for a stale lock that cannot be removed. A workspace that runs is still shown, with a note about the problem. `summon doctor` names each of these problems, and a broken link of `config` or `projects` or an unusable layouts directory. One project with such a problem, or with launch files that cannot be reached, no longer ends `summon status` for the others. A record that is a named pipe or a link to itself reads as unknown.
- `config`, `projects`, `trust.json` and layouts can be symbolic links, for example into a dotfiles checkout: a write goes to the target, keeps the link and the permissions of the target (its owner can always read it afterwards), and refuses a link to a directory. A read of `config` or `projects` names a link that leads to no file. Before, `summon set`, `add`, `trust` and `layout save` replaced the link with a file.
- A write no longer empties a `config` or `projects` file of more than 1 MiB, and no longer deletes a line that Summon ignores because it has no `=`.
- Temporary files that a killed command left beside a config, trust or status file are removed by the next write of that file.
- `summon layout list` names a layout that it cannot read, a broken symbolic link included, and lists the others. `show`, `delete` and `summon set layout` give the real reason, a launch with a configured layout that is a broken symbolic link, or with a layouts directory that cannot be used, says so and uses the defaults, a layouts directory that cannot be written is named before the layout builder asks anything, shell completion offers only layouts that can be read, a warning about a malformed line names the layout, and the refusal of an unknown layout escapes control characters in names.
- `summon doctor` goes on with its other checks when the configuration cannot be read.
- `summon status --once` prints project names of more than 16 characters in full when the terminal is wide enough, and its rows fit a terminal of 40 columns.
- `summon doctor` no longer says that no workspace holds a claimed port when some live ports could not be read.

### Changed

- `summon ports` and `summon briefing` use the combined read of `summon status` for several Rex workspaces: 0.29 s instead of 0.45 s, and 0.12 s instead of 0.31 s, with 4 workspaces. When the Rex server does not answer, each takes about one second longer, as `summon status` does.

## [2.3.10] - 2026-12-21

This patch fixes the known issue that 2.3.9 listed.

### Fixed

- When the Rex server does not answer, or only the combined read is slow, `summon status` and the monitor's first frame no longer take up to about seven seconds longer than in 2.3.8 (the known issue of 2.3.9). The combined read waits one second again. When it runs past that second, Summon lists the server, as the separate calls that follow would do first anyway. Only when that listing also takes a second or more, so the server is slow for every call, is the combined read tried again with the longer wait of 2.3.9: one second for each two calls it replaces, up to eight seconds. After that retry, the server is listed again, so a workspace that ends during the retry shows as stopped and its launch ends in the same read, as in 2.3.9. When one listing already takes as long as that longer wait, a combined read is taken to run out of time as well, so Summon skips it and makes the separate calls, as in 2.3.8. The cost: when the read is tried again on a server that is slow for every call, a status read takes about 1.25 seconds plus one listing longer than in 2.3.9 (for 16 workspaces with every call 1.5 seconds slower, about 4.5 seconds against 1.7 seconds), and one more listing when some workspaces still need separate calls after the retry. 2.3.8 took over 45 seconds in the same case (18 seconds with 5 workspaces). A server that lists slowly only because it is busy can still get one retry in vain, at most about 8.25 seconds.

## [2.3.9] - 2026-12-21

This patch fixes the three known issues that 2.3.8 listed.

### Fixed

- When three or more `summon <project>` commands for one project start at the same moment and the launch lock has expired while its owner still runs, none of them fails any more with `EINVAL: invalid argument, rename`. macOS can give this error when two commands take over the same lock at once; Summon now waits and tries again, as it already did when the lock was gone. The status, config, projects and trust locks use the same takeover step.
- When the Rex server is slow for every call, `summon status` and the monitor no longer cut off the combined read of several workspaces after one second and then make one slow call for each workspace. The combined read now waits one second for each two calls that it replaces, up to eight seconds. With two workspaces it still waits one second.
- After the Mac sleeps several times during one Rex launch, with brief wakes between the sleeps, a `summon status` that runs before the launch continues now reads its launch lock as held. Before, it counted the earlier sleeps as awake time, because the kernel reports only the last sleep. It could then record that launch as an earlier launch or print the `rex kill` hint for its session. A launch now writes the Mac's total sleep since it started into its launch lock, and a status read subtracts the sleep since then. A launch lock of 2.3.8 or older, and a Mac that does not report its total sleep, keep the rule of 2.3.8.

### Known issues

- (S4) New in 2.3.9: when the Rex server does not answer, or only the combined read is slow, `summon status` and the monitor's first frame can take up to about seven seconds longer than in 2.3.8 before they show the same states, because the combined read now waits up to eight seconds. The states shown stay correct, and Ctrl-C ends the read at once. Planned for a later release.

## [2.3.8] - 2026-12-20

This patch fixes three of the five known issues that 2.3.7 listed, and four observations of its release charters. The status read after a sleep is narrower than before, and one limit of the combined status read remains. Both are listed under known issues.

### Fixed

- When the trust database cannot be read, Summon now prints the trust database warning once for each command. Before, `summon doctor --verbose` and a dry run printed it twice, and `summon ports` printed it once for each project. The monitor prints it once for each launch that asks you to trust a `.summon` file.
- A `summon status` or a launch that runs at the same moment as a command that removes an earlier launch (`summon clean --orphans`, another status read) no longer prints that this launch never confirmed its session. `summon clean --orphans` no longer prints it either when another command removes the launch during its review: it prints `another command removed it during the review; nothing left to do.`
- After one sleep of the Mac of more than five minutes during a Rex launch, a `summon status` that runs before the launch continues now reads the launch lock as held, as it does for any launch in progress. It no longer prints that the launch never confirmed its session, or the `rex kill` hint for the session that the launch is starting. To do this, Summon reads the last sleep and wake times from the macOS kernel, and only when a launch lock reads expired. A second `summon <project>` in that moment still takes over the launch lock, as before. The kernel reports only its last sleep: see the known issues.
- On a case-insensitive disk, a note that names the project of an earlier launch now names the project that owns the launch. Before, a read for `App` printed `extra Rex session [App]` and `earlier launch <id> of App` for a launch of `app`.
- `summon doctor --verbose` no longer counts an entry of the trust database whose value is an empty string as a trusted project.
- When `summon add` or `summon remove` cannot get the lock of the projects file, the message now says `projects lock`. Before, it said `config lock`.

### Changed

- When a record or a launch file holds a block ID in an unexpected form, only that project now uses separate Rex calls. The other workspaces on that Rex server stay in the combined read when two or more of them remain. Before, every workspace on that server used separate calls.

### Internal

- The tests that write to a named pipe now start a Node process for the writer. They no longer pass the pipe path to a shell (CodeQL alerts 4, 5 and 6).
- Development dependencies: vite 8.4.4, eslint 10.17.0, typescript-eslint 8.76.0 and @types/node 22.20.8.

### Known issues

All three were present in 2.3.7, the second in a wider form. The states shown stay correct. Each is planned for a later release.

- (S4) When the Rex server is slow to answer, the combined read can add about one second before Summon uses separate calls.
- (S4) Narrower than in 2.3.7: a Mac can sleep in several short sleeps with brief wakes between them, and the kernel reports only the last one. When a Rex launch did not continue during those brief wakes, a `summon status` that runs before the launch continues can still read its launch lock as expired. It can record that launch as an earlier launch, or print the `rex kill` hint for its session. The launch then continues and publishes its own record. Do not close that session; run `summon status` again after the launch ends.
- (S3) When a launch holds its launch lock for more than five minutes without progress, and three or more `summon <project>` commands for that project start at the same moment, one or more of them can fail with `EINVAL: invalid argument, rename`. The other commands create one workspace and switch to it, and no file is lost. Run the command again.

## [2.3.7] - 2026-12-20

This patch closes the known issues that 2.3.6 listed. Two limits of the combined status read and one of the launch lock remain and are listed under known issues.

### Fixed

- A second `summon <project>` for the same project no longer times out after 5 minutes 30 seconds while the first launch still makes progress. It now waits as long as the first launch keeps working. It still takes over a launch that makes no progress for five minutes.
- If the Mac sleeps for more than five minutes during a Rex call, the launch now continues after the Mac wakes, unless another Summon process took over its launch lock meanwhile. Before, the launch reported an expired launch lock although Rex had created the session.
- With `NO_COLOR=1` or `SUMMON_NO_SPINNER`, the launch progress line is now cut to the width of the terminal, on Ghostty and in `summon session`. A long label no longer wraps. A pipe or a file still gets the whole line.
- A status read no longer hangs when a file in `~/.config/summon/status` is replaced by a named pipe. Summon now refuses a state file that is not a regular file, without opening it. This applies to the workspace record, a launch manifest, the `.pid` and `.active` files and a pane file. The `config` and `projects` files, the trust database and a snapshot are read the same way: a named pipe at `config` or `projects` gives the error `<path> is not a regular file`, the trust database reads as empty with a warning, and a snapshot reads as absent.
- With several Rex apps connected, Ctrl+C while Summon asks one app to show the workspace now stops Summon there. It no longer asks the next app.
- When you run Summon inside Rex and the app attached to that session refuses, Summon now tries the other connected apps and names the one it used. Before, `summon open` and `summon focus` exited 2 although another app could show the workspace.
- On a case-insensitive disk, an unregistered directory `App` no longer takes over a launch of `app` that was never recorded. A launch stays with the project that owns its directory.
- `summon clean --orphans <project>` now records and reviews only the launches of that project when another name differs only in letter case. It prints a note that names the other project and the command that reviews its launches. When the workspace record belongs to the other project, the command no longer exits 2 if the name you type has earlier launches of its own: it reviews them and adopts none.
- The note `adopted earlier launch <id> of <project>` now names the project that owns the launch.

### Changed

- `summon status --once` and the monitor now use the combined read on a Rex server with more than 64 recorded workspaces, or more than 128 earlier launches with closed panes. Summon splits the read into several Rex calls of at most 64 workspaces each. A project that has more than 128 such earlier launches of its own still uses separate calls, and so does a project whose earlier launches fit in no call together with another project. The other projects keep the combined read. `summon clean --orphans <project>` lists the earlier launches of a project.
- When the Rex server does not answer the combined read, Summon now uses separate calls after about one second. Before, this took up to about three seconds.
- `summon doctor --verbose` now counts the trusted projects as the trust check reads them: an entry of the trust database that holds no hash is not counted, and a database that cannot be read prints the trust warning.

### Known issues

The first two were present in 2.3.6 in a wider form. The states shown stay correct. The last two are new in 2.3.7 and were found by the release charters on this candidate.

- (S4) When a record or a launch file holds a block ID in an unexpected form, Summon uses separate calls for every workspace on that Rex server, at the speed of 2.3.3. Summon never writes such an ID. Launch the project again to replace the record, or run `summon clean --orphans <project>` to review the earlier launch.
- (S4) When the Rex server is slow to answer, the combined read can add about one second before Summon uses separate calls.
- (S4) After the Mac sleeps for more than five minutes during a Rex launch, a `summon status` that runs before the launch continues reads its launch lock as expired. It can record that launch as an earlier launch, or print the `rex kill` hint for its session. The launch then continues and publishes its own record. Do not close that session; run `summon status` again after the launch ends.
- (S4) New in 2.3.7: `summon doctor --verbose` prints the trust database warning twice when the trust database cannot be read. The count of trusted projects and the exit status are correct.
- (S4) New in 2.3.7: when two project names differ only in letter case, a `summon status` or a launch that runs at the same moment as `summon clean --orphans <project>` can print a note that an earlier launch never confirmed its session, for the launch that the command is removing. The note is false and no file is lost. Run `summon status` again.

## [2.3.6] - 2026-12-20

This patch fixes the S3 known issues of 2.3.5, where Summon could act on the wrong Rex session, program or app. One limit of the app fix remains and is listed under known issues.

### Fixed

- `summon status` and its dashboard no longer suggest `rex kill` for the session of a `summon <project> --new-window` launch that is still starting. While another launch of the project holds its launch lock, Summon leaves out the note about an extra session, on a launch as well as in a status read. The first read after that launch names any session that is still extra. When the launch lock cannot be read, Summon names the unreadable lock instead of suggesting `rex kill`.
- `summon clean --orphans <project>` no longer says that there were no earlier launches right after it removed or adopted one. It now says that none is left to review.
- Restarting a restored Rex workspace no longer types the restart line into a program that you started in the root pane while Summon was checking the other panes. Summon reads the root pane again just before it types. If a program runs there, the restart stops, names the program and leaves the workspace as it was. A program that starts in the instant between that check and the line can still receive it.
- With several Rex apps connected, Summon now shows the workspace in the next app when the one that connected last refuses, for example because Remote Control is off there. The note names the app it used and the reason the first one refused. This applies to a launch, a switch, `summon open`, `summon focus` and the dashboard. When you run Summon inside Rex, it tries only the apps attached to that session.
- `summon focus`, `inspect`, `title` and `clean` no longer act on another project's workspace when two registered names differ only in letter case and point to different directories. On a case-insensitive disk such names share one workspace record. Summon now exits with code 2 and names both directories.

### Known issues

Unless marked as new, these were present in 2.3.5 and stay open. Each is planned for a later release.

- (S4) If a slow Rex launch is still making progress, a second `summon <project>` for the same project can time out after 5 minutes 30 seconds and exit 1. The first launch continues. Retry the command after it finishes.
- (S4) If the Mac sleeps for more than five minutes during a Rex call, Summon can report an expired launch lock even if Rex created the session. Run `summon status` after waking the Mac so Summon can recover the session before you retry.
- (S4) With `NO_COLOR=1`, Ghostty prints the full static progress label on stdout. A long label can wrap in a narrow terminal. The launch still succeeds.
- (S4) Summon uses separate calls for every workspace, at the speed of 2.3.3, when a Rex server has more than 64 recorded workspaces or more than 128 unconfirmed earlier launches with closed panes, or when a record holds a block ID in an unexpected form. `summon clean --orphans <project>` lists the earlier launches of a project.
- (S4) When the Rex server is slow to answer, the combined read can add up to about three seconds before Summon uses separate calls.
- (S4) A status read hangs if a launch's `.active` file in `~/.config/summon/status` is replaced by a named pipe. Summon never creates one. Remove the pipe to recover.
- (S4) New in 2.3.6: when several Rex apps are connected and you press Ctrl+C while Summon asks one of them to show the workspace, Summon can still ask the next app before it stops. The workspace is not affected.
- (S4) If a launch of `app` was never recorded and you run `summon` in an unregistered directory named `App` on a case-insensitive disk, the launch refuses but records that workspace as `App`. `summon status` can then show `app` as stopped. `summon open app` still works. Register the second directory under a name that differs by more than letter case.
- (S4) When two names that differ only in letter case both have unrecorded launches, `summon clean --orphans` for one name can also record or review the launches of the other. A recorded launch keeps its own project name.
- (S4) The note `adopted earlier launch <id> of <project>` can name the project you typed instead of the one that owns the launch, when the two names differ only in letter case. The record is correct.
- (S4) When you run Summon inside Rex and the only app attached to that session refuses, Summon does not try or name another connected app. `summon open` and `summon focus` then exit 2. The workspace still runs. Turn on Remote Control in the attached app's settings (under General), or run the command from a terminal outside Rex.

## [2.3.5] - 2026-12-19

This patch fixes two cases where Summon could remove the launch files of a Rex workspace that was still starting or restarting.

### Fixed

- `summon ports`, `summon briefing` and `SUMMON_DEBUG=1 summon status --once` no longer mark a Rex workspace as ended, or remove its launch files, when it starts while they run. Summon now lists the sessions again before it decides that a running workspace is gone. A workspace that an earlier version already marked stays affected: end its session with `rex kill` and launch it again.
- `summon clean --orphans <project>` no longer removes the files of a restart that is still in progress, or of one that finished but is not recorded yet. While a launch of the project is in progress, it no longer closes a session that the launch may own, or suggests `rex kill` for it.

### Known issues

All of these were present in 2.3.4 and stay open. Each is planned for a later release.

- (S3) During a slow restart of a restored Rex workspace, starting a program in the root pane while Summon checks the other panes can send the restart line to that program. Leave the root at its shell prompt until the restart finishes, or use `--new-window`.
- (S3) On a case-insensitive volume, two registered names that differ only in letter case can point to different directories but share a status record. Focusing one can select the other's running session. Give the projects names that differ by more than letter case.
- (S3) When two Rex apps are connected, Summon shows the workspace in the one that connected last. If Remote Control is off in that app, Summon does not try the other one. The workspace still runs, and Summon prints the reason. Turn on Remote Control in that app's settings (under General), or pick the session in Rex.
- (S3) While `summon <project> --new-window` is starting, `summon status` and the monitor can name the new session as an extra session from an earlier launch and suggest `rex kill` for it. Following that advice ends the workspace being started. Do not act on a `rex kill` note printed while a launch of that project runs; run `summon status` again after it finishes.
- (S4) If a slow Rex launch is still making progress, a second `summon <project>` for the same project can time out after 5 minutes 30 seconds and exit 1. The first launch continues. Retry the command after it finishes.
- (S4) If the Mac sleeps for more than five minutes during a Rex call, Summon can report an expired launch lock even if Rex created the session. Run `summon status` after waking the Mac so Summon can recover the session before you retry.
- (S4) With `NO_COLOR=1`, Ghostty prints the full static progress label on stdout. A long label can wrap in a narrow terminal. The launch still succeeds.
- (S4) Summon uses separate calls for every workspace, at the speed of 2.3.3, when a Rex server has more than 64 recorded workspaces or more than 128 unconfirmed earlier launches with closed panes, or when a record holds a block ID in an unexpected form. `summon clean --orphans <project>` lists the earlier launches of a project.
- (S4) When the Rex server is slow to answer, the combined read can add up to about three seconds before Summon uses separate calls.
- (S4) A status read hangs if a launch's `.active` file in `~/.config/summon/status` is replaced by a named pipe. Summon never creates one. Remove the pipe to recover.
- (S4) `summon clean --orphans <project>` can print "No earlier launches of [<project>] to review." after a note that it removed an earlier launch. The files are handled correctly; only the message is wrong.

## [2.3.4] - 2026-12-15

This patch makes status reads faster when you have several Rex workspaces.

### Changed

- `summon status --once` and the monitor now read the recorded workspaces on a local Rex server in one Rex call instead of several calls per workspace. The output is the same. When a reply is incomplete, a record changes during the read or the installed Rex does not support the combined read, Summon checks the workspace with separate calls as before. A single workspace, a remote Rex server and `SUMMON_DEBUG=1` also use separate calls.

### Known issues

All but two were present in 2.3.3 and stay open. The two about the combined read limit its speed, and the states shown stay correct. Each is planned for a later release.

- (S3) During a slow restart of a restored Rex workspace, starting a program in the root pane while Summon checks the other panes can send the restart line to that program. Leave the root at its shell prompt until the restart finishes, or use `--new-window`.
- (S3) On a case-insensitive volume, two registered names that differ only in letter case can point to different directories but share a status record. Focusing one can select the other's running session. Give the projects names that differ by more than letter case.
- (S3) When two Rex apps are connected, Summon shows the workspace in the one that connected last. If Remote Control is off in that app, Summon does not try the other one. The workspace still runs, and Summon prints the reason. Turn on Remote Control in that app's settings (under General), or pick the session in Rex.
- (S3) `summon ports`, `summon briefing` and `SUMMON_DEBUG=1 summon status --once` can mark a Rex workspace as ended if it starts while they run and the project has an earlier ended launch. The session keeps running, but Summon removes its launch files, so it cannot restart the workspace's commands after a Rex server restart. Do not run these commands while a workspace starts. To repair an affected workspace, end its session with `rex kill` and launch it again. In 2.3.3 this also affected `summon status --once` and the monitor.
- (S4) If a slow Rex launch is still making progress, a second `summon <project>` for the same project can time out after 5 minutes 30 seconds and exit 1. The first launch continues. Retry the command after it finishes.
- (S4) If the Mac sleeps for more than five minutes during a Rex call, Summon can report an expired launch lock even if Rex created the session. Run `summon status` after waking the Mac so Summon can recover the session before you retry.
- (S4) With `NO_COLOR=1`, Ghostty prints the full static progress label on stdout. A long label can wrap in a narrow terminal. The launch still succeeds.
- (S4) Summon uses separate calls for every workspace, at the speed of 2.3.3, when a Rex server has more than 64 recorded workspaces or more than 128 unconfirmed earlier launches with closed panes, or when a record holds a block ID in an unexpected form. `summon clean --orphans <project>` lists the earlier launches of a project.
- (S4) When the Rex server is slow to answer, the combined read can add up to about three seconds before Summon uses separate calls.
- (S4) A status read hangs if a launch's `.active` file in `~/.config/summon/status` is replaced by a named pipe. Summon never creates one. Remove the pipe to recover.

## [2.3.3] - 2026-12-11

This patch fixes the 12 known issues recorded for 2.3.2.

### Fixed

- A restored Rex workspace and its dry run now name the same panes for restart. They explain which panes the current layout omits and which panes lack a recorded block.
- Summon checks the foreground process ancestry before typing into a restored pane. If its root shell does not run the restart line within eight seconds, Summon stops before typing into another pane and explains how to retry.
- A launch switches to a running Rex restart that is waiting for adoption. A retry reports the unused restart files it removed. When status adopts an interrupted restart, it removes the previous launch's files and unused pane setup files in the same read.
- `summon session` reports a workspace restarted in place as `Restarted` and counts it separately in the session total.
- On case-insensitive volumes, `summon focus`, `summon inspect` and `summon title` accept another spelling of the same name, such as `ARCHY` for `archy`.
- After a project trust prompt, Summon checks the launch lock again and prints backend detection notices and project-name warnings only once.
- A long Rex restart renews its launch lock as it makes progress. A launcher that loses the lock checks ownership before it can replace or discard a newer status record.
- An unreadable Rex launch lock now stops the launch before the project trust question, other launch prompts and `on-start`.
- `summon config` shows how to remove an `env.*` entry with an invalid variable name.
- On a narrow terminal, Ghostty's progress label fits the available width and its ready message starts on a cleared line.
- `summon status --once` prints each project notice once when several launches lack a record.

### Known issues

- (S4) If a slow Rex launch is still making progress, a second `summon <project>` for the same project can time out after 5 minutes 30 seconds and exit 1. The first launch continues. Retry the command after it finishes.
- (S4) If the Mac sleeps for more than five minutes during a Rex call, Summon can report an expired launch lock even if Rex created the session. Run `summon status` after waking the Mac so Summon can recover the session before you retry.

## [2.3.2] - 2026-12-10

This release restarts a workspace that Rex restored after a server restart, and fixes the six known issues listed for 2.3.1.

### Changed

- After a Rex server restart brings a workspace session back with fresh shells, `summon status`, the monitor, the `summon open` picker, the briefing and `summon inspect` now show it as `restored`, with the hint `run summon <project> to restart its commands`, instead of `active`, and no longer count it as active. `summon ports` reads no live ports for it and says why, and `summon clean` refuses it as a live session.
- `summon <project>` on a `restored` Rex workspace now restarts its pane commands in the restored session's panes instead of switching to the idle shells, so no second session is made. Panes that run a program are left as they are and named; when the root pane runs a program the launch refuses with exit 2 and says how to retry. It also refuses with exit 2 when Summon runs in one of the restored panes, and with exit 1, before any prompt, when the layout's first pane is no longer the restored root pane. A restart whose root line did not run reads `restored` again after 10 seconds, so the next run retries. `summon open`, the Rex picker, the monitor's Enter key and `--dry-run` follow the same decision; `summon focus` shows the workspace and prints the hint.

### Fixed

- With an unreadable Rex launch lock, a real launch now refuses before the `on-start` hook runs and before any Rex call, and before the layout and editor prompts. The `.summon` trust question and the first-run setup can still come first. `summon doctor` shows the same fix as the launch, and for a config or status directory it cannot list it asks only for a permissions fix.
- A dry run made while another launch holds the project's launch lock says that a real run waits for that launch, then switches to it or launches.
- `summon ports` and `summon doctor` name a project once in the "live ports incomplete" note, with a count when the same note applies to several of its launches.
- The launch spinner and progress lines fit the terminal width, so a narrow terminal keeps no wrapped lines. The warning about commands with shell metacharacters no longer joins a spinner frame.
- The control-character refusal states the rule that refused the value: env values must be printable text on one line (a tab is allowed), and commands must be printable text (a tab or a line break is allowed).
- `summon doctor --fix=1` and similar flags given a value say `Flag '--fix' takes no value.`, and an empty `--layout=` says `Flag '--layout' needs a layout name.`. Usage errors point to the subcommand's help also after a leading flag such as `--dry-run`.
- `summon open`, `summon switch`, `summon focus` and the Rex picker check for a connected Rex app before they focus a pane, so a refusal changes nothing in Rex.
- A launch that recovers an unreadable status record no longer creates a second Rex session when the record is removed during the launch.
- `summon config` shows how to remove a stored key whose name has a control character.
- The user manual says that Ctrl+D cancels a yes/no prompt, like Escape and Ctrl+C.
- The dry-run line for a workspace no app can show ends with `, or run summon open <project>`, after the reason no app can show it.
- `summon set layout ""` says `layout needs a layout name.` and points to `summon set --help`.

### Known issues

Found by the release charters and validation on this candidate. None loses data, breaks a security boundary or blocks normal use. Each is planned for a later release.

- (S3) The `--dry-run` restart line for a restored Rex workspace also names restored panes that the current layout does not have. The real run leaves those panes at their shell, prints no note and drops them from the record. Use the same layout as the original launch to restart every pane.
- (S3) When the root pane of a restored workspace sits at a shell continuation prompt (for example after an unclosed quote), the restart line is absorbed. Each run reports success, and after 10 seconds the workspace reads `restored` again. Press Ctrl+C in the root pane, then run `summon <project>` again.
- (S3) A pane running a shell script (`bash` or `sh` by process name) counts as a shell prompt, so a restart can type its line into that script. Panes of a freshly restored session hold only shells, so this needs a script started by hand after the restore.
- (S4) A restart whose root line ran but whose adoption was never settled can be restarted again only when its root pane is back at a shell prompt.
- (S4) A retry after an undelivered restart says the earlier launch never confirmed its session and that `summon clean --orphans` names it, then removes that launch's files in the same run, so `clean --orphans` finds nothing.
- (S4) After an interrupted restart, the first status read adopts the new launch and only the second read removes the earlier launch's files. `docs/rex.md` says the next read does both.
- (S4) When a pane is dropped from the record, later restarts call it "not in the restored session" while `rex block ls` still lists it, and the dry run omits that note.
- (S4) `summon session` prints `Launched` for a workspace that it restarted in place.
- (S4) The `.summon` trust question and the first-run setup still come before the unreadable-lock refusal. The `on-start` hook does not run and Rex gets no call. The 2.3.2 changelog line says "before any prompt".
- (S4) `summon config` shows no removal hint for an `env.*` key whose name has a control character. Every launch warns about the key. Same in 2.3.1.
- (S4) On the Ghostty path in a narrow terminal, the ready line follows the last spinner frame on the same line and wraps. Same in 2.3.1.
- (S4) `summon status --once` repeats a project's launch notes under each of its rows. Same in 2.3.1.

## [2.3.1] - 2026-12-10

This release fixes the 13 known issues listed for 2.3.0.

### Fixed

- `summon export` skips settings that would write unsafe control characters to the terminal or the exported file, including bidirectional overrides and isolates. It warns for each skipped key and keeps tabs in values.
- A launch that refuses a control character in a command or environment value now prints the reason and exits 1 without suggesting `SUMMON_DEBUG=1`.
- The manual explains when setup opens after you skip the first-run wizard with Ctrl+C. An interactive launch that needs an editor still offers setup until you configure one.
- An empty `NO_COLOR` now allows `FORCE_COLOR` and the output stream to determine color. A non-empty `NO_COLOR` still disables color.
- An unsupported shell for `summon completions` points to that command’s help. A missing flag value names the flag, and missing values and unknown flags point to the subcommand’s help when one was given first.
- `summon config` marks stored denylisted environment keys, explains that every launch ignores them, and shows how to remove them.
- Under Rex, dry runs of `summon open`, `summon switch` and the picker check whether an app can show the selected workspace. They print the same refusal and exit 2 when it cannot.
- When a launch record is unreadable, launching the same checkout recovers its verified running Rex session. The dry run previews that recovery.
- When Rex cannot list its app clients, Summon shows the reason and points to `summon doctor`. An empty list still prompts you to open Rex.
- `summon ports` and `summon inspect` name recorded panes in layout order when reporting incomplete live ports. `summon ports` lists manually added panes afterward in Rex’s block order.
- During `summon session`, the progress spinner pauses while a question is waiting for input.
- When permissions prevent Summon from reading the Rex launch lock, the launch and its dry run both exit 2 and show how to fix it.
- An interrupted Rex launch releases its lock on Ctrl+C, SIGTERM or SIGHUP, so `summon doctor` no longer reports a stale lock after a normal interrupt.

### Known issues

Found by the release charters and validation on this candidate. Each is minor (S4), none loses data or blocks normal use, and each is planned for a later release.

- (S4) With an unreadable Rex launch lock, a real launch runs its prompts and the `on-start` hook before it refuses with exit 2. The dry run refuses at once. Fix the lock permissions as the message says.
- (S4) A dry run made while another launch holds the project's launch lock previews a new launch; the real run waits for the lock and then switches. The dry run's notes say that a launch is in progress.
- (S4) `summon ports` repeats the project name once for each unverified launch in its "incomplete" note. Same in 2.3.0.
- (S4) In a terminal narrower than the spinner label, each spinner frame wraps and leaves extra lines. The prompts stay readable. Use a wider terminal or `SUMMON_NO_SPINNER=1`. Same in 2.3.0.
- (S4) The control-character refusal says "(a tab is allowed)", which is not exact for every case: a command given as a flag accepts a newline, and Rex refuses a tab in a pane command by a separate rule.
- (S4) `summon doctor --fix=1` prints Node's wording (`Option '--fix' does not take an argument`), and `summon open --layout=` points to the root help instead of the subcommand's help. Same in 2.3.0.

## [2.3.0] - 2026-12-09

### Changed

- The README is now a short overview: install, first run and links. The commands, flags, config keys, environment variables and trust model it listed are in the user manual and the Rex and Ghostty guides, and `SECURITY.md` links the manual's trust section. The Ghostty guide now explains `--clean`, which the README described as on by default; it has been off by default since #362.
- `CONTRIBUTING.md` names Node 24 (`.nvmrc`) as the development line, because tsup 9 and ESLint 10 declare newer Node ranges than the published `>=22.12` floor, and shows how to check the floor with the built CLI.
- Development tooling moved to Vitest 5 and `@vitest/coverage-v8` 5, ESLint 10.16, typescript-eslint 8.74 and Vite 8.4.1. Summon still has no runtime dependencies.
- `--dry-run` previews launches only: a launch target, `open`, `switch` and a session launch. Every other command refuses it with exit 1 and changes nothing. `--json` and `--names` on a command that ignores them print a "has no effect" warning.
- Commands that only read no longer create `~/.config/summon/config` and `projects`, and a write creates only the file it changes. The welcome wizard now shows on the first interactive launch even after `summon list` or `summon status`, and skipping it with Ctrl+C or EOF at a prompt counts as setup. A run whose stdin or stdout is not a terminal never starts the wizard: `summon . > log` with no editor configured reports "No editor configured" instead of waiting for hidden input. A dry run never starts the wizard and saves nothing: with no editor from any source, `--dry-run` exits 1 with the same "No editor configured" error as a scripted run. A Rex workspace that a real run switches to or refuses is the exception, as in a real run: the dry run previews that switch (exit 0) or refusal (exit 2) before the editor check (see Fixed). Before, it previewed a launch that the real run refused, and a first interactive `summon . --dry-run` ran the full wizard and saved the config.
- `summon doctor` writes its report to stdout, so `summon doctor > report.txt` and `summon doctor | pbcopy` capture it. The exit code is unchanged (2 when issues are found), and warnings stay on stderr.
- Color is decided for each output stream: an error redirected to a file has no escape codes, and an error keeps its color when only stdout is piped. `FORCE_COLOR` turns color on for any value except `0` and `false`. `NO_COLOR` still wins.
- Workspace env keys that start with `REX_` or `SUMMON_` are ignored with a warning, from machine config, `.summon` or `--env`. They replaced the values Rex and Summon give each pane, so status and adoption could read the wrong session.
- `summon set env.<KEY>` stored a denylisted key, such as `REX_SERVER` or `NODE_OPTIONS`, that every launch then ignored with a warning, and `summon export` copied it into the `.summon` it wrote. `summon set` now refuses such a key with exit 1 and says that every launch ignores it; `summon set env.<KEY>` without a value still removes it. `summon export` skips it with a warning.
- A command or env value that holds a control character is refused, with an error that names the key and where it came from. A tab stays allowed, and a command can still hold the newline that the metacharacter prompt asks about. Under Rex, a pane command with a tab is refused before the launch (v2.2.2 known issue 4); Ghostty still accepts it.
- A `.summon` file that is not a regular file (a FIFO or a device) or is larger than 1 MiB is refused instead of hanging a launch, `summon trust`, `summon ports` or `summon doctor`. `summon session --all` skips such a project and continues. A symlink to a regular file still works. `summon ports` and `summon doctor` name such a project in one note on stderr, `summon: note: <project>: .summon not read (<reason>); its port claims are skipped`, and still report the other projects.
- A session file can still be a symlink, but its target must be a regular file of at most 1 MiB, and each line that is not a comment must be a valid project name. Other files are refused.
- `summon add` warns when a project name is also a subcommand, such as `status`, and says to launch it with `summon open <name>`.
- Usage errors point to the command's own help (`Run 'summon set --help'`). An unknown flag gets one help hint and Summon's wording instead of Node's. Config and session warnings use the `summon: warning:` prefix.
- The status dashboard footer is the same in every mode and always shows `r refresh`. When the terminal does not report whether the dashboard is visible, the `?` help says that it refreshes every 3 s, also while it is hidden.
- Help aligns the command descriptions in one column, lists `new-tab` among the config keys, shows `env.<KEY>` in `summon set --help` and `--detach-tab` under the `keybindings` options.
- A lock timeout names the lock it waited for (status record, launch, trust or config), and a status record warning names the record file.

### Fixed

- `summon clean -n`, `remove -n`, `layout delete -n`, `session remove -n` and `doctor --fix -n` did the real, unrecoverable work. They now refuse `--dry-run`.
- Layout completion in zsh and bash lists custom layouts again: `summon layout list --names` was rejected by the argument parser.
- Fish completes project names and directories as the first word, projects after `remove`, and the sub-actions zsh and bash already had. Bash offers a command's own flags (`doctor --fix`, `keybindings --vim`, `session --all`).
- The selected row of the status dashboard stays highlighted across colored text. The arrow keys work when the terminal is in application cursor mode, and a terminal under 5 rows shows "Terminal too short" instead of a frame that scrolls.
- `B` and `BACK` go back on every setup wizard step, as `b` and `back` did.
- `summon inspect` reads live ports by the same rule as `summon ports` (v2.2.2 known issue 8): a pane without live ports is a note for that pane and no longer hides the other panes. After a read times out, inspect does not ask the later panes for it and says how many it skipped, so a stuck server no longer holds the command for minutes. `inspect` and `ports` use the same words and name the panes: `pane <name> did not answer in time` and `pane <name> does not support live ports` (`2 panes do not support live ports (<a>, <b>)` for more than one). Panes that share a name are counted once: `2 panes named <name> do not support live ports`, `3 panes do not support live ports (<a>, 2 panes named <b>)`, and the failed calls of panes with one name are one note, `2 panes named <name> did not answer (<reason>; <reason>)`, each reason once. Before, the name was listed once for each pane. When no pane answered at all, the reason is `timed out`.
- `summon focus`, `inspect` and `title` for a project that was never launched print one message for both backends; Rex users no longer get Ghostty advice. A launch whose answer was lost is named as unverified, with a pointer to `summon status` and `summon clean <project> --orphans`.
- `summon clean --orphans` and late adoption no longer remove a Rex launch that another process is still starting. While a live process holds the project's launch lock, `clean --orphans` and `summon status --once` show every launch that has not confirmed its session yet as in progress and left in place, with no `rm` command. Before, both called such a launch one that "never confirmed its session", and `clean --orphans` printed an `rm -f` of its files. A launch lock that cannot be read also keeps every such launch in place, and the message names it: `launch lock unreadable: <path>; left in place` instead of in progress. Late adoption (a status read or a launch) also names an unreadable lock for an earlier launch whose session is gone, which it keeps.
- An `on-stop` hook runs once when a workspace ends (v2.2.2 known issue 1). It ran twice in bash and zsh after a hangup. A `!` in the hook is no longer subject to history expansion.
- A path to a registered project typed in another letter case or through a symlink launches under the registered name (v2.2.2 known issue 3). Directories that differ only in case on a case-sensitive volume stay separate.
- An unregistered recorded workspace opened from the `summon open` picker or the dashboard keeps its recorded name (v2.2.2 known issue 2).
- `summon open --dry-run` shows the rows of the real picker in the same order and takes the same decision (v2.2.2 known issues 5 and 7): a running workspace previews a switch, also with `--new-window`, a workspace in another checkout previews the refusal with exit 2, and every unverified launch has its own row. The dry run reads liveness as the real picker does: it asks Rex with read-only calls and writes nothing, so a Rex session that ended outside Summon previews a launch, and its row shows `Rex session no longer exists` as in the real picker. When the real picker would first adopt a launch whose answer was lost (a launch with no record, or a newer lost-answer launch over an older stopped record), the dry run applies that adoption in memory only, so its rows, states, numbering and decision match the real picker's, and its check for another checkout uses the record a real run would adopt. It still writes nothing and sends Rex no change.
- Under Rex, `summon <project> --dry-run` (and `summon . --dry-run`) for a running workspace previews what a real run does instead of printing a launch request: the switch (`-- summon dry-run: a real run switches to [<project>] and launches nothing`, then the target, the backend, `-- Server:` and `-- Session: <id> (use --new-window for a fresh one)`), a running workspace that no Rex app can show, because none is connected or the app clients cannot be listed (`-- summon dry-run: a real run finds [<project>] running but cannot show it, and launches nothing`, with a `-- Not shown:` line), both with exit 0, or the refusal (`-- summon dry-run: a real run refuses: <reason>` on stdout, exit 2). The decision comes before the editor check, as in a real run, so the preview needs no editor; before, with no editor, such a dry run exited 1 with "No editor configured". The dry run forecasts late adoption in memory and decides on the record a real run would publish, and prints the notices of that decision as `summon: note: a real run reports: <text>`. A removal whose files cannot be removed, the notices of the background-pane pass and a pane focus or app selection that fails are not forecast, because they need the real calls. It uses read-only Rex calls only (`rex ls`, `session.view`, `block inspect`, `whoami`, `client.list`), never shows, focuses or selects anything and writes nothing. With `--new-window` for the same checkout, or when the real run would launch, it prints the `session.create` request as before. The `-- Note: <project> is recorded as a Rex workspace` header line, which guessed from the record alone, is gone.
- A late adoption pass that adopted an earlier launch and then found a later launch whose Rex session is gone stopped at its own write, printed `another launch of <project> published meanwhile; nothing adopted or removed` and left the later launch's files. It now removes those files in the same pass. When another launch publishes during a pass that already adopted or removed something, the line says `nothing more adopted or removed`.
- A status record that exists but cannot be read no longer hides the project. `summon status`, the dashboard, `focus`, `inspect`, `title`, `open` and `clean` show it as `unknown` with the fix: `run summon '<directory>' to replace it`. When the recorded directory is not an absolute path that can be shown safely, the fix names the project's registered directory; only when neither can be used does it say `launch <project> again to replace it`.
- The Starship preset calls stop after 5 s, and a launch then continues without the preset.
- Ctrl+C while Starship wrote a preset left a half-written preset file that every later launch used. Summon now takes the preset from Starship's output and writes it into place in one step (a temporary file renamed over the target), only when Starship exited 0 and printed something. A cached preset that is empty or cut short, as an older Summon could leave it, is generated again.
- `summon clean` and `summon clean --orphans` remove a Ghostty root-pane setup file that the pane never read once it is older than ten minutes, also when it belongs to the current launch, and `--orphans` says how many it removed. Nothing else removes such a file later; an interrupted launch removes its own file at once (see Security).
- `summon --names` (and `--json`, `--orphans`) without a command says "has no effect without a command" instead of naming an empty command.
- The Ghostty dry run showed only the line that loads the root pane's setup file, so the workspace variables, the cleanup trap and the `on-stop` hook were no longer visible. It now prints the content of that file after the script as comment lines, under `-- Root pane setup file: a real launch writes these lines to <path> (mode 600), ...`, and still writes nothing.
- The snapshot that the Ghostty cleanup trap saves when a workspace ends recorded the layout as `unknown`. It now records the layout of the launch.
- A newline in a pane command ended the dry-run header comment early, so the rest of the header line printed as a bare line. Every dry-run header line is now printed with control characters escaped.
- The shell metacharacter prompt printed each flagged command twice: in the warning list and again in the question. The warning lists each command once, and each question names its key: `Continue with <key>? [y/N/s(kip pane)]`.
- Under Rex, the refusal of a tab in a pane command ended with a hint to re-run with `SUMMON_DEBUG=1`. It now prints only the refusal, with exit 1.
- `summon set` stored a value that held a control character, such as an escape sequence, and echoed it raw; every launch then refused the config. It now refuses such a value with exit 1, shows it escaped, stores nothing and says `Config values must be printable text on one line (a tab is allowed).` A newline is refused in a command too, because the config file keeps one value per line.
- `summon config` suggested `summon set <key>` to remove an unknown key, which failed, and `summon config set <key> <value>` printed the config and changed nothing. `summon set <key>` without a value now removes an unknown key that the config file holds, and `summon config` with arguments is a usage error that points to `summon set <key> <value>`.
- `summon layout list --names` printed hand-made layout file names that every command rejects, and zsh completion offered them. It now prints only valid layout names.
- The single-key confirm prompt, such as the trust prompt, ignored a `y` and Enter that arrived in one read (a paste, or automation that sends both) and kept waiting. A `y` or `n` followed only by Enter now counts as that key, and Enter alone still means no.
- A hangup (SIGHUP) of the status dashboard, for example when its terminal window closed, left the terminal in raw mode on the alternate screen. The dashboard now restores the terminal and exits 129.

### Security

- Updated `minimatch` and `cross-spawn`, reached only through ESLint, to patched releases for GHSA-3924-r96c-gp9w, GHSA-ghv9-86vm-4v8m and GHSA-m6qr-m48x-3xhh.
- The Ghostty root pane no longer types one `export` line per workspace variable, which the shell saved in its history. The variables, the bootstrap and the cleanup trap are in a per-launch setup file (mode 600, in a 700 directory) that the pane sources with one fixed line and then removes. Under fish, the typed line and the file use fish syntax.
- The completion scripts keep only valid project and session names, and bash and fish also keep only valid layout names. A name with shell syntax, such as a hand-made layout file with a quote or `$(...)`, could run code when bash or fish completed it. zsh never evaluates the names it offers.
- Commit subjects, branch names and file names in `summon briefing`, `summon snapshot show` and the dry-run header are shown with control and bidi characters escaped, so a repository cannot retitle the terminal or rewrite lines. Config warnings escape the config text the same way. A `|` in a commit subject no longer shifts text into the author in the briefing.
- Ctrl+C, SIGTERM or SIGHUP (a closed terminal) during the Ghostty script run ended Summon at once and left the root pane's setup file, which holds the workspace variables, until a later `summon clean`. The launch now removes the file and then ends by that signal. The script runs without blocking Summon, so this also holds for a signal sent only to the Summon process, not to its process group: Summon stops osascript at once (SIGTERM, then SIGKILL after 0.5 s), removes the file and ends by that signal. Success is decided by osascript's exit: a signal that arrives after osascript exited 0 lets the launch finish (the workspace is recorded, the file stays for the root shell), and then Summon ends by that signal. The line that the root pane types loads the file only when it can be read, so when the interrupt comes after the script typed it into a root pane in another window or tab (for example one that `--new-window` opened), that abandoned pane prints no error; it runs without the workspace variables and the cleanup trap.
- The warning for a directory name with unsupported characters, the launch error for a path that holds a control character, `summon add` and `summon list` printed the directory as given, so a control or bidi character in it could retitle the terminal or rewrite lines. They now print it escaped; the project registry keeps the path as given.
- `summon config`, `summon layout list` and `summon layout show` printed stored keys, values and layout names raw, so a control character in a hand-edited file, or in a value that an older Summon stored, reached the terminal. They now show such characters escaped.

### Known issues

Found by the release charters on this candidate. None loses data or blocks normal use; each is planned for a later release.

- (S3) `summon open <project> --dry-run`, `summon switch <project> --dry-run` and the picker preview a switch when no Rex app is connected, while the real run exits 2 with "no Rex app is connected". 2.2.2 previewed a launch here, also wrong.
- (S3) For an unreadable status record of a running Rex workspace, the printed fix (`run summon '<directory>' to replace it`) starts a second Rex session; Summon then reports the extra session with a `rex kill` hint. Close the extra session, or remove the unreadable record and run `summon status`.
- (S3) During `summon session <name>` and `session --all`, the spinner draws over the `Continue with <key>? [y/N/s(kip pane)]` question. The warning list above it still names each command; type y, n or s. Same in 2.2.2.
- (S3) `summon export` prints stored control and bidi characters raw and copies values that every launch refuses into the `.summon` it writes. Only a hand-edited config or a value stored by an older Summon can hold them; remove them with `summon set <key>`.
- (S4) The control-character refusal for `--env` and `.summon` values ends with a `SUMMON_DEBUG=1` hint that only adds a stack trace.
- (S4) With an unreadable launch lock, the dry run previews a launch while the real launch fails with a raw `EACCES` error. Same in 2.2.2.
- (S4) A failed `client.list` is reported as "no Rex app is connected". Same in 2.2.2.
- (S4) `summon inspect` and `summon ports` can list the same unsupported panes in a different order.
- (S4) Ctrl+C during a Rex launch leaves the project's launch lock with a dead owner; `summon doctor` reports it until the next launch recovers the lock. Same in 2.2.2.
- (S4) The user manual says a welcome wizard skipped with Ctrl+C does not come back; it comes back on the next interactive launch while no editor is configured. Set one with `summon set editor <command>`.
- (S4) An empty `NO_COLOR` turns color off, unlike the no-color.org rule the manual cites.
- (S4) `summon completions tcsh` points to `summon --help` instead of `summon completions --help`, and `summon open --layout` without a value prints Node's wording.
- (S4) `summon config` lists a denylisted env key stored by an older Summon (such as `env.REX_SERVER`) without saying that launches ignore it.

## [2.2.2] - 2026-11-25

### Changed

- `summon open --dry-run` says that its list is in registration order, so its numbers can differ from `summon open`, which lists running workspaces first. Choosing a recorded workspace that is not registered prints what a real run does with it.
- `docs/rex.md` says that `summon ports` and `summon doctor` reconcile a workspace that ended outside Summon, and the user manual says that a session file can be a symlink, which `summon session add` refuses to replace.
- `docs/rex.md` says that in Bash and zsh the cleanup trap can run twice, so an `on-stop` hook should be safe to repeat.

### Fixed

- Under Rex, a pane whose role and command are longer than 128 characters no longer prevents the workspace from opening: its label is cut with `…`, and the pane runs the whole command.
- A path to the same checkout typed in another letter case on a case-insensitive disk is no longer refused as a different checkout.
- The dry-run note about a recorded Rex workspace says when a real run refuses (another checkout, no session id, or a record that cannot be verified) instead of always promising a switch, and is not printed with `--new-window` for the same checkout.
- `summon inspect` names a pane that does not support live ports and still reads the others; it blamed the Rex server version. When the server has live ports but no pane of a workspace supports them, `summon ports` and `summon doctor` say so too, and the note status in `summon ports --json` is `unavailable` instead of `unsupported`.
- `summon ports` no longer prints the `No port conflicts` check mark when the live read is incomplete. A Rex workspace that could not be verified is now named in a note there, and as `INFO` in `summon doctor`.

## [2.2.1] - 2026-11-24

### Fixed

- On Rex server/CLI preview.23, Summon uses the pane’s block ID to find its session. If Rex creates a workspace but the reply is lost, Summon can recover that workspace. Launcher tab cleanup and app selection also use the caller’s session. Older Rex terminals can still supply the session ID directly.
- If a Rex pane cannot enter its configured directory, it shows the error and skips its command. This prevents a command from running in the user’s home directory by mistake.
- Rex now passes pane startup instructions to the login shell without typing the full script into the terminal. This fixes launches where a longer project name cut off the root pane’s setup and prevented its command from running.
- A Rex root pane using Fish now starts its command and runs its cleanup hook once on exit or hangup.

### Changed

- The installation guide now includes Homebrew installation and upgrades through `juan294/tap/summon`.

## [2.2.0] - 2026-11-19

### Added

- A Rex palette action, "Summon: Open workspace…", lists the projects you registered with `summon add`, lets you filter them, and opens the chosen one in a new tab that runs `summon open <name>` and that the app brings forward. `summon keybindings rex` prints the action (one Lua file, also at `integrations/rex/summon-workspace.lua`); `docs/rex.md` has the install steps and settings. It needs a Rex server with API revision 17 or later and a Rex app that can show pickers. When it fails, it shows the problem and its fix in a `Summon · error` tab, or raises it as an app notice when no tab can be opened or the new tab was not confirmed. `summon keybindings rex` rejects `--vim`, `--detach-tab` and extra arguments with a usage error, and shell completions offer `rex`.
- `summon list --json` prints the registered projects as one JSON array of `{name, directory}` objects, in registry order. The human list does not change.
- Under Rex, `summon ports`, `summon ports --json`, `summon doctor` and `summon inspect` read the TCP ports that a running workspace's panes listen on (Rex API revision 16 or later). `summon ports` gets a `DETAIL` column that shows what holds each claimed port now (`listening: <pane> (<process>)`), shows a port that another workspace holds as a conflict (`held by <project>/<pane> (<process>)`), and adds a `live` row for a port that no claim of its own project covers. Unclaimed ports from 49152 up (agents and helpers) are hidden from the table, with one line that counts them. `summon ports --json` prints every claim, live port, conflict and note. `summon doctor` has a new `Checking live ports...` section: a failure for each held conflict, and `INFO` for a live read that could not complete or when no Rex workspace runs. `summon inspect` lists each recorded pane's ports (`ports:` lines, and `live ports: <reason>` when the read failed); `inspect --json` adds per-pane `ports` and top-level `portsStatus` and `portsReason`. The live read stops after 4 seconds (2 seconds per pane in `inspect`); an incomplete or timed-out read never changes an exit code. An older Rex server, or a Ghostty workspace, shows only the claims; under Rex a note says why the live part is missing. Help and completions describe `--json` for `list` and `ports`.

### Changed

- When a live or unverified workspace with the same project name belongs to a different checkout, a launch (also with `--new-window`, under Rex), `summon open`, `summon switch`, the picker and Enter in `summon status` refuse to switch to it or replace it, and say so. Register the second checkout under a distinct name with `summon add <name> <path>`. Under Rex, recovery of a lost launch picks the manifest of the requested checkout when two checkouts share a name. `summon focus <project>` does not check the directory.
- The `on-start` documentation now says that under Rex two concurrent launches of one new workspace can both run the hook, so a hook should be safe to repeat. One workspace is still created.
- The `summon open --dry-run` picker without a project also lists recorded workspaces that are not registered, and a dry run of an `unknown` workspace prints the preview instead of exiting 2.
- Development dependencies: tsup 9.0.0 (builds the published bundle), eslint 10.15.0, typescript-eslint 8.73.0 (moves minimatch to 11.0.9, which clears its advisory in the development tree) and vite 8.3.8. The published package still has no runtime dependencies.

### Fixed

- `summon open <project> --dry-run`, `summon switch <project> --dry-run` and the picker with `--dry-run` now print the preview without focusing a live workspace, touching the calling Rex tab or changing the saved status.
- Interactive `summon status` no longer exits silently when its first read goes through Rex.
- `summon session` reports a workspace that is already running but that Rex could not show as `Already running, could not show`, instead of counting it as a switch.
- `summon session add` writes the session file through a temporary file in the same directory and renames it into place, so a failed save keeps the earlier one. A save refuses to replace a session file that is a symlink (`Refusing to replace a session symlink: <name>`).
- Static port discovery accepts only whole port numbers from 1 to 65535 and ignores impossible claims.
- A port scan where some panes answered and others did not keeps the ports that were read and reports the inventory as partial. All live port reads in one scan share a limit of at most eight concurrent Rex calls.
- `summon doctor` names a lock directory it could not inspect, still checks the other one, and exits 2 for the incomplete diagnosis. A failed static port scan is a failure line instead of a crash.
- `summon briefing` says `Commit history unavailable` or `Working tree status unavailable` when Git cannot read a project, instead of reporting it as clean, and keeps what it could read from the other projects. The summary then counts `known overnight commits`.
- A project registered under a name such as `constructor` is dispatched and gets help like any other name.
- The selected row of the status dashboard is now marked with `>`, so it stays visible with color disabled.
- Numbered menus in `summon open` and the setup wizard accept only a whole decimal number; input such as `1.5` or `2x` asks again.

## [2.1.1] - 2026-11-07

### Added

- Under Rex, a pane that only runs a background program (`npm run dev`, `pnpm dev`, `tail -f`, `docker compose up`, `vite`, `nodemon` and similar) opens minimized: it is floated and minimized after the session is created, shows as a capsule, and keeps running. `pane.<name>.background=true` or `=false` in a layout or `.summon` overrides the choice; the first pane and a pane without a command are never minimized. `summon focus <project> <pane>` shows a minimized pane. A Rex without `session.set_layer_state` (before preview.25) keeps normal splits and says so. A launch whose create answer was lost has its background panes minimized when it is adopted. Ghostty keeps a normal split and does not change, and ignores the key silently; an invalid `background` value warns under Rex only. `docs/rex.md` has the details.

### Fixed

- Workspace exit snapshots run with the same Summon executable as the launch and survive Rex terminal teardown, including when collecting Git state takes longer. Cleanup markers are removed before the snapshot runs. An interrupted `on-stop` command can still prevent snapshot dispatch.

## [2.1.0] - 2026-10-31

### Changed

- Under Rex, `maximize`, `float`, `fullscreen`, `font-size` and `new-window` set in config are Ghostty preferences and are ignored silently, as `clean=true` already was. The flags (`--maximize`, `--float`, `--fullscreen`, `--font-size`, `--clean`, `--new-window`) still print their notice. The on-stop note (`summon: note: on-stop will run on workspace exit.`) is still printed, and no longer keeps the launcher tab open. `summon doctor` names the ignored settings found in the machine config once. With these, the tab now closes after a daily launch for users who share one config between Ghostty and Rex. Ghostty output does not change.
- Warnings and notes use one prefix each, `summon: warning:` and `summon: note:`, on stderr as before (the earlier `Warning:`, `Note:` and `⚠ Warning:` forms are gone, and config warnings that had no prefix, such as `Invalid panes value`, now have it). An unknown command with `--help` and an untrusted `.summon` now print `summon: error:` like every other error. Only the prefixes change; the text after them, the streams and the exit codes are the same.
- A mistyped subcommand gets a suggestion when it is a prefix or one edit away (`summon stauts` prints `Did you mean: summon status?` and no longer says to register `stauts` as a project). The `Did you mean` line now comes right after the error. `summon remove` and `session` print it too for a project name that is not registered, and `focus`, `inspect`, `title` and `clean` print it for a name that is not registered and has no workspace record. Exit codes do not change (`focus`, `inspect`, `title` and `clean` still exit 2).
- The setup wizard's tips are correct and match the detected terminal: `summon session add <name> <project>...` (there is no `session save`), `summon . --dry-run` (it needs a target), `--on-start` runs before the workspace is created, and the `--font-size` tip shows under Ghostty only. When a first-run wizard is followed by the launch you asked for, it ends with `Summoning your workspace now…` instead of telling you to run `summon .`.
- A Rex launch on an interactive terminal shows a transient `Summoning <project>…` line on stdout while the session is created, and says when it opens the Rex app; the line is cleared before the result. Piped output does not change.
- Development dependencies: `@types/node` now follows the Node.js 22 floor (`^22.12.0`), and eslint 10.12.0, typescript-eslint 8.71.2 and actions/setup-node 7.1.0 are picked up. The published package does not change.
- A `.summon` that changed after you trusted it (for example after `git pull`) is now reported as `This project's .summon file changed since you trusted it.` instead of `This project has a .summon file.` On a terminal, a launch (direct, `--dry-run`, `summon open`, the picker or Enter in `summon status`) then shows the file, with control characters escaped, and asks `Trust this file and continue? [y/N]`. `y` trusts exactly the content shown and continues; `n`, Enter, Escape or Ctrl+C trusts nothing and exits 130, except in `summon status`, where it shows `Launch cancelled.` and returns to the dashboard. Without a terminal the launch fails with exit 1 as before, and `summon session` (a named session or `--all`) still skips the project without asking.
- The persistent config cache (`~/.config/summon/cache.json`) is removed. Measured, it saved nothing (median `summon list` 45.05 ms with it, 44.34 ms without) and it wrote the file on every exit. Config is read from disk as before; `SUMMON_NO_CACHE` is accepted and has no effect. An old `cache.json` is no longer read, and you can delete it.
- More `env.<KEY>` keys are ignored with the existing `ignoring denylisted env var key` warning, because both backends apply them before the pane shell starts and they change what runs at startup or in common tools: `ENV`, `SHELL`, `PS1`, `PROMPT`, `PERL5OPT`, `RUBYOPT`, `GIT_ASKPASS`, `SSH_ASKPASS`, `LESSOPEN`, `LESSCLOSE` and every key that starts with `GIT_CONFIG`. `PATH`, `PYTHONPATH`, `ZDOTDIR` and `HOME` stay allowed; the docs say that the first three change what runs and should be reviewed in a trusted file like its commands. The README and the user manual now say that trusted env values are applied before the shell starts and list every denied key (SE-L3).
- The README and the user manual list `SUMMON_NO_SPINNER`, `FORCE_COLOR`, `TERM_PROGRAM`, `XDG_CONFIG_HOME` and `SUMMON_NO_VISIBILITY`.

### Fixed

- A config, status or trust lock left by a crashed Summon no longer blocks writes for good when its process ID was reused (or the process check is refused): a lock whose owner token is more than 60 seconds old is now treated as stale and removed. A transaction holds the lock for milliseconds and a waiter gives up after 3 seconds, so a live owner keeps its lock. Leftover `<file>.lock-<token>.tmp` directories from a killed Summon are removed when they are more than 60 seconds old (BE-L2).
- `summon doctor` now checks lock files under `~/.config/summon` and its `status` folder. It names a lock whose owner is gone, more than 60 seconds old (5 minutes for a Rex launch lock, `<project>.launch.lock`), or unrecognized, and changes nothing. `summon doctor --fix` removes the stale ones with the same rule; an unrecognized lock is left for you to remove by hand (QA-L1).
- Two launches of the same project at the same time on Rex no longer create two sessions. A per-project launch lock serializes them: the second launch waits, shows `Summoning <project>… waiting for another launch of <project>` on an interactive terminal, and then switches to the workspace the first one created. A live launcher keeps the lock for up to 5 minutes, and the lock of a launcher that is gone is taken over at once. A launch that waits more than 5.5 minutes stops with `Timed out waiting for another summon launch of <project> to finish. Retry when it is done; summon doctor names a lock that stays.` (exit 1) (BE-L1).
- Two `summon trust` runs at the same time (or a trust prompt answered while another runs) no longer lose one grant: every trust DB write is now one read-modify-write under the trust DB lock (SE-L5).
- A launch from a Rex tab keeps that tab open when an `on-start` hook or an install of a missing tool ran, so their output (written straight to the terminal) is not lost when the tab closes. Hooks still get the terminal, so an interactive hook works as before. A launch without either still closes the tab. Ghostty does not change.
- A user cancel exits 130: Ctrl+C or EOF at a prompt (and Escape at a yes/no key prompt), Ctrl+C in the grid builder (it exited 0) and in a setup wizard prompt (it exited 1), `0` in the `summon open` picker (it exited 0), and declining the nested-workspace or the install prompt (they exited 1), also during `summon session --all`, and answering `n` (or pressing Enter) at the shell-metacharacter confirmation prompt (it exited 1). Declining those two prompts no longer prints `summon: error:` and the `SUMMON_DEBUG` hint. `Directory not found` and `No editor configured` (without a terminal) are printed once instead of twice. Declining to save or overwrite a custom layout still exits 0 (nothing was cancelled, only not saved), and declining "Save these settings?" still starts the wizard over. Other exit codes do not change.
- `which`, `command -v brew` and `open` (Accessibility settings) are stopped after 5 seconds, so a stuck lookup cannot hang a launch or the setup wizard.
- A Ghostty launch no longer stops with `Accessibility permission is required` when System Events is only slow to answer the 2 second check: the launch goes on, and a real denial is still reported when the workspace script runs. The setup wizard and `summon doctor` say the permission could not be checked (doctor counts it as neither a pass nor a failure). A check that answers with a denial still stops the launch before any window opens.
- A failed Ghostty launch no longer closes your own window. Before, any failure that was not about Accessibility ran `close front window`, which in the default mode (no `--new-window`) closed the window you launched into, with all its tabs. Now Summon closes only what the launch created: the window opened by `--new-window` or the tab opened by `--new-tab`, found by its id. A launch into an existing window closes nothing; any splits it had already added there stay, so close them by hand. That close is limited to 5 seconds, so a Ghostty that does not answer can no longer hang Summon after a failure. A successful launch runs the same script as before.
- The cleanup trap now works for a project directory, or a Node or Summon install path, that contains `!`. These paths are typed into an interactive zsh, where `!` inside double quotes is history expansion, so the trap failed with `event not found` and the snapshot never ran. They are now single-quoted, under Rex as well (the trap is shared). A path with a control character (for example an escape or newline) is refused with a clear error instead of being typed into the terminal.
- `summon status` rows no longer run one column past the terminal when the branch, path or reason is cut off, so the monitor no longer scrolls at narrow widths.
- The monitor keeps the selection on the same project when a refresh reorders the rows, so Enter opens the highlighted project.
- Columns in `summon status`, the monitor and the `summon open` picker stay aligned with emoji and accented text. Emoji such as ✨, ✅, ❌, ⚡, ⭐ and ⌚, emoji with VS16 (❤️), ZWJ sequences and flags count as 2 columns, as do CJK Extension B and later. Accents in decomposed (NFD) macOS paths, ZWJ and variation selectors count as 0. Symbols that terminals draw narrow, such as the ⚠ ✓ ✗ status glyphs, still count as 1. A cut-off name, branch or path never splits an accent from its letter or an emoji sequence.
- The `summon open` picker keeps its columns aligned when a Rex row shows a program-status glyph. Before, such rows were one column out of line with the others.
- `Opening <project>...` from the monitor is now printed after the monitor leaves its screen, so you see it during the launch or focus. Before, it was drawn on the monitor screen just before that screen closed.
- In the monitor, Esc dismisses the help and error screens, and the next key is no longer swallowed.
- The monitor help legend explains `partial`, `unknown` and the Rex program-status glyphs.
- zsh and bash completion now offer the built-in layout presets (`minimal`, `full`, `pair`, `cli`, `btop`) as well as custom layouts for `--layout` and `summon set layout`; fish now also completes `summon set layout`. `summon layout show|delete|edit` and `summon freeze` complete custom layouts only, because those commands reject the presets. Bash completion of subcommand arguments (for example `summon set layout`) now also works without the bash-completion package.
- `summon completions --help` gives the working fish setup line, `summon completions fish | source` (the earlier `eval (summon completions fish | psub)` passed a file path to `eval`).
- The README and the user manual no longer say that `SUMMON_DEBUG` output is also written to `~/.config/summon/logs/`: it goes to stderr only. That folder holds the cleanup trap's `cleanup-<project>.log` (the `on-stop` command output).
- After the setup wizard, a launch reads `.summon` again and checks that content against the trust store before it uses it. A `.summon` changed while the wizard waited is refused. `summon freeze` and `summon keybindings` refuse an untrusted `.summon` with the same message as a launch (`freeze` accepts `--no-project-config`), so `freeze` can no longer copy untrusted commands into a layout.
- A Rex launch that the server rejected or never received no longer leaves its manifest behind, so later launches and `summon status` stop reporting it as an earlier launch that never confirmed its session. A launch whose connection dropped or reset after it was sent is now treated as an unknown outcome (its manifest stays, so the session can still be adopted), not as one that created nothing.
- Error text from a Rex server error object is shown with control characters escaped and capped in length, like the rest of the Rex error text.
- The monitor stays responsive when a Rex server is slow: with Rex workspaces it reads their status in a background process, so keys, resize and drawing keep working, and a refresh still running is never started twice. The header shows `updating…` while a read takes longer than one refresh, and `last updated Ns ago` after a failed one. Quitting or opening a project stops the read in progress. Ghostty-only setups read as before.
- Under Rex, closing the launcher tab no longer holds the exit for up to about 20 s on a slow server: the two checks made at exit each ask for an answer within 2 s (about 4 s at most), and a check that does not answer keeps the tab. The close itself, 0.3 s after Summon exits, checks the tab again and passes `--timeout` to `rex`. A tab or a split added in that time is no longer closed with it: the session is ended only while the launcher tab is still its only tab, otherwise only the tab is closed, and a tab with a new split stays.
- A Rex launch that finds earlier launches of the project now lists the server's sessions once, instead of once for the current record and again for the earlier launches.
- A launch manifest or status record whose pane names are not pane identifiers (for example `x/../<id>`) is no longer trusted: the manifest is ignored and the record keeps no panes, so removing a launch's files can never reach another launch's file. A trust database entry whose value is not a string counts as never trusted and is dropped on the next save.

## [2.0.1] - 2026-10-31

### Changed

- Under Rex, `summon <project>`, `summon open` (with a name, from the picker, or as `summon switch`) and `summon session` close the tab they were typed in once the workspace is shown in its own session, when that tab holds only that pane. When that tab is its session's only tab, the session is ended (`rex kill`), so no empty launcher tab or session stays behind (Ghostty reuses that tab, so nothing changes there). A tab with splits, a workspace tab, a failed launch, a dry run, a Summon run by an agent or a script, and any run that printed a note or a warning to read are left alone. A command chained on the same line (`summon <project> && make`) runs in a tab that closes about 0.3 s after Summon exits.

### Fixed

- Launching a project whose status record came from an older Summon no longer prints `run summon <project> to replace it`: the launch replaces it. `summon status` and `summon clean --orphans` still say it.
- `summon status --once` (and `summon status` piped) shows the git branch of live (active or partial) workspaces instead of `…`; one outside a git repository shows `—`.

## [2.0.0] - 2026-10-31

### Added

- Launching inside a Rex terminal (or with Rex installed and Ghostty absent) creates a Rex session named after the project, one block per pane, and shows it in the Rex app attached to the caller's own Rex session, else the newest connected app. Running `summon <project>` again while that session is alive switches to it instead of creating another; `--new-window` creates a fresh session (shown in the current Rex window: Rex opens new windows with their own session, so this flag cannot open one) and says once that the earlier session stays open; later switches do not repeat it. `maximize`, `float`, `fullscreen` and `font-size` (flag or config) and the `--clean` flag are ignored under Rex with one notice each; a `clean=true` config value is ignored silently. `summon session` under Rex creates one session per project and returns to the first, reporting `Switched to <project>` for a project already running. A launch from a pane of a Summon workspace does not warn about nested splits under Rex. `summon setup` skips the Ghostty install and Accessibility steps under Rex; `summon doctor` gains a Rex section and marks the Ghostty checks "not applicable" when Ghostty is absent and Rex is present. `summon keybindings` notes that Rex key bindings live in `~/.config/rex/init.lua`.
- The terminal backend is resolved automatically right after config resolution: the terminal running Summon decides (`TERM_PROGRAM`), an inherited `REX_SERVER` counts only when `rex whoami` answers on it, otherwise Ghostty if installed, else Rex if installed. The `rex` CLI is searched on `PATH`, then in `REX_BIN_DIR`, then inside the Rex app bundles.
- `summon clean <project>` closes an empty Rex session (refuses with the live pane names otherwise), saves a snapshot, marks the record ended and removes the launch files; `summon clean --orphans <project>` reviews earlier launches (closes empty sessions, removes files the server confirms gone, prints the exact command for anything it will not touch); `--orphans` with any other command warns that it has no effect, and shell completion offers `--orphans` and project names after `clean`. A Rex workspace that ended outside Summon is reconciled on the next status read: snapshot, `endedAt` on the record, then its launch files, with one notice. `summon status` and `summon inspect` show the root pane's program status (OSC 7501: blocked, error, working, done) for Rex workspaces. See `docs/rex.md`.
- `summon status`, the monitor, `summon open`, `summon focus`, `summon inspect`, `summon title`, `summon briefing` and `summon ports` understand Rex workspaces: a Rex record resolves to `active`, `partial` (root pane closed, other panes alive), `stopped` or `unknown` (server unreachable) with a reason; `unknown` is never launched over or focused (`open` exits 2 with the reason); `focus`, `inspect` and `title` work through the Rex server (block ids instead of terminal ids; the tty is not available under Rex); the briefing lists `unknown` workspaces as unverified. Launches with an unknown outcome are adopted on the next status read.
- `--dry-run` inside a Rex terminal prints the Rex `session.create` request a real launch would send (one block per pane, each an interactive login shell started under `/usr/bin/env` with the workspace variables), the server it would target and the pane order its block ids arrive in. A recorded Rex workspace is noted. Beyond the read-only `rex whoami` probe of backend detection, no Rex command runs during a dry run.
- Switching to a running Rex workspace (`summon <project>` again, the end of `summon session`) picks the app the way creation does: the app attached to the caller's own Rex session first, else the newest, with the same notice when several apps are connected. A Rex record whose identity could not be read refuses an ordinary launch (`--new-window` replaces it). A named-session dry run no longer selects a session at the end.
- A mistyped project name now ends with `Did you mean: chapa, chapa-cli?` (up to three registered names by prefix, subsequence or small edit distance, most recently launched first); the exit code and the target do not change. Help, completions, README, `CLAUDE.md` and `docs/architecture.md` describe both terminals; `docs/rex.md` is the Rex contract.

### Changed

- **Breaking:** `summon` run inside a Rex terminal now creates a Rex session instead of driving Ghostty (with the `rex` CLI found; there is no flag or config key to override it). To keep launching Ghostty workspaces, run `summon` from Ghostty or another terminal.
- **Breaking:** the Node.js engine requirement is now `>=22.12` (was `>=20.19`), the Vite 8 floor. The bundle targets `node22`, CI tests Node 22 and 24, and the post-publish smoke matrix covers Node 22.12 and 24.
- `summon open <project>` (and `summon switch <project>`) act on one project directly: a running workspace is focused, a stopped one launches with the flags given, and one whose liveness cannot be read is refused with the reason (exit 2). The notices that already said `run summon open <project>` now describe a command that exists. Without a name both still show the picker. Shell completions offer project names for `open` and `switch`.
- Every launch now has a launch id. Liveness sidecars live under `status/<project>.launches/<launchId>.*`, the cleanup trap removes only its own files, and the shared status record is written only by Node under a file lock with an explicit ownership expectation. Records gain optional `launchId`, `backend`, `rex` and `endedAt` fields (schema version stays 1; see `docs/decisions/status-record-launch-ownership-and-backend.md`).
- `--dry-run` output gains two header lines, `-- Backend:` and `-- Launch:`. A dry run on a machine with neither Ghostty.app nor the Rex CLI prints the Ghostty script with a notice instead of failing.

### Fixed

- `summon --help` said `--clean` and the `clean` key default to on; they default to off (since #362), as the README says.
- zsh and bash complete `true`/`false` after `summon set <boolean key>` again (they compared a literal string since 0.7.0).
- `summon status --once` prints a reason the detail column cuts off in full on the next line, so a recommended command such as `summon clean <project>` stays visible at 80 columns.
- `summon ports` with registered projects but no detected port explains where ports are read from instead of asking to register a project.
- The cleanup trap removes the launch's liveness files before it runs the `on-stop` hook and the snapshot save, so a trap the terminal cuts short under load rarely leaves a `.pid` behind that a reused process id could make look alive (a kill before the trap's first command still can).
- The cleanup trap's `summon snapshot save` and the `on-stop` hook no longer inherit the pane's terminal (`</dev/null >/dev/null 2>&1`). After `rex kill` or a window close the pty is already hung up, and Node aborts at startup when a standard descriptor is such a pty, so the trap never wrote the on-exit snapshot itself (observed under Rex, where the next status read's reconciliation hid it; a terminal window close is expected to behave the same).
- A registered project that was never launched showed as `unknown` in `summon status`, the picker and the briefing, the state Summon reserves for a workspace whose liveness could not be read, so `summon open` and the monitor's Enter key refused to launch it. It is `stopped` now, and launches.
- The cleanup trap typed into every workspace called `summon snapshot save` by name, so the on-exit snapshot was saved by whatever `summon` was on the pane's PATH at the time (an older install, or none). The trap now runs the same node binary and the resolved script path (the bin symlink of a global install resolved at launch time) that created the launch.
- A command whose executable is an absolute path (`pane.enhance=/opt/homebrew/bin/gh-glance`) no longer fails a Ghostty launch as "required but not installed". Summon accepts a full path to an executable file, keeps it as written, and reports a missing path, a `~/` or relative path, and a missing command on PATH with different messages. For a tree pane the fix hint now names `summon layout edit <layout>` and the `pane.<name>=` line instead of `summon set <name>`, which `summon set` rejects.
- `--dry-run` under Ghostty now prints one `summon: note:` line on stderr for each command that a real launch would reject (or offer to install). The script on stdout and the exit code do not change. Rex launches do not check commands.
- `summon snapshot save --dir … --project … --layout …`, the call made by the workspace cleanup trap, was rejected by the global flag parser ("Unknown flag '--dir'") so the on-exit snapshot never saved. The flags are now parsed like every other option (and `--layout` is validated as a preset only for launches); `--launch <id>` performs a generation-checked save.

## [1.9.0] - 2026-10-29

### Added

- `summon inspect <project> [--json]` reads workspace state and current native pane observations without activating Ghostty.
- `summon focus <project> [pane]` targets the recorded root or named pane by exact native terminal identity, including after a tab moves to another window.
- `summon title <project> [pane]` reads, sets or resets tab and pane title overrides, with Unicode validation and confirmed readback.
- `summon keybindings --detach-tab` prints an optional whole-tab detachment binding after checking action support.
- A Ghostty workflow guide with compatibility, recovery and opt-in SSH pane recipes, verified through real parsing and dry runs.

### Changed

- Doctor now reports installed capabilities and effective configuration, recommends Ghostty 1.4.0 while retaining 1.3.1 launch support, and limits automatic fixes to eligible missing settings in an unambiguous existing file.
- The interactive monitor negotiates terminal visibility and pauses regular work when the terminal reports hidden. Unknown visibility retains normal polling; `SUMMON_NO_VISIBILITY=1` disables negotiation.
- The project picker now confirms exact native focus, and monitor Enter focuses active workspaces instead of launching replacements. Legacy or closed targets receive recovery guidance.
- Release verification now records candidate-bound probes, fixture cleanup and independent exploratory evidence before tagging. npm publishing uses the existing GitHub Actions provenance workflow.

### Security

- Updated `brace-expansion`, Vite, Vitest and `source-map-js` to patched releases for the reported build and test tooling advisories.
- Hardened command confirmation, resolved-command quoting, hook trust and redaction, project-relative pane paths, and state-file cleanup.
- Title mutations reject control and bidi override characters and disclose unknown outcomes without automatically retrying a write.

### Fixed

- Kept ordinary CLI failures concise, with full stack diagnostics available through `SUMMON_DEBUG=1`.
- Serialized project registry and machine configuration updates across CLI processes to preserve concurrent changes, and removed contender staging before waiting on a busy lock.
- Restored monitor terminal modes on SIGINT and SIGTERM, and displayed the narrow-terminal warning at the actual terminal width.
- Preserved unrelated doctor failures after `--fix` and prevented speculative changes when configuration evidence is unavailable.
- Isolated test fixtures from host configuration and installed applications, and compiled native scripts only when the installed dictionary supports their capabilities.

## [1.8.0] - 2026-06-14

### Added

- **Persistent cross-invocation config cache.** A `~/.config/summon/cache.json` file now caches machine config and the project registry across CLI invocations. Entries are keyed by absolute path + `mtimeMs` + `size`, so any external edit is a cache miss and is re-read; the cache is written atomically (mode `0o600`) and silently ignored if corrupt. Set `SUMMON_NO_CACHE=1` to disable it entirely. (#516, #330)
- **`summon doctor --verbose`** prints a full diagnostic context — summon version, Node.js version, config directory, Ghostty path, accessibility status, and the trust database path with trusted-project count — without needing `SUMMON_DEBUG=1`. (#502)
- **`summon ports` positive confirmation.** When ports are detected and none conflict, `summon ports` now prints `✓ No port conflicts` instead of returning silently. (#442)
- **Recoverable session tab failures.** A new `TabOpenError` lets `summon session --all` warn and continue with the remaining projects when Ghostty fails to open a tab for one project, instead of aborting the entire run. (#518)
- **`--no-project-config` and `trust <path>` in zsh completions**, and **`fish` completions fully wired** through the dispatcher (`summon completions fish` now emits a valid script; bash/zsh suggestions list `fish` as a target). (#444, #527, #539)
- **Layout-builder numbered quick-pick.** The pane-command prompt in `summon layout create` lists detected tools by number — type `1`, `2`, … to pick without retyping; `c` opens free-text; Enter defaults to `shell`.
- **`summon open` cancel.** Entering `0` at the open picker prints `Cancelled.` and exits 0. (#475)
- **First-run setup continues to launch.** After the first-run wizard completes, `summon <directory>` proceeds to open the workspace without a second invocation. (#476)
- **Setup wizard back-navigation** on the Editor and Sidebar steps (`b`/`0`), with the misleading back hint removed from step 1. (#482, #483)
- **`--vim`/`--fix` misuse warnings**, `switch` shown as an alias of `open` in `--help`, and a `Docs & more` repo link in the help footer. (#621, #452, #518)

### Changed

- **Dangerous-command confirmation now defaults to _no_.** The shell-metacharacter prompt changed from `[Y/n/s]` to `[y/N/s]`; pressing Enter without typing now **aborts** the launch instead of proceeding. Scripts that relied on enter-to-confirm must now send an explicit `y`. (#528)
- **`on-start` failure is non-fatal.** A failing `--on-start` command now warns and continues launching the workspace instead of aborting, so pre-flight checks can fail gracefully. (#594)
- **`--new-window` and `--new-tab` are mutually exclusive** — passing both now produces a clean usage error at parse time. (#525)
- **Unified error output.** All user-facing errors now flow through a single writer emitting a consistent `summon: error: <msg>` prefix (red `✗` when color is enabled), replacing the previous mix of `Error:` / bare / inconsistent prefixes. (#568, #598, #600, #601, #602)
- **Trust errors include the real project path.** Untrusted `.summon` errors now print `Run 'summon trust <resolved-path>'` instead of `summon trust .`, which is correct when launching a project by name from another directory. (#590)
- **`env.*` config keys no longer warn.** `summon config` no longer prints `unknown config key: env.API_URL` for valid `env.*` entries; conversely, invalid `env.*` key names in machine config now emit a warning instead of being silently dropped. (#618)
- **Verified new-tab/new-window creation.** The generated AppleScript now snapshots the tab/window count, retries the `Cmd+T`/`Cmd+N` keystroke up to N times, and raises a named error if it never takes effect — eliminating the silent wrong-tab binding when Ghostty drops a keystroke. `session --all` also adds a 200ms inter-launch delay. (#543, #544, #518)
- **Config robustness.** Hand-authored `# comment` lines are preserved across writes; inline `# note` text in values is no longer stripped (values round-trip verbatim); malformed-line warnings are capped at 5 with a suppressed-count summary; config files over 1 MiB are skipped with a warning. (#494, #533, #620)
- **Snapshot/session names are validated** against path traversal before any filesystem access, and reserved names are rejected cleanly. (#531, #532)
- **Atomic writes hardened.** Temp files use a unique `<pid>.<rand>.tmp` suffix (no concurrent-write races during `session --all`) and default to mode `0o600`. (#524, #574)
- **Status monitor accessibility.** Long-running workspaces (>4h) show `active*` so they are distinguishable without color; the help-overlay legend shows glyph markers alongside colors; a too-narrow terminal shows a `widen to ≥N cols` hint instead of a broken grid. (#599, #616)
- **Spinners degrade gracefully.** Launch and `session` spinners print a single static label under `NO_COLOR`, `SUMMON_NO_SPINNER`, or a non-TTY stdout instead of animating. (#615, #519)
- **Wider `.summon` env denylist.** Command-carrying variables (`GIT_SSH_COMMAND`, `GIT_EXTERNAL_DIFF`, `GIT_PAGER`, `PAGER`, `EDITOR`, `VISUAL`, `GIT_EDITOR`) are now denylisted, and a pane `cwd` that escapes the project directory is rejected at config-resolution time. (#609, #593)
- **CJK/wide-character-safe truncation** in `status`, `ports`, and `briefing` columns (Japanese/Chinese/Korean names and emoji no longer break alignment). (#505)
- **Cleaner interrupts and `doctor --fix`.** Ctrl+C during any wizard exits cleanly instead of printing a stack trace, and `doctor --fix` now reflects applied settings within the same invocation.
- **`--clean` prelude is skipped for `--new-window`**, so opening a new window no longer closes panes in an unrelated existing session. (#496)

### Fixed

- **Liveness-safe status cache.** The status-directory cache was replaced with a 1000ms wall-clock TTL, so a process that dies without touching the status directory is no longer reported "active" indefinitely. (#607, #570)
- **Trust symlink normalization.** `isTrusted`/`assertTrusted`/`assertTrustedContent` now resolve real paths, fixing macOS `/tmp` → `/private/tmp` mismatches that forced spurious re-trusting. (#471, #590)
- **Trust fails closed** on non-`ENOENT` read errors and warns (with path + reason) on a corrupt `trust.json` instead of silently treating projects as untrusted. (#493, #495)
- **Stricter port parsing.** Malformed ports like `3000abc` are rejected instead of being silently truncated, and oversized `package.json` files are skipped during port detection. (#591)
- **Phantom entries filtered.** Orphaned `.tmp` files and dotfiles (e.g. `.DS_Store`) no longer appear in `layout list`, `session list`, or `status`; failed renames clean up their temp file. (#605)
- **Newer-schema warnings** for status and snapshot files are now printed to stderr instead of the record being silently dropped. (#606, #514)
- **Setup wizard fixes:** 256-color `colorSwatch` fallback, corrected monitor color legend, restored overlay terminal state, and preview width snapshotted at construction so a mid-wizard resize no longer scrambles output. (#550, #529, #580, #581, #582, #589, #612)

### Performance

- **Zero-import `--version` / `--help` fast path.** A pre-import guard handles single-token `--version`/`-v` before any module loads; `--help` skips config, trust, and utils. Only subcommand/launch paths load the full import graph. (#569)
- **Bounded-pool git collection.** `status`, `briefing`, and `monitor` collect git data via a work-stealing concurrency limiter (`runPool`, `IO_CONCURRENCY`) instead of unbounded `Promise.all` or serial loops. (#603, #617)
- **Fewer syscalls in `ports`.** Framework-config detection replaced up to 24 `fs.access()` probes per project with a single `readdir`. (#442)
- **Monitor render efficiency.** The refresh loop skips the terminal write when a frame is identical to the previous one, and reuses prefetched git branches instead of triggering a second status rescan.
- **Force-reaped git timeouts.** `gitOutput`/`gitOutputSync` use `killSignal: "SIGKILL"` so a git process that ignores `SIGTERM` is still cleaned up at the 5s timeout. (#619)

## [1.7.0] - 2026-06-10

### Added

- Fish shell completions: `summon completions fish` is now fully supported alongside zsh and bash. Add `summon completions fish | source` to `~/.config/fish/config.fish`.
- zsh completions now include `--no-project-config` flag and path-completion for the `trust` subcommand.
- Progress line `"Launching <target>…"` is now printed to stderr before the workspace opens, so the terminal no longer appears to hang during a multi-second launch.
- Exit codes are now documented in the user manual: 0 (success), 1 (usage/config error), 2 (pre-launch guard failure), 130 (cancelled). Unexpected errors hint at `SUMMON_DEBUG=1` for full diagnostics.

### Changed

- **Dangerous-command confirmation now defaults to no.** Pressing Enter at the `Continue? [y/N/s(kip pane)]` prompt aborts the launch. Previously, Enter accepted the command (default yes). Any scripts or workflows that relied on enter-to-confirm must now send explicit `y`.
- Doctor diagnostics and launcher progress messages are now written to stderr. Stdout is reserved for machine-readable output (`export`, `status --once`). Pipelines like `summon export > .summon` are no longer polluted with human-facing chatter.
- Empty-state "no projects registered" messages unified across `list`, `open`, `status`, and the TUI monitor.
- Error message prefixes standardized to `summon: error:` across all commands.
- `on-start` command string is no longer echoed to stdout at launch; it is written to the debug log only when `SUMMON_DEBUG=1` is set.

### Fixed

- `summon session --all` no longer silently builds a project's workspace on top of the previous project's tab. New-tab and new-window creation now anchor the target window, verify the tab/window actually opened (retrying a dropped keystroke up to 2 times and polling for up to 0.6s per attempt), and a project whose tab cannot be opened is reported and skipped instead of disappearing. A 200ms inter-launch delay is added between projects to reduce cross-process keystroke contention.
- `--new-window` and `--new-tab` are now caught as conflicting flags at parse time and produce a clean usage error instead of an unhandled stack trace from deep inside the layout engine.
- `atomicWrite` now uses a `pid + randomBytes(6)` temp-file suffix instead of a fixed `.tmp` suffix, eliminating a concurrent-write race that could corrupt `trust.json` during `session --all`.
- Config values containing ` # ` (inline comment syntax) are no longer silently truncated on read. `on-start = build # release` now round-trips correctly.
- Snapshot and session commands now validate input at parse time. Path-traversal inputs (e.g. `../etc/passwd`) produce a clean error instead of an uncaught stack trace.
- Monitor help overlay color legend corrected: green = active, yellow = active >4h, dim = stopped. The previous legend was factually wrong.
- Monitor table columns and `truncateLine` in `ui/ansi.ts` are now display-width-aware for CJK characters and emoji. Wide characters no longer break table alignment.
- `--new-tab` is restored to the main `--help` Options list. Help text now wraps gracefully on narrow terminals instead of truncating with `…`.
- Symbol vocabulary (`✓` / `⚠`) unified: `project.ts`, `setup.ts`, and `snapshot.ts` now use the canonical glyphs from `ui/symbols.ts` instead of hardcoded alternatives.
- `snapshot.ts` color helpers deduplicated — `dim`/`green` now imported from `ui/ansi.ts`.
- `secondaryEditor` now round-trips through config: `freeze` no longer silently drops it.
- Module-global `scriptCache` removed from `script.ts` — `generateAppleScript` is now a pure stateless function (the cache never hit in production).
- `trust.ts` now imports `TRUST_FILE` and `CONFIG_DIR` from `paths.ts` instead of re-deriving them, preventing silent drift if the config directory is ever relocated.
- Cleanup log directory (`~/.config/summon/logs/`) is now created with `mode: 0o700`, matching the permissions of other summon state directories.
- `colorSwatch` in `ui/ansi.ts` returns a 256-color block on non-truecolor terminals so the Starship preset picker renders correctly on common terminal emulators.
- Layout presets in `--help` deduplicated: the hardcoded "Layout presets:" block is removed; only the single `LAYOUT_INFO`-generated "Layouts:" block remains.
- `PreviewRenderer` in the setup wizard now computes physical row counts (wrap-aware) for cursor-up redraws, preventing smeared output on narrow terminals.
- Setup wizard grid builder now documents Shift+Tab reverse navigation in the on-screen hints.

### Internal

- Publish workflow: added idempotency guard — a rerun after a transient failure skips the `npm publish` step if the version is already live, allowing the smoke-matrix to complete cleanly.
- npm tarball verification now asserts `README.md` and `LICENSE` are present in the published package.
- CHANGELOG/version/tag consistency check moved to the first step of the publish job (before `pnpm install`) to fail fast on mismatches.
- Added `SUMMON_E2E=1` job to CI that runs the AppleScript syntax E2E suite on `macos-latest`.

### Fixed

- `summon session --all` no longer silently builds a project's workspace on top of the previous project's tab. New-tab and new-window creation now anchor the target window, verify the tab/window actually opened (retrying a dropped keystroke up to 2 times and polling for up to 0.6s per attempt), and a project whose tab cannot be opened is reported and skipped instead of disappearing. A 200ms inter-launch delay is added between projects to reduce cross-process keystroke contention.

## [1.6.0] - 2026-06-04

### Added

- **Fish shell completions** — `summon completions fish` is now fully wired through the completions dispatcher. Fish users get the same project-name, layout, and config-key completions as zsh/bash.
- **`summon doctor --verbose`** — prints version, Node.js version, config directory, Ghostty binary path, and trust DB summary alongside the usual health checks.
- **Ghostty-specific accessibility messages** — the setup wizard and doctor now show Ghostty-tailored guidance for granting Automation and Accessibility permissions instead of generic macOS instructions.
- **Layout builder quick-pick** — the template gallery can now be navigated by typing a number directly at the quick-pick prompt in addition to scrolling.
- **Diagnostic info via `SUMMON_DEBUG`** — `SUMMON_DEBUG=1` now emits richer diagnostic output including config resolution trace and trust-check results.

### Fixed

- **Trust: symlink normalization** — `assertTrusted` now resolves symlinks before hashing, so projects accessed via symlinked paths trust-check the canonical real path (#471).
- **Trust: `.summon` reads in `ports`** — `ports.ts` now verifies trust before reading any `.summon` file; untrusted files are silently skipped (#472).
- **Performance: lazy launcher graph** — the full launcher graph (launcher, script, tree, etc.) is now loaded via dynamic `import()`. Normal subcommands (`list`, `status`, `doctor`, etc.) no longer pay the startup cost of loading the entire launch subsystem (#473).
- **UX: `summon open` cancel affordance** — the open picker now shows `(0 to cancel)` and exits cleanly when `0` is entered instead of re-prompting on out-of-range input (#475).
- **UX: post-wizard auto-launch** — after completing the first-run setup wizard, summon now continues to launch the target workspace instead of exiting (#476).
- **UI: unified color detection** — `supportsColor()` is now a single canonical implementation checked at call time; the three divergent inline copies have been removed (#477).
- **UI: canonical glyph vocabulary** — `✓`, `⚠`, `✗`, `·`, `•` exported from `ui/symbols.ts` and used consistently across all commands; mixed glyph sets replaced (#478, #479).
- **UI: TUI help color legend** — the `?` overlay in `summon status` now includes "Colors: yellow = active  dim = stopped" (#481).
- **UX: wizard back-navigation** — step 1 no longer shows a misleading "press b to go back" hint; Editor and Sidebar steps now correctly support `b` back-navigation (#482, #483).
- **UX: confirm prompt polarity** — dangerous command prompt changed from `[y/N/s]` to `[Y/n/s]` so pressing Enter accepts (matches the rest of the CLI) (#484).
- **Security: shell-escape lint gate expanded** — the static analysis test now covers `sendCommand(…)` and `setInitialInput(…)` helper calls in addition to raw template literals (#485).
- **CI: sourcemaps excluded from npm tarball** — source maps are no longer published; package size reduced from ~613 KB to ~156 KB (#488).
- **CI: tarball guard hardened** — the release workflow now verifies `dist/index.js` + at least one `chunk-*.js` exist in the tarball (#489).
- **CI: OIDC trusted publisher** — removed the now-redundant `NODE_AUTH_TOKEN`; `npm publish --provenance` authenticates via the OIDC trusted publisher already registered on npmjs.com (#490).
- **Backend: atomic file writes** — `status.json`, `snapshot.json`, `trust.json`, and config files are now written to a temp file then renamed (POSIX-atomic), preventing torn writes on crash (#491, #492).
- **Backend: forward-compatible schema readers** — `readWorkspaceStatus` and `readSnapshot` return `null` for records with `version > 1` instead of hard-rejecting with an error (#491).
- **Backend: corrupt trust DB warning** — `loadTrustDb` now emits a `SUMMON_DEBUG` warning on corrupt JSON instead of silently swallowing the error (#493).
- **Backend: config comment preservation** — inline comments in `.summon` and machine config files are preserved across `setConfig` / `writeKV` calls (#494).
- **Backend: trust fail-closed** — `assertTrusted` now rethrows non-ENOENT IO errors (e.g. permission denied) instead of silently bypassing the trust gate (#495).
- **Backend: `clean` prelude scoped** — `emitClosePrelude` now targets only the active workspace window, not all open Ghostty panes (#496).
- **UX: CJK/emoji widths in layout previews** — characters in the double-width Unicode ranges (CJK, Hangul, emoji) now occupy two terminal columns in layout diagrams (#505).
- **UX: terminal-width wrapping** — `--help` output, the help/ports table, and layout previews now wrap at the current terminal width instead of overflowing (#506, #507).
- **UX: TUI launch failure recovery** — a launch error inside `summon status` now shows an in-TUI error overlay and resumes the dashboard instead of dropping back to the shell (#508).
- **UX: consistent empty states** — `summon open`, `summon list`, and `summon status` all show the same actionable "No projects found — run `summon add …`" message (#509).
- **UX: pane-layout legend in `--help`** — the built-in layout preset diagrams are now included in `summon --help` output (#510).
- **UX: clean Ctrl+C exit** — `PromptCancelled` is caught at the top level so Ctrl+C prints nothing instead of a Node.js stack trace.
- **UX: `doctor --fix` stale-read** — `--fix` now re-reads the Ghostty config after writing, so checks pass immediately after applying a fix.

### Infrastructure

- Release smoke tests now cover Node 20.19.0 (minimum floor) and Node 24 (latest), in addition to Node 22 (#502).
- `pnpm build` added to the Husky pre-commit hook so the build is verified before every commit (#503).

## [1.5.2] - 2026-05-19

### Fixed

- **`summon session --all` no longer aborts on the first untrusted project.**
  Encountering an untrusted `.summon` file used to terminate the whole session
  via `process.exit(1)` from inside `launch()`, with the spinner swallowing the
  error so the user saw only a few tabs open and no clear reason. The trust
  gate now rethrows `SummonError`, and `session` catches it per-project: prints
  a warning with the exact `summon trust <path>` hint, continues with the
  remaining projects, and reports `N launched, M skipped (untrusted)` at the
  end. Direct `summon <project>` launches still exit cleanly on untrusted
  files via a top-level catch in the CLI entry.

## [1.5.1] - 2026-05-19

### Fixed

- **Empty pane commands are valid again.** A blank pane definition (e.g. `pane.shell=`)
  opens a plain shell — the over-strict guard added in 1.5.0 incorrectly rejected this,
  breaking `summon session --all` for any layout that included an empty pane (notably
  the `standard-rpi` template).

## [1.5.0] - 2026-05-11

### Added

- **`summon session`** — multi-project tab orchestration: launch a saved set of projects
  as separate Ghostty tabs in one command. Subcommands: `add`, `remove`, `list`, `show`,
  `--all` (launch every registered project). Sessions stored in `~/.config/summon/sessions/`.
- **Auto-clear restored panes** — stale panes from a prior Ghostty session are now cleaned
  up automatically on workspace launch (controlled by the `clean` config key; see Changed).
- Workspace monitoring subcommands: `briefing`, `monitor`, `ports`, `snapshot`, `status`
  (introduced as part of the workspace management suite).

### Changed

- **Trust gate is now fail-closed by default.** Projects with a `.summon` file are blocked
  until the user explicitly runs `summon trust <dir>`. The file's SHA-256 hash is stored and
  re-verified on every launch; a changed file requires re-trusting.
- **`--clean` / `clean` config key defaults to `off`.** Auto-close of restored panes must
  now be explicitly enabled via `--clean` or `clean=true` in config. Previously defaulted on.
- `summon doctor` output now shows `✔` / `✖` indicators with a pass/fail count summary
  and auto-fixable count (`--fix`).
- `summon open` uses the monitor TUI picker instead of a plain numbered list.
- Setup wizard gains back-navigation, preview re-enable after validation errors, and a
  legend for layout preview labels.
- Monitor TUI: branch names truncated with `…` on narrow terminals; stopped workspaces
  display their directory path instead of an em dash.
- CLI help text colorized (bold section headers, cyan command names, dim descriptions).
- Unknown commands suggest `summon --help`; bare `summon` with no projects shows an
  actionable empty-state hint.
- Config key validation now rejects keys containing `=`, newlines, or a `#` prefix.
- `summon trust` displays the SHA-256 hash of the trusted file for verification.

### Fixed

- Security: single-read `.summon` validation eliminates TOCTOU race between hash check
  and config parse.
- Security: `PROJECT_NAME_RE` hardened — rejects names with shell metacharacters
  (`;`, `|`, backticks) that could reach AppleScript or shell contexts.
- Config: inline `# comment` stripping in KV files; CRLF normalization; mtime-based
  memoization for repeated reads within a session.
- Trust: path normalization for symlinks and relative paths before hashing; fail-closed
  on IO errors (permission denied no longer silently bypasses trust).
- Launcher: non-empty pane commands validated before AppleScript generation; rollback
  skips `closeWorkspaceWindow` on accessibility errors.
- Monitor: async git branch reads; `NO_COLOR` respected for INVERT escape; narrow-terminal
  floor at 60 columns.
- Port detection: regex hardened to avoid false positives inside string literals and
  unrelated process args.
- Completions: dynamic layout list generated at shell completion time rather than hardcoded.
- Snapshot: negative `formatTimeSince` diffs clamped to `0`.
- Code splitting re-enabled (`splitting: true`) to un-nullify dynamic import pattern;
  all chunks included in published tarball via `files: ["dist"]`.

### Infrastructure

- Node 24 added to CI matrix; `timeout-minutes: 15` added to build jobs.
- pnpm store caching in CI for faster installs.
- SECURITY.md expanded with vulnerability reporting process.
- E2E AppleScript syntax test guarded with Ghostty presence check
  (`/Applications/Ghostty.app`) — skips automatically on machines without Ghostty.

## [1.4.2] - 2026-05-10

### Fixed

- `summon trust .` now stores the absolute project path so trust persists across
  launches. Previously the literal `"."` was recorded, never matching the resolved
  target dir on subsequent runs.
- Pane cleanup on launch no longer requires the front tab title to contain the
  project marker. Re-launching a project from any tab clears the existing panes
  and renders the fresh layout. `--no-clean` and `--new-window` remain the
  escape hatches.

### Added

- `--no-project-config` flag — skips reading and trust-checking the `.summon`
  file. The flag was previously advertised in the trust error message but never
  wired into the parser.

## [1.4.1] - 2026-05-09

### Fixed

- Build: disabled tsup code splitting so `dist/index.js` is self-contained.
  The default ESM splitting generated chunk files excluded from the npm tarball,
  causing `ERR_MODULE_NOT_FOUND` on install.

## [1.4.0] - 2026-05-09

### Added

- `summon trust <dir>` — direnv-style trust gate for `.summon` files. SHA-256
  hashes recorded in `~/.config/summon/trust`; trust revoked on content change.
- `SUMMON_DEBUG=1` — enables timestamped debug output to stderr and
  `~/.config/summon/logs/`.
- Fish shell completions (`summon completions fish`).
- Wizard back-navigation — press `b` at any setup step to return to previous.
- Skip-pane option in dangerous command prompt — `[y/N/s(kip pane)]`; `s`
  skips that pane and continues launching.
- Rollback on launch failure — `closeWorkspaceWindow()` called if osascript
  fails mid-launch.
- `launch-guards.ts` — `ensureGhostty`, `ensureAccessibility`,
  `confirmDangerousCommands` extracted from `launcher.ts`.
- `paths.ts` — canonical path constants (`CONFIG_DIR`, `STATUS_DIR`,
  `SNAPSHOTS_DIR`, `LAYOUTS_DIR`, `LOGS_DIR`, `TRUST_FILE`).
- `shell-escape.ts` — `escapeAppleScript`, `shellQuote`, `shellDoubleQuote`
  extracted from `script.ts`. Load-bearing lint test (`shell-escape.lint.test.ts`)
  statically enforces no raw template literal interpolates user values into
  AppleScript/shell contexts.
- `command-spec.ts` — `analyzeCommand`, `commandHasShellMeta`,
  `commandExecutable` extracted into a shared module.
- `generateAppleScript` options-object overload (`GenerateAppleScriptOptions`);
  positional signature preserved for backward compat.
- `src/commands/` — command handlers extracted from `src/index.ts`;
  `index.ts` reduced from ~1,006 to ~134 lines.
- `src/cli/parse.ts` — CLI argument parsing extracted from `index.ts`.
- `src/ui/ansi.ts`, `src/ui/layout-preview.ts` — ANSI color helpers and
  layout preview renderer extracted from `setup.ts`.
- `src/setup-gallery.ts` — template gallery data extracted from `setup.ts`.
- `gitSafeEnv()` — strips inherited `GIT_DIR`/`GIT_WORK_TREE`/
  `GIT_INDEX_FILE` to prevent hook-context git pollution.
- `PromptCancelled` error class — `promptUser` now throws instead of calling
  `process.exit(130)` on Ctrl+C/EOF.
- `--once` flag validation warning when used with non-launch subcommands.
- mtime-based KV file memoization in `config.ts`.
- Unknown config key warnings in `listConfig()`.
- `formatTimeSince` negative diffs clamped to `0s`.
- Path traversal guard for layout file paths and tree DSL `cwd` values.
- Tree DSL max nesting depth of 32 enforced.
- CRLF line ending normalization in config file reads.
- `addProject` path validation: absolute path stored, name rejects `=`,
  spaces, and path separators.
- E2E test scaffold (`src/e2e/applescript-syntax.test.ts`) — validates
  generated AppleScript via `osacompile` (gated on `SUMMON_E2E=1`).
- `AGENTS.md` — Codex/GPT compatibility manifest.
- Auto-detect and clear restored Ghostty panes on launch (`--clean` /
  `--no-clean` / `clean` config key, default `true`).
- **Workspace management subcommands:** `summon briefing`, `summon status`,
  `summon switch`, `summon ports`, `summon snapshot <save|show|clear>`.
- `on-stop` config key for post-workspace hook commands.
- `generateFocusScript()` in `script.ts` for workspace switching.
- Workspace status tracking — each launch writes JSON status + active marker.
- Shell completions for all new subcommands.

### Changed

- **Breaking:** Node.js engine requirement bumped from `>=18` to `>=20.19`.
- TypeScript bumped to `6.0.2+`.
- Vitest bumped to `4.1.5`. Vite 8 in devDependencies.
- Build: minification enabled, external sourcemaps, `files` narrowed to
  `dist/index.js`.
- CI matrix: `macos-13` runner added. Dependabot groups added.
- `resolveCommand` now uses `/usr/bin/which` directly (no shell spawn).
- `selectLayout()` return type extended to
  `Promise<string | typeof WIZARD_BACK>`.
- Status files created with `0o600` permissions.
- pnpm overrides: `picomatch >=4.0.4`, `brace-expansion >=5.0.5` (CVEs).
- Removed internal agent reports and scripts from git tracking.
- Replaced setup wizard static screenshot with animated GIF in README.
- Bumped vitest 4.1.0 → 4.1.1, typescript-eslint 8.57.1 → 8.57.2,
  eslint 10.0.3 → 10.1.0.

### Fixed

- Cache git branch queries in monitor refresh with TTL-based cache (10s) (#222)
- Cache git queries in briefing data collection with session Map cache (#223)
- Skip `runMonitor` TUI tests on Node 18 (CI hang).
- Isolate CLI tests from project-level `.summon` config.
- npm publish CI fixes: `NODE_AUTH_TOKEN`, `--access public`.

### Tests

- 5 new test files: briefing, monitor, ports, snapshot, status.
- ~1,818 new test assertions with mocked git spawns and TUI functions.
- Additional tests for launcher, focus script, CLI dispatch, completions.

## [1.3.0] - 2026-03-20

### Added

- `summon layout list` now renders ASCII box-drawing diagrams showing each command in its actual pane position, replacing the dense key=value dump
- Pre-flight macOS Accessibility permission check before workspace launch — clear error with actionable guidance instead of cryptic osascript failures
- Path traversal guard on Starship preset config paths (defense in depth)
- Trust advisory when `.summon` project files are detected in a directory
- Automated npm publish workflow via GitHub Releases
- Version number shown in `--help` output header

### Changed

- Pane commands now use Ghostty's `initial input` surface config instead of shell-wrapping `set command of cfg` — panes survive command exit (TUI quit drops to a shell prompt), error output is visible, and behavior is consistent across bash, zsh, fish, and ksh
- Accessibility permission check timeout reduced from 5 s to 2 s for faster launch feedback
- Auto-install prompt for missing commands now defaults to No (`[y/N]`) instead of Yes
- All CLI error messages now use consistent `Error:` prefix and usage hints
- Nested workspace abort now exits with code 1 (was 0)

### Fixed

- Shell metacharacter confirmation now covers tree-layout pane commands (previously only checked grid-layout commands)
- Config parser (`readKVFile`) now skips comment lines instead of treating them as malformed keys
- Bash shell completions use a portability fallback for shells without `compopt`, and `freeze`/`export` subcommands now appear in completion results
- Resolved `flatted` prototype pollution vulnerability in dev dependencies
- On-start hook failure message now includes the underlying error; status message writes to stderr
- `summon doctor` exit code 2 message formatting cleaned up
- `--auto-resize` default description consistent between options and config keys sections
- Double space in `summon set editor` reset hint removed

## [1.2.1] - 2026-03-17

### Removed

- `--theme` flag and `theme` config key — Ghostty's AppleScript API does not support per-surface themes (error -10006). Set themes globally in `~/.config/ghostty/config` instead.
- `window-save-state` from `doctor` recommendations — Ghostty restores split layouts but not pane commands, creating stale splits that conflict with summon's layout management.

### Fixed

- `ENV_KEY_RE` extracted to shared constant in `validation.ts` (was duplicated in index.ts and launcher.ts)
- `summon config` now shows effective defaults when no machine config is set

### Changed

- `@internal` JSDoc tags added to all test-only exports for consistency
- `listStarshipPresets()` results are now cached (avoids repeated shell-outs)
- Branch protection on `main` hardened: `enforce_admins` and `dismiss_stale_reviews` enabled

### Tests

- 958 total tests (was 955 in v1.2.0)
- 8 weak `.toBeTruthy()` assertions replaced with `.toBeTypeOf('string')`
- 4 new tests covering tree layout + project CWD merge path
- 3 new tests for starship preset caching
- 6 new tests for `ENV_KEY_RE` validation

## [1.2.0] - 2026-03-16

### Added

- `--theme <name>` flag and `theme` config key — set Ghostty theme per workspace
- `summon doctor --fix` — auto-add missing recommended Ghostty settings (backs up config first)
- `summon freeze <name>` — snapshot current resolved config as a reusable custom layout
- `summon keybindings [--vim]` — generate Ghostty key table config for pane navigation
- Per-pane working directories via `pane.<name>.cwd` config keys in tree layouts
- macOS Accessibility permission detection in setup wizard and doctor
- Shell completions for `doctor --fix` and `keybindings --vim` subcommand flags
- Path traversal hardening: `layoutPath()` validates resolved paths stay within layouts directory
- `isGhosttyInstalled()` shared helper extracted to utils.ts

### Changed

- `summon doctor` now exits code 2 when issues are detected (was 0)
- `summon export` now includes `env.*` keys and adds a generation timestamp
- `summon config` shows removal hint for unknown keys
- `summon set env.<KEY>` now validates env var key format
- Ctrl+C during prompts exits with code 130 (was 0)
- Nested workspace warning: "messy" instead of "too scary"
- btop preset description no longer hard-codes "lazygit"
- `layoutNotFoundOrExit` now includes "Error:" prefix
- `resolveCommand` wrapper removed from launcher.ts (callers use `resolveCommandPath` directly)
- `optsToConfigMap()` and `appendDryRunExtras()` extracted as shared helpers

### Infrastructure

- Added `main` field and `publishConfig` to package.json
- Updated `typescript-eslint` to 8.57.1

### Tests

- 955 total tests (was 930 in v1.1.0)
- New test file: `keybindings.test.ts`
- Coverage improvements: optsToConfigMap, path traversal, parser edge cases, multi-pane layouts

## [1.1.0] - 2026-03-16

### Changed

- Claude CLI is no longer the default editor — setup wizard runs on first launch when no editor is configured, letting users choose any editor (vim, nvim, emacs, copilot, etc.)
- Editor catalog reordered: vim and nano (ship with macOS) listed first, Claude moved to end
- `on-start` commands from CLI flags and machine config are now checked for shell metacharacters (previously only `.summon` project files were checked)
- `layout edit` validates `$EDITOR` environment variable against `SAFE_COMMAND_RE` before use
- `summon open` re-prompts on invalid selection instead of exiting with an error
- `summon set editor ""` (and other command keys) now refuses empty string values
- `ensureCommand` messaging improved: "is not installed" instead of "is required but not installed"
- `resolveCommandAsync` in setup.ts replaced with shared `resolveCommand` from utils.ts

### Fixed

- Flaky test under v8 coverage stabilized with timeout and retry
- Duplicate `SAFE_COMMAND_RE` check removed from launcher.ts `resolveCommand` wrapper

### Tests

- 875 total tests (was 829 in v1.0.0)
- setup.ts coverage: 94.56% → 98.74% statements, 86.42% → 92.38% branches
- launcher.ts branch coverage: 89.50% → 92.50%
- utils.ts branch coverage: 83.33% → 100%

### Infrastructure

- CodeQL now runs on `develop` branch pushes and PRs (was only `main` + weekly)
- `dependency-review.yml` strict mode — vulnerable deps now fail the check
- Standardized `@internal` JSDoc on all 4 test-only exports

## [1.0.0] - 2026-03-16

### Added

- Visual template gallery in layout builder — pick grid shapes from side-by-side mini diagrams instead of specifying column/pane counts numerically
- In-place live preview in layout builder — layout diagram redraws in the same screen region as commands are filled in, using ANSI cursor control
- Arrow-key grid builder — interactive raw-mode builder for custom grid shapes (←→ columns, ↑↓ panes, Tab/Shift+Tab focus, Enter confirm, Esc cancel)
- Command validation with typo detection in layout builder — Levenshtein-distance fuzzy matching suggests closest tool name
- Truncation indicator (`…`) for long commands in layout preview
- Layout name prompt now shows example hint `(e.g., mysetup)`
- `exitWithUsageHint` shared helper for consistent CLI error messaging
- `parsePositiveFloat` validation helper

### Changed

- Custom layout builder no longer forces a mandatory sidebar — total design freedom for workspace layouts
- Grid builder has no column/pane limits — build as many splits as your screen fits
- `detectTools` runs shell lookups in parallel via `Promise.all` for faster wizard startup
- `summon doctor` exits 0 for missing recommendations (reserved exit 1 for actual errors)
- `summon layout show <preset>` gives a helpful message for built-in presets instead of a generic "reserved name" error
- ANSI-aware text centering in layout previews — correctly measures visible width excluding escape codes
- Empty custom shell command in setup wizard now re-prompts instead of accepting
- Standardized "plain shell" terminology throughout setup wizard
- Improved error messages: `summon open` shows valid range, editor failure suggests checking EDITOR env var
- `--auto-resize`/`--no-auto-resize` conflict now uses `console.warn` instead of `console.error`
- Safe error handling: replaced unsafe `(err as Error)` casts with `getErrorMessage()` utility
- Decomposed large functions in launcher.ts and script.ts into focused helpers
- `readKVFile` optimized to single syscall (try/catch instead of existsSync + readFileSync)
- `collectLeaves` result cached in `TreeLayoutPlan` to avoid redundant tree traversals

### Fixed

- `--new-window` with custom/tree layouts on Ghostty 1.3.x — unified new-window creation to use Cmd+N via System Events instead of `make new window` which returns unusable tab-group references

### Tests

- 828 total tests (was 677 in v0.8.0), 97%+ statement coverage, script.ts at 100% branch coverage
- New tests for: centerLabel truncation, visibleLength, async detectTools, parsePositiveFloat, doctor exit codes, layout show error messages, grid builder unlimited columns/panes, tree.ts parser guards, script.ts layout branches, readKVFile error propagation, empty shell rejection

## [0.8.0] - 2026-03-14

### Added

- Custom layout builder with tree DSL for arbitrary Ghostty split configurations (e.g., `editor | shell / logs`)
- Interactive layout builder wizard via `summon layout create <name>` with live grid preview
- Layout CRUD commands: `summon layout create`, `save`, `list`, `show`, `delete`, `edit`
- Shell completions for `layout` subcommand and actions (zsh + bash)
- Custom layout names accepted by `--layout` flag and `summon set layout`
- Nested workspace detection: `SUMMON_WORKSPACE=1` env var set in all panes, warns when launching inside an existing workspace
- No-args invocation now shows full help text instead of terse error

### Fixed

- Ghostty AppleScript `make new window` bug workaround — uses Cmd+N via System Events instead of `make new window` which returns unusable tab-group references
- CLI `--env` key names now validated against `ENV_KEY_RE` — invalid keys (spaces, leading digits) are warned and skipped
- Layout name validation added to `layout show`, `layout delete`, `layout edit` — defense-in-depth against path traversal
- Path traversal guard in `resolveConfig()` — layout names from `.summon` files validated against regex before `isCustomLayout()`

### Changed

- Setup wizard now shows only detected/available tools instead of dimming unavailable ones
- Extracted 9 shared AppleScript generation helpers (`emitAutoResize`, `emitSurfaceConfig`, `emitRootPaneEnvExports`, etc.) reducing ~200 lines of duplication
- Extracted `validateLayoutNameOrExit()` and `layoutNotFoundOrExit()` helpers in CLI entry point
- Removed unreachable dead code in tree DSL parser

### Tests

- 677 total tests (was 523 in v0.7.0), 98.47% statement coverage
- Comprehensive coverage for `runLayoutBuilder`, `findPaneByName`, tree DSL parser, layout completions, env key validation, layout name validation

## [0.7.0] - 2026-03-14

### Added

- Window management flags: `--new-window`, `--fullscreen`, `--maximize`, `--float` for controlling workspace window behavior
- Per-workspace environment variables via `--env KEY=VALUE` (repeatable) and `summon set env.<KEY> <VALUE>`
- Font size override via `--font-size <n>` flag and `font-size` config key
- Pre-launch hook via `--on-start <cmd>` to run a command before workspace creation
- `summon doctor` subcommand to check Ghostty config for recommended settings
- `summon open` subcommand for interactive project selection and launch
- `summon export [path]` subcommand to export resolved config as a `.summon` file
- Environment variables and font size now set via Ghostty's `surface configuration` for automatic propagation to all panes

### Fixed

- Shell-quote env var values in root pane exports to prevent injection (#118)
- `SHELL_META_RE` now catches `${...}` parameter expansion patterns (#119)
- Env var key names validated against `[a-zA-Z_][a-zA-Z0-9_]*` pattern (#120)
- Help text column alignment for config keys and window flags (#121)
- Ambiguous flag hint: suggests `--flag=-value` syntax for values starting with `-` (#122)
- Warning on empty command values in `summon set` (#123)
- `summon doctor` exits with status 1 when issues found (#124)
- Plural mismatch in dry-run output: "1 editor panes" → "1 editor pane" (#125)

### Changed

- Documentation updated: README, user manual, and architecture docs refreshed for all new features, subcommands, and config keys
- Synced with cc-rpi blueprint v1.8.0 (added `/release`, `/update-docs`, `/detach` commands)

## [0.6.2] - 2026-03-14

### Added

- Interactive shell panes now receive a `clear` command after setup, removing the "Last login" message and any `export` commands from view

## [0.6.1] - 2026-03-14

### Fixed

- Starship `STARSHIP_CONFIG` env var injection now works correctly in Ghostty surface configurations. Previously used shell env-prefix syntax (`VAR=val cmd`) which Ghostty's `login`/`exec` mechanism doesn't interpret — now embeds `export STARSHIP_CONFIG=...` inside the login shell's `-lc` argument.

## [0.6.0] - 2026-03-14

### Added

- Per-workspace Starship prompt theming via `starship-preset` config key and `--starship-preset` CLI flag. Each workspace launches with `STARSHIP_CONFIG` pointing to a cached preset TOML, giving projects distinct prompt themes without modifying the global `~/.config/starship.toml`
- Starship preset selector in the setup wizard with true-color palette swatches for the 4 color-rich presets (pastel-powerline, tokyo-night, gruvbox-rainbow, catppuccin-powerline)
- "Random (surprise me!)" option in the Starship preset selector
- Shell tab completion for `--starship-preset` and `summon set starship-preset` with dynamic preset listing
- `COLORTERM` environment variable documentation in README

### Fixed

- Starship preset TOML files now use explicit `0o600` permissions, matching other config files (#97)
- Added "Aborted." message when user declines dangerous command confirmation (#98)

## [0.5.0] - 2026-03-13

### Added

- Pane titles: each pane now displays a human-readable title (`role · command`) via Ghostty 1.3.1's `set_surface_title` action
- Tab title: set to the project directory basename on launch via `set_tab_title`
- Environment Variables section in README and user manual documenting `SHELL` and `NO_COLOR`

### Fixed

- Bash completions now include all short flags (`-h`, `-v`, `-l`, `-e`, `-n`) — previously only `-p` and `-s` were completable (#93)
- Removed unused `printBanner` export from setup module (#94)

### Changed

- Minimum Ghostty version bumped from 1.3.0 to 1.3.1 (required for `set_surface_title` / `set_tab_title`)

## [0.4.1] - 2026-03-13

### Fixed

- `--help` now works on first run — moved help check before the setup wizard gate

### Changed

- Renamed "server" pane to "shell" across entire codebase (code, tests, docs, config keys)
- Consolidated readline boilerplate in `setup.ts` — `numberedSelect`, `confirm`, and `selectToolFromCatalog` now use shared `promptUser()` from `utils.ts`
- Renamed `COMMAND_KEYS` → `DISPLAY_COMMAND_KEYS` in `index.ts` to avoid naming overlap with the security validation Set in `launcher.ts`
- Enabled bundle minification via tsup (52 KB → 33 KB total, 36% reduction)
- Added `"exports"` field to `package.json` for explicit ESM module resolution
- Updated README, user manual, and architecture docs for v0.4.0 features

### Tests

- 381 tests (up from 377) — 4 new tests closing branch coverage gaps
- `script.ts` now at 100% branch coverage (was 97.43%) — covered `hasShell` without `shellCommand` and multi-editor right column without shell
- `setup.ts` coverage improved — covered `printSummary` with `shell="true"` and custom shell commands, non-minimal layout `selectShell()` path

## [0.4.0] - 2026-03-13

### Added

- Interactive setup wizard (`summon setup`) for first-run onboarding — choose layout, editor, sidebar, and shell preferences with numbered selection
- First-run auto-trigger: setup wizard launches automatically when no config file exists (TTY only)
- Tool detection during setup — checks if chosen commands (editor, sidebar, Ghostty) are installed, shows install hints for missing tools
- Shell tab completion for zsh and bash (`summon completions <shell>`)
- Short flags `-p` for `--panes` and `-s` for `--sidebar`
- Brief usage hint on no-argument invocation instead of full help dump
- Security confirmation prompt for `.summon` files containing shell metacharacters
- `SHELL` environment variable validation with safe fallback to `/bin/bash`
- Dry-run output includes layout summary header
- `NO_COLOR` support in setup wizard — respects the `NO_COLOR` environment variable per https://no-color.org/
- Invalid input feedback in setup wizard prompts

### Changed

- Renamed `mtop` layout preset to `btop` to match the actual binary name
- Shell config key description clarified: "Shell pane: true, false, or command"
- Shared `utils.ts` module with `SAFE_COMMAND_RE`, `GHOSTTY_PATHS`, `resolveCommand`, and `promptUser`
- Shared readline prompt helper extracted from launcher and setup
- `parseIntInRange` from `validation.ts` reused in launcher (replaced hand-rolled parseInt)
- `ensureConfig()` creates empty config file instead of hardcoded `editor=claude` — runtime defaults in `layout.ts` still apply
- `isFirstRun()` export in config.ts for checking whether config file exists without creating it
- `executeScript` uses `execFileSync` instead of `execSync` for osascript (defense-in-depth)
- `resolveCommand` in utils.ts validates command names against `SAFE_COMMAND_RE` before shell execution

### Tests

- 377 tests (up from 244 in v0.3.2) — extensive coverage for setup wizard, completions, launcher, utils, and security features
- Setup wizard coverage: non-TTY guard, user-decline loop, display paths, input feedback
- Sidebar-is-falsy branch in script generation covered

## [0.3.2] - 2026-03-13

### Fixed

- Config-launched panes (lazygit, editors, shell) now cd into the project directory before running commands
- Config display no longer treats `"0"` as falsy (#66)
- Removed misleading shell hint for valid single-word commands (#67)
- `summon set` now validates panes, editor-size, layout, and auto-resize values at write time (#68)
- osascript errors now surface their actual message instead of generic fallback (#69)

### Changed

- `command -v` lookup uses `execFileSync` with argument array for defense-in-depth (#71)
- Coverage thresholds raised from 60/55/85/60 to 95/90/95/95 (#72)
- Added `@internal` annotation to `resetConfigCache` for consistency (#74)

## [0.3.1] - 2026-03-13

### Fixed

- Config warnings, validation, homedir handling, editor flag, and resize conflict (#58, #59, #60, #62, #63)
- CLI audit fixes for set truthiness, config display, and layout validation (#43, #44, #45, #46, #51)
- Config hardening: explicit file permissions and getConfig cleanup (#47, #50)
- Empty config values no longer override preset layouts
- Detect Ghostty in `~/Applications` for Homebrew installs
- Exclude subprocess-tested files from v8 coverage (#54)

### Changed

- Cache resolved command paths to avoid duplicate lookups (#61)
- Lazy-load readline in launcher (#48, #52)
- Use `homedir()` for Ghostty path detection
- Updated dev dependencies (#49)

### Added

- Documentation for `.summon` file trust model (#55)

## [0.3.0] - 2026-03-13

### Added

- Auto-resize enabled by default — sidebar auto-resizes to match `editor-size` without needing `--auto-resize` flag
- `--no-auto-resize` flag to opt out of auto-resize (#37)
- Relative path resolution for target argument (#38)
- Per-subcommand `--help` support (#33)
- Context-aware empty-value messages in `summon set` (#40)
- Shared validation constants (`PANES_MIN`, `EDITOR_SIZE_MIN/MAX/DEFAULT`) (#42)

### Fixed

- Shell metacharacter escaping in root pane editor command (#39)
- `--panes` and `--editor-size` validated at parse time (#34)
- `ensureCommand` error message reflects actual config key (#35)
- Dry-run skips Ghostty/command checks for CI compatibility
- Auto-resize repositioned before editor column splits

### Changed

- Config reads cached and command resolution deduplicated (#31, #32)

### Docs

- Publishing guide updated with version placeholders (#41)

## [0.2.0] - 2026-03-13

### Added

- Experimental `--auto-resize` flag to resize sidebar to match editor-size

### Fixed

- Root pane now `cd`s into the project directory before launching editor
- `summon set` rejects unknown config keys with exit 1
- osascript execution failures show user-friendly error message
- Config `writeKV` sanitizes newlines to prevent config file corruption

### Changed

- `ensureConfig` cached to avoid redundant filesystem reads

## [0.1.0] - 2026-03-13

### Added

- CLI entry point with subcommand dispatch (launch, add, remove, list, set, config)
- Config system: machine-level (`~/.config/summon/`) and per-project (`.summon`)
- Layout planner with 5 presets: minimal, full, pair, cli, btop
- AppleScript generator for Ghostty native splits
- Launcher orchestrator with config resolution and command dependency checks
- Auto-install prompts for missing commands (claude, lazygit)
- Ghostty detection (checks `/Applications/Ghostty.app`)
- CLI flags: `--layout`, `--editor`, `--panes`, `--editor-size`, `--sidebar`, `--shell`
- Config resolution order: CLI > project > machine > preset > defaults
- README with layout diagrams, command reference, and config documentation
- Architecture documentation and user manual
- CODE_OF_CONDUCT.md, CONTRIBUTING.md, SECURITY.md
- GitHub issue templates and PR template
- CI pipeline with Node 18/20/22 matrix on macOS
- CodeQL security scanning
- Dependabot for npm and GitHub Actions

[Unreleased]: https://github.com/juan294/summon/compare/v2.4.0...develop
[2.4.0]: https://github.com/juan294/summon/compare/v2.3.13...v2.4.0
[2.3.13]: https://github.com/juan294/summon/compare/v2.3.12...v2.3.13
[2.3.12]: https://github.com/juan294/summon/compare/v2.3.11...v2.3.12
[2.3.11]: https://github.com/juan294/summon/compare/v2.3.10...v2.3.11
[2.3.10]: https://github.com/juan294/summon/compare/v2.3.9...v2.3.10
[2.3.9]: https://github.com/juan294/summon/compare/v2.3.8...v2.3.9
[2.3.8]: https://github.com/juan294/summon/compare/v2.3.7...v2.3.8
[2.3.7]: https://github.com/juan294/summon/compare/v2.3.6...v2.3.7
[2.3.6]: https://github.com/juan294/summon/compare/v2.3.5...v2.3.6
[2.3.5]: https://github.com/juan294/summon/compare/v2.3.4...v2.3.5
[2.3.4]: https://github.com/juan294/summon/compare/v2.3.3...v2.3.4
[2.3.3]: https://github.com/juan294/summon/compare/v2.3.2...v2.3.3
[2.3.2]: https://github.com/juan294/summon/compare/v2.3.1...v2.3.2
[2.3.1]: https://github.com/juan294/summon/compare/v2.3.0...v2.3.1
[2.3.0]: https://github.com/juan294/summon/compare/v2.2.2...v2.3.0
[2.2.2]: https://github.com/juan294/summon/compare/v2.2.1...v2.2.2
[2.2.1]: https://github.com/juan294/summon/compare/v2.2.0...v2.2.1
[2.2.0]: https://github.com/juan294/summon/compare/v2.1.1...v2.2.0
[2.1.1]: https://github.com/juan294/summon/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/juan294/summon/compare/v2.0.1...v2.1.0
[2.0.1]: https://github.com/juan294/summon/compare/v2.0.0...v2.0.1
[2.0.0]: https://github.com/juan294/summon/compare/v1.9.0...v2.0.0
[1.9.0]: https://github.com/juan294/summon/compare/v1.8.0...v1.9.0
[1.8.0]: https://github.com/juan294/summon/compare/v1.7.0...v1.8.0
[1.7.0]: https://github.com/juan294/summon/compare/v1.6.0...v1.7.0
[1.6.0]: https://github.com/juan294/summon/compare/v1.5.2...v1.6.0
[1.5.2]: https://github.com/juan294/summon/compare/v1.5.1...v1.5.2
[1.5.1]: https://github.com/juan294/summon/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/juan294/summon/compare/v1.4.2...v1.5.0
[1.4.2]: https://github.com/juan294/summon/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/juan294/summon/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/juan294/summon/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/juan294/summon/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/juan294/summon/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/juan294/summon/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/juan294/summon/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/juan294/summon/compare/v0.8.0...v1.0.0
[0.8.0]: https://github.com/juan294/summon/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/juan294/summon/compare/v0.6.2...v0.7.0
[0.6.2]: https://github.com/juan294/summon/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/juan294/summon/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/juan294/summon/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/juan294/summon/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/juan294/summon/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/juan294/summon/compare/v0.3.2...v0.4.0
[0.3.2]: https://github.com/juan294/summon/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/juan294/summon/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/juan294/summon/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/juan294/summon/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/juan294/summon/releases/tag/v0.1.0
