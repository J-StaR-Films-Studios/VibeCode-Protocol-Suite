import readline from 'node:readline';
import pc from 'picocolors';
import {
  colorCategory,
  getUncategorizedSkills,
  getValidCoreSkills,
  listBundledSkillNames,
  listSubSkills,
  readSkillDescription,
  SKILL_CATEGORIES,
} from './skills-catalog.js';

const CLEAR_SCREEN = '\x1b[2J\x1b[H';
const HIDE_CURSOR = '\x1b[?25l';
const SHOW_CURSOR = '\x1b[?25h';

function uniqueSkills(skills = []) {
  return [...new Set(skills)].sort();
}

export function terminalSupportsTui() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY && !process.env.CI && process.env.TAKOMI_SKILLS_TUI !== '0');
}

async function buildTuiCatalog(extraSkills, skillMetadata) {
  const bundled = new Set(await listBundledSkillNames());
  const categories = SKILL_CATEGORIES.map((category) => ({
    ...category,
    skills: category.skills.filter((skill) => bundled.has(skill)),
  })).filter((category) => category.skills.length > 0);

  const uncategorized = await getUncategorizedSkills();
  const external = extraSkills.filter((skill) => !bundled.has(skill));
  const other = uniqueSkills([...uncategorized, ...external]);
  if (other.length) {
    categories.push({
      id: '__uncategorized',
      title: 'Other / Imported',
      color: 'yellow',
      description: 'Remote, custom, or uncategorized skills.',
      skills: other,
    });
  }

  const allSkills = uniqueSkills(categories.flatMap((category) => category.skills));
  const descriptions = new Map();
  const subSkillsMap = new Map();
  await Promise.all(allSkills.map(async (skill) => {
    const meta = skillMetadata.get(skill);
    const [desc, subs] = meta ? [meta.description, meta.subSkills] : await Promise.all([
      readSkillDescription(skill),
      listSubSkills(skill),
    ]);
    descriptions.set(skill, desc);
    subSkillsMap.set(skill, subs);
  }));

  const coreSkills = await getValidCoreSkills();
  return { categories, descriptions, subSkillsMap, allSkills, coreSkills };
}

function getCategorySkillState(category, selected) {
  const selectedCount = category.skills.filter((skill) => selected.has(skill)).length;
  return {
    selectedCount,
    total: category.skills.length,
    allSelected: selectedCount === category.skills.length,
    noneSelected: selectedCount === 0,
  };
}

function buildVisibleRows(categories, expanded, filterQuery, descriptions, subSkillsMap) {
  const q = filterQuery.trim().toLowerCase();
  const rows = [];

  for (const category of categories) {
    if (!q) {
      rows.push({ type: 'category', category });
      if (expanded.has(category.id)) {
        for (const skill of category.skills) rows.push({ type: 'skill', category, skill });
      }
      continue;
    }

    const categoryMatches = category.title.toLowerCase().includes(q) || (category.description || '').toLowerCase().includes(q);
    const matchingSkills = category.skills.filter((skill) => {
      if (categoryMatches) return true;
      if (skill.toLowerCase().includes(q)) return true;
      if ((descriptions.get(skill) || '').toLowerCase().includes(q)) return true;
      return (subSkillsMap.get(skill) || []).some((sub) => sub.toLowerCase().includes(q));
    });

    if (matchingSkills.length > 0) {
      rows.push({ type: 'category', category });
      for (const skill of matchingSkills) rows.push({ type: 'skill', category, skill });
    }
  }

  return rows;
}

function stripAnsi(value) {
  return String(value || '').replace(/\x1b\[[0-9;]*m/g, '');
}

function clipPlain(text, maxWidth) {
  const str = String(text || '').replace(/\s+/g, ' ').trim();
  if (maxWidth <= 0) return '';
  if (str.length <= maxWidth) return str;
  if (maxWidth === 1) return str.slice(0, 1);
  return `${str.slice(0, maxWidth - 1)}…`;
}

/**
 * Fits a styled prefix + optional dimmed tail strictly within `maxWidth` visible
 * columns so lines never wrap and break TUI viewport math.
 */
function fitRow(styledPrefix, dimTail, maxWidth) {
  const safeWidth = Math.max(20, maxWidth - 1);
  const prefixLen = stripAnsi(styledPrefix).length;
  if (prefixLen >= safeWidth) {
    return clipPlain(stripAnsi(styledPrefix), safeWidth);
  }
  if (!dimTail) return styledPrefix;
  const remaining = safeWidth - prefixLen - 1;
  if (remaining < 4) return styledPrefix;
  return `${styledPrefix} ${pc.dim(clipPlain(dimTail, remaining))}`;
}

function getLayoutMetrics({ subtitle, searchMode, filterQuery }) {
  const width = Math.max(40, process.stdout.columns || 100);
  const height = Math.max(14, process.stdout.rows || 28);
  const headerLines = 4 + (subtitle ? 1 : 0) + (searchMode || filterQuery ? 1 : 0);
  const footerLines = 4; // separator + 2 detail lines + scroll indicator
  // Leave 1 spare row so the final line never triggers terminal auto-scroll.
  const bodyHeight = Math.max(4, height - headerLines - footerLines - 1);
  return { width, height, bodyHeight };
}

function render({ categories, descriptions, subSkillsMap, skillMetadata, expanded, selected, initialSet, cursor, scroll, title, subtitle, searchMode, filterQuery }) {
  const rows = buildVisibleRows(categories, expanded, filterQuery, descriptions, subSkillsMap);
  const { width, bodyHeight } = getLayoutMetrics({ subtitle, searchMode, filterQuery });
  const visibleRows = rows.slice(scroll, scroll + bodyHeight);

  const addedCount = [...selected].filter((skill) => !initialSet.has(skill)).length;
  const removedCount = [...initialSet].filter((skill) => !selected.has(skill)).length;
  const diffText = (addedCount || removedCount)
    ? ` (${pc.green(`+${addedCount}`)} / ${pc.yellow(`-${removedCount}`)})`
    : '';

  const lines = [];
  lines.push(fitRow(pc.magenta(title || 'Takomi Skills Selector'), '', width));
  if (subtitle) lines.push(fitRow(pc.dim(subtitle), '', width));
  lines.push(fitRow(pc.dim('↑/↓ move  Space toggle  →/← expand/collapse  / search  c core  a all  n none  Enter apply  q cancel'), '', width));
  if (searchMode) {
    lines.push(fitRow(pc.yellow(`Search: ${filterQuery}_`), '(Enter confirm, Esc clear)', width));
    lines.push(fitRow(pc.cyan(`Selected: ${selected.size}${diffText}`), '', width));
  } else if (filterQuery) {
    lines.push(fitRow(pc.yellow(`Filter: "${filterQuery}"`), '(/ edit, Esc clear)', width));
    lines.push(fitRow(pc.cyan(`Selected: ${selected.size}${diffText}`), '', width));
  } else {
    lines.push(fitRow(pc.cyan(`Selected: ${selected.size}${diffText}`), '', width));
  }
  lines.push('');

  if (rows.length === 0) {
    lines.push(fitRow(pc.dim('  No skills match the current filter.'), '', width));
  }

  for (let index = 0; index < visibleRows.length; index++) {
    const absoluteIndex = scroll + index;
    const row = visibleRows[index];
    const active = absoluteIndex === cursor;
    const prefix = active ? pc.inverse('›') : ' ';

    if (row.type === 'category') {
      const state = getCategorySkillState(row.category, selected);
      const marker = (expanded.has(row.category.id) || Boolean(filterQuery)) ? '▾' : '▸';
      const checkbox = state.allSelected ? pc.green('[x]') : state.noneSelected ? pc.dim('[ ]') : pc.yellow('[-]');
      const count = pc.dim(`${state.selectedCount}/${state.total}`);
      const styledHead = `${prefix} ${marker} ${checkbox} ${colorCategory(row.category)} ${count}`;
      lines.push(fitRow(styledHead, row.category.description || '', width));
    } else {
      const isSelected = selected.has(row.skill);
      const wasInstalled = initialSet.has(row.skill);
      const checked = isSelected ? pc.green('[x]') : pc.dim('[ ]');
      let badge = '';
      if (isSelected && !wasInstalled) badge = pc.green(' +new');
      else if (!isSelected && wasInstalled) badge = pc.yellow(' -remove');
      else if (wasInstalled) badge = pc.dim(' installed');
      const subs = subSkillsMap.get(row.skill) || [];
      const subTag = subs.length ? pc.dim(` (${subs.length} sub)`) : '';
      const source = skillMetadata.get(row.skill)?.source;
      const styledHead = `${prefix}    ${checked} ${pc.white(row.skill)}${source ? pc.yellow(` (${source})`) : ''}${subTag}${badge}`;
      lines.push(fitRow(styledHead, descriptions.get(row.skill) || '', width));
    }
  }

  for (let pad = visibleRows.length; pad < bodyHeight; pad++) {
    lines.push('');
  }

  const above = scroll > 0 ? `↑ ${scroll} above` : '';
  const belowCount = Math.max(0, rows.length - (scroll + bodyHeight));
  const below = belowCount > 0 ? `↓ ${belowCount} below` : '';
  const scrollHint = [above, below].filter(Boolean).join('  ');
  lines.push(fitRow(pc.dim(scrollHint ? `  ${scrollHint}` : ''), '', width));

  lines.push(pc.dim('─'.repeat(Math.max(20, Math.min(width - 1, 96)))));
  const focused = rows[cursor];
  if (focused?.type === 'skill') {
    const desc = descriptions.get(focused.skill) || 'No description.';
    const subs = subSkillsMap.get(focused.skill) || [];
    lines.push(fitRow(`${pc.bold(focused.skill)}:`, desc, width));
    lines.push(fitRow('', subs.length ? `Sub-skills (${subs.length}): ${subs.join(', ')}` : 'Standalone skill.', width));
  } else if (focused?.type === 'category') {
    lines.push(fitRow(`${pc.bold(focused.category.title)}:`, focused.category.description || '', width));
    lines.push(fitRow('', 'Space toggles the whole category. Right arrow expands individual skills.', width));
  } else {
    lines.push('');
    lines.push('');
  }

  process.stdout.write(CLEAR_SCREEN + HIDE_CURSOR + lines.join('\n'));
}

function clampCursor(cursor, rowCount) {
  if (rowCount <= 0) return 0;
  return Math.max(0, Math.min(cursor, rowCount - 1));
}

function scrollForCursor(cursor, scroll, bodyHeight) {
  if (cursor < scroll) return cursor;
  if (cursor >= scroll + bodyHeight) return cursor - bodyHeight + 1;
  return scroll;
}

export async function promptSkillCategoryTui({ initialSelected = [], title = 'Takomi Skills Selector', subtitle = '', extraSkills = [], skillMetadata = new Map() } = {}) {
  if (!terminalSupportsTui()) return undefined;

  const { categories, descriptions, subSkillsMap, allSkills, coreSkills } = await buildTuiCatalog(extraSkills, skillMetadata);
  const initialSet = new Set(initialSelected);
  const selected = new Set(initialSelected);
  const expanded = new Set();

  let cursor = 0;
  let scroll = 0;
  let searchMode = false;
  let filterQuery = '';

  return new Promise((resolve) => {
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    readline.emitKeypressEvents(stdin);
    stdin.setRawMode?.(true);
    stdin.resume();

    const cleanup = (value) => {
      stdin.off('keypress', onKeypress);
      process.stdout.off('resize', rerender);
      if (!wasRaw) stdin.setRawMode?.(false);
      process.stdout.write(SHOW_CURSOR + '\n');
      resolve(value);
    };

    const rerender = () => {
      const rows = buildVisibleRows(categories, expanded, filterQuery, descriptions, subSkillsMap);
      const { bodyHeight } = getLayoutMetrics({ subtitle, searchMode, filterQuery });
      cursor = clampCursor(cursor, rows.length);
      scroll = scrollForCursor(cursor, scroll, bodyHeight);
      render({ categories, descriptions, subSkillsMap, skillMetadata, expanded, selected, initialSet, cursor, scroll, title, subtitle, searchMode, filterQuery });
    };

    const toggleCategory = (category) => {
      const state = getCategorySkillState(category, selected);
      if (state.allSelected) {
        for (const skill of category.skills) selected.delete(skill);
      } else {
        for (const skill of category.skills) selected.add(skill);
      }
    };

    const onKeypress = (str, key = {}) => {
      if (key.name === 'c' && key.ctrl) return cleanup(null);

      if (searchMode) {
        if (key.name === 'escape') {
          searchMode = false;
          filterQuery = '';
          cursor = 0;
          scroll = 0;
        } else if (key.name === 'return') {
          searchMode = false;
        } else if (key.name === 'backspace') {
          filterQuery = filterQuery.slice(0, -1);
          cursor = 0;
          scroll = 0;
        } else if (str && str.length === 1 && !key.ctrl && !key.meta && str >= ' ') {
          filterQuery += str;
          cursor = 0;
          scroll = 0;
        }
        rerender();
        return;
      }

      const rows = buildVisibleRows(categories, expanded, filterQuery, descriptions, subSkillsMap);
      const row = rows[cursor];
      const { bodyHeight } = getLayoutMetrics({ subtitle, searchMode, filterQuery });

      if (key.name === 'escape') {
        if (filterQuery) {
          filterQuery = '';
          cursor = 0;
          scroll = 0;
          rerender();
          return;
        }
        return cleanup(null);
      }
      if (key.name === 'q') return cleanup(null);
      if (key.name === 'return') return cleanup([...selected].sort());

      if (str === '/') {
        searchMode = true;
      } else if (str === 'c') {
        selected.clear();
        for (const skill of coreSkills) selected.add(skill);
      } else if (str === 'a') {
        for (const skill of allSkills) selected.add(skill);
      } else if (str === 'n') {
        selected.clear();
      } else if (key.name === 'up') {
        cursor -= 1;
      } else if (key.name === 'down') {
        cursor += 1;
      } else if (key.name === 'pageup') {
        cursor -= Math.max(4, bodyHeight - 2);
      } else if (key.name === 'pagedown') {
        cursor += Math.max(4, bodyHeight - 2);
      } else if (key.name === 'right' && row?.type === 'category') {
        expanded.add(row.category.id);
      } else if (key.name === 'left' && row?.type === 'category') {
        expanded.delete(row.category.id);
      } else if (key.name === 'left' && row?.type === 'skill') {
        expanded.delete(row.category.id);
        cursor = rows.findIndex((candidate) => candidate.type === 'category' && candidate.category.id === row.category.id);
      } else if (key.name === 'space' && row?.type === 'category') {
        toggleCategory(row.category);
      } else if (key.name === 'space' && row?.type === 'skill') {
        if (selected.has(row.skill)) selected.delete(row.skill);
        else selected.add(row.skill);
      }

      rerender();
    };

    stdin.on('keypress', onKeypress);
    process.stdout.on('resize', rerender);
    rerender();
  });
}
