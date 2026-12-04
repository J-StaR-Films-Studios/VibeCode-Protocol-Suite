import fs from 'fs-extra';
import os from 'node:os';
import path from 'node:path';
import prompts from 'prompts';
import pc from 'picocolors';
import {
  getStoreSkillsDir,
  normalizeSyncMode,
  readState,
  resolveEffectiveSkillsForHarness,
  resolveSkillPreset,
  withStateLock,
  writeState,
} from '../state.js';
import {
  detectHarnesses,
  getHarnessById,
  listAllHarnesses,
  parseHarnessIds,
} from '../harness.js';
import {
  getSkillMetadata,
  getSkillsForCategories,
  listBundledSkillNames,
  SKILL_CATEGORIES,
} from '../skills-catalog.js';
import { fetchAndStageRemoteSkills, isRemoteSkillSpec } from '../fetcher.js';
import { copyOwnedTree, hashPath } from '../owned-tree.js';
import { validateSkillName } from '../skills-migrations.js';
import { bumpBundleRevision, readSyncConfig, writeSyncConfig } from '../sync-config.js';
import { runSyncPushCommand } from './sync.js';
import {
  isInteractiveTerminal,
  printJson,
  promptCustomSkillSelection,
  promptSkillConflictResolution,
  requireInteractiveOrFlags,
  summarizePreservedSkills,
  syncStateSkillsToHarnesses,
  withSpinner,
} from './common.js';

function resolveTargetHarnessIds(forFlag) {
  if (!forFlag) return { ids: null, isOverride: false, unknown: [] };
  const lower = String(forFlag).trim().toLowerCase();
  if (lower === 'all') {
    return { ids: listAllHarnesses().map((h) => h.id), isOverride: true, unknown: [] };
  }
  if (lower === 'detected') {
    const detected = detectHarnesses().map((h) => h.id);
    return { ids: detected.length ? detected : ['pi'], isOverride: true, unknown: [] };
  }
  const parsed = parseHarnessIds(forFlag);
  return { ids: parsed.ids, isOverride: true, unknown: parsed.unknown };
}

function ensureLinkedHarnesses(state, explicitIds = null) {
  if (explicitIds && explicitIds.length > 0) {
    state.harnesses.linked = [...new Set([...state.harnesses.linked, ...explicitIds])].sort();
    return state.harnesses.linked;
  }
  if (state.harnesses.linked.length === 0) {
    const detected = detectHarnesses().map((h) => h.id);
    state.harnesses.linked = detected.length ? detected : ['pi'];
  }
  return state.harnesses.linked;
}

function printSkillsSyncOutcome(syncResult, { dryRun = false, force = false } = {}) {
  if (dryRun) console.log(pc.magenta('\nSkills sync plan (dry run)\n'));
  else console.log(pc.green('\nSkills synced\n'));

  let sawPreserved = false;
  for (const h of Object.values(syncResult.harnesses)) {
    if (!h.ok) {
      console.log(pc.red(`  x ${h.name}: ${h.error}`));
      continue;
    }
    const parts = [];
    if (h.added.length) parts.push(pc.green(`+${h.added.length} added`));
    if (h.updated.length) parts.push(pc.cyan(`~${h.updated.length} updated`));
    if (h.removed.length) parts.push(pc.yellow(`-${h.removed.length} removed`));
    if (!parts.length) parts.push(pc.dim('unchanged'));
    console.log(`  ${h.name.padEnd(14)} ${h.effectiveCount} total (${parts.join(', ')}) -> ${pc.dim(h.targetPath)}`);
    if (h.preservedManual.length) {
      sawPreserved = true;
      console.log(pc.yellow(`      preserved manual: ${h.preservedManual.join(', ')}`));
    }
    if (h.preservedModified.length) {
      sawPreserved = true;
      console.log(pc.yellow(`      preserved modified: ${h.preservedModified.join(', ')}`));
    }
  }
  if (sawPreserved && !force) {
    console.log(pc.dim('  Tip: pass --force to replace preserved colliding or modified Takomi skills.'));
  }
  console.log('');
}

async function syncedSkillMetadata(name, entry) {
  const source = entry.origin === 'draft' ? 'draft' : 'synced';
  return { ...await getSkillMetadata(name, getStoreSkillsDir()), category: source, source };
}

export async function runSkillsListCommand(options = {}, { version = 'unknown' } = {}) {
  const { state } = await readState(version);
  const bundled = await listBundledSkillNames();
  const remoteNames = Object.keys(state.skills.remoteSources || {});
  const allNames = [...new Set([...bundled, ...remoteNames, ...Object.keys(state.skills.synced)])].sort();

  let targetHarness = null;
  if (options.for) {
    const parsed = parseHarnessIds(options.for);
    if (parsed.unknown.length || parsed.ids.length !== 1) {
      return requireInteractiveOrFlags(`Pass one valid harness to --for (got "${options.for}").`, 'takomi skills list --for claude', { json: options.json });
    }
    targetHarness = parsed.ids[0];
  }

  const activeSet = new Set(
    targetHarness ? resolveEffectiveSkillsForHarness(state, targetHarness) : state.skills.shared,
  );

  const items = [];
  for (const name of allNames) {
    const remote = Object.hasOwn(state.skills.remoteSources, name) ? state.skills.remoteSources[name] : null;
    const meta = Object.hasOwn(state.skills.synced, name)
      ? await syncedSkillMetadata(name, state.skills.synced[name])
      : remote
        ? { name, category: 'remote', isCore: false, description: `Imported from ${remote.repo}`, subSkills: [], source: 'remote' }
        : { ...await getSkillMetadata(name), source: 'bundled' };
    const installed = activeSet.has(name);
    if (options.category && meta.category !== options.category) continue;
    if (options.installed && !installed) continue;
    items.push({ ...meta, installed });
  }

  if (options.json) {
    printJson({
      scope: targetHarness ? `harness:${targetHarness}` : 'shared',
      count: items.length,
      installedCount: items.filter((i) => i.installed).length,
      skills: items,
    });
    return items;
  }

  const scopeLabel = targetHarness ? getHarnessById(targetHarness)?.name || targetHarness : 'shared';
  console.log(pc.magenta(`\nTakomi Skills`) + pc.dim(` (${items.length} shown, scope: ${scopeLabel})\n`));
  for (const item of items) {
    const mark = item.installed ? pc.green('[x]') : pc.dim('[ ]');
    const tags = [];
    if (item.isCore) tags.push(pc.cyan('core'));
    if (item.source !== 'bundled') tags.push(pc.yellow(item.source));
    if (item.subSkills.length) tags.push(pc.dim(`${item.subSkills.length} sub`));
    const tagText = tags.length ? ` (${tags.join(', ')})` : '';
    console.log(`  ${mark} ${pc.white(item.name)}${tagText}`);
    if (item.description) console.log(pc.dim(`      ${item.description}`));
  }
  console.log('');
  return items;
}

export async function runSkillsInteractiveCommand(options = {}, { version = 'unknown' } = {}) {
  if (!isInteractiveTerminal() || options.json) {
    return runSkillsListCommand(options, { version });
  }

  const { state } = await readState(version);
  const target = resolveTargetHarnessIds(options.for);
  if (target.unknown.length) {
    return requireInteractiveOrFlags(`Unknown harness(es): ${target.unknown.join(', ')}`, 'takomi status', { json: options.json });
  }

  const overrideTargets = target.isOverride ? target.ids : null;
  if (overrideTargets && overrideTargets.length > 1) {
    return requireInteractiveOrFlags(
      'Interactive skills picker supports at most one harness with --for so existing per-harness overrides are not overwritten.',
      `takomi skills add <skill> --for ${overrideTargets.join(',')}`,
      { json: options.json },
    );
  }
  const initialSelected = overrideTargets
    ? resolveEffectiveSkillsForHarness(state, overrideTargets[0])
    : [...state.skills.shared];

  const targetNames = (overrideTargets || state.harnesses.linked).map((id) => getHarnessById(id)?.name || id);
  const syncedMetadata = await Promise.all(Object.entries(state.skills.synced).map(([name, entry]) => syncedSkillMetadata(name, entry)));
  const picked = await promptCustomSkillSelection(initialSelected, {
    title: overrideTargets
      ? `Skills override for ${targetNames.join(', ')}`
      : 'Takomi Shared Skills',
    subtitle: overrideTargets
      ? 'Edits apply as per-harness overrides on the selected harness(es) only.'
      : `Linked harnesses: ${targetNames.join(', ') || 'auto-detected'}`,
    extraSkills: [...new Set([...Object.keys(state.skills.remoteSources), ...syncedMetadata.map(({ name }) => name)])],
    skillMetadata: new Map(syncedMetadata.map((meta) => [meta.name, meta])),
  });

  if (!picked) return null;

  const applySelectionToState = (targetState) => {
    if (overrideTargets) {
      ensureLinkedHarnesses(targetState, overrideTargets);
      const sharedSet = new Set(targetState.skills.shared);
      const pickedSet = new Set(picked);
      const add = picked.filter((s) => !sharedSet.has(s));
      const exclude = targetState.skills.shared.filter((s) => !pickedSet.has(s));
      for (const harnessId of overrideTargets) {
        if (add.length || exclude.length) targetState.harnesses.overrides[harnessId] = { add: [...add], exclude: [...exclude] };
        else delete targetState.harnesses.overrides[harnessId];
      }
      return overrideTargets;
    }
    ensureLinkedHarnesses(targetState);
    targetState.skills.shared = picked;
    return targetState.harnesses.linked;
  };

  const previewState = JSON.parse(JSON.stringify(state));
  const previewHarnessIds = applySelectionToState(previewState);
  const syncMode = options.syncMode ? normalizeSyncMode(options.syncMode) : state.syncMode;

  let effectiveForce = Boolean(options.force);
  let preview = await syncStateSkillsToHarnesses(previewState, {
    harnessIds: previewHarnessIds,
    dryRun: true,
    force: effectiveForce,
    syncMode,
  });

  if (options.dryRun) {
    printSkillsSyncOutcome(preview, { dryRun: true, force: effectiveForce });
    return preview;
  }

  if (!effectiveForce && !options.yes && summarizePreservedSkills(preview).total > 0) {
    printSkillsSyncOutcome(preview, { dryRun: true, force: false });
    const choice = await promptSkillConflictResolution(preview);
    if (!choice) {
      console.log(pc.dim('Cancelled. No files were changed.\n'));
      return null;
    }
    if (choice === 'overwrite') {
      effectiveForce = true;
      preview = await syncStateSkillsToHarnesses(previewState, {
        harnessIds: previewHarnessIds,
        dryRun: true,
        force: true,
        syncMode,
      });
    }
  }

  const removedCount = Object.values(preview.harnesses).reduce((sum, h) => sum + h.removed.length, 0);
  if (removedCount > 0 && !options.yes) {
    printSkillsSyncOutcome(preview, { dryRun: true, force: effectiveForce });
    const confirm = await prompts({
      type: 'confirm',
      name: 'ok',
      message: `Apply changes (removes ${removedCount} Takomi-managed skill link/copy)?`,
      initial: true,
    });
    if (!confirm.ok) {
      console.log(pc.dim('Cancelled. No files were changed.\n'));
      return null;
    }
  }

  const applied = await withStateLock(async () => {
    const { state: lockedState } = await readState(version);
    const harnessIds = applySelectionToState(lockedState);
    const result = await syncStateSkillsToHarnesses(lockedState, {
      harnessIds,
      dryRun: false,
      force: effectiveForce,
      syncMode,
    });
    await writeState(lockedState, version);
    return result;
  });

  printSkillsSyncOutcome(applied, { dryRun: false, force: effectiveForce });
  return applied;
}

function addSkillsToSelection(state, names, target) {
  const toAdd = new Set(names);
  if (!target.isOverride) {
    ensureLinkedHarnesses(state);
    state.skills.shared = [...new Set([...state.skills.shared, ...toAdd])].sort();
    for (const override of Object.values(state.harnesses.overrides)) {
      override.add = override.add.filter((skill) => !toAdd.has(skill));
    }
    return state.harnesses.linked;
  }
  ensureLinkedHarnesses(state, target.ids);
  const shared = new Set(state.skills.shared);
  for (const harnessId of target.ids) {
    const current = state.harnesses.overrides[harnessId] || { add: [], exclude: [] };
    const add = [...new Set([...current.add, ...names.filter((name) => !shared.has(name))])].sort();
    const exclude = current.exclude.filter((name) => !toAdd.has(name));
    if (add.length || exclude.length) state.harnesses.overrides[harnessId] = { add, exclude };
    else delete state.harnesses.overrides[harnessId];
  }
  return target.ids;
}

export async function runSkillsAddCommand(items = [], options = {}, { version = 'unknown' } = {}) {
  if (!items.length) {
    return requireInteractiveOrFlags(
      'Specify one or more skill names, presets (core, all), category:<id>, or GitHub URLs.',
      'takomi skills add convex hyperframes --for cursor',
      { json: options.json },
    );
  }

  const target = resolveTargetHarnessIds(options.for);
  if (target.unknown.length) {
    return requireInteractiveOrFlags(`Unknown harness(es): ${target.unknown.join(', ')}`, 'takomi status', { json: options.json });
  }

  const execute = async () => {
    const { state } = await readState(version);
    const bundledSet = new Set(await listBundledSkillNames());
    const categoryIds = new Set(SKILL_CATEGORIES.map((c) => c.id));
    const skillsToAdd = new Set();
    const remoteReports = [];
    const unknown = [];

    for (const raw of items) {
      const token = String(raw).trim();
      if (!token) continue;

      if (token === 'core' || token === 'all') {
        for (const s of await resolveSkillPreset(token)) skillsToAdd.add(s);
      } else if (token.startsWith('category:')) {
        const catId = token.slice('category:'.length);
        if (!categoryIds.has(catId)) unknown.push(token);
        else for (const s of await getSkillsForCategories([catId])) skillsToAdd.add(s);
      } else if (isRemoteSkillSpec(token)) {
        const remoteResult = await withSpinner(
          `Fetching ${token}...`,
          () => fetchAndStageRemoteSkills(token, {
            storeSkillsDir: getStoreSkillsDir(),
            dryRun: Boolean(options.dryRun),
            force: Boolean(options.force),
            state,
          }),
          { silent: Boolean(options.json) },
        );
        remoteReports.push(remoteResult);
        for (const name of remoteResult.discovered) skillsToAdd.add(name);
      } else if (bundledSet.has(token) || Object.hasOwn(state.skills.remoteSources, token) || Object.hasOwn(state.skills.synced, token)) {
        skillsToAdd.add(token);
      } else {
        unknown.push(token);
      }
    }

    if (unknown.length) {
      return { error: `Unknown skill(s): ${unknown.join(', ')}` };
    }

    const toAddList = [...skillsToAdd].sort();
    const harnessIds = addSkillsToSelection(state, toAddList, target);
    const syncResult = await syncStateSkillsToHarnesses(state, {
      harnessIds,
      dryRun: Boolean(options.dryRun),
      force: Boolean(options.force),
      syncMode: options.syncMode ? normalizeSyncMode(options.syncMode) : state.syncMode,
    });

    if (!options.dryRun) await writeState(state, version);
    return { toAddList, remoteReports, syncResult };
  };

  const outcome = options.dryRun ? await execute() : await withStateLock(execute);
  if (outcome.error) {
    return requireInteractiveOrFlags(outcome.error, 'takomi skills list', { json: options.json });
  }

  const { toAddList, remoteReports, syncResult } = outcome;
  if (options.json) {
    printJson({ ok: syncResult.ok, dryRun: Boolean(options.dryRun), added: toAddList, remote: remoteReports, sync: syncResult });
  } else {
    if (remoteReports.length) {
      for (const report of remoteReports) {
        console.log(pc.green(`+ Fetched ${report.discovered.length} skill(s) from ${report.source.slug} (${report.method}): ${report.discovered.join(', ')}`));
        if (report.preservedModified?.length) {
          console.log(pc.yellow(`  preserved modified in store: ${report.preservedModified.join(', ')}`));
        }
      }
    }
    printSkillsSyncOutcome(syncResult, { dryRun: Boolean(options.dryRun), force: Boolean(options.force) });
  }
  if (!syncResult.ok) process.exitCode = 1;
  return syncResult;
}

async function findSkillDirectory(target, draftsDir) {
  const direct = path.resolve(target);
  let candidates = [direct];
  if (!(await fs.stat(direct).catch((error) => {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null;
    throw error;
  }))?.isDirectory() && path.basename(target) === target) {
    const name = validateSkillName(target);
    const roots = [
      path.join(process.env.TAKOMI_TEST_HOME || os.homedir(), '.agents', 'skills'),
      getHarnessById('pi').targets.skills,
      ...detectHarnesses().map(({ targets }) => targets.skills),
      getStoreSkillsDir(),
      draftsDir,
    ].filter(Boolean);
    candidates = [...new Set(roots)].map((root) => path.join(root, name));
  }
  for (const candidate of candidates) {
    try {
      if ((await fs.stat(path.join(candidate, 'SKILL.md'))).isFile()) return candidate;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
  }
  throw new Error(`Could not find a skill directory with SKILL.md for "${target}".`);
}

function isChildPath(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return Boolean(relative && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function existingPath(filePath) {
  try {
    return await fs.lstat(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function checkAdoptionDestination(src, dest, sourceHash, recordedHash, force) {
  const existing = await existingPath(dest);
  const actual = existing?.isDirectory() ? await fs.realpath(dest) : dest;
  if (actual === src) return false;
  if (isChildPath(src, actual) || isChildPath(actual, src)) {
    throw new Error(`The skill source and destination overlap: ${src} and ${dest}.`);
  }
  if (existing && !force) {
    const hash = await hashPath(dest);
    if (hash === sourceHash && existing.isDirectory()) return false;
    if (hash !== recordedHash) throw new Error(`A manual or modified skill exists at ${dest}. Use --force to replace it.`);
  }
  return true;
}

async function replaceSkillDirectory(src, dest) {
  const parent = path.dirname(dest);
  await fs.ensureDir(parent);
  const staging = await fs.mkdtemp(path.join(parent, '.takomi-adopt-'));
  try {
    const staged = path.join(staging, 'skill');
    await copyOwnedTree(src, staged);
    await fs.move(staged, dest, { overwrite: true });
  } finally {
    await fs.remove(staging);
  }
}

async function reportLocalSkillChange(result, message, options, context) {
  if (!options.json) {
    console.log(result.dryRun ? pc.magenta(message) : pc.green(message));
    if (result.sync) printSkillsSyncOutcome(result.sync, { force: options.force });
  }
  if (options.push && !result.dryRun) {
    result.push = await runSyncPushCommand(null, { force: options.force, json: false, silent: Boolean(options.json) }, context);
    result.ok &&= result.push.ok;
  }
  if (options.json) printJson(result);
  if (!result.ok) process.exitCode = 1;
  return result;
}

export async function runSkillsAdoptCommand(target, options = {}, { version, runProcess } = {}) {
  const selection = resolveTargetHarnessIds(options.for);
  if (selection.unknown.length) {
    return requireInteractiveOrFlags(`Unknown harness(es): ${selection.unknown.join(', ')}`, 'takomi status', options);
  }
  const dryRun = Boolean(options.dryRun);
  const adopt = async () => {
    const { state } = await readState(version);
    const config = await readSyncConfig();
    const draftsDir = options.draftsDir !== undefined ? path.resolve(options.draftsDir) : config.draftsDir;
    if (options.draft && !draftsDir) {
      throw new Error('No drafts directory is set. Run `takomi sync config --drafts-dir <path>` or pass `--drafts-dir <path>`.');
    }
    const resolvedDir = await findSkillDirectory(target, draftsDir);
    const name = validateSkillName(options.name || path.basename(resolvedDir));
    const bundled = await listBundledSkillNames();
    if (!options.force && bundled.includes(name)) throw new Error(`"${name}" is bundled. Choose another name with --name or use --force.`);
    const src = await fs.realpath(resolvedDir);
    const dest = path.resolve(getStoreSkillsDir(), name);
    const destDraft = options.draft ? path.resolve(draftsDir, name) : null;
    if (destDraft && (isChildPath(dest, destDraft) || isChildPath(destDraft, dest))) {
      throw new Error('The store and draft skill directories overlap. Choose another drafts directory.');
    }
    const sourceHash = await hashPath(src);
    const trackedHash = Object.hasOwn(state.skills.synced, name) ? state.skills.synced[name].hash : null;
    const ownedHash = Object.hasOwn(state.skills.storeOwned, name) ? state.skills.storeOwned[name].hash : null;
    const copyStore = await checkAdoptionDestination(src, dest, sourceHash, trackedHash || ownedHash, options.force);
    const copyDraft = destDraft && destDraft !== dest
      && await checkAdoptionDestination(src, destDraft, sourceHash, trackedHash, options.force);
    const harnessIds = addSkillsToSelection(state, [name], selection);
    const result = { ok: true, dryRun, name, source: resolvedDir, targetPath: dest, draftPath: destDraft, harnessIds };
    if (dryRun) return result;

    if (copyStore) await replaceSkillDirectory(src, dest);
    if (copyDraft) await replaceSkillDirectory(src, destDraft);
    const hash = await hashPath(dest);
    const revision = bumpBundleRevision(config);
    const now = new Date().toISOString();
    state.skills.synced[name] = { origin: options.draft ? 'draft' : 'local', originHost: os.hostname(), hash, updatedAt: now, revision };
    state.skills.storeOwned[name] = { source: 'synced', hash, targetPath: dest, installedAt: now };
    for (const harnessId of harnessIds) {
      const harness = getHarnessById(harnessId);
      if (!harness?.targets?.skills) continue;
      const harnessSkillPath = path.resolve(harness.targets.skills, name);
      if (harnessSkillPath === path.resolve(resolvedDir) && !state.harnesses.owned?.[harnessId]?.[name]) {
        state.harnesses.owned[harnessId] ??= {};
        state.harnesses.owned[harnessId][name] = {
          hash: await hashPath(harnessSkillPath),
          targetPath: harnessSkillPath,
          sourcePath: dest,
          syncMethod: 'copy',
          syncedAt: now,
        };
      }
    }
    const sync = await syncStateSkillsToHarnesses(state, {
      harnessIds, force: options.force, syncMode: options.syncMode && normalizeSyncMode(options.syncMode),
    });
    await writeState(state, version);
    await writeSyncConfig(config);
    return { ...result, ok: sync.ok, revision, sync };
  };

  let result;
  try {
    result = dryRun ? await adopt() : await withStateLock(adopt);
  } catch (error) {
    return requireInteractiveOrFlags(error.message, 'takomi skills adopt ./my-skill', options);
  }
  return reportLocalSkillChange(result, `${dryRun ? 'Would adopt' : 'Adopted'} ${result.name}${options.draft ? ' as a draft' : ''}.`, options, { version, runProcess });
}

export async function runSkillsRenameCommand(oldName, newName, options = {}, { version, runProcess } = {}) {
  const dryRun = Boolean(options.dryRun);
  const rename = async () => {
    const from = validateSkillName(oldName);
    const to = validateSkillName(newName);
    if (from === to) throw new Error('Choose a different name for the skill.');
    const { state } = await readState(version);
    const { skills, harnesses } = state;
    if (!Object.hasOwn(skills.synced, from)) throw new Error(`"${from}" is not a synced skill. Adopt it first.`);
    const config = await readSyncConfig();
    const src = path.resolve(getStoreSkillsDir(), from);
    const dest = path.resolve(getStoreSkillsDir(), to);
    if (!(await existingPath(src))?.isDirectory()) throw new Error(`Skill directory not found: ${src}`);
    if (!options.force && ((await listBundledSkillNames()).includes(to) || Object.hasOwn(skills.synced, to) || await existingPath(dest))) {
      throw new Error(`"${to}" already exists. Use --force to replace it.`);
    }
    const draftSrc = config.draftsDir ? path.resolve(config.draftsDir, from) : null;
    const draftDest = config.draftsDir ? path.resolve(config.draftsDir, to) : null;
    const draftEntry = draftSrc && await existingPath(draftSrc);
    if (draftEntry && !draftEntry.isDirectory()) throw new Error(`Not a draft skill directory: ${draftSrc}`);
    const moveDraft = draftEntry && await fs.realpath(draftSrc) !== await fs.realpath(src);
    if (moveDraft && [src, dest].some((storePath) => [draftSrc, draftDest].some((draftPath) => (
      isChildPath(storePath, draftPath) || isChildPath(draftPath, storePath)
    )))) throw new Error('The store and draft skill directories overlap. Choose another drafts directory.');
    if (moveDraft && !options.force && await existingPath(draftDest)) {
      throw new Error(`A draft already exists at ${draftDest}. Use --force to replace it.`);
    }
    const result = { ok: true, dryRun, from, to };
    if (dryRun) return result;

    await fs.move(src, dest, { overwrite: Boolean(options.force) });
    if (moveDraft) await fs.move(draftSrc, draftDest, { overwrite: Boolean(options.force) });
    const revision = bumpBundleRevision(config);
    const now = new Date().toISOString();
    const hash = await hashPath(dest);
    skills.synced[to] = { ...skills.synced[from], hash, updatedAt: now, revision };
    skills.storeOwned[to] = { source: 'synced', hash, targetPath: dest, installedAt: now };
    delete skills.synced[from];
    delete skills.storeOwned[from];
    const replace = (names) => [...new Set(names.map((name) => name === from ? to : name))].sort();
    skills.shared = replace(skills.shared);
    for (const override of Object.values(harnesses.overrides)) {
      override.add = replace(override.add);
      override.exclude = replace(override.exclude).filter((name) => !override.add.includes(name));
    }
    skills.localMigrations.push({
      id: `local:${from}->${to}:${Date.now()}`, kind: 'rename', from, to,
      reason: 'Renamed locally', createdAt: now, sourceHost: os.hostname(),
    });
    const sync = await syncStateSkillsToHarnesses(state, { force: options.force });
    await writeState(state, version);
    await writeSyncConfig(config);
    return { ...result, ok: sync.ok, revision, sync };
  };

  let result;
  try {
    result = dryRun ? await rename() : await withStateLock(rename);
  } catch (error) {
    return requireInteractiveOrFlags(error.message, 'takomi skills rename old-name new-name', options);
  }
  return reportLocalSkillChange(result, `${dryRun ? 'Would rename' : 'Renamed'} ${result.from} to ${result.to}.`, options, { version, runProcess });
}

export async function runSkillsRemoveCommand(items = [], options = {}, { version = 'unknown' } = {}) {
  if (!items.length) {
    return requireInteractiveOrFlags(
      'Specify one or more skill names to remove.',
      'takomi skills remove hyperframes --for cursor',
      { json: options.json },
    );
  }

  const target = resolveTargetHarnessIds(options.for);
  if (target.unknown.length) {
    return requireInteractiveOrFlags(`Unknown harness(es): ${target.unknown.join(', ')}`, 'takomi status', { json: options.json });
  }

  const toRemove = new Set(items.map((item) => String(item).trim()).filter(Boolean));
  const execute = async () => {
    const { state } = await readState(version);
    if (target.isOverride) {
      const sharedSet = new Set(state.skills.shared);
      for (const harnessId of target.ids) {
        const current = state.harnesses.overrides[harnessId] || { add: [], exclude: [] };
        const addSet = new Set(current.add);
        const excludeSet = new Set(current.exclude);
        for (const skill of toRemove) {
          addSet.delete(skill);
          if (sharedSet.has(skill)) excludeSet.add(skill);
        }
        if (addSet.size || excludeSet.size) {
          state.harnesses.overrides[harnessId] = { add: [...addSet].sort(), exclude: [...excludeSet].sort() };
        } else {
          delete state.harnesses.overrides[harnessId];
        }
      }
    } else {
      state.skills.shared = state.skills.shared.filter((skill) => !toRemove.has(skill));
      for (const [harnessId, override] of Object.entries(state.harnesses.overrides)) {
        override.add = (override.add || []).filter((skill) => !toRemove.has(skill));
        override.exclude = (override.exclude || []).filter((skill) => !toRemove.has(skill));
        if (!override.add.length && !override.exclude.length) delete state.harnesses.overrides[harnessId];
      }
      if (!options.dryRun) {
        const storeDir = getStoreSkillsDir();
        for (const skill of toRemove) {
          const isSynced = Object.hasOwn(state.skills.synced || {}, skill);
          const hasPreservedMigration = Object.values(state.skills.appliedMigrations || {}).some(
            (entry) => entry.status === 'preserved-modified' && entry.from === skill,
          );
          if (isSynced || hasPreservedMigration) {
            delete state.skills.synced[skill];
            delete state.skills.storeOwned[skill];
            await fs.remove(path.join(storeDir, skill)).catch(() => {});
            for (const [migrationId, entry] of Object.entries(state.skills.appliedMigrations || {})) {
              if (entry.status === 'preserved-modified' && entry.from === skill) {
                delete state.skills.appliedMigrations[migrationId];
              }
            }
          }
        }
      }
    }

    const harnessIds = target.isOverride ? target.ids : state.harnesses.linked;
    const syncResult = await syncStateSkillsToHarnesses(state, {
      harnessIds,
      dryRun: Boolean(options.dryRun),
      force: Boolean(options.force),
      syncMode: options.syncMode ? normalizeSyncMode(options.syncMode) : state.syncMode,
    });

    if (!options.dryRun) await writeState(state, version);
    return syncResult;
  };

  const syncResult = options.dryRun ? await execute() : await withStateLock(execute);

  if (options.json) {
    printJson({ ok: syncResult.ok, dryRun: Boolean(options.dryRun), removed: [...toRemove].sort(), sync: syncResult });
  } else {
    printSkillsSyncOutcome(syncResult, { dryRun: Boolean(options.dryRun), force: Boolean(options.force) });
  }
  if (!syncResult.ok) process.exitCode = 1;
  return syncResult;
}

export async function runSkillsPresetCommand(preset, options = {}, { version = 'unknown' } = {}) {
  const normalized = String(preset || '').trim().toLowerCase();
  if (!['core', 'all', 'none'].includes(normalized)) {
    return requireInteractiveOrFlags(`Unsupported preset "${preset}". Use core, all, or none.`, 'takomi skills preset core --yes', { json: options.json });
  }

  const target = resolveTargetHarnessIds(options.for);
  if (target.unknown.length) {
    return requireInteractiveOrFlags(`Unknown harness(es): ${target.unknown.join(', ')}`, 'takomi status', { json: options.json });
  }

  const nextSkills = await resolveSkillPreset(normalized);
  const execute = async () => {
    const { state } = await readState(version);
    if (target.isOverride) {
      ensureLinkedHarnesses(state, target.ids);
      const sharedSet = new Set(state.skills.shared);
      const nextSet = new Set(nextSkills);
      for (const harnessId of target.ids) {
        const add = nextSkills.filter((s) => !sharedSet.has(s));
        const exclude = state.skills.shared.filter((s) => !nextSet.has(s));
        if (add.length || exclude.length) state.harnesses.overrides[harnessId] = { add, exclude };
        else delete state.harnesses.overrides[harnessId];
      }
    } else {
      ensureLinkedHarnesses(state);
      state.skills.shared = nextSkills;
    }

    const harnessIds = target.isOverride ? target.ids : state.harnesses.linked;
    const syncResult = await syncStateSkillsToHarnesses(state, {
      harnessIds,
      dryRun: Boolean(options.dryRun),
      force: Boolean(options.force),
      syncMode: options.syncMode ? normalizeSyncMode(options.syncMode) : state.syncMode,
    });

    if (!options.dryRun) await writeState(state, version);
    return syncResult;
  };

  const syncResult = options.dryRun ? await execute() : await withStateLock(execute);

  if (options.json) {
    printJson({ ok: syncResult.ok, dryRun: Boolean(options.dryRun), preset: normalized, selectedCount: nextSkills.length, sync: syncResult });
  } else {
    printSkillsSyncOutcome(syncResult, { dryRun: Boolean(options.dryRun), force: Boolean(options.force) });
  }
  if (!syncResult.ok) process.exitCode = 1;
  return syncResult;
}

export async function runSkillsSyncCommand(options = {}, { version = 'unknown' } = {}) {
  const target = resolveTargetHarnessIds(options.for);
  if (target.unknown.length) {
    return requireInteractiveOrFlags(`Unknown harness(es): ${target.unknown.join(', ')}`, 'takomi status', { json: options.json });
  }

  let effectiveForce = Boolean(options.force);
  if (!options.dryRun && !effectiveForce && !options.yes && !options.json && isInteractiveTerminal()) {
    const { state: previewState } = await readState(version);
    const previewHarnessIds = target.isOverride ? [...new Set([...previewState.harnesses.linked, ...target.ids])].sort() : previewState.harnesses.linked;
    if (previewHarnessIds.length > 0) {
      const preview = await syncStateSkillsToHarnesses(previewState, {
        harnessIds: target.isOverride ? target.ids : previewState.harnesses.linked,
        dryRun: true,
        force: false,
        syncMode: options.syncMode ? normalizeSyncMode(options.syncMode) : previewState.syncMode,
      });
      if (summarizePreservedSkills(preview).total > 0) {
        printSkillsSyncOutcome(preview, { dryRun: true, force: false });
        const choice = await promptSkillConflictResolution(preview);
        if (!choice) {
          console.log(pc.dim('Cancelled. No files were changed.\n'));
          return null;
        }
        if (choice === 'overwrite') effectiveForce = true;
      }
    }
  }

  const execute = async () => {
    const { state } = await readState(version);
    const harnessIds = target.isOverride ? ensureLinkedHarnesses(state, target.ids) : state.harnesses.linked;
    if (harnessIds.length === 0) return { empty: true };

    const syncResult = await syncStateSkillsToHarnesses(state, {
      harnessIds: target.isOverride ? target.ids : state.harnesses.linked,
      dryRun: Boolean(options.dryRun),
      force: effectiveForce,
      syncMode: options.syncMode ? normalizeSyncMode(options.syncMode) : state.syncMode,
    });

    if (!options.dryRun) await writeState(state, version);
    return { empty: false, syncResult };
  };

  const outcome = options.dryRun ? await execute() : await withStateLock(execute);
  if (outcome.empty) {
    if (options.json) printJson({ ok: true, message: 'No harnesses linked yet.', harnesses: {} });
    else console.log(pc.yellow('No harnesses are linked yet. Run `takomi setup` or `takomi skills add core --for <harness>`.'));
    return null;
  }

  const { syncResult } = outcome;
  if (options.json) printJson({ ok: syncResult.ok, dryRun: Boolean(options.dryRun), sync: syncResult });
  else printSkillsSyncOutcome(syncResult, { dryRun: Boolean(options.dryRun), force: effectiveForce });

  if (!syncResult.ok) process.exitCode = 1;
  return syncResult;
}
