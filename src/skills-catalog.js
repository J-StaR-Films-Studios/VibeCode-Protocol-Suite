import fs from 'fs-extra';
import path from 'path';
import pc from 'picocolors';
import { PATHS } from './utils.js';
import { CORE_SKILLS, SKILL_CATEGORIES, getSkillCategory } from '../.pi/extensions/takomi-context-manager/skill-categories.js';

export { CORE_SKILLS, SKILL_CATEGORIES, getSkillCategory };

const colorFns = {
  cyan: pc.cyan,
  blue: pc.blue,
  red: pc.red,
  green: pc.green,
  magenta: pc.magenta,
  yellow: pc.yellow,
};

export function colorCategory(category) {
  const color = colorFns[category.color] || ((value) => value);
  return color(`[${category.title}]`);
}

export async function listBundledSkillNames() {
  const entries = await fs.readdir(PATHS.skills);
  const skills = [];
  for (const entry of entries) {
    const stat = await fs.stat(path.join(PATHS.skills, entry));
    if (stat.isDirectory()) skills.push(entry);
  }
  return skills.sort();
}

export async function readSkillDescription(skillName, rootDir = PATHS.skills) {
  try {
    const skillPath = path.join(rootDir, skillName, 'SKILL.md');
    const content = await fs.readFile(skillPath, 'utf8');
    const match = content.match(/^---\s*\r?\n([\s\S]*?)\r?\n---/);
    const frontmatter = match?.[1] || '';
    const lines = frontmatter.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const m = lines[i].match(/^description:\s*(.*)$/);
      if (!m) continue;
      const inline = m[1].trim();
      if (inline && !/^[>|][-+]?$/.test(inline)) {
        return inline.replace(/^['"]|['"]$/g, '');
      }
      const blockLines = [];
      for (let j = i + 1; j < lines.length; j += 1) {
        if (/^\s+/.test(lines[j])) {
          blockLines.push(lines[j].trim());
        } else if (lines[j].trim() === '') {
          if (blockLines.length) blockLines.push('');
        } else {
          break;
        }
      }
      return blockLines.filter(Boolean).join(' ').trim();
    }
    return '';
  } catch {
    return '';
  }
}

export async function listSubSkills(skillName, rootDir = PATHS.skills) {
  const skillDir = path.join(rootDir, skillName);
  try {
    const entries = await fs.readdir(skillDir, { withFileTypes: true });
    const subSkills = [];
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
      if (await fs.pathExists(path.join(skillDir, entry.name, 'SKILL.md'))) {
        subSkills.push(entry.name);
      }
    }
    return subSkills.sort();
  } catch {
    return [];
  }
}

export async function getSkillMetadata(skillName, rootDir = PATHS.skills) {
  const [description, subSkills] = await Promise.all([
    readSkillDescription(skillName, rootDir),
    listSubSkills(skillName, rootDir),
  ]);
  return {
    name: skillName,
    category: getSkillCategory(skillName) || 'uncategorized',
    isCore: CORE_SKILLS.includes(skillName),
    description,
    subSkills,
  };
}

export async function getSkillChoices(skillNames, selected = []) {
  const selectedSet = new Set(selected);
  const choices = [];
  for (const skillName of skillNames) {
    choices.push({
      title: skillName,
      value: skillName,
      selected: selectedSet.has(skillName),
      description: await readSkillDescription(skillName),
    });
  }
  return choices;
}

export async function getValidCoreSkills() {
  const bundled = new Set(await listBundledSkillNames());
  return CORE_SKILLS.filter((skill) => bundled.has(skill));
}

export async function getSkillsForCategories(categoryIds) {
  const bundled = new Set(await listBundledSkillNames());
  const selected = new Set();
  for (const category of SKILL_CATEGORIES) {
    if (!categoryIds.includes(category.id)) continue;
    for (const skill of category.skills) {
      if (bundled.has(skill)) selected.add(skill);
    }
  }
  return [...selected].sort();
}

export async function getUncategorizedSkills() {
  const bundled = await listBundledSkillNames();
  const categorized = new Set(SKILL_CATEGORIES.flatMap((category) => category.skills));
  return bundled.filter((skill) => !categorized.has(skill));
}
