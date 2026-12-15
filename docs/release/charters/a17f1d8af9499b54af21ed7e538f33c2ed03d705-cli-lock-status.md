# Exploratory charter for launch locks, project selection and terminal output

Candidate `a17f1d8af9499b54af21ed7e538f33c2ed03d705`. Baseline tag `v2.3.2` resolves to `0c2714baa41bacd08b2ed16cfaccff749f08104a`. The two finding comparisons used the installed Homebrew package, whose package metadata reports 2.3.2. The candidate runs used copies of the release checkout's successful build. The candidate entry file had SHA-256 `d84e917b31db086a625781eadd579566800c6fee8d70187167f1179c2f39e96b`.

One fresh charter context exercised a developer's terminal and two simultaneous CLI processes on macOS, with a 30-minute cap. The driver used the project's isolated-home helper, a file-backed fake Rex, a fake osascript and an environment allowlist. It exercised Node 22.12.0 and 24.24.0, bash and zsh, the C and en_US.UTF-8 locales, redirected output, and 3- and 30-column PTYs. The project overlay was `.rpi/project/rpi-explore-release.md`. It supplied the macOS and fixture adaptations and declared no overrides.

## Risk hypothesis

If a lock changes while the user is deciding whether to trust a project, a retry could start a workspace it should refuse. A differently cased name could select the wrong workspace. After an interrupted launch or an uncertain Rex reply, duplicate records or repeated notices could hide what happened. Terminal output could also make a successful launch appear incomplete.

## Maneuvers

| # | Maneuver | Result | Evidence |
|---:|---|---|---|
| 1 | Try the action twice | PASS | Two launches of CaseKit both exited 0. The first created the workspace, the second switched to it, and Rex received one create request. The status directory contained one version 1 record for that session. See results lines 36 to 40. |
| 2 | Edit after every error | PASS | Real launch and preview refused a mode-000 lock before the trust question. After repair, the PTY showed the question. Creating a fresh unreadable lock while the question was open made the retry refuse with exit 2 after approval. The trust file contained exactly the SHA-256 of the displayed fixture file. Across the retry, the name warning and backend probe each occurred once. Removing the lock again produced a launch plan. An invalid env name containing a tab displayed an escaped name and the exact file-removal hint. Removing its line cleared the hint. See results lines 26 to 29 and 113 to 126. |
| 3 | Interrupt mid-flow | PASS | Ctrl+C at the trust prompt left trust absent. SIGINT during Rex session creation ended the CLI by signal 2. The interrupted project's launch directory contained only its recovery manifest. There were no temporary files, PID markers, active markers or launch lock for that project. The next status read identified the unverified launch. See results lines 75 to 79 and 118 to 119. |
| 4 | Use a second session or role | PASS | A gate held the first process inside the fake Rex create operation. Both processes were alive while the first owned the launch lock. Releasing the gate produced one session. Separately, an unreadable lock on a running project blocked a direct launch, while named open and focus still selected it. Exact and alternate case reached the same recorded blocks on the case-insensitive fixture volume. See results lines 36 to 55. |
| 5 | Switch locale and terminal | FAIL | Config output safely escaped the tab on Node 22, bash and the C locale. Node 24 and zsh read the corrected config. In an animated 30-column PTY, a 27-column Ghostty label and the erase sequence preceded the ready message. A three-column PTY omitted the label. NO_COLOR exposed S4 below. See results lines 26 to 29 and 86 to 94. |
| 6 | Compare copy with outcome | FAIL | Each config removal hint led to a successful edit. Three unconfirmed launches produced three distinct notices, once each, both before and after registration. The narrow-terminal claim is broader than the NO_COLOR result. A successful focus message can also name a different registered directory from the one selected. See results lines 93, 104 to 107 and 130 to 135. |
| 7 | Read back downstream state | PASS | The active record's version and Rex session ID matched the fake server. Status listed CaseKit once. The trust file held only the intended fixture path and hash. With no record, each of the three manifest IDs matched exactly one status notice. Fake API calls and state are retained beside the result log. See results lines 39 to 42, 54 to 55, 123 and 130 to 135. |
| 8 | Ask whether this behavior should exist | FAIL | Alternate spelling worked for the same project in focus, inspect and title. Registering two genuinely different fixture directories under names differing only in case exposed S3 below. No installation, app opening or external operation was required for this reproduction. See results lines 99 to 108. |

Line references in the table refer to the append-only [CLI result log](../../agents/release-v2.3.3/final-gate/charter-cli/results.jsonl). Transcripts include CLI output, exit statuses, PTY width, exact fixture paths, assertions and state readbacks.

## Findings

**S3. Focus can select a different registered project when two names differ only in case.** On the case-insensitive volume, register Mixed for directory A, launch it and register MIXED for directory B. Both entries appear with distinct directories in `summon list --json`. Run `summon focus MIXED`. It prints `Focused [MIXED]`, exits 0 and sends a select request for A's session. B has no recorded workspace. Using names that differ beyond case avoids the collision. The installed 2.3.2 package produced the same result. This reproduces the previously deferred R3 scenario in `docs/plans/2026-12-11-v233-known-issues-notes.md:71`. Candidate results lines 104 to 107 and baseline lines 160 to 163 record the selection.

**S4. The Ghostty narrow-terminal release note also reads as covering static output.** In a 30-column PTY, set `NO_COLOR=1` and launch a project named `Wide-Project-Label-For-Narrow-Terminals`. The candidate prints a 27-column stderr progress label and a 50-column stdout label. The latter wraps. The launch succeeds and the ready message starts on a new line. With animation enabled, the shortened label and last frame both fit and the frame clears before the ready message. The installed 2.3.2 package printed two 50-column labels in static mode. Phase 2 explicitly required “Static mode output unchanged.” The 2.3.3 release note describes the width behavior without that qualification. This is a wording limitation of the release note. See `docs/plans/2026-12-11-v233-known-issues-phases/phase-2.md:47`, `CHANGELOG.md:25` and results lines 86 to 94 and 148 to 150.

## Skipped high-risk areas

None in the assigned CLI scope. Real GUI and live Rex interaction belong to the separate native release gates. This charter tested actual PTY input and real filesystem permission changes. The fake Rex supplied runtime replies and did not execute pane bootstrap commands. The two already-listed timing issues involving a prolonged launch and host sleep were outside this charter.

## Fixtures and cleanup

The isolated-home helper reported each fixture removed. A second check confirmed that all five home and parent paths were absent and that the process table contained no matching fixture token. The evidence directory holds the test driver, raw result log, synthetic fake state, call logs and [cleanup readback](../../agents/release-v2.3.3/final-gate/charter-cli/cleanup.json).

| Fixture ID | Purpose | Final state |
|---|---|---|
| `summon-rel-v233b-vfjaqp9m-1` | Initial PTY trust and config probes. A fake Rex module-loading error invalidated its Rex operations, and a nested-workspace prompt prevented its Ghostty probes. Corrected runs below cover these paths. | Removed |
| `summon-rel-v233b-hmtvh6ln-1` | Concurrent launch, status, focus, interrupt and unknown launches with corrected fake Rex. | Removed |
| `summon-rel-v233b-hlp_2d3n-1` | Candidate Ghostty terminal widths and case-sensitive spelling choices on a case-insensitive volume. | Removed |
| `summon-rel-v233b-r783tl_r-1` | Trust retry with backend probe counting and registered versus unregistered status readback. | Removed |
| `summon-rel-v233b-x5_qm7f7-1` | Installed 2.3.2 comparator for both findings. | Removed |

## Charter decision

**BLOCKED pending owner disposition.** The charter found one S3 and one S4, both reproduced on 2.3.2. The candidate release notes omit both from Known issues. The workflow requires owner-approved dispositions and release-note coverage before tagging. All assigned high-risk maneuvers ran and fixture cleanup passed.

**Final decision. PASS with owner-accepted known issues.** Juan approved both findings for v2.3.3 on 11 December 2026. The release notes record the case-only project collision as S3 because distinct project names avoid it. They record the static progress label as S4 because it wraps while the launch succeeds. The maneuver results above remain the observations from the test.
