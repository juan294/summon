# Phase 2: locks, config and output (KI-9 to KI-12)

Plan: `docs/plans/2026-12-11-v233-known-issues.md` (decisions P9 to P12). The four units have no file overlap: all `[batch-eligible]`, one integration owner, no working-branch push or PR. Only the integration owner edits `CHANGELOG.md`.

## 2A `[batch-eligible]`: unreadable-lock refusal before the trust question (KI-9)

Files: `src/launcher.ts`, `src/backends/port.ts`, `src/backends/rex/backend.ts`, `src/launcher.test.ts`, `src/backends/rex/backend.test.ts`, `docs/user-manual.md` (lock refusal paragraph).

```
@ launch(targetDir, overrides, options) first steps
ctx: env (backend detection), file system (lock stat)
do:
  1. resolve launchContext, projectName, backend (moved before resolveConfig; none reads config)
  2. call backend.preflight?(projectName, { dryRun })
  3. resolve config with the trust gate (as today), then refuseRexPaneTabs
br: if preflight refused -> dry run: printDryRunRefusal + exit 2; real: fail(reason) + exit 2
risk: detection notices now print before the trust question
```

- Rex `preflight`: `launchLockHold(project)`; `unreadable` -> `permissionRefusal(path, code)` (today's text, `backend.ts:56-70`). The check in `beforeLaunch` stays (a lock can turn unreadable during the prompts).
- The first-run wizard (`src/index.ts:195`) is unchanged (plan P9).

Tests first (fail on `7688567`): `launcher.test.ts`: with an untrusted `.summon` and a refusing `preflight`, `launch()` exits 2 and the trust reader is never called; dry run prints the refusal line. `backend.test.ts`: `preflight` refuses a mode-000 lock with the fix text and returns nothing for a free lock.

## 2B `[batch-eligible]`: removal hint for an invalid `env.*` key (KI-10)

Files: `src/commands/config.ts`, `src/commands/config.test.ts`.

- In `handleConfigCommand`, `env.*` with `invalidEnvName(key)` gets the suffix `  (invalid name — every launch ignores it)`; the existing branch then prints `REMOVE_FROM_FILE`.

Tests first: `config.test.ts`: `env.K\x1bEY=v` and `env.T\tAB=v` show the suffix and `Remove the entry from ~/.config/summon/config.`; a valid denylisted key keeps `Remove with: summon set env.<key>`.

## 2C `[batch-eligible]`: Ghostty ready line and progress label (KI-11)

Files: `src/backends/ghostty/backend.ts`, its test file, `src/ui/progress.ts` only if a shared "fit to terminal" helper is exported from there (reuse the 2.3.2 frame rule; no second copy).

```
@ withLaunchSpinner(label, fn) -> void
ctx: stdout/stderr TTY state, terminal width
do:
  1. write label to stderr, cut to width - 3 when stderr is a TTY (full when piped)
  2. show transient line, run fn, clear line (as today)
  3. caller writes the sym.ok glyph ready line after withLaunchSpinner returns
fail: hung-up terminal -> unlessTerminalGone keeps the launch outcome (as today)
```

Tests first: Ghostty backend test with a fake TTY of 30 columns: the stderr label is at most 27 columns, the ready line is written after the clear sequence; with a piped stderr the label is in full. Static mode output unchanged.

## 2D `[batch-eligible]`: one copy of a project's launch notes (KI-12)

Files: `src/status.ts`, `src/status.test.ts`.

- `manifestRows` passes `notices` to the first row only, `[]` to the others.

Tests first: `status.test.ts`: three manifests of one project with no record give three rows, notices on the first only; `status --once` output (monitor printer) holds each note once.

## Phase acceptance

Automated (sequential, integration worktree, after merging 2A to 2D): `pnpm typecheck && pnpm lint && pnpm build && pnpm test`, `pnpm test:release`, `pnpm test:lua`.

Native: pty replays at 30 columns with a fake `osascript` (Ghostty path, KI-11) and with three lost launches (`status --once`, KI-12), as in charter B. Live Rex suites are not rerun for Phase 2 unless 2A's change reaches `beforeLaunch` (then `rex-cli` once).

Manual: none. Real Ghostty A9 runs in the release gate.

Next: `/rpi-validate`, then 2.3.3 through `/rpi-release` with its own authorization.

Implementation checklist

- [x] 2A, 2B, 2C and 2D completed and independently reviewed.
- [x] Local and native acceptance gates passed, including the combined PTY replays.
