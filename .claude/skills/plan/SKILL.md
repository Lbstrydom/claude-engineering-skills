---
name: plan
description: |
  Unified architecture + UX planner with engineering principles. Auto-detects
  whether the work is backend-only, frontend-only, or full-stack and applies
  the appropriate principle sets. Use when the user asks to plan, design, or
  architect anything — features, refactors, API endpoints, services, UI
  components, pages, layouts, user flows, modals, forms, visual changes,
  database schemas. Also auto-invoke when detecting planning context like
  "I want to add", "let's design", "plan the implementation", "how should we
  structure this", "I need to refactor", "design the UI for", "build a
  component", "improve the UX of". Invoke on the request's shape; don't
  explore the repo for stack context first and answer directly — the skill
  gathers that itself once invoked. Accepts a task description as argument;
  an explicit scope hint and diagram controls are available as flags.
  Triggers on: "plan", "design this", "architect this".
  Full command syntax: see the Usage section in this skill.
allowed-tools: Bash(node scripts/cross-skill.mjs detect-stack)
---

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
Example: /plan add a wine recommendation engine
Usage: /plan <task description>                                  — auto-detected scope
Usage: /plan <task> --scope=backend|frontend|full-stack          — explicit scope hint
Usage: /plan <task> --no-diagram                                 — skip the architecture mermaid block
Usage: /plan <task> --diagram=sequence|graph|er|state            — force a specific mermaid diagram type
Usage: /plan <task> --campaign                                   — an evaluation/test campaign: adds the C1-C12 contract
Triggers on: "plan", "design this", "architect this", "I want to add",
"let's design", "plan the implementation", "how should we structure this".
```

# Unified Architecture + UX Planner

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/plan/SKILL.md` in full before continuing — the later steps still apply.
> After a compaction, find the step you were on; if its phase reference is not in your context, re-read it.

One consolidated plan document, even for cross-stack work.

## Phase 0 — Repo Stack Detection + Scope Detection

**Before Phase 0, read `references/phase-0-context.md`** (Phases 0 to 0.6).

Run `detect-stack`, then choose ONE scope: `backend`, `frontend` or `full-stack` (`--scope=X` wins; genuinely uncertain → `full-stack`). Cite it at the top of the plan.

- **0.5 Neighbourhood** (memory populated): query before proposing new code; inline it as "Neighbourhood considered".
  - `cloud:false` / `repoRegistered:false` → emit the refresh hint, proceed (nothing compared).
  - Empty records → "No near-duplicates found — proceed" only if `coverage.status:"verified"`, else absence of evidence: search by hand.
  - `EMBEDDING_MISMATCH` / `RPC_ERROR` → note the failed consultation, continue. `BAD_INPUT` → surface to user, abort plan generation.
  - `precedent` band → open the named symbols; record reuse / extend / sibling and why.
- **0.5b Target domains**: cross-domain and untagged-path warnings are heads-ups, not blocks.
- **0.5c Security incidents**: soft warning only — never blocks plan generation. A plan crossing a trust boundary they surface must carry a "Security Considerations" section.
- **0.5d Budget steering**, then **0.6**: read the architecture map for the target domains.

## Phase 1 — Understand before you design

**Before Phase 1, read `references/phase-1-explore.md`.**

**Explore the codebase FIRST**; propose a plan only after exploration is complete. Frontend scope also checks persona history (P0/P1 matches are HIGH priority).
`cloud:false` or `measured:false` → proceed without this signal; an empty `rows` is never "no findings".

**Phase 1.5** (backend/full-stack): are operations dependent? If ANY dependency exists, define order, atomicity boundary and partial-failure recovery before proceeding; if none, say so.

## Phases 2–4 — Principles, by scope

Read each file the scope needs, and cite principle numbers:

- **Phase 2**, scope ⊇ backend: `references/engineering-principles.md` (1–20) → "Proposed Architecture".
- **Phase 3**, scope ⊇ frontend: `references/ux-principles.md` (26, plus Nielsen) → "UX Design Decisions".
- **Phase 4**, scope ⊇ frontend: `references/technical-principles.md` (#27–43) → "Technical Architecture".

Python adds `references/python-backend-profile.md` / `references/python-frontend-profile.md` for the touched side.

## Phase 5 — Long-term sustainability

**Before Phase 5, read `references/phase-5-sustainability.md`.**

A new abstraction, dependency, persistent artifact or config surface gets the right-sizing three lines (band-aid / over-engineered / chosen); **no current requirement → drop the abstraction.** State manual vs scripted, and why.

## Phase 6 — Present the plan

**Before Phase 6, read `references/phase-6-document.md`.** ONE document (no merged child plans): §0 living record, §1 context, §2 architecture (mermaid unless `--no-diagram`), §3–5 frontend, §6 sustainability, §7 files, §8 risks, §9 testing, §10 acceptance (frontend), §11 clustering.

- **§1 Code Trace** is required on any non-trivial plan (≥6 files, ≥2 subsystems, a dependency chain, or >1 sitting); absent or hand-waved → back to Phase 1. Pin every `file:line` to the commit you read it at.
- **§7b phases** ONLY at Gate 1 (that same trigger); otherwise flat — never a lone "Phase 1".
- Write every path REPO-RELATIVE and never invent file references; self-check with `node scripts/lib/plan-paths.mjs` (report-only).
- **§9** carries a **Proof plan** (every scope): `references/proof-oracle.md`.
- **§10** asserts semantic DOM contracts only, never CSS classes or internal state. `/ux-lock verify` grades it: a report, not a gate.
- **§11** ONLY when §7b fired AND there are ≥2 clusters (Gate 2), in the reference's exact grammar.
- **A measurement is a campaign** (eval, labelled test set, experiment, or `--campaign`): `references/campaign.md`, with its dress rehearsal before the real run.

## Phase 6.5 — Validate diagrams, Phase 7 — Persist

**Before Phase 6.5, read `references/phase-7-persist.md`.**

With a mermaid block and the Mermaid MCP available, validate it and fix errors before persisting.
- **MCP not available** → **skip and proceed, never fail.** The Mermaid MCP
  is optional; say once that the block was not validated.

Save to `docs/plans/<descriptive-name>.md` with its metadata header, then register it with `upsert-plan` (payload written to a file, piped via `--stdin`, carrying the user's ORIGINAL task as `taskText`).
A plan that must not ship before another carries a structured `- **Depends on**:` line, read back by
`node scripts/check-plan-status.mjs --check-deps <this-plan>` — a nudge, never a gate.
`upsert-plan` fires arm-eval capture itself — never run `arm-eval-maybe-capture`
too.

---

## Reference files

Phase rows are mandatory reads; the rest only when the trigger applies.

| File | Summary | Read when |
|---|---|---|
| `references/phase-0-context.md` | Phase 0 to 0.6 commands and return states - stack, scope, neighbourhood, domains, incidents, budgets, map. | Phase 0 (mandatory). |
| `references/phase-1-explore.md` | Phases 1 and 1.5 in detail - persona history, the exploration checklist, and the execution model. | Phase 1 (mandatory). |
| `references/phase-5-sustainability.md` | Phase 5 in detail - right-sizing gate, system-level questions, flexibility and UI checklists. | Phase 5 (mandatory). |
| `references/phase-6-document.md` | Phase 6 plan document - every section template, the diagram table, phase and cluster grammar, criteria format. | Phase 6 (mandatory). |
| `references/phase-7-persist.md` | Phases 6.5 to 7.5 - Mermaid validation, the plan file header, Depends on, and the upsert-plan call. | Phase 6.5 (mandatory). |
| `references/engineering-principles.md` | 20 engineering principles — core design, robustness, performance, sustainability. | Phase 2, scope ⊇ backend. |
| `references/ux-principles.md` | 26 UX + design principles — Gestalt, interaction, cognitive load, accessibility, state/resilience. | Phase 3, scope ⊇ frontend. |
| `references/technical-principles.md` | 17 technical implementation principles — component architecture, state, events, CSS/styling. | Phase 4, scope ⊇ frontend. |
| `references/python-backend-profile.md` | Python backend profile — framework-tagged principle checks + stack commands + anti-patterns. | Python (or mixed) backend files. |
| `references/python-frontend-profile.md` | Python frontend profile — Jinja/Django/Flask template patterns + HTMX + anti-patterns. | Python (or mixed) frontend files. |
| `examples/mermaid-blocks.md` | Mermaid diagram templates — sequenceDiagram, graph, erDiagram, stateDiagram-v2 — one per scope. | Emitting a diagram. |
| `references/proof-oracle.md` | Proof oracle for any plan - what proves the change right, its pass condition, and the evidence the report shows. | Writing the §9 Proof plan. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Writing any `file:line` citation. |
| `references/performance-measurement.md` | Budgets as percentile × factor, CPU-time guards, browser step timings, a load-harness recipe. | Concurrent users, pilot, load or latency target. |
| `references/context-callouts.md` | Render templates for the plan's context callouts — incident table, freshness and bootstrap warnings, persona issues. | Rendering an incident, persona or warning callout. |
| `references/authoring-rationale.md` | Why /plan's authoring rules exist — Code Trace, repo-relative paths, Mermaid checks, payload file, Depends on. | A rule is questioned, <5 paths resolve, or ≥~5 similar edits. |
| `references/budget-steering.md` | Phase 0.5d — steer new modules into a feature folder when a target domain is near its size ceiling. | NEAR CEILING or SECOND CROSSING printed. |
| `references/living-record.md` | A plan's living record — the five sections, their field rules, and the bar that a fresh session resumes from the file. | Writing Phase 6 §0. |
| `references/campaign.md` | Campaign mode — the C1-C12 contract an evaluation or test campaign plan must carry, and the dress-rehearsal gate. | `--campaign` was passed, OR the plan's output is a measurement (eval, test set, experiment). |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` and no hydrate bootstrap. |

— end of /plan —
