---
summary: Steps 6.5-6.7.
---

# Steps 6.5–6.7 — after the report card

## Step 6.5 — Regenerate Telemetry Dashboard (advisory, source-repo only)

**Source-repo-gated** — run ONLY when
`package.json.name === "claude-engineering-skills"`; skip silently elsewhere. Never
blocks the audit. Print the `file://…/dashboard/telemetry.html` link; never stage it.

```bash
node scripts/build-dashboard.mjs telemetry 2>&1 || true
```

## Step 6.5b — Solo author-model control (background, toggle-gated)

**Source-repo-gated** — run ONLY when `package.json.name === "claude-engineering-skills"`
(skip silently in consumers). Fire it **in the background, non-blocking** (it takes
minutes; it must not delay or gate the audit result). It self-gates on the
`arm-eval` shadow toggle and is incremental, so firing it unconditionally is safe;
a failure is logged and ignored.

```bash
node scripts/solo-control-audit.mjs run --model claude-sonnet-5
node scripts/solo-control-audit.mjs run --model claude-fable-5
# run each backgrounded / in its own terminal — they're independent, not chained
```

## Step 6.5 — telemetry dashboard in a consumer

Skip silently in
consumer repos. The dashboard is opt-in there, not absent: the builder syncs,
but the sync never adds npm scripts, so a consumer runs
`node scripts/build-dashboard.mjs telemetry` by path (`--help` lists every
mode). Never blocks the audit.

This refreshes the gitignored `dashboard/telemetry.html` so the just-run
audit's findings are visible in the local dashboard. Print the link:

```
Telemetry dashboard: file://<abs-path>/dashboard/telemetry.html
```

`telemetry.html` is gitignored — never staged, never committed.

## Step 6.5b — why the solo author-model control runs from here

The solo control is a *centralized* research baseline:
its blind human adjudication happens in one place, and a single source-repo run already
sweeps sibling repos' shadow commits via `SOLO_CONTROL_REPO_ROOTS`. So it collects
data for ALL local repos from here — it does not fragment across consumers.

Standing policy: whenever the model-A/B/C shadow (`arm-eval`) toggle is ON, keep the
**solo author-model baseline** current — clean Sonnet-5 + Fable-5 cold-diff over the
same shadow commits. This is the null-hypothesis control the A/B/C arms lack (do the
external auditor pipelines earn their keep vs a capable model reviewing the diff bare,
and is the *cheap* model already good enough?). See `docs/research/runbooks/solo-control-experiment.md`.

The script **self-gates on the toggle** (no-ops when the shadow is off) and is
**incremental** (skips commits already covered), so this is safe to fire
unconditionally after every source-repo audit; sibling-repo shadow commits are swept
at the next source-repo run. Human blind adjudication is a separate offline step
(`solo-control merge` → label → `score`) — never inline. Best-effort: a failure here
is logged and ignored.

## Step 6.6 — how the recommender ranks

It's an advisory
**nudge, never a gate** — the user chooses. The browser lenses (persona/click/nav/visual)
run against the **deployed** app, so at audit time they're "worth running after you
deploy"; `/ship-checked` surfaces them again when the app is live. Ranked by leverage
(unguarded HIGH fix → theme → nav → semantic-DOM → journey), capped at 2, and it
never re-suggests a lens already covered for this commit.

## Step 6.7 — cross-surface honesty clause (GREEN ≠ REALIZED)

A clean static audit is **necessary but not sufficient** for cross-surface agreement.
When the change introduces a user-visible DYNAMIC value (a count / status / total /
eligibility) that DUPLICATES or re-derives a value another surface shows, a green
verdict on the changed file does **not** prove the two will agree at runtime — this
class shipped a P0 past both `/audit-code` and the Gemini gate. If the frontend pass
raised a `derived-state-parity` finding (or you can see this pattern), do not close it
on "looks correct"; require one of the three checkable artifacts (shared SSoT / parity
assertion / a declared `data-engine-claim` surface) and **nudge the author to declare
the value as a `data-engine-claim` surface** so persona-test `--mode consistency`
verifies it at runtime. Affordance/intent judgements stay out of scope — this is only
the "two surfaces must show the same number" check.

## Step 6.6 — the command

Step 6.5 is read-only/idempotent (it rewrites a gitignored local page). Step 6.5b (paid runs, store writes) is
**side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.
Steps 6.6 and 6.7 are read-only/idempotent. Suggest the FEW additional lenses that fit THIS
change, grounded in the final-round audit result:

```bash
FINAL_ROUND=2   # the last round actually run
node scripts/cross-skill.mjs recommend-skills --findings ".audit/$SID-r$FINAL_ROUND-result.json" --just-ran audit-code --format human
```

Print the card verbatim if non-empty; **if it's empty, say nothing** (silence is correct, not a failure).

## Step 6.7 — when it applies

The change adds a user-visible dynamic value another surface also shows, or a `derived-state-parity` finding was raised.
