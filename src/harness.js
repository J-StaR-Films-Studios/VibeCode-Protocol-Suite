import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import pc from 'picocolors';
import { hashPath, normalizeOwnedMap, materializeOwnedTree } from './owned-tree.js';

function getHome() {
  return process.env.TAKOMI_TEST_HOME || os.homedir();
}

function buildHarnessDefinitions(home = getHome()) {
  return {
    pi: {
      id: 'pi',
      name: 'Pi / Shared',
      aliases: ['shared', 'agents', 'agent-skills', 'opencode'],
      rootPath: path.join(home, '.agents'),
      detectPaths: [path.join(home, '.pi'), path.join(home, '.agents')],
      note: 'Shared Agent Skills standard (~/.agents/skills), read by Pi, OpenCode, and cross-agent tools.',
      targets: {
        skills: process.env.TAKOMI_SKILLS_ROOT || path.join(home, '.agents', 'skills'),
      },
    },
    claude_code: {
      id: 'claude_code',
      name: 'Claude Code',
      aliases: ['claude', 'claudecode', 'claude-code'],
      rootPath: path.join(home, '.claude'),
      detectPaths: [path.join(home, '.claude')],
      targets: {
        skills: path.join(home, '.claude', 'skills'),
      },
    },
    codex: {
      id: 'codex',
      name: 'Codex',
      aliases: ['openai-codex'],
      rootPath: path.join(home, '.codex'),
      detectPaths: [path.join(home, '.codex'), '/etc/codex'],
      targets: {
        skills: path.join(home, '.codex', 'skills'),
      },
    },
    cursor: {
      id: 'cursor',
      name: 'Cursor',
      aliases: [],
      rootPath: path.join(home, '.cursor'),
      detectPaths: [path.join(home, '.cursor')],
      targets: {
        skills: path.join(home, '.cursor', 'skills'),
      },
    },
    antigravity: {
      id: 'antigravity',
      name: 'Antigravity',
      aliases: ['agy', 'gemini'],
      rootPath: path.join(home, '.gemini', 'config'),
      detectPaths: [path.join(home, '.gemini', 'config'), path.join(home, '.gemini', 'antigravity')],
      targets: {
        skills: path.join(home, '.gemini', 'config', 'skills'),
      },
    },
    kilocode: {
      id: 'kilocode',
      name: 'Kilo Code',
      aliases: ['kilo', 'kilo-code'],
      rootPath: path.join(home, '.kilocode'),
      detectPaths: [path.join(home, '.kilocode'), path.join(home, '.config', 'kilo')],
      targets: {
        skills: path.join(home, '.kilocode', 'skills'),
      },
    },
    windsurf: {
      id: 'windsurf',
      name: 'Windsurf',
      aliases: ['codeium'],
      rootPath: path.join(home, '.codeium', 'windsurf'),
      detectPaths: [path.join(home, '.codeium', 'windsurf')],
      targets: {
        skills: path.join(home, '.codeium', 'windsurf', 'skills'),
      },
    },
  };
}

export function getHarnessMap(home = getHome()) {
  const defs = buildHarnessDefinitions(home);
  const map = {};
  for (const [id, def] of Object.entries(defs)) {
    map[id] = {
      ...def,
      detect() {
        return def.detectPaths.some((candidate) => fs.existsSync(candidate));
      },
    };
  }
  return map;
}

export const HARNESS_MAP = getHarnessMap();

export function listAllHarnesses(home = getHome()) {
  const map = getHarnessMap(home);
  return Object.values(map).map((harness) => ({
    id: harness.id,
    name: harness.name,
    aliases: harness.aliases,
    rootPath: harness.rootPath,
    note: harness.note || '',
    targets: harness.targets,
    detected: harness.detect(),
  }));
}

export function detectHarnesses(home = getHome()) {
  return listAllHarnesses(home).filter((harness) => harness.detected);
}

export function resolveHarnessId(input, home = getHome()) {
  if (!input) return null;
  const normalized = String(input).trim().toLowerCase();
  const map = getHarnessMap(home);
  if (map[normalized]) return normalized;
  for (const harness of Object.values(map)) {
    if (harness.name.toLowerCase() === normalized) return harness.id;
    if ((harness.aliases || []).includes(normalized)) return harness.id;
  }
  return null;
}

export function parseHarnessIds(input, home = getHome()) {
  const rawList = Array.isArray(input)
    ? input.flatMap((entry) => String(entry).split(','))
    : String(input || '').split(',');
  const resolved = [];
  const unknown = [];
  for (const token of rawList.map((value) => value.trim()).filter(Boolean)) {
    const id = resolveHarnessId(token, home);
    if (id) resolved.push(id);
    else unknown.push(token);
  }
  return { ids: [...new Set(resolved)], unknown };
}

export function getHarnessById(id, home = getHome()) {
  const resolved = resolveHarnessId(id, home);
  if (!resolved) return null;
  return listAllHarnesses(home).find((harness) => harness.id === resolved) || null;
}

export function printHarnessStatus(harnesses = listAllHarnesses()) {
  console.log(pc.cyan('\nDetected harnesses\n'));
  for (const harness of harnesses) {
    if (harness.detected) {
      console.log(pc.green(`  + ${harness.name.padEnd(15)} ${pc.dim(harness.targets.skills)}`));
    } else {
      console.log(pc.dim(`  - ${harness.name.padEnd(15)} (not detected)`));
    }
  }
  console.log('');
}

async function isSymlinkToTarget(dest, expectedSrc) {
  try {
    const stat = await fs.lstat(dest);
    if (!stat.isSymbolicLink()) return false;
    const rawTarget = await fs.readlink(dest);
    const resolvedTarget = path.resolve(path.dirname(dest), rawTarget);
    return path.resolve(expectedSrc) === resolvedTarget;
  } catch {
    return false;
  }
}

/**
 * Syncs an explicit list of skill names from storeSkillsDir into a single target
 * directory. Supports dryRun planning, symlink/junction/copy modes, and SHA-256
 * ownership safety so manual and modified skills are never overwritten or deleted.
 */
export async function syncSkillsList(storeSkillsDir, targetPath, skillNames, options = {}) {
  const {
    owned = {},
    preserveManual = true,
    prune = true,
    linkMode = 'auto',
    dryRun = false,
    force = false,
    pendingInStore = null,
  } = options;
  const pendingSet = pendingInStore ? new Set(pendingInStore) : null;

  const previousOwned = normalizeOwnedMap(owned);
  const nextOwned = { ...previousOwned };
  const desired = [...new Set(skillNames || [])].sort();
  const desiredSet = new Set(desired);

  const added = [];
  const updated = [];
  const unchanged = [];
  const removed = [];
  const preservedManual = [];
  const preservedModified = [];
  const missingInStore = [];
  const symlinkFallbacks = [];
  let linked = 0;
  let copied = 0;

  if (!targetPath) {
    return {
      ok: true,
      targetPath: null,
      added,
      updated,
      unchanged,
      removed,
      preservedManual,
      preservedModified,
      missingInStore,
      symlinkFallbacks,
      linked,
      copied,
      owned: {},
    };
  }

  try {
    if (!dryRun) await fs.ensureDir(targetPath);

    if (prune) {
      for (const [item, ownedEntry] of Object.entries(previousOwned)) {
        if (desiredSet.has(item)) continue;
        const dest = path.join(targetPath, item);
        const destStat = await fs.lstat(dest).catch(() => null);
        if (!destStat) {
          delete nextOwned[item];
          continue;
        }
        const currentHash = await hashPath(dest);
        if (force || (currentHash && currentHash === ownedEntry.hash)) {
          if (!dryRun) await fs.remove(dest);
          delete nextOwned[item];
          removed.push(item);
        } else {
          preservedModified.push(item);
        }
      }
    }

    for (const item of desired) {
      const src = path.join(storeSkillsDir, item);
      const dest = path.join(targetPath, item);
      const previous = previousOwned[item];

      const srcExists = await fs.pathExists(src);
      const willExistInStore = srcExists || (dryRun && Boolean(pendingSet?.has(item)));
      if (!willExistInStore) {
        missingInStore.push(item);
        continue;
      }

      const destStat = await fs.lstat(dest).catch(() => null);
      if (destStat) {
        const currentHash = await hashPath(dest);
        if (!force && preserveManual && !previous) {
          preservedManual.push(item);
          continue;
        }
        if (!force && previous?.hash && currentHash && currentHash !== previous.hash) {
          preservedModified.push(item);
          continue;
        }

        const alreadyLinked = (linkMode === 'symlink' || linkMode === 'auto') && await isSymlinkToTarget(dest, src);
        const alreadySameCopy = srcExists && linkMode === 'copy' && !destStat.isSymbolicLink() && (await hashPath(src)) === currentHash;
        if (!force && (alreadyLinked || alreadySameCopy)) {
          unchanged.push(item);
          if (alreadyLinked) linked++;
          else copied++;
          continue;
        }

        if (!dryRun) {
          await fs.remove(dest);
          const materialized = await materializeOwnedTree(src, dest, { linkMode });
          nextOwned[item] = {
            hash: await hashPath(dest),
            targetPath: dest,
            sourcePath: path.resolve(src),
            syncMethod: materialized.method,
            syncedAt: new Date().toISOString(),
          };
          if (materialized.method === 'symlink') linked++;
          else copied++;
          if (materialized.fallbackError) symlinkFallbacks.push(`${item}: ${materialized.fallbackError}`);
        }
        updated.push(item);
        continue;
      }

      if (!dryRun) {
        const materialized = await materializeOwnedTree(src, dest, { linkMode });
        nextOwned[item] = {
          hash: await hashPath(dest),
          targetPath: dest,
          sourcePath: path.resolve(src),
          syncMethod: materialized.method,
          syncedAt: new Date().toISOString(),
        };
        if (materialized.method === 'symlink') linked++;
        else copied++;
        if (materialized.fallbackError) symlinkFallbacks.push(`${item}: ${materialized.fallbackError}`);
      }
      added.push(item);
    }

    const sortedOwned = Object.fromEntries(Object.entries(nextOwned).sort(([a], [b]) => a.localeCompare(b)));
    return {
      ok: true,
      targetPath,
      added,
      updated,
      unchanged,
      removed,
      preservedManual: [...new Set(preservedManual)].sort(),
      preservedModified: [...new Set(preservedModified)].sort(),
      missingInStore: [...new Set(missingInStore)].sort(),
      symlinkFallbacks,
      linked,
      copied,
      owned: sortedOwned,
    };
  } catch (error) {
    return {
      ok: false,
      error: error.message,
      targetPath,
      added,
      updated,
      unchanged,
      removed,
      preservedManual,
      preservedModified,
      missingInStore,
      symlinkFallbacks,
      linked,
      copied,
      owned: previousOwned,
    };
  }
}

/**
 * Convenience wrapper syncing every item in sourcePath to targetPath.
 */
export async function syncDirectory(sourcePath, targetPath, label = '', options = {}) {
  if (!targetPath || !await fs.pathExists(sourcePath)) {
    return options.returnDetails
      ? { copied: 0, linked: 0, copyCount: 0, pruned: 0, preservedManual: [], preservedModified: [], symlinkFallbacks: [], owned: normalizeOwnedMap(options.owned) }
      : 0;
  }
  const items = (await fs.readdir(sourcePath)).sort();
  const result = await syncSkillsList(sourcePath, targetPath, items, options);
  const totalMaterialized = result.added.length + result.updated.length + result.unchanged.length;
  if (label) {
    if (!result.ok) {
      console.log(pc.red(`  x ${label}: ${result.error}`));
    } else {
      const suffix = result.removed.length ? `, removed ${result.removed.length}` : '';
      const methodSummary = result.linked ? `${result.linked} linked, ${result.copied} copied` : `${result.copied} copied`;
      console.log(pc.green(`  + ${label} (${methodSummary}${suffix})`));
    }
  }
  if (!options.returnDetails) return totalMaterialized;
  return {
    ok: result.ok,
    error: result.error,
    copied: totalMaterialized,
    linked: result.linked,
    copyCount: result.copied,
    pruned: result.removed.length,
    preservedManual: result.preservedManual,
    preservedModified: result.preservedModified,
    symlinkFallbacks: result.symlinkFallbacks,
    owned: result.owned,
  };
}

export async function inspectHarnessDirectory(harness, ownedMap = {}) {
  const targetPath = harness?.targets?.skills;
  if (!targetPath || !await fs.pathExists(targetPath)) {
    return { exists: false, targetPath, totalOnDisk: 0, takomiManaged: 0, manual: 0, modified: 0, brokenLinks: 0, items: [] };
  }

  const normalizedOwned = normalizeOwnedMap(ownedMap);
  const entries = (await fs.readdir(targetPath)).sort();
  let takomiManaged = 0;
  let manual = 0;
  let modified = 0;
  let brokenLinks = 0;
  const items = [];

  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const full = path.join(targetPath, name);
    const lstat = await fs.lstat(full).catch(() => null);
    if (!lstat) continue;

    let broken = false;
    if (lstat.isSymbolicLink()) {
      const targetExists = await fs.pathExists(full);
      if (!targetExists) {
        broken = true;
        brokenLinks++;
      }
    } else if (!lstat.isDirectory()) {
      continue;
    }

    const owned = normalizedOwned[name];
    let status = 'manual';
    if (broken) {
      status = 'broken-link';
    } else if (owned) {
      const currentHash = await hashPath(full);
      if (owned.hash && currentHash && currentHash !== owned.hash) {
        status = 'modified';
        modified++;
      } else {
        status = 'managed';
        takomiManaged++;
      }
    } else {
      manual++;
    }

    items.push({
      name,
      status,
      syncMethod: lstat.isSymbolicLink() ? 'symlink' : 'copy',
    });
  }

  return {
    exists: true,
    targetPath,
    totalOnDisk: items.length,
    takomiManaged,
    manual,
    modified,
    brokenLinks,
    items,
  };
}
