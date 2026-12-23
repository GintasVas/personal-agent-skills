#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SKILL_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PREPARE="${SKILL_DIR}/scripts/prepare-pr-review-input.ts"
POST="${SKILL_DIR}/scripts/post-inline-pr-comments.ts"
BUILD="${SKILL_DIR}/scripts/build-review-bundles.ts"
VERIFY="${SKILL_DIR}/scripts/verify-review-bundles.ts"
CLEANUP="${SKILL_DIR}/scripts/cleanup-review-input.ts"
NODE_FIXTURES="${SCRIPT_DIR}/review-pr.test.ts"
SIMPLIFY="${SKILL_DIR}/../simplify-code/SKILL.md"
REVIEW="${SKILL_DIR}/SKILL.md"
REVIEWER="${SKILL_DIR}/agents/code-reviewer.md"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

FAKE_BIN="${TMP}/bin"
GH_CALLS="${TMP}/gh-calls"
GIT_CALLS="${TMP}/git-calls"
mkdir -p "$FAKE_BIN"

cat > "${FAKE_BIN}/gh" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf '%s\n' "$*" >> "$GH_CALLS"

if [[ "${1:-}" == "pr" && "${2:-}" == "view" ]]; then
  cat "$GH_PR_JSON"
  if [[ -f "$GH_PR_NEXT_JSON" ]]; then
    mv "$GH_PR_NEXT_JSON" "$GH_PR_JSON"
  fi
  exit 0
fi

if [[ "${1:-}" == "pr" && "${2:-}" == "diff" ]]; then
  echo 'HTTP 406: the diff exceeded the 300-file limit' >&2
  exit 1
fi

if [[ "$*" == 'api --method POST repos/example-org/example/pulls/42/reviews --input -' ]]; then
  cat > "${POSTED_COMMENT}"
  printf '%s\n' '{"id":22,"html_url":"https://github.com/example-org/example/pull/42#pullrequestreview-22"}'
  exit 0
fi

if [[ "$*" == 'api --paginate repos/example-org/example/pulls/42/reviews/22/comments --jq .[].html_url' ]]; then
  jq -r '.comments | keys[] | "https://github.com/example-org/example/pull/42#discussion_r\(. + 1)"' "$POSTED_COMMENT"
  exit 0
fi

echo "Unexpected gh invocation: $*" >&2
exit 1
EOF
chmod +x "${FAKE_BIN}/gh"

cat > "${FAKE_BIN}/git" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

printf '%s\n' "$*" >> "$GIT_CALLS"

arguments=("$@")
if [[ "${arguments[0]:-}" == "-C" ]]; then
  arguments=("${arguments[@]:2}")
fi

if [[ "${arguments[0]:-}" == "fetch" ]]; then
  exit 0
fi

if [[ "${arguments[0]:-}" == "diff" && " ${arguments[*]} " == *" --name-only "* ]]; then
  if [[ " ${arguments[*]} " == *" -z "* ]]; then
    printf '%s\0' src/example.ts docs/example.md
    for ((index = 1; index <= ${FAKE_EXTRA_FILES:-0}; index++)); do
      printf 'extra/file-%s.md\0' "$index"
    done
    exit 0
  fi
  printf '%b' "${FAKE_CONTEXT_CHANGES:-}"
  exit 0
fi

if [[ "${arguments[0]:-}" == "diff" ]]; then
  printf '%b' "${FAKE_PATCH_PREFIX:-}"
  cat <<'PATCH'
diff --git a/src/example.ts b/src/example.ts
index 1111111..2222222 100644
--- a/src/example.ts
+++ b/src/example.ts
@@ -1,3 +1,3 @@
 export const before = true;
--- removed marker
++++ added marker
 export const unchanged = true;
diff --git a/docs/example.md b/docs/example.md
index 3333333..4444444 100644
--- a/docs/example.md
+++ b/docs/example.md
@@ -1 +1 @@
-before
+after
PATCH
  for ((index = 1; index <= ${FAKE_EXTRA_FILES:-0}; index++)); do
    printf 'diff --git a/extra/file-%s.md b/extra/file-%s.md\nnew file mode 100644\n--- /dev/null\n+++ b/extra/file-%s.md\n@@ -0,0 +1 @@\n+after\n' \
      "$index" "$index" "$index"
  done
  exit 0
fi

if [[ "${arguments[0]:-}" == "merge-base" ]]; then
  printf '%s\n' 'merge-base-0123'
  exit 0
fi

if [[ "${arguments[0]:-}" == "rev-parse" &&
  "${arguments[1]:-}" == "refs/agent-review-input/"*"head^{commit}" ]]; then
  printf '%s\n' "${FAKE_HEAD_OID:-0123456789abcdef}"
  exit 0
fi

if [[ "${arguments[0]:-}" == "rev-parse" &&
  "${arguments[1]:-}" == "refs/agent-review-input/"*"base^{commit}" ]]; then
  printf '%s\n' 'base0123456789'
  exit 0
fi

if [[ "${arguments[0]:-}" == "worktree" && "${arguments[1]:-}" == "add" ]]; then
  worktree_path="${arguments[$((${#arguments[@]} - 2))]}"
  mkdir -p "$worktree_path"
  printf '%s\n' "$worktree_path" >> "$FAKE_WORKTREES"
  exit 0
fi

if [[ "${arguments[0]:-}" == "worktree" && "${arguments[1]:-}" == "list" ]]; then
  while IFS= read -r worktree_path; do
    [[ -n "$worktree_path" ]] && printf 'worktree %s\n' "$worktree_path"
  done < "$FAKE_WORKTREES"
  exit 0
fi

if [[ "${arguments[0]:-}" == "worktree" && "${arguments[1]:-}" == "remove" ]]; then
  worktree_path="${arguments[$((${#arguments[@]} - 1))]}"
  rm -rf "$worktree_path"
  temporary_worktrees="${FAKE_WORKTREES}.next"
  : > "$temporary_worktrees"
  while IFS= read -r existing_path; do
    [[ "$existing_path" != "$worktree_path" ]] && printf '%s\n' "$existing_path" >> "$temporary_worktrees"
  done < "$FAKE_WORKTREES"
  mv "$temporary_worktrees" "$FAKE_WORKTREES"
  exit 0
fi

if [[ "${arguments[0]:-}" == "update-ref" || "${arguments[0]:-}" == "worktree" ]]; then
  exit 0
fi

exec "$REAL_GIT" "$@"
EOF
chmod +x "${FAKE_BIN}/git"

export GH_CALLS
export GIT_CALLS
export GH_PR_JSON="${TMP}/pull-request.json"
export GH_PR_NEXT_JSON="${TMP}/next-pull-request.json"
export FAKE_WORKTREES="${TMP}/worktrees"
export POSTED_COMMENT="${TMP}/posted-comment.json"
export REAL_GIT
write_pull_request() {
  cat > "$GH_PR_JSON" <<JSON
{"number":42,"baseRefName":"${3:-feature/parent}","baseRefOid":"$1","headRefName":"feature/child","headRefOid":"${2:-0123456789abcdef}","url":"https://github.com/example-org/example/pull/42"}
JSON
}

write_pull_request base0123456789
: > "$FAKE_WORKTREES"
REAL_GIT="$(command -v git)"
export PATH="${FAKE_BIN}:${PATH}"

expect_failure() {
  local expected_error="$1"
  shift

  if "$@" > "${TMP}/failure.out" 2> "${TMP}/failure.err"; then
    echo "expected command failure: $*" >&2
    exit 1
  fi

  grep -Fq "$expected_error" "${TMP}/failure.err"
}

node --test "$NODE_FIXTURES"

node "$PREPARE" prepare 42 > "${TMP}/prepare.out"
REVIEW_DIRECTORY="$(awk -F= '/^directory=/{ print $2 }' "${TMP}/prepare.out")"
grep -Fq "directory=${REVIEW_DIRECTORY}" "${TMP}/prepare.out"
grep -Fq 'baseRefName=feature/parent' "${TMP}/prepare.out"
grep -Fq 'baseRefOid=base0123456789' "${TMP}/prepare.out"
grep -Fq 'headRefName=feature/child' "${TMP}/prepare.out"
grep -Fq 'headRefOid=0123456789abcdef' "${TMP}/prepare.out"
grep -Fq "source=${REVIEW_DIRECTORY}/source" "${TMP}/prepare.out"
grep -Fq "temporaryRef=refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/head" "${TMP}/prepare.out"
grep -Fq "fetch --no-tags https://github.com/example-org/example.git refs/pull/42/head:refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/head refs/heads/feature/parent:refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/base" "${GIT_CALLS}"
if grep -Fq 'pr diff' "${GH_CALLS}"; then
  echo "prepare must not call gh pr diff" >&2
  exit 1
fi
grep -Fq 'files=2' "${TMP}/prepare.out"
grep -Fxq 'mergeBaseOid=merge-base-0123' "${TMP}/prepare.out"
grep -Fxq "changedPaths=${REVIEW_DIRECTORY}/changed-paths.json" "${TMP}/prepare.out"
jq -e '. == ["src/example.ts", "docs/example.md"]' "${REVIEW_DIRECTORY}/changed-paths.json" >/dev/null
grep -Fq 'additions=2' "${TMP}/prepare.out"
grep -Fq 'deletions=2' "${TMP}/prepare.out"
grep -Fq 'reviewableHunks=2' "${TMP}/prepare.out"
grep -Fq '"path": "src/example.ts"' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"additions": 1' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"deletions": 1' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"bundleCandidate": "src"' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"id": "src/example.ts#1"' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"schemaVersion": 3' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"name": "feature/parent"' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"oid": "base0123456789"' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq "\"worktreePath\": \"${REVIEW_DIRECTORY}/source\"" "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq "\"temporaryBaseRef\": \"refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/base\"" "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"repositoryUrl": "https://github.com/example-org/example.git"' "${REVIEW_DIRECTORY}/manifest.json"
test -d "${REVIEW_DIRECTORY}/source"
grep -Fq '"lineMapPath":' "${REVIEW_DIRECTORY}/manifest.json"
grep -Fq '"anchor": "+++ added marker"' "${REVIEW_DIRECTORY}/line-map.json"
grep -Fq '"line": 2' "${REVIEW_DIRECTORY}/line-map.json"
grep -Fq '"name": "src"' "${REVIEW_DIRECTORY}/review-bundles.json"
grep -Fq '"name": "docs"' "${REVIEW_DIRECTORY}/review-bundles.json"
grep -Fq 'docs/example.md#1' "${REVIEW_DIRECTORY}/review-bundles.json"

node "$PREPARE" verify 42 "${REVIEW_DIRECTORY}/manifest.json" \
  > "${TMP}/verify.out"
grep -Fq 'verified=' "${TMP}/verify.out"
grep -Fq 'baseRefOid=base0123456789' "${TMP}/verify.out"
if grep -Fq 'pinnedHeadRefOid=' "${TMP}/verify.out"; then
  echo "verify must not report drift when the head is unchanged" >&2
  exit 1
fi
grep -Fq "update-ref -d refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/verify-head" "${GIT_CALLS}"
grep -Fq "update-ref -d refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/verify-base" "${GIT_CALLS}"

write_pull_request stale-github-base
node "$PREPARE" verify 42 "${REVIEW_DIRECTORY}/manifest.json" \
  > "${TMP}/stale-base-verify.out"
grep -Fq 'baseRefOid=base0123456789' "${TMP}/stale-base-verify.out"

write_pull_request base0123456789 0123456789abcdef feature/other
expect_failure 'no longer matches the pinned review input' \
  node "$PREPARE" verify 42 "${REVIEW_DIRECTORY}/manifest.json"
write_pull_request base0123456789

FAKE_PATCH_PREFIX='diff --git a/src/new.ts b/src/new.ts\n' \
  expect_failure 'no longer matches the pinned review input' \
  node "$PREPARE" verify 42 "${REVIEW_DIRECTORY}/manifest.json"

write_pull_request base0123456789 fedcba9876543210
FAKE_HEAD_OID=fedcba9876543210 \
  FAKE_CONTEXT_CHANGES='src/example.ts\ndocs/context.md\n' \
  node "$PREPARE" verify 42 "${REVIEW_DIRECTORY}/manifest.json" \
  > "${TMP}/drift-verify.out"
grep -Fq 'headRefOid=fedcba9876543210' "${TMP}/drift-verify.out"
grep -Fq 'pinnedHeadRefOid=0123456789abcdef' "${TMP}/drift-verify.out"
grep -Fq 'contextChanges=1' "${TMP}/drift-verify.out"
grep -Fxq 'docs/context.md' "${REVIEW_DIRECTORY}/context-changes.txt"
write_pull_request base0123456789

write_pull_request stale-github-base
node "$PREPARE" prepare 42 > "${TMP}/stale-base-prepare.out"
grep -Fq 'baseRefOid=base0123456789' "${TMP}/stale-base-prepare.out"
STALE_BASE_DIRECTORY="$(awk -F= '/^directory=/{ print $2 }' "${TMP}/stale-base-prepare.out")"
grep -Fq '"oid": "base0123456789"' "${STALE_BASE_DIRECTORY}/manifest.json"
node "$CLEANUP" "${STALE_BASE_DIRECTORY}" > /dev/null
write_pull_request base0123456789

cat > "$GH_PR_NEXT_JSON" <<'JSON'
{"number":42,"baseRefName":"feature/parent","baseRefOid":"changed-base","headRefName":"feature/child","headRefOid":"0123456789abcdef","url":"https://github.com/example-org/example/pull/42"}
JSON
WORKTREES_BEFORE="$(cat "$FAKE_WORKTREES")"
expect_failure 'changed while fetching its diff' node "$PREPARE" prepare 42
if [[ "$(cat "$FAKE_WORKTREES")" != "$WORKTREES_BEFORE" ]]; then
  echo "prepare must remove its worktree when the PR changes" >&2
  exit 1
fi
write_pull_request base0123456789

cat > "${TMP}/bundles.json" <<'JSON'
{"bundles":[{"name":"example","hunkIds":["src/example.ts#1","docs/example.md#1"]}]}
JSON

node "$BUILD" "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/bundles.json" > "${TMP}/build.out"
MATERIALIZED_BUNDLES="${TMP}/materialized-review-bundles.json"
REVIEW_INDEX="${TMP}/review-index.json"
grep -Fq "materialized=${MATERIALIZED_BUNDLES}" "${TMP}/build.out"
grep -Fq "index=${REVIEW_INDEX}" "${TMP}/build.out"
grep -Fq '"anchorsPath":' "${MATERIALIZED_BUNDLES}"
grep -Fq '"source":' "${REVIEW_INDEX}"
grep -Fq '"anchorsPath":' "${REVIEW_INDEX}"
node "$VERIFY" "${REVIEW_DIRECTORY}/manifest.json" "$MATERIALIZED_BUNDLES" > "${TMP}/bundles.out"
grep -Fq 'verified 2 reviewable hunks across 1 materialized bundles' "${TMP}/bundles.out"
grep -Fq 'diff --git a/src/example.ts b/src/example.ts' "${TMP}/bundles/01-example.diff"
grep -Fq 'diff --git a/docs/example.md b/docs/example.md' "${TMP}/bundles/01-example.diff"
printf '' > "${TMP}/bundles/01-example.diff"
expect_failure 'does not match the pinned review input' \
  node "$VERIFY" "${REVIEW_DIRECTORY}/manifest.json" "$MATERIALIZED_BUNDLES"

printf '%s\n' '{"bundles":[]}' > "${TMP}/missing-bundles.json"
expect_failure 'missing: src/example.ts#1, docs/example.md#1' \
  node "$BUILD" "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/missing-bundles.json"

cat > "${TMP}/duplicate-bundles.json" <<'JSON'
{"bundles":[{"name":"one","hunkIds":["src/example.ts#1"]},{"name":"two","hunkIds":["src/example.ts#1"]}]}
JSON
expect_failure 'duplicated: src/example.ts#1' \
  node "$BUILD" "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/duplicate-bundles.json"

ISOLATED_SKILL="${TMP}/isolated/.agents/skills/review-pr"
mkdir -p "$(dirname "$ISOLATED_SKILL")"
cp -RL "$SKILL_DIR" "$ISOLATED_SKILL"
node "${ISOLATED_SKILL}/scripts/prepare-pr-review-input.ts" prepare 42 > "${TMP}/isolated-prepare.out"
ISOLATED_DIRECTORY="$(awk -F= '/^directory=/{ print $2 }' "${TMP}/isolated-prepare.out")"
grep -Fq 'headRefOid=0123456789abcdef' "${TMP}/isolated-prepare.out"
test -f "${ISOLATED_DIRECTORY}/manifest.json"

cat > "${TMP}/comments.json" <<'JSON'
{
  "selectedModels": ["claude-opus-5-6-high", "grok-4.7-high"],
  "comments": [
    {
      "path": "src/example.ts",
      "line": 3,
      "side": "RIGHT",
      "anchor": "export const unchanged = true;",
      "body": "**[P1] - Correctness - confidence 85:**\n\nKeep this finding inline.",
      "modelSlugs": ["grok-4.7-high", "claude-opus-5-6-high"]
    }
  ]
}
JSON

node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" - < "${TMP}/comments.json" \
  > "${TMP}/post.out"
grep -Fq '#discussion_r1' "${TMP}/post.out"
grep -Fq 'Found by: `claude-opus-5-6-high`, `grok-4.7-high`' "${POSTED_COMMENT}"
grep -Fq '"commit_id":"0123456789abcdef"' "${POSTED_COMMENT}"
grep -Fq '"line":3' "${POSTED_COMMENT}"
grep -Fq '"side":"RIGHT"' "${POSTED_COMMENT}"
grep -Fq 'POST repos/example-org/example/pulls/42/reviews ' "${GH_CALLS}"

cat > "${TMP}/legacy-comments.json" <<'JSON'
{
  "selectedModels": ["claude-opus-5-6-high"],
  "comments": [
    {
      "path": "src/example.ts",
      "line": 3,
      "side": "RIGHT",
      "anchor": "export const unchanged = true;",
      "body": "**[P1, confidence 85]:**\n\nKeep this finding inline.",
      "modelSlugs": ["claude-opus-5-6-high"]
    }
  ]
}
JSON
expect_failure 'must start with bold severity and confidence' \
  node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/legacy-comments.json"
expect_failure 'Do not post stale findings' \
  node "$POST" 42 changed-sha "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/comments.json"
FAKE_PATCH_PREFIX='diff --git a/src/new.ts b/src/new.ts\n' \
  expect_failure 'no longer matches the pinned review input' \
  node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/comments.json"

FAKE_EXTRA_FILES=310 node "$PREPARE" prepare 42 > "${TMP}/large-prepare.out"
LARGE_DIRECTORY="$(awk -F= '/^directory=/{ print $2 }' "${TMP}/large-prepare.out")"
grep -Fxq 'files=312' "${TMP}/large-prepare.out"
jq '.comments[0] as $finding | .comments += [range(307; 311) as $file | $finding +
  {path:"extra/file-\($file).md",line:1,anchor:"after",
  body:"**[Unverified] - Correctness - confidence 74:**\n\nNeeds verification: Confirm the documented default."}]' \
  "${TMP}/comments.json" > "${TMP}/large-comments.json"
FAKE_EXTRA_FILES=310 node "$POST" 42 0123456789abcdef "${LARGE_DIRECTORY}/manifest.json" \
  "${TMP}/large-comments.json" > "${TMP}/large-post.out"
jq -e '.event == "COMMENT" and (.comments | length == 5 and .[4].path == "extra/file-310.md")' \
  "${POSTED_COMMENT}" >/dev/null
grep -Fxq 'https://github.com/example-org/example/pull/42#discussion_r5' "${TMP}/large-post.out"
test "$(grep -Fc 'POST repos/example-org/example/pulls/42/reviews ' "${GH_CALLS}")" -eq 2
node "$CLEANUP" "$LARGE_DIRECTORY" > /dev/null

# Use the installed payload for each code skill. Spec audits keep their evidence gate.
for skill in review-pr simplify-code; do
  category=Correctness
  if [[ "$skill" == simplify-code ]]; then category=Extract; fi
  jq --arg skill "$skill" --arg category "$category" '
    .skill = $skill | .comments[0] += {
      path: "docs/example.md", line: 1, anchor: "after",
      body: "**[P2] - \($category) - confidence 0:**\n\nCheck this change."
    }' "${TMP}/comments.json" > "${TMP}/code.json"
  node "${SKILL_DIR}/../${skill}/scripts/post-inline-pr-comments.ts" \
    42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" - < "${TMP}/code.json" > /dev/null
  grep -Fq "**[P2] - $category - confidence 0:**" "${POSTED_COMMENT}"
done
jq '.comments[0].body = "**[P1] - Correctness - confidence 74:**"' \
  "${TMP}/code.json" > "${TMP}/empty-body.json"
expect_failure 'must start with bold severity and confidence' \
  node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/empty-body.json"
jq '.skill = "unknown"' "${TMP}/code.json" > "${TMP}/unknown.json"
expect_failure 'Unknown review skill' \
  node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/unknown.json"
jq 'del(.skill) | .comments[0].body = "**[P1] - Q013 Invariant gap - confidence 74:**\n\nVerify the invariant."' \
  "${TMP}/code.json" > "${TMP}/spec.json"
expect_failure 'confidence of at least 75' \
  node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/spec.json"
jq '.skill = "review-pr"' "${TMP}/comments.json" > "${TMP}/context.json"
expect_failure 'need a changed line' \
  node "$POST" 42 0123456789abcdef "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/context.json"
expect_failure 'Do not post stale findings' \
  node "$POST" 42 changed-sha "${REVIEW_DIRECTORY}/manifest.json" "${TMP}/code.json"
test "$(grep -Fc 'POST repos/example-org/example/pulls/42/reviews ' "${GH_CALLS}")" -eq 4

node "$CLEANUP" "${REVIEW_DIRECTORY}" > "${TMP}/cleanup.out"
grep -Fq "cleaned=${REVIEW_DIRECTORY}" "${TMP}/cleanup.out"
test ! -e "${REVIEW_DIRECTORY}"
grep -Fq "worktree remove --force ${REVIEW_DIRECTORY}/source" "${GIT_CALLS}"
grep -Fq "update-ref -d refs/agent-review-input/$(basename "${REVIEW_DIRECTORY}")/head" "${GIT_CALLS}"
node "$CLEANUP" "${REVIEW_DIRECTORY}" > "${TMP}/repeat-cleanup.out"
grep -Fq "cleaned=${REVIEW_DIRECTORY}" "${TMP}/repeat-cleanup.out"
node "${ISOLATED_SKILL}/scripts/cleanup-review-input.ts" "${ISOLATED_DIRECTORY}" \
  > "${TMP}/isolated-cleanup.out"
test ! -e "${ISOLATED_DIRECTORY}"
UNMARKED_DIRECTORY="$(dirname "$REVIEW_DIRECTORY")/unmarked-$(basename "$TMP")"
mkdir "$UNMARKED_DIRECTORY"
expect_failure 'not a marked review input directory' node "$CLEANUP" "$UNMARKED_DIRECTORY"
rmdir "$UNMARKED_DIRECTORY"

REVIEW_ROOT="$(dirname "$REVIEW_DIRECTORY")"
STALE_DIRECTORY="${REVIEW_ROOT}/review-stale-$(basename "$TMP")"
FRESH_DIRECTORY="${REVIEW_ROOT}/review-fresh-$(basename "$TMP")"
UNMARKED_STALE_DIRECTORY="${REVIEW_ROOT}/review-unmarked-$(basename "$TMP")"
mkdir "$STALE_DIRECTORY" "$FRESH_DIRECTORY" "$UNMARKED_STALE_DIRECTORY"
printf 'agent-review-input\n' > "${STALE_DIRECTORY}/.agent-review-input"
printf 'agent-review-input\n' > "${FRESH_DIRECTORY}/.agent-review-input"
touch -t 202001010000 "${STALE_DIRECTORY}/.agent-review-input"
node "$CLEANUP" --stale > "${TMP}/stale-cleanup.out"
grep -Fq "cleaned=${STALE_DIRECTORY}" "${TMP}/stale-cleanup.out"
test ! -e "$STALE_DIRECTORY"
test -d "$FRESH_DIRECTORY"
test -d "$UNMARKED_STALE_DIRECTORY"
rm -rf "$FRESH_DIRECTORY" "$UNMARKED_STALE_DIRECTORY"

for skill in "$SIMPLIFY" "$REVIEW"; do
  grep -Fq 'prepare-pr-review-input.ts prepare' "$skill"
  grep -Fq 'prepare-pr-review-input.ts verify' "$skill"
  grep -Fq 'build-review-bundles.ts' "$skill"
  grep -Fq 'post-inline-pr-comments.ts' "$skill"
  grep -Fq 'cleanup-review-input.ts' "$skill"
  grep -Fq 'standard input' "$skill"
  grep -Fq 'posts inline comments in one GitHub' "$skill"
  grep -Fq 'new shared module with only the changed importers' "$skill"
  grep -Fq 'Keep bundles bounded.' "$skill"
done

grep -Fq 'approved inline findings' "$REVIEW"
grep -Fq '`anchor`' "$REVIEW"
grep -Fq 'Review the PR according to best software development practices' "$REVIEWER"
grep -Fq 'Read the applicable `AGENTS.md` files and the relevant guides and standards they reference.' "$REVIEWER"
grep -Fq 'Apply more specific instructions where they conflict with broader ones.' "$REVIEWER"
grep -Fq '"skill": "review-pr"' "$REVIEW"
grep -Fq 'headRefOid: <headRefOid>' "$REVIEWER"
grep -Fq '0 to 100 for every finding, with no cutoff' "$REVIEWER"
grep -Fq 'Selected: <exact slug>.' "$REVIEW"
grep -Fq 'Treat skill scripts as command entrypoints.' "$REVIEW"
grep -Fq 'Do not read or inspect their source.' "$REVIEW"
grep -Fq 'If prepare fails or does not report `directory`, report the failure and stop.' "$REVIEW"
grep -Fq 'Do not construct substitute patches, manifests, line maps, or bundles.' "$REVIEW"
grep -Fq 'For bundled PRs, pass `review-index.json` and `source`.' "$REVIEW"
grep -Fq '`patch.diff`, `line-map.json`, `manifest.json`, and `source`.' "$REVIEW"
grep -Fq 'input paths, not line-map contents. The parent does not read the global line' "$REVIEW"
grep -Fq 'Every selected model gets all' "$REVIEW"
grep -Fq 'whole small patch or every bundle' "$REVIEW"
grep -Fq '"path": "<path>"' "$REVIEW"
grep -Fq 'Workspace search skips the' "$REVIEW"
grep -Fq '.agents/skills/review-pr/agents/code-reviewer.md' "$REVIEW"
grep -Fq 'local-checks.md' "$REVIEW"
grep -Fq '/skill:review-pr' "$REVIEW"
for host in pi cursor-desktop cursor-cli codex other; do
  test -f "${SKILL_DIR}/hosts/${host}.md"
  grep -Fq "](hosts/${host}.md)" "$REVIEW"
done
grep -Fq 'Before any other tool call, read only the host file' "$REVIEW"
if grep -Fq 'Use the Cursor runner below when a subagent' "$REVIEW"; then
  echo "expected desktop Cursor to use native delegation" >&2
  exit 1
fi
grep -Fq 'This direct prompt handoff does not invoke' "$REVIEW"
grep -Fq '{ model: "<exact slug>", reviewerId: "pending", status: "planned" }' "$REVIEW"
grep -Fq 'Reviewer model: <exact slug>' "$REVIEW"
grep -Fq 'This is internal orchestration state;' "$REVIEW"
grep -Fq 'do not print it in chat.' "$REVIEW"
grep -Fq 'Do not include the job list or launch counts in successful' "$REVIEW"
grep -Fq 'do not synthesize' "$REVIEW"
grep -Fq 'findings as complete.' "$REVIEW"
if grep -Fq 'Expected <N> reviewers; launched <N>: <exact slugs>.' "$REVIEW"; then
  echo "expected launch counts only for failed reviewer launches" >&2
  exit 1
fi
grep -Fq 'Synthesize without discovering new findings.' "$REVIEW"
grep -Fq 'Same-anchor reports are candidates' "$REVIEW"
grep -Fq '"selectedModels": ["<exact slug>", "<exact slug>"]' "$REVIEW"
grep -Fq '"modelSlugs": ["<exact slug>"]' "$REVIEW"
grep -Fq 'appends the deterministic attribution footer' "$REVIEW"
grep -Fq 'withModelAttribution' "$POST"
grep -Fq 'Never post' "$REVIEW"
if grep -Fq 'AskQuestion' "$REVIEW"; then
  echo "expected review-pr to delegate model selection to its host guidance" >&2
  exit 1
fi
if grep -Fq '[P1, confidence 85]:' "$REVIEW"; then
  echo "expected review-pr posting instructions to use the validated format" >&2
  exit 1
fi
if grep -Fq 'Recommended' "$SIMPLIFY"; then
  echo "expected simplify-code model labels to use exact slugs" >&2
  exit 1
fi
if grep -Fq 'subagent_type: code-reviewer' "$REVIEW"; then
  echo "expected review-pr to use its bundled agent instructions" >&2
  exit 1
fi
