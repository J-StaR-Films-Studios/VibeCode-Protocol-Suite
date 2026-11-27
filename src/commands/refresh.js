import pc from 'picocolors';
import { readState, resolveSkillPreset, withStateLock, writeState } from '../state.js';
import { runUpdatedTakomi, upgradeTakomiPackage } from '../update-check.js';
import { runPiUpdateCommand } from './pi.js';
import { printJson, syncStateSkillsToHarnesses } from './common.js';
import { detectHarnesses } from '../harness.js';

export async function runRefreshInstalledCommand(target = 'all', options = {}, { version = 'unknown' } = {}) {
  const normalized = String(target || 'all').toLowerCase();
  if (!['all', 'pi', 'skills'].includes(normalized)) {
    process.exitCode = 1;
    return;
  }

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

    if (normalized === 'all' || normalized === 'skills') {
      const envMode = process.env.TAKOMI_SKILLS_MODE?.toLowerCase();
      if (envMode && ['core', 'all', 'none'].includes(envMode)) {
        state.skills.shared = await resolveSkillPreset(envMode);
        if (state.harnesses.linked.length === 0) {
          const detected = detectHarnesses().map((h) => h.id);
          state.harnesses.linked = detected.length ? detected : ['pi'];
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
  if (options.skipPiCli) extraArgs.push('--skip-pi-cli');
  if (options.skipPackages) extraArgs.push('--skip-packages');
  if (options.force) extraArgs.push('--force');
  if (options.json) extraArgs.push('--json');
  process.exitCode = runUpdatedTakomi(normalized, undefined, { extraArgs, json: Boolean(options.json) });
}
