# Bounded assignment and audit handoffs

Use a handoff for delegated results. A small parent-owned task outside audit and remediation can use the current record. New audits and repairs always need v2, including parent-only work. The helper validates supplied records. Check the original evidence, actual diff, owner decisions and release charter separately. A pass cannot verify a signature, authorize work or replace a missing maneuver.

## Invocation

For ordinary assignments, resolve `skill` to the installed skill directory. Run from the project root using the measured `candidate` and the actual record path.

```sh
python3 "$skill/scripts/rpi-dispatch.py" docs/agents/dispatch.json --current-candidate "$candidate"
```

For `pre-launch` and `remediate` use the commands in the active skill and the paired records in its `references/audit-report.md`. Run the field validator before parsing the report. Require `--expect-phase` from the workflow. Preserve the approved source pair. Check the original audit candidate separately from the live repair candidate at synthesis, before work, on resume and at completion as applicable. Stop on any nonzero exit. Recover the approved bytes and reviewer returns, reconcile prior decisions and repeat invalidated work. Follow the [handoff](handoff.md).

Exit 0 confirms structural completion, 1 signals validation gaps and 2 signals an input or usage error. To inspect historical v1 audit or repair records, use the separate `--inspect-v1` option with the historical handoff and `--report`. Exit 3 means readable history only. Never convert it in place. Recover independent returns or repeat the affected reviews before v2 acceptance.

## Shared record

Use `schema_version` 2 for `pre-launch` and `remediate` and 1 for unrelated phases. Reject duplicate JSON keys. Record a nonempty `objective` and `candidate` identifying all tested inputs including uncommitted changes. A SHA alone cannot identify a dirty worktree. Record the source inputs before producing evidence. In projects that track reports, keep a separate identity for the final tree. A coverage file cannot contain its own digest. Verify that only the named evidence outputs differ, rerun affected checks and apply the project gate to all tracked changes.

- Include `phase` in `approved_phases`. Supported phases are `research`, `assess`, `plan`, `implement`, `pre-launch`, `remediate`, `simplify`, `update-docs`, `release` and `validate`. Set `next_phase` only when approved.
- Set `resource_limit` from 1 to 3 using available capacity. Count distinct simultaneous implementer owners. Use the same `concurrency_group` for overlapping work. Group related failures by cause. Twenty failures in one fixture can share an assignment if its evidence covers all twenty.
- Each entry in `assignments` needs a unique `id`, `owner`, `role` (`investigator`, `implementer` or `reviewer`), `objective`, `allowed_actions`, `allowed_files`, `evidence_contract`, `resource_constraints`, `completion_condition`, `domains`, `root_causes` and `concurrency_group`. Require nonempty text and nonempty lists of actions and files. Domains and causes may be empty lists. Use literal repository-relative paths. A trailing slash includes descendants. Avoid globs, absolute paths and traversal.
- Return one entry per assignment in `results`. Include `assignment_id`, `status`, `candidate` and five string lists, `evidence`, `domains`, `root_causes`, `actions` and `changed_files`. Evidence must be nonempty. Use `complete` only for work done on the named candidate. Return every assigned cause and domain. Keep actions and files in scope. Declare `write` for changes. Audit work allows only `read` and `check`.
- Keep missing, failed, stale and incomplete work visible until recovered. Require a completed independent review on the current candidate for implementation and remediation. A contributor who edited the candidate in any assignment cannot count as its independent reviewer.

## Applicable acceptance records

Determine applicability from the request and actual diff. Missing evidence cannot exempt required work.

- For behavior changes set `behavioral_change` to true. In `tdd` name the `regression`. Give `red` and `green` each a nonnegative integer `sequence` and a nonempty `evidence` string. Require red before green and `green.candidate` equal to the current identity. Check the actual failing and passing output.
- Each entry in `findings` needs a unique `id`, a `disposition` and a nonempty `evidence` list. Use `resolved` after verification, `rejected` for a demonstrated false positive or `architectural_exception` with `owner_review` for an owner-reviewed decision. A bad remedy alone leaves the defect open. Complete remediation needs one disposition per original finding.
- For `accepted_known_issue` include `release_severity` S3 or S4, `reason` and an `owner_approval` reference ending in `#` and the exact ID, such as `decisions.md:5#FE-H1`. Use a single token without spaces. Open that source independently. Verify the decision, severity, reason and release. A missing, conflicting or fabricated decision leaves the finding open even if the structure passes. Include approved issues in release notes. Never defer S1 or S2. A strategic ID cannot establish release severity.
- In `simplify` use `mode` of `parent` or `standalone`. Return `changed_files` equal to the union of successful changes and list `invalidated_checks`. For standalone work include each invalidated check in `checks` with `id`, `status` of `pass`, `candidate` and `evidence`. In parent mode set `checks` to an empty list and return required reruns to the gate owner.
- Optional `context` records `supplied_version` and boolean `docs_authorized`. Omit already supplied `release_version` and `docs_authorization` from `decisions_requested`. Production authorization remains separate. Verify adopter gates and release charters independently.
