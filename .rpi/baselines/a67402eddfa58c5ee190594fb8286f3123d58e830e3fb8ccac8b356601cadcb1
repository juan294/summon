# Audit report format

Use with [dispatch](dispatch.md). Write the report as Markdown. Keep the date, numbered sections, verdict and findings outside code fences. Keep the title, `Generated on` with the actual ISO date, branch, assignments, domains, agent-surface applicability and focus. Preserve numbered headings exactly, in order, at the left margin. Include 11a only for an implemented agent surface. Preserve existing dated owner addenda verbatim, separate from findings and decisions about release authority.

## Reviewer returns

Start each return with `## Domain Model`. In one paragraph identify entry points, boundaries, data and control flow and key files. Separate failures of the requested behavior from violations of project standards. Describe a systemic defect once with all relevant references. Link related findings by ID without collapsing independent obligations.

Use one unindented `#### ID Title` block per finding in its domain section. Keep all ten fields below, each nonempty with its value starting on the same line. Cite actual `file:line` evidence. Mark `[evidence]` or `[inference]`. State the assumption behind a recommendation, the invariant at risk and inputs that a replacement must handle. Use “none” only for a verified isolated change with no affected reader. Estimate effort as S, M, L or XL.

- IDs use the domain, a hyphen, severity letter and counter starting at 1 per domain and severity. B means launch-blocker, H high, M medium, L low and S strategic. Never reuse an ID or infer a release severity from it.
- Return each original ID and exact time horizon to the coordinator before synthesis. A reviewed domain with no findings returns an empty list with evidence of inspection. Missing work remains a gap.

## Synthesis

Lead with the user path and strongest contrary result. Support conclusions with concrete strengths and risks ordered by impact. Calculate the verdict once. Any launch-blocker means NOT READY. Otherwise any high finding marked Before launch means CONDITIONAL. Otherwise use READY. Repeat the same standalone verdict line in sections 1 and 16. Incomplete coverage blocks handoff regardless of verdict.

Use section 2 to explain module responsibilities, integration points and systemic concerns. In 3 trace the journey through those boundaries and identify where it can fail. Place each finding in its domain in sections 4–11a, including AR in 9. Describe the inspected paths or evidence of absence for each domain without findings.

In section 12 include all IDs in descending severity, then earliest horizon and smallest effort. In 13 rank up to ten improvements with ID, title, rationale and impact. Keep a single index entry per ID in 14 under its original horizon. In 15 preserve assumptions, limitations and open decisions separately. Include actual concerns, confidence and ordered next actions in 16.

For a clean audit retain all applicable sections. Describe checks in each reviewed domain, keep the empty priority table, use `None` for an empty ranking or wave and give the basis for confidence. Never invent findings or actions to fill a quota.

## Synthetic example

The example uses invented files and observations for a reading list. The [paired records](#audit-and-repair-example) show the independent returns and the final repair.

```markdown
# Pre-Launch Codebase Audit
> Generated on 2026-01-02 | Branch: `main` | One reviewer covering AR, FE, BE, PE, DO, SE, QA, UX and applicable AS
> Focus: Reading list refresh

## 1. Executive Summary

A reader who refreshes a saved list during an outage sees an empty list. The server still holds all three books. The error appears only in the browser, so the passing API tests miss it.

- Verdict: CONDITIONAL

## 2. System Architecture Overview

The list view and a read-only tool query the same service. The view converts failed responses to empty lists.

## 3. End-to-End Flow Analysis

Open three saved books, disconnect, then refresh. The view says there are no books. Reconnect and retry to recover all three.

## 4. Frontend / UI Findings (Staff Frontend Engineer)

#### FE-H1 Refresh hides saved books
- **Severity:** high
- **Time horizon:** Before launch
- **Evidence type:** [evidence]
- **Files:** src/list.ts:28
- **What's happening:** The error handler replaces the last result with an empty list.
- **Why it matters:** Readers see a false deletion during an outage.
- **Recommendation:** Keep the last result on error and offer retry.
- **Regression risk:** A successful empty response must still clear the list.
- **Expected impact:** Readers can distinguish a failed refresh from deletion.
- **Effort estimate:** S

## 5. Backend / API / Data Findings (Staff Backend Engineer)

No findings. A direct read after recovery returned all three records.

## 6. Performance and Scalability Findings (Performance Engineer)

No findings. The refresh issued one request with no retry loop.

## 7. Reliability / DevOps / Observability Findings (DevOps / SRE Lead)

No findings. The service recorded the failed request and the successful retry.

## 8. Security / Privacy Findings (Security Reviewer)

No findings. Another account could not retrieve the list.

## 9. Code Quality / Maintainability Findings (Principal Architect)

No additional findings. The conversion in FE-H1 occurs only in the view.

## 10. Testing / QA Findings (QA / Reliability Lead)

#### QA-M1 Browser suite misses the failed refresh
- **Severity:** medium
- **Time horizon:** After launch
- **Evidence type:** [evidence]
- **Files:** tests/list.test.ts:19, src/list.ts:28
- **What's happening:** The browser suite opens a populated list but never refreshes it offline.
- **Why it matters:** The error path in FE-H1 can regress after a view change.
- **Recommendation:** Add a browser journey through disconnection and retry.
- **Regression risk:** Keep the successful empty case and confirm the failed request actually ran.
- **Expected impact:** Future changes to the view exercise both outcomes.
- **Effort estimate:** M

## 11. UX Cohesion / Design System Findings (Product Designer / UX Lead)

No additional findings. The empty state in FE-H1 is accessible by keyboard.

## 11a. Agent-Facing Surface Findings (Agent Surface Engineer)

No findings. The list tool returned an explicit error on disconnection at src/tools.ts:6.

## 12. Prioritized Action Plan

| ID | Domain | Title | Severity | Time Horizon | Effort | Impact |
|---|---|---|---|---|---|---|
| FE-H1 | FE | Refresh hides saved books | high | Before launch | S | Prevent false deletions |
| QA-M1 | QA | Browser suite misses the failed refresh | medium | After launch | M | Detect regressions |

## 13. Top 10 Highest-ROI Improvements

1. FE-H1. Preserve the list. One error handler can prevent a false empty state on every failed refresh.
2. QA-M1. Exercise browser retry. This catches view failures outside the API suite.

## 14. Before Launch / After Launch / Later Strategic

### Before launch (Wave 1)
- FE-H1: Refresh hides saved books
### After launch (Wave 2)
- QA-M1: Browser suite misses the failed refresh
### Later / strategic (Wave 3)
None

## 15. Open Questions / Assumptions

The outage test covered one tab. Behavior across tabs remains unverified.

## 16. Final Verdict

- Verdict: CONDITIONAL

The view can still imply data loss. Reading all three books after retry confirms the records survive. First repair FE-H1 with a regression test, then extend the browser suite for QA-M1.
```

## Audit and repair example

Keep the original domain returns with their evidence before synthesis. In each result map every inspected domain to its original IDs and exact horizons under `expected_findings`. An empty list records an inspected domain. Cover all eight core domains and AS when applicable. Preserve evidence of applicability or absence. Before launch, After launch and Later correspond to waves 1, 2 and 3. Compare every block and wave row against those returns. After synthesis bind the exact approved report bytes, including line endings, with SHA-256. A digest alone cannot detect an omitted finding.

These two records use the report above from its title through the final newline. The investigator and repair reviewer retain separate evidence. Use actual returns in real work.

```json
{
  "schema_version": 2, "phase": "pre-launch", "approved_phases": ["pre-launch"],
  "candidate": "list-before", "objective": "Check saved books during a refresh", "resource_limit": 1,
  "audit": {
    "agent_surface": {"applicable": true, "evidence": ["src/tools.ts:6"]},
    "report_sha256": "3771232bdb9286c4ccc1a94853d9be8c39fa200839685650fc7683f5ec8afc5e"
  },
  "assignments": [{
    "id": "journey", "owner": "reader", "role": "investigator", "objective": "Trace refresh and retry",
    "allowed_actions": ["read", "check"], "allowed_files": ["src/", "tests/"],
    "evidence_contract": "Return source, checks and all IDs per domain",
    "resource_constraints": "One offline check at a time", "completion_condition": "Each domain inspected",
    "domains": ["AR","FE","BE","PE","DO","SE","QA","UX","AS"], "root_causes": [], "concurrency_group": "audit"
  }],
  "results": [{
    "assignment_id": "journey", "candidate": "list-before", "status": "complete",
    "evidence": ["review/journey.txt", "src/list.ts:28", "tests/list.test.ts:19", "src/tools.ts:6"],
    "domains": ["AR","FE","BE","PE","DO","SE","QA","UX","AS"], "root_causes": [],
    "actions": ["read", "check"], "changed_files": [],
    "expected_findings": {
      "AR": [], "FE": [{"id":"FE-H1","horizon":"Before launch"}], "BE": [], "PE": [], "DO": [], "SE": [],
      "QA": [{"id":"QA-M1","horizon":"After launch"}], "UX": [], "AS": []
    }
  }]
}
```

Use one evolving `docs/agents/remediation-report.md` for risk, owner, test, commit or reason, evidence and status per ID. Group work by wave and cause. Reconcile against prior results before repeating work. A partial wave keeps all open IDs and cannot certify completion.

```json
{
  "schema_version": 2, "phase": "remediate", "approved_phases": ["remediate"],
  "candidate": "list-fixed", "objective": "Preserve saved books on failed refresh", "resource_limit": 1,
  "assignments": [{
    "id": "repair", "owner": "author", "role": "implementer", "objective": "Separate failure from empty success",
    "allowed_actions": ["read", "write", "check"], "allowed_files": ["src/list.ts", "tests/list.test.ts"],
    "evidence_contract": "Test both results", "resource_constraints": "One local worktree",
    "completion_condition": "Refresh and retry pass", "domains": [], "root_causes": ["empty-fallback"], "concurrency_group": "fix"
  }, {
    "id": "review", "owner": "maintainer", "role": "reviewer", "objective": "Challenge the restored list",
    "allowed_actions": ["read", "check"], "allowed_files": ["src/", "tests/"],
    "evidence_contract": "Report observed list after failure and deletion", "resource_constraints": "Read only",
    "completion_condition": "Both decisions checked", "domains": [], "root_causes": [], "concurrency_group": "review"
  }],
  "results": [{
    "assignment_id": "repair", "status": "complete", "candidate": "list-fixed", "evidence": ["checks/refresh.txt"],
    "actions": ["read", "write", "check"], "changed_files": ["src/list.ts", "tests/list.test.ts"],
    "domains": [], "root_causes": ["empty-fallback"]
  }, {
    "assignment_id": "review", "status": "complete", "candidate": "list-fixed", "evidence": ["review/refresh.txt"],
    "actions": ["read", "check"], "changed_files": [], "domains": [], "root_causes": []
  }],
  "behavioral_change": true,
  "tdd": {"regression":"failed refresh keeps three books", "red":{"sequence":1,"evidence":"checks/lost-list.txt"},
          "green":{"sequence":2,"candidate":"list-fixed","evidence":"checks/refresh.txt"}},
  "simplify": {"mode":"parent","changed_files":["src/list.ts","tests/list.test.ts"],"invalidated_checks":[],"checks":[]},
  "findings": [
    {"id":"FE-H1","disposition":"resolved","evidence":["src/list.ts:28","checks/refresh.txt"]},
    {"id":"QA-M1","disposition":"resolved","evidence":["tests/list.test.ts:19","review/refresh.txt"]}
  ]
}
```
