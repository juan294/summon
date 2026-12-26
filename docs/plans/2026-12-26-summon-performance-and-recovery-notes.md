# Performance and recovery implementation

Approved scope in `2026-12-26-summon-performance-and-recovery.md` covers all six phases, then local integration on `develop` and removal of the task worktree. The owner authorized continuous execution. No external publication, CI, deployment or release action is included. Summon is a local CLI. The claims here cover local files, generated scripts and terminal APIs. Application readiness, desktop presentation and successful operations against an offline service require separate evidence.

## Execution

The coordinator owns implementation, verification, integration and cleanup. The branch `local/perf-recovery-1226` in `.worktrees/perf-recovery-1226` starts at `922c33c47ae361ebc23f3e179f797690c9226dcb`. Each phase has one independent read-only reviewer. The phase commit containing each entry identifies the integrated source. Local logs and disposable fixture drivers live in `logs/perf-recovery-1226/` in the primary checkout. Each numbered dispatch record identifies the parent and SHA-256 of the source diff, excluding this handoff. The repository has no `.rpi/project/rpi-implement.md` overlay. The native implementation workflow applies without overrides.

The local baseline uses pnpm 10.29.2, Node 24.24.0, Git 2.98.0 and the frozen lockfile. The minimum runtime check uses Node 22.12.0. Each phase runs the plan's targeted checks plus typecheck, lint, build, Vitest, Lua and coverage sequentially. The standard pre-commit hook includes the full Vitest run. Test skips stay separate from the private server checks. Every paired timing uses fresh processes, one discarded pair, seven alternating pairs and full output checks. Times are milliseconds. Local raw samples and logs remain private.

Private Rex fixtures use the ownership checks in `scripts/bench-rex-status.mjs:85-142`. The coordinator owns each local allocation, the fixture clients and the teardown. The JSONL records contain the exact UUID, endpoint, process, sessions and disposal result. No owner's desktop, terminal session or database is a test target.

## Deviations

- Phase 1 review found two additional cases of unresolved evidence. A closed legacy root block does not show whether sibling panes still run. A manifest can also lack a recorded server. Both now prevent a fresh ordinary create. When no endpoint was recorded the message says so.


## Phase 1. Recover a lost create

- [x] `src/backends/rex/launch.ts:552` and `src/backends/rex/launch.ts:932` keep ownership evidence until a verified outcome. `src/backends/rex/backend.ts:222` and `src/backends/rex/backend.ts:278` check it before an ordinary launch and again under the lock. `src/commands/clean.ts:62` rejects invalid Rex identity before cleanup.
- [x] Native reproduction `r1red` left two sessions and two hook calls. The repaired build passed `python3 "$E/native.py" r1` with malformed stdout and with `LOSS=silent`. Cases `1-normal`, `1-min`, `1-before`, `1-during` and `1-late` check manifest, session, receipts, commands and hook log. A free-lock retry refused with exit 2 or reused the original session. Both pane commands ran once. Racing a live owner can run two hooks, even though only one session is created. An explicit fresh request can still duplicate work.
- [x] P1-R1 and P1-R2 fixed the closed block and missing endpoint cases and separated the original request and server from possible sessions. P1-R3 and P1-R4 added an unchanged-ID restart, the command-level contradictory-view matrix (`python3 "$E/native.py" r3`, `1-status`) and the missing timing and reply-loss controls. An earlier test lacked live markers and reached a restart. Correcting its fixture produced a verified switch. No live desktop was used. Ten private allocations, including the failing control, recorded disposal.
- [x] Simplification reused the adoption result and receipt helpers, kept forecast read-only and avoided waiting again for decided IDs. A wrong edit taking a missing view as proof of absence failed all three orphan tests. Restoration passed all three. Source diff `fdf9b39c` passed typecheck, lint, build, 810 focused tests, 60 Lua tests and coverage with 5,129 passes and 35 opt-in skips. Coverage was 96.63% statements, 93.14% branches, 97.77% functions and 98.41% lines. The next phase preserves refusal and live pacing.
