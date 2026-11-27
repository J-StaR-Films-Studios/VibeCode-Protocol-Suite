---
name: git-github-tools
description: Use when reviewing a local Git branch or working-tree diff ('branch-review'), resolving merge conflicts ('resolving-merge-conflicts'), triaging issues/PRs ('issue-pr-triage' AGENT-BRIEF.md), managing worktrees, GitHub ops, fixing PR comments, or setting up Git branch workflows, environment isolation, secrets, CI, and release workflows ('git-environments').
author: J StaR Films / Matt Pocock
coauthored: J StaR Films / Takomi
version: 2.1.0
---

# Git & GitHub Tools Suite

Operations for local branch review, git workflow management, merge conflict reconciliation, issue/PR triage state machines, and isolated worktrees.

## Sub-Skills

| Sub-Skill | Purpose | Path |
|---|---|---|
| **`branch-review`** | Read-only local Git branch and working-tree bug review with same-conversation re-review loop | [`branch-review/SKILL.md`](branch-review/SKILL.md) |
| **`resolving-merge-conflicts`** | 3-step intent reconciliation for in-progress git merge/rebase conflicts | [`resolving-merge-conflicts/SKILL.md`](resolving-merge-conflicts/SKILL.md) |
| **`issue-pr-triage`** | State machine for issues and external PRs; writes durable `AGENT-BRIEF.md` contracts | [`issue-pr-triage/SKILL.md`](issue-pr-triage/SKILL.md) |
| **`git-worktree`** | Creating and managing isolated git worktrees for parallel agent development | [`git-worktree/SKILL.md`](git-worktree/SKILL.md) |
| **`git-environments`** | Plan and set up branch workflows, isolated environments, secrets, CI, and human/agent collaboration after approval | [`git-environments/SKILL.md`](git-environments/SKILL.md) |
| **`github-ops`** | Managing GitHub issues, PRs, milestones, and labels | [`github-ops/SKILL.md`](github-ops/SKILL.md) |
| **`pr-comment-fix`** | Automated resolution of PR review feedback and comments | [`pr-comment-fix/SKILL.md`](pr-comment-fix/SKILL.md) |
