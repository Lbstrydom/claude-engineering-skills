---
summary: Phases 1 and 1.5 in detail - persona history, the exploration checklist, and the execution model.
---

# Phases 1 and 1.5 — explore, then the execution model

Every step here is **read-only/idempotent**: re-run it after a compaction.

## Phase 1 — Understand Before You Design

**Explore the codebase FIRST.** The biggest planning failure is
proposing solutions without understanding what already exists.

### Pre-step — Persona test history (frontend or full-stack scope only)

If scope ⊇ frontend, check whether persona testing has surfaced pain points in
the area being planned (repo resolution: `context-callouts.md` §Phase 1).

```bash
node scripts/cross-skill.mjs get-persona-sessions-by-repo --limit 5 --select persona,focus,verdict,findings,p0_count,p1_count
```

`cloud:false` or `measured:false` → proceed without this signal; an empty `rows` is never "no findings".

Filter `rows` whose `focus` overlaps with the feature. If matches found, include in the Context Summary as **Known user-visible issues**
(→ `context-callouts.md` §Phase 1 — read when rendering that block). Treat P0/P1 matches as HIGH priority in the design.

### Exploration checklist (apply the rows that match scope)

**Always**:
1. **Map the landscape**: read the relevant existing files
2. **Identify existing patterns**: how does the codebase already solve similar problems?
3. **Find reusable components**: existing services, utilities, abstractions, components
4. **Check for prior art**: something similar partially built?

**If scope ⊇ backend**:
5. **Trace the data flow**: request lifecycle from route → service → DB and back

**If scope ⊇ frontend**:
6. **Audit the current UI**: read relevant HTML/CSS/JS for the area being changed
7. **Map component landscape**: existing modals, cards, grids, forms, toasts
8. **Identify the design language**: colour palette, typography, spacing, button styles
9. **Trace user flows**: how the user navigates to and through related features
10. **Check responsive behaviour**: how the UI handles different screen sizes
11. **Note pain points**: what feels clunky, inconsistent, or confusing

Propose a plan only after exploration is complete.

## Phase 1.5 — Execution Model (backend or full-stack scope only)

Forced question: **Are any planned operations dependent on others?**
If yes, identify chains, prerequisites, and per-chain atomicity (typical
cases: batch ops, multi-step workflows, state transitions, cross-entity swaps
→ `authoring-rationale.md` §Phase 1.5 — read when unsure whether a dependency exists).

### What to produce

1. **Dependency graph**: which operations must complete before others can start?
2. **Chain identification**: group dependent operations into atomic chains
3. **Failure semantics**: for each chain — rollback, retry, skip?
4. **Concurrency model**: can chains run in parallel, or must they be serial?

If all operations are independent — document that explicitly and move on.
If ANY dependency exists — define execution order, atomicity boundary,
and partial-failure recovery before proceeding.

For frontend-only scope, this phase typically reduces to "operations are
independent" and you move on quickly.
