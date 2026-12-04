import fs from 'fs-extra';
import path from 'path';
import pc from 'picocolors';
import {
  getStatePath,
  getStoreSkillsDir,
  readState,
  resolveEffectiveSkillsForHarness,
  withStateLock,
  writeState,
} from '../state.js';
import { inspectHarnessDirectory, listAllHarnesses } from '../harness.js';
import {
  disableRawPiSubagentsActivation,
  formatRawPiSubagentsDisableActions,
  inspectPiHarnessEnvironment,
} from '../pi-harness.js';
import { inspectInstalledPiExtensions } from '../pi-installer.js';
import { inspectPiOptionalFeatures } from '../pi-optional-features.js';
import { computerUseDoctor } from '../computer-use/setup.js';
import { getPendingMigrationWarnings } from '../skills-migrations.js';
import { getSyncConfigPath, listDraftSkills, readSyncConfig } from '../sync-config.js';
import { printJson, syncStateSkillsToHarnesses } from './common.js';

function line(ok, label, detail = '') {
  const icon = ok ? pc.green('+') : pc.yellow('!');
  return `  ${icon} ${label}${detail ? ` ${pc.dim(detail)}` : ''}`;
}

export async function runDoctorCommand(options = {}, { version = 'unknown', cwd = process.cwd() } = {}) {
  const { state, exists: stateExists } = await readState(version);
  const [envReport, piExtensions, piFeatures, pendingMigrations, syncConfig] = await Promise.all([
    inspectPiHarnessEnvironment(cwd),
    inspectInstalledPiExtensions(state),
    inspectPiOptionalFeatures(),
    getPendingMigrationWarnings(state),
    readSyncConfig(),
  ]);
  const draftSkills = await listDraftSkills(syncConfig.draftsDir);

  const allHarnesses = listAllHarnesses();
  const linkedSet = new Set(state.harnesses.linked);
  const harnessChecks = [];
  for (const h of allHarnesses) {
    if (!linkedSet.has(h.id)) continue;
    const inspection = await inspectHarnessDirectory(h, state.harnesses.owned?.[h.id] || {});
    const expected = resolveEffectiveSkillsForHarness(state, h.id);
    const expectedSet = new Set(expected);
    const presentExpected = inspection.items.filter((item) => expectedSet.has(item.name) && item.status !== 'broken-link').length;
    const missingExpected = Math.max(0, expected.length - presentExpected);
    const staleManaged = inspection.items.filter((item) => !expectedSet.has(item.name) && (item.status === 'managed' || item.status === 'broken-link')).length;
    const ok = inspection.exists && inspection.brokenLinks === 0 && missingExpected === 0 && staleManaged === 0;
    harnessChecks.push({
      id: h.id,
      name: h.name,
      ok,
      expectedCount: expected.length,
      presentExpected,
      missingExpected,
      staleManaged,
      ...inspection,
    });
  }

  const fixesApplied = [];
  if (options.fix) {
    if (envReport.rawPiSubagentsActivation.findings.length > 0) {
      const disabled = await disableRawPiSubagentsActivation({ cwd });
      fixesApplied.push({ kind: 'raw-pi-subagents', actions: disabled.actions });
    }
    const driftedIds = harnessChecks.filter((h) => !h.ok).map((h) => h.id);
    if (driftedIds.length > 0) {
      const syncResult = await withStateLock(async () => {
        const { state: lockedState } = await readState(version);
        const res = await syncStateSkillsToHarnesses(lockedState, { harnessIds: driftedIds, dryRun: false });
        await writeState(lockedState, version);
        return res;
      });
      fixesApplied.push({ kind: 'harness-sync', harnesses: driftedIds, ok: syncResult.ok });
    }
  }

  const enabledExt = piExtensions.filter((e) => e.installed);
  const needsCore = enabledExt.some((e) => e.id === 'takomi-runtime' || e.id === 'takomi-subagents');
  const coreHealthy = !needsCore || (envReport.installed.coreInstalled && envReport.installed.piSubagentsModuleInstalled);
  const rawSubagentsClean = envReport.rawPiSubagentsActivation.findings.length === 0 || fixesApplied.some((f) => f.kind === 'raw-pi-subagents');

  const recommendations = [];
  if (!envReport.pi.installed) {
    recommendations.push('Install Pi CLI and extensions: takomi setup --pi');
  } else if (enabledExt.length === 0) {
    recommendations.push('Install Takomi Pi extensions: takomi pi extensions --preset core --yes');
  } else if (!coreHealthy) {
    recommendations.push('Repair Pi core support assets: takomi pi update --skip-cli');
  }
  if (!rawSubagentsClean) {
    recommendations.push('Hide duplicate raw pi-subagents tool: takomi doctor --fix');
  }
  if (!stateExists) {
    recommendations.push('Run initial setup: takomi setup');
  }
  if (harnessChecks.some((h) => !h.ok) && !fixesApplied.some((f) => f.kind === 'harness-sync')) {
    recommendations.push('Reconcile drifted harness skills: takomi skills sync (or takomi doctor --fix)');
  }
  for (const { from } of pendingMigrations) {
    recommendations.push(`Review the edits to '${from}', then run 'takomi skills remove ${from}' or 'takomi refresh --force' when ready.`);
  }

  const computerUseFeature = piFeatures.find((f) => f.id === 'takomi-computer-use');
  let computerUseStatus = null;
  if (process.platform === 'win32' && computerUseFeature?.installed) {
    computerUseStatus = await computerUseDoctor();
  }

  const payload = {
    version,
    ok: recommendations.length === 0,
    pi: {
      cli: envReport.pi,
      enabledExtensions: enabledExt.map((e) => e.id),
      coreHealthy,
      rawSubagentsClean,
      routingPolicy: envReport.project.routingPolicyPresent || envReport.installed.routingPolicyPresent,
    },
    store: {
      statePath: getStatePath(),
      stateExists,
      skillsDir: getStoreSkillsDir(),
      sharedSkillsCount: state.skills.shared.length,
      syncedSkillCount: Object.keys(state.skills.synced).length,
    },
    sync: {
      configPath: getSyncConfigPath(),
      peersCount: syncConfig.peers.length,
      pullOnlyPeers: syncConfig.peers.filter(({ transport }) => transport === 'pull-only').map(({ name }) => name),
      draftsDir: syncConfig.draftsDir,
      draftSkills,
      pendingMigrations,
    },
    harnesses: harnessChecks,
    computerUse: computerUseStatus,
    fixesApplied,
    recommendations,
    ...(options.dev ? { dev: { bundled: envReport.bundled, piSubagents: envReport.piSubagents } } : {}),
  };

  if (options.json) {
    printJson(payload);
    if (!payload.ok) process.exitCode = 1;
    return payload;
  }

  console.log(pc.magenta(`\nTakomi Doctor`) + pc.dim(` v${version}\n`));

  console.log(pc.cyan('Pi Harness'));
  console.log(line(envReport.pi.installed, 'Pi CLI', envReport.pi.installed ? `${envReport.pi.version || 'installed'} (${envReport.pi.path})` : 'missing'));
  console.log(line(enabledExt.length > 0, 'Takomi extensions', enabledExt.length ? enabledExt.map((e) => e.id).join(', ') : 'none installed'));
  if (needsCore) {
    console.log(line(envReport.installed.coreInstalled, 'Takomi core module', path.join(path.dirname(envReport.installed.targets.root), 'src', 'pi-takomi-core')));
    console.log(line(envReport.installed.piSubagentsModuleInstalled, 'pi-subagents runtime', path.join(envReport.installed.targets.root, 'node_modules', 'pi-subagents')));
  }
  console.log(line(rawSubagentsClean, 'Raw pi-subagents hidden', rawSubagentsClean ? 'clean' : 'duplicate raw activation found'));
  console.log(line(envReport.installed.routingPolicyPresent || envReport.project.routingPolicyPresent, 'Model routing policy', envReport.project.routingPolicyPresent ? envReport.project.targets.routingPolicy : envReport.installed.targets.routingPolicy));

  console.log(pc.cyan('\nSkills & State'));
  console.log(line(stateExists, 'Unified state', getStatePath()));
  console.log(line(await fs.pathExists(getStoreSkillsDir()), 'Canonical skills store', `${getStoreSkillsDir()} (${state.skills.shared.length} shared)`));
  for (const { from, to } of pendingMigrations) {
    console.log(pc.yellow(`  ! Kept modified skill '${from}'${to ? ` after migrating to '${to}'` : ''}.`));
  }
  if (draftSkills.length) console.log(pc.dim(`  Uncurated drafts: ${draftSkills.join(', ')} (${syncConfig.draftsDir})`));

  console.log(pc.cyan('\nLinked Harnesses'));
  if (harnessChecks.length === 0) {
    console.log(pc.dim('  No harnesses linked yet.'));
  } else {
    for (const h of harnessChecks) {
      const detail = `${h.presentExpected}/${h.expectedCount} synced` +
        (h.staleManaged ? `, ${h.staleManaged} stale` : '') +
        (h.manual ? `, ${h.manual} manual` : '') +
        (h.modified ? `, ${h.modified} modified` : '') +
        (h.brokenLinks ? `, ${h.brokenLinks} broken links` : '');
      console.log(line(h.ok, h.name, `${detail} (${h.targetPath})`));
    }
  }

  if (computerUseStatus) {
    console.log(pc.cyan('\nDesktop Computer Use'));
    console.log(line(computerUseStatus.ok, 'Desktop MCP', computerUseStatus.report));
  }

  if (options.dev) {
    console.log(pc.cyan('\nMaintainer Checks (--dev)'));
    console.log(line(envReport.bundled.packageReady, 'Bundled .pi assets', envReport.bundled.targets.root));
    console.log(line(envReport.bundled.packageIncluded, 'package.json includes .pi', envReport.bundled.packageIncluded ? 'yes' : 'no'));
    console.log(line(envReport.piSubagents.declaredVersion !== null, 'pi-subagents dependency', envReport.piSubagents.declaredVersion || 'missing'));
    console.log(line(envReport.piSubagents.localInstalled || envReport.piSubagents.globalInstalled, 'pi-subagents package', envReport.piSubagents.localVersion || envReport.piSubagents.globalVersion || 'missing'));
  }

  if (fixesApplied.length > 0) {
    console.log(pc.green('\nFixes applied'));
    for (const fix of fixesApplied) {
      if (fix.kind === 'raw-pi-subagents') {
        console.log(pc.dim(formatRawPiSubagentsDisableActions(fix.actions)));
      } else if (fix.kind === 'harness-sync') {
        console.log(pc.dim(`  - Re-synced harnesses: ${fix.harnesses.join(', ')}`));
      }
    }
  }

  if (recommendations.length > 0) {
    console.log(pc.cyan('\nRecommended next steps'));
    for (const rec of recommendations) console.log(`  - ${rec}`);
  } else {
    console.log(pc.green('\nEverything looks healthy.'));
  }
  console.log('');
  return payload;
}
