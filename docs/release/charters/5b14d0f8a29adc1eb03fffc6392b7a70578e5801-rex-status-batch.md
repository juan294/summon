# Exploratory charter for the combined Rex status read

Charter ID `rex-status-batch`. Candidate `5b14d0f8a29adc1eb03fffc6392b7a70578e5801` (v2.3.4). The charter ran the supplied build, whose `dist/index.js` has SHA-256 `a1fd906908c322a720a255c2edc08bedee48c62d311bc180834c42b8e95e2487` (recomputed before use). Baseline `a17f1d8af9499b54af21ed7e538f33c2ed03d705` (v2.3.3), run from the installed Homebrew package, which reports 2.3.3.

One fresh context ran the charter on macOS on 15 December 2026 between 10:15 and 10:31, plus reporting time. It used a private Rex 1.0.1 server (API revision 31) with its own socket, state directory, config file and HOME. Real `summon` launches created the workspaces. Candidate and baseline then read identical copies of that home. A shim in front of the real `rex` recorded each call and injected failures. All `summon` processes and all `rex` client calls that went through the driver helpers ran under a `sandbox-exec` profile that denies the owner's live Rex socket, `~/.config/summon` and `/usr/bin/open`. The private server and the event listeners ran without that profile, with the private socket set explicitly and the inherited `REX_*` variables removed. The project overlay `.rpi/project/rpi-explore-release.md` was read in full. It declares no overrides.

## Risk hypothesis

A combined answer could show a wrong state, report a live workspace as stopped, let files or records be removed while a launch is in progress, or lose or repeat notices. Its attach could disturb live sessions. Its output could differ from 2.3.3.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.4/charter/evidence/results-v234r2.jsonl). "Equal" means the same exit status, stdout, stderr, changed files and remaining files after timestamps, uptimes and home paths are normalized.

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | Two consecutive combined reads of four live workspaces printed the same rows and wrote nothing (driver `s1.mjs`, comparisons at lines 7 and 8). In the mixed-state fixture the second read matched 2.3.3 and wrote nothing (line 52). Launching a running project again reused its session each time (lines 119 to 133). |
| 2 | Edit after every error | PASS | With a Rex that rejects `do` with exit 2, 96 reads and 18 launches gave no wrong row and no damaged record (line 117). With the server stopped, both versions printed the same `unknown` rows and wrote nothing (lines 176 and 177). After the server came back, both printed the same correct rows (lines 181 and 182). Unreadable, newer-version and partly invalid records gave the same warnings, the same number of times (lines 55 and 56). |
| 3 | Interrupt mid-flow | PASS | SIGKILL, SIGINT and SIGTERM at five points left no changed file, and the next read was correct (lines 69 to 83). Seven later SIGKILL points straddled the cleanup of an ended launch. The next read was correct each time (lines 92 to 98). The private server was stopped with SIGSTOP for 0.7, 1.6, 4.5 and 13 seconds. The first three reads were correct, the last showed `unknown` in both versions, and every following read was correct (lines 84 to 91). No batch process was left. The "next" field at lines 63 to 68 uses a wrong reference (a first read carries one-time notices). Lines 84 to 91 replace it. |
| 4 | Use a second session or role | FAIL | The combined read passed: 481 reads by three parallel readers during 18 launches and kills showed every live workspace as active, kept every record and file, and left no lock or temporary file (line 115). 2.3.3 ended all 18 live launches under the same load (line 116). In 2.3.4, `summon ports`, `summon briefing` and `SUMMON_DEBUG=1 summon status --once` still end a live launch (lines 118, 121, 123 and 125). See F1. Six parallel reads of one ended workspace recorded its end once and printed one notice, as in 2.3.3 (lines 188 and 189). A second attached client kept its terminal sizes (lines 10 and 11). |
| 5 | Switch locale and viewport/device | PASS | Node 22.12.0 with `LANG=C` was equal (lines 59 and 60). The interactive monitor ran in a PTY at 100 columns with zsh and 32 columns with bash. Both versions showed the same states and the same "Terminal too narrow" message, and `q` exited 0. In 9 seconds the candidate made 9 Rex calls and the baseline made 48 (lines 171 to 174). |
| 6 | Compare copy with outcome | FAIL | The 2.3.4 release note holds: 118 of 119 comparisons were equal. The other one (line 214) differed only because the uptime passed one minute between the two runs. The fallback conditions and the 64-workspace, 128-launch and block ID limits are as described (lines 57, 158 to 161, 214 to 219). A hung combined read took 3.5 seconds against about 0.5 seconds normally, which matches "up to about three seconds". The failure is F1: after a server restart, `status` showed the affected workspace as `active` and `summon w1` said it was already running, although its root pane held only a shell. The unaffected workspace beside it showed `restored` and restarted (lines 181 to 184). |
| 7 | Read back downstream state | PASS | Session views, focus, active window, block sizes and size requests were identical before and after the read (lines 9 to 11). Records kept `version` 1 and the launch files matched 2.3.3 in every comparison. Twenty-two deliberately altered `do` replies (swapped views, false absence, missing, repeated and unknown rows, wrong version, truncated, oversized and noisy output, a killed process) all ended in the same output as 2.3.3 with no write (lines 136 to 157). |
| 8 | Ask "should this exist?" | PASS | The combined read itself is justified and never wrote from its own answer. Two behaviors were challenged. Rex connects a script that attaches to one session to every session on the server, so the read also briefly connects to sessions Summon does not own (lines 193 to 197). No view, focus or size changed, so this is an observation and not a finding. Display commands that can end a launch are covered by F1. |

Answers to the open questions:

- **Does `rex do -e` load the user's init.lua?** No. Seven files (printing, writing, raising an error, invalid syntax, event handlers, a replaced `rex.call`, an endless loop) were tried through `~/.config/rex/init.lua` and `REX_CONFIG`, and four through the server's own config with a reload. `rex config check` confirmed that Rex reads the file at the first path. The combined read ran once, stayed clean and did not fall back in all cases (lines 12 to 47).
- **Does the read change focus, terminal size or layout?** No, also with another client attached that had requested 133 by 41 terminals. Other clients receive connect and disconnect events, as they do with 2.3.3. 2.3.4 sends fewer client events, but also sends them for sessions that have no Summon record.
- **Is a killed or slow read followed by a correct next read?** Yes, see maneuver 3.

## Findings

**F1. S3. `summon ports` and `summon briefing` can end a launch that starts while they run.** Not a regression. 2.3.3 behaves the same, and there `summon status --once` is affected too. `SUMMON_DEBUG=1 summon status --once` is affected in both versions.

Reproduction: use a project with an earlier, ended Rex record and at least one other live Rex workspace. Start `summon ports`. While it waits for Rex after listing the sessions, run `summon w1`. The driver `s7.mjs` holds one Rex answer for 0.9 seconds to make the timing certain. Without any added delay, three continuous debug reads damaged 15 of 18 launches (line 118).

Result: the launch exits 0 and its session runs. The read decides from the older session list that the session is gone. `briefing` and the debug status read show the workspace as stopped. The record gets an `endedAt` value, and all six files of the launch, including its manifest and pane receipts, are removed (lines 121, 123 and 125). The next status read shows `active` again, so the damage is not visible. It has two later effects. When the workspace really ends, Summon prints no end notice and takes no final snapshot (lines 122, 124 and 126, from the missing notice and the `endedAt` rule in `src/backends/rex/reconcile.ts`). After a Rex server restart, Summon cannot see that the workspace was restored, shows it as active and does not restart its commands (lines 181 to 183).

Workaround: do not run `ports` or `briefing` while a workspace starts. For an affected workspace, end its session with `rex kill` and launch it again.

Likely cause, inferred from source: one session list is shared for the whole read (`src/backends/rex/status.ts:203`). 2.3.4 drops that list when a record changed during the read, but only for reads that pass `batch` (`src/status.ts:263`, `src/backends/rex/read.ts:166`). `src/ports.ts:275` and `src/briefing.ts:146` do not pass it. The 2.3.4 notes mention neither the improvement for `status --once` and the monitor nor the remaining exposure.

**F2. S4. A status read hangs if a launch marker is a named pipe.** Not a regression. Replacing a workspace's `.active` file with a FIFO made both versions wait until the driver stopped them after 15 seconds (line 170). Summon never creates such a file, so this needs a deliberate change inside `~/.config/summon/status`. Remove the pipe to recover.

None of the eight known issues in the candidate's changelog was found to be inaccurate. The last two were checked directly. The first six were not retested.

## Skipped high-risk areas

No area of the assigned risk hypothesis was skipped. These limits apply:

- No Rex app was attached, by instruction. The second client was a CLI client, so the effect of the extra connections on the app's own display was not seen.
- Only Rex 1.0.1 was run. An older Rex was simulated by rejecting `do`.
- Host sleep during a read and a remote Rex server were not run.
- The timing of F1 in normal use was not measured. The evidence shows it under an added delay and under continuous reads.

## Fixtures and cleanup

Fixture 1 of each run held the private server and was recorded with its path, inode, PID and endpoint before use. Fixtures 2 to 5 were plain directories with the same run prefix, recorded at removal. The server's identity was checked again before each stop. Receipts: [run 1](../../agents/release-v2.3.4/charter/evidence/cleanup-v234r1.json), [run 2](../../agents/release-v2.3.4/charter/evidence/cleanup-v234r2.json). A later check of `/private/tmp` and the process table found nothing with either run prefix, and the owner's `~/.config/summon` contains no fixture name.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v234r1-1` | First private server. Its sandbox blocked `/usr/bin/login`, so panes could not start. No result was used. | Removed, server stopped |
| `summon-rel-v234r2-1` | Private server, state, projects and source home. The server was restarted twice for maneuvers 2 and 6. | Removed, server stopped |
| `summon-rel-v234r2-2` | Candidate home copies | Removed |
| `summon-rel-v234r2-3` | Baseline home copies | Removed |
| `summon-rel-v234r2-4` | Recording and failure-injecting `rex` shims | Removed |
| `summon-rel-v234r2-5` | Home for concurrency, race and monitor runs | Removed |

The first concurrency pair (lines 113 and 114) had a wrong `env.HOME` in its fixture and is not used as evidence. Lines 115 to 118 replace it.

## Charter decision

**BLOCKED pending owner disposition.** The combined read produced no wrong state, no lost record and no regression against 2.3.3. F1 (S3) and F2 (S4) exist in 2.3.3 and in the candidate, and the release notes list neither. The workflow requires the owner to accept each finding by ID, and the release notes to record its severity and reason, before release.

**Final decision. PASS with owner-accepted known issues.** Juan accepted F1 (S3) and F2 (S4) for v2.3.4 on 15 December 2026. Both exist in 2.3.3, both have a workaround, and the release notes record them. F1 is planned first for the next release. The maneuver results above remain the observations from the test.
