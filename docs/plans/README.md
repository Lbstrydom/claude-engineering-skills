# Plans index

> **Generated file — do not edit.** Regenerate with `npm run plans:index`.
> Freshness is enforced by `npm run plans:index:check` in the pre-push `check`.

Plans are indexed by their `Status:` line, **not** by directory. A plan keeps
the same path for its whole lifecycle — moving completed plans into an archive
directory silently broke every inbound reference to them, which is why the
archiver was deleted ([`reference-integrity-gate.md`](./reference-integrity-gate.md)
Cluster C). A path is an identity; status is a fact that changes. This index is
the derived view that makes status navigable without touching identity.

---

## Active

Work that is not finished — `Draft`, `Approved`, or `In Progress`.
This is the list to read when asking "what is in flight?".

| Plan | Status | Notes |
|---|---|---|
| [AGENTS.md kernel shrink, staged (tripwire / pointer / dossier inventory)](./agents-md-kernel-shrink.md) | `In Progress` | stages 1-4 done (the staged shrink pauses here); stage 5 NOT SCHEDULED, pending Louis |
| [The audit admits extensionless git hook scripts](./audit-admits-extensionless-hook-scripts.md) | `Approved` |  |
| [The audit brief condenses the instruction file by section, not by head](./audit-brief-section-coverage.md) | `In Progress` |  |
| [delta verify — an honest, cheap audit of a small commit that lands after a capped audit](./audit-delta-verify.md) | `In Progress` |  |
| [Out-of-diff audit noise — a pre-existing tag (8a) and changed-chunk scoping (1c)](./audit-out-of-diff-noise.md) | `In Progress` | 8a and the 1c mechanism are built (1c is OFF by default); the recall campaign below has not run, so 1c stays… |
| [Audit routing on the Azure work profile — env layering, AUDIT_ROUTE, route line, bundle stamp](./audit-routing-azure-profile.md) | `In Progress` |  |
| [Second-crossing rule for size budgets (census or split, not another raise)](./budget-second-crossing.md) | `Approved` | (Louis, 2026-12-05) — In Progress |
| [CES benchmark — does Claude Code with CES beat Claude Code alone?](./ces-benchmark.md) | `In Progress` | build and free checks asked for by Louis 2026-12-23; no paid run is approved |
| [Remove the diff-triggered checklist; path-scoped rules become the one diff-selected tier](./checklist-removal-path-rules.md) | `Approved` |  |
| [One CI-evidence oracle for fleet landing (approve, serial, ship-batch, rollup)](./ci-evidence-oracle.md) | `Draft` |  |
| [shard the CES full suite across parallel Actions jobs](./ci-full-suite-sharding.md) | `In Progress` |  |
| [consumer-reported fixes, batch of 2026-12-06](./consumer-reports-2026-12-06.md) | `In Progress` | one PR, seven clusters |
| [Coordinator-owned aggregate ship (one ship action per batch)](./coordinator-aggregate-ship.md) | `In Progress` |  |
| [Debt cluster — run/finding store writers and arch snapshots](./debt-cluster-runs-findings-snapshots.md) | `In Progress` |  |
| [Debt section D — legacy production audit and solo-control](./debt-section-d-audit-engine.md) | `In Progress` |  |
| [Drift section A — duplicated test helpers](./drift-a-test-helper-dedup.md) | `In Progress` |  |
| [Drift and Backlog Burndown, 2026-12](./drift-backlog-burndown.md) | `Draft` |  |
| [drift section B (production duplicate clusters and their open debt)](./drift-section-b-prod-duplicates.md) | `Draft` |  |
| [Size floor for `arch:duplicates` and the drift score](./duplicate-min-lines-floor.md) | `In Progress` |  |
| [a repo's own skip list for the duplicate-code check](./duplication-skip-paths.md) | `Approved` | GPT 3 rounds, Gemini 2 rounds; last Gemini finding, `--path` for EOL filters, applied by hand |
| [Duplication wave compares live code, not stored summaries](./duplication-wave-live-matching.md) | `In Progress` |  |
| [Fable 5.2 vs Opus 5.5 on coordinator-grade decisions](./fable-vs-opus-decision-eval.md) | `Approved` |  |
| [The final gate can reach Code: FULL — deleted files, and `/cycle`'s cluster `--base`](./final-gate-full-deletions-and-cluster-base.md) | `In Progress` |  |
| [Fleet claims — base from the real fork point, ancestors never block, appendOnlyGlobs is land-time only](./fleet-claim-stack-ancestry.md) | `In Progress` |  |
| [fleet field feedback, cluster 1 — hydrate circularity and `--help` read-only (consumer feedback 2026-11-21)](./fleet-feedback-cluster1-bugs.md) | `In Progress` | implemented on branch claude/fleet-field-feedback-54e8b7, awaiting audit |
| [fleet feedback cluster 2 — a turn outlives its work, broad claims, stale ready marks](./fleet-feedback-cluster2-claims-turns.md) | `In Progress` | plan audited (3 GPT rounds, Gemini APPROVE), implementing on branch claude/fleet-cluster2-claims-turns |
| [fleet feedback cluster 3 — remote-only `add`, flaky remote reads, abandon cleanup, EOL flips, ignored `--dry-run`](./fleet-feedback-cluster3-land-add-eol.md) | `In Progress` | plan audited (2 GPT rounds + Gemini), implemented on claude/fleet-cluster3-land-add-eol |
| [fleet feedback cluster 4 — a ready mark on a test subset, then a red train (#5)](./fleet-feedback-cluster4-shared-surface.md) | `In Progress` | plan audited (2 GPT rounds + Gemini), implemented on claude/fleet-cluster4-shared-surface |
| [fleet hygiene — detached worktrees in prune, a prune ASK threshold, ghAccount in the PR probe](./fleet-hygiene.md) | `In Progress` |  |
| [`fleet lease run --ci` — a waiting same-host CI job holds back fresh grants from every repo](./fleet-lease-ci-cross-repo-holdback.md) | `In Progress` |  |
| [a same-host CI job declares "CI running" with a marker file, no lease tooling in the CI clone](./fleet-lease-ci-running-marker.md) | `In Progress` |  |
| [`lease status` answers "may I start heavy now?" in one line, and the gate and lease share one host reading](./fleet-lease-one-verdict.md) | `In Progress` |  |
| [`fleet lease run` — re-entry by live token, `--wait 0` never queues, `bad-request` distinct, CI participation](./fleet-lease-run-reentry-and-zero-wait.md) | `In Progress` |  |
| [Fleet machine lease uses the machine — a second load-admitted heavy slot, and reclaiming an idle one](./fleet-lease-two-slots-and-idle-reclaim.md) | `Approved` |  |
| [Model-per-phase in the /fleet coordinator tooling: launch contract plus fail-closed self-checks](./fleet-model-per-phase-launch-contract.md) | `Approved` |  |
| [fleet train id collision within one second (CI flake, run 44940239208)](./fleet-train-id-collision.md) | `In Progress` | implemented on branch claude/fleet-trainid-collision-9f2c, awaiting audit |
| [fleet train landing friction — classified tier failures, kind-aware rerun, guard-only approval, git timeouts, contained branches, reason codes](./fleet-train-landing-friction.md) | `In Progress` |  |
| [fleet — the rest of a work consumer's November run report](./fleet-work-consumer-feedback-nov-2.md) | `In Progress` | implemented on branch `claude/fleet-feedback-batch2`, PR pending |
| [fleet — defects from two work consumers' November feedback](./fleet-work-consumer-feedback-nov.md) | `In Progress` | implemented on branch `claude/nostalgic-nobel-101150`, PR pending |
| [pre-push gate cost, slice 2 — a cheaper branch-push test tier](./gate-cost-slice-2.md) | `In Progress` | stages 0 and 1 built; stage 2 approved and built for CES ONLY by ci-full-suite-actions.md, 2026-10-14; for… |
| [handover names what it skipped, and gives every repo its own time](./handover-names-what-it-skipped.md) | `In Progress` |  |
| [Harness Retro — promote recurring session failures into enforcement](./harness-retro.md) | `In Progress` |  |
| [one edit reader for every hook, in every VS Code chat](./hook-edit-reader.md) | `In Progress` |  |
| [Automatic meta step-back at the audit round cap (plan + code)](./meta-step-back-at-cap.md) | `Approved` |  |
| [Model-eval harness instrument defects (debt 6b2c88f77144)](./model-eval-instrument-defects.md) | `Approved` |  |
| [Own-model P0 — PR-derived work items (chip-launch, fleet-land and audit linkage under today's workflow)](./own-model-pr-derived-work-items.md) | `Draft` |  |
| [Performance checklist, step timings, performance-measurement reference](./performance-checklist-and-step-timings.md) | `In Progress` |  |
| [plans keep a running record; a suppression re-checks its ruling against today's code](./plan-living-record-and-ruling-recheck.md) | `In Progress` |  |
| [Post-cap audit-delta routing (per-repo opt-in)](./post-cap-audit-delta-routing.md) | `Draft` |  |
| [a telemetry path from a consumer whose store CES cannot reach](./private-store-telemetry-path.md) | `Approved` |  |
| [Python readiness fixes (installer, private runtime, venv tools, quick-fix patterns)](./python-readiness-fixes.md) | `In Progress` |  |
| [render-mermaid must not overwrite a tracked architecture map](./render-mermaid-tracked-output-guard.md) | `Draft` |  |
| [Seeded-defect benchmark — pilot-first eval of record for the `/audit-code` loop](./seeded-defect-benchmark.md) | `Draft` |  |
| [Name why a ship-batch member is BEHIND (`behind-own-batch` vs `behind-base`)](./ship-batch-behind-own-batch.md) | `In Progress` |  |
| [Ship-batch per-member outcomes, and rollup landing (PR B)](./ship-batch-member-outcomes.md) | `In Progress` |  |
| [A transactional commit boundary for `ship-commit`](./ship-commit-transaction.md) | `Draft` | not started; trigger-gated; Phase 1 answered in §2.1 and the cost widened |
| [Ship record catch-up — /ship's RECORD half without its PUSH/MERGE authority](./ship-record-catchup.md) | `In Progress` |  |
| [Ship trains — batched, impact-based `/ship --train`](./ship-trains.md) | `Approved` |  |
| [Spine restructure of the 13 oversized skills + a hard SKILL.md cap](./skill-spine-restructure.md) | `Approved` |  |
| [make the 18 skills work for people who only have VS Code](./skills-on-vscode.md) | `Approved` | Louis said yes to all five fixes in this order (2026-12-30, relayed by the coordinator session) |
| [a reversible trial of slim Claude instructions and a shorter Gemini review input](./slim-instructions-trial.md) | `Draft` | (audited 2026-12-17, updated the same day after the longer tests; planning only). Louis answered §10 on… |
| [Solo-control hardening — pre-existing defects PR #413's audit found but did not touch](./solo-control-hardening.md) | `In Progress` | fixes implemented; audit and merge pending |
| [Solo-control / model-eval leads — triage and fixes (2026-11-22)](./solo-control-leads-2026-11-22.md) | `In Progress` | fixes implemented; audit and merge pending |
| [Solo-control external findings keyed by audit unit (debt e2500821a9ba)](./solo-control-unit-rekey.md) | `Draft` |  |
| [Standing Queue Burndown — the three gates that fire on every ship](./standing-queue-burndown.md) | `In Progress` | Q3 RE-ADOPTED 2026-09-04; its own stated revisit condition (§4) is now met on both halves, so this plan… |
| [Store writers — audit-population identity + optional repo scoping](./store-writer-repo-scoping-and-full-identity.md) | `Draft` |  |
| [Strip AI co-author lines from commits](./strip-ai-coauthor-lines.md) | `In Progress` |  |
| [structured line anchors on audit findings, so the T2 `reopenRate` signal becomes measurable](./structured-finding-lines.md) | `In Progress` | plan audited 2026-11-23 (3 GPT rounds, Gemini APPROVE); implementation autonomous, no push, no PR |
| [the base-lag restore must not manufacture a divergence](./sync-refused-manifest-base.md) | `Approved` |  |
| [sync-to-repos debt cluster (16 still-present defects)](./sync-to-repos-debt-cluster.md) | `Approved` |  |
| [Telemetry linkage as a structural contract](./telemetry-linkage-structural.md) | `In Progress` |  |
| [Test-Helper Consolidation + Duplication Ratchet](./test-helper-consolidation.md) | `In Progress` |  |
| [make `npm test` hang-proof (a per-test stall limit and an idle watchdog)](./test-runner-hang-guard.md) | `In Progress` | implemented and audited on branch claude/wonderful-vaughan-7cdb0c; PR open, merge pending |
| [Three small changes to the skill instructions](./three-small-instruction-changes.md) | `Draft` | planning only; Louis decides on the build |
| [`upstream fix|wont-fix` lands its ledger entry through a PR, never in a working copy](./upstream-disposition-pr-landing.md) | `Draft` |  |
| [Verification lessons — no retry-to-green, gates judged from main, step-back, diff-triggered checklist](./verification-lessons.md) | `Approved` | Phase 5 checklist pilot retired 2026-12-14: FAIL re-score, checks max 18 vs 12, #693 |
| [visual-audit — fix the six wine-cellar-app upstream reports (determinism, gate output, provenance, reach, pinning)](./visual-audit-wine-reports-2026-12.md) | `Draft` |  |
| [VS Code compatibility — host facts, MCP, hook portability, fleet on VS Code](./vscode-compatibility.md) | `In Progress` | Clusters A-E landed (#478-#486); Tier 2 closed by `docs/plans/hook-edit-reader.md`… |
| [make the bundle work for people who only have VS Code](./vscode-only-users.md) | `In Progress` | PR 1 (hooks) built; PR 2 (handover) and PR 3 (coordinator pulse) to follow |
| [refuse an unhydrated worktree at pre-push, in milliseconds, with the exact remedy](./worktree-hydration-preflight.md) | `In Progress` |  |

## Parked

Consciously shelved — not abandoned, not superseded, and not in flight.
Deliberately listed SEPARATELY from Active: parked work should not be
chased for progress, but filing it as terminal would lose that it can
resume. Read this list when asking "what did we decide to defer?".

| Plan | Status | Notes |
|---|---|---|
| [Score the final-review gate on the claims it already makes](./final-review-self-scoring-gate.md) | `Parked` | NO-GO, closed 2026-09-07. The §5 assumption was measured and does not hold; Features A/B/C are not built.… |
| [Own-model full capture — every audit call, every finding, every chip trajectory, from day one](./own-model-full-capture.md) | `Parked` |  |

## Superseded / abandoned

Decided against, replaced, or overtaken — these did **not** ship as written.
Listed openly (not collapsed) because "why did we not do this?" is asked far
more often than "how did this ship?", and the answer is usually here.

| Plan | Notes |
|---|---|
| [Phase G.2 — SQLite + Postgres Adapters + Shared Conformance](./phase-g2-sqlite-postgres-adapters.md) | 2026-05-23 update — the Postgres half shipped via the later `postgres-parity.md` plan: `scripts/lib/db/` is… |
| [Phase G.3 — GitHub Adapter (Branch + Issues)](./phase-g3-github-adapter.md) | 2026-05-23 update — NOT shipped. Project committed to a single-backend (Postgres) architecture via… |
| [Proposal: Theme-parity contrast **delta** — catch "color that didn't adapt to dark mode"](./theme-parity-contrast-delta.md) | (historical brainstorm note — not a live to-do). The smallest grounded slice was planned, built, and shipped… |

## Complete

Shipped. Kept in place so every inbound reference — including the ones in
source comments that no docs linter sees — stays valid.

<details>
<summary>Show all completed plans</summary>

| Plan | Status | Notes |
|---|---|---|
| [Accepted Technical Debt Table — Mechanical Revisit-Trigger Verification (V1)](./accepted-debt-table-verification.md) | `Complete` |  |
| [Adaptive context "blast radius" + deterministic finding-verification gate](./adaptive-context-blast-radius.md) | `Complete` |  |
| [Adaptive Learning — Phase 1 (Foundation + Auto-Deferral + Weekly Review)](./adaptive-learning-phase-1-foundation.md) | `Complete` | shipped as commit `0bde3ab` on 2026-05-08; schema migration applied 2026-05-09 |
| [Adaptive Learning — Phase 2 (Live Quickfix Learner)](./adaptive-learning-phase-2-quickfix.md) | `Complete` | shipped as commit `cf9a89b` on 2026-05-08 |
| [Adaptive Learning — Phase 3 (Replay Framework + Remaining Telemetry)](./adaptive-learning-phase-3-replay.md) | `Complete` | shipped as commit `e40a40e` on 2026-05-08 |
| [Adaptive Learning Expansion v1](./adaptive-learning-v1.md) | `Complete` | (v1) — all 3 phases shipped (commits 0bde3ab, cf9a89b, e40a40e), schema migration applied to Supabase… |
| [Containment-Adjacency Check — a mechanical wave that asks "what else is in this branch?"](./adjacency-check-containment.md) | `Complete` | all three clusters implemented, tested and gated (`/cycle --autonomous`, 2026-07-17). The §11 prerequisite… |
| [Adoption fit check — doctor measures, then recommends fleet + gate settings](./adoption-fit-check.md) | `Complete` |  |
| [The five aged-out acceptances that are real, still live, and no longer surfaced](./aged-out-acceptance-remainder.md) | `Complete` | §3 (`b091a8ab`) and §4 (`e3da8d42`) shipped 2026-09-14, each had a concrete fix shape already and went… |
| [Agent-context prompting best practice + lean always-loaded context](./agent-context-prompting-best-practice.md) | `Complete` |  |
| [AGENTS.md instruction ablation — which always-loaded rules does the model already follow?](./agents-md-instruction-ablation.md) | `Complete` | closed 2026-12-10, no cut justified… |
| [AI Context Sync — Reconcile Drift, Detect Drift, Copilot Slash-Command Parity](./ai-context-sync.md) | `Complete` | all 6 phases shipped 2026-04-26 / 2026-04-27 |
| [allowTiered — per-call execution gate for tiered pipeline / shadow](./allow-tiered-callsite-gate.md) | `Complete` | audited (`/audit-code`, 1 GPT round + Gemini APPROVE, 0 new findings), shipped, verified via direct repro +… |
| [Anthropic Backend Routing (Agent SDK credit prep)](./anthropic-backend-routing.md) | `Complete` | implemented + audited (R1→R3 + Gemini) |
| [the cli backend must refuse a call it cannot faithfully serve](./anthropic-cli-faithfulness-routing.md) | `Complete` | implemented 2026-11-14, then reshaped from route-or-throw to THROW AND PIN on Louis's decision (§3.2a).… |
| [Arch-Memory & Audit-Pipeline Observability Hardening (13-item punch list)](./arch-audit-pipeline-observability-hardening.md) | `Complete` | all 13 items implemented + tested (74 new/updated tests across 8 test files), audit-code Gemini-gate-clear… |
| [Architectural-Drift Duplication Cleanup — Consolidate Real Dupes + Exclusion Mechanism](./arch-drift-duplication-cleanup.md) | `Complete` | implemented… |
| [The drift report says how far the active index trails the default branch](./arch-index-freshness.md) | `Complete` | shipped in #195 (status reconciled against merged PRs 2026-10-25) |
| [Architecture-Intent PR-B — Python & Java Adapters](./arch-intent-pr-b-python-java-adapters.md) | `Complete` | implemented + audited via /cycle; /audit-code → Gemini APPROVE 2026-05-15; see audit summary at… |
| [Architecture-Intent PR-C — Postgres Adapter](./arch-intent-pr-c-postgres-adapter.md) | `Complete` | implemented + audited via /cycle; /audit-code 2 GPT + 2 Gemini rounds 2026-05-15, all findings fixed, Gemini… |
| [Arch-Memory Consultation — Close the Query/Index Asymmetry](./arch-memory-band-recalibration.md) | `Complete` |  |
| [Arch-Memory Planning Anchor](./arch-memory-planning-anchor.md) | `Complete` | shipped — `/plan` Phase 0.5 "Architectural-memory Neighbourhood" + `/audit-code` Phase 0.5… |
| [arch refresh cruise OOM + drift reports UNMEASURED](./arch-refresh-cruise-oom-drift-unmeasured.md) | `Complete` |  |
| [Architectural Memory — Backend](./architectural-memory-backend.md) | `Complete` | shipped — `scripts/symbol-index/{refresh,extract,summarise,embed,render-mermaid,drift,duplicates,prune}.mjs`… |
| [Architectural Memory — Human-Facing Surfaces](./architectural-memory-frontend.md) | `Complete` | shipped — `Neighbourhood considered` callout fires in `/plan` Phase 0.5 + `/audit-code` Phase 0.5;… |
| [Architectural Memory](./architectural-memory.md) | `Complete` | shipped — master plan; 6 tables live… |
| [Architecture-Intent Framework + JS Adapter (PR-A of 3)](./architecture-intent-framework.md) | `Complete` | all 3 PRs shipped… |
| [Triage: the eight `archive/worktree-agent-*` tags (2026-10-11)](./archive-tag-triage-2026-10-11.md) | `Complete` | shipped in #228 (doc only; landing or dropping the archive tags is Louis's call)… |
| [Unified arm-evaluation framework (blinded Claude-judge, human-anchored)](./arm-eval-framework.md) | `Complete` | built 2026-07-02 via `/cycle code --autonomous` (2 clusters). Audit-plan converged… |
| [Adopt `atomicWriteFileSync`/`retrySync` at the 9 Remaining Raw-`renameSync` Sites](./atomic-write-adoption-remaining-sites.md) | `Complete` | audit-plan gate: Gemini APPROVE round 4; audit-code gate: Gemini APPROVE round 2, 2 GPT rounds |
| [Audit-Backlog-Triage Hardening (7-item punch list)](./audit-backlog-triage-hardening.md) | `Complete` | all 7 items implemented + tested (50+ new/updated tests), audit-code Gemini-gate-clear… |
| [Plan — audit-clean.mjs traversal safety](./audit-cleanup-traversal-safety.md) | `Complete` |  |
| [Duplication Audit Wave for /audit-code](./audit-code-duplication-wave.md) | `Complete` | shipped as commit `138dec8` (2026-07-14). Implemented via `/cycle --autonomous`… |
| [Audit convergence metrics (item 8d)](./audit-convergence-metrics.md) | `Complete` | plan-audit 2 rounds, code-audit 3 rounds + Gemini final review APPROVE (2026-11-12) |
| [Audit depth set by risk — a light code audit for low-risk diffs](./audit-depth-by-risk.md) | `Complete` |  |
| [Audit-Effectiveness Experiment — cheap credible traction on "what's the cost-effective, high-quality code-audit setup"](./audit-effectiveness-experiment.md) | `Complete` | every §12.6 CLI this plan specifies was built… |
| [Audit read windows that cover the change (upstream 58f4e3a5)](./audit-hunk-window-coverage.md) | `Complete` |  |
| [Audit-Loop Reliability & Intelligence Improvements](./audit-loop-improvements.md) | `Complete` | shipped — reliability + intelligence improvements landed across `scripts/openai-audit.mjs`… |
| [Split `/audit-loop` into `/audit-plan` + `/audit-code`](./audit-loop-skill-split.md) | `Complete` | all 6 phases shipped 2026-04-27 |
| [Claude Audit Loop v1.0](./audit-loop-v1.md) | `Complete` |  |
| [Audit Orchestrator Hardening](./audit-orchestrator-hardening.md) | `Complete` | implemented (9 phases, 5 clusters), audit-code gate-clear (2 rounds, 6 genuine bugs fixed), covered by the… |
| [An audit render cut never reads as damage in the file](./audit-render-cut-markers.md) | `Complete` | implemented 2026-11-28; code audit converged (R2 PASS); final gate in §9 |
| [Enforced audit round cap + structural-or-stop card](./audit-round-cap-structural-or-stop.md) | `Complete` | shipped in #292, #293 (status reconciled against merged PRs 2026-10-25) |
| [Audit-store write durability and failure contract](./audit-store-write-durability.md) | `Complete` | all 6 phases shipped; the final gate ran twice over the union diff… |
| [Correct audit-target identity readers off `commit_sha` onto `audited_sha`/`audited_tree`](./audit-target-identity-commit-sha-correction.md) | `Complete` |  |
| [Audit telemetry capture — make dispute and model-quality questions plain queries](./audit-telemetry-capture.md) | `Complete` | shipped in #317 (4d66a87d). Open: confirm the capture-v1 migration reached the storyline Azure store… |
| [Plan — Consumer-side audit-tool staleness check (Option A)](./audit-tool-staleness-check.md) | `Complete` | shipped 2026-05-13 as commit bc537f0. |
| [Audit-Transcript Durability Across Worktree Teardown](./audit-transcript-durability.md) | `Complete` | mirror-at-write + filesystem sweep backstop shipped with `tests/audit-transcript-durability.test.mjs`… |
| [Audit honesty — unadmitted changed files, and the bundle's own generated stores](./audit-unadmitted-files.md) | `Complete` | shipped in #258, #259, #261 (status reconciled against merged PRs 2026-10-25) |
| [A route-less audit wave reports itself SKIPPED, never as 0 findings](./audit-wave-skipped-reporting.md) | `Complete` |  |
| [Auditor Controls Execution Wiring](./auditor-controls-execution-wiring.md) | `Complete` | implemented and shipped… |
| [Azure Embedding-Deployment Discovery + Provenance Truth](./azure-embed-deployment-discovery.md) | `Complete` | (2026-07-17) — all 3 clusters implemented + audited; consolidated Gemini gate APPROVE (0 findings);… |
| [Azure AI Foundry Work Profile](./azure-work-profile.md) | `Complete` |  |
| [Backlog and Drift Reduction — make the private ledger durable, the instruments honest, and the queues owned](./backlog-and-drift-reduction.md) | `Complete` | all 14 phases implemented 2026-09-04 in one session. The headline outcome is not a gate: 37 tech-debt… |
| [Backlog-tooling honesty — telemetry parity, reachable credit queue, shared work-unit grouping, non-vacuous scans, cwd-independent locks](./backlog-tooling-honesty.md) | `Complete` |  |
| [Backlog triage + arch drift — 2026-10-25](./backlog-triage-2026-10-25.md) | `Complete` |  |
| [/brainstorm Skill + Architecture-Map Discoverability + VS Code Mermaid](./brainstorm-and-arch-discoverability.md) | `Complete` | shipped — `/brainstorm` skill + `scripts/brainstorm-round.mjs` + 7 modules under `scripts/lib/brainstorm/`… |
| [`/brainstorm --with-arch` — codebase architecture context for external LLMs](./brainstorm-arch-context.md) | `Complete` |  |
| [/brainstorm artifact-send honesty + gemini-review bandit arm registration](./brainstorm-artifact-honesty-and-gemini-bandit-arm.md) | `Complete` | implemented 2026-11-28 in one PR (merge by the coordinator) |
| [Brainstorm-skill upgrades + Quick-fix detection (v1)](./brainstorm-quickfix-v1.md) | `Complete` | shipped — both halves: `/brainstorm` enhancements (see brainstorm-and-arch-discoverability) + quick-fix… |
| [Second-crossing gate — "adopted elsewhere" declaration](./budget-crossing-adopted-elsewhere.md) | `Complete` |  |
| [Campaign Arm-State and Snapshot-Identity Integrity](./campaign-arm-state-and-identity-integrity.md) | `Complete` | implemented via `/cycle --autonomous` (3 clusters, each audited to convergence), consolidated Gemini gate… |
| [CES full suite on GitHub Actions, light local pre-push](./ci-full-suite-actions.md) | `Complete` |  |
| [CLI contract hardening — strict boolean flags, emit ordering, replay CLI honesty](./cli-contract-hardening-flags-emit-replay.md) | `Complete` | plan audited: GPT 2 rounds NEEDS_REVISION to READY_TO_IMPLEMENT; Gemini plan gate APPROVE, round 1 |
| [migrate every CLI entry guard to `isInvokedAsScript`](./cli-entry-guard-migration.md) | `Complete` | shipped in #236 (status reconciled against merged PRs 2026-10-25) |
| [Wire the Cloud FP-Pattern Read Loop into Audit Suppression](./cloud-fp-suppression-read-loop.md) | `Complete` | implemented + audited. Plan audit: 5 GPT + 2 Gemini rounds. Code audit: 5 GPT rounds + 1 deliberation + 3… |
| [Comparison-Tooling Consolidation](./comparison-tooling-consolidation.md) | `Complete` | all clusters (A/A′, B, C, D) implemented, individually audited to convergence, and the mandatory… |
| [Concern identity for re-raise suppression, and a one-week observation window](./concern-identity-suppression.md) | `Complete` | readout done 2026-09-29 (§3.1): hard-suppress fires, no tuning |
| [Consumer corpus honesty — the index, the round, and the ownership seam](./consumer-corpus-and-honesty-2026-09-04.md) | `Complete` | implemented and audited. GPT `/audit-code` ×5 rounds (H:6→2→3→3→4), 27 findings accepted and fixed, 49… |
| [Bound and adjudicate the consumer dependency install](./consumer-dep-install-bounding.md) | `Complete` | implemented, verified, and audited 2026-09-04; `/audit-code` 6 rounds + Gemini APPROVE |
| [Harden consumer deployment — prevent silent local-patching of synced tooling](./consumer-deployment-hardening.md) | `Complete` | all three phases built, tested, and deployed (the "Draft" label was stale). Phase 1 banner:… |
| [Consumer friction doctor + upstream-report ratchet](./consumer-friction-doctor.md) | `Complete` | audited 3 GPT plan rounds (18/18 findings accepted) + 2 Gemini plan rounds (4/4 addressed); implemented via… |
| [Harden the consumer `skills:hydrate` step — a tracked, tested bootstrap](./consumer-hydrate-bootstrap-hardening.md) | `Complete` | implemented and audited (GPT 6 rounds, Gemini APPROVE); PR open |
| [Consumer merge train (`ci-merge --train`)](./consumer-merge-train.md) | `Complete` | #597, host-busy follow-up #602 |
| [Degradation Disclosure — Debate Skip + Audit Prerequisite Ladder](./consumer-report-degradation-disclosure.md) | `Complete` | both changes shipped (`c2f9f068` brainstorm, `30445802` audit family) and audited over 6 GPT rounds plus the… |
| [Consumer sync durability — making deliberate divergence survive](./consumer-sync-durability.md) | `Complete` | 2026-08-29 |
| [Four consumer-sync operator-UX fixes (wine coordinator report, 2026-11-15)](./consumer-sync-operator-ux-fixes.md) | `Complete` | audit-code: 6 GPT rounds (cap reached, structural card 0 structural / 30 polish), Gemini final gate APPROVE… |
| [Audit Context Brief Generator](./context-brief.md) | `Complete` | shipped — `scripts/lib/context.mjs`… |
| [VS Code GitHub Copilot compatibility audit + fixes](./copilot-compat-audit.md) | `Complete` | audited + fixed 2026-07-21 (one Gemini-caught regression resolved; pre-existing sync debt deferred). |
| [Copilot consumer feedback, item 4: required-subject coverage, a final-review provenance fact, and hash-bound test evidence](./copilot-feedback-item4.md) | `Complete` | shipped in #271 (plan), A #275, B #277, C #278 (status reconciled against merged PRs 2026-10-25) |
| [Cross-Agent Delivery Parity](./cross-agent-delivery-parity.md) | `Complete` |  |
| [Cross-Host Parity v2 — Skills Correct on VS Code Copilot](./cross-host-parity-v2.md) | `Complete` | (cross-host unverified) — E1–E6 in §9 are NOT yet run; see Copilot acceptance below |
| [Cross-Model Finding Matching](./cross-model-finding-matching.md) | `Complete` | implemented + audited |
| [cross-skill.mjs CLI integrity remediation](./cross-skill-cli-integrity.md) | `Complete` | closed 2026-08-17. All 21 fixes landed (`8f582e80`) + Gemini gate APPROVE. It stayed `In Progress` because… |
| [cross-skill CLI — declarative command registry](./cross-skill-command-registry.md) | `Complete` | shipped 2026-08-12 across six clusters… |
| [/cycle's per-cluster audit must name the flag that actually scopes](./cycle-cluster-audit-scope.md) | `Complete` |  |
| [Read-only Audit-Run Findings Viewer (dashboard module)](./dashboard-audit-run-viewer.md) | `Complete` | implemented + audited — see Implementation Log |
| [The dashboard's debt queue treats "no local cache" as an expected absence](./dashboard-debt-sandbox-absence.md) | `Complete` | shipped in #194 (status reconciled against merged PRs 2026-10-25) |
| [Dashboard Home summary — what changed, is it healthy, what needs me](./dashboard-home-summary.md) | `Complete` |  |
| [Dashboard "Purpose" view — v2 (coverage, reverse-link, live health)](./dashboard-purpose-view-v2.md) | `Complete` |  |
| [Dashboard "Purpose" view — v3 (per-domain health + outcome×domain matrix)](./dashboard-purpose-view-v3.md) | `Complete` |  |
| [Dashboard "Purpose" view — outcome/requirement map](./dashboard-purpose-view.md) | `Complete` | v1 shipped — `purpose.mjs` renders the Purpose tab; extended by `dashboard-purpose-view-v2.md` + `-v3.md`,… |
| [Resolve the `dashboard → scripts` layering edge (skills-help extraction)](./dashboard-skills-index-layering.md) | `Complete` |  |
| [Dashboard UX — category/workflow clusters, new-user orientation, tiered-shadow panel](./dashboard-ux-clusters-and-shadow-panel.md) | `Complete` |  |
| [Dead-Code Detection — Phase 1 (Orphan-Introduced Check)](./dead-code-phase-1-orphan-introduced.md) | `Complete` |  |
| [Debt Burndown — Workstreams A–E (master)](./debt-burndown-workstreams.md) | `Complete` | (2026-07-19) — all workstreams closed and traced against the code, not against their labels. WS-D and… |
| [Debt-Ledger Merge-Safety — CI Gate + Serialization Hardening](./debt-ledger-merge-safety.md) | `Complete` | Plan audit: GPT converged after 4 rounds, Gemini APPROVE round 1. Implementation: Cluster A (CI-gate)… |
| [Tech-Debt Ledger — One File Per Entry (merge conflict-free by construction)](./debt-ledger-per-entry-files.md) | `Complete` | shipped in #247 (disposition #251) (status reconciled against merged PRs 2026-10-25) |
| [Enforce the debt ledger's persisted-record contract (§2 of aged-out-acceptance-remainder.md)](./debt-ledger-persisted-record-contract.md) | `Complete` | shipped in #108 (bea0b270, merged 2026-09-15), Fixes A–D… |
| [The debt reporting CLIs read the private store, not the local cache](./debt-readers-ask-store.md) | `Complete` | shipped in #193 (status reconciled against merged PRs 2026-10-25) |
| [Determinism Follow-ups — Model-Independent Outcome Capture + Deterministic ux-lock Runners](./determinism-follow-ups.md) | `Complete` | both workstreams implemented, audited, and shipped via autonomous `/cycle` (2026-06-22). WS1… |
| [Deterministic `/audit-code` outcome capture for rounds 1..N-1 (orchestrator-only)](./deterministic-outcome-capture.md) | `Complete` | shipped 2026-06-29. Audit trail: v1 hook+queue design REJECTED by Gemini… |
| [Device-profile emulation for persona-driven + structural browser tests](./device-profile-emulation.md) | `Complete` | implemented in this repo; shareable brief for porting elsewhere |
| [Discovery-Portfolio Secret-Redaction Gap](./discovery-portfolio-secret-redaction.md) | `Complete` | implemented, `/audit-code` converged over 5 rounds… |
| [Dismissed-FP Reopen Policy (split `dismissed` from `fixed`)](./dismissed-fp-reopen-policy.md) | `Complete` | (closed 2026-07-22) — this plan's committed scope was Phase 1 only, which shipped and cleared the Gemini… |
| [Dogfooding Ergonomics v1](./dogfooding-ergonomics-v1.md) | `Complete` | shipped 2026-05-09; archive auto-moves this file via `/ship` Step 5.5 |
| [Domain-Map Reconciliation (architecture-intent backlog)](./domain-map-reconciliation.md) | `Complete` | Phases A/B (`f94371c`) + C (`144be83`, `500f3aa`), 2026-07-17. Gemini final gate: APPROVE. |
| [`arch:drift` turns red on new copies, not on a score](./drift-new-copies-rule.md) | `Complete` |  |
| [The drift signal must be falsifiable from CI](./drift-signal-attribution-2026-09-04.md) | `Complete` | implemented and audited. `/audit-code` ×7 rounds (H:2→2→2→0→1→2→0), 25 findings ruled, 0 unadjudicated: 17… |
| [Egress secret coverage — the two layers are not independent](./egress-secret-coverage-gap.md) | `Complete` | option B implemented 2026-07-19; §4e records a correction to §1 |
| [Event-Wiring Symmetry Check](./event-wiring-symmetry.md) | `Complete` |  |
| [Evidence-Anchor Path Contract — stop Stage 0 discarding valid findings as fabricated](./evidence-anchor-path-contract.md) | `Complete` | both clusters shipped + gate-clear (consolidated Gemini APPROVE). One residual, declared not hidden: §9… |
| [Plan-Declared Execution Clustering Across the Skill Chain](./execution-clustering-skill-chain.md) | `Complete` |  |
| [Idle-timeout the extract subprocess (stop the coverage-sized SIGKILL truncating symbol extraction)](./extract-idle-timeout.md) | `Complete` |  |
| [Field-Reported /plan → /audit-plan Defects](./field-report-audit-plan-defects.md) | `Complete` | shipped in `cd862249`, `3a9dde1d`, `49bef636`; this document is the retrospective spec the code audit grades… |
| [File-Coverage Contract + First-Class C# Support](./file-coverage-contract-and-csharp.md) | `Complete` | implemented, audited in three clusters and shipped; five independent follow-ups are listed in the audit trail |
| [Background-safe & provider-agnostic final-review gate](./final-review-background-safe-provider-agnostic.md) | `Complete` |  |
| [Close the final-review credit loop + admit a cheap shadow](./final-review-credit-and-cheap-shadow.md) | `Complete` |  |
| [Final-review credit — a ruling is a ruling on either axis, and a re-run must not erase it](./final-review-credit-projection.md) | `Complete` |  |
| [Final-review debt suppression — make the dead stage live, and make it correct](./final-review-debt-suppression-revival.md) | `Complete` |  |
| [Hunk windows for the final-review envelope and the tiered discovery read](./final-review-hunk-windows.md) | `Complete` |  |
| [Final-review reliability (backlog-triage cluster D)](./final-review-reliability-cluster-d.md) | `Complete` |  |
| [Reduced-Scope Second Final Reviewer + 4-Arm Cost/Yield Campaign](./final-review-scoped-second-reviewer.md) | `Complete` | Clusters A–C implemented via `/cycle --autonomous`, consolidated Gemini gate APPROVE in 2 rounds (§10b),… |
| [Final-Review Shadow Bake-Off (marginal-value re-test)](./final-review-shadow-bakeoff.md) | `Complete` | VERDICT: KEEP opus (SELECT opus, the incumbent; no challenger cleared the relative floor). N reached 12/12… |
| [Shadow Final-Review Reviewer (A/B test final-gate effectiveness)](./final-review-shadow-reviewer.md) | `Complete` | verified built; status corrected from Approved during archive triage 2026-06-27 |
| [/fleet — idle-branch hiding and hot files (capstone consumer feedback)](./fleet-capstone-feedback.md) | `Complete` |  |
| [Fleet chips & merge friction — conflict-free generated files, a standard chip preamble with a coded ship check, one recorded CI-flake re-run, and a harder handover](./fleet-chips-and-merge-friction.md) | `Complete` | shipped in #256, #263, #264, #266, #267 (status reconciled against merged PRs 2026-10-25) |
| [/fleet — session-only verbs stop diffing every untracked branch](./fleet-claim-analysis-scope.md) | `Complete` |  |
| [/fleet — status truth, a coordination channel, and real landing (wine + storyline feedback)](./fleet-consumer-feedback-oct.md) | `Complete` | shipped in #173 (ead39e7d), #174 (842d8dbe), #175 (f689caca), #176 (aa7699a0), #178 (5884285b) |
| [fleet handover — structured wind-down, coordinator context, and three probe fixes](./fleet-handover-winddown.md) | `Complete` | shipped in #281, #282, #283 (status reconciled against merged PRs 2026-10-25) |
| [fleet handover — move coordination to another Claude Code account on this machine](./fleet-handover.md) | `Complete` |  |
| [a load-aware machine lease — measure the real host before granting heavy work](./fleet-lease-host-load-aware.md) | `Complete` | #600; installing the WSL host-load publisher is an operator step, §2.4 |
| [An in-turn lease grant ends with the turn while another repo waits](./fleet-lease-in-turn-cap.md) | `Complete` | shipped in #290 (status reconciled against merged PRs 2026-10-25) |
| [fleet lease — orphaned `lease run` waiters, and a train ahead of a targeted run](./fleet-lease-orphan-waiters-and-priority.md) | `Complete` |  |
| [fleet lease — announce race, transition journal, turns, gaps, sync:pr on the lease](./fleet-lease-turns-and-journal.md) | `Complete` | shipped in #252, #253, #257, #265 (status reconciled against merged PRs 2026-10-25) |
| [fleet machine-wide lease (`fleet lease`)](./fleet-machine-lease.md) | `Complete` |  |
| [/fleet — coordinating several concurrent AI coding sessions](./fleet-multi-session-coordination.md) | `Complete` |  |
| [fleet findings intake queue (`fleet propose`)](./fleet-proposals-queue.md) | `Complete` |  |
| [fleet prune evidence reaches a person (upstream 56773c7c)](./fleet-prune-surfacing.md) | `Complete` | shipped in #235 (status reconciled against merged PRs 2026-10-25) |
| [/fleet — four fixes from the storyline consumer's first real use](./fleet-storyline-feedback.md) | `Complete` |  |
| [/fleet — supervisors end promptly and reap what an exited hook/tier left behind](./fleet-supervisor-lifecycle.md) | `Complete` |  |
| [/fleet telemetry — measure performance and find weaknesses, sustainably](./fleet-telemetry.md) | `Complete` |  |
| [fleet — catch abandoned worktree work regularly, and remove account-switch friction](./fleet-unclaimed-work-and-switch-friction.md) | `Complete` | shipped in #198, #199 (plan), #216 (status reconciled against merged PRs 2026-10-25) |
| [Friction-Feedback Loop (recurrence-aware quality signal)](./friction-feedback-loop.md) | `Complete` | built Clusters A–C 2026-06-28; `/audit-code` R1 found 8 genuine in-scope bugs — all fixed; consolidated… |
| [Friction Log + Weekly Digest Surface (v1)](./friction-log-and-digest-v1.md) | `Complete` | shipped 2026-05-09; schema applied to live Supabase; auto-archived via `/ship` Step 5.5 |
| [Gate-contract authoring — bind the surveyed gates, ratchet the rest](./gate-contract-authoring.md) | `Complete` |  |
| [Gate inventory — the 13 uncontracted skills](./gate-contract-expansion-inventory.md) | `Complete` | status corrected 2026-07-22 (was stale at `In Progress`). Every candidate across all 13 skills has a… |
| [Gate-contract expansion — bind stated gates to enforcers](./gate-contract-expansion.md) | `Complete` | status corrected 2026-07-22 (was stale at `Draft`). All phases shipped across `0f0e2b2`→`5d04a35`: Phase 1… |
| [pre-push gate cost, slice 1 — make per-file cost visible, add `test:preflight`](./gate-cost-slice-1.md) | `Complete` | PR #212 open; merge pending |
| [Gate-honesty defects confirmed by blind adjudication](./gate-honesty-adjudicated-defects.md) | `Complete` |  |
| [An honest `AI-Gate` value for an audited-then-remediated ship](./gate-taxonomy-remediated-ships.md) | `Complete` |  |
| [Gemini 3.1 Pro Final Reviewer](./gemini-final-reviewer.md) | `Complete` |  |
| [Gemini-gate scope-error fix](./gemini-gate-scope-fix.md) | `Complete` | applied 2026-05-11 |
| [Decompose `gemini-review.mjs`](./gemini-review-decomposition.md) | `Complete` | shipped 2026-09-16 directly on main: Cluster A f5441cad, Cluster B 72c7b0ba, Cluster C 446a755b, size… |
| [Close the GIT_DIR/GIT_WORK_TREE Env-Leak Class (full blast radius)](./git-env-leak-sustainability.md) | `Complete` |  |
| [God-module and layering debt — two problems, two answers](./god-module-and-layering-debt.md) | `Complete` | all three clusters shipped 2026-08-13. Cluster 1 (Phases 0–3): 14 layering violations → 0, now gated at… |
| [Closing the Green-but-Unrealized Gap](./green-but-unrealized.md) | `Complete` | implemented 2026-08-01; both clusters shipped, consolidated Gemini gate APPROVE — see Implementation Log.… |
| [Closing the "GREEN ≠ REALIZED" gap](./green-not-realized.md) | `Complete` | all three clusters shipped (2026-06-28). A: efficacy-lints (AST, Gemini APPROVE). B: runtime-truth audit… |
| [Hook fidelity and the v15 field gaps (cluster C, hook v16)](./hook-fidelity-and-v15-field-gaps.md) | `Complete` | shipped as hook v16 in #309 (05edb337). |
| [Consumer pre-push hook v13 — v12's first day in the field](./hook-v13-field-fixes.md) | `Complete` | shipped in #289 (status reconciled against merged PRs 2026-10-25) |
| [Consumer pre-push hook v14 — keep the audit's report](./hook-v14-keep-audit-report.md) | `Complete` | shipped in #291 (status reconciled against merged PRs 2026-10-25) |
| [Incremental refresh must propagate an ownership-rule change](./incremental-refresh-ownership-propagation.md) | `Complete` | shipped in d0284929 (Phase 1), ce497f61 (Phase 2); Phase 3 upstream close not verified… |
| [Harden `scripts/lib/install/transaction.mjs`'s WAL Crash-Safety Contract](./install-transaction-wal-hardening.md) | `Complete` |  |
| [Cross-Domain Layering + Mutation-Contract Cleanup](./layering-and-mutation-contracts.md) | `Complete` | shipped 2026-07-31 — see Implementation Log |
| [Honest failure across the learning / brainstorm / persona-promote seams](./learning-persona-quickfix-honest-failure.md) | `Complete` | (2026-08-09) — all 5 phases shipped across 3 clusters; all 7 topicIds resolved with attributable commit… |
| [Learning-Store Signal Recovery — Identity, Outcomes, Dead Loops](./learning-store-signal-recovery.md) | `Complete` | (Clusters A–D landed 2026-06-03/04 with their own 2-round Gemini gate; the sole remaining tail — the two… |
| [Learning System v2 — Adaptive Prompt Evolution & Contextual Bandits](./learning-system-v2.md) | `Complete` | shipped — Supabase tables `learning_decisions`, `recurring_finding_clusters`, `bandit_arms`,… |
| [Decompose `legacy-production-audit.mjs`](./legacy-production-audit-decomposition.md) | `Complete` | shipped across Clusters A, B, C (PRs #81, #82, merged 2026-08-28). Spine `legacy-production-audit.mjs` 5,065… |
| [Lens Coverage Honesty — a report states what it checked, not only what it found](./lens-coverage-honesty.md) | `Complete` | implemented 2026-08-20 via `/cycle --autonomous` (degenerate single-cluster path); see §10 Implementation… |
| [Pipeline liveness + canonical-path enforcement (WS3 follow-up)](./liveness-and-canonical-paths.md) | `Complete` |  |
| [Local Navigable Dashboard Subsystem](./local-dashboard.md) | `Complete` | shipped as 8f98d46 (initial), follow-ups 53d1413, 94a1668, 63f5e70, 371142d, 0da1881 |
| [Local Disposable DB Test Container](./local-db-test-container.md) | `Complete` |  |
| [Local Weekly Maintenance Checks (opt-in)](./local-maintenance-checks.md) | `Complete` | implemented (retroactive plan — written after implementation, for /audit-code) |
| [Store-backed outcome source for `meta-assess`](./meta-assess-store-backed-source.md) | `Complete` | implemented 2026-08-23, all 8+2 files landed, manual verification against the live NAS store confirmed… |
| [Audit-Loop Meta-Assessment System](./meta-assessment-system.md) | `Complete` |  |
| [Migration ↔ compat-bootstrap coupling — assert the surface, don't relocate the DDL](./migration-bootstrap-coupling.md) | `Complete` | (2026-07-19) — implemented; §5 questions settled empirically, and Q2 resolved to an option the plan had not… |
| [Migration-drift detector for the audit-loop store](./migration-drift-detector.md) | `Complete` | code shipped (edffa19), operator bootstrap done via Supabase CLI, expected-schema regenerated (b13552d),… |
| [Model A/B/C effectiveness experiment harness (auditor-model selection from real data)](./model-ab-experiment-harness.md) | `Complete` | built + audited 2026-07-01; see Implementation Log |
| [Model-A/B/C auditor harness — v2 (composition arms + outcome-based scoring)](./model-ab-harness-v2.md) | `Complete` | built 2026-07-01 via `/cycle code --autonomous` (2 clusters). Audit-plan: GPT R1–R3 H:7→4→4 plateau; Gemini… |
| [Model-Comparison Campaigns — declarative arms, AI-first adjudication, decision-grade dashboard](./model-comparison-campaigns.md) | `Complete` | shipped 2026-08-10 via `/cycle --autonomous` |
| [Model Swap-In Evaluation Harness](./model-swap-eval-harness.md) | `Complete` |  |
| [Provider-Agnostic Model-Tier — Observation + Abstraction (instrument before routing)](./model-tier-observation.md) | `Complete` | verified built; status corrected from Approved during archive triage 2026-06-27 |
| [Multi-Language Audit Support + Linter Pre-Pass + SonarQube Taxonomy](./multi-language-and-linter-integration.md) | `Complete` | master — all three sub-phases shipped: see `phase-a-language-aware-analysis.md`,… |
| [nav-audit Debt — Digest Completeness + Live/Static Decoupling](./nav-audit-debt-digest-decouple.md) | `Complete` | GPT 3-round + Gemini APPROVE; implemented 2026-06-26 |
| [`/nav-audit` — Static Navigation / Information-Architecture Audit Skill](./nav-audit-skill.md) | `Complete` | implemented via `/cycle code --autonomous` + debt remediation; shipped 2026-06-25 — see §13 |
| [/nav-audit v1.1 — Live-DOM Layer Attribution, Bootstrap, Static Re-scope](./nav-audit-v1.1-live-attribution.md) | `Complete` | implemented via /cycle --autonomous + dashboard persistence; shipped 2026-06-25 — see §13 |
| [/nav-audit v1.2 — Container-Authoritative Live Attribution](./nav-audit-v1.2-container-authoritative.md) | `Complete` | shipped 2026-06-26 — GPT+Gemini audited, 115 nav tests green |
| [nav-audit v1.3 — Live-Evidence Findings + Multi-State Capture](./nav-audit-v1.3-live-findings.md) | `Complete` | verified built; status corrected from Approved during archive triage 2026-06-27. GPT 3-round + Gemini… |
| [nav-audit v1.4 — Capture Honesty + Activation Back-off](./nav-audit-v1.4-capture-honesty.md) | `Complete` | GPT+Gemini audited; implemented 2026-06-26 |
| [Guard: a sync flag swallowed by npm must not sync every consumer](./npm-swallowed-sync-flag-guard.md) | `Complete` |  |
| [Observed-import-graph domain deps for the Architecture tab](./observed-domain-deps.md) | `Complete` |  |
| [Observed-Graph Coverage Honesty](./observed-graph-coverage-honesty.md) | `Complete` | Phases 1-6 shipped and audited (Clusters A, B, C). §7c CLOSED 2026-07-22 (exit criterion… |
| [Observed-Graph Discovery Unification (evidence-layer architecture)](./observed-graph-discovery-unification.md) | `Complete` | #1 RESOLVED 2026-07-22, and it inverts the premise: the "68% invisible" figure was never a production… |
| [OpenAI prompt prefix-caching for the audit pipeline](./openai-prefix-cache.md) | `Complete` | implemented + verified 2026-05-11 (PR-1..5 shipped; Gemini final review APPROVE) |
| [OSS/OpenRouter Call Reliability Hardening](./oss-call-reliability-hardening.md) | `Complete` | implemented (all 12 File-Level Plan items), GPT code-audit ran the full 6-round cap… |
| [Own-model decision ledger and coordinator capture points (PR 2 of 3)](./own-model-decision-ledger.md) | `Complete` | shipped in #311 (f508ab1d); deferred items moved to own-model-telemetry-pr3. |
| [Own-model telemetry PR 3 — §6.8 columns, null-rate coverage gate, transcript archive, dated baseline](./own-model-telemetry-pr3.md) | `Complete` | shipped in #312 (ff4e4627). Deferred and independent: git back-fill, transcript mining, randomised routing… |
| [Own-model telemetry slice 1 (H1 capture gaps)](./own-model-telemetry-slice-1.md) | `Complete` | shipped in #304 (76b03788); PRs 2 and 3 followed in #311 and #312. |
| [Path-scoped context — measure per host, then move path-specific tripwires out of AGENTS.md](./path-scoped-context.md) | `Complete` | pilot shipped (Postgres store + consumer sync); further topics NOT SCHEDULED |
| [Persona Click-Path Capture → nav-audit Reachability Seeding](./persona-clickpath-nav-seeding.md) | `Complete` | (2026-06-27 — built via `/cycle` autonomous, both clusters; consolidated Gemini gate APPROVE round 2). See… |
| [Version `personaFindingHash` (route/expected context) + safe backfill](./persona-finding-hash-versioning.md) | `Complete` | implemented + audited… |
| [Persona/Nav feedback-loop recovery — deterministic correlator, nav-audit v2 persistence, telemetry surfacing, outcome labels](./persona-nav-feedback-recovery.md) | `Complete` | all 4 workstreams (WS1-WS4) implemented across 4 `/cycle --autonomous` clusters, each independently… |
| [Persona-Test Consistency Mode + UX-Lock Capture Library](./persona-test-consistency-mode.md) | `Complete` | shipped 2026-05-20; status line was stale at "Audited" from the pre-implementation phase. Plan ran 7 phases… |
| [Phase A — Language-Aware Code Analysis](./phase-a-language-aware-analysis.md) | `Complete` | shipped — `scripts/lib/repo-stack.mjs::detectRepoStack` is the production artefact; consumed by `/plan`,… |
| [Phase B — SonarQube Classification for Findings](./phase-b-sonarqube-classification.md) | `Complete` | shipped — `scripts/lib/rule-metadata.mjs` carries the 41 `sonarType` mappings used by every finding pass.… |
| [Phase C — Linter Pre-Pass Integration](./phase-c-linter-pre-pass.md) | `Complete` | shipped — `scripts/lib/linter.mjs` + the "Phase 0 Tool Pre-Pass" wave at the top of `openai-audit.mjs`.… |
| [Phase D — Persistent Tech-Debt Memory](./phase-d-tech-debt-memory.md) | `Complete` | shipped — `.audit/tech-debt.json` ledger + `scripts/lib/debt-ledger.mjs`… |
| [Phase E — Skill Consolidation + Python Profiles + Rename](./phase-e-skill-consolidation-python.md) | `Complete` | shipped — `/audit-plan` + `/audit-code` skill split done (see `audit-loop-skill-split.md`); repo renamed to… |
| [Phase F — Install + Update Infrastructure](./phase-f-install-update-infra.md) | `Complete` | shipped — `install.mjs` (one-shot `npx github:Lbstrydom/...` installer) + `scripts/install-prepush-hook.mjs`… |
| [Phase G.1 — Storage Interface + Facade + noop + Supabase refactor](./phase-g1-storage-interface-noop-supabase.md) | `Complete` | shipped — `scripts/lib/db/` (client/query/rpc/errors) + 10 store modules under `scripts/lib/store/`… |
| [Phase H — Public-Distribution Hardening](./phase-h-public-distribution.md) | `Complete` | shipped — `install.mjs` (one-shot installer with key collection) + `scripts/check-deps.mjs`… |
| [Phase I — CLAUDE.md / AGENTS.md Hygiene + Sprawl Control](./phase-i-claudemd-hygiene.md) | `Complete` | shipped — `/ai-context-management` skill + `scripts/check-context-drift.mjs`… |
| [Pinned-Revision Fixture for Spend-Bearing Runs](./pinned-revision-fixture.md) | `Complete` | Phases 1–5 implemented and shipped 2026-08-18; `npm test` 12902 pass / 0 fail and `npm run check` green.… |
| [Plan-audit learning parity + AGENTS.md sprawl cap](./plan-audit-parity-and-agents-md-cap.md) | `Complete` |  |
| [plan_verification_items run_id uuid/text — multi-row owned insert + verify exit honesty](./plan-verification-items-run-id.md) | `Complete` | shipped in #179 (32c83bc4, merged 2026-10-10) |
| [pnpm-aware consumer installation](./pnpm-consumer-support.md) | `Complete` |  |
| [consumers whose store is private by policy — honest populations, analysis shipped to the data, reports carried by hand](./policy-private-consumer-stores.md) | `Complete` |  |
| [Postgres Parity — One Postgres Code Path for the Audit-Loop Store](./postgres-parity.md) | `Complete` | 2026-07-18 — the one deferred follow-up was retired, not built; see §12 "Follow-up retired". No open work… |
| [a pre-authorised ship never carries a deletion](./preauth-deletions.md) | `Complete` |  |
| [Predictive Audit Strategy — Data Loop Completion & Intelligence](./predictive-audit-strategy.md) | `Complete` | shipped — `predictiveConfig` block exported from `scripts/lib/config.mjs`… |
| [Affected-only pre-push tests for consumers whose required CI runs on the same host](./prepush-affected-tests.md) | `Complete` |  |
| [pre-push — a sanctioned lane for `archive/*` refs](./prepush-archive-lane.md) | `Complete` | shipped in #208 (status reconciled against merged PRs 2026-10-25) |
| [Pre-push convergence and scope honesty (cluster A)](./prepush-convergence-cluster-a.md) | `Complete` | shipped as hook v15 in #306 (e9543903). |
| [Pre-push gate — stop teaching the bypass (consumer feedback 2026-11-11, theme 1)](./prepush-gate-consumer-feedback-theme1.md) | `Complete` | shipped as hook v17 (#338, fd19c356) and v18 (#339, dda8bab6). Item 1c (changed-chunk scoping) is split out… |
| [Consumer pre-push hook: bounded, visible, fail-closed steps (hook v11)](./prepush-hook-bounded-steps.md) | `Complete` | shipped in #284 (status reconciled against merged PRs 2026-10-25) |
| [Pre-push hook fails closed when killed](./prepush-hook-fail-closed-when-killed.md) | `Complete` | shipped in #225 (status reconciled against merged PRs 2026-10-25) |
| [Git-Native Provenance Trailers (F1) + Executable Gate-Honesty Suite (F2)](./provenance-trailers-and-gate-honesty.md) | `Complete` | implemented via `/cycle --autonomous`… |
| [Python indexing for architectural memory](./python-arch-memory-indexing.md) | `Complete` |  |
| [Quickfix Mechanical Blind-Spot Patterns](./quickfix-blindspot-patterns.md) | `Complete` | plan-audit (3 GPT rounds + 4 Gemini rounds) converged as documented below; implemented… |
| [Adaptive Audit Intelligence — Efficiency, Learning, and Continuous Improvement](./r2-efficiency.md) | `Complete` | shipped — R2+ mode is the canonical audit re-run path: `R2_ROUND_MODIFIER` + `buildRulingsBlock` in… |
| [Reconcile attribution, coverage honesty, and base freshness](./reconcile-attribution-and-base-freshness.md) | `Complete` | shipped across `b0cc72e7` (attribution + coverage) and `5bf80dea` (`--apply` repair path); the §7b close-out… |
| [Fix `redactSecrets` Positional-Collision Bug](./redact-secrets-positional-collision-fix.md) | `Complete` |  |
| [REDUCE decides by reference, MAP findings survive byte for byte](./reduce-rehydrate-findings-by-ref.md) | `Complete` | #544 |
| [Arch-Memory / Symbol-Index Pipeline Debt (2026-07-26 triage)](./refactor-arch-memory-symbol-index-2026-07.md) | `Complete` | (closed 2026-08-09) — 22 items fixed, 1 closed by measurement, 2 duplicate ids folded into their originals,… |
| [Architecture-Debt Backlog Remainder (2026-07-26 triage)](./refactor-architecture-debt-remainder-2026-07.md) | `Complete` | all 3 items shipped. §2 via a sibling plan; §1 via… |
| [Audit-Pipeline Reliability Debt (2026-07-26 triage)](./refactor-audit-pipeline-reliability-2026-07.md) | `Complete` | code-audited (3 GPT rounds + Gemini gate, APPROVE), shipped |
| [Refactor autofix-security — containment, dedup, and silent-failure fixes in `scripts/lib/claudemd/autofix.mjs`](./refactor-autofix-security.md) | `Complete` | implemented + audited… |
| [CLAUDE.md Autofix + Skill-Copy Governance Debt (2026-07-26 triage)](./refactor-claudemd-skills-governance-2026-07.md) | `Complete` | both halves shipped, under *sibling* plans rather than this one… |
| [Refactor evidence-integrity — bind anchor locations to their verified match, and parse Git diff headers unambiguously (`scripts/lib/audit/evidence-triage.mjs`)](./refactor-evidence-integrity.md) | `Complete` | implemented via `/cycle code --autonomous`… |
| [Failure-Contract Refactor — Stop Reporting Dependency Failure As Success](./refactor-failure-contract.md) | `Complete` | implemented + audited… |
| [Install-Transaction WAL + VCS Parsing Debt (2026-07-26 triage)](./refactor-install-wal-vcs-2026-07.md) | `Complete` |  |
| [Learning / Persona / Quickfix Reliability Debt (2026-07-26 triage)](./refactor-learning-persona-quickfix-2026-07.md) | `Complete` | all 21 entries resolved, none of them via this plan. 14 shipped 2026-07-26–2026-08-01 (§0). The remaining 7… |
| [Miscellaneous Small-Cluster Debt (2026-07-26 triage)](./refactor-misc-small-items-2026-07.md) | `Complete` | (2026-08-23) — code for all 7 in-scope topicIds landed under `/audit-code`… |
| [Model-Eval / Pricing Debt (2026-07-26 triage)](./refactor-model-eval-pricing-2026-07.md) | `Complete` |  |
| [Refactor skill-governance — remove the `.github/skills/` escape hatch everywhere it still exists](./refactor-skill-governance.md) | `Complete` |  |
| [Refactor static-analysis — make "I can't tell" representable in the repo's own guards and lints](./refactor-static-analysis.md) | `Complete` | implemented, code-audited (Cluster A: 6 GPT rounds, the max; Cluster B: 2 GPT rounds), consolidated Gemini… |
| [Refactor symbol-index — close the progress-channel sensitive-path disclosure and the drift pragma-cap re-opener](./refactor-symbol-index.md) | `Complete` | implemented via `/cycle code --autonomous`… |
| [vcs-protocol Tech-Debt Cluster — Verification & Ledger Reconciliation](./refactor-vcs-protocol.md) | `Complete` | §4 ledger reconciliation executed 2026-08-01; no code change was ever proposed… |
| [Visual-Audit Contract Validation Debt (2026-07-26 triage)](./refactor-visual-audit-contract-2026-07.md) | `Complete` | all 8 entries closed (7 via `visual-contract-semantic-validation.md`; `fa6e120c` 2026-08-09, see Closing Note) |
| [Repo-Wide Reference-Integrity Gate](./reference-integrity-gate.md) | `Complete` | all three clusters implemented, converged, final-gated (consolidated Gemini APPROVE), and landed on `main`… |
| [Memory that checks itself — reference liveness for memory notes and agent-context files](./reference-liveness-memory-check.md) | `Complete` |  |
| [Remediation-State Fix-Lifecycle Writer (un-starve `unlocked_fixes` + the /ship missing-spec gate)](./remediation-state-fix-lifecycle.md) | `Complete` |  |
| [Remediation-State Verification Reconciler (out-of-band, LLM-checked)](./remediation-state-verification-reconciler.md) | `Complete` |  |
| [Repo-context budget honesty — sections fitted by priority, coverage reported](./repo-context-budget-honesty.md) | `Complete` |  |
| [Repo-Scoped Skill Surfaces + a Third-Party-Usable Installer](./repo-scoped-skill-surfaces-and-installer.md) | `Complete` |  |
| [Requirements Layer — a materialized view of the codebase's de-facto requirements](./requirements-layer.md) | `Complete` |  |
| [Requirements ledger — match rules by meaning, choose audit rules by relevance](./requirements-matching.md) | `Complete` | 2026-12-16; step 4 was carried out by `docs/plans/rules-in-audits.md` |
| [Reviewer Cost-vs-Value Experiment (Experiment 5)](./reviewer-cost-value-experiment.md) | `Complete` | verdict: keep Arm A (incumbent). See… |
| [Robustness Hardening & R2+ Ledger Auto-Write](./robustness-and-ledger-wiring.md) | `Complete` | shipped — `scripts/lib/ledger.mjs` exports `writeLedgerEntry` + tracks the two-axis state model… |
| [Role-Agnostic Model-Comparison Core](./role-agnostic-comparison-core.md) | `Complete` | all three clusters shipped (`916147a0..a0c72290`) and the mandatory consolidated Gemini gate returned… |
| [Rules in audits — show more ledger rules, with wording that lets a plan change them](./rules-in-audits.md) | `Complete` | 2026-12-16 |
| [`runs-findings.mjs` Identity & Write-Boundary Hardening](./runs-findings-write-boundary-hardening.md) | `Complete` | shipped in #118 (abea5dac, merged 2026-09-25), all ten phases; audit trail in [the audit… |
| [Sashiko-inspired audit improvements (audit --resume, contested-finding verification, defect corpus)](./sashiko-audit-improvements.md) | `Complete` | PRs A-D shipped, #398-#403; the paid expect_clean run is adjudicated in docs/experiments |
| [Sast-Routing, Sandbox Integrity & Migration-Adoption Hardening (7-item punch list)](./sast-sandbox-backlog-hardening.md) | `Complete` | all 7 items implemented + tested (19 new/updated tests across 5 test files), audit-code stopped at round 5… |
| [SAST Triage — Route, Never Suppress](./sast-triage-routing.md) | `Complete` |  |
| [Isolate engineering-skills tooling in consumer repos under `scripts/.claude-skills/`](./scripts-claude-skills-isolation.md) | `Complete` | (2026-06-02) — archived to docs/completed/. All phases done; both consumers migrated. Phases 0/1/5… |
| [Proactive Security Memory v1](./security-memory-v1.md) | `Complete` | shipped — `/security-strategy` skill + `scripts/security-memory/`… |
| [Self-Hosted Runner Management (optional, machine-aware)](./self-hosted-runner-management.md) | `Complete` | implemented 2026-08-23 across three clusters: `4a6f85ae`… |
| [Remove the legacy fallback from the tiered-SHADOW path](./shadow-no-legacy-fallback.md) | `Complete` | implemented 2026-07-17 via `/cycle --autonomous`. Plan-audit: 3 GPT rounds (7 findings, all fixed) + Gemini… |
| [Shadow write-gate + orchestrator smoke execution](./shadow-write-gate-and-orchestrator-smoke.md) | `Complete` |  |
| [record the writer of `.git/shallow` when flake a64c1d9e0b7f hits](./shallow-writer-diagnostics.md) | `Complete` | shipped in the PR that adds this plan (diagnostics only; debt a64c1d9e0b7f stays open) |
| [Shared cloud-config file for consumer repos](./shared-cloud-config.md) | `Complete` |  |
| [Shared-Env Loading Root-Fix + Contract Guard (+ cache-seed experiment record)](./shared-env-loading-root-fix.md) | `Complete` |  |
| [ship-commit refuses an audit marker that describes another branch's code](./ship-commit-marker-provenance.md) | `Complete` | shipped in #262 (status reconciled against merged PRs 2026-10-25) |
| [Reduce `skills/ship-checked/SKILL.md`'s size via progressive disclosure](./ship-skill-size-reduction.md) | `Complete` | shipped 2026-09-16 directly on main (ee0e7da0, 85166fe0, e4edb530), closed out at 360a5abb. Re-measured… |
| [Close Two Sibling-Path Defects (bandit_arms NULL key + local FP tracker in the ledger branch)](./sibling-path-suppression-defects.md) | `Complete` | implemented + audited via `/cycle --autonomous` (2026-07-18). Plan audit: 4 GPT + 1 Gemini → APPROVE. Code:… |
| [Four places that report success without establishing it](./silent-success-cluster.md) | `Complete` |  |
| [Align CES skills with Claude Code skill best practice](./skill-best-practice-alignment.md) | `Complete` | shipped in #326 (01943741). An optional follow-up for pre-existing prose defects is not started. |
| [Mega-Plan: Skill-Bundle Consolidation + Public Distribution](./skill-bundle-mega-plan.md) | `Complete` | parent — split into sub-phases E (skill consolidation) / F (install + update infra) / G.1… |
| [Skill-Efficacy Census — Which of the 16 Bundled Skills Earn Their Keep](./skill-efficacy-census.md) | `Complete` | audited via `/audit-plan`… |
| [Skill markdown size ratchet + fleet coordination.md split](./skill-markdown-size-ratchet.md) | `Complete` |  |
| [Skill Progressive Disclosure Refactor](./skill-progressive-disclosure-refactor.md) | `Complete` | all phases A, B.1, B.2, C1–C6, D, E shipped and tested |
| [Global skill-surface shadow detection + capture-honesty and repo-scoping fixes](./skill-shadow-and-capture-honesty.md) | `Complete` | Clusters B, C, E implemented + audited; consolidated Gemini gate APPROVE (0 findings); V1 and V2 both… |
| [Stage 0 Evidence-Relevance Split (Tiered-Recall Audit Pipeline)](./stage0-evidence-relevance-split.md) | `Complete` | implemented 2026-07-16; all 3 clusters landed via `/cycle --autonomous`. Plan-audit: 3 GPT rounds + 2 Gemini… |
| [Census and gate the un-drained-exit class (`process.exit` after a stdout write)](./stdout-flush-drain-gate.md) | `Complete` | implemented 2026-09-04; 3 GPT rounds + deliberation (H2 `compromise`) + 5 Gemini gate passes… |
| [Sustainability cleanup batch — god-module split + monolithic renderer decomp + refresh.mjs hardening](./sustainability-cleanup-batch.md) | `Complete` | WS1 (efca5ea), WS2 (13a0af9), WS3 (this commit) |
| [symbol-index bugs — patches for arch:refresh --force + arch:duplicates thin-delegate](./symbol-index-bugs.md) | `Complete` | applied 2026-05-11 |
| [Symbol-Index / Arch-Memory Pipeline Reliability Hardening](./symbol-index-pipeline-reliability-hardening.md) | `Complete` | all 5 execution clusters (A-E) built and audited via `/cycle --autonomous` on 2026-07-27; consolidated… |
| [a closed sync PR must not strand the manifest — adopt, and count refusals honestly](./sync-closed-sync-pr-adoption.md) | `Complete` |  |
| [Sync contract batch (cluster B)](./sync-contract-batch-b.md) | `Complete` | implemented 2026-10-25; audit-plan 3 rounds (Gemini APPROVE), audit-code 5 rounds + Gemini APPROVE (round 2) |
| [sync journal precondition, fresh managed-block write, future-receipt refusal](./sync-journal-and-managed-block-write-order.md) | `Complete` | shipped in the PR that adds this plan (audit-code converged, Gemini final gate approve) |
| [Sync output drift classification](./sync-output-drift-classification.md) | `Complete` | `/audit-code` converged 2026-09-10… |
| [Sync ownership from content, not a tracked artifact](./sync-ownership-from-content.md) | `Complete` | all sections (§0 rollback detection, §A content-derived ownership, §B untrack consumer manifest) implemented… |
| [sync-pr supersedes an older open sync PR](./sync-pr-supersede-open-sync-pr.md) | `Complete` | shipped in #230, #238, #242 (status reconciled against merged PRs 2026-10-25) |
| [prior-upstream recognition for REWRITTEN destinations](./sync-prior-upstream-rewritten.md) | `Complete` | #392 |
| [Sync contract — structural receipt check (gate 2B) + undeclared required-dep warning](./sync-receipt-structural-and-undeclared-deps.md) | `Complete` | shipped in #231 (status reconciled against merged PRs 2026-10-25) |
| [Block holds: a consumer block inside a synced SKILL.md](./sync-skill-block-holds.md) | `Complete` |  |
| [Sync checks the consumer's lag BEFORE writing; a failed tree-kill is reported](./sync-stale-base-and-stoptree.md) | `Complete` | shipped in #288 (status reconciled against merged PRs 2026-10-25) |
| [sync-to-repos failure honesty (verified audit hypotheses from #231)](./sync-to-repos-failure-honesty.md) | `Complete` | shipped in #233, #236 (H6 receipt/manifest lock stays recorded debt)… |
| [refuse hand edits of synced and generated copies](./synced-copy-edit-guard.md) | `Complete` |  |
| [Tech Debt Wave 2 — Responsibility Splits & Safety Fixes](./tech-debt-wave-2.md) | `Complete` | shipped — `scripts/shared.mjs` god-module split into focused `scripts/lib/*.mjs` files: `code-analysis.mjs`,… |
| [Tech Debt Wave 3 — Lint Modernization + Cognitive-Complexity Sweep](./tech-debt-wave-3.md) | `Complete` | all 5 PRs shipped 2026-04-27 |
| [Test-Campaign Controls — heartbeat, audit canary, close-out claims check, `/plan --campaign`](./test-campaign-controls.md) | `Complete` | shipped in #329, #332 and #333 (canary 11/11). Optional: make `AUDIT_CANARY` on by default… |
| [tests must not queue on the machine's real fleet lease](./test-lease-isolation.md) | `Complete` |  |
| [Tiered Testing Doctrine + Egress/Relocation Behavioral-Gap Backfill](./testing-doctrine-and-egress-relocation-gaps.md) | `Complete` |  |
| [Tier-1 tooling fixes (from the wine-cellar-app session feedback)](./tier1-tooling-fixes.md) | `Complete` | 2026-06-28 — /audit-code GPT R3 PASS; Gemini R2 APPROVE |
| [Decompose `tiered-pipeline.mjs` and `refresh.mjs::main()` God-Modules](./tiered-pipeline-refresh-god-module-decomposition.md) | `Complete` | implemented autonomously via `/cycle --autonomous` (both clusters), audited… |
| [Tiered Recall-Weighted Audit Pipeline](./tiered-recall-audit-pipeline.md) | `Complete` | implementation shipped (Clusters A-F, gate-clear). The Close-out shadow-validation window… |
| [Tiered-shadow cloud persistence + report CLI cross-repo aggregation](./tiered-shadow-cloud-persistence.md) | `Complete` |  |
| [Distinguish "nothing to clean up" from "cleanup failed" in the install WAL](./transaction-wal-cleanup-failure-distinction.md) | `Complete` |  |
| [Close the Same-File Independence Loophole in Triage, Fix Two Bugs It Let Through](./triage-independence-test-and-write-boundary-fixes.md) | `Complete` |  |
| [Unremediated acceptances — honour the disposition that already exists](./unremediated-acceptance-backlog.md) | `Complete` | (shipped 2026-08-11, `ed41ec78`) — the §6 follow-on campaign is deliberately unstarted and is NOT a phase of… |
| [An upstream closure must not silently block every push](./upstream-disposition-landing.md) | `Complete` | shipped in #189 (e529f93c, merged 2026-10-10); implemented and code-audited (converged R2, Gemini APPROVE) |
| [Upstream Issue Reports (consumer → source bug channel)](./upstream-issue-reports.md) | `Complete` | all 4 phases shipped 2026-07-31 — see Audit Trail + Implementation Log |
| [/ux-lock selector policy — locate semantically, lint the drift](./ux-lock-selector-policy.md) | `Complete` | implemented + code-audited 2026-07-04; consolidated Gemini gate over the union diff: APPROVE, 0 findings —… |
| [Harden vcs.mjs's git-output parsing and find-rmsync-sites.mjs's scope resolution](./vcs-parsing-and-rmsync-scope-hardening.md) | `Complete` |  |
| [Verification-Discipline Cluster — close the six upstream findings of 2026-08-07](./verification-discipline-cluster.md) | `Complete` | implemented via /cycle --autonomous; union gate APPROVE |
| [`visual-audit` — the visual/paint inspection skill (4th UX lens)](./visual-audit-skill.md) | `Complete` | built autonomously via /cycle across 3 clusters; see Implementation Log |
| [visual-audit "theme-safety" v1 — catch "color that didn't adapt"](./visual-audit-theme-safety-v1.md) | `Complete` | implemented + shipped 2026-07-01 (via /cycle code --autonomous) |
| [visual-audit Theme-safety v2 — two-theme contrast parity-delta + full-DOM sweep](./visual-audit-theme-safety-v2.md) | `Complete` |  |
| [Unify visual-contract.json read/write semantic validation](./visual-contract-semantic-validation.md) | `Complete` |  |
| [a coordinator in VS Code learns when a worker needs it](./vscode-coordinator-pulse.md) | `Complete` |  |
| [repairs from the VS Code live test](./vscode-live-test-repairs.md) | `Complete` |  |
| [Harden Filesystem Operations Against Transient Windows EPERM/EBUSY](./windows-fs-transient-error-hardening.md) | `Complete` | audit-plan gate: Gemini APPROVE round 4; audit-code gate: Gemini APPROVE round 1, 3 GPT rounds |
| [Moving wine-cellar-app into a personal GitHub organisation](./wine-org-move.md) | `Complete` | transferred 2026-11-26; record in §9 |
| [Worktree-identity guards for multi-step skills](./worktree-identity-guards.md) | `Complete` | all 3 clusters shipped 2026-08-11; consolidated gate APPROVE (round 2) |

</details>

## Audit summaries

Companion `*-audit-summary.md` records. Exempt from the status vocabulary
(they carry a free-text convergence sentence by convention).

<details>
<summary>Show all audit summaries</summary>

| Plan | Notes |
|---|---|
| [Audit summary — anthropic-cli-faithfulness-routing (THROW AND PIN rework)](./anthropic-cli-faithfulness-routing-audit-summary.md) |  |
| [Audit Summary — Architecture-Intent PR-B (Python & Java Adapters)](./arch-intent-pr-b-audit-summary.md) |  |
| [Audit Summary — Architecture-Intent PR-C (Postgres Adapter)](./arch-intent-pr-c-audit-summary.md) |  |
| [Code audit summary: arch cruise OOM + drift UNMEASURED](./arch-refresh-cruise-oom-drift-unmeasured-audit-summary.md) |  |
| [Audit Summary: audit-target-identity-commit-sha-correction](./audit-target-identity-commit-sha-correction-audit-summary.md) |  |
| [Audit Summary — brainstorm-arch-context](./brainstorm-arch-context-audit-summary.md) |  |
| [Audit summary: budget-crossing-adopted-elsewhere](./budget-crossing-adopted-elsewhere-audit-summary.md) |  |
| [Audit summary: budget-second-crossing](./budget-second-crossing-audit-summary.md) |  |
| [Code audit summary: checklist removal, path rules](./checklist-removal-path-rules-audit-summary.md) |  |
| [Audit summary: cli-entry-guard-migration](./cli-entry-guard-migration-audit-summary.md) |  |
| [`/audit-code` summary — `machine/git-autocrlf` probe (8620cfe8)](./consumer-friction-doctor-audit-summary.md) |  |
| [Audit summary — consumer hydrate bootstrap hardening](./consumer-hydrate-bootstrap-hardening-audit-summary.md) |  |
| [Audit summary: consumer-merge-train](./consumer-merge-train-audit-summary.md) |  |
| [Audit Summary: consumer-sync-operator-ux-fixes](./consumer-sync-operator-ux-fixes-audit-summary.md) |  |
| [Audit convergence summary — debt readers ask the store](./debt-readers-ask-store-audit-summary.md) |  |
| [Audit Summary — discovery-portfolio-secret-redaction](./discovery-portfolio-secret-redaction-audit-summary.md) |  |
| [Audit Summary — fleet hooks-path removal guard](./fleet-hooks-path-removal-guard-audit-summary.md) |  |
| [Audit summary: fleet-lease-host-load-aware (2026-12-05)](./fleet-lease-host-load-aware-audit-summary.md) |  |
| [Audit summary: fleet lease orphaned waiters and priority](./fleet-lease-orphan-waiters-and-priority-audit-summary.md) |  |
| [Audit summary: fleet prune surfacing (upstream 56773c7c)](./fleet-prune-surfacing-audit-summary.md) |  |
| [Audit summary: fleet train landing friction](./fleet-train-landing-friction-audit-summary.md) |  |
| [Audit summary — fleet-work-consumer-feedback-nov-2](./fleet-work-consumer-feedback-nov-2-audit-summary.md) |  |
| [Audit Summary — gemini-gate-scope-fix](./gemini-gate-scope-fix-audit-summary.md) |  |
| [Audit Summary — git-env-leak-sustainability](./git-env-leak-sustainability-audit-summary.md) |  |
| [Audit summary: one edit reader for every hook](./hook-edit-reader-audit-summary.md) |  |
| [Learning System v2 — Audit Summary](./learning-system-v2-audit-summary.md) |  |
| [Audit Summary — Local Dashboard Subsystem](./local-dashboard-audit-summary.md) |  |
| [Audit summary: npm swallowed sync flag guard](./npm-swallowed-sync-flag-guard-audit-summary.md) |  |
| [Audit Summary — openai-prefix-cache](./openai-prefix-cache-audit-summary.md) |  |
| [Audit Summary — Persona-Test Consistency Mode](./persona-test-consistency-mode-audit-summary.md) |  |
| [Phase B Audit Summary](./phase-b-sonarqube-classification-audit-summary.md) |  |
| [Phase C Audit Summary](./phase-c-linter-pre-pass-audit-summary.md) |  |
| [Phase E Plan Audit Summary](./phase-e-skill-consolidation-python-audit-summary.md) |  |
| [Phase F Plan Audit Summary](./phase-f-install-update-infra-audit-summary.md) |  |
| [Phase G.1 Plan Audit Summary](./phase-g1-storage-interface-noop-supabase-audit-summary.md) |  |
| [Phase G.2 Plan Audit Summary](./phase-g2-sqlite-postgres-adapters-audit-summary.md) |  |
| [Phase G.3 Plan Audit Summary](./phase-g3-github-adapter-audit-summary.md) |  |
| [Phase H Plan Audit Summary](./phase-h-public-distribution-audit-summary.md) |  |
| [Phase I Plan Audit Summary](./phase-i-claudemd-hygiene-audit-summary.md) |  |
| [Audit summary: post-cap audit-delta routing](./post-cap-audit-delta-routing-audit-summary.md) |  |
| [Postgres-Parity M1 — `/audit-code` Summary](./postgres-parity-m1-audit-summary.md) |  |
| [Postgres-Parity M3 + M4 — `/audit-code` Summary](./postgres-parity-m3m4-audit-summary.md) |  |
| [Audit summary: affected-only pre-push tests](./prepush-affected-tests-audit-summary.md) |  |
| [Audit Summary — Pre-push hook fails closed when killed](./prepush-hook-fail-closed-when-killed-audit-summary.md) |  |
| [Audit summary: Python indexing for architectural memory](./python-arch-memory-indexing-audit-summary.md) |  |
| [Audit summary: REDUCE decides by reference (upstream aa0298f2)](./reduce-rehydrate-findings-by-ref-audit-summary.md) |  |
| [Audit summary — arch-memory / symbol-index manifest transport](./refactor-arch-memory-symbol-index-2026-07-audit-summary.md) |  |
| [Audit Summary — refactor-architecture-debt-remainder-2026-07](./refactor-architecture-debt-remainder-2026-07-audit-summary.md) |  |
| [Code audit summary: reference liveness](./reference-liveness-memory-check-audit-summary.md) |  |
| [Audit Summary — Requirements Layer](./requirements-layer-audit-summary.md) |  |
| [Audit convergence summary — runs-findings write-boundary hardening](./runs-findings-write-boundary-hardening-audit-summary.md) |  |
| [Audit summary — VS Code PR 1 (keys and provider)](./skills-on-vscode-audit-summary.md) |  |
| [Audit summary: slim instructions trial, Phase 1](./slim-instructions-trial-audit-summary.md) |  |
| [Audit Summary — symbol-index-bugs](./symbol-index-bugs-audit-summary.md) |  |
| [/audit-code summary — sync-output-drift-classification](./sync-output-drift-classification-audit-summary.md) |  |
| [Audit summary: Block holds (docs/plans/sync-skill-block-holds.md)](./sync-skill-block-holds-audit-summary.md) |  |
| [Audit summary: sync-to-repos failure honesty](./sync-to-repos-failure-honesty-audit-summary.md) |  |
| [Audit summary: synced-copy edit guard (2026-12-16)](./synced-copy-edit-guard-audit-summary.md) |  |
| [Audit summary — test-runner-hang-guard](./test-runner-hang-guard-audit-summary.md) |  |
| [Audit Summary: triage-independence-test-and-write-boundary-fixes](./triage-independence-test-and-write-boundary-fixes-audit-summary.md) |  |
| [Audit Summary — vcs-parsing-and-rmsync-scope-hardening](./vcs-parsing-and-rmsync-scope-hardening-audit-summary.md) |  |
| [Audit Summary: visual-contract-semantic-validation](./visual-contract-semantic-validation-audit-summary.md) |  |
| [Audit summary: repairs from the VS Code live test](./vscode-live-test-repairs-audit-summary.md) |  |

</details>

## Reference documents

Files in `docs/plans/` with no `Status:` line — contract matrices,
inventories, and notes rather than plans.

<details>
<summary>Show all reference documents</summary>

| Plan | Notes |
|---|---|
| [Browser MCP Tooling + Skill Sync Improvements](./browser-mcp-and-tooling.md) |  |
| [Postgres-Parity — Contract Matrix (M0 #5)](./postgres-parity-contract-matrix.md) |  |
| [Postgres-Parity — Non-core Dependency Inventory (M0 #1)](./postgres-parity-non-core-inventory.md) |  |
| [Postgres-Parity — Migration Schema-Coupling Audit (M0 #2)](./postgres-parity-schema-coupling.md) |  |

</details>
