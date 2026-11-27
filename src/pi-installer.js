import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import pc from 'picocolors';
import { PATHS } from './utils.js';
import { getPiGlobalTargets } from './pi-harness.js';
import { hashPath, copyOwnedTree, normalizeOwnedMap } from './owned-tree.js';
import { disableComputerUse } from './computer-use/setup.js';

export const BUNDLED_PI_EXTENSIONS = [
  {
    id: 'takomi-runtime',
    title: 'Takomi Runtime',
    core: true,
    defaultEnabled: true,
    requires: ['takomi-subagents'],
    description: 'Core Takomi lifecycle, commands, model routing policy, and status UI.',
  },
  {
    id: 'takomi-subagents',
    title: 'Takomi Subagents',
    core: true,
    defaultEnabled: true,
    requires: ['takomi-runtime'],
    description: 'Managed takomi_subagent orchestration engine and live run UI.',
  },
  {
    id: 'takomi-context-manager',
    title: 'Takomi Context Manager',
    core: true,
    defaultEnabled: true,
    requires: ['takomi-runtime'],
    description: 'Progressive skill/policy loading and context compaction.',
  },
  {
    id: 'takomi-vault',
    title: 'Takomi Vault',
    core: true,
    defaultEnabled: true,
    requires: [],
    description: 'Scoped credential vault and secret grant approvals.',
  },
  {
    id: 'oauth-router',
    title: 'OAuth Router',
    core: false,
    defaultEnabled: false,
    requires: [],
    description: 'Multi-provider OAuth routing and account switching.',
  },
  {
    id: 'notify-sound',
    title: 'Notify Sound',
    core: false,
    defaultEnabled: false,
    requires: [],
    description: 'Audio alerts when Pi finishes a turn or needs input.',
  },
  {
    id: 'antigravity-provider',
    title: 'Antigravity Provider',
    core: false,
    defaultEnabled: false,
    requires: [],
    description: 'Google Antigravity model provider adapter for Pi.',
  },
  {
    id: 'takomi-computer-use',
    title: 'Desktop Computer Use',
    core: false,
    defaultEnabled: false,
    platform: 'win32',
    requires: [],
    description: 'Windows desktop MCP bridge (opt-in; configure via takomi pi computer-use).',
  },
];

export function getExtensionCatalog({ platform = process.platform } = {}) {
  return BUNDLED_PI_EXTENSIONS.map((ext) => ({
    ...ext,
    available: !ext.platform || ext.platform === platform,
  }));
}

export function getDefaultPiExtensionIds({ platform = process.platform } = {}) {
  return getExtensionCatalog({ platform })
    .filter((ext) => ext.defaultEnabled && ext.available)
    .map((ext) => ext.id)
    .sort();
}

export function getAllAvailablePiExtensionIds({ platform = process.platform } = {}) {
  return getExtensionCatalog({ platform })
    .filter((ext) => ext.available)
    .map((ext) => ext.id)
    .sort();
}

export function resolvePiExtensionPreset(preset, { platform = process.platform } = {}) {
  if (preset === 'core') return getDefaultPiExtensionIds({ platform });
  if (preset === 'all') return getAllAvailablePiExtensionIds({ platform });
  if (preset === 'none' || preset === 'minimal') return [];
  return null;
}

/**
 * Resolves inter-extension dependencies so uninstalling or enabling a subset
 * never leaves Pi with broken relative module imports.
 * `deselectedIds` (or `previousIds` for legacy callers) indicates extensions
 * that were explicitly unticked so dependents are dropped instead of silently
 * re-enabling what the user turned off.
 */
export function resolvePiExtensionSelection(selectedIds, { previousIds = [], deselectedIds = [], platform = process.platform } = {}) {
  const catalog = getExtensionCatalog({ platform });
  const byId = new Map(catalog.map((ext) => [ext.id, ext]));
  const dropIntentSet = new Set([...(previousIds || []), ...(deselectedIds || [])]);
  const unknown = [];
  const unavailable = [];
  const selected = new Set();

  for (const raw of selectedIds || []) {
    const id = String(raw).trim();
    if (!id) continue;
    const ext = byId.get(id);
    if (!ext) {
      unknown.push(id);
      continue;
    }
    if (!ext.available) {
      unavailable.push(id);
      continue;
    }
    selected.add(id);
  }

  const autoAdded = [];
  const autoRemoved = [];
  const warnings = [];

  let changed = true;
  while (changed) {
    changed = false;
    for (const id of [...selected]) {
      const ext = byId.get(id);
      for (const reqId of ext?.requires || []) {
        if (selected.has(reqId)) continue;
        if (dropIntentSet.has(reqId)) {
          selected.delete(id);
          dropIntentSet.add(id);
          autoRemoved.push({ id, reason: `depends on ${reqId}` });
          warnings.push(`Disabled ${id} because it depends on ${reqId}.`);
          changed = true;
          break;
        }
        const reqExt = byId.get(reqId);
        if (reqExt?.available) {
          selected.add(reqId);
          autoAdded.push({ id: reqId, reason: `required by ${id}` });
          warnings.push(`Included ${reqId} because ${id} depends on it.`);
          changed = true;
        }
      }
    }
  }

  return {
    resolved: [...selected].sort(),
    unknown: [...new Set(unknown)].sort(),
    unavailable: [...new Set(unavailable)].sort(),
    autoAdded,
    autoRemoved,
    warnings,
  };
}

async function pathIsSameSymlink(dest, src) {
  try {
    const stat = await fs.lstat(dest);
    if (!stat.isSymbolicLink()) return false;
    const target = await fs.readlink(dest);
    const resolvedTarget = path.resolve(path.dirname(dest), target);
    return path.resolve(src) === resolvedTarget;
  } catch {
    return false;
  }
}

async function copyOwnedDirectory(src, dest) {
  await fs.ensureDir(path.dirname(dest));
  if (await pathIsSameSymlink(dest, src)) return hashPath(src);
  if (await fs.lstat(dest).catch(() => null)) {
    await fs.remove(dest);
  }
  await copyOwnedTree(src, dest);
  return hashPath(dest);
}

async function copyOwnedFile(src, dest) {
  await fs.ensureDir(path.dirname(dest));
  if (await pathIsSameSymlink(dest, src)) return hashPath(src);
  const stat = await fs.lstat(dest).catch(() => null);
  if (stat?.isSymbolicLink()) await fs.remove(dest);
  await copyOwnedTree(src, dest);
  return hashPath(dest);
}

async function listFilesRecursively(rootDir, prefix = '') {
  const results = [];
  if (!await fs.pathExists(rootDir)) return results;
  const entries = await fs.readdir(rootDir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...(await listFilesRecursively(full, rel)));
    } else if (entry.isFile()) {
      results.push(rel);
    }
  }
  return results.sort();
}

/**
 * Reconciles bundled files inside user-shared directories (`prompts`, `agents`,
 * `themes`) one file at a time so user-authored files and local edits are
 * strictly preserved.
 */
async function reconcileSharedAssetDir(prefixKey, srcDir, destDir, ownedAssets, { force = false } = {}) {
  const relFiles = await listFilesRecursively(srcDir);
  await fs.ensureDir(destDir);
  const currentSet = new Set(relFiles.map((rel) => `${prefixKey}:${rel}`));

  // Only treat legacy whole-dir hash as proving ownership if the directory still matches it unmodified.
  const legacyDirHash = typeof ownedAssets[prefixKey] === 'string' ? ownedAssets[prefixKey] : null;
  const legacyDirUnmodified = Boolean(legacyDirHash && (await hashPath(destDir)) === legacyDirHash);

  // Prune previously Takomi-owned files that were removed from the bundle (only if unmodified).
  for (const [assetKey, savedHash] of Object.entries(ownedAssets)) {
    if (!assetKey.startsWith(`${prefixKey}:`)) continue;
    if (currentSet.has(assetKey)) continue;
    const rel = assetKey.slice(prefixKey.length + 1);
    const dest = path.join(destDir, ...rel.split('/'));
    const stat = await fs.lstat(dest).catch(() => null);
    if (!stat) {
      delete ownedAssets[assetKey];
      continue;
    }
    const currentHash = await hashPath(dest);
    if (force || (typeof savedHash === 'string' && currentHash === savedHash)) {
      await fs.remove(dest);
      delete ownedAssets[assetKey];
    }
  }

  for (const rel of relFiles) {
    const assetKey = `${prefixKey}:${rel}`;
    const src = path.join(srcDir, ...rel.split('/'));
    const dest = path.join(destDir, ...rel.split('/'));
    const savedHash = ownedAssets[assetKey];
    const destStat = await fs.lstat(dest).catch(() => null);

    if (destStat) {
      const [srcHash, destHash] = await Promise.all([hashPath(src), hashPath(dest)]);
      const ownedByTakomi = typeof savedHash === 'string' || legacyDirUnmodified;
      if (!ownedByTakomi) {
        // Untracked existing file (user-authored or modified legacy dir): always preserve and never claim ownership.
        continue;
      }
      if (!force && typeof savedHash === 'string' && destHash && destHash !== savedHash) {
        // Locally edited Takomi-owned file: preserve user edit unless --force is set.
        continue;
      }
      if (srcHash && destHash && srcHash === destHash) {
        ownedAssets[assetKey] = destHash;
        continue;
      }
    }

    ownedAssets[assetKey] = await copyOwnedFile(src, dest);
  }

  delete ownedAssets[prefixKey];
}

export async function inspectInstalledPiExtensions(state, { home = process.env.TAKOMI_TEST_HOME || os.homedir(), platform = process.platform } = {}) {
  const targets = getPiGlobalTargets(home);
  const owned = normalizeOwnedMap(state?.pi?.ownedExtensions);
  const enabledSet = new Set(state?.pi?.extensions || []);
  const results = [];

  for (const ext of getExtensionCatalog({ platform })) {
    const dest = path.join(targets.extensions, ext.id);
    const existsOnDisk = Boolean(await fs.lstat(dest).catch(() => null));
    const ownedEntry = owned[ext.id];
    let modified = false;
    if (existsOnDisk && ownedEntry?.hash) {
      const currentHash = await hashPath(dest);
      modified = Boolean(currentHash && currentHash !== ownedEntry.hash);
    }
    results.push({
      ...ext,
      path: dest,
      installed: existsOnDisk,
      managed: Boolean(ownedEntry),
      enabled: enabledSet.has(ext.id) || existsOnDisk,
      modified,
    });
  }

  return results;
}

/**
 * Reconciles ~/.pi/agent extensions and shared Pi assets against `selectedIds`.
 * Supports dryRun planning, selective installation, and safe uninstallation of
 * deselected Takomi-owned extensions while preserving user-authored files.
 */
export async function reconcilePiHarness(state, selectedIds, options = {}) {
  const {
    version = 'unknown',
    dryRun = false,
    force = false,
    home = process.env.TAKOMI_TEST_HOME || os.homedir(),
    platform = process.platform,
    deselectedIds = [],
  } = options;

  const targets = getPiGlobalTargets(home);
  const srcRoot = PATHS.pi;
  const previousOwned = normalizeOwnedMap(state?.pi?.ownedExtensions);
  const previousSelected = state?.pi?.extensions || [];
  const resolution = resolvePiExtensionSelection(selectedIds, {
    previousIds: previousSelected,
    deselectedIds,
    platform,
  });
  const desired = resolution.resolved;
  const desiredSet = new Set(desired);

  const nextOwned = { ...previousOwned };
  const added = [];
  const updated = [];
  const unchanged = [];
  const removed = [];
  const preservedModified = [];
  const preservedManual = [];

  // 1. Prune deselected bundled extensions (only if Takomi-owned or unmodified bundled)
  const catalogIds = new Set(BUNDLED_PI_EXTENSIONS.map((ext) => ext.id));
  for (const extId of catalogIds) {
    if (desiredSet.has(extId)) continue;
    const dest = path.join(targets.extensions, extId);
    const ownedEntry = previousOwned[extId];
    const destStat = await fs.lstat(dest).catch(() => null);
    if (!destStat) {
      delete nextOwned[extId];
      continue;
    }
    if (!ownedEntry && !force) {
      const src = path.join(srcRoot, 'extensions', extId);
      const [srcHash, destHash] = await Promise.all([hashPath(src), hashPath(dest)]);
      if (!srcHash || srcHash !== destHash) {
        preservedManual.push(extId);
        continue;
      }
    } else if (ownedEntry?.hash && !force) {
      const currentHash = await hashPath(dest);
      if (currentHash && currentHash !== ownedEntry.hash) {
        preservedModified.push(extId);
        continue;
      }
    }

    if (!dryRun) {
      await fs.remove(dest);
      if (extId === 'takomi-computer-use') {
        await disableComputerUse(home).catch(() => {});
      }
    }
    delete nextOwned[extId];
    removed.push(extId);
  }

  // 2. Install or update selected bundled extensions
  for (const extId of desired) {
    const src = path.join(srcRoot, 'extensions', extId);
    const dest = path.join(targets.extensions, extId);
    if (!await fs.pathExists(src)) continue;

    const destStat = await fs.lstat(dest).catch(() => null);
    const previous = previousOwned[extId];
    const srcHash = await hashPath(src);

    if (destStat) {
      const currentHash = await hashPath(dest);
      if (srcHash && currentHash && srcHash === currentHash) {
        if (!previous && !dryRun) {
          nextOwned[extId] = { hash: currentHash, targetPath: dest, installedAt: new Date().toISOString() };
        }
        unchanged.push(extId);
        continue;
      }
      if (previous?.hash && currentHash && currentHash !== previous.hash && !force) {
        preservedModified.push(extId);
        continue;
      }
      if (!dryRun) {
        const hash = await copyOwnedDirectory(src, dest);
        nextOwned[extId] = { hash, targetPath: dest, installedAt: new Date().toISOString() };
      }
      updated.push(extId);
      continue;
    }

    if (!dryRun) {
      const hash = await copyOwnedDirectory(src, dest);
      nextOwned[extId] = { hash, targetPath: dest, installedAt: new Date().toISOString() };
    }
    added.push(extId);
  }

  // 3. Shared Pi runtime support assets + always persist state.pi (including empty selection)
  const needsCore = desiredSet.has('takomi-runtime') || desiredSet.has('takomi-subagents');
  const needsAny = desired.length > 0;
  const ownedAssets = { ...(state?.pi?.ownedAssets || {}) };
  const previousSettingsHash = await hashPath(targets.settings);
  const previousRoutingPolicyHash = await hashPath(targets.routingPolicy);

  if (!dryRun) {
    if (needsAny) {
      const readmeSrc = path.join(srcRoot, 'README.md');
      if (await fs.pathExists(readmeSrc)) {
        ownedAssets.readme = await copyOwnedFile(readmeSrc, path.join(targets.root, 'README.md'));
      }

      if (needsCore) {
        const coreSrc = path.join(PATHS.root, 'src', 'pi-takomi-core');
        const coreDest = path.join(path.dirname(targets.root), 'src', 'pi-takomi-core');
        if (await fs.pathExists(coreSrc)) {
          ownedAssets['core:pi-takomi-core'] = await copyOwnedDirectory(coreSrc, coreDest);
        }

        const piSubagentsSrc = path.join(PATHS.root, 'node_modules', 'pi-subagents');
        const piSubagentsDest = path.join(targets.root, 'node_modules', 'pi-subagents');
        if (await fs.pathExists(piSubagentsSrc)) {
          const resolvedSrc = await fs.realpath(piSubagentsSrc);
          ownedAssets['node_module:pi-subagents'] = await copyOwnedDirectory(resolvedSrc, piSubagentsDest);
        }
      }

      for (const [key, srcDir, destDir] of [
        ['prompts', path.join(srcRoot, 'prompts'), targets.prompts],
        ['agents', path.join(srcRoot, 'agents'), targets.agents],
        ['themes', path.join(srcRoot, 'themes'), targets.themes],
      ]) {
        if (await fs.pathExists(srcDir)) {
          await reconcileSharedAssetDir(key, srcDir, destDir, ownedAssets, { force });
        }
      }
    }

    const sortedOwned = Object.fromEntries(Object.entries(nextOwned).sort(([a], [b]) => a.localeCompare(b)));
    state.pi = {
      ...state.pi,
      configured: true,
      installed: desired.length > 0,
      extensions: desired,
      ownedExtensions: sortedOwned,
      ownedAssets,
      preserved: {
        settings: targets.settings,
        settingsHash: previousSettingsHash,
        routingPolicy: targets.routingPolicy,
        routingPolicyHash: previousRoutingPolicyHash,
        userStateDir: targets.takomi,
      },
    };
    state.takomiVersion = version;
  }

  return {
    targets,
    desired,
    added: added.sort(),
    updated: updated.sort(),
    unchanged: unchanged.sort(),
    removed: removed.sort(),
    preservedModified: [...new Set(preservedModified)].sort(),
    preservedManual: [...new Set(preservedManual)].sort(),
    resolution,
  };
}

export async function validatePiHarnessInstall(selectedIds = [], { home = process.env.TAKOMI_TEST_HOME || os.homedir() } = {}) {
  const targets = getPiGlobalTargets(home);
  const missingExtensions = [];
  for (const extId of selectedIds) {
    if (!await fs.pathExists(path.join(targets.extensions, extId))) {
      missingExtensions.push(extId);
    }
  }
  const needsCore = selectedIds.includes('takomi-runtime') || selectedIds.includes('takomi-subagents');
  const core = !needsCore || await fs.pathExists(path.join(path.dirname(targets.root), 'src', 'pi-takomi-core'));
  const piSubagentsModule = !needsCore || await fs.pathExists(path.join(targets.root, 'node_modules', 'pi-subagents'));
  const prompts = selectedIds.length === 0 || await fs.pathExists(targets.prompts);
  const agents = selectedIds.length === 0 || await fs.pathExists(targets.agents);
  const themes = selectedIds.length === 0 || await fs.pathExists(targets.themes);

  return {
    ok: missingExtensions.length === 0 && core && piSubagentsModule && prompts && agents && themes,
    missingExtensions,
    core,
    piSubagentsModule,
    prompts,
    agents,
    themes,
  };
}

export function printPiReconcileSummary(result, validation) {
  console.log(pc.green('\nPi extensions reconciled'));
  console.log(pc.white(`  Target:    ${result.targets.extensions}`));
  console.log(pc.white(`  Enabled:   ${result.desired.length ? result.desired.join(', ') : 'none'}`));
  if (result.added.length) console.log(pc.green(`  Added:     ${result.added.join(', ')}`));
  if (result.updated.length) console.log(pc.cyan(`  Updated:   ${result.updated.join(', ')}`));
  if (result.removed.length) console.log(pc.yellow(`  Removed:   ${result.removed.join(', ')}`));
  if (result.preservedModified.length) console.log(pc.yellow(`  Preserved modified: ${result.preservedModified.join(', ')}`));
  if (result.preservedManual.length) console.log(pc.yellow(`  Preserved manual:   ${result.preservedManual.join(', ')}`));
  for (const warning of result.resolution?.warnings || []) {
    console.log(pc.dim(`  Note: ${warning}`));
  }
  if (validation && !validation.ok) {
    console.log(pc.yellow(`  Check needed: missing ${validation.missingExtensions.join(', ') || 'support assets'}`));
  }
  console.log(pc.dim('  Preserved user config: settings.json, takomi/model-routing.md, session state.'));
}
