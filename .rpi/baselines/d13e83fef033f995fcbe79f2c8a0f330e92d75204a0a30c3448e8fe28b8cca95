---
name: "rpi-release"
description: "Prepare and publish the explicitly requested version after complete local integration and release gates, exact-commit remote verification and publication authorization."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Release the Requested Version

Use the requested version, scope and current owner decisions. If the version is missing, inspect history and compatibility, recommend one version with reasons and ask once before preparing it. Never auto-increment. A recommendation alone makes no edits.

## Project overlay

Open `.rpi/project/rpi-release.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Bind the release

Read the controlling instructions, project overlay when present, adapted release procedure and [durable handoff](references/handoff.md). Use the complete [release blueprint](references/e2e-pro-playbook.md) for setup or to diagnose an absent or contradictory profile. Withhold affected actions until the procedure is clear. Preserve stricter local gates.

Verify repository, previous release, worktree, complete diff and commits, integration and production branches, merge rules, artifact, environment, operation and authority. Preserve permanent branches. Check current activity, protections, freezes and release prerequisites. On resume compare live identities, prior effects, owner changes and evidence before continuing.

Identify the last good artifact and prove it can read current data, including after migrations. A backup or older binary alone cannot prove compatibility. If recovery is unsafe or unknown, withhold the affected change and resolve a compatible path with the owner. Roll back only under the authorized incident procedure. Verify restored identity, health and critical reads, retain failure evidence and prevent retagging the failed candidate.

## Prepare locally when authorized

1. Identify the version source. Search tracked files for bare and v-prefixed values. Inspect manifests, locks, README badges (label, image URL and tag URL), plugin and marketplace metadata, installation instructions, constants, containers, compatibility tables, changelogs and tags. Separate historical references and intentional pins.
2. Review the retirement ledger. Record any removals, including “none”, and preserve permanent rule and error IDs. Complete any authorized `rpi-update-docs` work.
3. Update current product versions and the dated Keep a Changelog entry. Group actual changes, flag breaking changes, migrations and support limits. Recheck old values and explain retained pins and history. Present the notes and full diff for review. Preserve owner edits and apply steering within scope.
4. Obtain independent review and inspect every result. Repair actionable defects and retain evidence for rejected claims and owner-reviewed architectural exceptions. Simplify and recheck changes. Commit on the task-owned local branch and integrate locally per project rules. Freeze the integrated commit and artifact digest. If either moves, reconcile and reverify.

## Verify the integrated candidate

**Wave A applies every time.** Run the full applicable local gate sequentially, including tests, measured coverage, typechecks, lint, build, invariants and deployment preflight. Compare required checks with actual results and retain each exit, candidate and evidence path. Block on missing tools, results or reviews, zero inputs or passes, required failures or skips and stale evidence. Reuse checks only on matching candidate inputs, selection and runtime. Exercise a blueprint as the extracted package with real local consumers. Never invent deployment or application checks.

Select Wave B for unattended or destructive behavior or another documented profile risk. The stock profile exempts documentation-, template- and prose-only releases. Honor stricter profiles. Run C–H as selected. When selected, run `rpi-explore-release` once per candidate in independent fresh contexts. Require all eight maneuver rows per charter, evidence or justified non-applicability, synthetic fixtures and verified cleanup. Missing evidence, high-risk skips, missing severity and open S1/S2 block release.

Reconcile audit, remediation and charter IDs. S1 covers data loss, security boundary breaches and broken core workflows. S2 covers normal-use defects without workarounds, including false blocks. S3 covers defects with workarounds and gaps outside normal use. S4 covers minor quality issues. For every open S3/S4 require evidence, verified owner approval for that ID, severity and reason in the release notes and later repair. Never infer approval from a wave or priority. Recheck repaired behavior and rerun invalidated gates. A scoped repair does not restart the charter round.

For required deployed checks, finish local prerequisites first. Probe only an authorized target after confirming its exact artifact identity. If the check requires a prior promotion or integration push, record that prerequisite and outstanding check, require separate authority and follow the publication controls below. Verify the resulting identity and complete the probe before tagging. Escalate a circular dependency. A tag cannot supply its own prerequisite.

## Publish only authorized effects

Present the version, candidate, notes, evidence, limitations and expected effects before requesting any missing authority. Keep integration, production, tag, release and registry permissions distinct. A production-triggering merge or push needs production authority. Use a separate authorized context for the exact target and commit. Check local and remote tags and existing releases before acting. Stop on conflicts or uncertain results. Resume only missing authorized actions on an exact match.

Read the [release monitor](references/release-monitor.md) before monitoring. Require exit 0 from `scripts/rpi-runs.py` for each required GitHub Actions inventory. If the reader is unavailable or denied, report the gap and withhold the dependent action. Manual inspection cannot clear this check. Verify other providers separately. Use read-only inspection without automatic polling. Keep one expected event inventory. Check producers and all pages by event, workflow ID, ref and SHA. Unknown or incomplete results stop dependent work. Diagnose missing producers immediately. Recheck advancing jobs at justified intervals within deadlines. Inspect existing logs on stalls, failures or cancellation. Never rerun or repush to debug.

1. Immediately before the single branch action, recheck the destination SHA, frozen candidate, required security review, protection and triggers including deployments and webhooks. Never bypass protection, alter settings, push a working branch or create a feature PR. Respect required release PRs. Never create Vercel Previews. Stop on a Preview trigger unless a documented non-destructive bypass applies.
2. Publish the completed integration branch once if authorized. For a main-only project with verified `origin` and `main`, confirm `git rev-parse main` equals the frozen `$sha` and push only that commit with `git push --no-follow-tags origin "${sha}:refs/heads/main"`. Verify remote identity and all required outcomes for that SHA before tagging.
3. Recheck the target and prerequisites before each effect. For a new annotated tag on that verified remote use `git tag -a "$tag" "$sha" -m "$tag"`, then `git push --no-follow-tags origin "refs/tags/$tag"`. Verify the remote tag's peeled commit and every required tag check.
4. Publish reviewed notes with `gh release create "$tag" --repo "$repo" --verify-tag --title "$tag" --notes-file "$notes"` when authorized. Read back the release, tag and expected events. Keep registry publication separate.

Preserve the plan, findings, notes and evidence outside disposable worktrees. Report version, commit, tag, release link if present and each effect as prepared, published, pending or blocked. Keep remote failures visible after local repair. Name the next action, owner and recovery evidence.
