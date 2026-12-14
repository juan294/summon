---
name: "rpi-explore-release"
description: "Exercise a fixed release candidate in one independent Wave B round. Verify eight maneuvers, finding decisions and cleanup. Separate optional diagnostics from required runtime evidence."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Exploratory Release Charters

Use `rpi-explore-release` with the last release reference and candidate SHA or artifact digest. Test behavior the deterministic suite could miss. Report observations to `rpi-release`. Never fix, tag or publish during a charter.

## Project overlay

Open `.rpi/project/rpi-explore-release.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Establish the obligation

Read controlling instructions, the project overlay when present and the adapted release procedure. Consult the complete [release blueprint](references/e2e-pro-playbook.md) for setup or a missing or contradictory profile. Withhold affected work until conflicts are resolved. Preserve stricter validators, including any requirement for eight passes without N/A.

- Select Wave B for unattended or destructive behavior or another documented profile risk. The stock profile exempts documentation-, template- and prose-only releases. Honor stricter profiles.
- Outside Wave B, a requested diagnostic may cover a smaller risk-based selection or use static inspection. Label the method and limits, report the result and stop. Neither supplies a mandatory runtime charter.
- For an authorized alternative already allowed by the gate, verify the owner decision, exact obligation, behavior, candidate, environment, current evidence and permissions. A shared capability label cannot establish that the specific behavior ran. An overlay alone cannot waive a gate. Escalate unresolved conflicts to the owner.

## Fix the target and scope

Resolve omitted inputs from the last release and approved candidate. Verify against the request, actual artifact and source. Resolve tags to immutable commits. Stop before assigning work on a moving branch, wrong SHA, stale digest or ambiguous target. For a package, exercise the extracted artifact. For a required deployed check, confirm local prerequisites, authority and exact deployed identity. Return missing promotion or push prerequisites to `rpi-release`. Never create a Preview or deploy to test.

For verified commit references inspect `git log --oneline "$base..$sha"` and `git diff --stat "$base..$sha"`. Trace the actual routes, jobs and providers. Map each changed capability to actors, surfaces, states, external dependencies and a concrete failure hypothesis. Prioritize writes, state transitions, retries, authorization, promises in copy, cross-surface flows and prior escapes.

Run one round per candidate. Reuse valid results on resume and complete gaps. Follow profile coverage. Otherwise start with one charter for a small isolated change, typically two to four for a normal release and more only for distinct high-risk groups. Give each charter an independent fresh context that did not implement the change. Supply the verified candidate, charter, allowed environment and operations, resource limits, safety rules, evidence format and completion condition. Keep investigators independent of one another and of unverified implementation assumptions.

## Run and record every maneuver

Use only synthetic run-scoped fixtures. Record ownership, permitted cleanup and exact IDs before use. Never touch real user data. Live charges, emails, messages, destructive writes, hardware and production effects require separate explicit authorization. Stay inside the charter. Observe without changing code or production configuration.

Work in risk order, with 30 minutes per charter by default. Omitting any row invalidates the charter. Give each row a concrete observation and evidence for `PASS`, a reproduction and evidence for `FAIL`, or a specific reason the maneuver cannot apply for `N/A` where allowed. Missing time, access or permission leaves a gap. Record the last completed action and any untested area.

| # | Maneuver | Intent |
|---:|---|---|
| 1 | Try the action twice | Double-submit, repeat, duplicate, idempotency failures. |
| 2 | Edit after every error | Error recovery, stale-state clearing, successful resubmission. |
| 3 | Interrupt mid-flow | Back, refresh, close/reopen, resume, timeout, reconnect. |
| 4 | Use a second session or role | Stale authorization, propagation, isolation, concurrency errors. |
| 5 | Switch locale and viewport/device | Formatting, truncation, direction, responsive, state-transfer failures. |
| 6 | Compare copy with outcome | Messages, labels, and promises match actual behavior. |
| 7 | Read back downstream state | Authorized HTTP, datastore, storage, event, or telemetry evidence. |
| 8 | Ask "should this exist?" | Challenge unsafe, contradictory, confusing, impossible behavior. |

For non-visual systems, adapt maneuver 5 to the OS, API version, shell, network, client SDK, tenant settings or input encoding.

Verify ownership again before removing only authorized run-owned fixtures. Prove zero unexpected residue with a readback. On interruption or uncertain ownership, preserve identities, record the remaining resources, owner and next cleanup action. A handoff keeps the obligation open until cleanup is verified.

## Decide and hand off

Preserve each charter’s original report with baseline, verified candidate, obligation, authorized environment and operations, independent context, timebox, risk hypothesis, all eight rows, evidence, skipped areas, findings, fixture IDs, cleanup and decision. Give every finding an ID, reproduction, evidence and severity.

| Severity | Meaning |
|---|---|
| S1 | Data loss, a security boundary breach or a broken core workflow |
| S2 | A normal-use defect without a workaround, including a guardrail that falsely blocks ordinary work |
| S3 | A defect with a workaround or a gap outside normal use |
| S4 | A cosmetic, wording or minor quality issue |

A spelling missed by a best-effort shell-text guard alone is at most S3. Evaluate any actual security boundary failure separately.

Withhold acceptance for a missing or invalid charter, any missing evidence or severity, a high-risk skip, unverified cleanup or an open S1/S2. Every unresolved S3/S4 also blocks until the owner explicitly approves that ID and its severity and reason appear in release notes for later repair. Verify the decision directly.

Consolidate the results, local dispositions and remaining obligations. Preserve failures alongside later checks. After a scoped repair, verify the affected behavior on the repaired candidate and rerun invalidated gates. Record which earlier evidence still applies. Never repeat the entire round for a scoped repair. Give `rpi-release` the evidence, limits and next action.
