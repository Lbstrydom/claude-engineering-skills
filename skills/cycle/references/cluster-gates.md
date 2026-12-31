---
summary: Cluster rules: preflight, loop, scoring, tests, outcomes.
---

# Cluster gates — the rules Step 0.7, Step 3 and Step 3C apply

Preflight, classification and test runs are **read-only/idempotent** (re-run after a compaction). Implementing, fixing,
`finalize-outcomes` and commits are
**side-effecting**: never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

Every rule here binds a run that has a §11 block, or runs `--autonomous`.
`SKILL.md` keeps the loop and its commands. History and measurements:
`clustered-execution.md`.

## Clustering preflight — the checks (Step 0.7)

Check:

- **partition** — every §7b implementation phase in exactly one cluster; none omitted/duplicated; close-out outside the phase set;
- **contiguous** ascending cluster ranges (grammar rule 1);
- every `fix-gate` value in `{yes, final, none}`; `Coupling:` present on each cluster;
- trailing `Final gate` line present;
- **derived scope** (member `Files:` + tagged `Additional files:`) is non-empty and fully intent-tagged, validated **per cluster against that cluster's `gateStatus`** in the state record, NOT the global `/cycle` mode: a `pending`/absent cluster uses pre-implementation expectations (`(modify)`/`(delete)` resolve on disk; `(create)` has a resolvable parent dir, no collision, no sensitive-path); an `audited`/`gate-clear`/`stale` cluster uses post-implementation expectations (`(create)`/`(delete)` already done — no false collision on resume).

## Implementation gate bullets (Step 3)

- **No §11 block + `--autonomous`** → **degenerate single-cluster autonomous path**
  (do NOT silently fall back to the pause — that contradicts the explicit
  `--autonomous`). A plan below the §7b Gate-1 / §11 threshold is small + cohesive by
  construction, so treat its **entire** implementation as ONE implicit cluster and run
  the Step 3C loop over it: implement → Step 3C's audit block, with the plan's declared files as its scope
  file (it passes `--files`; a bare `/audit-code` or `--scope diff` audits every uncommitted file) →
  fix-gate to convergence → the **mandatory** consolidated Gemini gate (Step 3C.2) →
  close-out → ship. Print one line up front so it's never silent:
  `plan below the §11 threshold — implementing inline as a single unit (no clustering).`
  The same within-cluster auto-fix authorization applies; a fix needing files outside
  the plan's declared `§7`/`§7b` scope still **stops** for confirmation.
- **§11 block + default (no `--autonomous`)** → still pauses, but prints the
  cluster plan as implementation guidance and instructs the operator to
  **implement only the next cluster**, then resume with `/cycle code <plan>
  --cluster <ID>` (the `--cluster` arg is **required** on every human resume
  — `/cycle` does not auto-divine the next cluster). On resume, Step 4 runs
  the **per-cluster** audit (see Step 3C). If the operator implemented
  several clusters at once (per-cluster isolation impossible), `/cycle` says
  so and falls back to a single union-diff audit.
- **§11 block + `--autonomous`** → enter **Step 3C** (the implement-and-audit
  cluster loop). This is the explicit authorization that relaxes the
  "never auto-fix" hard rule, scoped to within-cluster fixes.

## 4a — in-cluster scoring (Step 3C fix-gate)

**4a. The gate scores IN-CLUSTER findings only — otherwise no cluster but the last can ever pass** (→ `references/clustered-execution.md` §4a — read when in-cluster scoring is challenged). Classify every finding by the cluster owning its cited file — mechanical, from the derived scopes:

| Cited file is in… | Class | Effect on THIS gate |
|---|---|---|
| this cluster's derived scope | `in-cluster` | **gates** — fix it, pre-existing or not |
| a **later** cluster's derived scope | `deferred-declared` | does not gate; **must be zero at the final gate** |
| an **earlier** cluster's derived scope | `regression` | **gates** — that cluster is now `stale`; go to step 5 |
| **no** cluster's derived scope | `out-of-scope` | unchanged: fail closed per step 3 |

Three properties stop this becoming an escape hatch, and all three are load-bearing: **(1)** deferral is *bounded* — `deferred-declared` means "owned by a LATER cluster", and the final cluster has none, so the bucket is empty there by construction and every deferred completeness finding must be satisfied before Step 3C.2; **(2)** *"pre-existing" is still not a defer reason* — these buckets are about plan SCHEDULE, never authorship, so AGENTS.md's impact test applies unchanged to anything in-cluster; **(3)** the classification is *derived*, never argued — a finding cannot be talked into a friendlier bucket. **Every `deferred-declared` finding is listed in the cluster's hand-back summary with the cluster that owns it** — a deferral nobody can see is indistinguishable from a dismissal.

## Convergence test scope

**Convergence test scope — run the BROADEST suite, not unit-only (load-bearing for destructive clusters).** When "iterate to green" runs the project's tests at the cluster boundary, run every suite the repo defines, unit, integration and end-to-end: one `test:all` / `test` script only when its body shows it includes them (a name such as `test:integration` or `test:e2e` does not imply inclusion), otherwise each suite's command; **never `test:unit` alone** (→ `references/clustered-execution.md` §Why the broadest test suite — read when a unit-only green is proposed). A cluster is "green" only when the integration tier passes; a `test:unit`-only green on a destructive cluster is a false-green and does **not** clear the fix-gate.

## 4.5 — Finalize outcomes

**Finalize outcomes (deterministic capture — WS1)**: once the cluster's audit has converged AND its findings are triaged (the adjudication ledger carries terminal `accepted`/`dismissed`/`severity_adjusted` outcomes), call **once** per converged audit:
```bash
node scripts/cross-skill.mjs finalize-outcomes --run-id "$CLOUD_RUN_ID" --ledger "$FINAL_LEDGER_JSON" --result "$FINAL_ROUND_RESULT_JSON"
```
The `run-id` is the audit's `_cloudRunId` (on the `--out` JSON); → `references/clustered-execution.md` §4.5 — read when asked what it captures. Cloud-off → it no-ops with a hint; an unknown run-id is a hard error. Skip only when the audit produced no cloud run (cloud off).

## After the loop — stale clusters

**After the loop**: if any `gate-clear` cluster went `stale`, **halt + summarize**; resume only with `--authorize-stale-reaudit`, which re-processes exactly the stale clusters (their out-of-scope reconciliation ignores files owned by *other* clusters, since later clusters legitimately committed since the old baseline). No autonomous loop-back.

## The cluster loop (Step 3C)

State-driven + resumable: read state first, **skip `gate-clear` clusters**.
For each remaining cluster in declared order:

1. **Implement** the cluster's member-file phases.
2. **Budget**: no runtime splitting in v1 — `/audit-code` on the derived scope handles large diffs itself. `/cycle` only enforces **never merge** across a declared boundary.
   - **Author-tier** (telemetry only, never routes) → `clustered-execution.md` §Optional author-tier — read when a cluster has `author-tier:`.
3. **Audit envelope**: capture `clusterStartRef` (`vcs.gitCommitSha`) when implementation begins, write the cluster's derived scope one-path-per-line to a scope file, then run the two commands below. On a resume with no recorded `clusterStartRef`, require `--baseline-ref <sha>` or fall back to union-diff — **never** default the base to HEAD (empty diff = silent skip). Round policy is `/audit-code`'s cap; on exit 4 `META_*` run its printed debt command (`meta-review.md`).

   > **`--files` is the ONLY flag that scopes the audit** (`--changed`/`--diff` never bound what the model
   > reads), and it is the declared scope ∩ what CHANGED — never compute it by hand
   > (→ `clustered-execution.md` §Why `--files` — read when the scope flags are questioned).

(The two-command block is in `SKILL.md`, Step 3C.) The first call resolves the base and builds the reconciliation set, the
allowlist (declared ∩ changed, on disk), admission, the patch and the audit argv. The second call, the same plus `--audit`,
recomputes the scope and runs the WHOLE argv it built; never hand-build audit flags (a hand copy dropped `--base`). It exits
with the audit's code. In that argv `--files` is the scoping allowlist, `--changed` is R2+ reopen detection and `--diff` is
hunk evidence (neither scopes), and `--base` stamps `_diffBase` for the final reviewer.

   Use the returned sets as returned. `emptyAllowlist: true` → the consolidated gate, never a vacuous pass. Each
   `unchangedDeclared` path: over-declared or a MISSED edit? Settle it before the cluster is done → `clustered-execution.md` §Two sets.
4. **Fix-gate**: `fix-gate: yes` → reach `/audit-code` convergence (`HIGH==0 && MEDIUM<=2 && quickFix==0`) **over this cluster's IN-CLUSTER findings** (see 4a) before the next cluster; `none` skips; `final` defers to the consolidated gate. Within-cluster fixing is authorized; a fix needing files **outside** the cluster's scope → **stop** for confirmation (mark any touched `gate-clear` cluster `stale`). Persistent non-convergence → hand back with a summary.
   - **3a. `clusterStartRef` is validated ON USE.** Run
     `git merge-base --is-ancestor <clusterStartRef> HEAD` before it becomes a
     diff base. On a non-ancestor (a concurrent session moved HEAD), halt and
     report; never demote to the dirty-aware default (it widens the range).
     → `clustered-execution.md` §3a — read when the base check is questioned.
   - **4a. The gate scores IN-CLUSTER findings only** (`in-cluster` and `regression` gate; a later cluster's is `deferred-declared`, zero by the final gate; `out-of-scope` fails closed) — and a cluster is "green" only on the BROADEST test suite, never `test:unit` alone. Read from §4a above before the first cluster's fix-gate: the classification table, the test command, outcome capture and stale clusters.
4.5. **Finalize outcomes** once per converged audit (`finalize-outcomes`, command in the same file).
5. **After the loop**: if any `gate-clear` cluster went `stale`, **halt + summarize**; resume only with `--authorize-stale-reaudit`.
