import path from 'node:path';
import pc from 'picocolors';
import prompts from 'prompts';
import { applySyncBundle, computeBundleSummary, createSyncBundle, decodeSyncBundle, encodeSyncBundle } from '../sync-bundle.js';
import { findPeer, listDraftSkills, readSyncConfig, removePeer, upsertPeer, writeSyncConfig } from '../sync-config.js';
import {
  applyPulledBundle, buildSshTarget, discoverTailscalePeers, normalizePeerOs, probeRemotePeer,
  pullBundleFromPeer, pushBundleToPeer, WINDOWS_OPENSSH_SETUP_SNIPPET,
} from '../sync-transport.js';
import { getPendingMigrationWarnings } from '../skills-migrations.js';
import { readState, withStateLock, writeState } from '../state.js';
import { isInteractiveTerminal, printJson, requireInteractiveOrFlags } from './common.js';

function printPeers(peers) {
  if (!peers.length) {
    console.log('No sync peers configured. Run `takomi sync peers --add <host>` to add one.');
    return;
  }
  console.table(peers.map((peer) => ({
    name: peer.name,
    host: peer.user ? `${peer.user}@${peer.host}` : peer.host,
    os: peer.os || '-',
    transport: peer.transport,
    'remote path': peer.remoteTakomiPath || '-',
    'last sync': peer.lastSyncAt || '-',
    'last error': peer.lastError || '-',
  })));
}

function sshPeer(host, options) {
  const at = host.lastIndexOf('@');
  return {
    host: host.slice(at + 1), user: options.user || (at >= 0 ? host.slice(0, at) : null),
    ...(options.name ? { name: options.name } : {}), os: normalizePeerOs(options.os), source: 'ssh',
    transport: options.pullOnly ? 'pull-only' : 'ssh',
  };
}

export async function runSyncPeersCommand(options = {}, { runProcess } = {}) {
  if (options.windowsSshHelp) {
    if (options.json) printJson({ windowsOpenSshHint: WINDOWS_OPENSSH_SETUP_SNIPPET });
    else console.log(`Run in PowerShell as Administrator:\n${WINDOWS_OPENSSH_SETUP_SNIPPET}`);
    return WINDOWS_OPENSSH_SETUP_SNIPPET;
  }
  if (options.add && options.remove) {
    return requireInteractiveOrFlags('Choose either --add or --remove.', 'takomi sync peers --list', options);
  }
  if (options.remove) {
    const removed = await withStateLock(async () => {
      const config = await readSyncConfig();
      const peer = removePeer(config, options.remove);
      if (peer) await writeSyncConfig(config);
      return peer;
    });
    if (!removed) return requireInteractiveOrFlags(`Unknown sync peer: ${options.remove}`, 'takomi sync peers --list', options);
    if (options.json) printJson({ ok: true, removed });
    else console.log(`Removed ${removed.name}.`);
    return removed;
  }

  let candidates;
  if (options.add) {
    candidates = [sshPeer(options.add.trim(), options)];
  } else {
    const config = await readSyncConfig();
    if (options.list || options.json || !isInteractiveTerminal()) {
      if (options.json) printJson({ peers: config.peers });
      else printPeers(config.peers);
      return config.peers;
    }

    const discovered = await discoverTailscalePeers({ runProcess });
    if (!discovered.available) console.log(pc.dim(`Tailscale discovery unavailable: ${discovered.error}`));
    const { selected } = await prompts({
      type: 'multiselect', name: 'selected', message: 'Choose sync peers:',
      choices: [
        ...discovered.peers.map((peer) => ({
          title: `${peer.name} (${peer.os || 'unknown OS'}, ${peer.online ? 'online' : 'offline'})`,
          value: { ...peer, source: 'tailscale', transport: 'ssh' },
          selected: Boolean(findPeer(config, peer.id) || findPeer(config, peer.host)),
          description: peer.host,
        })),
        { title: 'Enter an SSH host manually', value: 'manual' },
      ],
    });
    if (!selected?.length) return null;
    candidates = selected.filter((peer) => peer !== 'manual');
    if (selected.includes('manual')) {
      const { host, os } = await prompts([
        { type: 'text', name: 'host', message: 'SSH host (or user@host):', validate: (value) => Boolean(value.trim()) },
        { type: 'select', name: 'os', message: 'Remote OS:', choices: [
          { title: 'Linux / macOS', value: null }, { title: 'Windows', value: 'windows' },
        ] },
      ]);
      if (!host || os === undefined) return null;
      candidates.push(sshPeer(host.trim(), { ...options, os }));
    }
    if (!options.yes) {
      const { confirm } = await prompts({ type: 'confirm', name: 'confirm', message: 'Save these sync peers?', initial: true });
      if (!confirm) return null;
    }
  }

  const existing = await readSyncConfig();
  const probes = [];
  for (const candidate of candidates) {
    const prior = findPeer(existing, candidate.id) || findPeer(existing, candidate.host);
    const peer = { ...prior, ...candidate, os: candidate.os || prior?.os, user: candidate.user || prior?.user };
    try {
      buildSshTarget(peer);
    } catch (error) {
      return requireInteractiveOrFlags(error.message, 'takomi sync peers --add user@host', options);
    }
    const probe = peer.transport === 'pull-only' ? null : await probeRemotePeer(peer, { runProcess });
    probes.push({ peer: probe ? {
      ...peer,
      os: probe.os,
      transport: !probe.reachable && probe.os === 'windows' ? 'pull-only' : probe.transport,
      remoteTakomiPath: probe.remoteTakomiPath,
      remoteBinDir: probe.remoteBinDir,
      lastError: probe.error,
    } : peer, probe });
  }
  const added = await withStateLock(async () => {
    const config = await readSyncConfig();
    const peers = probes.map(({ peer }) => upsertPeer(config, {
      id: peer.id, host: peer.host, name: peer.name, user: peer.user, os: peer.os,
      source: peer.source, transport: peer.transport, remoteTakomiPath: peer.remoteTakomiPath,
      remoteBinDir: peer.remoteBinDir, lastError: peer.lastError,
    }));
    await writeSyncConfig(config);
    return peers;
  });
  if (options.json) {
    const windowsOpenSshHint = probes.find(({ probe }) => probe?.windowsOpenSshHint)?.probe.windowsOpenSshHint;
    printJson({ ok: true, peers: added, windowsOpenSshHint });
  } else {
    printPeers(added);
    if (probes.some(({ probe }) => probe?.windowsOpenSshHint)) {
      console.log(pc.yellow('Windows SSH is unavailable. These peers can pull from this machine if it is configured there.'));
      console.log(`To enable Windows SSH, run in PowerShell as Administrator:\n${WINDOWS_OPENSSH_SETUP_SNIPPET}`);
    }
  }
  return added;
}

export async function runSyncConfigCommand(options = {}) {
  if (options.autoCatchUp !== undefined && !['on', 'off'].includes(options.autoCatchUp)) {
    return requireInteractiveOrFlags('Use on or off for --auto-catch-up.', 'takomi sync config --auto-catch-up off', options);
  }
  if (options.draftsDir !== undefined && options.clearDraftsDir) {
    return requireInteractiveOrFlags('Choose either --drafts-dir or --clear-drafts-dir.', 'takomi sync config --drafts-dir ./drafts', options);
  }
  const changes = options.draftsDir !== undefined || options.clearDraftsDir || options.autoCatchUp !== undefined;
  const config = changes ? await withStateLock(async () => {
    const current = await readSyncConfig();
    if (options.draftsDir !== undefined) current.draftsDir = path.resolve(options.draftsDir);
    if (options.clearDraftsDir) current.draftsDir = null;
    if (options.autoCatchUp !== undefined) current.autoCatchUp = options.autoCatchUp === 'on';
    return writeSyncConfig(current);
  }) : await readSyncConfig();
  if (options.json) printJson(config);
  else printSyncConfig(config);
  return config;
}

function printSyncConfig(config) {
  console.log(`Auto catch-up: ${config.autoCatchUp ? 'on' : 'off'}`);
  console.log(`Drafts directory: ${config.draftsDir || 'not set'}`);
}

async function getSelectedPeers(peerArg, options) {
  const config = await readSyncConfig();
  if (!peerArg) return config.peers;
  const peer = findPeer(config, peerArg) || config.peers.find((entry) => entry.name === peerArg);
  if (peer) return [peer];
  if (!options.silent) requireInteractiveOrFlags(`Unknown sync peer: ${peerArg}`, 'takomi sync peers --list', options);
  return null;
}

async function saveTransferMetadata(outcomes, pushedRevision) {
  if (!outcomes.length) return;
  await withStateLock(async () => {
    const config = await readSyncConfig();
    let changed = false;
    for (const outcome of outcomes) {
      const { peer } = outcome;
      const stored = findPeer(config, peer.id);
      if (!stored) continue;
      stored.remoteTakomiPath = peer.remoteTakomiPath;
      stored.remoteBinDir = peer.remoteBinDir;
      stored.lastError = outcome.error;
      if (outcome.ok && pushedRevision !== undefined) {
        stored.lastPushedRevision = pushedRevision;
        stored.lastSyncAt = new Date().toISOString();
      }
      changed = true;
    }
    if (changed) await writeSyncConfig(config);
  });
}

async function buildLocalBundle(version) {
  const [{ state }, config] = await Promise.all([readState(version), readSyncConfig()]);
  return createSyncBundle(state, config);
}

export async function runSyncPushCommand(peerArg, options = {}, { version, runProcess } = {}) {
  const peers = await getSelectedPeers(peerArg, options);
  if (!peers) return { ok: false, error: `Unknown sync peer: ${peerArg}`, results: [] };
  const dryRun = Boolean(options.dryRun);
  const bundle = await buildLocalBundle(version);
  const encoded = encodeSyncBundle(bundle);
  const results = [];
  for (const peer of peers) {
    results.push(await pushBundleToPeer(peer, encoded, { runProcess, dryRun, force: options.force }));
  }
  if (!dryRun) await saveTransferMetadata(results.filter((entry) => !entry.skipped), bundle.revision);
  return reportTransfers(results, options, 'push');
}

export async function runSyncPullCommand(peerArg, options = {}, { version, runProcess } = {}) {
  const peers = await getSelectedPeers(peerArg, options);
  if (!peers) return { ok: false, error: `Unknown sync peer: ${peerArg}`, results: [] };
  const dryRun = Boolean(options.dryRun);
  const results = [];
  const failures = [];
  for (const peer of peers) {
    if (peer.transport !== 'ssh') {
      results.push({ ok: false, skipped: true, reason: 'pull-only', peer });
      continue;
    }
    const fetched = await pullBundleFromPeer(peer, { runProcess });
    if (!fetched.ok) {
      failures.push(fetched);
      results.push(fetched);
      continue;
    }
    try {
      const result = await applyPulledBundle(peer, fetched.bundle, { version, dryRun, force: options.force });
      results.push({ ok: result.ok, peer, result, error: result.ok ? null : 'Could not sync one or more harnesses.' });
    } catch (error) {
      const failure = { ok: false, peer, error: error.message };
      results.push(failure);
      failures.push(failure);
    }
  }
  if (!dryRun) await saveTransferMetadata(failures);
  return reportTransfers(results, options, 'pull');
}

function reportTransfers(results, options, direction) {
  const dryRun = Boolean(options.dryRun);
  const outcome = { ok: results.every((entry) => entry.ok || entry.skipped), dryRun, results };
  if (!options.silent) {
    if (options.json) printJson(outcome);
    else if (!results.length) printPeers([]);
    else for (const entry of results) {
      const label = entry.peer.name;
      if (entry.skipped) console.log(pc.yellow(`${label}: skipped (pull-only). Run \`takomi sync pull\` on that machine to catch up.`));
      else if (!entry.ok) console.log(pc.red(`${label}: ${entry.offline ? 'offline' : 'error'}. ${entry.error}`));
      else console.log(pc.green(`${label}: ${dryRun ? `would ${direction}` : direction === 'push' ? 'pushed' : 'pulled'}.`));
      if (entry.result && !entry.result.error) printBundleOutcome(entry.result);
    }
    if (!outcome.ok) process.exitCode = 1;
  }
  return outcome;
}

function printBundleOutcome(result) {
  const counts = ['added', 'updated', 'unchanged'].map((key) => `${result[key]?.length || 0} ${key}`);
  console.log(`  ${counts.join(', ')}, ${result.migrations?.migrated?.length || 0} migrations`);
  if (result.skippedRetired?.length) console.log(pc.dim(`  Skipped retired skills: ${result.skippedRetired.join(', ')}`));
  if (result.preservedManual?.length) console.log(pc.yellow(`  Preserved manual skills: ${result.preservedManual.join(', ')}`));
  const modified = [...new Set([...(result.preservedModified || []), ...(result.migrations?.preservedModified || []).map(({ from }) => from)])];
  if (modified.length) console.log(pc.yellow(`  Preserved modified skills: ${modified.join(', ')}`));
  for (const { id, error } of result.sync?.failures || []) console.log(pc.red(`  ${id}: ${error}`));
}

export async function runSyncExportCommand(_options = {}, { version } = {}) {
  process.stdout.write(encodeSyncBundle(await buildLocalBundle(version)));
}

export async function runSyncHeadCommand(_options = {}, { version } = {}) {
  const summary = computeBundleSummary(await buildLocalBundle(version));
  printJson(summary);
  return summary;
}

export async function runSyncReceiveCommand(options = {}, { version } = {}) {
  const dryRun = Boolean(options.dryRun);
  let result;
  try {
    process.stdin.setEncoding('utf8');
    let encoded = '';
    for await (const chunk of process.stdin) encoded += chunk;
    const bundle = decodeSyncBundle(encoded);
    const apply = async () => {
      const { state } = await readState(version);
      const applied = await applySyncBundle(bundle, { state, version, dryRun, force: options.force });
      if (!dryRun) await writeState(state, version);
      return applied;
    };
    result = dryRun ? await apply() : await withStateLock(apply);
  } catch (error) {
    result = { ok: false, dryRun, error: error.message };
  }
  if (options.json) printJson(result);
  else if (result.error) console.error(pc.red(`Could not receive bundle: ${result.error}`));
  else {
    console.log(`${dryRun ? 'Would receive' : 'Received'} revision ${result.revision} from ${result.sourceHost}.`);
    printBundleOutcome(result);
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}

export async function runSyncStatusCommand(options = {}, { version } = {}) {
  const [{ state }, config] = await Promise.all([readState(version), readSyncConfig()]);
  const [draftSkills, pendingMigrations] = await Promise.all([
    listDraftSkills(config.draftsDir),
    getPendingMigrationWarnings(state),
  ]);
  const result = { syncedSkillCount: Object.keys(state.skills.synced).length, ...config, draftSkills, pendingMigrations };
  if (options.json) printJson(result);
  else {
    console.log(`Synced skills: ${result.syncedSkillCount}`);
    console.log(`Bundle revision: ${result.bundleRevision}`);
    printSyncConfig(result);
    if (result.draftsDir) console.log(`Draft skills: ${draftSkills.join(', ') || 'none'}`);
    printPeers(result.peers);
  }
  return result;
}
