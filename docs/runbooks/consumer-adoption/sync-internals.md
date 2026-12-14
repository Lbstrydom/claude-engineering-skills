# Consumer adoption: Sync internals

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Sync internals (moved from AGENTS.md, 2026-07-13 sprawl trim)

### Migrations: tracked-only source, visible retirement (2026-11-22)

The migration set the sync ships to `.audit-loop/migrations/` is what **git tracks** under the source's `supabase/migrations/`
(`syncMigrationsReport`, via `listShippableMigrations`), never the directory listing. An untracked file is named in the sync
output (`refused … UNTRACKED source migration(s)`) and not shipped; if git cannot answer, the sync aborts for that target.
When upstream stops tracking a migration the manifest says the sync wrote, GC retires it from the consumer by the usual
rule: copy unchanged since the sync wrote it → removed (a working-tree deletion for the consumer to commit); edited →
`hold`; declared in `.sync-overrides.json` → `hold`, never deleted even under `--overwrite-diverged`. Held ones land in the
receipt's `retiredHeld`, which is how a consumer's "store behind this revision" refusal recognises an **orphaned** file and
stops advising `--migrate` for it.

### Why isolated

ai-organiser has its own `scripts/` with `automated-tests.js`,
`install-ffmpeg.js`, `persona-harness/`, etc. wine-cellar-app has
its own. Without isolation, our 40+ tooling files mix into theirs
and either (a) pollute the consumer's commits when tracked, or
(b) clutter `git status` when untracked. The `scripts/.claude-skills/`
subdir makes ownership obvious and structurally avoids name
collisions.

### What sync writes

`scripts/sync-to-repos.mjs` writes to each consumer:

| What | Where in consumer | Tracked? |
|---|---|---|
| Tooling files (`scripts/X.mjs` and subdirs) | `scripts/.claude-skills/X.mjs` etc. | No (gitignored) |
| Skill `.md` files (`.claude/skills/**`) | `.claude/skills/**` (rewritten — paths in body point at `scripts/.claude-skills/`) | Yes |
| Editor config (`.vscode/mcp.json`) | same path (rewritten if it references scripts) | Yes |
| Claude Code hooks + settings (`.claude/hooks/`, `.claude/settings.json`) | same path (rewritten) | Yes |
| Per-consumer manifest (`scripts/.sync-manifest.json`) | same path; layout=`isolated` | No (gitignored 2026-07-21 — Feature B of sync-ownership-from-content.md; `sync-isolation-verify` reads it from disk) |
| Migrations (`supabase/migrations/*.sql` in source) | `.audit-loop/migrations/*.sql` | Yes |

The managed `.gitignore` block also covers our **runtime outputs** (`AUDIT_RUNTIME_IGNORES`
in `sync-to-repos.mjs`: `.audit/cache-metrics.jsonl`, `.audit-loop/*-{observed,verify-result,drift-ledger}.json`,
`.audit-loop/arm-eval-toggle.json`, `.audit/tiered-shadow-log*.jsonl`, and
`docs/arm-eval/{sessions,worksheets}/*` — arm-eval exports are a *tracked* auditable
record in the SOURCE repo but local-only runtime output in consumers, where the
authoritative capture is the cloud `arm_eval_*` tables) so audit / `--verify` runs
don't churn in consumers. Because a `.gitignore` rule never untracks an
already-committed file, sync ALSO self-heals: after writing the block it
`git rm --cached`'s any tracked file matching those patterns
(`scripts/lib/sync-untrack.mjs`, faithful gitignore-glob semantics so `*` never
crosses `/` → a consumer's own files and `.audit-loop/migrations/*.sql` are never
swept; the consumer commits the resulting index change). Idempotent; dry-run
previews it.

### Key modules

- `scripts/lib/sync-path-map.mjs` — bidirectional path mapper (`sourceRelToDestRel`/`destRelToSourceRel`), single source of truth for the layout.
- `scripts/lib/sync-rewriter.mjs` — ownership-aware command rewriter. Only rewrites `node scripts/X.mjs` references when `X` is a file we own (consumer-owned `scripts/foo.js` stays untouched). Exports `COMMAND_REGEX` so the verifier reuses the same parser.
- `scripts/lib/sync-gitignore.mjs` — managed-block `.gitignore` manager. Validates marker state and aborts on malformed input (no fail-soft).
- `scripts/lib/sync-isolation-verify.mjs` — CLI verifier consumers run during migration (`--gates 1,2A,2B,2C,3,4,5,6,7,8,9`). Gate 9 lints every `.claude/skills/*/SKILL.md` for a known frontmatter key indented under a block scalar (parsed as text, silently inert) via `lib/skill-frontmatter-layout.mjs`; surfaced by `doctor` as `sync/skill-frontmatter-layout`.
- `scripts/lib/remove-legacy-synced.mjs` — migration helper. Reads the legacy manifest, hash-verifies each file (skips on mismatch — won't destroy locally-modified content), preflight-blocks on dirty tracked files unless `--force-dirty`.
- `scripts/lib/npm-script-enumerator.mjs` — extracts `npm run X` references from synced skill `.md` so the consumer's `package.json` scripts can be reconciled.
