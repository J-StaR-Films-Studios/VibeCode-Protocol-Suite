#!/usr/bin/env node
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'url';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const cliPath = path.join(repoRoot, 'bin', 'takomi.js');

const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'takomi-cli-v3-test-'));
const testHome = path.join(tempRoot, 'home');
process.env.TAKOMI_TEST_HOME = testHome;
process.env.TAKOMI_HOME_DIR = path.join(testHome, '.takomi');
process.env.TAKOMI_STORE_PATH = path.join(testHome, '.takomi');
process.env.TAKOMI_SKILLS_ROOT = path.join(testHome, '.agents', 'skills');

const catalog = await import('../src/skills-catalog.js');
const stateMod = await import('../src/state.js');
const harness = await import('../src/harness.js');
const piInstaller = await import('../src/pi-installer.js');
const fetcher = await import('../src/fetcher.js');

const sharedSkillPath = (name) => path.join(process.env.TAKOMI_SKILLS_ROOT, name);

try {
  // 1. Harness registry paths (skills-only, no deprecated workflow/YAML targets)
  const map = harness.getHarnessMap(testHome);
  assert.equal(map.antigravity.targets.skills, path.join(testHome, '.gemini', 'config', 'skills'));
  assert.equal(map.claude_code.targets.skills, path.join(testHome, '.claude', 'skills'));
  assert.equal(map.codex.targets.skills, path.join(testHome, '.codex', 'skills'));
  assert.equal(map.cursor.targets.skills, path.join(testHome, '.cursor', 'skills'));
  assert.equal(map.pi.targets.skills, path.join(testHome, '.agents', 'skills'));
  assert.equal(map.kilocode.targets.skills, path.join(testHome, '.kilocode', 'skills'));
  assert.equal(map.windsurf.targets.skills, path.join(testHome, '.codeium', 'windsurf', 'skills'));
  assert.equal(map.antigravity.targets.workflows, undefined, 'deprecated workflows must not be synced');
  assert.equal(map.kilocode.targets.yamls, undefined, 'deprecated Agent YAMLs must not be synced');
  assert.deepEqual(harness.parseHarnessIds('claude,cursor,shared', testHome).ids, ['claude_code', 'cursor', 'pi']);

  // 2. Skill taxonomy & bundled assets integrity
  const core = await catalog.getValidCoreSkills();
  assert.deepEqual(core, [
    'takomi',
    'grill-me',
    'code-review',
    'sync-docs',
    'security-audit',
    'agent-recovery',
    'avoid-feature-creep',
    'git-commit-generation',
    'unslop',
    'babysit-pr',
    'delivery-loops',
  ]);
  assert.equal(core.includes('context7'), false, 'context7 must not be core');
  assert.equal(core.includes('spawn-task'), false, 'spawn-task must not be core');
  assert.equal(catalog.getSkillCategory('unslop'), 'core');
  assert.equal(catalog.getSkillCategory('babysit-pr'), 'core');
  assert.equal(catalog.getSkillCategory('delivery-loops'), 'core');
  assert.equal(catalog.getSkillCategory('cos'), 'dev-workflows');
  assert.equal(catalog.getSkillCategory('task-debrief'), 'agent-engineering');
  assert.equal(catalog.getSkillCategory('tailscale'), 'dev-workflows');
  assert.equal(catalog.getSkillCategory('frontend-ui'), 'frontend');
  assert.equal(catalog.getSkillCategory('unslop-gpt-ui'), 'frontend');
  assert.equal(catalog.getSkillCategory('web-dev-standards'), 'dev-workflows');
  assert.equal(catalog.getSkillCategory('hyperframes'), 'video-motion');
  assert.equal(catalog.getSkillCategory('office-docs'), 'office-docs');
  assert.equal(catalog.getSkillCategory('convex'), 'convex');
  assert.equal(catalog.getSkillCategory('agent-engineering'), 'agent-engineering');
  assert.equal(catalog.getSkillCategory('code-intelligence'), 'code-intelligence');
  assert.equal(catalog.getSkillCategory('engineering-principles'), 'principles');
  assert.equal(catalog.getSkillCategory('not-a-bundled-skill'), undefined);

  const allSkills = await catalog.listBundledSkillNames();
  assert.equal(allSkills.includes('pr-babysitter'), false);
  assert.equal(allSkills.includes('cos') && allSkills.includes('task-debrief'), true);
  assert.equal(allSkills.includes('task-retrospective'), false);

  // 3. Unified state, per-harness overrides, manual & modified protection
  await fs.ensureDir(sharedSkillPath('takomi'));
  await fs.writeFile(path.join(sharedSkillPath('takomi'), 'SKILL.md'), 'manual takomi collision');

  const { state } = await stateMod.readState('test');
  state.skills.shared = [...core];
  state.harnesses.linked = ['pi', 'cursor'];
  state.harnesses.overrides = {
    cursor: { add: ['frontend-ui'], exclude: ['babysit-pr'] },
  };
  await stateMod.reconcileStoreSkills(state, stateMod.getAllNeededStoreSkills(state));
  assert.equal(await fs.pathExists(path.join(stateMod.getStoreSkillsDir(), 'frontend-ui')), true, 'store should stage per-harness override skills');

  const piSync = await harness.syncSkillsList(
    stateMod.getStoreSkillsDir(),
    map.pi.targets.skills,
    stateMod.resolveEffectiveSkillsForHarness(state, 'pi'),
    { owned: {}, preserveManual: true, prune: true, linkMode: 'copy' },
  );
  assert.deepEqual(piSync.preservedManual, ['takomi'], 'manual same-name skill must be preserved');
  assert.equal(await fs.readFile(path.join(sharedSkillPath('takomi'), 'SKILL.md'), 'utf8'), 'manual takomi collision');
  assert.equal(await fs.pathExists(sharedSkillPath('sync-docs')), true);
  assert.equal(await fs.pathExists(sharedSkillPath('frontend-ui')), false, 'cursor-only override must not leak to pi');

  const cursorSync = await harness.syncSkillsList(
    stateMod.getStoreSkillsDir(),
    map.cursor.targets.skills,
    stateMod.resolveEffectiveSkillsForHarness(state, 'cursor'),
    { owned: {}, preserveManual: true, prune: true, linkMode: 'auto' },
  );
  assert.equal(await fs.pathExists(path.join(map.cursor.targets.skills, 'frontend-ui')), true, 'cursor override add must sync');
  assert.equal(await fs.pathExists(path.join(map.cursor.targets.skills, 'babysit-pr')), false, 'cursor override exclude must omit skill');

  // Modifying an owned skill prevents pruning on deselection without --force
  await fs.appendFile(path.join(sharedSkillPath('sync-docs'), 'SKILL.md'), '\nmanual edit');
  await fs.outputFile(path.join(sharedSkillPath('my-unrelated-skill'), 'SKILL.md'), 'custom user skill');
  const pruneSync = await harness.syncSkillsList(
    stateMod.getStoreSkillsDir(),
    map.pi.targets.skills,
    [],
    { owned: piSync.owned, preserveManual: true, prune: true, linkMode: 'copy' },
  );
  assert.equal(await fs.pathExists(sharedSkillPath('git-commit-generation')), false, 'unmodified owned skill must be pruned');
  assert.equal(await fs.pathExists(sharedSkillPath('sync-docs')), true, 'modified owned skill must be preserved without --force');
  assert.equal(await fs.pathExists(sharedSkillPath('takomi')), true, 'manual collision must be preserved without --force');
  assert.deepEqual(pruneSync.preservedModified, ['sync-docs']);

  // --force replaces colliding manual skills and prunes modified Takomi-owned skills while leaving unrelated user skills untouched
  const forceSync = await harness.syncSkillsList(
    stateMod.getStoreSkillsDir(),
    map.pi.targets.skills,
    ['takomi'],
    { owned: pruneSync.owned, preserveManual: true, prune: true, linkMode: 'copy', force: true },
  );
  assert.equal(await fs.pathExists(sharedSkillPath('sync-docs')), false, '--force must prune modified deselected Takomi-owned skill');
  assert.notEqual(await fs.readFile(path.join(sharedSkillPath('takomi'), 'SKILL.md'), 'utf8'), 'manual takomi collision', '--force must replace colliding Takomi skill');
  assert.equal(await fs.readFile(path.join(sharedSkillPath('my-unrelated-skill'), 'SKILL.md'), 'utf8'), 'custom user skill', '--force must never touch unrelated custom skills');
  assert.deepEqual(forceSync.preservedManual, []);
  assert.deepEqual(forceSync.preservedModified, []);

  // 4. Legacy manifest auto-migration (S6 + S9: includes installed.skills, read-only until write)
  const legacyHome = path.join(tempRoot, 'legacy-takomi');
  await fs.ensureDir(path.join(legacyHome, 'skills', 'imported-remote-skill'));
  await fs.writeFile(path.join(legacyHome, 'skills', 'imported-remote-skill', 'SKILL.md'), '---\nname: imported-remote-skill\n---\n');
  await fs.writeJson(path.join(legacyHome, 'manifest.json'), {
    linkedHarnesses: ['claude_code'],
    syncMode: 'symlink',
    installed: { skills: ['takomi', 'imported-remote-skill'] },
    bundledOwned: { skills: { takomi: { hash: 'abc' } } },
  });
  await fs.writeJson(path.join(legacyHome, 'skills-manifest.json'), {
    selectedSkills: ['takomi', 'convex'],
  });
  await fs.writeJson(path.join(legacyHome, 'pi-manifest.json'), {
    owned: { 'extension:takomi-runtime': 'h1', 'extension:takomi-vault': 'h2' },
  });
  const prevHomeDir = process.env.TAKOMI_HOME_DIR;
  process.env.TAKOMI_HOME_DIR = legacyHome;
  const migrated = await stateMod.readState('test');
  assert.equal(migrated.migrated, true);
  assert.deepEqual(migrated.state.skills.shared, ['imported-remote-skill', 'takomi']);
  assert.deepEqual(migrated.state.harnesses.overrides.pi?.add, ['convex'], 'Pi-only direct skill from skills-manifest.json must be preserved as a Pi override');
  assert.equal(Boolean(migrated.state.skills.remoteSources['imported-remote-skill']), true, 'legacy imported skill must be tracked in remoteSources');
  assert.deepEqual(migrated.state.harnesses.linked, ['claude_code', 'pi']);
  assert.equal(migrated.state.syncMode, 'symlink');
  assert.deepEqual(migrated.state.pi.extensions, ['takomi-runtime', 'takomi-vault']);
  assert.equal(await fs.pathExists(path.join(legacyHome, 'state.json')), false, 'read-only migration must not write state.json before apply');
  await stateMod.writeState(migrated.state, 'test');
  assert.equal(await fs.pathExists(path.join(legacyHome, 'state.json')), true);
  process.env.TAKOMI_HOME_DIR = prevHomeDir;

  // 5. Granular Pi extension selection, dependencies, user-file preservation, and empty persistence (S2, S4, S14)
  const defaultPiExt = piInstaller.getDefaultPiExtensionIds({ platform: 'win32' });
  assert.deepEqual(defaultPiExt, ['pi-codex-image-gen', 'takomi-context-manager', 'takomi-runtime', 'takomi-subagents', 'takomi-vault']);
  assert.equal(defaultPiExt.includes('notify-sound'), false, 'notify-sound must be optional');
  assert.equal(defaultPiExt.includes('oauth-router'), false, 'oauth-router must be optional');
  assert.equal(defaultPiExt.includes('antigravity-provider'), false, 'antigravity-provider must be optional');
  assert.equal(defaultPiExt.includes('takomi-computer-use'), false, 'takomi-computer-use must be optional');

  // Fresh install unticking ONLY takomi-subagents must converge and cascade-drop takomi-runtime and takomi-context-manager (S14)
  const cascadeUntick = piInstaller.resolvePiExtensionSelection(['takomi-runtime', 'takomi-context-manager', 'takomi-vault'], {
    previousIds: [],
    deselectedIds: ['takomi-subagents'],
  });
  assert.deepEqual(cascadeUntick.resolved, ['takomi-vault'], 'unticking takomi-subagents must cascade-drop takomi-runtime and takomi-context-manager without looping');

  // Fresh install unticking takomi-runtime drops dependents instead of silently re-adding (S14)
  const freshUntick = piInstaller.resolvePiExtensionSelection(['takomi-context-manager', 'takomi-vault'], {
    previousIds: [],
    deselectedIds: ['takomi-runtime'],
  });
  assert.deepEqual(freshUntick.resolved, ['takomi-vault'], 'explicitly unticking takomi-runtime on fresh install must drop dependents');

  // Selecting takomi-context-manager alone pulls in takomi-runtime + takomi-subagents
  const depPull = piInstaller.resolvePiExtensionSelection(['takomi-context-manager'], { previousIds: [] });
  assert.deepEqual(depPull.resolved, ['takomi-context-manager', 'takomi-runtime', 'takomi-subagents']);

  // Reconcile preserves user-authored agents/prompts/themes even with --force (S2, S16) and persists empty selection (S4)
  const userAgentPath = path.join(testHome, '.pi', 'agent', 'agents', 'my-custom-agent.md');
  const collidingAgentPath = path.join(testHome, '.pi', 'agent', 'agents', 'coder.md');
  await fs.outputFile(userAgentPath, '# Custom User Agent\n');
  await fs.outputFile(collidingAgentPath, '# User-Owned Colliding Coder Agent\n');
  const piState = stateMod.createDefaultState('test');
  const bundledCore = defaultPiExt.filter((id) => id !== 'pi-codex-image-gen');
  const installRes = await piInstaller.reconcilePiHarness(piState, [...bundledCore, 'notify-sound'], {
    version: 'test',
    home: testHome,
    force: true,
  });
  assert.ok(installRes.added.includes('notify-sound'));
  assert.equal(await fs.pathExists(userAgentPath), true, 'user-authored agent must be preserved when reconciling Pi assets');
  assert.equal(await fs.readFile(collidingAgentPath, 'utf8'), '# User-Owned Colliding Coder Agent\n', 'untracked user-authored file must not be overwritten or claimed even with --force');
  assert.equal(piState.pi.ownedAssets['agents:coder.md'], undefined, 'untracked user-authored file must not be claimed in ownedAssets');

  const emptyRes = await piInstaller.reconcilePiHarness(piState, [], {
    version: 'test',
    home: testHome,
  });
  assert.deepEqual(emptyRes.desired, []);
  assert.equal(piState.pi.configured, true, 'empty extension selection must mark pi.configured=true');
  assert.deepEqual(piState.pi.extensions, [], 'empty extension selection must be persisted in state.pi.extensions');
  assert.equal(await fs.pathExists(path.join(testHome, '.pi', 'agent', 'extensions', 'notify-sound')), false);
  assert.equal(await fs.pathExists(userAgentPath), true, 'user-authored agent must remain intact after preset none');

  // 6. Remote skill URL parsing, containment security, and modified-preservation (S1, S3)
  const parsedTree = fetcher.parseGitHubSkillSource('https://github.com/acme/agent-skills/tree/dev/skills/custom');
  assert.deepEqual(parsedTree, {
    owner: 'acme',
    repo: 'agent-skills',
    slug: 'acme/agent-skills',
    ref: 'dev',
    subpath: 'skills/custom',
  });
  const parsedShort = fetcher.parseGitHubSkillSource('acme/repo#main:skills');
  assert.deepEqual(parsedShort, {
    owner: 'acme',
    repo: 'repo',
    slug: 'acme/repo',
    ref: 'main',
    subpath: 'skills',
  });
  assert.equal(fetcher.validateSkillName('..'), false, 'parent traversal name must be rejected');
  assert.equal(fetcher.validateSkillName('.'), false, 'dot name must be rejected');
  assert.equal(fetcher.validateSkillName('valid-skill_1'), true);

  const fakeRepo = path.join(tempRoot, 'fake-remote-repo');
  await fs.outputFile(path.join(fakeRepo, 'skills', 'remote-demo', 'SKILL.md'), '---\nname: remote-demo\ndescription: Use when testing remote fetch.\n---\n# Demo\n');
  const remoteStoreDir = path.join(tempRoot, 'remote-store');
  const remoteState = stateMod.createDefaultState('test');
  const fetchResult = await fetcher.fetchAndStageRemoteSkills('acme/demo', {
    storeSkillsDir: remoteStoreDir,
    state: remoteState,
    fetcher: async () => ({ repoRoot: fakeRepo, ref: 'main', method: 'tarball' }),
  });
  assert.deepEqual(fetchResult.discovered, ['remote-demo']);
  assert.equal(await fs.pathExists(path.join(remoteStoreDir, 'remote-demo', 'SKILL.md')), true);

  // S1: subpath escaping checkout must throw
  await assert.rejects(
    () => fetcher.fetchAndStageRemoteSkills('acme/demo#main:../../outside', {
      storeSkillsDir: remoteStoreDir,
      state: remoteState,
      fetcher: async () => ({ repoRoot: fakeRepo, ref: 'main', method: 'tarball' }),
    }),
    /not found|escapes/i,
  );

  // S3: locally modified remote skill in store must be preserved on re-fetch
  await fs.appendFile(path.join(remoteStoreDir, 'remote-demo', 'SKILL.md'), '\nlocal edit');
  const refetchResult = await fetcher.fetchAndStageRemoteSkills('acme/demo', {
    storeSkillsDir: remoteStoreDir,
    state: remoteState,
    fetcher: async () => ({ repoRoot: fakeRepo, ref: 'main', method: 'tarball' }),
  });
  assert.deepEqual(refetchResult.preservedModified, ['remote-demo'], 'locally edited remote skill must not be overwritten');

  // S3: migrated remote skill without an ownership hash must also be preserved on re-fetch
  const unhashedRemoteState = stateMod.createDefaultState('test');
  unhashedRemoteState.skills.remoteSources['remote-demo'] = { repo: 'legacy-import', ref: 'unknown', subpath: '', method: 'legacy' };
  const unhashedRefetch = await fetcher.fetchAndStageRemoteSkills('acme/demo', {
    storeSkillsDir: remoteStoreDir,
    state: unhashedRemoteState,
    fetcher: async () => ({ repoRoot: fakeRepo, ref: 'main', method: 'tarball' }),
  });
  assert.deepEqual(unhashedRefetch.preservedModified, ['remote-demo'], 'migrated remote skill without ownership hash must not be overwritten');

  // 7. Model-friendly CLI flags, concurrent writes (S7), --no-pi precedence (S10), dry-run computer-use (S9)
  const cliEnv = {
    ...process.env,
    TAKOMI_TEST_HOME: testHome,
    TAKOMI_HOME_DIR: path.join(testHome, '.takomi-cli-e2e'),
    TAKOMI_STORE_PATH: path.join(testHome, '.takomi-cli-e2e'),
    TAKOMI_SKILLS_ROOT: path.join(testHome, '.agents-cli-e2e', 'skills'),
    NO_COLOR: '1',
  };

  // Non-TTY setup without flags fails fast with JSON instead of hanging
  let failedFast = false;
  try {
    await execFileAsync(process.execPath, [cliPath, 'setup', '--json'], { cwd: repoRoot, env: cliEnv });
  } catch (err) {
    failedFast = err.code === 1 && JSON.parse(err.stdout).ok === false;
  }
  assert.equal(failedFast, true, 'non-interactive setup without flags must fail fast instead of hanging');

  // S10: setup all --no-pi must not configure Pi
  const { stdout: noPiOut } = await execFileAsync(process.execPath, [cliPath, 'setup', 'all', '--no-pi', '--dry-run', '--json'], { cwd: repoRoot, env: cliEnv });
  const noPiPayload = JSON.parse(noPiOut);
  assert.equal(noPiPayload.ok, true);
  assert.equal(noPiPayload.plan.configurePi, false, 'setup all --no-pi must disable Pi setup');

  // S9: setup computer-use --dry-run must not fail or mutate
  const { stdout: cuDryOut } = await execFileAsync(process.execPath, [cliPath, 'setup', 'computer-use', '--dry-run', '--json'], { cwd: repoRoot, env: cliEnv });
  assert.equal(JSON.parse(cuDryOut).dryRun, true);

  // S7: Parallel skills add to claude and codex must both survive via state lock
  await Promise.all([
    execFileAsync(process.execPath, [cliPath, 'skills', 'add', 'convex', '--for', 'claude', '--json'], { cwd: repoRoot, env: cliEnv }),
    execFileAsync(process.execPath, [cliPath, 'skills', 'add', 'frontend-ui', '--for', 'codex', '--json'], { cwd: repoRoot, env: cliEnv }),
  ]);
  const { stdout: statusOut } = await execFileAsync(process.execPath, [cliPath, 'status', '--json'], { cwd: repoRoot, env: cliEnv });
  const statusPayload = JSON.parse(statusOut);
  assert.deepEqual(statusPayload.harnesses.find((h) => h.id === 'claude_code').overrides.add, ['convex'], 'concurrent claude override must survive');
  assert.deepEqual(statusPayload.harnesses.find((h) => h.id === 'codex').overrides.add, ['frontend-ui'], 'concurrent codex override must survive');

  // S7: Parallel pi extensions --enable commands must both survive via state lock
  await Promise.all([
    execFileAsync(process.execPath, [cliPath, 'pi', 'extensions', '--enable', 'oauth-router', '--yes', '--json'], { cwd: repoRoot, env: cliEnv }),
    execFileAsync(process.execPath, [cliPath, 'pi', 'extensions', '--enable', 'notify-sound', '--yes', '--json'], { cwd: repoRoot, env: cliEnv }),
  ]);
  const { stdout: piStatusOut } = await execFileAsync(process.execPath, [cliPath, 'pi', 'status', '--json'], { cwd: repoRoot, env: cliEnv });
  const piStatusPayload = JSON.parse(piStatusOut);
  const installedPiExt = piStatusPayload.extensions.filter((e) => e.installed).map((e) => e.id);
  assert.ok(installedPiExt.includes('oauth-router'), 'concurrent oauth-router enable must survive');
  assert.ok(installedPiExt.includes('notify-sound'), 'concurrent notify-sound enable must survive');

  // Verify pi extensions --preset core --dry-run --json
  const { stdout: piExtOut } = await execFileAsync(process.execPath, [cliPath, 'pi', 'extensions', '--preset', 'core', '--dry-run', '--json'], { cwd: repoRoot, env: cliEnv });
  const piExtPayload = JSON.parse(piExtOut);
  assert.equal(piExtPayload.ok, true);
  assert.deepEqual(piExtPayload.plan.desired, ['takomi-context-manager', 'takomi-runtime', 'takomi-subagents', 'takomi-vault']);

  console.log('✓ CLI v3 unified state, skills, Pi extensions, fetcher, locking, and flag tests passed');
} finally {
  await fs.remove(tempRoot);
}
