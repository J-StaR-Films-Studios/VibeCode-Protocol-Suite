---
name: takeover
description: Use when the user asks to take over an existing PR, local branch, uncommitted WIP, or another agent's thread while preserving original contributor credit.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Takeover

Take ownership of finishing an in-progress PR, local branch, uncommitted work-in-progress, or another agent's thread while preserving original contributors' credit. Never defend a broken design just because someone else or another agent already wrote it.

## 1. Ground yourself in the real state

Read the full source context: the PR, branch history, linked issues, review comments, prior agent thread, and the user's latest corrections. Resolve the handoff to the actual repository code, current head commit, and any uncommitted or untracked changes (`git status --short`).

Treat handoff summaries and prior agent claims as context, never as proof.

## 2. Choose the branch strategy and preserve credit

- **Replacement PR**: import the original commits onto a fresh branch and layer your fixes as separate commits on top.
- **In-place or stacked continuation**: honor an explicit request to continue directly on the existing branch or stack on top of it.
- **Local WIP or prior agent thread (no PR yet)**: keep existing commits and uncommitted changes intact, check whether uncommitted hunks belong to the goal, and organize clean commits without discarding or overwriting unrelated user work.

Never overwrite unrelated work or mutate someone else's PR without authorization.

Preserve Git authorship and existing `Co-authored-by` trailers. Credit original contributors in the PR description and link the source PR or branch when one exists. If the PR will be squashed, preserve verified human author and `Co-authored-by` trailers in the merge commit too (use verified Git identities, never guessed emails). Model attribution is never a substitute for human contributor credit.

## 3. Modernize, simplify, and verify independently

When continuing a PR or older branch, run [`modernize`](../modernize/SKILL.md) to evaluate it against the latest base branch and current architecture. Rework what is required to finish the original goal without expanding into unrelated features. Simplify overly complex inherited code without dropping intended behavior.

If continuing an external PR, recheck the source PR before finishing in case the author pushed improvements while you worked.

Independently reproduce the original bug or test the real end-to-end user workflow following repository guidance. Green mocked tests alone do not prove the user experience works. Explicitly state anything that remains unverified.

## 4. Ship cleanly

When the request includes opening or updating a PR, use [`file-pr`](../file-pr/SKILL.md), then continue with [`babysit-pr`](../../babysit-pr/SKILL.md) rather than stopping at creation. Format any PR comments with [`leaving-pr-comments`](../leaving-pr-comments/SKILL.md). Never merge or close the original PR unless explicitly authorized.

Report: what you inherited, what you changed or simplified, how you verified it, how contributor credit was preserved, and any open decision.
