# Summon 2.3.3 implementation handoff

The owner authorized both phases of `2026-12-11-v233-known-issues.md`, local integration into `develop` and removal of the task worktree. Implementation started from `7688567` on `fix/v233-known-issues` in `/Users/juan/code/summon-v233`. The implementation overlay `.rpi/project/rpi-implement.md` is absent. The stock workflow applies. Raw run logs are in `docs/agents/v233-implementation/` in the primary checkout.

## Phase 1

The baseline private Rex 1.0.1 server reproduced all three native regressions. The existing full-layout restart passed. A root waiting for a closing quote and a root running a Bash script both reported a successful restart. The smaller-layout preview included the side pane. See `phase1-native-restore-red.log`.

The restart assignment covers 1A and 1B in order. The adoption assignment covers 1C. A separate assignment owns the private-server scenarios and their teardown. The integration owner covers 1D, the changelog, phase verification and integration. Each implementation assignment provides failing and passing test results and stays local. The native assignment runs only on its own socket and temporary homes.

The targeted tests reproduced the layout and process errors (four failures), the missing root receipt (two failures), the adoption and cleanup issues (11 initial failures plus a separate retry assertion), and both session outcome errors. The isolated native tests cover a continuation prompt and recovery, a waiting Bash script, and an omitted side pane. Native fixture review required successful capture reads for negative assertions and a teardown budget long enough to stop its private server. Both changes passed independent recheck.

The KI-4 to KI-6 and KI-8 reviewer approved the switch, cleanup and session outcome paths after the missing-manifest repair. Five focused recovery checks and 397 related cases passed. The native test author reviewed the production paths. The restart author reviewed the native fixture. The simplify pass checked changed production, tests and docs for reuse, readability and repeated work. It reused the manifest already loaded for the current generation, removed a redundant search and a second file read, and expanded the Rex launch result type for readability. Full verification covers those edits.

Phase 1 passed on source tree `c4e083dc81b387bc4b7616ed714d080083a26312`, Node 24.24.0, pnpm 10.29.2 and Rex 1.0.1. Typecheck, lint, build, diff checks and the zero-runtime-dependency invariant passed. The full suite passed 4,667 tests with 25 gated skips. Release probes passed 82/82. Coverage passed with 97.16% statements, 93.26% branches, 97.99% functions and 98.68% lines. Required native runs passed in sequence (private restore 4/4, native 2/2, lifecycle 2/2, CLI 14/14). Private fixtures stopped and removed their temporary roots. Fish execution was unavailable on this machine. Phase 2 entry is authorized by the owner’s all-phases instruction.

## Phase 2

The phase started from `885f63c` after the live Rex CLI suite passed 14/14 and the pre-commit hook passed. The same 14 shared Rex sessions were present before and after the Phase 1 native checks. Phase 2A (lock preflight), 2C (Ghostty) and 2D (status) used separate disposable detached worktrees at this commit. The integration owner implemented 2B and integrated the unit diffs. The assignments permitted local tests only and left commits, native verification and worktree removal with the integration owner.

The lock, config, spinner and status regressions all failed on pre-fix behavior. The four isolated unit suites passed (2A 290 tests, 2B 45, 2C 50 plus three existing spinner tests, 2D 319). All four units passed independent source review. The simplify pass checked reuse, quality and efficiency across the phase diff. It kept the shared lock refusal and display-width functions and changed the manifest-row helper to accept the single project both callers actually supply. This removes a wrapper loop and a temporary set on single-project reads. The combined status and monitor suites passed again after simplification.

Phase 2 passed on source tree `22f4d383d589403e48c483166171b15ab3e4a0fe`, using the Phase 1 runtime. Typecheck, lint, build, diff checks and the zero-runtime-dependency invariant passed. The core suite passed 4,676 tests with 25 gated skips. Release probes passed 82/82 and Lua passed 60/60. Coverage passed with 97.17% statements, 93.33% branches, 97.99% functions and 98.68% lines. The required live Rex CLI suite passed 14/14 after the last source change. The shared server session set matched the initial 14. In 30-column PTYs the Ghostty progress label occupied 27 columns, the frame cleared before the ready line, and three lost launches each printed one notice (registered and unregistered). The mode-000 lock refused before trust and left the trust file absent. After chmod the trust question returned. The PTYs used disposable homes, fake osascript and a fake Rex binary. Real Ghostty A9 remains a release gate. The approved scope ends with local integration and removal of the task worktrees.

## Deviations

- P2 added up to eight seconds between the initial foreground check and writing into a side pane. Review found that the side could start a program while the root was settling. Each side now gets a fresh process check immediately before its write. A changed program, unreadable process or incompatible shell syntax leaves that pane alone and removes its unused setup file. All three added tests reproduced the former second write before repair.
- A status read can see an in-flight restart’s root receipt before the active launcher writes to its side panes. Adoption now respects that launch’s lock. A focused regression covers the ordering.

- A missing predecessor manifest combined with an unlink failure left status without the ID and pane list it needed for a retry. The successor Rex record can now retain the validated predecessor ID and pane names until guarded cleanup succeeds. This optional version 1 field also covers recorded panes without mapped blocks. A misplaced record or manifest cannot establish ownership in a different project.

- The status listing sorts newest first, while a single-project read uses the oldest manifest and the registered-project display retains the last row’s metadata. The implementation attaches notices to the first visible row in each path. The monitor carries those notices to the registered row without changing its selected metadata.

- The first Phase 2 test and coverage runs failed the existing CLI case for `env.REX_OLD-NAME`, which is both malformed and denylisted. The launch resolver gives the denylist reason precedence, and this entry already had a file-removal hint. The repair preserves that reason and hint. Other invalid names now get the invalid-name suffix and file-removal hint. The original CLI assertion and the new ESC and tab assertions all passed together after repair.

- V3 keeps the Phase 2 before-trust refusal even when a direct launch could switch to a running workspace. The separate focus paths remain available. A built-CLI regression confirmed the distinction between direct launch and named open, and the monitor dispatch test confirmed the active-row behavior.
- V6 changes the lock from a fixed maximum transaction time to an inactivity bound. A restored workspace can perform two bounded Rex calls per side pane after its initial process checks, making the old total-time assumption invalid. Inspection and recovery still use the same token format.

## Validation repairs for 1d4b3fe

The local validation requested changes after the original two phases. This repair follows the owner's V3 recommendation and keeps the original validation report as the record of that candidate.

| Finding | Disposition |
| --- | --- |
| V1 | A case-only lookup can use the spelling in the record or manifest when both names resolve to the same filesystem entry. Focus, inspect and title pass the stored name to the backend. Status discovery associates a differently spelled launches directory with its record once. Restart and interrupted adoption preserve cleanup ownership after case-only re-registration. Tests cover case-preserving storage, foreign entries and recovery of older artifacts. |
| V2, V9 | Terminal detection and project naming happen once per launch. Each trust attempt checks the lock and reads the project file again. A built-CLI test checks an unchanged trust database on refusal, then grants trust after chmod and counts the warning and Rex probe. |
| V3 | Accepted the early refusal on the direct launch path, including an already running Rex workspace. The built CLI verifies exit 2 with an unreadable lock and verifies that named open and focus can still select that session. Monitor Enter on an active row calls the same focus path, as verified at the monitor boundary. Stopped rows go through launch preflight. |
| V4, V5 | A restart and its preview share the pane selection and the cleanup candidate list. Both name programs outside the layout. The dry run forecasts the removal notice for an earlier unconfirmed restart and preserves its files. |
| V6 | Each bounded Rex call under the project launch lock renews that owner's token. Five minutes now measures inactivity. The waiter retains its 5.5-minute timeout. A 12-pane backend regression covers 350 simulated seconds. The owner must also prove it still holds the token before record replacement or discard. Tests resume an expired owner after a newer publication and verify that the newer record survives. |
| V7, V8 | The ordinary backend suite exercises restart preview notes and the real restarted outcome. Removing either connection reproduced a failing assertion. |
| V10 | Incomplete child or ancestor data falls back to the foreground name when it cannot identify a nested program. A usable ancestor can still identify a nested shell. |
| V11 | When cleanup removes the predecessor files but cannot clear the pending status field, the notice identifies the failed record write and how to retry. |
| V12, V13 | Both manuals identify Summon as the component checking the process ancestry and launch lock. The static Ghostty progress line is omitted when it cannot fit on stderr. Backend selection tests cover the preflight hook. |

Reviewers independently checked the case-lookup and restart paths, the lock lifecycle and the terminal output. Their follow-up tests reproduced duplicate status rows after a case-only rename, skipped cleanup after re-registration, and stale publication after a suspended process resumed. The repairs passed re-review. The simplify pass reused the launch-directory identity check and the shared pane and cleanup lists. It preserved the exact-name fast path for normal record reads.

The full run exposed four focus test failures. Their mocked status records omitted the required project field. The fixtures now carry the same stored project name returned by the real record parser. The existing assertions for refusing a different directory, selecting the exact terminal and handling permission failures remain in place.

The repair worktree was `/Users/juan/code/summon-v233-repair` on `fix/v233-validation`, based on `1d4b3fe`. There was no project-specific implementation overlay. Source tree `3eeae04d72120e9deab53ebb08af75ead2bfe723` passed typecheck, lint, build and the core suite (4,703 passed, 25 gated skips). The release probes passed 82/82, Lua passed 60/60 and runtime dependencies remained zero. Coverage was 97.40% statements, 93.51% branches, 98.14% functions and 98.92% lines. The 30-column PTYs verified the Ghostty progress line, cleanup notices and lock-before-trust recovery. An isolated legacy record produced identical inspect output under both spellings. Runtime versions were Node 24.24.0, pnpm 10.29.2 and Rex 1.0.1. Raw results are in the primary worktree under `docs/agents/v233-validation-repair/`.

Required native Rex suites passed in sequence (private restore 4/4, native 2/2, lifecycle 2/2 and CLI 14/14). The first CLI invocation stopped at its window prerequisite while macOS was locked. The retry used the normal required suite. The original 14 shared sessions were present after cleanup. Real Ghostty A9 remains a release check. Fish was unavailable for native execution.

## Revalidation of 2cff3d4

All 13 validation findings passed revalidation. In a throwaway home, both `summon inspect ARCHY` and `summon inspect archy` reported the same active Rex workspace. The native Rex and 30-column terminal results come from the implementation run. The tested source tree matches `2cff3d4:src`.

| Finding | Disposition for 2.3.3 |
| --- | --- |
| R1 | Accepted as S4. Source review confirmed the 330-second wait limit. A second launcher can time out while the first continues to renew the lock. Retrying after the first finishes is sufficient. |
| R2 | Accepted as S4. Review identified a possible expiry during a single Rex call, for example during system sleep. The launcher can drop a successful reply, but its ownership check protects a newer record and `summon status` can recover the created session. The sleep scenario was not reproduced. |
| R3 | Deferred. Two registered names differing only in case already share a status file on a case-insensitive volume. Review identified that `summon focus App` can then select the workspace recorded as `app`. The duplicate-registration scenario was not reproduced. |
