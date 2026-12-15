---
name: "github-cli"
description: "gh CLI patterns, JSON field discovery, PR check interpretation, label management, merge settings verification, CodeQL/GHAS gating."
---

# GitHub CLI

Confirm host, account and repository. Use `gh repo list` and `gh issue list --search` to discover candidates, then verify the actual repository, branch and issue or PR number. A limited search cannot establish absence. Check each subcommand's `--help` for supported fields. Keep working branches local. A read grants no permission to mutate a target.

## PR checks

For each existing PR, confirm its current head and the required checks for that event. Inspect `gh pr checks --help` before using `gh pr checks "$number" --repo "$repo" --json name,state,bucket,workflow`. Preserve the exit status and output.

- Exit 8 means pending. For exit 1 distinguish a failed check from an invocation or access error. Inspect `pass`, `fail`, `pending`, `skipping` and `cancel` by workflow. A check called `review` can be required.
- Reconcile the complete inventory with the current candidate before reporting success. Missing, skipped, cancelled or inaccessible requirements remain open. A PR check cannot stand in for a required push or tag run. See the [CLI manual](https://cli.github.com/manual/gh_pr_checks).

## Labels

Use the verified `repo` and exact requested `label`. Check `gh api --help` for `--paginate --slurp`. Read every page. This Bash example only reports the lookup.

```bash
pages=$(gh api --paginate --slurp "repos/$repo/labels?per_page=100") &&
jq -er --arg label "$label" '
  if type != "array" or length == 0 or any(.[]; type != "array")
     or any(.[][]; (.name | type) != "string" or .name == "")
     or $label == "" then error("invalid label inventory or request")
  elif any(.[][]; .name == $label) then "present"
  elif any(.[][]; (.name | ascii_downcase) == ($label | ascii_downcase)) then "case conflict"
  else "absent" end' <<<"$pages"
```

Reuse an exact match. Resolve spelling or case conflicts before proceeding. Check non-ASCII case variants separately. Failed, truncated or incomplete discovery means unknown. Stop dependent actions and recover the missing pages or access. Only confirmed absence and explicit authorization permit creation. Read back the label before use. Process authorized issues sequentially and check what already exists before resuming after an error.

## Rule 43. Projects (classic)

For `GraphQL: Projects (classic) is being deprecated in favor of the new Projects experience, see: https://github.blog/changelog/2024-05-23-sunset-notice-projects-classic/. (repository.issue.projectCards)` or `(repository.pullRequest.projectCards)`, keep the exact failure.

1. Record `gh --version`, command, endpoint, field and response without credentials. Inspect the affected command's help, for example `gh issue view --help`. A listed field cannot establish server support or prove an upgrade will help.
2. On the same permitted target and identity, compare the failed projection with a read requesting only required fields. For example, use `gh issue view "$number" --repo "$repo" --json number,title` if those are sufficient. Never retry a mutation to diagnose it.
3. A field-specific error with a working narrow read isolates the unsupported field. If the read omits required data, name the gap and leave it open. Check access errors against permissions and policy. Check an unavailable endpoint separately. Record unknowns where the response cannot distinguish them.
4. Only verified client incompatibility justifies proposing a compatible update for owner approval. Do not install an upgrade during diagnosis. Confirm recovery with the original required read.

## PR, merge and release authority

Create or edit PRs only in an authorized release workflow for completed work. Before `gh pr create`, inspect all pages for the exact head repository, head branch and base, including closed or merged work. Reuse an existing PR and edit only when authorized. Never duplicate a PR on an uncertain result.

Before `gh pr merge` inspect `gh api "repos/$repo" --jq '{allow_squash_merge,allow_merge_commit,allow_rebase_merge}'`, branch protections, current SHA and deployment effects. Use only a permitted method. For an authorized release verify the named tag's target and existing release first. `gh release create` uses `--verify-tag` and `--notes`. Reserve `--body` for PRs and issues.

## Code scanning

Check repository visibility, enabled security product and caller permissions before adding CodeQL or another scanner.

```bash
gh api "repos/$repo" --jq '{visibility, security_and_analysis}'
gh api --include "repos/$repo/code-scanning/alerts"
```

Inspect each status and response. Success proves this caller can read the endpoint. A 403 can reflect permissions, policy, rate limits or disabled code security. A 404 can hide a private resource. Verify eligibility for public repositories or GitHub Code Security on eligible private or internal repositories. Read existing alerts within scope. Enabling a paid product or triggering a scan requires explicit approval. See [GitHub's code-scanning API](https://docs.github.com/en/rest/code-scanning/code-scanning).
