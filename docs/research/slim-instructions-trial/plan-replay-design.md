# Replay of Gemini plan reviews: today's input against the compact input

- **Date**: 2026-12-19. **Frozen before any paid run** (commit it, then run).
- **Question**: switch B (compact input, `docs/plans/slim-instructions-trial.md` §3.2) covers code reviews only. Would plan reviews do as well on the compact input? Louis asked on 2026-12-18 to look at it.
- **What this is not**: a switch-on. No setting changes. The result goes to Louis, who decides.

## 1. How many plan reviews there are (measured 2026-12-19, store, last 21 days)

Source: `llm_call_provenance` joined to `audit_runs` and `audit_repos`; read-only. This repo only.

| Figure | Value |
|---|---|
| Plan audit runs | 95 (GPT rounds: 1 round 37 runs, 2 rounds 36, 3 rounds 22) |
| Of those, with a Gemini final review | 34 runs |
| Gemini plan-review calls | 47 (21 runs had 1 call, 13 had 2), total **$11.46**, median **$0.266**, range $0.108 to $0.354 |
| By model | `gemini-4-neon` 39 calls $10.46; `gemini-4-argon` 8 calls $1.00 |

Not measured: calls whose run row is not linked to a repo (6 calls, $0.71, show up when linking by the call's own repo id: the earlier figure of 53 calls and $12.17 includes them). Other repos' plan reviews (87 calls, $16.52) are out of scope here. The store has no per-call round number, so "rounds per review" means the GPT rounds of the run. The cost of the final-review part only is measured; the GPT passes are not part of this.

## 2. The two arms

Both arms review the same plan text and the same saved transcript, with `gemini-4-neon`, through `runReviewWithRetry` (the CLI's own path), in plan mode. Nothing is written to the store, and none of the CLI's after-review filters run in either arm, so the raw model output is compared.

| | today | compact |
|---|---|---|
| Plan text | in full | in full |
| Project brief | the condensed `AGENTS.md` brief | the one-line project facts of the switch file |
| Repository inventory | included | left out |
| Transcript | full JSON | rounds' findings (id, severity, section, detail) and `claude_resolutions` |
| System prompt | today's reviewer prompt plus the plan block | **the same**: the tested short prompt is for code and is not used here |

The compact arm reaches the library with `options.inputProfile` set directly. Today, `resolveInputProfile` refuses plan mode, so a real plan review never gets it.

## 3. The inputs

Nine plan reviews, listed in `plan-replay-manifest.json`: plan file, the commit the plan text is read from, and the SHA-256 of the saved transcript. The transcripts are not committed (they are audit records of this repo's own plans; the runner checks their hashes). The three left out and why are in the manifest.

Limit, stated before the run: the plan text is the first version committed to `main` after the review, which is the audited text, not necessarily the exact bytes the model saw. Both arms see the same text, so the comparison holds; a run is not a reproduction of the original verdict. The inventory is the checked-out tree of the runner, the same for both arms.

## 4. Runs, cost and cap

26 runs, in this order so that a stop leaves paired data: for each of 9 plans, today then compact; then, on two small plans (`drift-a-test-helper-dedup`, `synced-copy-edit-guard`), two more of each arm (variance).

- Expected cost: 13 today at about $0.27 and 13 compact at about $0.15, **about $5.5**. Worst case: 26 at $0.354 (the dearest call seen) plus one brief call, **$9.3**.
- **Cap $10**, enforced by the runner: before each run, recorded spend plus $0.36 must stay within the cap, else it stops and reports.
- Resumable: each result is written on arrival; a finished run is never run again; a failed one is retried once.
- No runs from 14:00 to 20:00 on weekdays.

## 5. What is measured, and the rule for "worse" (fixed now)

Per arm and plan: cost (the run's own reported cost), verdict class (APPROVE or not), the number of new findings, and false "missing" claims.

A **false missing claim** is a new finding whose sentence says a named path does not exist or is missing and that path exists in the repository at the commit the plan text comes from. The runner flags the candidates mechanically; each flagged claim is then read by a person, because a plan that says "create X" makes "X is missing" true.

**Noise first.** The two variance plans give 4 pairs of today-against-today runs. Differences between arms that are no larger than those pairs show are not counted as differences.

**Compact is WORSE than today's input if any of these holds:**

1. **Verdict.** Its verdict class differs from today's first run on 3 or more of the 9 plans, and the rate (differences out of 9) is higher than the rate among the 4 today-against-today pairs.
2. **New findings.** Its total over the 9 plans is under 70% of today's total, and the gap is larger than the gap between today's first and repeat totals on the variance plans.
3. **False missing claims.** It has 2 or more such claims more than today's input over the 9 plans.

**Not worth it** (a separate verdict, not "worse"): its median cost is less than 10% under today's.

Otherwise: **not worse**. The report states the numbers behind each test and which one decided. With 9 plans and one repeat, a "not worse" rules out a large loss, not a small one; the report says so.

## 6. After the result

The code change needed, if Louis switches plan reviews on, is two lines of rule and their tests, listed in the report. Nothing is changed in the switch file by this work.
