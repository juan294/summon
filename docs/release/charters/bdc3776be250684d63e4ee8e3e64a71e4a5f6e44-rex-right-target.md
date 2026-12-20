# Exploratory charter for acting on the right Rex session, program and app

Charter ID `rex-right-target`. Candidate `bdc3776be250684d63e4ee8e3e64a71e4a5f6e44` (v2.3.6, post-merge `main`). The charter ran the supplied build in `docs/agents/release-v2.3.6/charter/candidate/`, whose `dist/index.js` has SHA-256 `fa66e53fabe97e45eb6196f5ae8f4c58528fd8b06e2951081da29f969560d4ba`. This matches `CANDIDATE_SHA256` in `candidate/SHA256` at the start and at the end (result log lines 1 and 284). All 178 files in `DIST-FILES.sha256` matched at both times (the second check is at line 284). The build was not rebuilt. Baseline `b9cfdb2b0ceea870d633f928e274a72ac35f1407` (v2.3.5), run from the installed Homebrew package `/opt/homebrew/bin/summon`, which reports 2.3.5 (line 1).

One fresh context, which did not write the change, ran the charter on macOS on 20 December 2026 between 03:16 and 03:33 UTC, plus reading and reporting time. It used a private Rex 1.0.1 server (commit `fd6318a`, API revision 31) with its own socket, state directory, config file and HOME under `/private/tmp/summon-rel-v236r1-1`. Real `summon` launches created all workspaces. Every `summon` process and every driver `rex` client call ran under a `sandbox-exec` profile that denies the owner's live Rex socket, `~/.config/summon`, `~/.config/rex`, `/usr/bin/open`, `/usr/bin/osascript`, Ghostty and Rex.app, with the inherited `REX_*` and `SUMMON_*` variables removed (`evidence/lib.mjs`). A control run proved that the socket rule form refuses a connection and that `osascript` cannot start (line 12). The private server ran without that profile, with its socket set explicitly. The project overlay `.rpi/project/rpi-explore-release.md` was read in full. It declares no overrides, and none was applied.

**The app part used a simulated app.** No Rex app connects to a private server. A shim named `rex` (`evidence/appshim.mjs`) answered `client.list` and `session.select` with the shapes of `src/backends/rex/app.test.ts`, logged each selection, and passed every other call to the private server. All statements about which app took a workspace describe that simulation.

Every claim below was reproduced in this charter unless it is marked as inferred.

## Risk hypothesis

The `rex kill` advice for a launch that is still starting could still appear, or a session that really is extra could never be named again. A normal restart of a restored session could be refused or lose a pane. The app walk could use a wrong app, show the workspace twice, hide the first refusal, or turn a success into a failure. The letter-case check could refuse a legitimate project. Normal output could differ from 2.3.5, or records, manifests and launch files could be lost.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.6/charter/evidence/results-v236r1.jsonl). "Equal" means the same exit status, stdout, stderr, changed files and remaining files after timestamps, uptimes and home paths are normalized. Lines 205 to 208 came from a driver mistake (the first server ran with `--restore=false` and saved no snapshot) and are not used as evidence. The note at line 209 explains it, and lines 210 to 223 replace it.

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | `summon open` twice with the newest app refusing used the second app both times, with the same note (line 282). Two restarts of one restored workspace at the same time both exited 0: one restarted the session, the other found it running, and all three panes ran once in the same session (line 231). `clean --orphans` twice: the second run removed nothing (line 232). Launching a project again after `--new-window` switched to the newer session (lines 23 and 24). |
| 2 | Edit after every error | PASS | A restart refused because `cat` ran in the root pane left the record and every file unchanged. After Ctrl+C in that pane, a retry restarted the same session with all panes (line 224). A failed second read of the root pane also changed nothing, and the retry worked (line 226). An unreadable launch lock was named in place of the `rex kill` advice. After the lock was repaired, the next read named the extra session (line 27). After a letter-case refusal, registering the second directory as `other` allowed its launch and focus (line 232). |
| 3 | Interrupt mid-flow | PASS | SIGINT at the second read of the root pane left no files in 2.3.6, and a retry worked (line 227). 2.3.5, interrupted just before it typed the line, left four files that its retry removed (line 228). SIGKILL at the same point in 2.3.6 left the lock, the manifest and the setup files. Status and `clean --orphans` named the launch, and a retry restarted the session and removed the leftovers (line 234). SIGINT to the process group during `session.select` stopped the walk after the first app. The new session survived and the next status adopted it, as in 2.3.5 (lines 157 to 160). SIGKILL of a held `--new-window` launch left a lock with a dead owner. The next read correctly named its session as extra (line 28). |
| 4 | Use a second session or role | PASS | While a `--new-window` launch was held before its record, 2.3.6 gave no `rex kill` advice in `status`, the dashboard's read, `briefing`, `ports`, `inspect` or a dry run. 2.3.5 named the new session in status and the dry run (lines 23 to 26). After the launch, the first read named every session that was still extra, with one and with two extras (lines 23 and 24). A status read or a second launch was then held at each of its Rex calls in turn while the first launch published: 2.3.6 gave wrong advice in 0 of 13 runs and 2.3.5 in 13 of 13. The next read named the older session in all 26 (lines 35 to 60). With 12 launches, three of the rounds started in pairs, and three continuous readers, 2.3.6 advised ending a session whose launch still ran 0 times in 141 reads. 2.3.5 did so 28 times in 138 reads. That run used a 0.6 s slower `client.list` (lines 63 and 64). Without the delay, neither version hit the window in 54 reads each (lines 61 and 62). All 13 sessions stayed alive each time, and the final read named the 12 older ones. |
| 5 | Switch locale and viewport/device | PASS | Node 22.12.0 with `LANG=C`, `SHELL=/bin/bash` and forced color were equal to 2.3.5 (lines 276 to 279). On Node 22.12.0 with `LANG=C`, the app note with a Japanese app label and a letter-case refusal with a non-ASCII directory printed correctly (line 281). The dashboard's Enter key ran in a PTY at 100 columns with zsh and 60 columns with bash. 2.3.6 showed the workspace in the second app and printed the note on the normal screen. 2.3.5 printed `Focus failed` (lines 173 to 176). At 32 columns both printed the same "Terminal too narrow" message (lines 181 and 182). |
| 6 | Compare copy with outcome | FAIL | F1: the 2.3.6 notes say that the next app is used when the newest refuses. Inside Rex, an app that is not attached to the caller's session is never tried (lines 140 to 142). The other notes hold. The note names the app used and the first refusal in every case with a fallback (lines 83 to 88 and 101 to 118). When all apps refuse, the first reason is printed and the workspace runs (lines 95 to 100). `clean --orphans` prints `No earlier launches of [w7] left to review.` after it removed or adopted a launch (line 232). It prints the same sentence when there never was one. The restart refusal names the program and both ways on (line 224). |
| 7 | Read back downstream state | PASS | Every record and manifest in five fixture homes, 100 JSON files, had `version` 1. No temporary file, lock or setup file remained, and record keys were the expected ones (line 284). A launch of `app` without a record, adopted through `App` (registered elsewhere), was recorded as `app` with its own directory. 2.3.5 recorded it as `App` (lines 232 and 233). A launch re-registered as `App` for the same directory was adopted as `App`, and no second session was made (line 232). Refused letter-case commands wrote no file and selected no app (lines 184, 185, 187 to 190 and 201). |
| 8 | Ask "should this exist?" | PASS | Three behaviors were challenged. While a launch holds the lock, a session that really is extra is also left out. It comes back on the first read after the launch, or at once when the launcher has died (lines 24 and 28), so the silence is limited. The walk stops at an app that does not answer. If the first app refuses and the second hangs, `open` fails after 10.4 s with the first app's reason (line 282). That avoids showing the workspace in two apps. The letter-case refusal blocks `inspect` and reading a title, which change nothing. That is justified, because 2.3.5 showed the other project's panes there (line 184). |

Further results by changed item:

- **Restart of a restored session.** The call trace of a normal restart shows one added read of the root pane and nothing else. All three panes restarted in the same session in both versions (lines 221 and 222). A half-typed line in the root pane did not block the restart (line 223). With `cat` started in the root pane between the checks, 2.3.6 stopped in 0.5 s with exit 1 and typed nothing. 2.3.5 typed the restart line into `cat`, waited 8 s and failed (lines 224 and 225). A program that already ran gave exit 2 in both (lines 229 and 230).
- **App walk.** 72 combinations of 12 app states and six commands ran on both versions (lines 65 to 136). No app was asked twice and no app after an accepting one was asked. 39 combinations were equal, including one app, two apps that both accept, no app, and a failed `client.list`. `open`, `switch` and `focus` run from a real private Rex tab kept that tab when the note was printed, and `open` closed it when there was no note (lines 161 to 172). `summon session` and a workspace with a closed pane also used the second app (line 282).
- **Letter case.** 20 setups and nine commands each, 180 checks on a case-insensitive volume, gave no unexpected result (lines 184 to 204). Refused as intended: the other name in both directions, with no record, with a stopped record, after the owner was unregistered, after its directory was deleted, and with a Ghostty record. Not refused: the owner's own name, a re-registered spelling, a symlink, the path in another letter case, an unregistered project, a deleted directory, a moved project, and Ghostty records with and without a launch ID.
- **Nothing special.** 42 of 45 comparisons were equal. The other three differ only in the version line of `--help` and in the random launch ID and install path of a dry run (lines 235 to 280 and 284).

## Findings

**F1. S4. The 2.3.6 notes promise the next app, but inside Rex an app that is not attached to the caller's session is not tried.** Not a regression: 2.3.5 behaves the same (lines 149 to 151).

Reproduction: connect two apps. Attach only the first to the session in which `summon` runs, and turn Remote Control off there. Run `summon alpha`, `summon open alpha` or `summon focus alpha` from that session (here: `REX_SESSION` set to the caller's session, with the simulated apps).

Result: Summon asks only the attached app. `open` and `focus` exit 2, and the switch prints that the workspace could not be shown. No line says that another app is connected. With two attached apps, or from outside Rex, the fallback works (lines 83 to 88 and 143 to 145).

The `[2.3.6]` entry says, without this limit, `Summon now shows the workspace in the next app when the one that connected last refuses`. It also says that every S3 known issue of 2.3.5 is fixed. `docs/rex.md` is correct: it says that Summon tries "the next most recent of the same apps". The behavior follows that text and looks intended, so this is rated as a wording gap. If the owner wants the fallback to reach unattached apps, the 2.3.5 issue is only partly fixed, and that issue was rated S3.

Workaround: turn on Remote Control in the attached app, or run `summon open alpha` from a terminal outside Rex.

None of the ten known issues in the `[2.3.6]` notes behaved worse than described. The fourth new one, the adoption note that names the typed project, was seen as described: `adopted earlier launch ... of App`, with a correct record (line 232).

Observations, not findings:

- When all apps refuse, a launch or a switch no longer prints which app was asked. 2.3.5 named it in the "Several Rex apps are connected" note (lines 95 to 97). `docs/rex.md` describes the new output.
- `summon inspect App --json` reports `"state": "stopped"` with the refusal as `reason` when `App` shares a record with a running `app` (line 184).
- The charter brief expected the older `clean --orphans` line when there was no earlier launch. The candidate prints the new line in both cases (line 232). The release notes do not promise the older one.

## Skipped high-risk areas

No area of the assigned risk hypothesis was skipped. These limits apply:

- No real Rex app was used. The refusal text came from the unit test and not from a real app with Remote Control off. How a real app reports its attached sessions was not checked.
- Ghostty records were checked up to the refusal only, with records edited by the driver. `osascript` was denied, so focusing a real Ghostty workspace was not tested.
- A program that starts between the second check and the typed line was not tested. The release notes name that window.
- A launch lock that expires while its launcher is alive, for example after the Mac sleeps, was not tested. This is inferred to allow the old advice, because an expired lock counts as free.
- A timeout or signal was simulated by the shim. A real `rex` that exits with status 130 by itself is the accepted known issue and was not retested.
- Restored panes ran the user's normal login shell outside the sandbox, as Rex starts them. Their prompt suggests that they read the user's shell startup files (inferred). Fish was not installed and was not tested.

## Fixtures and cleanup

Fixture 1 held the private server and was recorded with its path, inode, PID and endpoint before use (lines 10 and 11). Fixtures 2 to 9 were recorded before creation (lines 2 to 9). The server was restarted twice with `--restore=true` (lines 205 and 220). Before each stop, the driver checked the root inode, the socket inode and the process command line against the state file. Server PIDs, in order: 31301, 36955, 49933. Teardown stopped PID 49933 by `rex server stop` on the private socket and removed only directories with the run prefix. Receipt: [cleanup-v236r1.json](../../agents/release-v2.3.6/charter/evidence/cleanup-v236r1.json), also at line 286. A later check of `/private/tmp` and the process table found nothing with the prefix `summon-rel-v236r1` and no pane process of the fixtures. None of the three server PIDs was running. The owner's live Rex server was never contacted.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v236r1-1` | Private server, state, projects and source home | Removed, server stopped |
| `summon-rel-v236r1-2` | Candidate home copies | Removed |
| `summon-rel-v236r1-3` | Baseline home copies | Removed |
| `summon-rel-v236r1-4` | `rex` shims: holds and the simulated app | Removed |
| `summon-rel-v236r1-5` | Source home for the equality run | Removed |
| `summon-rel-v236r1-6` | Project directories for the letter-case runs | Removed |
| `summon-rel-v236r1-7` | Saved state between letter-case commands | Removed |
| `summon-rel-v236r1-8` | Planned for the app walk | Never created |
| `summon-rel-v236r1-9` | Project directories for the `clean --orphans` and adoption runs | Removed |

## Charter decision

**BLOCKED pending owner disposition.** All five changes work as designed on the private server, with the app part simulated. No regression against 2.3.5 and no S1, S2 or S3 defect was found. F1 (S4) is open, and the 2.3.6 notes do not list it. The workflow requires the owner to accept it by ID, and the release notes to record its severity and reason, before release.
