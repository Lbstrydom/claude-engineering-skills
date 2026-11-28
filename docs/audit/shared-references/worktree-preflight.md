---
summary: Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree.
---

# Worktree preflight — the hydrate remedy

The SKILL.md marker says: in a linked git worktree `scripts/.claude-skills/` is
absent (it is gitignored, so `git worktree add` does not populate it), and every
command that uses it dies on a bare `MODULE_NOT_FOUND`. The fix is the
`skills:hydrate` npm script, which copies the tooling tree in from the main checkout.

This is the canonical copy. Consuming skills carry a
`references/worktree-preflight.md` synced by
`node scripts/sync-shared-audit-refs.mjs` and drift-checked in `npm run check`.
**Edit this file, never a copy.**

## When the repo has no `skills:hydrate` script

It has not adopted the remedy yet. Ask the user before changing their
`package.json`; with their go-ahead, add this entry to its `scripts` and run it:

```json
"skills:hydrate": "node .audit-loop/hydrate-bootstrap.mjs"
```

It runs the dependency-free bootstrap the sync writes to
`.audit-loop/hydrate-bootstrap.mjs`. That file is **tracked**: commit it, or a
worktree made from HEAD will not have it. It copies `scripts/.claude-skills/` and
the bundle stamp in from the main checkout, deletes what the source dropped, and
refuses (exit 1, nothing written) on a missing or malformed stamp or any symlink
or junction. `node .audit-loop/hydrate-bootstrap.mjs --dry-run` shows what it would change.

A repo whose `skills:hydrate` is a long inline `node -e` one-liner has a retired
copy: replace it with the entry above.

## Why this lives here and not in SKILL.md

The recipe was once ~1,700 characters (about 870 tokens), inlined in every
skill's marker block, where it cost every invocation that budget and pushed the rest
of the skill toward the 5,000-token prefix Claude Code keeps after context
compaction. A skill's own `references/` directory is copied with the skill, so this
file reaches the same reader the marker does — including in an unadopted consumer,
where neither the npm script nor `docs/runbooks/` exists yet.

Rationale and incident history (source repo only — `docs/runbooks/` is not synced
to consumers): `docs/runbooks/consumer-adoption.md` §"Linked git worktrees".
