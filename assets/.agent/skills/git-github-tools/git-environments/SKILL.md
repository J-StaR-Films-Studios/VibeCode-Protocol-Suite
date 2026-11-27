---
name: git-environments
description: Use when bootstrapping a collaboration-ready project or retrofitting Git branch workflows, isolated development/Preview/QA/Production environments, secrets, CI checks, release workflows, and human/agent collaboration. Interview the user, propose a plan, and implement only after approval.
author: J StaR Films
coauthored: J StaR Films / Takomi
version: 1.1.0
---

# Git environments

Make a project safe for humans and agents to build, test, and release together. Match the actual stack and budget. Invoking this skill grants no infrastructure or deployment authority.

## 1. Inspect without changing state

Read repo instructions, config files, scripts, branch/worktree state, CI, hosting, and release docs. Do not create branches, files, services, or cloud resources during discovery.

- Preserve unrelated work.
- Inspect secret names and bindings only, never secret values. Use private credential-entry tools when credentials are needed; never ask for secrets in chat.
- Ask before fetching remotes if network access was not authorized.
- For greenfield repos, inspect what exists without requiring a repo or stack upfront.

**Done when:** you have summarized the current code-to-environment map with concrete repo evidence and explicit unknowns.

## 2. Interview the user

Ask only what inspection did not answer. Group up to four concrete decisions at a time with trade-offs and custom options (use structured question tools when available). Cover:

- Stack, hosting, data sensitivity, team size, human reviewers, agent tools, and budget.
- Production branch name, shared `preview` branch needs, release ownership, and hotfix policy.
- Local vs shared dev state across database, auth, storage, email, and third-party providers.
- Local worktree QA, CI runners, or persistent VM, plus optional browser/Electron/MCP needs.
- Secrets management, individual access, CI identities, recovery ownership, and agent permission scope.

Recommend the baseline below, but never silently decide anything that changes cost, access, or data safety.

**Done when:** the user picks the operating model and any open choices are visible blockers rather than guessed config.

## 3. Propose the setup and stop for approval

Read [the setup checklist](references/setup-checklist.md) before drafting the plan. Present a compact plan naming exact files, branches, resources, targets, expected costs, required permissions, verification steps, and rollback. Ask where durable docs belong if the repo has no established convention.

- Include an environment matrix: code source, deploy trigger, database, auth issuer/store, storage, outbound provider mode, credential scope, data policy, and owner. Flag shared resources explicitly.
- Separate repo file edits from external actions. Require explicit approval for provisioning, remote pushes, branch protection changes, secret updates, migrations, deployments, outbound messages, production access, and destructive cleanup. Broad plan approval never covers unspecified external side effects.

**Done when:** the user explicitly approves a bounded plan. If declined, paused, or blocked, stop without retrying or substituting.

## 4. Implement the approved scope

Confirm the target repo, checkout, and environment before every mutation.

- Reuse existing repo tools and conventions. Check current provider docs and CLI behavior before writing provider config; delegate to specialist skills when available.
- Never copy environment IDs, accounts, credentials, or deployment assumptions from another project.
- Keep setup repeatable: preserve existing config, refuse conflicting bindings, list prerequisites, and provide a manual fallback if approved. Reruns must inspect existing state instead of blindly overwriting it.
- Keep changes proportional: start with project-local config, scripts, focused CI, short docs, and a real user-path verification recipe where warranted.

**Done when:** approved files exist, each required external action is separately authorized and completed (or explicitly blocked), and every changed binding has a verified target.

## 5. Verify and hand off

Run narrow offline config checks first. Run live or browser checks only against authorized targets with controlled data, testing both the intended success path and wrong-target or permission-refusal paths.

- Demonstrate contributor setup and an exact-commit QA run where access allows. If live prerequisites are missing, mark the setup configured but unverified.
- A file on disk, green process exit, screenshot, or frontend build alone is not full acceptance.
- Inspect the final diff and remove unrelated changes. Update project docs in their existing location and add only brief pointers to agent instructions.

**Done when:** you report implemented vs proposed controls, exact checks run and results, release/recovery ownership, remaining manual steps, and unresolved risks. Never call the project fully ready while required controls remain unverified.

## Default operating model

### Branches and promotion

- Keep two permanent branches by default: `main` (or existing `master`) for Production source, and `preview` for integration and human acceptance. Do not rename an existing Production branch by default. (For tiny internal repos that will never scale into a public product, trunk-based `main` + per-PR previews is an acceptable lighter option if the user chooses it.)
- Use one task branch and worktree per independent change, explicitly anchored to Production (standalone work) or `preview` (dependent work).
- **Normal flow:** task branch -> reviewed PR to `preview` -> affected-feature acceptance -> separately reviewed release PR to Production. Promote full `preview` ancestry only when the whole batch is approved; otherwise move only approved commits onto current Production, rerun checks, and record resulting SHAs.
- **Hotfixes:** allow direct PRs to Production only under an agreed risk policy with review and QA, then sync back into `preview` via review. Line count is not risk: auth, payments, schema, permissions, and secrets always need heightened review. Never bypass PRs or push directly to protected branches.

### QA is an environment, not necessarily a branch

- Default to an isolated local worktree at an explicit commit with reusable tooling and controlled test bindings. Keep a dedicated QA branch only for deliberate code deltas or an approved integration queue.
- **A worktree separates files, not remote data or credentials.** Use separate test resources or explicitly serialize a shared synthetic backend. Isolate ports, artifact paths, auth sessions, and fixture ownership across concurrent runs.
- Use CI or a persistent VM only when team access, desktop tooling, or concurrency justifies the cost. Reuse pinned images and caches, never dirty checkouts or authenticated personal browser profiles. Treat arbitrary agent modules/MCPs as trusted code, not a sandbox.

### Credentials and side effects

- Give humans individual access and give agents only task-scoped dev/test credentials. An authenticated developer shell is not permission to use every credential in it.
- Isolate nonproduction databases, object stores, and auth issuers/callbacks. A dev launcher is not isolated if its token can also read Production secrets.
- Keep secret values out of Git, prompts, logs, reports, browser traces, and frontend env configs.
- Default to synthetic test data; copying Production records requires a separately approved sanitization plan.
- Force nonproduction email (including auth emails and background jobs) to a capture sink or strict allowlist, and set sandbox modes and spending caps on paid providers. Missing safeguards mean blocked, never send to live recipients.

### Target proof and truthful QA

- Before any cloud mutation, verify the effective account, project, environment, and resource IDs via non-mutating calls using the actual execution credential. A filename, branch name, or key prefix is not proof.
- Separate frontend builds from backend/schema deployments. Do not probe Production without permission; stop on any target mismatch.
- Seed only verified test targets with deterministic synthetic fixtures and run markers. Ordinary QA must not auto-deploy, reseed, or wipe shared state. Stop only owned processes and check untracked files before removing worktrees.
- Tie every QA report to the full commit SHA, dirty state, tool versions, artifact/deployment revision, backend revision (if attested), exact resource IDs, roles, assertions, and fixture IDs. Re-verify after any commit change.
- Keep raw authenticated traces private; redact before publishing. Report passed, failed, blocked, and skipped checks separately. A smoke check is never full feature or multi-role acceptance.
