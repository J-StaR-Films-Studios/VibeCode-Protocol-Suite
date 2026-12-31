const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { collect, journal, parseDate } = require('./collect.cjs');
const { loadRates, ratesFor, normalize, estimate, money, tokens } = require('./runtime-rates.cjs');
const { reportUsage } = require('./runtime-report.cjs');

const identity = (...parts) => JSON.stringify(parts);
const text = value => typeof value === 'string' && value.trim().length > 0;
const threadKey = value => identity(value.environmentId, value.threadId);
const runKey = value => identity(value.environmentId, value.threadId, value.runId);

function scopeRuns(manifest, parentId, warnings) {
  const parent = manifest.parent;
  if (!text(parent?.environmentId) || !text(parentId) || parent.threadId !== parentId) throw new Error('Parent environment and --parent-thread must match the manifest');
  const root = threadKey(parent);
  const owners = new Map([[root, parent]]);
  for (const child of manifest.children) {
    if (!text(child.environmentId) || !text(child.threadId) || !text(child.parentThreadId) || child.relationshipToParent === 'fork') throw new Error('Each descendant needs a verified parent chain, not a fork');
    const key = threadKey(child);
    if (owners.has(key)) throw new Error(`Duplicate owned thread: ${key}`);
    owners.set(key, child);
  }
  for (const [key, child] of owners) {
    const seen = new Set([key]);
    let next = child;
    while (next !== parent) {
      const key = identity(next.parentEnvironmentId ?? next.environmentId, next.parentThreadId);
      if (seen.has(key) || !owners.has(key)) throw new Error(`Unowned descendant or cycle: ${threadKey(child)}`);
      seen.add(key);
      next = owners.get(key);
    }
  }
  const runs = new Map();
  function insert(owner, run, scope, evidence = null) {
    if (!text(run?.runId)) throw new Error('Every run needs its exact runtime runId');
    const { environmentId, threadId } = owner;
    const row = { environmentId, threadId, runId: run.runId, scope, evidence, run };
    const key = runKey(row);
    const previous = runs.get(key);
    if (!previous) runs.set(key, row);
    else if (!isDeepStrictEqual(previous.run, run)) previous.conflict = true;
  }
  const linkedThreads = new Set((manifest.linkedRuns ?? []).map(threadKey));
  if (linkedThreads.has(root)) throw new Error('The task parent cannot also be a linked worker');
  for (const [key, owner] of owners) {
    if (key !== root && (owner.sharedWorker || linkedThreads.has(key))) {
      if (!linkedThreads.has(key)) warnings.push(`No explicit run links for shared worker ${key}.`);
      continue;
    }
    const known = Array.isArray(owner.runs) ? new Set(owner.runs.map(run => run.runId)).size : 0;
    if (!Number.isSafeInteger(owner.runCount) || owner.runCount !== known || owner.truncated) {
      warnings.push(`Run history incomplete for ${key}: captured ${known} of ${owner.runCount ?? 'unknown'}.`);
    }
    for (const run of owner.runs ?? []) insert(owner, run, key === root ? 'parent' : 'descendant');
  }
  const missingLinks = new Set();
  for (const link of manifest.linkedRuns ?? []) {
    if (!text(link.environmentId) || !text(link.threadId) || !text(link.runId) || !text(link.evidence)) throw new Error('Linked runs need environmentId, threadId, runId and attribution evidence');
    if (!link.run) { missingLinks.add(runKey(link)); continue; }
    if (link.runId !== link.run.runId) throw new Error(`Linked run ID mismatch: ${runKey(link)}`);
    insert(link, link.run, 'linked', link.evidence);
  }
  for (const key of missingLinks) if (!runs.has(key)) warnings.push(`Linked run unavailable: ${key}.`);
  return [...runs.values()];
}

function inWindow(row, start, cutoff, warnings) {
  const requested = Date.parse(row.run.requestedAt);
  const started = Date.parse(row.run.startedAt);
  const ended = Date.parse(row.run.completedAt);
  const first = Number.isFinite(started) ? started : requested;
  if (first >= cutoff || (ended <= start && first < start)) return false;
  if (row.conflict) {
    row.block = 'Conflicting records for the same run ID';
  } else if (!Number.isFinite(first) || !Number.isFinite(ended) || first < start || ended > cutoff || ended < first) {
    row.block = 'Run interval is missing or crosses an audit boundary';
  }
  if (row.block) warnings.push(`${row.block}: ${runKey(row)}.`);
  row.started = started;
  row.ended = ended;
  return true;
}

function bindJournals(rows, warnings) {
  const files = new Map();
  const bySession = new Map();
  for (const row of rows) {
    const binding = row.run.piJournal;
    if (!binding || row.block) continue;
    try {
      const piRuntime = row.run.providerKind === 'pi' || /^(pi|takomi)(?:_\d+)?$/.test(row.run.providerInstanceId ?? '');
      if (!piRuntime || !text(binding.sessionId) || !text(binding.evidence) || !path.isAbsolute(binding.sessionFile ?? '') || !Number.isFinite(row.started)) throw new Error('Unverified Pi journal binding');
      const file = fs.realpathSync(binding.sessionFile);
      if (!files.has(file)) files.set(file, journal(file));
      const data = files.get(file);
      if (data.session.id !== binding.sessionId) throw new Error('Pi session ID mismatch');
      row.pi = { file, data };
      if (!bySession.has(binding.sessionId)) bySession.set(binding.sessionId, []);
      bySession.get(binding.sessionId).push(row);
    } catch (error) {
      warnings.push(`Pi journal not matched for ${runKey(row)}: ${error.code ?? error.message}.`);
    }
  }
  for (const bindings of bySession.values()) {
    bindings.sort((a, b) => a.started - b.started);
    let latestEnd = -Infinity;
    let overlaps = false;
    for (const row of bindings) {
      overlaps ||= row.started <= latestEnd;
      latestEnd = Math.max(latestEnd, row.ended);
    }
    if (overlaps || new Set(bindings.map(row => threadKey(row))).size > 1 || new Set(bindings.map(row => row.pi.file)).size > 1) {
      warnings.push(`Ambiguous Pi session attribution for ${bindings[0].pi.data.session.id}; using runtime records only.`);
      for (const row of bindings) delete row.pi;
    }
  }
}

function account(row, document, knownRuns, warnings) {
  const { run } = row;
  const live = run.turnTokenUsage;
  const models = Array.isArray(live?.models) ? [...new Set(live.models.filter(text))] : [];
  const details = {
    environmentId: row.environmentId, threadId: row.threadId, runId: row.runId, scope: row.scope, evidence: row.evidence,
    providerInstanceId: run.providerInstanceId ?? null, model: run.model ?? null, executedModel: run.executedModel ?? null,
    ordinal: run.ordinal ?? null, status: run.status ?? null,
    requestedAt: run.requestedAt ?? null, startedAt: run.startedAt ?? null, completedAt: run.completedAt ?? null,
    retryOfRunId: text(run.retryEvidence) && run.retryOfRunId !== row.runId && knownRuns.has(runKey({ ...row, runId: run.retryOfRunId })) ? run.retryOfRunId : null,
    retryEvidence: null, runtimeUsageStatus: live?.usageStatus ?? null, runtimeUsageScope: live?.usageScope ?? null, runtimeModels: models,
    failureKind: text(run.failureEvidence) && ['quota', 'rate_limit'].includes(run.failureKind) ? run.failureKind : null,
    failureEvidence: null,
    runElapsedMs: !row.block && Number.isFinite(row.started) ? row.ended - row.started : null,
    otherUsageNotAdded: live?.otherUsage ? { inputTokens: tokens(live.otherUsage.inputTokens), outputTokens: tokens(live.otherUsage.outputTokens) } : null,
    source: null, coverage: 'unavailable', reason: row.block ?? null, usage: null, cost: null, rate: null,
  };
  if (details.retryOfRunId) details.retryEvidence = run.retryEvidence;
  if (details.failureKind) details.failureEvidence = run.failureEvidence;
  if (row.block) return details;
  if (live?.hasSubagents || details.otherUsageNotAdded?.inputTokens > 0 || details.otherUsageNotAdded?.outputTokens > 0) {
    warnings.push(`Possible native child or aggregate usage for ${runKey(row)} was not added without independent attribution.`);
  }
  const native = live?.usageScope === 'main_agent' && ['complete', 'partial'].includes(live.usageStatus) && !live.localCommand ? normalize(live) : null;
  const pi = row.pi && collect(row.pi.data.entries, row.started, row.ended);
  const piUsable = pi?.first && !live?.localCommand;
  const piPartial = piUsable && Boolean(row.pi.data.incomplete || pi.usageWithoutCost || pi.missingUsageRecords || live?.usageStatus === 'partial' || !['completed'].includes(run.status));
  if (piUsable && (!piPartial || !native || live.usageStatus !== 'complete')) {
    const priced = pi.assistantResponses + pi.compactions > pi.usageWithoutCost;
    const piModels = Object.keys(pi.models);
    const rate = ratesFor(piModels.length === 1 ? piModels[0] : null, document);
    return { ...details, source: 'pi_journal', coverage: piPartial ? 'partial' : 'complete', rate,
      reason: piPartial ? 'Pi journal or run has incomplete coverage' : null,
      piSessionId: row.pi.data.session.id, piModels: pi.models,
      usage: { inputTokens: pi.input + pi.cacheRead + pi.cacheWrite, uncachedInputTokens: pi.input, outputTokens: pi.output, cachedInputTokens: pi.cacheRead, cacheCreationTokens: pi.cacheWrite, reasoningTokens: pi.reasoning, processedTokens: pi.totalTokens },
      cost: priced ? { kind: 'logged_estimate', amount: pi.cost, currency: 'USD' } : null };
  }
  if (live?.localCommand && live.usageScope === 'main_agent') return { ...details, source: 't3', coverage: 'local_command', reason: 'Local command, not model work' };
  const reported = money(live?.cost?.amount);
  const providerCost = live?.usageScope === 'main_agent' && ['complete', 'partial'].includes(live.usageStatus) && reported !== null && text(live.cost.currency)
    ? { kind: 'provider_reported', amount: reported, currency: live.cost.currency.trim().toUpperCase() } : null;
  if (!native && !providerCost) return { ...details, reason: 'No usable run-level model usage' };
  const rate = ratesFor(models.length === 1 ? models[0] : models.length > 1 ? null : run.executedModel || run.model, document);
  const rated = estimate(native, rate);
  const cost = providerCost ?? (rated === null ? null : { kind: 'rate_estimate', amount: rated, currency: 'USD' });
  const complete = live.usageStatus === 'complete' && native?.processedTokens != null;
  return {
    ...details, source: 't3', coverage: complete ? 'complete' : 'partial', reason: complete ? null : 'Partial run counters or provider coverage',
    usage: native, rate, cost,
    unpricedReason: cost ? null : !rate ? 'No rate for a verified single model' : 'Required counters or cache rates are missing',
  };
}

function run(args, manifest) {
  const start = parseDate(args.start, 'start');
  const cutoff = parseDate(args.cutoff, 'cutoff');
  if (start >= cutoff) throw new Error('Start must precede cutoff');
  const warnings = Array.isArray(manifest.coverageWarnings) ? manifest.coverageWarnings.filter(text) : [];
  const rows = scopeRuns(manifest, args['parent-thread'], warnings).filter(row => inWindow(row, start, cutoff, warnings));
  const journalWarnings = [];
  bindJournals(rows, journalWarnings);
  const ratesWarnings = [];
  const rates = loadRates(args.rates, ratesWarnings);
  const knownRuns = new Set(rows.filter(row => !row.block).map(runKey));
  const records = rows.map(row => account(row, rates.document, knownRuns, warnings));
  const report = reportUsage({ manifest, records, warnings, journalWarnings, ratesWarnings, ratesSource: rates.source, start, cutoff });
  const json = path.join(args.out, 'usage.json');
  const md = path.join(args.out, 'usage.md');
  if (fs.existsSync(json) || fs.existsSync(md)) throw new Error(`Refusing to overwrite an existing audit in ${args.out}`);
  fs.mkdirSync(args.out, { recursive: true, mode: 0o700 });
  fs.writeFileSync(json, JSON.stringify(report.data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  fs.writeFileSync(md, report.markdown, { flag: 'wx', mode: 0o600 });
  console.log(JSON.stringify({ directory: args.out, ...report.data.coverage, knownCombinedUsd: report.data.totals.knownCombinedUsd, warnings }));
}

module.exports = { run };
