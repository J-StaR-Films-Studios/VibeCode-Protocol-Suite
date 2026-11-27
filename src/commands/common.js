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
  });
  if (Array.isArray(tuiSelection)) return tuiSelection;
  if (tuiSelection === null) return null;

  const initialSet = new Set(initialSelected);
  const uncategorized = await getUncategorizedSkills();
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

    const skillResponse = await prompts({
      type: 'multiselect',
      name: 'skills',
      message: `Select skills in ${category?.title || 'Other / Uncategorized'}:`,
      choices: await getSkillChoices(skillNames, defaultSelected),
      hint: '- Space to select. Return to continue',
    });

    if (!skillResponse.skills) return null;
    for (const skill of skillResponse.skills) selected.add(skill);
  }

  return [...selected].sort();
}

/**
 * Plans or applies store + linked-harness skill reconciliation using the unified
 * state model (shared skills + per-harness add/exclude overrides).
 */
export async function syncStateSkillsToHarnesses(state, options = {}) {
  const {
    harnessIds = state.harnesses.linked,
    dryRun = false,
    syncMode = normalizeSyncMode(process.env.TAKOMI_HARNESS_SYNC_MODE || state.syncMode || 'auto'),
    pruneStore = true,
  } = options;

  const neededStoreSkills = getAllNeededStoreSkills(state);
  const storeResult = await reconcileStoreSkills(state, neededStoreSkills, {
    dryRun,
    prune: pruneStore,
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
