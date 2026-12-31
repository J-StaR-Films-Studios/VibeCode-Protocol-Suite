# Release Takomi without a terminal

[Release Takomi in GitHub Actions](https://github.com/J-StaR-Films-Studios/VibeCode-Protocol-Suite/actions/workflows/release-takomi.yml) prepares a patch from `main`. GitHub stages it with npm Trusted Publishing. A maintainer signs in on npm and approves it with 2FA before it goes live.

## One-time setup

Once the workflow is on `main`, open the [Takomi package access settings](https://www.npmjs.com/package/takomi/access) as a maintainer. Add a GitHub Actions trusted publisher with:

| Field | Value |
| --- | --- |
| Organization or user | `J-StaR-Films-Studios` |
| Repository | `VibeCode-Protocol-Suite` |
| Workflow filename | `release-takomi.yml` |
| Environment | Leave blank |
| Allowed actions | Stage publishing only. Leave direct publishing and dist-tag management disabled. |

GitHub authenticates with OIDC. The workflow needs no npm token, password or one-time code. The repository must allow the workflow token to push the version commit to `main` and create the tag. If a branch or tag rule blocks the push, use the repository's existing release permissions. The workflow does not bypass those rules.

## Each release

1. Merge or push the exact changes you want on `main`. The workflow runs from a fresh GitHub checkout, so it cannot pick up local edits or files.
2. On the [workflow page](https://github.com/J-StaR-Films-Studios/VibeCode-Protocol-Suite/actions/workflows/release-takomi.yml), click **Run workflow**. Leave the mode at `preview` to see the next patch version and package file list without pushing or uploading anything. Review the package list in the run log.
3. Run it again with `stage-patch`. It checks that `main` still matches npm's latest version, creates the patch commit and tag, pushes both together, and submits the package to npm for approval.
4. Click **Open npm** in the run summary. Sign in if needed, open **Staged Packages** in your account settings, and approve the matching `takomi` version with 2FA. Approval makes the version available under `latest`.

There is no release on a regular push. Staging is not publishing. Until you approve in npm, the old npm version remains live.

## If staging fails

If the push failed, check GitHub for the commit and tag before retrying. They are pushed atomically. If GitHub has the new version and tag, check **Staged Packages** first. If the matching package is already staged, approve it there. If it is not staged and `main` still points at that tagged commit, run `restage` to retry the same version without another bump. If `main`, the tag or npm's latest version has changed, stop and inspect the release state before retrying. Do not force-push or move the tag.

References: [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) and [npm staged publishing](https://docs.npmjs.com/staged-publishing/).
