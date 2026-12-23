# Exploratory charter for interrupted, restored and never-created Rex launches

Charter ID `launch-recovery`. Candidate `73bd318f37ac569d4fa55d7686c077bc1ad7373c` (v2.3.11, a local release commit that is to be merged to `main` with the same tree). The charter ran the supplied build in `docs/agents/release-v2.3.11/charter/candidate/`, whose `dist/index.js` has SHA-256 `bc4ec4582c9e079c082ba8b2e43b59be1d80091a33da574d88f5ca38694b7237`. All 180 files in `DIST-FILES.sha256` matched at the start and at the end (result log lines 1 and 229). The build was not rebuilt. Baseline `d45f338c28d2c941f45c4d46f75a7aea7c3c270a` (v2.3.10), run from `/opt/homebrew/Cellar/summon/2.3.10/bin/summon`, which reports 2.3.10 (line 1). The Homebrew installation was not changed.

One fresh context, which did not write the change, ran the charter on macOS (Darwin 27.2.0, arm64) on 22 December 2026, from 05:28 to 05:44 UTC, plus reading and reporting time. It used two private Rex 1.0.1 servers (commit `fd6318a`, API revision 31): server A without restore, and server B with `--restore=true`, which was stopped and started again six times (lines 5, 6, 85, 104, 190, 199, 212 and 213). Every `summon` process and every `rex` client call of the drivers ran under `sandbox-exec` with a profile that denies the owner's live Rex socket directory, `~/.config/summon`, `~/.config/rex`, `/usr/bin/open`, `/usr/bin/osascript`, Ghostty and the Rex apps. A proof run showed that `osascript` and `open` cannot start (status 71), that `~/.config/summon` cannot be listed, and that the same deny rule form refuses the private socket (line 7). The driver did not try the owner's live socket. The two Rex servers ran without the sandbox, as the brief requires. The drivers started from an empty environment. Panes ran with `env.HOME` set to a fixture home. The project overlay `.rpi/project/rpi-explore-release.md` was read completely; it declares no overrides. Summon ran on Node 24, and on Node 22.12.0 with `LANG=C` and bash where stated.

**Interrupts and Rex faults are placed with a shim.** A script in front of the real `rex` CLI logged each call. It could hold a call before the request went to Rex or after the answer came back, delay it, fail it, or change the session list (empty, or without one label). "Ctrl+C" below means SIGINT to the process group of the command, which is what a terminal sends. No Rex app was connected, so a switch prints "could not be shown" and exits 0.

Every claim below was reproduced in this charter unless it is marked as inferred.

## Risk hypothesis

The new removal of launches without a session (`neverCreated`, `src/backends/rex/launch.ts:589`) could remove the files of a launch whose session exists or whose launcher still lives, so that the session can never be adopted. The new wait (`awaitInterruptedLaunch`, `src/backends/rex/launch.ts:612`) could miss a session and let a repeat open a second one, wait longer than five seconds, wait for nothing, or say so more than once or not at all. A restart of a restored session could report a result that the panes do not have. The new refusal for a directory in the place of a status file could come after a session exists, or refuse a launch that works. A real run and its dry run could disagree.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.11/charter/launch-recovery/results-v2311a1.jsonl).

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | After an interrupt the same command ran at once, after 10 s, with `--new-window`, and twice at the same time. All 36 cases of 2.3.11 had the expected number of sessions: one, or two when `--new-window` followed a session that existed (lines 9 to 44). Three first launches at once gave one session (line 186), and three restarts of a restored workspace at once gave one restart (line 195). |
| 2 | Edit after every error | PASS | After a rejected `session.create` no file stayed, and the next launch worked (line 182). After the directory in the place of the status file was removed, the launch worked (line 125). After Ctrl+C in a root pane with an open quote, the restart worked and removed the files of the first attempt (line 102). After a refused root line the retry worked (line 97). |
| 3 | Interrupt mid-flow | FAIL | F3 and F7. Interrupted first launches were adopted: 12 cases each with the interrupt before `session.create` was sent, while it was under way, and after its answer (lines 9 to 44), six while the pane files were awaited (lines 176 to 179, 183 and 184), one during the wait itself (line 60), and 60 at a random moment between 60 and 316 ms without a shim, all with one session at the end (line 132; the same sweep gave two sessions in 15 of 60 runs with 2.3.10, line 137). An interrupted restart of a restored session is not protected in the same way (F3). |
| 4 | Use a second session or role | PASS | A second launch waited for the first and switched to it (lines 109 to 117). A plain launch during a live or stopped `--new-window` launch left its lock in place (line 118). Three status reads at once removed one dead launch without an error (line 166). A launcher that was stopped with SIGSTOP for more than five minutes, and whose lock a second launch took, created no session when it continued (line 220). |
| 5 | Switch locale and viewport/device | PASS | On Node 22.12.0 with `LANG=C` and bash: the interrupted launch was adopted once by two repeats, and the directory refusal was the same (line 224); the lock wait line appeared once in a 60-column terminal (line 117). In a 30-column terminal with `NO_COLOR` the wait line is cut to `Summoning slow-ptynarrow… …` (line 50), which `src/ui/progress.ts` documents as deliberate. |
| 6 | Compare copy with outcome | FAIL | F1 (the last line of a restart without its closed panes), F4 (the dry run after an interrupt) and F5 (`docs/rex.md` about the wait line). The other sentences of the `[2.3.11]` entry in this scope matched: see the results by item below. |
| 7 | Read back downstream state | FAIL | F2: a symbolic link in the place of the status file is refused as a directory, while `summon status` shows the workspace as stopped (lines 133 and 135). The rest was in order: 236 fixture homes held 588 JSON files, all parsed and all had `version` 1. One `.tmp` file belonged to a pane of 2.3.10 that was still starting. Of the seven locks left, three came from 2.3.10 launchers and one from the 2.3.10 dead-lock case below; the others are of launchers that this charter killed and whose project was not launched again (line 225). |
| 8 | Ask "should this exist?" | FAIL | F6: the wait also runs for a session that is older than the interrupted launch and so cannot be its own. The removal itself is well bounded: it needs five minutes, no root pane file, no live launcher, and two lists in a row that hold sessions and none that may belong to the launch. |

Results by item of the brief:

- **Removal (item 1).** Kept, as it must be, after more than five minutes: a launch whose session exists under the same label, under a new label, and under the same label in capitals, on `summon status --once` and `summon clean --orphans`, also with `REX_SERVER` naming another server (lines 139 to 141); a launch whose launcher is stopped with SIGSTOP and holds an expired lock, with no other session created near it (line 219; it then continued and finished its launch); a launch whose server lists no session (lines 157 and 167); and a launch with a date in the future or one that cannot be read (line 187). With a live session, one false list was not enough: seven sequences of a list without the session, an empty list, a failed list and a timeout, each on `status` and `clean`, kept the files (line 218). Removed, as intended: launches killed or interrupted before `session.create` (lines 161, 165, 166, 168 to 170 and 221), also when the project directory is gone. `open --dry-run` and a launch dry run removed nothing, and the launch dry run announced the removal (lines 161 and 170).
- **The limit of the removal.** When Rex left the live session out of two lists in a row that held other sessions, the files were removed while the session lived (line 154). This is the documented rule ("two listings in a row", `docs/rex.md` line 180, and the comment on `neverCreated`). It needs two wrong answers from Rex and a root pane that wrote no file for five minutes.
- **A session of another project created within 60 s** keeps the files and the note while it lives (lines 142 to 149). This is documented ("by name or by creation time", `docs/user-manual.md` line 453).
- **The wait (item 2).** It was announced once in a color terminal, with `NO_COLOR`, and in a 30-column terminal (lines 49 to 51). The longest launches that waited took 5.3 to 5.6 s in all (lines 62, 64 and 163), and 8.0 s with every `rex` call 0.4 s slower, of which the wait was 5 s (line 63). There was no wait when no session existed (line 56) and none for a pane file with a blank first line, where Rex was asked once for the block (line 58).
- **A root pane that needs more than five seconds** still gives a second session, and the next status read names it with its `rex kill` command (line 64). The limit of five seconds is documented in the `[2.3.11]` entry and in the comment on `awaitInterruptedLaunch`.
- **Restart (item 3).** The last line named the pane when its line was refused (one pane: line 89; two panes: line 88) and when the record lacks the pane (line 91). A pane that runs a program was left and is not named there, as the code comment says. A pane without a command is not named as missing (line 93). Refusals carried no `SUMMON_DEBUG` hint: a root pane that runs a program, a root line that Rex refused, an unknown answer, no receipt within 8 s, and another root pane (lines 94 to 97, 102 and 106).
- **The `rm` command (item 3).** With a home path that holds spaces, a single quote, a double quote, `$(...)` and backquotes, and a project path of the same kind, the command named exactly the seven files of that launch, removed them in bash, kept the files of the record, and ran nothing from the path (line 198; an earlier case with a quote and a space: line 108). 2.3.10 sent the user back to `summon status` (field `clean2310` of line 108).
- **Locks (item 4).** After a switch the dead lock was gone and `summon doctor` passed (line 114); 2.3.10 left it and `doctor` failed (line 119). The wait line for another launch appeared once in a color terminal, with `NO_COLOR`, with `SUMMON_NO_SPINNER` and with `FORCE_COLOR=0`, and not through a pipe (lines 109 to 112 and 115), which `src/ui/progress.ts` documents. 2.3.10 printed nothing with `NO_COLOR` (line 116).
- **Directory in the place of the status file (item 5).** Real run and dry run refused with exit 2 and the same reason, before `on-start` and before any session, for an empty directory, a directory with a file, `--new-window`, a terminal, and a project with an earlier live launch (lines 121 to 123, 126 and 131). 2.3.10 created the session and then could not save the status (line 127).

## Findings

**F1. S4. A restored workspace whose pane was closed is reported as restarted in full.** The `[2.3.11]` entry says that the last line names the panes that "the session lacks". It does so only for a pane that the record lacks. Same output in 2.3.10, so the fix is incomplete; it is not a regression.

- Reproduction: launch a layout with three panes, restart the Rex server with `--restore=true`, close one or two side panes in Rex, run `summon <project>`.
- Result: `note: left as is: side (its program could not be read), logs (its program could not be read)`, then `✓ Workspace [closedsh] restarted in its restored Rex session.` Both blocks no longer exist (line 197; one pane: line 105; 2.3.10: line 107). The note says that the pane was left, although it is gone.
- The same `✓` line appears when the pane exists at a shell prompt but Rex could not report its program once; that pane did not restart (line 100).
- Cause in the source: a block that cannot be read becomes a pane "left as is" (`src/backends/rex/relaunch.ts:57` and `:131`), and `notRestarted` leaves such panes out (`:267`).
- Workaround: read the note, or run `summon <project> --new-window`.

**F2. S3. Regression. A symbolic link in the place of the status file stops the launch, although Summon can save the status.** 2.3.10 launched and replaced the link with the record.

- Reproduction: make `~/.config/summon/status/<project>.json` a symbolic link to a directory, or to itself, then run `summon <project>`.
- Result for a link to a directory: `<path> is a directory, so the status of [<project>] cannot be saved. Move it away, then retry.` with exit 2 (line 133). The path is a link, not a directory, and the status can be saved: 2.3.10 launched, recorded the workspace and showed it as active (line 134). `summon status` of 2.3.11 shows this workspace as stopped, not as unknown with the reason.
- Result for a link to itself: `ELOOP: too many symbolic links encountered, stat '<path>'` with the hint about `SUMMON_DEBUG` and exit 1 (line 135); 2.3.10 launched (line 136). The dry run gives the same error (line 128). A link to a missing file still works (line 129).
- Cause in the source: `recordDirectoryInTheWay` follows the link (`statSync`, `src/status-record.ts:239`), while the write replaces the link itself.
- Workaround: remove the link.

**F3. S3. After Ctrl+C on the restart of a restored workspace, the same command can type a second restart line into the root pane, where the pane's program receives it.** Exists in 2.3.10 too.

- Reproduction: restore a workspace whose root shell needs some seconds to start (here `.zshrc` was busy for 7 s). Run `summon <project>`, press Ctrl+C after the root line was sent, and run `summon <project>` again at once.
- Result: three of three interrupted cases (2.3.11: lines 216 and 217; 2.3.10: line 215). The second command types its line behind the first one. The first line then starts the root pane's command, and that command receives the second line as input, ending in Enter: `[ -r '….setup.editor' ] && . '….setup.editor'`. With an editor or an agent in the root pane, this is text typed into it. The second command fails after 8 s with the advice about a continuation prompt. The side pane does not restart, and the second attempt leaves a manifest and setup files that each status read reports as `never confirmed its session`.
- It also happened twice without a slow `.zshrc`, when many panes started after the server restart (lines 202 to 204).
- A related result in the same window: right after the interrupt, one of the repeats was refused with `its root pane runs chmod. Close that program and retry`, because it read the pane while the restart line was running (line 191, one case).
- Cause in the source: the new wait leaves out restarts (`manifest.restarts === undefined`, `src/backends/rex/launch.ts:621`), and nothing else looks for a restart line that was sent and has not run yet.
- Workaround: wait until the root pane shows its prompt before the command is repeated, or use `--new-window`.

**F4. S4. A dry run right after an interrupted launch previews a new session, while the real run waits and switches to the first one.** New in 2.3.11: in 2.3.10 both created a session (line 222).

- Reproduction: Ctrl+C after `session.create`, with a root pane that needs 2.5 s to start; then `summon <project> --dry-run` and `summon <project>`.
- Result: the dry run printed the `session.create` request and `a real run reports: earlier launch … never confirmed its session`. The real run then waited 2.7 s, adopted the launch, switched to it and created nothing (line 138; first seen in line 59). For the launch lock the dry run does say that a real run waits (line 113), and `docs/rex.md` line 97 says that the dry run takes the decision of a real launch.
- Cause in the source: the dry run returns before the wait and has no note for it (`src/backends/rex/backend.ts:337`).
- Workaround: repeat the dry run when the panes have started.

**F5. S4. `docs/rex.md` contradicts itself and the program about the wait line.** Line 85 still says that `waiting for another launch of <project>` is not shown with `NO_COLOR`, `FORCE_COLOR=0` or `SUMMON_NO_SPINNER`. Line 35 of the same file and the `[2.3.11]` entry say that it is shown as a plain line, and it is (lines 109 to 111). The text was true for 2.3.10 and became wrong in 2.3.11. Workaround: none needed.

**F6. S4. The new wait also runs for a session that cannot belong to the interrupted launch.** New in 2.3.11.

- Reproduction: create a Rex session with the project's name outside Summon, wait 62 s, interrupt a launch before `session.create`, and run the command again.
- Result: `waiting for its interrupted launch`, then a launch after 5.6 s, and the next command within 30 s waited five seconds again (line 163; with a session created just before: line 62). The session was 62 s older than the interrupted launch. A Rex session ID holds its creation time, and `neverCreated` already uses it for this purpose; the wait compares only the name (`src/backends/rex/launch.ts:625`).
- The comment on `awaitInterruptedLaunch` describes the rule by name, but the brief asks for no wait when there is nothing to wait for, so it is reported.
- Workaround: none needed; the launch goes on after five seconds.

**F7. S4. A launcher ended with SIGKILL while its `rex` call has not reached the server yet still gives two sessions.** Exists in 2.3.10 too (line 223).

- Reproduction: hold the `rex` CLI before it sends `session.create`, end only the `summon` process with SIGKILL, run the command again, then let the `rex` process go on.
- Result: the repeat found no session, did not wait and created one; the left-over `rex` process then created a second one. The next status read names the extra session and its `rex kill` command (line 120).
- This needs `kill -9` on the launcher alone and a `rex` call that is still under way 1.5 s later. Ctrl+C and SIGTERM do not cause it (lines 9 to 19): Ctrl+C ends the `rex` process as well, and SIGTERM takes effect when the call returns.
- Workaround: the `rex kill` command that `summon status` prints.

## Skipped high-risk areas

No item of the brief was skipped. These limits apply:

- No Rex app was connected, so the show step after an adoption, a switch or a restart was not seen in an app. The launcher tab (D1) was not tested.
- A slow or wrong Rex server was simulated by the shim in front of the CLI, not by a server under load.
- A launcher and its `rex` call that are both suspended (Ctrl+Z) before the request is sent, and continued after more than five minutes, were not tested. It is inferred from the time limits of both processes that the call then fails. The launcher that is suspended between its calls was tested (lines 219 and 220).
- A session created more than 60 s after the manifest of its launch was not produced. Its label still protects it (line 139 shows the label rule); a session that is both late and renamed would not be protected (inferred from the source).
- In lines 142 to 149 and 155 to 162 the files stayed because sessions of this charter were created within 60 s or had the same name. Lines 165 to 171 and 218 to 221 repeat those cases without them.
- Fish as the login shell and the Ghostty backend were not tested.

Harness notes. The shim counts matching calls over the whole life of its control file, so in lines 154 and 171 some "first" and "second" faults fell on other calls than their names say; line 218 repeats them with a new counter for each case. In lines 92 and 90 the command that should close a pane was wrong, so no pane was closed; lines 105 and 107 repeat them. In line 96 the simulated failure had an exit status that Summon reads as "nothing was sent" although the line had arrived; line 106 repeats it with a timeout. In lines 86 and 87 the root shells needed more than 8 s after the server restart; line 103 shows that the next status read adopted the restart. Lines 208 to 212 are a driver error and a server restart without a case.

## Fixtures and cleanup

The three fixtures were recorded before they were created (lines 2 to 4). Each server was recorded with its path, inode, socket inode and PID. The processes stopped with SIGSTOP were continued with SIGCONT and ended by themselves (lines 151, 152, 219 and 220), except two of the first preparation (PIDs 59701 and 59915), which were ended with SIGKILL by PID. No process was stopped by a name pattern.

The teardown checked the root inode, the socket inode and the command line of each server, ran `rex server stop` on its private socket, and saw both processes exit without force (lines 226 and 227). It then removed the three directories and wrote the receipt `cleanup-v2311a1.json` (line 228). The only process that the receipt lists is the shell that ran the teardown. A separate readback after it found no path that starts with `/private/tmp/summon-rel-v2311a1`, no process whose command line names such a path or a driver of this charter, and none of the recorded server or launcher PIDs. Pane processes of that time that still ran belong to the fixtures of charter run `v2311b1` and were not touched.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v2311a1-1` | Private server A, all fixture homes and projects | Removed, server stopped |
| `summon-rel-v2311a1-2` | Private server B with restore | Removed, server stopped |
| `summon-rel-v2311a1-3` | `rex` shim and its control files | Removed |

## Charter decision

**BLOCKED pending owner disposition.** The two high risks of this release did not occur. No launch with a live launcher or a session that Rex lists lost its files, and no repeat after Ctrl+C, SIGTERM or SIGKILL opened a second session within the documented five seconds, apart from F7. There is no S1 or S2 finding. Open are two S3 findings (F2, a regression against 2.3.10, and F3, which 2.3.10 has too) and five S4 findings (F1, F4, F5, F6 and F7; F4, F5 and F6 are new in 2.3.11). The workflow requires a repair or the owner's acceptance of each ID, with its severity and reason in the release notes, before release.
