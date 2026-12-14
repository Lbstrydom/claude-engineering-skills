---
summary: Phase 5 in detail - right-sizing gate, system-level questions, flexibility and UI checklists.
---

# Phase 5 — sustainability

Every step here is **read-only/idempotent**: re-run it after a compaction.

## Phase 5 — Long-Term Sustainability

Resist the urge to solve only the immediate problem. Every plan answers:

### Right-sizing gate (when the plan introduces new structure)

The flexibility checklist below biases toward abstraction; this is its
counterweight (**Design right-sizing**, AGENTS.md). **When the plan introduces a
new abstraction, dependency, persistent artifact, or config surface** (the §7b
Gate-1 trigger class — skip for trivial plans), write three lines so the chosen
design is visibly in the middle, not on either cliff:

- **Band-aid extreme** — the quickest patch that leaves the root cause to resurface.
- **Over-engineered extreme** — the fully general/abstract/configurable version.
- **Chosen** — and the **current** requirement it serves. *No current requirement
  → drop the abstraction.* "Might need it later" / "cleaner" / "extensible" is not
  a current requirement (YAGNI overrides the flexibility checklist).

→ `authoring-rationale.md` §Phase 5 — right-sizing gate — read when the three lines feel like ceremony.

**Manual vs scripted**: state in the plan which path the work takes and why
→ `authoring-rationale.md` §Phase 5 — manual vs scripted — read when
a change repeats across many similar sites (≥~5 regular edits).

### System-level thinking (always)

- **What assumptions does this design encode?** Which might change?
- **If requirements change in 6 months, what breaks?** Design seams now so changes are localised.
- **Does this tighten or loosen coupling?** Prefer loose coupling — components communicate through well-defined interfaces.
- **Patterns or exceptions?** If this is the first of its kind, design as a pattern others can follow. If it deviates, justify why.

### Architecture flexibility checklist

- [ ] **Data-driven over logic-driven**: behaviour by data/config, not rewriting code?
- [ ] **Strategy pattern over switch**: would a new variant require a new file (good) or modifying existing function (bad)?
- [ ] **Composable pipeline**: can processing steps be added, removed, reordered without rewriting?
- [ ] **Abstraction boundaries**: if we swap DB, AI provider, or external API, how many files change? Target: 1–2 adapter files.
- [ ] **Migration path**: if this outgrows its design, is there a clear upgrade path without rewrite?

### UI-specific (frontend or full-stack scope)

- **What if the design system changes?** CSS variables + reusable classes?
- **What if we add more items/views?** Does the layout scale from 5 to 500? From 3 tabs to 12?
- **What if mobile support tightens?** Is the component architecture responsive-ready?
- **What if accessibility requirements tighten?** ARIA attributes, keyboard flows, focus management already in place?
- **Are we creating a reusable pattern?** First of its kind → design as template.
