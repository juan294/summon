# Architecture

Technical reference for contributors.

## Module Map

| Module | Role | Side Effects | Dependencies |
|--------|------|:------------:|--------------|
| `index.ts` | CLI entry point — thin dispatch registry (~310 lines); every module is loaded through dynamic `import()` | yes | commands/* (lazy registry), cli/parse, cli/help, cli/resolve-target, config, trust, utils, launcher, setup, self, monitor-read, ui/output |
| `cli/parse.ts` | CLI argument parsing — `parseCli`, `buildOverrides` | yes | layout, validation, utils, ui/output, commands/layout-support |
| `cli/help.ts` | Help text (lazily imported on the `--help` path) — `showHelp`, `hasSubcommandHelp`, `showSubcommandHelp` | yes | config, ui/ansi, setup-gallery (dynamic) |
| `commands/config.ts` | `handleConfigCommand`, `handleExportCommand`, `handleFreezeCommand`, `handleSetCommand` | yes | config, config-resolve, utils, validation |
| `commands/doctor.ts` | `handleDoctorCommand`: Ghostty checks (when applicable), the Rex section (`backends/rex/doctor.ts`), command and lock checks | yes | config, utils, backends/ghostty/probe, backend, backends/rex/doctor, command-spec, paths, ui/ansi, ui/sanitize, ui/symbols |
| `commands/layout.ts` | `handleLayoutCommand` — create/save/list/show/delete/edit | yes | config, layout, utils, ui/layout-preview |
| `commands/layout-support.ts` | Shared layout validation helpers — `validateLayoutOrExit`, `validateLayoutNameOrExit`, `layoutNotFoundOrExit` | yes | layout, utils, ui/output |
| `commands/project.ts` | `handleAddCommand`, `handleListCommand`, `handleOpenCommand`, `handleRemoveCommand` | yes | config, workspace-focus (dynamic, only to focus), launcher (dynamic, launch and picker placement), backend and backends/select (dynamic, D1 switch watch), trust, utils, validation, status-record, project-directory, commands/subcommand-names, cli/resolve-target, monitor-read, ui/attention, ui/output, ui/sanitize, ui/symbols, status and monitor (dynamic) |
| `commands/runtime.ts` | `handleStatusCommand`, `handleSnapshotCommand`, `handleBriefingCommand`, `handlePortsCommand` | yes | monitor, snapshot, briefing, ports, status-record, utils |
| `commands/setup.ts` | `handleCompletionsCommand`, `handleKeybindingsCommand`, `handleSetupCommand` | yes | config-resolve, layout, completions, keybindings, setup, backends/ghostty/probe |
| `commands/session.ts` | `handleSessionCommand` — named session save/restore; `--all` launches each saved project, through the detected `TerminalBackend` (tabs under Ghostty, the first one shown again under Rex) | yes | launcher, backend, backends/select, config, sessions, trust, errors, utils, ui/symbols, ui/output, cli/resolve-target |
| `commands/trust.ts` | `handleTrustCommand` — the `trust` subcommand over `trust.ts` | yes | trust |
| `commands/types.ts` | `CommandHandler` and `CommandContext` interfaces | **pure** | none |
| `cli/resolve-target.ts` | Resolves the launch target directory from a project name, path, or `.` — `resolveTargetDirectory`, `expandHome`; "Did you mean" hint on a mistyped name | yes | config, status-record, cli/suggest, node:path, node:os |
| `ui/symbols.ts` | Canonical glyph vocabulary — `sym.ok`, `sym.warn`, `sym.fail`, `sym.info`, `sym.bullet` | **pure** | none |
| `ui/state-style.ts` | Workspace state colors and dots shared by `summon status`, the monitor and the briefing — `stateColor`, `stateDot`, `styledDot` | **pure** | ui/ansi, ui/symbols, status-record (types) |
| `launcher.ts` | `prepareLaunch` resolves the backend and project. `launch()` runs a prepared attempt. Each attempt creates the backend, checks trust, resolves config and calls `beforeLaunch` (Rex adoption, switch or restart decision). The launcher handles the other backend's live workspace notice, wizard, layout checks, nested workspace warning, `applyLaunchOptions` (Ghostty pane probe, Rex P8 notices), `on-start`, launch and status publication. Dry runs preview the result. | yes | config, config-resolve, trust, errors, command-install, dry-run, layout, tree, utils, validation, project-directory, starship, status-record, launch-guards, command-spec, launch-identity, ui/output, ui/attention, ui/sanitize, backend, backends/select, backends/workspace (dynamic), setup (dynamic) |
| `config-resolve.ts` | Config layering (CLI > project > global > preset > defaults) — `resolveConfig`, `readTrustedSummonFile` (one trusted `.summon` read), `optsToConfigMap`, `pickConfigValue`, `CLIOverrides`, env-var collection and the env-key denylist | yes | config, layout, tree, trust, validation, ui/output, ui/sanitize |
| `command-install.ts` | Command checks for a launch — `checkCommand` (no side effects), `ensureCommand` (stop, or offer the install method of a known tool), `commandFixHint` | yes | utils, ui/attention, ui/output |
| `dry-run.ts` | Dry-run output for both backends — `printDryRun` for either layout kind: header and extras, then the backend's `dryRun` (AppleScript, the root pane setup file as comment lines and Ghostty command notes, or the Rex `session.create` request) | yes | starship, ui/output, ui/sanitize, backends/port (types) |
| `workspace-focus.ts` | `focusWorkspace` — focus a recorded workspace through its record backend without the launch path; `focusRecorded` (a record the caller already read), `noRecordMessage` | yes | status, status-record, launch-identity, project-directory, backends/workspace, validation |
| `backend.ts` | `BackendId` and `isBackendId` (re-exported from backend-detect), `LaunchContext`, `resolveBackendForLaunch` (one `rex` lookup per detection), `callerRexSession`, `REX_UNHONORED_FLAGS`, `GHOSTTY_ONLY_CONFIG_KEYS` | yes | backend-detect, backends/rex/cli, utils |
| `backend-detect.ts` | Pure backend detection table over an env snapshot plus injected probes (`detectBackend`, `snapshotEnv`); `BackendId` and `isBackendId`, so the record layer parses a stored `backend` field without loading the Rex CLI (PE-L2) | **pure** | none |
| `backends/port.ts` | The two backend ports, types only: `TerminalBackend` (launch side: traits, `beforeLaunch`, `checkLayout`, `applyLaunchOptions`, `exclusiveLaunch`, `launch` (one planned layout of either kind; the result is tagged with its backend), `dryRun`, D1 hooks, `showAgain`) and `RecordReader` (record side, read half: `resolve`, `adoptUnrecorded`), `WorkspaceBackend` (record side, commands: `focus`, `inspect`, `title`, the optional `stillRunningNotice`, `close`, the `clean --orphans` steps), and the result types both record ports return (`FocusResult`, `NativeFailure`, `TitleOperation`, `TitleScope`, `TitleResult`; AR-L1) | **pure** | none (types) |
| `backends/select.ts` | `createTerminalBackend` (async) — the launch-side backend for a detected `LaunchContext`; the Rex backend is loaded only when Rex is detected (PE-L2) | yes | backend, backends/ghostty/backend, backends/rex/backend (dynamic) |
| `backends/workspace.ts` | `workspaceBackendFor`, `allWorkspaceBackends` — the record-side backend for a stored `backend` field (absent means Ghostty), for the workspace commands | yes | backends/ghostty/workspace, backends/rex/workspace |
| `backends/read.ts` | `recordReaderFor` — the read half of the record port (`resolve`, late adoption) for a stored `backend` field; a status read loads it and none of the workspace commands | yes | backends/ghostty/read, backends/rex/read |
| `backends/ghostty/read.ts` | `resolveGhosttyStatus` — a Ghostty record's state from its per-launch sidecars (P12) | yes | status-record |
| `backends/ghostty/backend.ts` | `GhosttyBackend`, the Ghostty `TerminalBackend` — `ensureGhostty`/`ensureAccessibility` guards, command resolution, AppleScript launch, `executeScript`, spinner, rollback, `countSelectedTab` (the terminal IDs of the selected tab), `decideLaunchTab` (reads that tab before everything that can wait, so the launch stays in it), `oneAtATime` (one launch script at a time across processes, lock `status/.ghostty.launch.lock`), the dry-run body (the AppleScript, then the setup file content as comment lines) and command notes; writes the root pane's per-launch setup file and removes it on a failed launch or when SIGINT, SIGTERM or SIGHUP ends the script run (`holdInterrupts`); `prepareLaunch` builds the script and the setup file for both the launch and the dry run | yes | script, pane-inventory, tree, launch-guards, launch-identity, config-resolve, command-spec, command-install, errors, shell-escape, ui/progress, ui/output, utils |
| `backends/ghostty/workspace.ts` | `GhosttyWorkspace` record port — focus, inspect and title through the native identity, `sweepDeadGhosttyLaunches` (also removes unread root setup files older than ten minutes, the current launch's included) | yes | native, status (types), status-record, launch-identity, validation, ui/sanitize, ui/output |
| `backends/ghostty/script.ts` | AppleScript generator — builds script string from LayoutPlan or TreeLayoutPlan; positional arguments | **pure** | tree, layout, shell-escape, launch-identity, pane-inventory, native, utils |
| `backends/ghostty/native.ts` | Native Ghostty scripting with exact terminal ids: `readNativeInventory`, `focusTerminal`, `titleTerminal` and their script generators | yes | probe, pane-inventory, shell-escape, ui/sanitize, backends/port (types) |
| `backends/ghostty/pane-inventory.ts` | Ghostty pane inventory: creation-order pane variables (`traditionalInventory`, `treeInventory`), `NativeMetadata` and its parser, the native capture parser, `TERMINAL_ID_RE` | **pure** | ui/sanitize |
| `backends/ghostty/probe.ts` | Ghostty app discovery, version, capability probes and effective config (`probeGhostty`, `probeGhosttyNative`, `probeGhosttyDetach`) for `doctor` and `setup` | yes | utils |
| `backends/rex/cli.ts` | `discoverRex`, `defaultRexServer`, `createRexCli` (bounded `rex` invocations), `probeWhoami` | yes | types, errors, utils |
| `backends/rex/types.ts` | `RexIdentity`, `REX_OPS` trait table, result types | **pure** | ui/sanitize |
| `backends/rex/errors.ts` | `classifyRexFailure` — CLI failure classifier | **pure** | types, ui/sanitize, ui/width |
| `backends/rex/layout.ts` | `buildSessionCreateRequest` — layout plan to `session.create` request, pane order, block labels and the panes to minimize | **pure** | tree, layout, launch-identity, shell-escape, background-command |
| `backends/rex/app.ts` | App client listing and choice, `showInApp` (the next app when one refuses), `waitForAppClient`, `openRexApp` | yes | cli |
| `backends/rex/launch.ts` | `createWorkspace`, `adoptOrphans`, `earlierSessionFate` (BE-M1: an earlier session is removed only when a second listing confirms it is gone and no launch lock is live), `showWorkspace`, `maybeSwitchToExisting`, pane mapping | yes | cli, app, minimize, status, types, status-record, launch-identity, file-lock, project-directory, shell-escape, ui/output, ui/sanitize, utils |
| `backends/rex/relaunch.ts` | D6 relaunch of a `restored` session: `planRelaunch` (the R5 root check, each pane's foreground program, a root program that Rex started again keeps running: it has a Rex resume record, or `shellState` finds the shell that Rex runs only to start it), `relaunchRestored` (manifest, one 0600 setup file and one typed line per shell pane through `block call write`, root first; for a resumed root program Summon writes the launch files with `writeResumedRoot`), `rootRestarts`, `layoutRootMismatch`, `endPreviousLaunch` (also removes unconfirmed restarts of the session), `relaunchPreview`, `paneSetupScriptsPreview` | yes | cli, file-lock, launch-identity, layout, status, status-record, types, ui/sanitize, utils |
| `backends/rex/minimize.ts` | `minimizePanes`, `floatBounds` — the background-pane pass: float each pane out of the tiled layout and minimize its layer (the view is the truth, bounded, never fails a launch); re-exported by `launch.ts` | yes | cli, status, types, utils |
| `backends/rex/status.ts` | `sessionState` (four-state table), `recordedSessionState` (adds `restored`, D6), `focusRex`, `inspectRex`, `titleRex`, program status | yes | cli, errors, app, types, ports-reply, status-record, launch-identity, ui/sanitize, utils, backends/port (types) |
| `backends/rex/read.ts` | The Rex half of a status read: `resolveRexStatus` (one generation at a time, the reconciling steps unless the read passes `{ reconcile: false }`), `adoptUnrecordedRex`, the `rex` binary memo, `requireRexBinary`, `rexCommandGate` | yes | cli, status, status-batch, types, launch, reconcile, status-record, launch-identity, utils |
| `backends/rex/workspace.ts` | `RexWorkspace` record port — focus, inspect, title, the note for a launch on another backend, `summon clean` (P17) and the `--orphans` review | yes | cli, status, launch, reconcile, read, status-record, launch-identity, shell-escape, ui/output |
| `backends/rex/launcher-tab.ts` | D1: close the launcher tab after a launch or switch made inside Rex (`startLauncherTabWatch`, `closeLauncherTabAfterRexLaunch`) | yes | cli, status, types, ui/attention, utils |
| `backends/rex/ports.ts` | Live ports read for a Rex workspace (`summon ports`, `doctor`) | yes | cli, errors, types, ports-reply, utils |
| `backends/rex/ports-reply.ts` | Ports reply parser and `summarizePortReplies`, the one rule `summon ports` and `summon inspect` share; `failedReply` (one failed pane call, read alike by both); `PORTS_DESCRIBE_ARGV` | **pure** | types |
| `backends/rex/doctor.ts` | The Rex section of `summon doctor`: CLI, version, server, app clients and optional server diagnostics with `--verbose` | yes | cli, app, types, ui/sanitize |
| `backends/rex/status-batch.ts` | `batchStatus`: the combined read of a local server's recorded workspaces (`summon status --once`, the monitor, `summon ports`, `summon briefing`). One fixed Lua script per read, the identities on stdin, a deadline of one second; a read past it lists the server once (the ordinary reader's own listing), and when that listing takes a second or more the server is slow for every call and the reads get one second for each two calls they replace (one to eight seconds); a listing that takes that longer deadline or more gives no retry (and in slow mode a later read whose deadline is not above it is not sent), and a retry drops the listing, so the ordinary reader lists the server again after it. A server's rows go out in reads of at most 64 sessions and 128 earlier roots each; a row whose earlier roots fit in no read with another row, a read that fails (it is not followed by another) and a row without a trusted answer go to the ordinary reader. An identity that is not in its full form ends the combined read for the whole server | yes | cli, status, types |
| `backends/rex/reconcile.ts` | The writing steps of a reconciling status read: `adoptOnce` (late adoption, once per read), `refreshUnverifiedPanes`, `reconcileStoppedLaunch`, `endRexLaunch` (snapshot, `endedAt`, file removal under the lock; also called by `summon clean`). `EndBudget` is the Git time one read shares across the workspaces it ends | yes | launch, status, status-record, launch-identity, shell-escape, snapshot, ui/sanitize, utils, validation |
| `backends/rex/backend.ts` | `createRexBackend` implements `TerminalBackend` for Rex. It handles `beforeLaunch` (D1 watch, late adoption, P2 switch or restart decision), `checkLayout`, `exclusiveLaunch` (per-project launch lock and final decision, BE-L1), P8 notices, launch, dry run, D1 hooks and `showAgain`. | yes | layout, backends/rex/layout, launch, relaunch, status, launcher-tab, cli, app, backend, status-record, launch-identity, file-lock, system-sleep, errors, ui/output, ui/progress, ui/sanitize, ui/symbols, utils |
| `status-record.ts` | Record layer — `WorkspaceStatus` (in memory a union per backend: a Ghostty record with an optional `native`, a Rex record with its `rex` identity, a Rex record whose identity was discarded; the JSON on disk is unchanged, AR-L2), `readStatusRecord`, `withOwnedRecord` (locked, ownership-checked writes), `writeStatus`, `publishStatus`, artifact removal, Ghostty liveness, `recordUnreadable` and `registryLookup` (one read of the project registry per status read, without config.ts, for the registered-directory fix), `namesakeConflict` (a name that reaches another project's record through letter case), `launchOwner` and `launchOwnership` (the project a launch in a shared launches directory belongs to; `summon clean --orphans` decides the rule once, before it adopts or removes) | yes | paths, file-lock, launch-identity, project-directory, backend-detect, backends/rex/types, backends/ghostty/pane-inventory, shell-escape, ui/sanitize, utils |
| `launch-identity.ts` | Per-launch ids and artifact paths, bootstrap/trap shell fragments, the Ghostty root setup file (`writeRootSetup`, `ghosttyRootSetup`, `rootSetupLine`, `removeRootSetup`), the launch files of a Rex root pane that keeps its program (`writeResumedRoot`, `processStartedAt`), `resolveLoginShell`, launch manifests | yes | paths, shell-escape, self, backend-detect, tree, validation, utils |
| `file-lock.ts` | `withFileLock`: cross-process lock (directory rename, dead-owner recovery) for config and status records; `withFileLockAsync`, the same protocol for an asynchronous transaction with its own stale bound (the Rex launch lock, BE-L1: `LAUNCH_LOCK_STALE_MS`, 5 minutes, in `status-record.ts`). Its owner renews a token, and the token is the proof of ownership: an owner that was suspended past the bound keeps a lock that nobody recovered. `recoverStaleLock` takes an expired token by a rename before it removes it, and returns it when its owner renewed it meanwhile. A waiter gives up only after its timeout without a renewal or a change of owner | yes | Node stdlib only |
| `system-sleep.ts` | When the Mac last slept: `lastSystemSleep` reads the kernel's `kern.sleeptime` and `kern.waketime` through `sysctl`, `parseSleepTimes` parses them, and `awakeMsSince` gives the time since a moment without the last sleep. `totalSleepMs` reads all the sleep since the Mac started (`hw.tbfrequency`, `machdep.wake_abstime`, `machdep.wake_conttime`; `parseTotalSleep`), and `sleepStamp`/`parseSleepStamp` are the launch lock token's content. A launch writes its total sleep into its token when it takes and renews the lock (the `stamp` option of `withFileLockAsync`), and `launchLockHold` (`backends/rex/launch.ts`) subtracts the sleep since then to count the age of an expired launch lock in awake time across any number of sleeps, for readers only; an empty token or an unknown total keeps the last-sleep rule. | yes (one `sysctl` call, only when asked) | Node stdlib only |
| `self.ts` | How this process was started (node binary, resolved script), registered by `index.ts` so the cleanup trap runs the same Summon (`registerSelfInvocation`, `selfInvocation`) | yes | none |
| `commands/workspace.ts` | `handleFocusCommand`, `handleInspectCommand`, `handleTitleCommand` — dispatched through the record backend | yes | workspace-focus, status, status-record, backends/workspace, ui/sanitize |
| `commands/clean.ts` | `handleCleanCommand` — the record backend closes an empty workspace; every backend sweeps and reviews its earlier launches | yes | status-record, backends/workspace, validation, cli/resolve-target, ui/output |
| `cli/suggest.ts` | `suggestProjects` — "did you mean" ranking (prefix, subsequence, edit distance, lazy recency lookup) | **pure** | edit-distance |
| `edit-distance.ts` | `editDistance` — optimal string alignment distance shared by `setup.ts` and `cli/suggest.ts` | **pure** | none |
| `launch-guards.ts` | Pre-launch safety checks — `ensureGhostty`, `ensureAccessibility`, `confirmDangerousCommands` (extracted from launcher.ts) | yes | utils, command-spec, ui/output, ui/sanitize |
| `config.ts` | Config file read/write (`~/.config/summon/` and `.summon`), first-run detection (`isFirstRun`, `markFirstRunSkipped`), `readCappedRegularFile` (bounded non-blocking read of `.summon` and session files, 1 MiB cap), in-process mtime memoization | yes | paths, utils, file-lock, layout, validation, ui/output, ui/sanitize |
| `paths.ts` | Canonical path constants — `CONFIG_DIR`, `STATUS_DIR`, `SNAPSHOTS_DIR`, `LAYOUTS_DIR`, `SESSIONS_DIR`, `TRUST_FILE` | **pure** | Node stdlib only |
| `sessions.ts` | Named session save/restore — one project name per line, read bounded — `listSessions`, `readSession`, `writeSession`, `deleteSession`, `sessionPath`, `isValidSessionName` | yes | config, paths, validation, trust, ui/sanitize |
| `errors.ts` | Named error classes — `TabOpenError` (recoverable new-tab failure surfaced by `session --all`), `SummonError` (a refusal whose message is complete, printed without the debug hint) | **pure** | none |
| `trust.ts` | `.summon` file trust management — SHA-256 allowlist (`assertTrusted`, `trustProject`, `isTrusted`, `isTrustedContent`, `hashSummonFile`), `readSummonFile` (the one bounded `.summon` read, `SummonFileRefusedError`) and the TTY trust prompt (`withTrustPrompt`) | yes | paths, config, file-lock, utils, ui/sanitize, ui/output |
| `command-spec.ts` | Command string analysis — `analyzeCommand`, `commandHasShellMeta`, `commandExecutable`, `replaceCommandExecutable` | **pure** | shell-escape |
| `background-command.ts` | `isBackgroundCommand` — the table of dev servers, watchers and log followers whose Rex pane opens minimized | **pure** | command-spec |
| `shell-escape.ts` | AppleScript/shell escape primitives — `escapeAppleScript`, `shellQuote`, `shellDoubleQuote` | **pure** | none |
| `setup.ts` | Interactive setup wizard — back-navigation, numbered-select, accessibility prompt | yes | config, utils, starship, setup-gallery (dynamic), ui/ansi, ui/layout-preview, ui/output, ui/symbols, command-spec, edit-distance |
| `setup-gallery.ts` | Template gallery data — `LAYOUT_INFO`, `GRID_TEMPLATES`, `GridTemplate` (extracted from setup.ts) | **pure** | none |
| `ui/ansi.ts` | ANSI color/style helpers — `bold`, `dim`, `green`, `yellow`, `cyan`, `magenta`, `brightCyan`, `colorSwatch` (extracted from setup.ts) | **pure** | utils, ui/width |
| `ui/attention.ts` | D1 stderr watch — `watchForAttention`, `markAttention`, `needsAttention` | yes | ui/output |
| `ui/output.ts` | Single user-facing output writer — `out` (stdout), `err` (stderr), `fail` (unified `summon: error:` prefix) | yes | utils |
| `ui/progress.ts` | Transient progress lines on stdout shared by both backends (`isStaticLaunchSpinner`, `transientLine`); never on stderr, so the D1 watch does not count them | yes | utils |
| `ui/sanitize.ts` | Text safety shared by both backends (AR-L1): `isPlainText`, `MAX_TEXT_LENGTH`, `escapeControlChars`, `isDisplaySafe`, `validateTitleText` | **pure** | utils |
| `ui/width.ts` | Display-width primitives for CJK/emoji/fullwidth-safe truncation — `isWideCodePoint`, `getDisplayWidth`, `truncate` | **pure** | none |
| `ui/layout-preview.ts` | Layout preview renderer for the setup wizard and layout list command | **pure** | ui/ansi, ui/width |
| `utils.ts` | Shared utilities — `SAFE_COMMAND_RE`, `GHOSTTY_PATHS`, `resolveCommand`, `promptUser`, `getErrorMessage`, `isDebug`, `debugLog`, `gitSafeEnv`, `confirm`, `supportsColor`, `isInteractiveTerminal`, `PromptCancelled`, `readRegularFile` (the read of a file Summon keeps: a record, a launch manifest, a liveness marker, a pane file, the config and projects files, the trust database, a snapshot; a FIFO or device is refused without being opened) | yes | Node stdlib only |
| `layout.ts` | Layout calculation and presets; `formatTitle`, the pane label both backends use | **pure** | none |
| `completions.ts` | Shell completion script generator (zsh, bash, fish) | **pure** | config, layout, validation |
| `starship.ts` | Starship detection, preset listing, TOML config caching (the preset is captured from `starship preset` stdout and written with `atomicWrite`; a cached file that is empty or lacks its final newline is regenerated) | yes | paths, utils |
| `tree.ts` | Tree data model, DSL parser, plan builder (pure — no side effects) | **pure** | layout, ui/output |
| `status.ts` | Status reader over both backends: `readStatus`/`readProjectStatus`/`readProjectStatuses`/`readAllStatuses`, `resolveRecordStatus`, `compareStatuses` (`active`/`restored`/`partial`/`stopped`/`unknown`), each record resolved by `recordReaderFor(record.backend).resolve`, `readMaySpawn` and `statusesMaySpawn`, git branch lookup; re-exports the Rex binary memo for the monitor's child read (PE-H1). A read runs the steps of `backends/rex/reconcile.ts` by default, as every status command needs; one that passes `{ reconcile: false }` writes nothing. No re-export of `status-record.ts` | yes | status-record, launch-identity, backends/read, backends/rex/read, paths, utils |
| `briefing.ts` | Morning project briefing — overnight commits, dirty files, recommendations; wraps to the width of the terminal | yes | config, status, status-record, ui/ansi, ui/sanitize, ui/symbols, ui/width, utils |
| `monitor.ts` | Interactive TUI dashboard — real-time workspace status with keyboard navigation | yes | status, status-record, monitor-read, monitor-input, monitor-visibility, config, self, ui/ansi, ui/sanitize, ui/symbols, ui/width, utils; workspace-focus, launcher and trust (dynamic, on Enter) |
| `monitor-input.ts` | `createMonitorInputDecoder` — terminal replies and user keys share one byte stream; CSI payloads are never dispatched as keys | **pure** | none |
| `monitor-visibility.ts` | `createMonitorVisibility` — the monitor's visibility protocol policy; the TUI owns IO and schedules the single deadline it returns | **pure** | monitor-input (types) |
| `monitor-read.ts` | The monitor's child status read (PE-H1): the hidden `MONITOR_READ_ARG`, `writeMonitorRead`; a leaf module that loads the status code only when it reads | yes | status (dynamic) |
| `ports.ts` | Static port claims from trusted `.summon` files, bounded `package.json` reads and framework configs. Each scan loads trust once on demand. `claimNotes` and live `notes` track omissions separately. Launch checks trust independently. | yes | config, status, trust, utils, ui/output, ui/sanitize |
| `snapshot.ts` | Context snapshot save and restore with Git branch, changed paths, recent commits and layout | yes | errors, paths, ui/ansi, ui/output, ui/sanitize, utils |
| `keybindings.ts` | Ghostty key table config generator (pure function) | **pure** | none |
| `project-directory.ts` | Directory identity for projects: `sameProjectDirectory`, `canonicalDirectory`, `registeredProjectName`, `workspaceDirectoryConflict`, `recordedDirectoryConflict` (a path typed in another letter case or through a symlink is the same project) | yes | ui/sanitize |
| `commands/subcommand-names.ts` | `SUBCOMMAND_NAMES`: the dispatch registry's names for code that must not load `index.ts` (`summon add` warns on a project named like a subcommand) | **pure** | none |
| `validation.ts` | Input validation helpers (`ENV_KEY_RE`, `parseIntInRange`, `parsePositiveFloat`, `validateProjectNameOrExit`) | **pure** | utils |
| `globals.d.ts` | Build-time constant declarations (`__VERSION__`) | — | — |
| `e2e/rex-harness.ts` | Gating and helpers shared by the Rex end-to-end suites (`SUMMON_REX_E2E`, prerequisites, polling); coverage-excluded | yes | backends/rex/app, backends/rex/cli, backends/rex/status, paths |
| `fixtures/hermetic-env.ts` | `isHostSessionKey`: the inherited `REX_*` and `SUMMON_*` variables the test setup deletes (the E2E and release test switches are kept), so `pnpm test` never reaches a live Rex server | **pure** | none |
| `fixtures/hermetic-env.setup.ts` | Vitest `setupFiles` entry: deletes those variables before each test file | yes | fixtures/hermetic-env |
| `fixtures/build-cli.ts` | Bundles the CLI into a private directory for the subprocess suites | yes | tsup (dev) |
| `fixtures/cli-builds.setup.ts` | Vitest globalSetup: each CLI flavor bundled once per run into private temp dirs | yes | fixtures/build-cli |
| `fixtures/cli-builds.ts` | `cliBuild(flavor)` — the entry of a bundled CLI flavor for a subprocess suite | yes | none |
| `fixtures/registry-names.ts` | `registryNames` — the dispatch registry's subcommand names read from `src/index.ts` | yes | none |
| `release/helpers.ts` | Release-probe harness: the built CLI against a throwaway HOME | yes | fixtures/cli-builds |
| `*.test.ts` | Co-located unit tests (Vitest) | — | — |

### Dependency Graph

```mermaid
graph TD
    %% every index.ts edge is a dynamic import. Elsewhere a dotted arrow labelled dynamic is a dynamic import and a solid arrow a static one. Type-only imports are not shown
    %% rex is the aggregate of backends/rex/* other than read.ts and reconcile.ts, which have their own nodes
    index[index.ts] -.-> cliparse[cli/parse.ts]
    index -.-> cmds[commands/*]
    index -.-> clean[commands/clean.ts]
    index -.-> config[config.ts]
    index -.-> launcher[launcher.ts]
    index -.-> utils[utils.ts]
    index -.-> resolvetarget[cli/resolve-target.ts]
    index -.-> help[cli/help.ts]
    index -.-> trust[trust.ts]
    index -.-> setup[setup.ts]
    index -.-> self[self.ts]
    index -.-> uioutput[ui/output.ts]
    index -.-> monitorread[monitor-read.ts]

    cliparse --> layout[layout.ts]
    cliparse --> validation[validation.ts]
    cliparse --> utils
    cliparse --> uioutput
    cliparse --> layoutsupport[commands/layout-support.ts]

    layoutsupport --> config
    layoutsupport --> layout
    layoutsupport --> uioutput
    layoutsupport --> utils

    help --> config
    help --> uiansi[ui/ansi.ts]
    help -.->|dynamic| setupgallery[setup-gallery.ts]

    cmds --> config
    cmds --> configresolve[config-resolve.ts]
    cmds --> workspacefocus[workspace-focus.ts]
    cmds --> launcher
    cmds --> utils
    cmds --> validation
    cmds --> monitorread
    cmds --> uiattention
    cmds --> status[status.ts]
    cmds --> statusrecord[status-record.ts]
    cmds --> resolvetarget
    cmds --> layoutsupport
    cmds --> layout
    cmds --> tree[tree.ts]
    cmds --> starship[starship.ts]
    cmds --> trust
    cmds --> commandspec[command-spec.ts]
    cmds --> filelock[file-lock.ts]
    cmds --> paths[paths.ts]
    cmds --> uiansi
    cmds --> uisanitize[ui/sanitize.ts]
    cmds --> uisymbols[ui/symbols.ts]
    cmds --> uioutput
    cmds --> uilayoutpreview[ui/layout-preview.ts]
    cmds --> errors[errors.ts]
    cmds --> sessions[sessions.ts]
    cmds --> backend[backend.ts]
    cmds --> bkselect[backends/select.ts]
    cmds --> bkworkspace[backends/workspace.ts]
    cmds --> ghosttyprobe[backends/ghostty/probe.ts]
    cmds -->|doctor section| rex["backends/rex/*"]
    cmds -.->|dynamic| monitor[monitor.ts]
    cmds -.->|dynamic| snapshot[snapshot.ts]
    cmds -.->|dynamic| briefing[briefing.ts]
    cmds -.->|dynamic| ports[ports.ts]
    cmds -.->|dynamic| launchidentity[launch-identity.ts]
    cmds -.->|dynamic| completions[completions.ts]
    cmds -.->|dynamic| keybindings[keybindings.ts]
    cmds -.->|dynamic| setup

    clean --> statusrecord
    clean --> bkworkspace
    clean --> resolvetarget
    clean --> validation
    clean --> uioutput

    resolvetarget --> config
    resolvetarget --> statusrecord
    resolvetarget --> uioutput
    resolvetarget --> suggest[cli/suggest.ts]
    suggest --> editdistance[edit-distance.ts]

    launcher --> config
    launcher --> configresolve
    launcher --> trust
    launcher --> errors
    launcher --> uisanitize
    launcher --> commandinstall[command-install.ts]
    launcher --> dryrun[dry-run.ts]
    launcher --> layout
    launcher --> tree
    launcher --> utils
    launcher --> validation
    launcher --> starship
    launcher --> statusrecord
    launcher --> launchguards[launch-guards.ts]
    launcher --> commandspec
    launcher --> launchidentity
    launcher --> uioutput
    launcher --> backend
    launcher --> bkselect
    launcher --> uiattention[ui/attention.ts]
    launcher -.->|dynamic| bkworkspace
    launcher -.->|dynamic| setup

    configresolve --> config
    configresolve --> layout
    configresolve --> tree
    configresolve --> trust
    configresolve --> validation
    configresolve --> uioutput

    commandinstall --> utils
    commandinstall --> uiattention
    commandinstall --> uioutput

    dryrun --> starship
    dryrun --> uioutput

    workspacefocus --> status
    workspacefocus --> bkworkspace
    workspacefocus --> validation

    bkselect --> backend
    bkselect --> ghosttybk[backends/ghostty/backend.ts]
    bkselect -.->|dynamic| rex
    bkworkspace --> ghosttyws[backends/ghostty/workspace.ts]
    bkworkspace --> rex
    bkread[backends/read.ts] --> ghosttyread[backends/ghostty/read.ts]
    bkread --> rexread[backends/rex/read.ts]

    ghosttyws --> ghosttynative[backends/ghostty/native.ts]
    ghosttyws --> launchidentity
    ghosttyws --> statusrecord
    ghosttyws --> validation
    ghosttyws --> uisanitize
    ghosttyws --> uioutput
    ghosttynative --> ghosttyprobe
    ghosttynative --> paneinv[backends/ghostty/pane-inventory.ts]
    ghosttynative --> shellescape[shell-escape.ts]
    ghosttynative --> uisanitize
    ghosttyprobe --> utils
    paneinv --> uisanitize
    ghosttyread --> statusrecord

    backend --> backenddetect[backend-detect.ts]
    backend --> rex
    backend --> utils

    ghosttybk --> script[backends/ghostty/script.ts]
    ghosttybk --> paneinv
    ghosttybk --> commandinstall
    ghosttybk --> commandspec
    ghosttybk --> configresolve
    ghosttybk --> tree
    ghosttybk --> launchguards
    ghosttybk --> errors
    ghosttybk --> shellescape
    ghosttybk --> uiprogress[ui/progress.ts]
    ghosttybk --> uioutput
    ghosttybk --> utils

    rex --> backend
    rex --> rexread
    rex --> rexreconcile[backends/rex/reconcile.ts]
    rex --> launchidentity
    rex --> statusrecord
    rex --> filelock
    rex --> systemsleep[system-sleep.ts]
    rex --> errors
    rex --> layout
    rex --> shellescape
    rex --> uiattention
    rex --> uioutput
    rex --> uiprogress
    rex --> uisymbols
    rex --> uiwidth[ui/width.ts]
    rex --> uisanitize
    rex --> utils

    rexread --> rex
    rexread --> rexreconcile
    rexread --> statusrecord
    rexread --> launchidentity
    rexread --> utils

    rexreconcile --> rex
    rexreconcile --> launchidentity
    rexreconcile --> snapshot
    rexreconcile --> uisanitize
    rexreconcile --> statusrecord
    rexreconcile --> utils

    status --> statusrecord
    status --> launchidentity
    status --> bkread
    status --> rexread
    status --> paths
    status --> utils

    statusrecord --> filelock
    statusrecord --> launchidentity
    statusrecord --> backenddetect
    statusrecord --> rex
    statusrecord --> paneinv
    statusrecord --> paths
    statusrecord --> utils

    launchidentity --> self
    launchidentity --> backenddetect
    launchidentity --> tree
    launchidentity --> shellescape
    launchidentity --> paths
    launchidentity --> utils

    launchguards --> utils
    launchguards --> commandspec
    launchguards --> uioutput

    commandspec --> shellescape

    script --> tree
    script --> shellescape
    script --> launchidentity
    script --> paneinv
    script --> ghosttynative
    script --> layout
    script --> utils

    trust --> paths
    trust --> filelock
    trust --> utils
    trust --> uisanitize
    trust --> uioutput

    config --> paths
    config --> filelock
    config --> layout
    config --> validation
    config --> utils

    sessions --> paths
    sessions --> config
    uioutput --> utils
    uiattention --> uioutput
    uiprogress --> utils
    uisanitize --> utils
    uiansi --> uiwidth
    uiansi --> utils
    uilayoutpreview --> uiansi
    uilayoutpreview --> uiwidth

    setup --> config
    setup --> utils
    setup --> starship
    setup -.->|dynamic| setupgallery
    setup --> uiansi
    setup --> uilayoutpreview
    setup --> uisymbols
    setup --> uioutput
    setup --> commandspec
    setup --> editdistance

    briefing --> config
    briefing --> status
    briefing --> statusrecord
    briefing --> uiansi
    briefing --> uisymbols
    briefing --> utils

    monitor --> status
    monitor --> statusrecord
    monitor --> monitorread
    monitor --> monitorinput[monitor-input.ts]
    monitor --> monitorvisibility[monitor-visibility.ts]
    monitor -.->|dynamic| launcher
    monitor -.->|dynamic| workspacefocus
    monitor -.->|dynamic| trust
    monitor --> config
    monitor --> self
    monitor --> uiansi
    monitor --> uisymbols
    monitor --> uiwidth
    monitor --> utils

    monitorread -.->|dynamic| status

    tree --> layout
    tree --> uioutput
    starship --> paths
    starship --> utils
    validation --> utils
    completions --> config
    completions --> layout
    snapshot --> paths
    snapshot --> uiansi
    snapshot --> utils
    ports --> config
    ports --> status
    ports --> trust
    ports --> utils

    %% edges added in the 2026-12 remediation
    ghosttybk --> launchidentity
    briefing --> uisanitize
    briefing --> uiwidth
    completions --> validation
    configresolve --> uisanitize
    config --> uioutput
    config --> uisanitize
    dryrun --> uisanitize
    launchguards --> uisanitize
    launchidentity --> validation
    monitor --> uisanitize
    sessions --> trust
    sessions --> validation
    sessions --> uisanitize
    snapshot --> uioutput
    snapshot --> uisanitize
    statusrecord --> shellescape
    statusrecord --> uisanitize
    trust --> config
    workspacefocus --> launchidentity
    workspacefocus --> statusrecord
    workspacefocus --> projectdirectory[project-directory.ts]
    launcher --> projectdirectory
    cmds --> projectdirectory
    cmds --> subcommandnames[commands/subcommand-names.ts]
    rex --> projectdirectory
    projectdirectory --> uisanitize

    config -.- cfg_fns["addProject, removeProject,
    getProject, listProjects,
    setConfig, removeConfig, listConfig,
    isFirstRun, markFirstRunSkipped,
    readKVFile, readCappedRegularFile,
    MAX_CONFIG_FILE_BYTES,
    listCustomLayouts, readCustomLayout,
    saveCustomLayout, deleteCustomLayout,
    isValidLayoutName, isCustomLayout,
    layoutPath,
    VALID_KEYS, BOOLEAN_KEYS, CLI_FLAGS,
    LAYOUT_NAME_RE"]
    paths -.- paths_fns["CONFIG_DIR, STATUS_DIR,
    SNAPSHOTS_DIR, LAYOUTS_DIR,
    SESSIONS_DIR, TRUST_FILE"]
    layout -.- lay_fns["planLayout, isPresetName,
    getPreset, getPresetNames,
    LayoutOptions, LayoutPlan"]
    script -.- scr_fns["generateAppleScript,
    generateTreeAppleScript,
    generateFocusScript"]
    shellescape -.- esc_fns["escapeAppleScript,
    shellQuote, shellDoubleQuote"]
    commandspec -.- cs_fns["analyzeCommand,
    commandHasShellMeta,
    commandExecutable,
    replaceCommandExecutable"]
    tree -.- tree_fns["parseTreeDSL, buildTreePlan,
    walkLeaves, collectLeaves,
    firstLeaf, findPaneByName,
    extractPaneDefinitions,
    resolveTreeCommands"]
    utils -.- util_fns["SAFE_COMMAND_RE,
    GHOSTTY_PATHS,
    resolveCommand,
    getErrorMessage,
    promptUser, PromptCancelled,
    isDebug, debugLog,
    gitSafeEnv, confirm, supportsColor,
    isInteractiveTerminal"]
    launchguards -.- lg_fns["ensureGhostty,
    ensureAccessibility,
    confirmDangerousCommands,
    printAccessibilityHint"]
    trust -.- trust_fns["isTrusted, trustProject,
    assertTrusted, hashSummonFile,
    readSummonFile, isTrustedContent,
    SummonError, SummonFileRefusedError"]
    starship -.- star_fns["isStarshipInstalled,
    listStarshipPresets,
    isValidPreset,
    ensurePresetConfig,
    getPresetConfigPath,
    resetStarshipCache"]
    setup -.- setup_fns["runSetup, runLayoutBuilder,
    selectLayout, WIZARD_BACK,
    selectGridTemplate, runGridBuilder,
    detectTools, validateSetup,
    gridToTree, findClosestCommand,
    EDITOR_CATALOG, SIDEBAR_CATALOG"]
    setupgallery -.- sg_fns["LAYOUT_INFO,
    GRID_TEMPLATES, GridTemplate"]
    uiansi -.- ansi_fns["bold, dim, green, yellow,
    cyan, magenta, brightCyan,
    colorSwatch, hexToRgb"]
    uisymbols -.- sym_fns["sym (ok, warn, fail,
    info, bullet)"]
    resolvetarget -.- rt_fns["resolveTargetDirectory,
    expandHome, projectSuggestions"]
    completions -.- comp_fns["generateZshCompletion,
    generateBashCompletion,
    generateFishCompletion"]
    validation -.- val_fns["ENV_KEY_RE,
    PROJECT_NAME_RE, PROJECT_NAME_RULE,
    parseIntInRange,
    parsePositiveFloat,
    validateProjectNameOrExit"]
    status -.- status_fns["readStatus, readProjectStatus,
    readProjectStatuses, resolveRecordStatus,
    readAllStatuses, readMaySpawn,
    getGitBranch,
    ResolvedStatus, ReadOptions"]
    rexread -.- rexread_fns["resolveRexStatus,
    adoptUnrecordedRex, rexBinaryPath,
    requireRexBinary, rexCommandGate"]
    statusrecord -.- sr_fns["writeStatus, publishStatus,
    readStatusRecord, withOwnedRecord,
    WorkspaceStatus"]
    briefing -.- briefing_fns["collectBriefingData,
    resetGitDataCache,
    ProjectBriefing"]
    monitor -.- monitor_fns["runMonitor, printStatusOnce"]
    ports -.- ports_fns["detectAllPorts"]
    snapshot -.- snapshot_fns["saveSnapshot, readSnapshot,
    clearSnapshot, formatRestorationBanner"]

    style cfg_fns fill:none,stroke-dasharray:5
    style paths_fns fill:none,stroke-dasharray:5
    style lay_fns fill:none,stroke-dasharray:5
    style scr_fns fill:none,stroke-dasharray:5
    style esc_fns fill:none,stroke-dasharray:5
    style cs_fns fill:none,stroke-dasharray:5
    style tree_fns fill:none,stroke-dasharray:5
    style util_fns fill:none,stroke-dasharray:5
    style lg_fns fill:none,stroke-dasharray:5
    style trust_fns fill:none,stroke-dasharray:5
    style setup_fns fill:none,stroke-dasharray:5
    style sg_fns fill:none,stroke-dasharray:5
    style ansi_fns fill:none,stroke-dasharray:5
    style star_fns fill:none,stroke-dasharray:5
    style comp_fns fill:none,stroke-dasharray:5
    style val_fns fill:none,stroke-dasharray:5
    style status_fns fill:none,stroke-dasharray:5
    style briefing_fns fill:none,stroke-dasharray:5
    style monitor_fns fill:none,stroke-dasharray:5
    style ports_fns fill:none,stroke-dasharray:5
    style snapshot_fns fill:none,stroke-dasharray:5
    style sym_fns fill:none,stroke-dasharray:5
    style rt_fns fill:none,stroke-dasharray:5
    style sr_fns fill:none,stroke-dasharray:5
    style rexread_fns fill:none,stroke-dasharray:5
```

`layout.ts`, `backends/ghostty/script.ts`, `backends/ghostty/pane-inventory.ts`, `tree.ts`, `shell-escape.ts`, `ui/sanitize.ts`, `command-spec.ts`, `setup-gallery.ts`, `ui/ansi.ts`, `ui/width.ts`, `completions.ts`, and `validation.ts` are pure modules with no side effects. `utils.ts` and `paths.ts` only use Node stdlib. `config.ts` depends on `paths.ts` for directory constants and uses in-process mtime-based memoization to avoid redundant disk reads within one invocation. There is no cross-invocation cache: the earlier `cache.json` gave no measured gain and was removed (PE-M1); `SUMMON_NO_CACHE` has no effect. `starship.ts` handles Starship binary detection (cached), preset listing, and TOML config file generation — it depends on `paths.ts` and `utils.ts`.

`index.ts` is a thin dispatch registry (~310 lines) that delegates to `commands/*` handlers and `cli/parse.ts`. It has no static runtime imports: `cli/parse.ts`, `config.ts`, `trust.ts`, `utils.ts`, `launcher.ts`, the help text (`cli/help.ts`) and each command handler (through the lazy registry) are loaded via dynamic `import()` where needed, and the handlers load the full setup wizard, `completions.ts`, `keybindings.ts`, `monitor.ts`, `ports.ts` and `snapshot.ts` the same way. This keeps the `--version`/`--help` and simple-subcommand paths from pulling in the full launch graph. `launcher.ts` also dynamically imports `setup.ts` when an interactive launch needs an editor and has no tree layout. `focus`, `title`, `inspect`, `list` and `freeze` do not load `launcher.ts`: they import `workspace-focus.ts` or `config-resolve.ts`. `open` and the monitor call `prepareLaunch` for stopped or restored workspaces. The `open` picker also loads the launcher to capture placement before selection on a real run. `config-resolve.ts` imports `assertTrusted` from `trust.ts`; `launcher.ts` imports `confirmDangerousCommands` from `launch-guards.ts` and `createTerminalBackend` from `backends/select.ts`, which imports the Ghostty backend and loads the Rex backend through `import()` only when Rex is detected, and `summon list`, `add` and `remove` do not load the status reader (PE-L2); `backends/ghostty/backend.ts` imports `ensureGhostty` and `ensureAccessibility`. All user-facing output is funnelled through `ui/output.ts` (`out`/`err`/`fail`, the unified `summon: error:` prefix); `briefing.ts` and `monitor.ts` import color helpers from `ui/ansi.ts` (not `setup.ts`), and `monitor.ts` imports width-aware truncation from `ui/width.ts` for TUI rendering.

All interactive prompts use `promptUser()` from `utils.ts`. On Ctrl+C or EOF, `promptUser` throws `PromptCancelled` instead of calling `process.exit`, allowing callers to clean up before exiting.

## Backends

Summon drives two terminals behind two ports (`backends/port.ts`). In `launcher.ts`, `prepareLaunch` detects the backend before the trust and config checks. Each attempt creates a `TerminalBackend` (`backends/select.ts`), runs preflight, checks trust and resolves config. Rex uses `beforeLaunch` for late adoption and the P2 switch or restart decision before the editor wizard and `on-start`. `applyLaunchOptions` handles the Ghostty pane probe and Rex P8 notices. A real Rex launch calls `exclusiveLaunch` after prompts and `on-start`. Its per-project lock covers the final decision, layout planning, creation or restart and status publication (BE-L1). A launch preview shows the layout through `dryRun` without running `on-start` or taking the launch lock. The port also provides the D1 hooks. Every recorded workspace is handled by the `WorkspaceBackend` of its stored `backend` field (`backends/workspace.ts`): `focus`, `inspect`, `title` and `clean` dispatch through it. The status reader uses only the read half of that port (`RecordReader`, `backends/read.ts`), so a read loads none of the workspace commands. Nothing in config or on the command line selects the backend; the environment does.

Branches that stay outside `src/backends/` are generic: `status-record.ts` parses the stored `backend` field and drops the other backend's identity; `setup.ts` words the wizard for the detected backend; `status.ts` (`readMaySpawn`, `statusesMaySpawn`) decides from stored fields, through the record port's `spawnsProcess`, whether a read may spawn `rex` (PE-H1); `commands/doctor.ts` names the detected backend. `backend.ts` imports `backends/rex/cli.ts` for detection itself.

| Where `summon` runs | Backend |
|---|---|
| `TERM_PROGRAM=rex`, `rex` CLI found | Rex on the inherited `REX_SERVER` (else the default socket) |
| `TERM_PROGRAM=rex`, `rex` CLI missing | Ghostty when installed (notice), else fail |
| `TERM_PROGRAM=ghostty` | Ghostty (inherited `REX_*` ignored) |
| Another `TERM_PROGRAM` | Ghostty when installed, else Rex when its CLI is found (`REX_SERVER` ignored) |
| No `TERM_PROGRAM` | `REX_SERVER` only when `rex whoami` answers on it; else Ghostty when installed, else Rex |

The table is a pure function (`backend-detect.ts`) over an env snapshot and injected probes, so each row is a unit test. `backend.ts` looks the `rex` CLI up at most once per detection; `backends/rex/read.ts` caches the binary path per process (`rexBinaryPath`), and `status.ts` re-exports that memo.

- **Ghostty** (`backends/ghostty/`): the adapter (`backend.ts`), the record port (`workspace.ts`), the AppleScript generator (`script.ts`), native scripting (`native.ts`), the pane inventory and the app probes; the AppleScript path described below; liveness from the per-launch `.pid`/`.active` markers.
- **Rex** (`backends/rex/`): for a fresh session on a Unix socket, Summon checks before `on-start` that the login shell is executable and that `/usr/bin/env` will not treat its path as an assignment. It checks the same path again under the launch lock. The launch writes a manifest, sends `session.create` (one block per pane, each an interactive login shell started under `/usr/bin/env` with the workspace variables), records the session, window and block ids from the server's answer (on a lost answer it waits for the root pane's token file instead), and selects the session in a connected Rex app (the one attached to the caller's Rex session when there is one, else the newest; the same choice when a later `summon <project>` switches to the running workspace).

  `ls` and `session.view` establish the initial state (`active`, `partial`, `stopped` or `unknown`). A live root block without live launch markers reads `restored` (D6) if its receipt remains or its restart setup file has expired. To detect a restart before the first receipt, Summon compares the host and instance IDs before and after a direct `session.create` on a Unix socket when Rex supplies an instance ID. It stores the confirmed ID in `rex.originInstanceId`, or `null` if confirmation fails. Records without this field skip the extra instance check. For a live root with no receipt, `.pid`, `.active` or root setup file, the same instance means `active`, a new instance on the same host means `restored` and an inconclusive check means `unknown`.

  A lost creation answer is adopted from the manifest and pane files on the next status read; a record with unverified panes is refreshed from the pane files before the state probe; a workspace that ended outside Summon is reconciled (snapshot, `endedAt`, file removal) under the status lock, and a read whose record is replaced by another launch meanwhile resolves the new generation on its own. Adoption, the refresh and the end of a launch are the writing steps of `backends/rex/reconcile.ts`; the reader in `status.ts` runs them on every read unless it passes `{ reconcile: false }`; status commands (`status`, the monitor, `open`, `focus`, `inspect`, `title`, `briefing`, `ports`) reconcile by default. A read with `{ reconcile: false }` writes nothing: late adoption is split into a read-only plan (`planAdoption`) and its writes (`applyAdoption`, which walks the plan with `walkAdoption`), and such a read resolves the record the plan would publish (`adoptionPreview`) in memory. After the pass adopts a launch, its later writes expect the adopted launch id, so a later gone launch's files are removed in the same pass. `summon open --dry-run` passes `{ reconcile: false }` for both a named project and the preview picker. The live picker reconciles with `{ batch: true }`. A launch dry run calls `beforeLaunch` with `{ dryRun: true }`: `previewAdoptionForLaunch` walks the same plan with steps that write nothing, and `maybeSwitchToExisting` decides on the forecast record, applies new pane files to a copy (`paneMappingAdditions`) and lists app clients instead of showing the session.

The status record is shared by both backends. `parseWorkspaceStatus` builds the in-memory union from the stored `backend` field (absent means Ghostty) and keeps only that backend's identity, so a Rex record carries no `native` and a Ghostty record no `rex`; a Rex record whose identity was invalid stays a Rex record without one, which every reader treats as `unknown`. The record is written only through `withOwnedRecord` (`status-record.ts`), which takes the file lock and checks that the record still belongs to the launch the writer expects. The user-facing contract is in `docs/rex.md`.

## Data Flow

```mermaid
flowchart TD
    cli["CLI invocation"] --> parse["cli/parse.ts: parseCli()
    flags: --help, --version, --layout,
    --editor, --panes, --editor-size,
    --sidebar, --shell, --starship-preset,
    --auto-resize, --no-auto-resize, --dry-run,
    --env, --font-size, --on-start,
    --clean, --no-clean,
    --new-window, --fullscreen, --maximize, --float,
    --orphans (clean only)"]
    parse --> helpcheck{"--help flag?"}

    helpcheck -->|yes| showhelp["dynamic import cli/help.ts
    → show help text
    (subcommand-specific or full)"]

    showhelp --> exit0h["exit 0"]

    helpcheck -->|no| firstrun{"isFirstRun() with stdin and stdout on TTYs,
    bare summon or launch target, no --dry-run?"}

    firstrun -->|yes| wizard["setup.ts: runSetup()
    interactive wizard
    (layout, editor, sidebar, shell)"]
    wizard -->|"Ctrl+C or EOF"| wizardskip["exit 130; the exit hook calls
    markFirstRunSkipped() (empty config)"]
    wizard --> wizardsave["setConfig() for each choice
    + validateSetup() tool checks"]
    wizardsave --> wizardcont{"subcommand
    provided?"}
    wizardcont -->|no| exit0["exit 0
    (bare summon)"]
    wizardcont -->|yes| dispatch

    firstrun -->|no| noargs{"subcommand
    provided?"}
    noargs -->|no| showhelp0["show help text
    (exit 0)"]
    noargs -->|yes| dispatch{"subcommand dispatch"}

    dispatch -->|"add / remove / list
    set / config"| configrw["config.ts
    read/write"]
    dispatch -->|"setup"| wizardexplicit["setup.ts: runSetup()
    (explicit invocation)"]
    dispatch -->|"trust"| trustcmd["trust.ts: trustProject()
    SHA-256 hash stored in trust file"]
    dispatch -->|"completions"| compgen["completions.ts:
    generateZsh/Bash/FishCompletion()"]
    dispatch -->|"doctor"| doctor["Ghostty checks when applicable,
    Rex CLI, server and app clients,
    optional server diagnostics with --verbose"]
    dispatch -->|"open"| open{"Workspace state?
    Pick a project if no name was given"}
    open -->|running| focusrow["Focus the recorded workspace or preview focus"]
    open -->|unknown| abortrex
    open -->|"stopped or restored"| openlaunch["Launch with the detected backend.
    From another Rex session, restart eligible commands in place.
    Ghostty can open a separate workspace."]
    openlaunch --> launch
    dispatch -->|"export"| export["export resolved config
    as .summon file"]
    dispatch -->|"keybindings"| keybindgen["keybindings.ts:
    generate key table config to stdout"]
    dispatch -->|"freeze"| freeze["snapshot config
    as custom layout"]
    dispatch -->|"layout"| layoutcmd["layout subcommand
    create / save / list / show / delete / edit"]
    dispatch -->|"status"| statusdash["monitor.ts: runMonitor()
    or printStatusOnce() (--once)"]
    dispatch -->|"switch (alias of open)"| open
    dispatch -->|"briefing"| briefingcmd["briefing.ts: collectBriefingData()
    overnight commits, dirty files, recommendations"]
    dispatch -->|"ports"| portscmd["ports.ts: detectAllPorts()
    scan env, package.json, framework configs"]
    dispatch -->|"snapshot"| snapshotcmd["snapshot.ts:
    save / show / clear context snapshots"]
    dispatch -->|"session"| sessioncmd["commands/session.ts:
    launch / add / remove / list / show / --all"]
    dispatch -->|"clean"| cleancmd["commands/clean.ts:
    close an empty Rex session,
    --orphans reviews earlier launches"]
    dispatch -->|"focus / inspect / title"| workspacecmd["commands/workspace.ts:
    per backend, Ghostty native or Rex"]
    dispatch -->|"default (launch target)"| overrides["build CLIOverrides
    from parsed flags"]
    overrides --> resolve["resolve target directory
    (., absolute path, or project name)"]
    resolve --> launch["launcher.prepareLaunch(targetDir, overrides)"]
    launch --> detect["backend.ts resolveBackendForLaunch()
    table in backend-detect.ts"]
    detect --> preflight["createTerminalBackend() and preflight checks"]
    preflight --> trustcheck["config-resolve.ts readTrustedSummonFile()
    read .summon once, assertTrustedContent()
    verifies its SHA-256 hash"]
    trustcheck -->|"untrusted, first attempt on a TTY"| trustprompt["trust.ts withTrustPrompt()
    prompt to trust .summon"]
    trustcheck -->|"untrusted otherwise"| abort
    trustcheck -->|trusted| resolvecfg
    trustprompt -->|accepted| preflight
    trustprompt -->|denied| abort1["exit 130 (cancelled)"]
    resolvecfg["config-resolve.ts: resolveConfig(targetDir, cliOverrides, content)"]

    resolvecfg --> readkv["readKVFromString(trusted .summon content)"]
    resolvecfg --> resolvekey["resolve layout key
    CLI > project > global"]
    resolvecfg --> expand["expand preset or custom layout
    if layout is a known name"]
    resolvecfg --> layer["layer each key:
    CLI > project > global > preset/custom"]
    resolvecfg --> envvars["collectEnvVars()
    machine < project < CLI"]

    resolvecfg -->|rex| adopt["backend.beforeLaunch()
    late adoption of lost launches
    (forecast in memory for a dry run)"]
    adopt --> switchcheck{"maybeSwitchToExisting()
    check recorded session and --new-window"}
    switchcheck -->|switched| switched["Show the session in a Rex app
    or preview the switch on a dry run"]
    switchcheck -->|unshown| unshown["Keep the running session open"]
    switchcheck -->|refused| abortrex["exit 2"]
    switchcheck -->|"restart or create"| editorcheck
    resolvecfg -->|ghostty| editorcheck

    editorcheck{"editor or tree layout configured?
    (from any config layer)"}
    editorcheck -->|yes| checklayout
    editorcheck -->|"no, interactive real run"| wizardredirect["setup.ts runSetup()
    (auto-redirect)"]
    wizardredirect --> resolvecfg2["recheck trust and resolve config again"]
    resolvecfg2 --> checklayout
    editorcheck -->|"no, noninteractive or dry run"| abortnoedit["exit 1, run summon setup
    or summon set editor"]

    checklayout["In Rex, checkLayout() verifies the login shell
    for a fresh local session or checks planned
    pane names for a restart"]
    checklayout -->|invalid| abort["exit 1"]
    checklayout -->|continue| nestcheck{"Real Ghostty launch in the current tab
    with SUMMON_WORKSPACE set and stdin on a TTY?"}
    nestcheck -->|yes| warnNest["warn about nested splits
    (suggest --new-tab or --new-window)"]
    warnNest -->|cancel| abort1
    warnNest -->|continue| options
    nestcheck -->|no| options["applyLaunchOptions()"]

    options --> drycheck{"--dry-run?"}
    drycheck -->|yes| preview["planWorkspace() and printDryRun()
    no on-start, launch lock or publication"]
    drycheck -->|no| security{"launch commands with
    shell metacharacters?"}
    security -->|yes| confirm["confirm or skip each command
    (TTY only)"]
    confirm -->|denied| abort1
    confirm -->|non-TTY| abortrex
    confirm -->|continue| onstart
    security -->|no| onstart{"on-start hook
    configured and enabled?"}
    onstart -->|yes| runonstart["execute on-start command
    in target directory"]
    runonstart --> lockcheck
    onstart -->|no| lockcheck{"Rex launch?"}
    lockcheck -->|yes| rexlock{"exclusiveLaunch() (BE-L1)
    per-project lock held through publishStatus()
    repeat P2 for a restart or changed record"}
    rexlock -->|switched| switched
    rexlock -->|unshown| unshown
    rexlock -->|refused| abortrex
    rexlock -->|proceed| layoutfork
    lockcheck -->|no| layoutfork{"planWorkspace() with a tree layout?"}

    layoutfork -->|yes| treepath["resolveTreeCommands()
    → buildTreePlan()"]
    layoutfork -->|no| plan["planLayout(opts)
    compute pane counts and sizes"]
    treepath --> backendfork{"launch operation?"}
    plan --> backendfork

    backendfork -->|ghostty| ghostty["backends/ghostty/backend.ts, Ghostty only:
    ensureGhostty(), ensureAccessibility()"]
    ghostty --> ensure["ensureCommand() for each
    pane command"]
    ensure --> gen["generateAppleScript() or
    generateTreeAppleScript()
    build script string"]
    gen --> exec["executeScript():
    execFile('osascript'), script on stdin"]

    backendfork -->|"Rex restart"| rexrestart["relaunchRestored() restarts eligible
    commands in the same session"]
    backendfork -->|"fresh Rex session"| rexwho["backends/rex/backend.ts
    recheck the login shell on a local socket,
    rex whoami on the server"]
    rexwho --> rexbuild["buildSessionCreateRequest()
    build the launch manifest"]
    rexbuild --> rexcreate["createWorkspace():
    write the manifest, session.create, record ids,
    confirm the local instance when available,
    select the session in a connected Rex app"]

    exec --> publish["publishStatus():
    status record under the file lock"]
    rexcreate --> publish
    rexrestart --> publish
```

## Setup Wizard

`setup.ts` implements the interactive first-run onboarding wizard. The full wizard is loaded via dynamic `import()` from `index.ts` to avoid adding to the startup cost of normal launches. `renderLayoutPreview` lives in `ui/layout-preview.ts`, which `commands/layout.ts` imports for the `layout list` command.

### First-Run Detection

`isFirstRun()` in `config.ts` is true when `~/.config/summon/config` does not exist. No read creates a file, and `summon add` creates only `projects`. A saved setting (the wizard, `summon set`) creates the config file, and an empty file still counts as set up.

The auto-trigger in `index.ts` fires when:
1. `isFirstRun()` returns `true` (no config file)
2. `isInteractiveTerminal()` in `utils.ts` is true: stdin and stdout are both TTYs
3. No subcommand was given, or the first argument is a launch target and not a registry command
4. The command omits `--dry-run`

A skip (Ctrl+C or EOF at any wizard prompt) exits 130. An exit hook then calls `markFirstRunSkipped()`, which creates an empty config file (mode 600, never over an existing file), so the wizard does not come back. A crash (exit 1) writes nothing.

### Wizard Flow

1. **Welcome banner** — wizard hat mascot (magenta Unicode art), colored SUMMON logo (cyan→green gradient), and a random rotating tip from 10 feature-discovery hints. Respects `NO_COLOR`.
2. **Layout selection** — numbered list of 5 presets with ASCII diagrams, plus a "custom" option that flows into the layout builder
3. **Editor selection** — catalog of common editors, detected via `resolveCommand()`, sorted available-first (skipped for custom layouts)
4. **Sidebar selection** — catalog of common sidebar tools, same detection pattern (skipped for custom layouts)
5. **Shell selection** — plain shell, disabled, or custom command (skipped for custom layouts)
6. **Starship prompt theme** — if Starship is installed, shows available presets with true-color palette swatches for the 4 color-rich presets (pastel-powerline, tokyo-night, gruvbox-rainbow, catppuccin-powerline). Includes Skip and "Random (surprise me!)" options. Gracefully skipped if Starship is not installed.
7. **Summary** — display chosen configuration
8. **Confirmation** — Y/n; declining loops back to step 2
9. **Validation** — check each chosen command with `resolveCommand()`, check Ghostty installation, show install hints for missing tools (skipped for custom layouts)
10. **Save** — write each key via `setConfig()`

### Visual Layout Builder

The layout builder (`runLayoutBuilder`) provides a visual way to create custom layouts:

1. **Template gallery** — side-by-side mini diagrams of 7 common grid shapes (`GRID_TEMPLATES`), rendered via `renderMiniPreview()` and composed by `renderTemplateGallery()`. Adapts items per row to terminal width.
2. **Arrow-key grid builder** — selecting "Build from scratch" enters raw mode (`runGridBuilder`). Users sculpt a grid shape with arrow keys (←→ columns, ↑↓ panes, Tab/Shift+Tab focus). Uses `applyGridAction()` for immutable state management and `PreviewRenderer` for flicker-free in-place rendering.
3. **Command assignment** — sequential prompts for each pane command with in-place live preview. After each command entry, the layout diagram redraws in place via ANSI cursor control (`ansiUp`, `ansiClearDown`, `ansiSyncStart/End`). Unfilled cells show dimmed `?` placeholders.
4. **Validation** — commands validated against PATH with typo detection (`findClosestCommand` using Levenshtein distance). Closest match suggested if not found.

### Tool Catalogs

Editors and sidebar tools are defined as `ToolEntry[]` catalogs in `setup.ts`. Each entry has `cmd` (binary name), `name` (display name), and `desc` (description). The `detectTools()` function runs `resolveCommand()` against each catalog entry and returns `DetectedTool[]` with an `available` boolean.

### Color Support

ANSI colors are controlled by `supportsColor()` from `utils.ts`, called at invocation time inside each color helper. All color functions (`bold`, `dim`, `green`, `yellow`, `cyan`) pass through when `supportsColor()` returns false, per the [no-color.org](https://no-color.org/) convention. Evaluating at call time (not module load) ensures the check reflects the actual output stream for the current invocation.

### Code Splitting

tsup automatically code-splits `setup.ts` and `completions.ts` into separate chunks. These chunks are only loaded when needed (`summon setup` or `summon completions`), keeping the main entry point lean for normal workspace launches. `renderLayoutPreview` comes from `ui/layout-preview.ts` (imported by `commands/layout.ts`), so `layout list` does not load the setup wizard.

## AppleScript Generation

`backends/ghostty/script.ts` exports three pure functions: `generateAppleScript(plan, targetDir, starshipConfigPath, envVars, projectName, launchId, loginShell)` for traditional grid layouts, `generateTreeAppleScript` with the same positional parameters for tree-based custom layouts, and `generateFocusScript(terminalId)` (re-exported from `native.ts`, where it is `generateNativeFocusScript`) for focusing a recorded terminal by its exact id. Each returns a string. Environment variables (including `STARSHIP_CONFIG` when a preset is configured) are set via Ghostty's `surface configuration` mechanism, which propagates them to all panes automatically (including new windows). Font size is also set via surface configuration when `--font-size` is provided. The traditional generator produces this script:

1. Creates a `surface configuration` with the target working directory, font size, and environment variables
2. Creates a new Ghostty window with that configuration (or reuses the front window unless `--new-window` is set)
3. Captures the root terminal (first pane)
4. Splits for sidebar (direction `right`)
5. Splits for right column editors (direction `right` from root)
6. Splits left column vertically for additional editor panes (direction `down`)
7. Splits right column vertically for additional editors + shell pane (direction `down`)
8. Sends commands to each pane: the root pane uses `input text` + `send key "enter"`, while non-root panes use `set initial input of cfg to "command\n"` in their surface configuration. This means non-root panes start as normal interactive login shells (all rc files sourced) and receive the command via PTY buffer injection.
9. Focuses the root editor pane

The root pane is a shell that already runs, so the surface configuration does not reach it. Before the script runs, the Ghostty backend writes a per-launch setup file, `status/<project>.launches/<launchId>.setup` (mode 600, directory mode 700), with `writeRootSetup` and `ghosttyRootSetup` in `launch-identity.ts`. The file holds the workspace exports, the bootstrap line and the cleanup trap, in the login shell's syntax. Its first line removes the file. The script types one fixed line into the root pane, ` [ -r '<path>' ] && . '<path>'` (fish: ` test -r '<path>'; and source '<path>'`), from `rootSetupLine`, and then the `cd`, `clear` and the pane command. The line loads the file only when it can be read, so a root pane that an interrupted launch abandoned prints no error. No environment value is typed, so none reaches shell history. A failed launch removes its setup file. The backend holds SIGINT, SIGTERM and SIGHUP during the script run (`holdInterrupts`). `runLaunchScript` runs osascript with `execFile` (30 s bound), so the event loop stays free during the run. A held signal, whether it reached the process group (Ctrl+C, a terminal hangup) or only Summon, stops osascript (SIGTERM, then SIGKILL after `SCRIPT_STOP_GRACE_MS`, 500 ms); the launch then removes the file and raises the signal again, with no failure hints and no rollback. Success is decided by osascript's exit: a signal that arrives after osascript exited 0 lets the run resolve, the workspace is recorded and the file stays for the root shell, and the signal is raised one check phase later. After the run, until `settle` releases the hold two check phases later, a signal ends the process at once and the file stays. `summon clean` removes an unread setup file, the current launch's included, when it is older than ten minutes; the root shell reads its file within seconds, so the bound never races a launch in progress. A script generated without a launch id types the exports instead.

### AppleScript Object Model

```mermaid
graph TD
    app["application 'Ghostty'"] --> windows
    windows --> tabs
    tabs --> terminals["terminals
    (individual panes/splits)"]
```

Key commands used:
- `new surface configuration` -- create config with working directory, command, etc.
- System Events `keystroke "n" using command down` -- create window (Cmd+N; Ghostty's `new window with configuration` verb is not used)
- `split <terminal> direction <dir> with configuration` -- create split
- `input text "<cmd>" to <terminal>` -- send command text
- `send key "enter" to <terminal>` -- press enter
- `focus <terminal>` -- focus a pane

### Verified Keystroke Pattern (new-tab and new-window)

New tabs (`--new-tab`) and new windows (`--new-window`) are created via System
Events keystrokes (Cmd+T / Cmd+N). Both use an anchored, poll-verified pattern
implemented by `emitVerifiedKeystroke` in `backends/ghostty/script.ts`:

1. **Anchor** — for new-tab, `set summonWin to front window` captures the target
   window before the keystroke, and `activate window summonWin` brings it forward
   again directly before each keystroke.
2. **Baseline** — `id of every tab of summonWin` (new-tab) or `id of every window`
   (new-window) is read inside a `try` block, and their count is the baseline. If the query throws (future
   compatibility fallback), the value stays `-1` and the block degrades to a
   single keystroke + fixed delay.
3. **Retry loop** — up to `KEYSTROKE_ATTEMPTS` (2) times: set `frontmost to
   true`, settle for `KEYSTROKE_SETTLE_DELAY` (0.15s), send the keystroke, then
   poll up to `TAB_POLL_ATTEMPTS` (12) × `TAB_POLL_INTERVAL` (0.05s) ≈ 0.6s for
   the count to increase.
4. **Identity** — the new tab or window is the one in front, unless its ID was in
   the baseline: then it is the one whose ID was not, and without one (it was
   closed again) the script stops with the sentinel error. The panes and the
   rollback mark use that tab or window. With a baseline of `-1` the one in front
   is used, without a rollback mark.
5. **Sentinel error** — if all attempts fail, the script raises
   `error "summon-newtab-failed"` or `error "summon-newwindow-failed"`.
6. **Error mapping** — `executeScript` in `backends/ghostty/backend.ts` catches these sentinels
   before the rollback step: `summon-newtab-failed` maps to `TabOpenError`
   (recoverable — `session --all` skips and continues); `summon-newwindow-failed`
   maps to a plain `Error`. Neither triggers `closeCreatedContainer()` because no
   new surface was created. `summon-tab-changed` (the tab read before the launch
   is gone or no longer has the panes it needs) maps to `SummonError`: nothing was
   closed or typed.

`count of tabs` was empirically validated as a working Ghostty AppleScript query
(2026-06-10). Worst case: 2 × (0.15 + 0.6) ≈ 1.5s, only when a keystroke is
actually dropped; the typical path takes one settle delay + one poll.

### No tmux, No Session Persistence (Ghostty)

Under Ghostty, unlike termplex, summon does not create persistent sessions. Each `summon` invocation creates a new Ghostty window with splits. Closing the window ends everything. There is no detach/reattach. This is a Ghostty limitation -- if they add session persistence in the future, summon can adopt it.

The Rex server holds the session and a Rex app displays it. Under Rex, `summon <project>` switches to an `active` or `partial` session by default. To restart eligible commands in a `restored` session, run it from another Rex session. A Ghostty launch can open a separate workspace and leave the Rex session open (see Backends and `docs/rex.md`).

## Shell Completions

`completions.ts` generates shell completion scripts for zsh, bash, and fish. It is loaded via dynamic `import()` when the user runs `summon completions <shell>`.

The generated scripts:
- Complete subcommands, registered project names, and directories for the first positional argument
- Complete CLI flags when the cursor follows `--`
- Complete layout preset names and custom layout names after `--layout` or `summon set layout`
- Complete layout actions (`create`, `save`, `list`, `show`, `delete`, `edit`) after `summon layout`
- Complete config keys after `summon set`
- Complete shell names (`zsh`, `bash`, `fish`) after `summon completions`
- Complete session names after `summon session`
- Offer `--fix`, `--vim` and `--all` only after `doctor`, `keybindings` and `session`
- Keep only names Summon accepts: in all three shells projects match `PROJECT_NAME_RE` and sessions match `LAYOUT_NAME_RE`; bash and fish also filter layouts by `LAYOUT_NAME_RE`. zsh (`compadd -a`) never evaluates a name, so a file name with shell syntax never reaches a place where a shell evaluates it

Project names are read dynamically from `~/.config/summon/projects` at completion time — no Node.js process is spawned per tab press, so completions are instant.

The module imports `VALID_KEYS`, `CLI_FLAGS`, `BOOLEAN_KEYS`, `LAYOUT_NAME_RE` and `listCustomLayouts()` from `config.ts`, `PROJECT_NAME_RE` from `validation.ts` and `getPresetNames()` from `layout.ts` to keep completable tokens in sync with the source of truth. Custom layout names are merged with preset names at completion time.

## Security

### `.summon` File Trust Gate

`trust.ts` implements a direnv-style trust model. Before `launcher.ts` acts on any `.summon` file, `readTrustedSummonFile()` in `config-resolve.ts` reads it once and `assertTrustedContent()` checks the SHA-256 hash of those exact bytes against `~/.config/summon/trust.json`. If the hash is absent or stale, `withTrustPrompt()` asks on a TTY to trust it; otherwise the user trusts it with `summon trust <dir>`. Trust is revoked on content change.

Every `.summon` read goes through `readSummonFile()` (`readCappedRegularFile()` in `config.ts`). It checks the path, opens the file without blocking, checks the opened file again and reads at most 1 MiB + 1 byte. A FIFO, device, socket, directory or file over 1 MiB is refused with `SummonFileRefusedError`. `assertTrusted()` reads the file once and checks those bytes. Session files use the same reader.

### Control Characters and the Env Denylist

`resolveConfig()` refuses a command key (`editor`, `sidebar`, `secondary-editor`, `shell`, `on-start`, `on-stop`, `tree`, `pane.<name>`) or an `env.*` value that holds a C0, DEL or C1 control character, from `.summon`, machine config, a custom layout or a flag. A tab is allowed, and a command keeps the newline and carriage return that the metacharacter prompt asks about. Under Rex, a tab in a pane command is refused before the launch.

`env.*` keys with a denylisted prefix (`DYLD_`, `LD_`, `GIT_CONFIG`, `REX_`, `SUMMON_`) or a denylisted exact name are ignored with a warning, so a config cannot replace the session identity Rex and Summon give each pane.

### Command Name Validation

`SAFE_COMMAND_RE` in `utils.ts` (`/^[a-zA-Z0-9_][a-zA-Z0-9_.+-]*$/`) validates command binary names before they're passed to `/usr/bin/which` or executed. This prevents injection via crafted command names.

### Shell Metacharacter Detection

`commandHasShellMeta()` in `command-spec.ts` scans command values for shell metacharacters: `;`, `|`, `&`, `` ` ``, `$(`, `${`, `<`, `>`. The detector is quote-aware and handles nested constructs. When `launch-guards.ts: confirmDangerousCommands()` finds suspicious values in a `.summon` file, it prompts the user:

- **TTY**: displays the suspicious commands and prompts for `y/N/s(kip pane)` — `s` skips that pane and continues
- **Non-TTY**: refuses to execute and exits with an error
- **Dry-run**: skips the check entirely (no commands are executed)

### AppleScript Injection Prevention

`shell-escape.ts` exports `escapeAppleScript`, `shellQuote`, and `shellDoubleQuote`. All user values interpolated into AppleScript or shell contexts must pass through one of these functions. A load-bearing static analysis test (`shell-escape.lint.test.ts`) scans every source file at CI time and fails if any raw template literal interpolates a non-escaped user value into an AppleScript or shell context. **Do not remove this test.**

### osascript Execution

`executeScript` in `backends/ghostty/backend.ts` runs `osascript` with `execFile` (not `exec`) and passes the generated AppleScript via stdin, avoiding shell interpretation of the script content. On failure, `closeCreatedContainer()` is called to roll back the window or tab the script recorded as created; it never closes the user's front window.

## Config Resolution

`resolveConfig()` in `config-resolve.ts` merges configuration from multiple sources:

```mermaid
flowchart LR
    cli["CLI flags"] -->|overrides| summon[".summon"] -->|overrides| global["~/.config/summon/config"] -->|overrides| presetcustom["preset / custom layout"] -->|overrides| defaults["built-in defaults"]

    style cli fill:#4a9,color:#fff
    style defaults fill:#888,color:#fff
```

1. Parse the project `.summon` content that `readTrustedSummonFile()` already read and checked, via `readKVFromString` (the file is not read again here)
2. Resolve the `layout` key (CLI > project > global) and expand the matching preset or custom layout as a base. Custom layouts with a `tree=` key produce a `treeLayout` instead of preset-like config.
3. For each config key (`editor`, `sidebar`, `panes`, `editor-size`, `shell`, `auto-resize`, `starship-preset`, `font-size`, `on-start`, `on-stop`, `new-window`, `fullscreen`, `maximize`, `float`), pick the highest-priority value
4. Return `ResolvedConfig` — includes `opts` (partial `LayoutOptions`), `starshipPreset`, `onStart`, `onStop`, `envVars`, and optionally `treeLayout` (tree DSL + pane definitions). `planLayout()` fills remaining defaults for traditional layouts; tree layouts go through `buildTreePlan()` instead.

## Layout Presets

Defined in `layout.ts` as a `Record<PresetName, Partial<LayoutOptions>>`:

| Preset | `editorPanes` | `shell` | `secondaryEditor` |
|---|---|---|---|
| `minimal` | 1 | `"false"` | |
| `full` | 3 | `"true"` | |
| `pair` | 2 | `"true"` | |
| `cli` | 1 | `"true"` | |
| `btop` | 2 | `"true"` | `"btop"` |

### Preset Layouts

Each diagram shows the resulting Ghostty window. The sidebar (lazygit) is always on the right at `100 - editorSize`% width.

#### `minimal` — single editor, no shell

```
┌─────────────────────────────┬───────────┐
│                             │           │
│                             │           │
│           editor            │  lazygit  │
│                             │           │
│                             │           │
└─────────────────────────────┴───────────┘
            75%                    25%
```

#### `full` — 3 editors + shell

```
┌──────────────┬──────────────┬───────────┐
│              │              │           │
│   editor 1   │   editor 3   │           │
│              │              │           │
├──────────────┼──────────────┤  lazygit  │
│              │              │           │
│   editor 2   │    shell     │           │
│              │              │           │
└──────────────┴──────────────┴───────────┘
         75% (2 columns)           25%
```

#### `pair` — 2 editors + shell

```
┌──────────────┬──────────────┬───────────┐
│              │              │           │
│              │   editor 2   │           │
│              │              │           │
│   editor 1   ├──────────────┤  lazygit  │
│              │              │           │
│              │    shell     │           │
│              │              │           │
└──────────────┴──────────────┴───────────┘
         75% (2 columns)           25%
```

#### `cli` — single editor + shell

```
┌──────────────┬──────────────┬───────────┐
│              │              │           │
│              │              │           │
│    editor    │    shell     │  lazygit  │
│              │              │           │
│              │              │           │
└──────────────┴──────────────┴───────────┘
         75% (2 columns)           25%
```

#### `btop` — editor + btop + shell

```
┌──────────────┬──────────────┬───────────┐
│              │              │           │
│              │     btop     │           │
│              │              │           │
│    editor    ├──────────────┤  lazygit  │
│              │              │           │
│              │    shell     │           │
│              │              │           │
└──────────────┴──────────────┴───────────┘
         75% (2 columns)           25%
```

## Layout Algorithm

Given `N` editor panes (default 2) and shell toggle:

1. **Left column**: `ceil(N/2)` editor panes
2. **Right column**: `N - ceil(N/2)` editor panes + (1 shell pane if `hasShell`)
3. **Sidebar**: separate column at `100 - editorSize`% width

### Shell Pane

| Input | `hasShell` | `shellCommand` |
|---|---|---|
| `"true"` | `true` | `null` (plain shell) |
| `"false"` or `""` | `false` | `null` |
| anything else | `true` | the input string |

### Secondary Editor

`secondaryEditor` allows a preset to specify a different command for right-column editor panes. Used by the `btop` preset to run `btop` in the right column while the left column runs the primary editor.

### Split Percentage Formula

When splitting `N` panes into a column, each split uses:

```
pct(i) = floor((N - i) / (N - i + 1) * 100)
```

where `i` is the 1-based index of the split. This produces equal-height panes.

## Config Storage

### Machine-level

Config files live at `~/.config/summon/`:

| File | Purpose |
|---|---|
| `config` | Machine-level settings (editor, sidebar, panes, editor-size, shell, layout, auto-resize, starship-preset, font-size, on-start, on-stop, new-window, fullscreen, maximize, float, env.*) |
| `projects` | Project name-to-path mappings |
| `layouts/` | Custom layout files (key=value, may include `tree=` DSL) |
| `starship/` | Cached Starship preset TOML files (auto-generated by `ensurePresetConfig()`) |
| `status/` | Workspace status records (`<project>.json`) and per-launch files under `<project>.launches/` (`.pid`, `.active`, Ghostty root setup files `<launchId>.setup`, Rex manifests and pane files), managed by `status-record.ts` and `launch-identity.ts`; lock directories `<project>.json.lock/` (record writes) and `<project>.launch.lock/` (one Rex launch at a time, BE-L1) while held |
| `snapshots/` | Context snapshot JSON files per project (managed by `snapshot.ts`) |
| `sessions/` | Named session files: one project name per line, `#` comments allowed. A file that is not a regular file, is over 1 MiB or has a line that is not a project name is refused (managed by `sessions.ts`) |

Both use `key=value` format, one entry per line. No read creates a file: `config` appears at the first saved setting or a skipped first-run wizard, and `projects` at the first `summon add`.

### Per-project

A `.summon` file in the project root uses the same `key=value` format.

## Build Pipeline

1. **tsup** compiles `src/index.ts` to `dist/index.js` (ESM, target node22, minified)
2. **Shebang injection**: `#!/usr/bin/env node` banner prepended
3. **Version injection**: `__VERSION__` replaced with `package.json` version at build time
4. **Code splitting**: `setup.ts` and `completions.ts` are auto-split into separate chunks via dynamic `import()`
5. **prepublishOnly**: runs `pnpm run build` before any `npm publish`

The `files` field in package.json limits the published package to `dist/` only. Total bundle size is about 286 KB (285,822 bytes) of JavaScript across 83 files (entry plus chunks, source maps excluded; measured 2026-10-31 at b7879cf).
