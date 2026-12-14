# Plan: Spine restructure of the 13 oversized skills + a hard SKILL.md cap
- **Date**: 2026-12-14
- **Status**: Approved
- **Author**: Claude + Louis
- **Scope**: backend (skill markdown + one gate script; no UI)
- **Closes**: debt `f7aa386c9937` (umbrella), and the per-skill rows `ea3b9b454b74` (audit-code), `06e898a51a1d` (persona-test, cycle), `b9419948b460` (ship-checked) as their clusters land.
- **Target domain(s)**: `scripts`, `skills-content`, `tests`
- ⚠ **Cross-domain work** — touches >1 domain; the crossing is intentional (one gate script guards the skill markdown it measures).

## Progress
- [x] Plan audited (`/audit-plan`) and approved (2026-12-14 18:10)
- [x] Cluster A — convention doc + explain, investigate, fleet, nav-audit (PR open, audit converged) (PR #699)
- [x] Cluster B — brainstorm, audit-plan, ux-lock, click-test (PR #700)
- [x] Cluster C — plan, cycle, persona-test (PR #702)
- [x] Cluster D — ship-checked (PR #704)
- [x] Cluster E — audit-code + the hard cap + debt resolution (PR #705)

**Stopping point**: all five clusters built; PR #705 awaiting merge.

## Surprises & Discoveries
- The 2026-09 attempt on ship (`docs/plans/ship-skill-size-reduction.md`, CLOSE-OUT RESULT row) stopped at 66,002 chars because its rule kept "every command, every printed template" inline. That rule, not the content, made 12,000 unreachable. Evidence: the plan's own Testing Strategy row (`docs/plans/ship-skill-size-reduction.md:300 (6f43375e)`).
- The reference-index tables at the END of the 13 files total about 42,000 chars (measured: `node <scratch>/sections.mjs skills/<s>/SKILL.md`, "## Reference files" row; e.g. audit-code 6,144, ship-checked 4,949, persona-test 4,920, fleet 3,745 of 12,898). They are the first thing compaction drops, and they repeat triggers already given inline.
- Claude Code's compaction rule (code.claude.com/docs/en/skills.md §"Skill content after compaction", fetched 2026-12-14): the most recent invocation of each skill is re-attached keeping **the first 5,000 tokens**, with **25,000 tokens shared** across skills, filled from the most recent; files a skill told Claude to Read are **not** re-attached. So the spine is all that is guaranteed to survive, and a multi-skill run (`/cycle` invokes plan, audit-plan, audit-code, ship-checked) needs every one of them small.
- **"Every gate line verbatim" does not fit in the two largest skills** (audit R1 M3, measured 2026-12-14 at `6f43375e` with a scratch scan of each SKILL.md body above `## Reference files` for lines matching `MANDATORY|REQUIRED|BLOCKS|\bSTOP\b|refuse|\bnever\b|must not|do not|\bmust\b|fail`): ship-checked 99 lines / 8,908 chars, audit-code 70 / 6,183, cycle 51 / 6,627, persona-test 60 / 5,060, plan 33 / 3,793. The regex over-counts (rationale sentences use the same words), but even half of ship-checked's lines plus its 1,003-char frontmatter and 1,650 chars of headings leaves little room. So the keep rule is the **operative form** of each gate, not its full paragraph (D1, §Feasibility).

## Decision Log
- **D1 — Spine + mandatory phase references.** SKILL.md keeps the ordered steps, every gate / stop / refusal in its **operative form** (condition → action, one line where possible; the incident and the why move out), every `gate-contract.json` `stated` string **verbatim**, and one unconditional pointer per phase: "**Before running Step N, read `references/<phase>.md` §Step N.**" Commands, return-shape handling, printed templates, rationale and incident history move to those phase files. *Rejected:* the 2026-09 "keeps list inline" rule (proven to stall at 5× the target); keeping every gate paragraph verbatim (measured: does not fit, see Surprises); deleting content (violates no-content-lost).
- **D2 — The structural guarantee is a hard SKILL.md cap, not a gate-position scanner.** Once every SKILL.md is under 12,000 chars, the whole file fits inside the 5,000-token per-skill re-attach cap (bound below), so every gate in it survives a compaction that re-attaches the skill. `skills:size:gate` then refuses any `skills/*/SKILL.md` at or over the limit **even when the baseline lists it**. *Rejected:* a scanner checking that gate markers sit before a character offset — it needs a gate-marker vocabulary nobody maintains, and it is redundant once the file fits (see §Right-sizing gate).
  - **Token bound (audit R1 H1).** Characters are not tokens. A 12,000-char file exceeds 5,000 tokens only below 2.4 chars/token; English markdown with inline code runs well above that. The bound is not assumed: each cluster's PR records every new spine's token count, measured with Anthropic's token-counting endpoint (`messages.countTokens`, a pinned `{backend:'sdk'}` one-off run from a scratch script, not committed tooling), and a spine over 4,000 tokens is cut further before the PR opens. If no API key is available on the machine, the PR says the count is `unmeasured` and gives the chars/4 estimate, labelled `expected`.
  - **What the cap does NOT guarantee (stated, not hidden).** The 25,000-token budget is shared and filled from the most recently invoked skill, so in a long multi-skill run an OLDER skill can be dropped entirely, whatever its size. Small spines make eviction rarer (five 3K-token skills fit where today two 12K-token ones do), but cannot prevent it. The end-marker instruction (re-read SKILL.md in full if its last line is not in context) recovers a TRUNCATED skill only. An **evicted** skill loses that note too, so it has no in-skill recovery: that is a stated limit of this design, and the only mitigation is small spines.
- **D6 — A resume protocol in every spine (audit R1 H2).** Phase references are not re-attached, so a compaction in the middle of a phase leaves the spine but not the detail being executed. Every spine's opening block (merged with the end-marker note, about three lines) says: *after a compaction, find the step you were on; if its phase reference is not in your context, re-read that reference before continuing.* Each phase reference marks every step as **read-only/idempotent** (re-running it is harmless: a query, a check, a regenerate) or **side-effecting** (a commit, a push, a PR, a store write, a message). **After a compaction, a read-only step is simply re-run. A side-effecting step is never re-run on inference** (audit R2 H1, R3 H1–H2): if the compaction summary or this session's own tool output does not show that exact step completing for this run, the model stops and reports the observed state (e.g. `git log -1`, `git status`, the PR list) to the user for reconciliation, instead of skipping or repeating it. No artifact match (a commit subject, a result file) is accepted as proof that the current run finished a side-effecting step, because an earlier run can leave the same artifact. This adds no per-step identity machinery: indeterminate means stop. A mechanical test of mid-phase compaction is not possible for prose a model follows; this is recorded in §8 as a limit, not claimed as covered.
- **D3 — Shrink the reference tables, keep the format.** Rows stay (the parser contract and `summary:` byte-match are unchanged); the free-text `Read when` column is cut to the trigger alone, and rows whose trigger is already a mandatory inline pointer say only `Step N (mandatory)`. *Rejected:* changing `check-skill-refs.mjs` to drop the column — touches all 18 skills and the consumer contract for a gain the trimming already gets.
- **D4 — Usage keeps its heading.** Every description says "Full command syntax: see the Usage section in this skill", so `## Usage` stays in SKILL.md as a short synopsis (most-used forms) plus a pointer to `references/usage.md` for the full flag list. No description edits.
- **D5 — audit-code last.** The `ces-memcheck-depth` worker is changing audit-code's depth selection now; Cluster E rebases on whichever merges first.

## Outcomes & Retrospective
(none yet)

## Idempotence and Recovery
- Each cluster is one PR; reverting it restores its skills byte-for-byte (content moves, nothing is regenerated by hand).
- Safe to re-run: `npm run skills:regenerate`, `npm run skills:check`, `npm run skills:size:gate -- --update-baseline` (ratchets down only).
- Resume: `node scripts/plan-record.mjs resume --plan docs/plans/skill-spine-restructure.md`; the clusters are independent of each other except E, which needs A–D merged.

## 1. Context Summary
- Scope `backend`, stack `js-ts`.
- **What exists.** 13 of 18 SKILL.md files exceed the 12,000-char target (2026-12-14, main `6f43375e`): ship-checked 49,226 · audit-code 36,163 · persona-test 35,279 · plan 33,239 · cycle 30,185 · click-test 23,182 · brainstorm 20,656 · audit-plan 18,833 · ux-lock 17,700 · explain 13,619 · nav-audit 13,447 · fleet 12,898 · investigate 12,354. Each carries an end-marker blockquote telling the model to re-read the skill if its last line is missing — a backstop that depends on the model noticing.
- **Code Trace.** `npm run skills:size:gate` → `scripts/skill-size-ratchet.mjs:141 main (6f43375e)` → `collectSkillSizes` `:91` (walks `skills/**` + `docs/audit/shared-references/**`, skips generated shared-ref copies via `findSyncTargets`) → `diffAgainstBaseline` → `scripts/lib/size-ratchet.mjs` (`updatedBaseline` `:71` ratchets down only; a hand-edited baseline entry is the one way a file over the limit is admitted). Reference-index contract: `scripts/check-skill-refs.mjs`, spec `docs/reference/skill-reference-format.md`. Gate text contract: `skills/*/gate-contract.json` `stated` must appear verbatim in `statedIn` (`docs/reference/gate-honesty.md`; checked by `tests/gate-honesty.test.mjs`). Block holds: `sync-slot:` markers in click-test, nav-audit, persona-test (and visual-audit, not in scope) — `scripts/check-skill-slots.mjs`.
- **Patterns reused.** #695 (cluster B) and the 2026-09 ship pass: move to `references/<topic>.md`, `summary:` frontmatter byte-matching the index row, "→ `references/x.md` §Y — read when …" pointers. New here: the *unconditional* phase pointer (D1).
- **Neighbourhood considered.** `get-neighbourhood` (coverage verified) → `collectSkillSizes` (`scripts/skill-size-ratchet.mjs`), band `precedent`, `above-floor-standout`. Decision: **extend** this gate in place; no new module or script.

## 2. Proposed Architecture

```mermaid
graph LR
  subgraph Skill["skills/NAME/"]
    S["SKILL.md spine under 12,000 chars<br/>steps + gates + mandatory pointers"]
    P["references/PHASE.md<br/>commands, templates, rationale"]
    U["references/usage.md<br/>full flag list"]
  end
  S -->|"Before Step N: read"| P
  S -->|"## Usage pointer"| U
  G["skills:size:gate<br/>skill-size-ratchet.mjs"] -->|"hard cap: any SKILL.md ≥ limit fails"| S
  G -->|"ratchet: refs ≥ limit may not grow"| P
  R["skills:check<br/>check-skill-refs.mjs"] -->|"summary byte-match"| P
  H["gate-honesty.test"] -->|"stated text stays in SKILL.md"| S
```

**What stays in the spine (the keep rule, replacing 2026-09's):**
1. The frontmatter, the explicit-invocation / host-built-in blocks, and the end marker (shortened to two lines).
2. Each step's heading and a one- to three-line statement of what the step does.
3. **Every gate, stop condition, refusal, MANDATORY/REQUIRED/BLOCKS rule and convergence threshold, in operative form** (the condition and the action; thresholds and exit codes exact) — and every `gate-contract.json` `stated` string whose `statedIn` is this SKILL.md, **verbatim**.
6. The resume protocol (D6), merged into the end-marker note.
4. The unconditional pointer for each phase whose detail moved.
5. `## Usage` synopsis (D4) and the trimmed `## Reference files` table (D3).

**What moves:** command blocks and their payload shapes, printed templates, return-state handling tables, rationale, incident narratives, worked examples, flag-by-flag descriptions. A command that IS the gate (e.g. the one call whose exit code decides) stays inline if it is one line.

**Phase files** group consecutive steps (e.g. ship-checked: `pre-ship-gates.md` 0–0.5j, `docs-sync.md` 1–5.8, `commit-push.md` 6.0–6.3, `post-push.md` 6.5–7), each under 12,000 chars so they never enter the baseline. Existing references are reused and extended where the topic already lives (e.g. `ship-checked/references/pre-ship-gate-queries.md`) — but a reference already over 12,000 may not grow, so new detail goes to a new file instead.

**The hard cap (D2)** — `scripts/skill-size-ratchet.mjs`:
- New exported constant `HARD_CAP_PATTERN` (`/^skills\/[^/]+\/SKILL\.md$/`) and a check in `main()`: any current entry matching it is reported `OVER-CAP` and fails, regardless of the baseline.
- A baseline entry matching it makes the baseline **invalid** ("SKILL.md is never baselined"), so `--update-baseline` refuses and nobody can re-admit one by hand-edit.
- **Bootstrap** (no baseline file, Gemini G2): `--update-baseline` never writes a `HARD_CAP_PATTERN` entry; it writes the other over-limit files, prints each over-cap SKILL.md as `OVER-CAP — not baselinable`, and exits 1 so the bootstrap cannot pass silently with a skill over the cap.
- `--help` and the growth message name the rule. Lands in Cluster E, after every SKILL.md is under the limit; until then the existing ratchet (down-only, reviewed hand-edits) holds the line.

### Right-sizing gate
- **Band-aid extreme** — trim each file to just under 12,000 by deleting rationale and leave the ratchet as it is: the next accretion puts a skill back over, and nothing stops a 19th oversized skill.
- **Over-engineered extreme** — a gate-marker vocabulary (`<!-- gate -->` tags in every SKILL.md), a scanner that checks each marker's offset against a per-host token budget computed with a tokenizer, and a runtime hook that re-injects phase references after compaction.
- **Chosen** — the spine convention plus a hard cap in the gate that already measures these files. Current requirement it serves: a skill's gates must survive a compaction that re-attaches the first 5,000 tokens. A file that fits entirely needs no marker positions checked.

### Feasibility (audit R1 M3)
Projected spine budget for the largest file, ship-checked (chars; projected = estimate, labelled `expected`):

| Part | Today | Spine (expected) |
|---|---|---|
| Frontmatter (description unchanged) | 1,003 | 1,003 |
| Opening blocks (invocation rule, host built-in, end marker + resume) | ~1,550 | ~1,100 |
| Usage | 2,186 | ~500 |
| 33 step headings | 1,650 | ~1,400 (some 0.5x sub-steps merge) |
| Gates in operative form + contract strings | ~8,900 of gate-word lines | ~4,500 |
| Mandatory pointers (4 phases) and step one-liners | — | ~1,500 |
| Reference table (~15 rows, trimmed Read-when) | 4,949 | ~2,000 |
| **Total** | 49,226 | **~12,000** |

ship-checked is therefore at the edge, and audit-code (smaller gate load, larger table) has more room. **Stop rule:** if a skill cannot get under 12,000 without dropping a gate's operative form, implementation of that skill stops and the coordinator is told, with the measured spine and the options (split the skill's rare mode into its own skill, e.g. ship-checked `--train`; or accept a stated exception), for Louis to decide. The cap is never raised and no gate is cut to fit. Cluster D (ship-checked) runs before Cluster E so this is known before the cap lands.

## 6. Sustainability Notes
- Assumption that could change: the 5,000-token re-attach budget. If it shrinks below ≈3,000 tokens, `LIMIT_CHARS` is the one constant to lower; if other hosts truncate differently, the cap still makes SKILL.md the smallest it can honestly be.
- The spine pattern is documented once (`docs/reference/skill-reference-format.md` §Spine) so a new skill starts compliant; the hard cap makes a 19th oversized skill impossible rather than merely ratcheted.

## 7. File-Level Plan
- `docs/reference/skill-reference-format.md` (modify) — new §"Spine and mandatory phase references": the keep rule above, the pointer wording, the `Read when` = `Step N (mandatory)` form. *Why*: single source of truth for the convention (#5).
- `skills/<13 skills>/SKILL.md` (modify) — cut to spine.
- `skills/<13 skills>/references/<phase>.md`, `references/usage.md` (create) — moved content, `summary:` frontmatter.
- `skills/<13 skills>/references/*.md` (modify, existing topic files) only where under 12,000 and growth stays under it.
- `skills/<13 skills>/gate-contract.json` (modify) — **every new or reworded SKILL.md line that whole-word-matches an enforcement verb** (`ENFORCEMENT_VERBS` in `scripts/lib/gate-honesty/verb-pattern.mjs`: block/fail/exit/refuse/require/must/never/always/threshold/cap/max/gate and their inflections) gets a disposition: a `gates[]` entry when it states a real gate (executable if an oracle exists, else document-only with a reason), or an `ignoredCandidates[]` entry with its reason. This includes the operative-form gate lines (D1) and the resume protocol (D6). The push-time D6 check (`scripts/check-gate-contracts.mjs`, inside `npm run skills:check` and `npm run gates:check`) is diff-scoped to `skills/*/SKILL.md` `+` lines and fails on an undispositioned candidate; lines that MOVE to `references/` leave its corpus and need nothing (their old `ignoredCandidates` entries go inert, not invalid — `docs/plans/ship-skill-size-reduction.md` §Key Design Decision). A `stated` string that is rewritten must have its contract entry updated in the same commit. (Gemini G1.)
- `scripts/skill-size-ratchet.mjs` (modify, Cluster E) — hard cap (D2). Exports used by the test.
- `tests/skill-size-ratchet.test.mjs` (modify, Cluster E) — red-first tests for the cap.
- `.skill-size-baseline.json` (modify, every cluster) — `--update-baseline` drops each SKILL.md as it falls under the limit; never raised.
- `tests/*.test.mjs` that pin SKILL.md prose (modify only where needed) — repoint to the reference the text moved to, keeping the assertion's strength; a test that pins a gate sentence keeps pinning SKILL.md.
- `.claude/skills/**` — regenerated by `npm run skills:regenerate`, never hand-edited.

### 7b. Implementation Phases
**Phase 1 — Convention**: document the spine rule. Files: docs/reference/skill-reference-format.md (modify)
**Phase 2 — Near-limit four**: explain, investigate, fleet, nav-audit (table + Usage trims, one phase file each where needed; nav-audit keeps its `sync-slot` block in SKILL.md). Files: skills/explain/SKILL.md (modify), skills/investigate/SKILL.md (modify), skills/fleet/SKILL.md (modify), skills/nav-audit/SKILL.md (modify), skills/fleet/references/usage.md (create), skills/explain/references/arch-memory.md (create), skills/explain/examples/explain-output.md (create), skills/investigate/references/why-two-methods.md (create), .skill-size-baseline.json (modify)
**Phase 3 — Mid four**: brainstorm, audit-plan, ux-lock, click-test (click-test keeps its `sync-slot` block; moved content is filed by the phase that reads it, so only click-test and brainstorm gained an argument or flag file and none needed `usage.md`). Files: skills/brainstorm/SKILL.md (modify), skills/audit-plan/SKILL.md (modify), skills/ux-lock/SKILL.md (modify), skills/click-test/SKILL.md (modify), skills/brainstorm/references/flags.md (create), skills/brainstorm/references/rendering.md (create), skills/brainstorm/references/save-mode.md (create), skills/audit-plan/references/final-gate.md (create), skills/audit-plan/references/triage-rubrics.md (modify), skills/audit-plan/references/convergence-evidence.md (modify), skills/ux-lock/references/lock-steps.md (create), skills/ux-lock/references/verify-steps.md (create), skills/click-test/references/arguments.md (create), skills/click-test/references/run-contract.md (create), skills/click-test/references/crawl.md (create), .skill-size-baseline.json (modify)
**Phase 4 — Large three**: plan, cycle, persona-test (persona-test keeps its `sync-slot` block). Files: skills/plan/SKILL.md (modify), skills/cycle/SKILL.md (modify), skills/persona-test/SKILL.md (modify), skills/cycle/references/usage.md (create), skills/persona-test/references/usage.md (create), .skill-size-baseline.json (modify)
**Phase 5 — ship-checked**: five phase files plus usage (the pre-ship steps need two to stay under 12,000 chars). Files: skills/ship-checked/SKILL.md (modify), skills/ship-checked/gate-contract.json (modify), skills/ship-checked/references/pre-ship-gates.md (create), skills/ship-checked/references/pre-ship-nudges.md (create), skills/ship-checked/references/docs-sync.md (create), skills/ship-checked/references/commit-push.md (create), skills/ship-checked/references/post-push.md (create), skills/ship-checked/references/usage.md (create), skills/ship-checked/references/architecture-and-dashboard-refresh.md (modify), skills/ship-checked/references/budget-crossing.md (modify), skills/ship-checked/references/ci-merge.md (modify), skills/ship-checked/references/claims-check.md (modify), skills/ship-checked/references/commit-provenance-deep-dive.md (modify), skills/ship-checked/references/final-review-card.md (modify), skills/ship-checked/references/flow-rationale.md (modify), skills/ship-checked/references/migration-credentials.md (modify), skills/ship-checked/references/plan-path-steps.md (modify), skills/ship-checked/references/post-push-advisories.md (modify), skills/ship-checked/references/pre-ship-gate-queries.md (modify), skills/ship-checked/references/python-environment-discovery.md (modify), skills/ship-checked/references/record-catchup.md (modify), skills/ship-checked/references/status-md-format.md (modify), skills/ship-checked/references/step-0-5-edge-cases.md (modify), skills/ship-checked/references/train-mode.md (modify), skills/ship-checked/references/upstream-triage.md (modify), .skill-size-baseline.json (modify)
**Phase 6 — audit-code**: Files: skills/audit-code/SKILL.md (modify), skills/audit-code/references/usage.md (create), .skill-size-baseline.json (modify)
**Phase 7 — Hard cap**: Files: scripts/skill-size-ratchet.mjs (modify), tests/skill-size-ratchet.test.mjs (modify)

Exact phase-file names inside each skill are decided at implementation from the step boundaries; the names above are the expected ones.

**Preflight (each cluster, before any write):** `git status --porcelain -- .claude/skills .skill-size-baseline.json skills docs scripts tests` must show nothing this cluster did not write (audit R1 M1). An unrelated change there stops the cluster until it is coordinated; never stash or commit it. Stage by name only.

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run skills:check` (includes `gates:check` and its diff-scoped D6 candidate check), `npm run skills:size:gate`, `npm run skills:consumer-refs:gate`, `npm run docs:synced-links:gate`, `node scripts/check-skill-slots.mjs`, the tests that read each touched SKILL.md, `npm run guards:preflight`; after the last PR, `node scripts/debt-resolve.mjs` for the four rows.

## 8. Risk & Trade-off Register
- **Gate-contract dispositions.** Rewording gates into operative form adds enforcement-verb lines to SKILL.md, each needing a `gate-contract.json` disposition (Gemini G1). Expected tens of entries for ship-checked and audit-code; mechanical but reviewed, because a real gate filed as `ignoredCandidates` would hide it from the gate-honesty suite.
- **Mid-phase compaction.** Covered by D6's resume protocol; not mechanically testable (the behaviour is a model following prose). Limit stated, not claimed.
- **A model skips a mandatory read.** Mitigation: the pointer sits in the step itself (not only the table), worded as an instruction, and the gate sentences stay inline, so a skipped read loses procedure detail but never a gate. Today the same model loses the whole step after compaction.
- **More tool calls per run.** ship-checked becomes ~4 reads; total characters read are the same as today. Accepted: it is the price of compaction safety.
- **Tests pinning prose.** 97 test files read some SKILL.md. Each cluster runs locally every test the grep finds (`grep -l "skills/<s>/\|.claude/skills/<s>/" tests/`, a review aid, not the coverage oracle — it misses tests that build paths); **the coverage backstop is the full suite, which runs in GitHub Actions (`full-suite.yml`) on every PR and must be green before the PR is handed to the coordinator** (audit R1 M2). A failure is fixed by keeping the sentence (if it is a gate) or repointing the test to the new file (if it is detail), never by weakening it.
- **Synced-content gates.** Moved text keeps naming tooling by path (shape #5) and new references contain no relative links that break where they land (shape #6). `sync-slot` blocks never move (consumers' block holds would fail loudly).
- **Concurrent edits.** Other workers touch skill files (cf5bf7af160e's marker block is in every SKILL.md). Each PR is rebased on main before audit; conflicts in a spine are resolved by re-applying the spine cut, not by merging prose.
- **Plugin-eval steering.** Descriptions are untouched, so skill selection should not move; `claude plugin eval . --tag pilot --runs 1 --ablation none` is an optional smoke, not a gate.
- **Deferred:** shrinking the existing over-limit reference files (`click-test/references/dom-scanner.md` 24,844, `ship-checked/references/pre-ship-gate-queries.md` 23,858, `audit-code/references/debt-capture.md` 12,247, the three shared references). They are read on demand, not re-attached, so compaction safety does not ride on them; they stay ratcheted.

## 9. Testing Strategy
- **Unit (Cluster E):** `tests/skill-size-ratchet.test.mjs` — fixture repo with a `skills/x/SKILL.md` over the limit and a baseline entry for it → exit 1 `OVER-CAP`; a baseline that names a SKILL.md → invalid, `--update-baseline` refuses; a reference file over the limit still ratchets as before (negative control: the cap does not swallow references); bootstrap with no baseline and an over-cap SKILL.md → no SKILL.md entry written, exit 1.
- **Per cluster:** `skills:check`, `skills:size:gate`, `skills:consumer-refs:gate`, `docs:synced-links:gate`, `check-skill-slots`, `tests/gate-honesty.test.mjs`, and every test file naming a touched skill.
- **Proof plan:**
  - *Every SKILL.md is under the cap* — oracle: `node scripts/skill-size-ratchet.mjs --report` plus a char count of `skills/*/SKILL.md`; pass: no `skills/*/SKILL.md` ≥ 12,000; evidence: the counts table in each PR body.
  - *Every step stays reachable, in order, under its conditions* (audit R1 H3) — oracle: a **movement matrix** in each PR body, one row per original step and conditional branch: original step · condition · outcomes / stops / next step · destination (spine line, or `references/<file>.md` §section) · spine entry point (the pointer that leads there). Pass: every original step and branch has a row whose destination exists and whose entry point is in the spine in the original order; reviewed alongside the diff by /audit-code. Intentional rewrites are listed separately. Evidence: the matrix.
  - *Gate-word scan (review aid, not the oracle)* — a one-off scan run per PR over the OLD and NEW SKILL.md listing lines matching `MANDATORY|REQUIRED|BLOCKS|STOP|refuse|never|must not|do not` (case-insensitive) that are absent from the new SKILL.md; pass: each listed line is either present in a reference AND classified as rationale/detail in the PR body, or restored to the spine; evidence: the list and its dispositions in the PR body. Negative control: run it once on a copy with one known gate line deleted, and see it listed.
  - *Executable part* — `tests/gate-honesty.test.mjs` (contracted gates still stated verbatim in their SKILL.md) and every prose test; skill prose has no executor, so flow fixtures for success/error/refusal paths are not possible beyond these.
  - *No content lost* — oracle: the same scan inverted over all moved lines (every non-blank line removed from SKILL.md appears in some file under that skill's `references/`, or is listed as deliberately rewritten); evidence: count of unmatched lines (expected: only the rewritten pointer/synopsis lines).
  - *Gate contracts still hold* — oracle: `tests/gate-honesty.test.mjs`; pass: green.
  - *The cap bites* — oracle: the red-first unit tests above, run against the unmodified script first (must fail).

## 11. Execution Clustering
- **Cluster A** — Phases 1–2 — fix-gate: yes
  - Coupling: the convention doc is proven on the four smallest skills; they review the pointer wording before the large ones copy it.
- **Cluster B** — Phase 3 — fix-gate: yes
  - Coupling: four mid-size skills of the same shape (Usage-heavy, one or two phase files each).
- **Cluster C** — Phase 4 — fix-gate: yes
  - Coupling: plan → cycle → persona-test are the chain `/cycle` drives; cutting them together lets the audit see the cross-skill pointers (cycle names plan/persona steps).
- **Cluster D** — Phase 5 — fix-gate: yes
  - Coupling: ship-checked alone — the largest file, 12 gate contracts, run on every merge; its own review.
- **Cluster E** — Phases 6–7 — fix-gate: final
  - Coupling: the hard cap can only land once the last SKILL.md (audit-code) is under it; audit-code waits for the `ces-memcheck-depth` worker.
- **Final gate**: each PR gets `/audit-code` with the Gemini final review; Cluster E's final review covers the cap and confirms all 13 are under the limit on the merged main.

## Audit trail
- /audit-plan SID `audit-plan-1797266401483-95840`: R1 SIGNIFICANT_GAPS H3 M3 (6/6 accepted, fixed) · R2 H1 (accepted, fixed) · R3 H2 (accepted, fixed; resolved by simplifying D6 to stop-on-indeterminate rather than adding per-step identity machinery). Acceptance 100% every round; stopped at the 3-round default cap — R2/R3 narrowed on one design point (resume), and the last fix removed surface instead of adding it.
- Final gate (gemini-4-neon, round 1): CONCERNS → `approve_with_debt`, 0 blocking, 2 debt: G1 (MEDIUM, gate-contract dispositions for reworded SKILL.md lines) and G2 (LOW, bootstrap path of the hard cap). Both folded into the plan (§7, §2, §9) rather than carried as debt.
