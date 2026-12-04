import fs from 'fs-extra';
import path from 'path';
import { atomicReplaceFile, getTakomiHome } from './state.js';

export function getSyncConfigPath() {
  return path.join(getTakomiHome(), 'sync-config.json');
}

export function createDefaultSyncConfig() {
  return { schemaVersion: 1, draftsDir: null, bundleRevision: 0, autoCatchUp: true, peers: [] };
}

function optionalString(value) {
  return (typeof value === 'string' && value.trim()) || null;
}

function normalizeRevision(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizePeer(peer) {
  const host = optionalString(peer?.host);
  if (!host) throw new Error('A sync peer needs a host.');
  return {
    id: optionalString(peer.id) || host,
    name: optionalString(peer.name) || host,
    host,
    user: optionalString(peer.user),
    os: optionalString(peer.os),
    transport: peer.transport === 'pull-only' ? 'pull-only' : 'ssh',
    source: peer.source === 'tailscale' ? 'tailscale' : 'ssh',
    remoteTakomiPath: optionalString(peer.remoteTakomiPath),
    remoteBinDir: optionalString(peer.remoteBinDir),
    lastPushedRevision: normalizeRevision(peer.lastPushedRevision),
    lastPulledRevision: normalizeRevision(peer.lastPulledRevision),
    lastPulledBundleHash: optionalString(peer.lastPulledBundleHash),
    lastSyncAt: optionalString(peer.lastSyncAt),
    lastError: optionalString(peer.lastError),
  };
}

export function normalizeSyncConfig(raw) {
  const config = createDefaultSyncConfig();
  config.draftsDir = optionalString(raw?.draftsDir);
  config.bundleRevision = normalizeRevision(raw?.bundleRevision);
  config.autoCatchUp = typeof raw?.autoCatchUp === 'boolean' ? raw.autoCatchUp : config.autoCatchUp;
  if (Array.isArray(raw?.peers)) {
    for (const peer of raw.peers) {
      if (optionalString(peer?.host)) upsertPeer(config, peer);
    }
  }
  return config;
}

export async function readSyncConfig() {
  try {
    return normalizeSyncConfig(await fs.readJson(getSyncConfigPath()));
  } catch (error) {
    if (error.code === 'ENOENT') return createDefaultSyncConfig();
    throw error;
  }
}

export async function writeSyncConfig(config) {
  const normalized = normalizeSyncConfig(config);
  const dest = getSyncConfigPath();
  await fs.ensureDir(path.dirname(dest));
  const tmp = `${dest}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    await fs.writeJson(tmp, normalized, { spaces: 2 });
    await atomicReplaceFile(tmp, dest);
  } catch (error) {
    await fs.remove(tmp).catch(() => {});
    throw error;
  }
  return normalized;
}

export function bumpBundleRevision(config) {
  config.bundleRevision = normalizeRevision(config.bundleRevision) + 1;
  return config.bundleRevision;
}

export function findPeer(config, idOrHost) {
  const key = optionalString(idOrHost);
  if (!key) return null;
  return config.peers.find((peer) => peer.id === key)
    || config.peers.find((peer) => peer.host.toLowerCase() === key.toLowerCase())
    || null;
}

export function upsertPeer(config, peer) {
  const previous = findPeer(config, peer?.id) || findPeer(config, peer?.host);
  const next = normalizePeer({ ...previous, ...peer });
  if (previous) config.peers[config.peers.indexOf(previous)] = next;
  else config.peers.push(next);
  return next;
}

export function removePeer(config, idOrHost) {
  const peer = findPeer(config, idOrHost);
  if (peer) config.peers.splice(config.peers.indexOf(peer), 1);
  return peer;
}

export async function listDraftSkills(draftsDir) {
  if (!draftsDir) return [];
  let entries;
  try {
    entries = await fs.readdir(draftsDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const names = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const skillFile = path.join(draftsDir, entry.name, 'SKILL.md');
    const stat = await fs.stat(skillFile).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (stat?.isFile()) names.push(entry.name);
  }
  return names.sort();
}
