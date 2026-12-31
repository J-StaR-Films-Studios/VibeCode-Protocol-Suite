const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');

const script = path.join(__dirname, 'improvements.cjs');
const approved = (...ids) => ['--approved', 'P1', ...ids];
const run = (checks, args = [], extra = {}, flags = []) => spawnSync(
  process.execPath, [...flags, script, ...args],
  { input: JSON.stringify({ proposalId: 'P1', checks, ...extra }), encoding: 'utf8' },
);
const plan = (...args) => {
  const result = run(...args);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
};

test('dry plan cannot take approval from report input', () => {
  assert.deepEqual(plan([{ id: 'docs', result: 'unmet' }], [], { approved: ['docs'] }), {
    proposalId: 'P1', status: 'open',
    checks: [{ id: 'docs', action: 'blocked', reason: 'needs-approval' }],
  });
});

test('an already fixed proposal stays a no-op on repeat', () => {
  const checks = [{ id: 'docs', result: 'met' }];
  assert.deepEqual(plan(checks, approved('docs')), {
    proposalId: 'P1', status: 'fixed',
    checks: [{ id: 'docs', action: 'skip', reason: 'already-fixed' }],
  });
  assert.deepEqual(plan(checks, approved('docs')), plan(checks));
});

test('partial plan splits fixed, approved outstanding and unapproved work', () => {
  assert.deepEqual(plan([
    { id: 'docs', result: 'met' },
    { id: 'fixture', result: 'unmet' },
    { id: 'config', result: 'unmet' },
  ], approved('docs', 'fixture')), {
    proposalId: 'P1', status: 'partial', checks: [
      { id: 'docs', action: 'skip', reason: 'already-fixed' },
      { id: 'fixture', action: 'candidate', reason: 'approved-outstanding' },
      { id: 'config', action: 'blocked', reason: 'needs-approval' },
    ],
  });
});

test('an unknown check blocks the proposal even with approval', () => {
  assert.deepEqual(plan([
    { id: 'docs', result: 'unmet' },
    { id: 'fixture', result: 'unknown' },
  ], approved('docs', 'fixture')), {
    proposalId: 'P1', status: 'unverifiable', checks: [
      { id: 'docs', action: 'blocked', reason: 'unverifiable' },
      { id: 'fixture', action: 'blocked', reason: 'unverifiable' },
    ],
  });
});

test('rejects approval for another scope and ambiguous check IDs', () => {
  const checks = [{ id: 'docs', result: 'unmet' }];
  for (const args of [approved('other'), ['--approved', 'P2', 'docs'], ['--apply']]) {
    const result = run(checks, args);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /Approval must name this proposal/);
  }
  const duplicate = run([...checks, ...checks], approved('docs'));
  assert.equal(duplicate.status, 1);
  assert.equal(duplicate.stdout, '');
  assert.match(duplicate.stderr, /unique ID/);
});

test('an approved plan runs with only stdin and stdout, ignoring injected commands and paths', () => {
  const permissionFlag = process.allowedNodeEnvironmentFlags.has('--permission')
    ? '--permission' : '--experimental-permission';
  const command = 'node -e "process.exit(42)"';
  const result = plan([
    { id: 'docs', result: 'unmet', command, output: '../../should-not-exist' },
  ], approved('docs'), { command, out: '../../should-not-exist' }, [
    permissionFlag, `--allow-fs-read=${script}`,
  ]);
  assert.deepEqual(result, {
    proposalId: 'P1', status: 'open',
    checks: [{ id: 'docs', action: 'candidate', reason: 'approved-outstanding' }],
  });
});
