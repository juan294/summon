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

## Results

- Red first: 11 unit and 3 hermetic cases failed for the intended reason before the production code (188 existing tests in the two unit files passed).
- Mutation proof: six wrong edits on private copies (any record counts, no start time check, no line mode check, no reread check, markers before the receipt, generic `on-stop` notice kept). Each failed the test that names the behavior. Without the line mode check the real private server E2E fails too. Six more wrong edits for the repairs, same result.
- `src/e2e/rex-restore.test.ts`, required mode, private servers: 7 of 7 on Rex 1.0.1 and 7 of 7 on 1.1.0-preview.3, repeated after the repairs.
- Status cost, 16 active launches, median of 9 reads: 45, 50 and 60 ms more with start times (limit 100 ms). Two earlier runs at a load above 40 gave 68 and 107 ms.
