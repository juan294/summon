# Phase 1: restored-session restart (KI-1 to KI-8)

Plan: `docs/plans/2026-12-11-v233-known-issues.md` (decisions P1 to P8). Units run in order 1A, 1B, 1C, 1D: they share `src/backends/rex/relaunch.ts` and `src/backends/rex/backend.ts`, so none is batch-eligible.

## 1A: which panes a restart types into, and what both runs say (KI-1, KI-3, KI-7)

Files: `src/backends/rex/relaunch.ts`, `src/backends/rex/backend.ts` (`dryRun`), `src/rex-hermetic.test.ts` (fixtures), `src/backends/rex/backend.test.ts:489` (fixture), `src/backends/rex/relaunch-setup.test.ts`, `docs/rex.md`.

```
@ restoredPane(cli, sessionId, block) -> RestoredPane
ctx: rex block call process (read)
do:
  1. parse foreground {pid,name}, child {pid}, ancestors[]
  2. compute ownShell = foreground.pid === child.pid || ancestors.every(a => a.pid === child.pid)
  3. compute shell = SHELLS.has(base(name)) && ownShell
br: if ancestors or child absent -> shell = SHELLS.has(base(name)) (older Rex)
risk: a shell typed by hand inside the pane now counts as a program (intended)
```

```
@ relaunchNotes(target, input, panes) -> string[]
ctx: pure
do:
  1. compute outside = restored shell panes not in startupPanes(input)
  2. compute unrecorded = planned panes with a command that the record lacks
  3. emit "not in this layout: <outside>; they stay at their shell prompt (summon <p> --new-window starts the new layout)"
  4. emit "not recorded for the restored session: <unrecorded>; summon <p> --new-window starts the full layout"
fx: none; relaunchRestored and the dry run both use it
```

- `relaunchPreview(target, input)` builds `restarts` from `typedPanes(target, input).typed` (same list as the real run); `leaves` stays for non-shell panes.
- `backend.ts` `dryRun` returns `relaunchNotes(...)` as its `notes`; `relaunchRestored` pushes the same lines into `notices` in place of the `:234` text.
- Fixtures: `ZSH` (`rex-hermetic.test.ts:675`) and the `foregrounds` entries gain the real shape (`child: {pid, name: "login"}`, `ancestors: [{pid: <child>, name: "login"}]`); one test keeps an answer without `ancestors`.
- `docs/rex.md`: the shell-prompt rule and the older-Rex fallback; the two notes.

Tests first (fail on `7688567`):
- `relaunch-setup.test.ts`: root answer `foreground bash`, `ancestors [zsh, login]` refuses with `its root pane runs bash`; a side pane with that answer is `left as is: side runs bash`; `ancestors [login]` types; an answer without `ancestors` types (fallback).
- `relaunch-setup.test.ts`: record with panes `editor, side`, layout `editor` only: preview says `restarts editor`, and both the preview notes and the real notices contain `not in this layout: side`.
- `relaunch-setup.test.ts`: record with `editor` only, layout `editor | side`: the dry-run notes and the real notices both say `not recorded for the restored session: side`.

## 1B: a restart succeeds only when its root line ran (KI-2)

Files: `src/backends/rex/relaunch.ts`, `src/backends/rex/backend.ts` (wait budget passed through deps for tests), `src/rex-hermetic.test.ts` (fake write handler), `src/status-record.ts` (comment at `:242-243` only), `src/e2e/rex-restore.test.ts`, `docs/rex.md`.

```
@ relaunchRestored(cli, target, input, panes) -> RelaunchResult
ctx: rex block call write; launch files; clock (pollUntil, realClock from app.ts)
pre: manifest and setup files written; root write delivered (ok)
do:
  1. await deliverPendingSignals (as today)
  2. poll for root receipt file (launchArtifactPaths(...).pane(root).file), timeout 8 s
  3. type the other panes only after the receipt exists
br: if no receipt in time -> throw the P2 text; no other pane typed; files kept
fail: interrupt during the wait -> as an interrupt after the root write today (adoption later)
risk: the wait holds the launch lock; budget counted in the status-record.ts:242 comment
```

- The fake `rex` write handler writes the root pane's receipt when the typed line sources a root setup file, unless `state.swallow` names the block (a new fixture switch). Unit tests inject a clock and a short timeout.
- `src/e2e/rex-restore.test.ts` adds: root pane given `echo "unterminated` then Enter before the relaunch: exit 1 with the P2 text, side pane not typed; after Ctrl+C in the root (`block call write` of `\u0003`) the rerun restarts both panes.

Tests first:
- `relaunch-setup.test.ts`: swallowed root line: rejects with `did not run the restart line within`, `writes` holds only the root block, manifest and setup files remain.
- `rex-hermetic.test.ts`: same through the built CLI: exit 1, the record still names the earlier launch, `status --once` reads `restored` after the grace; rerun without `swallow` restarts and reads `active`.

## 1C: adoption and cleanup of earlier restarts (KI-4, KI-5, KI-6)

Files: `src/backends/rex/launch.ts`, `src/backends/rex/relaunch.ts` (`endPreviousLaunch`, a `runningRestart` lookup), `src/backends/rex/backend.ts` (`exclusiveLaunch` notice), `src/backends/rex/launch.test.ts`, `src/backends/rex/workspace-orphans.test.ts`, `src/rex-hermetic.test.ts`, `docs/rex.md`.

```
@ maybeSwitchToExisting(...) restored branch -> SwitchDecision
ctx: launch manifests, liveness markers (local reads)
do:
  1. lookup restart manifests with restarts === sessionId and same server, newest first
  2. compute running = one whose markers are alive (launchLiveness === "alive")
br: if running -> show session as a switch + note "its restart <id> is running but not adopted yet; summon status retries the adoption"
br: else -> planRelaunch as today
fx: dry run: preview only, no show
```

```
@ walkAdoption adopt step (sameSession && recorded.restored)
ctx: steps.remove, steps.publish (dry run: forecast)
do:
  1. publish adopted record (as today)
  2. remove earlier record's launch files, expectation { launchId: adopted }
  3. remove adopted launch's setup files for notRestarted panes
  4. emit routine "removed the files of earlier launch <gen> (Summon restarted its Rex session)"
fail: removal failure -> today's "could not remove ..." notice; a later read retries
```

- `planAdoption`: the adopt decision carries the earlier record's launch id and pane order when `sameSession && recorded.restored`; with `forLaunch`, a manifest whose `restarts` is the recorded `restored` session and whose root receipt is absent is skipped (no report).
- `endPreviousLaunch` returns `{ removed: string[]; failure?: string }`; `exclusiveLaunch` prints `removed the files of an earlier restart <id> that never ran` (routine) per removed unconfirmed restart, and the failure text as today.

Tests first:
- `launch.test.ts`: interrupted restart (new launch receipt and live markers, record names the restored launch): one `adoptOrphans` call adopts and removes the earlier launch's manifest, receipts and the `notRestarted` setup file; notices name both.
- `launch.test.ts`: dry-run forecast of the same plan prints the same notices and writes nothing.
- `launch.test.ts`: launch-path adoption with an undelivered restart (manifest, setup files, no receipt) reports nothing about it; `endPreviousLaunch` after a relaunch returns it in `removed`.
- `launch.test.ts`: restored record, same-session restart with live markers, root `process` answers `sleep`: decision `switched` (dry run: preview) with the note, no `block call write`, no refusal.
- `workspace-orphans.test.ts`: `clean --orphans` still lists an undelivered restart (not `forLaunch`).

## 1D: `summon session` names a restart (KI-8)

Files: `src/launcher.ts`, `src/backends/port.ts` (`BackendLaunchResult.restarted?: true`), `src/backends/rex/backend.ts` (`relaunchRex` sets it), `src/commands/session.ts`, `src/launcher.test.ts`, `src/commands/session.test.ts`.

- `LaunchOutcome` = `"launched" | "restarted" | "switched" | "unshown" | "dry-run"`; `launch()` returns `"restarted"` when the backend result says so; `session.ts:143` labels it `Restarted`.

Tests first: `session.test.ts` prints `[1/1] Restarted <p>` for a `"restarted"` outcome; `launcher.test.ts` returns `"restarted"` when the backend result is marked.

## Phase acceptance

Automated (sequential, integration worktree): `pnpm typecheck && pnpm lint && pnpm build && pnpm test`, then `pnpm test:release`. Every listed test exists and failed before its fix (record the failing run in the phase notes).

Native (owner machine, private server for restore): `src/e2e/rex-restore.test.ts` with the new continuation-prompt, script and smaller-layout cases; then `rex-native`, `rex-lifecycle`, `rex-cli` one at a time on the live server (2, 2, 14).

Manual: none.

Entry for Phase 2: Phase 1 accepted by the owner.

Implementation checklist

- [x] 1A, 1B, 1C and 1D completed and independently reviewed.
- [x] Local and native acceptance gates passed. See the implementation notes for the tested source tree and evidence.
