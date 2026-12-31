# Audit summary: repairs from the VS Code live test

- **Plan**: [vscode-live-test-repairs.md](vscode-live-test-repairs.md)
- **Plan audit**: GPT round 1 (3 high, 3 medium), round 2 (1 medium, 1 low), then Gemini: approve.
- **Code audit**: `audit-code-vsclive`, six GPT rounds, then Gemini (2026-12-31).

| Round | High / Medium / Low | Outcome |
|---|---|---|
| GPT 1 | 1 / 3 / 0 | three fixed (installer key advice); one withdrawn by GPT (length of the `fleet watch` cursor) |
| GPT 2 | 2 / 3 / 1 | all fixed: keys already set, an unreadable `.env`, a full path in a note, a blank doctor fix |
| GPT 3 | 2 / 1 / 0 | two fixed (the sync remedy names and quotes the compared base); one withdrawn (the shell in Local) |
| GPT 4 | 0 / 1 / 0 | pass; the medium was a skipped sub-check (over 60 changed files), run in the next rounds |
| GPT 5 | 1 / 0 / 0 | fixed: a broken ownership record no longer hides the two sync files |
| GPT 6 | 0 / 1 / 0 | pass, every changed file read; the medium withdrawn by GPT |
| Gemini, whole change | 0 / 0 / 0 | approve, but 620 changed lines were not shown to it |
| Gemini, in batches | 0 / 0 / 1 | approve, every line shown; the low (one outdated sentence) fixed afterwards |

Each fix has a test that was seen failing first, except pure wording.

**After the last audit round** only documents changed: the sentence above, the plan's record and this summary.

**Not covered**: lint did not run (no ESLint here). The Claude harness in a VS Code window is untested. Not known: whether Copilot needs
`chat.useClaudeHooks`, and why the Local chat's terminal once showed no output.
