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
