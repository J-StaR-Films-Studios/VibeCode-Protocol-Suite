# Takomi CLI v3 unified redesign

## Goal

Replace the fragmented multi-manifest Takomi CLI (`manifest.json`, `skills-manifest.json`, `pi-manifest.json`, legacy `.agent/workflows` and YAML flows, and the GitHub Contents API crawler) with a single cohesive CLI that:

- Tracks all Pi extensions, optional packs, skills, and linked harnesses in one state file (`~/.takomi/state.json`).
- Makes first-time setup obvious via one guided `takomi setup` command with a dry-run install plan preview before writing.
- Works both interactively (upgraded TUI picker with search, presets, and diff markers) and non-interactively via explicit flags, `--dry-run`, `--yes`, and `--json` for coding agents and scripts.
- Lets users toggle each Pi extension individually. Core selects `takomi-runtime`, `takomi-subagents`, `takomi-context-manager`, `takomi-vault`, and the Pi-managed `pi-codex-image-gen` package. Existing installs keep their saved extension selections.
- Uses a shared default skills list with per-harness `add` and `exclude` overrides (`--for <harness>`).
- Fetches remote GitHub skills via single-request tarball downloads (`codeload.github.com`) with `git clone --depth 1` fallback and atomic temp staging.

## Components and modules

| File | Responsibility |
|---|---|
| `src/cli.js` | Thin Commander entrypoint registering `setup`, `status`, `skills`, `pi`, `project`, `refresh`, `doctor`, `stats`, and `computer-use`. |
| `src/state.js` | Unified `~/.takomi/state.json` schema v3, automatic migration from legacy manifests, canonical `~/.takomi/skills/` store reconciliation, and per-harness skill resolution. |
| `src/harness.js` | Skills-only harness registry (`pi`, `claude_code`, `codex`, `cursor`, `antigravity`, `kilocode`, `windsurf`), alias resolution, ownership-safe sync, and drift inspection. |
| `src/pi-installer.js` | Granular bundled Pi extension catalog, inter-extension dependency resolution, selective install/uninstall reconciliation, and validation. |
| `src/pi-optional-features.js` | External Pi feature pack inspection, installation, and removal (`pi install` / `pi remove` with backed-up settings fallback). |
| `src/fetcher.js` | GitHub URL/shorthand parser, tarball downloader with `git clone --depth 1` fallback, multi-layout `SKILL.md` discovery, and atomic commit to store. |
| `src/skills-selection-tui.js` | Category tree TUI with `/` live search, `c`/`a`/`n` preset keys, `+new`/`-remove` diff markers, and detail footer. |
| `src/update-check.js` | Package manager detection (`npm`, `pnpm`, `bun`) for CLI self-update and post-upgrade handoff. |
| `src/commands/*` | Modular command handlers (`setup.js`, `status.js`, `skills.js`, `pi.js`, `doctor.js`, `refresh.js`, `project.js`, `common.js`). |

## Persistent data flow

1. First read in `src/state.js` loads `~/.takomi/state.json` or migrates legacy `manifest.json`, `skills-manifest.json`, and `pi-manifest.json`.
2. Bundled and remote skills are staged into `~/.takomi/skills/` with SHA-256 ownership hashes (`src/owned-tree.js` using `lstat`).
3. For each linked harness, `resolveEffectiveSkillsForHarness(state, harnessId)` computes `(shared - exclude) + add`, and `syncSkillsList()` materializes links or copies into the harness skills directory while preserving manual and modified skills.
4. Takomi copies bundled extensions into `~/.pi/agent/extensions/<id>` and asks Pi to install package-backed extensions into the active agent directory. The existing `state.pi.ownedExtensions` records a hash of the package declaration so deselection preserves manual installs and, unless forced, changes such as user pins or filters. No database or state schema change is needed.

## Cross-machine skill sync

Use `takomi skills adopt <name-or-path>` to bring a local skill into `~/.takomi/skills/`. Add `--draft --drafts-dir <path>` to keep a separate copy for curation. Set a default drafts directory with `takomi sync config --drafts-dir <path>`. Keep it outside Takomi-managed directories.

`takomi sync peers` discovers devices via Tailscale. Use `takomi sync peers --add <user@host>` to configure an SSH peer directly. `takomi sync push` sends the adopted skill bundle over SSH. `takomi sync pull` fetches it and reconciles the receiver's local store and linked harnesses. A pull-only peer cannot receive pushes. It can still pull if it has an SSH peer configured on its side. No Git remote or separate server is needed.

- `~/.takomi/state.json` tracks synced skill hashes, local renames, and migration warnings. The bundle carries skill files and local rename records, not the state file or harness settings.
- `~/.takomi/sync-config.json` stores peers, the drafts path, the local bundle revision, and each peer's last pulled revision and hash. Catch-up runs at launch and during refresh unless disabled with `takomi sync config --auto-catch-up off`. Use `takomi refresh --no-sync` to skip peer checks for one refresh.
- `assets/.agent/skills-migrations.json` ships release migrations. Refresh applies them before reconciling linked harnesses. It replaces unmodified copies, keeps modified copies for review, and leaves drafts in place. `takomi status`, `takomi doctor`, and `takomi sync status --json` report pending migration warnings.
