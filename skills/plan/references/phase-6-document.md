---
summary: Phase 6 plan document - every section template, the diagram table, phase and cluster grammar, criteria format.
---

# Phase 6 — the plan document

Drafting these sections and the path self-check are **read-only/idempotent**: redo them after a compaction.

## Phase 6 — Present the Plan

Structure ONE consolidated output document. Section presence depends on scope:

### Always

#### 0. Living record
The five sections (Progress, Surprises & Discoveries, Decision Log, Outcomes & Retrospective, Idempotence and Recovery) → `living-record.md` — read before writing them.

#### 1. Context Summary
- Detected scope + stack + Python framework (one line)
- What exists today (Phase 1)
- **Code Trace** — the evidence that Phase 1 actually happened. Cite the
  `file_path:line` refs you read and the call path you followed (e.g.
  `route handler `api/wines.js:42` → `wineService.add()` `services/wine.js:88`
  → `db.insert` `db/wines.js:15``). Required on any **non-trivial** plan (the
  §7b Gate-1 trigger class: ≥6 files, ≥2 subsystems, a dependency chain, or
  >1 sitting of work). Trivial single-file plans may write `Code Trace: <file>`
  and move on. An absent or hand-waved trace on a non-trivial plan means the
  design is ungrounded — go back to Phase 1.
  **Pin every `file:line` to the commit you read it at** — `src/foo.js:42
  (a4ec98da)`. Cite append-newest-first files by section header, never by
  line. → `verification-discipline.md` §1; why: `authoring-rationale.md` §1 — Code Trace.
- Patterns reused vs new
- Known user-visible issues (if persona data + frontend scope)
- Neighbourhood considered (if Phase 0.5 fired with results)

#### 2. Proposed Architecture
- **Architecture diagram** — a fenced ` ```mermaid ` block (type from the
  table below). Default-on; skip with `--no-diagram`, or force a type with
  `--diagram=sequence|graph|er|state`.
- Component diagram (which files/modules, how they interact)
- Data flow (request → response path) — backend/full-stack
- User flow + ASCII wireframe — frontend/full-stack
- Key design decisions and **which principles drove them** (cite #N)

The Mermaid diagram is the **proposed** view, not a maintained file (existing
structure: the generated architecture map, Phase 0.6; → `authoring-rationale.md`
§2 — read when asked to keep the diagram current). Pick the type from the Phase 0 scope:

| Scope / signal | Mermaid diagram |
|---|---|
| `backend` — request lifecycle | `sequenceDiagram` (route → service → DB → back) |
| `backend` — module structure | `graph LR` component boxes |
| `frontend` | `graph TD` component tree |
| `full-stack` | `graph TD` with one `subgraph` per tier (Client / API / Data) |
| DB schema work | `erDiagram` |

Mermaid renders natively in GitHub and VS Code preview — no tooling needed
for the reader. Copy the exact fence syntax from `../examples/mermaid-blocks.md`.

### If scope ⊇ frontend

#### 3. UX Design Decisions
- Key choices and **which UX principles drove them**
- How Gestalt principles shaped the layout
- How cognitive load was managed
- Accessibility approach

#### 4. Technical Architecture (frontend)
- Component diagram (JS modules, how they interact)
- State management approach
- Event handling strategy
- CSS architecture (new classes, variables, responsive approach)

#### 5. State Map (frontend)
For every component, document: Empty / Loading / Error / Success / Edge cases.
For components with a non-trivial state machine, optionally render the
transitions as a `stateDiagram-v2` block — template in
`../examples/mermaid-blocks.md`.

### Always

#### 6. Sustainability Notes
- Assumptions that could change
- How the design accommodates future change
- Extension points deliberately built in

#### 7. File-Level Plan
For each file to be created or modified:
- **File path** + purpose
- **Key functions/exports** with brief descriptions
- **Dependencies** (imports + what imports it)
- **Why this file** (which principle justifies it)

##### 7b. Implementation Phases (conditional — Gate 1)
Emit an ordered phase list ONLY when the work is genuinely large —
**Gate 1**: ≥6 files touched, OR ≥2 distinct subsystems/domains, OR a
sequential dependency chain (from Phase 1.5), OR clearly >1 sitting of
work. Otherwise the plan stays flat (§7 only) — **no phases, never a lone
"Phase 1"** (anti-degenerate invariant: a plan with phases always has ≥2).
Keeps ceremony proportional to the work.

Format each phase: `**Phase N — <name>**: <what it does>. Files: <path>
(create|modify|delete), …` — **every file intent-tagged** (the tag drives
`/cycle`'s clustered-audit preflight; see §11). Mechanical close-out
(regenerate / build / lint / verify) is **NOT** a phase — list it
separately as `**Close-out (not a phase)**: <commands>`, excluded from the
§11 partition.

> **Write every path REPO-RELATIVE — `scripts/setup-postgres.mjs`, never
> `setup-postgres.mjs`.** This is not style. `extractPlanPaths`
> (the bundle's `lib/plan-paths.mjs`) matches only paths containing a `/`; with
> fewer than 5 resolvable paths the audit's fuzzy keyword discovery fills the
> scope from plan *words* and reviews the wrong code. **Never invent file
> references to clear the threshold** — qualify the paths you genuinely touch.
> → `authoring-rationale.md` §7b — read when the count is under 5.
>
> Self-check before persisting (report-only; read the `regex-resolvable` line,
> not `found`/`missing` — fuzzy results are folded into `found`):
> ```bash
> node scripts/lib/plan-paths.mjs "$PLAN"   # $PLAN = the plan file you are about to persist
> ```

#### 8. Risk & Trade-off Register
- Trade-offs made + why
- What could go wrong
- What was deliberately deferred (and why that is OK)

#### 9. Testing Strategy
- What gets unit tested
- What gets integration tested
- Key edge cases
- **Proof plan** (every scope): per behaviour change, the oracle (red test, source check or repeatable calculation), pass condition, report evidence: `proof-oracle.md`
- (Frontend) Visual/manual checklist + a11y testing + responsive breakpoints

### If scope ⊇ frontend

#### 10. Acceptance Criteria (Playwright-verifiable)

Same machine-parseable format the removed `/plan-frontend` skill used to call
Section 9. Drives `/ux-lock verify`. Format:

```
- [SEVERITY] [CATEGORY] <one-line description>
  - Setup: <how to reach the state this asserts on>
  - Assert: <what to check, as a semantic DOM contract>
```

Severity: `P0`/`P1`/`P2`/`P3`. Category (closed set): `visibility`,
`interaction`, `a11y`, `state`, `responsive`, `text`, `navigation`, `other`.

Assertion rules (critical — verify mode cannot work if you break these):
- Assert on **semantic DOM contracts only**: `getByRole(...)`, `getByLabel(...)`, `getByTestId(...)`, `aria-*`, ARIA roles, axe-core
- **Never** reference CSS class names, internal state, or implementation details
- **Never** describe "it should feel fast" — that's `/persona-test` territory
- If a criterion can only be expressed via class selector, propose adding a `data-testid` during implementation

Coverage guidance: ≥1 P0 per primary user flow; ≥1 a11y per new component;
≥1 state criterion for components with loading/error/empty states; ≥1
responsive if mobile is a target.

If you can't write ≥5 criteria for a non-trivial frontend plan, it may
be under-specified — revisit Phase 1 and §5 (State Map).

These criteria are a **report, not a gate**: `/ux-lock verify` exits 0 even when criteria fail, and `/ship-checked`
does not read `plan_satisfaction`. Write them to be gradeable, not because they block a ship (they don't).

### Always (conditional)

#### 11. Execution Clustering (conditional — Gate 2)

Emit ONLY when §7b fired AND the phases group into **≥2 clusters** (a real
merge/split decision exists). A large-but-cohesive plan keeps §7b with no
§11; small plans have neither. `/cycle` reads this block to drive clustered
implementation + audit. **Cluster coupled phases** so `/audit-code`'s
cross-cutting wiring pass can inspect the seam between them — clustering is
quality-positive, not just a token saving.

**Grammar** (the contract `/cycle` and `/audit-plan` consume):
1. One bullet per cluster: `- **Cluster <ID>** — Phases <contiguous range> — fix-gate: <yes|final|none>`. Clusters are **contiguous ascending ranges** of §7b, listed in order — this makes cluster order a valid topological order without a separate dependency graph.
2. `Coupling:` sub-bullet (**required**) — WHY these phases group (the auditable claim; the shared seam).
3. **Cluster audit scope is derived, not restated**: it is the union of the member phases' `Files:` (plus an optional `Additional files:` sub-bullet, each entry intent-tagged per §7b). Never add a free-standing per-cluster `Files:` line — that is a second source of truth that drifts.
4. `fix-gate: yes` → cluster must reach `/audit-code` convergence (`HIGH == 0 && MEDIUM <= 2 && quickFix == 0`) before the next builds on it; `final` → last cluster, gated by the consolidated Gemini pass; `none` → no blocking gate.
5. Trailing `- **Final gate**:` line (**required**) — declares the mandatory consolidated Gemini review over the union diff.
6. **Partition invariant**: every §7b *implementation* phase is in exactly one cluster (none omitted/duplicated); close-out work is not clustered.
7. **Optional** `author-tier: economy|standard|frontier` sub-bullet — an **advisory, observation-only** hint of the model tier this cluster's work likely warrants (you MAY derive it from the same scope signals the model-tier observer uses: floor paths → frontier, mechanical-only → economy). `/cycle` **records** it for actual-vs-suggested analysis but **does NOT change which model runs** — there is no router yet (see `docs/plans/model-tier-observation.md`). Omit it unless it adds signal; it never gates anything.

**Authoring**: group coupled phases (cite the seam in `Coupling:`); keep
independent phases splittable; place `fix-gate: yes` before any cluster
that builds on a prior cluster's output; the last cluster is `fix-gate:
final`. ≥2 clusters or omit the block entirely.
