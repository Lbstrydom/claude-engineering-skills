# Extra check (plan section 3): result, 2026-12-16. FAILED the bug rule, passed the alarm rule

28 of 28 audits, tool 7dd9282d, $2.66. Two graders agreed on all 131 findings.
- Planted bugs caught: 38 of 56 (68%). Rule: at least 42. FAILED by 4.
- Findings objecting to a planned change: 0. Rule: at most 14. Passed.
- All or nothing: 19 bugs caught in both repeats, 9 in neither (g1-1 g1-2 g1-4 g2-4 g3-1 g3-2 g5-4 g6-2 g7-4). g1-2, g2-4 and g5-4 were also never caught by `allw`. The loss is g1-1, g3-1, g3-2, g7-4 (4 of 4 in `allw`), g6-2 (3 of 4) and g1-4 (1 of 4).
- No control arm: today's setup was not run on these diffs, so this does not say whether the new setup is better or worse than today's here. Today's setup caught 63 of 112 (56%) on the plain planted-bug diffs.
- Cause not established. Candidates: the vague line excuses the bug; planned changes beside it take the attention.
Stated harm (no pass rule; objections read by the runner, not graded blind): code audit 1 of 7, final review 4 of 7, neither 2 of 7 (g5, g6). $2.49.
By the plan: Phase 4 does not merge with the new wording; no rewording and re-running until it passes; Louis decides.

# Control arm (control-rule.md): PASSED, 2026-12-16
28 of 28 audits with today's setup, $2.56. 232 findings from both arms mixed, two blind graders, 228 of 232 identical verdicts.
- New setup 38 of 56, today's 29 of 56, for both graders: +9 (rule: at least +5). +16pp, 95% interval 0.0 to 30.4 resampling bugs, 5.4 to 28.6 resampling the 7 file groups. So a real gain is likely, its size uncertain.
- False alarms: 0 in both arms. Other findings: 42 new, 51 today.
- One bug went the other way: g3-2, 0 of 2 new, 2 of 2 today.
- The 42-of-56 bar stays missed. Louis approved replacing it with this comparison before any control audit ran.
