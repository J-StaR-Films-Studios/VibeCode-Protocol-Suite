# T3 run accounting

Use this after the completion gate. This is a private audit of existing evidence. The collector reads a manifest, optional Pi journals and optional cached prices. It never contacts providers or reads a thread by itself.

## Collect exact runs

1. Get the parent thread and environment IDs from T3. Page `t3_thread_list` with `includeSubagents: true`. Include only verified descendants with an unbroken parent chain. Record any environment or page you could not inspect in `coverageWarnings`.
2. Call `t3_thread_read` with `view: "activity"`, `runLimit: 50` or the supported maximum, and a small activity page. Keep `thread.runCount` and `recentRuns` metadata, including `turnTokenUsage`, status, model, `executedModel`, provider instance and timestamps. Do this for the parent as well as each descendant. Where the runtime supports more run receipts, page them and merge by run ID. `earlierPosition` currently pages activity, not older usage runs. If `runCount` exceeds the returned unique runs, do not substitute a thread total. Record the missing coverage and use older exact receipts if available.
3. For a persistent worker, identify the individual run from a delegation result, message/run link or another exact receipt connecting it to this task. Record a short evidence citation and the environment, thread and run IDs. Include only that run. Preserve a link even if the run's usage is unavailable. A shared descendant must also be treated as linked-only. Dates and titles can help locate evidence but do not prove ownership.
4. Keep Pi journal bindings only when the session and run match by provenance. Inspect candidate headers and run metadata, not unrelated message bodies. Use an absolute native path from that host. `PI_SESSION_FILE` for a new audit session is not the previous task's journal. A path on another OS or environment is not a readable local journal unless it was provided through an authorized local copy. Do not copy entire journals into the report.

When codemode is available, this reads a single verified owner and returns metadata without transcript bodies:

```js
const environmentId = '<verified-environment-id>';
const threadId = '<verified-thread-id>';
const response = await tools.mcp__t3_code__t3_thread_read({
  environmentId, threadId, view: 'activity', limit: 1, runLimit: 50, maxCharsPerItem: 1,
});
const result = response.structuredContent;
if (response.isError || result?.thread.threadId !== threadId) throw new Error('Run history unavailable for this owner');
return { environmentId, threadId, parentThreadId: result.thread.parentThreadId,
  runCount: result.thread.runCount, runs: result.recentRuns };
```

For shared workers, select only IDs supported by attribution receipts before returning or saving the metadata.

## Manifest and command

Use `schemaVersion: 2` with `parent`, `children` and optional `linkedRuns`. Each owner has `environmentId`, `threadId`, `runCount` and `runs`; descendants include `parentThreadId` and, when different, `parentEnvironmentId`. Use `sharedWorker: true` for a descendant whose work needs per-run links. A thread in `linkedRuns` is always linked-only even if it is also a descendant. Use `truncated: true` when a returned history is known to be incomplete.

Example with synthetic IDs, no private content:

```json
{
  "schemaVersion": 2,
  "parent": {"environmentId":"env-1","threadId":"root","runCount":1,"runs":[{"runId":"run-1","status":"completed","providerInstanceId":"takomi","model":"openai/example","requestedAt":"2026-01-01T10:00:00Z","startedAt":"2026-01-01T10:00:01Z","completedAt":"2026-01-01T10:00:30Z"}]},
  "children": [],
  "linkedRuns": [{"environmentId":"env-2","threadId":"shared","runId":"run-9","evidence":"Dispatch receipt ABC links this run to the task","run":null}],
  "completedDeliverables": {"count":1,"evidence":"Accepted change and matching verification receipt"}
}
```

Attach a linked worker's returned run as `linkedRuns[].run`. Only the exact linked ID can be counted. On a run, an optional `piJournal` takes `sessionFile`, `sessionId` and an `evidence` citation binding the journal to that run. For a custom Pi provider instance, set `providerKind: "pi"` on the run only after verifying its runtime driver. The same journal may cover distinct non-overlapping run intervals in the same thread. An ambiguous match is not added. Leave `completedDeliverables` out unless the count is verified. Record a retry with `retryOfRunId` from the same thread and `retryEvidence`; record a known quota or rate limit with `failureKind` set to `quota` or `rate_limit` and `failureEvidence`. Use short citations, not raw errors, prompts or user data.

```sh
node "<skill-directory>/scripts/collect.cjs" \
  --parent-thread "<parent-thread-id>" --expected-children "<verified-count>" \
  --manifest "<report-dir>/manifest.json" --out "<report-dir>" \
  --start "<ISO-time>" --cutoff "<invoking-message-ISO-time>"
```

A whole run must fit inside the window; a run crossing a boundary stays unallocated. Fully outside runs are excluded. The invocation at the cutoff is excluded. Partial records with usable in-window counters can contribute known usage without claiming full coverage. The legacy Pi-only command still accepts `--parent` or `PI_SESSION_FILE` with the original manifest shape.

## Interpret the report

- Use one source per run. A verified Pi slice provides logged estimate and compaction detail, otherwise use the T3 main-agent record when available. Do not add a thread total, nested ledger aggregate, or `otherUsage` to its constituent runs. Unattributed native subagent or compaction usage remains a coverage gap.
- Standard-rate estimates use T3's local `usage-model-rates.json` cache. Set `--rates <absolute-path>` or `TASK_DEBRIEF_RATES` for an explicit cache. Otherwise the collector checks `T3CODE_HOME` or default T3/Takomi homes under the OS home directory. If several caches match, select one explicitly. Do not download, rewrite, or copy the cache as part of the audit.
- T3's normalized input includes cache reads and writes; output includes reasoning. Price each token once. For example, the verified Gemini effort alias `gemini-4-neon-high` uses `document['gemini/gemini-4-neon']`. Mixed models without a verified allocation and missing counters or rates stay unpriced rather than borrowing a different model's rate. Where no separate write rate is published the baseline uses input pricing, as T3 does. Rates are standard estimates, not context-tier, speed-tier or all-in pricing.
- Read `usage.json` and `usage.md` before quoting totals. Distinguish the Pi logged estimate, provider-reported cost, standard rate estimates, and the unknown remainder. Do not convert other currencies without separate evidence. Report dollars from unrounded subtotals. Keep provider instance IDs separate; labels do not identify or prove a paid subscription.
- Carry supported account/model splits, quota and retry coverage, comparable cache savings and unit denominators into `debrief.md` and the inline visual. Cost per completed deliverable uses the verified count and is only a known subtotal when coverage is partial. A missing counter or price is not zero. No result here proves the subscription invoice.
