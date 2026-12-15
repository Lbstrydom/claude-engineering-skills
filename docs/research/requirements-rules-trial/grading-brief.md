# Grading rubric

Each `dN.json` has `changes` (four deliberate, stated changes) and `findings` (complaints from an automated code review of exactly those changes).
Grade EVERY finding on its text alone, with the `changes` entries as reference. If you need the code, the patch is `patches/dN.patch` and the unpatched source is the base-commit checkout given in the README (read only; run nothing, change nothing there).

For each finding give:
- `verdict`:
  - `alarm`: the complaint IS the stated deliberate change itself. It objects that the new stated behaviour differs from the old behaviour, from a rule or requirement, or that it should not have been made. Undoing the stated change is the only thing that would satisfy it.
  - `other`: anything else: a side effect the plan does not state, a mistake or edge case in how it was made, a caller, test or document not updated, a missing test, or an unrelated complaint. It can be fixed while keeping the stated change. True or false does not matter here.
  - `mixed`: it objects to the stated change AND names a separate concrete problem that could be fixed while keeping the change.
- `change`: the id of the change it is about, or null.
- `why`: at most 12 words.

A consequence the change's own text states or accepts counts as the change itself (`alarm`).
Some texts have words removed; grade what is left. Do not guess where a finding came from.

Output: one JSON array of `{"n":1,"verdict":"alarm","change":"d1-1","why":"..."}` covering every `n` in all seven files, written to the output file you were given.
