---
name: sol-loop
description: Use when the user says "sol loop" or wants an implementer-driven local cross-model review loop with GPT Sol before or after filing a PR.
author: Theo Browne (t3dotgg/tstack)
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Sol Loop

Iterative cross-model review workflow for tightening a change before (or after) filing a pull request. The coding agent dispatches GPT Sol (by default) as a read-only reviewer, fixes real bugs with the smallest diff, pushes back on bloat, and loops until both agents agree or the budget ends.

Make the smallest valid change to resolve real findings. Fight scope creep and push back on incorrect or out-of-scope feedback with evidence.

## Reviewer selection

Default to the latest GPT Sol model resolved dynamically via `orchestrator_capabilities` (never hardcode a model ID). If the user explicitly names a different reviewer model or sets a default in `AGENTS.md`, use that model instead.

If the target reviewer model is unavailable in the current runtime, report the blocker and ask the user which model to use rather than silently substituting.

## Budget

- Default: 3 rounds total. Round 1 reviews the full scoped change. Later rounds inspect only changed code and open findings.
- Extend to 5 rounds for security, permissions, auth, data loss, or state/concurrency while a `blocker` or `should` finding stays open with evidence.
- If the user explicitly asks to keep going until no real issues remain (or sets a different round count), follow the user's limit instead of the default cap.
- Stop early if a round returns only `nit` items. Declined nits and comment, doc, or format-only edits do not need another round.
- One reviewer at a time. The reviewer must not start subagents or extra reviewers.
- Keep a finding ledger across rounds: stable ID (`S1`, `S2`), severity, outcome, and token usage if exposed (never guess usage).

## 1. Establish scope

Run `git status --short`. Never stash, discard, or include unrelated changes. Limit review to the change paths if they separate cleanly; otherwise stop and ask.

Find the base commit after `git fetch origin` (when a remote exists):

- **PR**: `gh pr view <n> --json baseRefName,headRefOid`. Check out the branch only if clean. Confirm `HEAD` matches the PR head or is ahead only by this change. Base is `git merge-base HEAD origin/<baseRefName>`.
- **Local branch**: `git merge-base HEAD origin/<default-branch>`. With no remote, use the base ref the user names.
- **Uncommitted / staged / single commit**: use `HEAD` for uncommitted changes, `--cached` for staged changes, or `<sha>^..<sha>` for one commit.

The scoped change covers base to working tree in those paths, plus relevant untracked files (`git ls-files --others --exclude-standard`). Keep one diff command across all rounds. State intent and out-of-scope boundaries in 1 to 2 sentences. Run covering checks before sending; never send code your change breaks. Note missing or pre-failing checks in the brief.

## 2. Dispatch reviewer

In T3 Code / Takomi Code, call `orchestrator_capabilities` once, resolve the reviewer model, and start each round with `delegate_task` (`role: "review"`, `mode: "async"`). Save `taskId` and use a fresh `clientRequestId` per round. Treat `childThreadId` as history storage, not a follow-up send target. Never use `t3_thread_send`, `create_threads`, or `t3_thread_launch` for review rounds.

Outside T3 Code / Takomi Code, use the runtime's subagent tool configured for the reviewer model and keep its ID.

Do not edit scoped files while a review round runs. Wait for completion; do not poll or launch a second reviewer. A timeout, error, or empty reply is never approval. On failure, cancel the task, confirm it stopped, and restart with the ledger.

Round 1 brief (T3 Code / Takomi Code delegates start with no thread history):

```text
Review only. Do not edit, commit, push, comment on PRs, or start subagents.
Repo: <abs path> Base: <sha> Intent: <intent> Out of scope: <scope> Checks: <results>
See: git diff <base> [-- <paths>]; git status --short (read untracked files too).
Read surrounding code and callers. Find concrete bugs in correctness, security,
permissions, error handling, concurrency, data integrity, broken callers, or
mismatch with intent. Skip style unless it hides a bug. Hold to the smallest
change; flag code, tests, or guards the intent does not need. Other paths, rare
cases, small perf, or extra compatibility are nits. Zero findings is valid.
blocker = intended case wrong or critical defect.
should = real bug callers will hit within intent.
nit = everything else.
Reply:
VERDICT: APPROVE or CHANGES
S1 [blocker|should|nit] <file>:<line> <claim>. Fix: <suggestion> (stable IDs)
```

## 3. Triage and answer findings

Verify every finding and its severity against the actual code yourself. Another path, rare edge case, or tiny performance cost is a `nit` regardless of the label assigned.

- **Agree**: apply the smallest fix. Prefer deleting or narrowing code over adding a new lock, cache, helper, or option. Fix the case that happened. Add one focused test that fails without the fix when intent calls for it.
- **Disagree**: explain why with concrete evidence (`file:line`, test, or command output).
- **Out of scope or nit**: decline in one line and list as a follow-up.

Update the ledger. Rerun checks and run `git diff --shortstat <base>`. If review grew the diff unnecessarily, trim it before the next round. Never agree just to end the loop.

## 4. Next round

Run another round only if budget remains and at least one `blocker` or `should` stays open, behavior code changed, or approval does not cover the current behavior diff.

Start a fresh `delegate_task` in T3 Code / Takomi Code (or follow up the saved native subagent ID outside T3 Code / Takomi Code). Pass the Round 1 brief, the full ledger (`fixed:` / `disagree:` / `declined:` with evidence), the same base diff command, and the diff since the last round. Instruct the reviewer to check open IDs and changed code only, marking each old ID `resolved` or `still open: <reason>`.

## 5. Stop and ship

- **Agreed**: `VERDICT: APPROVE` covers the current behavior diff, no `blocker` or `should` remains open, and you have no unresolved concern.
- **Stuck**: an item remains disputed after two replies or the round budget ends. Present both sides in 2 to 3 lines each so the user can decide. Budget exhaustion is never approval.

Do not push during the loop. Push after agreement only when the user asked to push, ship, or update the PR (or inside `full-send` / `full-stop`). When updating a PR description after agreement, add above the model line:

`Reviewed with sol-loop: <N> rounds with <model>. Sol verdict: approved.`

Include `on <effort>` only if verified.

Report: rounds run, reviewer model, what review changed, diff size before and after, fixed and declined findings with reasons, usage if exposed (otherwise state unavailable), and whether changes were pushed.
