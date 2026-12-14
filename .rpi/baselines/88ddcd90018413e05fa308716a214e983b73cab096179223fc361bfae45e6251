---
name: "rpi-update-docs"
description: "Refresh documentation, diagrams, version references and existing inline documentation from verified changes since the last release."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Refresh affected documentation

Answer a question about a document without editing it. For an update, use the requested range or changes since the last release. Read the controlling instructions and confirm the actual checkout. Preserve existing voice and layout. Never infer publication permission.

## Project overlay

Open `.rpi/project/rpi-update-docs.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Find the facts

Keep discovery read-only. Check each area below and record gaps or absent surfaces. A small update can stay with the parent. For useful independent assignments give the objective, allowed files and actions, evidence, budget and stop condition. Check each result before editing.

1. Inspect the requested diff, history and current behavior. With no tag or specified range include the first commit. Identify new, changed and removed behavior, compatibility risks and the source of each fact.
2. Trace the facts to readers. Include README, guide, changelog, contributing notes, API and site content, Markdown, RST, text, inline documentation and copied examples. Include site configuration and generated pages. Change their source and rebuild.
3. Check Mermaid blocks and standalone diagrams against affected nodes, links and flows.
4. Distinguish stale references from historical statements and intentional pins. Check badges and their destinations, counters, installation examples, constants, image tags, CI matrices and compatibility tables.

Present a compact update plan. For each change give the source and location, exact existing text, replacement and observable check. Name important exclusions and the reason. Continue within the request. Ask only for a material decision.

## Patch and read back

Read the document fully. Immediately before each edit, reread the live passage and the fact it describes. If either changed, reconcile with the current version. Patch only the intended occurrence. Preserve adjacent owner edits, comments, plan decisions, artwork, pins and historical entries. Stop the affected edit if the facts conflict. Never replace a live file from an old buffer.

For example, a version badge has both a label and a target. Update the two together only when the release exists. If the owner inserted a note beside the badge after discovery, verify that note survives byte for byte. Check the same for late edits to plan notes.

Remove obsolete advice once the replacement is established. Update existing docstrings, examples, parameters and return values in their native style. Add a document only when an uncovered change warrants it. Flag an uncertain diagram in the report with `[NEEDS REVIEW]` and the specific unanswered question.

Reopen each changed passage in context. Check links and anchors. Execute safe examples with disposable inputs, compare outputs with the stated result and check that old instructions no longer mislead. Verify the complete diff against the plan and the latest owner edits. Show any unverified step and its effect.

## Format Markdown tables

For Rule 81, use the project's configured table formatter on the affected range or generate rows from structured cell values. Check column count, order, alignment markers, escaped pipes, inline code and links. Compare parsed cell values with the intended change and verify surrounding prose is byte-identical. Optional lint cannot do this formatting. If the structure is ambiguous, keep the original and report the exact table and row.

For example, the middle cell contains an escaped pipe. A Markdown table parser must return three cells. Never split the source on every pipe.

| Result | Filter | Help |
|:---|:---:|---:|
| `pass` | left \| right | [Guide](#format-markdown-tables) |

Reject `| pass | left | right | [Guide](#format-markdown-tables) |`. It supplies four cells. Check before rendering because a renderer may silently discard the extra cell.

## Verify and hand off

Obtain independent review against actual behavior. Missing review blocks acceptance. Repair findings, retain evidence for rejected findings and run native simplify or the Codex helper over the change. When an implementation parent owns the gate, return the exact changes and invalidated checks to that owner.

Keep the [handoff](references/handoff.md) in `docs/agents/update-docs-report.md`. Record the date, branch, range, counts of documents, diagrams, versions and inline blocks, the reason and result for each change, flagged items and remaining decisions. Follow project visibility rules. Include intended tracked changes in the candidate before final verification.

Run the complete applicable gate once on the combined change. Execute sequentially, keep every exit and rerun invalidated checks. Include configured Markdown and link checks, counters and version invariants. In cc-rpi use `bash scripts/verify-local.sh`. Show the full diff and evidence. Commit reviewed work locally within scope. Flag unresolved diagrams before release. Documentation review cannot replace the pre-launch audit.
