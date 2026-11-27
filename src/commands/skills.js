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

export async function runSkillsListCommand(options = {}, { version = 'unknown' } = {}) {
  const { state } = await readState(version);
  const bundled = await listBundledSkillNames();
  const remoteNames = Object.keys(state.skills.remoteSources || {});
  const allNames = [...new Set([...bundled, ...remoteNames])].sort();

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
    const isRemote = Boolean(state.skills.remoteSources?.[name]);
    const meta = isRemote
      ? { name, category: 'remote', isCore: false, description: `Imported from ${state.skills.remoteSources[name].repo}`, subSkills: [] }
      : await getSkillMetadata(name);
    const installed = activeSet.has(name);
    if (options.category && meta.category !== options.category) continue;
    if (options.installed && !installed) continue;
    items.push({ ...meta, installed, source: isRemote ? 'remote' : 'bundled' });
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
    if (item.source === 'remote') tags.push(pc.yellow('remote'));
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
  const picked = await promptCustomSkillSelection(initialSelected, {
    title: overrideTargets
      ? `Skills override for ${targetNames.join(', ')}`
      : 'Takomi Shared Skills',
    subtitle: overrideTargets
      ? 'Edits apply as per-harness overrides on the selected harness(es) only.'
      : `Linked harnesses: ${targetNames.join(', ') || 'auto-detected'}`,
    extraSkills: Object.keys(state.skills.remoteSources || {}),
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
      } else if (bundledSet.has(token) || state.skills.remoteSources?.[token]) {
        skillsToAdd.add(token);
      } else {
        unknown.push(token);
      }
    }

    if (unknown.length) {
      return { error: `Unknown skill(s): ${unknown.join(', ')}` };
    }

    const toAddList = [...skillsToAdd].sort();
    if (target.isOverride) {
      ensureLinkedHarnesses(state, target.ids);
      const sharedSet = new Set(state.skills.shared);
      for (const harnessId of target.ids) {
        const current = state.harnesses.overrides[harnessId] || { add: [], exclude: [] };
        const addSet = new Set(current.add);
        const excludeSet = new Set(current.exclude);
        for (const skill of toAddList) {
          excludeSet.delete(skill);
          if (!sharedSet.has(skill)) addSet.add(skill);
        }
        if (addSet.size || excludeSet.size) {
          state.harnesses.overrides[harnessId] = { add: [...addSet].sort(), exclude: [...excludeSet].sort() };
        } else {
          delete state.harnesses.overrides[harnessId];
        }
      }
    } else {
      ensureLinkedHarnesses(state);
      state.skills.shared = [...new Set([...state.skills.shared, ...toAddList])].sort();
      for (const override of Object.values(state.harnesses.overrides)) {
        override.add = (override.add || []).filter((skill) => !skillsToAdd.has(skill));
      }
    }

    const syncResult = await syncStateSkillsToHarnesses(state, {
      harnessIds: target.isOverride ? target.ids : state.harnesses.linked,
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
