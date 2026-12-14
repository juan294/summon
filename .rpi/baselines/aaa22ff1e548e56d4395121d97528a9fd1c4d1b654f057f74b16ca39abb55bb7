---
name: "multi-agent"
description: "Coordinate independent assignments, shared and isolated commits, scoped tests, missing results and integration in the current phase."
---

# Multi-agent coordination

## Decide what can run together

Keep narrow work with the parent. Group related failures by cause and file ownership. Split only independent units in the current authorized phase. Give a shared file to one writer and serialize dependent changes. Limit simultaneous implementers to independent file sets, available slots, resources and at most three, counting the parent when it implements. Respect lower limits.

Before assigning work check actual tool permissions, worktrees, resources and current results. Preserve the owner's model and effort unless explicitly changed. Use Agent Teams only when enabled. If batch mode cannot disable publication, use local assignments instead.

Give each worker a concise objective, approved actions, owned files, worktree and base, expected evidence, resource and time budget, checkpoint and stop condition. Point to verified instructions and prior results by path and line. Supply relevant decisions even when the worker lacks conversation history. Do not prescribe an untested fix.

> Check whether a failed refresh hides saved entries. Read the list handler and its tests on the assigned candidate. Use one read-only slot and no services. Return the observed path, a contrary case and file:line evidence. Stop after tracing both outcomes or identifying the missing dependency.

## Commit ownership (Rule 55)

| Context | Worker | Coordinator |
|---|---|---|
| Shared worktree | Edit assigned files only. Return the diff and scoped checks. Leave staging and commits to the coordinator. | Review the combined index and commit the intended files locally. |
| Isolated task-owned worktree | Verify the branch before each authorized local commit. Stage only owned files. Return the exact commit, diff and scoped checks. | Review each result and integrate approved commits locally in sequence. |

One integration owner accounts for all work, including resource cleanup or retained-resource handoffs. A local commit grants no publication authority. Workers never push or create PRs.

## Recover a missing result

Check the actual branch, `git status`, `git log`, relevant diff, output files and check evidence before starting or resuming. Verify the candidate and changed scope. Reuse earlier context only while it matches.

- A missed checkpoint triggers inspection. Check worker activity and coordinate ownership before interrupting. Time alone cannot establish failure.
- If the output landed before the notification, inspect it and count the result once. A late reply cannot justify another repair or a second completion.
- If work is partial, preserve it and resolve the blocker. Transfer only the unfinished scope after the earlier writer stops. For a permission failure, use an authorized parent or another permitted worker. Never expand permissions to suppress a prompt.
- If required evidence is absent, stale or failed, keep the gap open. Obtain every independent review from a non-contributor on the current candidate. An implementer taking over a repair cannot supply its independent review.

## Verify and integrate

Workers run scoped checks for affected behavior. One designated owner runs each required full suite sequentially. Inspect every assignment, changed file and result. Retain failures. Repair confirmed findings and simplify before final verification. Check each integration and run the complete local gate on the combined candidate, including coverage, typechecks, lint, build and preflight. Repeat invalidated checks.

Keep working branches local. Only the coordinator may publish the completed integration branch once after authorization and trigger inspection. Never create Vercel Previews. Production requires separate explicit authority. Inspect every expected run for the exact pushed commit. Use existing logs for local diagnosis without reruns or repeat pushes.
