---
name: "rpi-plan"
description: "Plan a change in one or more phases with source references, expected behavior, scope limits and checks at each affected reader."
argument-hint: "[request]"
---
The request is supplied as literal arguments: $ARGUMENTS


# Plan the requested change

Plan observable increments. Stop before implementation unless explicitly authorized to continue.

## Project overlay

Open `.rpi/project/rpi-plan.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Resolve the design

1. Read controlling instructions, the [handoff](references/handoff.md), directly named files and accepted research or assessments completely. Revalidate the worktree and baseline. Reuse valid evidence and check that each `file:line` citation supports its claim.
2. Inspect relevant code, patterns and documents to resolve gaps. Handle narrow work yourself. Delegate useful independent read-only checks within available slots under the handoff contract. Inspect each result.
3. Present the proposed scope, exclusions, trade-offs and phase outline. Resolve facts locally. Ask only for material choices still open. Name a likely next change and where the decision belongs in code. For a broad refactor explain the shared invariant. Require a requested example the simpler route cannot handle before adding a table, service or abstraction.

## Write the plan

Record decisions once in `docs/plans/YYYY-MM-DD-[description].md`. For one bounded increment with one acceptance boundary, write `## Phase 1` inline. For multiple phases, write and link each `docs/plans/YYYY-MM-DD-[description]-phases/phase-N.md`. Keep execution and acceptance sequential.

- Give each phase a visible outcome, dependencies, owned files and stop condition. Mark only disjoint, independent units `[batch-eligible]` for local worktrees with one integration owner. No working branch push or PR.
- For nontrivial changes, read [the notation](references/pseudocode-notation.md) and show state, effects and retries in ordered pseudocode.
- Link a failing example to an independent expected result at the earliest observable point. Pair it with a preservation case. Check each promised invariant at every actual reader. A shared view alone cannot prove scores on saved and public pages.
- Test scale and compatibility at the first dependent step, before proceeding. Match the baseline, workload, units and specified relative budget. Separate automated commands and expected results from manual criteria. Explain why manual checks need a person.

Include the following sections in the plan.

### Consumer sweep

For changed shared functions, types, stored data, defaults or fixtures, record the search command. Map every caller and writer, including failure paths, tests, end-to-end helpers and scripts, to a phase or explain its exclusion.

### Stuck states and recovery

For each blocked, failed or degraded state, identify who sees what and how it ends. Test both safety and recovery. Show that recovery runs or that the user sees the exact next step.

## Review and acceptance

On revision reread the plan, notes and findings. Compare owner edits before writing. Amend only affected sections and preserve every disposition by ID. Report only changes, open decisions and new regressions. If time or cost is challenged, compare remaining work with a smaller route, including switching cost.

Review and repair the plan. Apply the handoff in the plan or notes. Present saved paths, criteria and remaining decisions for approval. Resolve all questions and temporary `[NEEDS CLARIFICATION]` markers (at most three). Missing required evidence or review blocks acceptance. Preserve the plan before cleanup. Stop at the approved boundary. Production, publication and destructive actions require their own authority.
