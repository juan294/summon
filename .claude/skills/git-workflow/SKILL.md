---
name: "git-workflow"
description: "Check branches, empty repositories, conflicts, worktree ownership, integration and safe publication before Git changes or cleanup."
---

# Git workflow

## Check the actual target

Bind each call to the verified absolute worktree with `git -C "$worktree"` or the tool's working directory. Compare repository, branch and base with the assignment. A missing upstream is normal on a local working branch.

If `git rev-parse --verify --quiet 'HEAD^{commit}'` fails, check `git symbolic-ref -q HEAD` and `git show-ref --verify --quiet "$ref"` for that full ref. In a new repository an absent branch ref means the first commit is pending. Skip `git log` and `git diff HEAD` there. Investigate detached, unreadable or damaged refs separately.

The coordinator stages and commits shared work. An assigned isolated worker may commit its own local changes. Stage only reviewed files with `git -C "$worktree" --literal-pathspecs add -- "$owned_file"`. Inspect the entire staged diff for unrelated edits. Before every commit compare the actual branch with the assigned short name. Stop on mismatch or detached HEAD.

```bash
actual=$(git -C "$worktree" branch --show-current) || exit $?
[ -n "$actual" ] || exit 1
[ "$actual" = "$expected" ] || exit 1
git -C "$worktree" commit -m "$message"
```

## Resolve conflicts locally

Commit intended changes and preserve unrelated edits before pulling. Never run `git pull --rebase` through a dirty tree. Fetch the intended remote and inspect its integration tip before final integration. Reconcile moved refs locally and repeat invalidated checks.

For unmerged files inspect `git status` and `git ls-files -u`. Check the actual stages before choosing `git checkout --ours -- "$file"` or `git checkout --theirs -- "$file"`. During rebase, ours is the rebased history so far and theirs is the commit being replayed. Combine edits when both matter. Preserve untracked collisions at a verified unique recovery path before retrying. Use `git rebase --abort` only for an owned rebase after preserving work.

## Verify worktree cleanup

Read `git worktree list --porcelain -z` as bytes. Fields end in NUL. An empty field ends a record. Preserve spaces and newlines in paths. Match the exact path, HEAD and full `refs/heads/` name against the task's ownership record. Verify the integration worktree and ref separately. Retain the primary checkout, active, foreign, locked, detached or ambiguous worktrees.

Inspect these results separately with a NUL-aware reader. Resolve `task_tip` and `integration_tip` with `git -C "$repo" rev-parse --verify "refs/heads/$branch^{commit}"` for each verified local branch. A same-named tag cannot supply this proof. Stop on any failed inspection.

```bash
git -C "$worktree" status --porcelain=v1 -z --untracked-files=all || exit $?
git -C "$worktree" ls-files -v -z || exit $?
git -C "$worktree" ls-files --others --ignored --exclude-standard -z || exit $?
git -C "$repo" merge-base --is-ancestor "$task_tip" "$integration_tip"
```

- Preserve source, plans, handoffs, untracked files and ignored evidence outside the disposable tree. Verify the copies. A clean status alone cannot approve removal. In `ls-files -v`, a lowercase marker or `S` indicates an index flag that can hide edits. Preserve the worktree and inspect flagged paths before cleanup.
- Ancestry exit 0 proves inclusion. Exit 1 requires investigation. Other failures leave integration unknown. For a squash, including another session's merge, require an explicit link between the task range and integrated commit, compare the affected content and verify the integrated behavior. Keep the original branch. Preserve the worktree too if any evidence is uncertain.
- Follow `.rpi/rules/resource-lifecycle.md`. Finish owned disposable services or record a verified resource handoff. Keep required workdirs and ownership records. Never restore the primary database identity while the stack is allocated without a verified handoff.

Only after authorization, ownership, preservation, resource checks and integration pass, recheck refs and users. From the integration checkout remove only the named task worktree with `git -C "$repo" worktree remove "$worktree"`. Recheck the branch tip before `git -C "$repo" branch -d -- "$branch"` for an ordinary integrated branch. On refusal stop and report what remains and why. Never force cleanup or delete unrelated or remote branches.

## Publication boundary

One coordinator integrates locally. Run applicable tests, coverage, typechecks, lint, build and deployment preflight before publication. Keep working branches local. Never publish feature, temporary or remediation PRs. A required release PR needs authorization.

Inspect the actual destination, protections, required reviews and workflow and deployment triggers before the single authorized integration push. Never create Vercel Previews. Stop on a Preview trigger unless a documented non-destructive bypass applies. Production needs separate explicit authority. Inspect every expected result on the pushed SHA. Diagnose failures locally from existing logs without reruns or repeat pushes.

Use `rpi-release` for authorized publication. Verify all prerequisites and the exact target before pushing a named tag, for example `git push --no-follow-tags origin "refs/tags/$tag"` on a verified origin. Never use `git push --tags`.
