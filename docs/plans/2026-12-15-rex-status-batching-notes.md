# Rex status batching implementation

The owner approved all phases of `2026-12-15-rex-status-batching.md` in order, local integration into `develop` and removal of the task worktree. No external publication was requested. The base is `d4fbe86b9ef3a58e8c34c57a02b9bd4f93a8557d` in `/Users/juan/code/summon`. The isolated worktree is `/Users/juan/code/summon/.worktrees/rex-speed` on `perf/rex-status-batch`. The optional overlay `.rpi/project/rpi-implement.md` was absent. No overrides applied.

Source line numbers refer to the tested tree of each phase. Private verification records and raw timing samples are under `logs/rex-speed-20261215/` in the integration checkout.

## Phase 1. Current launches

- [x] Opt in only at `src/monitor.ts:469-471` and `src/monitor-read.ts:21-25`. Preserve the picker, non-reconciling reads, targeting, debug diagnostics and Ghostty. The authoritative scan at `src/status.ts:257-284` owns ordinary resolution.
- [x] Bound each local Unix group to 2 through 64 distinct sessions and roots and 65,536 input bytes. Use one fixed Lua read with autostart off, explicit targets and a one-second Rex deadline. Keep the existing process grace and 1 MiB output limit. See `src/backends/rex/status-batch.ts:1-105`.
- [x] Recheck the record, current receipts, ordered manifests and lock before accepting observations. A speculative negative can only describe an already-ended generation with no outstanding work. Use ordinary adoption and reconciliation for all changes. Share restoration, state, program severity, end eligibility and final row assembly at `src/backends/rex/status.ts:237-268,521-539`, `src/backends/rex/reconcile.ts:54-81` and `src/backends/rex/read.ts:224-236`.

### Review and repairs

The coordinator owned the production code, integration, verification and resource lifecycle. Two one-slot assignments produced the protocol tests (Archimedes) and native fixture and benchmark (McClintock). They could edit only their assigned files for twelve minutes, with no services, tests, network or Git writes. The coordinator tested and extended both drafts. Chandrasekhar independently reviewed the full candidate and each repair, read-only. The final review approved the implementation subject to the checks below. The private assignment records and original evidence are under `logs/rex-speed-20261215/` in the integration checkout.

| ID | Verified disposition on the Phase 1 source tree |
| --- | --- |
| R1 | Resolved. Recorded and manifest-only adoption both invalidate earlier listings. A live replacement stays active with its receipt intact. See `src/backends/rex/read.ts:165-174` and `src/status-batch.cli.test.ts:310-328`. |
| R2 | Resolved. Replacing a receipt invalidates the sampled view. The ordinary probe sees the closed root. See `src/backends/rex/read.ts:77-91,137-139` and `src/status-batch.cli.test.ts:330-338`. |
| R3 | Resolved. Malformed or contradictory reports retry only the program query. Explicit empty programs have no glyph. See `src/backends/rex/status-batch.ts:66-76` and `src/backends/rex/status-batch.test.ts:130-141`. |
| R4 | Resolved. Only the authoritative pass prints warnings. Warnings force ordinary resolution even when parsing discards the changed field. See `src/status-record.ts:297-305` and `src/status-batch.cli.test.ts:398-419`. |
| R5 | Resolved. A real terminal selects a partial row, replaces its identity and verifies that Enter refuses focus. A cancelled monitor child leaves no running fake Rex and the next refresh succeeds. See `src/status-batch.cli.test.ts:180-244`. |
| R6 | Resolved. Keep the original file identity even for warned or ineligible rows. Invalidate the ordinary listing if a new generation appears after another fallback. See `src/status.ts:235-253` and `src/status-batch.cli.test.ts:297-308`. |
| Cleanup | Resolved. Unfinished removal after an end marker forces ordinary recovery. Failure preserves the marker and a different generation, then the next read retries cleanup. See `src/status-batch.cli.test.ts:340-362`. |

### Evidence

The tested source tree before this handoff was `8204dc5da1ff0f25608a1745cb2588782ed73506` on Node 24.24.0, pnpm 10.29.2 and Rex 1.0.1 API 31. The regression initially made four ordinary calls for two projects (`p1-red.log`). The replacement, adoption, warning, receipt and program cases failed before their repairs. Removing the listing invalidation on a disposable copy returned stopped for two active replacements. Restoring it passed both cases (`p1-mutation-final.log`). The reuse, quality and efficiency review retained the shared parser, state helpers and the two reads needed to detect drift. No further source change followed the independent approval.

The required status target passed 379 tests in seven files, after an expanded diagnostic run had covered 640 tests in eleven files. Typecheck, lint, build and the ordinary test run passed. Vitest reported 4,749 passed and 26 opt-in skips in 126 files. The coverage run repeated those counts and measured 97.26% statements, 93.37% branches, 98.04% functions and 98.90% lines. Lua 5.1 passed all 60 cases. The new private batch suite executed one case without skips and passed. The required private restore suite passed all four cases without skips on the unchanged tree. The zero-runtime-dependency invariant, diff checks and the implementation dispatch validator passed.

`node scripts/bench-rex-status.mjs --case current --base d4fbe86b9ef3a58e8c34c57a02b9bd4f93a8557d` compared private production builds on 34 projects and 32 records. The fixture had 15 active sessions, 15 windows, 24 layers, nine minimized layers and 86 panes. Reference and candidate replies measured 103,615 and 109,935 bytes. Both entry points reduced 31 calls (one listing, 15 views, 15 program reads) to one. The single-workspace control stayed at three calls. The table medians were 1,120.69 and 178.03 ms over three alternating pairs, a 6.29× improvement against the 4× requirement. Output matched, apart from independently validated live uptime in JSON. Recorded files and sessions stayed unchanged. See `rex-status-current-bf3613b0-2b7d-4e02-ae89-f5802915060d.jsonl`.

The task-owned servers used separate sockets, state, config and homes. All eight benchmark and probe roots and all thirteen restore fixtures were verified removed, including a deliberate interruption. The JSONL records contain the PIDs, ownership, consumers, stop and disposal evidence. No owner server or app session was used. Continue to Phase 2 under the owner's all-phase instruction. Verify the live and closed historical lookup before accepting any negative.

## Phase 2. Earlier launches

- [x] Compare real live and closed block selectors across sessions. A private Rex server returned the same session and confirmed absence as the ordinary reader after attachment. Both live controls resolved to their expected sessions. See `scripts/bench-rex-status.mjs:443-481` and `rex-status-probe-c595b761-b559-472e-a43d-28d13990c00b.jsonl`.
- [x] Collect only block-only roots from eligible launches on the same local endpoint. Send up to 128 distinct historical selectors and two disjoint controls in the same process. Check result order, identity and the exact missing-block reason. Bind the results back to every original receipt. See `src/backends/rex/status-batch.ts:46-63,95-176` and `src/backends/rex/read.ts:84-103,125-187`.
- [x] Recheck the full generation, pane map, manifests, receipts and lock. Leave every write to ordinary recovery. Use the same notice at `src/backends/rex/launch.ts:200-202,694`. Verify uncertain orphans, late adoption, cleanups, minimization, snapshot and record failures, two supersessions and retry. See `src/backends/rex/launch.test.ts:688-706,1220-1254`, `src/rex-hermetic.test.ts:586-618`, `src/status.reconcile.test.ts:133-160,252-348` and `src/status-batch.cli.test.ts:415-465`.

### Review and repairs

The phase started from `236a3deb6186aa1f96de56b8f53b68b486c51697`. The tested source tree before updating these notes was `039537945ccbb0e64db8d5b81db016f6eda5cc5d`. Franklin drafted the reconciliation cases and Averroes drafted the adoption and locking cases. The coordinator integrated both drafts, checked all nine files and ran the tests. Beauvoir reviewed the original tree `8966feaf5f7593548d05d7844ec4dab4627e52ea` and approved the repaired source tree subject to verification. The assignment records are in `logs/rex-speed-20261215/phase2-dispatch.json` in the integration checkout.

| ID | Verified disposition on the Phase 2 source tree |
| --- | --- |
| P2-R1 | Resolved. A malformed block selector could be filtered before the endpoint check. A three-project regression reproduced this. Central validation now rejects the group until the selector is corrected. See `src/backends/rex/status-batch.ts:148-154` and `src/status-batch.cli.test.ts:321-331`. |
| P2-R2 | Resolved. Two servers give conflicting answers for the same IDs. Only the uncertain server repeats inspection. Both keep their files and the next valid replies recover. See `src/status-batch.cli.test.ts:361-387`. |
| P2-R3 | Resolved. A new launch or an added pane during a valid lookup discards the old results. The child returns the new identity and pane map, with the old receipt intact and no stale snapshot. See `src/status-batch.cli.test.ts:389-413`. |

### Evidence

The first production CLI regression observed eleven calls instead of one for two historical receipts. Additional failing cases identified contradictory replies, a mismatched second control after a first failure and a current restart entering the fast path. All now use the expected fallback. The reuse, quality and efficiency review retained the common pane parser and the two independent checks around the external call. On isolated copies, accepting a failed control lost the ordinary inspection and collapsing repeated notices lost two warnings. Both tests caught the errors and passed after restoration. See `p2-red.log`, `p2-hard-red.log`, `p2-history-hard-red2.log`, `p2-endpoint-red.log`, `p2-simplify.log`, `p2-mutation-final.log` and `p2-mutation-notices.log`.

The required Phase 2 command passed 357 tests across eight files. Typecheck, lint, build and the ordinary suite passed. Vitest reported 4,792 passed and 26 opt-in skips across 126 files. Coverage repeated those counts and measured 97.29% statements, 93.49% branches, 98.12% functions and 98.91% lines. Lua 5.1 passed all 60 cases. Separate required runs passed all four private restore cases and the bundled private status case, with no skips. The zero-runtime-dependency check, diff checks and implementation dispatch validator passed.

### Production measurements

The harness at `scripts/bench-rex-status.mjs:483-528,557-644,708-722,788-822` rebuilt the baseline `d4fbe86b9ef3a58e8c34c57a02b9bd4f93a8557d` and confirmed the candidate build by rebuilding it independently. It timed fresh processes in alternating order with one private server per workload and separate identical homes. Both workloads had 34 projects, 32 records, 15 active sessions, 15 windows, 24 layers, nine minimized layers and 86 panes after calibration. Each table and child count used a separate forwarding process outside the timing series.

| Workload | Pairs | Baseline median | Candidate median | Speedup | Required | Rex starts |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Current table | 3 | 772.81 ms | 126.20 ms | 6.12× | 4× | 31 to 1 |
| History table | 7 | 2,534.74 ms | 133.05 ms | 19.05× | 10× | 110 to 1 |
| History monitor child | 5 | 3,044.96 ms | 101.99 ms | 29.86× | 10× | 110 to 1 |

The current workload had one listing, 15 views and 15 program reads on each baseline entry point. The history workload spread 41 genuinely closed block IDs over 14 live and 10 ended records. Each baseline reader made 25 listings, 29 views, 41 inspections and 15 program reads. Each candidate issued one `do` call. Both single-workspace controls stayed at three calls. Reference and candidate replies measured 103,615 and 109,952 bytes for current launches, then 111,368 and 118,209 bytes with history. All 41 notices, program fields, table output and child records matched. Live uptime was checked independently against each run interval. Session state and file hashes stayed unchanged.

The coordinator recomputed all medians from the samples and matched the source, production build and benchmark digests in `p2-identity.json`. See `rex-status-current-836a79b3-07d9-406e-9270-8cef0991c4f8.jsonl` and `rex-status-history-4761ff2a-08f9-4f74-b3fc-de67f365b4b7.jsonl` in the private evidence directory. These results apply to the calibrated local fixtures. Changing, incompatible and uncertain rows can incur one extra speculative call per eligible endpoint before ordinary reads.

All fourteen server roots from the benchmark, probe and smoke runs across both phases were verified removed, including the early harness error and the interruption test. All four Phase 2 restore fixture roots were also verified removed. No task service remains. The next step is local integration and verification on `develop`, then preservation of evidence and removal of this task's worktree and branch.

### Phase 2 integration check

- [x] Local merge `fab902acd14866b189374e9dac540136749f3d2a` preserved both parent diffs exactly. The merged suite repeated the 4,792 passes, 26 opt-in skips, coverage percentages and 60 Lua passes. A second independent workflow update `ef0d53ae8b421a84a66c294e48e2305e21c91909` changed only three release overlays.
- [x] An attempted timing run in the primary checkout rejected an empty macOS Spotlight marker before measurement. The rebuilt copy lacked that file. All 180 generated files matched byte for byte. `scripts/bench-rex-status.mjs:305-317` now excludes only a top-level empty regular `.metadata_never_index` when hashing the build. The marker stays in place. Source and fixture hashes keep all files.
- [x] Carson independently reviewed the script-only correction from the merge to tree `dac15fa61a5763d3dc29046696cbeb99c268687a`. P2-F1 identified a lost directory check. The smoke case at `scripts/bench-rex-status.mjs:330-347` reproduced this and verified the repair. A symlinked root fails. A nonempty marker or another hidden file changes the digest. A disposable edit that ignored nonempty markers failed the intended assertion and passed after restoration. The required private status suite and the implementation dispatch check passed. The coordinator verified disposal of all added probes.
- [x] The corrected script measured the same production build with the empty marker present. The current table improved 6.69×, the history table 17.65× and the history child 24.31×. Source and build digests match the Phase 2 proofs. All comparisons retain the same workload, baseline, thresholds, invocation limits and output checks. See `marker-identity.json`, `marker-native-results.json`, `marker-review.txt`, `marker-dispatch.json` and `marker-dispose.log` in the evidence directory.

## Deviations

- An independent update moved `develop` to `75fd629ef4a511d7a4523b90deb41f377b38efc3` during implementation. It changed only cc-rpi files. Keep that update in the local merge and verify the combined checkout against the tested source and build. The performance comparison stays on the approved baseline.
- The merged checkout exposed an additional build-identity case on macOS. The follow-up above changes the benchmark and its smoke checks. The production files and all ordinary suite, coverage, Lua and restore inputs were unchanged.
- Phase 2 accepts an explicit empty array or empty Lua object when there is no lookup result. Mixed replies containing results and an unavailable flag are discarded. An unsupported lookup or insufficient live controls forces ordinary inspection for historical rows.
- The initial protocol tests used an array method unavailable in the project's ES2022 target. The test now reverses a copy. A second test now selects the project by name because status rows sort by state and start time.
- The owner authorized continuation across the phase boundaries and local integration. Each phase still has its own verification, review and commit.
- The offline dependency store lacked a tarball. The isolated tree used a private copy of the integration checkout's installed dependencies and generated hooks, with identical build settings and lockfile. No new dependency was installed.
- Rex 1.0.1 serializes an empty Lua table as `{}`. The protocol explicitly signals empty program replies and falls back on uncertain data. The harness uses the production bundle and a real disposable server to check that behavior.
- The initial 77 panes produced less than 100 KiB of reference data. The harness added one real tiled split to each of the nine larger sessions before measurements, as permitted by the calibration rule. Both builds used the same expanded population.
- The first smoke run caught a typo in the benchmark's table matcher. It was corrected and the smoke run passed. A monitor assertion had expected the previous all-record options. It now checks the new opt-in alongside the unchanged picker call.
- Two full restore attempts had different failures in the single-workspace fixture. The smaller layout hit the foreground safety check while Rex reported `grep`. The continuation-prompt case on a later attempt lacked the side pane setup file. The smaller layout passed in isolation and the unchanged complete suite passed 4/4. Shell readiness timing is a possible cause. It remains unconfirmed. Keep the restart checks unchanged. See `p1-restore-final.log`, `p1-restore-smaller.log`, `p1-restore-repeat.log` and `p1-restore-check.log`.
