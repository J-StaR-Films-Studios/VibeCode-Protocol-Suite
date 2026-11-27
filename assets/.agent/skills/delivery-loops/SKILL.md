---
name: delivery-loops
description: Use when the user explicitly requests "full send", "full stop", "sol loop", or "council" for unattended end-to-end PR delivery, iterative cross-model code review loops, or three-provider review panels.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Delivery Loops Suite

Autonomous delivery and cross-model review loops that take changes from local diff to a verified, merge-ready (or merged) pull request.

## Sub-Skills

| Sub-Skill | Trigger | Purpose | Path |
|---|---|---|---|
| **`full-send`** | Explicit `"full send"` | Unattended end-to-end delivery from current state through proof, review, PR filing, babysitting, and merge | [`full-send/SKILL.md`](full-send/SKILL.md) |
| **`full-stop`** | Explicit `"full stop"` | Same autonomous loop as `full-send`, stopping with the PR verified, open, and unmerged | [`full-stop/SKILL.md`](full-stop/SKILL.md) |
| **`sol-loop`** | `"sol loop"` | Implementer-driven local review loop with GPT Sol (default) to catch bugs and shrink diffs before or after PR creation | [`sol-loop/SKILL.md`](sol-loop/SKILL.md) |
| **`council`** | `"council"` | Three flagship models from three different providers reviewing in parallel with `/10` scores across rounds | [`council/SKILL.md`](council/SKILL.md) |

## Choosing the right review tool

- **`sol-loop`**: Everyday pre-PR loop where the coding agent dispatches GPT Sol, fixes real bugs, pushes back on bloat, and caps at 3 rounds (5 for high-risk areas).
- **[`code-review`](../code-review/SKILL.md)**: One-shot Standards and Fowler smells vs originating Spec check.
- **`council`**: Heavy three-provider panel for architectural or high-stakes changes.
- **[`branch-review`](../git-github-tools/branch-review/SKILL.md)**: Standalone read-only local review prompt without an automated fix loop.
