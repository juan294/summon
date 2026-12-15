# Rex status batching implementation

The owner approved all phases of `2026-12-15-rex-status-batching.md` in order, local integration into `develop` and removal of the task worktree. No external publication was requested. The base is `d4fbe86b9ef3a58e8c34c57a02b9bd4f93a8557d` in `/Users/juan/code/summon`. The isolated worktree is `/Users/juan/code/summon/.worktrees/rex-speed` on `perf/rex-status-batch`. The optional overlay `.rpi/project/rpi-implement.md` was absent. No overrides applied.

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

## Deviations

- The owner authorized continuation across the phase boundaries and local integration. Each phase still has its own verification, review and commit.
- The offline dependency store lacked a tarball. The isolated tree used a private copy of the integration checkout's installed dependencies and generated hooks, with identical build settings and lockfile. No new dependency was installed.
- Rex 1.0.1 serializes an empty Lua table as `{}`. The protocol explicitly signals empty program replies and falls back on uncertain data. The harness uses the production bundle and a real disposable server to check that behavior.
- The initial 77 panes produced less than 100 KiB of reference data. The harness added one real tiled split to each of the nine larger sessions before measurements, as permitted by the calibration rule. Both builds used the same expanded population.
- The first smoke run caught a typo in the benchmark's table matcher. It was corrected and the smoke run passed. A monitor assertion had expected the previous all-record options. It now checks the new opt-in alongside the unchanged picker call.
- Two full restore attempts had different failures in the single-workspace fixture. The smaller layout hit the foreground safety check while Rex reported `grep`. The continuation-prompt case on a later attempt lacked the side pane setup file. The smaller layout passed in isolation and the unchanged complete suite passed 4/4. Shell readiness timing is a possible cause. It remains unconfirmed. Keep the restart checks unchanged. See `p1-restore-final.log`, `p1-restore-smaller.log`, `p1-restore-repeat.log` and `p1-restore-check.log`.
