import prompts from 'prompts';
import pc from 'picocolors';
import {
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
  detectPiCommand,
  disableRawPiSubagentsActivation,
  ensurePiInstalled,
  ensurePiSubagentsInstalled,
  inspectRawPiSubagentsActivation,
  printPiInstallResult,
  printPiManagedPackageUpdateResult,
  printPiSubagentsInstallResult,
  updatePiManagedPackages,
} from '../pi-harness.js';
import {
  getDefaultPiExtensionIds,
  getExtensionCatalog,
  inspectInstalledPiExtensions,
  printPiReconcileSummary,
  reconcilePiHarness,
  resolvePiExtensionPreset,
  resolvePiExtensionSelection,
  validatePiHarnessInstall,
} from '../pi-installer.js';
import {
  inspectPiOptionalFeatures,
  printPiOptionalFeatureResults,
  reconcilePiOptionalFeatures,
  selectPiOptionalFeatures,
  TAKOMI_PI_OPTIONAL_FEATURES,
} from '../pi-optional-features.js';
import { CORE_SKILLS, listBundledSkillNames } from '../skills-catalog.js';
import { setupComputerUse } from '../computer-use/setup.js';
import {
  isInteractiveTerminal,
  parseCsvList,
  printJson,
  promptCustomSkillSelection,
  promptSkillConflictResolution,
  requireInteractiveOrFlags,
  summarizePreservedSkills,
  syncStateSkillsToHarnesses,
  withSpinner,
} from './common.js';

function resolveFeatureFlagSpec(spec, currentInstalledIds) {
  if (!spec) return null;
  const trimmed = String(spec).trim().toLowerCase();
  if (trimmed === 'none' || trimmed === 'skip') return [];
  if (trimmed === 'recommended') {
    return TAKOMI_PI_OPTIONAL_FEATURES.filter((f) => f.recommended || f.selectedByDefault).map((f) => f.id);
  }
  if (trimmed === 'all') {
    return TAKOMI_PI_OPTIONAL_FEATURES.filter((f) => !f.platform || f.platform === process.platform).map((f) => f.id);
  }
  if (trimmed === 'keep') return currentInstalledIds;
  return parseCsvList(spec);
}

function resolvePiExtensionFlagSpec(spec) {
  if (!spec) return null;
  const preset = resolvePiExtensionPreset(String(spec).trim().toLowerCase());
  if (preset) return preset;
  const tokens = parseCsvList(spec);
  const out = new Set();
  for (const token of tokens) {
    const subPreset = resolvePiExtensionPreset(token.toLowerCase());
    if (subPreset) subPreset.forEach((id) => out.add(id));
    else out.add(token);
  }
  return [...out];
}

async function resolveSkillsFlagSpec(spec) {
  if (!spec) return null;
  const lower = String(spec).trim().toLowerCase();
  if (['core', 'all', 'none'].includes(lower)) return resolveSkillPreset(lower);
  const tokens = parseCsvList(spec);
  const bundled = new Set(await listBundledSkillNames());
  const resolved = new Set();
  const unknown = [];
  for (const token of tokens) {
    if (['core', 'all'].includes(token.toLowerCase())) {
      for (const skill of await resolveSkillPreset(token.toLowerCase())) resolved.add(skill);
    } else if (bundled.has(token)) {
      resolved.add(token);
    } else {
      unknown.push(token);
    }
  }
  return { skills: [...resolved].sort(), unknown };
}

function hasExplicitNonInteractiveFlags(options) {
  return Boolean(
    options.pi !== undefined ||
    options.piExt ||
    options.piFeatures ||
    options.skills ||
    options.harnesses ||
    options.yes ||
    options.json,
  );
}

function printInstallPlan(plan) {
  console.log(pc.magenta('\nInstall plan\n'));

  if (plan.configurePi) {
    console.log(pc.cyan('  Pi Harness'));
    console.log(`    Pi CLI:      ${plan.piCliInstalled ? 'already installed' : 'will install @earendil-works/pi-coding-agent'}`);
    console.log(`    Extensions:  ${plan.piExtensions.length ? plan.piExtensions.join(', ') : 'none'}`);
    if (plan.piPreview.added.length) console.log(pc.green(`      + add:     ${plan.piPreview.added.join(', ')}`));
    if (plan.piPreview.updated.length) console.log(pc.cyan(`      ~ update:  ${plan.piPreview.updated.join(', ')}`));
    if (plan.piPreview.removed.length) console.log(pc.yellow(`      - remove:  ${plan.piPreview.removed.join(', ')}`));
    if (plan.piFeaturePreview) {
      if (plan.piFeaturePreview.toInstall.length) console.log(pc.green(`      + packs:   ${plan.piFeaturePreview.toInstall.join(', ')}`));
      if (plan.piFeaturePreview.toRemove.length) console.log(pc.yellow(`      - packs:   ${plan.piFeaturePreview.toRemove.join(', ')}`));
    }
    for (const warning of plan.piPreview.resolution?.warnings || []) {
      console.log(pc.dim(`      note: ${warning}`));
    }
  }

  if (plan.configureSkills) {
    console.log(pc.cyan('\n  Skills & Harnesses'));
    console.log(`    Sync mode:   ${plan.syncMode}`);
    console.log(`    Shared:      ${plan.sharedSkills.length} skill(s)`);
    for (const harnessId of plan.harnessIds) {
      const h = plan.skillsPreview.harnesses[harnessId];
      if (!h) continue;
      const changes = [];
      if (h.added.length) changes.push(pc.green(`+${h.added.length}`));
      if (h.updated.length) changes.push(pc.cyan(`~${h.updated.length}`));
      if (h.removed.length) changes.push(pc.yellow(`-${h.removed.length}`));
      const preservedCount = (h.preservedManual?.length || 0) + (h.preservedModified?.length || 0);
      if (preservedCount) changes.push(pc.yellow(`${preservedCount} preserved`));
      if (!changes.length) changes.push(pc.dim('up to date'));
      console.log(`    ${h.name.padEnd(14)} ${h.effectiveCount} total (${changes.join(', ')}) -> ${pc.dim(h.targetPath)}`);
    }
  }
  console.log('');
}

export async function runSetupCommand(target, options = {}, { version = 'unknown' } = {}) {
  if (target === 'computer-use') {
    if (options.dryRun) {
      const plan = {
        ok: true,
        dryRun: true,
        target: 'computer-use',
        server: options.server || null,
        codexCli: options.codexCli || null,
      };
      if (options.json) printJson(plan);
      else {
        console.log(pc.magenta('\nInstall plan (dry run)\n'));
        console.log(`  Desktop Computer Use: will probe ${options.server ? `MCP server "${options.server}"` : 'installed Codex desktop runtime'} and enable takomi-computer-use.`);
        console.log(pc.dim('\nDry run only. No files were changed.\n'));
      }
      return plan;
    }
    try {
      const result = await setupComputerUse(options);
      if (options.json) printJson(result);
      else console.log(result.report);
    } catch (error) {
      if (options.json) printJson({ ok: false, error: error.message });
      else console.error(pc.red(error.message));
      process.exitCode = 1;
    }
    return;
  }

  if (options.pi === false && (options.piExt || options.piFeatures)) {
    return requireInteractiveOrFlags(
      'Cannot combine --no-pi with --pi-ext or --pi-features.',
      'takomi setup --no-pi --skills core --harnesses detected --yes',
      { json: options.json },
    );
  }

  const interactive = isInteractiveTerminal() && !options.json && !options.yes && !hasExplicitNonInteractiveFlags(options);
  const { state } = await readState(version);
  const allHarnesses = listAllHarnesses();
  const detectedHarnesses = allHarnesses.filter((h) => h.detected);
  const piCli = await detectPiCommand({ includeVersion: false });
  const currentPiExtensions = await inspectInstalledPiExtensions(state);
  const currentPiFeatures = await inspectPiOptionalFeatures();
  const installedExtIds = currentPiExtensions.filter((e) => e.installed).map((e) => e.id);
  const installedFeatureIds = currentPiFeatures.filter((f) => f.installed).map((f) => f.id);

  let configurePi = false;
  let configureSkills = false;
  let selectedPiExtensions = installedExtIds.length ? installedExtIds : getDefaultPiExtensionIds();
  let deselectedPiExtensions = [];
  let selectedPiFeatures = null;
  let selectedHarnessIds = state.harnesses.linked.length
    ? [...state.harnesses.linked]
    : detectedHarnesses.map((h) => h.id);
  let sharedSkills = state.skills.shared.length
    ? [...state.skills.shared]
    : await resolveSkillPreset('core');
  let overrides = JSON.parse(JSON.stringify(state.harnesses.overrides || {}));
  let syncMode = normalizeSyncMode(options.syncMode || state.syncMode || 'auto');

  if (!interactive) {
    // Non-interactive / flag-driven mode (model & CI friendly)
    const targetLower = String(target || '').toLowerCase();
    const piExplicitlyDisabled = options.pi === false;
    const wantsPi = !piExplicitlyDisabled && (
      targetLower === 'pi' || targetLower === 'all' || options.pi === true || Boolean(options.piExt) || Boolean(options.piFeatures)
    );
    const wantsSkills = targetLower === 'skills' || targetLower === 'all' || Boolean(options.skills) || Boolean(options.harnesses);

    if (!wantsPi && !wantsSkills && !options.yes) {
      return requireInteractiveOrFlags(
        'Non-interactive setup requires flags specifying what to configure.',
        'takomi setup --pi --pi-ext core --skills core --harnesses detected --yes',
        { json: options.json },
      );
    }

    configurePi = !piExplicitlyDisabled && (wantsPi || (options.yes && !wantsSkills));
    configureSkills = wantsSkills || (options.yes && (!wantsPi || piExplicitlyDisabled));

    if (configurePi) {
      if (options.piExt) {
        const parsed = resolvePiExtensionFlagSpec(options.piExt);
        const check = resolvePiExtensionSelection(parsed, { previousIds: installedExtIds });
        if (check.unknown.length) {
          const valid = getExtensionCatalog().map((e) => e.id).join(', ');
          return requireInteractiveOrFlags(`Unknown Pi extension(s): ${check.unknown.join(', ')}. Valid: ${valid}`, null, { json: options.json });
        }
        selectedPiExtensions = check.resolved;
      }
      if (options.piFeatures) {
        selectedPiFeatures = resolveFeatureFlagSpec(options.piFeatures, installedFeatureIds);
      }
    }

    if (configureSkills) {
      if (options.harnesses) {
        const lower = String(options.harnesses).trim().toLowerCase();
        if (lower === 'detected') {
          selectedHarnessIds = detectedHarnesses.length ? detectedHarnesses.map((h) => h.id) : ['pi'];
        } else if (lower === 'all') {
          selectedHarnessIds = allHarnesses.map((h) => h.id);
        } else {
          const parsed = parseHarnessIds(options.harnesses);
          if (parsed.unknown.length) {
            return requireInteractiveOrFlags(`Unknown harness(es): ${parsed.unknown.join(', ')}`, 'takomi status', { json: options.json });
          }
          selectedHarnessIds = parsed.ids;
        }
      } else if (selectedHarnessIds.length === 0) {
        selectedHarnessIds = detectedHarnesses.length ? detectedHarnesses.map((h) => h.id) : ['pi'];
      }

      if (options.skills) {
        const parsed = await resolveSkillsFlagSpec(options.skills);
        if (Array.isArray(parsed)) {
          sharedSkills = parsed;
        } else {
          if (parsed.unknown.length) {
            return requireInteractiveOrFlags(`Unknown skill(s): ${parsed.unknown.join(', ')}`, 'takomi skills list', { json: options.json });
          }
          sharedSkills = parsed.skills;
        }
      }
    }
  } else {
    // Guided interactive setup wizard
    console.log(pc.magenta(`\nTakomi Setup`) + pc.dim(` v${version}\n`));
    console.log(pc.cyan('Machine scan'));
    console.log(`  Pi CLI:     ${piCli.installed ? pc.green('detected') : pc.dim('not installed')}`);
    console.log(`  Harnesses:  ${detectedHarnesses.length ? pc.green(detectedHarnesses.map((h) => h.name).join(', ')) : pc.dim('none detected yet')}\n`);

    const scopeResponse = await prompts({
      type: 'multiselect',
      name: 'areas',
      message: 'What do you want to set up?',
      choices: [
        {
          title: 'Pi Harness (Pi CLI + Takomi extensions + optional packs)',
          value: 'pi',
          selected: target === 'pi' || target === 'all' || !target,
        },
        {
          title: 'Agent Skills for your IDEs (shared catalog with optional per-IDE overrides)',
          value: 'skills',
          selected: target === 'skills' || target === 'all' || !target,
        },
      ],
      min: 1,
      hint: '- Space to toggle. Return to continue',
    });
    if (!scopeResponse.areas || scopeResponse.areas.length === 0) return;

    configurePi = scopeResponse.areas.includes('pi');
    configureSkills = scopeResponse.areas.includes('skills');

    if (configurePi) {
      const availableCatalog = currentPiExtensions.filter((e) => e.available);
      const hasExistingPi = installedExtIds.length > 0;
      const baselineChecked = availableCatalog
        .filter((ext) => (hasExistingPi ? ext.installed : ext.defaultEnabled))
        .map((ext) => ext.id);
      const extResponse = await prompts({
        type: 'multiselect',
        name: 'extensions',
        message: 'Select Pi extensions (core is checked by default; untick any to skip or uninstall):',
        choices: availableCatalog.map((ext) => {
          const tags = [ext.core ? 'core' : 'optional'];
          if (ext.installed) tags.push('installed');
          const defaultChecked = hasExistingPi ? ext.installed : ext.defaultEnabled;
          return {
            title: `${ext.id} [${tags.join(', ')}]`,
            value: ext.id,
            selected: defaultChecked,
            description: ext.description,
          };
        }),
        hint: '- Space to toggle. Return to continue',
      });
      if (extResponse.extensions === undefined) return;
      selectedPiExtensions = extResponse.extensions;
      deselectedPiExtensions = baselineChecked.filter((id) => !selectedPiExtensions.includes(id));

      const askFeatures = await prompts({
        type: 'confirm',
        name: 'configureFeatures',
        message: 'Configure optional external Pi feature packs (Interview, Todo, Browser QA, Doc Preview)?',
        initial: installedFeatureIds.length === 0,
      });
      if (askFeatures.configureFeatures === undefined) return;
      if (askFeatures.configureFeatures) {
        const picked = await selectPiOptionalFeatures({ interactive: true });
        if (picked === null) return;
        selectedPiFeatures = picked;
      }
    }

    if (configureSkills) {
      const harnessChoices = allHarnesses.map((h) => {
        const linked = state.harnesses.linked.includes(h.id);
        const tag = h.detected ? 'detected' : 'not detected';
        return {
          title: `${h.name} (${tag})`,
          value: h.id,
          selected: linked || (!state.harnesses.linked.length && h.detected) || (!detectedHarnesses.length && h.id === 'pi'),
          description: h.targets.skills,
        };
      });

      const harnessResponse = await prompts({
        type: 'multiselect',
        name: 'harnesses',
        message: 'Which harnesses should receive Takomi skills?',
        choices: harnessChoices,
        min: 1,
        hint: '- Space to toggle. Return to continue',
      });
      if (!harnessResponse.harnesses || harnessResponse.harnesses.length === 0) return;
      selectedHarnessIds = harnessResponse.harnesses;

      const hasExistingSkills = state.skills.shared.length > 0;
      const skillModeResponse = await prompts({
        type: 'select',
        name: 'mode',
        message: 'Which shared skills should Takomi install?',
        choices: [
          ...(hasExistingSkills ? [{ title: `Keep current (${state.skills.shared.length} skills)`, value: 'keep' }] : []),
          { title: `Core (${CORE_SKILLS.length} essentials, recommended)`, value: 'core', description: CORE_SKILLS.join(', ') },
          { title: 'Browse and customize skills', value: 'custom', description: 'Interactive category tree with search' },
          { title: 'All bundled skills', value: 'all', description: 'Every bundled skill suite' },
          { title: 'None', value: 'none', description: 'Do not install Takomi skills' },
        ],
        initial: 0,
      });
      if (!skillModeResponse.mode) return;

      if (skillModeResponse.mode === 'keep') {
        sharedSkills = [...state.skills.shared];
      } else if (skillModeResponse.mode === 'core') {
        sharedSkills = await resolveSkillPreset('core');
      } else if (skillModeResponse.mode === 'all') {
        sharedSkills = await resolveSkillPreset('all');
      } else if (skillModeResponse.mode === 'none') {
        sharedSkills = [];
      } else if (skillModeResponse.mode === 'custom') {
        const picked = await promptCustomSkillSelection(
          hasExistingSkills ? state.skills.shared : await resolveSkillPreset('core'),
          {
            title: 'Takomi Shared Skills',
            subtitle: `Targets: ${selectedHarnessIds.map((id) => getHarnessById(id)?.name || id).join(', ')}`,
            extraSkills: Object.keys(state.skills.remoteSources || {}),
          },
        );
        if (!picked) return;
        sharedSkills = picked;
      }

      if (selectedHarnessIds.length > 1) {
        const customizeOverrides = await prompts({
          type: 'confirm',
          name: 'yes',
          message: 'Do you want per-harness skill overrides (different skills for a specific IDE)?',
          initial: false,
        });
        if (customizeOverrides.yes === undefined) return;
        if (customizeOverrides.yes) {
          const targetPick = await prompts({
            type: 'select',
            name: 'harnessId',
            message: 'Customize skills for which harness?',
            choices: selectedHarnessIds.map((id) => ({ title: getHarnessById(id)?.name || id, value: id })),
          });
          if (targetPick.harnessId) {
            const tempState = {
              ...state,
              skills: { ...state.skills, shared: sharedSkills },
              harnesses: { ...state.harnesses, overrides },
            };
            const currentEffective = resolveEffectiveSkillsForHarness(tempState, targetPick.harnessId);
            const picked = await promptCustomSkillSelection(currentEffective, {
              title: `Skills for ${getHarnessById(targetPick.harnessId)?.name || targetPick.harnessId}`,
              subtitle: 'Changes here are saved as overrides on top of your shared skill list.',
              extraSkills: Object.keys(state.skills.remoteSources || {}),
            });
            if (picked) {
              const sharedSet = new Set(sharedSkills);
              const pickedSet = new Set(picked);
              const add = picked.filter((s) => !sharedSet.has(s));
              const exclude = sharedSkills.filter((s) => !pickedSet.has(s));
              if (add.length || exclude.length) overrides[targetPick.harnessId] = { add, exclude };
              else delete overrides[targetPick.harnessId];
            }
          }
        }
      }
    }
  }

  // Build dry-run preview plan before writing anything
  const previewState = JSON.parse(JSON.stringify(state));
  if (configureSkills) {
    previewState.skills.shared = sharedSkills;
    previewState.harnesses.linked = selectedHarnessIds;
    previewState.harnesses.overrides = overrides;
    previewState.syncMode = syncMode;
  }

  let forcePi = Boolean(options.force);
  let forceSkills = Boolean(options.force);

  let piPreview = configurePi
    ? await reconcilePiHarness(previewState, selectedPiExtensions, { version, dryRun: true, force: forcePi, deselectedIds: deselectedPiExtensions })
    : null;
  const piFeaturePreview = configurePi && Array.isArray(selectedPiFeatures)
    ? await reconcilePiOptionalFeatures(selectedPiFeatures, { dryRun: true })
    : null;
  let skillsPreview = configureSkills
    ? await syncStateSkillsToHarnesses(previewState, { harnessIds: selectedHarnessIds, dryRun: true, force: forceSkills, syncMode })
    : null;

  if (interactive && !options.dryRun) {
    if (configurePi && !forcePi && piPreview?.preservedModified?.length) {
      const piChoice = await prompts({
        type: 'select',
        name: 'action',
        message: `Found ${piPreview.preservedModified.length} locally modified Takomi Pi extension(s) (${piPreview.preservedModified.join(', ')}). How should Takomi handle them?`,
        choices: [
          { title: 'Leave as is (keep local edits)', value: 'keep' },
          { title: 'Overwrite with bundled Takomi extensions', value: 'overwrite' },
        ],
        initial: 0,
      });
      if (!piChoice.action) return null;
      if (piChoice.action === 'overwrite') {
        forcePi = true;
        piPreview = await reconcilePiHarness(previewState, selectedPiExtensions, { version, dryRun: true, force: true, deselectedIds: deselectedPiExtensions });
      }
    }

    if (configureSkills && !forceSkills && summarizePreservedSkills(skillsPreview).total > 0) {
      const skillChoice = await promptSkillConflictResolution(skillsPreview);
      if (!skillChoice) return null;
      if (skillChoice === 'overwrite') {
        forceSkills = true;
        skillsPreview = await syncStateSkillsToHarnesses(previewState, { harnessIds: selectedHarnessIds, dryRun: true, force: true, syncMode });
      }
    }
  }

  const plan = {
    dryRun: Boolean(options.dryRun),
    forcePi,
    forceSkills,
    configurePi,
    configureSkills,
    piCliInstalled: piCli.installed,
    piExtensions: piPreview?.desired || [],
    piPreview,
    piFeaturePreview,
    syncMode,
    sharedSkills,
    harnessIds: selectedHarnessIds,
    skillsPreview,
  };

  if (options.dryRun) {
    if (options.json) printJson({ ok: true, plan });
    else {
      printInstallPlan(plan);
      console.log(pc.dim('Dry run only. No files were changed.\n'));
    }
    return plan;
  }

  if (!options.json) {
    printInstallPlan(plan);
  }

  if (interactive) {
    const confirm = await prompts({
      type: 'confirm',
      name: 'apply',
      message: 'Apply this install plan?',
      initial: true,
    });
    if (!confirm.apply) {
      console.log(pc.dim('Cancelled. No files were changed.\n'));
      return null;
    }
  }

  // Apply plan inside state lock to prevent concurrent state clobbering.
  const results = await withStateLock(async () => {
    const { state: lockedState } = await readState(version);
    const out = { ok: true, pi: null, piFeatures: null, skills: null };

    if (configurePi) {
      if (!options.json) console.log(pc.cyan('Setting up Pi harness...'));
      const piInstall = await withSpinner(
        'Checking Pi CLI...',
        () => ensurePiInstalled({ quiet: Boolean(options.json) }),
        { silent: Boolean(options.json) },
      );
      if (!options.json) printPiInstallResult(piInstall);
      if (!piInstall.ok) {
        out.ok = false;
        out.pi = { error: piInstall.report };
        return out;
      }

      const needsSubagents = plan.piExtensions.includes('takomi-runtime') || plan.piExtensions.includes('takomi-subagents');
      let subResult = null;
      if (needsSubagents) {
        subResult = await withSpinner(
          'Checking pi-subagents...',
          () => ensurePiSubagentsInstalled({ quiet: Boolean(options.json) }),
          { silent: Boolean(options.json) },
        );
        if (!options.json) printPiSubagentsInstallResult(subResult);
        if (!subResult.ok) out.ok = false;
      }

      const piResult = await withSpinner(
        'Reconciling Takomi Pi extensions...',
        () => reconcilePiHarness(lockedState, plan.piExtensions, { version, dryRun: false, force: forcePi, deselectedIds: deselectedPiExtensions }),
        { silent: Boolean(options.json) },
      );
      const validation = await validatePiHarnessInstall(piResult.desired);
      if (!validation.ok) out.ok = false;
      if (!options.json) printPiReconcileSummary(piResult, validation);

      const rawAudit = await inspectRawPiSubagentsActivation({ cwd: process.cwd() });
      if (rawAudit.findings.length > 0) {
        let shouldDisable = Boolean(options.yes || process.env.TAKOMI_DISABLE_RAW_PI_SUBAGENTS === '1');
        if (interactive && !shouldDisable) {
          const resp = await prompts({
            type: 'confirm',
            name: 'disable',
            message: 'Raw pi-subagents is also active next to takomi_subagent. Disable raw activation?',
            initial: true,
          });
          shouldDisable = resp.disable === true;
        }
        if (shouldDisable) {
          await disableRawPiSubagentsActivation({ cwd: process.cwd() });
          if (!options.json) console.log(pc.green('  + Disabled duplicate raw pi-subagents activation.'));
        }
      }

      if (Array.isArray(selectedPiFeatures)) {
        const featResult = await reconcilePiOptionalFeatures(selectedPiFeatures, {
          dryRun: false,
          onStep: (label, fn) => withSpinner(label, fn, { silent: Boolean(options.json) }),
        });
        lockedState.pi.features = (await inspectPiOptionalFeatures()).filter((f) => f.installed).map((f) => f.id);
        if (featResult.results.some((r) => !r.ok)) out.ok = false;
        if (!options.json) {
          console.log(pc.cyan('\nOptional Pi feature packs'));
          printPiOptionalFeatureResults(featResult.results);
        }
        out.piFeatures = featResult;
      }

      let pkgUpdate = null;
      if (!options.skipPackages && process.env.TAKOMI_SKIP_PI_PACKAGE_UPDATE !== '1') {
        pkgUpdate = await withSpinner(
          'Updating Pi-managed extension packages...',
          (spinner) => updatePiManagedPackages({
            onProgress: options.json ? undefined : (line) => spinner.update(`Pi packages: ${line}`),
          }),
          { silent: Boolean(options.json) },
        );
        if (!pkgUpdate.ok) out.ok = false;
        if (!options.json) printPiManagedPackageUpdateResult(pkgUpdate);
      }

      out.pi = { ...piResult, subagentsInstall: subResult, validation, packageUpdate: pkgUpdate };
    }

    if (configureSkills) {
      lockedState.skills.shared = sharedSkills;
      lockedState.harnesses.linked = selectedHarnessIds;
      lockedState.harnesses.overrides = overrides;
      lockedState.syncMode = syncMode;

      const skillsResult = await withSpinner(
        'Syncing skills to harnesses...',
        () => syncStateSkillsToHarnesses(lockedState, {
          harnessIds: selectedHarnessIds,
          dryRun: false,
          force: forceSkills,
          syncMode,
        }),
        { silent: Boolean(options.json) },
      );
      out.skills = skillsResult;
      if (!skillsResult.ok) out.ok = false;

      if (!options.json) {
        console.log(pc.cyan('\nSynced skills'));
        let sawPreserved = false;
        for (const h of Object.values(skillsResult.harnesses)) {
          if (!h.ok) {
            console.log(pc.red(`  x ${h.name}: ${h.error}`));
          } else {
            const method = h.linked ? `${h.linked} linked, ${h.copied} copied` : `${h.copied} copied`;
            console.log(pc.green(`  + ${h.name.padEnd(14)} ${h.effectiveCount} skills (${method}) -> ${pc.dim(h.targetPath)}`));
            if (h.preservedManual.length) {
              sawPreserved = true;
              console.log(pc.yellow(`      preserved manual: ${h.preservedManual.join(', ')}`));
            }
            if (h.preservedModified.length) {
              sawPreserved = true;
              console.log(pc.yellow(`      preserved modified: ${h.preservedModified.join(', ')}`));
            }
          }
        }
        if (sawPreserved && !forceSkills) {
          console.log(pc.dim('  Tip: run `takomi skills sync --force` to replace preserved colliding or modified Takomi skills.'));
        }
      }
    }

    await writeState(lockedState, version);
    return out;
  });

  if (options.json) {
    printJson(results);
  } else if (results.ok) {
    console.log(pc.green('\nSetup complete.'));
    console.log(pc.dim('  Check status:   takomi status'));
    console.log(pc.dim('  Manage skills:  takomi skills'));
    console.log(pc.dim('  Launch Pi:      takomi\n'));
  } else {
    console.log(pc.yellow('\nSetup finished with errors. Run `takomi doctor` for details.\n'));
  }

  if (!results.ok) process.exitCode = 1;
  return results;
}
