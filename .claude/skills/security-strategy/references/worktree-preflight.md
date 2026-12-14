---
summary: Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree.
---

# Worktree preflight — the hydrate remedy

The SKILL.md marker says: in a linked git worktree `scripts/.claude-skills/` is
absent (it is gitignored, so `git worktree add` does not populate it), and every
command that uses it dies on a bare `MODULE_NOT_FOUND`. The fix is the tracked
bootstrap the marker names, which copies the tooling tree in from the main checkout.
Hooks and the fleet stale-bundle warnings run it through a `skills:hydrate` script in
`package.json`.

> **GENERATED COPY — do not edit.** The canonical is
> [`docs/audit/shared-references/worktree-preflight.md`](https://github.com/Lbstrydom/claude-engineering-skills/blob/main/docs/audit/shared-references/worktree-preflight.md).
> Regenerate with `node scripts/sync-shared-audit-refs.mjs`; `npm run check`
> fails on drift. Links above were re-spelled for this location — a target
> outside this skill's own directory becomes an absolute upstream URL,
> because this copy is copied again into `.claude/skills/`, then into
> consumer repos, and a packaged skill ships only its own directory — no
> relative path reaches anything else. So this file is NOT byte-identical
> to the canonical by design.

## When the repo has no `skills:hydrate` script

It has not adopted the remedy yet. Ask the user before changing their
`package.json`; with their go-ahead, add this entry to its `scripts` and run it:

```json
"skills:hydrate": "node .audit-loop/hydrate-bootstrap.mjs"
```

It runs the dependency-free bootstrap the sync writes to
`.audit-loop/hydrate-bootstrap.mjs`. It copies `scripts/.claude-skills/` and the
bundle stamp in from the main checkout, deletes what the source dropped, and
refuses (exit 1, nothing written) on a missing or malformed stamp or any symlink
or junction. `node .audit-loop/hydrate-bootstrap.mjs --dry-run` shows what it would change.

**The file must exist first, and it is tracked.** In order:

1. The main checkout has `.audit-loop/hydrate-bootstrap.mjs` — a sync from
   claude-engineering-skills writes it. Absent there: re-sync before anything else.
2. Commit it (with the user's go-ahead, like the rest of the sync's output), or a
   worktree made from HEAD will not have it.
3. A worktree whose branch predates that commit can still be hydrated by running
   the main checkout's copy by path from the worktree, with `$MAIN` set to the
   main checkout's path: `node "$MAIN/.audit-loop/hydrate-bootstrap.mjs"` (it
   hydrates the directory it is run from).

**Replacing an existing inline `skills:hydrate`:** the doctor (`hydration/remedy-missing`)
reports a known retired copy as `outdated`, and that one is safe to replace with
the entry above. Any other inline hydrator is the repo's own: read what else it
does before replacing it.

## Why this lives here and not in SKILL.md

The recipe was once ~1,700 characters (about 870 tokens), inlined in every
skill's marker block, where it cost every invocation that budget and pushed the rest
of the skill toward the 5,000-token prefix Claude Code keeps after context
compaction. A skill's own `references/` directory is copied with the skill, so this
file reaches the same reader the marker does — including in an unadopted consumer,
where neither the npm script nor `docs/runbooks/` exists yet.

Rationale and incident history (source repo only — `docs/runbooks/` is not synced
to consumers): `docs/runbooks/consumer-adoption.md` §"Linked git worktrees".
