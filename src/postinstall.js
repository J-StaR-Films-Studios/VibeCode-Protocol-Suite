import { patchPiSubagentsRenderer } from './patch-pi-subagents-renderer.js';

// npm ignores pnpm.patchedDependencies. Keep npm and pnpm installations on the
// same pinned renderer before displaying optional installation guidance.
patchPiSubagentsRenderer();

try {
  if (process.env.TAKOMI_SUPPRESS_POSTINSTALL === '1') process.exit(0);
  if (process.env.CI === 'true' || process.env.CI === '1') process.exit(0);

  const lines = [
    '',
    'Takomi installed.',
    '',
    'Get started:',
    '  takomi setup             Guided setup (Pi harness, extensions, and IDE skills)',
    '  takomi status            See what is installed across Pi and your IDEs',
    '  takomi                   Launch Pi in your current project',
    '',
    'Direct commands (also work non-interactively with --yes / --json):',
    '  takomi skills            Browse, add, remove, or sync Agent Skills',
    '  takomi pi extensions     Toggle or uninstall bundled Pi extensions',
    '  takomi refresh           Update Takomi, Pi, and synced skills',
    '  takomi doctor            Run installation diagnostics',
    '',
  ];
  console.log(lines.join('\n'));
} catch {
  // Postinstall guidance must never break package installation.
}
