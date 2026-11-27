import fs from 'fs-extra';
import path from 'path';
import prompts from 'prompts';
import pc from 'picocolors';
import { copyBundledPiAssets, copySpecificSkills } from '../utils.js';
import { resolveSkillPreset } from '../state.js';
import { CORE_SKILLS, listBundledSkillNames } from '../skills-catalog.js';
import {
  isInteractiveTerminal,
  parseCsvList,
  printJson,
  promptCustomSkillSelection,
  requireInteractiveOrFlags,
} from './common.js';

export async function runProjectInitCommand(options = {}) {
  const hasFlags = Boolean(options.skills !== undefined || options.pi !== undefined || options.dir || options.yes || options.dryRun || options.json);
  const interactive = isInteractiveTerminal() && !hasFlags;

  let destRoot = path.resolve(process.cwd(), options.dir || '.');
  let includePi = Boolean(options.pi);
  let selectedSkills = [];

  if (interactive) {
    const response = await prompts([
      {
        type: 'text',
        name: 'dir',
        message: 'Project directory:',
        initial: '.',
      },
      {
        type: 'select',
        name: 'skillMode',
        message: 'Install project-local Agent Skills into .agents/skills/?',
        choices: [
          { title: `Core (${CORE_SKILLS.length} essentials)`, value: 'core' },
          { title: 'Browse and customize skills', value: 'custom' },
          { title: 'All bundled skills', value: 'all' },
          { title: 'None', value: 'none' },
        ],
        initial: 0,
      },
      {
        type: 'confirm',
        name: 'includePi',
        message: 'Also scaffold project-local .pi/ config?',
        initial: false,
      },
    ]);
    if (!response.dir || !response.skillMode) return null;
    destRoot = path.resolve(process.cwd(), response.dir);
    includePi = Boolean(response.includePi);

    if (response.skillMode === 'custom') {
      const picked = await promptCustomSkillSelection(await resolveSkillPreset('core'), {
        title: 'Project-Local Skills (.agents/skills)',
        subtitle: `Destination: ${destRoot}`,
      });
      if (!picked) return null;
      selectedSkills = picked;
    } else {
      selectedSkills = await resolveSkillPreset(response.skillMode);
    }
  } else {
    if (!options.skills && !options.pi && !options.yes) {
      return requireInteractiveOrFlags(
        'Specify --skills <core|all|none|csv> and/or --pi in non-interactive mode.',
        'takomi project init --skills core --yes',
        { json: options.json },
      );
    }
    const spec = options.skills || (options.yes ? 'core' : 'none');
    const lower = String(spec).trim().toLowerCase();
    if (['core', 'all', 'none'].includes(lower)) {
      selectedSkills = await resolveSkillPreset(lower);
    } else {
      const bundled = new Set(await listBundledSkillNames());
      const tokens = parseCsvList(spec);
      const unknown = tokens.filter((t) => !bundled.has(t));
      if (unknown.length) {
        return requireInteractiveOrFlags(`Unknown skill(s): ${unknown.join(', ')}`, 'takomi skills list', { json: options.json });
      }
      selectedSkills = tokens.sort();
    }
  }

  const skillsDest = path.join(destRoot, '.agents', 'skills');
  const plan = {
    dryRun: Boolean(options.dryRun),
    destRoot,
    skillsDest,
    skills: selectedSkills,
    includePi,
    piDest: includePi ? path.join(destRoot, '.pi') : null,
  };

  if (options.dryRun) {
    if (options.json) printJson({ ok: true, plan });
    else {
      console.log(pc.magenta('\nProject init plan (dry run)'));
      console.log(`  Directory: ${destRoot}`);
      console.log(`  Skills:    ${selectedSkills.length} -> ${skillsDest}`);
      console.log(`  Pi files:  ${includePi ? plan.piDest : 'no'}\n`);
    }
    return plan;
  }

  let copiedSkills = [];
  if (selectedSkills.length > 0) {
    copiedSkills = await copySpecificSkills(selectedSkills, skillsDest);
  }

  let copiedPi = false;
  if (includePi) {
    copiedPi = await copyBundledPiAssets(destRoot);
  }

  const result = { ok: true, destRoot, skillsDest, copiedSkills, copiedPi };
  if (options.json) {
    printJson(result);
  } else {
    console.log(pc.green('\nProject scaffolded'));
    if (copiedSkills.length) console.log(`  + ${copiedSkills.length} skill(s) -> ${pc.dim(skillsDest)}`);
    if (copiedPi) console.log(`  + Project .pi runtime -> ${pc.dim(path.join(destRoot, '.pi'))}`);
    if (!copiedSkills.length && !copiedPi) console.log(pc.dim('  No files requested.'));
    console.log('');
  }
  return result;
}
