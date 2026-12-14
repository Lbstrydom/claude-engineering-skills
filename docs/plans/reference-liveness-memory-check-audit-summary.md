# Code audit summary: reference liveness

2026-12-14, session `audit-code-1797269093-10774`, base `origin/main`.

| Round | High | Medium | Outcome |
|---|---|---|---|
| GPT 1 | 5 | 13 | 16 fixed, expected-absent ordering dismissed (GPT overruled it), 2 control markers |
| GPT 2 | 2 | 4 | all fixed |
| GPT 3 | 1 | 6 | all fixed (round cap reached) |
| Gemini 1 | 0 | 1 | APPROVE, 266 changed lines not shown; the finding fixed |
| Gemini 2 (batched) | 0 | 0 | APPROVE, code coverage FULL |

The round 3 fixes were checked by targeted tests and by Gemini, not by a further GPT round.
