---
name: "rpi-remediate"
description: "Validate and resolve every actionable pre-launch finding in ordered local waves with TDD, finding disposition, owner-approved S3/S4 accepted known issues and preservation of strategic exceptions."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Remediate Pre-Launch Findings

Trace the user path and reproduce the cause before adopting a remedy. Check the strongest contrary result. Preserve each ID through verification, including findings that share a cause. Work locally in wave order within the approved scope.

## Project overlay

Open `.rpi/project/rpi-remediate.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Verify the source before repair or resume

Read the [audit report format](references/audit-report.md), [dispatch contract](references/dispatch.md), [handoff](references/handoff.md) and approved inline or linked phase completely. Resolve `skill` to this installed skill directory and run from the project root. If any reference or validator is missing, stop, identify the exact path, restore the bundle and repeat the check.

Use the requested report and matching original coverage, or the defaults below. If no audit exists, stop and route to `rpi-pre-launch`. Verify `audit_candidate` from the approved audit handoff and original source evidence independently of the JSON. Keep this identity separate from the live repair checkout.

Run the [field validator](scripts/validate-findings.py) before any parsing, then the [dispatch validator](scripts/rpi-dispatch.py) for the original v2 audit. Both checks are mandatory even for parent-only work and an empty report.

```sh
set -eu
report=docs/agents/pre-launch-report.md
coverage=docs/agents/pre-launch-coverage.json
python3 "$skill/scripts/validate-findings.py" "$report"
python3 "$skill/scripts/rpi-dispatch.py" "$coverage" --expect-phase pre-launch --current-candidate "$audit_candidate" --report "$report"
```

On any nonzero exit stop dependent work. Identify the conflicting IDs, fields, prior digest or candidate and actual state. Recover the approved bytes and original reviewer returns or repeat affected review. Rerun both checks. Never infer the original inventory from the report, update a hash to excuse drift or downgrade a new run to v1.

For history alone, `--inspect-v1` with the old record and `--report` returns 3 for readable history, 1 for invalid and 2 for unreadable input. It cannot certify coverage. Disclose missing evidence and recover the original returns or repeat review before v2 acceptance.

## Reconcile all work in one report

After both checks pass, read the entire audit. Compare the actual worktree, branch, base, current commit, pending edits and runtime with the prior notes and tested inputs. Resolve the integration branch from project instructions or Git configuration, falling back to `git symbolic-ref refs/remotes/origin/HEAD`. Verify prior fixes and owner decisions before reuse. Preserve intervening edits and repeat invalidated checks. Resume `wave=N` only after confirming the prior waves and authorization to continue.

Maintain one evolving `docs/agents/remediation-report.md` under the repository visibility policy. Record the date, source path, digest and audit identity. Update existing entries by source and ID on replay. Reconcile a replacement audit explicitly before carrying any disposition forward.

- Include launch-blocker, high, medium, low and strategic findings from sections 4–11 and applicable 11a. Order by section 14, first Before launch (Wave 1), then After launch (Wave 2), then Later (Wave 3). Group each wave by cause and file ownership, then descending severity. Keep section 15 decisions separate.
- Keep the original title, files, evidence, recommendation, impact, effort, severity and horizon by reference. For each ID record risk, next owner, regression test or verification rationale, commit or reason, evidence, status and next action. Reconcile the ID counts in every wave before assigning work.
- Present the units, IDs, files, owners, totals and integration branch. Proceed with authorized work. Record every deferred or blocked ID with the reason and next action. Neither timing nor severity waives an actionable fix.

## Repair one wave at a time

Keep narrow work with the parent. Assign independent units only within the current wave, with disjoint files and at most three simultaneous implementers subject to available slots and resources. Specify objective, permitted actions and files, evidence, limits and completion condition. One integration owner inspects every result.

1. Read controlling instructions, finding records and relevant source and tests. Reproduce the cause and check each regression risk against actual callers. Trace every input the proposed replacement must handle. If the recommendation breaks correctness, security or user experience, stop that edit and return evidence. Keep the defect open while pursuing a safe in-scope repair. Seek owner review for a new architecture or scope decision.
2. Write a failing regression test first. Cover the failure and the invariant that must survive. For a failed refresh, preserve the saved list and still clear it on a successful empty response. Include executable CI and configuration behavior in TDD. Check non-behavioral documents directly and explain any genuinely untestable change.
3. Make the smallest repair. Run targeted tests, typechecks and lint sequentially. Preserve each result and the failing and passing evidence. Never weaken a test to pass.
4. Obtain independent review of the diff, every ID and its invariants. Repair confirmed findings and record evidence for rejected claims. Run native simplify or the Codex simplify helper for reuse, quality and efficiency. Report changed files and invalidated checks to the verification owner. Recheck the affected paths.
5. Before each local commit verify `git branch --show-current` (Error #48). Use a factual conventional message with finding IDs and only real issue numbers. Keep working branches local.

## Integrate and report each wave

Inspect all changed files, commits, checks and review results. Reassign incomplete work or record the blocker. Any missing or failed assignment or independent review blocks acceptance. Integrate completed local branches one at a time into the documented local integration branch. Run applicable checks after each merge and repair failures locally before the next.

Run simplify on the integrated wave, then the complete applicable local gate including tests, coverage, typechecks, lint, build and preflight. Run checks sequentially, retain failures and recheck fixes on the integrated candidate. Record the handoff in the same report. Show changes, tests, commits, counts by status, local and remote results, blockers, risks and next entry conditions. Preserve all remaining IDs. Stop at each wave boundary unless continuation is authorized.

## Prove completion

Before final acceptance repeat the original audit checks above. Measure `repair_candidate` from the actual repaired source including pending changes. Require `docs/agents/remediation-coverage.json` with `schema_version: 2`, current results, independent review even for a single implementer, applicable TDD and simplify evidence, and exactly one `findings` entry per original ID. Verify all evidence and owner decisions directly. Each entry needs `id`, a nonempty `evidence` list and one `disposition`.

- `resolved` requires integrated repair and verification.
- `rejected` requires evidence the finding is false. An unsafe remedy leaves a real defect open.
- `architectural_exception` requires an actual decision recorded in `owner_review`.
- `accepted_known_issue` requires `release_severity` S3 or S4, `reason` and an explicit `owner_approval` reference such as `decisions.md:5#FE-H1`. Use a single token ending in `#` and the exact ID. Open the source and verify the owner approved this issue, severity, reason and release. A missing, conflicting or fabricated decision blocks completion even when the reference parses. Carry it into release notes with severity and reason for later repair. Strategic S in an ID gives no release severity. Never defer S1/S2, including data loss, a security boundary breach, a broken core workflow or a normal-use defect without a workaround.

```sh
python3 "$skill/scripts/rpi-dispatch.py" docs/agents/remediation-coverage.json --expect-phase remediate --current-candidate "$repair_candidate" --report "$report" --coverage "$coverage"
```

A nonzero exit, missing decision or unresolved actionable finding blocks completion. Show the specific gap and next owner, restore evidence or complete the work and rerun the gates. A partial checkpoint retains every open ID and cannot establish full acceptance. Pass verified unresolved and accepted issues with exact release severity to the release owner. Do not publish issues.

## Preserve work and authority

Before removing a wave's worktree, use the project's Git and resource checks. Verify ownership, finish or hand off allocated resources, preserve ignored and untracked plans, reports and evidence, and prove local integration.

```sh
git worktree list --porcelain -z
git -C "$worktree" status --short --untracked-files=all
git -C "$worktree" ls-files --others --ignored --exclude-standard
git merge-base --is-ancestor "refs/heads/$branch" "refs/heads/$integration"
```

Only after all checks pass and cleanup is authorized, run `git worktree remove "$worktree" && git branch -d "$branch"`. Preserve other worktrees and branches. On uncertainty or refusal retain the work and record the reason, owner and next action.

No per-wave pushes, working-branch PRs, deployments or Vercel Previews. Only the coordinator may publish the completed integration branch once, after all authorized waves, trigger inspection, required gates and explicit authorization. Inspect every expected workflow for the pushed commit. Diagnose failures from existing logs and repair locally without reruns or repeat pushes. Production requires separate explicit authorization.
