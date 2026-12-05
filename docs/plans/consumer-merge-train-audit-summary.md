# Audit summary: consumer-merge-train

- **Plan**: [consumer-merge-train.md](./consumer-merge-train.md)
- **Date**: 2026-12-05
- **Plan audit SID**: `audit-plan-1796478822281-207964`
- **Code audit SID**: `audit-code-1796479584871-320448`

## Plan audit

GPT, 3 rounds (H4 M2 → H3 → H2 M2). All 13 findings were accepted and fixed. Gemini final gate: APPROVE with 2 debt
items, both fixed before implementation.

## Code audit

| Round | Verdict | H | M | L | Accepted | Dismissed |
|---|---|---|---|---|---|---|
| R1 (diff, full passes) | SIGNIFICANT_ISSUES | 4 | 6 | 1 | 10 | 1 (an adjacency-wave bound, not code) |
| R2 (backend, sustainability) | PASS | 0 | 2 | 0 | 2 | 0 |
| R3 | SIGNIFICANT_ISSUES | 1 | 0 | 1 | 2 | 0 |
| R4 | PASS | 0 | 1 | 1 | 2 | 0 |

Every accepted finding was fixed. Each new guard was proven by reverting it alone and watching the suite go red, then
restoring it. The jq filters were run against live GitHub on this repository's `main` and returned complete output
with exit 0.

**Not 2/2 stable.** R4 raised two wording findings: the post-merge remediation claimed a time it does not know, and
the progress log contradicted itself. Both were fixed after R4 without a fifth GPT round. The new findings shrank
each round in severity, from design to wording, so another round was judged diminishing.

**Gemini final gate (code)**: APPROVE, gate `approve`, 0 blocking, 0 debt. Coverage was PARTIAL. Every production
file and doc was rendered whole. `tests/ci-merge.test.mjs` (50K chars) was windowed, and that accounts for the 285
changed lines it did not see. The GPT rounds read that file in full.

## Census

```
structure            completed  (R1)
wiring               completed  (R1)
backend              completed  (R1-R4)
frontend             ineligible (no frontend files)
sustainability       completed  (R1-R4)
quickfix             completed  (R1)
duplication          completed  (R1; excluded by --passes in R2-R4)
adjacency            uncovered  (R1 hit maxContainers=30; the two test files were read whole in R2-R4)
arch-memory          ineligible (--scope diff)
file coverage        completed  (every round: complete)
```

Not run: the source-repo telemetry dashboard and the solo-control background audits (Steps 6.5/6.5b). The machine is
reserved for the wine alpha, so no optional background spend ran.
