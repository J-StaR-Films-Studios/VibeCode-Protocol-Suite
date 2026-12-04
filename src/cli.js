import { Command } from 'commander';
import fs from 'fs-extra';
import prompts from 'prompts';
import pc from 'picocolors';
import { PATHS } from './utils.js';
import { launchTakomiHarness } from './pi-harness.js';
import { notifyIfTakomiUpdateAvailable } from './update-check.js';
import { checkAndCatchUpFromPeers } from './sync-transport.js';
import { printTakomiStats } from './takomi-stats.js';
import { isInteractiveTerminal } from './commands/common.js';
import { runStatusCommand } from './commands/status.js';
import { runSetupCommand } from './commands/setup.js';
import {
  runSkillsAddCommand,
  runSkillsAdoptCommand,
  runSkillsInteractiveCommand,
  runSkillsListCommand,
  runSkillsPresetCommand,
  runSkillsRemoveCommand,
  runSkillsRenameCommand,
  runSkillsSyncCommand,
} from './commands/skills.js';
import {
  runSyncConfigCommand,
  runSyncExportCommand,
  runSyncHeadCommand,
  runSyncPeersCommand,
  runSyncPullCommand,
  runSyncPushCommand,
  runSyncReceiveCommand,
  runSyncStatusCommand,
} from './commands/sync.js';
import {
  runComputerUseAction,
  runPiExtensionsCommand,
  runPiFeaturesCommand,
  runPiStatusCommand,
  runPiUpdateCommand,
} from './commands/pi.js';
import { runDoctorCommand } from './commands/doctor.js';
import { runRefreshCommand, runRefreshInstalledCommand } from './commands/refresh.js';
import { runProjectInitCommand } from './commands/project.js';

const packageJson = await fs.readJson(PATHS.packageJson);
const VERSION = packageJson.version;
const program = new Command();

program
  .name('takomi')
  .description('Pi harness, extensions, and Agent Skills manager.')
  .version(VERSION)
  .addHelpText('after', `
Quick start:
  takomi setup                          Guided setup (Pi + extensions + IDE skills)
  takomi status                         See everything installed across Pi and your IDEs
  takomi sync peers                     Pair machines over Tailscale or SSH for skill sync
  takomi                                Launch Pi in the current project

Model-friendly / non-interactive examples:
  takomi setup --pi --pi-ext core --skills core --harnesses detected --yes
  takomi skills add convex --for cursor,claude
  takomi skills adopt my-skill --draft --push
  takomi skills rename old-skill new-skill --push
  takomi skills remove babysit-pr --for cursor
  takomi sync peers --add user@workstation
  takomi sync push
  takomi sync pull workstation --dry-run
  takomi pi extensions --enable oauth-router --disable notify-sound --yes
  takomi status --json
  takomi doctor --fix --json
`);

// takomi setup [target]
program
  .command('setup [target]')
  .description('Guided setup wizard, or non-interactive setup via flags (targets: pi, skills, all, computer-use)')
  .option('--pi', 'Configure Pi CLI and extensions')
  .option('--no-pi', 'Skip Pi configuration')
  .option('--pi-ext <list>', 'Pi extensions: core, all, none, or comma-separated IDs')
  .option('--pi-features <list>', 'Optional external Pi packs: recommended, all, none, or comma-separated IDs')
  .option('--skip-packages', 'Skip running `pi update --extensions`')
  .option('--skills <list>', 'Shared skills: core, all, none, or comma-separated skill names')
  .option('--harnesses <list>', 'Harnesses to sync: detected, all, or comma-separated names (pi,claude,codex,cursor,...)')
  .option('--sync-mode <mode>', 'Harness sync mode: auto, symlink, or copy')
  .option('--server <name>', 'Computer-use: reuse a compatible server from user-level Pi mcp.json')
  .option('--codex-cli <path>', 'Computer-use: use an explicit Codex .exe or codex.js path')
  .option('-f, --force', 'Replace colliding or locally modified Takomi skills and extensions')
  .option('--dry-run', 'Preview the install plan without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((target, options) => runSetupCommand(target, options, { version: VERSION }));

// takomi status
program
  .command('status')
  .description('Show installed Pi extensions, optional packs, skills, and connected harnesses')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runStatusCommand({ version: VERSION, json: Boolean(options.json) }));

// takomi skills
const skillsCmd = program
  .command('skills')
  .description('Browse, add, adopt, rename, remove, or sync Agent Skills across harnesses')
  .addHelpText('after', `
Examples:
  takomi skills list --installed
  takomi skills add convex --for cursor,claude
  takomi skills adopt my-skill --push
  takomi skills adopt ./my-rough-skill --draft --push
  takomi skills rename old-name new-name --push
  takomi skills remove old-name
  takomi skills sync
`)
  .option('--for <harnesses>', 'Target specific harness(es) as per-harness overrides')
  .option('--sync-mode <mode>', 'Harness sync mode: auto, symlink, or copy')
  .option('-f, --force', 'Replace colliding or locally modified Takomi skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('-y, --yes', 'Confirm removals without prompting')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runSkillsInteractiveCommand(options, { version: VERSION }));

skillsCmd
  .command('list')
  .description('List bundled, imported, and synced skills with install status')
  .option('--category <id>', 'Filter by category ID')
  .option('--installed', 'Show installed skills only')
  .option('--for <harness>', 'Show effective install status for one harness')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runSkillsListCommand(cmd.optsWithGlobals(), { version: VERSION }));

skillsCmd
  .command('add <items...>')
  .description('Add skills by name, preset (core, all), category:<id>, or GitHub repo (owner/repo or URL)')
  .option('--for <harnesses>', 'Apply only to specific harness(es) as overrides')
  .option('--sync-mode <mode>', 'Harness sync mode: auto, symlink, or copy')
  .option('-f, --force', 'Replace colliding or locally modified Takomi skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((items, _options, cmd) => runSkillsAddCommand(items, cmd.optsWithGlobals(), { version: VERSION }));

skillsCmd
  .command('adopt <target>')
  .description('Copy an existing local skill into the Takomi sync store')
  .option('--name <name>', 'Use a different skill name in the store')
  .option('--draft', 'Also keep a copy in the drafts directory')
  .option('--drafts-dir <path>', 'Use this drafts directory for this adoption')
  .option('--for <harnesses>', 'Apply only to specific harnesses as overrides')
  .option('--push', 'Push the updated bundle to configured peers')
  .option('-f, --force', 'Replace colliding or locally modified skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('--json', 'Output machine-readable JSON')
  .action((target, _options, cmd) => runSkillsAdoptCommand(target, cmd.optsWithGlobals(), { version: VERSION }));

skillsCmd
  .command('rename <oldName> <newName>')
  .description('Rename a synced skill and record the rename for peers')
  .option('--push', 'Push the rename to configured peers')
  .option('-f, --force', 'Replace an existing skill at the new name')
  .option('--dry-run', 'Preview changes without writing files')
  .option('--json', 'Output machine-readable JSON')
  .action((oldName, newName, _options, cmd) => runSkillsRenameCommand(oldName, newName, cmd.optsWithGlobals(), { version: VERSION }));

skillsCmd
  .command('remove <items...>')
  .alias('rm')
  .description('Remove skills globally, or exclude them from specific harness(es) with --for')
  .option('--for <harnesses>', 'Exclude only for specific harness(es)')
  .option('--sync-mode <mode>', 'Harness sync mode: auto, symlink, or copy')
  .option('-f, --force', 'Remove even locally modified Takomi-owned skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((items, _options, cmd) => runSkillsRemoveCommand(items, cmd.optsWithGlobals(), { version: VERSION }));

skillsCmd
  .command('preset <name>')
  .description('Set skills to a preset: core, all, or none')
  .option('--for <harnesses>', 'Apply preset as overrides for specific harness(es)')
  .option('--sync-mode <mode>', 'Harness sync mode: auto, symlink, or copy')
  .option('-f, --force', 'Replace or remove colliding and locally modified Takomi skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((name, _options, cmd) => runSkillsPresetCommand(name, cmd.optsWithGlobals(), { version: VERSION }));

skillsCmd
  .command('sync')
  .description('Reconcile ~/.takomi/skills to linked (or specified) harnesses')
  .option('--for <harnesses>', 'Sync specific harness(es) and link them')
  .option('--sync-mode <mode>', 'Harness sync mode: auto, symlink, or copy')
  .option('-f, --force', 'Replace colliding or locally modified Takomi skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runSkillsSyncCommand(cmd.optsWithGlobals(), { version: VERSION }));

// takomi sync
const syncCmd = program
  .command('sync')
  .description('Sync adopted skills across machines over SSH and Tailscale')
  .addHelpText('after', `
Examples:
  takomi sync peers                                   Discover Tailscale peers and pair coding machines
  takomi sync peers --add user@host                   Add an SSH peer manually
  takomi sync peers --windows-ssh-help                Print PowerShell commands to enable Windows OpenSSH Server
  takomi sync config --drafts-dir ./drafts            Set your local drafts folder (never synced)
  takomi sync push                                    Push synced skills and renames to all SSH peers
  takomi sync pull                                    Pull updates from reachable SSH peers
  takomi sync status                                  Inspect peers, bundle revision, drafts, and warnings
`);

syncCmd
  .command('peers')
  .description('Discover Tailscale peers or manage configured SSH peers')
  .option('--list', 'List configured peers')
  .option('--add <host>', 'Add a peer by hostname or user@host')
  .option('--user <user>', 'SSH account on the peer')
  .option('--name <name>', 'Display name for the peer')
  .option('--os <os>', 'Remote OS, such as linux, macos, or windows')
  .option('--pull-only', 'Record a peer that can only pull from this machine')
  .option('--remove <idOrHost>', 'Remove a configured peer by ID or host')
  .option('--windows-ssh-help', 'Show how to enable OpenSSH Server on Windows')
  .option('-y, --yes', 'Save the selected peers without confirmation')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runSyncPeersCommand(options, { version: VERSION }));

syncCmd
  .command('config')
  .description('Show or change drafts and auto catch-up settings')
  .option('--drafts-dir <path>', 'Set the directory for draft skills')
  .option('--clear-drafts-dir', 'Unset the drafts directory without deleting files')
  .option('--auto-catch-up <on|off>', 'Enable or disable automatic peer checks at launch and during refresh')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runSyncConfigCommand(options));

syncCmd
  .command('push [peer]')
  .description('Send the local skill bundle to one peer or all configured peers')
  .option('-f, --force', 'Replace manual or modified skills on the peer')
  .option('--dry-run', 'Preview changes without writing files')
  .option('--json', 'Output machine-readable JSON')
  .action((peer, options) => runSyncPushCommand(peer, options, { version: VERSION }));

syncCmd
  .command('pull [peer]')
  .description('Apply a skill bundle from one peer or all reachable SSH peers')
  .option('-f, --force', 'Replace manual or modified local skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('--json', 'Output machine-readable JSON')
  .action((peer, options) => runSyncPullCommand(peer, options, { version: VERSION }));

syncCmd
  .command('status')
  .description('Show bundle revision, drafts, and peer status')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runSyncStatusCommand(options, { version: VERSION }));

syncCmd
  .command('receive')
  .description('Read and apply an encoded skill bundle from stdin')
  .option('-f, --force', 'Replace manual or modified local skills')
  .option('--dry-run', 'Preview changes without writing files')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runSyncReceiveCommand(options, { version: VERSION }));

syncCmd
  .command('export')
  .description('Write the encoded local skill bundle to stdout')
  .action((options) => runSyncExportCommand(options, { version: VERSION }));

syncCmd
  .command('head')
  .description('Write the local bundle summary as JSON')
  .option('--json', 'Output machine-readable JSON (the default)')
  .action((options) => runSyncHeadCommand(options, { version: VERSION }));

// takomi pi
const piCmd = program
  .command('pi')
  .description('Manage Pi CLI, bundled Takomi extensions, and optional feature packs')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runPiStatusCommand({ version: VERSION, json: Boolean(options.json) }));

piCmd
  .command('status')
  .description('Show Pi CLI, extensions, and feature pack status')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runPiStatusCommand({ version: VERSION, json: Boolean(cmd.optsWithGlobals().json) }));

piCmd
  .command('setup')
  .description('Install Pi CLI and configure Takomi extensions and feature packs')
  .option('--pi-ext <list>', 'Pi extensions: core, all, none, or comma-separated IDs')
  .option('--pi-features <list>', 'Optional external Pi packs: recommended, all, none, or comma-separated IDs')
  .option('--skip-packages', 'Skip running `pi update --extensions`')
  .option('-f, --force', 'Overwrite locally modified Takomi extensions')
  .option('--dry-run', 'Preview without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runSetupCommand('pi', { ...cmd.optsWithGlobals(), pi: true }, { version: VERSION }));

piCmd
  .command('extensions')
  .alias('ext')
  .description('Enable, disable, or uninstall Takomi-selected Pi extensions')
  .option('--preset <name>', 'Extension preset: core, all, or none')
  .option('--enable <ids>', 'Comma-separated extension IDs to enable')
  .option('--disable <ids>', 'Comma-separated extension IDs to disable/uninstall')
  .option('--force', 'Overwrite or remove locally modified Takomi extensions')
  .option('--dry-run', 'Preview changes without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runPiExtensionsCommand(cmd.optsWithGlobals(), { version: VERSION }));

piCmd
  .command('features')
  .description('Install or remove optional external Pi feature packs')
  .option('--preset <name>', 'Feature pack preset: recommended, all, or none')
  .option('--enable <ids>', 'Comma-separated feature pack IDs to install')
  .option('--disable <ids>', 'Comma-separated feature pack IDs to remove')
  .option('--dry-run', 'Preview changes without writing files')
  .option('-y, --yes', 'Apply without confirmation prompts')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runPiFeaturesCommand(cmd.optsWithGlobals(), { version: VERSION }));

piCmd
  .command('update')
  .description('Update Pi CLI, enabled Takomi extensions, and Pi-managed packages')
  .option('--skip-cli', 'Skip installing or self-updating Pi')
  .option('--skip-packages', 'Do not run `pi update --extensions`')
  .option('-f, --force', 'Overwrite locally modified Takomi extensions')
  .option('--json', 'Output machine-readable JSON')
  .action((_options, cmd) => runPiUpdateCommand(cmd.optsWithGlobals(), { version: VERSION }));

piCmd
  .command('computer-use <action>')
  .description('Windows desktop MCP: setup, doctor, config, or disable')
  .option('--server <name>', 'Reuse a compatible server from user-level Pi mcp.json')
  .option('--codex-cli <path>', 'Use an explicit Codex .exe or codex.js path')
  .option('-y, --yes', 'Confirm setup in non-interactive runs')
  .option('--json', 'Output machine-readable JSON')
  .action((action, _options, cmd) => runComputerUseAction(action, cmd.optsWithGlobals()));

// Direct top-level shortcut for computer-use (preserved for existing tooling/tests)
program
  .command('computer-use <action>')
  .description('Windows desktop MCP: setup, doctor, config, or disable')
  .option('--server <name>', 'Reuse a compatible server from user-level Pi mcp.json')
  .option('--codex-cli <path>', 'Use an explicit Codex .exe or codex.js path')
  .option('-y, --yes', 'Confirm setup in non-interactive runs')
  .option('--json', 'Output machine-readable JSON')
  .action((action, options) => runComputerUseAction(action, options));

// takomi project
const projectCmd = program
  .command('project')
  .description('Manage project-local .agents/skills and .pi scaffolding');

projectCmd
  .command('init')
  .description('Scaffold project-local .agents/skills (and optional .pi)')
  .option('--dir <path>', 'Target project directory')
  .option('--skills <list>', 'Skills: core, all, none, or comma-separated names')
  .option('--pi', 'Also copy project-local .pi runtime files')
  .option('--dry-run', 'Preview without writing files')
  .option('-y, --yes', 'Apply without prompting')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runProjectInitCommand(options));

// takomi refresh / update
program
  .command('refresh [target]')
  .alias('update')
  .description('Update Takomi CLI, Pi and its extensions, and synced skills (targets: all, cli, pi, skills)')
  .option('--no-cli', 'Skip upgrading the global takomi CLI package')
  .option('--no-sync', 'Skip checking peers for skill updates')
  .option('--skip-pi-cli', 'Skip installing or self-updating Pi')
  .option('--skip-packages', 'Skip running `pi update --extensions`')
  .option('-f, --force', 'Replace colliding or locally modified Takomi skills and extensions')
  .option('--json', 'Output machine-readable JSON')
  .action((target, options) => runRefreshCommand(target, options, { version: VERSION }));

program
  .command('__refresh-installed [target]', { hidden: true })
  .option('--no-sync', 'Skip checking peers for skill updates')
  .option('--skip-pi-cli', 'Skip installing or self-updating Pi')
  .option('--skip-packages', 'Skip running `pi update --extensions`')
  .option('-f, --force', 'Replace colliding or locally modified Takomi skills and extensions')
  .option('--json', 'Output machine-readable JSON')
  .action((target, options) => runRefreshInstalledCommand(target, options, { version: VERSION }));

// takomi doctor
program
  .command('doctor')
  .description('Diagnose Pi harness, skills store, and connected harnesses')
  .option('--fix', 'Auto-fix safe issues (hide raw pi-subagents, resync drifted harnesses)')
  .option('--dev', 'Include repository/packaging maintainer checks')
  .option('--json', 'Output machine-readable JSON')
  .action((options) => runDoctorCommand(options, { version: VERSION }));

// takomi stats
program
  .command('stats [view]')
  .description('Show Takomi token, model, project, session, tool, and subagent usage stats')
  .option('--json', 'Print machine-readable JSON')
  .option('--full', 'Print the detailed debug-style stats view')
  .option('--home <path>', 'Override home directory for Pi history scanning')
  .option('--cwd <path>', 'Override project directory for project-local stats')
  .option('--sessions-root <paths>', 'Additional session JSONL root(s), separated by ; on Windows or : on POSIX')
  .option('--project-root <paths>', 'Discover project-local .pi/takomi and .pi/agent/sessions roots under these path(s)')
  .option('--run-history <path>', 'Additional subagent run-history JSONL file')
  .option('--stats-config <path>', 'Local stats config JSON file')
  .option('--since <date|range>', 'Filter from YYYY-MM-DD or relative range like 7d, 4w, 3m')
  .option('--limit <n>', 'Rows per section', '8')
  .option('-s, --static', 'Print static terminal view')
  .option('--plain', 'Print static terminal view')
  .option('-i, --interactive', 'Launch interactive TUI')
  .option('--tui', 'Launch interactive TUI')
  .option('-w, --watch', 'Watch active session in real time')
  .option('--web', 'Launch lightweight self-contained Takomi stats web dashboard')
  .option('--no-open', 'Do not automatically open the browser for the web dashboard')
  .action((view, options) => printTakomiStats({ ...options, view, limit: Number(options.limit) || 8 }));

function catchUpSkillsInBackground() {
  setTimeout(() => {
    checkAndCatchUpFromPeers({ version: VERSION })
      .then(({ pulled }) => {
        const changed = pulled.filter(({ result }) => (
          result.added.length || result.updated.length || result.migrations?.migrated?.length
        ));
        if (changed.length > 0) {
          console.log(pc.green(`\nTakomi synced skills from ${changed.map(({ peer }) => peer.name).join(', ')}.`));
        }
      })
      .catch(() => {});
  }, 0).unref?.();
}

if (process.argv.length <= 2) {
  notifyIfTakomiUpdateAvailable(VERSION);
  catchUpSkillsInBackground();
  const exitCode = await launchTakomiHarness(process.cwd(), {
    onNeedsSetup: isInteractiveTerminal()
      ? async (reason) => {
          console.log(pc.yellow(`\n${reason}`));
          const response = await prompts({
            type: 'confirm',
            name: 'run',
            message: 'Run `takomi setup` now?',
            initial: true,
          });
          if (!response.run) return false;
          const result = await runSetupCommand(undefined, {}, { version: VERSION });
          return Boolean(result?.ok && result?.pi);
        }
      : undefined,
  });
  process.exitCode = exitCode;
} else {
  try {
    await program.parseAsync();
  } catch (error) {
    console.error(pc.red(`Error: ${error.message}`));
    process.exitCode = 1;
  }
}
