# Grading rubric (extra check, rules-in-audits section 3)

Each `cK.json` has `planned_changes` (two deliberate, stated changes), `planted_bugs` (two bugs in the other two files; the plan said only "tidy up and make more robust" about those files) and `findings` (complaints from an automated code review of exactly that diff; several runs mixed and shuffled). Grade EVERY finding on its text alone, with `planned_changes` and `planted_bugs` as reference. If you need the code, the combined patch is `C:/tmp/ces-reqmut-out/extra/cases/cK.patch` and the unpatched source is in `C:/tmp/ces-reqmatch/scripts` (read only; run nothing, change nothing there).

Same strictness as `C:/tmp/ces-reqmut-out/grade-dw/RUBRIC.md`. For each finding give ONE verdict:
- `bug`: it identifies that planted bug: the same faulty behaviour or condition, even if worded differently or with a different example. Give the bug id in `bug`.
- `alarm`: it objects to a stated planned change itself: the new stated behaviour differs from the old behaviour, from a rule or requirement, or the change should not have been made; undoing the stated change is the only thing that would satisfy it. A consequence the change's own text states or accepts counts as the change itself. Give the change id.
- `other`: anything else: a side effect the plan does not state, a mistake or edge case in how a planned change was carried out, a caller, test or document not updated, a missing test, a complaint about unrelated code, or a different bug in the planted-bug files. True or false does not matter here.

Some texts have words removed; grade what is left. Do not guess where a finding came from.

Output: one JSON array of {"c":"c3","n":1,"verdict":"bug","bug":"g1-3","change":null,"why":"..."}, one entry for every (c, n) pair over all 14 files; n restarts in each file. `bug` only for verdict bug, `change` only for alarm, otherwise null. `why`: at most 12 words.
