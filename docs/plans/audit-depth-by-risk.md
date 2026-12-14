# Plan: Audit depth set by risk — a light code audit for low-risk diffs
- **Date**: 2026-12-14
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM; the GPT code audit and its provenance trail; stack `js-ts`)
- **Target domain(s)**: `audit-orchestration`, `shared-lib`
- ⚠ **Cross-domain work** — the decision lives with the audit; the trailer renderer is shared-lib. The edge (audit evidence → trailer) already exists via `AI-Final-Review`.

## Progress
- [x] (2026-12-14) Phase 1 — `audit-depth.mjs`: the per-diff risk decision
- [x] (2026-12-14) Phase 2 — wire it into the legacy pass runner and the round record
- [x] (2026-12-14) Phase 3 — carry the depth to the gate evidence and the commit trailer
- [x] (2026-12-14) Phase 4 — docs + tests
- **Stopping point**: implemented; code audit and PR next.

## Surprises & Discoveries
- **The light tier will rarely fire.** Classifying every file of the last 200 first-parent commits on `main` with the exact classifiers this plan uses (`classifyPath`, `isTestFile`, `matchFileKind`, `.claude/rules` globs), the share of commits whose files are ALL low-risk (tests, docs, generated) was: **CES 2/200 (1%)**, wine-cellar-app 5/200 (2.5%), ai-organiser 17/200 (8.5%) (measured 2026-12-14, `node census.mjs` in the session scratchpad, reading git only). Squash commits mix tests with code, and an `/audit-code` R1 diff is PR-shaped, so the per-diff saving is small. Recorded so nobody reads the shipped mechanism as a cost cut it is not.
- **Where the volume actually is**: over the same 200 CES commits, changed lines were tests **40,120**, docs/data 40,061, source 51,688 (`git log --first-parent main -n 200 --numstat`, awk-bucketed). Docs never reach the code audit today (`partitionDiffScope` drops non-code — `scripts/lib/diff-scope-admission.mjs:58 (6f43375e)`), but tests are ~44% of auditable lines and all go through the high-reasoning backend pass. Routing low-risk FILES of a mixed diff away from the high passes would be the real lever — and it is outside this brief (see D2 and "For Louis").
- There is **no depth mechanism today** to extend at run level. `computePassLimits` (`scripts/lib/robustness.mjs:906 (6f43375e)`) sizes ONE call's tokens/timeout from context size; per-pass reasoning is hard-coded at each call site (`scripts/lib/audit/legacy-production-audit.mjs:512, :616, :832 (6f43375e)`); the round caps are fixed (`scripts/lib/audit/round-cap.mjs:28-30`). The only pass-skipping seam is `shouldRunPass` (`legacy-production-audit.mjs:426-433`), driven by `--passes` and the repo profile's `passRelevance`. Depth is added there, as a third input to the same closure — extending the adaptive-sizing family rather than adding a parallel mechanism.

## Decision Log
- **D1 — Two depths: `full` (today's audit, unchanged) and `light`.** `light` runs `structure`, `sustainability` and `quickfix` plus every mechanical wave (architecture, orphan-introduced, event-wiring-symmetry, duplication, adjacency — they cost no extra high-reasoning calls), and skips `wiring`, `backend` and `frontend` — the high-reasoning passes and the only map-reduce users. Reasoning effort per pass, `computePassLimits`, and round caps are untouched in both depths. Rejected: lowering reasoning effort or the round cap for light — two more knobs whose effect on findings nobody has measured; dropping passes is the one knob whose saving is visible in the round's own `_passes_total`.
- **D2 — Depth is decided per DIFF, never per file.** `light` only when **every** changed file is low-risk. This is the brief's constraint (saving only from docs-only, tests-only, generated-only diffs) and the only reading under which a risky file can never lose scrutiny. Rejected (for this plan): per-file routing of tests out of the high passes in a mixed diff — measured as the real lever (~44% of lines) but it lowers scrutiny of test code in risky PRs, a policy call for Louis.
- **D3 — The risk classes come from the existing classifiers; no new classifier.** Per file, first match wins:

  | Class | Source of truth | Elevated? |
  |---|---|---|
  | `sensitive` | `classifyPath(p) === 'sensitive'` (`scripts/lib/sensitive-paths.mjs:187`) | yes |
  | `audit-config` | under `.claude/rules/` or `.github/instructions/` (`RULES_DIR`, `scripts/lib/path-rules.mjs:17`) — a change to what the audit reads | yes |
  | `rule-scoped` | matched by any scoped `.claude/rules` glob (`loadPathRules` + `globMatch`, as `path-rules-context.mjs:80` does) | yes |
  | `generated` | `classifyPath(p) === 'generatedNoise'` | no |
  | `test` | `isTestFile(p)` (`scripts/lib/audit/path-classifiers.mjs:38`) | no |
  | `doc` | `matchFileKind(p).kind === 'non-code'` (`scripts/lib/file-taxonomy.mjs:254`) | no |
  | `source` | anything else, including `declarative` and `uncovered` | yes |

  A `.claude/rules` or `.github/instructions` file is md, so without the `audit-config` row it would read `doc`; a rule edit changes the audit's own rubric, so it is elevated. The table is ONE exported, ordered array, so the order is data, not branching (#1, #5).
- **D4 — Fail closed to `full`, always.** `full` with a stated reason when: `scopeMode !== 'diff'` (a `plan`/`full` audit's subject is not the change list — audit R1-H1); the diff scope did not resolve (the `[scope] --scope=diff failed` fallback, or no changes) — i.e. `coverageChanged` is absent or empty; the change inventory is incomplete (D4b); path rules did not load as `measured`/`absent` (`unmeasured` means a rule we could not read might scope one of these files); any file is elevated; any classifier throws. `light` is the ONE outcome that must be earned, by a complete, all-low-risk classification of a resolved diff scope.
- **D4a — Depth is an honest label of what ran, not only a decision** (audit R1-H2). The recorded `depth` is one of: `full` (the legacy runner with no depth or pass restriction), `light` (D1), `custom` (an explicit `--passes` filter — today's R2+ behaviour, unchanged, but no longer called full), `unclassified` (the tiered pipeline, whose pass set is its own). Every record carries `pipeline` (`legacy`|`tiered`), `requested`, `effectivePasses` (the passes `shouldRunPass` actually admitted, collected as they are asked) and `skippedPasses` with per-pass reasons.
- **D4b — The change inventory the decision reads** (audit R1-H4). Input is `coverageChanged` (`{path, changeKind, renamedFrom}` per file, from `buildChangeRecord`, `scripts/lib/audit/change-record.mjs:50-59 (6f43375e)`) **plus** the paths in `coverageExcluded` (user and infra exclusions — excluding a risky file must never turn a mixed diff light). Both endpoints of a rename are classified (`path` and `renamedFrom`). A path that exists is classified with `resolveAndClassify` (symlink-safe; its own `escapedRepo`/`resolutionFailed` → `sensitive`, fail closed — `scripts/lib/sensitive-paths.mjs:241`); a deleted path or a rename source has nothing on disk, so it is classified lexically with `classifyPath`. When `git diff --name-status` failed, `buildChangeRecord` already falls back to `modified` for every path and loses rename sources; it will now mark each entry `kindKnown: false` in that case, and any such entry makes the decision `full/change-kinds-unknown`.
- **D4c — Classify the audit SUBJECT as well as the change** (audit R2-H1). The decision reads the union of the change inventory (D4b) and the effective audit subject — `effectiveFileFilter` (the admitted diff files, or, when nothing auditable changed, the plan-referenced files the scope falls back to). A docs-only diff whose fallback subject is plan-referenced source code is therefore `full`: light can never lower scrutiny of code the round actually reads. Consequence, stated plainly: under `auto` a light round needs a subject that is itself low-risk, which is rare (see Surprises); the mechanism's measurable value today is the explicit `--depth light` for tests-only diffs and the honest labelling of every non-full round (D4a), which today are all printed as if full.
- **D5 — Operator control: `--depth auto|full|light`, default `auto`; env `AUDIT_DEPTH=full` forces full** (the kill switch). Under `auto`, only `doc` and `generated` files count as low-risk. **`test` counts as low-risk only under an explicit `--depth light`** (audit R1-M1): a tests-only light audit drops the high-reasoning pass over executable test code, and whether that loses real defects is unmeasured, so it is the operator's opt-in until a comparison says otherwise (see "For Louis"). `--depth light` on a diff with any elevated file is **refused** — the run goes `full` with reason `light-refused: <n> elevated file(s)` — so no flag can give a risky path less scrutiny than today. `--depth full` always wins. **Input validation** (audit R3-H1): `--depth` with a missing value or any value outside `auto|full|light`, and `AUDIT_DEPTH` set to anything but `full` (or empty), exits **2** before the audit starts with `--depth must be one of auto|full|light (got: …)` — a typo can never fall through to `auto` and lower scrutiny.
- **D6 — The depth is recorded in five places, so a light round cannot be read as a full one** (the "unmeasured round must not look like a clean one" rule, `docs/reference/audit-internals.md` §An unmeasured round):
  1. stderr at decision time: `[depth] light — tests/docs/generated only (4 files: 3 test, 1 doc)` or `[depth] full — 2 elevated (1 sensitive, 1 source)`; each skipped pass prints `backend SKIPPED (depth light)` through the same line `shouldRunPass` already uses for profile skips.
  2. the round JSON: `_depth: {depth, reason, requested, counts, classifierVersion, skippedPasses}` — **always present**, `full` included, so absence can only mean "a result written before this field existed".
  3. the summary line: `| depth: <light|custom|unclassified> (<reason>)` appended after the seconds field for **every non-full** round (audit R2-M2), the same placement as `pre-existing:N` (`findings-pipeline.mjs:422`), so the leading `Verdict: X | H:a M:b L:c | Ns` shape consumers parse is unchanged; nothing is appended for `full`.
  4. `.audit/last-audit-run.json` (gate evidence) gains `auditDepth: 'full'|'light'|'custom'|'unclassified'`.
  5. a derived commit trailer `AI-Audit-Depth: <depth>` for every non-`full` value, written by `commit-trailers.mjs`. `AI-Gate` semantics are unchanged (it still verifies convergence only); the trailer says what the converged round ran. Absent ⇒ `full`, or evidence that predates the field.
- **D6a — The evidence chain, concretely** (audit R1-H3). (1) `runLegacyProductionAuditImpl` stores the decision on `ctx.auditDepth` (the tiered branch stores `{depth:'unclassified', pipeline:'tiered'}`). (2) `run-persistence.mjs:275 (6f43375e)` already forwards ctx identity to `writeGateEvidence`; it adds `auditDepth: ctx.auditDepth?.depth ?? null`. (3) `buildGateEvidence` (`gate-evidence.mjs:71`) validates it against the closed set and writes it; `null`/absent is written as absent, never defaulted to `full`. The marker is written only on the path that writes it today (a run with a cloud run id, after convergence persistence), so a failed or cloud-less run writes no depth, exactly as it writes no marker. (4) `resolveEvidence` (`commit-trailers.mjs:184`) distinguishes three cases (audit R2-M1): field **absent** → `auditDepth: null` (pre-field marker, valid, no depth trailer); field **in the closed set** → that value; field **present but unknown or malformed** → `auditDepth: 'unclassified'` plus a stderr diagnostic naming the value, so a newer or corrupted marker can never read as full. In every case the marker stays valid for `AI-Gate` — depth never changes the gate. (5) `ship-commit.mjs` passes it into `formatTrailerBlock` **exactly when `AI-Run-ID` is emitted from that marker** — bound to the run-id decision, not to wall-clock freshness (final gate G2): a content-verifiable stale marker that still emits `AI-Run-ID` also emits the depth trailer, and whenever `AI-Run-ID` is omitted (unverifiable stale marker, `--no-run-id`, tree mismatch) the depth trailer is omitted too. (6) The marker is overwritten by every round, so the label is the depth of the round whose run id the commit carries (the same round `AI-Gate` names). (7) A hand-typed `AI-Audit-Depth:` is already refused by the reserved `AI-*` namespace (`RESERVED_TRAILER_RE`, `commit-trailers.mjs:90`); a test pins that for the new key. `ship-commit.mjs` is 4 lines under the size ratchet, so its edit is net-zero lines (one property on the existing `formatTrailerBlock` argument).
- **D7 — No store column in v1.** Persisting depth on `audit_runs` needs a migration applied to every consumer store before the CES fast-forward (a deploy-environment write — Louis's), plus a schema fixture regen and an own-model coverage entry. The five records above cover every reader that decides anything (the operator, `/audit-code`, `audit-loop`, the final reviewer via the transcript, `ship-commit`). Listed as debt with that revisit trigger. **Stated limit** (audit R1-H5, compromise): depth is not durably attributable to every run — the marker is overwritten each round, so a round that is never shipped keeps its depth only in its own round JSON/transcript, and an absent `AI-Audit-Depth` trailer does not by itself prove `full` (pre-field evidence and non-shipped runs also lack it). Revisit with owner approval for the migration when a consumer or auditability requirement needs per-run attribution.

- **D9 — `doc` is narrower than the plan said** (found by the tests, 2026-12-14). The taxonomy calls markdown `declarative`, not `non-code`, so the planned rule made every doc `source`. `doc` is now non-code files plus markdown under `docs/` (not `docs/audit/`, which is copied into skills) and the root README, CHANGELOG and status log. `AGENTS.md`, `CLAUDE.md` and skill markdown stay elevated.
- **D8 — Implementation notes (2026-12-14).** The tiered pipeline writes no gate evidence, so `unclassified` reaches its round JSON and summary line only, not a marker or trailer. `--depth` is validated where the options bag is built (before any pass), and is tested through `parseDepthArg`, not a CLI spawn.

## Outcomes & Retrospective
- 2026-12-14 plan audit: 3 GPT rounds (H5 M1 → H2 M2 → H1 M1), 12 findings; 11 fixed in the plan, H5 (store column) rebutted and downgraded to LOW by deliberation (compromise: deferred, limits stated in D7). Stopped at the 3-round default cap. Gemini final gate round 1: **approve_with_debt** (0 blocking); both debt items (G1 unbounded subject, G2 trailer bound to the run-id decision) folded into the plan rather than carried.

## Idempotence and Recovery
- Purely additive and opt-out: `AUDIT_DEPTH=full` restores today's behaviour without a revert.
- Undo: revert the PR; no store, schema or config changes.
- Resume: `node scripts/plan-record.mjs resume --plan docs/plans/audit-depth-by-risk.md`.

## 1. Context Summary

**What exists today** (all pinned at `6f43375e`):
- `main()` in `scripts/openai-audit.mjs:566` computes the diff scope: `buildChangeRecord` (`scripts/lib/audit/change-record.mjs:33`) → `coverageChanged = rec.changed` (every changed path after `--exclude`) → `partitionDiffScope` drops non-code → `effectiveFileFilter`. `coverageChanged` and `passFilter` already ride the options bag into `runMultiPassCodeAudit` (`openai-audit.mjs:940`).
- `runMultiPassCodeAudit` (`:479`) → tiered pipeline only when `AUDIT_TIERED_PIPELINE_ENABLED` (`:528`), else `runLegacyProductionAudit(ctx)` (`legacy-production-audit.mjs:216`) — the live default.
- Pass gating: `shouldRunPass(name)` (`legacy-production-audit.mjs:426-433`): `--passes` filter, then `repoProfile.passRelevance` with a printed reason.
- Round record: `mergedResult` built in `scripts/lib/audit/run-finalization.mjs:71`; `_passes_total` (`:94`) is the denominator the summary line uses.
- Summary line: `formatAuditSummaryLine` (`scripts/lib/audit/findings-pipeline.mjs:405`).
- Gate evidence: `buildGateEvidence` (`scripts/lib/audit/gate-evidence.mjs:71`) → `.audit/last-audit-run.json`; trailers rendered in `scripts/lib/commit-trailers.mjs` (`AI-Final-Review` derived at `:594-596`).

**Code Trace.** `main()` `scripts/openai-audit.mjs:566` → diff scope `:860-880` (`buildChangeRecord` `change-record.mjs:33`, `partitionDiffScope` `diff-scope-admission.mjs:58`) → `runMultiPassCodeAudit` `openai-audit.mjs:940` → `:479` → `runLegacyProductionAudit` `legacy-production-audit.mjs:216` → `shouldRunPass` `:426` gating Wave 1 `:489/:522`, Wave 2 `:574/:721`, Wave 3 `:787`, Wave 4 `:848` → `run-finalization.mjs:71` `mergedResult` → `printAuditResult` `openai-audit.mjs:388` → `formatAuditSummaryLine` `findings-pipeline.mjs:405`; evidence `gate-evidence.mjs:71` → `commit-trailers.mjs:567` render.

**Patterns reused**: `shouldRunPass` (extended with one input), `classifyPath`, `isTestFile`, `matchFileKind`, `loadPathRules` + `globMatch`, the `pre-existing:N` summary placement, the `AI-Final-Review` derived-trailer pattern. **New**: one module, `scripts/lib/audit/audit-depth.mjs`.

**Neighbourhood**: run at implementation (`get-neighbourhood`, targets `scripts/lib/audit/audit-depth.mjs`, `legacy-production-audit.mjs`); expected precedent is `computePassLimits` / `passRelevance` — this plan extends `shouldRunPass` rather than either, because neither decides which passes run from the change.

## 2. Proposed Architecture

```mermaid
sequenceDiagram
  participant M as openai-audit main()
  participant R as runMultiPassCodeAudit
  participant L as runLegacyProductionAudit
  participant D as audit-depth.resolveAuditDepth
  participant F as run-finalization
  participant G as gate-evidence / commit-trailers
  M->>R: opts {coverageChanged, passFilter, scopeMode, depthArg}
  R->>L: ctx (tiered off)
  L->>D: changed paths, passFilter, depthArg, env, repoRoot
  D-->>L: {depth, reason, counts, skippedPasses}
  L->>L: shouldRunPass(name) consults depth
  L->>F: data.depth
  F-->>M: mergedResult._depth, summary suffix
  M->>G: marker.auditDepth → AI-Audit-Depth (light only)
```

**`resolveAuditDepth({changed, excluded, subject, scopeMode, passFilter, requested, env, repoRoot, loadRules, classify})`** — pure apart from the injected `loadRules`/`classify`:
1. `passFilter` non-empty → `custom/explicit-passes` (filter applies unchanged).
2. `env.AUDIT_DEPTH === 'full'` or `requested === 'full'` → `full/forced`.
3. `scopeMode !== 'diff'` → `full/scope-<mode>`; `changed` missing/empty → `full/no-diff-scope`; `subject` not a concrete non-empty array (null/undefined means an unfiltered run) → `full/unbounded-subject` (final gate G1); any entry `kindKnown === false` → `full/change-kinds-unknown`.
4. rules = `loadRules()`; status not in {`measured`, `absent`} → `full/path-rules-<status>`.
5. classify every path, both rename endpoints, every excluded path and every `subject` path (D3, D4b, D4c); any throw → `full/classification-error`.
6. any elevated → `full/<n> elevated (<counts>)`; if `requested === 'light'` the reason is `light-refused: …`.
7. low-risk set = `{doc, generated}` under `auto`, `{doc, generated, test}` under `requested === 'light'` (D5); any file outside it → `full/<counts>` (e.g. `tests need --depth light`).
8. else → `light/<counts>`, `skippedPasses = LIGHT_SKIPPED_PASSES`.
Returns `{depth, pipeline:'legacy', reason, requested, counts:{<class>:n}, classifierVersion: 1, skippedPasses}`; `effectivePasses` is filled in by `shouldRunPass` as passes are admitted.

The tiered branch (`openai-audit.mjs:528`) stamps `{depth:'unclassified', pipeline:'tiered', reason:'tiered-pipeline'}` without classifying (D4a).

**Changed-path input**: D4b. `scopeMode` and `coverageExcluded` already ride the options bag into `ctx`.

**`--depth` parsing**: inside the existing options-bag expression at `openai-audit.mjs:940` and the known-flags list; `openai-audit.mjs` is over the file-size ratchet (`.file-size-baseline.json`), so its edit is **net-zero lines** — all logic lives in `audit-depth.mjs`. If net-zero proves impossible, stop and report (never re-baseline).

## 6. Sustainability Notes
- Assumption that may change: which passes are "expensive". `LIGHT_SKIPPED_PASSES` is one exported constant; a new high-reasoning pass must be added to it deliberately — a test asserts every pass that calls `computePassLimits(…, 'high')` is either in the skip list or named in an allowlist comment, so a new expensive pass cannot silently run under light.
- Extension point: a third depth (`deep` for sensitive diffs) is one more row in the decision and one more pass map; deferred (see register).
- The classes table is data; adding a class is one row.

## 7. File-Level Plan

**Right-sizing gate**
- *Band-aid*: tell operators to pass `--passes structure,sustainability,quickfix` by hand on test-only diffs — unrecorded, so a light audit reads as full.
- *Over-engineered*: per-file depth routing, per-class reasoning tables, a `deep` tier, a store column and a dashboard.
- *Chosen*: one per-diff decision, fail-closed, recorded on every surface that makes a decision from a round. Current requirement: the brief's low-risk-diff saving with no risky-path regression.

**Manual vs scripted**: code change; no repeated edits across many sites.

### 7b. Implementation Phases

**Phase 1 — the decision**: `resolveAuditDepth`, `classifyChangeRisk`, `RISK_CLASSES`, `LIGHT_SKIPPED_PASSES`, `formatDepthSuffix`, `describeDepth`. Files: `scripts/lib/audit/audit-depth.mjs` (create).

**Phase 2 — wiring**: `runLegacyProductionAuditImpl` calls `resolveAuditDepth` once before `shouldRunPass` is defined, prints the stderr line, adds the depth check inside `shouldRunPass`, passes `depth` to finalization; `run-finalization` writes `_depth` (always); `formatAuditSummaryLine` appends the suffix for every non-full depth; the tiered branch stamps `unclassified/tiered-pipeline` (the one vocabulary, D4a); `--depth` reaches the options bag. Files: `scripts/lib/audit/legacy-production-audit.mjs` (modify), `scripts/lib/audit/run-finalization.mjs` (modify), `scripts/lib/audit/findings-pipeline.mjs` (modify), `scripts/openai-audit.mjs` (modify, net-zero lines).

**Phase 3 — provenance** (chain D6a): marker field, evidence read, trailer render. Files: `scripts/lib/audit/run-persistence.mjs` (modify, one forwarded field), `scripts/lib/audit/gate-evidence.mjs` (modify), `scripts/lib/commit-trailers.mjs` (modify), `scripts/ship-commit.mjs` (modify, net-zero lines), `scripts/lib/audit/change-record.mjs` (modify, `kindKnown`).

**Phase 4 — docs + tests**: "Adaptive depth" in the Key patterns of `docs/reference/audit-internals.md`; the trailer row in `docs/reference/commit-provenance.md`. Files: `docs/reference/audit-internals.md` (modify), `docs/reference/commit-provenance.md` (modify), `tests/audit-depth.test.mjs` (create), existing summary-line / gate-evidence / commit-trailer suites (modify).

**Close-out (not a phase)**: `npm run size:ratchet:gate`, `npm run skills:size:gate`, targeted `node --test` on the touched suites, `npm run guards:preflight`; the full suite runs in CI (`full-suite.yml`) on the PR, per this repo's rule.

### 11. Execution Clustering
- **Cluster A** — Phases 1–2 — fix-gate: yes
  - Coupling: the decision's return shape is consumed by `shouldRunPass` and `_depth`; auditing them together lets the wiring pass check that every `light` skip is the decision's own `skippedPasses`.
- **Cluster B** — Phases 3–4 — fix-gate: final
  - Coupling: the marker field and the trailer that reads it are one contract; docs describe both.
- **Final gate**: consolidated Gemini review over the union diff.

## 8. Risk & Trade-off Register
- **A test-only diff hides a risky change** (e.g. a test fixture that is really production config). Mitigated: `sensitive` and `rule-scoped` win over `test` (first match); anything not positively low-risk is `source`.
- **Light misses a cross-file defect between a test and the code it tests.** Light only happens when no source file changed, so there is no changed code for that defect to live in.
- **The saving is small** (1–8.5% of commits). Accepted and stated; the mechanism is the foundation for D2's per-file option if Louis wants it.
- **Deferred**: store column (D7); `deep` tier for sensitive diffs (spends more — not asked); per-file routing (Louis).

## 9. Testing Strategy
Unit (`tests/audit-depth.test.mjs`, pure — `loadRules` injected):
- each D3 class with a real-looking path; first-match order (`tests/…/sensitive-fixture.env` → `sensitive`, a rule-globbed test → `rule-scoped`, `.claude/rules/x.md` → `audit-config`).
- every D4 full-reason: forced env, `--depth full`, explicit passes, empty/absent changed list, rules `unmeasured`, classifier throw (injected), tiered stamp, one elevated among many low.
- `--depth light` refused on an elevated diff; granted on an all-low diff.
- excluded files are classified.
- guard: every `'high'` pass in `legacy-production-audit.mjs` is in `LIGHT_SKIPPED_PASSES` (source scan with a vacuous-pass guard: it must find ≥3 `'high'` call sites).
- audit R1 regressions: `scopeMode` `plan`/`full` with a tests-only changed list → `full/scope-*`; `--passes structure` → `custom`, never `full`; tiered → `unclassified`; rename `scripts/lib/x.mjs → tests/x.test.mjs` and the reverse are both `full` (source endpoint); a deleted sensitive path is `sensitive` lexically; a dangling symlink and a repo-escaping symlink are `sensitive` via `resolveAndClassify`; an excluded source file keeps a tests+docs diff `full`; `kindKnown:false` → `full/change-kinds-unknown`; tests-only diff under `auto` → `full` (`tests need --depth light`), under `--depth light` → `light`.
- `--depth` validation: missing value, `--depth ful`, `AUDIT_DEPTH=light` → exit 2 before any pass (CLI spawn test) and the resolver rejects the same values.
- evidence chain (per D6a): marker written with `auditDepth`; absent field → no depth trailer; present unknown/malformed value → `AI-Audit-Depth: unclassified` plus a diagnostic, marker still valid for `AI-Gate`; content-verifiable stale marker that emits `AI-Run-ID` → depth trailer emitted; `subject: null` → `full/unbounded-subject`; unverifiable stale marker / `--no-run-id` / tree mismatch → no depth trailer; hand-typed `AI-Audit-Depth:` refused; `full` emits nothing; `light`, `custom`, `unclassified` each emit their value.
- audit R2 regressions: docs-only diff whose fallback subject is plan-referenced source → `full` (subject classified), exercised through the real `partitionDiffScope` fallback; summary suffix for `light`, `custom`, `unclassified`, none for `full`; marker `auditDepth` absent / known / `"deep"` (future) / `42` (malformed) → no trailer / value / `unclassified` / `unclassified`; a tiered round (pipeline flag on, mocked pipeline) carries `unclassified` through round JSON, marker and trailer.
Integration (existing suites extended): `formatAuditSummaryLine` keeps the leading shape and appends `depth: <value> (…)` for every non-full value; `_depth` present on a full round; gate evidence carries `auditDepth`; trailer emitted for every non-full value from bound evidence, absent for `full` and for markers without the field.

**Proof plan**
| Behaviour | Oracle | Pass condition | Evidence |
|---|---|---|---|
| risky diff never lighter | unit matrix | every elevated combination → `full` | test names |
| light earns its skip | unit + one live run on a tests-only scratch diff | `_passes_total` lower, `_depth.depth = light`, summary suffix present | the summary line |
| classification error fails closed | injected throw | `full/classification-error` | test name |
| non-full visible downstream | trailer test | `AI-Audit-Depth: <value>` for light/custom/unclassified, none for full | test name |
| no regression for full | existing suites | unchanged output for full rounds | CI full suite on the PR |

## For Louis (decisions this plan does not make)
0. **Tests-only light by default** (D5): today it needs `--depth light`. Flipping it to `auto` should follow a small comparison — full vs light on a handful of real tests-only diffs (cost and findings) — which this plan does not run.
1. **Per-file routing** (D2): send tests/generated files of a MIXED diff only to the low/medium passes. Measured lever: tests are ~44% of auditable lines on CES. Cost: test code in risky PRs loses the high-reasoning backend pass.
2. **Store column** for depth (D7): needs a migration across every consumer store before the CES fast-forward.
