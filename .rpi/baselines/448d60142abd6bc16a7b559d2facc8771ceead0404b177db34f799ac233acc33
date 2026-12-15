---
name: "rpi-pre-launch"
description: "Audit launch readiness across architecture, frontend, backend, performance, operations, security, QA and UX, plus applicable agent surfaces, and produce validated findings."
argument-hint: "[request]"
---
The request is supplied as literal arguments: $ARGUMENTS


# Pre-Launch Codebase Audit

Trace a real user journey through the launch candidate. Lead with the strongest result that challenges readiness, including evidence that contradicts a passing check. A requested focus changes emphasis only. Audit and report without repairing or publishing.

## Project overlay

Open `.rpi/project/rpi-pre-launch.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Set up the review

Read the [audit report format](references/audit-report.md), [dispatch contract](references/dispatch.md) and [handoff](references/handoff.md) fully before assigning work. Resolve `skill` to this installed skill directory and run from the project root. If any reference or validator is missing, stop, name the exact path, restore the bundle and repeat the check.

Measure `audit_candidate` from the actual source, including pending changes. Record the branch, worktree and runtime. Inspect registration and handlers for implemented WebMCP or server tools. Search for `modelContext`, `registerTool`, `toolname=` and local equivalents. Record `audit.agent_surface` with applicability and evidence. Plans alone do not trigger AS.

Cover all eight core domains, even if inspection confirms no implementation. Add AS when applicable. One reviewer may cover several domains or all of them. Bound each assignment by objective, allowed actions and files, evidence, resource limits and completion condition. Run independent reviews concurrently only when useful. Reviewers are read-only and run commands sequentially. Only QA runs the full test selection (Rule #73).

## Check each domain

**Architecture domain — Principal Architect** (`architect`, AR)

Map responsibilities, coupling, cycles, dead code and dependency health. Run the documented typecheck and inspect outdated packages. Leave client and server details to FE and BE.

**Frontend domain — Staff Frontend Engineer** (`staff-frontend`, FE)

Read the client and available bundle analysis. Inspect component patterns, state, routing, hydration, bundle contents and client performance. Route visual and accessibility concerns to UX and API issues to BE.

**Backend domain — Staff Backend Engineer** (`staff-backend`, BE)

Read server code, schemas and migrations. Trace API contracts, validation, errors, retries, idempotency, queries, transactions, queues, jobs and service boundaries. Route deployment to DO and latency profiling to PE.

**Performance domain — Performance Engineer** (`performance-eng`, PE)

Run the documented build and check sizes, unused exports, code splitting, startup, caches and hot paths. Look for p95/p99 latency risks and avoidable CPU, memory, I/O and network costs. Separate measured results from estimates.

**Operations domain — DevOps / SRE Lead** (`devops-sre`, DO)

Check the working tree, environment docs against use, secret handling, migrations, deployment and rollback. Inspect CI/CD, health checks, error pages, tracing, logs, alerts, runbooks and incident response. Inspect recent runs with `gh run list --branch "$integration" --limit 5` for the verified integration branch.

**Security domain — Security Reviewer** (`security-reviewer`, SE)

Run the documented dependency audit and check licenses. Inspect secret patterns without disclosing values, authentication, authorization, sensitive data, injection, XSS, SSRF, CSRF, CORS and unsafe defaults. A dedicated security review remains required before launch.

**QA domain — QA / Reliability Lead** (`qa-reliability`, QA)

Run the documented tests, typecheck and lint. Check critical workflows, degradation, retries, idempotency, failure cases and high-risk untested files. Share valid results for identical checks.

**UX domain — Product Designer / UX Lead** (`ux-lead`, UX)

Inspect the UI, component library and design tokens. Check hierarchy, consistency across screens, reuse, spacing, typography, controls, interaction, messaging, empty/loading/error states, responsiveness, perceived performance and conversion friction. Check ARIA, focus, keyboard use, reduced motion and alternative text.

**Agent-surface domain — Agent Surface Engineer** (`agent-surface`, AS) -- conditional: applies when inspection finds an implemented agent-facing surface

Trace registrations through handlers. Check overlap, names that distinguish starting from completing work, schemas against server validation, actionable error recovery, registration across page states, isolation of `document.modelContext` in one adapter and tool evaluation coverage.

## Preserve results before synthesis

Each reviewer returns a `## Domain Model` before findings. Verify each claim against the real path. Require `file:line`, evidence or inference and specific regression risk. Trace the callers and inputs a replacement must support. Prefer the narrowest safe remedy. Flag tradeoffs with correctness, security or user experience for owner decision. Never silently trade an invariant for a metric.

Save the original returns and their evidence separately from the report. Record each result's `expected_findings` by domain in `docs/agents/pre-launch-coverage.json` **before** synthesis. For example, `{"FE":[{"id":"FE-H1","horizon":"Before launch"}],"QA":[]}` records one FE finding and a reviewed QA domain with none. Inspect every result. Missing, stale or failed work blocks completion and any READY claim. Obtain the missing review before continuing.

## Validate and hand off

Write `docs/agents/pre-launch-report.md` using the 16-section format with conditional 11a. Keep the priority table, ranked rationale and impact, three-wave index, open decisions and final verdict. Preserve dated owner addenda verbatim. Keep prior approved snapshots intact. Follow repository visibility for both files (Rule #70, ignored on public repositories and tracked on private ones).

Use dispatch `schema_version: 2` even for a single reviewer or zero findings. Set `audit.report_sha256` to the SHA-256 of the final report bytes, including line endings. Compare the same source inputs again. Separate newly written evidence from source changes. Repeat invalidated checks. Run the [field validator](scripts/validate-findings.py) before parsing and the [dispatch validator](scripts/rpi-dispatch.py) for this workflow.

```sh
set -eu
report=docs/agents/pre-launch-report.md
coverage=docs/agents/pre-launch-coverage.json
python3 "$skill/scripts/validate-findings.py" "$report"
python3 "$skill/scripts/rpi-dispatch.py" "$coverage" --expect-phase pre-launch --current-candidate "$audit_candidate" --report "$report"
```

On either failure stop. Report the exact field, ID, assignment or mismatched digest and candidate. Reconcile against original returns or repeat affected review, then rerun both checks. Never reconstruct independent returns from the report or downgrade to v1.

Preserve the validated pair unchanged with check evidence, limits and next steps. Track findings from the post-audit simplify pass alongside the audit, keeping the approved source intact. Hand off to `rpi-remediate` only within approved scope. A verdict or wave never authorizes release or waives repair. Remediation preserves every ID, completes authorized actionable work in wave order and requires independent review. Accepting a known issue requires release severity S3 or S4 and explicit owner approval for that ID. Include its severity and reason in release notes. Stop at the phase boundary unless continuation is authorized.
