import fs from 'fs-extra';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PACKAGE_ROOT = path.resolve(__dirname, '..');

export const GITHUB_REPO = 'JStaRFilms/VibeCode-Protocol-Suite';
export const GITHUB_BRANCH = 'main';

export const PATHS = {
  root: PACKAGE_ROOT,
  assets: path.join(PACKAGE_ROOT, 'assets'),
  pi: path.join(PACKAGE_ROOT, '.pi'),
  agent: path.join(PACKAGE_ROOT, 'assets', '.agent'),
  skills: path.join(PACKAGE_ROOT, 'assets', '.agent', 'skills'),
  skillsMigrations: path.join(PACKAGE_ROOT, 'assets', '.agent', 'skills-migrations.json'),
  packageJson: path.join(PACKAGE_ROOT, 'package.json'),
};

function shouldCopyBundledPiAsset(relativePath = '') {
  const normalized = relativePath.replace(/\\/g, '/');
  if (!normalized) return true;
  if (normalized === 'settings.json') return false;
  if (normalized === 'takomi-profile.json') return false;
  if (normalized === 'takomi/model-routing.md') return false;
  if (normalized.startsWith('takomi/subagents')) return false;
  return true;
}

async function seedBundledPiFileIfMissing(sourcePath, targetPath) {
  if (!await fs.pathExists(sourcePath) || await fs.pathExists(targetPath)) return;
  await fs.ensureDir(path.dirname(targetPath));
  await fs.copy(sourcePath, targetPath, { overwrite: false, errorOnExist: false });
}

export async function copyBundledPiAssets(targetDir) {
  if (!await fs.pathExists(PATHS.pi)) return false;

  await fs.copy(PATHS.pi, path.join(targetDir, '.pi'), {
    overwrite: true,
    errorOnExist: false,
    filter: (src) => {
      const relative = path.relative(PATHS.pi, src);
      return shouldCopyBundledPiAsset(relative);
    },
  });

  await seedBundledPiFileIfMissing(
    path.join(PATHS.pi, 'takomi', 'model-routing.md'),
    path.join(targetDir, '.pi', 'takomi', 'model-routing.md'),
  );

  return true;
}

export async function getSkills() {
  try {
    const entries = await fs.readdir(PATHS.skills, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch {
    return [];
  }
}

export async function copySpecificSkills(selectedSkills, destFolder) {
  await fs.ensureDir(destFolder);
  const copied = [];
  for (const skill of selectedSkills) {
    const src = path.join(PATHS.skills, skill);
    const dest = path.join(destFolder, skill);
    if (!await fs.pathExists(src)) continue;
    await fs.copy(src, dest, { overwrite: true });
    copied.push(skill);
  }
  return copied;
}

export async function copyAllSkills(destFolder) {
  await fs.ensureDir(destFolder);
  await fs.copy(PATHS.skills, destFolder, { overwrite: true });
  return getSkills();
}
