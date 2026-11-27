import pc from 'picocolors';
import {
  getStatePath,
  getStoreSkillsDir,
  listStoreSkillNames,
  readState,
  resolveEffectiveSkillsForHarness,
} from '../state.js';
import { inspectHarnessDirectory, listAllHarnesses } from '../harness.js';
import { detectPiCommand, inspectRawPiSubagentsActivation } from '../pi-harness.js';
import { inspectInstalledPiExtensions } from '../pi-installer.js';
import { inspectPiOptionalFeatures } from '../pi-optional-features.js';
import { detectPackageManager } from '../update-check.js';
import { printJson } from './common.js';

export async function collectStatusSnapshot({ version, cwd = process.cwd() } = {}) {
  const { state, exists, migrated } = await readState(version);
  const [piCli, piExtensions, piFeatures, rawSubagents, storeSkills] = await Promise.all([
    detectPiCommand(),
    inspectInstalledPiExtensions(state),
    inspectPiOptionalFeatures(),
    inspectRawPiSubagentsActivation({ cwd }),
    listStoreSkillNames(),
  ]);

  const allHarnesses = listAllHarnesses();
  const linkedSet = new Set(state.harnesses.linked);
  const harnesses = await Promise.all(allHarnesses.map(async (harness) => {
    const inspection = await inspectHarnessDirectory(harness, state.harnesses.owned?.[harness.id] || {});
    const override = state.harnesses.overrides?.[harness.id] || { add: [], exclude: [] };
    const effective = linkedSet.has(harness.id) ? resolveEffectiveSkillsForHarness(state, harness.id) : [];
    const expectedSet = new Set(effective);
    const presentExpected = inspection.items.filter((item) => expectedSet.has(item.name) && item.status !== 'broken-link').length;
    const missingExpected = Math.max(0, effective.length - presentExpected);
    const staleManaged = inspection.items.filter((item) => !expectedSet.has(item.name) && (item.status === 'managed' || item.status === 'broken-link')).length;
    const drift = linkedSet.has(harness.id) && (inspection.brokenLinks > 0 || missingExpected > 0 || staleManaged > 0);
    return {
      id: harness.id,
      name: harness.name,
      detected: harness.detected,
      linked: linkedSet.has(harness.id),
      skillsPath: harness.targets.skills,
      effectiveCount: effective.length,
      presentExpected,
      missingExpected,
      staleManaged,
      overrides: override,
      onDisk: inspection,
      drift,
    };
  }));

  return {
    takomi: {
      version: version || 'unknown',
      packageManager: detectPackageManager(),
      statePath: getStatePath(),
      storeSkillsDir: getStoreSkillsDir(),
      initialized: exists,
      migrated,
      syncMode: state.syncMode,
      updatedAt: state.updatedAt,
    },
    pi: {
      cli: piCli,
      extensions: piExtensions,
      features: piFeatures,
      rawSubagentsFindings: rawSubagents.findings,
    },
    skills: {
      shared: state.skills.shared,
      storeCount: storeSkills.length,
      remoteSources: state.skills.remoteSources,
    },
    harnesses,
  };
}

function pad(value, width) {
  const text = String(value);
  return text.length >= width ? text : text + ' '.repeat(width - text.length);
}

export async function runStatusCommand({ version, json = false } = {}) {
  const snapshot = await collectStatusSnapshot({ version });

  if (json) {
    printJson(snapshot);
    return snapshot;
  }

  console.log(pc.magenta(`\nTakomi ${snapshot.takomi.version}`) + pc.dim(` (${snapshot.takomi.packageManager})`));
  console.log(pc.dim(`State: ${snapshot.takomi.statePath} | Sync mode: ${snapshot.takomi.syncMode}`));
  if (snapshot.takomi.migrated) {
    console.log(pc.dim('Reading legacy Takomi manifests (will write state.json on next change).'));
  }

  // Pi Runtime section
  console.log(pc.cyan('\nPi Harness'));
  if (snapshot.pi.cli.installed) {
    console.log(`  CLI:        ${pc.green('installed')} ${pc.dim(snapshot.pi.cli.version ? `(${snapshot.pi.cli.version})` : snapshot.pi.cli.path || '')}`);
  } else {
    console.log(`  CLI:        ${pc.yellow('not installed')} ${pc.dim('(run takomi setup or takomi pi setup)')}`);
  }

  const enabledCore = snapshot.pi.extensions.filter((ext) => ext.core && ext.installed);
  const disabledCore = snapshot.pi.extensions.filter((ext) => ext.core && !ext.installed);
  const enabledOpt = snapshot.pi.extensions.filter((ext) => !ext.core && ext.installed);
  const availableOpt = snapshot.pi.extensions.filter((ext) => !ext.core && !ext.installed && ext.available);

  console.log(`  Core ext:   ${enabledCore.length ? pc.green(enabledCore.map((e) => e.id).join(', ')) : pc.dim('none')}`);
  if (disabledCore.length) {
    console.log(`  Core off:   ${pc.dim(disabledCore.map((e) => e.id).join(', '))}`);
  }
  console.log(`  Opt ext:    ${enabledOpt.length ? pc.cyan(enabledOpt.map((e) => e.id).join(', ')) : pc.dim('none')}${availableOpt.length ? pc.dim(` (available: ${availableOpt.map((e) => e.id).join(', ')})`) : ''}`);

  const installedFeatures = snapshot.pi.features.filter((f) => f.installed);
  console.log(`  Packs:      ${installedFeatures.length ? pc.green(installedFeatures.map((f) => f.id).join(', ')) : pc.dim('none')}`);
  if (snapshot.pi.rawSubagentsFindings.length > 0) {
    console.log(`  Hygiene:    ${pc.yellow('raw pi-subagents active')} ${pc.dim('(run takomi doctor --fix)')}`);
  }

  // Skills section
  console.log(pc.cyan('\nSkills'));
  const remoteCount = Object.keys(snapshot.skills.remoteSources || {}).length;
  console.log(`  Shared:     ${pc.white(String(snapshot.skills.shared.length))} selected${remoteCount ? pc.dim(` (${remoteCount} remote)`) : ''}`);
  if (snapshot.skills.shared.length > 0) {
    const preview = snapshot.skills.shared.slice(0, 12).join(', ');
    const more = snapshot.skills.shared.length > 12 ? ` (+${snapshot.skills.shared.length - 12} more)` : '';
    console.log(pc.dim(`              ${preview}${more}`));
  }

  // Harnesses table
  console.log(pc.cyan('\nHarnesses'));
  console.log(pc.dim(`  ${pad('Harness', 15)} ${pad('Detected', 10)} ${pad('Linked', 8)} ${pad('Skills', 22)} Path`));
  for (const h of snapshot.harnesses) {
    const detectedText = h.detected ? pc.green(pad('yes', 10)) : pc.dim(pad('no', 10));
    const linkedText = h.linked ? pc.green(pad('yes', 8)) : pc.dim(pad('no', 8));
    const overrideParts = [];
    if (h.overrides.add.length) overrideParts.push(`+${h.overrides.add.length}`);
    if (h.overrides.exclude.length) overrideParts.push(`-${h.overrides.exclude.length}`);
    const overrideTag = overrideParts.length ? ` (${overrideParts.join('/')})` : '';
    const countLabel = h.linked
      ? `${h.presentExpected}/${h.effectiveCount}${overrideTag}${h.staleManaged ? ` (${h.staleManaged} stale)` : ''}`
      : (h.onDisk.totalOnDisk ? `${h.onDisk.totalOnDisk} unmanaged` : '-');
    const driftMark = h.drift ? pc.yellow(' !') : '';
    console.log(`  ${pad(h.name, 15)} ${detectedText} ${linkedText} ${pad(countLabel, 22)}${driftMark} ${pc.dim(h.skillsPath)}`);
  }

  // Concise next steps
  const linkedCount = snapshot.harnesses.filter((h) => h.linked).length;
  const anyDrift = snapshot.harnesses.some((h) => h.drift);
  console.log('');
  if (!snapshot.takomi.initialized && !snapshot.pi.cli.installed) {
    console.log(pc.dim('Next: run `takomi setup` to configure Pi, extensions, and skills for your IDEs.\n'));
  } else if (anyDrift) {
    console.log(pc.yellow('Drift detected on one or more harnesses. Run `takomi skills sync` to reconcile.\n'));
  } else if (linkedCount === 0) {
    console.log(pc.dim('No harnesses linked yet. Run `takomi setup` or `takomi skills add core --for <harness>`.\n'));
  }

  return snapshot;
}
