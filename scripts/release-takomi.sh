#!/usr/bin/env bash
set -euo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
summary() {
  printf '%s\n' "$1"
  if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
    printf '%s\n\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  fi
}

mode=${1:-preview}
case "$mode" in
  preview|stage-patch|restage) ;;
  *) fail 'Choose preview, stage-patch or restage.' ;;
esac

if [[ $mode != preview ]]; then
  [[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_EVENT_NAME:-} == workflow_dispatch &&
     ${GITHUB_REF:-} == refs/heads/main &&
     ${GITHUB_REPOSITORY:-} == J-StaR-Films-Studios/VibeCode-Protocol-Suite ]] ||
    fail 'Staging is only available from the Release Takomi workflow on main.'
fi

[[ $(git status --porcelain) == '' ]] || fail 'The checkout must be clean.'
[[ $(node -p "require('./package.json').name") == takomi ]] || fail 'Expected the Takomi package.'
current=$(node -p "require('./package.json').version")
registry=https://registry.npmjs.org
published=$(npm view takomi@latest version --json=false --registry "$registry")
next=$(node -e '
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.exec(process.argv[1]);
  if (!match) throw new Error("Expected a stable npm version");
  console.log(`${match[1]}.${match[2]}.${BigInt(match[3]) + 1n}`);
' "$published")

head=$(git rev-parse HEAD)
remote_main=$(git ls-remote --exit-code origin refs/heads/main)
[[ "$remote_main" == "$head"$'\trefs/heads/main' ]] || fail 'This checkout is not the current origin/main. Start a new run from main.'

case "$mode" in
  preview|stage-patch)
    [[ $current == "$published" ]] || fail "main has takomi@$current; npm latest is $published. Check npm Staged Packages before starting another patch."
    if git show-ref --verify --quiet "refs/tags/v$next"; then
      fail "Tag v$next already exists."
    fi
    ;;
  restage)
    [[ $current == "$next" && $(git rev-parse --verify "refs/tags/v$current^{commit}") == "$head" ]] ||
      fail 'Restage requires the current main commit to be the tagged next patch.'
    ;;
esac

# Check all published versions, not just the latest tag, before reserving a Git version.
versions=$(npm view takomi versions --json --registry "$registry")
node -e '
  const fs = require("node:fs");
  const versions = JSON.parse(fs.readFileSync(0, "utf8"));
  if (!Array.isArray(versions) || versions.includes(process.argv[1])) {
    throw new Error("Cannot verify that the target npm version is unpublished");
  }
' "$next" <<< "$versions"

summary "Mode: $mode. npm latest: takomi@$published. Target: takomi@$next. Source: $head."
npm pack --dry-run --ignore-scripts
if [[ $mode == preview ]]; then
  summary 'Preview only. Nothing was pushed, staged or published. Review the package list in the log.'
  exit 0
fi

if [[ $mode == stage-patch ]]; then
  git config user.name 'github-actions[bot]'
  git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
  npm version "$next" --ignore-scripts
  git push --atomic origin HEAD:refs/heads/main "refs/tags/v$next"
  summary "Pushed v$next. If staging fails, check npm Staged Packages before using Restage."
fi

npm stage publish --ignore-scripts --registry "$registry" --tag latest
summary "Staged takomi@$next. [Open npm](https://www.npmjs.com/), go to **Staged Packages**, then approve with 2FA. It is not live until you approve it."
