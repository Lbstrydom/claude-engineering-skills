# New-wording test: rule fixed before any run (2026-12-15, 22:15)

One wording (wording.txt), one attempt: no re-tuning against these same cases.
Arm `allw`: the `all` ledger with the new intro line in the rules block. Nothing else differs from `all`.
1. Deliberate changes: 3 repeats x 7 groups = 21 audits. Graded with the same rubric by two graders who do not see the arm, mixed with the old `none` findings and a sample of old `all` findings.
   Pass: at most 0.5 extra alarms per audit over `none` (strict count, all 28 changes), by BOTH graders.
2. Only if 1 passes: planted bugs, 4 repeats x 7 groups = 28 audits. Pass: at least 84 of 112 caught (`all` caught 94, `today` 63).
Both must pass; otherwise showing all rules is dropped.
