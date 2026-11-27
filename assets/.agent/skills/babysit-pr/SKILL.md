---
name: babysit-pr
description: Use when the user wants to babysit, monitor, or watch a PR through CI checks and review comments, address confirmed findings, or track PR readiness.
author: J StaR Films / Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 2.0.0
---

# Babysit PR

Monitor a pull request through CI, review bots, and human feedback, fix real in-scope findings, and report readiness clearly.

This skill works on its own. When available, pair it with [`leaving-pr-comments`](../git-github-tools/leaving-pr-comments/SKILL.md) for replies posted on the user's behalf, [`file-pr`](../git-github-tools/file-pr/SKILL.md) for creating or updating PR descriptions, [`modernize`](../git-github-tools/modernize/SKILL.md) for stale PR evaluation, and [`git-worktree`](../git-github-tools/git-worktree/SKILL.md) when checkout isolation is needed. For a requested private HTML PR report, use [`html-private-pages`](../tailscale/html-private-pages/SKILL.md) when available; otherwise ask whether Markdown is acceptable.

Do not merge, deploy, migrate, or mutate production without explicit authorization. If merging to the default branch triggers a production deploy, treat that as part of the permission check.

## Waiting and watchers

Never write a custom watcher, polling loop, or `sleep` loop. Use one watcher per PR: `watch_pull_request` in T3 Code / Takomi Code, or [`scripts/pr-wait`](scripts/pr-wait) everywhere else. Never run both on the same PR because every watcher on a GitHub account shares one rate limit.

### In T3 Code / Takomi Code: `watch_pull_request`

Handle existing checks and comments first. Then call `watch_pull_request` and end your turn. T3 Code / Takomi Code wakes you when a check fails, required checks pass, someone comments or reviews, or the branch conflicts.

- **Only the owning thread watches the PR.** Delegated child tasks (reviewers, Sol rounds, any `delegate_task` child) never call `watch_pull_request`. Do not watch PRs you are not working on.
- **A wake is news, not a merge decision.** Check the live head and merge gate yourself.
- **Unwatch before handoff or a question.** A watched thread stays active and out of the user's inbox. Call `unwatch_pull_request` before stopping as ready, blocked, or waiting on the user. A merge or close ends the watch automatically.
- **Handle rate-limit stops cleanly.** "Stopped watching, could not read it" usually means GitHub's GraphQL quota is exhausted. Run `gh api rate_limit --jq .resources.graphql` before watching again. If `remaining` is near 0, wait for `reset` with one background command, then resume. Never retry in a tight loop.

### Outside T3 Code / Takomi Code: `scripts/pr-wait`

Run `python3 <abs-path-to-skill>/scripts/pr-wait` (or `python` on Windows):

```bash
python <skill-dir>/scripts/pr-wait <pr> [--repo owner/name] [--until ready|green|any-change]
```

It prints one line per real event and exits `0` when the `--until` condition is met or the PR merges, `1` when action is needed (failed required check, conflict, unresolved threads, closed PR, `BEHIND`), and `2` on bad input or an existing watcher lock.

- `ready` (default): required checks green, Greptile or Macroscope reviewed the head, and no unresolved threads.
- `green`: required checks green only. Use when the repo does not run Greptile or Macroscope.
- `any-change`: exit on the first event.

Start `pr-wait` again after each push, after handling exit `1`, and after a resume. It persists state so events between restarts are not lost. If it reports another PID already watches the PR, do not start a second one.

With either watcher, end your turn silently when an event needs no action. Never post or say "still waiting".

## GitHub access and rate limits

Use the runtime's PR tools when available; otherwise use `gh`. Check `gh auth status`, then inspect PR state with `gh pr view <number> --json number,url,baseRefName,headRefName,headRefOid,isDraft,mergeable,mergeStateStatus,reviews,comments,statusCheckRollup` and `gh pr checks <number>`. Fetch review threads and replies via GraphQL with pagination when needed; issue comments, review threads, and check runs are separate channels.

`gh pr create`, `gh pr view`, and `gh pr checks` spend GraphQL quota. When GraphQL is exhausted, fall back to REST, which has a separate limit:

- PR details: `gh api repos/<owner>/<repo>/pulls/<n>`
- Check runs: `gh api repos/<owner>/<repo>/commits/<sha>/check-runs`

If GitHub access is unavailable, stop and report what you could not verify.

## Establish the PR state

Record:

- PR number and URL, base branch, head branch, and exact head SHA
- Draft or open state, mergeability, and `mergeStateStatus`
- Required checks vs advisory bot checks vs deploy previews
- Submitted reviews, inline review threads, issue comments, and unresolved thread count

Confirm which commit each reviewer and check inspected. Never treat an older check run or review as valid for the current head.

Before editing, check `git status --short`, the current branch, and the remote PR head. Work on the PR branch without overwriting another person's or agent's changes; use a worktree when isolation is needed.

## Triage and fix findings

Act only on checks and comments relevant to the current head, while tracking older unresolved threads so real blockers are not dropped. Leave resolved historical threads alone.

Verify every bot finding against the current source before changing code:

- If the repo has `.macroscope/check-run-agents/*.md`, read those rules before replying to a Macroscope finding.
- CodeRabbit is advisory. Fix genuine bugs it catches, but never wait for it or hold a merge for it.
- Distinguish real CI failures from infrastructure flakes.

Give each relevant root comment one status:

- Confirmed blocker
- Confirmed non-blocking defect
- Already fixed
- False positive
- Optional suggestion
- Out of scope
- Needs user decision

A review comment is a recommendation, not an automatic task. Fix confirmed, necessary in-scope failures: regressions, correctness or security defects, data-loss or tenant-isolation risks, explicit requirement violations, and required checks broken by this PR. Diagnose first, make the narrowest fix, verify it locally, push, and recheck on the new head.

Keep the PR at the size the goal requires. Review loops tend to bloat diffs one small request at a time. Prefer fixes that delete or narrow code. Decline unnecessary tests, speculative guards, extra compatibility shims, and style nits with a written reason.

If a finding is genuinely worthwhile but non-blocking and out of scope for this PR, search for an existing issue. Unless the user says otherwise, file one concise, redacted issue with impact, evidence, and a link to the PR comment instead of expanding the PR. Do not file style nits, duplicates, or false positives.

If a fix requires an unapproved design choice, expanded scope, or risky external action, stop and ask the user.

## Review round discipline

Default review rhythm:

1. One implementation pass
2. One consolidated review pass
3. One consolidated correction pass
4. One final verification pass

Do not keep soliciting broad criticism until none remains. Continue past the default only for confirmed in-scope blockers or failing required checks.

## Reply to and resolve threads

Post replies to the matching review thread, never as a top-level PR comment substitute. Use [`leaving-pr-comments`](../git-github-tools/leaving-pr-comments/SKILL.md) for every reply posted on the user's behalf.

Give one clear disposition:

- Fixed in `<commit>` and how
- Already handled in `<commit>`
- Rejected with concrete code or framework reasoning
- Deferred as non-blocking, with an issue link or reason one could not be filed
- Waiting for user decision

Confirm the reply posted before resolving the thread. Leave threads awaiting a user decision open. Skip filler replies on praise or acknowledgements.

When using `gh` directly outside T3 Code / Takomi Code:

```bash
# Reply to a review thread
gh api graphql -f query='
  mutation($threadId: ID!, $body: String!) {
    addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $threadId, body: $body}) {
      comment { id url }
    }
  }
' -f threadId='<thread-id>' -f body='<reply>'

# Resolve the thread after confirming the reply succeeded
gh api graphql -f query='
  mutation($threadId: ID!) {
    resolvePullRequestReviewThread(input: {threadId: $threadId}) {
      thread { isResolved }
    }
  }
' -f threadId='<thread-id>'
```

## Branch currency, commits, and merge policy

Watch for changes to the base branch while monitoring. `pr-wait` reports when new base commits touch PR files and when the PR becomes `BEHIND` or `DIRTY`. `watch_pull_request` reports conflicts only, so check for `BEHIND` yourself before calling the PR ready.

Follow the repository's documented Git and merge policy (`AGENTS.md`, GitHub allowed merge methods, and recent merged PRs):

- Never stage broadly (`git add .` / `git add -A`) or include another agent's work; inspect staged diffs before committing.
- Never amend pushed history or force-push on repos that forbid rebasing. On no-rebase repos, use merge commits to integrate base updates (and request authorization if integration was not authorized).
- On repos that use rebase workflows, update rebased branches only with `--force-with-lease` against the previously observed remote head when rebasing is authorized.
- If an overlapping PR makes this one obsolete, stop monitoring, report it, and ask before closing unless closure was authorized.

Right before an authorized merge, run `git fetch` and recheck the live PR. Never merge when `BEHIND` or `DIRTY`, or when base commits landed since the last green run touch this PR's files. Update the branch, push, and wait for green again. Pass the verified live head SHA (`expectedHeadSha`) to the merge tool when supported.

## Conditional platform guidance

Apply these sections only when the repository actually uses these platforms. Do not force them on projects that do not.

### When the repo uses Vercel previews

- Confirm real Vercel application checks on the current PR head, not only `Vercel Preview Comments`.
- Do not call a Vercel app preview-ready based only on local builds; verify required preview checks passed on the settled head and open relevant routes when runtime testing is possible.
- If the repo documents a `[skip vercel]` policy for intermediate commits, follow it and push a final non-skipped commit when settled. If the repo does not use `[skip vercel]` and review iterations are burning preview builds, do not add it unasked; mention it as an optional tip in your completion report.

### When the repo uses Convex with frontend apps

If a PR changes Convex contracts and frontend callers:

1. Confirm rolling compatibility.
2. Sequence deployment so Convex schema and functions deploy and register before frontend apps.
3. Verify read-only production behavior after authorized rollout.
4. If merging the default branch auto-deploys frontend apps, flag that ordering before merging.

## Report readiness separately

Use these exact distinctions instead of a vague "PR is ready" claim:

- **Code-ready**: focused tests, lint, and typechecks passed locally.
- **Review-ready**: confirmed blockers are fixed and relevant review feedback has a disposition.
- **Preview-ready**: required preview builds passed on the settled head (when applicable).
- **Runtime-ready**: affected applications worked together against the real backend or runtime path.
- **Release-ready**: deployment order, migrations, authorization, and production checks are settled.

## Completion report

At the end of monitoring or handoff, report:

- PR link, base and current head commit, and open, blocked, or merged status
- Confirmed findings fixed (with commits) and any remaining blockers
- Checks and tests actually run and their status on the current head (calling out failed, blank, stale, skipped, or pending checks)
- Comment dispositions, unanswered comments, and unresolved thread count
- Deferred issue links (or why an issue was not filed)
- Readiness using the separate labels above, plus any optional workflow tips (such as `[skip vercel]` if relevant)
- Merge, deploy, or migration actions taken, approvals still needed, and remaining risks

Never claim a check passed or a release completed unless you verified it directly.
