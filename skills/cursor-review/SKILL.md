---
name: cursor-review
description: >-
  Review a PR with GPT-6.2 Sol High for correctness and both Claude Opus 5.6
  High and GPT-6.2 Sol High for simplification. Post all, then address-comments.
  Use for "my usual review flow" or "review this PR in Cursor".
disable-model-invocation: true
---

# Cursor review

Usage: `/cursor-review <PR URL> [--N]`. Use the current PR when omitted.
`--N` is a positive integer threshold, such as `--10`. Without it, run once.

Prefer Cursor CLI. Find `cursor-agent` on PATH or in `~/.local/bin`; check
`status` and `--list-models`. Require both model IDs below. Never use Auto
or a substitute. If signed out, use `NO_OPEN_BROWSER=1 cursor-agent login`
and share its authorization link. CLI login is separate from desktop login.

Read the repo's `review-pr` and `simplify-code` skills and their Cursor CLI
host guidance. Follow their preparation, trust, runner, verification, and
posting steps. Launch all three model-pinned CLI workers in Ask mode, in parallel,
through this skill's `scripts/cursor-run-reviewer.mjs`. It passes `--trust`
automatically. Use it instead of a repository copy of the runner.
The parent handles posting and fixes. Never bypass permissions with `--force`.

Each round:

1. Push the intended changes. Pin one published PR head for all three
   independent passes. Give each pass separate input and output paths.
   - `review-pr --model gpt-6.2-sol-high`
   - `simplify-code --model claude-opus-5-6-high`
   - `simplify-code --model gpt-6.2-sol-high`
2. Wait for all three passes. Verify each input against the pinned head.
   Combine the findings and use `post all`. Post and count each distinct
   issue once, even when multiple reviewers report it.
3. Run `address-comments` in the PR checkout, verify fixes, and push.
4. If `--N` was supplied and this round's combined count is at least N,
   repeat all three passes on the updated head with the same threshold.
   Stop below N or after three rounds total, including the first.

"Just post, no fixing" stops after posting one round, even with `--N`.
If a pass fails or a finding needs a user decision, report the blocker;
do not count an incomplete round as clean. Report each round's count and
remaining findings, including any left at the cap. Merge only if asked,
via `babysit-pr`.

Use the desktop app only when CLI is unavailable or blocked and the app is
usable. Follow `use-computer`. Start a separate chat for each pass above.
Select the specified model and send `/<skill> <PR URL> --model <model ID>`.
Apply the same verification, deduplication, posting, and round rules.
