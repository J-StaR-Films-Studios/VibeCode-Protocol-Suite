---
name: full-send
description: Use when the user explicitly says "full send" and wants unattended end-to-end delivery from the current state through proof, review, PR filing, babysitting, and merge.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Full Send

When the user explicitly requests "full send", they are not watching this thread. Your updates and final message go unread until after you stop. You own the work from its current state to a merged PR.

If the user did not explicitly request "full send" in a clear instruction, do not assume full autonomy.

## Permissions granted

An explicit "full send" grants permission to:

- Proceed on reversible work without asking "should I do X?" Choose sensible defaults, act, and record each decision in the final report.
- Run the test methods Proof needs without asking first.
- Update the PR branch according to the repository's Git policy (merge commits on no-rebase repos, or rebase with `--force-with-lease` only on repos that use rebase workflows).
- Merge the named PR once every item in the merge gate passes through normal branch protection.

It does not grant permission to delete production data, touch production outside normal CI, bypass branch protection (`--admin`), close an existing PR, force-push a shared or protected branch, or ignore a repo rule that forbids rebasing. If merging to the default branch triggers an automatic production deploy, treat that as part of the permission boundary and ask unless the user already authorized shipping to production.

## Testing permission

A "full send" request overrides ask-first or leave-testing-to-the-user notes in project files for this task. That covers running a dev server, browser automation, simulators or devices, screenshots, and visual verification. Use the method that gives direct proof and record it in the report.

Rules that specify *how* to test (exact command, fixture, or check) still apply. This permission never bypasses a runtime or OS approval prompt.

## Steps

1. **Finish the change.** Resolve the target base branch first: if an open PR already exists for this task, use its live target base branch and work on its existing head branch (check it out cleanly or use a worktree for it rather than creating a new duplicate branch). Otherwise use the explicitly requested base or the repository default branch, and create a feature branch off it if you are currently on a protected or base branch. Solve the user's goal with the smallest valid diff. Fix the case that happened, not every hypothetical case.
2. **Prove it.** Collect direct proof for every change in the diff (see Proof below).
3. **Run [`sol-loop`](../sol-loop/SKILL.md).** Review and refine the diff with a cross-model reviewer before filing or updating the PR.
4. **File or update the PR.** Update against the live PR's target base branch first (use the repository default branch only when creating a new PR without an explicit target), following the repository's Git policy (merge commit on no-rebase repos, or rebase on rebase repos). If [`file-pr`](../../git-github-tools/file-pr/SKILL.md) is installed, follow it. On a Core-only install without `git-github-tools`, file or update the PR directly: check for an existing PR on the branch, follow repo title and template conventions, open with a short problem-first summary plus one line stating how you proved the change, scan title/body/attachments for secrets, open a real PR (unless draft is requested) using `pull_request_create`, `gh pr create`, or REST fallback on GraphQL rate limits, and end with `Created with <model> in <runtime>.`
5. **Babysit the PR** with [`babysit-pr`](../../babysit-pr/SKILL.md). Fix real CI failures and confirmed review findings. Collect proof for each fix before pushing.
6. **Merge** once every item in the merge gate passes on the exact live head.
7. **Report** in your final message: the PR link, merge commit SHA, exact proof observed, checks run, and every decision you made for the user.

Stay active from step 1 through step 7. If you end your turn while checks or bots are pending without a watcher active, the work stalls because nobody will prompt you again. Use `watch_pull_request` in T3 Code / Takomi Code, or `pr-wait` from `babysit-pr` elsewhere. Call `unwatch_pull_request` before stopping early or asking a question.

## Proof

Proof is direct evidence you observed in this session, never a proxy, self-report, or "it compiles":

- Reproduce the original failure, apply the fix, and observe the same reproduction pass.
- Run the repository checks CI runs (typecheck, lint, tests).
- Add one focused test that fails without the fix when the behavior lacks coverage and the repo has a test setup.
- Script deterministic checks when practical so a reviewer can rerun them.
- For UI or runtime behavior, run the app and exercise the real user path. Green mocked tests alone do not prove the user experience works. Attach screenshots when they help and upload tools exist.
- When verifying subagent work, inspect the actual diff and runtime output rather than trusting the subagent's summary.

If you cannot prove a change, you do not have full confidence. Ask the user.

## Merge gate

Every condition below must be true on the exact live head commit:

- Direct proof covers every change in the diff.
- All required CI checks are green on the current head.
- Gating review bots finished on the current head, and every finding is fixed or dismissed with written reasoning.
- No human review still requests changes.
- `git fetch` confirms the branch is up to date with the PR's target base branch, GitHub reports it mergeable (not `BEHIND` or `DIRTY`), and no commits on that target base branch since the last green run touch this PR's files.
- Merging into the target base branch does not violate an unauthorized production-deploy boundary.

Merge with the method the repository uses (check allowed merge methods and recent merged PRs). Pass the verified live head SHA (`expectedHeadSha`) to the merge tool when supported. If the repo uses a merge queue or auto-merge, stay until GitHub reports the PR merged. Never use `--admin` or bypass branch protection. You may ignore automated "needs human review" labels only when branch protection does not require human approval and you have full confidence in your proof.

## Asking the user

A normal chat question goes unseen and makes the thread look finished. To ask the user something, call the runtime's interactive question tool (`ask_question`, `AskUserQuestion`, or `request_user_input`) so the thread clearly shows it is waiting. Include the PR link, what blocks you, and concrete options with your recommendation first.

Ask only when you are genuinely blocked:

- You cannot prove the change.
- The merge gate cannot pass and you cannot fix it yourself.
- The next step requires permissions outside this grant (production data deletion, unauthorized production deploy, changes outside the repo, closing a PR, or rewriting history on a no-rebase repo).
- The goal is ambiguous in a way that materially changes the result.
- Another PR makes this one obsolete.

Decide everything else yourself using sensible defaults and list those decisions in the final report. If no interactive question tool is available or it returns no answer, leave the PR open and unmerged and start your final message with the question.
