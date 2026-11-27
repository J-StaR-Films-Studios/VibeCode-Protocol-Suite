---
name: full-stop
description: Use when the user explicitly instructs "full stop" to run unattended end-to-end delivery through proof, review, PR filing, and babysitting without merging the PR.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Full Stop

Run the same unattended workflow as [`full-send`](../full-send/SKILL.md), but stop with the PR verified, open, and ready for the user to merge. Never merge it.

Trigger this only on an explicit "full stop" workflow instruction from the user, not on a casual closing "Full stop." used for rhetorical emphasis.

Read [`full-send`](../full-send/SKILL.md) and follow its proof rules, testing permission, [`sol-loop`](../sol-loop/SKILL.md) review, PR filing step (using [`file-pr`](../../git-github-tools/file-pr/SKILL.md) when installed or full-send's inline fallback on Core-only installs), and [`babysit-pr`](../../babysit-pr/SKILL.md) steps. An explicit "full stop" request authorizes that work without a separate "full send" request, including full-send's testing permission. Its merge permission does not apply. The overrides below take precedence.

## No merging

- Follow the repository's Git policy for commits, pushes, and branch updates (merge commits on no-rebase repos; rebase with `--force-with-lease` only on rebase repos where history rewrite on this task branch is allowed).
- Never merge, enable auto-merge, enter a merge queue, push to the default branch, bypass branch protection, or delegate any of those actions.
- Check for existing auto-merge or merge-queue enrollment before work starts, and check again before each push. Disable auto-merge and remove the PR from any merge queue, and report those changes. If you lack permission to prevent automatic merging, stop and report the blocker before proceeding.

## Stop at the merge gate

Use full-send's merge gate as your readiness check, replacing its merge step with a handoff. Proof and review must cover the final diff; reverify behavior changes and meaningful conflict resolutions before handoff.

Run `git fetch` and inspect the live PR head, base, checks, reviews, and mergeability. Confirm the PR is open, not a draft (unless requested), and not set to merge automatically. If someone else already merged it, report that instead.

Classify the final state clearly:

- **Ready to merge**: every merge-gate check passes on the live head. Leave the PR open and unmerged.
- **Waiting for required approval**: only human review approval remains. Confirm that is the real blocker.
- **Blocked**: state what prevents readiness, what you tried, and what decision or action is needed, following full-send's interactive question rules.

In T3 Code / Takomi Code, call `unwatch_pull_request` before handing off or asking a question. Report the PR link, final head SHA, readiness verdict, observed proof, reviewer outcome, decisions made, and remaining risks. Explicitly confirm that the PR remains open and unmerged.
