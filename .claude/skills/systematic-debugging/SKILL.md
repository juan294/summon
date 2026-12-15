---
name: "systematic-debugging"
description: "Trace a failing request, inconsistent result or repair that did not hold. Compare plausible causes and verify the original path."
user-invocable: false
---

# Systematic debugging

For a known tool, Git or CI symptom, start with `error-patterns`. For an unexplained failure, keep the same target, inputs and runtime while testing one cause at a time.

1. **Reproduce the symptom.** Read the full error and trace. Capture the caller, candidate, environment, exact request or command, expected result and observed failure. Redact sensitive details. For an unsafe or unavailable replay, preserve existing evidence and identify what a local reproduction can prove.
2. **Isolate the first divergence.** Compare a nearby successful case. Remove one input or halve the failing data while keeping the symptom. For a regression with a known good commit and reliable check, use `git bisect` in an isolated checkout.
3. **Rank plausible causes.** For each, predict an observation that would distinguish it from the alternatives. Start with the cheapest decisive check. For example, if a client shows an empty list, inspect the original response. A 404 contradicts a rendering-only explanation. A populated response points to the client or its data handling.
4. **Test one prediction.** Inspect the running path with a focused assertion, breakpoint or sanitized trace. Record the result. Undo only your temporary experiment before testing the next cause. If the probe stops adding information, change technique.
5. **Repair the confirmed cause.** Add a failing regression test for behavior, preserve the successful case and make the smallest correction. If the repair fails, revisit the evidence before changing anything else.
6. **Replay the original failure.** Verify the expected result at the same caller and run surrounding checks. A passing unit test with a still-failing request leaves the defect open. If the original path remains unavailable, report partial verification, ruled-out explanations and the next safe test.

Escalate only a remaining decision, authority gap or unavailable prerequisite. Diagnosis grants no permission to change production, restore data or publish.
