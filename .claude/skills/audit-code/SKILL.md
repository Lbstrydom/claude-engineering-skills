---
name: audit-code
description: |
  Iteratively audit code against a plan with GPT + an independent final gate (Gemini, else Claude).
  5-pass parallel static analysis (structure, wiring, backend, frontend,
  sustainability), R2+ ledger-driven suppression, debt capture for
  out-of-scope findings, max 6 rounds with 2-stable-rounds convergence.
  Invoke this for ANY code-correctness review, even a small pasted snippet
  or diff — don't just review it yourself directly; a single read-through
  is not a substitute for the multi-pass GPT + final-gate adjudication this skill
  performs, and skipping it means the review didn't actually happen.
  Triggers on: "audit my code", "audit my changes", "audit my PR",
  "check the implementation", "review my code", "audit code", "/audit-code",
  "audit this", "verify the implementation".
  Usage: /audit-code <plan-file>              — Audit code against plan (--scope diff default)
  Usage: /audit-code <plan-file> --scope plan — Audit only files mentioned in the plan
  Usage: /audit-code <plan-file> --scope full — Full repo audit
---

# Code Audit Loop

> The last line is this skill's end marker (name between em-dashes); if missing, re-read `.claude/skills/audit-code/SKILL.md`.
> After a compaction, find the step you were on; if its phase reference is not in your context, re-read it.

## Usage

`/audit-code <plan-file> [--scope diff|plan|full] [--require <paths>]` — `references/usage.md`.

<!-- host-contract: input-acquisition; grammar=path+flags; empty=ask-and-stop -->

`$ARGUMENTS`: orchestrator input, else invocation suffix, else the **current** message. Never infer it from the conversation; empty → ask which plan and stop.

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Step 0 — Validate

VS Code/long runs: `references/host-tools.md`.
Check plan file, helper scripts, GPT route and Step 7's OWN route (`GEMINI_API_KEY`, Azure Claude or `ANTHROPIC_API_KEY`; none → warn, continue).
**Unresolved prerequisite → `references/prerequisite-ladder.md`, never proceed as though it resolved** (`AUDIT_DEGRADED`/`AUDIT_NOT_RUN`).
`SID=audit-code-$(node -e "process.stdout.write(Date.now()+'-'+process.pid)")`; a further round on the same change keeps it (`--round N+1 --ledger`).

## Step 0.5 — Symbol catalogue (--scope=full only)

**Before it, read `references/symbol-catalogue.md`.** Never fail the run.

## Step 1 — Scope

**Before Steps 1–2, read `references/round-recipes.md`.**

`diff` (**default**), `plan`, `full`. Switch only when asked or `git diff` is empty. Across an already-audited commit pass `--base <clusterStartRef>`, same range for the Gemini `--diff`.

## Step 2 — Run Code Audit

Round 1 — **pass the chosen `$SCOPE`; do not hardcode `diff` here**:

```bash
SCOPE=diff   # or plan / full, as chosen in Step 1
node scripts/openai-audit.mjs code "$PLAN_FILE" --scope "$SCOPE" --out .audit/$SID-r1-result.json 2>.audit/$SID-r1-stderr.log
```

Round 2+ — patch per `round-recipes.md` (**untracked files included**), from:

```bash
BASE=$([ -n "$(git status --porcelain)" ] && echo HEAD || echo HEAD~1)
```

```bash
: "${R:?set R to this round's number}"
node scripts/openai-audit.mjs code "$PLAN_FILE" --round $R --ledger .audit/$SID-ledger.json --diff .audit/$SID-diff.patch --changed "$CHANGED" --files "$FILES" --passes "$PASSES" --out .audit/$SID-r$R-result.json 2>.audit/$SID-r$R-stderr.log
```

**R2+ scope is the diff**: never add `--scope`. `[Duplication]` **gates convergence like `quickfix`**. `INCOMPLETE` (lost passes) → `--resume`, else offer a higher timeout or partial results.

## Step 3 — Triage

**Before Steps 3–5.1, read `references/fix-and-verify.md`.** Judge `valid|invalid|uncertain` × `in-scope|out-of-scope` × `fix-now|defer|dismiss|rebut`.

- `invalid` → dismiss/rebut; `uncertain` → rebut; only `valid` defers. In-scope HIGH/MEDIUM → `fix-now` (unless accepted-permanent debt); LOW → operator.
- Out-of-scope, by impact not authorship: **load-bearing** (the change depends on that path) → `fix-now` or gate the feature, **never silent-defer**; independent → may defer. Same file is independent only with no shared column/constraint/invariant AND not the SAME transaction instance.
- A `defer` names root cause, rejected fix, residual risk, independence (`references/triage-rubrics.md`); untruthful → `fix-now`. **Never `defer` because the correct fix is merely larger.**

### Mechanical vs architectural

`is_mechanical` → fix now. Else deliberate: HIGH/MEDIUM rebuttals ALWAYS go to GPT, LOW decided locally; first read `references/contested-verification.md`.

### Convergence

Quality threshold: `HIGH == 0 && MEDIUM <= 2 && quickFix == 0`

`nit` and pre-existing-not-reachable don't count. A new `_hash` resets stability.

| Condition | Action |
|---|---|
| Threshold NOT met, or new findings | Fix → re-audit (mechanical-only keeps stability) |
| Summary line ends `— not convergence evidence` | **Not stable, whatever H/M/L say**: re-run unread with `--files`, else report not converged (`references/convergence-report.md`) |
| Threshold met, 0 new, 2/2 stable | **CONVERGED** → Step 6, then REQUIRED Step 7 |
| Same file/concern recurs 3 rounds running | **Pivot**: stop, propose a new design |
| Round 6, not stable | Human call (post-cap delta: opt-in, off by default) |

**Max 6 rounds for code audits, 8 absolute — enforced by `openai-audit.mjs`.** Round 7 exits `4` (`CAPPED`) with
the card, never a retry; an opted-in meta-review may admit it.

**Step 7 (final gate) is MANDATORY** after the last audit round,
regardless of convergence. Ladder (`references/gemini-gate.md`; never
skip): Gemini → Claude → **independent adversarial agent** → none: output `FINAL_GATE_SKIPPED`, don't claim full final-gate validation.

### Step 3.7 — Detector census

Multi-file or `crossCutting` finding → a **structured** `detector` on the ledger entry, never a shell command; **its output IS the fix scope**.

## Step 3.5 — Ledger

All findings, before Step 4. Dismissing one with `_priorRuling` needs `sameConcernAs`/`newConcern`; `write-ledger-entries` refuses a batch with an undecided one (exit 2).

## Step 3.5b — Outcomes

Automatic; `[finalize] WARN`, non-Claude-Code or cloud-off CI → `references/outcome-recording.md`. **`labelled: 0` with non-zero `total` is a failure to fix, never a pass.**

## Step 3.6 — Debt Capture

Every `defer` (`references/debt-capture.md`).
> An over-cap rationale is rejected and the run exits non-zero: any deferral that fails to land is never suppressed in a future audit.
> Fix the `Rejected entries:` and re-run; never shorten a rationale to fit 4000 chars.

## Step 4 — Fix

**Wait for rebuttal BEFORE fixing**; then ledger → outcomes → debt → fix all → tests → Step 5.
ALL HIGH; MEDIUM to ≤2; LOW if mechanical. `verification` `refuted` → **do not fix**; triage on `effectiveSeverity`. Mark fixed ones `remediationState: 'fixed'`.
**Step 4.5**: a new test/guard must **confirm RED** with the fix reverted, then GREEN.

## Step 5 — Verify and Loop

Step 2's Round 2+ recipe; "resolved" needs a verdict.

### Step 5.0b — Re-run every detector at FULL scope (blocks convergence)

```bash
node scripts/lib/audit/detector.mjs .audit/$SID-ledger.json
```

Exit 1 = blocked; 2 = ledger unreadable, "no census happened", never a pass. Each detector's own `globs`.

### Step 5.0c — Budget second crossing (blocks convergence)

`node scripts/budget-crossing-gate.mjs --base "origin/$DEST" --json` (`--pr` with a PR): `refused`/`unmeasured` → HIGH `[BudgetCrossing]`.

### Step 5.1 — Debt resolution

## Step 6 — Convergence Report

**Before Step 6, read `references/convergence-report.md`.**

A `CENSUS` row per pass and wave; non-`completed` rows give a reason; unread changes are `ineligible`, never clean.
`file coverage` `none`/`incomplete` → the round is already `INCOMPLETE` (exit 3) and must not be reported as converged at all.

**A round with any non-`completed` row cannot print a bare `CONVERGED`.** Save `docs/plans/<name>-audit-summary.md`; only Step 7 closes the loop.

**Before Steps 6.5–6.7, read `references/post-report-steps.md`**.

## Step 7 — Final Independent Review (MANDATORY)

**Before Step 7, read `references/final-gate.md`.** Build the transcript with the builder (`--changed`); pass `--run-id`. **Hard cap: 2 rounds.**

**Act on `gateDisposition`, not the verdict word:**

| `gateDisposition` | Action |
|---|---|
| `approve` | Done |
| `approve_with_debt` | Done, even on `CONCERNS`: capture debt, list. **No** re-run, **no** asking to override |
| `blocked` | Round 1: fix `gateDispositionDetail.reasons`, rebuild, round 2 (Step 7.1). Round 2: tell the user; no round 3 |

Release-blocking findings are never debt.

## Reference files

| File | Summary | Read when |
|---|---|---|
| `references/usage.md` | Flags. | A flag. |
| `references/host-tools.md` | Host tools, provider check, long runs, Windows. | VS Code. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Arguments. |
| `references/prerequisite-ladder.md` | Step 0 prerequisite ladder — absent helper bundle or auditor route, and reporting a run that did not happen. | Step 0 fails. |
| `references/symbol-catalogue.md` | Symbol catalogue. | Step 0.5 (mandatory). |
| `references/round-recipes.md` | Steps 1-2 commands. | Step 1 (mandatory). |
| `references/r2-plus-mode.md` | R2+ protocol. | Round 2+. |
| `references/duplication-wave.md` | Duplication wave. | `[Duplication]`. |
| `references/resume.md` | Resume a round. | `INCOMPLETE`. |
| `references/fix-and-verify.md` | Steps 3-5.1 detail. | Step 3 (mandatory). |
| `references/triage-rubrics.md` | Deferral rubrics. | A defer. |
| `references/contested-verification.md` | Disputes. | Dispute. |
| `references/ledger-format.md` | Adjudication ledger schema + writer invocation example for each finding outcome. | Step 3.5. |
| `references/outcome-recording.md` | Manual outcome command. | `WARN`. |
| `references/debt-capture.md` | Phase D debt ledger — persist out-of-scope valid findings so they don't re-surface. | Step 3.6, 5.1. |
| `references/detector-census.md` | Detector schema. | Step 3.7. |
| `references/guard-proof.md` | Red-then-green proof. | Step 4.5. |
| `references/fix-verdict.md` | Fix verdicts. | Step 5. |
| `references/budget-crossing.md` | Second ceiling raise. | Step 5.0c. |
| `references/pivot-rule.md` | Recurring findings. | Pivot. |
| `references/round-cap-and-structural-card.md` | Enforced GPT round cap (plan 3/5, code 6/8), exit 4 CAPPED, and the structural-or-stop card read at the cap. | Exit 4. |
| `references/meta-review.md` | Automatic meta-review at the round cap: triggers, guard, records, overrides, opt-out. | `META_*`. |
| `references/delta-verify.md` | Post-audit small fix. | Small fix. |
| `references/convergence-report.md` | Report detail. | Step 6 (mandatory). |
| `references/post-report-steps.md` | Steps 6.5-6.7. | Step 6.5 (mandatory). |
| `references/final-gate.md` | Step 7 commands. | Step 7 (mandatory). |
| `references/gemini-gate.md` | Step 7 Gemini independent review protocol — transcript, verdict handling, re-review loop. | Step 7.1. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Step 4.5, 6. |
| `examples/contract-test-scaffold.md` | Test skeleton. | Promotion. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | No bootstrap. |

— end of /audit-code —
