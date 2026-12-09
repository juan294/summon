# v2.3.0 known issues implementation notes

## Phase 1

Plan `2026-12-09-v230-known-issues.md`, phase `2026-12-09-v230-known-issues-phases/phase-1.md`. The branch is `fix/v230-known-issues` in `/Users/juan/code/summon-known-issues`, based on `1103d67b724cc6a3064650e5861a8c36c548e0fd`. The scope is K4, K5, K10, K11, K12 and K13. No project overlay exists at `.rpi/project/rpi-implement.md`.

- **1A, K4 and K13.** Export keeps tabs in values, warns once per skipped key, and preserves mode 0600 for file output. The CLI test trusts the exported file and previews a launch with a clean machine configuration. The config listing gives the removal command for a stored denylisted key. The test runs that command and checks the remaining config.
- **1B, K5.** A control-character refusal now uses the existing user-facing error path. CLI tests check exact stderr, exit 1 and absence of a setup file for a flag, a trusted project file and a named session. The session retains the project name in the refusal.
- **1C, K10 and K11.** The manual distinguishes cancelling first-run setup from choosing an editor during a later interactive launch. An empty `NO_COLOR` allows the usual forced-color or terminal decision. Existing tests cover non-empty values and terminal detection.
- **1D, K12.** Missing values for short, long and long-only flags name the long option. Those errors and unknown flags use the first argument to choose the relevant help. Unsupported completion shells point to completions help.

Two implementers owned the focused edits for 1A and 1D within this worktree. Each had a 15-minute budget ending at focused green tests and a report. The phase owner implemented 1B and 1C, maintained the changelog and ran integration checks. Focused red runs reproduced three failures for 1A, three for 1B/1C and seven for 1D. The named-session case passed on the base, as required for existing behavior. The 1B/1C green selection passed 26 tests. Unit 1D passed 12 tests after its two production fixes were reverted, the seven failures reproduced, and the fixes restored.

## Deviations

- The plan treats the bidi example as a launch refusal. Launch validation allows bidi formatting characters and only checks command and environment values for specific controls. Export uses the shared launch rule to name a refused character and the display character set in `src/ui/sanitize.ts` to skip other unsafe output. The latter warning says the character is unsafe to print. Launch and set keep their existing acceptance rules. The round-trip test replaces the original machine config before the dry run because that config independently contains a refused command.
- The project already tests the built CLI in `src/index.test.ts`. Phase 1 extends its isolated configuration fixture and its existing completions assertion. The approved plan and phase specs are ignored in this repository. This tracked notes file records completion against those local documents.

- Phase 2 places the app-listing message in the Rex app module. Both focus and launch use it, and neither module needs to import the other. The classifier keeps the original reason. The message strips Rex's leading `Error: ` once.
- Phase 2 carries the resolved status on the picker row. The original row carried only the recorded directory, which cannot identify the live panes or the session a read-only adoption forecasts. Reusing the status preserves the forecast and avoids a second liveness read.
- Phase 2 uses the recorded pane names as the source of display order. A pane identity recovered later is appended to the block mapping. Using the mapping alone would disagree with `inspect` on those records.

- Phase 2 found that the oldest live orphan can belong to a different checkout. When the record is unreadable, a foreign-only match now returns the existing checkout refusal through the Rex backend after checking the record under the lock. The preview makes the same decision. A missing target directory never grants recovery authority. The ordinary status-reader policy is unchanged.
- Phase 2 confirmed a race between the shared Rex listing and publication of a new record. If the cached list omits the session in the new record, the switch check refreshes the list. A regression publishes a new generation between planning and writing and verifies the selected session ID.

## Review and verification

The independent reviewer checked all six issues, read the manual against `src/launcher.ts:273`, and found one recovery instruction that failed for malformed environment names (R1). Summon now directs the user to the config file when `summon set` cannot edit the name. The subprocess regression failed before repair and passed afterward. The reviewer approved the repaired phase and confirmed approval after simplification.

The reuse pass shared the stored environment-value matcher with the launch check. The quality pass made the three CLI refusal cases explicit, moved the color-precedence comment to its function and clarified the changelog description of bidi controls. The efficiency pass limited launch-specific classification to values already known to be unsafe for export. The 1A reversal reproduced four failures including R1. The 1B/1C reversal reproduced three, with the session behavior still passing.

The first typecheck returned 2 because the recursive directory read in the new K5 test allowed a buffer return type. The test now requests UTF-8 filenames explicitly. No production code changed for this correction.

### Final local gates

All six gates ran sequentially with Node 24.23.0 and pnpm 10.29.2. The SHA-256 of `git diff --binary 1103d67b724cc6a3064650e5861a8c36c548e0fd -- CHANGELOG.md docs/user-manual.md src` was `038f06ecadce15391fa783ef6c019b7ebae0486d323a22f358b94c69f35f41db`. Local logs are under `logs/phase-1/final-*`.

| Command | Exit | Result |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | TypeScript passed |
| `pnpm lint` | 0 | ESLint passed |
| `pnpm build` | 0 | Production CLI built |
| `pnpm test` | 0 | 120 files, 4,515 passed, 21 skipped |
| `pnpm test:release` | 0 | 5 files, 82 passed |
| `pnpm test:coverage` | 0 | 4,515 passed, 21 skipped. Statements 97.43%, branches 93.70%, functions 97.91%, lines 98.82% |

Five additional built-CLI checks passed on the supported Node 22.12.0 floor. They covered missing option values, an unknown subcommand flag and an unsupported completion shell. The zero-runtime-dependency invariant and `git diff --check` passed. Native Rex and Ghostty checks are opt-in and outside this phase.

All four phase 1 units are complete locally. Phase 2 requires owner acceptance of phase 1 and authorization to continue. Recheck the branch and worktree against this handoff before starting it.


## Phase 2

The authorized scope is K1, K2, K7 and K8 in `2026-12-09-v230-known-issues-phases/phase-2.md`. The implementation started on Phase 1 commit `3df7ccd52edac181d91361154ceee3f69633150e` in `/Users/juan/code/summon-known-issues`, branch `fix/v230-known-issues`. No project overlay exists at `.rpi/project/rpi-implement.md`. The owner's instruction limits work to this checkout and its local branch.

| Unit | Behavior verified by focused tests |
| --- | --- |
| 2A, K7 | A failed Rex app listing retains its diagnostic through create, switch, direct-launch preview, open and focus. An empty listing keeps the existing open-Rex advice. The fake clock verifies that a wait which expires reports the last listing result. |
| 2B, K1 | Named open, switch and the picker check app availability for the selected running workspace, including a partial session. The CLI tests check stdout, exit status, the record and an allowlist of read-only Rex calls. The Ghostty preview starts no process. |
| 2C, K2 | A direct launch recovers a live session of the same checkout over an unreadable record. Preview leaves the complete home tree byte-identical. An earlier session confirmed gone is cleaned up. Status, clean and focus keep the recovery hint. A concurrently published record takes precedence. |
| 2D, K8 | The two commands list unsupported recorded panes in the same order. Only ports includes manually added panes, in block-list order. A recovered mapping in a different order from the layout now produces the same result. |

Within this checkout the app and ports implementers owned their unit edits and focused red/green tests. After 2A passed, the adoption implementer owned the record guard, adoption, backend wiring and recovery tests. Each assignment ended at focused green, with a 15-minute budget for ports and 20 minutes for the other two. The phase owner integrated the changes, covered the public CLI and Ghostty preview, added the recovered-pane port test, and owned documentation and gates. A fresh reviewer checked the combined diff against the plan.

The initial app selection tests produced eight failures. Three built-CLI scenarios reproduced the missing app read, the false success and the wrong listing diagnostic. The first Ghostty preview test failed because the backend had no preview operation. The original port test reproduced the reversed pane names. A second red test reproduced the order mismatch for recovered block mappings. Both port suites subsequently passed all 39 tests. The first typecheck identified a test fixture typed as either backend. The corrected fixture retains its Rex type, and the next typecheck passed.

The independent review found two ownership cases. An unreadable record with only a live session from another checkout now refuses before adopting or minimizing its panes. A caller that requests launch-style reporting without a target directory cannot recover an unreadable record. The reviewer confirmed both repairs and approved the final simplified candidate. The five focused adoption and integration suites passed 583 tests.

The reuse pass shared the checkout-refusal result between preview and real focus. The quality pass clarified the dry-run contract and the byte snapshot fixture. The efficiency pass retained the single liveness read and the existing request and port-row order. A proposed `toSorted` simplification failed typecheck against the project's ES2022 library and was reverted. The reviewer approved the simplified source. The first full run then passed 4,525 tests and failed seven in a second picker fixture that treated the new read-only app lookup as a mutation. The fixture now models one connected app and allows exactly one additional `client.list` call after selection compared to cancelling the picker. Its record and server mutation checks still run. All 21 of its cases passed. The reviewer approved the final SHA-256 `ee7af3de0cd322061ba604449a8bb14770d00bf76773084d1ba4e655bda2c765` of `git diff --binary 3df7ccd -- CHANGELOG.md docs/rex.md src`. This digest covers the behavioral candidate and its tests independently of the verification notes.

Local evidence for this phase is under `logs/phase-2/`.

### Phase 2 verification and handoff

The following gates ran sequentially on the reviewed candidate with Node 24.23.0 and pnpm 10.29.2.

| Gate | Exit | Evidence |
| --- | ---: | --- |
| `pnpm typecheck` | 0 | TypeScript passed |
| `pnpm lint` | 0 | ESLint passed |
| `pnpm build` | 0 | Production CLI built |
| `pnpm test` | 0 | 120 files, 4,532 passed, 21 opt-in cases skipped |
| `pnpm test:release` | 0 | 5 files, 82 passed |
| `pnpm test:coverage` | 0 | 4,532 passed, 21 skipped. Statements 97.39%, branches 93.71%, functions 97.84%, lines 98.79% |

The zero-runtime-dependency check and `git diff --check` passed. The native gate is **blocked before allocation**. The approved `rex whoami` command identified Rex 1.0.1, API revision 31. The sandbox denied access to the live Rex socket for the session inventory. The host approval request for the inventory and the scoped three-suite runner returned `approval request failed`. The sandboxed runner exited 4 at preflight. It started zero native suites and created zero native sessions. The 21 opt-in skips provide no native verification.

Phase 2 acceptance and its local commit remain pending on the branch above. Recheck the candidate digest before resuming. With host access, run the prepared `logs/phase-2/native-gates.sh` from this checkout. It records server identity, captures all pre-existing session IDs, runs the three required suites sequentially, and checks server identity and session IDs after each suite. Record Rex native 2, lifecycle 2 and CLI 14 passing with cleanup verified, then commit the accepted Phase 2 changes locally. A source change invalidates the corresponding evidence. Phase 3 requires separate authorization.

Phase 2 accepted. Host verification on the reviewed candidate completed with 2 rex-native, 2 rex-lifecycle and 14 rex-cli tests passing. The server identity and sorted session IDs matched the baseline after each suite. This closes the sandbox verification gap above.
