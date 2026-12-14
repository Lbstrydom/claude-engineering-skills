---
summary: Second ceiling raise.
---

# Step 5.0c — Budget second crossing

**The standard (Louis, 2026-12-05):** "when we raise a cap there is a genuine credible software development engineering
logic that is best in class and we don't just raise to get some code done, if that happens we need to fix structurally
first".

## Run it

`DEST` is the branch the change targets (usually `main`):

```bash
s=0
git fetch origin "$DEST" && { node scripts/budget-crossing-gate.mjs --base "origin/$DEST" --head HEAD --json || s=$?; } || s=2
```

A failed fetch leaves a stale `origin/$DEST`, so the gate does not run: that is exit 2 with no JSON.
Only exit 0 is a measured pass; 3 and 4 measured nothing. The `|| s=$?` keeps a `set -e` shell running so the JSON is
mapped by the table below; `s` is the JSON's `exitCode` (no JSON is exit 2).

If the branch already has a PR, add `--pr` and its number, so the PR body counts as evidence.

## Map the result to findings

| `results[].verdict` / `global` | Finding |
|---|---|
| `refused` | **HIGH** `[BudgetCrossing] <name> raised again within 30 days`. The recommendation is the structural fix: split the domain by purpose, or put the new single-purpose module in a feature folder. A census or Louis's override is the alternative. Blocks convergence. |
| `unmeasured`, a non-null `global`, or any exit 2 (no JSON, a missing merge-base, an unreadable revision) | **HIGH** `[BudgetCrossing] second-crossing rule could not be checked: <reason>` (for example a shallow clone). Blocks convergence: an unmeasured gate is not a pass. |
| `override` | no finding. List the `overrideLine` in the round card as a **declared** override. |
| `first` / `move` / `census` / `split` | no finding |
| `policy: "none"` (exit 3) | no finding; print the `NOT ADOPTED` line in the round card. The repo has not adopted the rule, and nothing was measured. |
| `policy: "elsewhere"` (exit 4) | no finding; print `ADOPTED ELSEWHERE: <adoptedElsewhere.name> (<adoptedElsewhere.by>)` in the round card. The repo declares another gate enforces the rule; this one neither measured nor ran it, so never report it as "no raise found" or as checked. |
| `global.brokenDeclaration: true` (exit 2) | **HIGH** `[BudgetCrossing] broken adoptedElsewhere declaration: <global.reason>`. The policy names a gate the merge would not contain. Blocks convergence. |

A first raise is not refused by the gate, but the standard still applies. If the diff raises any ceiling, the change
must say why in engineering terms. A raise made only to fit new code into a near-full catch-all folder is a MEDIUM
`[BudgetCrossing]` sustainability finding.

Never resolve a finding by writing the `Budgets-override:` line yourself. It is Louis's, and it works on trust,
because every session uses the same GitHub login.
