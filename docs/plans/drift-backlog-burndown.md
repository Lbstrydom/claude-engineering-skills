# Plan: Drift and Backlog Burndown, 2026-12

- **Date**: 2026-12-12
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend (tooling and stores; no UI). Stack `js-ts`.
- **Target domain(s)**: `arm-eval`, `audit-orchestration`, `fleet`, `shared-lib`, `skills-content`, `stores`, `tests`, `visual-audit`
- ⚠ **Cross-domain work**: touches more than one domain. Each cluster stays inside one or two domains. The only shared seam is `tests/helpers/fixtures.mjs` (Cluster E).

This is a tranche plan, not a close-out. It carries everything this session verified and could act on. It names the rest as documented debt, which stays in the debt store, with the reason for each boundary (§8).

## 1. Context Summary

### Measured state (2026-12-12, main `92b25184`)

| Probe | Result | Command |
|---|---|---|
| Architecture drift | **RED, 336 / 20**: 336 duplication pairs, **0 layering violations**. Index refreshed at the tip of `origin/main`, refresh `e3670567`. | `npm run arch:refresh` then `npm run arch:drift` (measured) |
| Duplicate clusters | 105 in total: **72 only in tests**, 33 touching non-test code | `node scripts/symbol-index/duplicates.mjs --json --limit 500` (measured) |
| Observed-graph coverage | **VERIFIED**: 2732/2756 files cruised, 5423/5423 edges attributed | `npm run arch:render` then `npm run arch:coverage-gate` (measured) |
| Drift instrument | Analysis capped at **10000 of 11690** symbols, so pragma reconciliation is skipped. 1690 symbols are not clustered. | `arch:drift` stderr (measured) |
| Debt store | **490 open** at start: 178 HIGH, 286 MEDIUM, 26 LOW; 440 cite files changed since filing | `node scripts/debt-review.mjs --local-only` (measured) |
| Q1, unlocked fixes | 208 code / 87 plan rows (`byMode`) | `node scripts/cross-skill.mjs list-unlocked-fixes` (measured) |
| Q2, unremediated acceptances | 342 code / 144 plan rows. Of the code rows, **317 are `planned`** (in flight) and **25 are `pending`** | `node scripts/cross-skill.mjs list-unremediated-acceptances` (measured) |
| Upstream consumer reports | 6 open, all from `Creathyst/wine-cellar-app` | `npm run upstream:issues` (measured) |
| Ratchet gates | size, skills-size, stdout-flush, emit-exit, knip, gitignore-policy and windowed-views are all clean. knip carries 20 accepted findings, 6 of them `scripts/lib` files with no importer. | each gate's `npm run` (measured) |

### Verification of every debt entry

Ten read-only verifiers each took a slice of the store, grouped by file, and checked every entry against `92b25184`. Each verdict cites `path:line`. I spot-checked 4 fixed claims myself (`c459176ded13`, `c724d6fc383d`, `170196ce965b`, `bd27c5cca20a`) and all 4 held.

| Verdict | Entries |
|---|---|
| fixed | 100 |
| obsolete | 9 |
| duplicate of a fixed/obsolete entry | 21 |
| duplicate of an open entry | 83 |
| open | 265 (25 trivial · 143 small · 69 medium · 28 large) |
| unclear | 12 |

The 25 Q2 `pending` rows break down as 8 fixed (each with its fixing commit) and 17 open.

### Already landed this session (quick-fix PR, not part of this plan's phases)

- **21 debt entries fixed**: `a06f58c2`, `ef4cf4109b57`, `15be837fa25f`, `c1d667ac1dfa`, `475550407a69`, `b7d4ea80a3b6`, `f1d457744f5a`, `28c1d073196e`, `e241aa3f`, `d472b7049a7e`, `3bd6876f`, `8e4e12c5b46b`, `3bb009e642b3`, `e9cb036b`, `74a4445cfd38`, `7f2356066d7f`, `961ac03f`, `c6ac62bd`, `71ef670f5061`, `11d024f8`, `2a2ab9b29f2f`.
- **Q2 fixed**: `b509eed8`.
- **Upstream dispositions recorded**: `734358d5`, `7a1b774c` and `4e854531` are fixed by `14001db3` (#634). They were recorded as PRs #639, #640 and #641.

### Code Trace (pinned to `92b25184`)

- **Upstream `50a6a843`**: `foldBatchResults` `scripts/lib/final-review/batching.mjs:183` (92b25184) unions each batch's `_requiredSubjectsGate.notReceived`. Each batch's list is stamped against the FULL required set by `scripts/lib/final-review/code-coverage.mjs:355-366` (92b25184). So a subject that batch 1 received in full is still reported not-received by batch 2. `round-gate.mjs:130` (92b25184) then blocks on the folded list.
- **Upstream `2c7f5d78`**: the unbatched envelope renders at `{maxPerFile: 8000}` (`code-coverage.mjs:9`, 92b25184). The summary line `scripts/gemini-review.mjs:752` (92b25184) carries a coverage segment but no next command. `skills/audit-code/SKILL.md:603-629` (92b25184) gives only the unbatched recipe.
- **Upstream `cae22af7`**: `assessGeometryComparability` `scripts/lib/visual/theme-parity.mjs:129-148` (92b25184) marks a surface unverifiable only when the two themes' `undefinedElements` sets differ, which was #637's fix. A surface whose matched-key SETS differ between themes still reaches the geometry loop at `:46-62` and emits `theme_geometry_drift`.
- **Store write boundary**: `scripts/lib/store/runs-findings.mjs` (2865-line size baseline): `reconcileRemediationProjection` reports `ok` when updated < attempted (`a7784f0daee4`); `recordSuppressionEvents` reports a requested count, not a written one (`a35fce278d46`).
- **Spend cap**: `scripts/lib/arm-eval/run.mjs:52` (92b25184) only null-checks `budgetCapEur`, and never passes it to producers or the judge (`eb1d0d0a`, `f9ea483a`, `f70b4d1eb45d`).
- **Durable-write registration**: `recordBandCalibration` `scripts/lib/store/arch/snapshots.mjs` (92b25184) calls `updateWhere` directly. It is not in `scripts/lib/audit-store-writers.mjs` (`16fbb27c7358`). `setActiveEmbeddingModel` neither guards cloud-off nor checks `rowCount`, and its command `scripts/lib/cross-skill/commands/arch-refresh.mjs:191-197` (92b25184) always returns `{ok:true, cloud:true}` (`55d0ae0bbefc`, `a6a8bfb3f01e`).

### Neighbourhood considered

`get-neighbourhood` for "consolidate duplicated tiny helpers" (coverage `verified`) returned only `review`-band records. The test helpers `rmrf`, `rmrfBestEffort`, `gitInit` and `makeGitRunner` already live in `tests/helpers/fixtures.mjs`. So Cluster E reuses that module for tests and adds no new test-helper home. For production helpers, the per-symbol consultation is mandatory at implementation time (AGENTS.md §Architectural Memory).

### Security incident neighbourhood

**INC-002** (a DB suite reset a production schema) applies to Cluster D: every new or changed DB-backed test goes through the disposable-DSN path (`npm run db:local`, `assertDisposableDbUrl`), never a globally exported `AUDIT_DB_TEST_URL`.

## 2. Proposed Architecture

No new subsystem. Each cluster corrects an existing seam in place (#5 single source of truth, #15 error handling).

```mermaid
graph LR
  subgraph A[Cluster A: final review]
    BF[batching.mjs foldBatchResults] --> RG[round-gate.mjs]
    GR[gemini-review.mjs summary] --> SK[audit-code SKILL.md Step 7]
  end
  subgraph B[Cluster B: visual-audit]
    TP[theme-parity.mjs assessGeometryComparability] --> VA[visual-audit.mjs unverified surfaces]
  end
  subgraph C[Cluster C: small fixes]
    FRC[final-review-call.mjs]
    SCA[solo-control-audit.mjs clampToSchema]
    LPA[legacy-production-audit.mjs passRegistry]
    FZ[checklist/frozen.mjs]
  end
  subgraph D[Cluster D: store honesty + spend cap]
    RF[runs-findings.mjs] --> ASW[audit-store-writers.mjs]
    SN[arch/snapshots.mjs] --> ASW
    AR[arm-eval/run.mjs] --> PR[producers + judge]
  end
  subgraph E[Cluster E: drift + dead code]
    TH[tests/helpers/fixtures.mjs]
    FU[fleet shared helpers]
  end
```

Key decisions:

- **50a6a843: fold by union of RECEIVED, not union of not-received** (#5, #15). A required subject counts as not-received after the fold only if no batch received it in full. Each batch already records which subjects it received in its `_envelope.codeCoverage`. The fold computes `required − ⋃ received`, and never trusts the per-batch lists, which are relative to the whole set. A batch that received nothing stays not-received, so the change cannot turn an unmeasured subject green (fail-closed). The contract:
  - **Subject identity**: the `required_subjects` path, compared with the same normalised key `summariseRequiredReceived` (`code-coverage.mjs:327`, 92b25184) already uses.
  - **Authoritative required set**: the run's `transcript.required_subjects`, read once by the fold. It is never taken from a batch, because every batch sees the same transcript.
  - **Full receipt**: a batch's per-subject state from `summariseRequiredReceived` is `full` or `n-a`. Today the fold reads only each batch's short list (`_requiredSubjectsGate.notReceived`, `code-coverage.mjs:363`), but every batch result already retains its whole per-subject list as `_envelope.requiredSubjects` (`gemini-review.mjs:396`), which the fold now reads. A `partial` subject counts as not received unless another batch received it in full.
  - **Fail-closed inputs**: a batch that failed, has no `_envelope.requiredSubjects`, or has a malformed one contributes nothing to `received`. A required subject absent from every batch's list stays not-received. Duplicate subjects across batches are a set union, so they are harmless.
  - **Other gate reasons are untouched**: the fold changes only `_requiredSubjectsGate`. The verdict, the malformed-batch `null` and `applyCoverageGate` keep their own logic.
- **2c7f5d78: make the remedy the next command, not a prose hint** (#19 observability). An unbatched result whose coverage is PARTIAL carries the exact `--batch` rerun command (`result._rerun.command`, rebuilt from the original argv with `--batch` added and `--out` rewritten to a sibling `<stem>-batched.json`, with a numeric suffix if that exists, so the rerun never overwrites the PARTIAL result that explains it; with no `--out`, the rerun gets `--out .audit/final-review-batched-<epoch>.json`. The command is kept as a structured `rerun.argv` array and rendered with `shellQuoteSingle` (`scripts/lib/shell-quote.mjs`). The exclusive create is gated by a `--no-clobber` flag that `rerun.argv` always includes. A direct `--batch --out` caller keeps today's overwrite-on-retry behaviour; with `--no-clobber`, an existing target fails with a message naming the path) and the per-file never-shown counts (`result._rerun.neverShown`) as structured fields in the result JSON. The human rendering goes to **stderr**. Stdout keeps today's contract, the JSON or the one-line `--out` summary, so no consumer of either sees a new line. A PARTIAL APPROVE carries its coverage on the same `Verdict:` line, which today's segment already half-does. `SKILL.md` Step 7 gains `--batch` as the recipe for a changed set that cannot render whole. `skills/audit-code/SKILL.md` is over the 12,000-character skill-size ratchet, so the edit must be net-neutral, moving detail to `references/`.
- **cae22af7: degrade on structural mismatch** (#16 graceful degradation). `assessGeometryComparability` also lists a surface as unverifiable when its node-key sets differ between the two themes, compared per surface as for `undefinedElements`. The CLI already turns that list into structured `unverified`. No finding is emitted for those surfaces. #637's undefined-element path stays as it is.
- **Store results report what was written** (#15, #11). Each writer's `ok` and count come from `rowCount`/`RETURNING`, never from what was requested. For `recordBandCalibration`, registering is not enough: the caller (`refresh.mjs:739,743`) must call it **through `durableWrite`** under a registered op name. The payload is `{repoId, calibration, computedAt}`.
  - **Ordering**: `computedAt` is stamped once at refresh time. The upsert is conditional (`ON CONFLICT (repo_id) DO UPDATE … WHERE existing.computed_at IS NULL OR existing.computed_at < EXCLUDED.computed_at`), so a spilled older calibration replayed after a newer one changes nothing. If the column is absent, it is added by an idempotent migration in the same phase.
  - **Receipts follow the established classification (REQ-correctness-85ad6b46)**:
    - `rowCount===1` is `applied`.
    - **Distinguishing zero rows**: the upsert runs with `RETURNING repo_id` inside one transaction. On zero rows the same transaction re-reads the row `FOR UPDATE`. Only if the row exists with `computed_at >= incoming` is the result `superseded`; an absent row, an older `computed_at`, or anything else is an error. Equal timestamps count as superseded, because they are the same refresh replayed.
    - A stale replay that the predicate refused is `applied` with `superseded:true`. The newer state is the intended end state, so it is never re-spilled.
    - `declined` is used only for its documented reasons: cloud-off, no run id, no repo identity.
    - Any other zero-row result is an error, which takes `durableWrite`'s failure path (spill and surface), never a decline. `setActiveEmbeddingModel` returns `{written:boolean}`, which its command passes through. It stays a direct write, because it is an operator command whose failure is reported to the operator at once; the alternative is a spill nobody replays. It is listed as a reasoned exemption in the durability census, not silently unregistered. **The size ratchet forbids growth of `runs-findings.mjs`**, so any helper these fixes need moves into a sibling module under `scripts/lib/store/`. The file must not grow, and re-baselining upward is Louis's call.
- **Spend cap is validated, then enforced** (#13, #15). Today `run.mjs:52` (92b25184) refuses only a `null` cap, and nothing reads the value afterwards. The smallest honest contract:
  - **Validate**: refuse a non-finite or ≤0 `budgetCapEur` before any producer is built.
  - **Reuse the existing pricing seam**: `model-pricing.mjs` (`costForBudget`, `toEur`, `EUR_PER_USD`), which `audit-shadow.mjs:240,526,541` already uses for reserve-then-reconcile spend. Prices are USD per the table and converted once with `toEur`, the single source of currency provenance. No second price table.
  - **Guard interface**: a `budgetGuard` `{reserve({model, inputTokens, maxTokens}) → {ok, reservationId}|{ok:false, state}, reconcile(reservationId, usage)}` built in `run.mjs` and passed through `producerDeps`/`judgeDeps`. The one call site that performs a model call, `producers/model-call.mjs:39` for producers and `judge.mjs:235-250` for the judge, calls `reserve` before and `reconcile` after.
  - **Reserve before each call**: run producers and the judge serially (they already are, in `run.mjs:73-93`). Before each call, reserve a conservative upper bound, `inputTokens × inPrice + maxTokens × outPrice` in EUR, from the model's price-table entry. Refuse the call if `spent + reservation > cap`.
  - **Reconcile after each call**: replace the reservation with the call's reported cost. Missing usage keeps the full reservation charged, never zero.
  - **Unknown bounds refuse**: a model with no price entry, a call with no `max_tokens`, or a call routed to the `cli` backend refuses the session with `budget-unenforceable`. The `cli` backend ignores `max_tokens` (AGENTS.md), so no upper bound exists. Retries reserve again.
  - **Persist the stop**: the stop is a structured `budget-exhausted` / `budget-unenforceable` state on the session, never a model failure.
  - This is a serial reservation, not a concurrency design; any future parallelisation must take a lock on the accumulator.
- **Drift: reuse the existing homes** (#1). Test duplicates import from `tests/helpers/fixtures.mjs`. The fleet helpers `short`, `plural`, `ageText`, `toMs`, `iso` and `nowIso`, duplicated 2 to 5 times across `scripts/lib/fleet/*`, move to one fleet module, chosen after the mandatory `get-neighbourhood` consultation. Each move must leave behaviour byte-identical. Before choosing the shared API, inventory every copy and its callers. Then pin each distinct behaviour with characterisation tests on representative and boundary inputs (null, undefined, empty string, 0, plural 1 vs 2, invalid dates). Consolidate only the copies those tests prove equivalent; a copy that differs stays local and is named in the PR body. **Verification is targeted, not global**: the drift instrument caps at 10000 of 11690 symbols, so a global `arch:drift` cannot prove a cluster is gone. The oracle is a per-cluster `git grep` for each removed definition plus the characterisation tests. The global drift figure is reported as partial.

### Right-sizing (Cluster E introduces a shared module)

- **Band-aid**: add `@duplicate-justification` pragmas to silence the clusters.
- **Over-engineered**: a repo-wide `scripts/lib/util/` catch-all for every tiny helper.
- **Chosen**: one shared home per existing domain, `tests/helpers/fixtures.mjs` for tests and one fleet module. It serves the current requirement that the drift gate measure real duplication rather than noise. The hook files are excluded: `.claude/hooks/*.mjs` are deliberately standalone (they load before the repo resolves), so their `loadHookHost`/`readStdin` copies get a `@duplicate-justification` pragma with that reason.

## 6. Sustainability Notes

- The batch fold now depends on a per-batch record of what was received, not on lists computed against the whole set. Any future batch shape must keep `codeCoverage` per file.
- `assessGeometryComparability` grows a second signal. Keep both behind the one function, so the CLI keeps one source of the unverified list.
- Store writers: the size ratchet is the reason helpers move out. That also starts the split that the god-module debt (`6706b21a3335`, `b317f770f683`) needs.

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — Final-review batch fold and PARTIAL guidance (upstream 50a6a843, 2c7f5d78)**: fold required subjects as `required − ⋃ received` across batches; print the `--batch` rerun command and per-file never-shown counts on a PARTIAL unbatched result; put `--batch` into Step 7 net-neutrally. Files: scripts/lib/final-review/batching.mjs (modify), scripts/lib/final-review/code-coverage.mjs (modify), scripts/gemini-review.mjs (modify), skills/audit-code/SKILL.md (modify), skills/audit-code/references/round-cap-and-structural-card.md (modify), tests/final-review-batching.test.mjs (modify), scripts/lib/final-review/rerun-hint.mjs (create), scripts/lib/final-review/review-args.mjs (modify), scripts/lib/file-io.mjs (modify), tests/final-review-rerun-hint.test.mjs (create).

**Phase 2 — Theme-parity structural mismatch degrades to unverified (upstream cae22af7)**: add a per-surface node-key-set comparison to `assessGeometryComparability`. The join (`runThemeParity`) skips geometry on those surfaces through the same shared rule (`structuralMismatchSurfaces`), and the CLI warning names both causes. `nodesByTheme` is already one device (`visual-audit.mjs` builds `m.contracted` per device), so the comparison is per device by construction. Files: scripts/lib/visual/theme-parity.mjs (modify), scripts/visual-audit.mjs (modify), tests/visual-theme-geometry-unsettled.test.mjs (modify).

**Phase 3 — Small behavioural fixes, each with its test**: these fixes change behaviour. Each has a red-then-green test.
- `21d8e73d9131`: a skipped durable write returns `skipped`.
- `3fcd684b9891`: `clampToSchema` guards a non-object `classification`.
- `92e19ae6cce0`: `passRegistry` keeps `ran`.
- `abbe309b`: the frozen mismatch record names the hashed path.
- `55d0ae0bbefc` and `a6a8bfb3f01e`: `setActiveEmbeddingModel` guards cloud-off and checks `rowCount`, and its command reports `{written}`.
- `02c16df2`: the measure line check counts lines and requires 1..N.
- `ff8d5105`: already landed in the quick-fix PR (#642, as `ef4cf4109b57`); no work here.
- AIO-reported items (verified 2026-12-12, details in §10):
  - **AIO-1**: the `arch:refresh` extract child spawns with `--max-old-space-size` from `ARCH_EXTRACT_HEAP_MB` (default 4096). An exit of 134 or SIGABRT is reported as "extract ran out of heap; set ARCH_EXTRACT_HEAP_MB".
  - **AIO-4**: the stale-hook nag names the real alias, not a `<this repo's alias>` placeholder.
  - **AIO-5 (built as ADDITIVE; the demotion is a decision for Louis)**: a reached adjacency limit now ALSO carries an `unmeasured` wave state on the coverage ledger and summary line naming the setting that raises it (`ADJACENCY_MAX_CONTAINERS`, ...), and its finding names that setting. It stays a blocking MEDIUM quick-fix finding, because the recorded invariants REQ-safety-01c256d4 (every incompleteness record emits a control finding) and REQ-safety-38b1baaa (adjacency convergence is blocked whenever the result contains incompleteness) say so, and two audit rounds refused the demotion on that basis. Making a limit non-blocking changes a recorded safety invariant, so it waits for the owner. The original proposal and propagation, kept for that decision:
    - The adjacency result carries `coverage: {state:'unmeasured', reason:'enumeration-bound'|'input-bound', bound, setting:'ADJACENCY_MAX_CONTAINERS'}`.
    - The round result's coverage ledger includes it.
    - Producer-to-consumer path: `adjacency-detector.mjs` → `adjacency-report.mjs` → the round result's coverage ledger → `formatAuditSummaryLine` → `/cycle`'s ship card. Each hop is named in the build, and the end-to-end test drives both bound kinds through to the ship-card text.
    - The round's summary line names it, `adjacency UNMEASURED (bound N)`, the way PARTIAL code coverage is named today.
    - Convergence policy: the round may converge on the passes that measured, but the converged summary and `/cycle`'s ship card must carry the UNMEASURED segment. It never reads as a fully measured clean round.
  - **AIO-3**: the "no submit_review tool call" error names both causes, a cli-routed client or a prose answer under `tool_choice:'auto'`.

Files: scripts/lib/telemetry/final-review-call.mjs (modify), scripts/solo-control-audit.mjs (modify), scripts/lib/audit/finding-assembly.mjs (modify; the `passRegistry` mapping lives here, not in legacy-production-audit.mjs), scripts/lib/solo-control/cold-pass-support.mjs (modify), scripts/lib/checklist/frozen.mjs (modify), scripts/lib/store/arch/snapshots.mjs (modify), scripts/lib/cross-skill/commands/arch-refresh.mjs (modify), docs/research/anthropic-cli-transport-cost/measure.mjs (modify), scripts/symbol-index/refresh-subprocess.mjs (modify), scripts/install-prepush-hook.mjs (modify), scripts/lib/audit/adjacency-state.mjs (modify), scripts/lib/audit/adjacency-compose.mjs (modify), scripts/lib/audit/adjacency-pass.mjs (modify), scripts/lib/audit/adjacency-detector.mjs (modify), scripts/lib/audit/file-coverage.mjs (modify, `unmeasured` wave state), scripts/lib/coverage-format.mjs (modify, the one reader: the summary line carries it), scripts/lib/final-review/envelope.mjs (modify), skills/cycle/SKILL.md (modify, ship-card segment, net-neutral), scripts/lib/final-review/transport.mjs (modify), tests/audit-wave-usage-accounting.test.mjs (modify), tests/drift-burndown-phase3.test.mjs (create), tests/adjacency-unmeasured-bound.test.mjs (create). Test files for the AIO items are found by glob at build time (`tests/refresh-subprocess*`, `tests/install-prepush-hook*`, `tests/adjacency-report*`, `tests/final-review-transport*`).

**Phase 4 — Store writers report what they wrote**. Each entry is one statement, so there is no new transaction boundary unless stated. Line refs are at 92b25184.

| Debt | Entry point | Change (predicate / result) | Caller response |
|---|---|---|---|
| `a7784f0daee4` | `reconcileRemediationProjection` (`runs-findings.mjs:2754`) | `ok = updated === attempted`; otherwise `{ok:false, reason:'partial', updated, attempted}` | Callers already log counts. Each caller is checked, and one that treats `ok:false` as fatal is told it is a partial result, not a failure. |
| `a35fce278d46` | `recordSuppressionEvents` (`runs-findings.mjs:2248`) | `INSERT … RETURNING id` through the transaction-aware query helper, with `rows = result.rowCount` | No caller change; the count becomes true. |
| `f676dbd398ca` | `recordAdjudicationEvent` (`store/adjudication-events.mjs:289`) | When `event.remediationState` is null, the event row takes the validated `pre.remediation_state` (else `'pending'`), mirroring `buildCreditLedgerRow` (`:49`) | None. The NOT NULL column stops depending on the caller. |
| `9f21fcdb36f6` | `recordFinalReviewFindings` (`runs-findings.mjs:1090`) | An explicit `primaryRan` flag. When false, skip the `final-review` replace and prune; the shadow is gated as today. Return `{primary:'skipped'}` | Callers pass `primaryRan`. A missing flag defaults to **skip** (fail-safe: never prune on a run that did not happen). |
| `a028b669a7c5` | resolved path of `projectRemediationState` (`runs-findings.mjs:2685`) | Adds `AND remediation_last_checked_commit IS NOT DISTINCT FROM $read` to the terminal UPDATE, on top of `fromOpenOnly`; 0 rows means `{state:'conflict'}` | The caller reports a conflict and leaves the finding open for the next verification. It never reports it as resolved. |
| `16fbb27c7358` | `recordBandCalibration` (`arch/snapshots.mjs:189`) | Called through `durableWrite` (Key decisions) | `refresh.mjs` logs a `declined` or `spilled` result. |

**Callers** (enumerated by `git grep` at 92b25184):
- `recordFinalReviewFindings`: `scripts/lib/audit/run-persistence.mjs`, `scripts/lib/audit/plan-audit-cloud.mjs`, `scripts/lib/final-review/run-id-recovery.mjs`, `scripts/lib/final-review/shadow.mjs`. A primary run passes `primaryRan:true`; the shadow-only path passes `false`.
- `reconcileRemediationProjection`: `scripts/lib/audit/finding-assembly.mjs`, `scripts/lib/remediation-verification.mjs`, `scripts/lib/robustness.mjs`, `scripts/remediation-reconcile.mjs`. Each logs `partial` and carries on.
- `projectRemediationState`: `scripts/lib/store/adjudication-events.mjs`, which maps `conflict` to an open finding.

The size ratchet means extracted helpers go to a sibling module. Files: scripts/lib/audit/run-persistence.mjs (modify), scripts/lib/audit/plan-audit-cloud.mjs (modify), scripts/lib/final-review/run-id-recovery.mjs (modify), scripts/lib/final-review/shadow.mjs (modify), scripts/lib/audit/finding-assembly.mjs (modify), scripts/lib/remediation-verification.mjs (modify), scripts/lib/robustness.mjs (modify), scripts/remediation-reconcile.mjs (modify), scripts/lib/store/runs-findings.mjs (modify), scripts/lib/store/runs-findings-results.mjs (create), scripts/lib/store/adjudication-events.mjs (modify), scripts/lib/audit-store-writers.mjs (modify), scripts/lib/store/arch/snapshots.mjs (modify), scripts/symbol-index/refresh.mjs (modify), scripts/lib/final-review/shadow.mjs (the payload carries `primaryRan:true`), scripts/lib/remediation-verification.mjs (actions carry `readCheckedCommit`), tests/final-review-replay-db.test.mjs (modify), tests/remediation-verification-selection.test.mjs (modify), tests/store-finding-write-db.test.mjs (modify), tests/audit-store-durability-call-site.test.mjs (modify).

**Built as (deviations from the table, each with its reason)**:
- `f676dbd398ca` (null event `remediationState` takes the pre-state) is **not built**. `tests/adjudication-remediation-propagation-live.test.mjs` records, on purpose, that an event omitting `remediationState` is REFUSED and leaves both axes untouched ("the store fails closed on it"). Making the omission succeed reverses a tested contract, so it stays an open decision for the owner; the debt entry stays open.
- `recordBandCalibration` orders on the `calibratedAt` already inside the jsonb, not on a new `computed_at` column, so **no migration** is taken (a migration reaches every consumer store). Known limit: a clear (`null`) stores no timestamp, so an older calibration replayed after a newer clear is not refused. A column would close it.
- The `fingerprintOf` oracle, `buildSuppressionEventRows` and `recordSuppressionEvents` moved to `scripts/lib/store/runs-findings-results.mjs`, so `runs-findings.mjs` shrank (2865 to 2811, baseline lowered, never raised).
- `a028b669a7c5`: the verification action carries `readCheckedCommit`; the terminal write adds the `IS NOT DISTINCT FROM` guard and a follow-up ownership read turns the zero-row case into `{state:'conflict'}`, counted as `conflicts`.

**Phase 5 — Arm-eval spend cap validated and enforced (Q2 eb1d0d0a, f9ea483a; debt f70b4d1eb45d)**: the session's stop state is written through the existing session record (`store.recordSession` / its update path). If `arm_eval_sessions` has no column for a terminal state, the stop is returned in the result and logged, and the schema change is deferred, not improvised. Files: scripts/lib/arm-eval/run.mjs (modify), scripts/lib/arm-eval/producers/model-call.mjs (modify), scripts/lib/arm-eval/producers/plan.mjs (modify), scripts/lib/arm-eval/producers/brainstorm.mjs (modify), scripts/lib/arm-eval/judge.mjs (modify), scripts/lib/store/arm-eval.mjs (modify), tests/arm-eval-run.test.mjs (modify; the enforcement tests are in the new tests/arm-eval-budget-guard.test.mjs), scripts/lib/arm-eval/budget-guard.mjs (create).

**Built as**: the guard is `reserve`/`reconcile` on one accumulator; producers pass it to `callModelFreeText`, and `run.mjs` wraps the judge call with the judge's own `JUDGE_MAX_TOKENS`. `arm_eval_sessions` has no terminal-state column, so the stop is returned (`state`, `reason`, `spentEur`, `capEur`) and logged; the schema change is deferred, not improvised. A producer rethrows a `budgetStop` instead of recording `conformant:false`.

**Phase 6 — Test-helper duplicates import the shared fixtures**: replace the local copies of `rmrf`, `tmpDir`, `mkTmp`, `SHA` and the next-largest test-only clusters with imports from `tests/helpers/fixtures.mjs`, adding a helper there only when none exists. Files: tests/helpers/fixtures.mjs (modify), tests/prepush-hook-v13.test.mjs (modify), tests/prepush-hook-v18.test.mjs (modify), tests/prepush-snapshot.test.mjs (modify), tests/checklist-match.test.mjs (modify), tests/step-back-replay-v2.test.mjs (modify). The full list comes from the `duplicates.mjs --json` census, re-run first.

**Built as**: the census (`scripts/symbol-index/duplicates.mjs --json`, 20 clusters) named more files than the five above, so every file in the `rmrf`, `tmpDir`, `SHA` and `mkTmp` clusters was migrated: `tests/helpers/fixtures.mjs` gained `SHA` and `useTempDirs(after)` (`rmrf` and `mkdtemp` already existed), and `tests/prepush-audit-gate`, `prepush-hook-v14..v17`, `prepush-snapshot-census`, `sync-base-lag`, `step-back-export`, `step-back-replay-v2-r2/-r3`, `step-back-spend`, `checklist-consumer-sync`, `checklist-controls`, `checklist-gen-pilot` and `gate-honesty-checklist-statedin` joined the plan's list. The remaining test-only clusters (`stripAnsi`, `ok`, `rm`, `iso`, `git`, `oid`, `stats`, `mk`, `E`, `at`, `repoOf`, `probeOf`) are each 3-5 files of different small shapes and stay for a later pass.

**Phase 7 — Production helper duplicates consolidated**: move the fleet helpers (`short` ×5, `plural` ×3, `ageText`/`toMs`/`iso` ×2, `nowIso` ×2) to one fleet module. Mark the hook copies justified with a reason. Files: scripts/lib/fleet/restack.mjs (modify), scripts/lib/fleet/rollup-land.mjs (modify), scripts/lib/fleet/serial.mjs (modify), scripts/lib/fleet/ship-batch.mjs (modify), scripts/lib/fleet/train-approve.mjs (modify), scripts/lib/fleet/format.mjs (create), .claude/hooks/quickfix-scan.mjs (modify). Also modified: scripts/lib/fleet/prune-detached.mjs, scripts/lib/fleet/prune.mjs, scripts/lib/fleet/render.mjs (`plural`), scripts/lib/fleet/record-count.mjs, scripts/lib/fleet/upstream-count.mjs (`toMs`/`iso`/`ageText`), scripts/lib/fleet/gh-facts.mjs, scripts/lib/fleet/git-facts.mjs (`nowIso`), .claude/hooks/bash-grep-nudge.mjs, .claude/hooks/syntax-check.mjs, tests/fleet-format.test.mjs (create).

**Built as**: `format.mjs` holds `short`, `plural`, `toMs`, `iso`, `nowIso`, `ageText`, each byte-identical to the copies it replaced and pinned by `tests/fleet-format.test.mjs`. `fleet/commands.mjs`'s `nowIso(ctx)` and `fleet/train.mjs`'s `iso(deps)` take a different argument and were left. The hook copies (`loadHookHost`, `readStdin`, `ensureDir`) carry `@duplicate-justification` pragmas: a hook runs standalone and fails open, so it cannot import the scripts tree.

**Phase 8 — Dead-file disposition (knip baseline)**: for each of `scripts/lib/audit-dispatch.mjs`, `scripts/lib/claudemd/step65-hook.mjs`, `scripts/lib/persona-test/context.mjs`, `scripts/lib/predictive-strategy.mjs`, `scripts/lib/solo-control/split-triager-worksheet.mjs` and `scripts/lib/visual/explain.mjs`, apply one disposition process. Check static imports, dynamic `import()` and string references (`git grep` of the basename), `package.json` scripts and packaging, documented usage in `docs/` and `skills/`, tests, and the plan that introduced the file (feature intent). Record the evidence per file in the PR body. Each reference is classified. A **live consumer** (an import, a dynamic load, a script entry, a documented user-facing command) blocks deletion. **Registry metadata** (`audit-scope.mjs`, `llm-budget.mjs`, `.anthropic-pin-census.json`, the knip baseline) is removed in the same change. **Historical evidence** (past plans, research notes) stays as it is. A file is deleted only when it has no live consumer and no Draft or Approved plan intends it; otherwise it is kept with a reason. Deleting a file also means removing it from `scripts/lib/audit-scope.mjs` and `scripts/lib/llm-budget.mjs` and from `.anthropic-pin-census.json`, then regenerating `.requirements/ledger.json`/`docs/requirements-map.md` and lowering `.knip-baseline.json`. Files: scripts/lib/audit-dispatch.mjs (delete), scripts/lib/predictive-strategy.mjs (delete), scripts/lib/solo-control/split-triager-worksheet.mjs (delete), scripts/lib/audit-scope.mjs (modify), scripts/lib/llm-budget.mjs (modify), .knip-baseline.json (modify). The three `delete` tags are the expected outcome; the process above decides. The other three files (`visual/explain.mjs`, `claudemd/step65-hook.mjs`, `persona-test/context.mjs`) go through the same process.

**Built as (evidence per file; static imports, dynamic loads, `package.json`, packaging, skills, tests and the introducing plan all checked)**:
- `audit-dispatch.mjs` **deleted**: no importer (the `audit-dispatch` strings in `capture/report.mjs` and `collect-telemetry.mjs` are a report section name, not the module); the introducing plan (`audit-loop-skill-split`) is Complete and its dispatcher was superseded.
- `claudemd/step65-hook.mjs` **deleted**: no importer or test; `phase-i-claudemd-hygiene` is Complete; `vscode-compatibility` mentions it only to say no hook normaliser exists.
- `persona-test/context.mjs` **deleted**: no importer or test; `persona-test-consistency-mode` is Complete.
- `predictive-strategy.mjs` **deleted**, with its entry in `audit-scope.mjs`; `predictive-audit-strategy` is Complete and nothing calls it. `predictiveConfig` in `config.mjs` is left: a config surface is a separate decision.
- `solo-control/split-triager-worksheet.mjs` **deleted**: no importer or test; its plan (`dead-code-phase-1-orphan-introduced`) is Complete.
- `visual/explain.mjs` **kept**: no importer, but `visual-audit.mjs` parses a `--explain` flag that is not wired to `explainFinding`, and the visual-audit skill describes an advisory VLM. Wiring the flag or removing both is a feature decision, so the file keeps its `llm-budget.mjs` and `.anthropic-pin-census.json` entries.
- `.knip-baseline.json` lost the five deleted keys (lowered, never raised). `.requirements/ledger.json` was NOT regenerated: its entries for the deleted files come from `requirements.mjs extract`, which is spend-bearing, so it stays for the owner; `requirements:map:check` is green.

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run requirements:map`, `npm run arch:refresh` plus `npm run arch:drift` (re-measure), `npm run guards:preflight`.

## 8. Risk & Trade-off Register

- **The size ratchet constrains Clusters C and D.** `scripts/solo-control-audit.mjs` (2217) and `scripts/lib/store/runs-findings.mjs` (2865) may not grow. A fix that cannot be net-neutral extracts a helper. Raising either baseline is Louis's call, never this plan's.
- **The `audit-code` SKILL.md growth ban** applies to Phase 1. Detail goes to `references/`.
- **The spend cap cannot be live-tested.** It is spend-bearing, so the proof is unit tests with fake producers (§9). Any live arm-eval run is Louis's.
- **Phase 2 trade-off, accepted** (audit rebuttal, cluster B): degrading a whole surface on a node-key-set mismatch can hide a genuine width regression on a matched node while the two trees differ. It is reported as `unverifiableSurfaces` (structured, not gated) and warned about, never silent; identical key sets still drift. Per-node trust needs the capture to record what a missing element reflows, which it does not.
- **Deferred as documented debt** (stays open in the store; the boundary is this tranche, not difficulty):
  - The **28 large** open entries are god-module splits and contract redesigns: `legacy-production-audit.mjs`, `runs-findings.mjs` repo scoping (`6706b21a3335`) and fingerprint-only writers (`b317f770f683`), the solo-control re-key (`e2500821a9ba`), and the own-model capture design entries against a Draft plan. Each needs its own plan.
  - The **69 medium and ~110 small** open entries not named in Phases 1–8. They are listed by area in the session notes (`drift-backlog-ces-2026-12-12.md`), each with a verdict and a fix sketch. The next tranche takes them by area.
  - The 83 duplicate-of-open entries close with their primaries.
- **Ten risky or judgement items are not touched**:
  - `feb7319abd65` and its 8 duplicates (maintenance lock, deliberate by its own comment).
  - `3ffa5a3b8eff`, `13c82642c67b`, `c65bb41d` (documented design).
  - `9c47089ed37b` (inherent).
  - `d971d6fb` (accepted-permanent with a placeholder rationale).

  These are won't-fix or accept-permanent proposals, and `--accept-permanent --approver` is Louis's.

## 9. Testing Strategy

- **Proof plan**, one oracle per behaviour change. Each test is seen to fail before the fix (red-then-green), one defect at a time:
  - Phase 1: a fixture with two batches, where batch 1 receives subject S in full and batch 2 does not contain S. Before the fix the fold reports S not-received; after it, S is received. A negative control, where no batch receives S, must still report S not-received. Further fail-closed cases:
    - S `partial` in batch 1 and absent from batch 2 stays not-received.
    - A failed batch, and a batch with no `_envelope.requiredSubjects`, contribute nothing.
    - A malformed batch still yields `new_findings: null`.
    - A round-gate integration test checks that the gate reads the folded set.

    Output contract: a PARTIAL unbatched result carries `_rerun.command` (including the original `--mode`/`--round`/`--out` options) and `_rerun.neverShown` in the JSON. In both modes, stdout is exactly today's JSON or one-line summary, and the rendering is on stderr.
  - Phase 2: two theme captures with the same `undefinedElements` but different node-key sets on one surface. Before the fix this emits `theme_geometry_drift`; after it, the surface is listed unverifiable and no finding is emitted. Control: identical key sets with a real width difference still emit drift.
  - AIO-5 runs both bound kinds through to the round's summary line, the coverage ledger and the result field the `/cycle` ship card renders (UNMEASURED segment present), against a fully measured control (segment absent).
  - Phase 1 also checks that running the suggested rerun leaves the original `--out` file byte-identical.
  - Phase 3: one unit test per entry. Each asserts the corrected value (`skipped`, no throw, `ran:1`, `readPath`, `{written:false}` with cloud off, a line-count mismatch refused).
  - Phase 4: DB-backed tests through `npm run db:local` only (INC-002). A trigger that suppresses one row makes the result report `partial` or the true count. Per row of the Phase 4 table:
    - a competing terminal transition, where the commit changes between read and write, yields `conflict`;
    - a suppressed row yields `partial`;
    - a null event state stores the pre-state;
    - `primaryRan:false` leaves the final-review rows untouched;
    - a caller-level regression: a normal primary final review through `run-persistence.mjs` passes `primaryRan:true` and persists its findings.

    For `recordBandCalibration`:
    - an older spilled calibration replayed after a newer write leaves the newer row and returns `superseded`;
    - cloud-off and no-repo-identity return `declined`;
    - a zero-row write suppressed by a trigger is an error, not `declined`.

    A transient store failure spills and the drain replays it. The census test fails until the call goes through `durableWrite`. A `declined` receipt is never reported as written.
  - Phase 5: fake producers with stated token counts and a fake price table.
    - A reservation that would cross the cap stops the session before the call with `budget-exhausted`.
    - A call reporting more than its reservation is reconciled and the next call is refused.
    - Missing usage keeps the reservation charged.
    - A retry reserves again.
    - An unpriced model, a missing `max_tokens` and a `cli`-routed call each give `budget-unenforceable`.
    - Caps of `0`, `-1` and `NaN` are refused before any producer is constructed.
  - Phases 6–7: characterisation tests per distinct helper behaviour, written before the move and green after it. A `git grep` per removed definition shows it gone. The global `arch:drift` is reported as partial, because of the 10000-symbol cap.
  - Phase 8: `knip:gate` with a lowered baseline, `requirements:map:check`, and the existing suite.
- Integration: `npm run guards:preflight` per cluster, and CI's full suite on each PR.

## 10. Operational follow-ups (not phases; each needs the named authority)

1. **Close 126 verified debt entries**. These are the 100 fixed, 9 obsolete and 21 duplicates of fixed entries, less 4 judgement calls held back (`469a904e`, `a6621568ad52`, `d2123fea1d8c`, `24e48917`). The closure goes through `node scripts/debt-resolve.mjs <id> --rationale <evidence> --run-id drift-backlog-triage-ces-2026-12-12`. The auto-mode classifier blocked the bulk store removal, so it **waits for Louis's go-ahead**. The ids and their evidence are in the session notes.
2. **Q2: record 8 fixed rows** with `final-review-record-fix --state fixed`, each citing its fixing commit (session notes). This is store-only and waits on the same go-ahead.
3. **Q1 bounded lock pass** (25 rows), by the `standing-queue-burndown.md` §2 method: `lock-with-test` only after reading the test and a negative control.
4. **Upstream**: record dispositions for `50a6a843`, `2c7f5d78` and `cae22af7` when Phases 1–2 land.
5. **Drift instrument cap** (10000 < 11690): clusters and pragma reconciliation are truncated. Raising the cap is a cap change, so it is **Louis's call**.
6. **AIO-reported tooling** (relayed by the coordinator; statically verified 2026-12-12):
   - **AIO-3**, the final gate fails with `TRANSPORT_UNAVAILABLE` on the apim route: not reproducible here. `providers.mjs:118-137` pins `backend:'sdk'` (since dda8bab6, 2026-11-12), so AIO likely has a stale bundle, or the model answered in prose under `tool_choice:'auto'`. Ask AIO for `git log` on its synced `providers.mjs`. The error wording is fixed in Phase 3.
   - **AIO-1**, `arch:refresh` exits 134: the extract child has no heap bound and dep-cruiser cruises the whole tree in one call (`extract.mjs:725-739`). The heap flag and message are in Phase 3. A per-directory cruise is deferred until the peak stage is measured.
   - **AIO-2**, the worktree publish refusal: by design (a branch guard). The message now names the sanctioned path, run on the default branch in the main checkout, and calls the override a deliberate-baseline tool. Done in the quick-fix PR.
   - **AIO-4**, the hook nag: Phase 3. Sync deliberately does not reinstall hooks.
   - **AIO-5**, the adjacency bound as a MEDIUM: Phase 3.
   - **AIO-6**, R4/R5 flicker: by design. Convergence is per round (`convergence.mjs:15-25`), and `medium<=2` already absorbs a one-off MEDIUM. Deferred as documented debt: a finding absent on a byte-identical tree in the next round could count as unconfirmed. That is a convergence-contract change needing its own plan.

## 11. Execution Clustering

- **Cluster A** — Phases 1-1 — fix-gate: yes
  - Coupling: one seam, the final-review result fold and the operator recipe that feeds it. The gate input and its documented remedy must change together.
- **Cluster B** — Phases 2-2 — fix-gate: yes
  - Coupling: the visual-audit theme-pair comparability oracle only, independent of A.
- **Cluster C** — Phases 3-3 — fix-gate: yes
  - Coupling: independent small fixes sharing one audit pass. Each is one function with a colocated test, except AIO-5, whose propagation spans the adjacency report, the summary line and the ship card; the cluster's wiring pass covers that path.
- **Cluster D** — Phases 4-5 — fix-gate: yes
  - Coupling: both make a write or spend boundary report what actually happened: store writers through `durableWrite` registration, and arm-eval spend through one accumulator. They share the "result reflects effect" contract the audit's backend pass checks.
- **Cluster E** — Phases 6-8 — fix-gate: final
  - Coupling: drift and dead-code reduction. All three change which code exists, not what it does. The oracle is the same unchanged suite plus `arch:drift`, `duplicates.mjs` and `knip:gate` re-measured.
- **Final gate**: consolidated final-gate review (`gemini-review.mjs`, batched when the union diff cannot render whole) over the union diff of all clusters.

## Audit trail

- `/audit-plan`, session `audit-plan-1797105809546-39236`, 2026-12-12.
  - **R1**: SIGNIFICANT_GAPS, H5 M3 L1. Accepted 9/9: spend-cap reservation contract, durableWrite routing, batch-fold contract, per-entry store contracts, stdout contract, targeted drift oracle, characterisation tests, uniform disposition, mermaid.
  - **R2**: NEEDS_REVISION, H2 M2. Accepted 4/4: calibration ordering, receipt classification, rerun output path, adjacency coverage propagation.
  - **R3**: NEEDS_REVISION, H2 M2, at the 3-round cap. Accepted 4/4, all implementation-completeness (zero-row disambiguation, ship-card path, rerun quoting and no-clobber, reference classification), folded in. The GPT rounds stopped at the cap.
- **Final gate** (Gemini, `latest-pro`), run `678d8198-e83d-40f6-b1ac-2317f1615b0e`.
  - **Round 1**: CONCERNS, blocked (2 blocking, 2 debt). Phase 5 and Phase 4 file lists lacked the producer, judge and caller modules; AIO-5 and `wx` were underspecified. All four folded in.
  - **Round 2**: APPROVE, `gateDisposition: approve`, 0 blocking, 0 debt.
