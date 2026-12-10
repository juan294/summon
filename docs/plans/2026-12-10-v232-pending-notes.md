# Notes: 2.3.2 pending plan (implementation)

Plan: `2026-12-10-v232-pending.md` (gitignored; main checkout only). Overlay: `.rpi/project/rpi-implement.md` absent, no declared override.

## Phase 1 (started 2026-12-10, owner: "accept the plan, start phase 1")

Resource ownership (task-owned, local only; no services, databases or Docker):
- Integration worktree `/Users/juan/code/summon-v232`, branch `fix/v232-pending`, base `develop` `b879b81`. Unit 1D is done here by the integration owner.
- Unit worktrees `/Users/juan/code/summon-v232-1a`, `-1b`, `-1c` (branches `fix/v232-1a`, `-1b`, `-1c`, base `b879b81`), one implementer agent each, uncommitted changes; the integration owner moves their diffs into the integration worktree.
- Teardown: remove the three unit worktrees and branches after their diffs are integrated and reviewed; the integration worktree stays until Phase 3 is integrated into `develop`.
- No push, PR or remote action is authorized.

## Unit 1D (integration owner, in `/Users/juan/code/summon-v232`)

- N3: `liveNoteLines` (`src/ports.ts`) counts per project and reason. Test "names a project once per reason, with a count…" red: `live ports incomplete for p, p, q, p, p (unverified launch)`; green after.
- N4: `fit()` in `src/ui/progress.ts` cuts frames and transient lines to `columns - 3`, measured per draw. Two tests red (frame width 43 and 60 at 30 columns); green after.
- V4: `confirmDangerousCommands` holds the progress line from before its warning until the last answer (`src/launch-guards.ts`). Test red with only that file reverted (no clear before the warning); green after.
- Checks in the worktree: `pnpm typecheck` 0, `pnpm lint` 0, targeted vitest (progress, ports, launch-guards, session, launcher, doctor, runtime) 474 passed.

## Units 1A, 1B, 1C (implementer agents, integrated as patches)

Each agent worked only in its own worktree and file set, followed TDD (red lines reported), and ran typecheck, lint and targeted vitest there. Patches kept in the session scratchpad (`unit-1a.patch`, `unit-1b.patch`, `unit-1c.patch`) and applied cleanly to the integration worktree.

- 1A (N1, N2, O2, V3, V6d): `lockDecision` in `beforeLaunch` for both modes; held-lock dry-run note; `lockPermissionFix` in `file-lock.ts` used by the launch refusal and `summon doctor`; SIGHUP doc comment on `runWithSignalRelease`; two V6d tests. Red lines: `{ kind: 'proceed' }` vs refused; hermetic on-start marker existed before the refusal; empty note; doctor lacked the fix line.
- 1B (O1, V2, V6a-c, V7e, V9): `focusRex` lists clients first; `{ unreadable: true }` also matches absent; tests for V6a-c; dry-run `, or run summon open`; `adoptionPreview(plan)`. Red lines: call order `[focus, client-ls]`; absent file `superseded`; V7e launch tests; V9 typecheck probe.
- 1C (N5, N6, V7a, V7c, V7d): kind-specific refusal text; parse errors take the subcommand from positionals; `Flag '--fix' takes no value.`; `Flag '--layout' needs a layout name.`; control-character key gets the remove-from-file hint; Ctrl+D documented. Red lines reported for each.

## Phase 1 gate (integration worktree, all units applied, uncommitted)

`logs/phase-1/exits.txt`: typecheck 0, lint 0, build 0, test 0 (121 files, 4588 passed, 21 skipped), test:release 0 (82 passed).

## Phase 1 review, simplify and verification

- Independent review (fresh agent, read-only, plan + phase + notes + diff): CHANGES REQUESTED with 1 must-fix (doctor advised removing the config or status directory), 3 should-fix (CHANGELOG lines, ambiguous N3 count form, first V6d test hid its path) and 3 nits (tiny terminals, docs for N1/N2, end-to-end N6 test). All fixed; re-review APPROVED (plus one stale docblock removed).
- Simplify (4 parallel cleanup agents: reuse, simplification, efficiency, altitude). Applied: V7a hint uses `shownKey !== key` (same test as export; drops a second regex); doctor directory advice inline, `printLockPermissionFix` for locks only; `subcommandOf()` in `parse.ts`; duplicate no-app case removed from `rex/status.test.ts`; V6d test synchronous, no alias. Skipped with reason: shared progress-test setup (the two blocks need different stdin TTY modes); `parseArgs` tokens rewrite of usage errors (works and is tested; rewrite is wider than the fix); a stderr hook that clears any spinner frame (changes shared output behavior beyond this phase; candidate for later); `env.` kind classifier shared between `trust.ts` and `config-resolve.ts` (import cycle risk; two sites); test fixture helpers for Rex fakes (no shared helper exists; wide refactor); width module now loads with `utils.ts` (measured +1.6 KB, no time change); per-frame truncate cache (microseconds); reuse of the adoption pass's lock read (one syscall, needed before prompts); `label.startsWith("-")` wording branch in `layout-support.ts` (minor).
- Final gate on the committed tree (`logs/phase-1/exits.txt` in the integration worktree): typecheck 0, lint 0, build 0, test 0 (121 files, 4591 passed, 21 skipped), test:release 0 (82), zero deps 0, `git diff --check` 0.
- Commit: `e0d4e73` on `fix/v232-pending` (pre-commit hook chain passed).
- Native Rex on the live server (instance `aef9c193-1fb8-4ca8-b807-d7d1c0dac83b`, API 31), `logs/phase-1/native/`: `rex-lifecycle` 2/2 PASS. `rex-native` and `rex-cli` BLOCKED at their prerequisite check, no assertion ran: `Rex has no window open`; System Events counted 0 Rex windows and `CGSSessionScreenIsLocked` was `true` (screen locked). Session inventory (15 sessions) and server instance identical before and after (`cmp`).
- Native rerun after the owner unlocked the screen (same candidate `e0d4e73`, clean tree; `logs/phase-1/native/rerun/`): `rex-native` 2/2 and `rex-cli` 14/14 PASS; server instance and the 15-session inventory identical before and after (`cmp`). With the earlier `rex-lifecycle` 2/2, the native suites are 2, 2, 14 as the baseline.
- Phase 1 accepted by the owner on 2026-12-10 ("unlocked, rerun the suites and start phase 2"), conditional on these suites, which passed.
- N4 pty replay (agent, fake rex only, `env -i`, 30x24 pty, `summon session s1` with two 22-character projects; evidence `logs/phase-1/native/n4-replay/`): candidate `e0d4e73` spinner frames max 29 columns, 0 over 29, 0 residue rows, exit 0; Homebrew 2.3.1 frames 43 columns, 10 over, 10 residue rows, exit 0. VERIFIED by reading `result.json`. The fake logged 12 calls per run; no osascript or open call.
- Unit worktrees `-1a`, `-1b`, `-1c` and their branches removed after integration (no untracked or ignored files in them); patches kept in the session scratchpad.

## Phase 2 (started 2026-12-10)

Entry check: Phase 1 accepted; integration worktree `/Users/juan/code/summon-v232` at `e0d4e73`, clean. Same resource ownership as Phase 1 (no services; worktree only).

- 2A and 2B done by the integration owner in order (2B depends on 2A's state; no unit worktrees).
- 2A: `recordedSessionState` in `src/backends/rex/status.ts` (`restored` when the P10 table says `active`, the record has a launch id and `launchLiveness` is not `alive`); `restored` added to `RexWorkspaceState` and `WorkspaceState`; `isLiveState` counts it, `liveUptime` does not; readers switched: `resolveRexGeneration` (`read.ts`), adoption, `maybeSwitchToExisting` and `keptSession` (`launch.ts`), `closeRex` (`workspace.ts`); `compareStatuses` ranks active, restored, partial, then the rest.
- 2B: monitor (`restored` state, yellow half dot U+25D0 `sym.dotHalf`, legend line, sort), briefing (dot, label and hint), `summon ports` (no live read; note), ports table (dot and label), `clean` refusal hint, `inspect` reason; docs (`rex.md` five states with the reused-pid residual, `user-manual.md`, `architecture.md`, CLAUDE.md module line); CHANGELOG `### Changed`.
- Tests: `rex/status.test.ts` (4, liveness injected), hermetic `status --once` (restored then active with markers; Ghostty record bytes unchanged), monitor, briefing, ports, sort order, clean, inspect. With the production files stashed, all 10 new tests fail (`git stash push -- <11 prod files>`, then pop). The hermetic test failed first on the display (2A alone printed `active` with no uptime).
- Fixtures given the markers a real bootstrap writes (they published a running Rex launch without them): `status.reconcile.test.ts` (lost launch), `project-open.cli.test.ts` (Rex manifests, WB I1 row one), `commands/workspace.test.ts` (`seedRex`), `rex-hermetic.test.ts` (`markRunning` for the live-ports launch). `status.test.ts` and `reconcile.test.ts` mock `rex/status.js` wholesale, so `recordedSessionState` routes to their `sessionState` mock there.
- Gate (`logs/phase-2/exits.txt` in the integration worktree): typecheck 0, lint 0, build 0, test 0 (121 files, 4601 passed, 21 skipped), test:release 0 (82), zero deps 0, `git diff --check` 0.

## Deviations
- Phase 2: helper named `recordedSessionState`, not `recordedRexState` (the plan's name; same contract).
- Phase 2: the monitor shows the restored hint in the row's detail column, as for `partial` (and `status --once` prints it in full when cut), not in the footer. Same information, no footer change.
- Phase 2: the ports note reason is `workspace restored; its commands are not running; run summon <p>` (semicolon, not nested parentheses); the Phase 1 note helper prints it as `live ports incomplete for <p> (...)`.
- Phase 2: the planned `status.test.ts` cases (no `.pid`, dead `.pid`, live markers, no launch id) are in `backends/rex/status.test.ts` with injected liveness, because `status.test.ts` mocks the Rex state module; the hermetic test covers the real marker files end to end.
- Phase 2 review (fresh agent, read-only): CHANGES REQUESTED. Must-fix VERIFIED by me: a normal launch publishes its record on the create answer (`launch.ts:259`, `launcher.ts:390-412`) before the root shell writes the markers, so the first rule read every fresh launch as `restored` during shell startup (the hermetic launch-then-status case showed it). Fix: also require the root pane receipt, written after both markers in the same `&&` chain (`layout.ts:167`) and kept by a restore (`launch_files_after_restore` holds `.pane.editor`); `launchRestored` in `status-record.ts`; R1 text corrected in the plan. Should-fix: CHANGELOG named `summon list` (prints no state); now the `summon open` picker. Nits fixed: "N active" counts (briefing, monitor header, `status --once` header, picker header) use `isRunningState` and leave `restored` out; `stillRunningNotice` reads through `recordedSessionState` and says `is still open (restored by Rex after a server restart)`; comment placement in `project-open.cli.test.ts`. Three test files carried hand-copied `isLiveState` rules (launcher, runtime, project); they now use the real functions.
- Phase 2 re-review: APPROVED (753 tests in 7 files run by the reviewer). Carried to Phase 3: when the root pane is not in `record.rex.blocks` (unverified at adoption), the check is skipped and the state stays `active` (safe direction); Phase 3 must treat that record as not restorable, never as running.
- Phase 2 simplify (4 parallel cleanup agents). Applied: `ports.ts` uses `isRunningState`; monitor `isRunningState` delegates to the record-layer rule; new `src/ui/state-style.ts` (`stateColor`, `stateDot`, `styledDot`), the one state-to-dot-and-color table for the monitor (re-exported), the briefing and the `summon ports` table (dots now use `sym.*`); split `WorkspaceState` JSDoc merged; `compareStatuses` rank hoisted to `STATE_RANK`; dead `sessionState` mock keys removed (status, reconcile, launcher tests; describe title updated); `seedRex` uses `launchArtifactPaths`. Efficiency: none (the new import adds no module to startup or a lazy chunk; marker checks are microseconds beside each `rex` spawn). Skipped with reason: making `sessionState` private (the P10 table tests in `rex/status.test.ts` and `launch.test.ts` call it directly); passing the record as-is at every `recordedSessionState` call (`launch.ts` passes a refreshed identity, not `record.rex`); a shared marker fixture (two of the four suites run the built CLI under a sandbox HOME, so no in-process helper reaches them); one sort table for `compareStatuses` and the monitor (they differ: stopped and unknown tie in one, not the other).
- Final Phase 2 gate after simplify (`logs/phase-2/exits.txt`): typecheck 0, lint 0, build 0, test 0 (4604 passed, 21 skipped), test:release 0 (82), zero deps 0, `git diff --check` 0.
- Phase 2 commit: `f8b2360` on `fix/v232-pending` (pre-commit hook chain passed; 32 files; tree clean). Not pushed. Next: owner acceptance of Phase 2, then Phase 3 (relaunch).
- Phase 2 residual (INFERRED from the existing design): markers and pane files are local files, so a Rex server on another host could not verify any launch before this change either; `restored` adds no new limit there.

- N3 wording. Plan said: `live ports incomplete for p (4 unverified launches)`. Found: the reason text is generic (`unverified launch` is one reason among several). Chose: `live ports incomplete for p ×4, q (unverified launch)` (first written as `p (4 launches)`; the shipped form is `p ×4`). Why: keeps one rule for every reason; the count reads the same for each.
- 1C: `UnprintableValueError` derives the kind from the key (`env.` prefix = env rule), so `config-resolve.ts` is unchanged. `validateLayoutOrExit(value, label, command?)` (it already had a label). `summon set layout ""` says `layout needs a layout name.` with the `summon set --help` hint.
- 1B: V6b calls `RexWorkspace.reviewLaunches(project, null)` with the record unreadable, because `clean --orphans` (`src/commands/clean.ts:43-46`) stops at an unreadable record before review. V9 red was a typecheck probe, removed after.
- 1A: N2 uses `note()` with the plan's exact text (P1), because `realRunReports` prefixes `a real run reports:`. V6d covers the race at adoption time (switch in `beforeLaunch`) and after the unlocked decision (re-decided in `exclusiveLaunch`). `backend.test.ts` mocks `paths.js` file-wide (private temp home). The real-run lock check runs after late adoption, still before any prompt or on-start.

## Phase 3 (started 2026-12-10)

Entry check: Phase 2 accepted by the owner (2026-12-10, "accept phase 2, start phase 3"). Integration worktree `/Users/juan/code/summon-v232` on `fix/v232-pending` at `f8b2360`, clean. Same resource ownership (no services; the private Rex server for `rex-restore` is task-owned, its socket and state dir recorded when started).

Deviations from the phase-3 contract (recorded 2026-12-10, before review):

- D3-1: the relaunch lives in a new module `src/backends/rex/relaunch.ts` (`planRelaunch`, `relaunchRestored`, `endPreviousLaunch`, `relaunchPreview`, `paneSetupScriptsPreview`), not in `launch.ts`. Reason: `launch.ts` is already the largest Rex module; the relaunch shares no state with `createWorkspace`.
- D3-2: `LaunchDecision` `{ kind: "relaunch" }` carries no `preview` field. The backend keeps the `RelaunchTarget` through `SwitchDeps.onRelaunch`, and the dry run prints the `-- Restart:` header and each pane's setup script through `dryRun`.
- D3-3: `TerminalBackend.exclusiveLaunch` gained an optional `launchId` argument, so the backend can end the previous launch after the new record is published.
- D3-4: adoption (`planAdoption`/`walkAdoption`) and `clean --orphans` (`reviewOrphan`) gained the same-session rule: an orphan manifest on the recorded session is an interrupted relaunch (adopted while the record reads `restored`, else its files are removed with "Summon restarted its Rex session").
- D3-5: a relaunch is always decided again under the launch lock, even when the record did not change, because a pane's foreground program can change during the prompts (backend test "D6 (R7)").
- D3-6: the Ctrl+U byte is proven only in the private-server E2E. In the unit test the shell reads a pipe, not a tty, so the typed line is run without its first byte.
- D3-7: Phase 2 carry-over (root pane missing from the record): the refresh maps the root from its own receipt, then the workspace relaunches; without a receipt it is switched to, as before.
- Residuals (accepted for 2.3.2, documented): a sidebar block with no command gets no env when it is not at a shell; block labels are not updated after a command change.

Evidence so far (tree f8b2360+dirty):
- Failing-first: with the 9 production files stashed and `relaunch.ts` moved away, 12 of the new tests failed and `relaunch-setup.test.ts` failed to load; restored tree 18 changed paths, rebuild 0.
- `pnpm typecheck` 0, `pnpm lint` 0, `pnpm build` 0, `pnpm test` 4629 passed / 22 skipped (logs/phase-3/test.log in the worktree), `pnpm test:release` 82/82, `pnpm test:lua` 60/60, zero-deps 0, `git diff --check` 0.
- `rex-restore` E2E on a private server (`SUMMON_REX_E2E_REQUIRED=1`): 1 passed in 11.8 s; live session count 15 before and 15 after; no `summon-rex-restore-*` temp root left.

Review and simplify (2026-12-10): one correctness reviewer and three simplify reviewers (reuse, simplification, efficiency+altitude), all read-only.

Fixed (correctness):
- R-1 (important): a Summon run inside one of the restored panes read its own pane as "runs node" and refused with a misleading hint (or left that pane unstarted). `planRelaunch` now refuses first, by `REX_BLOCK`, with "this summon runs in its pane <name>. Run summon <p> from a Rex tab outside the workspace, or run summon <p> --new-window." (launch.test "refuses when this summon runs inside one of the restored panes").
- R-2 (important): an interrupted relaunch was adopted with only the root pane restarted and no hint. The adoption now names the panes whose setup file is still there: "its restart was interrupted: <panes> did not restart; summon <p> --new-window starts the full layout" (launch.test adoption case).
- R-3: the monitor's Enter key focused a restored row. It now uses `isRunningState`, so a restored row launches (monitor.test "D6: Enter on a restored row launches it").
- R-4: a layout whose first pane is not the restored root failed only in the real run, and the dry run previewed success. One `typedPanes` check now serves both (relaunch-setup.test "a layout whose first pane is not the restored root").
- R-5: `lockDecision` skipped the early unreadable-lock refusal for a relaunch. The Rex backend now maps its relaunch to `proceed` at the port, so the check applies (backend.test "N1 with D6").
- R-6: panes added to the layout since the original launch were recorded without blocks, so the launch could never end. The relaunch now records only the panes the restored session has (`BackendLaunchResult.panes`, relaunch-setup.test "a pane the restored session lacks").
- R-7: a root write with an unknown outcome (a timeout) removed the new launch's files, even when the line may have arrived. Those files are now kept, and the error says how to go on (rex-hermetic "a root write whose outcome is unknown"; the fake's refusal now prints a server error, `conflict`).
- R-9: the manifest was written before the root check. The check now runs first.
- Residual (accepted, documented in this note): R-8. A pane running a shell script (`bash`/`sh` by process name) counts as a shell prompt; the process name alone cannot tell them apart.

Applied (simplify, no behavior change): the relaunch target returns as a Rex-only `SwitchDecision` kind (no `onRelaunch` callback, no cast; the port `LaunchDecision` and the launcher's dry-run branch are back to their f8b2360 form); `.finally` for the progress line; one `removeLaunchFiles` helper; one `typedPanes` list for the real run and the dry run; destructuring instead of a cast; `leftPanes`; `removePaneSetup` (single); `paneSetupLine`, `RestoredPane`, `RelaunchResult` no longer exported; `blockCall`/`answer` exported from `status.ts` and reused; `removeSetupLine` shared by the Ghostty root setup and the pane setup script; the root pane is read first, and a refusal reads no other pane; flat same-session guards in `planAdoption`; `isRunningState` in `openRow`; the E2E uses the harness `until`.

Skipped (with reason): running the other-pane writes in parallel (the order and the per-pane notes are simpler sequential; N is small); deriving `paneOrder`/labels without `buildSessionCreateRequest` (needs a new layout export for a cold path); passing the record through `reviewLaunches` (port change, cold path); folding the same-session rule into `earlierSessionFate` (wider change to a shared decision); reusing `rexGate` in `rex-restore` (it probes the default server and an app client, which this private-server suite must not need); `rootOf` in `types.ts` (low value).

Deviation D3-2 is superseded: the port has no `relaunch` kind. The Rex backend maps its own `relaunch` decision to `proceed`; the port gained only the optional `exclusiveLaunch` `launchId` and `BackendLaunchResult.panes`.

Gate after the repairs (tree f8b2360+dirty; the 7 new review tests were written against the fixed code, so their failing-first state is INFERRED, not proven):
- `pnpm typecheck` 0, `pnpm lint` 0, `pnpm build` 0, `pnpm test` 4635 passed / 22 skipped, `pnpm test:release` 82/82, `pnpm test:lua` 60/60, zero-deps 0, `git diff --check` 0, `src/shell-escape.lint.test.ts` present.
- Native, one at a time: `rex-restore` (private server) 1 passed; `rex-native` 2 passed; `rex-lifecycle` 2 passed; `rex-cli` 14 passed (all `SUMMON_REX_E2E_REQUIRED=1`, logs in the worktree `logs/phase-3/native/`). Live session ids identical before and after (15). No `summon-rex-restore-*` root left.
- Ghostty: unit tests pass (the Ghostty root setup text is unchanged); real Ghostty A9 stays in the release gate.

Phase 3 accepted by the owner (2026-12-10, "accept phase 3, run rpi-validate"). Commit ff01df8 on fix/v232-pending.

## Validation repair (2026-12-10, owner: "fix the validation findings")

Report: `docs/agents/validation-report.md` (V1 to V16). Repairs on `fix/v232-pending`, uncommitted until the gate passes:

- V1: kept Enter = restart (matches `summon open`, the picker, the hint and the docs); plan R6 and phase-2 text amended. Reversible if the owner prefers focus.
- V2: `launchRestored` also reads `restored` when the root setup file of the launch is older than `RESTART_GRACE_MS` (10 s) and there is no receipt and no live marker. Tests: `status.test.ts` grace test, hermetic `phi` (both failed before the fix). Plan stuck-state row amended.
- V3, V8: `docs/rex.md` restored row and relaunch paragraph match the code (focus hint, picker, unreadable panes, per restarted pane, grace, unconfirmed sweep, exit 1 before prompts).
- V4: help for status TUI and `open`; "Ghostty-restored panes" in `--no-clean`, `clean` and completions (V-H-3).
- V5: `summon focus` on a restored workspace prints the reason as a note (`backends/rex/workspace.ts`). Hermetic `chi`.
- V6: unit tests in `relaunch-setup.test.ts` for no root pane, unreadable root, unreadable non-root, non-root write failure, setup-file write failure, `endPreviousLaunch` without a manifest, guard and removal failure.
- V7: `xi` asserts `restored` and a successful retry.
- V9: module tables (state-style, rex-restore E2E, relaunch and status dependencies).
- V10: CHANGELOG lines for the two refusals, the grace, picker and focus, `summon set layout ""`, N3 and V7e wording, O1 names `summon focus`.
- V11: new optional port hook `TerminalBackend.checkLayout(paneNames)`; the launcher calls it after the wizard, before every prompt and on-start; Rex refuses with `layoutRootMismatch`. `typedPanes` keeps the check as a backstop. Hermetic `psi` (failed before the fix).
- V12: relaunch manifests carry `restarts: <sessionId>` (optional field, no schema bump); `endPreviousLaunch` also removes the files of unconfirmed relaunches of that session. `upsilon` asserts it (failed before the fix); parse test in `launch-identity.test.ts`.
- V13: real Rex 1.0.1 refusal for a write to a closed block, probed on a private server: `Error: block target "<id>" not found`, exit 3. The fake now prints that text.
- V15: hermetic N2 test: dry run during a held lock, exit 0, note, preview, no file written, the lock untouched.
- V16: monitor test title, JSDoc order, exact V9 refusal text. Not changed: `summon session` prints `Launched` for a relaunch (session output is shared by both backends; recorded as a nit).

Independent review of the repair diff (fresh agent, read-only): areas V2, V11, V5 and docs clean. Findings fixed:
- F1 (minor): the V12 sweep now keeps a relaunch whose root line ran (root receipt or live markers) and matches the server too (F5). Unit test "endPreviousLaunch removes an unconfirmed restart ..." failed without the filter. Residual: a relaunch that ran but was not adopted (adoption settled by an unknown entry) can be relaunched again only when its root pane is back at a shell prompt, since `planRelaunch` refuses a root pane that runs a program.
- F2: the grace test reads the rewritten file's own mtime.
- F3: the `relaunch-setup` record fixture has a valid window id, so the Rex identity parses.
- F4: the non-root write test no longer hides its assertions behind `if (third)`.
- Lua picker header names the restored case.

Repair gate (tree committed as 310a482, logs in the worktree `logs/repair/`): typecheck 0, lint 0, build 0, `pnpm test` 4646 passed / 22 skipped, `test:release` 82/82, `test:lua` 60/60, `test:coverage` 0 (all files 97.12 / 93.28 / 97.63 / 98.64; relaunch.ts 88.09 lines, was 63.7), zero-deps 0, `git diff --check` 0. `rex-restore` (private server, required mode) 1 passed; live session ids identical before and after (15); no temp root left. Pre-commit hook passed at commit (4646). Not rerun: live `rex-native`, `rex-lifecycle`, `rex-cli` (last green on ff01df8) and real Ghostty A9; both belong to the release gate.
