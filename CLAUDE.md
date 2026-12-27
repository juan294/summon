# CLAUDE.md -- summon

## One-liner

CLI tool that launches configurable multi-pane terminal workspaces in Ghostty (AppleScript) or Rex (session API), macOS only, with automatic backend detection.

## Stack

TypeScript 6 · Node >= 22.12 · pnpm@10.29.2 · tsup · Vitest 5 · ESLint · zero runtime deps · macOS only

Users need Node >=22.12; develop on the `.nvmrc` line (24), see CONTRIBUTING.md. DevDeps use current stable majors (TS 6, Vitest 5, Vite 8) — ensure your toolchain is up to date before contributing.

## Build & Run

```bash
pnpm install          # install dependencies
pnpm build            # compile to dist/index.js (with shebang)
pnpm dev              # watch mode
pnpm typecheck        # type-check without emitting
pnpm lint             # check linting
pnpm test             # run tests once
pnpm test:watch       # run tests in watch mode
pnpm test:coverage    # run tests with v8 coverage
pnpm test:lua         # Lua tests of the Rex palette action (needs a Lua 5.1 interpreter, e.g. luajit; run after pnpm build)
```

## Project Structure

```
src/
  index.ts              CLI entry point — dispatch registry; every module loaded through dynamic import()
  config.ts             Config file read/write (~/.config/summon/); re-exports path constants; in-process mtime cache; readCappedRegularFile (bounded non-blocking read shared by .summon and session files)
  layout.ts             Layout calculation and presets, formatTitle pane label (pure)
  tree.ts               Tree DSL parser, layout node model, plan builder (pure function)
  launcher.ts           Orchestrator launch(): trust and config, resolve backend (P15 seam), the backend's beforeLaunch, wizard, on-start, dispatch to a backend, publish status
  config-resolve.ts     Config layering and .summon read: resolveConfig, readTrustedSummonFile (single trusted read), optsToConfigMap, CLIOverrides, env-key denylist
  command-install.ts    Launch command checks: checkCommand, ensureCommand (install prompt), commandFixHint, KNOWN_INSTALL_COMMANDS
  dry-run.ts            Dry-run output for both backends (header, then the backend's dryRun body and notes)
  workspace-focus.ts    focusWorkspace: focus a recorded workspace through its record backend, without the launch path
  backend.ts            LaunchContext, resolveBackendForLaunch, callerRexSession; re-exports BackendId and isBackendId
  backend-detect.ts     Pure backend detection table over an env snapshot plus injected probe results; BackendId, isBackendId
  launch-identity.ts    Per-launch ids and artifacts: newLaunchId, launchArtifactPaths, bootstrap/trap shell fragments, launch manifests; Ghostty root setup file (writeRootSetup, ghosttyRootSetup, rootSetupLine); launch files of a resumed Rex root pane (writeResumedRoot, processStartedAt); resolveLoginShell
  self.ts               How this process was started (node binary, resolved script), registered by index.ts so the cleanup trap runs the same Summon
  file-lock.ts          withFileLock/withFileLockAsync: cross-process lock (directory rename, dead-owner recovery) for config, status records and the Rex launch lock
  system-sleep.ts       When the Mac last slept and its total sleep since it started (kernel times), the launch lock token's sleep stamp, awakeMsSince: the age of a Rex launch lock in awake time for readers
  launch-guards.ts      Pre-launch safety checks (ensureGhostty, ensureAccessibility, confirmDangerousCommands); shared by the launcher and the Ghostty backend
  status-record.ts      Record layer: WorkspaceStatus (in-memory union per backend), readStatusRecord, withOwnedRecord locked writes, launch artifact removal, Ghostty sidecar liveness
  status.ts             Status reader: readStatus/readAllStatuses over both backends (active/partial/stopped/unknown) through the record ports; readMaySpawn, statusesMaySpawn
  briefing.ts           Morning project briefing (overnight commits, dirty files, recommendations)
  monitor.ts            Interactive TUI dashboard for workspace status (refresh loop, keyboard nav)
  monitor-input.ts      Monitor input decoder: terminal replies and user keys share one byte stream (pure)
  monitor-visibility.ts Monitor visibility protocol policy: the TUI owns IO, this returns the next deadline (pure)
  monitor-read.ts       The monitor's child status read (hidden MONITOR_READ_ARG, writeMonitorRead); leaf module, status code loaded lazily
  ports.ts              Port detection across projects (env vars, package.json, framework configs)
  snapshot.ts           Context snapshot collect/write/restore (git state, layout, branch)
  setup.ts              Interactive setup wizard, visual layout builder (back-nav, numbered select, accessibility prompt)
  setup-gallery.ts      Template gallery data extracted from setup.ts (LAYOUT_INFO, GRID_TEMPLATES)
  starship.ts           Starship detection, preset listing, TOML config caching
  keybindings.ts        Ghostty key table config generator (pure function)
  completions.ts        Shell completion script generator (bash, zsh, fish)
  sessions.ts           Named session save/restore — one project name per line, read bounded through readCappedRegularFile (SESSIONS_DIR)
  paths.ts              Canonical path constants (CONFIG_DIR, STATUS_DIR, SNAPSHOTS_DIR, LAYOUTS_DIR, SESSIONS_DIR, TRUST_FILE)
  shell-escape.ts       AppleScript/shell escape primitives (escapeAppleScript, shellQuote, shellDoubleQuote)
  command-spec.ts       Command string analysis (analyzeCommand, commandHasShellMeta, commandExecutable)
  background-command.ts The Rex background-pane command table: isBackgroundCommand (dev servers, watchers, log followers; pure)
  errors.ts             Named error classes (TabOpenError — recoverable new-tab failure for session --all; SummonError — complete refusal, no debug hint)
  edit-distance.ts      editDistance: optimal string alignment distance shared by the layout builder and the "Did you mean" hint (pure)
  trust.ts              .summon file trust management — SHA-256 allowlist (assertTrusted, trustProject, isTrusted); readSummonFile, the one bounded .summon read
  utils.ts              Shared utilities (SAFE_COMMAND_RE, CONTROL_CHARS_RE, GHOSTTY_PATHS, resolveCommand, promptUser, getErrorMessage, isDebug, debugLog, gitSafeEnv, confirm, supportsColor, isInteractiveTerminal, readRegularFile: the non-blocking read of a state or config file)
  validation.ts         Input validation helpers (parseIntInRange, parsePositiveFloat, validateProjectNameOrExit)
  project-directory.ts  Directory identity: sameProjectDirectory, canonicalDirectory, registeredProjectName, workspaceDirectoryConflict, recordedDirectoryConflict (letter case, symlinks)
  globals.d.ts          Build-time constants (__VERSION__)
  backends/
    port.ts             The two backend ports, types only: TerminalBackend (launch side), WorkspaceBackend (record side), and the shared result types (FocusResult, NativeFailure, TitleOperation, TitleScope, TitleResult)
    read.ts             recordReaderFor: the read side of the record port (resolve, late adoption); loads only ghostty/read.ts and rex/read.ts, never the workspace commands
    select.ts           createTerminalBackend (async): the launch-side backend for a detected context; Rex loaded only when detected
    workspace.ts        workspaceBackendFor, allWorkspaceBackends: the record-side backend for a stored backend field
    ghostty/
      read.ts           The Ghostty half of a status read: per-launch sidecar liveness (P12); no native scripting
      backend.ts        GhosttyBackend adapter: AppleScript launch, executeScript, spinner, rollback, countSelectedTab, decideCleanRestoredPanes, one launch script at a time, dry-run body
      workspace.ts      GhosttyWorkspace record port: focus, inspect, title through the native identity, sweepDeadGhosttyLaunches
      script.ts         AppleScript generator (pure function — builds script string)
      native.ts         Native Ghostty scripting: inventory, focus and title scripts and their runners (exact terminal ids)
      pane-inventory.ts Ghostty pane inventory: creation-order pane variables, NativeMetadata parse, native capture parse
      probe.ts          Ghostty app discovery, version, capability probes and effective config (doctor, setup)
    rex/
      cli.ts            discoverRex (PATH, REX_BIN_DIR, app bundles), defaultRexServer, createRexCli, probeWhoami
      types.ts          RexIdentity type and parser, REX_OPS trait table, result types
      errors.ts         classifyRexFailure (CLI failure classifier, P14)
      layout.ts         buildSessionCreateRequest: LayoutPlan/TreeLayoutPlan -> session.create request, pane order, block labels, the panes to minimize (pure)
      app.ts            App client listing and choice (P7), showInApp (next app when one refuses), waitForAppClient, openRexApp
      launch.ts         createWorkspace (manifest first, token wait, adoption), adoptOrphans (P13), showWorkspace, maybeSwitchToExisting (P2)
      relaunch.ts       D6: restart a restored session in place (planRelaunch R5 check, relaunchRestored: setup files + one typed line per shell pane, a root program that Rex resumed keeps running, layoutRootMismatch, endPreviousLaunch, dry-run preview)
      minimize.ts       The background-pane pass: minimizePanes (float_block, set_layer_state; view as truth, bounded, never fails a launch), floatBounds; re-exported by launch.ts
      status.ts         sessionState (four-state table P10), recordedSessionState (restored, D6), focusRex, inspectRex, titleRex, program status (OSC 7501)
      read.ts           The Rex half of a status read: resolveRexStatus, adoptUnrecordedRex, rex binary memo, rexCommandGate
      reconcile.ts      The writing steps of a reconciling read: adoptOnce, refreshUnverifiedPanes, reconcileStoppedLaunch, endRexLaunch
      status-batch.ts   batchStatus: the combined read of a server's recorded workspaces (one Lua script per read, at most 64 sessions and 128 earlier roots each; speculative, the ordinary reader takes every other row)
      workspace.ts      RexWorkspace record port: focus, inspect, title, stillRunningNotice, close (clean, P17) and the --orphans review
      launcher-tab.ts   D1: close the launcher tab after a launch or switch made inside Rex
      ports.ts          Live ports read for a Rex workspace (summon ports, doctor)
      ports-reply.ts    Ports reply parser, summarizePortReplies: the one rule summon ports and inspect share (pure)
      doctor.ts         The Rex section of summon doctor (CLI, version, server, app clients)
      backend.ts        createRexBackend: the Rex TerminalBackend (beforeLaunch, exclusiveLaunch launch lock BE-L1, P8 notices, launch, dry run, D1 hooks)
      action-snippet.ts printRexAction: `summon keybindings rex`, the embedded integrations/rex/summon-workspace.lua
  cli/
    parse.ts            CLI argument parsing extracted from index.ts (parseCli, buildOverrides)
    help.ts             Help text, lazily imported on --help path (showHelp, hasSubcommandHelp, showSubcommandHelp)
    resolve-target.ts   Resolves launch target directory from name/path/. (resolveTargetDirectory, expandHome); projectSuggestions "Did you mean" lookup
    suggest.ts          suggestProjects: prefix, subsequence and edit-distance suggestions ranked by launch recency (pure)
  commands/
    clean.ts            handleCleanCommand — close an empty Rex session (P17) or review earlier launches (--orphans)
    config.ts           handleConfigCommand, handleExportCommand, handleFreezeCommand, handleSetCommand
    doctor.ts           handleDoctorCommand
    layout.ts           handleLayoutCommand
    layout-support.ts   validateLayoutOrExit, validateLayoutNameOrExit, layoutNotFoundOrExit (shared helpers)
    project.ts          handleAddCommand, handleListCommand, handleOpenCommand, handleRemoveCommand
    runtime.ts          handleStatusCommand, handleSnapshotCommand, handleBriefingCommand, handlePortsCommand
    session.ts          handleSessionCommand — named session save/restore subcommand handler
    setup.ts            handleCompletionsCommand, handleKeybindingsCommand, handleSetupCommand
    trust.ts            handleTrustCommand — .summon file trust subcommand handler
    workspace.ts        handleFocusCommand, handleInspectCommand, handleTitleCommand — per-backend workspace commands
    types.ts            CommandHandler and CommandContext interfaces
    subcommand-names.ts SUBCOMMAND_NAMES: the dispatch registry's names for code that must not load index.ts (pure)
  ui/
    ansi.ts             ANSI color/style helpers extracted from setup.ts (bold, dim, green, yellow, cyan, etc.)
    attention.ts        D1 stderr watch (watchForAttention, markAttention, needsAttention)
    output.ts           Single user-facing output writer (out, err, fail — unified "summon: error:" prefix)
    progress.ts         Transient progress lines on stdout shared by both backends (isStaticLaunchSpinner, transientLine)
    sanitize.ts         Text safety shared by both backends (isPlainText, escapeControlChars, isDisplaySafe, validateTitleText)
    width.ts            Display-width primitives for CJK/emoji-safe truncation (isWideCodePoint, getDisplayWidth, truncate)
    layout-preview.ts   Layout preview renderer for the setup wizard
    symbols.ts          Canonical glyph vocabulary (sym.ok, sym.warn, sym.fail, sym.info, sym.bullet)
    state-style.ts      Workspace state colors and dots (stateColor, stateDot, styledDot) shared by summon status, the monitor and the briefing
  e2e/
    rex-harness.ts      Rex E2E gate (SUMMON_REX_E2E advisory, SUMMON_REX_E2E_REQUIRED), prerequisites, polling helpers (coverage-excluded)
    rex-native.test.ts  Rex launch/adopt/switch E2E against a real server (run the two Rex E2E files one at a time)
    rex-lifecycle.test.ts Observed Rex lifecycle table (which actions fire the cleanup trap)
    rex-cli.test.ts     Rex CLI E2E: the built CLI as a child process under a sandbox home (docs/release/rex-e2e-guide.md)
    rex-restore.test.ts D6 E2E: a private `rex server run --restore=true`, restarted, then summon restarts the restored session
  fixtures/
    fake-rex.ts         writeFakeRex: writes an executable fake `rex` (a Node script; each suite supplies its body)
    fake-osascript.ts   writeFakeOsascript: a fake `osascript` over a model of Ghostty's windows, tabs and terminals in a JSON file
    ghostty-sandbox.ts  ghosttySandbox: the built CLI under a private HOME with the fake osascript, with or without a terminal
    build-cli.ts        Bundles the CLI into a private directory for subprocess suites (never races the shared dist/)
    cli-builds.setup.ts Vitest globalSetup: bundles each CLI flavor once per run into private temp dirs
    cli-builds.ts       cliBuild(flavor): the entry of a bundled CLI flavor (unsplit, production)
    registry-names.ts   The dispatch registry's subcommand names, read from src/index.ts
    hermetic-env.ts     isHostSessionKey: the inherited REX_* and SUMMON_* variables the test setup deletes, E2E and release switches kept (QA-M1)
    hermetic-env.setup.ts Vitest setupFiles entry: deletes them before each test file, so pnpm test never reaches a live Rex server
    blocked-fifo-writer.ts blockedFifoWriter: a FIFO with a writer blocked on it, for SE-L1 "refused without being opened" tests
  release/
    helpers.ts          Release-probe harness: the built CLI against a throwaway HOME
  *.test.ts             Co-located unit tests
integrations/rex/
  summon-workspace.lua  Rex palette action "Summon: Open workspace..." (embedded at build time as __REX_ACTION_LUA__)
  test/                 Plain Lua 5.1 tests for it: `pnpm test:lua` (scripts/test-lua.mjs; needs a system Lua, not in `pnpm test`)
```

## Code Style

- **Zero runtime dependencies** -- stdlib only (`node:util`, `node:fs`, etc.) — enforced: `node -e "if (Object.keys(require('./package.json').dependencies||{}).length) process.exit(1)"` in CI.
- TypeScript strict mode with `noUncheckedIndexedAccess`
- ESM throughout (`"type": "module"`)
- Functional style -- prefer pure functions, minimize side effects
- Co-located tests (`foo.test.ts` next to `foo.ts`)
- ESM CLI files use shebang -- never run with `node`, use `chmod +x && ./cli` or `npx .`

## Architecture

### Two backends, detected automatically

Summon drives two terminals through two ports (`backends/port.ts`): the launch-side `TerminalBackend`, resolved in `launcher.ts` right after config resolution (`backend.ts`, pure table in `backend-detect.ts`, mapped by `backends/select.ts`), and the record-side `WorkspaceBackend`, chosen from a status record's stored `backend` field (`backends/workspace.ts`). Generic modules dispatch through the ports; backend-specific steps live under `src/backends/`. The terminal running Summon decides: `TERM_PROGRAM=rex` means Rex, `TERM_PROGRAM=ghostty` means Ghostty, another terminal or none means Ghostty when installed, else Rex when its CLI is found; an inherited `REX_SERVER` counts only when `rex whoami` answers on it. There is no config key and no flag for the backend (plan decision D2, owner preference for autodetection).

- **Ghostty** (`backends/ghostty/`): generates AppleScript that drives Ghostty's native split system and executes it via `osascript`. No terminal multiplexer, just native Ghostty panes.
- **Rex** (`backends/rex/`): sends one `session.create` request through the `rex` CLI (one session per workspace, one block per pane), shows it in a connected Rex app, and reads it back through `session.view`. Every launch has an id and a manifest so a lost answer can be adopted later. See `docs/rex.md` for the user-facing contract.

### Key Design Decisions

- **AppleScript is generated as a string** by a pure function (`backends/ghostty/script.ts`). This makes it testable without actually running osascript. The Rex request is built the same way (`backends/rex/layout.ts`).
- **Layout planning is separated from script generation.** `layout.ts`/`tree.ts` compute the abstract plan; `backends/ghostty/script.ts` turns it into AppleScript and `backends/rex/layout.ts` into a Rex request.
- **Status records are owned per launch.** `status-record.ts` writes the shared record only under a file lock with an ownership expectation; Rex liveness is resolved from the server on read (`status.ts`), never from stale markers. A status read reconciles by default and writes nothing with `{ reconcile: false }` (reconciliation is adoption, pane refresh and the end of a launch, in `backends/rex/reconcile.ts`); consumers of record-layer symbols import `status-record.ts` directly.
- **Config system is identical to termplex.** Same key=value files, same layering (CLI > project > global > preset > defaults), same project registry.
- **macOS only.** The `os` field in package.json enforces this. No cross-platform abstraction.

## RPI Workflow

This project follows Research-Plan-Implement (RPI).

1. /rpi-research -- Understand the codebase as-is
2. /rpi-plan -- Create a phased implementation spec
3. /rpi-implement -- Execute one phase at a time with review gates
4. /rpi-validate -- Verify implementation against the plan

## Key Commands

```bash
pnpm run typecheck      # Check types
pnpm run lint           # Check linting
pnpm run test           # Run all tests
pnpm run build          # Production build
pnpm run dev            # Watch mode
```

## Git Workflow

**`develop` is the default branch. `main` is production only.**

1. All development happens on `develop`
2. Never commit directly to `main`
3. Release to production via a **merge-commit** PR: `develop` -> `main`. Never
   squash a release PR. A squash drops the shared ancestry and makes later
   release PRs use a stale merge base. Feature PRs into `develop` may still
   squash.
4. Always run checks before committing (pre-commit hooks enforce this)
5. Always commit before pulling -- `git pull --rebase` requires a clean tree (hook enforced)
6. **Before any commit, verify the current branch** -- run `git branch --show-current` and confirm it matches your intent. If the user hasn't specified a branch, ask. (hook blocks push to main/master)
7. After config, dependency, or infrastructure changes, **immediately run the full test suite** before proceeding to the next task

Run verification sequentially with `;` or `&&`, never as parallel Bash calls.

### Commit Messages

Use conventional commits:
```
feat(scope): description (#issue)
fix(scope): description (#issue)
test(scope): description
refactor(scope): description
chore: description
docs: description
ci: description
```

Keep commits focused -- one logical change per commit.
All commits must pass `pnpm typecheck && pnpm lint && pnpm build && pnpm test`.

## Deployment

**`docs/release/release-checklist.md` is the single procedural authority for
releases.** Follow it; do not reconstruct the steps from memory or from this
summary.

- `develop` deploys nowhere -- it's the integration branch
- `main` is production: merging a PR to `main` is a release signal
- The release candidate is the **post-merge `main` SHA**, and the annotated tag
  is created only after `pnpm analyze:release` exits 0
- npm publish is **automatic** on GitHub Release `published`, via
  `.github/workflows/release.yml`, which carries OIDC provenance. Do not run
  `npm publish` by hand -- the manual path in `docs/publishing.md` is an
  emergency fallback that loses provenance.

## Agent Behavior

Exhaust tools before asking the user. Production actions need human authorization.
Save operational lessons to auto memory immediately. Don't wait to be asked.

## Project File Locations

Go directly to these paths — never search the codebase for them.

| Topic | Path | Notes |
|-------|------|-------|
| Agent reports | `docs/agents/*-report.md` | Gitignored on public repos; tracked on private (Rule #70) |
| Agent logs | `logs/<name>.log`, `<name>.error.log` | Gitignored. Read alongside reports to diagnose failures |
| Agent scripts | `scripts/agents/` | Gitignored. Standalone bash files invoking Claude CLI headless |
| ADRs | `docs/decisions/` | Architecture decision records |
| PR descriptions | `docs/prs/{number}_description.md` | |
| Research docs | `docs/research/YYYY-MM-DD-description.md` | |
| Plans | `docs/plans/YYYY-MM-DD-description.md` | Phase files in `-phases/phase-N.md` |

## Security Invariants

**DO NOT REMOVE `src/shell-escape.lint.test.ts`** — This is a load-bearing CI gate.
It statically scans all source files and fails if any raw template literal interpolates
a user value into an AppleScript or shell context. Removing this test removes the
primary injection defense. See src/shell-escape.ts for the escape functions it protects.

## Known Architectural Debt

- **PE-S1**: `setup.ts` compiles to a ~21.5 KB chunk (measured 2026-10-31). The gallery data (`setup-gallery.ts`) is already a lazy `import()`; #329 is closed. Further splitting of the builder is still possible.
- **PE-S2**: The persistent cross-invocation cache (`~/.config/summon/cache.json`, #516/#330) was removed in PE-M1: measured, it gave no gain (median `summon list` 45.05 ms with it, 44.34 ms without) and wrote on every exit. Config uses only the in-process mtime cache; `SUMMON_NO_CACHE` is a documented no-op.

## Schema Migrations

JSON files written by summon (`status/*.json`, `status/<project>.launches/*.json` launch manifests, `snapshot/*.json`) include a `version` field (currently `1`).

**Policy:**
- Backward compatibility is required for at least one major version after a schema bump.
- When bumping the schema version, increment the `version` field and add a migration path in the reading code that upgrades old records to the new shape.
- New optional fields with sensible defaults do not require a version bump.
- Removals or semantic changes to existing fields always require a bump.
- Document each bump in `docs/decisions/` as an ADR.

See `docs/decisions/schema-migration-strategy.md` for the full policy.

## Known TODOs

None open. UX-L4 (the briefing's "All projects clean" line) is done in `briefing.ts`.
<!-- rpi:claude-import:start -->
@AGENTS.md
<!-- rpi:claude-import:end -->
