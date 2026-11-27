---
name: council
description: Use when the user says "council" to run a three-provider flagship model review panel with /10 scores and iterative rounds.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Council

Bring in three flagship models from three different providers for parallel review or high-stakes feedback, and loop until all delegates are satisfied (or until the user's explicit cap is reached).

## Pre-audit cleanup

Before summoning council, address outstanding PR comments, fix known bugs, and run relevant checks. Give council the updated implementation instead of deferring known fixes until reviews come back. Skip fixes only when the user plans to discard the current implementation and explore new directions.

## Pick and dispatch delegates

Select one flagship model from each of three different providers at high reasoning effort. If the user's instructions or `AGENTS.md` name specific council members, use those. Otherwise pick the latest flagship model from each provider (for example Claude Opus, GPT Sol, and Gemini Pro).

In T3 Code / Takomi Code, call `orchestrator_capabilities` once to resolve the models, then launch one `delegate_task` per model in parallel. Elsewhere, use the runtime's subagent tools. If three providers cannot be reached or a named member is unavailable, report the gap instead of silently substituting.

Give each delegate the user's request and relevant context. For review or feedback, keep every delegate strictly read-only and forbid nested subagents.

## Triage without waiting idle

As each delegate finishes, verify its findings against the actual code right away and plan what to fix while the remaining delegates still run. Never edit scoped files while any delegate is still reading the same checkout.

If the user marked a delegate as non-blocking, do not wait for it; treat a late result as advisory feedback and omit its score from the table.

## Scoring and rounds

For code reviews, ask every delegate for a score out of 10 along with concrete findings. Count each full review pass as one round. A fresh review after fixes starts the next round.

If you agree with valid findings, apply the smallest clean fixes, rerun checks, and request a fresh round. Continue until all blocking delegates are satisfied, unless the user explicitly sets a round cap. Push back on scope creep every round; repeated reviews must not bloat the PR.

## Reporting results

If the work has an open pull request, edit the PR description to include this table before the model and runtime attribution line at the bottom (do not post a separate comment for this):

```markdown
## Council review

Rounds: 2

| Delegate | Round 1 | Round 2 |
| --- | --- | --- |
| Claude Opus | 7/10 | 9/10 |
| GPT Sol | 8/10 | 10/10 |
| Gemini Pro | 7/10 | 9/10 |
```

If a delegate provides no score, write `no score`. Never invent a score. If there is no PR, include the same table in your final reply along with summarized findings, disagreements, and recommended next steps.
