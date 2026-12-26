# Plan: Three small changes to the skill instructions
- **Date**: 2026-12-26
- **Status**: Draft (planning only; Louis decides on the build)
- **Author**: Claude + Louis
- **Scope**: backend (instruction text only, no code; stack `js-ts`)
- **Target domain(s)**: `skills-content`; `AGENTS.md` is untagged

## Progress
- [x] (2026-12-26) Study, existing rules and dates read; new wording drafted and measured
- [x] (2026-12-26) GPT plan audit, 2 rounds: 4 then 1 findings, all accepted and folded in
- [x] (2026-12-26) Gemini final review: approved; its one low note (caught faults are invisible in squashed commits) fixed afterwards
- [x] (2026-12-26) Outcomes per type of work added to change 1 (asked for by Louis after that audit)
- [x] (2026-12-26) GPT round 3 on the changed plan: 1 finding (private data), accepted
- [ ] Louis decides on the build
- **Stopping point**: plan written and audited, nothing built.

## 1. Context

A look back at 160 changes in four repos (local study, 2026-12-26) led Louis to ask for a plan for three changes. Its limits hold here too: small groups, and all labels by Claude.

| Change | What the study found |
|---|---|
| 1. Outcomes and one real run | A real run was the most likely catch for 23 of 45 noticed faults. 25 faults escaped although the change had been tried; for 10 of them a run was still the best catch, because the first run missed the case that broke. |
| 2. CES: make each new check fail once | 13 of 23 noticed faults were failures hidden or reported as success. |
| 3. Smaller pieces | Changes behind faults: median 1,656 lines. Changes with no later fix: 395. A link, not a cause. |

**Code Trace** (read at `44a0f7325`). A plan's proof lines are defined in `skills/plan/references/proof-oracle.md` and asked for by `skills/plan/references/phase-6-document.md` §9. A session started by a coordinator gets the short form from `skills/fleet/references/chip-preamble.md` ("PROOF PLAN") and must answer it in its "FINAL REPORT". `skills/cycle/SKILL.md` Step 5 runs `/persona-test` through `skills/cycle/references/persona-step.md`, which skips backend work. The fail-once rule sits in `AGENTS.md` "Verification discipline", `skills/audit-code/SKILL.md` Step 4.5 with `skills/audit-code/references/guard-proof.md`, and `docs/audit/shared-references/verification-discipline.md` §3.

**One wrong claim found on the way.** `proof-oracle.md` says `/audit-code` reads the proof lines as its rubric. It does not: on `origin/main` at `44a0f7325`, `git grep -i "proof plan"` under `skills` and `scripts` finds only `/plan` itself and the chip preamble. The build removes the claim. The PR text answers each line instead.

## 2. The changes

### Change 1 — Outcomes you can read, and one real run

**Now**: a proof plan has three allowed proofs (a failing test, a check against the source, a calculation). None of them is "look at the screen" or "judge a real example". Nothing asks which setting is most likely to break the change.

**The plan opens with the type of work and one to three outcomes in plain words, each with its check**, so Louis can judge them before building. These are the lines of the existing proof plan, not a new system. Two proofs are added: **real use** and a **judged example**.

| Type of work | Noticed faults | Most likely catch | The check includes |
|---|---|---|---|
| Screen and use | 16 | using it, 11 | a look at the real screen, on phone and computer where both apply |
| AI-made content (notes, slides) | 10 | mixed; 5 of the 11 serious app faults | a real example: what must be kept, left out and never invented |
| Outside services, real files | 8 | using it, 6 | the real service, a large or odd real file |
| Saved data | 3 | reading, 3 | a test, and the stored row read back after a second save |
| Set-up, background jobs | 8 | mixed | a clean start, then a second run |
| CES itself | 23 | tests, 11 | a test that makes it fail once (change 2) |

The coordinator made these groups after the labels were in, and they are small: a guide, not proof.

*Example.* Outcome: "On my phone I can save a note and still see it after reopening the app." Check: real use, phone size, second opening. Right means: the note is there with its full text.

- **Before building**: `/audit-plan` asks of each outcome: *could this be met while the user is still unhappy?* A vague, easy or missing outcome, or a check that does not suit the type of work, is a MEDIUM finding.
- **After building**: someone other than the builder checks each outcome once, in the setting most likely to break it (a phone, large or real data, the real service, a second use). That is a fresh subagent or chat that gets the outcomes and the app, not the builder's reasoning. For a test, CI counts. Never Louis. It uses `/persona-test`, `/click-test --device`, the Obsidian plugin's own driver or the app itself, on a copy or test account. `/ux-lock` can then lock a fault it found.
- **Private data**: made-up or cleaned data by default. No secrets or private content go to the checker or into the PR text without Louis's yes. If that blocks the check, the outcome is "not checked".
- **In `/cycle`** this comes first in Step 5, for backend work too. The existing rule then decides whether `/persona-test` also applies. `--no-persona` does not skip the outcomes.
- **Result, in the PR text**: `seen - <evidence>`, `failed`, or `not checked - <what blocked it>`. Not checked is never a pass. Phone emulation has no real touch, so a touch outcome stays "not checked".
- **Cost** (expected, not measured): about ten minutes and one or two paid calls for an ordinary change, plus the fresh checker's tokens.

**Lighter audits are not part of this build.** To learn whether small screen changes could have them: take the first 10 to 20 screen changes under 500 lines that touch no saved data, keep the full audit on all of them, and read their existing audit summaries. Note whether any round after the first, or the final review, found something a user would notice or that could lose data. One such finding is a reason to keep the full audit. None in 10 to 20 is only a reason to ask Louis about a trial, not proof that it is safe. No review round is removed now.

### Change 2 — CES: make each new check fail once

**Why did the rule not hold? Mostly, it was not there yet.** The fail-once rule landed on 2026-08-07 (`d2a8715e1`, `b352d5bc3`); "Audit your success paths" on 2026-06-27 (`8f041a2f7`).

| The 13 hidden failures, by the date the fault was brought in | Count |
|---|---|
| Before 2026-08-07 | 11 |
| After it | 2 |

So the study does **not** show that the rule fails, nor that it works: CES faults took a median of 75 days to be fixed, so newer ones may still be hidden. The text and the two later faults do show three gaps:

1. **It starts too late.** Step 4.5 applies to a test added for an audit finding, not to a new check in a new feature.
2. **It says "check", not "write".** My reading of the 13: 8 were checks that got nothing or only part of their input, and 5 were writes or syncs that failed quietly.
3. **"It says so" can be too quiet.** In one of the two later cases (`7de59ecd4`, fixed in `ba47c6713`) the audit printed "partial" and still passed a change it had not read. The other (`371c5432a`, fixed in `f7fdc878c`) did report an incomplete check but threw away the reason; this change would probably not have prevented it.

**New text**, replacing the existing `AGENTS.md` bullet (read at the start of every session, in Copilot too):

> **Every new check or stored write ships with a test that makes it fail once**: withhold input it needs, give it a part or something unknown, or break the write. Where the caller decides (exit code, verdict), the result must not be a pass and must say why; a log line is not enough. Red-then-green; the PR text names the test and any fault it caught.

Two different things must be seen. **The code fails honestly**: a check that could not read its list ends as "incomplete" with a non-zero exit; a write that breaks ends as an error, not "done". **The test can fail**: take the protection out and the test goes red, put it back and it goes green. The ordinary case still passes, and so does a list that was read in full and is really empty.

`guard-proof.md` then applies Step 4.5 to these as well, but only where a repo's `AGENTS.md` asks for it, so the apps are unaffected. A test was a possible catch for all 13 and the most likely one for 8.

### Change 3 — Smaller pieces

**Now**: `/plan` splits work into phases and clusters, but gives no size. Clusters alone do not help: `/cycle --ship` puts them all in one PR, and the study measured whole landed changes.

**New text** in `phase-6-document.md` §7b:

> **Aim for pieces under about 500 changed lines** (code and tests; not docs or generated files). A piece that works alone is its own plan and PR, chained by `Depends on`; coupled pieces stay here as clusters. A change keeps its tests. Larger → say why in one line. Guidance, never a gate.

`/cycle` needs no change. **The price**: each extra piece has its own plan, audits and CI run. Work that does not split cleanly should stay whole.

## 6. Right-sizing

- **Too little**: a reminder in chat or memory, which Copilot never sees.
- **Too much**: a gate or a blocking size limit. The freeze to 2027-01-25 forbids it and the evidence does not support it.
- **Chosen**: hand edits in eight files these sessions already read. No new skill, gate, script or collector.

## 7. Files and size

Measured in characters with LF line ends on drafts of the exact edits, against `44a0f7325`. No baseline is raised.

| File | Now | After | Net | Change |
|---|---|---|---|---|
| `skills/plan/references/proof-oracle.md` | 1,717 | 2,495 | +778 | 1 |
| `skills/audit-plan/references/triage-rubrics.md` | 6,976 | 6,522 | -454 | 1 |
| `skills/fleet/references/chip-preamble.md` | 8,951 | 8,990 | +39 | 1 |
| `skills/cycle/references/persona-step.md` | 3,461 | 3,540 | +79 | 1 |
| `skills/cycle/SKILL.md` | 11,894 | 11,894 | 0 | 1 |
| `AGENTS.md` | 59,657 | 59,748 | +91 | 2 |
| `skills/audit-code/references/guard-proof.md` | 1,068 | 1,034 | -34 | 2 |
| `skills/plan/references/phase-6-document.md` | 10,069 | 9,499 | -570 | 1, 3 |
| **Total** | | | **-71** | |

`proof-oracle.md` grows because it carries the types and the two new proofs. The room comes from elsewhere: `triage-rubrics.md` states one rubric twice, and the longer copy goes. The room in `phase-6-document.md` comes from history, repeated explanation and one template bullet that says the same as its neighbour. The `AGENTS.md` bullet loses one sentence (a before/after look is not a proof), which stays in `guard-proof.md`. `npm run skills:regenerate` rewrites the matching copies under `.claude/skills/`. This is one sitting and about 130 changed lines, so there are no phases: one PR, then the normal sync PR in each app. Changes 1 and 3 reach the apps only after that sync.

## 8. Risks

- **The outcomes become a ritual** ("it works"). `/audit-plan` asks the unhappy-user question, and the 30-day reading looks at what was found, not only at whether the lines exist. The session running `/audit-plan` asks it; the GPT prompt is unchanged, so a session judging its own plan may be too kind.
- **Nothing enforces any of this**, on purpose. If sessions ignore the text, the reading shows it, and Louis decides again.

## 9. Proof plan and the 30-day reading

**At build**
- Proof plan (text present and in place): add one assertion per change to the existing `tests/proof-discipline-prose.test.mjs`, including that `/cycle` Step 5 puts the outcomes before the backend skip. Each fails on today's text and passes after the edit.
- Proof plan (sizes and copies): `npm run skills:size:gate`, `npm run skills:check`, `npm run context:check` and `npm run gates:check` exit 0, and no baseline file is in the diff.

**After 30 days**: the CES coordinator reads existing records once, by hand: PR texts, plans and `git log`. Change 2 counts from its merge, changes 1 and 3 from the sync into each app; the repos' counts are then added up. A missing line or test name counts as "no record": not a pass, not a failure, but part of the total.

| Change | Look at | It helped if | Drop it if |
|---|---|---|---|
| 1 | Outcomes in plans, and their results in PR texts | At least half of the app changes a user can notice have a result, and the checks found at least two faults before merge | 20 or more checks found nothing, or Louis had to do them |
| 2 | CES PRs that add a check or stored write: does the text name a fail-once test and any fault it caught? | At least half name one, and at least one caught a fault before merge | At least half name one and none caught a fault |
| 3 | Size of landed features, counted as in the study | At least 35% are under 500 lines | Under 30%, or two or more fix commits say the split caused the fault |

Start point for change 3 (measured 2026-12-26 from `git log --first-parent --numstat origin/main` in the four repos, titles starting with "feat", docs and generated files left out): **63 of 234 features (27%) were under 500 lines in the last 30 days, median 1,015**; in the 30 days before, 35 of 125 (28%), median 995.

Fewer than ten cases means "too early", not "it failed". Any result between the two columns goes to Louis with the figures. The cut-offs are my choice, not from the study. Thirty days **cannot** show fewer escaped faults: those took a median of 3 to 75 days to surface, depending on the repo. "Drop" means putting the old text back in one small PR.

## Decision Log
- D1: outcomes and the real run are lines of the existing proof plan. Rejected: a separate line, step or skill (frozen, and one more thing to remember).
- D4: someone other than the builder checks. Rejected: the builder checks its own work, as in the first version of this plan.
- D2: change 2 edits the resident `AGENTS.md` bullet. Rejected: more text in `verification-discipline.md`, which already says it at length and is read only on demand.
- D3: a piece that stands alone gets its own plan and PR. Rejected: only smaller clusters, which still land as one large change.

## Surprises & Discoveries
- 11 of the 13 hidden CES failures are older than the rule they seemed to break (§2, change 2).

## Outcomes & Retrospective
Nothing built yet.

## Idempotence and Recovery
All edits are text; repeating them is safe, and reverting the one build PR undoes them. The apps then need one more sync.
