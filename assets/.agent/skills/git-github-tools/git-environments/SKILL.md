---
name: git-environments
description: Use when bootstrapping a collaboration-ready project or retrofitting Git branch workflows, isolated development/Preview/QA/Production environments, secrets, CI checks, release workflows, and human/agent collaboration. Interview the user, propose a plan, and implement only after approval.
author: J StaR Films
coauthored: J StaR Films / Takomi
version: 1.0.0
---

# Git environments

Make the project safe for humans and their agents to develop, test and release together. Adapt to the actual stack and budget. Installing or invoking this skill grants no infrastructure or deployment authority.

## 1. Inspect without changing state

Read repository instructions and inspect tracked configuration, scripts, branch/worktree metadata, CI, hosting and existing setup/release docs. Preserve unrelated work. Inspect secret names and bindings, not secret values. Use private credential-entry tools when credentials become necessary; never request them in chat.

Identify what is implemented, documented, optional, missing or unverified. Local refs may be stale. Ask before fetching when network access has not been authorized. Confirm the intended repository, checkout and environment before every later mutation.

For a new project, inspect what exists rather than requiring a repository or stack to have been created already. Do not create branches, files, services or resources during discovery.

Completion: summarize the current code-to-environment map with repository evidence and explicit unknowns.

## 2. Interview the user

Ask only questions not answered by inspection or the conversation. Group up to four concrete decisions at a time; explain trade-offs and allow custom answers. Use structured questions when supported. Cover:

- Stack, hosting, data sensitivity, team size, human reviewers, agent tools and budget.
- Production branch name, shared Preview needs, release ownership and risk-based hotfix policy.
- Local versus shared development state; database, auth, storage, email and other provider boundaries.
- Developer-PC QA in a separate worktree, CI runners, or an optional persistent VM; browser/desktop tooling and required concurrency.
- Secrets manager, individual access, CI identities, recovery ownership and permissions agents may receive.

Recommend the baseline below, but resolve choices that affect cost, access or data safety instead of silently choosing them. Ask whether users need browser automation, Electron or MCPs; these are not universal dependencies.

Completion: the user has chosen the operating model; unresolved decisions are visible blockers rather than invented configuration.

## 3. Propose the setup and stop for approval

Read [the setup checklist](references/setup-checklist.md) when preparing the plan or implementing it. Present a compact plan in chat first. Name exact files, branches, resources, targets, anticipated costs, required permissions, verification and rollback. Ask where to keep durable project documentation if the repository has no established location.

Include an environment matrix with code source, deploy trigger, database, auth issuer/store, storage, outbound provider mode, credential scope, data policy and owner. Mark genuinely shared resources explicitly. Define what each kind of approval permits.

Separate project-file changes from external actions. Require explicit approval for provisioning, remote branch pushes, protection settings, secret changes, migrations, deployments, outbound messages, production access and destructive cleanup. Broad plan approval does not authorize unspecified external effects. Follow stricter repository or tool rules.

Completion: explicit approval of a bounded plan. If declined, paused or blocked, stop without automatic retries or substitute launches.

## 4. Implement the approved scope

Reuse existing tools and conventions. Check current provider documentation and installed CLI behavior before writing provider-specific configuration; use specialist skills where available. Never copy environment IDs, credentials, accounts or deployment assumptions from another project.

Keep implementation proportional. Start with project-local configuration, scripts, focused CI and short documentation. Add a project-specific verification recipe when there are real user paths to test; keep this global skill provider-neutral. Use durable orchestration only when scope warrants it and the active harness permits it.

Make setup repeatable: preserve existing configuration, refuse conflicting bindings, report prerequisites, and provide an explicit manual fallback if approved. A rerun must inspect completed work rather than blindly overwrite it.

Completion: approved artifacts exist, required external actions are separately authorized and completed or explicitly blocked, and every changed binding has a known target.

## 5. Verify and hand off

Run narrow offline/configuration checks first. Run live or browser checks only against authorized targets with controlled data. Check both the intended success and relevant wrong-target/permission refusal paths. Inspect the final diff and remove unrelated changes.

Demonstrate a contributor setup and an exact-commit QA run where access allows. If live prerequisites are unavailable, report the setup as configured but unverified. A file, green process exit, screenshot or frontend build alone is not acceptance.

Record what was tested, what was skipped/blocked and why, who owns release/recovery, and remaining manual steps. Document changed setup, commands and approvals in the project's existing structure; add only concise pointers to agent instructions.

Completion: report implemented versus proposed controls, checks actually run and their outcomes, unresolved risks and the next owner action. Never label the project fully ready while required controls are unverified.

## Default operating model

### Branches and promotion

Keep two permanent branches unless the project needs another model: existing `main` or `master` for Production source, and `preview` for integration and human acceptance. Do not rename an existing Production branch by default.

Use one task branch and worktree per independent change. Start from current Production for standalone work, or Preview for changes depending on unreleased code. Name and verify the base explicitly.

Normal route: task branch -> reviewed PR to Preview -> affected-feature acceptance -> separately reviewed release PR to Production source. Promote all Preview ancestry only when the whole batch is approved. Otherwise move only the reviewed feature commits onto the current Production base and rerun checks on that candidate. Record SHA changes from cherry-picks, rebases or merge commits.

Allow a direct hotfix PR to Production source only under an agreed risk policy with review and relevant QA. Line count is not risk: auth, payments, schema, permissions and secrets need heightened review. Sync released hotfixes back into Preview through review. A direct release path is not permission to bypass PRs or push directly to a protected branch.

### QA is an environment, not necessarily a branch

Default to an isolated worktree on the developer's PC at an explicit commit, with reusable installed tooling and controlled test bindings. A dedicated QA branch is optional for maintained code differences or a deliberately approved integration queue. If retained, record how it tracks upstream and how tests identify its exact tested merge commit.

A worktree separates files, not remote data or credentials. Use separate test resources, or explicitly serialize a shared synthetic backend. Give concurrent runs separate ports, artifact paths, auth sessions and fixture ownership. Local locks do not coordinate multiple machines.

Offer CI or a persistent VM when team access, desktop tooling or concurrency warrants the cost. Reuse pinned tooling/images and caches, not dirty source, authenticated browser profiles or unknown fixtures. Provision VM/MCP access only with approval; treat arbitrary agent modules as trusted code, not a sandbox.

### Credentials and side effects

Give humans individual access and agents only task-scoped development/test credentials. A developer's authenticated shell is not authority to use all its credentials. Prefer separate nonproduction databases, object stores and auth projects/issuers. Confirm issuer, callback origins and storage binding as well as database URL.

Use least-privilege runtime and CI credentials per environment. A launcher that fetches only dev secrets is not isolation if its credential can also fetch Production secrets. Keep secret values out of Git, prompts, logs, reports, browser evidence and frontend environments. Public configuration is not a place for private credentials.

Use synthetic data by default. Copied Production records require a separately approved sanitization and access plan. Nonproduction email must use capture, a safe sink or enforced recipient allowlisting, including auth emails and background jobs. Establish sandbox mode and spending limits for other providers before testing them. Missing safeguards mean blocked, not permission to use live recipients.

### Target proof and truthful QA

Before cloud mutations, verify the effective provider account/project/environment and resource IDs through non-mutating checks with the actual execution credential. A profile filename, branch, selector or key prefix is insufficient. Where supported and authorized, verify limited credentials are denied on protected targets; do not probe Production without permission. Stop on ambiguity or mismatch. Separate frontend builds from backend/schema deployments.

Seed only an identified test target with deterministic synthetic fixtures and run markers. Ordinary QA must not automatically deploy, reseed or wipe shared state. Require reviewed ownership/inventory checks and explicit destructive approval for reset; preserve unrelated data, shared assets and evidence. Stop only owned processes and remove worktrees only after checking private/untracked files and obtaining required approval.

Tie each QA result to the full source SHA, dirty state, runner/tool versions, app artifact/deployment revision, backend/schema revision if attested, exact resource identities, roles, assertions and fixture/run IDs. Keep unknown revisions unverified. Clean source is required for a reproducible commit-based pass. Changed candidates need checks again; a pass on an ancestor is not automatically a pass on the release commit.

Keep raw authenticated traces and sessions private. Publish only explicitly reviewed/redacted evidence. Preserve failed evidence and report passed, failed, blocked and skipped criteria separately. Baseline smoke is not feature acceptance or proof of every role, tenant or provider.
