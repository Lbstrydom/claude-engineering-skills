# Audit summary: slim instructions trial, Phase 1

- **Plan**: [slim-instructions-trial.md](./slim-instructions-trial.md)
- **Date**: 2026-12-17

## Part A: switch A support (switch off)

- GPT audit, 2 rounds: 6 then 4 findings. 9 fixed (line positions under comments and fences, code spans and unclosed comments, the declared slim path in the dead-reference scan). 1 dismissed: a size limit on the declared slim file, which is committed and read like `AGENTS.md`.
- The round 2 fixes were not re-audited by GPT; the final review saw them.
- Gemini final review (`gemini-4-neon`, today's full input): APPROVE, 0 new findings, full code coverage.
