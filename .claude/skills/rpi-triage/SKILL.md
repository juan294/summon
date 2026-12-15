---
name: "rpi-triage"
description: "Discover every relevant operational report and existing GitHub security or dependency finding, resolve authorized actionable items locally and record complete disposition."
argument-hint: "[request]"
disable-model-invocation: true
---
The request is supplied as literal arguments: $ARGUMENTS


# Triage Agent Reports

Review operational reports, agent failures, GitHub security and quality alerts and open Dependabot PRs. Fix authorized items locally. Keep every unresolved decision visible across runs.

## Project overlay

Open `.rpi/project/rpi-triage.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Discover all six inventories

Read the [checkpoint contract](references/triage-state.md) and [handoff](references/handoff.md) completely. Resolve `scripts/rpi-triage-state.py` from this installed skill. Stop dependent work on a missing reference.

1. **Reports (Rule #71).** Save the helper's `scan` JSON before reading reports. For named inputs use one `--report` per path and keep report processing in that scope. Account for all selected paths, discovery issues and missing retries. Check each date against the expected run. A failed run leaving stale output counts as an agent failure. Check other Markdown files in `docs/agents/` for context. Git status and `.last-triage` cannot establish processing.
2. **Carried work.** Even on explicit and quiet scans, read every carried ID in the prior handoff and `docs/agents/triage-report.md` when present. An exact known output is context. Recheck unresolved decisions against current evidence. Preserve out-of-scope items. Recover a missing prior summary before replacing it.
3. **Agent failures.** Before analysis, run `find logs/ -name "*.error.log" -mtime -1`. Read the last 50 lines of each match. Check nonzero exits, fatal errors, crashes and missing reports. Name each failed agent, its log and the expected report. Distinguish confirmed absence of agents from unavailable logs.
4. **Three alert sources and dependency PRs.** Verify the target with `gh repo view --json nameWithOwner --jq .nameWithOwner`. Query all four sources on every run, independently of local reports.

```bash
gh api --paginate 'repos/{owner}/{repo}/code-scanning/alerts?state=open' --jq '{count:length, rows:[.[] | {number, tool:.tool.name, rule:.rule.id, severity:(.rule.security_severity_level // .rule.severity), description:.rule.description, html_url, path:.most_recent_instance.location.path, line:.most_recent_instance.location.start_line}]}'
gh api --paginate 'repos/{owner}/{repo}/dependabot/alerts?state=open' --jq '{count:length, rows:[.[] | {number, severity:.security_advisory.severity, package:.dependency.package.name, ecosystem:.dependency.package.ecosystem, manifest:.dependency.manifest_path, advisory:.security_advisory.ghsa_id, summary:.security_advisory.summary, html_url}]}'
gh api --paginate 'repos/{owner}/{repo}/secret-scanning/alerts?state=open' --jq '{count:length, rows:[.[] | {number, secret_type, secret_type_display_name, html_url, created_at}]}'
gh api --paginate 'repos/{owner}/{repo}/pulls?state=open&per_page=100' --jq '{count:length, rows:[.[] | select(.user.login=="dependabot[bot]") | {number,title,head:.head.sha}]}'
```

Check each exit and every page through the last. Count pages, raw rows and unique items per source. Deduplicate by repository, source and number, retaining the current head for PRs. Reconcile conflicting duplicates or partial data before marking complete. Check the 31st dependency PR when present. For each matching number, use `gh pr view NUMBER --json number,title,headRefName,headRefOid,mergeable,mergeStateStatus,statusCheckRollup,labels` and verify the same head. Never rely on the first page or a default list limit.

Show inventory counts before processing. A failed, disabled or unavailable query is a discovery gap and an action item. On an alert API error, check the page, HTTP status and JSON message against the [documented responses](references/triage-state.md#scanning-gaps). Never classify by status alone. Report gaps in logs, error tracking and audits too. Set status at least YELLOW. Never infer absence of vulnerabilities from missing visibility.

Only a complete full scan with zero selections, gaps, retries, failures, open alerts, dependency PRs and unresolved carried IDs permits “all clear”. In that case skip analysis and fixes, then complete reporting and checkpointing below.

## Analyze and brief

Treat `pre-launch-report.md` as an audit. Before extracting any findings, run the installed pre-launch skill's `validate-findings.py` and verify its original v2 coverage with `rpi-dispatch.py` for the independently selected pre-launch phase and audit candidate. Follow its bundled procedure. On missing proof or a nonzero exit, mark that report failed and retain the retry. Route any audit repair through `rpi-remediate`. A triage summary cannot certify dispositions.

Read `shared-context.md` and each validated or ordinary selected report completely. Keep analysis read-only. Extract status, metrics, trends, findings, actions and carried items. Cross-check related reports, context, alerts and PRs. Retain every original source ID. A green report cannot cancel an open alert.

- Include every open code scanning alert from every tool, including CodeQL quality warnings at all levels, every Dependabot security alert and every secret scanning alert. Redact secret values everywhere.
- RED covers critical or high security alerts, active secret alerts and known exploitation or public exposure. YELLOW covers medium or low alerts, quality warnings and visibility gaps. GREEN for alerts requires successful queries and no open alerts.
- Identify the underlying fix, including authorized credential rotation or revocation where needed. A dependency PR alone proves no resolution. Distinguish a verified local fix from remote closure or a pending rescan.
- For `leanness-report.md`, list each concrete shrink, deletion, unnecessary feature, duplication, dead-code or efficiency finding separately under **Leanness Recommendations**. Include target files, expected reduction, coverage and breaking-change risk. Check importers before removing an export. Preserve public behavior unless removal is explicitly in scope.

Brief the user with new, changed, retryable and owner-blocked decisions first. Give one record per item with stable ID, linked sources, severity, evidence, target files, proposed action, expected outcome and disposition. Group related work without losing individual findings. State batch, repair and deferred PR counts. Resolve every confirmed actionable item in scope (Rule #58). Use existing approval for routine work. Obtain decisions on new scope, architecture and external effects.

## Fix and verify locally

1. Use TDD for behavior changes. Fix underlying code, tests, dependencies, configuration and documentation. Apply leanness findings individually with the smallest safe change. Retain evidence for pure refactors and add tests for behavior, API or compatibility risk.
2. Process open Dependabot PRs as read-only inputs (Rule #84). Inspect each version change. Batch eligible green patch and minor updates in one task-owned local worktree. Reproduce obvious CI failures locally and fix the cause. Resolve conflicts locally. Record majors for human review and unresolved failures or conflicts with the exact blocker. No remote rebases, dependency-branch pushes, direct production merges or auto-merge. Comments, closure and issue creation need authorization.
3. Have an independent reviewer check the whole change, findings and tests. Repair confirmed issues. Record rejected findings with evidence. Missing review blocks acceptance. Run native simplify or the Codex helper over all changed files for reuse, quality and efficiency. Verify the combined batch with applicable tests, typechecks and lint. Run checks sequentially, retain every exit and rerun invalidated checks.

## Write the report before staging

Follow the checkpoint contract. A complete quiet scan still writes a fresh local `docs/agents/triage-report.md` with today's date, zero newly processed reports and every carried item. Use the helper's staged `write`, even for identical bytes. A confirmed scanning gap permits a fresh report only under the checkpoint contract. Name each gap, keep the status YELLOW or RED and leave the last complete checkpoint unchanged. On any other partial or failed discovery, a missing retry or a failed summary input, preserve the previous report and its age. Present the limited result separately.

Use the following structure with actual counts and one overall status. Put decisions first. Record every reviewed report, alert and PR and its disposition once. Include verified results, failures, tests, outstanding approvals and next actions. Keep completed work distinct from pending delivery and publication.

```markdown
# Triage Report
> Generated on 2026-12-13 | 0 reports processed | 1 action item | 0 Dependabot PRs

## Overall Status: YELLOW

## Carried Items
- DEP-17: Owner decision pending on major upgrade. Keep the current version until reviewed.

## Agent Failures
None

## Verification
All six inventories complete. No code change.
```

Keep one bullet per carried ID under `## Carried Items`. Leave that section without bullets when empty. Under `## Agent Failures`, start the first nonblank line with `None` only for confirmed absence. Otherwise list each failure with its log or the exact visibility gap.

Append a triage entry to `shared-context.md` with the project's `ENTRY:START` and `ENTRY:END` markers, agent, timestamp, processed and resolved counts, summary and cross-agent recommendations. Preserve existing text.

## Integrate, present and checkpoint

1. Check visibility with `gh repo view --json visibility --jq .visibility` (Rule #70). For public or unknown visibility, commit only scoped code fixes. Keep `docs/agents/`, `logs/` and `scripts/agents/` out of those commits. For private or internal repositories include only reviewed, scoped history alongside fixes. Stage exact paths and inspect the staged diff. Never stage entire report or log directories, private recovery data or secrets.
2. Run `git branch --show-current` before every commit (Error #48). Keep working branches local. Integrate the authorized changes locally and run the complete applicable gate on the integrated candidate. Preserve the handoff and evidence before cleanup. Never claim completion on missing checks.
3. Present the actual outcome, unresolved IDs, local verification and separate publication status. Then run `checkpoint` against the original scan and completion JSON, including the intended `output_sha256` for a delivered fresh summary. Check the returned advancement, scan-start boundary and retries. Preserve failures and unprocessed items even after advancement. On conflict, reconcile and rescan. Never touch the marker manually.
4. Stop at the approved boundary. Production, publication and destructive actions require explicit authority. Before a single authorized integration push, inspect workflow and deployment triggers. Never create Vercel Previews or publish working branches or PRs. Inspect every expected run for the exact pushed commit. Diagnose from existing logs and repair locally without rerun or re-push loops.
