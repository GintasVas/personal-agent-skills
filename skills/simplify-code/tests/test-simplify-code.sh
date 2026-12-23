#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
SKILL_DIR=$(cd "${SCRIPT_DIR}/.." && pwd)
ORCHESTRATOR="${SKILL_DIR}/SKILL.md"
WORKER="${SKILL_DIR}/agents/code-simplifier.md"
LOCAL_PREPARE="${SKILL_DIR}/scripts/prepare-local-simplify-input.ts"
BUILD="${SKILL_DIR}/scripts/build-review-bundles.ts"
VERIFY="${SKILL_DIR}/scripts/verify-review-bundles.ts"
CLEANUP="${SKILL_DIR}/scripts/cleanup-review-input.ts"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

test -f "$ORCHESTRATOR"
test -f "$WORKER"
test -f "$LOCAL_PREPARE"
test -f "$BUILD"
test -f "$VERIFY"
test -f "$CLEANUP"
test ! -f "${SKILL_DIR}/../code-simplifier/SKILL.md"

grep -Fq 'name: simplify-code' "$ORCHESTRATOR"
grep -Fq 'disable-model-invocation: true' "$ORCHESTRATOR"
grep -Fq '/simplify-code' "$ORCHESTRATOR"
grep -Fq 'decompose overloaded code units' "$ORCHESTRATOR"
grep -Fq 'Repeat `--model` to run several' "$ORCHESTRATOR"
grep -Fq 'Treat skill scripts as command entrypoints.' "$ORCHESTRATOR"
grep -Fq 'Do not read or inspect their source.' "$ORCHESTRATOR"
grep -Fq 'detached head worktree' "$ORCHESTRATOR"
grep -Fq 'For bundled PRs, pass `review-index.json` and `source`.' "$ORCHESTRATOR"
grep -Fq '`patch.diff`, `line-map.json`, `manifest.json`, and `source`.' "$ORCHESTRATOR"
grep -Fq 'input paths, not line-map contents. The parent does not read the global line' "$ORCHESTRATOR"
grep -Fq 'local-checks.md' "$ORCHESTRATOR"
grep -Fq '## Scope large reviews' "$ORCHESTRATOR"
grep -Fq 'For a review with more than 10 changed files or 500 changed lines' "$ORCHESTRATOR"
grep -Fq 'not send the full patch to every worker.' "$ORCHESTRATOR"
grep -Fq 'Bundle every hunk the manifest marks' "$ORCHESTRATOR"
grep -Fq 'new shared module with only the changed importers' "$ORCHESTRATOR"
grep -Fq 'Keep bundles bounded.' "$ORCHESTRATOR"
grep -Fq 'build-review-bundles.ts' "$ORCHESTRATOR"
grep -Fq 'Every selected model gets all' "$ORCHESTRATOR"
grep -Fq 'Synthesize without discovering new findings.' "$ORCHESTRATOR"
grep -Fq 'canonical postable' "$ORCHESTRATOR"
grep -Fq '"selectedModels": ["<exact slug>", "<exact slug>"]' "$ORCHESTRATOR"
grep -Fq '"modelSlugs": ["<exact slug>"]' "$ORCHESTRATOR"
grep -Fq 'not include a `Found by` footer' "$ORCHESTRATOR"
grep -Fq '.agents/skills/simplify-code/agents/code-simplifier.md' "$ORCHESTRATOR"
grep -Fq 'Local findings' "$ORCHESTRATOR"
grep -Fq 'direct prompt handoff does not invoke' "$ORCHESTRATOR"
grep -Fq '/skill:simplify-code' "$ORCHESTRATOR"
grep -Fq 'Before any other tool call, read only the host file' "$ORCHESTRATOR"
for host in pi cursor-desktop cursor-cli codex other; do
  test -f "${SKILL_DIR}/hosts/${host}.md"
  grep -Fq "](hosts/${host}.md)" "$ORCHESTRATOR"
done
if grep -Fq 'Use the Cursor runner below when a subagent' "$ORCHESTRATOR"; then
  echo "expected desktop Cursor to use native delegation" >&2
  exit 1
fi
grep -Fq 'Workspace search skips the installed' "$ORCHESTRATOR"
grep -Fq '{ model: "<exact slug>", reviewerId: "pending", status: "planned" }' "$ORCHESTRATOR"
grep -Fq 'Reviewer model: <exact slug>' "$ORCHESTRATOR"
grep -Fq 'This is internal orchestration state;' "$ORCHESTRATOR"
grep -Fq 'do not print it in chat.' "$ORCHESTRATOR"
grep -Fq 'Do not include the job list or launch counts in successful' "$ORCHESTRATOR"
grep -Fq 'do not synthesize' "$ORCHESTRATOR"
grep -Fq 'findings as complete.' "$ORCHESTRATOR"
if grep -Fq 'Expected <N> reviewers; launched <N>: <exact slugs>.' "$ORCHESTRATOR"; then
  echo "expected launch counts only for failed simplifier launches" >&2
  exit 1
fi
if grep -Fq 'AskQuestion' "$ORCHESTRATOR"; then
  echo "expected simplify-code to delegate model selection to its host guidance" >&2
  exit 1
fi
grep -Fq 'Selected: <exact slug>.' "$ORCHESTRATOR"
grep -Fq 'For local work, restrict each simplifier to read-only inspection' "$ORCHESTRATOR"
grep -Fq 'every listed bundle and its anchors' "$ORCHESTRATOR"
grep -Fq 'Never count an incomplete review' "$ORCHESTRATOR"
grep -Fq 'Simplify code in this PR according to best software development practices' "$WORKER"
grep -Fq 'Read the applicable `AGENTS.md` files and the relevant guides and standards they reference.' "$WORKER"
grep -Fq 'Apply more specific instructions where they conflict with broader ones.' "$WORKER"
grep -Fq '0 to 100 for every finding, with no cutoff' "$WORKER"
grep -Fq 'headRefOid: <headRefOid>' "$WORKER"
grep -Fq '"skill": "simplify-code"' "$ORCHESTRATOR"
grep -Fq 'Reply "post all", "post 1,3", or "post none".' "$ORCHESTRATOR"
grep -Fq "'--diff-algorithm=myers'" "$LOCAL_PREPARE"
grep -Fq "'--no-indent-heuristic'" "$LOCAL_PREPARE"
grep -Fq "'--unified=3'" "$LOCAL_PREPARE"
grep -Fq "'--no-textconv'" "$LOCAL_PREPARE"
if grep -Fq '[P1, confidence 85]:' "$ORCHESTRATOR"; then
  echo "expected simplify-code posting instructions to use the validated format" >&2
  exit 1
fi
if grep -Fq 'Recommended' "$ORCHESTRATOR"; then
  echo "expected simplify-code model labels to use exact slugs" >&2
  exit 1
fi
if grep -Fq "host's native \`code-simplifier\` type" "$ORCHESTRATOR"; then
  echo "expected simplify-code to use its bundled agent instructions" >&2
  exit 1
fi

LOCAL_REPO="${TMP}/local-repo"
mkdir -p "${LOCAL_REPO}/src/nested"
(
  cd "$LOCAL_REPO"
  git init --quiet
  git config user.email test@example.com
  git config user.name Test
  printf 'export const one = true;\nexport const two = true;\nexport const three = true;\nexport const first = true;\nexport const five = true;\nexport const six = true;\nexport const seven = true;\n' > src/first.ts
  printf 'export const second = true;\n' > src/nested/second.ts
  git add src
  git commit --quiet -m initial

  node "$LOCAL_PREPARE" paths src/first.ts > "${TMP}/file-path.out"
  node "$LOCAL_PREPARE" paths src > "${TMP}/directory-path.out"
  git config diff.mnemonicPrefix true
  git config diff.noprefix true
  git config diff.algorithm histogram
  git config diff.context 0
  git config diff.indentHeuristic true
  printf 'export const one = true;\nexport const two = true;\nexport const three = true;\nexport const first = false;\nexport const five = true;\nexport const six = true;\nexport const seven = true;\n' > src/first.ts
  printf 'export const third = true;\n' > src/third.ts
  node "$LOCAL_PREPARE" changes > "${TMP}/changes.out"
)

FILE_MANIFEST="$(awk -F= '/^manifest=/{ print $2 }' "${TMP}/file-path.out")"
FILE_DIRECTORY="$(awk -F= '/^directory=/{ print $2 }' "${TMP}/file-path.out")"
FILE_BUNDLES="$(awk -F= '/^bundles=/{ print $2 }' "${TMP}/file-path.out")"
DIRECTORY_MANIFEST="$(awk -F= '/^manifest=/{ print $2 }' "${TMP}/directory-path.out")"
grep -Fq '"scope": "paths"' "$FILE_MANIFEST"
grep -Fq '"path": "src/first.ts"' "$FILE_MANIFEST"
if grep -Fq '"path": "src/nested/second.ts"' "$FILE_MANIFEST"; then
  echo "expected file path scope to exclude sibling files" >&2
  exit 1
fi
grep -Fq '"path": "src/first.ts"' "$DIRECTORY_MANIFEST"
grep -Fq '"path": "src/nested/second.ts"' "$DIRECTORY_MANIFEST"
node "$BUILD" "$FILE_MANIFEST" "$FILE_BUNDLES" > "${TMP}/path-build.out"
FILE_MATERIALIZED="${FILE_DIRECTORY}/materialized-review-bundles.json"
node "$VERIFY" "$FILE_MANIFEST" "$FILE_MATERIALIZED" > "${TMP}/path-verify.out"
grep -Fq 'diff --git a/src/first.ts b/src/first.ts' "${FILE_DIRECTORY}/bundles/01-src.diff"
grep -Fq 'export const one = true;' "${FILE_DIRECTORY}/bundles/01-src.diff"

CHANGES_PATCH="$(awk -F= '/^patch=/{ print $2 }' "${TMP}/changes.out")"
CHANGES_MANIFEST="$(awk -F= '/^manifest=/{ print $2 }' "${TMP}/changes.out")"
CHANGES_DIRECTORY="$(awk -F= '/^directory=/{ print $2 }' "${TMP}/changes.out")"
grep -Fq 'diff --git a/src/first.ts b/src/first.ts' "$CHANGES_PATCH"
grep -Fq 'diff --git a/src/third.ts b/src/third.ts' "$CHANGES_PATCH"
grep -Fq '@@ -1,7 +1,7 @@' "$CHANGES_PATCH"
grep -Fq '"path": "src/first.ts"' "$CHANGES_MANIFEST"
grep -Fq '"path": "src/third.ts"' "$CHANGES_MANIFEST"
grep -Fq '"id": "src/first.ts#1"' "$CHANGES_MANIFEST"
node "$CLEANUP" "$CHANGES_DIRECTORY" > "${TMP}/cleanup.out"
grep -Fq "cleaned=${CHANGES_DIRECTORY}" "${TMP}/cleanup.out"
test ! -e "$CHANGES_DIRECTORY"
