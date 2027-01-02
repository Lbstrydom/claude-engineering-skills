# Strip AI co-author lines from commits

- **Status**: In Progress
- **Date**: 2027-01-02
- **Scope**: backend

## Problem

Agents type `Co-authored-by: <AI assistant>` into commit messages by hand. Tool settings are already off, and
GitHub's squash merge copies the line onto the default branch.

## Design

1. `scripts/lib/ai-coauthor.mjs`: the one matcher. A line is removed only when its name AND address both match a
   known AI identity. Every other byte is kept.
2. `scripts/commit-msg-strip.mjs`: run by a `commit-msg` hook. Always exits 0. A message that would end up empty is
   left alone, so git never aborts a commit because of it.
3. The switch is the hook itself: a `commit-msg` hook in the repo's effective hooks folder that names
   `commit-msg-strip.mjs`. No hook, no stripping, in the helpers too.
4. `ship-commit` and `ship-train` use the same helper (they can bypass hooks or build a squash body).
   `ci-merge` supplies the squash body only when GitHub's default one would carry an AI line: from a commit
   message, or from an AI commit author.
5. Install: CES commits `.githooks/commit-msg`. `npm run hooks:install` adds it to targets whose registry entry
   says `stripAiCoAuthors: true` (the built-in ones). An existing `commit-msg` hook is reported, never overwritten.
   The public installer installs no hook.

## Acceptance Criteria

- Real `git commit` and `--amend` runs drop the line in body and trailer positions; human, Dependabot,
  `github-actions` and `AI-*` lines stay.
- A commit succeeds when node or the script is missing.
- A consumer's own `commit-msg` hook is unchanged after install and uninstall.
- A linked worktree without the synced tooling uses the main checkout's copy.
