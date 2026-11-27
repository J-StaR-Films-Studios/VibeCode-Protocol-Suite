# Setup checklist

Use this to turn the agreed operating model into project-specific artifacts. Select only applicable items. A checkbox in a plan is not proof that a provider control is active.

## Environment decisions

For each local/shared development, Preview, QA and Production environment, record:

| Field | Decision to establish |
| --- | --- |
| Source | Branch or selected SHA; handling of dirty source |
| Hosting | Local ports or provider project; deploy trigger and owner |
| Database | Exact resource, migration procedure and permitted data |
| Auth | User store/project, issuer, callback origins and test accounts |
| Files | Bucket/store binding, signed URL rules and fixture ownership |
| Email | Auth and application delivery mode, safe recipients and sender |
| Other providers | Sandbox keys, budgets, webhook targets and effect limits |
| Access | Human roles, agent scope, CI identity and approval boundaries |
| Recovery | Owner, backup location, restore procedure and retention |

Local frontends can intentionally share a development backend. State the resulting shared-state risks. Preview should default to synthetic data; a copy of Production is a separate, higher-risk decision. Disposable frontend compute does not make a persistent backend disposable.

For projects using Cloudflare D1/R2 and Supabase auth, confirm separate environment bindings and bucket/database identities, separate auth projects where feasible, redirect allowlists, and narrowly scoped access. Distinct binding names or R2 prefixes alone are not credential isolation. Inspect the effective Wrangler/provider configuration and current documentation rather than assuming branch names select resources.

## Collaboration and release artifacts

Propose the smallest useful set in the repository's established locations:

- A setup/environment guide with the agreed matrix, bootstrap commands, ownership and recovery instructions. Version secret names and safe examples only.
- Branch/PR conventions, Production and Preview promotion rules, and the hotfix sync-back procedure.
- Focused CI using the actual package manager/runtime and lockfile. Include relevant lint, types, tests and builds without inventing empty gates.
- Required-check names matching real CI jobs and branch protections that require PRs, review, passing checks and controlled bypasses where the provider/plan supports them.
- A short PR template recording scope, tested SHA, acceptance, backend/migration impact and side effects.
- Minimal agent-instruction pointers to the approved workflow and verification commands. Define who may edit, review, provision, test and release.

Agree who can approve changes in a solo project and in a team. An agent reviewing its own work is not independent human approval. Record any unavailable provider protection as a gap rather than simulating enforcement in prose.

Fork/untrusted PR jobs must not receive privileged secrets. Treat repository code and agent-authored scripts as executable input; do not combine untrusted checkout with privileged release credentials. Approve CI triggers and deploy credentials separately. Check whether a push or PR merge will automatically deploy before performing it.

## Secrets and contributor onboarding

Establish an organization-owned source of truth and recovery owner. Document individual onboarding/offboarding, machine bootstrap, runtime injection, rotation and revocation. A secrets manager is an option, not a mandatory vendor purchase.

For local files, enforce ignore rules and private permissions where supported. Verify files are not already tracked before relying on ignore patterns. Refuse stale conflicting app dotenv values when a launcher supplies settings through process environment. Avoid printing values in diagnostics and avoid inherited broad credentials in QA child processes.

New worktrees receive code from an explicit base. They do not inherit ignored configuration automatically. Offer an approved private bootstrap method that validates the destination target instead of blindly copying the developer's entire environment. Keep test accounts and sessions separate per role; never reuse a human's Production browser profile for QA.

If secrets are discovered in history or logs, report the incident and obtain authority for rotation/remediation. Deleting the current file does not revoke a credential.

## QA runner contract

Define or implement only the commands justified by the project:

- Doctor: validate prerequisites, source identity, effective test targets, synthetic fixture ownership, trusted origins and free/owned ports without mutation.
- Start: launch this worktree's selected apps with allowlisted environment variables and unique ownership metadata; never borrow an unrelated listener.
- Test: run named acceptance checks using isolated role sessions and controlled outbound traffic.
- Report: retain exact revisions, target identities, outcomes and private artifacts with reviewed publication separate.
- Stop: release owned processes/leases while keeping evidence and persistent data intact.

A local runner should pin/install browser tooling once and reuse it safely. Browser/desktop tooling, Electron and MCP servers are optional requirements, not reasons to maintain another source branch. For a persistent VM, also establish access control, patching, startup/stop cost, clean-checkout policy, concurrency, secret injection and retention. Do not expose an unauthenticated remote browser or MCP endpoint.

For a shared backend, use a distributed lease or deliberate scheduling when multiple machines can write. Unique fixture names alone do not isolate global settings. Keep cleanup bounded to owned run records and give interruption recovery an explicit owner.

## Verification evidence

Build a compact readiness table with control, implementation path/provider setting, actual check, outcome and limitation. Distinguish offline validation from live verification.

Exercise these scenarios at a level proportional to the implementation:

1. A new contributor/worktree bootstraps without receiving Production credentials.
2. A wrong or ambiguous target fails before mutation; missing secrets do not fall back silently.
3. A second local run cannot hijack another process or overwrite its artifacts.
4. A clean selected commit runs relevant role journeys against synthetic data without uncontrolled outbound delivery.
5. The report names the actual frontend artifact and backend revision, or explicitly marks each unknown.
6. A failure/interruption releases or clearly records ownership and preserves diagnostics without claiming skipped checks passed.
7. The release path and hotfix sync-back have correct check/approval requirements; live deployment remains separate authorization.

Manual provider setup that cannot be checked stays pending. A documented intended CI/protection/deploy rule must not be reported as enforced until its effective configuration is verified.
