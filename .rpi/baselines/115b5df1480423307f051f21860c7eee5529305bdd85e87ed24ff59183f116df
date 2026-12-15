---
name: "codex-simplify"
description: "Simplify a completed local change for reuse, quality and efficiency while preserving behavior, diagnostics and verification evidence."
---

# Codex Simplify

Use after implementation and review approval or for requested cleanup of an existing change. Keep implementation, independent plan review and validation separate. Claude Code retains native `/simplify`.

## Find the complete change

Use the approved phase base and tip or the requested range. Verify both against the handoff and history. Include all in-scope commits and pending edits, even when the last commit contains only notes. From the repository root, with verified revisions in `base` and `tip`, inspect the union of these lists and their diffs.

```bash
git diff --name-status "$base" "$tip" --
git diff --cached --name-status --
git diff --name-status --
git ls-files --others --exclude-standard
```

Include relevant untracked files. Check deletions and both sides of renames. Deduplicate paths. Exclude unrelated work, generated files, build output and lockfiles unless explicitly requested. Preserve other owners' edits.

For standalone cleanup without a range, use pending changes if they cover the whole task. On a clean tree use the last commit only if it represents the whole requested change. Reconstruct unclear boundaries from the request, notes and history. Report any fallback. If scope remains ambiguous, explain the missing boundary before editing. If no relevant changes exist, stop and say so.

## Review before editing

Run three independent passes over the same change. Keep findings separate until all three finish. A user focus adds emphasis without dropping a pass.

1. **Reuse.** Check for repeated decisions and existing helpers. Remove duplication introduced by this change. Absorb a wrapper that only forwards a call. Keep a boundary if removing it spreads a rule across callers.
2. **Quality.** Locate the business decision and the test that protects it. Remove dead branches. Improve confusing names or brittle logic where it helps the next change. Preserve diagnostics and independent tests.
3. **Efficiency.** Find repeated I/O, unnecessary allocation, redundant transformations and avoidable hot-path work. Check that the change removes the cost.

The parent can perform all three passes. Delegate only useful independent work within available slots and project limits. Specify objective, permitted actions, files, evidence, resources and stop condition.

## Apply and verify

Combine overlapping findings. Prefer the smallest low-risk local fix consistent with project patterns. Preserve public behavior, tests and plan intent. Skip style churn, speculative abstractions and unrelated rewrites. Limit adjacent edits to what correctness requires within scope. Add focused coverage before a risky simplification. Read-only assignments return findings without edits. Ask only for a necessary decision or missing authority.

Report exact changed files and behaviors, reasons by pass, rejected findings with evidence and invalidated checks or receipts. Reuse proof only on unchanged tested inputs and check selection.

- **Standalone.** Rerun all invalidated applicable checks before claiming completion. Report results against the final candidate.
- **Parent workflow.** Return the exact changed scope, invalidated evidence and required reruns to the gate owner. Leave the parent gate open for verification.
