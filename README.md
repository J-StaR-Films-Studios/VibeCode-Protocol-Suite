# Takomi 

<div align="center">
  <h3>🎯 Stop Wrestling With AI. Start Building With Purpose.</h3>
  <p><em>The artisan's toolkit that transforms AI from chatbot to development partner</em></p>

  [![npm version](https://img.shields.io/npm/v/takomi?color=%23cb3837&label=npm)](https://www.npmjs.com/package/takomi)
  [![npm downloads](https://img.shields.io/npm/dm/takomi?color=%232b8a3e&label=downloads)](https://www.npmjs.com/package/takomi)
  [![GitHub stars](https://img.shields.io/github/stars/JStaRFilms/VibeCode-Protocol-Suite?style=flat&color=%23e3b341&label=stars)](https://github.com/JStaRFilms/VibeCode-Protocol-Suite)
  [![License: ISC](https://img.shields.io/npm/l/takomi?color=%234c1)](https://github.com/JStaRFilms/VibeCode-Protocol-Suite/blob/main/LICENSE)
</div>

---

## What Is Takomi?

**AI shouldn't feel like a chatbot. It should feel like a teammate.**

Takomi is a complete workflow system for collaborating with AI to build software. Think of yourself as the CEO, and your AI assistants as a specialized, high-performance development team — an Architect who plans, a Builder who implements, a Reviewer who catches mistakes, and an Orchestrator who coordinates them all.

This isn't prompt engineering. This is **orchestrated development** — a battle-tested collection of protocols, workflows, and skills that transform AI coding assistants into genuine project partners. It works across every major AI-powered IDE and even browser-based AI like ChatGPT and Claude.

---

## Takomi Code

See [Takomi Code](https://github.com/JStaRFilms/Takomi-Code) for the companion project.

---

## Features

- **🧠 160+ Skills Across 31 Suites** - Specialized capabilities from WebGL creative development to CommonKADS expert systems, AI video, and security audits, installed on demand
- **🔄 Universal IDE Sync** - Install once, sync to Antigravity, Claude Code, Codex, Cursor, Kilo Code, Pi, and Windsurf
- **🏗️ Full Project Lifecycle** - From genesis (planning) through design, build, and finalize, with verification gates at every step
- **🎭 Specialized Agent Modes** - Orchestrator, Architect, Coder, Debugger, Reviewer, each with purpose-built workflows
- **📦 Codex-Native Skills** - Use natural language (`use takomi genesis`), no slash commands required
- **🔌 Pi Harness Integration** - First-class Pi support with context management, model routing, and optional feature packs
- **🌐 Global Skills Router** - One `~/.takomi/` store, synced to every IDE via symlinks or copy

---

## Quick Start

```bash
npm install -g takomi
takomi setup
```

`takomi setup` scans your machine, lets you pick Pi extensions (core on by default, optional extensions toggleable and uninstallable) and IDE skills (shared default with per-IDE overrides), previews the install plan, and writes one unified state file at `~/.takomi/state.json`.

```bash
# Day-to-day usage
takomi                      # Launch Pi in your current project
takomi status               # See installed Pi extensions, packs, skills, and IDEs
takomi skills               # Interactive skill picker (search with /, presets c/a/n)
takomi pi extensions        # Toggle or uninstall Takomi-selected Pi extensions
takomi refresh              # Update Takomi CLI, Pi, and synced skills
takomi doctor --fix         # Diagnose and auto-fix drift or duplicate tools
```

All commands also support non-interactive flags (`--yes`, `--dry-run`, `--json`) so coding agents and scripts can run them without prompts:

```bash
takomi setup --pi --pi-ext core --skills core --harnesses detected --yes
takomi skills add convex hyperframes --for cursor,claude
takomi skills remove babysit-pr --for cursor
takomi pi extensions --enable oauth-router --disable notify-sound --yes
takomi status --json
```

<details>
<summary><strong>📋 More install options (Pi, Codex, per-project)</strong></summary>

### Pi Harness

```bash
takomi pi setup             # Install Pi CLI + pick Takomi extensions and feature packs
takomi pi extensions        # Enable, disable, or uninstall Takomi-selected Pi extensions
takomi pi features          # Install or remove optional Pi feature packs
cd my-project
takomi
```

The core preset selects `takomi-runtime`, `takomi-subagents`, `takomi-context-manager`, `takomi-vault`, and `pi-codex-image-gen`. Pi installs the image extension with `pi install npm:pi-codex-image-gen`. If you already set up Takomi, run `takomi pi extensions --enable pi-codex-image-gen --yes` to add it without changing your other selections. Use Pi 1.5.2 or newer and sign in with `/login codex-images` when you want to generate images. Set `PI_TELEMETRY=0` to disable the package's install and update telemetry.

Optional bundled extensions (unchecked by default): `oauth-router`, `notify-sound`, `antigravity-provider`, `takomi-computer-use` (Windows).

### Install and update Pi

For pinned dependencies, use the [official Pi installer](https://pi.dev/) on macOS, Linux, or Windows before running `takomi pi setup`. If you already installed Pi globally with npm, the same installer offers to migrate it. Restart your shell after migration and check `pi --version`. Takomi reuses an existing installation. If it can't find Pi, setup installs it with npm for non-interactive use.

`takomi refresh pi` and `takomi pi update` let Pi update itself via `pi update --self`. Takomi uses Pi on `PATH` first and checks the installer's `~/.pi/agent/bin` directory if `PATH` has no Pi. It then updates Pi-managed packages separately via `pi update --extensions`. If Pi tells you to use another manager, such as Nix, update it there and pass `--skip-pi-cli` to `refresh` or `--skip-cli` to `pi update`. Use `--skip-packages` to skip only the package step.

### Optional Windows desktop control

Computer use stays off until you opt in. It uses your installed Codex desktop runtime or a compatible stdio MCP already registered in `~/.pi/agent/mcp.json`.

```powershell
takomi setup computer-use
takomi computer-use doctor
```

Keep Codex open and Windows unlocked. Restart Pi after setup. The `takomi_computer_use` tool provides JavaScript execution, kernel reset, status, and the full safety instructions. App dialogs offer request, session, and permanent permission when the server supports those scopes. Remembered app access does not authorize destructive or sensitive actions.

For another MCP client, run `takomi computer-use config` and merge the printed registration into that client's MCP settings. That client must support form elicitation. Takomi does not edit Codex or other clients' configuration, patch Pi, or redistribute Codex binaries. Only one agent should send desktop input at a time.

See [desktop setup, existing-server reuse, and revocation](docs/features/Codex_Computer_Use.md).

### Codex Plugin Marketplace

Add the Takomi marketplace to Codex and browse plugins directly from the Codex UI:

**Add the marketplace source** - In Codex, go to **Plugins → Add plugin marketplace** and enter:

| Field | Value |
|-------|-------|
| **Source** | `JStaRFilms/VibeCode-Protocol-Suite` |
| **Git ref** | `main` |
| **Sparse paths** | `.agents/plugins`<br>`plugins` |

> **Tip:** For the full J StaR plugin catalog, use `.agents/plugins` and `plugins` as sparse paths instead.

Once added, search for "TakomiFlow" or "takomi-codex" inside the Codex plugin browser and install.

You can also use Takomi skills with natural language, no slash commands needed:

```text
use takomi
use takomi genesis
continue build with takomi
```

See [Takomi Codex Onboarding](docs/takomi-codex-onboarding.md) for activation, policy loading, roadbooks, and troubleshooting.

### Per-Project Setup

Drop project-local Agent Skills into `.agents/skills/` (and optionally `.pi/`) for a single repository:

```bash
takomi project init --skills core --yes
```

</details>

<details>
<summary><strong>🔌 TakomiFlow (Google Flow Assets)</strong></summary>

TakomiFlow packages Google Flow image/video generation as a Codex plugin with MCP tools plus a CLI fallback. It can generate Flow keyframes, short video shots, moodboards, collect downloaded assets, extract review frames, and record Flow project URLs.

```powershell
.\scripts\install-takomi-flow.ps1 -InstallDependencies
```

See [TakomiFlow Onboarding](docs/takomi-flow-onboarding.md) and [TakomiFlow Public Distribution](docs/takomi-flow-public-distribution.md).

</details>

---

## Skill Ecosystem

Think of skills as specialized team members you can summon on demand. Takomi ships **160+ skills across 31 curated suites** organized by category.

### Core Skills (Default Install)

```
takomi                 grill-me               sync-docs
code-review            security-audit         avoid-feature-creep
agent-recovery         git-commit-generation  unslop
babysit-pr             delivery-loops
```

### Install More Skills

```bash
# Interactive browser - pick what you need
takomi setup skills

# Or via the external skills CLI
npx -y skills add https://github.com/JStaRFilms/VibeCode-Protocol-Suite
```

<details>
<summary><strong>📚 Full skill categories</strong></summary>

**Frontend / UI** - `frontend-ui` (`creative-web-development` WebGL/Three.js/GLSL/GSAP, `prototyping-variants`, `brand-identity`, `frontend-design`, `ui-ux-pro-max`, `21st-dev-components`, `web-design-guidelines`, `building-native-ui`, `figma`, `stitch`, `component-analysis`, `webapp-testing`)

**Agent Engineering & Prompting** - `agent-engineering` (`skill-curator`, `skill-creator`, `source-to-skill`, `expert-system-engineer` CommonKADS/MYCIN, `domain-modeling`, `conversation-to-spec`, `spawn-task`, `to-questionnaire`, `arena`, `automate-me`, `reflect`, `create-verification-skill`, `maintain-verification-skill`, `subagent-driven-development`, `prompt-engineering`, `optimize-agent-context`, `writing-for-agents`, `crafting-effective-readmes`)

**Code Intelligence & Comprehension** - `code-intelligence` (`why` decision archaeology, `how` runtime traces, `blast-radius`, `diagnosing-bugs`, `teach`, `show-me-your-work`)

**Engineering Principles** - `engineering-principles` (21 foundational discipline principles: `boundary-discipline`, `build-the-lever`, `model-the-domain`, `type-system-discipline`, `guard-the-context-window`, `prove-it-works`, `subtract-before-you-add`, and more)

**Developer / Frameworks** - `web-dev-standards` (`nextjs-standards`, `typescript-standards`, `test-driven-development`, `codebase-design`, `interactive-wizard`, `monorepo-management`, `upgrading-expo`, `shared-resend-portfolio`), `tailscale` (`html-private-pages`, `tailscale-app-serve`), `ai-sdk`, `git-github-tools` (`file-pr`, `leaving-pr-comments`, `takeover`, `modernize`, `branch-review`, `resolving-merge-conflicts`, `issue-pr-triage`, `git-worktree`, `git-environments`), `context7`, `cos`, `jules`, `anti-gravity`, `wait-what`, `bro`, `poteto-mode`

**Security & Web Audits** - `security-audit`, `audit-website`

**Convex Suite** - `convex` (`convex-agents`, `convex-best-practices`, `convex-component-authoring`, `convex-cron-jobs`, `convex-file-storage`, `convex-functions`, `convex-http-actions`, `convex-migrations`, `convex-realtime`, `convex-schema-validator`, `convex-security-audit`, `convex-security-check`)

**Video / Motion / Art** - `hyperframes` (19 video creation and animation sub-skills), `remotion` (`remotion`, `remotion-real-ui-video`), `zack-d-films-production-suite`, `algorithmic-art`

**AI Media / Content Creation** - `ai-media` (`ai-avatar-video`, `ai-marketing-videos`, `ai-podcast-creation`, `ai-product-photography`, `ai-social-media-content`, `ai-voice-cloning`, `photo-book-builder`, `google-flow`)

**Marketing / SEO / Growth** - `marketing-growth` (`copywriting`, `marketing-ideas`, `pricing-strategy`, `programmatic-seo`, `seo-ready`, `social-content`, `twitter-automation`, `google-trends`, `domain-name-brainstormer`, `global-brand-namer`, `youtube-pipeline`)

**Docs / Office / Extraction** - `office-docs` (`pdf`, `docx`, `pptx`, `xlsx`, `technical-writing`), `high-fidelity-extraction`

</details>

---

## Workflows & Modes

### Project Lifecycle

| Command | What It Does |
|---------|--------------|
| `/vibe-genesis` | Architect a new project — PRD, issues, guidelines |
| `/vibe-design` | Generate design system and page mockups |
| `/vibe-build` | Scaffold and build with verification gates |
| `/vibe-continueBuild` | Resume work in a new chat session |
| `/vibe-finalize` | Final verification and handoff report |
| `/reverse_genesis` | Onboard AI to an existing codebase |

### Specialized Modes

| Command | Role | When to Use |
|---------|------|-------------|
| `/mode-orchestrator` | Coordinator | Complex multi-agent projects |
| `/mode-architect` | Planner | System design before coding |
| `/mode-code` | Implementer | Day-to-day coding |
| `/mode-debug` | Diagnostician | Hard-to-find bugs |
| `/mode-ask` | Analyst | Explain without changing code |
| `/mode-review` | Reviewer | Pre-commit quality gates |

### Daily Commands

| Command | What It Does |
|---------|--------------|
| `/vibe-primeAgent` | Load project context at session start |
| `/vibe-spawnTask` | Break down complex features into tasks |
| `/vibe-syncDocs` | Update docs after code changes |
| `/escalate` | Generate escalation report when stuck |
| `/migrate` | Transfer context to a new session |

---

## Supported IDEs

Install once into `~/.takomi/skills/` and sync to each harness automatically (with optional per-harness `--for` overrides).

| Harness | Skills Path |
|---------|-------------|
| **Pi / Shared** | `~/.agents/skills/` |
| **Claude Code** | `~/.claude/skills/` |
| **Codex** | `~/.codex/skills/` |
| **Cursor** | `~/.cursor/skills/` |
| **Antigravity** | `~/.gemini/config/skills/` |
| **Kilo Code** | `~/.kilocode/skills/` |
| **Windsurf** | `~/.codeium/windsurf/skills/` |

<details>
<summary><strong>🔧 CLI reference</strong></summary>

| Command | What It Does |
|---------|--------------|
| `takomi` | Launch Pi in the current project |
| `takomi setup` | Guided setup wizard (or non-interactive with `--pi`, `--pi-ext`, `--skills`, `--harnesses`, `--yes`) |
| `takomi status [--json]` | See installed Pi extensions, optional packs, skills, and connected harnesses |
| `takomi skills` | Interactive skill picker (or `list`, `add`, `remove`, `preset`, `sync` with `--for <harness>`) |
| `takomi pi` | Manage Pi (`status`, `setup`, `extensions`, `features`, `update`, `computer-use`) |
| `takomi project init` | Scaffold project-local `.agents/skills/` and optional `.pi/` |
| `takomi refresh [all\|cli\|pi\|skills]` | Update Takomi CLI, Pi and its extensions, and synced skills (`update` alias) |
| `takomi doctor [--fix] [--dev] [--json]` | Run installation diagnostics and auto-fix drift |
| `takomi computer-use doctor\|config\|disable` | Check, export, or disable Windows desktop MCP integration |
| `takomi stats` | Inspect token, model, project, tool, and subagent usage stats |

</details>

<details>
<summary><strong>🧩 Context Manager (Pi)</strong></summary>

Takomi ships a Pi-native `takomi-context-manager` extension that reduces prompt bloat with progressive context loading:

- Skill names are always visible; descriptions and full `SKILL.md` files load only when needed
- Tools: `skill_manifest`, `skill_load`, `policy_manifest`, `policy_load`, `context_report`
- `/takomi routing` is the source of truth for model-routing policy
- `/context-report` shows prompt compaction, loaded skills/policies, blocked actions, and diagnostics
- Supports `mode: "summary" | "verbose" | "problems"`

</details>

---

## Repository Structure

| Folder | Purpose | Who It's For |
|--------|---------|--------------|
| **`.agent/`** | Workflows & Skills for agentic IDEs | Cursor, Windsurf, Gemini Code Assist |
| **`Legacy (Manual Method)/`** | Copy-paste prompts & protocols | Browser AI users |
| **`Deep_Source_Prompts/`** | Reference docs & source materials | Contributors, prompt engineers |

---

## Philosophy

- **Structured Collaboration** — Clear roles for each AI agent, not free-form chatting
- **Documentation-Driven** — Every project gets proper docs, issues, and roadmaps
- **Verification Gates** — `tsc --noEmit` after every edit, 1:1 feature-to-issue mapping
- **Scalable** — Works for tiny scripts or enterprise applications
- **Own Your Stack** — No vendor lock-in, works across every major IDE

---

## Contributing

This is a living system. If you discover improvements:

1. Test your changes with real projects
2. Add reference materials to `Deep_Source_Prompts/` if needed
3. Create workflows in `.agent/workflows/` for agentic IDEs
4. Update legacy prompts in `Legacy (Manual Method)/` for browser users
5. Open a [GitHub Issue](https://github.com/JStaRFilms/VibeCode-Protocol-Suite/issues) with your proposed changes

---

<details>
<summary><strong>🙏 Acknowledgements</strong></summary>

Takomi-original skills, workflows, and runtime extensions — including `21st-dev-components` — are authored and maintained by **J StaR Films Studios**.

| Source | Skills / Packages |
|--------|-------------------|
| **[Pi](https://github.com/earendil-works/pi)** by Mario Zechner / Earendil Works | MIT-licensed coding-agent runtime powering the Pi-native Takomi harness |
| **[Anthropic Skills](https://github.com/anthropics/skills)** | Office Suite (PDF/DOCX/PPTX/XLSX), Frontend Design, Webapp Testing, Algorithmic Art, Monorepo Management, Skill Creator |
| **[Inference.sh](https://github.com/inference-sh/skills)** | Marketing Videos, Voice Cloning, Social Content, Twitter Automation, Product Photography, Prompt Engineering |
| **[Marketing Skills](https://github.com/coreyhaines31/marketingskills)** | Copywriting, Pricing Strategy, Social Strategy, Programmatic SEO, Marketing Ideas |
| **[Expo](https://github.com/expo/skills)** | Building Native UI, Upgrading Expo |
| **[Vercel AI SDK](https://github.com/vercel/ai)** | AI SDK reference, Web Design Guidelines |
| **[UI/UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)** | Premium design intelligence |
| **[Remotion](https://github.com/remotion-dev/skills)** | Programmatic video creation |
| **[HyperFrames](https://github.com/heygen-com/hyperframes)** | HTML-native video creation and animation framework: HyperFrames core, keyframes, creative, media OS, animation engine, registry, CLI, and specialized creator workflows (product launch, website showcase, faceless explainer, music video, PR walkthrough, overlays, captions) |
| **[Subagent Development](https://github.com/obra/superpowers)** | Advanced implementation planning |
| **[Context7](https://github.com/upstash/context7)** | Library documentation fetcher |
| **[Audit Website](https://github.com/squirrelscan/skills)** | Professional website auditor |
| **[Convex Skills](https://github.com/waynesutton/convexskills)** | Full Convex suite (Functions, Schema, Realtime, Agents, File Storage, Migrations, HTTP Actions, Cron, Components, Security) |
| **[Google Stitch](https://github.com/google-labs-code/stitch-skills)** | Design-to-code suite (design-md, enhance-prompt, stitch-loop, react-components, shadcn-ui) |
| **[Jules](https://github.com/sanjay3290/ai-skills)** | Google Jules AI agent delegation |
| **[pi-subagents](https://github.com/nicobailon/pi-subagents)** by Nico Bailon | Pi extension for delegated subagent runs |
| **[rpiv-ask-user-question](https://github.com/juicesharp/rpiv-mono)** by juicesharp | Structured user questions (optional Pi pack) |
| **[rpiv-todo](https://github.com/juicesharp/rpiv-mono)** by juicesharp | Live todo overlays (optional Pi pack) |
| **[pi-chrome](https://github.com/tianrendong/pi-chrome)** by tianrendong | Browser automation (optional Pi pack) |
| **[pi-markdown-preview](https://github.com/omaclaren/pi-markdown-preview)** by omaclaren | Markdown/LaTeX previews (optional Pi pack) |
| **[context-mode](https://github.com/mksglu/context-mode)** by Mert Koseoğlu | External context-window project (not bundled) |
| **[kilocode](https://github.com/Kilo-Org/kilocode)** by Kilo-Org | Git commit generation |
| **[tstack](https://github.com/t3dotgg/tstack)** by Theo Browne | Delivery loops (`full-send`, `full-stop`, `sol-loop`, `council`), PR workflows (`file-pr`, `leaving-pr-comments`, `modernize`, `takeover`), and `babysit-pr` watcher patterns |

</details>

## License

Takomi is licensed under the [ISC License](LICENSE). Feel free to use, modify, and share. The goal is to improve AI-human collaboration for everyone.

---

<div align="center">
  <p><strong>Less chatting with bots. More shipping code.</strong></p>
  <p><em>Engineered with ❤️ by J StaR Films Studios for developers who take craftsmanship seriously.</em></p>
</div>
