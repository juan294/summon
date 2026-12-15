---
name: "deployment-safety"
description: "Production deployment rules, rollback-first recovery, dependency batching, CI cost awareness, framework upgrade verification, fallback observability, and GitHub repo settings standardization."
---

# Deployment Safety

## Confirm the target and effects

Read the actual topology. `main` may be canonical source, production or both. Treat merging or pushing to a production branch as deploying. Confirm repository, branch, candidate, version, environment, operation, authority and recovery before acting. A dependency cleanup request grants no release authority. Keep push, tag, release, registry and production permissions distinct.

Count expected CI runs and deployments, including indirect workflows and report publication. Check existing activity and logs first. Confirm the need, cost, authority and way to verify each external action. Leave CI routing and cadence with their designated owner. Never change triggers, settings or permissions to get past a blocked release.

Keep working branches and worktrees local. Run applicable tests, coverage, typechecks, lint, build and deployment preflight sequentially and preserve every exit. Resolve failures, integrate locally and verify the integrated candidate. Recheck protections, reviews, target and triggers immediately before the single authorized integration push. Never publish experimental PRs or create Vercel Previews. If a push would create a Preview, stop and use only a documented, non-destructive bypass.

Check each expected result against the published identity. Record partial outcomes and inspect existing logs. Never repeat successful effects. If a deployed check requires prior promotion, record the outstanding check and require explicit authority for the prerequisite. Stop on circular dependencies.

## Dependency and framework changes

Inspect dependency PRs read-only. Batch reviewed updates on one local task branch based on the documented integration branch. Verify the combined changes and follow the normal release path. Never merge dependency PRs individually, push to their branches, request hosted rebases or create a batch PR for debugging. Closing or commenting requires authorization.

For framework upgrades, test local packaging, startup and a representative request in addition to the build. Run platform preflight and inspect existing configuration and logs. Record any untested hosted behavior in the release review.

## Production incident recovery

Restore service first under the project's explicitly authorized incident procedure. Verify the exact last known-good artifact and target before rollback. Confirm it can read current data and handle writes after migrations. An earlier binary or backup alone cannot prove compatibility. If compatibility, target or rollback authority is uncertain, withhold restoration and give the incident owner the gap and safest available recovery option.

Verify recovery on the authorized target. Investigate with existing logs and local reproductions. Never promote a broken build to collect logs or deploy to diagnose. Verify the fix locally and obtain explicit authority for production publication.

## Make fallback visible

Use a fallback only if serving the default is safe. Have health and consumers read the same active configuration. For example, with serialized refreshes, report degraded health until a remote load succeeds.

```js
let active
async function refreshConfig() {
  try {
    active = { value: await loadFromRemote(), degraded: false }
  } catch {
    active = { value: DEFAULT_CONFIG, degraded: true }
    logger.error('[CONFIG_FALLBACK] using default config')
    metrics.increment('fallback.config_default')
  }
}
app.get('/health', () => ({
  status: active?.degraded === false ? 'healthy' : 'degraded'
}))
```

Wire the metric to an alert. Test the returned configuration, error log, health transition, alert signal and recovery.

## Repository settings

Read current settings and compare with project policy. For explicitly authorized standardization, enable squash and auto-merge, disable merge commits and rebase merges, and delete merged branches automatically only where permanent integration branches are protected. Enable Dependabot alerts and security update PRs and restrict Production to protected branches within authorization. Read back the resulting settings.

Preserve permanent integration branches. If squash history obscures local integration, retain the source branch and document equivalent content. Never default to force deletion or enable remote compute during local implementation.
