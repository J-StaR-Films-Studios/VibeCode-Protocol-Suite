import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import zlib from 'node:zlib';
import { syncStateSkillsToHarnesses } from './commands/common.js';
import { detectHarnesses } from './harness.js';
import { hashPath, sha256 } from './owned-tree.js';
import { applySkillMigrations, readBundledSkillMigrations, validateSkillMigrations, validateSkillName } from './skills-migrations.js';
import { getStoreSkillsDir } from './state.js';

export const BUNDLE_FORMAT = 'takomi-skill-bundle';
export const BUNDLE_SCHEMA_VERSION = 1;

export function computeBundleSummary(bundle) {
  const { revision, sourceHost, sentAt, bundleHash } = bundle;
  const skillNames = Object.keys(bundle.skills || {}).sort();
  return { revision, sourceHost, sentAt, skillCount: skillNames.length, skillNames, migrationCount: bundle.migrations?.length || 0, bundleHash };
}

function validateRelativePath(relativePath) {
  if (typeof relativePath !== 'string' || /[\\:\0]/.test(relativePath) || relativePath.split('/').some((part) => (
    !part || part === '.' || part === '..' || (process.platform === 'win32' && (
      /[<>"|?*\x01-\x1f]|[. ]$/.test(part) || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i.test(part)
    ))
  ))) {
    throw new Error(`Invalid bundle file path ${JSON.stringify(relativePath)}.`);
  }
}

async function collectSkill(skillDir) {
  const files = [];
  const directories = [];
  async function walk(dir, prefix = '') {
    const names = (await fs.readdir(dir)).sort();
    // hashPath includes empty directories as well as file contents.
    if (prefix && !names.length) directories.push(prefix);
    for (const name of names) {
      const relativePath = prefix ? `${prefix}/${name}` : name;
      validateRelativePath(relativePath);
      const fullPath = path.join(dir, name);
      const stat = await fs.lstat(fullPath);
      if (stat.isSymbolicLink()) throw new Error(`Refusing to bundle symlink: ${fullPath}`);
      if (stat.isDirectory()) await walk(fullPath, relativePath);
      else if (stat.isFile()) {
        files.push({ path: relativePath, mode: stat.mode & 0o777, content: (await fs.readFile(fullPath)).toString('base64') });
      } else {
        throw new Error(`Refusing to bundle non-file entry: ${fullPath}`);
      }
    }
  }
  await walk(skillDir);
  return { hash: await hashPath(skillDir), files, directories };
}

function hashBundleContent(skills, migrations) {
  const fingerprint = {
    skills: Object.fromEntries(Object.keys(skills).sort().map((name) => [name, skills[name].hash])),
    migrations: migrations.map(({ id, kind, from, to }) => ({ id, kind, from, to })),
  };
  return sha256(JSON.stringify(fingerprint));
}

export async function createSyncBundle(state, syncConfig, { skillNames = null } = {}) {
  const synced = state.skills.synced || {};
  const names = [...new Set((skillNames ?? Object.keys(synced)).map(validateSkillName))].sort();
  const storeDir = getStoreSkillsDir();
  const skills = {};
  for (const name of names) {
    if (!Object.hasOwn(synced, name)) continue;
    const dir = path.join(storeDir, name);
    const stat = await lstatIfPresent(dir);
    if (!stat) continue;
    if (stat.isSymbolicLink()) throw new Error(`Refusing to bundle symlink: ${dir}`);
    if (!stat.isDirectory()) throw new Error(`Skill is not a directory: ${dir}`);
    skills[name] = await collectSkill(dir);
  }
  const migrations = validateSkillMigrations(state.skills.localMigrations ?? [], 'local');
  return {
    format: BUNDLE_FORMAT,
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    revision: syncConfig.bundleRevision,
    sourceHost: os.hostname(),
    sentAt: new Date().toISOString(),
    skills,
    migrations,
    bundleHash: hashBundleContent(skills, migrations),
  };
}

export function encodeSyncBundle(bundle) {
  return zlib.gzipSync(Buffer.from(JSON.stringify(bundle), 'utf8')).toString('base64') + '\n';
}

function decodeBase64(text) {
  if (typeof text !== 'string') throw new Error('Expected base64 text in the skill bundle.');
  const data = Buffer.from(text, 'base64');
  if (data.toString('base64') !== text) throw new Error('Invalid base64 text in the skill bundle.');
  return data;
}

function validateBundleSkills(skills) {
  if (!skills || typeof skills !== 'object' || Array.isArray(skills)) throw new Error('Expected a skill map in the bundle.');
  for (const [name, payload] of Object.entries(skills)) {
    if (validateSkillName(name) !== name) throw new Error(`Non-canonical bundle skill name: ${JSON.stringify(name)}.`);
    if (!Array.isArray(payload?.files) || (payload.directories !== undefined && !Array.isArray(payload.directories))) {
      throw new Error(`Invalid files or directories for skill ${name}.`);
    }
    for (const dir of payload.directories || []) validateRelativePath(dir);
    for (const file of payload.files) {
      validateRelativePath(file?.path);
      if (!Number.isInteger(file.mode) || file.mode < 0 || file.mode > 0o777) {
        throw new Error(`Invalid file mode for ${name}/${file.path}.`);
      }
      if (typeof file.content !== 'string') throw new Error(`Missing file contents for ${name}/${file.path}.`);
    }
    if (typeof payload.hash !== 'string' || !/^[a-f0-9]{64}$/.test(payload.hash)) {
      throw new Error(`Invalid hash for skill ${name}.`);
    }
  }
}

export function decodeSyncBundle(encodedText) {
  const bytes = decodeBase64(encodedText.replace(/\s/g, ''));
  const bundle = JSON.parse(zlib.gunzipSync(bytes).toString('utf8'));
  if (bundle?.format !== BUNDLE_FORMAT || bundle.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
    throw new Error('Unsupported skill bundle format or schema version.');
  }
  validateBundleSkills(bundle.skills);
  const migrations = validateSkillMigrations(bundle.migrations ?? [], 'sync');
  if (bundle.bundleHash !== hashBundleContent(bundle.skills, migrations)) throw new Error('Skill bundle hash mismatch.');
  return bundle;
}

async function lstatIfPresent(filePath) {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function stageSkill(payload, dir, name) {
  await fs.ensureDir(dir);
  for (const relativePath of payload.directories || []) await fs.ensureDir(path.join(dir, relativePath));
  for (const file of payload.files) {
    const dest = path.join(dir, file.path);
    await fs.outputFile(dest, decodeBase64(file.content), { flag: 'wx' });
    if (process.platform !== 'win32') await fs.chmod(dest, file.mode);
  }
  const hash = await hashPath(dir);
  if (hash !== payload.hash) throw new Error(`Hash mismatch for skill ${name}.`);
  return hash;
}

export async function applySyncBundle(bundle, { state, dryRun = false, force = false, syncMode, version = 'unknown' }) {
  const skills = bundle.skills ?? {};
  validateBundleSkills(skills);
  const bundledMigrations = await readBundledSkillMigrations();
  const retiredByBundled = new Set(bundledMigrations.map(({ from }) => from));
  const entries = [];
  const skippedRetired = [];
  for (const [name, payload] of Object.entries(skills)) {
    if (!force && retiredByBundled.has(name)) {
      skippedRetired.push(name);
      continue;
    }
    entries.push([name, payload]);
  }
  skippedRetired.sort();
  const stagedRoot = entries.length ? await fs.mkdtemp(path.join(os.tmpdir(), 'takomi-skill-bundle-')) : null;
  try {
    const staged = [];
    // Verify every payload before an incoming migration can remove an old skill.
    for (const [name, payload] of entries) {
      const dir = path.join(stagedRoot, String(staged.length));
      staged.push({ name, dir, hash: await stageSkill(payload, dir, name) });
    }

    const incomingMigrations = bundle.migrations ?? [];
    const migrations = await applySkillMigrations(state, incomingMigrations, {
      dryRun, force, source: 'sync', availableTargets: new Set(entries.map(([name]) => name)),
    });
    const wouldRemove = new Set(dryRun ? migrations.migrated.map(({ from }) => from) : []);
    const storeDir = getStoreSkillsDir();
    const added = [];
    const updated = [];
    const unchanged = [];
    const preservedManual = [];
    const preservedModified = [];
    const synced = state.skills.synced || {};
    const owned = state.skills.storeOwned;
    const shared = new Set(state.skills.shared);

    for (const { name, dir, hash } of staged) {
      const dest = path.join(storeDir, name);
      const existing = !wouldRemove.has(name) && await lstatIfPresent(dest);
      const currentHash = existing ? await hashPath(dest) : null;
      const tracked = Object.hasOwn(synced, name) ? synced[name] : null;
      const storeOwned = Object.hasOwn(owned, name) ? owned[name] : null;
      if (existing?.isDirectory() && currentHash === hash) {
        unchanged.push(name);
      } else {
        if (existing && !force) {
          if (!tracked && !storeOwned) {
            preservedManual.push(name);
            continue;
          }
          if (currentHash !== (tracked?.hash || storeOwned?.hash)) {
            preservedModified.push(name);
            continue;
          }
        }
        (existing ? updated : added).push(name);
        if (!dryRun) {
          await fs.move(dir, dest, { overwrite: true });
          owned[name] = { hash, source: 'synced', targetPath: dest, installedAt: new Date().toISOString() };
        }
      }
      if (!dryRun) {
        if (!existing || currentHash !== hash || tracked?.hash !== hash) {
          synced[name] = { hash, origin: 'peer', originHost: bundle.sourceHost, updatedAt: new Date().toISOString(), revision: bundle.revision };
        }
        shared.add(name);
      }
    }

    if (!dryRun) {
      state.skills.synced = synced;
      state.skills.shared = [...shared].sort();
      state.skills.localMigrations ??= [];
      const seen = new Set(state.skills.localMigrations.map(({ id }) => id));
      for (const migration of validateSkillMigrations(incomingMigrations, 'sync')) {
        if (seen.has(migration.id)) continue;
        state.skills.localMigrations.push(migration);
        seen.add(migration.id);
      }
      if (!state.harnesses.linked.length && (added.length || updated.length || migrations.migrated.length)) {
        const detected = detectHarnesses().map(({ id }) => id);
        state.harnesses.linked = detected.length ? detected.sort() : ['pi'];
      }
    }

    const sync = state.harnesses.linked.length
      ? await syncStateSkillsToHarnesses(state, { harnessIds: state.harnesses.linked, dryRun, force, syncMode })
      : null;
    return {
      ok: sync?.ok ?? true, dryRun, sourceHost: bundle.sourceHost, revision: bundle.revision, bundleHash: bundle.bundleHash,
      added, updated, unchanged, skippedRetired, preservedManual, preservedModified, migrations, sync,
    };
  } finally {
    if (stagedRoot) await fs.remove(stagedRoot);
  }
}
