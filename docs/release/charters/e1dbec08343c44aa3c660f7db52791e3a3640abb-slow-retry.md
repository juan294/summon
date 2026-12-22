# Exploratory charter for the slow retry of the combined status read

Charter ID `slow-retry`. Candidate `e1dbec08343c44aa3c660f7db52791e3a3640abb` (v2.3.10, post-merge `main`). The charter ran the supplied build in `docs/agents/release-v2.3.10/charter/candidate/`, whose `dist/index.js` has SHA-256 `afee982d80ec60fbd0108e5df5a9d8908a9c5685378b00ab49b4b7962656f026`. This matches `CANDIDATE_SHA256` in `candidate/SHA256` at the start, in the middle and at the end (result log lines 1, 770, 780, 781 and 814). All 178 files in `DIST-FILES.sha256` matched at each of these times. The build was not rebuilt. Baseline `deac1f991a9215769d9a33641b7164362740d0d7` (v2.3.9), run from the installed Homebrew package `/opt/homebrew/bin/summon`, which reports 2.3.9 and resolves to `/opt/homebrew/Cellar/summon/2.3.9/libexec/lib/node_modules/summon-ws/dist/index.js`. For timing, v2.3.8 ran from `/opt/homebrew/Cellar/summon/2.3.8/libexec/lib/node_modules/summon-ws/dist/index.js`, which reports 2.3.8 (line 1). The Homebrew installation was not changed.

One fresh context, which did not write the change, ran the charter on macOS (Darwin 27.2.0, arm64) on 21 December 2026. Testing ran from 18:52 to 19:53 UTC in two rounds (lines 1 to 780 and 781 to 814), plus reading and reporting time. This is longer than the 45 minutes of the brief; the second round added Node 22 and the same-home maneuvers. The charter used private Rex 1.0.1 servers (commit `fd6318a`, API revision 31) with their own sockets, state directories, config files and HOMEs under `/private/tmp/summon-rel-v2310a1-1` (lines 9 and 789) and `/private/tmp/summon-rel-v2310a1-7` (line 751). Every `summon` process and every driver `rex` client call ran under `sandbox-exec` with a profile that denies the owner's live Rex socket directory, `~/.config/summon`, `~/.config/rex`, `/usr/bin/open`, `/usr/bin/osascript`, Ghostty and the Rex apps. A proof run showed that the same rule forms refuse a connection and a directory read, and that `osascript` cannot start (lines 10 and 790). One deviation: before the drivers existed, `summon --version` of the two Homebrew baselines ran once each outside the sandbox to check their versions. The drivers started from an empty environment (`env -i`), so no inherited `REX_*` or `SUMMON_*` variable reached a test; for the same reason the `CONC` and `CAP` variables did not reach them either, and the drivers used their defaults (6 jobs at once for the grid, a cap of 45 s per run). Homes were isolated copies, one fresh copy for each run. The project overlay `.rpi/project/rpi-explore-release.md` was read completely; it declares no overrides. Summon ran on Node 24, and on Node 22.12.0 with `LANG=C` and `SHELL=/bin/bash` where stated. The drivers, logs and the append-only result log are in `docs/agents/release-v2.3.10/charter/slow-retry/`; they were copied from the `status-deadline` drivers of 2.3.9 and adapted, and the originals were not changed. The `status-parity` charter's `summon-rel-v2310b1-*` fixtures, servers and files were not touched.

**Slow servers are simulated.** A recording shim in front of the real `rex` CLI logs each call first (start time, operation, `--timeout`, and the argv and stdin of each `rex do`), and only then delays it: `rex do` only, `rex ls` only, every call, the n-th `rex do`, or both `do` and `ls`. It can also fail `ls`, fail it once, or answer `ls` with an empty, malformed or non-JSON listing or one with half the sessions missing. A server that does not answer was made by stopping this charter's private server with SIGSTOP, after the driver checked the command line of its PID, and continuing it with SIGCONT in a `finally` block. A shim delay runs before the real `rex` starts, so a `rex do` delayed by up to about 1.1 s still answers inside Summon's process deadline of one second and a quarter; the cases "every call +1.1 s" therefore behave like a fast server in all three versions.

**Rex 1.0.1 holds at most 64 sessions on one server.** The seed launched 64 projects with 2.3.9 (line 11). Rows past 64 are synthetic records with full-form IDs of sessions that the server never had; they read as stopped.

Every claim below was reproduced in this charter unless it is marked as inferred.

## Risk hypothesis

A retry could happen when it should not: after a quick or failed listing, for two sessions without earlier roots, or once the read is already slow. A retry could use the wrong deadline or the wrong part. The decision could list a server more than once, or the ordinary reader could list it again. A busy server could exceed the documented bound of one retry in vain (about 8.25 s). The candidate could be slower than 2.3.8 by more than about a second on a silent server or a server where only `rex do` is slow, or slower than 2.3.9 on a server slow for every call. A time measured with `performance.now` could be wrong across a long wait. An interrupted read could leave a `rex` child past its deadline or change a record.

## Maneuvers

Line numbers refer to the append-only [result log](../../agents/release-v2.3.10/charter/slow-retry/results-v2310a1.jsonl). "The rule" is `min(8, max(1, ceil((sessions + distinct earlier roots) / 2)))` seconds, read from the stdin of that `rex do`. "Equal" means the same exit status, stdout and stderr after timestamps, IDs, uptimes and home paths are normalized.

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | On one home, `status --once` twice on a fast server gave equal output with one `rex do` of `1s` each time, in the candidate and in 2.3.8 (line 810: 213 ms and 177 ms; line 811). Every case of the decision table ran on fresh copies in two or more groups and gave the same decision each time, for example 16 workspaces with every call 1.5 s slower: `do 1s`, `ls`, `do 8s`, 3 `rex` processes (lines 344, 509 and 798), and a busy server: the same retry in vain with 35 processes (lines 521, 609 and 804). |
| 2 | Edit after every error | PASS | On one home with 16 workspaces and 6 earlier roots, after a read on a server slow for every call (slow mode, retry `8s`), a read on a stopped server and a read whose listing failed (`unknown` for every row), the next read on the healthy server sent one `rex do` of `1s` and was equal to the first fast read, in the candidate and in 2.3.8 (lines 810 and 811, fields `fastAfterSlowEqual`, `afterSilentEqual`, `afterFailEqual`). Slow mode does not outlive a read: in the dashboard each refresh decides again (6 calls in two refreshes, line 744). No status file changed in any of these reads (lines 810 and 811, `changedFiles` empty). |
| 3 | Interrupt mid-flow | PASS | Ctrl-C (SIGINT to the foreground group) ended summon within 5 ms and every `rex` child at once during the first read, the decision listing and the retry (lines 725, 728 and 732). SIGTERM or SIGKILL to the summon PID ended summon within 2 ms; the real `rex` child then stayed until its own deadline: the first read 541 to 566 ms (deadline 1 s), the listing 7259 ms (deadline 8 s, as the listing of 2.3.8: 7389 ms), the retry 7437 to 7477 ms (the slow deadline 8 s) (lines 726, 727, 729, 730, 733, 734 and 737). 2.3.9 left its first read for 7512 ms (line 735): its F1 kill case is fixed. No file changed and no residue was left in any of the 13 runs. |
| 4 | Use a second session or role | PASS | Two `status --once` of the same home at the same moment, every call 1.5 s slower, each made its own decision and retry (`1s`, `8s`), both showed 16 active rows in 4.5 s, and the next read was equal to the first (line 810). Six readers of different homes ran at once against one server for the whole grid and gave the same decisions as the single runs (lines 12 to 457 against 458 to 532). With two local servers in one read, each server got its own `rex do`, its own listing and its own retry, and a fast server was not slowed into a retry by the slow one (lines 752 to 769). |
| 5 | Switch locale and viewport/device | PASS | On Node 22.12.0 with `LANG=C` and `SHELL=/bin/bash`, the fast, `do`-only slow, failed-listing, every-call-slow and busy cases gave the same decisions, `rex` counts and states as on Node 24, with times within 0.4 s (lines 792 to 809 against 458 to 532). The dashboard ran in a 100-column PTY under zsh (lines 738 to 749); narrow widths are not touched by this change and were covered by the 2.3.9 charter. |
| 6 | Compare copy with outcome | FAIL | The `[2.3.10]` entry matches the mechanism: the first read waits `1s` in every one of the 311 candidate runs with a combined read (lines 12 to 809; the analyses at lines 771 to 776 find no first-read violation), a read past it lists the server once, and only a listing of a second or more leads to a retry with the 2.3.9 deadline (lines 590 to 608: 0.95 s no retry; 1.0 s and 1.05 s retry). The silent and `do`-only cases are back at 2.3.8 times (timing table below). The notes do not say that a server slow for every call now costs one second and a quarter plus one listing more than in 2.3.9 (F1). |
| 7 | Read back downstream state | PASS | 776 fixture homes held 37,798 JSON records and manifests. All parsed, all had `version` 1, the keys were the expected ones, and no lock, `.tmp` or setup file remained (line 770). No candidate run removed a file (`removed` 0 in lines 12 to 769 for the candidate). The only removals were 2.3.8 and 2.3.9 with a falsely empty first listing (lines 623 and 625; see the observations). |
| 8 | Ask "should this exist?" | PASS | The retry exists only for a server measured slow, and its cost on a busy server is bounded as documented: the retry in vain took 8245 to 8248 ms (lines 521, 524 and 609), and the read was 7.9 to 8.1 s slower than 2.3.8 (lines 521 to 526, and the monitor at lines 747 to 749). A listing of 7 s still counts correctly as slow (line 617: retry `8s`), so `performance.now` held across that wait. The trade against 2.3.9 on servers slow for every call is F1. |

Further results by changed item:

- **First read.** Every candidate `rex do` that started a server's combined read got `--timeout 1s`, for 2, 3, 5, 15, 16, 17, 30 and 64 workspaces, with one earlier root each (2, 3, 5, 16 and 64), with roots shared by two sessions (2, 5, 16 and 64), and with 100 and 130 rows in two and three scripts (lines 12 to 457, analysis at line 771). With one workspace there is no combined read.
- **The retry.** A retry happened only when the first read ran past its deadline, the listing succeeded and took one second or more, and the rule gave more than one second. It always repeated the same part with the rule's deadline: `2s` for 3 sessions or 2 sessions with roots, `3s` for 5, `4s` for 5 with 3 shared roots, `5s` for 5 with 5 roots, `8s` from 15 calls on (lines 334 to 412). Parts after it got the rule's deadline directly, and a part already slow that timed out ended the reads (lines 530 and 662: 130 rows, the second part held, `do 1s`, `do 1s`, `ls`, `do 8s`, `do 8s`). The analysis at lines 772 and 773 flags these two lines only because it looks for the retry after the first part.
- **No retry.** None for two sessions without earlier roots, even with every call 1.5 s or 3 s slower (lines 335 and 375; `do 1s`, then the ordinary reader, the same 6 processes as 2.3.8 and 2.3.9). None after a failed, malformed or non-JSON listing, quick or slow (lines 425, 615 to 639), after a listing of 0.95 s (lines 590 and 592), or when only `rex do` was slow, at 5 s or 20 s, for every size (lines 93 to 195). None when the server did not answer: the listing then fails after 8 s (lines 534 to 589).
- **Listings.** The decision listing is the ordinary reader's: in every grid case the candidate listed each server exactly as often as 2.3.8 (line 771, check "more ls than 2.3.8": 0). With a doctored first listing, the candidate lists once more than 2.3.8 for rows with earlier roots, because the read then already holds a listing that lacks those sessions and lists again (BE-M1) (lines 631, 651 and 653).
- **Process count.** On a server slow for every call the candidate starts 3 `rex` processes where 2.3.8 starts 12 to 27, or more than 30 before the cap, and 2.3.9 starts 1 (lines 497 to 514). In the `do`-only and silent cases it starts the same number as 2.3.8 (lines 467 to 490 and 575 to 589). A retry in vain costs one process more than both (line 387: 9, 2.3.8 8, 2.3.9 8; line 521: 35 against 34).
- **Several servers.** Each local server decides alone: two servers slow for every call each pay their own first read and listing (line 761, 8838 ms against 3225 ms in 2.3.9 and 67574 ms in 2.3.8); a silent second server leaves the first server's rows active in all versions (lines 767 to 769).

Time of `summon status --once` (milliseconds), one run at a time (lines 458 to 532 and 575 to 589):

| Case | 2.3.10 | 2.3.9 | 2.3.8 | Faster |
|---|---:|---:|---:|---|
| Fast server, 16 rows | 201 | 225 | 191 | Same |
| `rex do` +5 s, 5 rows | 1763 | 3761 | 1752 | 2.3.10 = 2.3.8, 2.0 s faster than 2.3.9 |
| `rex do` +20 s, 16 rows | 2661 | 9520 | 2629 | 2.3.10 = 2.3.8, 6.9 s faster than 2.3.9 |
| `rex do` +20 s, 16 rows with roots | 4410 | 11760 | 4703 | 2.3.10 = 2.3.8, 7.4 s faster than 2.3.9 |
| `rex do` +20 s, 64 rows | 6525 | 13487 | 6417 | 2.3.10 = 2.3.8, 7.0 s faster than 2.3.9 |
| `rex do` +20 s, 130 rows | 9575 | 16497 | 10007 | 2.3.10 = 2.3.8, 6.9 s faster than 2.3.9 |
| Server stopped, 2 rows | 9140 | 9139 | 9135 | Same |
| Server stopped, 5 rows | 9141 | 11149 | 9153 | 2.3.10 = 2.3.8, 2.0 s faster than 2.3.9 |
| Server stopped, 16, 64, 130 rows | 9155, 9187, 9163 | 16130, 16145, 16196 | 9166, 9152, 9190 | 2.3.10 = 2.3.8, 7.0 s faster than 2.3.9 |
| Listing fails, `rex do` +20 s, 16 rows | 1354 | 8348 | 1328 | 2.3.10 = 2.3.8 |
| Only `ls` +1.5 s, 16 rows | 145 | 154 | 172 | Same |
| Every call +1.5 s, 5 rows | 4457 | 1636 | 18306 | 2.3.9, by 2.8 s; 2.3.10 13.8 s faster than 2.3.8 |
| Every call +3 s, 5 rows | 7451 | 3167 | 34951 | 2.3.9, by 4.3 s; 2.3.10 27.5 s faster than 2.3.8 |
| Every call +1.5 s, 5 rows with roots | 4473 | 1663 | 41464 | 2.3.9, by 2.8 s; 2.3.10 37.0 s faster than 2.3.8 |
| Every call +1.5 s, 16 rows | 4458 | 1672 | over 45000 | 2.3.9, by 2.8 s |
| Every call +3 s, 16 rows | 7461 | 3161 | over 45000 | 2.3.9, by 4.3 s |
| Busy: `rex do` +20 s, `ls` +1.5 s, 16 rows | 12129 | 10982 | 4024 | 2.3.8, by 8.1 s (retry in vain) |
| Busy, 16 rows with roots | 38268 | 38688 | 30387 | 2.3.8, by 7.9 s |

The dashboard's first frame with rows, in seconds (lines 738 to 749): server stopped 9.51 (2.3.9 none within 15 s, 2.3.8 9.21); `rex do` +20 s 2.51 (2.3.9 9.45, 2.3.8 2.58); every call +1.5 s 4.49 (2.3.9 1.70, 2.3.8 none within 13 s); busy 12.16 (2.3.9 11.29, 2.3.8 4.07).

The 2.3.9 F1 is fixed: a silent server and a server slow only for `rex do` cost the same as in 2.3.8, within 0.4 s in every case, and a killed summon leaves its first read for about half a second instead of 7.5 s.

## Findings

**F1. S4. On a server slow for every call, a status read now takes one second and a quarter plus one listing longer than in 2.3.9.** This is a timing regression against 2.3.9, not against 2.3.8; the states stay correct.

Reproduction:

1. Record two or more Rex workspaces with at least three calls in all (for example 5 workspaces, or 2 with earlier roots) on one local server.
2. Make every `rex` call slower by 1.5 s or more (here a shim that delays each call).
3. Run `summon status --once`, or open `summon status`.

Result: the candidate first waits for the one-second read (1.25 s), then lists the server (one slow call), then reads again with the 2.3.9 deadline. With 16 workspaces and every call 1.5 s slower, `status --once` took 4458 ms against 1672 ms in 2.3.9 (lines 509 and 510), and 4490 ms against 1683 ms on Node 22 (lines 798 and 799); at 3 s per call 7461 ms against 3161 ms (lines 512 and 513). The dashboard's first frame came at 4.49 s against 1.70 s (lines 744 and 745). With two such servers in one read the cost is paid once for each server: 8838 ms against 3225 ms (lines 761 and 762). When the slow deadline is shorter than one call (3 workspaces, 3 s per call), the retry is in vain, and the read is also 2.3 s slower than 2.3.8 with one more `rex` process (lines 387 to 389, runs six at a time). 2.3.8 stays far slower in every case (18 s to over 45 s).

Workaround: none needed for correctness. The read stays much faster than in 2.3.8, and Ctrl-C ends it at once.

Severity: minor quality. The `[2.3.10]` notes describe the mechanism but not this cost against 2.3.9. It follows from the design: the first read must wait one second before the server can be known to be slow. Whether a real Rex server is slow for every call in this way is inferred, not seen; the shim only delays the CLI process.

Observations, not findings:

- With rows that have earlier roots, a single listing that fails once moved from mattering on the second listing to mattering on the first. When only the first listing fails or is malformed, the candidate shows `unknown` for 5 rows where 2.3.8 and 2.3.9 show `active` (candidate lines 672, 677, 688 and 693; baselines 671, 673, 678, 683, 692, 696, 699 and 702); when only the second is malformed, it is the other way round (candidate lines 679 and 686; baselines 680, 684, 687 and 690). When every listing fails, all versions agree (lines 695 to 716). A single failed listing costs one read of `unknown` in both versions; the next read recovers (line 810).
- With a first listing that answers ok but empty while the sessions exist, 2.3.8 and 2.3.9 marked one live workspace stopped and removed 4 of its files (lines 623 and 625). The candidate showed all 16 active and removed nothing (line 626), because its read already holds a listing before the first row and lists again (BE-M1). Such a listing came from the shim; a real server was not seen to give one. This is behavior of the baselines, outside this charter's change.
- On a silent server, rows with earlier roots wait for one failed listing per row in every version (lines 555 to 572), and a slow listing makes gone rows list again in every version (lines 250, 251, 524 to 526). The candidate equals 2.3.8 there.

Harness notes. The grid (lines 12 to 457), the silent group (lines 534 to 573), the bounds (lines 590 to 670) and the transient listings (lines 671 to 724) ran six jobs at once, so their times are decision evidence only; the timing table comes from single runs. In the silent group the last runs (lines 566 to 568) failed at once with a refused connection, because the stopped server's listen queue was full; the single runs at lines 575 to 589 replace them. The first interrupt driver stopped with `ESRCH` at line 731 because the retry finished before the signal; the retry cases were rerun with the listing shim stopping the server after its answer (lines 732 to 734). Runs marked `capped` were killed by the driver after 45 s; their decisions are complete, their totals are not used. A shim delay leaves its own `sleep` process when Summon kills the shim; it is not a `rex` process and ends by itself.

## Skipped high-risk areas

No area of the assigned risk hypothesis was skipped. These limits apply:

- A slow server was simulated by delaying the CLI process before the real `rex` starts, not by a server slow inside Lua or under load.
- `performance.now` was checked across a 7-second listing (line 617), not across a Mac sleep; the brief does not allow sleeping the Mac.
- The exact one-second edge of the listing measure cannot be hit with a shim: a delay of 0.95 s measured about 0.99 s and gave no retry, 1.0 s measured about 1.05 s and gave a retry (lines 590 to 608, field `lsDecisionMs` in the analysis).
- No Rex app and no real Ghostty ran. Fish and narrow terminals were not tested in this charter.

## Fixtures and cleanup

All fixtures were recorded before use: round one fixtures 1 to 6 at lines 2 to 8 and fixture 7 at line 750; round two reused the IDs 1 to 6 after round one had removed them, recorded again at lines 782 to 788. Fixture 1 held private server PID 95232 in round one (line 9) and PID 60976 in round two (line 789); fixture 7 held private server PID 86958 (line 751). The drivers stopped server 1 with SIGSTOP and continued it with SIGCONT for the silent cases and the interrupt runs, after each check of its command line, and stopped server 7 for one case (line 767).

Each teardown checked the root inode, the socket inode and the command line of each server PID, ran `rex server stop` on the private socket, and saw the process exit without force (lines 777, 778 and 812). It then removed the fixture directories and wrote the receipts `cleanup-v2310a1-round1.json` and `cleanup-v2310a1.json` (lines 779 and 813). A separate readback after the second teardown found no path that starts with `/private/tmp/summon-rel-v2310a1`, no process whose command line names such a path, and the candidate digest unchanged (line 814). No `summon-rel-v2310b1` fixture of charter `status-parity` was touched.

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v2310a1-1` | Private server 1, state, projects and source home (both rounds) | Removed, server stopped |
| `summon-rel-v2310a1-2` | Candidate home copies | Removed |
| `summon-rel-v2310a1-3` | 2.3.9 and 2.3.8 home copies | Removed |
| `summon-rel-v2310a1-4` | `rex` shims and doctored listings | Removed |
| `summon-rel-v2310a1-5` | Seed homes for each case | Removed |
| `summon-rel-v2310a1-6` | Dashboard homes (round one) | Removed |
| `summon-rel-v2310a1-7` | Private server 2 for the several-servers case | Removed, server stopped |

## Charter decision

**BLOCKED pending owner disposition.** The fix works as described: the first combined read waits one second in every case, a retry happens only after a successful listing of a second or more and uses the 2.3.9 deadline for the same part, two sessions without roots never retry, the decision listing is the ordinary reader's own, each server decides alone, a retry in vain stays within eight seconds and a quarter, and the 2.3.9 known issue is fixed for silent and `do`-only slow servers and for a killed summon. No S1, S2 or S3 defect was found. F1 (S4) is open: on a server slow for every call a status read is 2.8 to 4.3 s slower than in 2.3.9 in these runs, though still far faster than 2.3.8. The workflow requires the owner to accept it by ID, and the release notes to record its severity and reason, or a fix, before release.
