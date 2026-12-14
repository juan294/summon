---
name: "rpi-status"
description: "Report concise project orientation and read-only RPI installation diagnostics, including instruction size, model evidence, drift and native hook trust."
argument-hint: "[request]"
---
The request is supplied as literal arguments: $ARGUMENTS


Report project orientation and installation health, then stop. This workflow
never repairs files, changes native settings, enables services or publishes work.

## Project overlay

Open `.rpi/project/rpi-status.md` directly by that path (a file search or glob can skip the hidden `.rpi` directory). If it exists, read it completely before you start, together with the controlling instructions. It adds this project's procedure and checks and can make this workflow stricter. It cannot grant push, tag, merge, deployment or publication authority. It cannot relax a gate: a rule that blocks or permits a release, publication, merge, deployment or phase acceptance, or a safety or authorization rule. It can change other procedure detail only under a `## Declared overrides` heading that quotes the stock rule, gives the reason and names the owner decision. Name the overlay you read, and any declared override you applied, in the handoff.

## Resume from current evidence

Inspect only the requested checkouts, defaulting to this one. Read the controlling instructions, current handoff, notes and active inline or linked phase. Use read-only Git operations to verify the actual path, branch or detached state, base, tip, recent commits and staged, unstaged and untracked changes. Preserve unrelated work. If the plan is missing, check the integration checkout and report any mismatch.

For each objective give the worktree, branch and tip, pending changes, owner, approval boundary, last matching check and next available step. Label unknown ownership. After restart or compaction compare tested inputs, environment and candidate with current state. Mark stale or incomplete proof and name the check to repeat. Reuse a complete matching receipt. Where tasks overlap compare their combined diff and the evidence for that result. If no combined candidate exists, identify the overlap and integration owner. Never start a worker, merge or rerun a gate here.

For existing CI distinguish missing, unavailable, pending and completed checks on the exact branch and SHA. Preserve the documented publication route. Never infer production from a branch name or trigger a job.

## Installation diagnostics

Resolve the actual installed engine or the verified source/runtime receipt.
Use its read-only `diagnose` operation with explicit project target and current
working directory. From a verified source or extracted runtime root:

```bash
python3 templates/scripts/rpi-distribution.py diagnose --help
```

Use `--target` for the actual project root, `--cwd` for this pane's working
directory and `--source` for the verified package/source root. The standalone
`templates/scripts/rpi-diagnostics.py` supports the same diagnostic arguments.
Installed direct engines may live under `.rpi/scripts/`; inspect their actual
receipt and dependencies rather than inventing a cache path.

Report these distinctions from the structured result:

- Expected native skill roots/package versus filesystem candidates and supplied
  native discovery, distinguishing plugin metadata from observed loading. Include duplicates, legacy aliases, missing resources and drift.
- Codex's selected global and root-to-cwd instruction files, configured fallback
  names and byte limit; count complete file bytes including managed markers.
  Report the managed root's 8 KiB budget separately from the whole chain. The
  32 KiB default is an unverified assumption when actual configuration is unknown.
- Claude's ancestor instruction candidates, imports, cycles and missing/depth-
  limited/external imports. Surface native-setting and rule-loading limitations;
  a filesystem graph is not proof of the active session's loaded context.
- Requested model/effort and source versus session-bound observed identity,
  including evidence source/client version. Unavailable remains unavailable.
- Hooks configured, native-reported trust and observed execution as separate
  facts. An enabled untrusted hook is not enforcement. A changed or missing hash
  prevents an observed claim. Absent telemetry is unobserved, not zero violations.
- Actual Git state, documented topology and available verification prerequisites.
- `project_overlays` reports each file without its text. Read `details` for every harness. `present` confirms a header match only. For `stale` review the changed procedure or authority. For `review` reconcile identities, drift and unknown or mixed declarations. For `unavailable` verify the native installation. For `inert` inspect the missing overlay section. For `invalid` report the reason. Preserve owner files. Offer `header_line` only after review when diagnosis supplies it. A zero count cannot rule out overrides.

`--global-instruction` accepts repeated `claude=PATH` or `codex=PATH` selections;
otherwise the diagnostic inspects conventional configured native homes. A supplied
`--max-instruction-bytes` describes the effective limit the caller identified;
the flag alone does not verify native provenance. Never truncate instructions,
raise limits automatically or rewrite the owner's global profile/statusline.
A root-started task must obtain essential obligations from the root instructions;
do not depend on a nested file loading before the task reaches that directory.

`--native-observation` accepts a captured JSON envelope with `source`, `target`,
`cwd`, `session_id`, timezone-qualified `observed_at` and `clients`. Only fresh,
bound observations are considered. Each client may supply `version`, native
`skill_roots`/`skills`, `hooks`, and a session-bound `model_observation` envelope.
Hook records distinguish native `currentHash`/`trustStatus` from an actual
invocation's `observed_hash`; `source_sha256` binds the captured source bytes.
The helper filters fields but cannot authenticate a caller's capture. Supplied
native evidence is never an approval receipt. Do not read credentials or print
full settings, command bodies, private instructions or raw events.

Local scheduling remains the default. Native goals, advisor modes, dynamic
workflows, cloud routines and Agent Teams are optional owner-selected capabilities;
status never installs or activates them. Report limitations and concrete next
steps without starting unrelated work.
