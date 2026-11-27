import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import https from 'https';
import { spawnSync } from 'child_process';
import pc from 'picocolors';
import { PATHS } from './utils.js';
import { getTakomiHome } from './state.js';

const CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const REGISTRY_URL = 'https://registry.npmjs.org/takomi/latest';

function getCachePath() {
  return path.join(getTakomiHome(), 'update-check.json');
}

function parseVersion(version = '') {
  const [core] = String(version).replace(/^v/, '').split('-');
  return core.split('.').map((part) => Number.parseInt(part, 10) || 0);
}

export function isNewerVersion(latest, current) {
  const a = parseVersion(latest);
  const b = parseVersion(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const left = a[i] || 0;
    const right = b[i] || 0;
    if (left > right) return true;
    if (left < right) return false;
  }
  return false;
}

export function detectPackageManager(packageRoot = PATHS.root) {
  const normalized = path.resolve(packageRoot).replace(/\\/g, '/').toLowerCase();
  if (normalized.includes('/.bun/') || normalized.includes('/bun/install/global')) return 'bun';
  if (normalized.includes('/pnpm/') || normalized.includes('/.pnpm/') || normalized.includes('/pnpm-global/')) return 'pnpm';
  return 'npm';
}

function runPackageManager(pm, args, { inherit = false } = {}) {
  const isWin = process.platform === 'win32';
  const stdio = inherit ? 'inherit' : 'pipe';
  if (isWin && pm !== 'bun') {
    return spawnSync('cmd.exe', ['/d', '/s', '/c', `${pm}.cmd`, ...args], { stdio, encoding: 'utf8' });
  }
  return spawnSync(pm, args, { stdio, encoding: 'utf8' });
}

function fetchLatestPackageInfo(timeoutMs = 2500) {
  return new Promise((resolve) => {
    const req = https.get(REGISTRY_URL, {
      headers: {
        accept: 'application/json',
        'user-agent': 'takomi-update-check',
      },
      timeout: timeoutMs,
    }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        if (res.statusCode && res.statusCode >= 400) return resolve(null);
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
  });
}

async function readCache() {
  try {
    return await fs.readJson(getCachePath());
  } catch {
    return null;
  }
}

async function writeCache(cache) {
  try {
    const cachePath = getCachePath();
    await fs.ensureDir(path.dirname(cachePath));
    await fs.writeJson(cachePath, cache, { spaces: 2 });
  } catch {
    // Update checks must never block normal Takomi startup.
  }
}

export async function getLatestTakomiVersion({ currentVersion, force = false } = {}) {
  const now = Date.now();
  const cache = await readCache();
  if (!force && cache?.checkedAt && cache.latestVersion && now - cache.checkedAt < CHECK_INTERVAL_MS) {
    return {
      ...cache,
      currentVersion,
      updateAvailable: Boolean(currentVersion && isNewerVersion(cache.latestVersion, currentVersion)),
    };
  }

  const info = await fetchLatestPackageInfo();
  const latestVersion = typeof info?.version === 'string' ? info.version : null;
  const next = {
    checkedAt: now,
    currentVersion,
    latestVersion,
    updateAvailable: Boolean(latestVersion && currentVersion && isNewerVersion(latestVersion, currentVersion)),
  };
  await writeCache(next);
  return next;
}

export function notifyIfTakomiUpdateAvailable(currentVersion) {
  if (process.env.TAKOMI_NO_UPDATE_CHECK === '1') return;

  setTimeout(() => {
    getLatestTakomiVersion({ currentVersion })
      .then((result) => {
        if (!result?.updateAvailable) return;
        console.log(pc.yellow(`\nTakomi ${result.latestVersion} is available (installed: ${currentVersion}).`));
        console.log(pc.dim('  Run: takomi refresh'));
        console.log(pc.dim('  Disable this check with TAKOMI_NO_UPDATE_CHECK=1.\n'));
      })
      .catch(() => {});
  }, 0).unref?.();
}

export async function printTakomiUpdateStatus(currentVersion) {
  const result = await getLatestTakomiVersion({ currentVersion, force: true });
  if (!result?.latestVersion) {
    console.log(pc.yellow('Could not check the npm registry for Takomi updates.'));
    return;
  }
  if (result.updateAvailable) {
    console.log(pc.yellow(`Takomi ${result.latestVersion} is available (installed: ${currentVersion}).`));
    console.log(pc.dim('Run: takomi refresh'));
    return;
  }
  console.log(pc.green(`Takomi is up to date (${currentVersion}).`));
}

export function upgradeTakomiPackage({ packageManager, quiet = false } = {}) {
  const pm = packageManager || detectPackageManager();
  if (!quiet) console.log(pc.cyan(`Updating Takomi via ${pm}...\n`));

  const args = pm === 'npm'
    ? ['install', '-g', 'takomi@latest']
    : ['add', '-g', 'takomi@latest'];

  const result = runPackageManager(pm, args, { inherit: !quiet });
  if (result.status === 0) {
    if (!quiet) console.log(pc.green('\nTakomi updated.'));
    return 0;
  }

  const manualCmd = pm === 'npm' ? 'npm install -g takomi@latest' : `${pm} add -g takomi@latest`;
  if (!quiet) console.log(pc.red(`\nTakomi update failed. Try manually: ${manualCmd}`));
  return result.status || 1;
}

function resolveGlobalNodeModulesRoot(pm) {
  if (pm === 'bun') {
    return path.join(process.env.BUN_INSTALL || path.join(os.homedir(), '.bun'), 'install', 'global', 'node_modules');
  }
  const rootArgs = pm === 'pnpm' ? ['root', '-g'] : ['root', '-g'];
  const rootResult = runPackageManager(pm, rootArgs);
  if (rootResult.status === 0 && rootResult.stdout?.trim()) {
    return rootResult.stdout.trim();
  }
  return null;
}

export function runUpdatedTakomi(target, globalRoot, { packageManager, extraArgs = [], json = false } = {}) {
  const pm = packageManager || detectPackageManager();
  const reportError = (message) => {
    if (json) console.log(JSON.stringify({ ok: false, target, error: message }, null, 2));
    else console.error(pc.red(message));
    return 1;
  };

  if (!globalRoot) {
    globalRoot = resolveGlobalNodeModulesRoot(pm);
    if (!globalRoot) {
      return reportError(`Could not locate the updated global Takomi package (${pm}). Run \`takomi refresh --no-cli\` after confirming the installation.`);
    }
  }

  const bin = path.join(globalRoot, 'takomi', 'bin', 'takomi.js');
  let isFile = false;
  try {
    isFile = fs.statSync(bin).isFile();
  } catch {}
  if (!isFile) {
    return reportError(`Updated Takomi CLI not found at ${bin}. Stopping before installing stale skills.`);
  }

  if (json) {
    const result = spawnSync(process.execPath, [bin, '__refresh-installed', target, ...extraArgs], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    if (result.error) return reportError(`Could not start updated Takomi: ${result.error.message}`);
    const out = (result.stdout || '').trim();
    if (out) {
      try {
        JSON.parse(out);
        process.stdout.write(result.stdout);
        return result.status ?? 1;
      } catch {
        // Non-JSON child stdout (e.g. crash banner): fall through to structured JSON error.
      }
    }
    if ((result.status ?? 1) !== 0) {
      const detail = [result.stderr, out].filter(Boolean).join('\n').trim();
      return reportError(detail || `Updated Takomi exited with status ${result.status ?? 1}.`);
    }
    return reportError('Updated Takomi did not produce JSON output.');
  }

  const result = spawnSync(process.execPath, [bin, '__refresh-installed', target, ...extraArgs], { stdio: 'inherit' });
  if (result.error) return reportError(`Could not start updated Takomi: ${result.error.message}`);
  return result.status ?? 1;
}
