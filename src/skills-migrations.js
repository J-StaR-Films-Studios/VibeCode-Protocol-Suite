import fs from 'fs-extra';
import path from 'path';
import { getStoreSkillsDir, normalizeSkillMigration } from './state.js';
import { hashPath } from './owned-tree.js';
import { PATHS } from './utils.js';

export function validateSkillName(name) {
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(trimmed) || trimmed.includes('..')) {
    throw new Error(`Invalid skill name ${JSON.stringify(name)}: use letters, numbers, dots, underscores or hyphens, starting with a letter or number, without consecutive dots.`);
  }
  if (process.platform === 'win32' && (trimmed.endsWith('.') || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(trimmed))) {
    throw new Error(`Invalid Windows skill name ${JSON.stringify(name)}.`);
  }
  return trimmed;
}

export function validateSkillMigrations(migrations, source) {
  if (!Array.isArray(migrations)) throw new Error(`Expected an array of ${source} skill migrations.`);
  return migrations.map((raw) => {
    const migration = normalizeSkillMigration(raw);
    if (!migration) throw new Error(`Invalid ${source} skill migration: expected an id, kind and source skill.`);
    migration.from = validateSkillName(raw.from);
    migration.to = raw.to == null ? null : validateSkillName(raw.to);
    if (migration.kind !== 'remove' && (!migration.to || migration.from === migration.to)) {
      throw new Error(`Migration ${migration.id} needs a different target skill.`);
    }
    return migration;
  });
}

export async function readBundledSkillMigrations(filePath = PATHS.skillsMigrations) {
  let manifest;
  try {
    manifest = await fs.readJson(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  if (manifest?.schemaVersion !== 1) throw new Error('Unsupported bundled skill migration schema version.');
  return validateSkillMigrations(manifest.migrations, 'bundled');
}

async function skillExists(skillPath) {
  try {
    await fs.lstat(skillPath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function partitionMigrationWarnings(state) {
  const { appliedMigrations, shared, synced } = state.skills;
  const storeDir = getStoreSkillsDir();
  const active = [];
  const resolved = [];
  for (const [id, entry] of Object.entries(appliedMigrations || {})) {
    if (entry.status !== 'preserved-modified') continue;
    const from = validateSkillName(entry.from);
    const exists = shared.includes(from) || Object.hasOwn(synced || {}, from)
      || await skillExists(path.join(storeDir, from));
    (exists ? active : resolved).push({ id, ...entry });
  }
  return { active, resolved };
}

export async function getPendingMigrationWarnings(state) {
  return (await partitionMigrationWarnings(state)).active;
}

function replaceSkill(names, from, to) {
  return [...new Set(names.flatMap((name) => name === from ? (to ? [to] : []) : [name]))].sort();
}

export async function applySkillMigrations(state, migrations, options = {}) {
  const { dryRun = false, force = false, source = 'bundled', availableTargets = null } = options;
  const validated = validateSkillMigrations(migrations, source);
  const { skills, harnesses } = state;
  const storeDir = getStoreSkillsDir();
  const { resolved } = await partitionMigrationWarnings(state);
  const migrated = [];
  const preservedModified = [];
  const skipped = [];

  if (!dryRun) {
    skills.synced ??= {};
    skills.appliedMigrations ??= {};
    for (const { id } of resolved) delete skills.appliedMigrations[id];
  }

  for (let index = 0; index < validated.length; index += 1) {
    const migration = validated[index];
    const { id, kind, from, to, reason } = migration;
    const skillPath = path.join(storeDir, from);
    const onDisk = await skillExists(skillPath);
    const synced = Object.hasOwn(skills.synced || {}, from) ? skills.synced[from] : null;
    const owned = Object.hasOwn(skills.storeOwned, from) ? skills.storeOwned[from] : null;
    const selected = skills.shared.includes(from) || Boolean(synced);
    const overrides = Object.entries(harnesses.overrides).filter(([, { add, exclude }]) => (
      add.includes(from) || exclude.includes(from)
    ));
    if (!onDisk && !selected && !owned && !overrides.length) {
      skipped.push(migration);
      continue;
    }

    const recordedHash = synced?.hash || owned?.hash;
    const currentHash = onDisk ? await hashPath(skillPath) : null;
    const shouldMigrate = force || !onDisk || Boolean(recordedHash && currentHash === recordedHash);
    const target = kind === 'remove' ? null : to;
    const chainedTarget = target && validated.slice(index + 1).some((next) => next.from === target);
    const availableTarget = target && (!availableTargets || availableTargets.has(target)) ? target : null;
    const nextSharedTarget = availableTarget || (chainedTarget ? target : null);
    (shouldMigrate ? migrated : preservedModified).push(migration);
    if (dryRun) continue;

    if (shouldMigrate) {
      if (onDisk) await fs.remove(skillPath);
      delete skills.synced[from];
      delete skills.storeOwned[from];
      skills.shared = skills.shared.filter((name) => name !== from);
      if (selected && nextSharedTarget) skills.shared = [...new Set([...skills.shared, nextSharedTarget])].sort();
      for (const [harnessId, { add, exclude }] of overrides) {
        const nextAdd = replaceSkill(add, from, nextSharedTarget);
        const nextExclude = replaceSkill(exclude, from, nextSharedTarget).filter((name) => !nextAdd.includes(name));
        if (nextAdd.length || nextExclude.length) harnesses.overrides[harnessId] = { add: nextAdd, exclude: nextExclude };
        else delete harnesses.overrides[harnessId];
      }
    } else if (availableTarget) {
      skills.shared = [...new Set([...skills.shared, availableTarget])].sort();
    }

    skills.appliedMigrations = {
      ...skills.appliedMigrations,
      [id]: { status: shouldMigrate ? 'migrated' : 'preserved-modified', from, to, kind, appliedAt: new Date().toISOString(), reason },
    };
  }

  return { migrated, preservedModified, resolved, skipped };
}
