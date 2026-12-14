---
name: "rpi-implement"
description: "Execute approved phases with failing examples, independent review, repair, simplification and full local verification at each boundary."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Implement the approved plan

## Project overlay

Open `.rpi/project/rpi-implement.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Confirm the change

Before the first edit, open [references/handoff.md](references/handoff.md) from this skill's directory. Read it and the controlling instructions at the project root and along each affected path in full. Stop if the handoff or a required instruction is unavailable.

Read the full approved plan, selected phase (inline or separate), checkmarks, findings and notes. Verify worktree, branch, base, tip and pending edits against them. Recover a missing plan from the integration checkout. Preserve owner edits and reconcile revisions by finding ID before writing. Amend only the requested behavior. Answer questions about other changes without editing them.

Track selected phases in dependency order. Work on an isolated local branch or worktree from the agreed base. Use existing research and inspect relevant code and tests. Before relying on a scale or compatibility claim, test it against the agreed baseline and budget. If an assumption fails, record the mismatch, impact and plan adjustment before dependent work. Resolve routine discrepancies. Get an owner decision for new scope, architecture or an unsafe trade. If cost or time is challenged, compare remaining work with a smaller route including switching cost.

## Change one behavior at a time

1. Name the files, stop condition and expected result independently of the implementation. Check the proposed fix against real callers. Run the smallest failing test through the agreed public interface first. Confirm the intended failure and any injected fault. Repair setup errors before proceeding.
2. Make the smallest change that passes. Run the paired preservation case at each affected reader. Never weaken a valid test. Give the business decision one clear name and explain surprising constraints beside it.
3. Obtain independent review from a fresh reviewer. Give the request and actual diff before the author's explanation. Challenge behavior, preservation and recovery even if the plan was followed. Locate the decision and test. Check every planned item, acceptance criterion, standard and scope limit. Repair findings and repeat until approved. Missing, failed or incomplete review blocks acceptance.
4. While green, run Claude's native `/simplify` or `codex-simplify` over the phase range and pending changes for reuse, quality and efficiency. Apply confirmed improvements. For the decisive preservation test, make a plausible wrong edit on an isolated copy. Save the command, failing assertion and output. Restore and verify the same test passes. Reuse equivalent proof on identical inputs. A wrong failure or passing mutation leaves a gap. Strengthen the test and repeat before acceptance.

## Coordinate within this phase

Keep narrow work local. Group related failures by cause. Batch only independent units with distinct file ownership. Disable batch publication. Limit work to available slots and at most three simultaneous implementers. Specify objective, permitted actions and files, evidence, resources and stop condition. One integration owner checks every result and manages commits and merges. Coordinate before touching another owner's files.

For delegated or structured results, read [dispatch](references/dispatch.md). Before claiming coverage run the installed skill's `scripts/rpi-dispatch.py`. It loads `scripts/validate-findings.py` for reports. A small parent-only task needs no JSON. Review and gates still apply.

## Finish each authorized phase

- Run all applicable tests, coverage, typechecks, lint, build, repository checks and deployment preflight locally in sequence. Preserve every exit. Reuse proof only for unchanged inputs and check selection.
- Mark completed items. Commit the handoff in `docs/plans/<plan-name>-notes.md` with the phase. Cite the plan by filename. Under `## Deviations` record plan, discovery, choice and reason. Keep all dispositions, including evidence for rejected findings and unresolved decisions. Verify branch before every commit. Integrate locally and verify the combined candidate.
- Stop at the requested phase. Explicit continuation permits the next phase only after this gate passes. Preserve changes, plans, notes, untracked files and private evidence before any authorized cleanup. Verify ownership, resource disposition and integration first. Inspect hosted triggers before a single authorized integration push. Never publish working branches or PRs, create Vercel Previews or debug through hosted CI.
