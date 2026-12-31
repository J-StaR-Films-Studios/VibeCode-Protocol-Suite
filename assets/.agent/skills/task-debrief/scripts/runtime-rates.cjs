const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const cacheName = 'usage-model-rates.json';
const money = value => Number.isFinite(value) && value >= 0 ? value : null;
const tokens = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function loadRates(override, warnings) {
  const explicit = override || process.env.TASK_DEBRIEF_RATES;
  const stateHome = process.env.T3CODE_HOME;
  const candidates = explicit ? [explicit] : stateHome
    ? [path.join(stateHome, 'userdata', cacheName), path.join(stateHome, 'dev', cacheName)]
    : ['.takomi-code', '.t3', '.t3code'].map(dir => path.join(os.homedir(), dir, 'userdata', cacheName));
  const existing = [...new Set(candidates.filter(file => fs.existsSync(file)).map(file => fs.realpathSync(file)))];
  if (existing.length !== 1) {
    warnings.push(existing.length ? 'Multiple T3 rate caches found. Specify --rates.' : 'No T3 rate cache found. Missing prices stay unknown.');
    return { document: {}, source: null };
  }
  const file = existing[0];
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!data?.document || typeof data.document !== 'object' || Array.isArray(data.document)) throw new Error('Missing document');
    const fetched = new Date(data.fetchedAtMs);
    return {
      document: data.document,
      source: { path: file, fetchedAt: money(data.fetchedAtMs) !== null && Number.isFinite(+fetched) ? fetched.toISOString() : null, basis: 'standard_usd_per_token' },
    };
  } catch {
    warnings.push('Could not read the T3 rate cache. Missing prices stay unknown.');
    return { document: {}, source: null };
  }
}

function ratesFor(model, document) {
  if (!model) return null;
  const slash = model.indexOf('/');
  const [prefix, slug] = slash < 0 ? ['', model] : [model.slice(0, slash), model.slice(slash + 1)];
  const provider = prefix === 'openai-codex' ? 'openai' : prefix;
  const gemini = /^gemini-/.test(slug) && (!prefix || prefix === 'gemini' || /^antigravity(_\d+)?$/.test(prefix));
  const alias = gemini && slug === 'gemini-4-neon-high' ? 'gemini-4-neon' : null;
  const family = gemini ? 'gemini' : provider || (/^claude-/.test(slug) ? 'anthropic' : /^(gpt-|o[134](?:-|$))/.test(slug) ? 'openai' : null);
  const candidates = alias ? [`gemini/${alias}`] : [model, family && `${family}/${slug}`, slug];
  for (const key of candidates) {
    if (!key || !Object.hasOwn(document, key)) continue;
    const entry = document[key];
    if (prefix && key === slug && entry?.litellm_provider !== family) continue;
    const input = money(entry?.input_cost_per_token);
    const output = money(entry?.output_cost_per_token);
    if (input === null || output === null) continue;
    return {
      key, alias: alias ? { from: model, to: key } : null, input, output,
      cacheRead: money(entry.cache_read_input_token_cost),
      cacheWrite: money(entry.cache_creation_input_token_cost) ?? input,
      source: typeof entry.source === 'string' ? entry.source : null,
    };
  }
  return null;
}

// T3's normalized TurnTokenUsage includes cache reads/writes in input and reasoning in output.
function normalize(usage) {
  const input = tokens(usage.inputTokens);
  const output = tokens(usage.outputTokens);
  const read = tokens(usage.cachedInputTokens);
  const write = tokens(usage.cacheCreationTokens);
  const reasoning = tokens(usage.reasoningTokens);
  if ([['cachedInputTokens', read], ['cacheCreationTokens', write], ['reasoningTokens', reasoning], ['inputTokens', input], ['outputTokens', output]]
    .some(([field, value]) => usage[field] != null && value === null)) return null;
  if ([input, output, read, write, reasoning].every(value => value === null)) return null;
  if ((input !== null && (read ?? 0) + (write ?? 0) > input) || (output !== null && (reasoning ?? 0) > output)) return null;
  return {
    inputTokens: input, outputTokens: output, cachedInputTokens: read, cacheCreationTokens: write,
    reasoningTokens: reasoning,
    uncachedInputTokens: input === null || (input > 0 && read === null) ? null : input - (read ?? 0) - (write ?? 0),
    processedTokens: input === null || output === null ? null : input + output,
  };
}

function estimate(usage, rates) {
  if (!usage || !rates) return null;
  const { uncachedInputTokens: input, outputTokens: output, cachedInputTokens: read, cacheCreationTokens: write } = usage;
  if (input === null || output === null || (read > 0 && rates.cacheRead === null) ||
      (write === null && input > 0 && rates.cacheWrite !== rates.input)) return null;
  return input * rates.input + output * rates.output + (read ?? 0) * (rates.cacheRead ?? 0) + (write ?? 0) * rates.cacheWrite;
}

module.exports = { loadRates, ratesFor, normalize, estimate, money, tokens };
