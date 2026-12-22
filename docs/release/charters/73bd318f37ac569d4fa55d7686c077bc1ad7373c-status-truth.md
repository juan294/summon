# Exploratory charter for the truth of status reads

Charter ID `status-truth`. Candidate `73bd318f37ac569d4fa55d7686c077bc1ad7373c` (v2.3.11). The charter ran the supplied build in `docs/agents/release-v2.3.11/charter/candidate/`, whose `dist/index.js` has SHA-256 `bc4ec4582c9e079c082ba8b2e43b59be1d80091a33da574d88f5ca38694b7237`. The digest matched at the start (result log line 1), before the teardown, and again after it. All 180 files in `DIST-FILES.sha256` matched at the start and after the teardown. The build was not rebuilt. Baseline `d45f338c28d2c941f45c4d46f75a7aea7c3c270a` (v2.3.10), run from `/opt/homebrew/Cellar/summon/2.3.10/bin/summon`. The Homebrew installation was not changed.

One context that did not write the change ran the charter on macOS (Darwin 27.2.0, arm64) on 22 December 2026, from 05:27 to 05:51 UTC plus reading and reporting time. It used two private Rex 1.0.1 servers (commit `fd6318a`, API revision 31), A and B, each with its own socket, state directory and config file (lines 10 and 11). Every `summon` process and every driver `rex` client call ran under `sandbox-exec` with a profile that denies the owner's live Rex socket directory, `~/.config/summon`, `~/.config/rex`, `/usr/bin/open`, `/usr/bin/osascript`, Ghostty and the Rex apps. Line 12 holds the proof: `open` and `osascript` could not start, the live socket refused with status 4, and the owner's config was unreadable. Node 24 was the default, and Node 22.12.0 was used where stated.

**Wrong and late answers are simulated.** A shim in front of the real `rex` CLI logged each call and could make the n-th list, combined read or `session.view` empty, partial, malformed, failed, 6 seconds late or 13 seconds late (past the deadline), or hold it until the driver released it. No real Rex server gave a wrong answer in this charter. The silent server was a real one, stopped with SIGSTOP and continued with SIGCONT.

**Rows.** The seed launched 60 workspaces, 56 on A and 4 on B, without a failure (line 13). Rows past the live ones, launches that ended before they had a session, and Ghostty rows are synthetic files. Ghostty never ran.

**Void lines.** Lines 14 and 15 are void for project p002: `clean p002` with every view forged empty closed that private session, which the documented rule allows for two empty views. They were repeated as lines 17 and 18. Lines 40 to 42 are void because a real session of the same project existed at the same time. They were repeated as lines 44 to 46.

Every claim below was reproduced in this charter unless it is marked INFERRED.

## Risk hypothesis

The new second listing could be missing on one path, so that one wrong answer still ends a live launch. It could also be too careful, so that a session that is gone never ends, or ends twice. `ports` and `briefing` now use the combined read and could show other rows, ports, states or notes than 2.3.10. The removal of launches without a session could leave a wrong row behind, and a dry run could forecast something else than the real run does. The new messages for status files could give advice that does not work. The wider name column could break the table, and the title limit could count characters in another way than Rex.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.11/charter/status-truth/results-v2311b1.jsonl).

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | FAIL | The second read wrote nothing in both versions after `ports`, `briefing`, `status --once`, `open --dry-run` and `inspect` (lines 77 to 81), and the end of a launch was written once (lines 19 to 29). F3: `ports` counts a launch that the same read removed, and the second `ports` gives another count (line 46). F4: when `ports` or `briefing` runs first, no later command says that the files were removed (lines 77 and 78). |
| 2 | Edit after every error | FAIL | The advice for a damaged, unreadable or piped record (`run summon '<dir>'`) and for a directory in its place (move it away) worked when followed (lines 61 to 67). F5: with a file in the place of the status directory, six commands give advice that cannot work (lines 57 and 69). |
| 3 | Interrupt mid-flow | PASS | SIGINT and SIGTERM during `ports`, `briefing`, `status --once` and `clean` ended the process within 3 ms, wrote no file, left no lock or `.tmp`, and the next read gave the right states (lines 84 to 91). The signals went to the process group, not through a terminal key. |
| 4 | Use a second session or role | PASS | Sessions killed by another actor between the list and the view, or between two lists, read `stopped` and ended at once in 2.3.11 (lines 19 to 28). Six readers at the same time on one home all exited 0, gave the gone session one end, kept the live launches, and left valid JSON and no lock (line 82; 2.3.10 in line 83). The open dashboard showed a session killed after 4 seconds as `stopped` (line 74). |
| 5 | Switch locale and viewport/device | FAIL | On Node 22.12.0 with bash and `LANG=C`, `status --once`, `ports` and `briefing` were equal to Node 24 (lines 92 to 94). F8: at 40 columns and below, each row of `status --once` is wider than the terminal (line 73). |
| 6 | Compare copy with outcome | FAIL | F1, F2, F4, F5, F6, F7 and F9 are differences between the text and the result. The entries for the second answer from the session list, the closed session, the title limit, long names and a directory in the place of a record matched (lines 17 to 29, 48, 49, 66, 67, 72 and 73). |
| 7 | Read back downstream state | PASS | 2,382 JSON records and manifests were read back. Every one that parsed had `version` 1, the key sets were the expected ones, and a search for token and secret names found nothing (line 103). The files that did not parse are the ones this charter damaged on purpose. Four `.pane.editor.tmp` files were left, two for each version: the driver had killed those sessions while their first shell started. The next `status --once` removed all four (line 104). Dry runs wrote nothing (lines 18, 26, 29, 44 to 46, 96 and 97). |
| 8 | Ask "should this exist?" | PASS | The second listing is needed: with one empty or partial first list, 2.3.10 ended live launches and 2.3.11 did not (lines 17 and 18). The combined read in `ports` and `briefing` is useful: 526 ms against 613 ms and 443 ms against 524 ms with 4 workspaces, and about 2.4 s against 4.6 s with 70 rows, on a loaded Mac (lines 33 and 35). The removal of launches without a session replaces a note that never went away in 2.3.10 (line 44). |

### Further results for the scope

**One wrong list never ended a live launch in 2.3.11.** This holds for an empty, partial, malformed, failed or 6 seconds late first list, and for an empty first list followed by a malformed, failed or late second one, with the combined read working, failing, malformed or saying that the session is absent (line 17: 126 runs per version; line 18: 288 runs per version). A list that passes the deadline gave `unknown` and ended nothing (line 30). The dashboard kept its live rows with every other list empty and with partial lists (lines 75 and 76). `list` and `open --dry-run` wrote nothing. Two lists in a row that lack a live session still end its launch, as the changelog and the comment at `sessionState` in `src/backends/rex/status.ts` say. The next read then shows the workspace as `active` again (line 30).

**A session that is really gone ended once**, at once with good lists, and on the next read when a list was malformed or failed (line 29).

**`ports` and `briefing` equalled 2.3.10** in normalized output, exit code and written files with 1, 2, 4 and 70 workspaces, with active, partial, restored, stopped and unknown rows on two servers, with each call 1.5 s slower, with a failing combined read and with server B silent (lines 31 to 39). A silent server cost about 0.8 s more, as the changelog says. A live and a stopped synthetic Ghostty row were equal too (lines 98 and 101).

**The row after the only launch was removed** reads `stopped` in `status`, `briefing`, `open` and the dashboard, `ports` has no note for it, and `list` does not change (lines 44, 45 and 74). `open <project>` then launches, and its dry run forecasts that launch (line 99), apart from the note in F4.

**Titles.** Rex counts code points and so does Summon. 128 letters, emoji, CJK characters and 64 letters with a combining mark (128 code points) were accepted and read back exactly, for a tab and for a pane. 129 letters, emoji or CJK characters, and 130 code points with combining marks, were refused with exit 2 and the title did not change (line 72).

**Long names.** With 80 columns the name column has 38 characters and with 200 columns all names were complete, a 64-character name included. Names were cut only when the terminal was too narrow for them beside the detail column, which keeps 16 columns by design (comment at `printStatusOnce` in `src/monitor.ts`). A reason that is cut is printed in full below its row (line 73).

## Findings

**F1. S3. One `session.view` answer without the panes ends a live launch.** Also in 2.3.10, not a regression. The new rule covers the session list only. One view that has no windows, has layers without blocks, or holds only other blocks makes `status`, `inspect` and `ports` show the running workspace as `stopped`, write `endedAt` and remove its `.pid` and `.active` files. Later reads show it as `restored` and advise `run summon <project> to restart its commands`, although its commands still run. In 2.3.11 this happens when one workspace is read alone or when the combined read does not answer for it. With several workspaces and a working combined read, one such view did no harm. Reproduce: with one recorded workspace, answer the first `session.view` of a live session with an empty `windows` array, run `summon status --once`, then run it again without the fault. Evidence: lines 17, 18 and 30; `stateFromView` in `src/backends/rex/status.ts:315` at the candidate. The answer was forged and was never seen from a real server. Workaround: none that restores the markers was tested. The session itself keeps running and can be opened in Rex.

**F2. S4. The notes name a command that fails.** Also in 2.3.10. The note `earlier launch <id> of <project> never confirmed its session; summon clean --orphans names it` leaves out the project. `summon clean --orphans` as printed exits 1 with the usage error. Evidence: lines 44, 46 and 47; `src/backends/rex/launch.ts:191`, and the same words in `src/backends/rex/relaunch.ts:177`, `:232` and `:311` and `src/backends/rex/workspace.ts:175`. Workaround: `summon clean <project> --orphans`, which works (line 46).

**F3. S4. A read still lists a launch that it just removed.** New in 2.3.11, because the removal is new. With one old launch without a session and one fresh one, the first `ports` removes the old one and still prints `live ports incomplete for p070 ×2 (unverified launch)`. The next `ports` prints it without the count. `ports --json` and the dashboard's status read hold the extra row too. Evidence: lines 46 and 95 (two rows, one manifest left). Cause: `unverifiedLaunchRows` in `src/status.ts:183` uses the manifests that it listed before the removal. INFERRED: a read of one project takes the earliest launch and can therefore describe the removed one. Workaround: run the command again.

**F4. S4. `summon open <project>`, `ports` and `briefing` remove the files of an earlier launch without saying so, and the dry run of `open` forecasts a note that the real run does not print.** New in 2.3.11 for the removal. `open p075 --dry-run` prints `a real run reports: removed the files of earlier launch ...`. The real `open p075` removes the files and prints no such note, and the next `status --once` does not print it either. `summon p073` and `status --once` do print it. The same commands also drop the older note `workspace ended outside Summon; snapshot skipped`, which is so in 2.3.10 too. Evidence: lines 22, 25, 44, 45, 77, 78, 96 and 99. `docs/rex.md:97` says that the forecast notes are those of a real run. Workaround: none is needed for the state, only the information is lost.

**F5. S4. With something wrong in the place of the status directory, some commands give advice that cannot work, or forecast a launch that fails.** Also in 2.3.10, but the 2.3.11 changelog says that this case now gives a message that says what to move. With a regular file there, `status`, `ports`, `briefing` and the real launch give the new message, and that advice works. `open --dry-run`, `inspect`, `focus`, `title`, `clean` and `clean --orphans` still say `record unreadable; run summon '<dir>' to replace it`, and that command exits 1. `summon <project> --dry-run` prints a launch with exit 0, but the real run refuses with exit 1. `doctor` shows a raw `ENOTDIR`. With a symbolic link to a missing directory there, all reads act as if nothing was recorded, both dry runs print a launch, and the real run fails with a raw `ENOENT ... mkdir`. Evidence: lines 57, 58, 69 and 70. Workaround: move the file or the link away.

**F6. S4. With an unreadable status directory (mode 000), six commands now fail with a raw system error.** Regression against 2.3.10. `open --dry-run`, `inspect`, `focus`, `title`, `clean` and `clean --orphans` exit 1 with `EACCES: permission denied, stat '.../status/p011.json'`. 2.3.10 gave `could not be verified: record unreadable` with exit 2 (exit 0 and a note for `clean --orphans`). Its advice did not work either. `status`, `ports` and `briefing` give a raw `EACCES ... scandir` in both versions. Evidence: lines 59 and 71; `recordDirectoryInTheWay` in `src/status-record.ts:239` calls `statSync`, which throws here. Workaround: give the directory its permissions back, after which all commands worked.

**F7. S4. A named pipe or a symbolic link to a directory in the place of a record reads as `stopped`.** Also in 2.3.10. When the project has no launch files, `status --once` shows it as `stopped` without a reason, while `open --dry-run` refuses because the record is unreadable. The changelog promises `unknown` for a directory, and that is right for a real directory (line 67). When the project has launch files, `ports` and `briefing` say only `unverified launch`, without the advice. Evidence: lines 53, 56, 65 and 68; `scanStatusDir` in `src/status.ts:210` lists only files and directories. Workaround: for a pipe, run `summon '<dir>'`; for the link, move it away. Both worked.

**F8. S4. `summon status --once` rows are wider than a terminal of 40 columns.** Also in 2.3.10. Each row has at least 42 characters, two or more of them trailing spaces, so at 40 columns and below each row wraps. The dashboard prints a message below 60 columns, but `status --once` does not. Evidence: line 73 (all rows are 42 wide at 40 columns in both versions; at 55 columns they fit). Workaround: widen the terminal.

**F9. S4. `summon title --set "   "` reports success and leaves no title.** Also in 2.3.10. Summon refuses an empty title and points to `--reset`, but accepts one of spaces only with exit 0. Rex trims it, and the title then reads `Window b886e141` for a tab or `Block 122411d3` for a pane. Evidence: line 72. Workaround: `summon title <project> --reset`, which brought the name back.

### Seen and not a defect

- A title of 128 characters plus one trailing space is refused in 2.3.11 and was accepted in 2.3.10, because Rex trims it. The changelog states the limit of 128 characters, and the typed text has 129.
- With one old and one fresh launch, `open` refuses in the dry run and in the real run. The five-minute rule in `docs/rex.md:180` keeps the fresh one.
- `inspect` and `focus` on a project whose only launch is unverified name the full command `summon clean <project> --orphans` (line 46).

## Skipped high-risk areas

- No real Rex server gave a wrong, partial or malformed answer. F1 rests on forged answers.
- `summon <project>` on a running workspace that F1 made look `restored` was not run. INFERRED: it can type a restart line into panes whose commands still run.
- No Rex app was connected, so a successful `focus`, `open` or switch to a running workspace was not seen.
- Ghostty was not started. Its rows were synthetic.
- The Mac was not put to sleep and the clock was not changed.
- Ctrl-C through a terminal was not tested in this charter. The signals were sent to the process group.
- The dashboard was tested at 100 columns with Node 24 and zsh only. F5, F6 and F7 were not tested in the dashboard.

## Fixtures and cleanup

Both servers were stopped by `rex server stop` after a check of their PID, socket and directory identity (lines 105 and 106). The teardown removed only the eight directories below and wrote [cleanup-v2311b1.json](../../agents/release-v2.3.11/charter/status-truth/cleanup-v2311b1.json) (line 107). A separate readback at 05:51 UTC found no path `/private/tmp/summon-rel-v2311b1*`, no process with that name in its command line, and neither PID 61171 nor PID 61189.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v2311b1-1` | Private Rex server A (PID 61171), projects, source home | Server stopped, directory removed |
| `summon-rel-v2311b1-2` | Private Rex server B (PID 61189) | Server stopped, directory removed |
| `summon-rel-v2311b1-3` | Home copies for 2.3.11 | Removed |
| `summon-rel-v2311b1-4` | Home copies for 2.3.10 | Removed |
| `summon-rel-v2311b1-5` | Homes of the status file and title cases | Removed |
| `summon-rel-v2311b1-6` | `rex` shims | Removed |
| `summon-rel-v2311b1-7` | Seed homes | Removed |
| `summon-rel-v2311b1-8` | Dashboard homes | Removed |

## Charter decision

**BLOCKED pending owner disposition** of F1 (S3) and F2 to F9 (S4). No S1 or S2 was found. The main promise holds: one wrong session list never ended a live launch, a session that is gone ends once, and `ports` and `briefing` give the results of 2.3.10. F3, F6 and the removal part of F4 are new in 2.3.11. F1, F2, F5, F7, F8 and F9 also exist in 2.3.10.
