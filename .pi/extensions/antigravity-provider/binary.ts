import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type AntigravityBinarySource =
  | "linked"
  | "takomi-code-managed"
  | "t3-managed"
  | "path"
  | "takomi-managed"
  | "missing";

export interface AntigravityBinaryConfig {
  /** Explicit link to an existing server, e.g. the Takomi Code or T3-managed exe. */
  binaryPath?: string;
  /** Harness helper next to a legacy server. Defaults to the sibling file. */
  harnessPath?: string;
  /** Override for tests. Defaults to ~/.takomi-code. */
  takomiCodeDir?: string;
  /** Override for tests. Defaults to ~/.t3. */
  t3Dir?: string;
  /** Override for tests. Defaults to ~/.takomi. */
  takomiDir?: string;
}

export interface AntigravityBinaryResolution {
  source: AntigravityBinarySource;
  executablePath?: string;
  harnessPath?: string;
  args?: string[];
  version?: string;
  detail: string;
}

export function executableNames(platform: NodeJS.Platform = process.platform): {
  cli: string;
  executable: string;
  harness: string;
} {
  return platform === "win32"
    ? {
        cli: "agy.exe",
        executable: "agy_acp_server.exe",
        harness: "localharness_external.exe",
      }
    : {
        cli: "agy",
        executable: "agy_acp_server.par",
        harness: "localharness_external",
      };
}

export function isLegacyServerBinary(executablePath: string): boolean {
  const base = path.basename(executablePath).toLowerCase();
  return base === "agy_acp_server.exe" || base === "agy_acp_server.par";
}

export function acpArgsForBinary(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (isLegacyServerBinary(executablePath)) {
    return platform === "linux" ? ["--uid="] : [];
  }
  return ["acp"];
}

function fileExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function readJsonFile<T>(p: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8")) as T;
  } catch {
    return undefined;
  }
}

interface InstallCompleteRecord {
  version?: string;
  executable?: { name?: string };
}

/**
 * Resolve a versioned install dir laid out like Takomi Code / T3:
 *   <root>/active.json -> { releaseId }
 *   <root>/versions/<releaseId>/{agy.* | agy_acp_server.* + localharness_external*}
 *   <root>/versions/<releaseId>/.install-complete.json -> { version, executable?: { name } }
 */
function resolveManagedDir(
  managedDir: string,
  names: { cli: string; executable: string; harness: string },
): Pick<AntigravityBinaryResolution, "executablePath" | "harnessPath" | "args" | "version"> | undefined {
  const active = readJsonFile<{ releaseId?: string }>(path.join(managedDir, "active.json"));
  if (!active?.releaseId) return undefined;
  const versionDir = path.join(managedDir, "versions", active.releaseId);
  const record = readJsonFile<InstallCompleteRecord>(path.join(versionDir, ".install-complete.json"));

  const candidates: string[] = [];
  const manifestName = record?.executable?.name?.trim();
  if (manifestName && path.basename(manifestName) === manifestName) {
    candidates.push(manifestName);
  }
  if (!candidates.includes(names.cli)) candidates.push(names.cli);
  if (!candidates.includes(names.executable)) candidates.push(names.executable);

  for (const name of candidates) {
    const executablePath = path.join(versionDir, name);
    if (!fileExists(executablePath)) continue;
    if (isLegacyServerBinary(executablePath)) {
      const harnessPath = path.join(versionDir, names.harness);
      if (!fileExists(harnessPath)) continue;
      return {
        executablePath,
        harnessPath,
        args: acpArgsForBinary(executablePath),
        version: record?.version,
      };
    }
    return {
      executablePath,
      args: acpArgsForBinary(executablePath),
      version: record?.version,
    };
  }
  return undefined;
}

function platformArchDir(platform: NodeJS.Platform, arch: string): string {
  return `${platform}-${arch}`;
}

function findOnPath(
  names: { cli: string; executable: string; harness: string },
): { executablePath: string; harnessPath?: string } | undefined {
  const pathEnv = process.env.PATH ?? "";
  for (const target of [names.cli, names.executable]) {
    for (const dir of pathEnv.split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, target);
      if (!fileExists(candidate)) continue;
      if (isLegacyServerBinary(candidate)) {
        const harnessPath = path.join(dir, names.harness);
        if (!fileExists(harnessPath)) continue;
        return { executablePath: candidate, harnessPath };
      }
      return { executablePath: candidate };
    }
  }
  return undefined;
}

/**
 * Resolution order:
 *   1. explicit link (binaryPath / ANTIGRAVITY_ACP_BIN) — user-owned server
 *   2. Takomi Code-managed runtime (~/.takomi-code/tools/antigravity-acp/...) — read-only reuse
 *   3. T3-managed runtime (~/.t3/tools/antigravity-acp/...) — read-only reuse
 *   4. PATH lookup (agy / agy_acp_server)
 *   5. Takomi-managed fallback (~/.takomi/tools/antigravity-acp/...)
 *
 * Binary location and auth profile are independent: reusing a binary does
 * not reuse its owner's credentials. Auth reuse is a GEMINI_HOME decision,
 * handled where the ACP process is spawned, not here.
 *
 * Takomi never installs into ~/.gemini — that tree is Google-owned mutable
 * state (CLI/IDE/browser profiles, oauth tokens). Versioned artifacts belong
 * in a tool dir with an active.json pointer, mirroring Takomi Code / T3.
 */
export function resolveAntigravityBinary(
  config: AntigravityBinaryConfig = {},
): AntigravityBinaryResolution {
  const names = executableNames();
  const envBin = process.env.ANTIGRAVITY_ACP_BIN?.trim();
  const envHarness = process.env.ANTIGRAVITY_ACP_HARNESS?.trim();
  const binaryPath = config.binaryPath?.trim() || envBin || undefined;
  const harnessOpt = config.harnessPath?.trim() || envHarness || undefined;

  // 1. Explicit link.
  if (binaryPath) {
    if (!fileExists(binaryPath)) {
      return {
        source: "missing",
        detail: `Linked Antigravity server not found: ${binaryPath}`,
      };
    }
    const args = acpArgsForBinary(binaryPath);
    if (isLegacyServerBinary(binaryPath)) {
      const dir = path.dirname(binaryPath);
      const harnessPath = harnessOpt ?? path.join(dir, names.harness);
      if (!fileExists(harnessPath)) {
        return {
          source: "missing",
          detail: `Linked server found but harness helper missing: ${harnessPath} (set harnessPath explicitly if it lives elsewhere)`,
        };
      }
      return {
        source: "linked",
        executablePath: binaryPath,
        harnessPath,
        args,
        detail: `Using linked Antigravity server: ${binaryPath}`,
      };
    }
    if (harnessOpt && !fileExists(harnessOpt)) {
      return {
        source: "missing",
        detail: `Linked server found but configured harness helper missing: ${harnessOpt}`,
      };
    }
    return {
      source: "linked",
      executablePath: binaryPath,
      ...(harnessOpt ? { harnessPath: harnessOpt } : {}),
      args,
      detail: `Using linked Antigravity server: ${binaryPath}`,
    };
  }

  const home = os.homedir();
  const platformArch = platformArchDir(process.platform, process.arch);

  // 2. Takomi Code-managed runtime, read-only reuse.
  const takomiCodeDir = config.takomiCodeDir ?? path.join(home, ".takomi-code");
  const takomiCodeManaged = resolveManagedDir(
    path.join(takomiCodeDir, "tools", "antigravity-acp", platformArch),
    names,
  );
  if (takomiCodeManaged?.executablePath) {
    return {
      source: "takomi-code-managed",
      ...takomiCodeManaged,
      detail: `Reusing Takomi Code-managed Antigravity runtime: ${takomiCodeManaged.executablePath}`,
    };
  }

  // 3. T3-managed runtime, read-only reuse (T3 owns updates/removal).
  const t3Dir = config.t3Dir ?? path.join(home, ".t3");
  const t3Managed = resolveManagedDir(
    path.join(t3Dir, "tools", "antigravity-acp", platformArch),
    names,
  );
  if (t3Managed?.executablePath) {
    return {
      source: "t3-managed",
      ...t3Managed,
      detail: `Reusing T3-managed Antigravity runtime: ${t3Managed.executablePath}`,
    };
  }

  // 4. PATH.
  const onPath = findOnPath(names);
  if (onPath) {
    return {
      source: "path",
      executablePath: onPath.executablePath,
      ...(onPath.harnessPath ? { harnessPath: onPath.harnessPath } : {}),
      args: acpArgsForBinary(onPath.executablePath),
      detail: `Using Antigravity server from PATH: ${onPath.executablePath}`,
    };
  }

  // 5. Takomi-managed fallback (installed on demand, never in ~/.gemini).
  const takomiDir = config.takomiDir ?? path.join(home, ".takomi");
  const takomiManaged = resolveManagedDir(
    path.join(takomiDir, "tools", "antigravity-acp", platformArch),
    names,
  );
  if (takomiManaged?.executablePath) {
    return {
      source: "takomi-managed",
      ...takomiManaged,
      detail: `Using Takomi-managed Antigravity runtime: ${takomiManaged.executablePath}`,
    };
  }

  return {
    source: "missing",
    detail:
      "No Antigravity server found. Link one via binaryPath (or ANTIGRAVITY_ACP_BIN), " +
      `reuse the managed runtime at ${path.join(takomiCodeDir, "tools", "antigravity-acp")} or ${path.join(t3Dir, "tools", "antigravity-acp")}, ` +
      `or install into ${path.join(takomiDir, "tools", "antigravity-acp")} from the ACP registry.`,
  };
}

/** Takomi-managed install root for a future download (mirrors Takomi Code / T3 layout). */
export function takomiManagedDir(takomiDir?: string): string {
  const home = takomiDir ?? path.join(os.homedir(), ".takomi");
  return path.join(
    home,
    "tools",
    "antigravity-acp",
    platformArchDir(process.platform, process.arch),
  );
}
