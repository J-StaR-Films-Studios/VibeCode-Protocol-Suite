import { spawn } from 'node:child_process';
import path from 'node:path';
import { applySyncBundle, decodeSyncBundle } from './sync-bundle.js';
import { findPeer, readSyncConfig, writeSyncConfig } from './sync-config.js';
import { readState, withStateLock, writeState } from './state.js';

export function runProcess(command, args, { timeoutMs, stdin } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      resolve({ code: null, stdout: '', stderr: '', error, timedOut: false });
      return;
    }
    let stdout = '';
    let stderr = '';
    let error = null;
    let timedOut = false;
    const timer = timeoutMs > 0 ? setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    }, timeoutMs) : null;
    child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });
    child.on('error', (cause) => { error = cause; });
    child.stdin.on('error', (cause) => {
      if (cause.code !== 'EPIPE') error ??= cause;
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, error, timedOut });
    });
    child.stdin.end(stdin);
  });
}

export default runProcess;

export const WINDOWS_OPENSSH_SETUP_SNIPPET = `Add-WindowsCapability -Online -Name OpenSSH.Server~~~~0.0.1.0
Start-Service sshd
Set-Service -Name sshd -StartupType Automatic
# Add your Linux or macOS public key to the Windows SSH account's authorized_keys file.`;

const SSH_OPTIONS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'StrictHostKeyChecking=accept-new'];

export function normalizePeerOs(value) {
  const os = value?.trim().toLowerCase();
  if (os === 'darwin' || os === 'mac os x') return 'macos';
  if (os === 'win32') return 'windows';
  return os || null;
}

function tailscalePeer(node, fallbackId) {
  if (!node) return null;
  const { ID, HostName: hostName = '', DNSName = '', TailscaleIPs: ips = [], OS, Online } = node;
  const dnsName = DNSName.replace(/\.$/, '');
  const host = dnsName || hostName || ips[0];
  if (!host) return null;
  return { id: ID || fallbackId || host, name: hostName || dnsName || host, host, hostName, dnsName: DNSName, ips, os: normalizePeerOs(OS), online: Boolean(Online) };
}

export async function discoverTailscalePeers({ runProcess: run = runProcess, includeMobile = false } = {}) {
  try {
    const proc = await run('tailscale', ['status', '--json'], { timeoutMs: 5000 });
    if (!processSucceeded(proc)) throw new Error(processError(proc, 'tailscale status'));
    const status = JSON.parse(proc.stdout);
    if (status.BackendState && status.BackendState !== 'Running') {
      throw new Error(`Tailscale is not running (${status.BackendState}).`);
    }
    const peers = Object.entries(status.Peer || {})
      .map(([id, node]) => tailscalePeer(node, id))
      .filter((peer) => peer && (includeMobile || !['ios', 'android'].includes(peer.os)))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
    return { available: true, error: null, self: tailscalePeer(status.Self), peers };
  } catch (error) {
    return { available: false, error: error.message, self: null, peers: [] };
  }
}

export function buildSshTarget(peer) {
  // Only accept hostnames and IP literals, not SSH options or destination URLs.
  const host = peer.host?.replace(/^\[([a-f0-9:.%\w-]+)\]$/i, '$1');
  if (!host || !/^[a-z0-9_:][a-z0-9_.:%-]*$/i.test(host)) throw new Error(`Invalid SSH host: ${peer.host}`);
  if (peer.user && !/^[a-z0-9_][a-z0-9_.@-]*$/i.test(peer.user)) throw new Error(`Invalid SSH user: ${peer.user}`);
  return peer.user ? `${peer.user}@${host}` : host;
}

export function shellQuotePosix(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

function shellQuotePowerShell(value) {
  return `'${String(value).replace(/[\u2018-\u201b']/g, (char) => char + char)}'`;
}

function quoteWindowsArgument(value) {
  return `"${String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/g, '$&$&')}"`;
}

function windowsCommand(script) {
  // The encoded argument survives either cmd.exe or PowerShell as the SSH default shell.
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(script, 'utf16le').toString('base64')}`;
}

export function buildRemoteTakomiCommand(peer, subArgs) {
  const executable = peer.remoteTakomiPath || 'takomi';
  if (peer.os === 'windows') {
    const isJs = /\.js$/i.test(executable);
    const args = isJs ? [executable, ...subArgs] : subArgs;
    const argumentString = args.map(quoteWindowsArgument).join(' ');
    return windowsCommand(`$ErrorActionPreference = 'Stop'
$command = Get-Command -Name ${shellQuotePowerShell(isJs ? 'node.exe' : executable)} -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1
if (!$command) { [Console]::Error.WriteLine('Takomi command not found'); exit 127 }
if ($command.Source -match '\\.(exe|com)$') {
  $start = New-Object System.Diagnostics.ProcessStartInfo
  $start.FileName = $command.Source
  $start.Arguments = ${shellQuotePowerShell(argumentString)}
  $start.UseShellExecute = $false
  $process = [System.Diagnostics.Process]::Start($start)
  $process.WaitForExit()
  exit $process.ExitCode
}
$arguments = @(${args.map(shellQuotePowerShell).join(', ')})
if ($command.Source -match '\\.(cmd|bat)$' -and ($command.Source -match '[%!^]' -or $arguments -match '["%!^&|<>()\\r\\n]')) {
  [Console]::Error.WriteLine('Unsupported characters in a Windows batch command. Use the Takomi .js path instead.'); exit 1
}
& $command.Source @arguments
exit $LASTEXITCODE`);
  }
  const binDir = peer.remoteBinDir?.replace(/[\\"$`]/g, '\\$&');
  const prefix = binDir ? `PATH="${binDir}:$PATH" ` : '';
  return prefix + [executable, ...subArgs].map(shellQuotePosix).join(' ');
}

const POSIX_PROBE = `
takomi_path=$(command -v takomi 2>/dev/null || true)
if [ -z "$takomi_path" ]; then
  newest=$(
    for bin in "$HOME"/.nvm/versions/node/*/bin; do
      [ -x "$bin/takomi" ] || continue
      version=\${bin%/bin}
      printf '%s\\n' "\${version##*/}"
    done | sort -t . -k1.2,1n -k2,2n -k3,3n | tail -n 1
  )
  for candidate in "\${newest:+$HOME/.nvm/versions/node/$newest/bin/takomi}" \\
    "$HOME/.local/share/pnpm/takomi" "$HOME/.volta/bin/takomi" /opt/homebrew/bin/takomi \\
    /usr/local/bin/takomi "$HOME/.bun/bin/takomi" "$HOME/.npm-global/bin/takomi"; do
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then takomi_path=$candidate; break; fi
  done
fi
node_path=$(command -v node 2>/dev/null || true)
if [ -z "$node_path" ]; then
  newest_node=$(
    for bin in "$HOME"/.nvm/versions/node/*/bin; do
      [ -x "$bin/node" ] || continue
      version=\${bin%/bin}
      printf '%s\\n' "\${version##*/}"
    done | sort -t . -k1.2,1n -k2,2n -k3,3n | tail -n 1
  )
  for candidate in "\${newest_node:+$HOME/.nvm/versions/node/$newest_node/bin/node}" \\
    "$HOME/.volta/bin/node" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -f "$candidate" ] && [ -x "$candidate" ]; then node_path=$candidate; break; fi
  done
fi
bin_dir=
case "$takomi_path" in */*) bin_dir=\${takomi_path%/*};; esac
node_dir=
case "$node_path" in */*) node_dir=\${node_path%/*};; esac
if [ -n "$node_dir" ] && [ "$node_dir" != "$bin_dir" ]; then
  bin_dir=\${bin_dir:+$bin_dir:}$node_dir
fi
printf 'TAKOMI_PATH=%s\\nTAKOMI_BIN_DIR=%s\\nTAKOMI_OS=%s\\n' "$takomi_path" "$bin_dir" "$(uname -s)"
`;

const WINDOWS_PROBE = String.raw`
$takomi = where.exe takomi 2>$null | Where-Object { $_ -match '\.(exe|com|cmd|bat|ps1|js)$' } | Select-Object -First 1
if (!$takomi) {
  $takomi = Get-Command takomi -CommandType Application,ExternalScript -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
}
if (!$takomi) {
  $takomi = @("$env:APPDATA\npm\takomi.cmd", "$env:LOCALAPPDATA\pnpm\takomi.cmd") |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}
Write-Output "TAKOMI_PATH=$takomi"
if ($takomi) { Write-Output "TAKOMI_BIN_DIR=$(Split-Path -LiteralPath $takomi)" }
Write-Output 'TAKOMI_OS=windows'
exit 0
`;

function processSucceeded(proc) {
  return proc.code === 0 && !proc.error && !proc.timedOut;
}

function processError(proc, label) {
  if (proc.timedOut) return `${label} timed out.`;
  return proc.stderr?.trim() || proc.error?.message || `${label} exited with code ${proc.code}.`;
}

function peerOffline(proc) {
  return Boolean(proc.timedOut || (proc.code === 255 || proc.error) && /connection (?:refused|timed out|reset|closed)|unreachable|no route to host|could not resolve|connection timeout|offline|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH/i.test(`${proc.stderr || ''} ${proc.error?.message || ''} ${proc.error?.code || ''}`));
}

async function runSsh(peer, command, run, options) {
  try {
    return await run('ssh', [...SSH_OPTIONS, '--', buildSshTarget(peer), command], options);
  } catch (error) {
    return { code: null, stdout: '', stderr: '', error, timedOut: false };
  }
}

export async function probeRemotePeer(peer, { runProcess: run = runProcess, timeoutMs = 8000 } = {}) {
  const windows = peer.os === 'windows';
  const command = windows ? windowsCommand(WINDOWS_PROBE) : `sh -lc ${shellQuotePosix(POSIX_PROBE)}`;
  const proc = await runSsh(peer, command, run, { timeoutMs });
  const reachable = processSucceeded(proc);
  const offlineWindows = windows && !reachable && peerOffline(proc);
  const fields = Object.fromEntries((proc.stdout || '').split(/\r?\n/).flatMap((line) => {
    const match = /^(TAKOMI_PATH|TAKOMI_BIN_DIR|TAKOMI_OS)=(.*)$/.exec(line);
    return match ? [[match[1], match[2].trim()]] : [];
  }));
  const remoteTakomiPath = reachable ? fields.TAKOMI_PATH || null : null;
  return {
    reachable, transport: offlineWindows ? 'pull-only' : 'ssh',
    os: windows ? 'windows' : normalizePeerOs(fields.TAKOMI_OS || peer.os),
    remoteTakomiPath,
    remoteBinDir: reachable ? fields.TAKOMI_BIN_DIR || (windows && remoteTakomiPath ? path.win32.dirname(remoteTakomiPath) : null) : null,
    ...(offlineWindows ? { windowsOpenSshHint: WINDOWS_OPENSSH_SETUP_SNIPPET } : {}),
    error: !reachable ? processError(proc, 'SSH probe') : remoteTakomiPath ? null : 'Takomi was not found on the peer.',
  };
}

export async function runRemoteTakomi(peer, subArgs, {
  stdin, timeoutMs = 20000, runProcess: run = runProcess, reProbeOn127 = true, onPeerUpdated,
} = {}) {
  const execute = () => runSsh(peer, buildRemoteTakomiCommand(peer, subArgs), run, { stdin, timeoutMs });
  const proc = await execute();
  if (reProbeOn127 && (proc.code === 127 || (!processSucceeded(proc) && /command not found|not recognized/i.test(proc.stderr || '')))) {
    const probe = await probeRemotePeer(peer, { runProcess: run, timeoutMs: Math.min(timeoutMs, 8000) });
    if (probe.reachable) {
      peer.remoteTakomiPath = probe.remoteTakomiPath;
      peer.remoteBinDir = probe.remoteBinDir;
      await onPeerUpdated?.(peer);
      return execute();
    }
  }
  return proc;
}

export async function pushBundleToPeer(peer, encodedBundle, options = {}) {
  if (peer.transport === 'pull-only') return { ok: false, skipped: true, reason: 'pull-only', peer };
  const args = ['sync', 'receive', '--json'];
  if (options.force) args.push('--force');
  if (options.dryRun) args.push('--dry-run');
  const proc = await runRemoteTakomi(peer, args, { ...options, stdin: encodedBundle });
  let result = null;
  try { result = JSON.parse(proc.stdout); } catch {}
  const ok = processSucceeded(proc) && result?.ok === true;
  return { ok, peer, result, error: ok ? null : result?.error || (processSucceeded(proc)
    ? 'Invalid sync receive response.' : processError(proc, 'Sync receive')), offline: peerOffline(proc) };
}

export async function fetchPeerHead(peer, { timeoutMs = 5000, ...options } = {}) {
  const proc = await runRemoteTakomi(peer, ['sync', 'head', '--json'], { ...options, timeoutMs });
  if (!processSucceeded(proc)) return { ok: false, peer, error: processError(proc, 'Sync head'), offline: peerOffline(proc) };
  try {
    const head = JSON.parse(proc.stdout);
    if (![head?.revision, head?.skillCount, head?.migrationCount].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error('Invalid sync head response.');
    }
    return { ok: true, peer, head };
  } catch (error) {
    return { ok: false, peer, error: error.message, offline: false };
  }
}

export async function pullBundleFromPeer(peer, options = {}) {
  const proc = await runRemoteTakomi(peer, ['sync', 'export'], options);
  if (!processSucceeded(proc)) return { ok: false, peer, error: processError(proc, 'Sync export'), offline: peerOffline(proc) };
  try {
    return { ok: true, peer, bundle: decodeSyncBundle(proc.stdout) };
  } catch (error) {
    return { ok: false, peer, error: `Invalid bundle: ${error.message}`, offline: false };
  }
}

export async function applyPulledBundle(peer, bundle, { version, dryRun = false, force = false } = {}) {
  const apply = async () => {
    const { state } = await readState(version);
    const result = await applySyncBundle(bundle, { state, version, dryRun, force });
    if (!dryRun) {
      await writeState(state, version);
      const config = await readSyncConfig();
      const stored = findPeer(config, peer.id);
      if (stored) {
        stored.remoteTakomiPath = peer.remoteTakomiPath;
        stored.remoteBinDir = peer.remoteBinDir;
        stored.lastError = result.ok ? null : 'Could not sync one or more harnesses.';
        if (result.ok) {
          stored.lastPulledRevision = bundle.revision;
          stored.lastPulledBundleHash = bundle.bundleHash;
          stored.lastSyncAt = new Date().toISOString();
        }
        await writeSyncConfig(config);
      }
    }
    return result;
  };
  return dryRun ? apply() : withStateLock(apply);
}

export async function checkAndCatchUpFromPeers({ version, dryRun = false, force = false, runProcess: run, timeoutMs = 4000 } = {}) {
  const summary = { checked: 0, pulled: [], skippedOffline: [], errors: [] };
  if (process.env.TAKOMI_NO_SYNC_CHECK === '1') return summary;
  let config;
  try {
    config = await readSyncConfig();
  } catch (error) {
    summary.errors.push({ error: error.message });
    return summary;
  }
  if (!config.autoCatchUp) return summary;
  for (const peer of config.peers) {
    if (peer.transport !== 'ssh') continue;
    summary.checked++;
    try {
      const options = { runProcess: run, timeoutMs };
      const response = await fetchPeerHead(peer, options);
      if (!response.ok) {
        (response.offline ? summary.skippedOffline : summary.errors).push({ peer, error: response.error });
        continue;
      }
      const { head } = response;
      if (head.skillCount === 0 && head.migrationCount === 0) continue;
      if (head.revision <= peer.lastPulledRevision && (!head.bundleHash || head.bundleHash === peer.lastPulledBundleHash)) continue;
      const pulled = await pullBundleFromPeer(peer, options);
      if (!pulled.ok) {
        (pulled.offline ? summary.skippedOffline : summary.errors).push({ peer, error: pulled.error });
        continue;
      }
      const result = await applyPulledBundle(peer, pulled.bundle, { version, dryRun, force });
      summary.pulled.push({ peer, result });
      if (!result.ok) summary.errors.push({ peer, error: 'Could not sync one or more harnesses.' });
    } catch (error) {
      summary.errors.push({ peer, error: error.message });
    }
  }
  return summary;
}
