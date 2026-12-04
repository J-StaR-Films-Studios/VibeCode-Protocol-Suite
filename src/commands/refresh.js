import fs from 'fs-extra';
import path from 'node:path';
import pc from 'picocolors';
import { getStoreSkillsDir, getTakomiHome, readState, resolveSkillPreset, withStateLock, writeState } from '../state.js';
import { runUpdatedTakomi, upgradeTakomiPackage } from '../update-check.js';
import { runPiUpdateCommand } from './pi.js';
import { printJson, syncStateSkillsToHarnesses } from './common.js';
import { detectHarnesses, listAllHarnesses } from '../harness.js';
import { getPiGlobalTargets } from '../pi-harness.js';
import { listBundledSkillNames } from '../skills-catalog.js';
import { applySkillMigrations, readBundledSkillMigrations } from '../skills-migrations.js';
import { listDraftSkills, readSyncConfig } from '../sync-config.js';
import { checkAndCatchUpFromPeers } from '../sync-transport.js';

async function resolveExistingAncestors(dir) {
  try {
    return await fs.realpath(dir);
  } catch (error) {
    const parent = path.dirname(dir);
    if (error.code !== 'ENOENT' || parent === dir) throw error;
    return path.join(await resolveExistingAncestors(parent), path.basename(dir));
  }
}

function containsPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function checkDraftsDirectory(target) {
  const { draftsDir } = await readSyncConfig();
  if (!draftsDir) return;
  const drafts = await resolveExistingAncestors(path.resolve(draftsDir));
  const managedDirectories = [getStoreSkillsDir(), ...listAllHarnesses().map(({ targets }) => targets.skills)];
  if (target === 'all') {
    const { root, takomi } = getPiGlobalTargets();
    managedDirectories.push(root, takomi);
    if (process.env.PI_CODING_AGENT_DIR) managedDirectories.push(process.env.PI_CODING_AGENT_DIR);
  }
  const managed = await Promise.all(managedDirectories.map((dir) => resolveExistingAncestors(path.resolve(dir))));
  const home = await resolveExistingAncestors(path.resolve(getTakomiHome()));
  if (containsPath(drafts, home) || managed.some((dir) => containsPath(drafts, dir) || containsPath(dir, drafts))) {
    throw new Error(`Drafts directory overlaps a Takomi-managed directory: ${draftsDir}. Set a separate path with 'takomi sync config --drafts-dir <path>'.`);
  }
}

export async function runRefreshInstalledCommand(target = 'all', options = {}, { version = 'unknown' } = {}) {
  const normalized = String(target || 'all').toLowerCase();
  if (!['all', 'pi', 'skills'].includes(normalized)) {
    process.exitCode = 1;
    return;
  }

  const refreshSkills = normalized === 'all' || normalized === 'skills';
  if (refreshSkills) await checkDraftsDirectory(normalized);
  const report = await withStateLock(async () => {
    const { state } = await readState(version);
    const out = { ok: true, target: normalized, pi: null, skills: null };

    if (normalized === 'all' || normalized === 'pi') {
      const shouldRefreshPi = normalized === 'pi' || state.pi.installed || state.pi.extensions.length > 0;
      if (shouldRefreshPi) {
        out.pi = await runPiUpdateCommand(
          {
            skipCli: Boolean(options.skipPiCli),
            skipPackages: Boolean(options.skipPackages),
            force: Boolean(options.force),
            json: Boolean(options.json),
          },
          { version, state, saveState: false, emitJson: false },
        );
        if (out.pi && !out.pi.ok) out.ok = false;
      }
    }

    if (refreshSkills) {
      const envMode = process.env.TAKOMI_SKILLS_MODE?.toLowerCase();
      if (envMode && ['core', 'all', 'none'].includes(envMode)) {
        state.skills.shared = await resolveSkillPreset(envMode);
        if (state.harnesses.linked.length === 0) {
          const detected = detectHarnesses().map((h) => h.id);
          state.harnesses.linked = detected.length ? detected : ['pi'];
        }
      }

      const bundledMigrations = await readBundledSkillMigrations();
      const migrationResult = await applySkillMigrations(state, bundledMigrations, {
        dryRun: false,
        force: Boolean(options.force),
        source: 'bundled',
        availableTargets: new Set(await listBundledSkillNames()),
      });
      out.migrations = migrationResult;
      if (!options.json) {
        for (const { from, to } of migrationResult.migrated) {
          console.log(pc.green(to ? `  + Migrated ${from} -> ${to}` : `  + Removed deprecated skill ${from}`));
        }
        for (const { from, to } of migrationResult.preservedModified) {
          console.log(pc.yellow(`  ! Warning: kept modified skill '${from}'${to ? ` (migrated to '${to}')` : ''}. Diff it, then run 'takomi skills remove ${from}' or 'takomi refresh --force' when ready.`));
        }
      }

      if (state.harnesses.linked.length > 0) {
        if (!options.json) console.log(pc.cyan('\nRefreshing synced skills...'));
        out.skills = await syncStateSkillsToHarnesses(state, {
          harnessIds: state.harnesses.linked,
          dryRun: false,
          force: Boolean(options.force),
        });
        if (!out.skills.ok) out.ok = false;

        if (!options.json) {
          for (const h of Object.values(out.skills.harnesses)) {
            if (!h.ok) console.log(pc.red(`  x ${h.name}: ${h.error}`));
            else console.log(pc.green(`  + ${h.name.padEnd(14)} ${h.effectiveCount} skills (${h.added.length} added, ${h.updated.length} updated, ${h.removed.length} removed)`));
          }
        }
      } else if (!options.json && normalized === 'skills') {
        console.log(pc.dim('No harnesses linked yet. Run `takomi setup` or `takomi skills add core --for <harness>`.'));
      }
    }

    await writeState(state, version);
    return out;
  });

  if (refreshSkills) {
    // Peer pulls acquire the state lock themselves.
    if (options.sync !== false) {
      report.peerSync = await checkAndCatchUpFromPeers({
        version, force: Boolean(options.force), runProcess: options.runProcess,
      });
      if (!options.json) {
        for (const { peer, result } of report.peerSync.pulled) {
          console.log(pc.green(`  + Synced from ${peer.name}: +${result.added.length} added, ~${result.updated.length} updated, ${result.migrations.migrated.length} migrations`));
        }
      }
    }
    const { draftsDir } = await readSyncConfig();
    const draftSkills = await listDraftSkills(draftsDir);
    Object.assign(report, { draftsDir, draftSkills });
    if (!options.json && draftSkills.length > 0) {
      console.log(`Note: ${draftSkills.length} draft skill(s) in drafts/ (${draftSkills.join(', ')}) kept untouched. Run skill-curator when ready to graduate.`);
    }
  }

  if (options.json) {
    printJson(report);
  } else if (report.ok) {
    console.log(pc.green('\nRefresh complete.\n'));
  }

  if (!report.ok) process.exitCode = 1;
  return report;
}

export async function runRefreshCommand(target = 'all', options = {}, { version = 'unknown' } = {}) {
  const normalized = String(target || 'all').toLowerCase();
  const validTargets = new Set(['all', 'cli', 'pi', 'skills']);
  if (!validTargets.has(normalized)) {
    if (options.json) printJson({ ok: false, error: `Unsupported refresh target: ${target}` });
    else {
      console.error(pc.yellow(`Unsupported refresh target: ${target}`));
      console.error(pc.dim('Supported targets: all, cli, pi, skills'));
    }
    process.exitCode = 1;
    return;
  }

  if (options.cli === false) {
    if (normalized === 'cli') {
      if (options.json) printJson({ ok: true, target: 'cli', skipped: true });
      else console.log(pc.dim('Nothing to do when both target=cli and --no-cli are passed.'));
      return;
    }
    return runRefreshInstalledCommand(normalized, options, { version });
  }

  if (!options.json) console.log(pc.magenta('\nTakomi Refresh\n'));
  const upgradeExitCode = upgradeTakomiPackage({ quiet: Boolean(options.json) });
  if (upgradeExitCode !== 0) {
    if (options.json) printJson({ ok: false, target: normalized, error: 'Takomi CLI upgrade failed.' });
    process.exitCode = upgradeExitCode;
    return;
  }

  if (normalized === 'cli') {
    if (options.json) printJson({ ok: true, target: 'cli' });
    return;
  }

  const extraArgs = [];
  if (options.sync === false) extraArgs.push('--no-sync');
  if (options.skipPiCli) extraArgs.push('--skip-pi-cli');
  if (options.skipPackages) extraArgs.push('--skip-packages');
  if (options.force) extraArgs.push('--force');
  if (options.json) extraArgs.push('--json');
  process.exitCode = runUpdatedTakomi(normalized, undefined, { extraArgs, json: Boolean(options.json) });
}
