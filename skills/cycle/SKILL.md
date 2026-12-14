---
name: cycle
description: |
  End-to-end feature cycle orchestrator. Runs the full skill chain in
  sequence: /plan → /audit-plan → (wait for human implementation) →
  /audit-code → /persona-test (if frontend/full-stack) → /ux-lock (if
  fixes shipped) → /ship-checked. Use when starting a new feature or non-trivial
  fix and you want the whole workflow on autopilot. Supports resuming from
  an existing plan or straight to code-audit, per-step skips, max-round
  pass-through, an opt-in autonomous mode that implements + audits each
  plan cluster (the default still pauses for the human), and a remediate
  mode that fixes triaged persona-test/audit findings against an accepted
  plan with a focused audit and a rerun of only the affected journeys.
  Triggers on: "run the full cycle", "do the whole flow", "plan + audit
  + ship", "feature cycle", "remediate the persona findings", "/cycle".
  Full command syntax: see the Usage section in this skill.
allowed-tools: Bash(node scripts/cross-skill.mjs preview-gate --format human)
---

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
Usage: /cycle <task-description>          — Full chain from scratch
Usage: /cycle plan <plan-file>            — Skip /plan only; still audits the plan, then the implementation gate
Usage: /cycle code <plan-file>            — Skip to code-audit-then-ship (plan accepted, code written)
Usage: /cycle remediate <plan-file> --from persona-test <report.md> [--persona-url <url>]  — Fix triaged P0/P1s against an accepted plan; focused audit; rerun affected journeys only
Usage: /cycle remediate <plan-file> --from audit <result.json>   — Same, sourcing HIGH findings from an audit result
Usage: /cycle <plan-file> --no-persona    — Skip persona-test step
Usage: /cycle <plan-file> --persona-url <url> — Explicit persona-test target (local dev server, no PERSONA_TEST_APP_URL needed)
Usage: /cycle <plan-file> --no-uxlock     — Skip ux-lock step (no UI changes)
Usage: /cycle <plan-file> --no-ship       — Stop after audit; don't commit or push
Usage: /cycle <plan-file> --max-rounds N  — Pass through to /audit-plan and /audit-code
Usage: /cycle --autonomous <plan-file>    — Opt-in: implement + audit each §11 cluster; stops before ship: no push, PR or side session (Step 7)
Usage: /cycle --autonomous <plan-file> --ship  — Also push the branch + open ONE PR (never merge)
Usage: /cycle code <plan-file> --cluster <ID> [--baseline-ref <sha>]  — Resume one declared cluster (human clustered path)
Usage: /cycle --autonomous <plan-file> --authorize-stale-reaudit      — Resume a halted autonomous run; re-process stale clusters
```

# Feature Cycle Orchestrator

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/cycle/SKILL.md` in full before continuing — the later steps still apply.

Chains the existing atomic skills into one workflow so you don't have to
remember which to invoke when. Each step is a delegation to the
underlying skill — this orchestrator just sequences + waits.

**This skill does NOT duplicate logic from the atomic skills**. If you
want fine control over a single step, invoke that step's skill directly
(`/audit-code`, `/audit-plan`, etc.). Use `/cycle` when you want the
golden-path workflow without thinking about it.

<!-- host-contract: no-dispatch; preserves=step-order,step3-pause,skip-flags,blocked-propagation -->

> **On a host with no skill-to-skill dispatch, delegate INLINE.** Claude Code
> can invoke `/audit-code` as a command; VS Code Copilot reads the same
> `.claude/skills/` tree but has no documented mechanism for one skill to
> invoke another. Where a step below says "invoke `/x`", such a host instead
> **opens `.claude/skills/x/SKILL.md` and follows it in place**, then returns here and
> continues with the next step. **Read `references/no-dispatch.md` before the
> first inlined step**: pass each skill its arguments explicitly, and keep the four
> invariants (step order, the Step 3 pause, skip flags, blocked propagation).

---

## Step 0 — Parse Input

> **A prerequisite that does not resolve is a stop, not a mid-flow death.**
> /cycle pays for /plan before any audit, so resolve the audit prerequisites
> HERE: hydrate the helper scripts, then run `node scripts/check-setup.mjs` and
> read `audit route:` and `degraded audits:`. A fresh worktree has no keys — the
> route comes from `~/.audit-loop.env`. If one is absent,
> `references/prerequisite-ladder.md` decides: hydrate and retry, the labelled
> substitute (not when `degraded audits: forbidden`), or `AUDIT_NOT_RUN` and
> stop. Say so before generating the plan, and carry the `AUDIT_DEGRADED` /
> `AUDIT_NOT_RUN` label into Step 6's ship handoff.

| Input shape | Mode |
|---|---|
| `/cycle <task description>` (no file path) | **FULL** — generate plan, audit it, wait for impl, audit code, ship |
| `/cycle plan <plan-file>` | **SKIP_PLAN** — plan exists; skip Step 1 only. Audit it (Step 2), then the Step 3 implementation gate (pause, or implement under `--autonomous`), audit code, ship |
| `/cycle code <plan-file>` | **SKIP_TO_CODE** — plan accepted + impl exist; skip Steps 1–3; audit code, validate UX, ship |
| `/cycle remediate <plan-file> --from <persona-test\|audit> <report>` | **REMEDIATE** — plan accepted; skip Steps 1–2; triage the report, focused fixes, focused audit, rerun affected journeys, ship — see Step R |
| `/cycle <plan-file>` (no `plan`/`code` keyword) | **AUTO** — detect by checking if any new code exists since plan was written |

**`/audit-plan` is never skipped by inference.** Only the explicit `code` or
`remediate` keyword skips it — typing it is the operator's declaration that the
plan is accepted. `/cycle` does not auto-detect "already accepted and unchanged"
(no record identifies the approved plan *content*) → `references/remediate-mode.md`
§"The accepted-plan skip" — read when asked to skip /audit-plan by inference.

Optional flags:
- `--no-persona` — skip /persona-test (use when no live URL or backend-only)
- `--persona-url <url>` — explicit persona-test target. Use this for a repo that
  only sets `PERSONA_TEST_APP_URL` for CI/PR-preview but runs a normal local dev
  server otherwise (Step 5 would silently skip without it — see Step 5).
- `--no-uxlock` / `--no-ship` / `--max-rounds N` — see Usage
- `--autonomous` (alias `--implement`) — **opt-in**: autonomously implement + audit each §11 cluster, or the whole plan as one unit when it has no §11 block (Step 3 table). Step 7 stays the human's `/ship-checked`.
- `--ship` — with `--autonomous`: Step 7 may push + open ONE PR, never merge. Absent, nothing is pushed or published.
- `--cluster <ID>` — implement/audit a single declared cluster (human resume path).
- `--baseline-ref <sha>` — audit baseline for a resume where no `clusterStartRef` was captured (work already committed).
- `--authorize-stale-reaudit` — resume a halted autonomous run by re-processing exactly the `stale` clusters.
- `--no-cluster` — ignore any §11 block; fall back to the single-audit path.
- `--from persona-test <report.md>` | `--from audit <result.json>` — REMEDIATE only, required: the findings source. `--include-p2` widens the persona triage to P2.

**§11 detection**: parse the target plan for an `## 11. Execution Clustering`
block. If present (and not `--no-cluster`), set `hasClustering` and parse
the clusters + each cluster's derived file scope. This activates the
clustered-execution path (Step 0.7 preflight + Step 3 branch). Absent → the
classic linear flow below, unchanged.

Show kickoff card:

```
═══════════════════════════════════════
  /cycle — [MODE]
  Steps: plan → audit-plan → audit-code → persona-test → ux-lock → ship
  Skipped: --no-persona, --no-uxlock
═══════════════════════════════════════
```

(REMEDIATE's card reads `Steps: triage → fix → focused audit-code → rerun journeys → ux-lock → ship`
and `Skipped: plan, audit-plan (plan declared accepted by the remediate keyword)`.)

---

## Step 0.5 — Cross-plan coordination check (nudge, not a gate)

Whenever a target plan file already exists (`SKIP_PLAN`/`SKIP_TO_CODE`/`REMEDIATE`/`AUTO`
modes — anything but a fresh FULL run, where the plan doesn't exist yet), run
it before implementation or shipping proceeds:

```bash
node scripts/check-plan-status.mjs --check-deps "$PLAN"
```

This reads the plan's own `- **Depends on**: <path>` lines (plan/SKILL.md
Phase 7) — the structured form of a "wait for Cluster X to land first"
coordination note — against each referenced plan's current `Status:` line.
Exit is always 0 and the output goes to stderr only, so it never blocks the
run; a printed `unmet` line means a declared ordering dependency has not
landed yet. **Read it and decide by hand** whether to proceed, hold, or
sequence with whoever owns the other plan — this only makes the note visible,
it cannot know whether proceeding anyway is actually safe.
→ `references/orchestration-rationale.md` §Step 0.5 — read when the check's purpose is questioned.

---

## Step 0.6 — Living record (autonomous)

Scaffold, checkpoint and resume the plan's record → `references/clustered-execution.md` §Living record.

---

## Step 0.7 — Clustering preflight (when `hasClustering`; fail-closed)

Validate the §11 block **before any execution** — `/cycle code <plan>`
reaches here without having passed `/audit-plan`, so this is the
execution-time safety net (the second of two validation layers).

Run the five checks in `references/cluster-gates.md` §Clustering preflight before any cluster work.

**On any failure**: stop, present the defect, offer (1) correct the plan or
(2) `--no-cluster` fallback to the single-audit path. Never silently
proceed with a malformed block.

---

## Step 1 — Plan (FULL mode only)

Invoke `/plan <task description>`. The unified `/plan` skill auto-detects
scope (backend / frontend / full-stack) and produces one consolidated
plan document at `docs/plans/<descriptive-name>.md`.

**On failure**: surface the error and abort. Don't proceed to audit.

---

## Step 2 — Audit Plan

Invoke `/audit-plan <plan-file>`. Iteratively refines the plan with
GPT + Gemini final gate. Max 3 rounds; rigor-pressure stop.

**On verdict**:
- `APPROVE` (Gemini) → proceed to Step 3
- `CONCERNS` after Gemini round 2 (cap) → present to user, ask: "Plan has remaining concerns from final review. Proceed to implementation anyway, fix the plan first, or stop?"
- `REJECT` → present to user, recommend stopping the cycle to revise

---

## Step 3 — Implementation gate (branches on mode)

**Decision table (one source of truth — the bullets below elaborate).** The gate is a
pure function of three inputs: the parsed mode, whether the plan carries a §11 block
(`hasClustering`), and the `--autonomous` flag. Only `SKIP_TO_CODE` means the human
already implemented, so only it bypasses the gate (straight to Step 4 audit).
`SKIP_PLAN` skips Step 1 alone — its plan has been audited in Step 2 but not
implemented, so it meets this gate exactly like FULL. `REMEDIATE` never reaches
this step; its own remediation gate is Step R.

| Mode | `hasClustering` | `--autonomous` | Action |
|---|---|---|---|
| FULL / SKIP_PLAN (plan generated/audited, not yet implemented) | no | no | **Pause** for the human (card below) |
| FULL / SKIP_PLAN | no | **yes** | **Degenerate single-cluster autonomous** (whole plan as one unit) |
| FULL / SKIP_PLAN | yes | no | **Pause** + print cluster guidance; resume `--cluster <ID>` |
| FULL / SKIP_PLAN | yes | **yes** | **Step 3C** clustered autonomous loop |
| SKIP_TO_CODE (already implemented) | any | any | **Empty-diff guard first** (below); then **no gate** — go to Step 4 audit (per-cluster if `--cluster`, else union diff) |

- **No §11 block + default (no `--autonomous`)** → `/cycle` **pauses here** for
  the human to implement; output the "paused at implementation gate" card below.
- **Before acting on a §11 block or `--autonomous`**, read
  `references/cluster-gates.md` §Implementation gate bullets. With no §11 block,
  `--autonomous` runs the whole plan as one cluster, never a silent pause. With a
  §11 block and no `--autonomous`, the pause resumes with the **required**
  `--cluster <ID>`.
- **SKIP_TO_CODE empty-implementation guard (do this BEFORE auditing).**
  `code` assumes the human already implemented — but an *approved-but-unimplemented*
  plan (e.g. resumed straight after `/audit-plan`, zero commits since) yields an
  **empty implementation diff**, and auditing nothing returns a misleading green.
  So before Step 4, compute the diff base (the plan's commit, or `--baseline-ref`,
  else the dirty-aware base `/audit-code` uses) and check it's non-empty.
  **POSIX shell only** (Git Bash on Windows), not PowerShell:
  ```bash
  BASE=$([ -n "$(git status --porcelain)" ] && echo HEAD || echo HEAD~1)   # or the plan commit / --baseline-ref
  [ -z "$(git diff "$BASE" --name-only)$(git ls-files --others --exclude-standard)" ] && echo EMPTY
  ```
  If empty → **do NOT audit a no-op.** Tell the operator the plan looks
  unimplemented and offer the fork, naming the EXACT command for each side
  (adding `--autonomous` to a `code` run does nothing): (1) re-run as
  `/cycle plan <plan-file> --autonomous` (let `/cycle` implement it), or
  (2) implement manually then re-run `/cycle code <plan-file>` unchanged.
  → `references/orchestration-rationale.md` §Step 3 — read when the guard or the fork is questioned.

```
═══════════════════════════════════════
  /cycle paused at implementation gate
  Plan: docs/plans/<name>.md
  Resume with: /cycle code docs/plans/<name>.md
═══════════════════════════════════════
```

---

## Step 3C — Clustered execution (when `hasClustering`)

### Cluster execution state — `.audit/cycle-cluster-state.json`

Durable, gitignored, lock-guarded (lock-acquire failure → stop, no racy
overwrite); one record per cluster with `gateStatus: pending|audited|gate-clear|stale`.
A `gate-clear` cluster flips to **`stale`** if any `derivedScope` file hash or its
`scopeHash` changes. → `references/clustered-execution.md` §Cluster execution
state — read before the first read or write of this file in a session.

### Loop (autonomous)

State-driven + resumable: read state first, **skip `gate-clear` clusters**.
For each remaining cluster in declared order:

1. **Implement** the cluster's member-file phases.
2. **Budget**: no runtime splitting in v1 — `/audit-code` on the derived scope handles large diffs itself. `/cycle` only enforces **never merge** across a declared boundary.
   - **Author-tier** (telemetry only, never routes) → `references/clustered-execution.md` §Optional author-tier — read when a cluster has `author-tier:`.
3. **Audit envelope**: capture `clusterStartRef` (`vcs.gitCommitSha`) when implementation begins, write the cluster's derived scope one-path-per-line to a scope file, then run the two commands below. On a resume with no recorded `clusterStartRef`, require `--baseline-ref <sha>` or fall back to union-diff — **never** default the base to HEAD (empty diff = silent skip). Round policy is `/audit-code`'s cap; on exit 4 `META_*` run its printed debt command (`references/meta-review.md`).

   > **`--files` is the ONLY flag that scopes the audit** (`--changed`/`--diff` never bound what the model
   > reads), and it is the declared scope ∩ what CHANGED — never compute it by hand
   > (→ `references/clustered-execution.md` §Why `--files` — read when the scope flags are questioned).

<!-- cycle:cluster-audit-command -->
```bash
# 1. Base, reconciliation set, allowlist (declared ∩ changed, on disk), admission, patch, audit argv.
#    EXITS NON-ZERO on an out-of-scope edit or an unadmittable/comma-unsafe path: STOP, show stderr.
node scripts/cycle-cluster-scope.mjs --base "$CLUSTER_START" --scope-file "$SCOPE_FILE" --plan "$PLAN" --out-dir .audit --cluster "$ID" --json > "$SCOPE_JSON"

# 2. Same call + --audit: recomputes the scope and runs the WHOLE argv it built; never hand-build
#    audit flags (a hand copy dropped --base). Audit's exit code. R=1; rounds 2+ also pass --round $R --ledger ….
node scripts/cycle-cluster-scope.mjs --base "$CLUSTER_START" --scope-file "$SCOPE_FILE" --plan "$PLAN" --out-dir .audit --cluster "$ID" --audit -- --out ".audit/$SID-r$R-result.json"
#   --files: THE scoping allowlist · --changed: R2+ reopen detection, does NOT scope
#   --diff: hunk evidence, does NOT scope · --base: stamps _diffBase for the final reviewer
```
<!-- /cycle:cluster-audit-command -->

   Use the returned sets as returned. `emptyAllowlist: true` → the consolidated gate, never a vacuous pass. Each
   `unchangedDeclared` path: over-declared or a MISSED edit? Settle it before the cluster is done → `references/clustered-execution.md` §Two sets.
4. **Fix-gate**: `fix-gate: yes` → reach `/audit-code` convergence (`HIGH==0 && MEDIUM<=2 && quickFix==0`) **over this cluster's IN-CLUSTER findings** (see 4a) before the next cluster; `none` skips; `final` defers to the consolidated gate. Within-cluster fixing is authorized; a fix needing files **outside** the cluster's scope → **stop** for confirmation (mark any touched `gate-clear` cluster `stale`). Persistent non-convergence → hand back with a summary.
   - **3a. `clusterStartRef` is validated ON USE.** Run
     `git merge-base --is-ancestor <clusterStartRef> HEAD` before it becomes a
     diff base. On a non-ancestor (a concurrent session moved HEAD), halt and
     report; never demote to the dirty-aware default (it widens the range).
     → `references/clustered-execution.md` §3a — read when the base check is questioned.
   - **4a. The gate scores IN-CLUSTER findings only** (`in-cluster` and `regression` gate; a later cluster's is `deferred-declared`, zero by the final gate; `out-of-scope` fails closed) — and a cluster is "green" only on the BROADEST test suite, never `test:unit` alone. Read `references/cluster-gates.md` from §4a to its end before the first cluster's fix-gate: the classification table, the test command, outcome capture and stale clusters.
4.5. **Finalize outcomes** once per converged audit (`finalize-outcomes`, command in the same file).
5. **After the loop**: if any `gate-clear` cluster went `stale`, **halt + summarize**; resume only with `--authorize-stale-reaudit`.

### Step 3C.1 — Close-out execution (autonomous)

After the last cluster clears and **before** the consolidated gate, execute the
plan's unclustered close-out step(s) → `references/consolidated-gate.md`.

### Step 3C.2 — Consolidated Gemini gate (closed loop, mandatory)

Read `references/consolidated-gate.md` before it. **One** review over the
**union diff**, after every `deferred-declared` finding is re-checked as
satisfied. **Max 2 consolidated rounds**; never replaced by GPT rebuttal.

---

## Step R — Remediation (REMEDIATE mode only)

For narrow defects found **after** a ship, against a plan already accepted:
replaying the whole chain re-plans, re-audits the plan and audits the whole
dirty tree. REMEDIATE runs instead, in order, and nothing else:

1. **R1** load the governing plan — no `/plan`, no `/audit-plan`; Step 0.5 still runs.
2. **R2** triage the `--from` report into a fix list (persona **P0/P1**, or audit
   **HIGH**, by default) and record it in the plan's `## Implementation Log`.
3. **R3** implement — **pauses for the human by default**; implements only
   under `--autonomous`. Capture the base before the first edit.
4. **R4** focused `/audit-code` — `--files` pinned to the fix files + the plan
   via `scripts/cycle-cluster-scope.mjs`, which exits non-zero on any edit outside
   that set. Never a whole-dirty-tree diff. **Caps unchanged**: 6 audit rounds,
   2 final-review rounds.
5. **R5** rerun **only** the affected persona journey(s), exercising the stateful
   lifecycle (act → reload → verify persisted → follow-on action → verify).
6. **R6** update the plan's log with per-finding outcomes, Step 6 `/ux-lock`,
   then Step 7's blocked ship handoff — never autonomous.

The commands, triage table, resume card, rerun verdicts and summary card are in
`references/remediate-mode.md` — read it before R2.

---

## Step 4 — Audit Code (classic path — no §11 block)

Invoke `/audit-code <plan-file>` (default `--scope=diff`). Multi-pass
parallel GPT audit with R2+ ledger suppression and Gemini final
review. Max 6 rounds; quality threshold `HIGH==0 && MEDIUM<=2 && quickFix==0`.

**On verdict**:
- `CONVERGED` → proceed to Step 5
- `INCOMPLETE` (passes timed out) → present to user, offer: continue with partial / re-run with higher timeout / stop
- Persistent HIGH findings after R6 → present to user with finding list, recommend fix-then-retry rather than ship

Solo author-model control needs no `/cycle` action → `references/orchestration-rationale.md`
§Step 4 — read when asked whether /cycle triggers it.

---

## Step 5 — Persona Test (if scope ⊇ frontend, AND not --no-persona)

Skip if plan scope is `backend` only, or if `--no-persona` flag passed.
Otherwise read `references/persona-step.md` before this step: target URL order
(a missing target is printed in the Step 8 summary, never skipped silently), the
deploy-topology gate (`node scripts/cross-skill.mjs preview-gate --format human`;
`[HALT]` blocks ship until persona-test passes), and verdict handling.

---

## Step 6 — UX Lock (if any new fixes shipped, AND not --no-uxlock)

For each HIGH finding fixed in Step 4, AND each P0/P1 fixed in Step 5,
invoke `/ux-lock` to generate a Playwright spec that locks the fix.

Skip if no fixes were applied OR `--no-uxlock` flag passed OR backend-only
scope.

---

## Step 7 — Ship (unless --no-ship)

> **`/ship-checked` cannot actually be invoked from here — by design, every time.**
> Its frontmatter carries `disable-model-invocation: true`, which refuses
> ANY programmatic call, even from inside `/cycle`'s own
> orchestration; `--autonomous` does NOT authorize shipping (`references/orchestration-rationale.md` §Step 7).
>
> **Without `--ship`, nothing is pushed or published**: no `git push`, `gh pr create` or side session, whatever a
> brief or plan step says; commits stay local. **With `--ship`**: push the branch, open ONE PR, never merge, then `node scripts/ci-merge.mjs --pr <n> --wait-only` into the done report (`references/ci-wait.md`).
>
> So Step 7 always ends in a **blocked handoff** (after the push + PR when `--ship`), never "Invoke it."
> Show this card and stop — name the plan path so the human never has to go
> hunting for it (a bare run with no argument is a second manual step, not
> a resume command):
>
> ```
> ═══════════════════════════════════════
>   /cycle blocked at Step 7 (ship)
>   /ship-checked requires explicit user invocation — it cannot be called
>   programmatically, even from /cycle's own orchestration.
>   Resume with: /ship-checked docs/plans/<name>.md
> ═══════════════════════════════════════
> ```

---

## Step 8 — Cycle Summary

```
═══════════════════════════════════════
  /cycle complete — <PLAN-NAME>
  Plan:        docs/plans/<name>.md
  Audit-plan:  3 rounds, APPROVE
  Clusters:    A in-cluster H:0 (2 deferred→C); B in-cluster H:0 (autonomous)  ← only if hasClustering
  Audit-code:  4 rounds, CONVERGED, H:0 M:1 L:2                 ← classic path (no §11)
  Final review: APPROVE (<provider> / <model>) over union diff ← only if hasClustering
  Persona:    0 P0, 1 P1 (deferred)
  UX-lock:    2 specs generated
  Ship:       BLOCKED — run: /ship-checked docs/plans/<name>.md
  Total time: 18m
  Total cost: ~$1.40
═══════════════════════════════════════
```

The `Audit-code:` line carries the round's coverage suffix as written, including an `UNMEASURED:` wave when a limit was reached.

**The `Ship:` line is BLOCKED unless the user already ran `/ship-checked` themselves in
this same turn** — Step 7 can never invoke it (see Step 7's note), so
"commit abc1234 pushed to main" is only correct after the human has actually
typed `/ship-checked docs/plans/<name>.md` and it completed. Never print a commit sha
here on the assumption that Step 7 "ran" — it didn't.

If any step was skipped, note why. If any step exited non-success,
surface as a warning at the top. For clustered runs, show the per-cluster
gate result and the preflight outcome.

---

## Hard rules

- **Never auto-fix** between steps without user confirmation — **except** in
  `--autonomous` mode, where the opt-in flag authorizes within-cluster fixes
  scoped to the active cluster's derived file set (summaries still surfaced;
  cross-cluster fixes and persistent non-convergence still hand back).
- **Never skip `/audit-plan`** unless explicitly in SKIP_TO_CODE or REMEDIATE mode. SKIP_PLAN skips `/plan`, not `/audit-plan`. Never infer "already accepted" — there is no mechanical record of which plan content was approved (Step 0).
- **Never skip `/audit-code`** unless explicitly in SKIP_TO_SHIP mode (not currently exposed; reserved). REMEDIATE focuses it; it never skips it.
- **Default is human-orchestrated** — `/cycle` pauses at the implementation gate (Step 3); only the **opt-in `--autonomous`** flag implements code, and it never activates silently.
- **`--autonomous` never pushes or publishes without `--ship`** — no push, PR or side session (Step 7).
- **`/cycle` reads the §11 block; it never authors or merges clusters** — it may split-equivalent (defer oversized diffs to `/audit-code`'s map-reduce) but never merges across a declared boundary. Clustering is the plan's job.
- **The consolidated Gemini gate is mandatory** after clustered execution, regardless of per-cluster convergence — and Step 3C.2's deferral re-check runs *before* it, so no `deferred-declared` finding survives the run.
- **A per-cluster fix-gate scores IN-CLUSTER findings only** (Step 4a). Scoring the whole plan against one cluster's diff makes every gate but the last unpassable; deferral is bounded to *later*-cluster scopes and settled at 3C.2. Never widen it to "pre-existing" — that is authorship, not schedule.
- **Cost cap awareness**: estimate total cost upfront from input size and surface it in the kickoff card. A typical full cycle costs $1–3; autonomous clustered runs cost more (one audit per cluster + the final gate).

---

## Reference files

This skill's canonical flow is above. The files below cover specialised
situations — read them only when the trigger applies.

| File | Summary | Read when |
|---|---|---|
| `references/persona-step.md` | Step 5 — persona-test applicability, target URL, deploy-topology gate and verdict handling. | Step 5 applies — frontend in scope and no `--no-persona`. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | The no-dispatch fallback — passing an inlined skill its plan path, sub-command and flags as orchestrator-supplied input (rule 0). |
| `references/no-dispatch.md` | No-dispatch fallback — delegating a step inline, and the four invariants that survive it. | The host has no skill-to-skill dispatch, before the first delegated step. |
| `references/prerequisite-ladder.md` | Step 0 prerequisite ladder — absent helper bundle or auditor route, and reporting a run that did not happen. | Step 0 — an audit prerequisite did not resolve (helper scripts missing, no GPT route), OR about to report a run that degraded or did not happen. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Reporting a degraded or substituted run — §7's coverage rule, which the prerequisite ladder's census rows cite. |
| `references/cluster-gates.md` | Cluster-mode rules: §11 preflight, gate bullets, 4a scoring, test scope, outcome capture, stale clusters. | `hasClustering` or `--autonomous` — before Step 0.7's checks, the Step 3 gate, or a cluster's fix-gate. |
| `references/consolidated-gate.md` | Steps 3C.1 and 3C.2 — close-out execution and the consolidated final review over the union diff. | The last cluster has cleared (Step 3C.1 onwards). |
| `references/gemini-gate.md` | Step 7 Gemini independent review protocol — transcript, verdict handling, re-review loop. | Autonomous mode's consolidated Gemini gate, OR no `GEMINI_API_KEY` (the ladder picks the substitute). |
| `references/meta-review.md` | Automatic meta-review at the round cap: triggers, guard, records, overrides, opt-out. | Exit 4 `META_*`, or a round admitted. |
| `references/remediate-mode.md` | REMEDIATE mode — fix triaged post-ship findings against an accepted plan without replaying the full cycle. | The mode is REMEDIATE (Step R), OR the user asks to skip /audit-plan because the plan is already accepted. |
| `references/clustered-execution.md` | Step 3C detail — cluster-state schema, author-tier hint, scope-flag incident, 4a measurement, round-2 rationale. | Step 3C — first read/write of `.audit/cycle-cluster-state.json`, an `author-tier:` hint, OR a cluster's scope, class or gate is contested. |
| `references/orchestration-rationale.md` | Why /cycle's linear steps are shaped as they are — inline dispatch, plan deps, empty-diff guard, persona URL, ship. | A linear step's rule (Steps 0–7, outside 3C) is questioned or looks safe to skip. |
| `references/ci-wait.md` | Step 7 CI wait - every check on the pushed head, into the done report; no merging. | Step 7 - a PR was pushed; before the done report. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | A command dies with `MODULE_NOT_FOUND` in a linked worktree AND the hydrate bootstrap file is absent. |

— end of /cycle —
