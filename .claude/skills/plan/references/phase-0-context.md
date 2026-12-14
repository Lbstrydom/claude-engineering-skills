---
summary: Phase 0 to 0.6 commands and return states - stack, scope, neighbourhood, domains, incidents, budgets, map.
---

# Phases 0 to 0.6 — stack, scope and context

Every step here is **read-only/idempotent**: re-run it after a compaction.

## Phase 0 — Repo Stack Detection + Scope Detection

### Repo Stack Detection

```bash
node scripts/cross-skill.mjs detect-stack
```

Returns `{ stack, pythonFramework, detectedFrom }`.

| `stack` | Profile to apply |
|---|---|
| `js-ts` | Universal principles |
| `python` | Universal + Python profile (see references) |
| `mixed` | File-based routing per the touched files; both profiles if both languages |
| `unknown` | Universal principles only |

### Scope (the new bit)

Choose ONE of: `backend`, `frontend`, `full-stack`. Use this
decision tree:

| Signal | Conclusion |
|---|---|
| User explicitly passed `--scope=X` | Use X |
| Task touches only routes/services/models/migrations/CLIs/scripts/server | `backend` |
| Task touches only components/pages/layouts/styles/forms/UI flows | `frontend` |
| Task spans both, OR mentions API + UI together, OR is a feature with user-visible behavior backed by data | `full-stack` |
| Genuinely uncertain | `full-stack` (safer — extra principles cost a few tokens vs missing real concerns) |

**Cite the detected scope at the top of the plan** in a one-liner so
the auditor and reviewer know which principle sets apply.

Lazy reference loading by scope:

| Scope | References to load in Phase 2/3 |
|---|---|
| backend | `engineering-principles.md` (+ python-backend-profile if Python) |
| frontend | `ux-principles.md` + `technical-principles.md` (+ python-frontend-profile if Python+templates) |
| full-stack | All of the above |

## Phase 0.5 — Architectural-memory Neighbourhood

If the architectural memory is populated for this repo (a prior
`node scripts/symbol-index/refresh.mjs` succeeded), consult the symbol-index for near-duplicates BEFORE proposing new code:

```bash
node scripts/cross-skill.mjs get-neighbourhood --json '{
  "targetPaths": ["<paths/being/touched>"],
  "intentDescription": "<one-line task summary>",
  "kind": ["function","class","component","hook","route","method"]
}'
```

Inline the returned `markdown` field as **"Neighbourhood considered"**
near the top of the plan output. Handle by state:

- `cloud:false` or `repoRegistered:false` → emit literal `node scripts/symbol-index/refresh.mjs` hint; proceed (nothing compared).
- `cloud:true, records:[]` → "No near-duplicates found — proceed" only if `coverage.status:"verified"`, else absence of evidence: search by hand.
- `EMBEDDING_MISMATCH` / `RPC_ERROR` → emit `_consultation failed: <code>; plan proceeds without architectural context_`; continue.
- `BAD_INPUT` → surface to user, abort plan generation.

A `precedent` band means existing code occupies this space: open the named
symbols and decide on the code whether to reuse, extend, or write a sibling —
then record which and why under "Proposed Architecture" (a distance score cannot see dependency direction, API shape or
ownership). `review` = below the repo's noise floor (proceed); `unscored` = no embedding, nothing compared.

The **Domain** column flags domain-mismatch reuse candidates
→ `context-callouts.md` §Phase 0.5 — read when a candidate sits in another domain.

### Phase 0.5b — Compute target domain(s) and surface boundary work

Run alongside the neighbourhood query:

```bash
node scripts/cross-skill.mjs compute-target-domains --json '{
  "targetPaths": ["<paths/being/touched>"]
}'
```

Returns `{domains: [...], untaggedPaths: [...], crossDomain: bool, ruleCount}`.

Render two header lines in the plan output (right after the metadata
block):

- **Always** (when `domains.length > 0`):
  `- **Target domain(s)**: \`<d1>\`, \`<d2>\``
- **When `crossDomain === true`** (>1 distinct tagged domain):
  `- ⚠ **Cross-domain work** — touches >1 domain; confirm boundary crossings are intentional.`
- **When `untaggedPaths.length > 0`** (paths matched no rule):
  `- ⚠ **Untagged paths**: \`<p1>\`, \`<p2>\` — these don't match any rule in \`.audit-loop/domain-map.json\`. Consider adding a rule before designing.`

Both warnings are heads-ups, not blocks. They surface architectural
decisions the planner should make explicitly.

### Phase 0.5c — Security incident neighbourhood (proactive memory)

Run alongside the arch-memory + target-domains queries:

```bash
node scripts/cross-skill.mjs get-incident-neighbourhood --json '{
  "targetPaths": ["<paths/being/touched>"],
  "intentDescription": "<one-line task summary>",
  "k": 3
}'
```

Render **only when `records.length > 0`** (no "no incidents" line); a `freshnessWarning` (above the table) or a
`hint` (no strategy doc: bootstrap warning at the top) → `context-callouts.md` §Phase 0.5c.

Soft warning only — never blocks plan generation.

For any plan that crosses a trust boundary surfaced in the incidents
callout, add a required **"Security Considerations"** section in the
plan output addressing each relevant invariant.

### Phase 0.5d — Budget steering

`node scripts/budget-crossing-gate.mjs --report --near-ceiling --base "origin/$DEST" --paths "$PATHS"`: new
single-purpose modules go in a feature folder, not a near-ceiling catch-all. → `budget-steering.md`.

### Phase 0.6 — Read the rendered architecture map for the target domain(s)

If `docs/architecture-map.md` exists AND target domains are non-empty:
**Read** the file (or `Grep` for `## <domain>`) and read the symbol
table beneath each target-domain section — the domain's full inventory
(and its summary, if any), complementing the embedding query.
