#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'fs-extra';

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'takomi pi update '));
const cli = fileURLToPath(new URL('../bin/takomi.js', import.meta.url));
const home = path.join(dir, 'home');
const agent = path.join(home, '.pi', 'agent');
const bin = path.join(dir, 'bin');
const managedBin = path.join(agent, 'bin');
const fixture = path.join(dir, 'fake-cli.cjs');
const record = path.join(dir, 'commands.jsonl');
const version = path.join(dir, 'current-version');
const settingsPath = path.join(agent, 'settings.json');
const imagePackage = 'npm:pi-codex-image-gen';
const win = process.platform === 'win32';
const shim = (directory, name) => path.join(directory, win ? `${name}.cmd` : name);

async function writeShim(directory, name) {
  await fs.outputFile(shim(directory, name), win
    ? `@echo off\r\n"${process.execPath}" "${fixture}" ${name} %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${fixture}" ${name} "$@"\n`, { mode: 0o755 });
}

async function run(args, outcome, expectedStatus = 0) {
  await fs.writeFile(record, '');
  const result = spawnSync(process.execPath, [cli, ...args, '--json'], {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin,
      TAKOMI_TEST_HOME: home,
      TAKOMI_HOME_DIR: path.join(dir, 'state'),
      TAKOMI_SKIP_PI_PACKAGE_UPDATE: '0',
      PI_CODING_AGENT_DIR: agent,
      PI_TEST_OUTCOME: outcome,
    },
  });
  assert.equal(result.status, expectedStatus, result.stderr || result.stdout);
  return {
    report: JSON.parse(result.stdout),
    commands: (await fs.readFile(record, 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse),
  };
}

try {
  await fs.writeFile(fixture, `
const fs = require('node:fs');
const [name, ...args] = process.argv.slice(2);
const version = ${JSON.stringify(version)};
const outcome = process.env.PI_TEST_OUTCOME;
if (name === 'pi' && args[0] === '--version') {
  if (outcome === 'broken' && fs.readFileSync(version, 'utf8') === 'broken') process.exit(1);
  console.log(fs.readFileSync(version, 'utf8'));
} else {
  fs.appendFileSync(${JSON.stringify(record)}, JSON.stringify([name, ...args]) + '\\n');
  if (name === 'pi' && args[0] === 'update' && args[1] === '--self') {
    if (outcome === 'fail') {
      console.error('This package manager owns Pi. Update Pi manually.');
      process.exit(1);
    }
    if (outcome === 'update') fs.writeFileSync(version, '1.8.0');
    if (outcome === 'broken') fs.writeFileSync(version, 'broken');
    console.log('Pi self-update completed.');
  } else if (name === 'pi' && args[1] === '--extensions') {
    console.log('Extensions checked with Pi ' + fs.readFileSync(version, 'utf8'));
  } else if (name === 'pi' && args[1] === ${JSON.stringify(imagePackage)}) {
    if (outcome === 'package-fail') {
      console.error('Package registry unavailable.');
      process.exit(1);
    }
    const settingsPath = ${JSON.stringify(settingsPath)};
    const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {};
    settings.packages = (settings.packages || []).filter((entry) => entry !== args[1]);
    if (args[0] === 'install') settings.packages.push(args[1]);
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
  } else if (name === 'npm' && outcome === 'bootstrap') {
    const launcher = ${JSON.stringify(shim(bin, 'pi'))};
    fs.copyFileSync(${JSON.stringify(path.join(dir, 'bootstrap-launcher'))}, launcher);
    fs.chmodSync(launcher, 0o755);
  } else {
    process.exit(1);
  }
}
`);
  await fs.writeFile(version, '1.7.0');
  await writeShim(bin, 'npm');
  await writeShim(managedBin, 'pi');

  const plan = await run(['pi', 'setup', '--pi-ext', 'core', '--dry-run'], 'current');
  assert.ok(plan.report.plan.piPreview.added.includes('pi-codex-image-gen'));
  assert.deepEqual(plan.commands, [], 'preview should not install packages');

  const setup = await run(['pi', 'setup', '--pi-ext', 'none', '--pi-features', 'none', '--skip-packages', '--yes'], 'current');
  assert.deepEqual(setup.commands, [], 'setup should reuse the managed launcher even before a shell restart');

  await writeShim(bin, 'pi');
  const status = await run(['pi', 'status'], 'current');
  assert.equal(status.report.cli.path, shim(bin, 'pi'), 'the PATH installation takes priority');
  const updated = await run(['refresh', 'pi', '--no-cli'], 'update');
  assert.deepEqual(updated.commands, [['pi', 'update', '--self'], ['pi', 'update', '--extensions']]);
  assert.equal(updated.report.pi.cli.version, '1.8.0');
  assert.equal(updated.report.pi.cli.changed, true);
  assert.match(updated.report.pi.packages.report, /Extensions checked with Pi 1\.8\.0/);

  const current = await run(['pi', 'update', '--skip-packages', '--force'], 'current');
  assert.deepEqual(current.commands, [['pi', 'update', '--self']]);
  assert.equal(current.report.cli.changed, false);

  const skipped = await run(['update', 'pi', '--no-cli', '--skip-pi-cli'], 'current');
  assert.deepEqual(skipped.commands, [['pi', 'update', '--extensions']]);
  assert.equal(skipped.report.pi.cli, null);

  const failed = await run(['pi', 'update', '--skip-packages'], 'fail', 1);
  assert.deepEqual(failed.commands, [['pi', 'update', '--self']], 'a failed self-update must not fall back to npm');
  assert.match(failed.report.cli.report, /Update Pi manually/);

  const broken = await run(['pi', 'update', '--skip-packages'], 'broken', 1);
  assert.match(broken.report.cli.report, /version could not be verified/);
  await fs.writeFile(version, '1.8.0');

  const enableImage = ['pi', 'extensions', '--enable', 'pi-codex-image-gen', '--yes'];
  const packageFailure = await run(enableImage, 'package-fail', 1);
  assert.match(packageFailure.report.result.packageErrors[0].report, /Package registry unavailable/);

  const enabled = await run(enableImage, 'current');
  assert.deepEqual(enabled.commands, [['pi', 'install', imagePackage]]);
  assert.deepEqual((await fs.readJson(settingsPath)).packages, [imagePackage]);
  const rerun = await run(['pi', 'update', '--skip-cli'], 'current');
  assert.deepEqual(rerun.commands, [['pi', 'update', '--extensions']]);

  const disableImage = ['pi', 'extensions', '--disable', 'pi-codex-image-gen', '--yes'];
  const disabled = await run(disableImage, 'current');
  assert.deepEqual(disabled.commands, [['pi', 'remove', imagePackage]]);

  const pin = { source: `${imagePackage}@0.3.2`, skills: [] };
  await fs.writeJson(settingsPath, { packages: [pin] });
  assert.deepEqual((await run(enableImage, 'current')).commands, []);
  assert.deepEqual((await run(disableImage, 'current')).commands, []);
  assert.deepEqual((await fs.readJson(settingsPath)).packages, [pin], 'manual package pins and filters must survive deselection');

  await fs.move(shim(managedBin, 'pi'), path.join(dir, 'bootstrap-launcher'));
  await fs.remove(shim(bin, 'pi'));
  const bootstrap = await run(['pi', 'update', '--skip-packages'], 'bootstrap');
  assert.deepEqual(bootstrap.commands, [['npm', 'install', '-g', '--ignore-scripts', '@earendil-works/pi-coding-agent']]);
  assert.equal(bootstrap.report.cli.action, 'Installed');
} finally {
  await fs.remove(dir);
}

console.log('Pi setup and refresh use the existing Pi installation.');
