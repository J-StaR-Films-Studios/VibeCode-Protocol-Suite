---
name: task-debrief
description: Use when the user invokes a task debrief to verify completed work and audit owned runs, time, and model usage in a private report. Also use when the user separately approves specific follow-up fixes from a debrief.
author: J StaR Films
coauthored: J StaR Films / Takomi
version: 1.3.0
disable-model-invocation: true
---

# Task debrief

Run this only when explicitly invoked by the user (`/skill:task-debrief`, `/task-debrief`, or a direct request for a task debrief). Optional arguments may name a task or time range.

## Rules

- Keep the audit read-only except for authorized private report files under `~/.agents/task-audits/`.
- Report proposals at the end of the audit. Keep implementation in a separate thread or maintainer handoff after explicit approval.
- Do not spawn agents to audit agents by default.
- Never copy full transcripts, raw prompt dumps, personal records, or credential values into reports.
- On re-runs, use a new dated report directory or get explicit consent before replacing an existing report.

## 1. Completion gate (before any audit work)

Check your live `todo` list and Takomi board (if used) for items belonging to the audited task:

- Verify completed items against real deliverables and checks, not status labels alone. Report any relevant `pending`, `in_progress`, or `blocked` items.
- Do not confuse unrelated tasks with this task's unfinished work, silently mark items done, or treat deferred work as finished.
- Do not ask the user whether their to-do list is done; this is the agent's own completion check.
- If the task has unfinished work or its task state cannot be inspected, report that and stop before opening transcripts, collecting usage, or writing notes. Continue only if the user explicitly requested an interim audit, and label the report as interim.

Once the gate passes, set the audit window and report directory:

- Use the invoking user message timestamp as `--cutoff` so the audit does not count itself (if unavailable, state the chosen cutoff and its limitation).
- Use `PI_SESSION_FILE` from a Pi shell tool as the parent journal. If it spans multiple tasks, bound `--start` and `--cutoff` using user messages and completion; ask if ambiguous. An ephemeral session or missing journal means costs are unknown, not zero.
- Use the repo root (or working directory) name as `<project>` (add a short path hash if needed to disambiguate) and the task's thread ID or journal session ID as `<task-id>`. Create `~/.agents/task-audits/<project>/<task-id>/`.

## 2. Establish child ownership

- **In T3 Code / Takomi Code:** get the current thread ID via `t3_thread_list` and paginate `includeSubagents: true` across the project. Select only descendants with an unbroken `parentThreadId` chain to this thread (never match by similar title alone).
- Read the parent and owned children with `t3_thread_read` (`view: "activity"`). Use exact environment, thread and run IDs to include explicitly linked runs from persistent workers. See [T3 run accounting](references/runtime-usage.md) for run collection, caps, journal bindings and the mixed-provider manifest.
- Match each child to a local Pi journal by unique session name, creation time, and worktree/session provenance. Inspect candidate session headers only, not unrelated chat bodies. Leave ambiguous matches unmatched and disclose the gap.
- **Outside T3 Code / Takomi Code:** use explicit task/child IDs from local execution artifacts or user-supplied manifests, and report ownership as unverified. For Pi-only sessions with no thread metadata, ask for a child manifest or report only the verified parent rather than inventing an all-agent total.
- Treat a missing journal as missing Pi evidence; a verified T3 run can still provide usage. When no source covers a run, report unknown, not zero.

## 3. Calculate usage

On T3 Code, use the [mixed-provider manifest and command](references/runtime-usage.md#manifest-and-command) to combine T3 run receipts with verified Pi coverage and read-only rate lookup. Save the private `manifest.json` inside the report directory. Collect metadata, not transcript bodies.

For Pi-only usage, keep the original manifest shape with `children`, their exact thread and parent IDs, optional `sessionFile`, and available run records. Run the same collector with the original arguments:

```bash
node <skill-directory>/scripts/collect.cjs \
  --parent "$PI_SESSION_FILE" \
  --parent-thread <thread-id> \
  --expected-children <count> \
  --manifest <report-dir>/manifest.json \
  --out <report-dir> \
  --start <ISO-time> \
  --cutoff <ISO-time>
```

- Pass `--expected-children 0` with an empty manifest only when zero children is verified.
- Inspect `usage.json` and `usage.md` for ownership, source selection, timestamp bounds, and coverage warnings before quoting totals.
- Separate Pi logged estimates, provider-reported costs, rate estimates and the unknown remainder. Leave unpriced or ambiguous usage unknown.
- On a runtime without either source, use verified session records if available and state which coverage is missing.

## 4. Read the task's evidence

Inspect relevant user requests and corrections, task packets, child conclusions, test/release receipts, and real blockers (sample large logs and cite concrete messages, files, or dated events).

- Separate user-authored prompts from system notifications and compaction summaries.
- Evaluate what went well, where friction happened, what in the user's prompting helped or complicated the work, and what the agent should do differently.
- Attribute failures fairly and label hypotheses as hypotheses.
- Distinguish calendar duration, summed child run intervals (which overlap and include waits), active tool work, and billed compute.
- Treat Pi's `usage.cost` as a logged estimate, not an invoice; subscriptions, external reviewers, and infrastructure may sit outside it.

## 5. Write `debrief.md` and report

Save `debrief.md` in the same report directory with:

- Task scope, outcome, and any remaining work
- Evidence-backed wins and friction (keep facts and opinion separate)
- Prompting feedback
- Link to `usage.md`, coverage by provider instance and model, quota failures, known retries, and any priced cache savings or unit costs with their denominators
- Separate known cost sources, unknowns, and what the records cannot establish about subscription bills
- End with prioritized [improvement proposals](references/improvements.md#end-the-audit-with-proposals). Name the owner, evidence, exact scope and expected benefit.

In your chat reply, state where the report files live, the known estimate and its sources, and any missing coverage. For an explicit interim audit, list unfinished or unverifiable items and state that the task is not verified complete.

- **In T3 Code / Takomi Code:** when `html_preview` and `html_render` are available, render a concise inline summary with timing, owned runs, account/model coverage, the known and unknown cost split, and next steps. Include retries, cache savings and denominator labels when supported. Keep raw prompts and secrets out of the visual.

## Follow up only after approval

When the user separately approves fixes from a named debrief, open [post-debrief improvements](references/improvements.md). Recheck the approved targets and skip fixed parts. If verified work remains, launch a separate implementation thread in the owning workspace when authorized, not in the audit directory. Otherwise use an authorized maintainer handoff or return a draft. Link the result back to the audit without rewriting it.
