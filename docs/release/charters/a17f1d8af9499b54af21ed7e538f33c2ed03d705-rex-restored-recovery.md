# Restored Rex pane restart and receipt recovery

Candidate `a17f1d8af9499b54af21ed7e538f33c2ed03d705`, baseline `v2.3.2` (`0c2714baa41bacd08b2ed16cfaccff749f08104a`). This independent charter ran on macOS on 11 December 2026 using the candidate's locally built `dist/index.js`. Raw CLI output, Rex requests, recorded state, fixture inventories and the reproduction scripts are in `docs/agents/release-v2.3.3/final-gate/charter-restore/`.

## Risk hypothesis

A user restarting a restored workspace can encounter an occupied pane, a changed layout, a lost receipt or a second invocation. Those conditions can cause a restart to type into the wrong pane, create a second session or leave a stale launch in control of the record. The charter exercised direct launches, saved sessions, previews and one-shot status through separate CLI processes. Each used a synthetic home and a file-backed Rex executable. The fixture supplied process information and receipts at the Rex boundary.

## Maneuvers

| # | Maneuver | Result | Observed evidence |
|---|---|---|---|
| 1 | Try the action twice | PASS | With both panes at shell prompts, the preview named `editor, sidebar`. The real restart wrote to both blocks in that order. Both receipts contained the original session ID and the correct block ID. After recovery of an interrupted restart, another launch reused the adopted record and generated no further block write. |
| 2 | Edit after every error | PASS | A nested `bash` process in the root triggered exit 2 with no writes. Changing the fixture to report a login shell allowed a restart. With the root receipt withheld, Summon waited eight seconds, exited 1, suggested Ctrl+C and left the old record in place. Restoring receipt delivery and retrying removed the exact unconfirmed launch named in the output. |
| 3 | Interrupt mid-flow | PASS | The fake Rex process sent a real SIGINT to the CLI during the root write. Only the root received a line. The first subsequent `status --once` adopted `0b23579b-e9f8-4ed7-ab27-41f65a091f6b`, preserved its session ID, named the skipped sidebar, removed the unused sidebar setup and deleted the predecessor's files. |
| 4 | Use a second session or role | PASS | Two concurrent retries completed on `cedar`. One restarted the workspace, the other switched to it. The provider recorded one new root write and one `cedar` session. Recovery of a separate project, `birch`, preserved `cedar`'s record. Running the CLI from inside its restored sidebar also produced an exit-2 refusal with no write. |
| 5 | Switch execution context | PASS | The changed-layout saved-session preview ran through Bash on Node 22.12.0, with locale `C`, 24 columns and 8 rows. The real restart ran through zsh on Node 24.24.0. Both identified the editor for restart, the omitted sidebar running `vi`, and the unrecorded `logs` pane. This exercises the plain CLI output in both contexts. |
| 6 | Compare copy with outcome | PASS | The saved session reported `Restarted larch` and `1 restarted`. Its session ID stayed the same. The dry run left the record, launch files and block writes unchanged. Its command and pane list agreed with the real run's private editor setup and observed write. |
| 7 | Read back downstream state | PASS | The record and manifest had `version: 1`. The private setup had mode `0600`. The root receipt matched its session and block. The recovered launch directory contained no predecessor files, temporary files or leftover launch lock. The provider and filesystem snapshots are in the raw evidence. |
| 8 | Challenge unsafe behavior | PASS | While the real restart was in progress, the provider changed the sidebar foreground from its shell to `vi` after the root write. Summon checked again, named `vi`, removed the unused setup file and wrote only to the root. |

## Findings

No new finding observed. The eight-second receipt timeout, both exit-2 refusals and SIGINT were deliberate test conditions. The first fixture stopped because its evidence recorder reused an argument name. It was cleaned up. The corrected recorder captured all reported checks on new fixtures.

## Skipped high-risk areas

None within this charter's authorized CLI and fake-provider scope. The fixture models the Rex protocol, foreground reports and receipt delivery. It supplies no evidence about physical key delivery, rendering or a production Rex app. Separate native gates cover that boundary. The five-minute lock expiry and macOS sleep cases already recorded in the candidate changelog were outside this charter.

## Fixtures and cleanup

| Fixture ID | Scope | Cleanup |
|---|---|---|
| `summon-rel-v233a-512bdea32bda` | Initial evidence-recorder attempt | Removed |
| `summon-rel-v233a-1c2cab8e242d` | `cedar` and `birch`, race, timeout and SIGINT | Removed |
| `summon-rel-v233a-1f4e0d75a382` | `larch`, changed layout and saved session | Removed |
| `summon-rel-v233a-932443cb597a` | `spruce`, normal two-pane restart and foreground change | Removed |

Each lifecycle receipt records its exact path, directory inode, owner, final inventory and removal. All four exact paths were independently checked for absence. Each fixture used a local executable and file-backed state. No Rex app or socket was started.

## Charter decision

PASS. All eight maneuvers have evidence. The project overlay `.rpi/project/rpi-explore-release.md` supplied the fixture, CLI adaptations and reporting procedure. It declares no overrides.
