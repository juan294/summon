# Notes: restart a restored Rex workspace whose root program Rex resumed

Plan: `docs/plans/2026-12-23-rex-resumed-root-restart.md`. Approved by the owner on 2026-12-23 with the `on-stop` note, for local implementation in a separate worktree. No push, PR, tag or release is authorized.

- Branch `fix/rex-resumed-root` in a separate worktree, base `develop` `76e41c8`.
- Logs (gitignored): `logs/rex-resumed-root/`.

## Deviations

1. **Launcher and backend port (files outside the plan's list).** The launcher prints `on-stop will run on workspace exit` before every launch. That contradicts the approved note. `TerminalBackend` got an optional `onStopRuns()`, and the launcher prints the generic notice only when the answer is not `false`. Ghostty does not implement it and keeps its notice.
2. **File modes.** The launch files that Summon writes for a resumed root use the existing private writer (mode 0600 in a 0700 directory), not the mode the shell bootstrap leaves. Only Summon and the shells of the same user read them.
3. **Root by flag, not by position.** The relaunch code took the first typed pane as the root. With a resumed root no typed pane is the root, so each entry carries `isRoot`.
4. **`restartRoot` is a function of its own.** The typed-line steps for a root at its shell moved there unchanged, so the two ways to start the root stand next to each other.
5. **The root is read again before the manifest is written, for every restart.** The plan read it between the setup files and the typed line. An interrupt there blocked the retries for 30 seconds (finding 1). A failed reread now writes no file, so it has nothing to remove.
6. **Adoption of an unfinished restart (`src/backends/rex/launch.ts`, outside the plan's list).** See finding 2.
7. **A new program is waited for in an older shell too.** See finding 5.

## Review findings (independent reviewer, 2026-12-23)

| ID | Finding | Disposition |
|---|---|---|
| 1, S3 | Ctrl+C or a kill while the root is read again left a manifest without a root setup file. That reads as a restart that runs, so each retry failed for about 30 s. The plan's stuck-state table was wrong: the window held two `rex` calls | Fixed: the read comes before the first file. Unit test. The table is corrected |
| 2, S3 | A restart killed between its receipt and `.active` was adopted with the root pane only, so the next run left the other panes out. The new hermetic test did not see it. An interrupted restart of a shell root had the same loss when Rex restarted once more (older than this change) | Fixed: a restart of the recorded session whose root does not run is removed, and the record keeps every pane. Unit and hermetic tests |
| 3, S4 | The launcher tab stays open after every restart with a resumed root, because `left as is: ...` is a note that keeps the tab (today's rule for side panes) | Fixed after the owner's decision of 2026-12-23: the note is routine when each pane it names keeps a program with a resume record. Any other note still keeps the tab. Unit and hermetic tests |
| 4, S4 | No unit test for the side pane record and for the line mode check at the reread | Fixed: two tests, each fails without its check |
| 5, S4 | When the startup files need more than 10 s, the program can be in the foreground before its record exists, and Summon refused with "Close that program and retry" | Fixed: a program less than 3 s old is read again. Unit test |
| 6, S4 | Second review, of the repairs: a loop of short commands in an old shell gave a new program at each read, so the wait of finding 5 took 10 s | Fixed: 3 s for all reads together. Unit test |
| 7, S4 | Second review: no test covered the real age check with the 3 s limit | Fixed: test with a real process, fails without the limit |
| 8, S4 | Second review: `docs/rex.md` named the wrong message for another program in the root pane | Fixed |

## Charter findings (run v2312a1 on candidate 1d95a7b, 2026-12-23) and repairs

Report: `docs/release/charters/1d95a7b9a7f78c7584a075418312b2a8227db6f8-resumed-root.md`. Decision BLOCKED, no S1 or S2.

| ID | Finding | Disposition |
|---|---|---|
| F1, S3 | Login shell `/bin/sh`: the line was typed into the program that Rex started again | Fixed: the shell that Rex runs only to start the program has `-c` among its options (`shellState`), so the pane counts as resumed. Unit cases with the measured process lists, live case |
| F2, S3 | A startup file that waits for one key got the line as its answer | Fixed: a terminal without line mode that still echoes waits for a key. No line at any age, and the refusal names the question. Unit and live cases. Limit: a question that hides the key looks like a prompt (documented) |
| F3, S4 | dash with slow startup files | Fixed with F1 (same signal). Live case |
| F4, S4 | Startup of 9 to 10 s: wrong refusal, and a line typed at 9.4 s | Fixed: the 3 s for the resume record count from the end of the startup time, and `00:10` from `ps` still counts as new. Unit cases |
| F5, S3 | An adopted, interrupted restart recorded only the panes that had started | Fixed: the adopted record keeps the block of each pane that the session still has. `pendingSetups` (new optional record field) names the setup files that a failed cleanup left. Unit cases |
| F6, S4 | dash on 1.1.0-preview.3 refused with the name `login` | Fixed with F1 |
| F7, S4 | Wrong or missing `on-stop` notice when the root changed during `on-start` | Fixed: for a restart the Rex backend prints the notice after its last decision (`announceOnStop`). Hermetic cases |
| F8, S4 | A failed `program_resume_records` call gave "Close that program and retry" | Fixed: only "has no method" means no records. Another failure gives its reason and asks for a retry. Unit case |
| F9, S4 | Rex stopped, or root pane closed, just before the root files are written: unclear message | Fixed: `rootGone`, shared with the typed root. Unit case |

Mutation proof for these repairs: 13 wrong edits on private copies, each failed the test that names the behavior.

### Independent review of the repairs (2026-12-23): no S1 to S3, F1 to F9 repaired

| ID | Finding | Disposition |
|---|---|---|
| R1, S4 | For some milliseconds the login wrapper of any starting pane (`bash --noprofile --norc -c ... rex-login`) looked like a shell that starts a program again | Fixed: a process with `rex-login` does not count. Unit case |
| R2, S4 | A startup question that needs Enter still gets the line once the shell is 10 s old | Kept as part of the documented 10 s rule: a refusal at any age would leave the slow side panes of a restarted Mac without their command. `docs/rex.md` and the error message now name the question |
| R3, S4 | No test failed without the check for leftover setup files in the combined status read, or without the notice of a restart that becomes a new workspace | Fixed: a CLI case and a hermetic case |
| R4, S4 | When `ps` or `stty` did not answer in time, the pane counted as a prompt | Fixed: read again, for at most 3 s after the startup time, and then no line. Unit case |

The review also noted a possible double `on-stop` notice when a plain launch becomes a restart during `on-start`. The Rex backend now always prints the notice itself, after its last decision, so there is one place for it.

### Recheck findings (run v2312b1 on candidate 9354942, 2026-12-23) and repairs

F1 to F9 were verified as repaired on Rex 1.0.1 and 1.1.0-preview.3. The recheck found five more, all S4. G1 and G2 came from the repairs above; G3 to G5 are older.

| ID | Finding | Disposition |
|---|---|---|
| G1, S4 | A program that the user started with `exec` (`exec sh -c ...`, `exec tail -c 5 -f ...`) counted as started again by Rex | Fixed: only a shell with the word `rex-run` counts, the name that Rex gives it on both versions. Another shell with `-c` is `a shell command`: no line, and the root refuses. Unit and live cases |
| G2, S4 | A side pane whose startup files wait for a key got no command and no advice | Fixed: when the layout contains such a pane, the launch and its dry run refuse before the prompts (exit 1) and name it (`restartObstacle`). A pane outside the layout does not count. Unit and live cases |
| G3, S4 | A side pane whose question needs Enter took the line, and the launch reported a full restart | Fixed: Summon waits up to 8 s for the receipts of the side panes and names a pane without one. Its setup file stays for a shell that is only slow. Unit and live cases |
| G4, S4 | ksh as login shell: the line went into a program that a shell function runs | Known issue, also in 2.3.11, for owner approval. Two repairs (d31a970, db7843f) used the process group and the age of the program. Both took startup files of ksh, or jobs that they leave, for such a program (H1, H2, J1, all S3), because `ps` shows both in the same way. The rule is removed. Named in `docs/rex.md` and the CHANGELOG |
| G5, S4 | dash sometimes cannot start a command ("Cannot set tty process group"), and the pane stayed without its receipt although it ran | Fixed: the markers and the receipt each get a second try in the setup lines (1 failure in 24,000 commands, none twice), and Summon writes the receipt of a root pane whose markers say that its launch is alive. Unit cases |

Mutation proof for these repairs: 19 wrong edits on private copies, each failed the test that names the behavior. The live case that stops the server while a restart waits for a side pane failed once on Rex 1.0.1 with six private servers in parallel: it must stop the server within the first 10 s of the shell. It passed 4 of 4 repeats at normal load.

### Second recheck (run v2312c1 on candidate d31a970, 2026-12-23) and repairs

G1 to G5 were verified as repaired on both Rex versions. BLOCKED with H1 and H2 (S3, both from the first G4 repair) and three S4 findings.

| ID | Finding | Disposition |
|---|---|---|
| H1, S3 | ksh: a job that the startup files leave in the background counted as `a shell command`, and the root refused | Fixed by the removal of the G4 rule (see J1). Unit case, live case with `/bin/sleep 300 &` |
| H2, S3 | ksh: startup files that need more than 10 s counted in the same way, so a side pane lost its command | Fixed with H1 |
| H3, S4 | A key question of a side pane during `on-start` stopped the restart after the hook ran | Fixed: only the check before `on-start` refuses (`checkLayout`). Later the pane is left with a note, which names `--new-window`. Unit case |
| H4, S4 | With `noclobber` in the startup files the second try could not write the receipt | Fixed: the receipt is written with `>|`, and the markers have a try of their own. The shared bootstrap line, and so Ghostty, is unchanged. Unit cases |
| H5, S4 | After `exec sh -c ...` the message named `login` | Fixed: `a shell command`. Unit and live cases |

Mutation proof: 8 wrong edits on private copies, each failed the test that names the behavior (one only after its test case was made stricter).

### Third recheck (run v2312d1 on candidate db7843f, 2026-12-23) and repairs

H3 to H5 were verified as repaired. BLOCKED with J1.

| ID | Finding | Disposition |
|---|---|---|
| J1, S3 | ksh: a command or job that the startup files start more than 10 s after the shell still counted as `a shell command` | Fixed: the G4 rule is removed, so ksh behaves as in 2.3.11 and G4 is a known issue |
| J2, S4 | After `exec tail`, `exec cat` or `exec` of a script the message named `login` (also in 2.3.11) | Fixed: a pane that Rex names `login` after its startup time is `a shell command`. Unit and live cases |
| J3, S4 | Two sentences in the CHANGELOG promised too much | Fixed |

Mutation proof: 5 wrong edits on private copies, each failed the test that names the behavior (one only after a case was added).

### Fourth recheck (run v2312e1 on candidate 217b41a, 2026-12-23): no fault in the behavior

J1 to J3 were verified as repaired, and G4 as not worse than in 2.3.11. Three text findings, all S4 and corrected: the known issue of ksh also concerns a sourced file (L1), the CHANGELOG did not except dash (L2), and `docs/rex.md` said that a pane never gets the line after `exec`, which is wrong for `exec zsh` (L3).

## Results

- Red first: 11 unit and 3 hermetic cases failed for the intended reason before the production code (188 existing tests in the two unit files passed).
- Mutation proof: six wrong edits on private copies (any record counts, no start time check, no line mode check, no reread check, markers before the receipt, generic `on-stop` notice kept). Each failed the test that names the behavior. Without the line mode check the real private server E2E fails too. Six more wrong edits for the repairs, same result.
- `src/e2e/rex-restore.test.ts`, required mode, private servers: 7 of 7 on Rex 1.0.1 and 7 of 7 on 1.1.0-preview.3, repeated after the repairs.
- Status cost, 16 active launches, median of 9 reads: 45, 50 and 60 ms more with start times (limit 100 ms). Two earlier runs at a load above 40 gave 68 and 107 ms.
