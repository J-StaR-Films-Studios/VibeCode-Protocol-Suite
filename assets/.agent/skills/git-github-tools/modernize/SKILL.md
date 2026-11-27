---
name: modernize
description: Use when asked to modernize, update, or rebase an old PR and evaluate whether it still belongs in the codebase before pushing.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Modernize

Modernize the idea, not just the branch. A clean merge or rebase does not prove an old PR still belongs in the product.

## Guardrails

- Pull the latest remote refs for the PR branch, base branch, and any related branch before starting.
- Treat existing worktree edits as user-owned. Use a disposable worktree when the active checkout is dirty or shared.
- Modernizing authorizes evaluating and updating the PR branch per repo Git policy. It never authorizes merging, closing, changing the base branch, or expanding scope.
- Check the repository's Git policy (`AGENTS.md` and recent history) before choosing rebase vs merge-commit updates. Never rewrite pushed history on a no-rebase repo without explicit permission. On rebase repos, push only with `--force-with-lease` pinned to the pre-rebase remote head SHA.
- Do not post a PR comment unless the user asked for one. Format any comment with [`leaving-pr-comments`](../leaving-pr-comments/SKILL.md).

## 1. Establish the PR's intent

Record the PR URL, state, base branch, head repository and branch, current head SHA, author, checks, and review state. Read the title, body, linked issues, commits, review threads, and full diff. State the smallest coherent goal the PR aimed to solve before judging its code.

Fetch the latest remote base and PR head. Use the PR's real base branch (often `main`), not a stale local ref. Record the merge base so you can inspect original PR work and subsequent base changes separately.

## 2. Inspect what changed on the base branch

Read commits and diffs added to the base branch since the PR diverged. Search merged and open PRs when titles, file paths, or behavior suggest a competing or superseding change.

Check beyond overlapping lines:

- Was the same user-facing problem already solved?
- Did APIs, types, schemas, dependencies, or architectural boundaries shift?
- Do both sides now own the same invariant or behavior?
- Was the target code deleted, moved, or intentionally simplified?
- Would landing this PR revive removed behavior or introduce two ways to do the same thing?
- Is the remaining benefit still worth the maintenance cost?

Never call a PR current just because Git reports zero text conflicts.

## 3. Choose a disposition before pushing

Pick one recommendation:

- **MODERNIZE**: the goal is still valid and the implementation still fits the architecture. Update the branch, resolve conflicts, verify checks, and push.
- **REWORK**: the goal is still valid, but a mechanical update would preserve the wrong design. Describe the smallest clean rewrite and stop before pushing unless the user also asked for rework.
- **CLOSE**: the PR is superseded, obsolete, directionally wrong, or not worth its cost. Cite concrete evidence and stop. Do not waste time updating an obsolete branch, and never close it without explicit permission.

Sunk effort is not a reason to keep an obsolete PR alive.

## 4. Update without losing intent (`MODERNIZE` only)

1. Start from a clean local branch or disposable worktree at the recorded PR head.
2. Integrate the freshly fetched base branch according to the repository's Git policy:
   - **Merge-commit repos (or no-rebase policy)**: run `git merge origin/<base>`.
   - **Rebase repos**: run `git rebase origin/<base>`.
3. Resolve conflicts using [`resolving-merge-conflicts`](../resolving-merge-conflicts/SKILL.md) so both the PR's intent and the base branch's newer invariants stay intact. If a conflict exposes a product or architecture disagreement, stop and reconsider the disposition instead of guessing.
4. Verify the final diff (use `git range-diff` after a rebase, or compare `git diff origin/<base>...HEAD` against the original PR diff after a merge) to confirm no intended behavior vanished and no already-landed behavior was undone.
5. Run focused repository checks for the touched area, separating real failures from pre-existing or infrastructure failures.
6. Push cleanly (`git push` after a merge update, or `git push --force-with-lease=<branch>:<observed-head-sha>` after a rebase). If the lease check fails, fetch and reassess rather than overwriting new remote commits.

Never merge the PR.

## Report

Lead with `MODERNIZE`, `REWORK`, or `CLOSE` and the reason. Then summarize:

- meaningful changes on the base branch since divergence
- conceptual conflicts found (or confirmation none were found)
- update and push outcome, if performed
- checks run and results
- remaining decision or next step, with a link to the PR

Separate observed facts from judgment and state what could not be verified.
