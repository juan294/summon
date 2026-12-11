# Plan: Summon 2.3.3, the 12 known issues of v2.3.2

Date: 2026-12-11. Base: `develop` at `7688567` (clean, equal to `origin/develop`; CI, CodeQL and Coverage green on it per `docs/agents/release-v2.3.2/handoff.md`, Close-out). Workflow: `rpi-plan`. No project overlay exists for `rpi-plan` (`.rpi/project/rpi-plan.md` is absent), so no declared override applies.

Phase files: `docs/plans/2026-12-11-v233-known-issues-phases/phase-1.md`, `phase-2.md`.

## Objective

Fix the 12 known issues in CHANGELOG `## [2.3.2]` `### Known issues` (3 S3, 9 S4), so that 2.3.3 ships with none of them. Sources: the charter reports `docs/release/charters/0c2714baa41bacd08b2ed16cfaccff749f08104a-rex-restored-relaunch.md` (A) and `…-locks-output-flags.md` (B), the residuals in `docs/plans/2026-12-10-v232-pending-notes.md:103`, `:135`, `:138`, and `docs/agents/validation-report.md` V16.

Out of scope: the charter observations that are not known issues (A "Observations" a and b; B maneuver 8 notes on the dry-run `summon open` advice and the doctor `--fix` footer), C1/F10 (waits on Rex), the old feature backlog. Release, version bump and publication need `/rpi-release` with its own authorization.

## Issue register

Every location below was read at `7688567` in this session.

| ID | Sev | Source | Issue | Cause | Phase |
|---|---|---|---|---|---|
| KI-1 | S3 | A F1 | The dry-run `-- Restart:` line names restored panes the current layout does not have; the real run leaves them at the shell, says nothing and drops them from the record | `relaunchPreview` lists every restored shell pane (`src/backends/rex/relaunch.ts:91-99`); `typedPanes` types only the layout's panes (`:116-126`); `relaunchRestored` records only layout panes that the restored record has (`:182`, `:184`) and has no note for the rest | 1 |
| KI-2 | S3 | A F2 | A root shell at a continuation prompt absorbs the restart line; every run reports success, the state reads `restored` again after 10 s | After a delivered root write (`relaunch.ts:212`) the relaunch never checks that the line ran; success is printed by `relaunchRex` (`src/backends/rex/backend.ts:181`). Ctrl+U in the typed data clears only the current continuation line | 1 |
| KI-3 | S3 | R-8 (`v232-pending-notes.md:103`) | A pane running a shell script (`bash`, `sh` by process name) counts as a shell prompt, so a restart can type into the script | `restoredPane` tests only the foreground name against `SHELLS` (`relaunch.ts:26`, `:47-54`) | 1 |
| KI-4 | S4 | validation F1 residual (`v232-pending-notes.md:138`) | A restart whose root line ran but was not adopted (adoption settled by an unverifiable entry) can be restarted again only when its root pane is back at a shell; otherwise `summon <p>` refuses "its root pane runs <program>" although the restart is running | `maybeSwitchToExisting` relaunches or refuses on `restored` (`src/backends/rex/launch.ts:958-961`); `planRelaunch` refuses a non-shell root (`relaunch.ts:75-82`) without looking for a running restart of the same session | 1 |
| KI-5 | S4 | A F3 | A retry after an undelivered restart says the earlier launch "never confirmed its session; summon clean --orphans names it", then removes that launch's files in the same run | The launch-path adoption reports a manifest whose root receipt is absent (`launch.ts:679`); `endPreviousLaunch` then removes unconfirmed restarts of the session (`relaunch.ts:259-261`) and reports nothing on success | 1 |
| KI-6 | S4 | A F4 | After an interrupted restart, the first status read adopts the new launch and only the second removes the earlier launch's files (and the not-restarted pane's 0600 setup file stays for the adopted launch's life); `docs/rex.md` says one read does both | `walkAdoption` publishes the adopted record (`launch.ts:821-825`) but removes the earlier record's files only on a later pass, when that manifest is no longer `gen` and the record is no longer `restored` (`:692-693`); `notRestarted` setup files (`:721`) are only reported | 1 |
| KI-7 | S4 | A F5 | Once a pane is dropped from the record, later restarts call it "not in the restored session" while `rex block ls` lists it, and the dry run omits the note | Text at `relaunch.ts:234` names the session, but `restoredNames` is built from the record's blocks (`:182`); the dry run returns `notes: []` (`backend.ts:336-337`) | 1 |
| KI-8 | S4 | V16 | `summon session` prints `Launched` for a workspace it restarted in place | `LaunchOutcome` has no restart value (`src/launcher.ts:220`, `:436`); labels in `src/commands/session.ts:143` | 1 |
| KI-9 | S4 | B F1 | The `.summon` trust question and the first-run setup come before the unreadable-lock refusal | Trust gate at `src/launcher.ts:232` runs before the backend's `beforeLaunch` (`:248`), where the Rex backend checks the lock (`backend.ts:69-70`); the first-run wizard runs in `src/index.ts:195`, before `launch()` | 2 |
| KI-10 | S4 | B F2 | `summon config` shows no removal hint for an `env.*` key whose name has a control character | The hint prints only with a suffix (`src/commands/config.ts:150-154`); env keys get a suffix only when denylisted (`:140-141`) | 2 |
| KI-11 | S4 | B F3 | Ghostty path, narrow terminal: the ready line follows the last spinner frame on the same line and wraps; the stderr label wraps too | `withLaunchSpinner` writes the full label to stderr (`src/backends/ghostty/backend.ts:48`) and the ready line is written inside `fn` (`:330`), before `line.clear()` (`:61`) | 2 |
| KI-12 | S4 | B F4 | `summon status --once` repeats a project's launch notes under each of its rows | `manifestRows` passes the one `notices` array to every row (`src/status.ts:118`); the monitor prints each row's notices (`src/monitor.ts:483`) | 2 |

## Evidence for KI-3 (live probe, this session)

VERIFIED on the owner's Rex 1.0.1 server, read-only `rex block call process` on existing panes (no write, no session change): 10 panes at a prompt answered `foreground: zsh`, `child: login <pid>`, `ancestors: [login <same pid>]`; 4 panes running a program (`claude`, `codex`, `lazygit`, `node`) answered `ancestors: [zsh, login]`. So a pane's own shell is the foreground whose only ancestor is the pane's child process, and a script or program typed at the prompt has the pane's shell as an extra ancestor. `argv0` is `/bin/zsh`, not `-zsh`, so a leading dash is not a usable signal.

## Decisions

Routine choices from repository evidence, open to owner steering at plan review.

| ID | Decision | Reason |
|---|---|---|
| P1 (KI-1) | `relaunchPreview` takes the layout input and lists exactly the panes `typedPanes` types. Both runs name restored shell panes the layout does not have, with the same text: `not in this layout: <panes>; they stay at their shell prompt (summon <p> --new-window starts the new layout)`. One function builds the notes for both runs. | The dry run must preview the real run; the real run must say what it leaves. |
| P2 (KI-2) | After a delivered root write, the relaunch waits for the root pane's receipt, like a create waits for its token (8 s, `launch.ts:217`, polling through `pollUntil`). Only then does it type the other panes. With no receipt in time it fails, exit 1, before typing any other pane: `the root pane of [<p>] did not run the restart line within 8 s; it may be at a continuation prompt (for example after an unclosed quote). Press Ctrl+C in that pane, then run summon <p> again.` The launch's files stay (the line may still run; P13 adoption and the 10 s grace work as today), and the next run's sweep removes them (with KI-5's notice). Rejected: typing Ctrl+C before the line (it would interrupt a program started in the race window, and a script under KI-3); docs only (keeps the false success). | Success is printed only for a restart that ran; the failure names the cause and the fix. |
| P3 (KI-3) | A pane is at a shell prompt only when its foreground name is in `SHELLS` and its foreground is the pane's own shell: `foreground.pid === child.pid`, or every entry of `ancestors` is the `child` process. A shell with another ancestor (a script, a shell typed at the prompt) is a program: the root refuses with today's text (`its root pane runs bash`), another pane is left and named. An answer without `ancestors` or `child` keeps today's name rule (older Rex), stated in `docs/rex.md`. | Live probe above; no extra Rex call. |
| P4 (KI-4) | When the record reads `restored` and a restart manifest of the same session and server ran (`relaunchRan`, `relaunch.ts:244-248`: live markers), `maybeSwitchToExisting` does not relaunch or refuse: it shows the session as a switch, with one note: `its restart <id> is running but not adopted yet; summon status retries the adoption`. The dry run previews the same switch. | The workspace runs; never type into it and never refuse with a wrong cause. |
| P5 (KI-5) | On the launch path (`forLaunch`), a manifest that restarts the recorded `restored` session and whose root never ran is not reported by the adoption (the relaunch sweep owns it). `endPreviousLaunch` returns a routine notice for what it removed: `removed the files of an earlier restart <id> that never ran`. If the launch does not relaunch (refused, `--new-window`), the files stay and the next status read reports them as today. | One line that matches the outcome. |
| P6 (KI-6) | When PASS 2 adopts a restart of the recorded `restored` session, it ends the earlier record's launch in the same pass: after the publish, under the adopted launch's expectation, it removes the earlier launch's files (the `endPreviousLaunch` file set) and the adopted launch's setup files for `notRestarted` panes (that line never reached them). The dry-run walk forecasts the same notices (`walkAdoption` steps). `docs/rex.md` stays as written (now true). | One read does both; no 0600 env file is left behind. |
| P7 (KI-7) | The note says what Summon knows: `not recorded for the restored session: <panes>; summon <p> --new-window starts the full layout`. The dry run prints it too (shared with P1's notes). Summon does not try to find the dropped pane's block by label. | Rex may still have the block; Summon cannot tell which it is. |
| P8 (KI-8) | `LaunchOutcome` gains `"restarted"`. The Rex backend marks a relaunch in its launch result; the launcher returns `"restarted"`; `summon session` prints `Restarted`. Other `launch()` callers ignore the value (`src/commands/project.ts:162`, `src/index.ts:278`, `src/monitor.ts:776`). | The output names what happened. |
| P9 (KI-9) | A new optional backend hook, `preflight(project, { dryRun })`, runs in `launch()` before the trust gate. The launcher resolves the backend context, project name and backend before `resolveConfig` (none of them reads config: `launcher.ts:239-243`). The Rex backend's hook refuses an unreadable launch lock with today's text and exit code (the dry run prints its refusal line). The first-run wizard of a new install (`index.ts:195`) keeps its place: it runs before any project is read, and a new install has no launch lock. The 2.3.3 CHANGELOG says "before the trust question, any launch prompt and on-start". | The refusal comes before every project prompt; the wizard is program setup, not a launch step. |
| P10 (KI-10) | An `env.*` key whose name is invalid (`invalidEnvName`) gets the suffix `(invalid name — every launch ignores it)`, so the existing file-only hint prints (`config.ts:152-153`). | Same rule as unknown keys. |
| P11 (KI-11) | Ghostty: the ready line is written after the spinner line is cleared (moved out of `fn`, still guarded by `unlessTerminalGone`); the stderr label is cut to the terminal width minus 3 with `truncate` when stderr is a TTY (the 2.3.2 frame rule, `src/ui/progress.ts`); a piped stderr keeps the full label. | Same width rule as the Rex path; pipelines unchanged. |
| P12 (KI-12) | `manifestRows` attaches the project's notices to its first row only. | One note per fact. |

## Phases

| Phase | Items | Production files | Units |
|---|---|---|---|
| 1. Restored-session restart | KI-1 to KI-8 | `src/backends/rex/{relaunch,launch,backend}.ts`, `src/backends/port.ts`, `src/launcher.ts`, `src/commands/session.ts`, `docs/rex.md` | 1A, 1B, 1C, 1D, sequential (shared files) |
| 2. Locks, config and output | KI-9 to KI-12 | `src/launcher.ts`, `src/backends/port.ts`, `src/backends/rex/backend.ts`, `src/commands/config.ts`, `src/backends/ghostty/backend.ts`, `src/status.ts`, `docs/user-manual.md` | 2A, 2B, 2C, 2D, all `[batch-eligible]` |

Phases run and are accepted in order. Inside Phase 2 the units have no file overlap and may run in separate local worktrees with one integration owner; no working branch is pushed and no PR is created. Only the integration owner edits `CHANGELOG.md` (`## [Unreleased]`).

## Verification (every phase)

Automated, sequential, in the integration worktree after the phase's units are merged locally:

```bash
pnpm typecheck && pnpm lint && pnpm build && pnpm test
pnpm test:release
```

`pnpm test:lua` at the end of Phase 2 (the picker contract is unchanged, so it must stay green). TDD: each unit's listed tests fail on `7688567` behavior first, then pass.

Native checks on the owner machine, never against the owner's own workspaces, per `docs/release/rex-e2e-guide.md`:

- After Phase 1: `src/e2e/rex-restore.test.ts` against a private Rex server (`rex server run --restore=true` on its own socket and state directory), extended with three cases: a root pane at a continuation prompt (KI-2), a root pane running `bash script.sh` (KI-3), and a restored pane outside a smaller layout (KI-1). Then `rex-native`, `rex-lifecycle`, `rex-cli` one at a time against the live server (baseline 2, 2, 14).
- After Phase 2: a pty replay at 30 columns of the Ghostty path with a fake `osascript` (charter B F3 method) and of `summon status --once` with three lost launches (B F4).

Real Ghostty A9 (25 cases) stays in the release gate.

## Stuck states and recovery

| State | Who sees it and what | How it ends | Proving test |
|---|---|---|---|
| Root pane did not run the restart line in 8 s (KI-2) | The user: the P2 error, exit 1; no other pane typed | The user presses Ctrl+C in the root pane and reruns; the rerun removes the earlier restart's files and says so (P5). If the line runs late, the next status read adopts it (P13) | 1B: fake write with no receipt fails with the text, no write to other blocks, files kept; rerun with a receipt restarts and prints the P5 notice. E2E: continuation prompt case |
| Root pane runs a shell script (KI-3) | The user: `... its root pane runs bash. Close that program and retry, or run summon <p> --new-window.`, exit 2 | The user ends the script, or uses `--new-window` (printed) | 1A: fake `process` answer with `ancestors [zsh, login]` refuses; with `[login]` it types. E2E: script case |
| Rex answers without `ancestors` (older Rex) | Nobody at once; today's name rule applies | Documented in `docs/rex.md` | 1A: answer without `ancestors` keeps today's result |
| Restart ran but is not adopted (KI-4) | The user: the switch line plus `its restart <id> is running but not adopted yet; summon status retries the adoption` | Automatic: a later status read adopts it once the unverifiable entry resolves; the printed command retries it | 1C: restored record, live markers of a same-session restart, root runs `sleep`: switch with the note, no write, no refusal |
| Launch lock held during the 8 s receipt wait | A concurrent `summon <p>` waits on the lock as today | Automatic: the lock is released when the wait ends | 1B: the wait runs inside `exclusiveLaunch`; existing concurrency test still passes; the lock worst-case comment in `src/status-record.ts:242-243` counts it |
| Unreadable launch lock, now before trust (KI-9) | The user: today's refusal text, exit 2, before the trust question | The user fixes or removes the lock; the next launch asks trust as usual | 2A: untrusted `.summon` plus mode-000 lock: refusal, no trust prompt, `trust.json` unchanged; after `chmod 700` the trust prompt appears |

## Consumer sweep

| Change | Search command | Consumers | Disposition |
|---|---|---|---|
| Shell-prompt rule (KI-3) | `grep -rn "restoredPane\|foreground" src` | `relaunch.ts:47` (only caller `planRelaunch`, `:74`, `:83`); fixtures `src/rex-hermetic.test.ts:142-144`, `:160`, `:675` (`ZSH` has no `ancestors`), `src/backends/rex/backend.test.ts:489`; `src/e2e/rex-restore.test.ts`. `launcher-tab.ts:41-44` reads `foreground` for another purpose | 1A updates the fixtures to the real shape and keeps one case without `ancestors`; `launcher-tab.ts` excluded (it compares a pid, unchanged) |
| `relaunchPreview(target, input)` and shared notes (KI-1, KI-7) | `grep -rn "relaunchPreview\|paneSetupScriptsPreview" src` | `backend.ts:336-337`; `src/backends/rex/relaunch-setup.test.ts` | 1A |
| Root receipt wait (KI-2) | `grep -rn "relaunchRestored\|block call.*write\|writes" src` | `backend.ts:177`; the fake write handler `src/rex-hermetic.test.ts:131-138` must write the root receipt unless told to swallow the line; `relaunch-setup.test.ts` CLI fakes; `src/e2e/rex-restore.test.ts` | 1B |
| `maybeSwitchToExisting` restored branch (KI-4) | `grep -rn "maybeSwitchToExisting" src` | `backend.ts` `beforeLaunch` (real and dry run) and `exclusiveLaunch`; `src/backends/rex/workspace.ts` open path; `launch.test.ts`, `backend.test.ts` | 1C |
| Adoption ends the earlier launch (KI-6), launch-path report filter (KI-5) | `grep -rn "planAdoption\|walkAdoption\|adoptOrphans\|previewAdoptionForLaunch" src` | `launch.ts:574-626`, `:780`, `:901`; `src/backends/rex/reconcile.ts` `adoptOnce`; `src/backends/rex/read.ts` (read-only plan); `src/backends/rex/workspace.ts` (`clean --orphans`); `workspace-orphans.test.ts`, `launch.test.ts`, `rex-hermetic.test.ts` | 1C; the `clean --orphans` review keeps its text (it runs with `reportLeftovers: false`, not `forLaunch`) |
| `endPreviousLaunch` returns notices (KI-5) | `grep -rn "endPreviousLaunch" src` | `backend.ts:309` | 1C |
| `LaunchOutcome` adds `"restarted"` (KI-8) | `grep -rnE "LaunchOutcome\|await launch\(" src` | `launcher.ts:220`, `:436`; `session.ts:141-143`; callers that ignore it: `project.ts:162`, `index.ts:278`, `monitor.ts:776`. The Rex-internal `LaunchOutcome` in `launch.ts` is another type (`backend.ts:22`) | 1D |
| New `preflight` hook (KI-9) | `grep -rn "beforeLaunch" src` | `src/backends/port.ts:101`; `launcher.ts:248`; Rex `backend.ts`; Ghostty backend (no hook); `launcher.test.ts` mocks of `TerminalBackend` | 2A |
| `env.*` invalid-name suffix (KI-10) | `grep -rn "invalidEnvName\|REMOVE_FROM_FILE" src` | `config.ts:140-154`, export path `:227` (unchanged) | 2B |
| Ghostty ready line and stderr label (KI-11) | `grep -rn "withLaunchSpinner\|Workspace ready" src` | `ghostty/backend.ts:46-62`, `:330`; `backend.test.ts` of Ghostty, `src/e2e/ghostty-native.test.ts` output assertions | 2C |
| `manifestRows` notices (KI-12) | `grep -rn "manifestRows\|\.notices" src/status.ts src/monitor.ts` | `status.ts:104-118`, `:176`; printer `monitor.ts:483`; `status.test.ts` | 2D |

## Risks

- P2 adds up to 8 s to a relaunch whose line does not run, under the launch lock. A line that runs writes its receipt in milliseconds (bootstrap first, `layout.ts` `&&` chain), so a normal relaunch is not slower. INFERRED; the E2E measures it.
- P3 turns a shell typed by hand into a "program": a user who ran `bash` inside a restored pane gets the refusal and closes it. Conservative by design.
- P9 reorders the launcher's first steps. Backend detection notices now print before the trust question. The launcher tests pin the new order.
- P11 touches the Ghostty path (owner constraint: keep Ghostty supported); Ghostty unit tests per change, real A9 in the release gate.
- fish is not installed on this machine: the fish path of the relaunch stays covered by generated-text tests only.

## Durable handoff

- Objective and scope: KI-1 to KI-12 above, local implementation only. This plan authorizes no push, PR, tag or publication.
- Base: `develop` `7688567`, clean, equal to `origin/develop`. Implementation goes in a task-owned worktree off `develop` (suggested `/Users/juan/code/summon-v233`, branch `fix/v233-known-issues`), integrated locally into `develop`.
- Overlay: none for `rpi-plan`. Later overlays: `.rpi/project/rpi-release.md`, `.rpi/project/rpi-explore-release.md`.
- Research: done in this session by the parent (no subagents). Evidence limits: KI-3's process shape is VERIFIED on Rex 1.0.1 (live, read-only); KI-2's 8 s budget and the "receipt in milliseconds" claim are INFERRED from the bootstrap order and the create path; the charter findings are the charters' own observations on `0c2714b`, not rerun here.
- Entry condition for `/rpi-implement` Phase 1: owner acceptance of this plan; `develop` at `7688567` or a descendant that does not touch the listed files (`git log 7688567..develop -- <files>`).
- Next after Phase 2: `/rpi-validate`, then 2.3.3 through `/rpi-release` when the owner authorizes it.

Implementation checklist

- [x] Phase 1 accepted.
- [x] Phase 2 accepted. Both phase handoffs and their verification results are in 2026-12-11-v233-known-issues-notes.md.
