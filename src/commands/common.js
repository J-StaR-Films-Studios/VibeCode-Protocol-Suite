import prompts from 'prompts';
import pc from 'picocolors';
import {
  getAllNeededStoreSkills,
  getStoreSkillsDir,
  normalizeSyncMode,
  reconcileStoreSkills,
  resolveEffectiveSkillsForHarness,
} from '../state.js';
import { getHarnessById, syncSkillsList } from '../harness.js';
import {
  colorCategory,
  getSkillChoices,
  getSkillsForCategories,
  getUncategorizedSkills,
  listBundledSkillNames,
  SKILL_CATEGORIES,
} from '../skills-catalog.js';
import { promptSkillCategoryTui } from '../skills-selection-tui.js';

export function isInteractiveTerminal() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI);
}

export function parseCsvList(input) {
  if (!input) return [];
  const parts = Array.isArray(input) ? input : [input];
  return [...new Set(
    parts
      .flatMap((entry) => String(entry).split(','))
      .map((entry) => entry.trim())
      .filter(Boolean),
  )];
}

export function printJson(payload) {
  console.log(JSON.stringify(payload, null, 2));
}

const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

export function startSpinner(label, { silent = false } = {}) {
  if (silent) {
    return {
      update() {},
      succeed() {},
      warn() {},
      fail() {},
      stop() {},
    };
  }

  const interactive = Boolean(process.stdout.isTTY && !process.env.CI);
  let text = label;
  let frame = 0;
  let timer = null;

  const renderFrame = () => {
    const width = Math.max(40, (process.stdout.columns || 80) - 2);
    const raw = `${SPINNER_FRAMES[frame % SPINNER_FRAMES.length]} ${text}`;
    const line = raw.length > width ? `${raw.slice(0, width - 1)}…` : raw;
    process.stdout.write(`\r\x1b[2K${pc.cyan(line)}`);
    frame += 1;
  };

  if (interactive) {
    renderFrame();
    timer = setInterval(renderFrame, 80);
    timer.unref?.();
  } else {
    console.log(pc.dim(`... ${text}`));
  }

  const clearLine = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (interactive) process.stdout.write('\r\x1b[2K');
  };

  return {
    update(nextLabel) {
      text = nextLabel;
      if (!interactive) console.log(pc.dim(`... ${text}`));
    },
    succeed(message) {
      clearLine();
      if (message) console.log(pc.green(`+ ${message}`));
    },
    warn(message) {
      clearLine();
      if (message) console.log(pc.yellow(`! ${message}`));
    },
    fail(message) {
      clearLine();
      if (message) console.log(pc.red(`x ${message}`));
    },
    stop() {
      clearLine();
    },
  };
}

export async function withSpinner(label, fn, { silent = false } = {}) {
  const spinner = startSpinner(label, { silent });
  try {
    const result = await fn(spinner);
    spinner.stop();
    return result;
  } catch (error) {
    spinner.stop();
    throw error;
  }
}

export function requireInteractiveOrFlags(message, exampleCommand, { json = false } = {}) {
  if (json) {
    printJson({ ok: false, error: message, example: exampleCommand });
  } else {
    console.error(pc.red(`Error: ${message}`));
    if (exampleCommand) console.error(pc.dim(`Example: ${exampleCommand}`));
  }
  process.exitCode = 1;
}

export async function promptCustomSkillSelection(initialSelected = [], options = {}) {
  const tuiSelection = await promptSkillCategoryTui({
    initialSelected,
    title: options.title || 'Takomi Skills Selector',
    subtitle: options.subtitle || '',
    extraSkills: options.extraSkills || [],
    skillMetadata: options.skillMetadata,
  });
  if (Array.isArray(tuiSelection)) return tuiSelection;
  if (tuiSelection === null) return null;

  const initialSet = new Set(initialSelected);
  const uncategorized = await getUncategorizedSkills();
  if (options.extraSkills?.length) {
    const bundled = new Set(await listBundledSkillNames());
    uncategorized.push(...options.extraSkills.filter((name) => !bundled.has(name)));
    uncategorized.sort();
  }
  const categoryChoices = SKILL_CATEGORIES.map((category) => ({
    title: colorCategory(category),
    value: category.id,
    selected: category.skills.some((skill) => initialSet.has(skill)),
    description: category.description,
  }));

  if (uncategorized.length) {
    categoryChoices.push({
      title: pc.dim('[Other / Uncategorized]'),
      value: '__uncategorized',
      selected: uncategorized.some((skill) => initialSet.has(skill)),
      description: 'Bundled or imported skills outside curated categories.',
    });
  }

  const categoryResponse = await prompts({
    type: 'multiselect',
    name: 'categories',
    message: 'Select skill categories:',
    choices: categoryChoices,
    hint: '- Space to select. Return to continue',
  });

  if (!categoryResponse.categories) return null;

  const selected = new Set();
  for (const categoryId of categoryResponse.categories) {
    const category = SKILL_CATEGORIES.find((item) => item.id === categoryId);
    const skillNames = categoryId === '__uncategorized'
      ? uncategorized
      : await getSkillsForCategories([categoryId]);
    const categoryHadInitial = skillNames.some((skill) => initialSet.has(skill));
    const defaultSelected = options.selectAllForNewCategories && !categoryHadInitial
      ? skillNames
      : skillNames.filter((skill) => initialSet.has(skill));

    const choices = await getSkillChoices(skillNames, defaultSelected);
    for (const choice of choices) {
      const meta = options.skillMetadata?.get(choice.value);
      if (meta) {
        choice.title = `${choice.title} (${meta.source})`;
        choice.description = meta.description;
      }
    }
    const skillResponse = await prompts({
      type: 'multiselect',
      name: 'skills',
      message: `Select skills in ${category?.title || 'Other / Uncategorized'}:`,
      choices,
      hint: '- Space to select. Return to continue',
    });

    if (!skillResponse.skills) return null;
    for (const skill of skillResponse.skills) selected.add(skill);
  }

  return [...selected].sort();
}

export function summarizePreservedSkills(syncResult) {
  if (!syncResult) return { total: 0, manualCount: 0, modifiedCount: 0, summary: '' };
  let manualCount = syncResult.store?.preservedManual?.length || 0;
  let modifiedCount = syncResult.store?.preservedModified?.length || 0;
  const parts = [];

  for (const h of Object.values(syncResult.harnesses || {})) {
    const hm = h.preservedManual?.length || 0;
    const hmod = h.preservedModified?.length || 0;
    manualCount += hm;
    modifiedCount += hmod;
    if (hm + hmod > 0) parts.push(`${h.name}: ${hm + hmod}`);
  }

  const storePreserved = (syncResult.store?.preservedManual?.length || 0) + (syncResult.store?.preservedModified?.length || 0);
  if (storePreserved > 0) parts.unshift(`Store: ${storePreserved}`);

  return {
    total: manualCount + modifiedCount,
    manualCount,
    modifiedCount,
    summary: parts.join(', '),
  };
}

export async function promptSkillConflictResolution(syncResult) {
  const info = summarizePreservedSkills(syncResult);
  if (info.total === 0) return 'keep';

  const response = await prompts({
    type: 'select',
    name: 'action',
    message: `Found ${info.total} colliding/modified Takomi skill(s) (${info.summary}). How should Takomi handle them?`,
    choices: [
      {
        title: 'Leave as is (keep existing files untouched)',
        value: 'keep',
        description: 'Only sync non-colliding skills; keep local edits and manual copies.',
      },
      {
        title: 'Overwrite with fresh Takomi skills',
        value: 'overwrite',
        description: 'Replace colliding/modified Takomi skills with fresh links/copies. Unrelated custom skills stay untouched.',
      },
    ],
    initial: 0,
  });

  if (!response.action) return null;
  return response.action;
}

/**
 * Plans or applies store + linked-harness skill reconciliation using the unified
 * state model (shared skills + per-harness add/exclude overrides).
 */
export async function syncStateSkillsToHarnesses(state, options = {}) {
  const {
    harnessIds = state.harnesses.linked,
    dryRun = false,
    force = false,
    syncMode = normalizeSyncMode(process.env.TAKOMI_HARNESS_SYNC_MODE || state.syncMode || 'auto'),
    pruneStore = true,
  } = options;

  const neededStoreSkills = getAllNeededStoreSkills(state);
  const storeResult = await reconcileStoreSkills(state, neededStoreSkills, {
    dryRun,
    prune: pruneStore,
    force,
  });

  const storeDir = getStoreSkillsDir();
  const harnessResults = {};
  const failures = [];

  for (const harnessId of harnessIds) {
    const harness = getHarnessById(harnessId);
    if (!harness) {
      failures.push({ id: harnessId, error: `Unknown harness "${harnessId}"` });
      continue;
    }

    const effectiveSkills = resolveEffectiveSkillsForHarness(state, harnessId);
    const result = await syncSkillsList(storeDir, harness.targets.skills, effectiveSkills, {
      owned: state.harnesses.owned?.[harnessId] || {},
      preserveManual: true,
      prune: true,
      linkMode: syncMode,
      dryRun,
      force,
      pendingInStore: dryRun ? [...storeResult.added, ...storeResult.updated] : null,
    });

    harnessResults[harnessId] = {
      id: harnessId,
      name: harness.name,
      effectiveCount: effectiveSkills.length,
      ...result,
    };

    if (!result.ok) {
      failures.push({ id: harnessId, error: result.error || 'Sync failed' });
    } else if (!dryRun) {
      state.harnesses.owned[harnessId] = result.owned;
    }
  }

  if (!dryRun) {
    state.syncMode = syncMode;
  }

  return {
    syncMode,
    store: storeResult,
    harnesses: harnessResults,
    failures,
    ok: failures.length === 0,
  };
}
