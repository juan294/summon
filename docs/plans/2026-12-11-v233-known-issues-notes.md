# Summon 2.3.3 implementation handoff

The owner authorized both phases of `2026-12-11-v233-known-issues.md`, local integration into `develop` and removal of the task worktree. Implementation started from `7688567` on `fix/v233-known-issues` in `/Users/juan/code/summon-v233`. The implementation overlay `.rpi/project/rpi-implement.md` is absent. The stock workflow applies. Raw run logs are in `docs/agents/v233-implementation/` in the primary checkout.

## Phase 1

The baseline private Rex 1.0.1 server reproduced all three native regressions. The existing full-layout restart passed. A root waiting for a closing quote and a root running a Bash script both reported a successful restart. The smaller-layout preview included the side pane. See `phase1-native-restore-red.log`.

The restart assignment covers 1A and 1B in order. The adoption assignment covers 1C. A separate assignment owns the private-server scenarios and their teardown. The integration owner covers 1D, the changelog, phase verification and integration. Each implementation assignment provides failing and passing test results and stays local. The native assignment runs only on its own socket and temporary homes.

The targeted tests reproduced the layout and process errors (four failures), the missing root receipt (two failures), the adoption and cleanup issues (11 initial failures plus a separate retry assertion), and both session outcome errors. The isolated native tests cover a continuation prompt and recovery, a waiting Bash script, and an omitted side pane. Native fixture review required successful capture reads for negative assertions and a teardown budget long enough to stop its private server. Both changes passed independent recheck.

The KI-4 to KI-6 and KI-8 reviewer approved the switch, cleanup and session outcome paths after the missing-manifest repair. Five focused recovery checks and 397 related cases passed. The native test author reviewed the production paths. The restart author reviewed the native fixture. The simplify pass checked changed production, tests and docs for reuse, readability and repeated work. It reused the manifest already loaded for the current generation, removed a redundant search and a second file read, and expanded the Rex launch result type for readability. Full verification covers those edits.

Phase 1 passed on source tree `c4e083dc81b387bc4b7616ed714d080083a26312`, Node 24.24.0, pnpm 10.29.2 and Rex 1.0.1. Typecheck, lint, build, diff checks and the zero-runtime-dependency invariant passed. The full suite passed 4,667 tests with 25 gated skips. Release probes passed 82/82. Coverage passed with 97.16% statements, 93.26% branches, 97.99% functions and 98.68% lines. Required native runs passed in sequence (private restore 4/4, native 2/2, lifecycle 2/2, CLI 14/14). Private fixtures stopped and removed their temporary roots. Fish execution was unavailable on this machine. Phase 2 entry is authorized by the owner’s all-phases instruction.

## Deviations

- P2 added up to eight seconds between the initial foreground check and writing into a side pane. Review found that the side could start a program while the root was settling. Each side now gets a fresh process check immediately before its write. A changed program, unreadable process or incompatible shell syntax leaves that pane alone and removes its unused setup file. All three added tests reproduced the former second write before repair.
- A status read can see an in-flight restart’s root receipt before the active launcher writes to its side panes. Adoption now respects that launch’s lock. A focused regression covers the ordering.

- A missing predecessor manifest combined with an unlink failure left status without the ID and pane list it needed for a retry. The successor Rex record can now retain the validated predecessor ID and pane names until guarded cleanup succeeds. This optional version 1 field also covers recorded panes without mapped blocks. A misplaced record or manifest cannot establish ownership in a different project.
