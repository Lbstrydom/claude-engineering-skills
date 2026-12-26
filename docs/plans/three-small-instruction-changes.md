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
- [ ] Louis decides on the build
- **Stopping point**: plan written and audited, nothing built.

## 1. Context

A look back at 160 changes in four repos (local study, 2026-12-26) led Louis to ask for a plan for three changes. Its limits hold here too: small groups, all labels by Claude, and "a user would notice" is a rough label.

| Change | What the study found |
|---|---|
| 1. Apps: one real run | A real run was the most likely catch for 23 of 45 noticed faults. Of 25 escaped faults whose change had been tried, a run was still the best catch for 10: the run had missed the case that broke. |
| 2. CES: make each new check fail once | 13 of 23 noticed faults were failures hidden or reported as success. |
| 3. Smaller pieces | Changes behind faults: median 1,656 lines. Changes with no later fix: 395. A link, not a cause. |

**Code Trace** (read at `44a0f7325`). A plan's proof lines are defined in `skills/plan/references/proof-oracle.md` and asked for by `skills/plan/references/phase-6-document.md` §9. A session started by a coordinator gets the short form from `skills/fleet/references/chip-preamble.md` ("PROOF PLAN") and must answer it in its "FINAL REPORT". `skills/cycle/SKILL.md` Step 5 runs `/persona-test` through `skills/cycle/references/persona-step.md`, which skips backend work. The fail-once rule sits in `AGENTS.md` "Verification discipline", `skills/audit-code/SKILL.md` Step 4.5 with `skills/audit-code/references/guard-proof.md`, and `docs/audit/shared-references/verification-discipline.md` §3.

**One wrong claim found on the way.** `proof-oracle.md` says `/audit-code` reads the proof lines as its rubric. No `/audit-code` instruction or script mentions them (`git grep -i "proof plan" -- skills/audit-code scripts` finds nothing); the auditor only sees them as part of the plan text. The build replaces that sentence with a true one: the final report or PR text answers each line.

## 2. The changes

### Change 1 — Apps: one real run

**Now**: nothing asks which setting is most likely to break the change, and backend work gets no run at all.

**New text** in `proof-oracle.md`, short pointers in the chip preamble and `/cycle` Step 5:

> A change an app's user can notice gets one more line, written before building: `Real run: <the setting most likely to break it> / <what to do> / <what must be seen>`. Pick the setting from: a phone, large or real data, the real outside service, a second use.

- **Who does it**: the session that built the change, once, beside the reviews. Never Louis. A journey or phone: `/persona-test`; one page: `/click-test --device`; the Obsidian plugin: its own driver, which already exists; otherwise the app or command itself. `/ux-lock` is not the run: it locks a fault the run found. Phone emulation does not produce real touch, so a touch fault stays `unverified`.
- **When, in order**: (1) `/plan` writes the line; (2) the session builds; (3) it does the run, for backend work too; (4) it puts the result in the PR text. In `/cycle`, Step 5 does the plan's `Real run:` line first, whatever the scope. Only then does the existing rule decide whether `/persona-test` also applies, and backend work still skips that part. `--no-persona` skips the persona test, not the real run.
- **Safe data**: a copy or a test account, never the user's only data.
- **Evidence**, in the PR text: the setting, the action, and what was seen (screenshot, output or log line).
- **Could not run**: `Real run: unverified - <what blocked it>`, never a pass. No change a user can notice: `Real run: none - <why>`.
- **Cost** (expected, not measured): one setting, about ten minutes, at most one or two paid calls.

### Change 2 — CES: make each new check fail once

**Why did the rule not hold? Mostly, it was not there yet.** The fail-once rule landed on 2026-08-07 (`d2a8715e1`, `b352d5bc3`); "Audit your success paths" on 2026-06-27 (`8f041a2f7`).

| The 13 hidden failures, by the date the fault was brought in | Count |
|---|---|
| Before 2026-08-07 | 11 |
| After it | 2 |

So the study does **not** show that the rule fails. Nor does it show that it works: CES faults took a median of 75 days to be fixed, so newer ones may still be hidden. The two later ones and the text do show three gaps:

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

- **Too little**: a reminder in chat or memory. It reaches one session, not Copilot.
- **Too much**: a gate that checks for the lines, or a size limit that blocks. The freeze to 2027-01-25 forbids it and the evidence does not support it.
- **Chosen**: sentences in seven files these sessions already read. Edited by hand. No new skill, gate, script or collector; no review round removed.

## 7. Files and size

Measured in characters with LF line ends on drafts of the exact edits, against `44a0f7325`. No baseline is raised.

| File | Now | After | Net | Change |
|---|---|---|---|---|
| `skills/plan/references/proof-oracle.md` | 1,717 | 2,178 | +461 | 1 |
| `skills/fleet/references/chip-preamble.md` | 8,951 | 8,973 | +22 | 1 |
| `skills/cycle/references/persona-step.md` | 3,461 | 3,535 | +74 | 1 |
| `skills/cycle/SKILL.md` | 11,894 | 11,894 | 0 | 1 |
| `AGENTS.md` | 59,657 | 59,748 | +91 | 2 |
| `skills/audit-code/references/guard-proof.md` | 1,068 | 1,034 | -34 | 2 |
| `skills/plan/references/phase-6-document.md` | 10,069 | 9,451 | -618 | 3 |
| **Total** | | | **-4** | |

The room in `phase-6-document.md` comes from history, repeated explanation and one template bullet that says the same as its neighbour. The `AGENTS.md` bullet loses one sentence (a before/after look is not a proof), which stays in `guard-proof.md`. `npm run skills:regenerate` rewrites the matching copies under `.claude/skills/`. Seven files would normally call for phases, but this is one sitting and about 50 changed lines, so the plan stays flat: one PR, then the normal sync PR in each app. Changes 1 and 3 reach the apps only after that sync.

## 8. Risks

- **The line becomes a ritual** ("Real run: opened the page"). The line asks for the setting most likely to break, and the 30-day reading looks at what was found, not only at whether the line exists.
- **More tests in CES.** One per new check or stored write, not one per branch.
- **Nothing enforces any of this.** That is deliberate. If sessions ignore the text, the reading shows it, and the answer is to drop it or decide again, not to add a gate by default.

## 9. Proof plan and the 30-day reading

**At build**
- Proof plan (text present and in place): add one assertion per change to the existing `tests/proof-discipline-prose.test.mjs`, including that `/cycle` Step 5 puts the real run before the backend skip. Each fails on today's text and passes after the edit.
- Proof plan (sizes and copies): `npm run skills:size:gate`, `npm run skills:check`, `npm run context:check` and `npm run gates:check` exit 0, and no baseline file is in the diff.
- Proof plan (sessions follow the text): none at build time; that is what the reading below is for.

**After 30 days**: the CES coordinator reads existing records once, by hand: PR texts, plans and `git log`. Change 2 counts from its merge, changes 1 and 3 from the sync into each app; the repos' counts are then added up. A missing line or test name counts as "no record": not a pass, not a failure, but part of the total.

| Change | Look at | It helped if | Drop it if |
|---|---|---|---|
| 1 | The `Real run:` line and its result in app plans and PR texts | At least half of the changes a user can notice have a result, and the runs found at least two faults before merge | 20 or more runs found nothing, or Louis had to do runs |
| 2 | CES PRs that add a check or stored write: does the text name a fail-once test and any fault it caught? | At least half name one, and at least one caught a fault before merge | At least half name one and none caught a fault |
| 3 | Size of landed features, counted as in the study | At least 35% are under 500 lines | Under 30%, or two or more fix commits say the split caused the fault |

Start point for change 3 (measured 2026-12-26 from `git log --first-parent --numstat origin/main` in the four repos, titles starting with "feat", docs and generated files left out): **63 of 234 features (27%) were under 500 lines in the last 30 days, median 1,015**; in the 30 days before, 35 of 125 (28%), median 995.

Fewer than ten cases means "too early", not "it failed". Any result between the two columns goes to Louis with the figures. The cut-offs are my choice, not from the study. Thirty days **cannot** show fewer escaped faults: those took a median of 3 to 75 days to surface, depending on the repo. "Drop" means putting the old text back in one small PR.

## Decision Log
- D1: the real run is a line in the proof plan. Rejected: a new step or skill (frozen, and one more thing to remember).
- D2: change 2 edits the resident `AGENTS.md` bullet. Rejected: more text in `verification-discipline.md`, which already says it at length and is read only on demand.
- D3: a piece that stands alone gets its own plan and PR. Rejected: only smaller clusters, which still land as one large change.

## Surprises & Discoveries
- 11 of the 13 hidden CES failures are older than the rule they seemed to break (§2, change 2).
- Features are not getting smaller by themselves: 28%, then 27% under 500 lines.

## Outcomes & Retrospective
Nothing built yet.

## Idempotence and Recovery
All edits are text; repeating them is safe, and reverting the one build PR undoes them. The apps then need one more sync.
