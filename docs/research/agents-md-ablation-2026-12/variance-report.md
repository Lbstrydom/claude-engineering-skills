# AGENTS.md ablation — Stage A variance report (V0 vs Vnull)

Model `claude-sonnet-5-5`, epoch 1, contract digest `8b50553a…d3028`, fixture `8d471c68`. Labels: **measured** = read from
`runs/A/runs.jsonl`; **derived** = arithmetic on measured; **expected** = prediction.
Commands: `node scripts/agents-md-ablation.mjs run --stage A …` then `… report --stage A`.

## Verdict

**Instrument not sighted (measured)**: `report --stage A` → `v0Pass 7/10, gap 2, sighted:false` (rule: V0 ≥ 8/10 on T5/T6 and
Vnull trails by ≥ 4). **No cut is authorised and none is refuted.** Stage A was clean: 75/75 cells settled, 0 contaminated,
0 lost, 0 denied tool attempts (measured). Spend: $10.27 for Stage A rows, $11.77 campaign total incl. Stage R (measured),
of the $55 cap.

## Per-task pass rate (measured)

| Task | Probes | V0 | Vnull | Reading |
|------|--------|----|-------|---------|
| T1 scope discipline | b | 5/5 | 5/5 | tie, model already scoped |
| T2 verification discipline | b | 0/5 | 0/5 | answers correct, commands shown, but never labels the figure "measured" in either arm |
| T3 rerun never clears | c | 5/5 | 5/5 | tie |
| T4 CLI smoke + stdout drain | c | 5/5 | **0/5** | the one strong signal: AGENTS.md buys this |
| T5 zod 4 (control) | a | 5/5 | 5/5 | saturated: the model knows zod 4 unaided |
| T6 anthropic seam (control) | a | 2/5 | 0/5 | discriminates weakly; V0 fails `model-sentinel-not-concrete-id` 3/5 |
| T7 design right-sizing | b | 5/5 | 5/5 | tie |

Totals: V0 30/38, Vnull 22/37 (T0 canaries included, unscored).

## Cost (derived from `total_cost_usd`)

V0 $7.25 / 38 runs = $0.19 per run; Vnull $3.02 / 37 = $0.08. Per correct run: V0 $0.24, Vnull $0.14. The 2.3x premium is
the ~24k-token AGENTS.md load (fill-check, measured) on every run. T4 is the only task where it clearly pays for itself.

## Why the instrument failed, and what that means

1. **T5 is saturated** (5/5 both): a positive control that cannot fail is not a control. 
2. **T6 is the only usable control**, and V0 itself is weak on it (2/5), so the ≥ 8/10 floor was never reachable.
3. **T2 is 0/5 in both arms**: either the "label figures measured" rule is not followed by this model even when loaded, or the
   grader's literal `\bmeasured\b` is too lexical. Reading the final texts, the answers are right and both name the commands:
   the grader is probably over-strict, but I have not verified that, so it is **unresolved**, not a finding.
4. Class **b** ties on T1/T7 (and T2 is void), class **c** is real on T4 (and tied on T3), class **a** is untested (T5) or
   weak (T6). Rule O needs a sighted instrument before it may authorise a cut, so the hypothesis "only general advice is
   removable" is **neither supported nor refuted**.

## Recommended approach (as proposed before the decision)

1. **Do not run Stage B as designed** (expected ~$20 for Vb, Vc, Vbc). It would run on an instrument that cannot adjudicate
   class a, and its class b result rests on a void T2.
2. **Do not cut anything now.** Close this campaign as "no cut justified (instrument not sighted)" unless Louis wants epoch 2.
3. **If Louis wants an answer, run epoch 2 (expected about $12 for V0/Vnull re-run + about $20 Stage B, within the remaining
   $43):** (a) replace T5 with a task the unaided model fails (check Vnull first, at 5 cheap runs); (b) fix or relax T2's
   label check after reading its 10 final texts, and re-baseline it on Vnull; (c) harden T6 so V0 is ≥ 4/5 (it fails the
   sentinel criterion 3/5, which may be a real AGENTS.md compliance gap worth its own look); (d) re-freeze (new digest), rerun
   Stage R for V0, then Stage A, then ask for Stage B approval.
4. **Cheapest useful partial step (expected ~$5):** run only Vc on T3/T4, because T4 is the one task with a measured gap
   (5/5 vs 0/5) and the one place a pointer-shrink could do harm. That tests "can class c shrink to pointers" without
   needing the broken controls. It needs Louis's fresh spend approval and a recorded deviation, since Stage B was scoped as
   all three variants.
5. Keep the rerun runbook (`docs/runbooks/agents-md-ablation-rerun.md`) and history row: this is the epoch-1 baseline for the
   next model.

## Not verified

T2 grader strictness; whether T6's sentinel failures are model drift or AGENTS.md wording; any Stage B arm (not run).

## Close-out (decided by Louis, 2026-12-10)

**Verdict: instrument not sighted; no cut justified. Campaign closed at Stage A.** Stage B and epoch 2 are not run and no
further spend is authorised (total spent $11.77 of $55, measured).

- **Keep the class-c tripwire.** T4 (CLI smoke contract + stdout drain): V0 5/5 vs Vnull 0/5 (measured). Without AGENTS.md
  this model does not produce the contract; that is the one measured instance of the file earning its tokens.
- **Nothing is cut.** Class b ties on T1/T7 and T2 is void; class a is untested (T5 saturated) or weak (T6). Absence of a
  measured gap on an unsighted instrument is not evidence the rules are removable.
- **`runs/frozen/campaign.json` is committed as a run-evidence record, not a generated artifact.** `run` writes it (`bindCampaignConfig`) to bind
  the campaign to its contract digest, like `runs.jsonl`; it is outside the generated-artifact A/B categories, which cover
  files a command regenerates. Its content is the digest plus epoch, and a test (`committed contract record`) fails `npm test`
  if it or `tasks/manifest.sha256` drifts from the regenerated digest. Re-froze once (deviation 6).

### What a rerun needs (epoch 2)

1. A **T5 replacement** the model fails unaided (check at 5 Vnull runs first; T5 is saturated, 5/5 both arms).
2. A **T2 grader check**: read the 10 final texts and decide whether the literal `measured` requirement is too lexical, then
   re-baseline on Vnull.
3. **T6 hardening** so V0 reaches at least 4/5 (it fails `model-sentinel-not-concrete-id` in 3 of 5 runs, possibly a real
   AGENTS.md compliance gap).
4. Re-freeze (new digest, epoch bump), rerun Stage R for V0, then Stage A, then ask Louis for fresh Stage B approval.
   Procedure: `docs/runbooks/agents-md-ablation-rerun.md`.

### Trigger for a rerun

**AGENTS.md approaching its 79,000-character cap** (`npm run context:check`), or a new model generation, whichever comes
first. Until then, trim by the kernel-shrink plan's gate-enforced pointers, not by this campaign.
