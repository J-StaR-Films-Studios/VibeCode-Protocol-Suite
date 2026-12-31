const { readFileSync } = require('node:fs');

const isId = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_-]*$/i.test(value);

function plan(input, args) {
  const { proposalId, checks } = input ?? {};
  if (!isId(proposalId) || !Array.isArray(checks) || checks.length === 0) {
    throw new Error('Expected a proposal ID and at least one current check.');
  }
  const ids = new Set();
  for (const check of checks) {
    if (!isId(check?.id) || ids.has(check.id) || !['met', 'unmet', 'unknown'].includes(check.result)) {
      throw new Error('Each check needs a unique ID and a met, unmet or unknown result.');
    }
    ids.add(check.id);
  }

  const [flag, approvedProposal, ...approvedIds] = args;
  if (args.length && (flag !== '--approved' || approvedProposal !== proposalId ||
    !approvedIds.length || approvedIds.some(id => !ids.has(id)))) {
    throw new Error('Approval must name this proposal and its exact check IDs.');
  }

  const approved = new Set(approvedIds);
  let status = 'open';
  if (checks.some(check => check.result === 'unknown')) status = 'unverifiable';
  else if (checks.every(check => check.result === 'met')) status = 'fixed';
  else if (checks.some(check => check.result === 'met')) status = 'partial';

  return {
    proposalId,
    status,
    checks: checks.map(({ id, result }) => {
      if (result === 'met') return { id, action: 'skip', reason: 'already-fixed' };
      if (status === 'unverifiable') return { id, action: 'blocked', reason: 'unverifiable' };
      if (!approved.has(id)) return { id, action: 'blocked', reason: 'needs-approval' };
      return { id, action: 'candidate', reason: 'approved-outstanding' };
    }),
  };
}

try {
  let input;
  try {
    input = JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    throw new Error('Expected current check results as JSON on stdin.');
  }
  process.stdout.write(`${JSON.stringify(plan(input, process.argv.slice(2)), null, 2)}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
