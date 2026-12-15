---
name: "rpi-validate"
description: "Review the requested behavior and repository standards independently, check approved phases and record evidence and acceptance gaps."
argument-hint: "[request]"
---
The request is supplied as literal arguments: $ARGUMENTS


# Validate the change

## Project overlay

Open `.rpi/project/rpi-validate.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Establish the review scope

Read controlling instructions. Start with the request and the complete phase diff, including pending edits, before the author's explanation. Verify the actual worktree, base and candidate against the [handoff](references/handoff.md). Reconstruct ambiguous ranges from history. Locate the plan by path or history. Read it fully with the requested inline or separate phase, decisions and `docs/plans/<plan-name>-notes.md` when present. With no approved plan, assess the request and withhold plan compliance.

Review independently of the implementer. One fresh reviewer can cover narrow work. Give each delegate a read-only scope, objective, files, evidence, resource limit and stop condition. Account for all results. For delegated or structured results, read [dispatch](references/dispatch.md). Before claiming coverage run the installed skill's `scripts/rpi-dispatch.py`. It loads `scripts/validate-findings.py` for reports. A parent-only review needs no extra record.

## Give two verdicts per requested phase

1. **Behavior verdict.** Predict the requested result and what must stay unchanged. Challenge the plan. Trace each promise to each reader and exercise the real paths. Testing a shared view alone leaves every route that presents it unverified. Name every missed reader and withhold acceptance. Try one plausible unrequested difference outside the examples. Compare old and new defaults and reachable callers through an interface both versions support. Mark inherited, newly exposed, introduced, repaired or unverified outcomes. A changed default can newly expose an inherited defect. A missing new field proves no old defect.
2. **Standards verdict.** Check actual completion, scope, maintainability, tests, independent review and repository rules. Locate the decision and its test. Require passing checks for every consumer and every stuck state's recovery or visible disclosure. Inspect ownership and cleanup evidence for local services. Distinguish deliberate retention from failed teardown.

Run every applicable check or reuse evidence for identical inputs and check selection. For each changed test name the production edit that breaks it. Verify the decisive preservation test fails at the intended assertion under a plausible wrong edit on an isolated copy and passes after restoration. Flag tautologies, permissive alternatives, registration-only checks, over-broad assertions, mocks of owned code and exclusions hiding gaps. Identify the invariant left by any narrowed assertion.

## Record the decision

Save the handoff in `docs/agents/validation-report.md`. Include both verdicts, plan matches and deviations, check results and candidate, test weaknesses, findings with evidence and dispositions, open decisions and recommendations. Explain why any manual check cannot be automated. Failed or missing checks and incomplete, failed or absent review block approval. Report these gaps separately.

On repeat review compare current notes, report and owner edits before writing. Preserve every ID and disposition, including evidence for false positives. Update only affected sections. Show only changes, unresolved decisions and new regressions.

Validation alone edits no product files and grants no external authority. Return findings to the authorized implementer for repair, review, simplification and verification until resolved. Stop at the requested boundary unless continuation is explicit.
