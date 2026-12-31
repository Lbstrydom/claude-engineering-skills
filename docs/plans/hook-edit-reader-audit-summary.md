# Audit summary: one edit reader for every hook

- **Plan**: [hook-edit-reader.md](hook-edit-reader.md)
- **Plan audit**: GPT round 1 (5 high, all taken in), round 2 (0 / 0 / 0, ready to implement), then Gemini: approve with 1 medium, taken in.
- **Code audit**: `audit-code-1798726858833-66328` (2026-12-31).

| Round | High / Medium / Low | Outcome |
|---|---|---|
| GPT 1, whole change | 4 / 17 / 0 | 14 accepted and fixed, 7 dismissed with reasons |
| GPT 2, the fixes | 1 / 2 / 0 | one defect, raised twice, fixed; one medium refuted by measurement |
| GPT 3, whole change | 2 / 3 / 0 | both highs withdrawn by GPT after a run in the real runtimes; the three mediums fixed |
| GPT 4, whole change | 2 / 4 / 0 | both highs and two mediums fixed; two mediums repeat the ruling below |
| GPT 5, whole change | 1 / 2 / 0 | the high withdrawn by GPT, both mediums lowered to low; nothing changed in the hooks |

**Added after round 5, 2026-12-31**: the quick-fix and syntax messages also reach the model in Claude Code and Local. One GPT round on that change and
a second Gemini review followed; their results are in the pull request.

Between round 5 and that change only this file and two cleanup calls in tests changed. The first Gemini review ran on
that state: approve, no findings.

**Repaired after round 1**: a folder named `..draft`, or a repo root reached through a link, no longer counts as outside the repo; every
name a file was edited under counts, not only the last; a new file at a moved file's old name starts fresh; a check that ends without a
verdict says "NOT checked" instead of "syntax error"; a broken library no longer hides a working second copy; a missing library no longer
lets an unread VS Code edit pass in silence.

**Repaired after round 2**: a retired-folder notice that VS Code may have dropped is given again.

**Repaired after round 3**: two time limits in tests no longer fail on a busy machine, and a retired-folder check that cannot load says so on
stderr.

**Repaired after round 4**: with a missing or outdated library, Copilot and Local now hear "NOT checked" on every edit; the prompt text
reaches the queries on stdin, no longer on a command line that other users of the machine could list.

**Dismissed while GPT still disagreed (medium)**: two hooks start programs through Node directly, not through
`scripts/lib/child-process.mjs`. A hook must also run where the repo's libraries are missing, so hooks import only Node's own modules. Both
calls hide the window, and the hidden-window gate passes.

Each fix has a test that was seen failing first, except the bounded prompt read, the linear move handling and the longer library list,
which the old code also passed, and the looser time limits.

**Left as low**: the quick-fix hook reads each edited file whole, as before; an answer from the similarity query without its `records` list
reads as "nothing similar", as before.

**Not covered**: lint did not run (no ESLint here). The plan lists what is not proven.
