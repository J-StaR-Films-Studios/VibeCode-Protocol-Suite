#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';
import { runRefreshInstalledCommand } from '../src/commands/refresh.js';
import { runSyncPullCommand, runSyncPushCommand } from '../src/commands/sync.js';
import { hashPath } from '../src/owned-tree.js';
import { getPendingMigrationWarnings } from '../src/skills-migrations.js';
import { createDefaultState, readState, writeState } from '../src/state.js';
import { applySyncBundle, createSyncBundle, decodeSyncBundle, encodeSyncBundle } from '../src/sync-bundle.js';
import { readSyncConfig, writeSyncConfig } from '../src/sync-config.js';
import {
  checkAndCatchUpFromPeers, discoverTailscalePeers, probeRemotePeer, runRemoteTakomi, WINDOWS_OPENSSH_SETUP_SNIPPET,
} from '../src/sync-transport.js';
import { PATHS } from '../src/utils.js';

const cliPath = fileURLToPath(new URL('../bin/takomi.js', import.meta.url));
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'takomi-test-skill-sync-'));
after(() => fs.remove(root));

function machine(id) {
  const cwd = path.join(root, id);
  fs.ensureDirSync(cwd);
  const home = path.join(cwd, 'home');
  const takomiHome = path.join(home, '.takomi');
  const harness = path.join(home, '.agents', 'skills');
  return {
    cwd, home, harness, store: path.join(takomiHome, 'skills'), drafts: path.join(cwd, 'drafts'),
    env: {
      TAKOMI_TEST_HOME: home,
      TAKOMI_HOME_DIR: takomiHome,
      TAKOMI_STORE_PATH: takomiHome,
      TAKOMI_SKILLS_ROOT: harness,
      TAKOMI_SKILLS_MODE: '',
      TAKOMI_HARNESS_SYNC_MODE: '',
      TAKOMI_NO_SYNC_CHECK: '',
      PI_CODING_AGENT_DIR: path.join(home, '.pi', 'agent'),
      PI_SKIP_VERSION_CHECK: '1',
      NO_COLOR: '1',
    },
  };
}

// State and config resolve their paths at call time. Switch only while awaiting one machine's work.
async function onMachine(machine, fn) {
  const previous = Object.fromEntries(Object.keys(machine.env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, machine.env);
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function cli(machine, args, { input, exit = 0 } = {}) {
  const proc = spawnSync(process.execPath, [cliPath, ...args], {
    cwd: machine.cwd, env: { ...process.env, ...machine.env }, input, encoding: 'utf8', timeout: 15_000,
  });
  assert.ifError(proc.error);
  assert.equal(proc.status, exit, proc.stderr || proc.stdout);
  return proc.stdout;
}

function json(machine, args, options) {
  return JSON.parse(cli(machine, [...args, '--json'], options));
}

const writeSkill = (dir, body) => fs.outputFile(path.join(dir, 'SKILL.md'), body);
const readSkill = (dir) => fs.readFile(path.join(dir, 'SKILL.md'), 'utf8');
const success = (stdout = '') => ({ code: 0, stdout, stderr: '', error: null, timedOut: false });

function migration(from, to, kind = 'rename') {
  return { id: `${kind}-${from}`, kind, from, to, reason: 'Graduated skill', createdAt: '2026-01-01T00:00:00Z' };
}

test('adopt a path, a Pi skill by name, and a renamed draft; reject a bundled name', async () => {
  const local = machine('adopt');
  const external = path.join(local.cwd, 'external', 'my-path-skill');
  await writeSkill(external, 'Explicit path');
  const byPath = json(local, ['skills', 'adopt', external]);
  assert.equal(byPath.name, 'my-path-skill');
  assert.equal(byPath.targetPath, path.join(local.store, 'my-path-skill'));
  assert.equal(await readSkill(byPath.targetPath), 'Explicit path');

  const piSkill = path.join(local.home, '.agents', 'skills', 'my-skill');
  await writeSkill(piSkill, 'Original Pi skill');
  const byName = json(local, ['skills', 'adopt', 'my-skill']);
  assert.equal(byName.source, piSkill);
  assert.equal(await readSkill(path.join(local.store, 'my-skill')), 'Original Pi skill');
  assert.deepEqual(byName.sync.harnesses.pi.preservedManual, []);
  const state = await onMachine(local, async () => (await readState()).state);
  assert.equal(state.harnesses.owned.pi['my-skill'].sourcePath, byName.targetPath);
  assert.equal(state.harnesses.owned.pi['my-skill'].targetPath, piSkill);
  assert.equal(state.skills.synced['my-skill'].origin, 'local');

  const draft = json(local, ['skills', 'adopt', external, '--name', 'new-name', '--draft', '--drafts-dir', './drafts']);
  assert.equal(draft.name, 'new-name');
  assert.equal(draft.draftPath, path.join(local.drafts, 'new-name'));
  assert.equal(await readSkill(draft.draftPath), 'Explicit path');
  assert.equal(await readSkill(path.join(local.store, 'new-name')), 'Explicit path');
  assert.equal(await onMachine(local, async () => (await readState()).state.skills.synced['new-name'].origin), 'draft');

  const collision = json(local, ['skills', 'adopt', external, '--name', 'unslop'], { exit: 1 });
  assert.match(collision.error, /"unslop" is bundled/);
  assert.equal(await fs.pathExists(path.join(local.store, 'unslop')), false);
});

test('rename moves the store and draft independently and updates selection, links, and migration history', async () => {
  const local = machine('rename');
  const src = path.join(local.cwd, 'old-name');
  await writeSkill(src, 'Store copy');
  json(local, ['sync', 'config', '--drafts-dir', local.drafts]);
  json(local, ['skills', 'adopt', src, '--draft', '--for', 'pi']);
  await writeSkill(path.join(local.drafts, 'old-name'), 'Work in progress');
  await onMachine(local, async () => {
    const { state } = await readState();
    state.skills.shared.push('old-name');
    state.harnesses.overrides.cursor = { add: [], exclude: ['old-name'] };
    await writeState(state);
  });

  const result = json(local, ['skills', 'rename', 'old-name', 'new-name']);
  assert.equal(result.ok, true);
  assert.deepEqual(result.sync.harnesses.pi.removed, ['old-name']);
  assert.deepEqual(result.sync.harnesses.pi.added, ['new-name']);
  for (const dir of [local.store, local.drafts, local.harness]) {
    assert.equal(await fs.pathExists(path.join(dir, 'old-name')), false);
  }
  assert.equal(await readSkill(path.join(local.drafts, 'new-name')), 'Work in progress');
  assert.equal(await readSkill(path.join(local.store, 'new-name')), 'Store copy');
  assert.equal(await fs.realpath(path.join(local.harness, 'new-name')), await fs.realpath(path.join(local.store, 'new-name')));
  await onMachine(local, async () => {
    const { state } = await readState();
    assert.deepEqual(state.skills.shared, ['new-name']);
    assert.deepEqual(state.harnesses.overrides.pi, { add: ['new-name'], exclude: [] });
    assert.deepEqual(state.harnesses.overrides.cursor, { add: [], exclude: ['new-name'] });
    assert.deepEqual(Object.keys(state.skills.synced), ['new-name']);
    assert.deepEqual(Object.keys(state.skills.storeOwned), ['new-name']);
    assert.deepEqual(Object.keys(state.harnesses.owned.pi), ['new-name']);
    assert.equal(state.skills.localMigrations.length, 1);
    const [entry] = state.skills.localMigrations;
    assert.deepEqual([entry.kind, entry.from, entry.to], ['rename', 'old-name', 'new-name']);
    assert.equal((await readSyncConfig()).bundleRevision, 2);
  });
});

test('bundle codec round-trips bytes and empty directories and rejects invalid paths and hashes', async () => {
  const source = machine('codec-source');
  const receiver = machine('codec-receiver');
  const src = path.join(source.cwd, 'binary-skill');
  const bytes = Buffer.from([0x00, 0x07, 0xff, 0x80, 0x0d, 0x0a]);
  await writeSkill(src, 'Portable skill');
  await fs.outputFile(path.join(src, 'data', 'fixture.bin'), bytes);
  await fs.ensureDir(path.join(src, 'tree', 'empty'));
  json(source, ['skills', 'adopt', src]);
  const bundle = await onMachine(source, async () => {
    const { state } = await readState();
    const config = await readSyncConfig();
    const first = await createSyncBundle(state, config);
    const next = await createSyncBundle(state, { ...config, bundleRevision: config.bundleRevision + 1 });
    assert.equal(first.bundleHash, next.bundleHash);
    return first;
  });
  const encoded = encodeSyncBundle(bundle);
  const wrapped = encoded.trim().match(/.{1,55}/g).join(' \r\n\t');
  assert.deepEqual(decodeSyncBundle(`\r\n ${wrapped}\r\n`), bundle);

  for (const name of ['../escape', 'two/parts', ' name']) {
    const invalid = { ...bundle, skills: { [name]: bundle.skills['binary-skill'] } };
    assert.throws(() => decodeSyncBundle(encodeSyncBundle(invalid)), /skill name/i);
  }
  for (const invalidPath of ['../escape', '/absolute', 'folder/../../escape', 'folder\\escape', 'C:/absolute']) {
    const invalid = structuredClone(bundle);
    invalid.skills['binary-skill'].files[0].path = invalidPath;
    assert.throws(() => decodeSyncBundle(encodeSyncBundle(invalid)), /invalid bundle file path/i);
    invalid.skills['binary-skill'].files[0].path = bundle.skills['binary-skill'].files[0].path;
    invalid.skills['binary-skill'].directories.push(invalidPath);
    assert.throws(() => decodeSyncBundle(encodeSyncBundle(invalid)), /invalid bundle file path/i);
  }
  assert.throws(() => decodeSyncBundle(encodeSyncBundle({ ...bundle, bundleHash: 'tampered' })), /bundle hash mismatch/i);
  const tampered = structuredClone(bundle);
  tampered.skills['binary-skill'].files.find(({ path }) => path.endsWith('.bin')).content = Buffer.from('altered').toString('base64');
  await onMachine(receiver, async () => {
    const state = createDefaultState();
    await assert.rejects(applySyncBundle(decodeSyncBundle(encodeSyncBundle(tampered)), { state }), /hash mismatch for skill binary-skill/i);
    assert.equal(await fs.pathExists(receiver.store), false);
    assert.deepEqual(state.skills.synced, {});
    const result = await applySyncBundle(decodeSyncBundle(wrapped), { state });
    assert.deepEqual(result.added, ['binary-skill']);
  });
  const dest = path.join(receiver.store, 'binary-skill');
  assert.deepEqual(await fs.readFile(path.join(dest, 'data', 'fixture.bin')), bytes);
  assert.deepEqual(await fs.readdir(path.join(dest, 'tree', 'empty')), []);
  assert.equal(await hashPath(dest), bundle.skills['binary-skill'].hash);
});

async function bundleFrom(source, contents, revision = 1, migrations = []) {
  const state = createDefaultState();
  state.skills.localMigrations = migrations;
  for (const [name, body] of Object.entries(contents)) {
    const dir = path.join(source.store, name);
    await writeSkill(dir, body);
    state.skills.synced[name] = { hash: await hashPath(dir) };
  }
  return onMachine(source, () => createSyncBundle(state, { bundleRevision: revision }));
}

test('apply adds and updates skills, preserves collisions, and only overwrites edits with force', async () => {
  const source = machine('apply-source');
  const receiver = machine('apply-receiver');
  const first = await bundleFrom(source, { clean: 'v1 clean', edited: 'v1 edited', manual: 'v1 manual' });
  const next = await bundleFrom(source, { clean: 'v2 clean', edited: 'v2 edited', manual: 'v2 manual', new: 'new skill' }, 2);
  const store = (name) => path.join(receiver.store, name);
  await writeSkill(store('manual'), 'Local manual');
  await onMachine(receiver, async () => {
    const state = createDefaultState();
    state.harnesses.linked = ['pi'];
    const received = await applySyncBundle(first, { state });
    assert.deepEqual(received.added, ['clean', 'edited']);
    assert.deepEqual(received.preservedManual, ['manual']);
    await writeSkill(store('edited'), 'Local edit');
    const update = await applySyncBundle(next, { state });
    assert.deepEqual(update.updated, ['clean']);
    assert.deepEqual(update.added, ['new']);
    assert.deepEqual(update.preservedManual, ['manual']);
    assert.deepEqual(update.preservedModified, ['edited']);
    assert.equal(await readSkill(store('clean')), 'v2 clean');
    assert.equal(await readSkill(store('manual')), 'Local manual');
    assert.equal(await readSkill(store('edited')), 'Local edit');
    const forced = await applySyncBundle(next, { state, force: true });
    assert.deepEqual(forced.updated, ['edited', 'manual']);
    assert.deepEqual(forced.unchanged, ['clean', 'new']);
    assert.equal(await readSkill(store('manual')), 'v2 manual');
    assert.equal(await readSkill(store('edited')), 'v2 edited');
  });
});

test('incoming rename and chained rename clean up old copies and retarget harness overrides', async () => {
  const source = machine('chain-source');
  const receiver = machine('chain-receiver');
  const first = await bundleFrom(source, { a: 'Old A', x: 'Old X' });
  const records = [migration('x', 'y'), migration('a', 'b'), migration('b', 'c')];
  const next = await bundleFrom(source, { c: 'Final C', y: 'Final Y' }, 2, records);
  await onMachine(receiver, async () => {
    const state = createDefaultState();
    state.harnesses.linked = ['pi'];
    await applySyncBundle(first, { state });
    state.harnesses.overrides.cursor = { add: ['a'], exclude: ['x'] };
    const result = await applySyncBundle(next, { state });
    assert.deepEqual(result.migrations.migrated.map(({ from, to }) => [from, to]), [['x', 'y'], ['a', 'b'], ['b', 'c']]);
    assert.deepEqual(state.skills.shared, ['c', 'y']);
    assert.deepEqual(Object.keys(state.skills.synced), ['c', 'y']);
    assert.deepEqual(state.harnesses.overrides.cursor, { add: ['c'], exclude: ['y'] });
    assert.deepEqual(state.skills.localMigrations.map(({ id }) => id), records.map(({ id }) => id));
    for (const dir of [receiver.store, receiver.harness]) {
      assert.deepEqual((await fs.readdir(dir)).sort(), ['c', 'y']);
      assert.equal(await readSkill(path.join(dir, 'c')), 'Final C');
    }
  });
});

test('release refresh replaces clean skills, reports modified copies, and leaves drafts untouched', async (t) => {
  const local = machine('release');
  const clean = path.join(local.drafts, 'old-clean');
  const edited = path.join(local.drafts, 'old-edited');
  await writeSkill(clean, 'Original clean');
  await writeSkill(edited, 'Original edited');
  await fs.outputFile(path.join(local.drafts, 'notes.txt'), 'Keep this too.');
  const draftsHash = await hashPath(local.drafts);
  json(local, ['sync', 'config', '--drafts-dir', local.drafts]);
  json(local, ['sync', 'peers', '--add', 'offline.test', '--name', 'Windows laptop', '--pull-only']);
  json(local, ['skills', 'adopt', clean, '--draft']);
  json(local, ['skills', 'adopt', edited, '--draft']);
  await writeSkill(path.join(local.store, 'old-edited'), 'Local edits to keep');

  const manifest = path.join(local.cwd, 'skills-migrations.json');
  const migrated = migration('old-clean', 'unslop', 'absorbed');
  const preserved = migration('old-edited', 'babysit-pr');
  // Use real bundled targets while injecting only the release manifest.
  await fs.writeJson(manifest, { schemaVersion: 1, migrations: [migrated, preserved] });
  t.mock.method(console, 'log', () => {});
  const oldManifest = PATHS.skillsMigrations;
  PATHS.skillsMigrations = manifest;
  let report;
  try {
    report = await onMachine(local, () => runRefreshInstalledCommand('skills', { sync: false }));
  } finally {
    PATHS.skillsMigrations = oldManifest;
  }
  assert.match(console.log.mock.calls.map(({ arguments: args }) => args[0]).join('\n'), /Migrated old-clean -> unslop[\s\S]*kept modified skill 'old-edited'[\s\S]*2 draft skill\(s\)/);
  assert.deepEqual(report.migrations.migrated.map(({ id }) => id), [migrated.id]);
  assert.deepEqual(report.migrations.preservedModified.map(({ id }) => id), [preserved.id]);
  assert.equal(await fs.pathExists(path.join(local.store, 'old-clean')), false);
  assert.equal(await fs.pathExists(path.join(local.harness, 'old-clean')), false);
  assert.equal(await readSkill(path.join(local.store, 'old-edited')), 'Local edits to keep');
  for (const name of ['unslop', 'babysit-pr']) {
    assert.equal(await readSkill(path.join(local.harness, name)), await readSkill(path.join(PATHS.skills, name)));
  }
  assert.equal(await hashPath(local.drafts), draftsHash);

  const refreshed = json(local, ['refresh', '--no-cli', '--no-sync']);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.peerSync, undefined);
  assert.deepEqual(refreshed.draftSkills, ['old-clean', 'old-edited']);
  assert.equal(refreshed.draftsDir, local.drafts);
  const status = json(local, ['status']);
  assert.deepEqual(Object.keys(status.skills.synced), ['old-edited']);
  assert.deepEqual(status.skills.pendingMigrations.map(({ id }) => id), [preserved.id]);
  assert.deepEqual(status.sync.draftSkills, refreshed.draftSkills);
  assert.equal(status.sync.peers[0].transport, 'pull-only');
  assert.match(cli(local, ['status']), /1 synced[\s\S]*1 configured \(1 pull-only\)[\s\S]*2 uncurated[\s\S]*takomi skills remove old-edited/);
  const piRoot = local.env.PI_CODING_AGENT_DIR;
  const windows = process.platform === 'win32';
  await fs.outputFile(path.join(piRoot, 'bin', windows ? 'pi.cmd' : 'pi'), windows ? '@echo off\r\necho 0.99.1\r\n' : '#!/bin/sh\necho 0.99.1\n', { mode: 0o755 });
  await fs.ensureDir(path.join(piRoot, 'extensions', 'notify-sound'));
  const doctor = json(local, ['doctor'], { exit: 1 });
  assert.equal(doctor.store.syncedSkillCount, 1);
  assert.deepEqual(doctor.sync.pendingMigrations, status.skills.pendingMigrations);
  assert.deepEqual(doctor.sync.draftSkills, refreshed.draftSkills);
  assert.deepEqual(doctor.sync.pullOnlyPeers, ['Windows laptop']);
  assert.ok(doctor.recommendations.some((rec) => rec.includes('takomi skills remove old-edited') && rec.includes('takomi refresh --force')));
  const syncStatus = json(local, ['sync', 'status']);
  assert.equal(syncStatus.syncedSkillCount, 1);
  assert.deepEqual(syncStatus.draftSkills, refreshed.draftSkills);
  assert.deepEqual(syncStatus.pendingMigrations, status.skills.pendingMigrations);

  json(local, ['skills', 'remove', 'old-edited']);
  assert.equal(await fs.pathExists(path.join(local.store, 'old-edited')), false);
  assert.equal(await fs.lstat(path.join(local.harness, 'old-edited')).catch(() => null), null);
  assert.deepEqual(await onMachine(local, async () => getPendingMigrationWarnings((await readState()).state)), []);
  const healthy = json(local, ['doctor']);
  assert.equal(healthy.ok, true, 'uncurated drafts do not make doctor unhealthy');
  assert.deepEqual(healthy.sync.pendingMigrations, []);
  assert.deepEqual(healthy.sync.draftSkills, refreshed.draftSkills);
  assert.equal(await hashPath(local.drafts), draftsHash);
});

test('refresh refuses to modify a managed directory configured as drafts', async () => {
  const local = machine('overlapping-drafts');
  const alias = path.join(local.cwd, 'drafts-alias');
  const example = path.join(local.harness, 'existing-skill');
  await writeSkill(example, 'Draft contents');
  await fs.symlink(local.harness, alias, process.platform === 'win32' ? 'junction' : 'dir');
  json(local, ['sync', 'config', '--drafts-dir', alias]);
  const before = await hashPath(local.harness);
  const stdout = cli(local, ['refresh', 'skills', '--no-cli', '--no-sync', '--force'], { exit: 1 });
  assert.equal(stdout, '');
  assert.equal(await hashPath(local.harness), before);
  await onMachine(local, () => assert.rejects(runRefreshInstalledCommand('skills'), /Drafts directory overlaps/));
});

test('Tailscale discovery excludes mobile peers by default and sorts online peers first', async () => {
  const status = {
    BackendState: 'Running', Self: { HostName: 'local', Online: true },
    Peer: {
      offline: { HostName: 'alpha', DNSName: 'alpha.example.ts.net.', OS: 'linux' },
      mac: { HostName: 'bravo', OS: 'darwin', Online: true },
      win: { HostName: 'charlie', OS: 'windows', Online: true },
      android: { HostName: 'phone', OS: 'android', Online: true },
      ios: { HostName: 'tablet', OS: 'ios', Online: true },
    },
  };
  const runProcess = async (command, args) => {
    assert.equal(command, 'tailscale');
    assert.deepEqual(args, ['status', '--json']);
    return success(JSON.stringify(status));
  };
  const result = await discoverTailscalePeers({ runProcess });
  assert.equal(result.available, true, result.error);
  assert.equal(result.self.host, 'local');
  assert.deepEqual(result.peers.map(({ name, os }) => [name, os]), [['bravo', 'macos'], ['charlie', 'windows'], ['alpha', 'linux']]);
  assert.equal(result.peers[2].host, 'alpha.example.ts.net');
  const withMobile = await discoverTailscalePeers({ runProcess, includeMobile: true });
  assert.equal(withMobile.peers.length, 5);
  const missing = await discoverTailscalePeers({ runProcess: async () => ({ ...success(), code: null, error: new Error('spawn tailscale ENOENT') }) });
  assert.equal(missing.available, false);
  assert.match(missing.error, /ENOENT/);
  assert.deepEqual(missing.peers, []);
});

test('SSH probes parse Unix and Windows paths, classify offline Windows peers, and retry once on exit 127', async () => {
  const unix = { host: 'linux.test', user: 'dev', os: 'linux' };
  const pnpm = '/home/dev/.local/share/pnpm';
  const nvm = '/home/dev/.nvm/versions/node/v24.22.2/bin';
  const unixProbe = `TAKOMI_PATH=${pnpm}/takomi\nTAKOMI_BIN_DIR=${pnpm}:${nvm}\nTAKOMI_OS=Linux\n`;
  const probe = await probeRemotePeer(unix, { runProcess: async (command, args) => {
    assert.equal(command, 'ssh');
    assert.equal(args.at(-2), 'dev@linux.test');
    assert.match(args.at(-1), /\.nvm\/versions\/node.*\/bin/);
    assert.match(args.at(-1), /\.local\/share\/pnpm\/takomi/);
    return success(unixProbe);
  } });
  assert.equal(probe.reachable, true, probe.error);
  assert.equal(probe.remoteTakomiPath, `${pnpm}/takomi`);
  assert.equal(probe.remoteBinDir, `${pnpm}:${nvm}`);

  const windows = { host: 'windows.test', os: 'windows' };
  const winPath = String.raw`C:\Users\Dev\AppData\Roaming\npm\takomi.cmd`;
  const winProbe = await probeRemotePeer(windows, { runProcess: async (_command, args) => {
    const command = args.at(-1);
    assert.match(command, /^powershell\.exe .* -EncodedCommand /);
    const script = Buffer.from(command.split(' ').at(-1), 'base64').toString('utf16le');
    assert.match(script, /where\.exe takomi/);
    return success(`TAKOMI_PATH=${winPath}\r\nTAKOMI_OS=windows\r\n`);
  } });
  assert.equal(winProbe.reachable, true, winProbe.error);
  assert.equal(winProbe.transport, 'ssh');
  assert.equal(winProbe.remoteTakomiPath, winPath);
  assert.equal(winProbe.remoteBinDir, path.win32.dirname(winPath));
  const offline = await probeRemotePeer(windows, { runProcess: async () => ({ ...success(), code: 255, stderr: 'Connection refused' }) });
  assert.equal(offline.reachable, false);
  assert.equal(offline.transport, 'pull-only');
  assert.equal(offline.windowsOpenSshHint, WINDOWS_OPENSSH_SETUP_SNIPPET);

  const stale = { ...unix, remoteTakomiPath: '/stale/takomi' };
  const calls = [];
  const ret = await runRemoteTakomi(stale, ['sync', 'head', '--json'], {
    runProcess: async (_command, args) => {
      calls.push(args.at(-1));
      return calls.length === 2 ? success(unixProbe) : { ...success(), code: 127 };
    },
  });
  assert.equal(ret.code, 127);
  assert.equal(calls.length, 3, 'final failure must not trigger another retry');
  assert.match(calls[0], /\/stale\/takomi/);
  assert.match(calls[1], /^sh -lc /);
  assert.ok(calls[2].includes(`PATH="${pnpm}:${nvm}:$PATH" '${pnpm}/takomi' 'sync' 'head' '--json'`));
});

test('push, pull, refresh, and catch-up route real bundles through the SSH boundary', async (t) => {
  const local = machine('transfer-local');
  const peer = machine('transfer-peer');
  const skill = path.join(local.cwd, 'shared-v1');
  await writeSkill(skill, 'Skill to push');
  json(local, ['skills', 'adopt', skill]);
  await onMachine(local, () => writeSyncConfig({
    bundleRevision: 1,
    peers: [{ host: 'peer.test', name: 'Workstation' }, { host: 'windows.test', transport: 'pull-only' }],
  }));

  const calls = [];
  const runProcess = async (command, args, { stdin }) => {
    assert.equal(command, 'ssh');
    assert.equal(args.at(-2), 'peer.test');
    const [sync, operation, ...flags] = [...args.at(-1).matchAll(/'([^']*)'/g)].slice(1).map((match) => match[1]);
    assert.equal(sync, 'sync');
    calls.push(operation);
    return success(cli(peer, [sync, operation, ...flags], { input: stdin }));
  };
  t.mock.method(console, 'log', () => {});
  await onMachine(local, async () => {
    const pushed = await runSyncPushCommand(null, { silent: true }, { runProcess });
    assert.equal(pushed.ok, true, JSON.stringify(pushed.results));
    assert.deepEqual(pushed.results[0].result.added, ['shared-v1']);
    assert.equal(pushed.results[1].reason, 'pull-only');
    assert.deepEqual(calls.splice(0), ['receive']);
    assert.equal((await readSyncConfig()).peers[0].lastPushedRevision, 1);
  });
  assert.equal(await readSkill(path.join(peer.store, 'shared-v1')), 'Skill to push');
  json(peer, ['skills', 'rename', 'shared-v1', 'shared-v2']);

  await onMachine(local, async () => {
    const pulled = await runSyncPullCommand('peer.test', { silent: true }, { runProcess });
    assert.equal(pulled.ok, true, JSON.stringify(pulled.results));
    assert.deepEqual(pulled.results[0].result.migrations.migrated.map(({ to }) => to), ['shared-v2']);
    assert.deepEqual(calls.splice(0), ['export']);
    assert.equal(await fs.pathExists(path.join(local.store, 'shared-v1')), false);
    const current = (await readSyncConfig()).peers[0];
    assert.equal(current.lastPulledRevision, 1);
    assert.equal(current.lastPulledBundleHash, pulled.results[0].result.bundleHash);
    const noChange = await checkAndCatchUpFromPeers({ runProcess });
    assert.equal(noChange.checked, 1);
    assert.deepEqual(noChange.pulled, []);
    assert.deepEqual(noChange.errors, []);
    assert.deepEqual(calls.splice(0), ['head']);
  });

  // Edit without bumping the peer's revision. The bundle hash must still trigger a fetch.
  await writeSkill(path.join(peer.store, 'shared-v2'), 'Changed at the same revision');
  await onMachine(local, async () => {
    const skipped = await runRefreshInstalledCommand('skills', { sync: false, json: true, runProcess });
    assert.equal(skipped.peerSync, undefined);
    assert.deepEqual(calls, []);
    // Refresh must release its lock before catch-up applies the peer's bundle.
    const refreshed = await runRefreshInstalledCommand('skills', { json: true, runProcess });
    assert.deepEqual(refreshed.peerSync.errors, []);
    assert.deepEqual(refreshed.peerSync.pulled[0].result.updated, ['shared-v2']);
    assert.deepEqual(calls.splice(0), ['head', 'export']);
    assert.equal(await readSkill(path.join(local.store, 'shared-v2')), 'Changed at the same revision');
    const updated = (await readSyncConfig()).peers[0];
    assert.equal(updated.lastPulledRevision, 1);
    assert.equal(updated.lastPulledBundleHash, refreshed.peerSync.pulled[0].result.bundleHash);
  });

  await onMachine(peer, async () => writeSyncConfig({ ...await readSyncConfig(), bundleRevision: 2 }));
  await onMachine(local, async () => {
    const catchUp = await checkAndCatchUpFromPeers({ runProcess });
    assert.deepEqual(catchUp.errors, []);
    assert.deepEqual(calls.splice(0), ['head', 'export']);
    assert.deepEqual(catchUp.pulled[0].result.unchanged, ['shared-v2']);
    assert.equal((await readSyncConfig()).peers[0].lastPulledRevision, 2);
  });
});

test('incoming bundles skip skills retired by bundled release migrations', async () => {
  const stalePeer = machine('retired-source');
  const upgraded = machine('retired-receiver');
  const staleBundle = await bundleFrom(stalePeer, { 'old-draft': 'Stale copy', 'still-active': 'Active skill' }, 1);
  const manifest = path.join(upgraded.cwd, 'skills-migrations.json');
  await fs.writeJson(manifest, {
    schemaVersion: 1,
    migrations: [migration('old-draft', 'unslop', 'absorbed')],
  });

  const oldManifest = PATHS.skillsMigrations;
  PATHS.skillsMigrations = manifest;
  try {
    await onMachine(upgraded, async () => {
      const state = createDefaultState();
      state.harnesses.linked = ['pi'];
      const result = await applySyncBundle(staleBundle, { state });
      assert.deepEqual(result.added, ['still-active']);
      assert.deepEqual(result.skippedRetired, ['old-draft']);
      assert.equal(await fs.pathExists(path.join(upgraded.store, 'old-draft')), false);
      assert.equal(await fs.pathExists(path.join(upgraded.harness, 'old-draft')), false);
      assert.equal(await readSkill(path.join(upgraded.store, 'still-active')), 'Active skill');
    });
  } finally {
    PATHS.skillsMigrations = oldManifest;
  }
});
