import prompts from 'prompts';
import pc from 'picocolors';
import { readState, withStateLock, writeState } from '../state.js';
import {
  detectPiCommand,
  disableRawPiSubagentsActivation,
  ensurePiSubagentsInstalled,
  inspectRawPiSubagentsActivation,
  printPiInstallResult,
  printPiManagedPackageUpdateResult,
  printPiSubagentsInstallResult,
  updatePiCliPackage,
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
import {
  computerUseDoctor,
  desktopMcpRegistration,
  disableComputerUse,
  setupComputerUse,
} from '../computer-use/setup.js';
import {
  isInteractiveTerminal,
  parseCsvList,
  printJson,
  requireInteractiveOrFlags,
  withSpinner,
} from './common.js';

export async function runPiStatusCommand({ version = 'unknown', json = false } = {}) {
  const { state } = await readState(version);
  const [piCli, extensions, features, rawSubagents] = await Promise.all([
    detectPiCommand(),
    inspectInstalledPiExtensions(state),
    inspectPiOptionalFeatures(),
    inspectRawPiSubagentsActivation({ cwd: process.cwd() }),
  ]);

  const payload = {
    cli: piCli,
    extensions,
    features,
    rawSubagentsFindings: rawSubagents.findings,
  };

  if (json) {
    printJson(payload);
    return payload;
  }

  console.log(pc.magenta('\nPi Harness Status\n'));
  console.log(`  Pi CLI: ${piCli.installed ? pc.green(`${piCli.version || 'installed'}`) + pc.dim(` (${piCli.path})`) : pc.yellow('not installed')}`);

  console.log(pc.cyan('\n  Pi extensions'));
  for (const ext of extensions) {
    const mark = ext.installed ? pc.green('[x]') : pc.dim('[ ]');
    const tags = [ext.core ? 'core' : 'optional'];
    if (!ext.available) tags.push('unavailable on this OS');
    if (ext.modified) tags.push('modified');
    console.log(`    ${mark} ${ext.id.padEnd(24)} ${pc.dim(`[${tags.join(', ')}]`)} ${pc.dim(ext.description)}`);
  }

  console.log(pc.cyan('\n  Optional feature packs'));
  for (const feat of features) {
    const mark = feat.installed ? pc.green('[x]') : pc.dim('[ ]');
    const tags = [];
    if (feat.recommended) tags.push('recommended');
    if (!feat.available) tags.push('windows-only');
    const tagText = tags.length ? ` [${tags.join(', ')}]` : '';
    console.log(`    ${mark} ${feat.id.padEnd(24)} ${pc.dim(feat.packageSpec + tagText)}`);
  }

  if (rawSubagents.findings.length > 0) {
    console.log(pc.yellow('\n  Note: raw pi-subagents is also active. Run `takomi doctor --fix` to hide the duplicate subagent tool.'));
  }
  console.log('');
  return payload;
}

export async function runPiExtensionsCommand(options = {}, { version = 'unknown' } = {}) {
  const hasFlags = Boolean(options.preset || options.enable || options.disable);

  if (hasFlags) {
    if (options.preset && !resolvePiExtensionPreset(options.preset.toLowerCase())) {
      return requireInteractiveOrFlags(`Unknown preset "${options.preset}". Use core, all, or none.`, 'takomi pi extensions --preset core --yes', { json: options.json });
    }
    const enableList = parseCsvList(options.enable);
    const disableList = parseCsvList(options.disable);

    const computeTargetsFromState = async (state) => {
      const current = await inspectInstalledPiExtensions(state);
      const installedIds = current.filter((ext) => ext.installed).map((ext) => ext.id);
      const base = options.preset ? resolvePiExtensionPreset(options.preset.toLowerCase()) : installedIds;
      const set = new Set(base);
      for (const id of enableList) set.add(id);
      for (const id of disableList) set.delete(id);
      return {
        installedIds,
        check: resolvePiExtensionSelection([...set], { previousIds: installedIds, deselectedIds: disableList }),
      };
    };

    if (options.dryRun) {
      const { state } = await readState(version);
      const { check } = await computeTargetsFromState(state);
      if (check.unknown.length) {
        const valid = getExtensionCatalog().map((e) => e.id).join(', ');
        return requireInteractiveOrFlags(`Unknown extension(s): ${check.unknown.join(', ')}. Valid: ${valid}`, null, { json: options.json });
      }
      const preview = await reconcilePiHarness(state, check.resolved, {
        version,
        dryRun: true,
        force: Boolean(options.force),
        deselectedIds: disableList,
      });
      if (options.json) printJson({ ok: true, dryRun: true, plan: preview });
      else printPiReconcileSummary(preview);
      return preview;
    }

    const lockedOutcome = await withStateLock(async () => {
      const { state: lockedState } = await readState(version);
      const { check } = await computeTargetsFromState(lockedState);
      if (check.unknown.length) {
        const valid = getExtensionCatalog().map((e) => e.id).join(', ');
        return { error: `Unknown extension(s): ${check.unknown.join(', ')}. Valid: ${valid}` };
      }
      const res = await reconcilePiHarness(lockedState, check.resolved, {
        version,
        dryRun: false,
        force: Boolean(options.force),
        deselectedIds: disableList,
      });
      const val = await validatePiHarnessInstall(res.desired, { packageErrors: res.packageErrors });
      await writeState(lockedState, version);
      return { result: res, validation: val };
    });

    if (lockedOutcome.error) {
      return requireInteractiveOrFlags(lockedOutcome.error, null, { json: options.json });
    }
    if (options.json) {
      printJson({ ok: lockedOutcome.validation.ok, result: lockedOutcome.result, validation: lockedOutcome.validation });
    } else {
      printPiReconcileSummary(lockedOutcome.result, lockedOutcome.validation);
    }
    if (!lockedOutcome.validation.ok) process.exitCode = 1;
    return lockedOutcome.result;
  }

  if (!isInteractiveTerminal() || options.json) {
    return runPiStatusCommand({ version, json: Boolean(options.json) });
  }

  const { state } = await readState(version);
  const current = await inspectInstalledPiExtensions(state);
  const installedIds = current.filter((ext) => ext.installed).map((ext) => ext.id);
  const available = current.filter((ext) => ext.available);
  const hasInstalled = installedIds.length > 0;
  const baselineChecked = available
    .filter((ext) => (hasInstalled ? ext.installed : ext.defaultEnabled))
    .map((ext) => ext.id);

  const response = await prompts({
    type: 'multiselect',
    name: 'extensions',
    message: 'Toggle Pi extensions (untick to uninstall):',
    choices: available.map((ext) => {
      const tags = [ext.core ? 'core' : 'optional'];
      if (ext.installed) tags.push('installed');
      return {
        title: `${ext.id} [${tags.join(', ')}]`,
        value: ext.id,
        selected: hasInstalled ? ext.installed : ext.defaultEnabled,
        description: ext.description,
      };
    }),
    hint: '- Space to toggle. Return to apply',
  });
  if (response.extensions === undefined) return null;
  const targetIds = response.extensions;
  const deselectedIds = baselineChecked.filter((id) => !targetIds.includes(id));

  let effectiveForce = Boolean(options.force);
  let preview = await reconcilePiHarness(state, targetIds, {
    version,
    dryRun: true,
    force: effectiveForce,
    deselectedIds,
  });
  if (options.dryRun) {
    printPiReconcileSummary(preview);
    return preview;
  }

  if (!effectiveForce && !options.yes && preview.preservedModified.length) {
    const choice = await prompts({
      type: 'select',
      name: 'action',
      message: `Found ${preview.preservedModified.length} locally modified Takomi extension(s) (${preview.preservedModified.join(', ')}). How should Takomi handle them?`,
      choices: [
        { title: 'Leave as is (keep local edits)', value: 'keep' },
        { title: 'Overwrite with bundled Takomi extensions', value: 'overwrite' },
      ],
      initial: 0,
    });
    if (!choice.action) {
      console.log(pc.dim('Cancelled. No extensions were changed.\n'));
      return null;
    }
    if (choice.action === 'overwrite') {
      effectiveForce = true;
      preview = await reconcilePiHarness(state, targetIds, {
        version,
        dryRun: true,
        force: true,
        deselectedIds,
      });
    }
  }

  if (preview.removed.length && !options.yes) {
    console.log(pc.yellow(`\nWill uninstall Takomi-managed Pi extensions: ${preview.removed.join(', ')}`));
    const confirm = await prompts({
      type: 'confirm',
      name: 'ok',
      message: 'Continue?',
      initial: true,
    });
    if (!confirm.ok) {
      console.log(pc.dim('Cancelled. No extensions were changed.\n'));
      return null;
    }
  }

  const { result, validation } = await withStateLock(async () => {
    const { state: lockedState } = await readState(version);
    const res = await reconcilePiHarness(lockedState, targetIds, {
      version,
      dryRun: false,
      force: effectiveForce,
      deselectedIds,
    });
    const val = await validatePiHarnessInstall(res.desired, { packageErrors: res.packageErrors });
    await writeState(lockedState, version);
    return { result: res, validation: val };
  });

  printPiReconcileSummary(result, validation);
  if (!validation.ok) process.exitCode = 1;
  return result;
}

export async function runPiFeaturesCommand(options = {}, { version = 'unknown' } = {}) {
  const hasFlags = Boolean(options.preset || options.enable || options.disable);

  if (hasFlags) {
    const validIds = new Set(TAKOMI_PI_OPTIONAL_FEATURES.map((f) => f.id));
    if (options.preset && !['recommended', 'all', 'none'].includes(options.preset.toLowerCase())) {
      return requireInteractiveOrFlags(`Unknown preset "${options.preset}". Use recommended, all, or none.`, 'takomi pi features --preset recommended', { json: options.json });
    }
    const enableList = parseCsvList(options.enable);
    const disableList = parseCsvList(options.disable);
    const unknown = [...enableList, ...disableList].filter((id) => !validIds.has(id));
    if (unknown.length) {
      return requireInteractiveOrFlags(`Unknown Pi feature pack(s): ${unknown.join(', ')}. Valid: ${[...validIds].join(', ')}`, null, { json: options.json });
    }

    const computeTargets = async () => {
      const current = await inspectPiOptionalFeatures();
      let base = current.filter((f) => f.installed).map((f) => f.id);
      if (options.preset) {
        const lower = options.preset.toLowerCase();
        if (lower === 'recommended') base = TAKOMI_PI_OPTIONAL_FEATURES.filter((f) => f.recommended || f.selectedByDefault).map((f) => f.id);
        else if (lower === 'all') base = current.filter((f) => f.available).map((f) => f.id);
        else if (lower === 'none') base = [];
      }
      const set = new Set(base);
      for (const id of enableList) set.add(id);
      for (const id of disableList) set.delete(id);
      return [...set].sort();
    };

    const execute = async () => {
      const targetIds = await computeTargets();
      const result = await reconcilePiOptionalFeatures(targetIds, {
        dryRun: Boolean(options.dryRun),
        onStep: (label, fn) => withSpinner(label, fn, { silent: Boolean(options.json) }),
      });
      if (!options.dryRun) {
        const { state: lockedState } = await readState(version);
        lockedState.pi.features = (await inspectPiOptionalFeatures()).filter((f) => f.installed).map((f) => f.id);
        await writeState(lockedState, version);
      }
      return result;
    };

    const result = options.dryRun ? await execute() : await withStateLock(execute);
    if (options.json) {
      printJson({ ok: result.results.every((r) => r.ok), ...result });
    } else if (options.dryRun) {
      console.log(pc.magenta('\nPi feature pack plan (dry run)'));
      if (result.toInstall.length) console.log(pc.green(`  + install: ${result.toInstall.join(', ')}`));
      if (result.toRemove.length) console.log(pc.yellow(`  - remove:  ${result.toRemove.join(', ')}`));
      if (!result.toInstall.length && !result.toRemove.length) console.log(pc.dim('  No changes.'));
      console.log('');
    } else {
      console.log(pc.cyan('\nOptional Pi feature packs'));
      printPiOptionalFeatureResults(result.results);
      console.log('');
    }
    if (result.results.some((r) => !r.ok)) process.exitCode = 1;
    return result;
  }

  if (!isInteractiveTerminal() || options.json) {
    return runPiStatusCommand({ version, json: Boolean(options.json) });
  }

  const picked = await selectPiOptionalFeatures({ interactive: true });
  if (picked === null) return null;

  const execute = async () => {
    const result = await reconcilePiOptionalFeatures(picked, {
      dryRun: Boolean(options.dryRun),
      onStep: (label, fn) => withSpinner(label, fn, { silent: false }),
    });
    if (!options.dryRun) {
      const { state: lockedState } = await readState(version);
      lockedState.pi.features = (await inspectPiOptionalFeatures()).filter((f) => f.installed).map((f) => f.id);
      await writeState(lockedState, version);
    }
    return result;
  };

  const result = options.dryRun ? await execute() : await withStateLock(execute);
  if (options.dryRun) {
    console.log(pc.magenta('\nPi feature pack plan (dry run)'));
    if (result.toInstall.length) console.log(pc.green(`  + install: ${result.toInstall.join(', ')}`));
    if (result.toRemove.length) console.log(pc.yellow(`  - remove:  ${result.toRemove.join(', ')}`));
    if (!result.toInstall.length && !result.toRemove.length) console.log(pc.dim('  No changes.'));
    console.log('');
  } else {
    console.log(pc.cyan('\nOptional Pi feature packs'));
    printPiOptionalFeatureResults(result.results);
    console.log('');
  }

  if (result.results.some((r) => !r.ok)) process.exitCode = 1;
  return result;
}

export async function runPiUpdateCommand(options = {}, { version = 'unknown', state: externalState = null, saveState = true, emitJson = true } = {}) {
  const execute = async (state) => {
    const current = await inspectInstalledPiExtensions(state);
    const installedIds = current.filter((ext) => ext.installed).map((ext) => ext.id);
    // Respect explicit empty selection (`state.pi.configured && extensions === []`).
    const desired = state.pi.configured
      ? state.pi.extensions
      : (installedIds.length ? installedIds : getDefaultPiExtensionIds());

    const quiet = Boolean(options.json);
    const report = { ok: true, cli: null, extensions: null, packages: null };

    if (!options.skipCli) {
      report.cli = await withSpinner(
        'Updating Pi CLI...',
        updatePiCliPackage,
        { silent: quiet },
      );
      if (!quiet) printPiInstallResult(report.cli, 'update');
      if (!report.cli.ok) report.ok = false;
    }

    const needsSubagents = desired.includes('takomi-runtime') || desired.includes('takomi-subagents');
    if (needsSubagents) {
      const sub = await withSpinner(
        'Checking pi-subagents...',
        () => ensurePiSubagentsInstalled({ quiet }),
        { silent: quiet },
      );
      if (!quiet) printPiSubagentsInstallResult(sub);
      if (!sub.ok) report.ok = false;
    }

    const reconciled = await withSpinner(
      'Reconciling Takomi Pi extensions...',
      () => reconcilePiHarness(state, desired, { version, dryRun: false, force: Boolean(options.force) }),
      { silent: quiet },
    );
    const validation = await validatePiHarnessInstall(reconciled.desired, { packageErrors: reconciled.packageErrors });
    report.extensions = { ...reconciled, validation };
    if (!validation.ok) report.ok = false;
    if (!quiet) printPiReconcileSummary(reconciled, validation);

    if (!options.skipPackages && process.env.TAKOMI_SKIP_PI_PACKAGE_UPDATE !== '1') {
      report.packages = await withSpinner(
        'Updating Pi-managed extension packages...',
        (spinner) => updatePiManagedPackages({
          onProgress: quiet ? undefined : (line) => spinner.update(`Pi packages: ${line}`),
        }),
        { silent: quiet },
      );
      if (!quiet) printPiManagedPackageUpdateResult(report.packages);
      if (!report.packages.ok) report.ok = false;
    }

    const rawAudit = await inspectRawPiSubagentsActivation({ cwd: process.cwd() });
    if (rawAudit.findings.length > 0 && process.env.TAKOMI_DISABLE_RAW_PI_SUBAGENTS === '1') {
      await disableRawPiSubagentsActivation({ cwd: process.cwd() });
    }

    if (saveState) await writeState(state, version);
    return report;
  };

  const report = externalState
    ? await execute(externalState)
    : await withStateLock(async () => {
        const { state } = await readState(version);
        return execute(state);
      });

  if (options.json && emitJson) printJson(report);
  if (!report.ok && emitJson) process.exitCode = 1;
  return report;
}

export async function runComputerUseAction(action, options = {}) {
  try {
    if (action === 'setup') {
      const result = await setupComputerUse(options);
      if (options.json) printJson(result);
      else console.log(result.report);
      return;
    }
    if (action === 'doctor') {
      const result = await computerUseDoctor();
      if (options.json) printJson(result);
      else console.log(result.report);
      if (!result.ok) process.exitCode = 1;
      return;
    }
    if (action === 'config') {
      console.log(JSON.stringify(await desktopMcpRegistration(), null, 2));
      return;
    }
    if (action === 'disable') {
      const report = await disableComputerUse();
      if (options.json) printJson({ ok: true, report });
      else console.log(report);
      return;
    }
    console.error('Use takomi computer-use doctor|config|disable (or takomi setup computer-use).');
    process.exitCode = 1;
  } catch (error) {
    if (options.json) printJson({ ok: false, error: error.message });
    else console.error(error?.message || 'Computer-use configuration could not be read or updated.');
    process.exitCode = 1;
  }
}
