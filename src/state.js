import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import lockfile from 'proper-lockfile';
import { PATHS } from './utils.js';
import { CORE_SKILLS, listBundledSkillNames } from './skills-catalog.js';
import { copyOwnedTree, hashPath, normalizeOwnedMap } from './owned-tree.js';

export const STATE_SCHEMA_VERSION = 3;

export function getTakomiHome() {
  return process.env.TAKOMI_HOME_DIR || process.env.TAKOMI_STORE_PATH || path.join(os.homedir(), '.takomi');
}

export function getStatePath() {
  return path.join(getTakomiHome(), 'state.json');
}

export function getStoreSkillsDir() {
  return path.join(getTakomiHome(), 'skills');
}

function getLegacyPaths() {
  const home = getTakomiHome();
  return {
    storeManifest: path.join(home, 'manifest.json'),
    skillsManifest: path.join(home, 'skills-manifest.json'),
    piManifest: path.join(home, 'pi-manifest.json'),
  };
}

export function normalizeSyncMode(value) {
  return ['auto', 'symlink', 'copy'].includes(value) ? value : 'auto';
}

function uniqueSorted(values = []) {
  return [...new Set((values || []).filter(Boolean))].sort();
}

export function createDefaultState(version = 'unknown') {
  const now = new Date().toISOString();
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    takomiVersion: version,
    createdAt: now,
    updatedAt: now,
    syncMode: 'auto',
    pi: {
      configured: false,
      installed: false,
      extensions: [],
      ownedExtensions: {},
      ownedAssets: {},
      features: [],
      preserved: {},
    },
    skills: {
      shared: [],
      remoteSources: {},
      storeOwned: {},
      synced: {},
      localMigrations: [],
      appliedMigrations: {},
    },
    harnesses: {
      linked: [],
      overrides: {},
      owned: {},
    },
  };
}

function normalizeOverrides(overrides) {
  if (!overrides || typeof overrides !== 'object') return {};
  const next = {};
  for (const [harnessId, entry] of Object.entries(overrides)) {
    if (!entry || typeof entry !== 'object') continue;
    const add = uniqueSorted(entry.add);
    const exclude = uniqueSorted(entry.exclude).filter((name) => !add.includes(name));
    if (add.length || exclude.length) {
      next[harnessId] = { add, exclude };
    }
  }
  return next;
}

function normalizeHarnessOwned(owned) {
  if (!owned || typeof owned !== 'object') return {};
  const next = {};
  for (const [harnessId, map] of Object.entries(owned)) {
    const raw = map?.skills && typeof map.skills === 'object' ? map.skills : map;
    next[harnessId] = normalizeOwnedMap(raw);
  }
  return next;
}

function normalizeRecords(raw, normalizeEntry) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, value]) => {
    const entry = normalizeEntry(value);
    return entry ? [[key, entry]] : [];
  }));
}

export function normalizeSkillMigration(entry) {
  const id = typeof entry?.id === 'string' && entry.id.trim();
  const from = typeof entry?.from === 'string' && entry.from.trim();
  if (!id || !from || !['rename', 'absorbed', 'remove'].includes(entry.kind)) return null;
  return {
    id,
    kind: entry.kind,
    from,
    to: (typeof entry.to === 'string' && entry.to.trim()) || null,
    reason: typeof entry.reason === 'string' ? entry.reason : '',
    createdAt: typeof entry.createdAt === 'string' ? entry.createdAt : null,
    sourceHost: typeof entry.sourceHost === 'string' ? entry.sourceHost : null,
  };
}

export function normalizeState(raw, version = 'unknown') {
  const base = createDefaultState(version);
  if (!raw || typeof raw !== 'object') return base;

  const piExtensions = uniqueSorted(raw.pi?.extensions);
  return {
    schemaVersion: STATE_SCHEMA_VERSION,
    takomiVersion: raw.takomiVersion || base.takomiVersion,
    createdAt: raw.createdAt || base.createdAt,
    updatedAt: raw.updatedAt || base.updatedAt,
    syncMode: normalizeSyncMode(raw.syncMode || base.syncMode),
    pi: {
      configured: Boolean(raw.pi?.configured || raw.pi?.installed || piExtensions.length > 0),
      installed: Boolean(raw.pi?.installed),
      extensions: piExtensions,
      ownedExtensions: normalizeOwnedMap(raw.pi?.ownedExtensions),
      ownedAssets: raw.pi?.ownedAssets && typeof raw.pi.ownedAssets === 'object' ? { ...raw.pi.ownedAssets } : {},
      features: uniqueSorted(raw.pi?.features),
      preserved: raw.pi?.preserved && typeof raw.pi.preserved === 'object' ? { ...raw.pi.preserved } : {},
    },
    skills: {
      shared: uniqueSorted(raw.skills?.shared),
      remoteSources: raw.skills?.remoteSources && typeof raw.skills.remoteSources === 'object' ? { ...raw.skills.remoteSources } : {},
      storeOwned: normalizeOwnedMap(raw.skills?.storeOwned),
      synced: normalizeRecords(raw.skills?.synced, (entry) => {
        if (typeof entry?.hash !== 'string' || !entry.hash) return null;
        return {
          hash: entry.hash,
          origin: ['local', 'peer', 'draft'].includes(entry.origin) ? entry.origin : 'local',
          originHost: typeof entry.originHost === 'string' ? entry.originHost : null,
          updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : null,
          revision: Number.isSafeInteger(entry.revision) && entry.revision >= 0 ? entry.revision : 0,
        };
      }),
      localMigrations: Array.isArray(raw.skills?.localMigrations)
        ? raw.skills.localMigrations.map(normalizeSkillMigration).filter(Boolean)
        : [],
      appliedMigrations: normalizeRecords(raw.skills?.appliedMigrations, (entry) => {
        if (!['migrated', 'preserved-modified'].includes(entry?.status)) return null;
        if (!['rename', 'absorbed', 'remove'].includes(entry.kind) || typeof entry.from !== 'string' || !entry.from.trim()) return null;
        return {
          status: entry.status,
          from: entry.from.trim(),
          to: (typeof entry.to === 'string' && entry.to.trim()) || null,
          kind: entry.kind,
          appliedAt: typeof entry.appliedAt === 'string' ? entry.appliedAt : null,
          reason: typeof entry.reason === 'string' ? entry.reason : '',
        };
      }),
    },
    harnesses: {
      linked: uniqueSorted(raw.harnesses?.linked),
      overrides: normalizeOverrides(raw.harnesses?.overrides),
      owned: normalizeHarnessOwned(raw.harnesses?.owned),
    },
  };
}

async function readJsonSafe(filePath) {
  try {
    if (await fs.pathExists(filePath)) return await fs.readJson(filePath);
  } catch {}
  return null;
}

async function migrateLegacyState(version = 'unknown') {
  const legacy = getLegacyPaths();
  const [storeManifest, skillsManifest, piManifest] = await Promise.all([
    readJsonSafe(legacy.storeManifest),
    readJsonSafe(legacy.skillsManifest),
    readJsonSafe(legacy.piManifest),
  ]);

  if (!storeManifest && !skillsManifest && !piManifest) return null;

  const state = createDefaultState(version);
  state.createdAt = storeManifest?.createdAt || skillsManifest?.installedAt || piManifest?.installedAt || state.createdAt;
  state.syncMode = normalizeSyncMode(storeManifest?.syncMode || 'auto');

  if (piManifest) {
    state.pi.configured = true;
    state.pi.installed = true;
    const ownedExtensions = {};
    const extensions = [];
    for (const [key, hash] of Object.entries(piManifest.owned || {})) {
      if (key.startsWith('extension:')) {
        const extId = key.slice('extension:'.length);
        extensions.push(extId);
        if (typeof hash === 'string') {
          ownedExtensions[extId] = { hash, installedAt: piManifest.installedAt };
        }
      } else {
        state.pi.ownedAssets[key] = hash;
      }
    }
    state.pi.extensions = uniqueSorted(extensions);
    state.pi.ownedExtensions = ownedExtensions;
    state.pi.preserved = piManifest.preserved || {};
  }

  const storeOwnedSkills = normalizeOwnedMap(storeManifest?.bundledOwned?.skills);
  const directSelectedSkills = Array.isArray(skillsManifest?.selectedSkills) ? skillsManifest.selectedSkills : [];
  const legacyInstalledSkills = Array.isArray(storeManifest?.installed?.skills) ? storeManifest.installed.skills : [];
  const storeSkillNames = Object.keys(storeOwnedSkills);

  // Preserve bundled, direct, and legacy-imported skills.
  const mergedShared = new Set([
    ...(storeSkillNames.length > 0 ? storeSkillNames : directSelectedSkills),
    ...legacyInstalledSkills,
  ]);
  state.skills.shared = uniqueSorted([...mergedShared]);
  state.skills.storeOwned = storeOwnedSkills;

  // If both manifest.json and skills-manifest.json existed with distinct skills, keep Pi-only skills as a Pi override.
  const piOnlyDirectSkills = directSelectedSkills.filter((name) => !mergedShared.has(name));
  if (piOnlyDirectSkills.length > 0) {
    state.harnesses.overrides.pi = { add: uniqueSorted(piOnlyDirectSkills), exclude: [] };
  }

  // Record legacy imported/non-bundled store skills as remoteSources so they remain selectable and are not pruned.
  const bundledSet = new Set(await listBundledSkillNames().catch(() => []));
  const storeDir = getStoreSkillsDir();
  for (const name of legacyInstalledSkills) {
    if (bundledSet.has(name) || storeOwnedSkills[name]) continue;
    if (await fs.pathExists(path.join(storeDir, name))) {
      state.skills.remoteSources[name] = {
        repo: 'legacy-import',
        ref: 'unknown',
        subpath: '',
        method: 'legacy',
        installedAt: storeManifest?.updatedAt || state.createdAt,
      };
    }
  }

  const linked = new Set(Array.isArray(storeManifest?.linkedHarnesses) ? storeManifest.linkedHarnesses : []);
  if (skillsManifest && directSelectedSkills.length > 0) {
    linked.add('pi');
  }
  state.harnesses.linked = uniqueSorted([...linked]);

  if (storeManifest?.harnessOwned) {
    state.harnesses.owned = normalizeHarnessOwned(storeManifest.harnessOwned);
  }
  if (skillsManifest?.owned && !state.harnesses.owned.pi) {
    state.harnesses.owned.pi = normalizeOwnedMap(skillsManifest.owned);
  }

  return normalizeState(state, version);
}

export async function readState(version = 'unknown') {
  const statePath = getStatePath();
  const existing = await readJsonSafe(statePath);
  if (existing) {
    return { state: normalizeState(existing, version), exists: true, migrated: false };
  }

  const migrated = await migrateLegacyState(version);
  if (migrated) {
    return { state: migrated, exists: true, migrated: true };
  }

  return { state: createDefaultState(version), exists: false, migrated: false };
}

export async function atomicReplaceFile(tmpPath, destPath) {
  let lastError = null;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await fs.promises.rename(tmpPath, destPath);
      return;
    } catch (error) {
      lastError = error;
      if (process.platform === 'win32' && (error?.code === 'EPERM' || error?.code === 'EBUSY')) {
        await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/**
 * Atomically publishes state.json via a sibling temp file + atomic rename so
 * concurrent readers never observe a missing or truncated JSON file.
 */
export async function writeState(state, version = 'unknown') {
  const normalized = normalizeState(state, version);
  normalized.updatedAt = new Date().toISOString();
  if (version && version !== 'unknown') normalized.takomiVersion = version;
  const statePath = getStatePath();
  await fs.ensureDir(path.dirname(statePath));
  const tmpPath = `${statePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await fs.writeJson(tmpPath, normalized, { spaces: 2 });
  try {
    await atomicReplaceFile(tmpPath, statePath);
  } catch (error) {
    await fs.remove(tmpPath).catch(() => {});
    throw error;
  }
  return normalized;
}

/**
 * Serializes mutating read-reconcile-write flows across parallel Takomi CLI
 * processes using a filesystem lock inside ~/.takomi/.
 */
export async function withStateLock(fn) {
  const home = getTakomiHome();
  await fs.ensureDir(home);
  const lockTarget = path.join(home, '.state-lock-target');
  if (!await fs.pathExists(lockTarget)) {
    await fs.writeFile(lockTarget, '', { flag: 'a' });
  }
  const release = await lockfile.lock(lockTarget, {
    retries: { retries: 40, factor: 1.2, minTimeout: 25, maxTimeout: 250 },
    stale: 30_000,
  });
  try {
    return await fn();
  } finally {
    await release().catch(() => {});
  }
}

export async function ensureStateMigrated(version = 'unknown') {
  return readState(version);
}

export function resolveEffectiveSkillsForHarness(state, harnessId) {
  const shared = new Set(state?.skills?.shared || []);
  const override = state?.harnesses?.overrides?.[harnessId];
  if (override) {
    for (const excluded of override.exclude || []) shared.delete(excluded);
    for (const added of override.add || []) shared.add(added);
  }
  return uniqueSorted([...shared]);
}

export function getAllNeededStoreSkills(state) {
  const needed = new Set(state?.skills?.shared || []);
  for (const harnessId of state?.harnesses?.linked || []) {
    for (const skill of resolveEffectiveSkillsForHarness(state, harnessId)) {
      needed.add(skill);
    }
  }
  for (const override of Object.values(state?.harnesses?.overrides || {})) {
    for (const added of override?.add || []) needed.add(added);
  }
  return uniqueSorted([...needed]);
}

export async function listStoreSkillNames() {
  const dir = getStoreSkillsDir();
  try {
    if (!await fs.pathExists(dir)) return [];
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

export async function resolveSkillPreset(preset) {
  if (preset === 'core') {
    const bundled = new Set(await listBundledSkillNames());
    return CORE_SKILLS.filter((skill) => bundled.has(skill));
  }
  if (preset === 'all') return await listBundledSkillNames();
  if (preset === 'none') return [];
  if (Array.isArray(preset)) return uniqueSorted(preset);
  return [];
}

/**
 * Reconciles bundled skills into ~/.takomi/skills/ so every needed bundled skill
 * exists in the canonical store before syncing out to harnesses.
 * Synced skills take precedence over bundled copies with the same name.
 */
export async function reconcileStoreSkills(state, neededSkills, options = {}) {
  const { dryRun = false, prune = true, force = false } = options;
  const storeDir = getStoreSkillsDir();
  const bundledSet = new Set(await listBundledSkillNames());
  const needed = uniqueSorted(neededSkills);
  const neededSet = new Set(needed);
  const previousOwned = normalizeOwnedMap(state.skills?.storeOwned);
  const remoteSources = state.skills?.remoteSources || {};
  const synced = state.skills?.synced || {};

  const nextOwned = { ...previousOwned };
  const added = [];
  const updated = [];
  const removed = [];
  const preservedManual = [];
  const preservedModified = [];
  const missing = [];

  if (!dryRun) await fs.ensureDir(storeDir);

  if (prune) {
    for (const [name, ownedEntry] of Object.entries(previousOwned)) {
      if (neededSet.has(name)) continue;
      if (remoteSources[name] || Object.hasOwn(synced, name)) continue;
      const dest = path.join(storeDir, name);
      const stat = await fs.lstat(dest).catch(() => null);
      if (!stat) {
        delete nextOwned[name];
        continue;
      }
      const currentHash = await hashPath(dest);
      if (force || (currentHash && currentHash === ownedEntry.hash)) {
        if (!dryRun) await fs.remove(dest);
        delete nextOwned[name];
        removed.push(name);
      } else {
        preservedModified.push(name);
      }
    }
  }

  for (const name of needed) {
    const dest = path.join(storeDir, name);
    const isBundled = bundledSet.has(name) && !Object.hasOwn(synced, name);

    if (!isBundled) {
      if (!await fs.pathExists(dest)) missing.push(name);
      continue;
    }

    const src = path.join(PATHS.skills, name);
    const previous = previousOwned[name];
    const destStat = await fs.lstat(dest).catch(() => null);

    if (destStat) {
      const currentHash = await hashPath(dest);
      if (!force && !previous) {
        preservedManual.push(name);
        continue;
      }
      if (!force && previous?.hash && currentHash && currentHash !== previous.hash) {
        preservedModified.push(name);
        continue;
      }
      const srcHash = await hashPath(src);
      if (!force && srcHash && currentHash && srcHash === currentHash) {
        continue;
      }
      if (!dryRun) {
        await fs.remove(dest);
        await copyOwnedTree(src, dest);
        nextOwned[name] = {
          hash: await hashPath(dest),
          source: 'bundled',
          targetPath: dest,
          installedAt: new Date().toISOString(),
        };
      }
      updated.push(name);
      continue;
    }

    if (!dryRun) {
      await copyOwnedTree(src, dest);
      nextOwned[name] = {
        hash: await hashPath(dest),
        source: 'bundled',
        targetPath: dest,
        installedAt: new Date().toISOString(),
      };
    }
    added.push(name);
  }

  const sortedOwned = Object.fromEntries(Object.entries(nextOwned).sort(([a], [b]) => a.localeCompare(b)));
  if (!dryRun) {
    state.skills.storeOwned = sortedOwned;
  }

  return {
    storeDir,
    added,
    updated,
    removed,
    preservedManual: uniqueSorted(preservedManual),
    preservedModified: uniqueSorted(preservedModified),
    missing: uniqueSorted(missing),
    owned: sortedOwned,
  };
}
