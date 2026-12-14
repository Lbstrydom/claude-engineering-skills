---
summary: The /explain response template - sections, safe-change advice and the word budget.
---

# Step 5 — Response template

Produce a single Markdown response with these sections (omit any that
have no data):

```markdown
## What it is

One sentence describing the symbol/file purpose.

## Why it exists (history)

- Created **YYYY-MM-DD** by **<author>** in commit `abc1234` ("commit message")
- Most recent substantive change: **YYYY-MM-DD** by **<author>** ("commit message")
- Originating PR: #N "<title>" (if known)
- Co-evolved with: <files frequently changed together>

## Why this shape (architectural context)

- Plan: `docs/plans/<plan-file>.md` motivated this design (cite the relevant section)
- Principle citations from AGENTS.md / CLAUDE.md: <list>
- Architectural-memory ranking: this is the **canonical** version of <pattern> / OR a **sibling** to <other symbols>
- Accepted technical debt: <relevant entries from AGENTS.md "Accepted Technical Debt">

## Near-duplicates / related code

If architectural-memory found similar symbols, list them with similarity scores:

| Sim | Symbol | Path | Purpose |
|---|---|---|---|
| 0.85 | `<other>` | `path:line` | <purpose> |

Note explicitly whether this is the canonical version or an alternate.

## Safe-change advice

Based on coupling + plan + principles:
- **Safe to change** (low coupling, no plan citations) — list any tests that will catch regressions
- **Change with care** (cited in plan, has near-duplicates) — list the plan section to update + sibling symbols to reconcile
- **Do not change without re-planning** (load-bearing per plan, frequently co-changed with multiple files) — recommend running `/plan` for the proposed change first

## Sources used

- arch-memory: <yes/no>
- git blame: <N lines>
- git log: <N commits>
- AGENTS.md/CLAUDE.md: <N matches>
- docs/plans/*.md: <N matches>
- file read: <bytes>
```

Keep the response under ~600 words. If a section is empty (e.g., no plan
mentions), omit it rather than padding.

