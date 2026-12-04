import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import prompts from 'prompts';
import pc from 'picocolors';
import { detectPiCommand, getPiGlobalTargets, runCommandAsync } from './pi-harness.js';
import { setupComputerUse, disableComputerUse } from './computer-use/setup.js';
import { computerUsePaths, loadComputerUseConfig } from '../.pi/extensions/takomi-computer-use/config.js';

export const TAKOMI_PI_OPTIONAL_FEATURES = [
  {
    id: 'takomi-computer-use',
    title: 'Codex desktop computer use (Windows, opt-in)',
    packageSpec: 'bundled:takomi-computer-use',
    bundled: true,
    platform: 'win32',
    selectedByDefault: false,
    recommended: false,
    description: 'Reuse a desktop MCP or installed Codex runtime, with per-app approvals.',
  },
  {
    id: 'takomi-interview',
    title: 'Takomi Interview',
    packageSpec: 'npm:@juicesharp/rpiv-ask-user-question',
    npmPackage: '@juicesharp/rpiv-ask-user-question',
    selectedByDefault: true,
    recommended: true,
    description: 'Structured model questions for Genesis/design clarification.',
  },
  {
    id: 'takomi-todo',
    title: 'Takomi Todo',
    packageSpec: 'npm:@juicesharp/rpiv-todo',
    npmPackage: '@juicesharp/rpiv-todo',
    selectedByDefault: false,
    recommended: false,
    description: 'Live model todo overlay.',
  },
  {
    id: 'takomi-browser-qa',
    title: 'Takomi Browser QA',
    packageSpec: 'npm:pi-chrome',
    npmPackage: 'pi-chrome',
    selectedByDefault: false,
    recommended: false,
    description: 'Chrome/browser automation for UI QA and authenticated web workflows.',
  },
  {
    id: 'takomi-doc-preview',
    title: 'Takomi Doc Preview',
    packageSpec: 'npm:pi-markdown-preview',
    npmPackage: 'pi-markdown-preview',
    selectedByDefault: false,
    recommended: false,
    description: 'Markdown/LaTeX/browser/PDF previews for Takomi docs and handoffs.',
  },
];

function packageIdentity(packageSpec) {
  if (!packageSpec.startsWith('npm:')) return packageSpec;
  const withoutPrefix = packageSpec.slice(4);
  if (withoutPrefix.startsWith('@')) {
    const parts = withoutPrefix.split('@');
    return `@${parts[1]}`;
  }
  return withoutPrefix.split('@')[0];
}

function packageEntrySource(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && typeof entry.source === 'string') return entry.source;
  return undefined;
}

function packageMatches(entry, packageSpec) {
  const source = packageEntrySource(entry);
  if (!source) return false;
  if (source === packageSpec) return true;
  if (!source.startsWith('npm:') || !packageSpec.startsWith('npm:')) return false;
  return packageIdentity(source) === packageIdentity(packageSpec);
}

export function getPiPackageSettingsPath(home) {
  return process.env.PI_CODING_AGENT_DIR
    ? path.resolve(process.env.PI_CODING_AGENT_DIR, 'settings.json')
    : getPiGlobalTargets(home).settings;
}

async function readGlobalPiSettings(home) {
  try {
    return await fs.readJson(getPiPackageSettingsPath(home));
  } catch {
    return {};
  }
}

export async function getInstalledPiPackageSpecs(home = process.env.TAKOMI_TEST_HOME || os.homedir()) {
  const settings = await readGlobalPiSettings(home);
  return Array.isArray(settings.packages) ? settings.packages : [];
}

export async function findPiPackageEntry(packageSpec, home) {
  const packages = await getInstalledPiPackageSpecs(home);
  return packages.find((entry) => packageMatches(entry, packageSpec));
}

export async function inspectPiOptionalFeatures({ home = process.env.TAKOMI_TEST_HOME || os.homedir(), platform = process.platform } = {}) {
  const packages = await getInstalledPiPackageSpecs(home);
  let computerUseEnabled = false;
  try {
    const config = await loadComputerUseConfig(computerUsePaths(home).config);
    computerUseEnabled = Boolean(config?.enabled);
  } catch {}

  return TAKOMI_PI_OPTIONAL_FEATURES.map((feature) => ({
    ...feature,
    available: !feature.platform || feature.platform === platform,
    installed: feature.bundled
      ? computerUseEnabled
      : packages.some((entry) => packageMatches(entry, feature.packageSpec)),
  }));
}

export async function installPiPackage(packageSpec, { home = process.env.TAKOMI_TEST_HOME || os.homedir() } = {}) {
  const pi = await detectPiCommand({ includeVersion: false });
  if (!pi.installed) return { ok: false, changed: false, report: 'Pi is not installed.' };

  if (await findPiPackageEntry(packageSpec, home)) {
    return { ok: true, changed: false, report: `${packageSpec} is already listed in Pi settings.` };
  }

  const command = pi.path || 'pi';
  const result = await runCommandAsync(command, ['install', packageSpec]);
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  return {
    ok: result.status === 0,
    changed: result.status === 0,
    report: output || (result.status === 0 ? `Installed ${packageSpec}.` : `pi install ${packageSpec} failed.`),
  };
}

export async function uninstallPiPackage(packageSpec, { home = process.env.TAKOMI_TEST_HOME || os.homedir() } = {}) {
  if (!await findPiPackageEntry(packageSpec, home)) {
    return { ok: true, changed: false, report: `${packageSpec} is not installed.` };
  }

  const pi = await detectPiCommand({ includeVersion: false });
  if (pi.installed) {
    const command = pi.path || 'pi';
    const result = await runCommandAsync(command, ['remove', packageSpec]);
    if (result.status === 0 && !(await findPiPackageEntry(packageSpec, home))) {
      const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
      return { ok: true, changed: true, report: output || `Removed ${packageSpec}.` };
    }
  }

  // If Pi can't remove it, back up the active settings and remove the matching declaration.
  const settingsPath = getPiPackageSettingsPath(home);
  if (!await fs.pathExists(settingsPath)) {
    return { ok: true, changed: false, report: `${packageSpec} is not listed in Pi settings.` };
  }
  const settings = await fs.readJson(settingsPath);
  const before = Array.isArray(settings.packages) ? settings.packages : [];
  const next = before.filter((entry) => !packageMatches(entry, packageSpec));
  if (next.length === before.length) {
    return { ok: true, changed: false, report: `${packageSpec} is not listed in Pi settings.` };
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await fs.copy(settingsPath, `${settingsPath}.takomi-backup-${stamp}`);
  await fs.writeJson(settingsPath, { ...settings, packages: next }, { spaces: 2 });
  return { ok: true, changed: true, report: `Removed ${packageSpec} from ${settingsPath}.` };
}

export async function reconcilePiOptionalFeatures(targetIds, { dryRun = false, home = process.env.TAKOMI_TEST_HOME || os.homedir(), platform = process.platform, onStep = null } = {}) {
  const current = await inspectPiOptionalFeatures({ home, platform });
  const targetSet = new Set(targetIds || []);
  const toInstall = current.filter((feature) => targetSet.has(feature.id) && !feature.installed && feature.available);
  const toRemove = current.filter((feature) => !targetSet.has(feature.id) && feature.installed);

  if (dryRun) {
    return {
      dryRun: true,
      toInstall: toInstall.map((f) => f.id),
      toRemove: toRemove.map((f) => f.id),
      results: [],
    };
  }

  const results = [];
  for (const feature of toInstall) {
    let result;
    if (feature.bundled) {
      try { result = await setupComputerUse({ home }); }
      catch (error) { result = { ok: false, changed: false, report: error.message }; }
    } else {
      result = onStep
        ? await onStep(`Installing ${feature.title} (${feature.packageSpec})...`, () => installPiPackage(feature.packageSpec, { home }))
        : await installPiPackage(feature.packageSpec, { home });
    }
    results.push({ action: 'install', feature, ...result });
  }

  for (const feature of toRemove) {
    let result;
    if (feature.bundled) {
      const report = await disableComputerUse(home);
      result = { ok: true, changed: true, report };
    } else {
      result = onStep
        ? await onStep(`Removing ${feature.title} (${feature.packageSpec})...`, () => uninstallPiPackage(feature.packageSpec, { home }))
        : await uninstallPiPackage(feature.packageSpec, { home });
    }
    results.push({ action: 'remove', feature, ...result });
  }

  return {
    dryRun: false,
    toInstall: toInstall.map((f) => f.id),
    toRemove: toRemove.map((f) => f.id),
    results,
  };
}

export async function installPiOptionalFeatures(featureIds, options = {}) {
  const selected = TAKOMI_PI_OPTIONAL_FEATURES.filter((feature) => featureIds.includes(feature.id));
  const results = [];
  for (const feature of selected) {
    let result;
    if (feature.bundled) {
      try { result = await setupComputerUse(options); }
      catch (error) { result = { ok: false, changed: false, report: error.message }; }
    } else {
      result = await installPiPackage(feature.packageSpec, options);
    }
    results.push({ action: 'install', feature, ...result });
  }
  return results;
}

export function printPiOptionalFeatureResults(results) {
  if (!results.length) {
    console.log(pc.dim('  No optional Pi feature pack changes.'));
    return;
  }

  for (const result of results) {
    const icon = result.ok ? (result.changed ? pc.green('+') : pc.dim('-')) : pc.yellow('!');
    const cancelled = /cancel/i.test(result.report || '');
    const verb = result.action === 'remove'
      ? (result.ok ? (result.changed ? 'Removed' : 'Not installed') : 'Could not remove')
      : (result.ok ? (result.changed ? 'Installed' : (cancelled ? 'Skipped' : 'Already installed')) : 'Could not install');
    console.log(`  ${icon} ${verb} ${result.feature.title} (${result.feature.packageSpec})`);
    if (result.report && !result.ok) {
      console.log(pc.dim(`    ${result.report.split(/\r?\n/).slice(-3).join('\n    ')}`));
    }
  }
}

export async function selectPiOptionalFeatures(options = {}) {
  const { interactive = true, home = process.env.TAKOMI_TEST_HOME || os.homedir(), platform = process.platform } = options;
  if (!interactive) {
    return TAKOMI_PI_OPTIONAL_FEATURES
      .filter((feature) => feature.selectedByDefault)
      .map((feature) => feature.id);
  }

  const catalog = (await inspectPiOptionalFeatures({ home, platform })).filter((feature) => feature.available);
  const response = await prompts({
    type: 'multiselect',
    name: 'features',
    message: 'Select optional Pi feature packs (toggle to install or uninstall):',
    choices: catalog.map((feature) => {
      const badges = [];
      if (feature.installed) badges.push('installed');
      if (feature.recommended) badges.push('recommended');
      const badgeText = badges.length ? ` [${badges.join(', ')}]` : '';
      return {
        title: `${feature.title}${badgeText}`,
        value: feature.id,
        selected: feature.installed || (!catalog.some((c) => c.installed) && feature.selectedByDefault),
        description: `${feature.description} (${feature.packageSpec})`,
      };
    }),
    hint: '- Space to toggle. Return to confirm',
  });

  if (response.features === undefined) return null;
  return response.features;
}

export function renderPiOptionalFeatureCatalog() {
  return TAKOMI_PI_OPTIONAL_FEATURES.map((feature) => ({
    id: feature.id,
    title: feature.title,
    packageSpec: feature.packageSpec,
    selectedByDefault: feature.selectedByDefault,
    recommended: feature.recommended,
    description: feature.description,
  }));
}
