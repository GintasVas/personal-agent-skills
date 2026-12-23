# Personal agent skills

Source of truth for Gintautas's personal skills in Cursor, Codex, and Claude Code.

```bash
scripts/install.sh            # link skills/* into every harness
scripts/install.sh --dry-run  # show what would change
scripts/install.sh --check    # exit 1 on drift
```

The installer links eligible skills into `~/.agents/skills` (Codex, Cursor), `~/.claude/skills`
(Claude Code), and the Cursor user store. Copies of the same name in
`~/.codex/skills` and `~/.cursor/skills` move to
`~/.local/state/personal-agent-skills/backups/`. Edits apply at once through the
links. The `post-merge` hook reruns the installer after `git pull`, so new or
deleted skills link and unlink on their own.

To add a skill, create `skills/<name>/SKILL.md`. To share it without automatic
local installation, add its directory name to [`no-install.txt`](no-install.txt).
Use one name per line. Run `scripts/install.sh` to update the links.
Keep skills harness-neutral; reference bundled files as `<this-skill-dir>/...`.

`review-pr` and `simplify-code` share the TypeScript scripts, host guidance,
and local check rules in [`skills/shared/review-automation/`](skills/shared/review-automation/).
Keep these three directories together when syncing from the work catalog.
`spec-audit-pr` uses [`scripts/review/`](scripts/review/).

Clone the repository to keep the links intact.
To share one skill as a standalone directory, copy it with `cp -RL` so it
includes the linked files.
