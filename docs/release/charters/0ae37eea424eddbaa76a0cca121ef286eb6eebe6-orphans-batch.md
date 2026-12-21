# Exploratory charter for the removal race, the launch lock after a sleep, owner names and the combined status read

Charter ID `orphans-batch`. Candidate `0ae37eea424eddbaa76a0cca121ef286eb6eebe6` (v2.3.8, post-merge `main`). The charter ran the supplied build in `docs/agents/release-v2.3.8/charter/candidate/`, whose `dist/index.js` has SHA-256 `af7d8d0eacf4dc5cf58ba9a9f58f124ce7785c909af815ece1dca8a6c4b1e74b`. This matches `CANDIDATE_SHA256` in `candidate/SHA256` at the start and at the end (result log lines 1 and 470). All 178 files in `DIST-FILES.sha256` matched at both times (lines 1 and 470). The build was not rebuilt. Baseline `9212d4f1718c3f0f90b91e7173d6f46785bc395a` (v2.3.7), run from the installed Homebrew package `/opt/homebrew/bin/summon`, which reports 2.3.7 (line 1).

One fresh context, which did not write the change, ran the charter on macOS (Darwin 27.2.0, arm64) on 20 December 2026. Testing ran from 20:02 to 20:32 UTC, plus one short follow-up without a server, and reading and reporting time. It used a private Rex 1.0.1 server (commit `fd6318a`, API revision 31) with its own socket, state directory, config file and HOME under `/private/tmp/summon-rel-v238b1-1` (line 11). Every `summon` process and every driver `rex` client call ran under `sandbox-exec` with a profile that denies the owner's live Rex socket directory, `~/.config/summon`, `~/.config/rex`, `/usr/bin/open`, `/usr/bin/osascript`, Ghostty and the Rex apps. A proof run showed that the same rule forms refuse a connection and a directory read, and that `osascript` cannot start (line 12). The drivers started from an empty environment, so no inherited `REX_*` or `SUMMON_*` variable reached a test. Homes were isolated copies. The project overlay `.rpi/project/rpi-explore-release.md` was read completely; it declares no overrides. Summon ran on Node 24, and on Node 22.12.0 where stated.

**The fixture volume is case-insensitive.** The upper-case spelling of the fixture path opens the same inode (line 221).

**The sleep cases are simulated.** The last sleep that the kernel of this Mac reports ended on 5 December 2026, 15 days before the run (line 139). With the real values no lock token can read as held by the new rule, because the Mac has been awake for far more than five minutes since. The real values were used for every case they can decide. The held cases used a preload (`sim.mjs`) that answers only Summon's one `sysctl` call with made-up times. These runs are marked as simulated. The Mac was not put to sleep and the clock was not changed.

**Some files are synthetic.** Odd IDs were written into copies of real records. Earlier launches in quantity are copies of a real launch with new IDs. No Rex app was connected, and none was needed.

Every claim below was reproduced in this charter unless it is marked as inferred.

## Risk hypothesis

The new silent exit for a removed launch could hide a launch that never confirmed its session, an unreadable manifest, a permission error or a live session. The sleep rule could keep a dead or silent owner's lock held for ever for readers, or make a dry run promise a wait that does not happen. A note could name the wrong project, or differ between the combined and the ordinary read. One odd project could drop, double or change the state of another project when it leaves the combined read, or a value from a file could reach the Lua script unchecked. A slow or silent server could give a wrong state or remove files. Normal output could differ from 2.3.7.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.8/charter/orphans-batch/results-v238b1.jsonl). "Equal" means the same exit status, stdout and stderr after timestamps, IDs, uptimes, version numbers and home paths are normalized. Line 370 is not evidence: a pane of the run before recreated the home while the driver replaced it, and Summon then correctly found no project. The driver error was reproduced on purpose on both versions, and 64 runs with one home each did not show it (line 414).

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | `clean alpha --orphans` twice printed the same text and changed nothing for a launch that never confirmed its session (lines 415 and 417). Two and three `clean --orphans` commands at the same time all exited 0, and every gone launch was removed (lines 280 and 282). `summon od` twice over a record with an odd root switched to the one running session both times and created no second one (lines 416 and 418). Three launches at the same time created one session in every round (lines 207, 212 and 215). |
| 2 | Edit after every error | PASS | The printed `rm -f` command for an unconfirmed launch was run as printed, inside the fixture home. It exited 0, no file of that launch remained, and the next review printed `No earlier launches of [alpha] left to review.` (lines 415 and 417). `summon od --new-window` over the record with the odd root wrote a record with a full root ID, and the next status read was active (lines 416 and 418). After a status read against a stopped server, the next read with the server running gave the correct states (lines 294 and 295). |
| 3 | Interrupt mid-flow | PASS | `clean --orphans` and `status --once` were stopped with SIGINT, SIGTERM and SIGKILL while they removed 20 launches, ten rounds for each signal and version (lines 308 to 313). In each round the next read removed the rest, printed no false note and still named the live earlier session. No root pane file without a manifest was left. A signalled command can leave a lock staging directory `<project>.json.lock-<pid>-<id>.owner.tmp`; 2.3.7 does the same (lines 308, 312 and 314). It blocks nothing, and the next command that takes that lock removes it after one minute, in 64 of 64 runs (line 414). Readers beside a launch held before and after `session.create` removed no file, and the launch then finished with one session and one record (lines 298 to 307). |
| 4 | Use a second session or role | FAIL | F1: when three or more launches of one project start at the same moment and the launch lock is expired but its owner still runs, some launches fail with `EINVAL: invalid argument, rename` and exit 1 (lines 207, 212 and 215 to 218). 2.3.7 does the same. The rest held. With three to five commands at once, one or more of them `clean --orphans`, 2.3.8 printed no false note in 36 rounds; 2.3.7 printed 83 in 12 of 12 letter-case rounds, and 10 in 10 of 12 rounds of three cleans at once (lines 278 to 283). No live session was lost from view, and no lock or temporary file was left. |
| 5 | Switch locale and viewport/device | PASS | On Node 22.12.0 with `LANG=C` and `SHELL=/bin/bash`, 25 of 25 plain commands were equal to 2.3.7 (lines 343 to 368), and the repeated odd-ID, simulated sleep and held-race cases gave the same results as on Node 24 (lines 423 to 469). The dashboard ran in a PTY at 100 columns with zsh and at 60 columns with bash. Its states equal the table and the child read, and its rows equal 2.3.7 (lines 419, 421 and 471 to 474). At 40 columns both versions ask for 60 columns (lines 420 and 422). |
| 6 | Compare copy with outcome | PASS | The three `[2.3.8]` fixes and the one change in scope match the outcome. The new sentence `another command removed it during the review; nothing left to do.` appeared only for a launch that another command had removed (lines 48, 49 and 282). The sleep text matches in the simulated cases, and `A second summon <project> in that moment still takes over the launch lock` is true (lines 204, 206 and 207). The other workspaces stay in the combined read when two or more remain, and not when one remains (lines 61 to 70 and 113 to 120). The manual's sentence for the review matches too. |
| 7 | Read back downstream state | PASS | 117 fixture homes held 1,387 JSON records and manifests. All parsed, all had `version` 1, and the keys were the expected ones. No setup file remained, and the only locks left were the two that the driver had made (line 470). In the held races the launch directory held only the launches that should remain (lines 18 to 58). In the 40 odd-ID cases the file lists after the read were the same for the combined read, separate reads and 2.3.7 (lines 59 to 138). |
| 8 | Ask "should this exist?" | PASS | Three behaviors were challenged. The silent exit needs both the manifest and the root pane file to be gone, and the product removes both only for a session that it has listed as gone or that a later launch restarted. When a person deletes both files of a live launch by hand during a read, 2.3.8 says nothing where 2.3.7 printed a false reason; the next read is silent in both versions (lines 54 to 58). The held state after a sleep ends at five minutes of awake time, so a silent owner cannot hold it for ever (lines 187 to 190). A dry run in that state promises no wait (lines 182, 183, 203 and 205). |

Further results by changed item:

- **Removal race, with a held reader.** A shim held the reader in its Rex call for the first earlier launch while a real `clean --orphans` removed the second. 2.3.7 printed `earlier launch <id> of rc never confirmed its session` from `status --once`, the launch and the child read of the monitor; 2.3.8 printed nothing (lines 18, 19 and 22). When the removal came during the review itself, 2.3.7 printed `never confirmed its session; left in place as evidence. Remove it with:` followed by `rm -f` with no file, and 2.3.8 printed the new sentence (lines 48 and 49).
- **What must still be named.** A launch with a manifest and no root pane file is named by the status read, the launch, the child read and the review, with its `rm` command, equal to 2.3.7 (lines 23 to 27 and 50). It is also named when the manifest becomes unreadable during the read (lines 38, 39, 42 and 51). With the launches directory closed to access, both versions report an unreadable pane file (lines 43, 44 and 52). With only the manifest gone, the pane file still decides, and a live session gets its `rex kill` command (lines 33 to 37 and 53).
- **Launch lock, real kernel values.** 37 runs covered no lock, a fresh token, 290 s, 310 s, one minute after the last wake, inside the last sleep, one and ten minutes before it, a token in the future, and a dead owner. Each read held or free as the rule says, and equal to 2.3.7 (lines 140 to 176).
- **Launch lock, simulated sleep.** A token from before or inside a sleep that ended one minute ago is held in 2.3.8 and was free in 2.3.7 (lines 179 to 186). With 5 minutes 10 seconds of awake time it is free (lines 187 and 188). The kernel is not asked for a fresh token, a dead owner or a token in the future (lines 177, 178 and 191 to 196). Zero times, a failed call, unreadable text, one time only and a wake in the future all give the plain age (lines 197 to 201). Two sleeps give the known issue (line 202). A real launch held before `session.create`, read in the simulated state, was reported as in progress, where 2.3.7 called it unconfirmed, and it then finished normally (lines 304 and 305).
- **Owner names.** 14 states of an earlier launch ran with the status table, the child read, a launch and a dry run (lines 222 to 277). The states were a live session, a closed root, no confirmed session, unreadable and foreign pane files, a held and an unreadable lock, another server, `app` not registered, and manifests with other spellings. 2.3.8 named `app` in each note where 2.3.7 named `App`, and named `App` where `App` owns the launch. The combined read gave the same text as separate reads in 56 of 56 comparisons. Lines 264 and 265 are marked as unexpected by the driver. This was a wrong expectation: both names pointed to one directory, Summon used the first registered name `app`, and 2.3.7 does the same.
- **Combined read, odd values.** 40 cases ran twice each, with a shim that counts the `rex` processes and keeps what goes to `rex do` (lines 59 to 138). All 80 were equal to separate reads and to 2.3.7. One odd root of five projects needed 3 `rex` processes, where 2.3.7 needed 10. Two odd roots needed 4 against 9, and three needed 5 against 8 (lines 61 to 68). With one project left, or none, no combined read ran (lines 69 to 72). Values with quotes, newlines, NUL or Lua text, and values of 100,000 and 200,000 characters, never reached the script or its input, and the Lua marker file was never created (lines 79 to 86, 121 to 124, 133, 134 and 470).
- **Slow and silent server.** With a combined read that answers after 3 seconds, one that fails, and each call 0.6 and 1.5 seconds slower, the states, notes and removed files were equal to 2.3.7 (lines 284 to 293). With the private server stopped by SIGSTOP, each project read `unknown` and no file was removed (lines 294 and 295). When the server continued after 2 seconds, the states were correct (lines 296 and 297).
- **Nothing special.** 25 of 25 commands were equal to 2.3.7, with the same files written (lines 317 to 342).

## Findings

**F1. S3. Three or more launches of one project at the same moment can fail with `EINVAL: invalid argument, rename` when they take over an expired launch lock.** This is not a regression: 2.3.7 does the same, and the lock code did not change in 2.3.8 apart from a comment. The `[2.3.8]` notes do not list it.

Reproduction:

1. Let the launch lock of a project hold one token of a process that still runs, with a time more than five minutes old. This is the state of a launch that hangs, or of one that has not continued after a long sleep.
2. Start three to six `summon <project>` commands at the same moment.

Result: one or more of them print `summon: error: EINVAL: invalid argument, rename '<...>/nl.launch.lock/<pid>-<id>.owner' -> '<...>/nl.launch.lock/<pid>-<id>.owner'` and exit 1. The other commands create one session, switch to it and exit 0. No second session, lock or temporary file remained in any round.

| Commands at once | 2.3.8 failures | 2.3.7 failures | Result log |
|---|---|---|---|
| Two launches, 12 rounds | 0 of 24 | 0 of 24 | Lines 213 and 214 |
| Three launches, 12 rounds | 1 of 36 | 1 of 36 | Lines 215 and 216 |
| Six launches, 12 rounds | 4 of 72 | 2 of 72 | Lines 217 and 218 |
| Three launches, dead owner, 12 rounds | 0 of 36 | 0 of 36 | Lines 219 and 220 |

It was also seen once in each version with three launches in other runs (lines 207 and 212).

Cause: plain Node processes that follow the steps of `recoverStaleLock` (list the directory, rename the token found, remove it, remove the directory) get `EINVAL` from `rename` on this volume when they race. This happens without Summon and without `sandbox-exec` (line 478), so the sandbox of this charter is not the cause. `recoverStaleLock` in `src/file-lock.ts` accepts only `ENOENT` at that step. That the same step can fail for the status, config and trust locks, which use the same function, is inferred and was not tested.

Workaround: run `summon <project>` again. The lock is free by then.

Severity: the command fails and prints a system error that does not say what to do. It needs an expired lock with a running owner and at least three launches in the same few milliseconds, so it is outside normal use.

Neither of the two known issues in the `[2.3.8]` notes behaved worse than described.

Observations, not findings:

- A slow combined read now also costs its extra second on a server with one odd project, because the other projects now use it: 1,658 ms against 440 ms in 2.3.7 (line 286). The first known issue describes this delay.
- In the simulated sleep state, a real launch that takes over the lock first prints `earlier launch <id> of nl: a launch of nl is in progress; left in place` and then creates its workspace (line 204). The dry run forecasts the same note (line 203). After the takeover, the next status read names that launch as unconfirmed.
- A session ID of 36 characters from `0-9`, `a-f` and `-` that is not a full UUID stays in the combined read in both versions. It goes to the script as JSON data and not as script text, and the states are correct (lines 73 to 76).
- `summon status` has no `--json` option. The JSON comparisons used the hidden child read of the monitor, `inspect --json`, `list --json` and `ports --json`.

## Skipped high-risk areas

No area of the assigned risk hypothesis was skipped. These limits apply:

- No real sleep took place. The new held state was seen only with simulated kernel times. What the real kernel reports directly after a wake, a dark wake or a lid close, and the real time that a launch needs to renew its lock after a wake, stay untested.
- That 2.3.8 does not start `sysctl` for a lock that is not expired was seen through the preload only, not for the real runs.
- The last step of a removal is short. A process stopped exactly between the removal of the manifest and of the root pane file was not caught in the 60 rounds with a signal, 58 of which ended by the signal.
- The limits of 64 sessions and 128 earlier roots for one combined read were not combined with odd records.
- No Rex app and no real Ghostty ran. The focus, open and launch commands were compared only in the state without a connected app.
- Fish was not tested. The trust and config changes belong to charter `trust-config`.

## Fixtures and cleanup

Fixtures 1 to 9 were recorded before use (lines 2 to 10). Fixture 1 held the private server, recorded with its path, inode, PID and endpoint (line 11). Fixture 10 was recorded and removed by one follow-up driver (lines 477 and 480). One server ran for the whole charter, PID 17089, started without restore. The driver stopped it with SIGSTOP and SIGCONT for lines 294 to 297, after it checked the command line of that PID.

The teardown checked the root inode, the socket inode and the command line of PID 17089 and ran `rex server stop` on the private socket. The command returned status 0 and the process exited (line 475). No force was needed. The teardown then removed the nine directories and wrote the receipt `cleanup-v238b1.json` (line 476). A separate readback found no path that starts with `/private/tmp/summon-rel-v238b1`, no process whose command line names such a path or a driver of this charter, and no process 17089. The fixtures of charter `trust-config` were not touched.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v238b1-1` | Private server, state, projects and source home | Removed, server stopped |
| `summon-rel-v238b1-2` | Candidate home copies | Removed |
| `summon-rel-v238b1-3` | Baseline home copies | Removed |
| `summon-rel-v238b1-4` | `rex` shims that hold, delay and record calls | Removed |
| `summon-rel-v238b1-5` | Project directories for the letter-case runs | Removed |
| `summon-rel-v238b1-6` | Homes for the removal race and the interrupts | Removed |
| `summon-rel-v238b1-7` | Seed homes with odd records and earlier launches | Removed |
| `summon-rel-v238b1-8` | Homes for the launch lock | Removed |
| `summon-rel-v238b1-9` | Homes for the recovery and dashboard runs | Removed |
| `summon-rel-v238b1-10` | Rename race without Summon | Removed |

## Charter decision

**BLOCKED pending owner disposition.** The removal race, the owner names and the combined read work as the 2.3.8 notes say on the private server. The launch lock rule works with the real kernel values that can be tested and with simulated sleep times. No S1 or S2 defect was found, and no regression against 2.3.7. F1 (S3) is open. It was present in 2.3.7, and the 2.3.8 notes do not list it. The workflow requires the owner to accept it by ID, and the release notes to record its severity and reason, or a fix, before release.
