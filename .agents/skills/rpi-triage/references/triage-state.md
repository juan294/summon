# Durable triage checkpoints

Use Python 3.11+ and `scripts/rpi-triage-state.py` from the active installed skill. The helper manages local files only. It cannot verify inventory claims, resolve findings or authorize effects. Use the same absolute project root throughout. Keep the scan, draft and completion in a unique, ignored directory under `.rpi/local/`. Check paths for redirects before creating files.

## Scan before reading

Run `scan --root ROOT`. Save stdout as the original scan JSON. For explicit scope repeat `--report NAME` with Markdown names relative to `docs/agents/`. Do not edit the scan.

A full scan checks every `*-report.md` and existing prior record, including nonstandard names. Process every `selected` path. Report `issues` and `missing_retry` individually. Unknown or changed bytes, later timestamps and unresolved dispositions survive a scan-start checkpoint.

Only an automatic scan can skip `docs/agents/triage-report.md` as generated output. Its current bytes must match the verified `output_sha256` in v1 state with no pending retry on that input. Read its carried items every time. Review a legacy summary once before recording provenance. An explicit scan always selects the requested file. An independent writer's changed bytes are new input.

## Record outcomes

Create completion JSON from actual evidence. This example has full discovery and a separate failed report. Delivery is still pending.

```json
{
  "outcomes": {"quality-report.md": "failed"},
  "inventories": {
    "reports": "complete",
    "agent_failures": "complete",
    "code_scanning": "complete",
    "dependabot_alerts": "complete",
    "secret_scanning": "complete",
    "dependency_prs": "complete"
  },
  "reported": false
}
```

Record only selected paths as `processed`, `failed` or `unprocessed`. Omitted outcomes remain unprocessed. Each inventory is `complete`, `failed` or `unprocessed`. An inaccessible API or incomplete page is a gap. A complete inventory can contain unresolved findings.

## Write before staging

With full scope, six complete inventories, no discovery issues or missing retries and no failed or unprocessed summary input, write a fresh dated report even on a quiet run. Prepare a nonempty Markdown draft under `.rpi/local/`. Compute its exact lowercase SHA-256, for example with `shasum -a 256`, and add the 64 hex digits as `output_sha256` in completion JSON. Never derive this proof from whatever ended up at the destination.

Run `write --root ROOT --scan SCAN --completion COMPLETION --staged NAME`. Only NAME is relative to `.rpi/local/`. Pass absolute JSON paths. The helper verifies the draft, serializes cooperating writers, preserves the previous bytes in the returned local recovery path and rechecks the observed summary immediately before atomic replacement. Compare the returned digest with the intended digest. Keep recovery data private. Never touch the summary to refresh its age.

For explicit, partial or failed discovery, preserve the complete summary, its modification time and global marker. Report the scope and gaps separately. Skip `write` and omit `output_sha256`. Preserve unresolved inputs in the checkpoint.

## Checkpoint after delivery

After local integration, verification and presentation, set `reported` to true only for delivered results. Run `checkpoint --root ROOT --scan SCAN --completion COMPLETION`. Inspect `checkpoint_advanced`, `checkpoint_ns` and `retry`.

Under the same lock, checkpoint verifies the intended digest against the regular bound summary. It saves scanned inputs in `records` independently of the output digest. Older callers may omit the digest. Without proof a new summary remains eligible. Only complete full discovery and delivery advance the global checkpoint. The helper replaces `.rpi/local/triage-state.json` before setting `docs/agents/.last-triage` to scan start. A failed item stays eligible even after advancement.

Exit 2 means stop and inspect the named conflict. Preserve concurrent edits. Compare the state, marker, live report, draft and recovery copy. Restore or reconcile missing content and carried IDs before a fresh scan. Wait for the writer holding `.rpi/local/triage.lock`. Never delete a lock automatically. Establish that its owner stopped before authorized recovery. A recent report may precede a failed checkpoint. If marker update failed after state replacement, verify the reported state hash and boundary, repair the marker path and rescan from the saved state. Do not retry a stale scan or infer completion from file age.
