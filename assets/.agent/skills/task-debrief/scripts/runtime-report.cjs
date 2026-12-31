const { duration, dollars, safe } = require('./collect.cjs');

const displayCost = value => value == null ? 'unknown' : dollars(value);
const displayCount = value => value == null ? 'unknown' : value.toLocaleString('en-US');
const failedStates = new Set(['failed', 'interrupted', 'cancelled', 'rolled_back']);
const sum = values => values.reduce((total, value) => value == null ? total : (total ?? 0) + value, null);

function summarize(records) {
  const priced = records.filter(record => record.cost?.currency === 'USD');
  const tokenPriced = priced.filter(record => record.usage?.processedTokens > 0);
  const tokenDenominator = sum(tokenPriced.map(record => record.usage.processedTokens));
  const savings = records.filter(record => record.usage?.cachedInputTokens > 0 && record.rate?.cacheRead != null);
  const counts = Object.create(null);
  const providerReported = Object.create(null);
  for (const record of records) {
    const status = record.status ?? 'unknown';
    counts[status] = (counts[status] ?? 0) + 1;
    if (record.cost?.kind === 'provider_reported') {
      providerReported[record.cost.currency] = (providerReported[record.cost.currency] ?? 0) + record.cost.amount;
    }
  }
  return {
    runs: records.length, runStatuses: counts, pricedUsdRuns: priced.length,
    summedRunElapsedMs: sum(records.map(record => record.runElapsedMs)),
    runsWithElapsedTime: records.filter(record => record.runElapsedMs != null).length,
    unpricedRuns: records.filter(record => !record.cost && record.coverage !== 'local_command').length,
    knownCombinedUsd: sum(priced.map(record => record.cost.amount)),
    loggedEstimateUsd: sum(priced.filter(record => record.cost.kind === 'logged_estimate').map(record => record.cost.amount)),
    providerReported, rateEstimateUsd: sum(priced.filter(record => record.cost.kind === 'rate_estimate').map(record => record.cost.amount)),
    processedTokens: sum(records.map(record => record.usage?.processedTokens)),
    runsWithProcessedTokens: records.filter(record => record.usage?.processedTokens != null).length,
    ...Object.fromEntries(['inputTokens', 'uncachedInputTokens', 'cachedInputTokens', 'cacheCreationTokens', 'outputTokens', 'reasoningTokens']
      .map(key => [key, sum(records.map(record => record.usage?.[key]))])),
    cacheSavings: { estimatedUsd: sum(savings.map(record => record.usage.cachedInputTokens * (record.rate.input - record.rate.cacheRead))),
      cachedTokensCompared: sum(savings.map(record => record.usage.cachedInputTokens)), runsCompared: savings.length },
    units: {
      usdPerPricedRun: priced.length ? sum(priced.map(record => record.cost.amount)) / priced.length : null,
      pricedRunDenominator: priced.length,
      usdPerMillionPricedTokens: tokenDenominator ? sum(tokenPriced.map(record => record.cost.amount)) * 1e6 / tokenDenominator : null,
      pricedTokenDenominator: tokenDenominator,
    },
  };
}

function byAccountAndModel(records) {
  const groups = new Map();
  for (const record of records) {
    const model = record.runtimeModels.length > 1 ? `mixed: ${record.runtimeModels.join(', ')}` : record.runtimeModels[0] ?? record.executedModel ?? record.model ?? 'unknown';
    const key = JSON.stringify([record.environmentId, record.providerInstanceId, model]);
    if (!groups.has(key)) groups.set(key, { environmentId: record.environmentId, providerInstanceId: record.providerInstanceId, model, records: [] });
    groups.get(key).records.push(record);
  }
  return [...groups.values()].map(({ records, ...group }) => ({ ...group, ...summarize(records) }));
}

function reportUsage({ manifest, records, warnings, journalWarnings, ratesWarnings, ratesSource, start, cutoff }) {
  const totals = summarize(records);
  const failed = summarize(records.filter(record => failedStates.has(record.status)));
  const retries = summarize(records.filter(record => record.retryOfRunId));
  const quotaFailures = summarize(records.filter(record => record.failureKind === 'quota' || record.failureKind === 'rate_limit'));
  const groups = byAccountAndModel(records);
  const deliverables = manifest.completedDeliverables;
  if (Number.isSafeInteger(deliverables?.count) && deliverables.count > 0 && typeof deliverables.evidence === 'string' && deliverables.evidence.trim()) {
    totals.units.completedDeliverableDenominator = deliverables.count;
    totals.units.deliverableEvidence = deliverables.evidence;
    totals.units.knownUsdPerCompletedDeliverable = totals.knownCombinedUsd == null ? null : totals.knownCombinedUsd / deliverables.count;
  }
  const coverage = {
    completeRuns: records.filter(record => record.coverage === 'complete').length,
    partialRuns: records.filter(record => record.coverage === 'partial').length,
    unavailableRuns: records.filter(record => record.coverage === 'unavailable').length,
    excludedLocalCommands: records.filter(record => record.coverage === 'local_command').length,
    selectedPiRuns: records.filter(record => record.source === 'pi_journal').length,
    selectedT3Runs: records.filter(record => record.source === 't3' && record.coverage !== 'local_command').length,
    unpricedRuns: totals.unpricedRuns,
    pricedInOtherCurrency: records.filter(record => record.cost && record.cost.currency !== 'USD').length,
  };
  coverage.unknownRemainder = !records.length || Boolean(warnings.length || coverage.partialRuns || coverage.unavailableRuns || coverage.unpricedRuns || coverage.pricedInOtherCurrency);
  const scope = {
    parentEnvironmentId: manifest.parent.environmentId, parentThreadId: manifest.parent.threadId,
    start: new Date(start).toISOString(), cutoff: new Date(cutoff).toISOString(), elapsedMs: cutoff - start,
    expectedChildren: manifest.children.length, explicitLinkedRuns: records.filter(record => record.scope === 'linked').length,
    completeRecordedUsage: !coverage.unknownRemainder,
  };
  const data = { schemaVersion: 2, generatedAt: new Date().toISOString(), scope, coverage, ratesSource, totals, groups, failed, retries, quotaFailures, runs: records, warnings, journalWarnings, ratesWarnings, actualSubscriptionBill: null };
  const notes = [...warnings, ...journalWarnings, ...ratesWarnings];
  const currencies = Object.entries(totals.providerReported).map(([currency, amount]) => `${safe(currency)} ${amount.toFixed(2)}`).join(', ') || 'none recorded';
  const markdown = [
    '# Task usage', '', `Window: ${scope.start} to ${scope.cutoff} (${duration(scope.elapsedMs)} calendar time).`, '',
    '| Cost type | Known amount |', '| --- | ---: |',
    `| Pi journal logged estimates | ${displayCost(totals.loggedEstimateUsd)} |`,
    `| Provider-reported run costs | ${currencies} |`,
    `| T3 cache rate estimates | ${displayCost(totals.rateEstimateUsd)} |`,
    `| Known combined USD | ${displayCost(totals.knownCombinedUsd)} |`, '',
    `Coverage: ${coverage.completeRuns} complete, ${coverage.partialRuns} partial, ${coverage.unavailableRuns} unavailable, ${coverage.excludedLocalCommands} local commands excluded. ${coverage.unpricedRuns} model runs have no price. ${coverage.pricedInOtherCurrency} reported costs are in other currencies and excluded from USD. Unknown remainder: ${coverage.unknownRemainder ? 'yes' : 'none identified in the verified scope'}.`, '',
    `Processed tokens: ${displayCount(totals.processedTokens)} across ${totals.runsWithProcessedTokens} runs with input and output totals. Known components: ${displayCount(totals.uncachedInputTokens)} input excluding recorded cache, ${displayCount(totals.cachedInputTokens)} cache reads, ${displayCount(totals.cacheCreationTokens)} cache writes, ${displayCount(totals.outputTokens)} output. Reasoning is already included in output.`, '',
    `Run intervals sum to ${totals.summedRunElapsedMs == null ? 'an unknown duration' : duration(totals.summedRunElapsedMs)} over ${totals.runsWithElapsedTime} timed runs. Usage came from ${coverage.selectedPiRuns} matched Pi run slices and ${coverage.selectedT3Runs} T3 run records.`, '',
    '## Environment, provider instance and model', '',
    '| Environment | Provider instance | Model | Runs | Processed tokens | Known USD |',
    '| --- | --- | --- | ---: | ---: | ---: |',
    ...groups.map(group => `| ${safe(group.environmentId)} | ${safe(group.providerInstanceId ?? 'unknown')} | ${safe(group.model)} | ${group.runs} | ${displayCount(group.processedTokens)} | ${displayCost(group.knownCombinedUsd)} |`), '',
    '## Retries, failures and unit costs', '',
    `- Failed, interrupted, cancelled or rolled-back runs: ${failed.runs}, ${displayCost(failed.knownCombinedUsd)} known USD. Explicitly linked retries: ${retries.runs}, ${displayCost(retries.knownCombinedUsd)} known USD. Verified quota or rate-limit runs: ${quotaFailures.runs}, ${displayCost(quotaFailures.knownCombinedUsd)} known USD. These groups can overlap; cause and retry links may be missing.`,
    `- ${displayCost(totals.units.usdPerPricedRun)} USD per priced run, over ${totals.units.pricedRunDenominator} USD-priced runs. ${displayCost(totals.units.usdPerMillionPricedTokens)} USD per million priced processed tokens, over ${displayCount(totals.units.pricedTokenDenominator)} tokens from USD-priced runs with token totals.`,
    totals.units.completedDeliverableDenominator
      ? `- ${displayCost(totals.units.knownUsdPerCompletedDeliverable)} known USD per completed deliverable, over ${totals.units.completedDeliverableDenominator} verified deliverables.`
      : '- Cost per completed deliverable is unknown without a verified deliverable count.',
    `- Estimated cache savings: ${displayCost(totals.cacheSavings.estimatedUsd)} versus standard uncached input rates for ${displayCount(totals.cacheSavings.cachedTokensCompared)} cache-read tokens across ${totals.cacheSavings.runsCompared} comparable runs.`, '',
    ratesSource ? `Rate cache: ${safe(ratesSource.path)}, fetched ${ratesSource.fetchedAt ?? 'at an unknown date'}. Individual rate keys, aliases and sources are in usage.json.` : 'Rate cache unavailable.',
    'Rate estimates use standard token prices, not context or service tiers, and omit non-token charges. Neither these estimates nor provider-reported costs establish subscription charges or an invoice. Run timing includes waits and can overlap.', '',
    ...(notes.length ? ['## Coverage notes', '', ...notes.map(warning => `- ${safe(warning)}`), ''] : []),
  ].join('\n');
  return { data, markdown };
}

module.exports = { reportUsage };
