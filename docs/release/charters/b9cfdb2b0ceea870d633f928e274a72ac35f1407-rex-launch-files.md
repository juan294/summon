# Exploratory charter for Rex launch files during reads and clean --orphans

Charter ID `rex-launch-files`. Candidate `b9cfdb2b0ceea870d633f928e274a72ac35f1407` (v2.3.5, post-merge `main`). The charter ran the supplied build in `docs/agents/release-v2.3.5/charter/candidate/`, whose `dist/index.js` has SHA-256 `e933d164ee57b755d02d0dff7f1b395ddc967b9336d1727922cad8156c435225`. This matches `CANDIDATE_SHA256` in `candidate/SHA256`, and every driver checked it again before use (result log line 1). The build was not rebuilt. Baseline `5b14d0f8a29adc1eb03fffc6392b7a70578e5801` (v2.3.4), run from the installed Homebrew package `/opt/homebrew/bin/summon`, which reports 2.3.4.

One fresh context, which did not write the change, ran the charter on macOS on 19 December 2026 between 16:38 and 16:54 UTC, plus reporting time. It used a private Rex 1.0.1 server (commit `fd6318a`) with its own socket, state directory, config file and HOME under `/private/tmp/summon-rel-v235r1-1`. Real `summon` launches created all workspaces. Candidate and baseline then ran on identical copies of a home. Shims in front of the real `rex` counted calls or held one call to make a timing certain. Every `summon` process and every driver `rex` client call ran under a `sandbox-exec` profile that denies the owner's live Rex socket, `~/.config/summon`, `~/.config/rex` and `/usr/bin/open`, with the inherited `REX_*` and `SUMMON_*` variables removed (`evidence/lib.mjs`, copied from the 2.3.4 charter). The private server ran without that profile, with its socket set explicitly. One `rex version` call ran outside the sandbox without `-S` before setup. It printed only the client version. The project overlay `.rpi/project/rpi-explore-release.md` was read in full. It declares no overrides, and none was applied.

## Risk hypothesis

A launch or a restart that starts while `ports`, `briefing`, debug status or `clean --orphans` runs could still lose its files or get `endedAt`. `clean --orphans` could now keep leftovers it should remove, or print a wrong message. The extra `rex ls` could slow reads or give wrong rows when several workspaces closed. Output of `status --once` and the monitor could differ from 2.3.4 when nothing races.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.5/charter/evidence/results-v235r1.jsonl). "Equal" means the same exit status, stdout, stderr, changed files and remaining files after timestamps, uptimes and home paths are normalized. Lines 29 to 31, the first restart run (note at line 59) and lines 100 and 101 came from driver mistakes and are not used as evidence. Notes at lines 33, 59 and 102 explain each one, and the lines after them replace it.

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | `clean w3 --orphans` twice on the same home: the second run found nothing and removed nothing (line 46). A second status read after the first one ended six closed workspaces was equal to 2.3.4 and wrote nothing (line 83). Launching a running project again reused its session each time (lines 13 to 27, "same session true"). |
| 2 | Edit after every error | PASS | With an unreadable launch lock, `clean --orphans` kept every launch and printed `launch lock unreadable: <path>; left in place.`. After the lock file was removed, the next run removed the gone launch and printed the `rex kill` command for the live one (line 98). With a manifest that named a missing socket, the review printed `server unreachable (...); left in place.`. After the manifest was restored, the next run reviewed it normally (line 99). |
| 3 | Interrupt mid-flow | PASS | SIGKILL of `clean --orphans` at 30, 60, 90, 120, 160 and 220 ms left no temporary file. The next run removed the gone launch and kept both live launches (lines 92 to 97). The kills fell before the review started or after it ended, never inside a file removal. SIGINT and SIGKILL of `ports`, `briefing` and `SUMMON_DEBUG=1 status --once` while a launch of the project published: the record kept no `endedAt`, all six launch files stayed and the next status was `active` (lines 103 to 108). SIGKILL of a restart of a restored workspace: see maneuver 6 and lines 60 and 61. The killed restart left its launch lock with a dead owner, which the next commands treated as free (lines 60, 109, 110). |
| 4 | Use a second session or role | FAIL | The two fixes hold. With one Rex answer held 0.9 s, a launch that published during the read kept all six files and no `endedAt` in 2.3.5 for `status --once`, debug status, `ports` and `briefing`. 2.3.4 ended it and removed all files for the last three (lines 13 to 28). Under three continuous readers during 18 launches and kills, 2.3.5 damaged no launch with debug readers (line 34, 160 reads) or with `ports`, `briefing` and debug status readers (line 35, 182 reads). 2.3.4 damaged 15 of 18 and 11 of 18 under the same load (lines 32 and 36). Continuous `clean --orphans` readers during launches never removed a live launch's files or closed a session, in either version (lines 62 and 63). `clean --orphans` during a restart in progress kept all its files in 2.3.5. 2.3.4 removed all six (lines 60 and 61). The failure is F1: `summon status` during a `--new-window` launch in progress advises `rex kill` for the session that launch is starting (lines 47, 48, 115 and 116). |
| 5 | Switch locale and viewport/device | PASS | Node 22.12.0 with `LANG=C` and `LC_ALL=C` was equal (line 84). `SHELL=/bin/bash` was equal for `ports` (line 85). The interactive monitor ran in a PTY at 100 columns with zsh and at 32 columns with bash over a home with six closed workspaces. Both versions showed the same rows and the same "Terminal too narrow" message, and `q` exited 0 (lines 87 to 90). |
| 6 | Compare copy with outcome | FAIL | The 2.3.5 notes hold. The F1 fix behaves as described (lines 13 to 28, 34, 35). `clean --orphans` prints `a launch of [w3] is in progress; left in place.` for every launch, with no `rm` or `rex kill` command, while a live process holds the lock, and `launch lock unreadable: <path>; left in place.` for an unreadable lock (lines 39, 40, 43, 44). With the lock free or held by a dead process, it still removes a gone launch and prints `rex kill` for a live earlier session (lines 38, 41, 42, 45). A finished restart that adoption did not publish is printed as `restarted Rex session ... but is not adopted yet; left in place. Run summon status to adopt it or see why not.`, and 2.3.4 removed its seven files (line 109). After a killed restart, both versions adopted it in the review's first pass (line 60). All 21 comparisons without a race were equal (lines 65 to 86). The failures are F1 (advice that names the wrong session) and F2 (`No earlier launches ... to review.` next to a note that one was removed). |
| 7 | Read back downstream state | PASS | Every record and manifest in every home kept `version` 1, and no `.tmp` or pending file remained (line 110). The only lock directories left were the dead-owner locks of the killed restarts (line 110, `beta.launch.lock`). No `clean --orphans` run closed a Rex session (`sessionsKilled` empty at lines 38 to 45). After a restart in progress with `ports`, `briefing` and debug status running on the same home, the restart published its record and the next status read was `active` in both versions (lines 113 and 114). |
| 8 | Ask "should this exist?" | PASS | Three behaviors were challenged. The extra `rex ls` runs once per closed workspace on the read that ends it: 6 calls against 1 for six closed workspaces, which added 90 to 200 ms once. The second read was back to one call (lines 73 to 85, 87 to 90). Rows were equal, so the cost is justified. While the lock is held, `clean --orphans` also withholds the `rex kill` advice for an unrelated live earlier session (line 39). The 2.3.5 notes and `docs/rex.md` say so, and the user can run it again later. The status advice during a launch is covered by F1. |

Answer to the open question:

- **Can `summon status` print `rex kill` advice for a `--new-window` launch in progress?** Yes, reproduced in 2.3.5 and 2.3.4. A shim held the launch's `client.list` call, which comes after `session.create` and the root token and before the record. During the hold, `summon status --once`, `SUMMON_DEBUG=1 summon status --once` and the monitor's read (line 115) all printed `extra Rex session [w5] <new session> from earlier launch <new launch>; rex kill <new session> closes it` (lines 47, 48, 116). `clean --orphans` at the same time printed `a launch of [w5] is in progress; left in place.` in 2.3.5. 2.3.4 printed `still has 3 blocks; close it yourself with: rex -S ... kill <new session>` (lines 47 and 48). See F1.

## Findings

**F1. S3. `summon status` can tell you to `rex kill` the session that a `--new-window` launch is starting.** Not a regression: 2.3.4 behaves the same (line 48). The 2.3.5 fix closes this gap in `clean --orphans` only.

Reproduction: start a Rex workspace `w5`. Run `summon w5 --new-window`, and run `summon status --once` after the new launch's root pane has written its file and before the launch publishes its record. The driver `r5-newwin.mjs` holds the launch's `client.list` call for 6 seconds to make the timing certain.

Result: the status note names the new launch as an "earlier launch" and its session as an extra session, with `rex kill <new session> closes it`. The monitor's read carries the same notice (line 115). Following the advice ends the workspace that is being started. After the launch publishes, the next read names the older session instead, which is correct (lines 47, 48, 116, "after").

Workaround: do not act on a `rex kill` note printed while a launch of that project is running. Run `summon status` again after the launch finishes.

Likely cause, inferred from source: the adoption pass in `src/backends/rex/launch.ts` consults the launch lock only for a launch without a confirmed session or for a restart of the recorded session. For a launch with a confirmed session beside a live record, it reports `extraSessionNotice` without reading the lock. The time this window lasts without a hold was not measured. A launch took about 200 ms in total here (lines 9 to 12), so the window is short in normal use.

**F2. S4. `clean --orphans` prints "No earlier launches of [<project>] to review." on stdout and, on stderr, a note that it removed an earlier launch.** Not a regression: 2.3.4 prints the same (line 42). The adoption pass that runs first removes a launch whose session is gone, so the review that follows finds none. The files are removed as `docs/rex.md` describes. Only the wording conflicts. No workaround is needed.

None of the nine known issues in the candidate's `[2.3.5]` notes was found to be inaccurate. None was retested directly.

Observation, not a finding: in a constructed state (a killed restart plus a pane file that names another session), `clean --orphans` says "Run summon status to adopt it or see why not", and `summon status` says that the pane files do not belong to the session and that "summon clean --orphans names it" (line 109). Both outputs give the reason, but each points to the other.

## Skipped high-risk areas

No area of the assigned risk hypothesis was skipped. These limits apply:

- The message "The record of [<project>] changed during the review" was not produced. No Rex call happens between the reads it guards, so a shim cannot hold that window.
- The path that closes an empty earlier session was not run. Rex destroys a session whose last block closes, so no such session could be made with a real launch.
- No Rex app was attached, by instruction. Launches with an app can wait longer before they publish, which may widen the F1 window. This is inferred, not measured.
- The F1 window without a hold was not measured.
- The SIGKILL points of maneuver 3 did not land inside a file removal under the status lock.
- After each SIGKILL of a held restart (lines 60, 61, 109), the shim's own shell stayed alive. After its 30 s hold it sent the held line to the side pane of that restored session. This came after the checks of each scenario and before the next server restart at line 111. It could only change the side panes of `gamma`, `delta` and `beta`, which no later check depended on.
- The first restart run (line 59) wrote a launch's receipt into fixture 1 under `alpha`. `alpha` was used again only after a further server restart (lines 111 to 113), where its record and files were read as found.

## Fixtures and cleanup

Fixture 1 held the private server and was recorded with its path, inode, PID and endpoint before use (lines 7 and 8). Fixtures 2 to 9 were recorded before creation (lines 2 to 6, 49, 50, 64). The server was restarted three times with `--restore=true` (lines 51, 57, 111). Before each stop, the driver checked the root inode, the socket inode and the process command line against the state file. Server PIDs, in order: 76423, 92761, 98943, 32005. Teardown stopped PID 32005 by `rex server stop` on the private socket and removed only directories with the run prefix. Receipt: [cleanup-v235r1.json](../../agents/release-v2.3.5/charter/evidence/cleanup-v235r1.json), also at line 118. A later check of `/private/tmp` and the process table found nothing with the prefix `summon-rel-v235r1`, and none of the four server PIDs was running. The owner's live Rex server (PID 58378) kept running and was never contacted.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v235r1-1` | Private server, state, projects and source home | Removed, server stopped |
| `summon-rel-v235r1-2` | Candidate home copies | Removed |
| `summon-rel-v235r1-3` | Baseline home copies | Removed |
| `summon-rel-v235r1-4` | Counting and holding `rex` shims | Removed |
| `summon-rel-v235r1-5` | Home for the race, concurrency and monitor runs | Removed |
| `summon-rel-v235r1-6` | Source homes for the `clean --orphans` and interrupt runs | Removed |
| `summon-rel-v235r1-7` | Candidate copy of a killed restart | Removed |
| `summon-rel-v235r1-8` | Baseline copy of a killed restart | Removed |
| `summon-rel-v235r1-9` | Home with six closed workspaces | Removed |

## Charter decision

**BLOCKED pending owner disposition.** Both 2.3.5 fixes work and no regression against 2.3.4 was found. Under the same races, 2.3.4 damaged 11 to 15 of 18 launches and removed a restart in progress, and 2.3.5 damaged none. F1 (S3) and F2 (S4) exist in 2.3.4 and in the candidate, and the 2.3.5 notes list neither. The workflow requires the owner to accept each finding by ID, and the release notes to record its severity and reason, before release.
