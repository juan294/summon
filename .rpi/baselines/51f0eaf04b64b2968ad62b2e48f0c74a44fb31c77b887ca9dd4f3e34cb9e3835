---
name: "rpi-describe-pr"
description: "Draft a local PR description from the complete change and verification evidence. Update an existing PR only with explicit authorization."
argument-hint: "[request]"
---
The request is supplied as literal arguments: $ARGUMENTS


# Draft a PR description

## Project overlay

Open `.rpi/project/rpi-describe-pr.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Establish the change

Identify the requested existing PR or local change. Read controlling instructions, the review template and [handoff](references/handoff.md). Verify base, tip and working tree. Inspect the complete in-scope diff, commit history and metadata. Separate pending local edits from the published diff. Reuse evidence only for unchanged inputs and check selection. Run missing applicable checks within authority.

## Help the reviewer reproduce the result

- Lead with the problem and observable before and after results. Give the shortest reproduction and point to the file and line where review should start.
- Name affected readers, internal changes, compatibility breaks, risk, reversal steps and recovery cost. Disclose authorship and actual AI assistance.
- Link the relevant check or existing screenshot. Distinguish passed, failed and untested behavior. Give candidate identity and material limits. Keep private evidence private.

Save the draft locally and report its path. Preserve the handoff in existing review or plan records. Stop here unless explicitly authorized to update that existing PR. Use structured text or a body file for multiline updates. Never create a PR or push as part of drafting.
