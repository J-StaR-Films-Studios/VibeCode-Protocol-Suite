import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import https from 'https';
import { createWriteStream } from 'fs';
import { spawnSync } from 'child_process';
import { copyOwnedTree, hashPath } from './owned-tree.js';

const DOWNLOAD_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

const STANDARD_SKILL_ROOTS = [
  'skills',
  path.join('.agents', 'skills'),
  path.join('.agent', 'skills'),
  path.join('.claude', 'skills'),
  path.join('assets', '.agent', 'skills'),
];

function isPathInside(parentDir, childPath) {
  const rel = path.relative(path.resolve(parentDir), path.resolve(childPath));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function validateSkillName(name) {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return false;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('\0')) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed);
}

/**
 * Ensures a candidate path inside `repoRoot` does not escape the checkout via
 * `..` segments or symlink traversal.
 */
async function assertContainedInCheckout(repoRoot, candidatePath) {
  const realRoot = await fs.realpath(repoRoot);
  const resolvedCandidate = path.resolve(candidatePath);
  if (!isPathInside(repoRoot, resolvedCandidate)) {
    throw new Error(`Path escapes repository checkout: ${candidatePath}`);
  }
  // Walk each path segment from repoRoot to verify no intermediate symlink escapes.
  const rel = path.relative(path.resolve(repoRoot), resolvedCandidate);
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cursor = path.resolve(repoRoot);
  for (const segment of segments) {
    cursor = path.join(cursor, segment);
    const lstat = await fs.lstat(cursor);
    if (lstat.isSymbolicLink()) {
      throw new Error(`Refusing symlink traversal inside repository checkout: ${rel}`);
    }
  }
  const realCandidate = await fs.realpath(resolvedCandidate);
  if (!isPathInside(realRoot, realCandidate)) {
    throw new Error(`Resolved path escapes repository checkout: ${rel}`);
  }
  return realCandidate;
}

/**
 * Parses a GitHub URL or owner/repo shorthand into normalized coordinates.
 */
export function parseGitHubSkillSource(input) {
  if (!input || typeof input !== 'string') return null;
  const trimmed = input.trim();

  const urlMatch = trimmed.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/\s#?]+)(?:\/([^#?]*))?)?\/?(?:#.*)?$/i);
  if (urlMatch) {
    const [, owner, repo, ref, rawSubpath] = urlMatch;
    return {
      owner,
      repo,
      slug: `${owner}/${repo}`,
      ref: ref || null,
      subpath: rawSubpath ? rawSubpath.replace(/^\/+|\/+$/g, '') : '',
    };
  }

  const shortMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:#([^:\s]+)(?::([^\s]+))?)?$/);
  if (shortMatch) {
    const [, owner, repo, ref, rawSubpath] = shortMatch;
    return {
      owner,
      repo,
      slug: `${owner}/${repo}`,
      ref: ref || null,
      subpath: rawSubpath ? rawSubpath.replace(/^\/+|\/+$/g, '') : '',
    };
  }

  return null;
}

export function isRemoteSkillSpec(input) {
  if (!input || typeof input !== 'string') return false;
  const trimmed = input.trim();
  return /^https?:\/\/github\.com\//i.test(trimmed) || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/.test(trimmed);
}

function downloadToFile(url, destFile, redirectsRemaining = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout: DOWNLOAD_TIMEOUT_MS,
      headers: { 'User-Agent': 'takomi-cli' },
    }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirectsRemaining > 0) {
        res.resume();
        const nextUrl = new URL(res.headers.location, url).toString();
        downloadToFile(nextUrl, destFile, redirectsRemaining - 1).then(resolve, reject);
        return;
      }

      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode} for ${url}`));
        return;
      }

      const out = createWriteStream(destFile);
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(destFile)));
      out.on('error', (err) => {
        res.destroy();
        reject(err);
      });
    });

    req.on('timeout', () => req.destroy(new Error(`Download timed out after ${DOWNLOAD_TIMEOUT_MS}ms`)));
    req.on('error', reject);
  });
}

async function fetchRepoViaTarball(parsed, stageDir) {
  const refsToTry = parsed.ref ? [parsed.ref] : ['HEAD', 'main', 'master'];
  const archivePath = path.join(stageDir, 'repo.tar.gz');
  const extractDir = path.join(stageDir, 'extracted');
  await fs.ensureDir(extractDir);

  let downloadedRef = null;
  let lastError = null;
  for (const ref of refsToTry) {
    const tarballUrl = `https://codeload.github.com/${parsed.slug}/tar.gz/${encodeURIComponent(ref)}`;
    try {
      await downloadToFile(tarballUrl, archivePath);
      downloadedRef = ref;
      break;
    } catch (error) {
      lastError = error;
    }
  }

  if (!downloadedRef) {
    throw lastError || new Error(`Could not download tarball for ${parsed.slug}`);
  }

  const tarResult = spawnSync('tar', ['-xzf', archivePath, '-C', extractDir], {
    stdio: 'pipe',
    encoding: 'utf8',
  });
  if (tarResult.status !== 0) {
    throw new Error(`tar extraction failed: ${(tarResult.stderr || tarResult.stdout || 'unknown error').trim()}`);
  }

  const entries = (await fs.readdir(extractDir, { withFileTypes: true })).filter((e) => e.isDirectory());
  if (entries.length === 0) {
    throw new Error('Downloaded archive did not contain a repository directory.');
  }

  return {
    repoRoot: path.join(extractDir, entries[0].name),
    ref: downloadedRef,
    method: 'tarball',
  };
}

async function fetchRepoViaGitClone(parsed, stageDir) {
  const cloneDir = path.join(stageDir, 'cloned');
  const args = ['clone', '--depth', '1'];
  if (parsed.ref) args.push('--branch', parsed.ref);
  args.push(`https://github.com/${parsed.slug}.git`, cloneDir);

  const result = spawnSync('git', args, { stdio: 'pipe', encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git clone failed: ${(result.stderr || result.stdout || 'unknown error').trim()}`);
  }

  return {
    repoRoot: cloneDir,
    ref: parsed.ref || 'HEAD',
    method: 'git-clone',
  };
}

async function readSkillNameFromFrontmatter(skillDir, fallbackName) {
  try {
    const content = await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8');
    const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
    const nameMatch = match?.[1]?.match(/^name:\s*(.+)$/m);
    if (nameMatch) {
      const cleaned = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
      if (validateSkillName(cleaned)) return cleaned;
    }
  } catch {}
  return fallbackName;
}

async function collectDirectSkillChildren(repoRoot, parentDir) {
  const found = [];
  const parentStat = await fs.lstat(parentDir).catch(() => null);
  if (!parentStat || !parentStat.isDirectory() || parentStat.isSymbolicLink()) return found;
  await assertContainedInCheckout(repoRoot, parentDir);

  const entries = await fs.readdir(parentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name.startsWith('.')) continue;
    if (!validateSkillName(entry.name)) continue;
    const candidate = path.join(parentDir, entry.name);
    const skillMdStat = await fs.lstat(path.join(candidate, 'SKILL.md')).catch(() => null);
    if (skillMdStat?.isFile() && !skillMdStat.isSymbolicLink()) {
      found.push({ name: entry.name, dir: candidate });
    }
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

async function scanForSkillDirs(repoRoot, rootDir, maxDepth = 3) {
  const found = [];
  async function walk(current, depth) {
    if (depth > maxDepth) return;
    const entries = await fs.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if (['node_modules', '.git', 'dist', 'build', '.next'].includes(entry.name)) continue;
      const full = path.join(current, entry.name);
      const skillMdStat = await fs.lstat(path.join(full, 'SKILL.md')).catch(() => null);
      if (skillMdStat?.isFile() && !skillMdStat.isSymbolicLink()) {
        if (validateSkillName(entry.name)) {
          found.push({ name: entry.name, dir: full });
        }
        continue;
      }
      await walk(full, depth + 1);
    }
  }
  await assertContainedInCheckout(repoRoot, rootDir);
  await walk(rootDir, 0);
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Discovers skills inside a local/staged repository root across standard Agent
 * Skills layouts while strictly preventing path escape or symlink traversal.
 */
export async function discoverSkillsInDirectory(repoRoot, { subpath = '', fallbackName = 'skill' } = {}) {
  const rawSearchRoot = subpath ? path.resolve(repoRoot, subpath) : path.resolve(repoRoot);
  if (!await fs.lstat(rawSearchRoot).catch(() => null)) {
    throw new Error(`Path "${subpath}" was not found in repository.`);
  }
  const searchRoot = await assertContainedInCheckout(repoRoot, rawSearchRoot);

  const stat = await fs.lstat(searchRoot);
  if (stat.isFile()) {
    if (path.basename(searchRoot).toLowerCase() === 'skill.md') {
      const parent = path.dirname(searchRoot);
      const name = await readSkillNameFromFrontmatter(parent, path.basename(parent) || fallbackName);
      if (!validateSkillName(name)) throw new Error(`Invalid skill name: "${name}"`);
      return [{ name, dir: parent }];
    }
    throw new Error(`Expected a skill directory or SKILL.md, got file: ${subpath}`);
  }

  const rootSkillStat = await fs.lstat(path.join(searchRoot, 'SKILL.md')).catch(() => null);
  if (rootSkillStat?.isFile() && !rootSkillStat.isSymbolicLink()) {
    const baseName = subpath ? path.basename(searchRoot) : fallbackName;
    const name = await readSkillNameFromFrontmatter(searchRoot, baseName);
    if (!validateSkillName(name)) throw new Error(`Invalid skill name: "${name}"`);
    return [{ name, dir: searchRoot }];
  }

  for (const rel of STANDARD_SKILL_ROOTS) {
    const found = await collectDirectSkillChildren(repoRoot, path.join(searchRoot, rel));
    if (found.length > 0) return found;
  }

  const directChildren = await collectDirectSkillChildren(repoRoot, searchRoot);
  if (directChildren.length > 0) return directChildren;

  return scanForSkillDirs(repoRoot, searchRoot, 3);
}

/**
 * Stages a skill into a sibling temp dir first (validating no symlinks and full
 * copy success) before swapping it into `dest`, so a failed copy never leaves an
 * installed skill missing or half-written.
 */
async function publishSkillAtomically(srcDir, destDir, storeSkillsDir) {
  const resolvedStore = path.resolve(storeSkillsDir);
  const resolvedDest = path.resolve(destDir);
  if (path.dirname(resolvedDest) !== resolvedStore) {
    throw new Error(`Refusing to write outside skills store: ${destDir}`);
  }

  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const stagedDest = path.join(resolvedStore, `.takomi-stage-${stamp}`);
  const backupDest = path.join(resolvedStore, `.takomi-backup-${stamp}`);

  try {
    await copyOwnedTree(srcDir, stagedDest);
    const destExists = Boolean(await fs.lstat(resolvedDest).catch(() => null));
    if (destExists) {
      await fs.move(resolvedDest, backupDest, { overwrite: true });
    }
    try {
      await fs.move(stagedDest, resolvedDest, { overwrite: true });
    } catch (swapError) {
      if (destExists && await fs.lstat(backupDest).catch(() => null)) {
        await fs.move(backupDest, resolvedDest, { overwrite: true }).catch(() => {});
      }
      throw swapError;
    }
    if (destExists) {
      await fs.remove(backupDest).catch(() => {});
    }
  } catch (error) {
    await fs.remove(stagedDest).catch(() => {});
    throw error;
  }
}

/**
 * Fetches skills from a GitHub repository into a temp staging directory, validates
 * every skill and destination path, preserves locally edited skills, and publishes
 * replacements atomically into `storeSkillsDir`.
 */
export async function fetchAndStageRemoteSkills(sourceInput, { storeSkillsDir, dryRun = false, force = false, state = null, fetcher = null } = {}) {
  const parsed = parseGitHubSkillSource(sourceInput);
  if (!parsed) {
    throw new Error(`Invalid GitHub source: "${sourceInput}". Use https://github.com/owner/repo or owner/repo.`);
  }

  const stageDir = await fs.mkdtemp(path.join(os.tmpdir(), 'takomi-fetch-'));
  try {
    let fetched;
    if (fetcher) {
      fetched = await fetcher(parsed, stageDir);
    } else {
      try {
        fetched = await fetchRepoViaTarball(parsed, stageDir);
      } catch (tarError) {
        try {
          fetched = await fetchRepoViaGitClone(parsed, stageDir);
        } catch (gitError) {
          throw new Error(`Could not fetch ${parsed.slug}. Tarball error: ${tarError.message}. Git fallback error: ${gitError.message}`);
        }
      }
    }

    const discovered = await discoverSkillsInDirectory(fetched.repoRoot, {
      subpath: parsed.subpath,
      fallbackName: parsed.repo,
    });

    if (discovered.length === 0) {
      throw new Error(`No SKILL.md folders found in ${parsed.slug}${parsed.subpath ? `/${parsed.subpath}` : ''}.`);
    }

    const resolvedStore = path.resolve(storeSkillsDir);
    for (const skill of discovered) {
      if (!validateSkillName(skill.name)) {
        throw new Error(`Refusing invalid skill name "${skill.name}" from ${parsed.slug}.`);
      }
      const dest = path.resolve(resolvedStore, skill.name);
      if (path.dirname(dest) !== resolvedStore) {
        throw new Error(`Refusing destination outside store for skill "${skill.name}".`);
      }
    }

    const installed = [];
    const updated = [];
    const preservedManual = [];
    const preservedModified = [];

    if (!dryRun) await fs.ensureDir(resolvedStore);

    const storeOwned = state?.skills?.storeOwned || {};
    const remoteSources = state?.skills?.remoteSources || {};

    for (const skill of discovered) {
      const dest = path.resolve(resolvedStore, skill.name);
      const destStat = await fs.lstat(dest).catch(() => null);
      const ownedEntry = storeOwned[skill.name];

      if (destStat && !force) {
        if (!ownedEntry?.hash) {
          // Without a verified ownership hash (manual skill or migrated legacy import), preserve existing files.
          if (remoteSources[skill.name]) preservedModified.push(skill.name);
          else preservedManual.push(skill.name);
          continue;
        }
        const currentHash = await hashPath(dest);
        if (currentHash && currentHash !== ownedEntry.hash) {
          preservedModified.push(skill.name);
          continue;
        }
      }

      if (!dryRun) {
        await publishSkillAtomically(skill.dir, dest, resolvedStore);
        if (state) {
          state.skills.storeOwned[skill.name] = {
            hash: await hashPath(dest),
            source: 'remote',
            repo: parsed.slug,
            targetPath: dest,
            installedAt: new Date().toISOString(),
          };
          state.skills.remoteSources[skill.name] = {
            repo: parsed.slug,
            ref: fetched.ref,
            subpath: parsed.subpath || '',
            method: fetched.method,
            installedAt: new Date().toISOString(),
          };
        }
      }

      if (destStat) updated.push(skill.name);
      else installed.push(skill.name);
    }

    return {
      source: parsed,
      method: fetched.method,
      ref: fetched.ref,
      discovered: discovered.map((item) => item.name),
      installed,
      updated,
      preservedManual,
      preservedModified,
    };
  } finally {
    await fs.remove(stageDir).catch(() => {});
  }
}
