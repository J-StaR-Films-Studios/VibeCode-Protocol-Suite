import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { spawn, spawnSync } from 'child_process';
import pc from 'picocolors';
import { PATHS } from './utils.js';

const TAKOMI_PACKAGE_DIR = PATHS.root;

function getHome() {
  return process.env.TAKOMI_TEST_HOME || os.homedir();
}

function getPathEntries() {
  return (process.env.PATH || '').split(path.delimiter).filter(Boolean);
}

function isExecutable(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== 'win32') fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function commandExists(command) {
  const pathEntries = getPathEntries();

  const manualCandidates = process.platform === 'win32'
    ? (() => {
        const hasExtension = /\.(cmd|exe|bat|com)$/i.test(command);
        const extensions = hasExtension
          ? ['']
          : (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD')
              .split(';')
              .filter(Boolean)
              .sort((a, b) => (a.toLowerCase() === '.cmd' ? -1 : b.toLowerCase() === '.cmd' ? 1 : 0));
        return pathEntries.flatMap((entry) => extensions.map((extension) => path.join(entry, `${command}${extension.toLowerCase()}`)));
      })()
    : pathEntries.map((entry) => path.join(entry, command));

  for (const candidate of manualCandidates) {
    if (isExecutable(candidate)) return { found: true, path: candidate };
  }

  const probe = process.platform === 'win32'
    ? spawnSync('where', [command], { stdio: 'pipe', encoding: 'utf8' })
    : spawnSync('which', [command], { stdio: 'pipe', encoding: 'utf8' });

  if (probe.status === 0) {
    const matches = probe.stdout.split(/\r?\n/).map((v) => v.trim()).filter(Boolean);
    const preferred = process.platform === 'win32'
      ? matches.find((entry) => /\.(cmd|exe|bat)$/i.test(entry))
      : matches[0];
    return { found: true, path: preferred || matches[0] || null };
  }

  return { found: false, path: null };
}

export function getPiAgentRoot(home = getHome()) {
  return path.join(home, '.pi', 'agent');
}

export function getPiGlobalTargets(home = getHome()) {
  const agentRoot = getPiAgentRoot(home);
  return {
    root: agentRoot,
    extensions: path.join(agentRoot, 'extensions'),
    prompts: path.join(agentRoot, 'prompts'),
    agents: path.join(agentRoot, 'agents'),
    themes: path.join(agentRoot, 'themes'),
    settings: path.join(agentRoot, 'settings.json'),
    takomi: path.join(home, '.pi', 'takomi'),
    routingPolicy: path.join(home, '.pi', 'takomi', 'model-routing.md'),
  };
}

export function getProjectPiTargets(cwd = process.cwd()) {
  return {
    root: path.join(cwd, '.pi'),
    extensions: path.join(cwd, '.pi', 'extensions'),
    prompts: path.join(cwd, '.pi', 'prompts'),
    agents: path.join(cwd, '.pi', 'agents'),
    themes: path.join(cwd, '.pi', 'themes'),
    settings: path.join(cwd, '.pi', 'settings.json'),
    takomiProfile: path.join(cwd, '.pi', 'takomi-profile.json'),
    routingPolicy: path.join(cwd, '.pi', 'takomi', 'model-routing.md'),
  };
}

export function getBundledPiAssetTargets() {
  const root = path.join(PATHS.root, '.pi');
  return {
    root,
    runtime: path.join(root, 'extensions', 'takomi-runtime'),
    subagents: path.join(root, 'extensions', 'takomi-subagents'),
    contextManager: path.join(root, 'extensions', 'takomi-context-manager'),
    vault: path.join(root, 'extensions', 'takomi-vault'),
    prompts: path.join(root, 'prompts'),
    agents: path.join(root, 'agents'),
    themes: path.join(root, 'themes'),
    settings: path.join(root, 'settings.json'),
    routingPolicy: path.join(root, 'takomi', 'model-routing.md'),
    profile: path.join(root, 'takomi-profile.json'),
  };
}

async function getPackageJson() {
  try {
    return await fs.readJson(PATHS.packageJson);
  } catch {
    return {};
  }
}

async function getPackageFileEntries() {
  const pkg = await getPackageJson();
  return Array.isArray(pkg.files) ? pkg.files : [];
}

function getGlobalNodeModulesRoot(home = getHome()) {
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm', 'node_modules');
  }
  return path.join(home, '.npm-global', 'lib', 'node_modules');
}

async function readJsonIfExists(filePath) {
  try {
    if (await fs.pathExists(filePath)) return await fs.readJson(filePath);
  } catch {}
  return null;
}

async function writeJsonWithBackup(filePath, value, backupLabel = 'takomi-backup') {
  await fs.ensureDir(path.dirname(filePath));
  if (await fs.pathExists(filePath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    await fs.copy(filePath, `${filePath}.${backupLabel}-${stamp}`);
  }
  await fs.writeJson(filePath, value, { spaces: 2 });
}

function removeRawPiSubagentsPackageEntries(settings) {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return { changed: false, settings };
  if (!Array.isArray(settings.packages)) return { changed: false, settings };
  const before = settings.packages.length;
  const nextPackages = settings.packages.filter((entry) => entry !== 'npm:pi-subagents' && entry !== 'pi-subagents');
  if (nextPackages.length === before) return { changed: false, settings };
  return { changed: true, settings: { ...settings, packages: nextPackages } };
}

export async function inspectRawPiSubagentsActivation({ cwd = process.cwd(), home = getHome() } = {}) {
  const user = getPiGlobalTargets(home);
  const project = getProjectPiTargets(cwd);
  const legacyExtension = path.join(user.extensions, 'subagent');
  const findings = [];

  for (const [scope, filePath] of [['user', user.settings], ['project', project.settings]]) {
    const settings = await readJsonIfExists(filePath);
    const packages = Array.isArray(settings?.packages) ? settings.packages : [];
    if (packages.includes('npm:pi-subagents') || packages.includes('pi-subagents')) {
      findings.push({ type: 'settings-package', scope, path: filePath });
    }
  }

  if (await fs.pathExists(path.join(legacyExtension, 'index.ts')) || await fs.pathExists(path.join(legacyExtension, 'index.js'))) {
    findings.push({ type: 'legacy-extension', scope: 'user', path: legacyExtension });
  }

  return { findings };
}

export async function disableRawPiSubagentsActivation({ cwd = process.cwd(), home = getHome() } = {}) {
  const user = getPiGlobalTargets(home);
  const project = getProjectPiTargets(cwd);
  const actions = [];

  for (const [scope, filePath] of [['user', user.settings], ['project', project.settings]]) {
    const settings = await readJsonIfExists(filePath);
    const result = removeRawPiSubagentsPackageEntries(settings);
    if (result.changed) {
      await writeJsonWithBackup(filePath, result.settings, 'takomi-disable-raw-pi-subagents');
      actions.push({ type: 'settings-package-removed', scope, path: filePath });
    }
  }

  const legacyExtension = path.join(user.extensions, 'subagent');
  if (await fs.pathExists(path.join(legacyExtension, 'index.ts')) || await fs.pathExists(path.join(legacyExtension, 'index.js'))) {
    const disabledRoot = path.join(user.root, 'disabled-extensions');
    await fs.ensureDir(disabledRoot);
    let dest = path.join(disabledRoot, 'subagent');
    if (await fs.pathExists(dest)) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      dest = path.join(disabledRoot, `subagent-${stamp}`);
    }
    await fs.move(legacyExtension, dest, { overwrite: false });
    actions.push({ type: 'legacy-extension-moved', scope: 'user', path: legacyExtension, disabledPath: dest });
  }

  return { actions };
}

export function formatRawPiSubagentsFindings(findings = []) {
  if (!findings.length) return 'No raw pi-subagents activation found.';
  return findings.map((finding) => {
    if (finding.type === 'settings-package') return `- ${finding.scope} settings package entry: ${finding.path}`;
    if (finding.type === 'legacy-extension') return `- legacy raw subagent extension: ${finding.path}`;
    return `- ${finding.path || JSON.stringify(finding)}`;
  }).join('\n');
}

export function formatRawPiSubagentsDisableActions(actions = []) {
  if (!actions.length) return 'No raw pi-subagents activation changes were needed.';
  return actions.map((action) => {
    if (action.type === 'settings-package-removed') return `- removed raw pi-subagents package from ${action.scope} settings: ${action.path}`;
    if (action.type === 'legacy-extension-moved') return `- moved raw subagent extension out of Pi extensions: ${action.path} -> ${action.disabledPath}`;
    return `- ${action.path || JSON.stringify(action)}`;
  }).join('\n');
}

export async function inspectPiSubagentsDependency(home = getHome()) {
  const pkg = await getPackageJson();
  const declaredVersion = pkg?.dependencies?.['pi-subagents'] || null;
  const localPackageJson = path.join(TAKOMI_PACKAGE_DIR, 'node_modules', 'pi-subagents', 'package.json');
  const globalPackageJson = path.join(getGlobalNodeModulesRoot(home), 'pi-subagents', 'package.json');

  let localVersion = null;
  let globalVersion = null;

  try {
    if (await fs.pathExists(localPackageJson)) {
      const localPkg = await fs.readJson(localPackageJson);
      localVersion = localPkg.version || null;
    }
  } catch {}

  try {
    if (await fs.pathExists(globalPackageJson)) {
      const globalPkg = await fs.readJson(globalPackageJson);
      globalVersion = globalPkg.version || null;
    }
  } catch {}

  const bin = commandExists('pi-subagents');

  return {
    declaredVersion,
    localInstalled: Boolean(localVersion),
    localVersion,
    localPackageJson,
    globalInstalled: Boolean(globalVersion),
    globalVersion,
    globalPackageJson,
    binaryInstalled: bin.found,
    binaryPath: bin.path,
  };
}

export async function detectPiCommand(options = {}) {
  const { includeVersion = true } = options;
  // The installer can leave its launcher outside the current shell's PATH.
  const managedLauncher = path.join(process.env.PI_CODING_AGENT_DIR || getPiAgentRoot(), 'bin', process.platform === 'win32' ? 'pi.cmd' : 'pi');
  const command = commandExists('pi').path || (isExecutable(managedLauncher) ? managedLauncher : null);
  if (!command) return { installed: false, path: null, version: null };
  if (!includeVersion) return { installed: true, path: command, version: null };

  const versionProbe = runCommand(command, ['--version']);
  return {
    installed: true,
    path: command,
    version: versionProbe.status === 0 ? (versionProbe.stdout?.trim() || null) : null,
  };
}

export async function inspectBundledPiAssets() {
  const targets = getBundledPiAssetTargets();
  const checks = {
    root: await fs.pathExists(targets.root),
    runtime: await fs.pathExists(targets.runtime),
    subagents: await fs.pathExists(targets.subagents),
    contextManager: await fs.pathExists(targets.contextManager),
    vault: await fs.pathExists(targets.vault),
    prompts: await fs.pathExists(targets.prompts),
    agents: await fs.pathExists(targets.agents),
    themes: await fs.pathExists(targets.themes),
    settings: await fs.pathExists(targets.settings),
    routingPolicy: await fs.pathExists(targets.routingPolicy),
    profile: await fs.pathExists(targets.profile),
  };

  const packageReady = await fs.pathExists(targets.root);
  const packageFiles = await getPackageFileEntries();
  const packageIncluded = packageFiles.includes('.pi') || packageFiles.some((entry) => entry.startsWith('.pi/')) || packageReady;

  return {
    targets,
    checks,
    packageReady,
    packageIncluded,
  };
}

export async function inspectInstalledTakomiPiHarness(home = getHome()) {
  const targets = getPiGlobalTargets(home);
  const runtime = path.join(targets.extensions, 'takomi-runtime');
  const subagents = path.join(targets.extensions, 'takomi-subagents');
  const contextManager = path.join(targets.extensions, 'takomi-context-manager');
  const vault = path.join(targets.extensions, 'takomi-vault');
  const core = path.join(path.dirname(targets.root), 'src', 'pi-takomi-core');
  const piSubagentsModule = path.join(targets.root, 'node_modules', 'pi-subagents');

  let extensionNames = [];
  try {
    if (await fs.pathExists(targets.extensions)) {
      const entries = await fs.readdir(targets.extensions, { withFileTypes: true });
      extensionNames = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
    }
  } catch {}

  return {
    targets,
    extensionNames,
    runtimeInstalled: await fs.pathExists(runtime),
    subagentsInstalled: await fs.pathExists(subagents),
    contextManagerInstalled: await fs.pathExists(contextManager),
    vaultInstalled: await fs.pathExists(vault),
    coreInstalled: await fs.pathExists(core),
    piSubagentsModuleInstalled: await fs.pathExists(piSubagentsModule),
    promptsInstalled: await fs.pathExists(targets.prompts),
    agentsInstalled: await fs.pathExists(targets.agents),
    themesInstalled: await fs.pathExists(targets.themes),
    settingsPresent: await fs.pathExists(targets.settings),
    routingPolicyPresent: await fs.pathExists(targets.routingPolicy),
  };
}

function quoteWindowsCommandArg(value) {
  const text = String(value);
  if (text.length === 0) return '""';
  if (!/[\s"&|<>^()%!]/.test(text)) return text;

  // Properly escape backslashes that precede a quote (and a trailing run of
  // backslashes before the closing quote) so a crafted value cannot break out
  // of the quoted segment and inject additional cmd.exe commands/arguments.
  let escaped = '';
  let backslashes = 0;
  for (const char of text) {
    if (char === '\\') {
      backslashes += 1;
      continue;
    }
    if (char === '"') {
      escaped += '\\'.repeat(backslashes * 2 + 1) + '"';
    } else {
      escaped += '\\'.repeat(backslashes) + char;
    }
    backslashes = 0;
  }
  escaped += '\\'.repeat(backslashes * 2);
  return `"${escaped}"`;
}

export function resolveCommandForSpawn(command, args = []) {
  if (process.platform !== 'win32') return { command, args };
  if (/\.(exe|com)$/i.test(command)) return { command, args };

  // cmd /s strips the outer quotes. Keep Node from re-escaping the inner quotes around shim paths.
  const line = [command, ...args].map(quoteWindowsCommandArg).join(' ');
  return {
    command: 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

export function runCommand(command, args, options = {}) {
  const resolved = resolveCommandForSpawn(command, args);
  return spawnSync(resolved.command, resolved.args, {
    stdio: options.inherit ? 'inherit' : 'pipe',
    encoding: 'utf8',
    windowsVerbatimArguments: resolved.windowsVerbatimArguments,
    shell: false,
  });
}

export function runCommandAsync(command, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    const resolved = resolveCommandForSpawn(command, args);
    const child = spawn(resolved.command, resolved.args, {
      stdio: options.inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'],
      windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      shell: false,
      windowsHide: !options.inherit,
    });
    child.stdout?.on('data', (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => resolve({ status: 1, stdout, stderr, error }));
    child.on('close', (code) => resolve({ status: code ?? 1, stdout, stderr }));
  });
}

function runCommandWithTimeout(command, args, timeoutMs, { onOutput } = {}) {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;

    const resolved = resolveCommandForSpawn(command, args);
    const child = spawn(resolved.command, resolved.args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      shell: false,
      windowsHide: true,
    });

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, timedOut, ...result });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      if (process.platform === 'win32' && child.pid) {
        try { spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' }); } catch {}
      } else {
        try { child.kill(); } catch {}
        setTimeout(() => {
          try { child.kill('SIGKILL'); } catch {}
        }, 1500).unref?.();
      }
      try { child.stdout?.destroy(); } catch {}
      try { child.stderr?.destroy(); } catch {}
      finish({ status: null });
    }, timeoutMs);
    timer.unref?.();

    child.stdout?.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      onOutput?.(text);
    });
    child.stderr?.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      onOutput?.(text);
    });
    child.on('error', (error) => finish({ status: 1, error }));
    child.on('close', (code) => finish({ status: timedOut ? null : code }));
  });
}

function getNpmCommands() {
  return process.platform === 'win32' ? ['npm.cmd', 'npm'] : ['npm'];
}

async function installPiCli() {
  let lastError = 'Unknown install failure.';
  for (const command of getNpmCommands()) {
    const result = await runCommandAsync(command, ['install', '-g', '--ignore-scripts', '@earendil-works/pi-coding-agent']);
    if (result.status === 0) {
      const { version } = await detectPiCommand();
      return version
        ? { ok: true, changed: true, version, action: 'Installed', report: 'Installed with npm. For pinned dependencies, use the managed installer at https://pi.dev.' }
        : { ok: false, changed: false, report: 'npm finished, but Pi did not report a version. Check that `pi --version` works in your shell.' };
    }
    lastError = [result.stdout, result.stderr].filter(Boolean).join('\n').trim() || result.error?.message || lastError;
  }

  return { ok: false, changed: false, report: lastError };
}

export async function ensurePiInstalled() {
  const pi = await detectPiCommand();
  if (!pi.installed) return installPiCli();
  return pi.version
    ? { ok: true, changed: false, version: pi.version }
    : { ok: false, changed: false, report: `Could not run \`pi --version\` using ${pi.path}. Repair this installation and retry.` };
}

export async function updatePiCliPackage() {
  const before = await detectPiCommand();
  if (!before.installed) return installPiCli();

  // Pi knows which updater owns this installation. --self also works on older releases.
  const result = await runCommandAsync(before.path, ['update', '--self']);
  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  if (result.status !== 0) {
    return { ok: false, changed: false, report: output || result.error?.message || '`pi update --self` failed.' };
  }

  const after = await detectPiCommand();
  if (!after.version) {
    return { ok: false, changed: false, report: 'Pi finished updating, but its version could not be verified. Check that `pi --version` works in your shell.' };
  }
  const changed = Boolean(before.version && before.version !== after.version);
  return { ok: true, changed, version: after.version, action: changed ? 'Updated' : 'Verified', report: output };
}

export function printPiInstallResult(result, operation = 'set up') {
  if (result.ok) {
    console.log(pc.green(`+ ${result.action || 'Verified'} Pi${result.version ? ` (${result.version})` : ''}`));
  } else {
    console.log(pc.red(`x Could not ${operation} Pi`));
  }
  if (result.report) console.log(pc.dim(result.report.split(/\r?\n/).slice(-8).join('\n')));
}

export async function ensurePiSubagentsInstalled({ quiet = false } = {}) {
  const before = await inspectPiSubagentsDependency();
  if (before.localInstalled || before.globalInstalled) {
    return { ok: true, changed: false, report: 'pi-subagents already available.' };
  }

  let lastError = 'Unknown install failure.';
  for (const command of getNpmCommands()) {
    const result = await runCommandAsync(command, ['install', '-g', 'pi-subagents'], { inherit: false });
    if (result.status === 0) {
      const after = await inspectPiSubagentsDependency();
      if (after.localInstalled || after.globalInstalled) {
        return { ok: true, changed: true, report: 'Installed pi-subagents.' };
      }
      lastError = 'npm install reported success, but pi-subagents was still not detected.';
      continue;
    }
    lastError = [result.stdout, result.stderr].filter(Boolean).join('\n').trim() || lastError;
  }

  return { ok: false, changed: false, report: lastError };
}

export function printPiSubagentsInstallResult(result) {
  if (result.ok) {
    console.log(pc.green(`+ ${result.changed ? 'Installed' : 'Verified'} pi-subagents`));
    return;
  }
  console.log(pc.red('x Failed to install pi-subagents'));
  if (result.report) console.log(pc.dim(result.report.split(/\r?\n/).slice(-8).join('\n')));
}

function getPiPackageUpdateTimeoutMs(timeoutMs) {
  if (Number.isFinite(timeoutMs) && timeoutMs > 0) return timeoutMs;
  const envValue = Number(process.env.TAKOMI_PI_PACKAGE_UPDATE_TIMEOUT_MS || '');
  if (Number.isFinite(envValue) && envValue > 0) return envValue;
  return 180_000;
}

export async function updatePiManagedPackages({ timeoutMs, onProgress } = {}) {
  if (process.env.TAKOMI_SKIP_PI_PACKAGE_UPDATE === '1') {
    return { ok: true, changed: false, report: 'Skipped Pi extension package update (TAKOMI_SKIP_PI_PACKAGE_UPDATE=1).' };
  }

  const pi = await detectPiCommand({ includeVersion: false });
  if (!pi.installed) return { ok: false, changed: false, report: 'Pi is not installed.' };

  const effectiveTimeoutMs = getPiPackageUpdateTimeoutMs(timeoutMs);
  const command = pi.path || 'pi';
  const updateArgs = ['update', '--extensions'];
  const updateCommandText = `pi ${updateArgs.join(' ')}`;

  const result = await runCommandWithTimeout(command, updateArgs, effectiveTimeoutMs, {
    onOutput: (chunk) => {
      if (!onProgress) return;
      for (const line of chunk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)) {
        onProgress(line);
      }
    },
  });

  const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  if (result.timedOut) {
    return {
      ok: false,
      changed: false,
      report: `Timed out after ${Math.round(effectiveTimeoutMs / 1000)}s while running \`${updateCommandText}\`. Retry later or set TAKOMI_SKIP_PI_PACKAGE_UPDATE=1.`,
    };
  }

  return {
    ok: result.status === 0,
    changed: result.status === 0,
    report: output || (result.status === 0 ? 'All Pi-managed extension packages are up to date.' : `${updateCommandText} failed.`),
  };
}

export function printPiManagedPackageUpdateResult(result) {
  if (result.ok) {
    console.log(pc.green('+ Updated Pi-managed extension packages'));
    if (result.report) console.log(pc.dim(`  ${result.report.split(/\r?\n/).slice(-4).join('\n  ')}`));
    return;
  }
  console.log(pc.yellow('! Could not update Pi-managed extension packages'));
  if (result.report) console.log(pc.dim(`  ${result.report.split(/\r?\n/).slice(-6).join('\n  ')}`));
}

export async function inspectPiHarnessEnvironment(cwd = process.cwd(), home = getHome()) {
  const [pi, bundled, installed, piSubagents, rawPiSubagentsActivation] = await Promise.all([
    detectPiCommand(),
    inspectBundledPiAssets(),
    inspectInstalledTakomiPiHarness(home),
    inspectPiSubagentsDependency(home),
    inspectRawPiSubagentsActivation({ cwd, home }),
  ]);
  const project = getProjectPiTargets(cwd);

  return {
    pi,
    bundled,
    installed,
    piSubagents,
    rawPiSubagentsActivation,
    project: {
      targets: project,
      settingsPresent: await fs.pathExists(project.settings),
      routingPolicyPresent: await fs.pathExists(project.routingPolicy),
      profilePresent: await fs.pathExists(project.takomiProfile),
    },
  };
}

export function getSourceCheckoutLaunchArgs(cwd) {
  const packageJson = path.join(cwd, 'package.json');
  const extensionsRoot = path.join(cwd, '.pi', 'extensions');
  const required = [
    path.join(extensionsRoot, 'oauth-router', 'index.ts'),
    path.join(extensionsRoot, 'takomi-runtime', 'index.ts'),
    path.join(extensionsRoot, 'takomi-subagents', 'index.ts'),
    path.join(extensionsRoot, 'takomi-context-manager', 'index.ts'),
    path.join(extensionsRoot, 'notify-sound', 'index.ts'),
    path.join(extensionsRoot, 'antigravity-provider', 'index.ts'),
    path.join(extensionsRoot, 'takomi-vault', 'index.ts'),
    path.join(extensionsRoot, 'takomi-computer-use', 'index.ts'),
  ];
  const promptsRoot = path.join(cwd, '.pi', 'prompts');
  const theme = path.join(cwd, '.pi', 'themes', 'takomi-noir.json');

  let isTakomiSourceCheckout = false;
  try {
    const pkg = fs.readJsonSync(packageJson);
    isTakomiSourceCheckout = pkg?.name === 'takomi'
      && required.every((entry) => fs.existsSync(entry))
      && fs.existsSync(promptsRoot)
      && fs.existsSync(theme);
  } catch {}

  if (!isTakomiSourceCheckout) return [];

  return [
    '--no-extensions',
    ...required.flatMap((entry) => ['--extension', entry]),
    '--no-prompt-templates',
    '--prompt-template', promptsRoot,
    '--no-themes',
    '--theme', theme,
  ];
}

export async function launchTakomiHarness(cwd = process.cwd(), { onNeedsSetup } = {}) {
  const launchArgs = getSourceCheckoutLaunchArgs(cwd);
  const localCli = path.join(cwd, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js');
  const sourceCheckout = launchArgs.length > 0;
  if (sourceCheckout && !fs.existsSync(localCli)) {
    console.error('Local Pi is missing. Run pnpm install in this source checkout first.');
    return 1;
  }

  const [pi, installed] = sourceCheckout
    ? [{ installed: true, path: process.execPath }, null]
    : await Promise.all([
        detectPiCommand({ includeVersion: false }),
        inspectInstalledTakomiPiHarness(),
      ]);

  if (!pi.installed || (!sourceCheckout && installed.extensionNames.length === 0)) {
    const reason = !pi.installed
      ? 'Pi CLI is not installed yet.'
      : 'No Takomi Pi extensions are installed yet.';
    if (onNeedsSetup) {
      const recovered = await onNeedsSetup(reason);
      if (recovered) return launchTakomiHarness(cwd);
      return 1;
    }
    console.log(pc.yellow(`\n${reason}`));
    console.log(pc.white('Run `takomi setup` to install Pi and choose your extensions and skills.'));
    console.log(pc.dim('Non-interactive: takomi setup --pi --skills core --yes\n'));
    return 1;
  }

  const env = {
    ...process.env,
    TAKOMI_HARNESS: '1',
    PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK ?? '1',
    TAKOMI_DELAYED_PI_VERSION_CHECK: process.env.TAKOMI_DELAYED_PI_VERSION_CHECK ?? '1',
  };

  return await new Promise((resolve) => {
    const resolved = sourceCheckout
      ? { command: process.execPath, args: [localCli, ...launchArgs] }
      : resolveCommandForSpawn(pi.path || 'pi', launchArgs);
    const child = spawn(resolved.command, resolved.args, {
      cwd,
      stdio: 'inherit',
      env,
      windowsVerbatimArguments: resolved.windowsVerbatimArguments,
      shell: false,
      windowsHide: false,
    });

    child.on('close', (code) => resolve(code ?? 0));
    child.on('error', () => resolve(1));
  });
}
