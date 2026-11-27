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

export type AntigravityBinaryKind = "cli" | "legacy";

export interface AntigravityBinaryConfig {
  /** Explicit link to an existing agy CLI or legacy server binary. */
  binaryPath?: string;
  /** Legacy harness helper next to agy_acp_server. Ignored for modern agy CLI binaries. */
  harnessPath?: string;
  /** Override for tests. Defaults to ~/.takomi-code. */
  takomiCodeDir?: string;
  /** Override for tests. Defaults to ~/.t3. */
  t3Dir?: string;
  /** Override for tests. Defaults to ~/.takomi. */
  takomiDir?: string;
  /** Override PATH for tests. Defaults to process.env.PATH. */
  pathEnv?: string;
}

export interface AntigravityBinaryResolution {
  source: AntigravityBinarySource;
  kind?: AntigravityBinaryKind;
  executablePath?: string;
  harnessPath?: string;
  version?: string;
  detail: string;
}

/** `agy acp` 1.5.1+ opens all account models to every ACP client; older builds allowlisted editors. */
export const OPEN_MODEL_ACCESS_RELEASE = [1, 5, 1] as const;

export function parseAntigravityVersion(version: string | null | undefined): readonly [number, number, number] | undefined {
  const match = /^(?:v|agy_acp_server_)?(\d+)\.(\d+)\.(\d+)/.exec(version?.trim() ?? "");
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareAntigravityVersions(
  left: readonly [number, number, number],
  right: readonly [number, number, number],
): number {
  for (let i = 0; i < 3; i++) {
    const diff = left[i] - right[i];
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isCompatibleAntigravityVersion(version: string | null | undefined): boolean {
  const parsed = parseAntigravityVersion(version);
  return parsed === undefined || compareAntigravityVersions(parsed, OPEN_MODEL_ACCESS_RELEASE) >= 0;
}

export function isAntigravityCliName(candidate: string): boolean {
  const base = candidate.split(/[\\/]/u).at(-1) ?? "";
  return /^(?:agy|antigravity)(?:\.(?:exe|cmd|bat))?$/iu.test(base);
}

/** Modern single-binary Antigravity CLI executable names (`agy acp`). */
export function cliExecutableNames(platform: NodeJS.Platform = process.platform): string[] {
  return platform === "win32"
    ? ["agy.exe", "antigravity.exe", "agy.cmd", "agy.bat"]
    : ["antigravity", "agy"];
}

/** Legacy 2-binary ACP server names (retained only for backwards-compatible fallback). */
export function executableNames(platform: NodeJS.Platform = process.platform): {
  executable: string;
  harness: string;
} {
  return platform === "win32"
    ? { executable: "agy_acp_server.exe", harness: "localharness_external.exe" }
    : { executable: "agy_acp_server.par", harness: "localharness_external" };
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

interface ManagedRecord {
  version?: string;
  executable?: { name?: string; bytes?: number };
}

interface ManagedResolved {
  kind: AntigravityBinaryKind;
  executablePath: string;
  harnessPath?: string;
  version?: string;
}

/**
 * Resolve a versioned managed install directory laid out like T3 / Takomi Code:
 *   <root>/active.json -> { releaseId }
 *   <root>/versions/<releaseId>/.install-complete.json -> { version, executable?: { name } }
 *
 * Supports both modern single-binary CLI installs (`agy.exe` / `antigravity`)
 * and legacy two-binary installs (`agy_acp_server.*` + `localharness_external*`).
 */
function resolveManagedDir(
  managedDir: string,
  platform: NodeJS.Platform = process.platform,
): ManagedResolved | undefined {
  const active = readJsonFile<{ releaseId?: string }>(path.join(managedDir, "active.json"));
  if (!active?.releaseId) return undefined;
  const versionDir = path.join(managedDir, "versions", active.releaseId);
  const record = readJsonFile<ManagedRecord>(path.join(versionDir, ".install-complete.json"));

  // 1. Modern CLI binary named in .install-complete.json (or standard CLI filename).
  const recordedName = record?.executable?.name?.trim();
  const cliCandidates = [
    ...(recordedName && isAntigravityCliName(recordedName) ? [recordedName] : []),
    ...cliExecutableNames(platform),
  ];
  for (const name of cliCandidates) {
    const candidate = path.join(versionDir, name);
    if (fileExists(candidate)) {
      return {
        kind: "cli",
        executablePath: candidate,
        ...(record?.version ? { version: record.version } : {}),
      };
    }
  }

  // 2. Legacy 2-binary pair fallback.
  const legacyNames = executableNames(platform);
  const executablePath = path.join(versionDir, legacyNames.executable);
  const harnessPath = path.join(versionDir, legacyNames.harness);
  if (fileExists(executablePath) && fileExists(harnessPath)) {
    return {
      kind: "legacy",
      executablePath,
      harnessPath,
      ...(record?.version ? { version: record.version } : {}),
    };
  }
  return undefined;
}

function platformArchDir(platform: NodeJS.Platform, arch: string): string {
  return `${platform}-${arch}`;
}

function findOnPath(
  candidateNames: string[],
  pathEnv: string,
): string | undefined {
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of candidateNames) {
      const candidate = path.join(dir, name);
      if (fileExists(candidate)) return candidate;
    }
  }
  return undefined;
}

/**
 * Resolution order:
 *   1. Explicit link (binaryPath / ANTIGRAVITY_ACP_BIN) — supports both modern
 *      `agy`/`antigravity` CLI and legacy `agy_acp_server` + harness
 *   2. Modern CLI (`agy` / `antigravity`, single binary) across:
 *      a. Takomi Code managed (~/.takomi-code/tools/antigravity-acp/...)
 *      b. T3 Code managed (~/.t3/tools/antigravity-acp/...)
 *      c. PATH (`agy` / `antigravity`)
 *      d. Takomi managed (~/.takomi/tools/antigravity-acp/...)
 *   3. Legacy fallback (`agy_acp_server` + `localharness_external`) if no modern
 *      CLI binary is installed anywhere.
 *
 * Takomi never installs into ~/.gemini — that tree is Google-owned mutable state.
 */
export function resolveAntigravityBinary(
  config: AntigravityBinaryConfig = {},
): AntigravityBinaryResolution {
  const platform = process.platform;
  const legacyNames = executableNames(platform);
  const envBin = process.env.ANTIGRAVITY_ACP_BIN?.trim();
  const envHarness = process.env.ANTIGRAVITY_ACP_HARNESS?.trim();
  const binaryPath = config.binaryPath?.trim() || envBin || undefined;
  const harnessOpt = config.harnessPath?.trim() || envHarness || undefined;

  // 1. Explicit link.
  if (binaryPath) {
    if (!fileExists(binaryPath)) {
      return {
        source: "missing",
        detail: `Linked Antigravity binary not found: ${binaryPath}`,
      };
    }
    if (isAntigravityCliName(binaryPath)) {
      return {
        source: "linked",
        kind: "cli",
        executablePath: binaryPath,
        detail: `Using linked Antigravity CLI: ${binaryPath}`,
      };
    }
    const dir = path.dirname(binaryPath);
    const harnessPath = harnessOpt ?? path.join(dir, legacyNames.harness);
    if (!fileExists(harnessPath)) {
      return {
        source: "missing",
        detail: `Linked legacy server found but harness helper missing: ${harnessPath} (set harnessPath explicitly, or link the modern agy CLI instead)`,
      };
    }
    return {
      source: "linked",
      kind: "legacy",
      executablePath: binaryPath,
      harnessPath,
      detail: `Using linked legacy Antigravity server: ${binaryPath}`,
    };
  }

  const home = os.homedir();
  const archDir = platformArchDir(platform, process.arch);
  const takomiCodeDir = config.takomiCodeDir ?? path.join(home, ".takomi-code");
  const t3Dir = config.t3Dir ?? path.join(home, ".t3");
  const takomiDir = config.takomiDir ?? path.join(home, ".takomi");
  const pathEnv = config.pathEnv ?? process.env.PATH ?? "";

  let incompatibleCliFallback: AntigravityBinaryResolution | undefined;
  let legacyFallback: AntigravityBinaryResolution | undefined;
  const considerManaged = (
    dir: string,
    source: "takomi-code-managed" | "t3-managed" | "takomi-managed",
    label: string,
  ): AntigravityBinaryResolution | undefined => {
    const resolved = resolveManagedDir(
      path.join(dir, "tools", "antigravity-acp", archDir),
      platform,
    );
    if (!resolved) return undefined;
    const result: AntigravityBinaryResolution = {
      source,
      kind: resolved.kind,
      executablePath: resolved.executablePath,
      ...(resolved.harnessPath ? { harnessPath: resolved.harnessPath } : {}),
      ...(resolved.version ? { version: resolved.version } : {}),
      detail: `Using ${label} Antigravity ${resolved.kind === "cli" ? "CLI" : "legacy runtime"}: ${resolved.executablePath}`,
    };
    if (resolved.kind === "cli") {
      // Do not let an outdated < 1.5.1 managed CLI shadow a compatible PATH or later managed CLI.
      if (resolved.version && !isCompatibleAntigravityVersion(resolved.version)) {
        if (!incompatibleCliFallback) incompatibleCliFallback = result;
        return undefined;
      }
      return result;
    }
    if (!legacyFallback) legacyFallback = result;
    return undefined;
  };

  // 2a. Takomi Code managed CLI (read-only reuse).
  const takomiCode = considerManaged(takomiCodeDir, "takomi-code-managed", "Takomi Code-managed");
  if (takomiCode) return takomiCode;

  // 2b. T3 Code managed CLI (read-only reuse).
  const t3 = considerManaged(t3Dir, "t3-managed", "T3-managed");
  if (t3) return t3;

  // 2c. Modern `agy` / `antigravity` CLI on PATH.
  const cliOnPath = findOnPath(cliExecutableNames(platform), pathEnv);
  if (cliOnPath) {
    return {
      source: "path",
      kind: "cli",
      executablePath: cliOnPath,
      detail: `Using Antigravity CLI from PATH: ${cliOnPath}`,
    };
  }

  // 2d. Takomi managed CLI.
  const takomi = considerManaged(takomiDir, "takomi-managed", "Takomi-managed");
  if (takomi) return takomi;

  // 3. Incompatible CLI or legacy fallback if no compatible modern CLI exists.
  if (incompatibleCliFallback) return incompatibleCliFallback;
  if (legacyFallback) return legacyFallback;

  const legacyOnPath = findOnPath([legacyNames.executable], pathEnv);
  if (legacyOnPath) {
    const dir = path.dirname(legacyOnPath);
    const harnessPath = path.join(dir, legacyNames.harness);
    if (fileExists(harnessPath)) {
      return {
        source: "path",
        kind: "legacy",
        executablePath: legacyOnPath,
        harnessPath,
        detail: `Using legacy Antigravity server from PATH: ${legacyOnPath}`,
      };
    }
  }

  return {
    source: "missing",
    detail:
      "No Antigravity CLI found. Install Antigravity CLI 1.5.1+ (`agy` on PATH), " +
      "link a binary via binaryPath (or ANTIGRAVITY_ACP_BIN), " +
      `or install via Takomi Code / T3 Code (${path.join(t3Dir, "tools", "antigravity-acp")}).`,
  };
}

/** Takomi-managed install root (mirrors T3 / Takomi Code layout). */
export function takomiManagedDir(takomiDir?: string): string {
  const home = takomiDir ?? path.join(os.homedir(), ".takomi");
  return path.join(
    home,
    "tools",
    "antigravity-acp",
    platformArchDir(process.platform, process.arch),
  );
}
