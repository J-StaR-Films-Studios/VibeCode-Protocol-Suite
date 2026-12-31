const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const at = seconds => new Date(Date.parse('2026-01-01T10:00:00Z') + seconds * 1000).toISOString();
const ledger = (inputTokens, cachedInputTokens, outputTokens, extra) => ({
  usageScope: 'main_agent', usageStatus: 'complete', hasSubagents: false,
  inputTokens, cachedInputTokens, cacheCreationTokens: 0, outputTokens, ...extra,
});
const turn = (runId, turnTokenUsage, extra) => ({
  runId, requestedAt: at(1), startedAt: at(2), completedAt: at(4), status: 'completed',
  providerInstanceId: 'antigravity', model: 'gemini-4-neon-high', turnTokenUsage, ...extra,
});
const rates = {
  fetchedAtMs: Date.parse(at(0)), document: {
    'gemini/gemini-4-neon': {
      input_cost_per_token: 3e-6, cache_read_input_token_cost: 0.15e-6,
      output_cost_per_token: 15e-6, source: 'https://example.test/fixture-pricing',
    },
    'anthropic/claude-example': {
      input_cost_per_token: 2e-6, output_cost_per_token: 5e-6,
      cache_read_input_token_cost: 0.2e-6, cache_creation_input_token_cost: 2.5e-6,
    },
  },
};
const owner = (threadId, runs, extra) => ({ environmentId: 'local', threadId, runCount: runs.length, runs, ...extra });
const root = (runs, extra) => ({ schemaVersion: 2, parent: owner('root', runs), children: [], ...extra });
const link = (run, extra) => ({ environmentId: 'remote', threadId: 'shared', runId: run.runId, run, evidence: 'fixture receipt', ...extra });
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'debrief rates space '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ratesFile = path.join(dir, 'rate cache.json');
  const manifestFile = path.join(dir, 'manifest.json');
  fs.writeFileSync(ratesFile, JSON.stringify(rates));
  let n = 0;
  return {
    dir, ratesFile, collect(manifest, { flags = ['--rates', ratesFile], env = {} } = {}) {
      fs.writeFileSync(manifestFile, JSON.stringify(manifest));
      const out = path.join(dir, `report-${n++}`);
      const result = spawnSync(process.execPath, [path.join(__dirname, 'collect.cjs'),
        '--parent-thread', 'root', '--expected-children', String(manifest.children.length), '--manifest', manifestFile,
        '--out', out, '--start', at(0), '--cutoff', at(20), ...flags], { encoding: 'utf8', env: { ...process.env, ...env } });
      if (result.status !== 0) return { status: result.status, stderr: result.stderr, out };
      return { status: result.status, json: JSON.parse(fs.readFileSync(path.join(out, 'usage.json'))), md: fs.readFileSync(path.join(out, 'usage.md'), 'utf8') };
    },
  };
}

function journalAt(dir, { id = 'pi-fixture', time = 3, cost = 95.2300954 } = {}) {
  const sessionFile = path.join(dir, 'journal with space.jsonl');
  fs.writeFileSync(sessionFile, [
    { type: 'session', id, timestamp: at(0) },
    { type: 'message', id: 'outside', timestamp: at(1), message: { role: 'assistant', usage: { cost: { total: 999 } } } },
    { type: 'message', id: 'inside', timestamp: at(time), message: { role: 'assistant', provider: 'openai', model: 'fixture', usage: { input: 90, cacheRead: 10, output: 5, totalTokens: 105, cost: { total: cost } } } },
  ].map(row => JSON.stringify(row)).join('\r\n') + '\r\n');
  return { sessionFile, sessionId: id, evidence: 'fixture session bound to the exact run' };
}

test('40 linked Gemini runs plus one Pi journal reproduce the unrounded mixed estimate', t => {
  const fixtureRun = fixture(t);
  const pi = turn('pi', ledger(100, 10, 5, { cost: { amount: 95.2300954, currency: 'USD' } }), { providerInstanceId: 'takomi', model: 'openai/fixture', piJournal: journalAt(fixtureRun.dir) });
  const share = (total, i) => Math.floor(total / 40) + Number(i < total % 40);
  const linkedRuns = Array.from({ length: 40 }, (_, i) => {
    const cached = share(328243855, i);
    const output = share(584302, i);
    return link(turn(`gem-${i}`, ledger(share(11048870, i) + cached, cached, output,
      { usageStatus: i < 4 ? 'partial' : 'complete', reasoningTokens: 20 }), {
      providerInstanceId: i % 2 ? 'antigravity' : 'antigravity_2', status: i < 4 ? 'failed' : 'completed',
      ...(i === 0 ? { failureKind: 'quota', failureEvidence: 'fixture quota receipt' } : {}),
      ...(i === 4 ? { retryOfRunId: 'gem-0', retryEvidence: 'fixture retry receipt' } : {}),
    }));
  });
  const result = fixtureRun.collect(root([pi], { linkedRuns: [...linkedRuns, linkedRuns[0]], completedDeliverables: { count: 2, evidence: 'fixture acceptance' } }));
  assert.equal(result.status, 0, result.stderr);
  const { json, md } = result;
  assert.equal(json.runs.length, 41);
  assert.equal(json.coverage.completeRuns, 37);
  assert.equal(json.coverage.partialRuns, 4);
  assert.equal(json.coverage.unknownRemainder, true);
  assert.equal(json.coverage.selectedPiRuns, 1);
  assert.equal(json.totals.loggedEstimateUsd, 95.2300954);
  assert.equal(Object.keys(json.totals.providerReported).length, 0);
  assert.ok(Math.abs(json.totals.rateEstimateUsd - 91.14771825) < 1e-10);
  assert.equal(json.totals.knownCombinedUsd.toFixed(2), '186.38');
  assert.equal(json.totals.processedTokens, 339877027 + 105);
  assert.equal(json.groups.length, 3);
  assert.equal(json.runs[1].rate.alias.to, 'gemini/gemini-4-neon');
  assert.equal(json.ratesSource.fetchedAt, at(0));
  assert.equal(json.retries.runs, 1);
  assert.equal(json.failed.runs, 4);
  assert.equal(json.quotaFailures.runs, 1);
  assert.equal(json.totals.units.completedDeliverableDenominator, 2);
  assert.equal(json.totals.units.pricedTokenDenominator, 339877027 + 105);
  assert.equal(json.totals.cacheSavings.cachedTokensCompared, 328243855);
  assert.match(md, /Known combined USD \| \$186\.38/);
});

test('shared descendants count only explicit links and aggregate usage is not added', t => {
  const { collect } = fixture(t);
  const owned = turn('match', ledger(20, 2, 4, { cost: { amount: 1.25, currency: 'USD' } }));
  const result = collect(root([turn('main', ledger(20, 2, 4, { hasSubagents: true, otherUsage: { inputTokens: 900, outputTokens: 10 } }))], {
    children: [owner('shared', [owned, turn('unrelated', ledger(1000, 900, 400))], { parentThreadId: 'root' })],
    linkedRuns: [link(owned, { environmentId: 'local' }), link(owned)],
  }));
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.json.runs.map(run => run.runId), ['main', 'match', 'match']);
  assert.equal(result.json.totals.processedTokens, 72);
  assert.equal(result.json.totals.providerReported.USD, 2.50);
  assert.equal(result.json.coverage.unknownRemainder, true);
});

test('missing history, missing data and boundary runs never become zero usage', t => {
  const { collect } = fixture(t);
  const result = collect(root([
    turn('outside', ledger(90, 2, 4), { startedAt: at(21), completedAt: at(22) }),
    turn('audit', ledger(90, 2, 4), { startedAt: at(20), completedAt: at(22) }),
    turn('straddle', ledger(90, 2, 4), { completedAt: at(21) }),
    turn('missing', undefined),
  ], { coverageWarnings: ['An owned environment could not be inspected'] }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.coverage.unavailableRuns, 2);
  assert.equal(result.json.coverage.unknownRemainder, true);
  assert.equal(result.json.totals.knownCombinedUsd, null);
  assert.equal(result.json.totals.processedTokens, null);
  assert.match(result.md, /Known combined USD \| unknown/);
  const truncated = root([turn('visible', ledger(9, 2, 4))]);
  truncated.parent.runCount = 51;
  assert.match(collect(truncated).md, /captured 1 of 51/);
});

test('missing rates and unallocated model splits remain unpriced, with native costs separate', t => {
  const { collect, dir } = fixture(t);
  const report = collect(root([
    turn('unknown', ledger(20, 2, 4)),
    turn('multi-model', ledger(50, 1, 2, { models: ['gemini-4-neon', 'unknown'] })),
    turn('other-currency', ledger(2, 0, 4, { cost: { amount: 3, currency: 'eur' } })),
    turn('missing-input', ledger(undefined, 2, 4, { usageStatus: 'partial' })),
  ]), { flags: ['--rates', path.join(dir, 'not found.json')] });
  assert.equal(report.status, 0, report.stderr);
  assert.equal(report.json.totals.knownCombinedUsd, null);
  assert.equal(report.json.totals.providerReported.EUR, 3);
  assert.equal(report.json.coverage.unpricedRuns, 3);
  assert.equal(report.json.ratesSource, null);
  assert.match(report.md, /No T3 rate cache found/);
  const mixed = collect(root([turn('mixed', ledger(20, 2, 4, { models: ['gemini-4-neon', 'unknown'] }))]));
  assert.equal(mixed.json.totals.knownCombinedUsd, null, 'do not price mixed counters as the requested Gemini model');
});

test('normalized input prices cache writes separately, reasoning is not added twice', t => {
  const { collect, ratesFile } = fixture(t);
  const result = collect(root([turn('claude', ledger(100, 15, 20, { cacheCreationTokens: 10, reasoningTokens: 8 }), {
    providerInstanceId: 'claudeAgent', model: 'claude-example', executedModel: 'anthropic/claude-example',
  })]), { flags: [], env: { TASK_DEBRIEF_RATES: ratesFile } });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.totals.processedTokens, 120);
  assert.equal(result.json.runs[0].usage.uncachedInputTokens, 75);
  assert.ok(Math.abs(result.json.totals.rateEstimateUsd - (75 * 2e-6 + 15 * 0.2e-6 + 10 * 2.5e-6 + 20 * 5e-6)) < 1e-12);
  assert.equal(result.json.scope.completeRecordedUsage, true);
});

test('reject unowned people and mismatched links, skip conflicting receipts', t => {
  const { collect } = fixture(t);
  const run = turn('run', ledger(10, 2, 3));
  const bad = collect(root([run], { children: [owner('child', [run], { parentThreadId: 'unrelated' })] }));
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /Unowned descendant/);
  assert.notEqual(collect(root([], { linkedRuns: [link(run, { runId: 'different' })] })).status, 0);
  const duplicate = collect(root([], { linkedRuns: [link(run), link({ ...run, turnTokenUsage: ledger(999, 2, 3) })] }));
  assert.equal(duplicate.json.totals.knownCombinedUsd, null);
  assert.match(duplicate.md, /Conflicting records/);
});

test('overlapping Pi bindings and foreign Windows paths fall back to T3 without duplicating usage', t => {
  const { collect, dir } = fixture(t);
  const piJournal = journalAt(dir);
  const good = ledger(10, 2, 3, { cost: { amount: 1, currency: 'USD' } });
  const result = collect(root([
    turn('one', good, { providerInstanceId: 'takomi', piJournal }), turn('two', good, { providerInstanceId: 'takomi', piJournal }),
    turn('foreign', good, { providerInstanceId: 'takomi', piJournal: { ...piJournal, sessionFile: 'C:\\Not Local\\pi.jsonl' } }),
    turn('not-pi', good, { piJournal }),
  ]));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.json.coverage.selectedPiRuns, 0);
  assert.equal(result.json.totals.knownCombinedUsd, 4);
  assert.equal(result.json.coverage.unknownRemainder, false);
  assert.match(result.md, /Ambiguous Pi session attribution/);
  assert.match(result.md, /Pi journal not matched/);
});
