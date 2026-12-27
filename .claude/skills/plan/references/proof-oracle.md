---
summary: Proof oracle for any plan - what proves the change right, its pass condition, and the evidence the report shows.
---

# Proof oracle (every scope)

The plan opens with its type of work and **one to three outcomes in plain words**, so the user can judge them before
building. §9 proves them: one **Proof plan** line each. An oracle picked after the code exists is one the code already passes.

| Part | Content |
|---|---|
| Outcome | What a person can now do, see or rely on. A purely internal behaviour gets a line too. |
| Oracle | A **red test** that fails first for the stated reason; a **check against the source** (file, store row, log, emitted request); a **repeatable calculation**; **real use** in the setting most likely to break it; or a **judged example**. |
| Pass condition | The observable result that means "right": test names, exact value, exit code, what is on the screen. |
| Evidence | What the final report shows: test names, output, screenshot, commit sha. |

| Type of work | The oracle includes |
|---|---|
| Screen and use | real use: look at the real screen, on phone and computer where both apply |
| AI-made content | a judged example on real input: what must be kept, left out and never invented |
| Outside service, real files | real use: the real service, a large or odd real file |
| Saved data | a red test, and the stored row read back after a second save |
| Set-up, background job | real use: a clean start, then a second run |
| Tooling | a red test that makes it fail once |

## Rules

- **The oracle must be able to fail.** Run it red first, or add a negative control (`references/verification-discipline.md`).
- **Real use is one run** in the riskiest setting (a phone, large or real data, the real service, a second use), on a copy
  or test account, never the user's only data. Made-up or cleaned data by default: no secrets or private content to the
  checker or in the PR text without the user's yes; if that blocks the check, it is not checked. Tools: `/persona-test`, `/click-test --device`, the repo's own driver, or the app itself.
- **Someone other than the builder checks**: a fresh subagent or chat gets the outcomes and the app, not the builder's
  reasoning. For a test, CI counts. Never hand it to the user.
- **The PR text answers each outcome**: `seen - <evidence>`, `failed`, or `not checked - <what blocked it>`, never a pass. Emulated touch cannot check a touch outcome.
- **A big or hard-to-undo change** (over about 500 lines, saved data, sign-in, payments, deletion) adds two PR lines, each
  `none` when true: `Hardest to undo: <what, and how to go back>` and `Decided without you: <choice, and why>`.
- **No way to start the app written down?** Commit the repo's own run-and-test skill: clean start, one screen, one quick
  test, no secrets. Claude Code drafts one with `/run-skill-generator`; add it with `git add -f`
  (`.claude/skills/` is usually gitignored); prove it by starting the app from the skill alone.
- **No oracle is a finding, not a blank**: write `Proof plan: none - <why>`. This is not a gate.
