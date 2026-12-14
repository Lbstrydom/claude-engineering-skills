# Plan: plans keep a running record; a suppression re-checks its ruling against today's code
- **Date**: 2026-12-13
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (pure libs + two small CLIs + skill prose; no UI) · stack `js-ts`
- **Target domain(s)**: `audit-orchestration`, `install`, `plan`, `shared-lib`, `skills-content`
- ⚠ **Cross-domain work** — touches 5 domains. The crossings are intentional: two new pure `shared-lib`
  modules (ruling re-check, plan living sections) consumed by `audit-orchestration` and by skill prose,
  never duplicated per domain.
- **Origin**: Louis approved four ideas from OpenAI's public skills, plugins and cookbook repos, "do it as
  1 and 2 with 3 and 4 built in /cycle --autonomous". Sources: the cookbook's ExecPlans article
  (`articles/codex_exec_plans.md`), `plugins/codex-security/skills/validation/SKILL.md`,
  `plugins/codex-security/skills/verify-fix/SKILL.md`, `plugins/plugin-eval/src/core/budget.js`.
- **Not adopted, on purpose**: OpenAI's skill layout (`.agents/skills`, `.codex/skills`, a per-skill
  `agents/openai.yaml`). `.agents/skills/` is a retired discovery root here (`resolveSkillTargets` throws)
  and frontmatter is the single skill contract, so either would break a CES invariant (AGENTS.md §Skill
  surfaces (1)–(3)).

## Progress

- [x] (2026-12-13 10:40) Explored the code; measured anchor coverage of past rulings (§1.3).
- [x] (2026-12-13 11:30) Plan drafted.
- [x] (2026-12-13 12:10) `/audit-plan` R1: 8 HIGH + 1 MEDIUM, all accepted and fixed (D1, D1b, D7; §2.1–2.3, §8, §9).
- [x] (2026-12-13 12:45) `/audit-plan` R2: 6 HIGH + 1 MEDIUM, all accepted; re-check moved in process, per-pass per-file coverage, checkpoint-commit baseline.
- [x] (2026-12-13 13:15) `/audit-plan` R3: 4 HIGH + 2 MEDIUM, all accepted (implementation-level: path anchors, recovery states, expected-failure tests, stat-first reads, scan-work bound, sampling eligibility). GPT rounds stopped at the 3-round default.
- [x] (2026-12-13 13:30) Gemini final review (gemini-4-neon): **APPROVE**, gate `approve`, blocking 0, debt 2. Both debt items folded in (G1 budget file shape, G2 wiring through `legacy-production-audit.mjs` + `finalization-contract.mjs`).
- [x] (2026-12-13 14:00) Coordinator told before implementation; model switched to Sonnet.
- [x] (2026-12-13 15:00) Cluster A — plan running record (Phases 1–2): 6 audit rounds, H:0 at R6.
- [x] (2026-12-13 18:00) Cluster B — ruling re-check and fix verdict (Phases 3–5): 4 audit rounds, H:0 after triage.
- [x] (2026-12-13 20:00) Cluster C — verify verdict + description budget (Phases 6–7): 2 audit rounds, H:0 M:2 at R2.
- [ ] Close-out, consolidated Gemini gate, PR opened, head sha sent to the coordinator.

**Stopping point**: Cluster C gate-clear at 158e9d5c; next: close-out.

## Surprises & Discoveries

- Only **14 of 632** distinct dismissed rulings in local ledgers carry a backticked code anchor, but
  **417 of 632 (66%)** name an identifier (camelCase, `name()`, CONSTANT) or a file path.
  Evidence: a scan of 328 `*ledger*.json` files under the main checkout's `.audit*` trees
  (`node -e …` over `entries[].rulingRationale|disproof`, deduped on the first 80 chars), 2026-12-13.
  Consequence: the re-check must extract bare identifiers, not just backticked spans, or it answers
  `uncertain` for almost everything.
- `scripts/lib/ledger.mjs` is at its size ceiling: 1274 lines against a baseline of 1266 with a tolerance of
  10 (`node scripts/budget-crossing-gate.mjs --report --near-ceiling` printed `NEAR CEILING … 101%`).
  `scripts/lib/audit/finding-assembly.mjs` is at 998 of the 1000-line limit. New logic therefore cannot land
  in either file. See Decision D3.
- `computeFixLifecycleUpdates` marks an accepted finding `fixed` when its scope changed and **no current
  finding matches it** (`scripts/lib/ledger.mjs:1205-1210 (284afc65)`). That is "a missing line is proof",
  the exact shape the verify-fix doctrine rejects: a pass that lost its findings to a 429 makes every one of
  its open findings look fixed.

- `plan-record.mjs` is named by synced skills (`/plan`, `/cycle`, `/audit-plan`), so it must also be
  registered in the consumer sync lists, the relocation smoke set and the CLI catalog; the plan's Phase 1
  file list omitted all three. Evidence: `CLI_SMOKE_SET` lives in
  `scripts/lib/sync-isolation-verify.mjs:72`, `CORE_ENTRY` in `scripts/lib/sync-entry-lists.mjs`
  (found at cycle preflight, 2026-12-13).

- The audit kept finding real edge cases in `resume` (fenced examples, glob characters in plan names,
  checkpoint without scaffold): six rounds for two small modules. Evidence:
  `.audit/audit-code-A-*-r{1..6}-result.json` (R1 H8, R2 H3, R3 H1, R4 H1, R5 H4, R6 H0).
- Round 6 is the cap, so its three accepted MEDIUM fixes are covered by tests and the consolidated
  Gemini gate, not by a further audit round.

- The file-coverage recorder already measured what each pass read whole, so Phase 5 needed no new
  seam (`coverageFromRecorder`, `scripts/lib/fix-lifecycle.mjs`).
- A verdict store keyed by `topicId` collides across session and debt entries (cluster B audit R1 H1).
- Rebasing onto origin/main (four merged PRs) rewrote every boundary SHA recorded in Progress and the stopping
  points. Evidence: `git rebase origin/main` replayed 9 commits, 2026-12-13. `resume` fails closed on such a
  record by design; a rebase mid-run needs a fresh checkpoint.
- The local `npm run check` chains `npm test` and held the shared machine at 98% CPU without the fleet lease.
  Evidence: coordinator message, 2026-12-13; stopped by hand. `check:static` had passed; the full suite runs in CI.

## Decision Log

- **D8 — resume's recovery gate is `scaffoldRef..HEAD`.** Rejected: walking a chain of earlier
  checkpoints, which each round showed needed its own verification (cluster A audit R2).
- **D9 — `fix-lifecycle.mjs` lives in `scripts/lib/`, not `scripts/lib/audit/`.** Rejected: the planned
  path, which made shared `ledger.mjs` import an audit-layer module.
- **D1 — The re-check is deterministic and needs no LLM call.** It extracts code anchors from the ruling's
  own text and checks them in process against the bytes the auditor reads, searching the canonical
  sensitive-filtered inventory once per round under anchor, file and byte budgets (excess → `uncertain`).
  Cost: zero tokens, no subprocess, latency measured (§9). Rejected: a per-finding LLM re-validation
  (unbounded and unmeasured cost, which the brief rules out), and `git grep` (exit-1-on-no-match ambiguity,
  `-o` hiding overlapping anchors, empty-pathspec widening, argv limits; audit R2 H2–H4, M1). (Revised
  after audit R1: H2, H7; R2: H1–H4, M1.)
- **D1b — Hard-suppress is not vetoed.** REQ-behavioural-0e87124f states three qualifying rulings
  hard-suppress. The re-check labels a hard-suppressed record and leaves it suppressed. Changing the
  requirement is Louis's call, and the label makes the case for it measurable. (Audit R1: H1.)
- **D7 — Checkpoints are separate commits after the gate.** A commit cannot name its own sha, so the
  plan update is committed after the cluster's gate clears, before the next cluster's start ref, keeping it
  out of every cluster's audit range. (Audit R1: H8.)
- **D2 — `uncertain` keeps today's behaviour (suppressed) but is labelled and counted. Only `no`
  unsuppresses.** The alternative, unsuppressing every `uncertain`, would reopen about a third of
  dismissals (the 34% with no anchor) every round: structurally guaranteed churn, the failure Layer 3 was
  built to end. The count is printed every round. Flipping `uncertain` to unsuppressed is a recorded
  follow-up with a retirement predicate (§8), not a silent choice.
- **D3 — The fix lifecycle moves out of `ledger.mjs`.** `computeFixLifecycleUpdates` and
  `buildLifecycleUpdate` move verbatim to `scripts/lib/audit/fix-lifecycle.mjs`, re-exported from
  `ledger.mjs` (it is a barrel for its callers), so no caller or test import changes. That frees the
  headroom the re-check wiring needs and puts new single-purpose code in a feature folder, as budget
  steering asks. `.file-size-baseline.json` is re-baselined down (`--update-baseline` ratchets down only).
- **D4 — Plans are not gated repo-wide on the living sections.** 438 plans exist and almost none have the
  sections. A repo-wide gate would fail all of them. Gating "plans dated after X" makes the result depend
  on a date field (a clock oracle). Instead, `/cycle --autonomous` **scaffolds** the sections idempotently
  at Step 0.5, so every autonomous run gets the record. `/audit-plan` reports a missing section as one
  deterministic LOW finding from `plan-record.mjs check`. `plans:lint` stays Mermaid-only.
- **D5 — `/ux-lock verify` keeps `passed` as it is and adds a derived `verdict`.** A criterion with no
  matching test stays `passed:false` (the runner's coverage guarantee, and what `failing_p0_criteria`
  reads). The report additionally shows it as `inconclusive` rather than `still_broken`, so a missing test
  is never presented as proof of a regression. No migration, no store change.
- **D6 — The description budget is a drift-only ratchet over one number**, the summed characters of every
  `skills/*/SKILL.md` description, kept in `.skill-description-budget.json`. It reuses
  `scripts/lib/size-ratchet.mjs`'s `diffAgainstBaseline`. Growth past tolerance fails, and so does an
  un-rebaselined shrink, matching the size gates. An absolute cap is rejected: no measured host limit
  exists for the sum.

## Outcomes & Retrospective

- **Cluster A** shipped `plan-living-sections.mjs` + `plan-record.mjs` (20 tests), the `/plan` §0, `/cycle`
  Step 0.6 and `/audit-plan` check lines, within the skill size ratchet. The plan missed three
  registration files (sync list, smoke set, CLI catalog).
- **Cluster B** shipped `ruling-recheck.mjs` and the three-way verdict. Live on this branch's own R2:
  4 yes / 13 uncertain / 0 no over 1305 files in 513 ms.
- Close-out: skills, size, gate-contract and docs gates fixed; `check:static` passed. Latency objective met by a
  wide margin (re-check 513 ms measured in cluster B's R2 audit against a ~300 s code-audit round).

## Idempotence and Recovery

- Every phase is re-runnable. `plan-record.mjs scaffold` inserts only missing headings and never rewrites
  an existing section, so a second run is byte-identical (tested). `npm run skills:regenerate` and the
  baseline updates are pure functions of committed source.
- **Resuming this plan from the file alone**: read `## Progress` for the last stopping point. Run
  `node scripts/plan-record.mjs resume --plan docs/plans/plan-living-record-and-ruling-recheck.md`, which
  prints the unchecked items and the last stopping-point line. Then run
  `/cycle --autonomous docs/plans/plan-living-record-and-ruling-recheck.md --ship`. Cluster state in
  `.audit/` skips `gate-clear` clusters. If that state is missing (a fresh worktree), the Progress
  checkboxes say which clusters committed; pass `--baseline-ref <sha of the last cluster commit>`.
- **Rollback**: each cluster is one or more commits on `claude/plan-record-suppression-recheck-c0a5d7`.
  Revert the cluster's commits; no store migration and no consumer-visible state change ships before the
  merge.
- **Kill switches**: `AUDIT_RULING_RECHECK=off` restores pre-plan suppression exactly. The re-check
  closure is not built and `suppressReRaises` takes its existing path (golden suite unchanged).

---

## 1. Context Summary

Detected scope: `backend`, stack `js-ts`. Not a campaign.

### 1.1 What exists today (Code Trace, pinned at `284afc65`)

**Plans and `/cycle` resume.** `/plan` Phase 7 persists `docs/plans/<name>.md` with a metadata header and
no running record (`skills/plan/SKILL.md` §Phase 7). `/cycle --autonomous` keeps durable cluster state in
a gitignored lock-guarded file, `gateStatus: pending|audited|gate-clear|stale`
(`skills/cycle/references/clustered-execution.md` §Cluster execution state). Resume is
`--cluster <ID>` (human) or `--authorize-stale-reaudit` (autonomous) (`skills/cycle/SKILL.md:43-44,135-137`).
That state lives in `.audit/` of ONE worktree. A fresh session in another worktree, like today's six
re-briefed workers, has the plan file and git history only. Nothing in the plan says what was done,
what surprised the implementer, or what was decided.

**R2+ suppression.** `finding-assembly.mjs:477` calls `suppressReRaises(allFindings, mergedLedger,
{changedFiles, impactSet})` (`scripts/lib/audit/finding-assembly.mjs:477 (284afc65)`).
`suppressReRaises` (`scripts/lib/ledger.mjs:577-761`):
1. **hard-suppress**: `matchConcern(f, buildConcernIndex(resolved))` and `count >= HARD_SUPPRESS_THRESHOLD`
   (3) suppresses regardless of file touch (`ledger.mjs:633-647`; `scripts/lib/concern-identity.mjs:33,133,174`);
2. pass + file narrowing, cross-pass fallback at > 0.8 (`ledger.mjs:650-670`);
3. best Jaccard > `SUPPRESS_SIMILARITY_THRESHOLD` (0.35), then the reopen split: `fixed|verified`
   reopen mechanically on a scope touch, while a judgment `dismissed` needs a declared reopen
   (`AUDIT_DISMISSAL_REOPEN_REQUIRES_DECLARATION`, `ledger.mjs:626,682-744`).

At no point does any step read the ruling's **reason** (`rulingRationale` on `LedgerEntrySchema`,
`scripts/lib/schemas.mjs:1082-1091`; `disproof` on stage1-mechanical, `:1129-1136`; `deferredRationale` on
debt, `:1171`) against today's code. Layer 1 renders DISMISSED rulings into the prompt via
`buildRulingsBlock` (`ledger.mjs:852`, called from `scripts/lib/audit/llm-helpers.mjs:104`), and a disproof
whose subject was deleted or rewritten is still rendered as "you ruled this false".

**Cloud FP-pattern policy** (`runCloudFpPass`): category statistics, no per-ruling reason. It is
**out of scope** because there is no stated reason to re-check. It already exempts `reopened`, and a
finding unsuppressed by this plan's re-check is not re-suppressed by it (Phase 4 test).

**"Is it fixed?"** `computeFixLifecycleUpdates` (`ledger.mjs:1192-1220`), called at
`finding-assembly.mjs:578`, sets `mark-fixed` on `!stillRaised` alone (see Surprises).

**`/ux-lock verify`.** `mapCriteriaToItems` (`scripts/lib/playwright-runner.mjs:297-341`) yields
`{passed, skipped, errorMessage}`. A criterion with no test is `passed:false, 'no matching test result'`
(`:318-321`). V6 renders pass/fail/skipped (`skills/ux-lock/SKILL.md` §Step V6).

**Description budget.** `scripts/check-skill-descriptions.mjs` (157 lines) checks the per-description
1024-char budget (`checkDescriptionBudget`, `scripts/lib/skill-description-lint.mjs:89`) and trigger
collisions. There is no total. Rough sum today: about 15.6K chars across 18 skills (frontmatter slice,
2026-12-13). Size-ratchet core: `scripts/lib/size-ratchet.mjs:39,71,91`, used by
`scripts/skill-size-ratchet.mjs`.

### 1.2 Patterns reused vs new

| Reused | For |
|---|---|
| `diffAgainstBaseline` / `updatedBaseline` / `readBaselineState` (`size-ratchet.mjs`) | description budget ratchet |
| `suppressed[]` entries with a structural flag (the `relitigationDeclined` precedent, `ledger.mjs:728`) | `rulingSurvives` on every suppressed entry |
| `_priorRuling` on a kept finding (`ledger.mjs:758`) | carrying `survives:'no'` + evidence to the adjudicator |
| `extractDescription` (`skill-description-lint.mjs:65`) | totalling descriptions |
| `createSnapshotReader` (already passed in `finding-assembly.mjs:474`) | reading files at the audited snapshot for the re-check |

New: `scripts/lib/audit/ruling-recheck.mjs`, `scripts/lib/audit/fix-lifecycle.mjs` (a move plus the
verdict), `scripts/lib/plan-living-sections.mjs`, `scripts/plan-record.mjs`.

### 1.3 Neighbourhood considered

`get-neighbourhood` (k 8, cloud on, coverage `verified`, 2775 eligible): every record banded `review`
(`bandReason: fallback-normalization-uncalibrated`). Nearest: `check-skill-descriptions.mjs::main`
(extended, not duplicated), `ledger.mjs::populateFindingMetadata`. No `precedent`. The adjacent
`finding-verification.mjs` (`extractCitedEntity`, `verifyExistenceFindings`) answers a different question:
whether a finding's *absence claim* is true. It was opened and not reused. Its extractor targets claim
phrasing ("X does not exist"), not the identifiers a ruling cites.

## 2. Proposed Architecture

```mermaid
graph LR
  subgraph audit[audit-orchestration]
    FA[finding-assembly.mjs]
    LH[llm-helpers.mjs]
  end
  subgraph lib[shared-lib]
    RR[audit/ruling-recheck.mjs]
    FL[audit/fix-lifecycle.mjs]
    LG[ledger.mjs]
    PLS[plan-living-sections.mjs]
  end
  FA -->|same recheck closure| LG
  OA[legacy-production-audit.mjs] -->|prepareRulingRecheck once per round| RR
  OA -->|staleTopicIds| LH
  LG -->|suppressReRaises opts.recheck| RR
  LH -->|staleTopicIds| LG
  FA -->|computeFixLifecycleUpdates + verdicts| FL
  LG -.re-export.-> FL
  PR[plan-record.mjs CLI] --> PLS
  CY[/cycle Step 0.5 + loop/] --> PR
  AP[/audit-plan/] --> PR
```

### 2.1 Running record (idea 1)

`plan-living-sections.mjs` (pure):
- `LIVING_SECTIONS`: the five headings, in order: `Progress`, `Surprises & Discoveries`, `Decision Log`,
  `Outcomes & Retrospective`, `Idempotence and Recovery`.
- `findLivingSections(md)` → `{present: string[], missing: string[]}`, matching `## <heading>` exactly,
  outside fenced code.
- `scaffoldLivingSections(md)` → md with only the missing headings inserted after the metadata block, each
  with a one-line italic placeholder. Idempotent (a second call returns its input unchanged).
- `summariseProgress(md)` → `{done: string[], open: string[], stoppingPoint: string|null}` from the
  checkbox list and the last `**Stopping point**:` line.

`plan-record.mjs` (CLI, `CLI_SMOKE_SET` + `--selfcheck-relocation`, `help-guard-run` first import,
`isInvokedAsScript` entry guard, `emit` envelope): `check --plan P` (exit 1 when a section is missing,
JSON lists them), `scaffold --plan P` (atomic write, prints what it inserted), `resume --plan P` (prints
the summary). No `append` subcommand: the model edits the sections as markdown, and a writer CLI would be
an artifact no current requirement needs (right-sizing below).

Skill contract (prose, minimal in SKILL.md, detail in a new `skills/plan/references/living-record.md`):
- `/plan` Phase 6 adds an **always** section *§0 Living record*: the five sections at the top of the plan,
  with Progress items timestamped `(YYYY-MM-DD HH:MM)`, each Surprise carrying an evidence snippet (command
  plus output, or a pinned `file:line`), and Decisions in an `Dn — choice. Rejected: …` shape. Bar: a
  fresh session resumes from the file alone.
- `/cycle --autonomous`: Step 0.5 runs `plan-record.mjs scaffold` and commits the scaffold on its own
  (`plan: scaffold living record`) before Cluster 1's `clusterStartRef` is captured.
  **Two-step checkpoint at each cluster boundary** (a commit cannot carry its own sha):
  1. the cluster's work is committed and its gate clears (Step 4/4.5), giving `CLUSTER_SHA`;
  2. *after* the gate, edit only the plan file: check the cluster in Progress, write
     `**Stopping point**: Cluster <ID> gate-clear at <CLUSTER_SHA>; next: Cluster <ID+1>`, and append that
     cluster's Surprises, Decisions and one Outcomes line. Commit it alone as a **checkpoint commit**
     (`plan: checkpoint cluster <ID>`).
  3. The next cluster's `clusterStartRef` is captured *after* the checkpoint commit, so the plan edit lies
     in no cluster's audit range. The plan file is in no cluster's derived scope, so it never trips
     out-of-scope reconciliation and never stales a `gate-clear` cluster. It is reviewed once, in the
     consolidated final gate's union diff.
  **Boundary commits.** The scaffold commit and every checkpoint commit are *boundary commits*. Resume
  always restarts from the **last verified boundary commit**, and every commit after it is treated as
  un-gated work (audit R3 H2). That covers the three states that have no checkpoint:
  - *scaffold only, or stopped mid-Cluster 1*: the baseline is the scaffold commit (subject exactly
    `plan: scaffold living record`, touching only this plan); Cluster 1 re-runs from implementation, keeping
    any committed work, and its gate audits `scaffold..HEAD`.
  - *stopped mid-cluster N*: the baseline is checkpoint N−1; cluster N resumes and its gate audits from it.
  - *cluster N gate-clear but no checkpoint yet*: the baseline is still checkpoint N−1. Cluster N's gate is
    **re-run** over `checkpoint(N−1)..HEAD` (cheap when nothing changed, and never trusted from memory),
    then the checkpoint is written.
  **Resume** (`--cluster`, `--authorize-stale-reaudit`) runs `plan-record.mjs resume` first and reads
  Progress and Decision Log before touching code. Precedence when the two records disagree: cluster state
  in `.audit/` wins where it exists (it is hash-checked against the derived scope). Where it is absent (a
  fresh worktree), the next cluster's baseline is **the checkpoint commit, not `CLUSTER_SHA`**, so the
  resumed range equals the uninterrupted one (audit R2 H6). `plan-record.mjs resume` derives it: the
  newest boundary commit on HEAD's history (a checkpoint's subject is exactly `plan: checkpoint cluster
  <ID>`, verified to have the recorded `CLUSTER_SHA` as its first parent and to touch only this plan file;
  the scaffold as above). It prints `nextBaselineRef: <boundary sha>` and `resumeCluster: <ID>`. A boundary
  commit that fails verification, or is not an ancestor of HEAD (Step 3a's on-use check), halts resume with
  both records printed. With no boundary commit at all, the plan was never scaffolded: resume says so and
  `/cycle` starts at Step 0.5. It never falls back to `CLUSTER_SHA` and never guesses.
- `/audit-plan`: runs `plan-record.mjs check`. A missing section is one LOW finding (deterministic,
  not model-judged).

### 2.2 Ruling re-check (idea 2)

**What the re-check can and cannot establish (stated limit).** It is a deterministic check of whether
**the code a ruling cites is still there** in the audited snapshot. It cannot prove that the ruling's
*reasoning* still holds (code can keep its names and change behaviour), so `yes` is labelled
`anchors-present`, never "the ruling is correct". The only conclusion strong enough to unsuppress is `no`,
which needs positive evidence that the ruling's subject is gone. Everything short of that is `uncertain`.

`ruling-recheck.mjs` (pure core, all I/O injected):
- `extractRulingAnchors(text)` → up to 8 unique anchors, deterministic first-occurrence order:
  backticked spans; identifiers matching camelCase, PascalCase with an interior capital, `name()` or
  SCREAMING_CASE ≥ 4 chars; repo-relative paths with an extension. A stopword list drops English words and
  CES vocabulary that is not code (`HIGH`, `MEDIUM`, `LOW`, `TODO`, `JSON`, pass names). Each anchor is
  tagged `kind: 'code'` (backticked, `name()`, path) or `kind: 'heuristic'` (bare identifier).
- `recheckRuling(entry, snapshot)` → `{survives:'yes'|'no'|'uncertain', evidence, anchors}`, where
  `snapshot` = `{readFile(path) → string|null|Error, locate(anchor) → string[]|'unknown'}`. The reason text is
  `rulingRationale ?? disproof ?? deferredRationale`. **One evidence contract, evaluated in this order;
  the first rule that applies decides:**
  1. any read errored, the inventory is incomplete, or the round budget is spent → `uncertain`
     (`recheck incomplete`). An I/O fault never unsuppresses and never claims `yes`.
  2. no anchors extracted → `uncertain` (`ruling cites no checkable anchor`).
  3. every anchor is present in at least one affected file → `yes` (`anchors-present`).
  4. some anchor is absent from every affected file but `locate` finds it elsewhere in the snapshot →
     `uncertain` (`moved: <anchor> → <file>`). The code moved: follow it, and never read a missing line as
     proof.
  5. **every** anchor is absent from the whole snapshot, and either ≥ 2 anchors were extracted or the one
     anchor is `kind:'code'` → `no` (`subject gone: <anchors>`).
  6. otherwise (a mix of present elsewhere and gone, or a single heuristic anchor gone) → `uncertain`.
  A deleted affected file is not a rule of its own. Its anchors are simply absent from it, so rules 4–6
  decide (a rename lands on rule 4). Deletion alone is therefore never `no`.
- `prepareRulingRecheck({ledger, repoFiles, readFile, budget})` runs **once per round, before any pass
  prompt is built**, and returns `{recheck, staleTopicIds, stats}`. Revised after audit R2: there is **no
  subprocess and no pathspec**.
  - **The audit target, not a commit.** The auditor reads working-tree files through `safeReadFile`
    (`scripts/lib/audit/finding-lines.mjs:69` uses the same function), so a dirty tree is part of the audit
    target. `readFile` is that function wrapped in a per-round memo, injected by the caller, and the one
    memo is shared by the prompt's stale set and by suppression. The re-check therefore reads exactly the
    bytes the auditor reads. A file that cannot be read → rule 1 for the entries that need it. A concurrent
    edit between setup and assembly is the same exposure the audit itself already has, not a new one.
  - **The search set is the canonical inventory**: `repoFiles` = `listRepoFiles().files`, the
    sensitive-filtered inventory the existence gate already treats as the sole source of file existence.
    A sensitive file is never in it, so it is never opened. `listRepoFiles().complete === false` → rule 4/5
    "absent from the whole snapshot" cannot be established, so those entries are `uncertain`.
  - **Each anchor is tested independently.** A **path** anchor is resolved against the inventory and the
    entry's `affectedFiles` (normalised, exact or suffix match). It is present when the file exists, and is
    never searched for in file contents (audit R3 H1). Every other anchor is tested with
    `content.includes(anchor)`. Overlapping anchors (`foo` and `foobar`) are therefore each answered on
    their own, and "no match" is an ordinary result, never an error.
  - **Round-level bounds, independent of each other**: `maxAnchors` (default 400, deduplicated across
    entries), `maxFiles` (default 5,000), `maxBytes` (default 32 MiB), and `maxScanWork` (default 2×10⁹,
    counted as bytes scanned × pending anchors, so the anchors-times-bytes worst case is bounded: audit R3
    M1). Pending anchors drop out as they are found. Reads are **budget-aware before allocation**: the
    reader stats a file first, and a file larger than the remaining byte budget is not read; the entries
    that depend on it are `uncertain` (audit R3 H4). Affected-file reads count against the same budgets. The search stops at the first exhausted budget, and every
    entry not yet decided is `uncertain` (`recheck budget spent`) and counted. Files are scanned once, in
    inventory order, testing all pending anchors per file, so the cost is one read per file and never one
    scan per anchor.
  - `stats` = `{entries, yes, no, uncertain, anchors, filesScanned, bytes, ms, budgetSpent}`, printed in the
    R2 banner.
- Kill switch: `AUDIT_RULING_RECHECK=off` → `prepareRulingRecheck` returns
  `{recheck:null, staleTopicIds:new Set()}`.

**Hand-off through the round.** `openai-audit.mjs` delegates code-audit pass execution and finalization to
`scripts/lib/audit/legacy-production-audit.mjs`, and `finding-assembly.mjs::assembleFindings` receives a
`FinalizationDataSchema` envelope (`scripts/lib/audit/finalization-contract.mjs`) (Gemini G2). So
`prepareRulingRecheck` is called once at R2+ setup **in `legacy-production-audit.mjs`** (beside where the
ledger is loaded), and the result rides the round context: to the pass prompt builder, and through the
finalization envelope (a new optional field, validated by the schema) to `assembleFindings`.
`legacy-production-audit.mjs` is at 1698 of 1699 baseline lines + 10 tolerance, so its wiring is a few
lines; anything larger goes in `ruling-recheck.mjs`. (1) `buildCachePrompt` (`llm-helpers.mjs:101-104`) receives
`staleTopicIds`, before generation. (2) `finding-assembly.mjs:477` passes the **same** `recheck` closure
to `suppressReRaises`, so prompt and suppression see one set of verdicts from one snapshot. (3) Findings
the re-check unsuppressed are added to the **`exempt`** set given to the cloud FP pass
(`finding-assembly.mjs:716`, today `reopenedSet`), so a statistic cannot re-suppress what a stale ruling
released.

`suppressReRaises(findings, ledger, {…, recheck})`:
- **hard-suppress is unchanged** (REQ-behavioural-0e87124f: three qualifying rulings hard-suppress). The
  re-check never vetoes it. It only **labels** the suppressed record with the verdict of the group's most
  recent ruling (`rulingSurvives`, `rulingEvidence`), so a stale hard-suppress is visible and countable. A
  test linking that requirement is added (its gap today is `untested`).
- **normal suppress branches**: `no` → the finding is **kept**, with
  `f._priorRuling = {topicId, survives:'no', evidence}` and the structural flag `f._rulingStale = true`,
  counted in `reopenTelemetry.rulingStale`. `yes`/`uncertain` → suppressed as today, with `rulingSurvives`
  and `rulingEvidence` on the suppressed record. Reason strings are unchanged (consumers key on structural
  fields, per the `relitigationDeclined` precedent).
- **Never changes**: the `fixed|verified` mechanical reopen (regression detection must not depend on the
  model) and the stage1-mechanical exclusions.
- `recheck` absent → byte-identical behaviour (the golden suite `tests/suppress-rereais-golden.test.mjs`
  stays green unmodified).

`buildRulingsBlock(ledgerPath, passName, impactSet, {staleTopicIds} = {})`: a DISMISSED entry whose
re-check said `no` is **not rendered in the DISMISSED group**, whose header claims a disproof that today's
code no longer supports. That is the r2-audit-mode invariant ("a header may claim only what its ruling
ESTABLISHED"), applied over time. `uncertain` entries render as today.

The per-candidate output row the brief asks for (`survives: yes|no|uncertain`) is `rulingSurvives` on every
suppressed record and `_priorRuling.survives` on every unsuppressed one. That makes it present on every
candidate, reaches `suppression_events` through the existing `suppressed` array, and the R2 post-processing
banner prints `Ruling re-check: Y yes / U uncertain / N no`.

### 2.3 Three-way fix verdict (idea 3)

**What `fixed` can mean for a static auditor (stated limit).** No re-run exploit exists here, so the
strongest positive evidence available is: *the same pass fully re-examined the entry's file this round and
did not re-raise it*. "Not re-raised" alone (today's rule) is absence of evidence, so `fixed` additionally
requires proof that the re-examination happened. A missing line, a closed ticket or an unrelated passing
test never counts.

`fix-lifecycle.mjs`: `computeFixLifecycleUpdates(ledger, currentFindings, changedFiles, round,
{coverage, recheck} = {})` keeps its return contract **additively**: `{updates}` exactly as today, plus a
new `verdicts` key (`{topicId, verdict:'fixed'|'still_broken'|'inconclusive', reason}` per eligible
entry). Callers destructuring `{updates}` are unaffected, the precedent being `reopenTelemetry` on
`suppressReRaises`. `coverage` = `{fileCovered(passName, path) → 'covered'|'not-covered'|'unknown'}`,
answered **per pass and per file** (audit R2 H5): `covered` only when that pass was fully complete
(below) **and** the file's content went into a unit of that pass that completed, **unabridged** (not
truncated, elided or replaced by a summary in prompt assembly). Anything else, including evidence that
cannot be traced, is `not-covered` or `unknown`.
Per eligible entry (session source, scope changed, as today), in order:
1. a current finding matches (`matchesLedgerEntry`, today's `stillRaised`) → `still_broken`, and the A2
   regress path is unchanged;
2. `coverage` given, and `fileCovered(e.pass, f)` is not `covered` for **every** entry `affectedFiles` path
   → `inconclusive`, with reason `pass incomplete` / `file not re-examined` / `coverage unknown`. "Fully
   complete" is `finding-assembly.mjs:231`'s existing `fullyComplete` (status `succeeded` and
   `_mapCompletionRate >= 1`), so a partial map-reduce pass is never complete. A deleted or moved file lands
   here; with `recheck` → moved, the reason names the new location;
3. otherwise → `fixed`, emitting `mark-fixed` as today.
- `coverage` omitted → step 2 is skipped, which is exactly today's behaviour, so every legacy caller and
  test is unchanged. `finding-assembly.mjs` opts in. **Where the evidence comes from** is the one open
  build question. The pass registry gives per-pass completion (`:221-231`). Per-pass per-file "sent
  unabridged" must be recorded where each pass's prompt is assembled (`buildCachePrompt` /
  the map-reduce unit builder) as a `Map<pass, Map<path, 'full'|'abridged'>>` carried on the pass result.
  Phase 5 starts by locating that seam and records it as a Surprise. If a pass's assembly cannot report
  it, that pass's files answer `unknown`, so its entries are `inconclusive`, never guessed and never
  approximated with `changedFiles`. Consequence, stated honestly: until every pass reports coverage, fewer
  entries reach `fixed` than today. That is the intended trade.
- `inconclusive` writes **no** ledger transition: the entry stays open, which is the honest state. The
  banner prints `n fixed · m still broken · k inconclusive (incomplete a, not re-examined b)`.
- `/audit-code` prose: the R2 "is it resolved?" step names the three verdicts and the three non-proofs (a
  missing line, a closed ticket, an unrelated passing test), in `skills/audit-code/references/` with a
  one-line pointer in SKILL.md.

`/ux-lock verify` (D5): `criterionVerdict(item)` in `playwright-runner.mjs`, decided from structured runner
outcomes. `mapCriteriaToItems` additionally carries each item's matched test `statuses` and a
`failureKind` taken from the Playwright JSON report (`error.matcherResult` present → `assertion`;
otherwise `execution`):
- every matching test's **final attempt actually passed** (result status `passed`, and the test's
  `expectedStatus` is `passed`) → `fixed`. A flaky test (an earlier attempt failed, the last passed) is
  `fixed` and flagged `flaky`. A test declared as an expected failure (`test.fail()`, `expectedStatus:
  'failed'`) proves nothing about the criterion, so it is `inconclusive`, whatever its outcome (audit
  R3 H3);
- **any** matching test ended `failed` with `failureKind:'assertion'` (an `expect` evaluated and did not
  hold) → `still_broken`. Assertion failure takes precedence over every other outcome in a multi-test
  criterion, because one proven failure is proof;
- otherwise → `inconclusive`: no matching test, all skipped, `timedOut`, `interrupted`, or `failed`
  without matcher evidence (browser launch, navigation, fixture, collection or runner error). None of these
  establishes the criterion either way.
- The run-level status (`RUN_STATUS` ≠ `OK`) already stops item mapping, so it needs no verdict.
V6 adds the verdict counts beside pass/fail/skipped. `passed`, the store rows and the precedence table are
unchanged.

### 2.4 Description budget (idea 4)

`skill-description-lint.mjs`: `totalDescriptionChars(skillMdByName)` → `{total, perSkill}` (LF-canonical
chars of each extracted description). `check-skill-descriptions.mjs` reads
`.skill-description-budget.json` (`{_description, toleranceChars: 100, files: {total: <n>}}`, the shape
`readBaselineState` requires: a numeric `files` map; Gemini G1) through `readBaselineState`, passing
`{total}` to `diffAgainstBaseline`/`updatedBaseline`, and fails on drift via `diffAgainstBaseline`. `--update-baseline` rewrites it (this
adds the CLI's first flag beyond `--selfcheck-relocation`, so `cli:flags:gate` now guards it and the file
header's "takes no flags" line is corrected). A missing baseline file fails the run (sandbox honesty: never
green having compared nothing).

Lead-phrase pass: rewrite descriptions whose deciding phrase sits past the first sentence, so a host that
truncates still sees what the skill is FOR and what it is NOT. Measured candidates: `explain` and
`harness-retro` both appear cut at about 140 chars in a host listing (this session's skill list ends them
with "…"). Each rewrite keeps every `Triggers on:` phrase (collision check unchanged) and lands at or below
its current length, so the total moves down and is re-baselined in the same commit.

### 2.5 Right-sizing (new structure)

- **Band-aid extreme**: a sentence in `/plan` asking for the sections; a comment in `suppressReRaises`
  saying rulings may be stale; a line in the `/ux-lock` report.
- **Over-engineered extreme**: an LLM re-validator per suppressed finding; a plan-record write API with
  per-section append verbs and a schema; a store column for verdicts; a repo-wide plan-section gate.
- **Chosen**: pure deterministic checks with injected I/O, a 3-verb CLI whose `scaffold` and `resume` are
  what `/cycle` actually calls, report-only verdicts where the store contract is conservative on purpose,
  and one ratcheted number. Each piece serves a current requirement named in the brief.

## 6. Sustainability Notes

- Anchor extraction is the assumption most likely to drift (rationale style changes). It is measured by
  the survives distribution printed every round. A rising `uncertain` share is the signal to improve
  extraction, not to flip D2.
- `recheck` is injected, so a future store-backed or model-backed checker slots in without touching
  `suppressReRaises`.
- The living-section list is one constant, `LIVING_SECTIONS`. Adding a section is a one-line change, and
  scaffold, check and the tests follow it.

## 7. File-Level Plan

| File | Intent | Key exports / change | Why (principle) |
|---|---|---|---|
| `scripts/lib/plan-living-sections.mjs` | create | `LIVING_SECTIONS`, `findLivingSections`, `scaffoldLivingSections`, `summariseProgress` | single source of the section list (#5), pure/testable (#11) |
| `scripts/plan-record.mjs` | create | CLI `check|scaffold|resume` | deterministic hook for `/cycle` and `/audit-plan` (#11, #19) |
| `skills/plan/SKILL.md` | modify | §0 Living record pointer (net-neutral, detail moved) | contract lives once |
| `skills/plan/references/living-record.md` | create | template, field rules, resume bar | progressive disclosure |
| `skills/cycle/SKILL.md` | modify | Step 0.5 scaffold; loop step 4.6 update; resume reads record | |
| `skills/cycle/references/clustered-execution.md` | modify | §Living record at cluster boundaries | |
| `skills/audit-plan/SKILL.md` | modify | one line: run `plan-record.mjs check`, missing → LOW | D4 |
| `scripts/lib/audit/ruling-recheck.mjs` | create | `extractRulingAnchors`, `recheckRuling`, `prepareRulingRecheck` | deterministic, bounded (#11, #17) |
| `scripts/lib/audit/legacy-production-audit.mjs` | modify | one `prepareRulingRecheck` call at R2+ setup; result to prompt builder + finalization envelope | one snapshot per round |
| `scripts/lib/audit/finalization-contract.mjs` | modify | optional `rulingRecheck` field on `FinalizationDataSchema` | the envelope is validated |
| `scripts/openai-audit.mjs` | modify (only if the plan-mode path needs it) | `buildRulingsBlock(…, 'plan')` call at `:989` unchanged otherwise | |
| `scripts/lib/audit/fix-lifecycle.mjs` | create | moved `computeFixLifecycleUpdates` + `buildLifecycleUpdate`, adds `verdicts` | D3, feature folder |
| `scripts/lib/ledger.mjs` | modify | `suppressReRaises` consults `opts.recheck`; `buildRulingsBlock` `staleTopicIds`; re-export from fix-lifecycle | net shrink |
| `scripts/lib/audit/finding-assembly.mjs` | modify | pass `recheck` + `coverage`; add `_rulingStale` findings to the cloud `exempt` set; banner counts (≤ 1000 lines) | |
| `scripts/lib/audit/llm-helpers.mjs` | modify | `buildCachePrompt` takes `staleTopicIds`, passes it to `buildRulingsBlock` | |
| `scripts/lib/playwright-runner.mjs` | modify | `criterionVerdict`; items carry `statuses` + `failureKind` | D5 |
| `scripts/ux-lock-run.mjs` | modify | print verdict counts | |
| `skills/ux-lock/SKILL.md` | modify | V6 verdict line (net-neutral) | |
| `skills/audit-code/SKILL.md` | modify | pointer to the verdict rule (net-neutral) | |
| `skills/audit-code/references/fix-verdict.md` | create | three verdicts, three non-proofs, follow moved code | |
| `scripts/lib/skill-description-lint.mjs` | modify | `totalDescriptionChars` | |
| `scripts/check-skill-descriptions.mjs` | modify | budget ratchet + `--update-baseline` | D6 |
| `.skill-description-budget.json` | create | baseline | |
| `skills/explain/SKILL.md` | modify | lead phrase first | |
| `skills/harness-retro/SKILL.md` | modify | lead phrase first | |
| `docs/reference/r2-audit-mode.md` | modify | §The ruling re-check (survives yes/no/uncertain, D2) | |
| `docs/reference/ratchet-gates.md` | modify | description-budget row | |
| `.file-size-baseline.json` | modify | ledger.mjs ratcheted down | D3 |
| `tests/ruling-recheck.test.mjs` | create | | |
| `tests/ruling-recheck-e2e.test.mjs` | create | one stale ruling through prompt, suppression, cloud pass and output | |
| `tests/hard-suppress-requirement.test.mjs` | create | links REQ-behavioural-0e87124f | |
| `tests/fix-lifecycle-verdict.test.mjs` | create | | |
| `tests/plan-living-sections.test.mjs` | create | | |
| `tests/skill-description-budget.test.mjs` | create | | |
| `tests/playwright-runner-verdict.test.mjs` | create | | |

### 7b. Implementation Phases

**Phase 1 — living-sections lib + CLI**: pure module, CLI with relocation smoke and help guard, tests,
`CLI_SMOKE_SET` entry. Files: `scripts/lib/plan-living-sections.mjs` (create),
`scripts/plan-record.mjs` (create), `tests/plan-living-sections.test.mjs` (create),
`scripts/lib/sync-entry-lists.mjs` (modify), `scripts/lib/sync-isolation-verify.mjs` (modify),
`scripts/.cli-catalog.json` (modify).

**Phase 2 — skill contract for the record**: `/plan` §0, `/cycle` Step 0.5 + boundary update + resume,
`/audit-plan` check line. All net-neutral against the skill size ratchet. Files: `skills/plan/SKILL.md`
(modify), `skills/plan/references/living-record.md` (create), `skills/cycle/SKILL.md` (modify),
`skills/cycle/references/clustered-execution.md` (modify), `skills/audit-plan/SKILL.md` (modify).

**Phase 3 — ruling re-check core**: Files: `scripts/lib/audit/ruling-recheck.mjs` (create),
`tests/ruling-recheck.test.mjs` (create), `tests/hard-suppress-requirement.test.mjs` (create).

**Phase 4 — wire into suppression + rulings block, move fix lifecycle**: Files: `scripts/lib/ledger.mjs`
(modify), `scripts/lib/audit/fix-lifecycle.mjs` (create), `scripts/lib/audit/finding-assembly.mjs`
(modify), `scripts/lib/audit/llm-helpers.mjs` (modify), `scripts/lib/audit/legacy-production-audit.mjs` (modify),
`scripts/lib/audit/finalization-contract.mjs` (modify),
`.file-size-baseline.json` (modify), `docs/reference/r2-audit-mode.md` (modify),
`tests/ruling-recheck-e2e.test.mjs` (create).

**Phase 5 — three-way fix verdict**: Files: `scripts/lib/audit/fix-lifecycle.mjs` (modify),
`tests/fix-lifecycle-verdict.test.mjs` (create), `skills/audit-code/SKILL.md` (modify),
`skills/audit-code/references/fix-verdict.md` (create).

**Phase 6 — verify verdict**: Files: `scripts/lib/playwright-runner.mjs` (modify), `scripts/ux-lock-run.mjs`
(modify), `skills/ux-lock/SKILL.md` (modify), `tests/playwright-runner-verdict.test.mjs` (create).

**Phase 7 — description budget + lead phrases**: Files: `scripts/lib/skill-description-lint.mjs` (modify),
`scripts/check-skill-descriptions.mjs` (modify), `.skill-description-budget.json` (create),
`skills/explain/SKILL.md` (modify), `skills/harness-retro/SKILL.md` (modify),
`docs/reference/ratchet-gates.md` (modify), `tests/skill-description-budget.test.mjs` (create).

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run skills:check`,
`npm run skills:size:gate`, `npm run size:ratchet:gate`, `npm run plans:index`, `npm run check`,
`npm test`; update this plan's living sections; `npm run guards:preflight` then `git push --no-verify`.

## 8. Risk & Trade-off Register

- **D2's recall cost.** `uncertain` still suppresses, so a stale ruling with no anchor keeps hiding a real
  re-raise. Continued suppression hides the very outcome that would measure its error, so the follow-up is
  a **sampled adjudication**, not a reopen count. Protocol: the suppressed record carries a stable identity
  (`topicId` + the finding's `_hash`) and `rulingSurvives`. After ≥ 200 `uncertain` rows exist in
  `suppression_events`, draw a uniform sample of 30 (seeded, seed recorded). Only runs whose audit target is
  reproducible are eligible (clean tree: `audited_sha` = `audited_tree`). Dirty-tree runs are excluded,
  and the count excluded is reported beside the denominator (audit R3 M2). A reviewer who is not the
  auditor (the adjudicator worksheet path) judges each against the code at its run's `audited_sha`:
  "would the ruling still be correct?". The denominator is the sample. If ≥ 4 of 30 (≈ 13%) are
  wrongly suppressed, propose flipping `uncertain` to unsuppressed (Louis decides). Results go to
  `docs/research/`, apart from ordinary suppression outcomes. Recorded in
  `docs/reference/r2-audit-mode.md`. (Audit R1: M1.)
- **False `no` from extraction noise.** A prose word that looks like an identifier ("JavaScript") and
  appears nowhere in code would read as "subject gone" and reopen a dismissal. Mitigations: the stopword
  list; rule 5 needs **every** anchor gone from the whole snapshot, and ≥ 2 anchors or a `code`-kind one, so
  a single heuristic token never unsuppresses; and a `no` only *reopens for adjudication* (the finding is
  kept with its prior ruling attached). It is never auto-accepted. Fixtures include real rationales from
  the local ledger scan (at least one derived from an actual stored row, per AGENTS.md §prose↔code seam).
- **Re-check cost.** Measured, not asserted: §9 benchmarks `prepareRulingRecheck` on the largest local
  ledger (by entry count), synthetic and worst-case ledgers against this repo's tree. Objective: p95 × 3 ≤ 5%
  of the measured median R2 audit round on this branch. Above that, lower the budgets before shipping. The banner prints
  `recheck: N anchors, G greps, T ms` every round.
- **ledger.mjs / openai-audit.mjs / finding-assembly.mjs headroom** (1274/1276, 1325/1331, 998/1000
  lines): every new branch body lives in `ruling-recheck.mjs` or `fix-lifecycle.mjs`. The callers gain only
  argument changes on existing lines plus a small number of new lines, paid for by the fix-lifecycle move
  (D3). If that is not enough, more of `suppressReRaises`'s branch bodies move out. Never a baseline raise
  (a raise needs Louis).
- **Description rewrites change selection.** Triggers are kept verbatim, and `claude plugin eval . --tag
  pilot --runs 1 --ablation none` is the cheap smoke if a rewrite touches a pilot skill. Neither `explain`
  nor `harness-retro` is in the pilot today; verify at implementation.
- **Deferred**: re-checking cloud FP patterns (no per-ruling reason exists); storing verdicts in a column
  (no consumer reads them yet).

## 9. Testing Strategy

Unit (Tier 2, deterministic seams):
- `ruling-recheck`: extraction (backticks, camelCase, `fn()`, CONSTANT, paths; stopwords dropped; cap 8;
  stable order; `code`/`heuristic` kinds); each of the six precedence rules, with a fake snapshot; a read
  or search error → `uncertain`; a single heuristic anchor gone → `uncertain`; moved → `uncertain` with
  evidence; deleted file with anchors elsewhere → `uncertain`; round budget spent → `uncertain`; fixtures
  from real stored rationales, including one where behaviour changed but names did not (expected `yes`,
  documenting the stated limit).
- `prepareRulingRecheck` with an injected inventory and a counting `readFile`: a **dirty** working-tree edit
  that removes an anchor **does** change the verdict (the re-check sees what the auditor sees); a rename →
  `uncertain` (moved); a sensitive file containing an anchor is never read (not in the inventory; the
  counting reader proves it was never called with that path); overlapping anchors `foo`/`foobar` in
  different entries each answer correctly; an anchor with no match anywhere is an ordinary `no`, not an
  error; an incomplete inventory → `uncertain`; a path anchor naming an existing file that no content mentions →
  present; a file larger than the whole byte budget is never read (the stat-first reader) and its entries
  are `uncertain`; each of `maxAnchors`/`maxFiles`/`maxBytes`/`maxScanWork` exhausted →
  the undecided entries are `uncertain` and counted; every file is read at most once per round.
- `suppressReRaises` with `recheck`: `no` keeps the finding with `_priorRuling.survives:'no'` and
  `_rulingStale`; `yes` and `uncertain` suppress with `rulingSurvives`; **hard-suppress stays suppressed
  under `no`**, only labelled (the requirement test); `fixed` mechanical reopen unaffected; `recheck`
  absent → the golden suite unchanged (red-then-green: run the new `no` test against the unwired code
  first and see it fail).
- `buildRulingsBlock` with `staleTopicIds` omits the entry from DISMISSED only.
- **End-to-end** (`ruling-recheck-e2e`): one dismissed ruling whose subject was deleted. Assert that it is
  absent from the rendered rulings block, kept by local suppression, not re-suppressed by the cloud FP pass
  (it is in `exempt`), and present in the final findings with `_priorRuling.survives:'no'`.
- `fix-lifecycle`: incomplete pass (`succeeded` but `_mapCompletionRate` 0.5) → `inconclusive`, no
  `mark-fixed`; a succeeded pass whose audited set excludes the file → `inconclusive`; a deleted file →
  `inconclusive`; full coverage → `fixed`; matched → `still_broken`; `coverage` omitted → today's updates
  exactly; a re-export identity test (`ledger.computeFixLifecycleUpdates ===
  fixLifecycle.computeFixLifecycleUpdates`); legacy `{updates}` destructuring unchanged.
- `plan-living-sections`: detect, ignore headings inside fences, scaffold idempotence (byte-identical
  second run), summarise; CLI exit codes; `--help` read-only.
- `criterionVerdict`: each mapping, from fixture Playwright JSON reports: an assertion failure
  (`matcherResult` present) → `still_broken`; a launch or navigation error, a timeout, an interrupt, a
  skip, no test, or an expected-failure test → `inconclusive`; a flaky pass → `fixed` + `flaky`; a multi-test criterion with one assertion failure and one timeout →
  `still_broken` (precedence).
- Recovery states, against a temp git repo: scaffold-only, mid-Cluster-1, mid-cluster-N and
  gate-clear-without-checkpoint each yield the boundary baseline named in §2.1.
- Checkpoint protocol, against a temp git repo: `plan-record.mjs resume` picks the last stopping point and
  prints `nextBaselineRef` = the checkpoint commit; the derived range `nextBaselineRef..HEAD` equals the
  range an uninterrupted run would audit; refusal (non-zero exit, both records printed) when the checkpoint
  is missing, its first parent is not `CLUSTER_SHA`, it touches another file, or it is not an ancestor.
- `fix-lifecycle` coverage: an entry whose file reached a *different* pass but not its own →
  `inconclusive`; a file sent abridged → `inconclusive`; `unknown` coverage → `inconclusive`.
- Description budget: total computation; drift up fails, un-rebaselined shrink fails, missing baseline
  fails, within tolerance passes (each seen failing once).

**Proof plan** (`skills/plan/references/proof-oracle.md`):

| Behaviour change | Oracle | Pass condition | Report evidence |
|---|---|---|---|
| stale ruling no longer suppresses | red test `recheck no → kept` | fails on `284afc65`, passes after | test names + red/green runs |
| re-check is bounded and deterministic | replay over the 328 local ledgers against this repo's tree at HEAD | identical verdicts on two runs; each file read ≤ once per ledger | distribution `yes/uncertain/no` in the PR body (measured, with the command) |
| re-check latency fits | benchmark: largest local ledger, a synthetic 2,000-entry ledger, a repeated-anchor ledger naming 1,000 distinct files, and 400 never-matching anchors (worst case); 5 runs each | p95 × 3 ≤ 5% of the median wall time of this branch's own R2 code-audit rounds (measured from their stderr logs), and no budget hit on the real ledger | p50/p95, the baseline median and budget hits in the PR body (measured) |
| incomplete pass never marks fixed | red test | as above | |
| a fresh session resumes from the plan | `plan-record.mjs resume` on this plan from a clean worktree | prints the open clusters and stopping point | output in the PR body |
| description total ratchets | four gate tests | each fails before the code exists | |

## 11. Execution Clustering

- **Cluster A** — Phases 1-2 — fix-gate: yes
  - Coupling: the CLI's verbs (`scaffold`, `resume`, `check`) are exactly what the Phase 2 skill prose
    calls. Auditing them together checks the prose↔code seam (names, exit codes, section headings).
  - author-tier: standard
- **Cluster B** — Phases 3-5 — fix-gate: yes
  - Coupling: one re-check closure feeds suppression, the rulings block and the fix verdict (moved-code
    evidence), and the fix-lifecycle move shares `ledger.mjs`'s line budget with the suppression wiring.
  - author-tier: frontier
- **Cluster C** — Phases 6-7 — fix-gate: final
  - Coupling: both are small report-or-ratchet additions to independent CLIs, each net-neutral on skill
    size. Grouped to share one audit and the close-out regenerate.
- **Final gate**: consolidated Gemini review over the union diff `origin/main...HEAD`.

## Audit trail

- `/audit-plan` (GPT, `--mode plan`), SID `audit-plan-1797160547444-71164`. R1 SIGNIFICANT_GAPS, H8 M1: 9/9
  accepted. R2 NEEDS_REVISION, H6 M1: 7/7 accepted. R3 NEEDS_REVISION, H4 M2: 6/6 accepted. Stopped at the
  3-round default: acceptance stayed at 100%, but R3's findings were implementation-level (bounds, edge
  states, fixture shapes), which the code audit verifies against real code.
- Gemini final review, round 1: APPROVE (gate `approve`, blocking 0, debt 2: G1, G2, both MEDIUM and
  non-blocking). Folded into §2.2, §2.4 and §7 the same day.
