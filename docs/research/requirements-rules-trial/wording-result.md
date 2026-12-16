# New-wording test: result (2026-12-15). PASSED both parts of wording-rule.md

1. Deliberate changes (21 audits, $1.94): 0 alarms in 21 audits by both graders (`none` regraded: A 0.76, B 0.52 per audit; old `all` wording 5.90). 54 findings, none citing a rule, all graded `other`.
2. Planted bugs (28 audits, $2.66): 96 of 112 caught (24 in each repeat); old `all` 94, refreshed 74, today 63, none 55. False findings 2 (all 3, none 4). 11 minor.
   allw-today +29.5pp [16.1, 44.6] p 0.0002; allw-none +36.6pp p<0.0001; allw-all +1.8pp p 0.76 (no measurable loss).
   Grader repeated 80 of 80 earlier `all` grades identically.
Limits: one wording, one attempt; same 28 bugs and 28 changes that earlier arms used; two of these bugs never found by any arm (g1-2, g2-4); one grader for part 2; 8 of 28 audits hit the 6,000-token limit (3,200 of 3,388 rules shown).
Not tested: a change that breaks a rule and is NOT in the plan while the plan changes a neighbouring rule; audits with a thin or missing plan.
