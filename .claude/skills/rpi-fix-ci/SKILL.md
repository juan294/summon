---
name: "rpi-fix-ci"
description: "Diagnose existing CI failures and repair their root causes locally with regression evidence and complete verification before any authorized publication."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Repair Existing CI Failures

Read the request, controlling instructions, test contracts and [durable handoff](references/handoff.md) completely. Confirm the repository, failed commit, actual worktree, branch and permitted repair scope before reusing prior evidence. Keep changes in an owned local branch or worktree.

## Project overlay

Open `.rpi/project/rpi-fix-ci.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Establish what failed

Before monitoring, read the [release monitor](references/release-monitor.md) completely and follow it. Use its offline `scripts/rpi-runs.py` check on the supplied inventory. If a required resource or result is unavailable, stop dependent work, identify the gap and recover it. Monitoring is read-only. Never start automatic polling, rerun hosted jobs or push to diagnose.

- Compare every page against the expected producer, event, workflow ID, ref and SHA. Preserve attempts separately. Unknown or incomplete results stop dependent work. A missing producer after complete discovery needs immediate diagnosis. For active progress use the observed change and job deadline to decide when to check again. Inspect existing logs on a stall or cancellation. Distinguish tool interruption, hosted cancellation and supersession. Pending or cancelled checks remain open.
- For a failed run inspect the exact attempt and job. Use `gh run view "$run" --repo "$repo" --attempt "$attempt" --log-failed` and read surrounding logs back to the first failing command. Record its inputs, exit, expected result and actual symptom. Keep every failure visible. If every required result passed, report it and stop without editing. Never guess a repair from missing evidence.

## Isolate the cause

Find the first reproducible failure locally on matching inputs. Read the relevant test and implementation. Compare plausible causes with a check that distinguishes them.

- **Source.** Test the same fixture on the failed and last good revision. Is the change in the implementation, test data or executable configuration?
- **Environment.** Compare pinned dependencies, runtime, runner and available permissions. Reproduce the difference without changing hosted settings.
- **Coordination.** Inspect the expected handoff and any configured cancellation. Give the routing owner the repository, source commit, run URL if present, expected event and failure. Leave routing and cadence unchanged.

Group by cause and file ownership. One broken fixture affecting 20 tests needs one investigation and 20 rechecks. Keep a narrow repair with the parent. Delegate independent local work only within the approved phase. State objective, permitted actions and files, required evidence, resource limits and completion condition. Use at most three simultaneous implementers, fewer if slots or contention require it. One integration owner inspects every return. Missing or failed work stays open.

## Repair and verify

1. For each behavioral cause, including executable CI configuration, run a regression and confirm it fails for the expected reason. Write one first if needed. Make the smallest correct fix. Keep valid tests intact. Check nonbehavioral edits deterministically.
2. Run affected checks sequentially after each fix and preserve every exit. Investigate flakes and new failures until explained. If blocked, record the remaining cause, evidence and next owner action. Continue independent work.
3. Obtain independent review of cause, changes, regression coverage and every failure's disposition. Missing review blocks acceptance. Repair confirmed findings, document false positives with evidence and escalate unresolved architecture or scope decisions.
4. Run native simplify or the Codex helper on changed files. Run the complete local CI equivalent, including applicable tests, coverage, typechecks, lint, build and deployment preflight. Verify branch identity, commit the verified change with a factual conventional message, integrate locally and verify the combined candidate.
5. Update the handoff with each disposition, changed scope and exact candidate and check evidence. Preserve diagnostics and owned artifacts before cleanup. Stop at phase acceptance unless continuation is authorized.

Report the earlier remote failure separately even when local checks pass. Inspect triggers before a single authorized integration push. Never publish working branches, create Previews or enter a fix-and-repush loop. Production requires separate explicit authorization.
