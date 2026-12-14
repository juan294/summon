# Read the release state

Keep one list of obligations from the actual trigger graph, protections and project procedure. For each transition record the producer, prerequisites, repository, expected event, workflow ID, full ref, commit, deadline and next owner. Include required checks outside Actions. Compare the live target and existing activity before starting competing work. If the required release PR has no producer, report the missing handoff immediately. Waiting cannot create it.

## Inspect GitHub Actions

Verify the host, read access and target first. Check `gh api --help` for pagination support. In Bash set `repo` to the canonical owner/name, `sha` to the full lowercase event commit and `skill` to the directory containing this skill. Pass each expected `WORKFLOW_ID:EVENT:HEAD_REF` as a separate positional argument, for example `set -- '10:push:main' '21:push:main'`. Derive these independently of the response. Group requests by commit. Check PR head and merge commits separately when required.

```bash
pages=$(gh api --paginate --slurp "repos/$repo/actions/runs?head_sha=$sha&per_page=100") &&
printf '%s\n' "$pages" | python3 "$skill/scripts/rpi-runs.py" "$repo" "$sha" "$@"
```

A failed request leaves the state unknown. The offline reader exits 2 for invalid inputs or an inconsistent inventory, 1 for a missing or unsuccessful match and 0 for successful returned matches. Check the service result cap, truncation and access before using any result. If necessary partition by workflow and time and reconcile the complete inventory. Do not treat a successful query or an empty result as release evidence.

The reader compares the short head ref. Duplicate keys leave the result unknown. If two obligations share one key, separate them with the full source and event evidence before evaluating either. Verify ref type, source repository, tag target, PR identity, check suite and required jobs separately. Names can be absent or repeated. Inspect earlier attempts separately and preserve each outcome, URL and log. A later success cannot erase an earlier failure. Confirm supersession against the actual replacement and project policy. Verify required provider checks independently.

## Decide the next read

- With complete discovery and no match, trace the missing event back to its producer, trigger filters and prerequisites. Give the responsible owner the repository, commit, expected event, URL if available and failure. Leave routing changes to its owner.
- With progress, record the active job, last log change and deadline. Justify one next observation within that deadline. With no progress, inspect existing logs, queue, runner availability and dependencies before extending any wait.
- On failure, skip or cancellation, withhold the dependent operation. Separate a cancelled local tool from a hosted cancellation. Check concurrency and supersession evidence before classifying it. Use `rpi-fix-ci` for local repair. Never trigger a rerun or repush to diagnose.
- When every obligation passes, recheck candidate, target, prerequisites and permission for the next operation. If identity changes, discard stale evidence and rebuild the affected inventory. Resume only missing authorized effects.
