---
description: Supabase migration safety -- local testing, GRANTs, fallback logging, health checks
paths:
  - supabase/**
  - "**/*.sql"
  - "**/migrations/**"
---

# Supabase Rules

## Before migration tests

1. Read `.rpi/rules/resource-lifecycle.md` and the project contract. Record the owner, disposable scope, authorized finish and teardown before allocation. Verify the local Docker daemon, workdir and unique effective Supabase `project_id`. An inherited ID or unknown owner blocks startup and reset. Preserve shared and recovery data.
2. Use the documented lifecycle. After `supabase start` capture actual identities. Recheck ownership, mounts, consumers and holds before any destructive action. Only a verified task-owned disposable stack can undergo `supabase db reset --local`. Verify the local endpoint with `supabase status` without logging secrets.
3. Finish on success, error or interruption. Recheck identities and verify disposal separately from tests. Ordinary stop can leave volumes. Never use `stop --no-backup` as a cleanup fallback. Preserve retained resources, workdir and receipt with an owner and next action.

Local evidence cannot prove remote parity. Keep `supabase db push` separate. Inspect the target and obtain explicit authority before remote changes.

## Access and health

- Declare intended access per table. Test SQL grants separately from RLS row visibility. Exercise the application's real caller as anonymous, owner and nonowner. Verify service access separately. Include denied writes. A privileged read alone cannot prove RLS.
- Preserve intentional public data and private overrides. Check inherited and existing grants plus global and schema defaults for the creating role. Test denial on a future private table. Never grant anonymous access broadly to repair a failed read.
- Log safe fallbacks at ERROR with `[TABLE_FALLBACK]`. Check primary table access through the actual role and report `degraded` when it fails. Verify recovery after access returns.

See the `supabase` skill for the migration and role checks.
