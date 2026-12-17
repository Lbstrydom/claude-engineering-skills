# Audit summary: slim instructions trial, Phase 1

- **Plan**: [slim-instructions-trial.md](./slim-instructions-trial.md)
- **Date**: 2026-12-17

## Part A: switch A support (switch off)

- GPT audit, 2 rounds: 6 then 4 findings. 9 fixed (line positions under comments and fences, code spans and unclosed comments, the declared slim path in the dead-reference scan). 1 dismissed: a size limit on the declared slim file, which is committed and read like `AGENTS.md`.
- The round 2 fixes were not re-audited by GPT; the final review saw them.
- Gemini final review (`gemini-4-neon`, today's full input): APPROVE, 0 new findings, full code coverage.

## Part B: switch B support and the figures script (no switch file)

- GPT audit, 2 rounds: 16 then 9 findings (13 HIGH across both). Fixed: an unreadable switch file or a malformed finding keeps today's input; the figures script orders calls by time, takes the switch state from git history, does not attribute an overwritten file, reads one transcript at a time and judges nothing over unreadable records.
- Dismissed, 3: an audit enumeration bound; the baseline counted the way it was first recorded (the union count is printed beside it); two overlapping reviews writing one result path.
- Gemini final review (`gemini-4-neon`, today's full input): APPROVE, 1 new MEDIUM (B4's cost window could stay open for good), fixed after the review.
- With no switch file the request is byte-identical to `main`'s: compared for code, plan, thin, round 2 and raw-transcript calls, and held by `tests/final-review-input-profile.test.mjs`.

