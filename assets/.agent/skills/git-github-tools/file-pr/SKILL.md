---
name: file-pr
description: Use when the user asks to file, open, create, or update a pull request with a concise problem-first description and proof summary.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# File PR

Open or update a concise pull request that leads with the problem it solves rather than an inventory of changed files.

## Before filing

1. Check whether an open PR already exists for this branch. If one does, update it instead of creating a duplicate.
2. Inspect the local diff against the base branch (typically `origin/main` or the repo default) to confirm every hunk belongs to the user's goal.
3. Check the repository's PR template, draft convention, and commit/title conventions by inspecting `.github/PULL_REQUEST_TEMPLATE*` and recent merged PRs.

## Writing the title

PR titles often become the final commit message on the default branch. Follow the repo's convention and prefer a short, human-readable title explaining why the change matters:

- Bad: `perf(server): negotiate permessage-deflate on the websocket`
- Good: `perf(server): cut websocket frame size by 70%+ with gzipping`

## Writing the body

Open with a plain explanation of the problem based on the user's prompt, then briefly explain the fix and include one short line stating how you proved the change. Skip file-by-file change inventories.

- Bad: `Removed implicit workspace carry-over from every "new thread" entry point (cmd+n / cmd+shift+o, sidebar buttons, command palette). Deleted buildContextualThreadOptions and startNewThreadInProjectFromContext.`
- Good: `My "new worktree" default was ignored when starting new threads on existing worktrees. Now your configured default always applies. Verified with unit tests and a live thread-creation check.`

End the body with the verified public model name and runtime that created the change, for example `Created with <model> in <runtime>.` Include subagent models that wrote code. Use the identity the runtime reports; if model identity is unavailable, name the runtime without guessing.

## Privacy check and submission

Before submitting, scan the title, description, quoted logs, and attachments for secrets, tokens, internal URLs, and private details.

Open a real PR rather than a draft so CI and review bots run, unless the user or repository conventions explicitly request a draft.

Use the runtime's PR creation tool (`pull_request_create` in T3 Code / Takomi Code) when available, or `gh pr create`. If `gh pr create` fails due to an exhausted GraphQL rate limit, fall back to REST:

```bash
gh api repos/<owner>/<repo>/pulls -f title="..." -f head="..." -f base="..." -F body=@<body-file>
```

If the user also asked to monitor or babysit the PR, continue directly with [`babysit-pr`](../../babysit-pr/SKILL.md).

Do not post an extra top-level follow-up comment unless the user's request needs one. When a comment is needed, format it with [`leaving-pr-comments`](../leaving-pr-comments/SKILL.md).
