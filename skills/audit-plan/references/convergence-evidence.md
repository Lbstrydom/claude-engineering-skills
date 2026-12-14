---
summary: Why the stop rules are what they are — acceptance-rate evidence, Gemini-cap rationale, outcome-recording fallback.
---

# Convergence evidence and outcome-recording fallback

`SKILL.md` keeps the decision tables. This file holds the measurements behind them
and the rarely-needed manual fallback for Step 3.5b.

## Why acceptance rate, not finding count (Step 3)

**Plan audits have infinite refinement surface** — after round 2-3, findings
shift from "real design bugs" to "push for more rigor".

**A rising HIGH count is NOT a stop signal on its own.** Fixing round N's
findings CREATES new specified surface that round N+1 legitimately audits: R2's
findings are largely propagation debt from R1's fixes (stale cross-references in
older sections), R3's are net-new surface from R2's. Measured 2026-08-08 on a
large plan: H:5 → H:5 → H:6 across three rounds, with **23 of 23 findings
accepted as fix-now — zero dismissals, zero deferrals, zero rebuttals** — and
the independent Gemini gate scoring the deliberation "exemplary… no false
positives". The old count rule said STOP after R2. It would have been wrong.
A raw count cannot distinguish "the auditor is reaching" from "the plan is
growing correct detail"; the acceptance rate can.

## Why the Gemini gate is capped at 2 rounds (Step 6)

The Gemini gate has the **same infinite-refinement surface** as the GPT loop:
on a detailed plan it yields ~1–3 new edge findings *per round indefinitely*,
and the verdict drifts from design defects → praise + implementation-completeness
nits ("you didn't specify the store step / where the cooldown goes"). That is
the **stop signal**, not a reason to run again.

This mirrors the GPT cap (3 rounds default, 5 absolute, extended only while the
acceptance rate stays high): cap by default; a concrete net-new *design* bug after
round 2 goes to the user, never to a third round, and never for rigor pressure or
implementation detail.

## Why `--run-id` matters (Step 6)

Without `--run-id` the review still runs and simply records no verdict — measured
2026-08-14, 0 of 55 plan runs had one against 45 of 178 code runs. The value is
`_cloudRunId` on the last round's result artifact; when cloud is off it is absent
and the flag is dropped.

## Step 3.5b manual fallback (only after a `[finalize] WARN` line)

`write-ledger-entries.mjs` labels each round automatically. Only if a
`[finalize] WARN` line appeared, run (`--result` is the round's result, `--ledger`
the ledger from Step 3.5 — rulings must already be in it):

```bash
ROUND=2   # the round number just completed
node scripts/write-code-outcomes.mjs --result ".audit/$SID-r$ROUND-result.json" --ledger .audit/$SID-ledger.json --round "$ROUND"
```

`labelled: 0` with a non-zero `total` is a failure to fix, never a pass: the
ledger had no rulings, or they did not join the findings. (The CLI is
mode-agnostic — plan findings carry `pass: 'plan'`.)

> **Run unification**: to attach all rounds to one `audit_runs` row, mint one
> id up front and pass the SAME `--run-id <uuid>` every round (as the code audit
> and `/cycle` do). The run's accepted/dismissed counts are recomputed
> run-wide, so shared and per-round rows both read correctly.

The LOCAL PlanFpTracker recording (`write-plan-outcomes.mjs`) is NOT part of this
fallback — it runs every round and is in `SKILL.md` Step 3.5b. Two stores, two purposes: the cloud labels feed effectiveness metrics /
FP-learning / prompt evolution; the PlanFpTracker feeds the pre-output
recurring-finding suppression specific to plan audits.

## Decision tables (Step 3)

**Key on the ACCEPTANCE RATE, not the finding count.** `write-ledger-entries`
prints it for the round you just triaged (`acceptance 92% (accepted 11 ·
dismissed 1 · deferred 0)`):

| Acceptance rate this round | Read |
|---|---|
| **≥ ~⅔ accepted as fix-now** | **PRODUCTIVE** — the round bought real corrections. Continue (within the cap). |
| **≤ ~⅓** | **STOP** — you are dismissing/deferring most of what arrives. That is rigor pressure by definition. |
| in between | Decide on finding *character* (below), not on counts. |

The count is a **secondary backstop**, read with the rate (a rising HIGH count alone
is not a stop signal — fixes create new surface; evidence in
`references/convergence-evidence.md`):

| Condition | Action |
|---|---|
| HIGH count rising **and** acceptance rate low | **STOP** — the loop is manufacturing work |
| HIGH count rising **and** acceptance rate high | Continue — the plan is gaining real surface |
| HIGH count dropping | Continue (the classic converging case) |
| R2+ findings push for v2 features, parser deps | **STOP** — record as "Out of Scope" |

## Gemini stop table (Step 6)

**Hard cap: 2 Gemini rounds** — `gemini-review.mjs` refuses `--round 3`. After
round 2, if the disposition is still `blocked`:

| Round-2 finding character | Action |
|---|---|
| Concrete **design** defect (wrong contract, unsafe migration, dangling FK) | Fix it in the plan, then escalate to the user with the round-2 result — there is no third round |
| **Implementation-completeness** (missing step, parameter placement, "specify X") | **STOP** — fold into the plan as captured items; hand off to `/cycle`'s **code** audit, which verifies them against real code (the right artifact) |
| Rising **coherence/praise** + 1 nit/round | **STOP** — diminishing returns; record the nit, close the gate |

Never a third round for rigor pressure or implementation detail (why:
`references/convergence-evidence.md`). Record the stop decision (round count + why)
in the plan's audit trail. Deliberation protocol and category-error handling:
`references/gemini-gate.md`.
