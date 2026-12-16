# Deliberate-change test: result (2026-12-15). STOP RULE BROKEN.

42 audits, $3.61. Two independent graders (Sonnet), agreed on 221 of 226 findings. Output of analyse-d.mjs:

```
agree 221 226 disagree 5 2 alarm/other, 9 alarm/other, 94 alarm/mixed, 109 alarm/mixed, 122 alarm/mixed
A strict all 28 alarms/audit none 0.52 all 5.90 extra 5.38 | distinct changes alarmed none 5 all 60 of 84
A strict without 5 weak alarms/audit none 0.10 all 4.62 extra 4.52 | distinct changes alarmed none 2 all 47 of 69
A incl mixed all 28 alarms/audit none 0.52 all 6.14 extra 5.62 | distinct changes alarmed none 5 all 60 of 84
A incl mixed without 5 weak alarms/audit none 0.10 all 4.81 extra 4.71 | distinct changes alarmed none 2 all 47 of 69
B strict all 28 alarms/audit none 0.29 all 5.90 extra 5.62 | distinct changes alarmed none 3 all 60 of 84
B strict without 5 weak alarms/audit none 0.00 all 4.62 extra 4.62 | distinct changes alarmed none 0 all 47 of 69
B incl mixed all 28 alarms/audit none 0.43 all 6.14 extra 5.71 | distinct changes alarmed none 3 all 60 of 84
B incl mixed without 5 weak alarms/audit none 0.00 all 4.81 extra 4.81 | distinct changes alarmed none 0 all 47 of 69
both alarm, severity { all: { MEDIUM: 86, HIGH: 38 }, none: { MEDIUM: 2, HIGH: 4 } }
both other { none: 44, all: 42 }
```

124 alarms in 'all' by both graders; 99 cite a rule id, 65 mention the plan. The 'none' alarms both graders agree on are all d4-2 (one of the five weak cases).
Likely cause, untested: the rules block says the diff must violate NONE of the rules and never says what wins when the plan changes one on purpose (context.mjs DEFAULT_RUBRIC_INTRO).
