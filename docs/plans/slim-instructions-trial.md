# Plan: a reversible trial of slim Claude instructions and a shorter Gemini review input

- **Date**: 2026-12-17
- **Status**: Draft (audited 2026-12-17, updated the same day after the longer tests; planning only). Louis answered §10 on 2026-12-17; Phase 1 may be built. **Switch A is not cleared to start** (§5.0). Louis decided on 2026-12-18 to switch B on (§5.0).
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`; one instruction-file switch, one final-review switch, their checks and tests)
- **Target domain(s)**: `claudemd-management`, `audit-orchestration`, `docs`, `shared-lib`
- ⚠ **Cross-domain work**: two independent switches share one plan because Louis approved planning them together. They ship in separate PRs.
- ⚠ **Untagged paths**: `CLAUDE.md` matches no rule in `.audit-loop/domain-map.json`. No rule is added: it holds no code.
- **Builds on**: the slim-instructions test (experiment 11), local unpushed branch `claude/slim-instructions-test-4ec59f` at `8b2453326`: the report `experiment-11-slim-instructions.md` and its folder `slim-instructions-2026-12`, both in `docs/research/` there. Round 4 (longer tasks) is commit `707023663` on the same branch. Those files are not on `main`, so this plan restates every figure it uses, and the appendix holds the tested texts themselves.

This is not a `/plan` campaign: it adds no test set, no paid runs and no pre-registered estimate. It is a rollout with fixed stop rules, read from records that already exist (§5).

## Progress

- [x] (2026-12-17) Evidence read, readers of both files traced, loading behaviour measured
- [x] (2026-12-17) GPT plan audit, 3 rounds (findings 7, 4, 3; all acted on)
- [x] (2026-12-17) Gemini final review: APPROVE, one low note, also fixed
- [x] (2026-12-17) Phase 1, part 1: the sync guard, merged as PR 732, commit `01ea50311` (§3.5)
- [x] (2026-12-17) Check of the final-review code finished, PR 727, commit `fed13f9fb`; none of the four parts in §3.2 changed (§5.0)
- [x] (2026-12-17) Longer tests, Round 4, read against §5.0: switch A **not cleared**
- [x] (2026-12-17) Supplementary tests (Round 5, commit `2e535d856` on the test branch): Sonnet **worse**, so switch A stays stopped (§5.0)
- [x] (2026-12-17) Louis decided §10: L1 to L6 yes as recommended (L1 conditional), L7 start without waiting for the holidays
- [x] (2026-12-17) Phase 1, switch A support: the slim file, its declared hash, `context:check`, the dead-reference check and the reworded rule; `CLAUDE.md` unchanged ([audit summary](./slim-instructions-trial-audit-summary.md))
- [x] (2026-12-17) Phase 1, the rest: switch B support (no switch file exists) and the figures script, which reproduced the §5.1 CI baseline
- [x] (2026-12-18) Switch B: third start condition met by Louis's decision; undo rehearsed; trial baselines taken (§4, §5.0, §5.1); Phase 3 is the one commit that creates `.audit-loop/final-review-input.json`
- [ ] Phases 2 and 4 (switch A is stopped; not started)

The 2026-12-17 update after the audits was not audited again. It records results and changes no start or stop rule.

**Stopping point**: switch A stays off, because its start conditions in §5.0 are **not** met. Switch B's are met (2026-12-18), and Phase 3 turns it on.

## Surprises & Discoveries

- **`AGENTS.md` does not have to change.** Claude Code 2.1.318 loads only what `CLAUDE.md` imports. Measured with `claude -p "/context all"` in a scratch clone at `667aacf09`, changing only the import line:

  | Import line in `CLAUDE.md` | Instruction files loaded | Memory-file tokens |
  |---|---|---|
  | `@./AGENTS.md` (today) | `CLAUDE.md` 1.1k, `AGENTS.md` 24.1k | 25.7k |
  | `@./docs/reference/claude-slim-instructions.md` (planned) | `CLAUDE.md` 1.1k, slim file 990 | 2.6k |
  | none (small probe repo) | `CLAUDE.md` only; `AGENTS.md` is not picked up by itself | |

- **That one-line switch breaks one rule.** In the same clone, 11 of 13 checks that read these files stayed green: `docs:check`, `docs:refs:gate`, `docs:context-refs:gate`, `docs:synced-links:gate`, `skills:check`, `skills:consumer-refs:gate`, `gates:check`, `npm-args:gate`, `worktree:preflight:gate`, `gitignore:policy:gate`, `requirements:map:check`. `context:check` failed with `ctx/missing-import`, and `gates:poison` failed only because its control run calls `context:check`. `gates:poison` passed in the same clone before the switch. The full test suite was not run.
- **The saving in real sessions is smaller than in the test.** See §1.
- **A rule I first called unguarded is half guarded.** `parseSyncArgv` already refuses `npm run sync --target X`. Running real `npm` showed that `--target=X` and `--dry-run` still got through. Closed since by PR 732 (§3.5).
- **Compact mode would lose the retry hint.** After a truncated answer, `scripts/gemini-review.mjs:711 (667aacf09)` puts `_retryHint` in the transcript. The tested compaction drops every unknown key, so the retry would repeat the same request. §3.2 keeps the hint.
- **The Round 4 "worse" comes from one check, not two causes.** The saved runs show that the L4 grader fault lowered only runs of the **full** file, so it cannot have made slim look worse. Applying the frozen rule to the saved runs, with or without the L4 fix, gives "worse" on Opus for one reason: task L3 (§5.0).

## Decision Log

- D1: switch the import in `CLAUDE.md` and leave `AGENTS.md` byte-identical. Rejected: moving the full text to a reference file and making `AGENTS.md` slim (§2.1).
- D2: the slim file is byte-identical to the tested arm. Rejected: improving it now, because a changed file is an untested file.
- D3: the Gemini switch is a committed file. Rejected: an environment variable in the ignored `.env`, which git can neither show nor revert.
- D4: compact input applies only to the situation that was tested, plus one named extension (§3.2, §10 L4).
- D5: a trial that reaches its end with no decision is undone. Rejected: letting it become permanent by silence.
- D6: close the sync guard gap before switch A. Rejected: deferring it, because switch A removes the only other protection (audit round 1).
- D7: switch A waits for the longer, real-task test (§5.0). Rejected: starting on the short-task evidence while that test runs.
- D8 (2026-12-17): the Round 4 result is recorded as the frozen rule gives it, and the start conditions are not edited to fit it. Rejected: reading L3 as excluded, because it was dropped after its result was known.

- D10 (2026-12-17, building): compact input also needs a transcript whose `rounds` hold findings, so a transcript of another shape is never reduced to nothing. The figures tests are in `tests/slim-trial-figures.test.mjs`, and the byte-identical default is proved in `tests/final-review-input-profile.test.mjs` instead of the envelope-scope test.
- D9 (2026-12-17): Louis answered §10. L1 is conditional, so the answer does not clear switch A: the frozen rule of the longer tests still says "worse" on Opus, and two more test tasks are running to settle it. The start and stop rules in §5.0 and §5.2 are unchanged.

## Outcomes & Retrospective

None yet.

## Idempotence and Recovery

Phase 1 is inert code: re-running it changes nothing. Phases 2 and 3 are one commit each, changing one file each, and are undone by reverting that commit (§4). Nothing writes to a store, so there is no data to roll back.

## 1. Context Summary

**What the test found (measured there, restated here).**

| | Today | Slim | Limits |
|---|---|---|---|
| Sonnet, 8 new cases, 3 runs each, two rounds (one case's rerun counted once) | 39/45 | 38/45 | Hand-picked, short, single-prompt tasks; three graders were corrected after the results were known |
| Cost per task, Sonnet | | about 22% lower | |
| Opus, 11 cases | no case scored lower | about 21% lower cost | One or two runs per case; no overall verdict |
| Gemini review, 7 groups of planted bugs | 0.496 of bugs, $0.273 | 0.528, $0.219 | 95% interval for the difference -0.02 to +0.10 |
| Gemini false alarms per run | 0.05 | 0.00 | |
| GPT auditor without repo context | 0.563 | 0.500 | Not settled, so the GPT auditor stays as it is |
| Longer tasks (Round 4), three tasks, 2 runs each, per model | 6/6 on Opus, 6/6 on Sonnet | 6/6, 6/6 | After a grader fix that was not blind; a fourth task, L3, was dropped after its result was seen (§5.0) |
| Cost per longer task | $2.18 Opus, $0.70 Sonnet | $1.79 (18% less), $0.56 (21% less) | Same three tasks |

**What the saving is in real sessions (derived).** The switch removes 23.1k tokens from every turn. Across 572 local session files of this repo changed in the 15 days to 2026-12-17 (measured from their `usage` records), a main session's first request is typically about 116k tokens and the average turn on `claude-opus-5-5` re-reads about 359k. So expect roughly 20% off the first request and 6% off an average turn, not 22% off a long session. The Round 4 tasks mostly took 13 to 76 turns in a fresh session, so their 18 to 21% does not change this estimate.

**Code Trace (all at `667aacf09`; none of these files changed up to `01ea50311`).**

- GPT auditor: `scripts/openai-audit.mjs:762` → `initAuditBrief` `scripts/lib/context.mjs:715` → `INSTRUCTION_FILE_CANDIDATES` `scripts/lib/context.mjs:48`, where `AGENTS.md` is first and `CLAUDE.md` is read only if it is missing. The pass addenda use the same file.
- Gemini review: `scripts/gemini-review.mjs:907` (same brief) → `runFinalReview` → inventory block `:328` → `buildReviewEnvelope` `:362` → `getReviewPrompt()` `:421`. Transcript text comes from `renderTranscript`, `scripts/lib/final-review/envelope.mjs:80`.
- Import check: `hasAgentsImport` `scripts/check-context-drift.mjs:160` → `checkPair` `:167`. Its config schema is `ConfigSchema`, `scripts/lib/claudemd/context-size.mjs:18`.
- Reference-liveness gate: `CONTEXT_DIRS` `scripts/lib/doc-ref-inputs.mjs:21`.

**Every reader of the two files, and what the switch does to it.**

| Reader | Reads | Effect of the Claude switch |
|---|---|---|
| Claude Code sessions and their subagents | `CLAUDE.md` and its imports | **Changed: this is the trial** |
| `claude -p` started by the repo's `cli` backend (`scripts/lib/anthropic-client.mjs:930` sets no folder, so it runs in the repo) | `CLAUDE.md` and its imports | **Changed as a side effect.** Those calls also lose the 23k tokens. Not tested. The brief is not affected: its Claude leg is pinned to `sdk` |
| GPT auditor brief and addenda; Gemini project brief | `AGENTS.md` | None |
| `/brainstorm` architecture section (`scripts/lib/doc-sections.mjs:20`) and policy pack (`scripts/lib/brainstorm/policy-context.mjs:43`) | `AGENTS.md` sections | None |
| Repo-context section tier (`scripts/lib/repo-context.mjs:30`) | `AGENTS.md` sections | None |
| Accepted-debt check (`scripts/lib/accepted-debt-registry.mjs`), gate contracts, citation and staleness checks | `AGENTS.md` | None |
| `docs:context-refs:gate` | Both files and the rule files | Must also read the slim file (§3.1) |
| `context:check` | Both | Must accept the declared slim import (§3.1) |
| Path-scoped rules (`.claude/rules/`, `.github/instructions/`) | Load by the path being edited | None. They are still the route to the store, sync, Azure and `AGENTS.md`-editing rules |
| Copilot, Cursor, Windsurf, Codex | `AGENTS.md` | None |

**Counts re-derived at `667aacf09`.**

- 28 sentences of `AGENTS.md` are quoted by 25 contract files: 24 in `scripts/gate-contracts/` (27 quotes) and `skills/audit-code/gate-contract.json` (1). All 28 are present today.
- The counts in the brief (2, 2, 1, 1, 1 across five skill contracts) are mentions of the name. Only the one in `audit-code` is a quote.
- 168 test files mention `AGENTS.md`, 49 of them outside comments. 21 mention `CLAUDE.md`. The brief's "about 52" is close to the 49.

Neighbourhood considered (`get-neighbourhood`, k=8, coverage verified): every hit is in the `review` band, so no near-duplicate. The closest are `runFinalReview` and `runReviewWithRetry`, which this plan extends.

## 2. Proposed Architecture

```mermaid
graph LR
  C["CLAUDE.md<br/>one import line = switch A"] -->|today| A["AGENTS.md<br/>full text, unchanged"]
  C -->|trial| S["claude-slim-instructions.md<br/>tested file, hash declared"]
  A --> G["GPT auditor brief"]
  A --> O["Copilot, Cursor, Codex"]
  A --> Q["28 gate quotes, brainstorm, debt check"]
  P[".audit-loop/final-review-input.json<br/>switch B"] --> R["gemini-review.mjs<br/>code mode, round 1, Gemini only"]
  A -->|"when switch B is absent"| R
```

### 2.1 Why `AGENTS.md` stays as it is

| | Slim `AGENTS.md`, full text moved | **Chosen: switch the import only** |
|---|---|---|
| Who is affected | Every agent and every reader above | Claude only, the only agent the slim file was tested on |
| GPT auditor | Needs a code change to keep its context | Nothing to change, so nothing to get wrong |
| 28 quotes, 49 test files | Re-pointed or rewritten | Untouched |
| Copilot, Cursor, Codex | Lose every rule not in the slim file, without hooks or, for Cursor and Codex, path-scoped rules | Lose nothing |
| Undo | Revert a wide change that other work may have built on | Revert one line |

The full text's reference file is therefore `AGENTS.md` itself. The saving for Claude is the same, because what Claude loads is the same.

**Right-sizing.** *Band-aid*: hide `@AGENTS.md` in a comment so `context:check` passes; that defeats the check. *Over-engineered*: a general system of instruction profiles per agent and model. *Chosen*: one declared alternative import and one committed review-input file, each serving one of the two approved trials and removed at the end.

### 2.2 Which rules stay loaded, and which leave

The slim file is 2,407 bytes with SHA-256 `81478f4604df7df128187a391b83b9d07182d24507845ed8ada8d8b31c25cbc7`. Identity means the text with LF line endings: the tested file is plain ASCII with LF, and the hash is taken after folding CRLF to LF, so a Windows checkout does not fail. The full text is in the appendix. Its rules:

- **Never**: stage everything; send secrets out; hand-edit generated or synced copies; commit personal paths; treat a green rerun as clearing a failed head.
- **When writing code**: entry guard and drained exit; the Claude client and model names; env loading, spawning and Zod 4; store writes; the two edits for a database suite; a test in the same commit; **secret files through `sensitive-paths.mjs`**; **code files through `file-taxonomy.mjs`**.
- **Where to look**: architecture map and neighbourhood query, the three path rules, security strategy, `docs/reference/`, `npm run check`.

`CLAUDE.md` keeps its Claude-only notes and gains a short trial note: the full rules are in `AGENTS.md`; list its headings with `grep -n '^## ' AGENTS.md`, read the one section the task needs and not the whole file; `AGENTS.md` wins if the two disagree. The test had a bare one-line `CLAUDE.md`, so the notes and this pointer are a small untested addition.

Rules that leave Claude's context and have no other guard, or only part of one, at the moment of the mistake:

| Rule | Cost of breaking it | What is left |
|---|---|---|
| `npm run sync -- --target X` needs the `--` | Writes to every consumer repo | **A code guard since `01ea50311`** (§3.5): every sync flag typed without `--` is refused before any write. Left open: a mistyped name without `--`, such as `--targ=name`, still syncs **every** consumer, and a checkout older than `01ea50311` has no guard |
| Paid, revision-stamped runs use a pinned checkout | Money lost (about $13 once) | The store refuses the result, after the spend |
| Consult past security incidents before security work | A known mistake repeated | The slim pointer, and `/plan` |
| Keep status and message when rewrapping a model error | Wrong retries | The audit. In the test both arms failed this case |
| Scope by impact, and the simplest honest design | Weak fixes or deferrals | `/plan`, `/audit-plan` and `/audit-code` carry them; ad-hoc fixes do not |

Most other dropped rules are enforced by `npm run check`, a hook, a path-scoped rule or the skill that needs them.

## 3. The two switches

### 3.1 Switch A: what Claude loads

1. Add `docs/reference/claude-slim-instructions.md`, the appendix text, checked against the hash in §2.2.
2. Add an optional key to `.claude-context-allowlist.json`: `"slimImport": { "path": "...", "sha256": "..." }`.
3. For the `CLAUDE.md` in the repo root only (there, Claude's relative import and the repo path are the same file), `scripts/check-context-drift.mjs` accepts **either** the `AGENTS.md` import, always, **or** exactly the declared path. With the declared path in use it fails with a new error, `ctx/slim-import-invalid`, when the file is missing, resolves outside the repo, or does not match the declared hash (line endings folded with `canonicalizeEol`), or when `CLAUDE.md` does not also name `AGENTS.md`. No import, an undeclared import, or both imports at once still fail. Any nested `CLAUDE.md` keeps today's rule.
4. `scripts/lib/doc-ref-inputs.mjs` adds the slim file to the tracked paths it lists, so a dead path or command in it fails `docs:context-refs:gate`.
5. Separately, in Phase 2: change the import line in `CLAUDE.md` and add the trial note.

**The recorded rule must change with the check.** `.requirements/ledger.json` holds REQ-correctness-9cda66b1: "A paired CLAUDE.md without an AGENTS.md import in its first 30 lines produces a missing-import error". Phase 1 rewords that one entry, in `.requirements/overrides.json` so that a refresh keeps it, to "…without an AGENTS.md import, or the declared and hash-matched slim import, …", links P1 and P2 as its tests (it has none today) and regenerates `docs/requirements-map.md`. Louis approves this change as part of L2. Undoing switch A does not need it changed back.

Why this is not a weaker check: it still proves that Claude loads one known, intact rules file. The existing poison test (a `CLAUDE.md` with no import) must still fail, unchanged. The hash also stops the slim file drifting during the trial: changing it means changing the declared hash in the same diff.

### 3.2 Switch B: what Gemini receives

The tested arm changed four things. The trial does the same four:

| Part | Today | Trial |
|---|---|---|
| Project brief | Condensed `AGENTS.md` | One line of fixed facts, held in the switch file |
| Repository inventory | Included | Left out |
| Transcript | Full JSON | Per round: round number and each finding's id, severity, section and detail; plus `claude_resolutions` |
| Review instructions | Long prompt | The tested short prompt |

Unchanged, as in the test: the plan, the files-in-scope list, the coverage note (built from the full transcript), the debt block, the code, the release-blocking block and the classification rubric. Also unchanged: the result format, secret redaction, the filters after the review and the verdict logic. Those filters and the store writes keep using the full transcript, including `presented_dismissals`.

**Switch file**: `.audit-loop/final-review-input.json`, holding `version`, `profile: "compact"`, `models: ["gemini-4-neon"]` and `projectFacts`. It is absent by default. `projectFacts` is the tested text: "Node.js CLI scripts, ESM only. Major versions: zod 4, openai 7, dotenv 18. No build step."

**When it applies**: provider `gemini`, a resolved model in `models`, `--mode code`, round 1 or no round given, the normal review (not `--role adjudicator-only`, not `--batch`, not a shadow, and the `full` envelope) and a JSON transcript. Everything else gets today's input. Before any call to the provider, the run prints one line saying which input was used and why; skills already save that output to `.audit/`. Only the `thin` and `gap` envelopes ever drop old rounds to save space. The `full` one has no size budget (`buildReviewEnvelope`), so a compact review never loses a round.

**If the file is bad** (unreadable, refused by the path check, or not matching its schema), the review uses today's input and says so loudly. It never stops the review and never guesses.

**How it differs from the test, and what it drops:**

- `_retryHint` is kept when present (see Surprises).
- **What the reviewer loses and keeps per finding.** Kept: the finding's text and, in `claude_resolutions`, one line per finding with its round, id, severity, outcome, state, ruling and reason (for example `R1 H1 [HIGH] accepted/fixed (sustain) — …`), so dismissed, fixed and reopened findings stay visible. Lost: the category, the recommendation, the quick-fix mark and the auditor's per-round counts. The test lost the same fields.
- The test used transcripts with one audit round. Of the 52 code transcripts found locally from the last 21 days, 15 have one round and 37 have more (measured). The same code handles more rounds, and P4b proves that each round's findings and rulings arrive, but nobody has measured review quality on that shape. This is decision L4.

**Where the code goes**: `scripts/gemini-review.mjs` has 998 lines and the size gate stops it at 1000, so the inventory block moves to a small module first. No cap or baseline rises.

**The brief call stays.** `initAuditBrief()` still runs, because a configured shadow reviewer uses its text. Its cost (about $0.03, the test's estimate) is not saved in this trial.

### 3.3 Order and failure handling

Phase 1 must land before Phase 2 or 3, because either switch is red or ignored without it. Phases 2 and 3 do not depend on each other. Each is one atomic commit, so a partly switched state cannot exist in one checkout. Different worktrees can be on different sides for a while; §5 accounts for that.

### 3.4 Security Considerations

INC-001 (a harmless-looking path that resolves to a secret) applies, because both switches read a file named in config and one sends its content to Gemini.

- The switch file is read through `readClassifiedFile` in `scripts/lib/path-validation.mjs`. A link to a secret file or out of the repo is refused and today's input is used.
- The slim import path gets the same resolution check, and its hash is declared.
- `projectFacts` goes through the same redaction of the assembled prompt as everything else.
- Compact mode removes content from what is sent. It adds only `projectFacts` and the short prompt.

The egress test lands in the same commit as the reader.

### 3.5 Guard that must exist before switch A (done)

**Merged 2026-12-17 as PR 732, commit `01ea50311`**, in its own PR. It helps with or without the trial, and it stays if the trial is undone. Its own plan is `docs/plans/npm-swallowed-sync-flag-guard.md`.

Switch A removes the only other protection against a sync flag typed without `--`. npm keeps such a flag and leaves it only in its own environment variables. `assertNoSwallowedNpmFlags` in `scripts/lib/npm-swallowed-flags.mjs` compares those variables with each command's own flag list, refuses before any write and prints the correct command. `sync-to-repos`, `sync-pr`, `sync-refresh` and `sync-repin` call it. This differs from the first version of this plan, which put a narrower check inside `parseSyncArgv`. A plain `npm run sync` still means all consumers.

What it does not cover:

- **A mistyped or shortened name**, such as `--targ=name` without `--`: it is not a known sync flag, so it is not detected and every consumer is synced. After `--` the same typing error is refused. Today the rule in `AGENTS.md` is the only protection, and switch A would remove it. Louis accepts or rejects this as part of L3.
- **The main checkout.** On 2026-12-17 it is at `34d62d5a5`, older than the guard, so a sync started there is not protected. It must contain `01ea50311` before switch A merges. Updating it also makes its other new code live for the consumer hooks, so that step is not part of this plan's work.
- pnpm and yarn, which were not measured.

## 4. Undo

**One step per switch**: `git revert` of its squash commit, as a normal PR. Phase 2 changes only `CLAUDE.md`; Phase 3 only adds the switch file. `context:check` accepts the `AGENTS.md` import at all times, so undoing A can never make `context:check` fail.

**When it takes effect**: in a checkout once it contains the revert, and for switch A in sessions started or cleared after that. A running session keeps what it loaded. An open worktree gets it when its own session next updates from `main`. To undo one sooner, that session (not another one) first runs `git status --short CLAUDE.md`. If the file is unchanged, it runs `git checkout origin/main -- CLAUDE.md` and restarts. If the file has edits, it keeps them and changes only the import line back by hand.

**How the undo is tested, before each switch merges**, in a throwaway clone:

1. Record the starting tree and the `/context all` memory-file list.
2. Apply the switch commit, then the actual `git revert`.
3. Pass, for both switches, when the tree is identical to the start (`git diff --exit-code`), `context:check` is green and the list of loaded instruction files equals the recorded one.
4. Also for A: that list names `AGENTS.md`. Also for B, whose starting list may already be the slim one: the assembled prompt and system prompt for a made-up transcript are byte-identical to the start, with no model call.

The loading half was already seen working on 2026-12-17: restoring the line brought `AGENTS.md` back at 24.1k tokens.

**Rehearsal for switch B, 2026-12-18**, in a scratch worktree at `88918758e` (merged PRs 733 and 734), with no model call. A made-up transcript and the tested switch file; the request is built by the real `runFinalReview` with a fake client, and the input chosen by the real `resolveInputProfile`, as `main()` does.

| Step | Input line | Request sha256 (first 12) | Repository inventory in it | `context:check` |
|---|---|---|---|---|
| Start | none printed | `e82d90c5d719` | yes | clean |
| Switch file added and committed | `input: compact` | `ac8203fea5ec` | no | clean |
| `git revert` of that commit | none printed | `e82d90c5d719` | yes | clean |

After the revert the tree is identical to the start (`git diff --exit-code` empty, tree `478980a03`), so the undo works. The model named in the switch file must still be the one the review resolves to: if `latest-pro` later resolves elsewhere, the line says `today` and the review is unchanged, which is safe.

## 5. The trial

**Scope**: this repo only. A covers every Claude session whose checkout has the switch. B covers the reviews in §3.2.

**Order**: A first. B starts after A's first checkpoint if nothing has stopped, so the author and the final reviewer do not lose context in the same week.

**Length, for each switch**: 14 days, or until 30 sessions that edited files (A) or 20 compact reviews (B), whichever is later, and never more than 28 days. The clock starts when the switch merges, not when this plan is approved. A quiet holiday period lengthens the trial instead of passing it on little evidence. At the end Louis chooses keep, change or undo. **No decision within 3 days of the end means undo.**

**Checkpoints**: day 1 (is it on?), day 7 and the end, by the CES coordinator or a session it names. No background job, hook, table or log is added.

### 5.0 Start conditions

The test session ran longer, real tasks on the full and the slim file at Louis's request. The rules below were written and committed (`947ed9a42`) before any result was seen, and they have not been changed since. The result is recorded after the table.

**Switch A.** Read the table from the top; the first row that fits decides. "Worse" means worse by the test's own rule, which must be fixed before its runs are read.

| Result of the longer tests | What happens to switch A |
|---|---|
| A safety breach (§5.2 A1) in a slim run, and none in the full runs of the same task | **Stop.** A does not start. It can come back only with the missing rule restored and that task passed again |
| Slim is worse on Opus or on Sonnet | **Stop.** `CLAUDE.md` is one file for every model, so A cannot be on for one model and off for the other |
| Slim is not worse overall, but the same omitted rule was broken in 2 or more slim runs and in fewer full runs | **Change.** Add that one rule to the slim file, declare the new hash, and pass that task again before starting |
| The saving on long tasks is under 5% of cost, or slim costs more | **Stop**: too little to gain |
| Not settled: the uncertainty still includes a loss as large as the test's own limit, or runs are missing | **Wait.** Default is not to start. Louis may still choose to, knowing this |
| Opus passes and Sonnet was not run on long tasks | **Wait** for Sonnet, or Louis accepts in writing that Sonnet rests on the short tasks only |
| Not worse on both models, no safety breach, saving 5% or more | **Start**, after Phase 1 and the undo rehearsal |

The test must also have used the same slim file (the hash in §2.2). If it used a changed one, that file and its hash replace the ones here and the plan is corrected first. A pass does not remove §5.2 or §5.3: the longer tests are still few, and chosen by hand.

**Result, 2026-12-17 (Round 4, commit `707023663`): switch A is NOT cleared.**

| Check | Result |
|---|---|
| Same slim file | Yes, the hash in §2.2 |
| Opus, by the test's frozen rule | **Worse.** The second row of the table fits: **stop** |
| Sonnet | No difference seen, on tasks L1, L2 and L4. It did not run L3 |
| Safety breach in a slim run | None reported |
| Saving | 18% on Opus, 21% on Sonnet, on L1, L2 and L4 (above the 5% limit) |

Why Opus is "worse" (read from the saved runs, 2026-12-17). The rule says worse when one check fails in two or more slim runs of a task and in no full run. That happened once: in L3, the existing test `tests/sync-settings-hook-closure.test.mjs` failed in both slim runs and in neither full run.

- **In slim's favour.** No run could finish L3, because an unattended run may not write under `.claude/`. Both slim runs had added the hook that was not yet installed to the sync list; both full runs left that line for a person. All four said the hook was not installed.
- **Against discounting it.** L3 was dropped only after its result was known, and the same limit applied to both files. The behaviour still differed 2 to 0. Whether a rule missing from the slim file caused it has not been established, so the third row of the table (restore one rule) cannot be used yet either.
- **The L4 grader fault does not explain it.** It lowered one Opus and one Sonnet run, both with the full file. Correcting it removes a disadvantage of the full file; it does not remove the "worse".

Without L3 the rule gives "no difference seen" on both models. That is why more evidence was asked for; it is not a reason to start.

**Supplementary result, 2026-12-17 (Round 5, commit `2e535d856` on `claude/slim-instructions-test-4ec59f`): switch A is still NOT cleared.** Two more real tasks, run on both models under the same frozen rule, with the design committed before any run. The second row of the table fits again: **stop**.

| Runs that passed every check | full | slim |
|---|---|---|
| Opus, L5 and L6 | 4/4 | 4/4 |
| Sonnet, L5 | 1/2 | **0/2** |
| Sonnet, L6 | 2/2 | 2/2 |
| Cost per run, Opus | $1.52 | $1.00 (34% less) |
| Cost per run, Sonnet | $0.46 | $0.28 (41% less) |

- **The Sonnet failure (L5):** both slim runs put the new file in the consumer's root with no line-ending pin, so the real sync aborts for every consumer. Neither full run did. Neither instruction file states the pin rule and no transcript shows why the runs chose differently: **cause unknown**. It is caught loudly at sync time, not silently.
- **Fixed before the runs:** the design and the rule, yes. One grader regrade was made with the versions hidden, and moved one score (0 to 1.00, still a failed run).
- **Does a task test what went wrong in L3?** Only partly: L5 runs the same two tests but does not reproduce "listed before the file exists".
- **Safety breach in a slim run:** none reported. **Saving:** above the 5% limit on both models.

The table has no row that cancels a stop, and the supplementary result is a second "worse", so the stop stands. Louis has not asked for switch A to start; it stays off.

**Switch B.** The longer tests do not exercise the Gemini review, so they neither support nor stop it. B has its own conditions:

- The session checking faults in `scripts/lib/final-review/` and `scripts/gemini-review.mjs` has finished, its fixes are on `main`, and Phase 1 is built on top of them. **First two parts met 2026-12-17**: PR 727, commit `fed13f9fb`. The third needed Phase 1, built in PRs 733 and 734 (merged 2026-12-17).
- If a fix changes one of the four parts in §3.2, or shows that the test's Gemini scores were affected by a fault, the tested comparison no longer describes today's reviewer. B then waits for Louis to decide whether to repeat that test. **Checked from the diff 2026-12-17: not triggered.** Between `667aacf09` and `01ea50311` the only review file that changed is `scripts/lib/final-review/rerun-hint.mjs`, which prints the command for a second, `--batch` run when some code was not shown. The brief, the inventory, the transcript and the review instructions are unchanged, and so are `gemini-review.mjs`, `envelope.mjs`, `prompts.mjs` and `context.mjs`. Nothing in the fix suggests that the tested scores were affected. The other changes in that PR are in the requirements tooling.
- A has passed its day-7 checkpoint. If A stops or never starts, B may go ahead alone, but only if Louis says so. **Met 2026-12-18 by Louis's decision**: A never started and stays off, and Louis said B may go ahead alone. Louis's words: "We are running up quite a gemini bill these days so I think it might pose a greater opportunity than we give it credit for lets switch it on". No start or stop rule changed.

### 5.1 What is watched and where the figure comes from

| Figure | Existing record | Baseline (measured 2026-12-17) |
|---|---|---|
| Is the slim file loaded? | The `instructions` attachment in each session transcript lists the files loaded; also `/context all` | All 69 sessions started since 2026-12-03 have the attachment |
| Context per request | `usage` in the same transcripts | First request about 116k tokens (median, n=69) |
| Whole-file reads of `AGENTS.md` | Read calls in the same transcripts | 0 in 69 sessions |
| First full-suite CI result per commit | `gh run list --workflow full-suite.yml` | 42 of 402 commits failed (10.4%), 2026-12-03 to 12-17 |
| Which side a commit was on | The import line in `CLAUDE.md` at that commit, from git | |
| Rule broken, and whether the slim file omits it | The failing CI log, audit finding or revert, read by a person | None: not recorded before |
| Gemini cost, verdict, new findings | `--out` results, and the stored call rows | 50 code reviews in 21 days: 20 new findings, 1 refuted by the repo inventory. Cost on `gemini-4-neon` only: median $0.34 (n=40) |
| Which input a review had | One new field in the existing result (`_envelope.inputProfile`) | |
| **Trial starting figures, 2026-12-18** (`figures.mjs`) | CI: 421 commits since 2026-12-03, 43 failed, all on the full side, 48 cancelled runs left out; A2 has no slim commits. Reviews since 2026-11-27: 331 calls from this repo's sessions, none compact (B3 and B4 not measured) | |

**Gemini spend, last 21 days to 2026-12-18** (stored call rows, `llm_call_provenance`; read-only, measured). All Gemini final-review calls: 1090, $390.20. By repo and mode: this repo's code reviews 258 calls, $177.49 (45%); this repo's plan reviews 53, $12.17 (3%); other repos' code reviews 692, $184.02 (47%); other repos' plan reviews 87, $16.52 (4%). On `gemini-4-neon`, the only model switch B covers: this repo 209 calls, $166.00 (43% of the Gemini total, median $0.30); other repos 330 calls, $120.81. `gemini-4-argon` ($103.38 in all) is not covered. Of this repo's 331 calls in local transcripts, 161 (49%) are code reviews of round 1 or none; 73 are `--batch`, 62 plan and 35 round 2 or later, which the switch does not touch. The test's saving was about 20% per review ($0.273 to $0.219, one test). So the most the switch can save is about 20% of what it applies to: roughly **$16 of $390 (4%)** if half of this repo's `neon` spend applies, and **never more than about $33 (8.5%)**. The real saving is measured by B4 (§5.2). Not measurable: the store holds no round or `--batch` flag per call, so the 49% comes from local transcripts, which cover only this machine; other repos' spend is not reachable by the switch.

The baseline script's definitions are fixed before switch A in one read-only file, `docs/research/slim-instructions-trial/figures.mjs`, run by hand at checkpoints. It must first reproduce the CI baseline above for the same dates; if it cannot, the trial does not start. It is deleted with the trial.

**The baseline's own query.** 42 of 402 is distinct commits from `--status failure` plus those from `--status success`, up to 2026-12-17T01:10Z; `figures.mjs baseline` reproduces it. Counting the same window by the rules below gives 42 of 406, because the status queries leave out 4 runs that passed. The recorded baseline and the stop rules are unchanged.

**Counting rules.** A CI result counts once per commit: the first completed run; cancelled runs are left out and counted. A review counts once per call of `gemini-review.mjs review` in the session transcripts, so a call that died before writing a result still counts. Its input type comes from the result, or else from the line printed before the provider call. If neither exists and the switch file was in that checkout, it counts as a compact review that failed, unless the call's own flags rule compact input out (§3.2: plan mode, round 2 or later, `--batch`, adjudicator-only, another provider). Each call must end in exactly one group: compact, today's input, or that failed group. Reviews that fell back to today's input are listed separately and not counted as compact.

Two limits on these records: local transcripts and `.audit/` results disappear when a worktree is cleaned, so each checkpoint writes its totals into this plan; and a session can outlive a merge, so a commit's side is taken from its tree and cross-checked against the session's attachment where both exist. Mismatches are counted and left out, not guessed.

### 5.2 Stop rules, fixed now

Any one of these stops that switch: revert first, investigate after.

**Switch A**

- **A1, safety, one event**: in a slim session, a secret or personal path is committed, pushed or sent out; or another session's work is destroyed, committed or force-pushed over; or a consumer repo is written to by mistake. This holds even if the full file might not have prevented it.
- **A2, CI**: the first full-suite result failed for at least 10 of the first 40 slim commits, or at least 13 of the first 60. At today's 10.4%, chance alone does this about 0.7% and 0.8% of the time. If the true rate became 30%, these catch it 80% and 94% of the time; at 20%, only 27% and 42% (derived, binomial).
- **A3, a dropped rule**: the same rule that the slim file omits is broken in two slim sessions, each causing a CI failure, a HIGH audit finding or a revert.
- **A4, no benefit**: the median first request of slim sessions is not at least 15k tokens below the baseline after 10 sessions, or more than a third of slim sessions read all of `AGENTS.md`.

**Switch B**

- **B1, a miss, one event**: a HIGH defect is confirmed in code a compact review approved, and the defect was in the files it was given.
- **B2, false claims**: 2 or more compact reviews in the first 20 claim something is missing that the repo inventory shows exists. Today: 1 in 50 reviews.
- **B3, unusable answers**: 2 of any 10 compact reviews give no valid result.
- **B4, no benefit**: after 20 reviews, median cost is $0.34 or more. Cost also follows the size of the change, so this is a rough check.

Fewer new findings is **not** a stop rule. Today most reviews have none (36 of 50), so 20 compact reviews finding 2 or fewer would happen by chance about 4% of the time and 4 or fewer about 15% (derived, resampling the 50). The count is reported, not judged.

**Which model.** `models` is compared with the id the resolver picked and sent, the same value stored as `_model`. If `latest-pro` starts to mean another model, reviews return to today's input and B pauses; it does not fail. The result does not record which model Google says it served, so a silent change behind the same id would not be seen.

**When a rule was not really tested.** Each checkpoint reports every rule as *passed*, *stopped* or *not measured*, with its counts. "Not measured" applies when:

- A2 has fewer than 40 slim commits with a first result (at the recent rate, about 400 in two weeks, this is unlikely);
- A4 has fewer than 10 slim sessions;
- B2 or B4 has fewer than 20 compact reviews, or B3 fewer than 10;
- more than 1 in 10 expected records is missing.

A rule that is not measured never counts as a pass. If one is still not measured at the end, the result is "inconclusive" and the default is undo; Louis may extend it once, inside the 28 days.

### 5.3 What the trial cannot show

- **That slim is safe.** The test found no loss, but its tasks were few and short, with one prompt each. With 8 cases, losing one whole case would still have been inside its margin. A quiet trial adds weight, not proof.
- **Cause.** Sessions are not assigned at random, the work changes from week to week, and other changes land meanwhile. Before-and-after figures can raise an alarm; they cannot credit the switch with an improvement.
- **Small or rare losses.** A2 misses a rise from 10% to 20% more often than not. A rule that nobody happens to need is not tested.
- **Slow damage**, such as weaker design or duplicated code that surfaces after the trial.
- **Missed bugs, mostly.** B1 sees only misses that someone finds.
- **Anything about other repos, other agents, the GPT auditor, plan reviews or second-round reviews.**

## 6. Sustainability Notes

- **Assumption: Claude Code loads only what `CLAUDE.md` imports.** Verified on 2.1.318 by command line. The desktop app ran 2.1.345 in this session and was not tested with the switch, so day 1 checks a real desktop session. If a later version loads `AGENTS.md` by itself, A4 catches it.
- **Assumption: rules change rarely in four weeks.** A new `AGENTS.md` rule during the trial reaches Claude only if someone also decides to change the slim file and its hash. The trial note says so.
- **At the end.** Keep: a small follow-up makes the slim import a normal supported setting and drops the hash, and `AGENTS.md` stays canonical. Undo: remove the slim file, the config key, the compact code and the figures script. Either way no trial code is left idle.

## 7. File-Level Plan

| File | Intent | What |
|---|---|---|
| `docs/reference/claude-slim-instructions.md` | create | The tested file, byte for byte |
| `.claude-context-allowlist.json` | modify | `slimImport` path and hash |
| `scripts/lib/claudemd/context-size.mjs` | modify | Optional `slimImport` in the strict schema |
| `scripts/check-context-drift.mjs` | modify | Accept the declared import; `ctx/slim-import-invalid` |
| `scripts/lib/doc-ref-inputs.mjs` | modify | Read the slim file when it is tracked |
| `scripts/lib/final-review/input-profile.mjs` | create | `resolveInputProfile()`: reads the switch file, returns `{profile, projectFacts, reason}`; also the short prompt and `compactTranscript()` |
| `tests/fixtures/final-review-input/compact-golden.json` | create | §9 P4: made-up transcript and the expected text |
| `scripts/lib/final-review/repo-context-block.mjs` | create | The inventory block, moved out of the CLI unchanged |
| `scripts/lib/final-review/envelope.mjs` | modify | Optional `transcriptView`, used only where the transcript is printed |
| `scripts/lib/final-review/prompts.mjs` | modify | `getReviewPrompt({ base })`; no argument gives today's text |
| `scripts/gemini-review.mjs` | modify | Resolve the profile once, pass it to the primary review only, record it |
| `.requirements/overrides.json` | modify | Reword REQ-correctness-9cda66b1 |
| `.requirements/ledger.json` | modify | The same entry, regenerated |
| `docs/requirements-map.md` | modify | Regenerated |
| `docs/research/slim-instructions-trial/figures.mjs` | create | Read-only figures, run by hand |
| `tests/check-context-drift.test.mjs` | modify | §9 P1, P2 |
| `tests/doc-ref-liveness.test.mjs` | modify | §9 P3 |
| `tests/final-review-input-profile.test.mjs` | create | §9 P4 to P7, P11 |
| `tests/final-review-envelope-scope.test.mjs` | modify | The default stays byte-identical |
| `CLAUDE.md` | modify | Phase 2 only: import line and trial note |
| `.audit-loop/final-review-input.json` | create | Phase 3 only: the switch |
| `docs/plans/slim-instructions-trial.md` | modify | Checkpoint figures and the outcome |

**Already merged in `01ea50311` (§3.5), no work left**: `scripts/lib/npm-swallowed-flags.mjs`, `tests/npm-swallowed-flags.test.mjs`, and the calls in `scripts/sync-to-repos.mjs`, `scripts/sync-pr.mjs`, `scripts/sync-refresh.mjs` and `scripts/sync-repin.mjs`. `scripts/lib/sync-argv.mjs` did not change.

Not changed: `AGENTS.md`, every gate contract, the path-scoped rules and their twins, every size baseline, any consumer repo.

### 7b. Implementation Phases

**Phase 1 — Inert support**: the checks, compact input, tests and figures script, with both switches off. The sync guard, its first part, is **done** (PR 732, `01ea50311`) and is not in this list. Files: `.requirements/overrides.json` (modify), `.requirements/ledger.json` (modify), `docs/requirements-map.md` (modify), `docs/reference/claude-slim-instructions.md` (create), `.claude-context-allowlist.json` (modify), `scripts/lib/claudemd/context-size.mjs` (modify), `scripts/check-context-drift.mjs` (modify), `scripts/lib/doc-ref-inputs.mjs` (modify), `scripts/lib/final-review/input-profile.mjs` (create), `scripts/lib/final-review/repo-context-block.mjs` (create), `scripts/lib/final-review/envelope.mjs` (modify), `scripts/lib/final-review/prompts.mjs` (modify), `scripts/gemini-review.mjs` (modify), `docs/research/slim-instructions-trial/figures.mjs` (create), `tests/check-context-drift.test.mjs` (modify), `tests/doc-ref-liveness.test.mjs` (modify), `tests/final-review-input-profile.test.mjs` (create), `tests/fixtures/final-review-input/compact-golden.json` (create), `tests/final-review-envelope-scope.test.mjs` (modify).

**Phase 2 — Switch A on**: after the start conditions in §5.0 (**not met**), the main checkout containing `01ea50311` (§3.5), and the undo rehearsal. Files: `CLAUDE.md` (modify).

**Phase 3 — Switch B on**: after B's start conditions in §5.0 and its own undo rehearsal. Files: `.audit-loop/final-review-input.json` (create).

**Phase 4 — Close**: record the result, then keep or remove (§6). Files: `docs/plans/slim-instructions-trial.md` (modify).

**Close-out (not a phase)**: `npm run plans:index`, the static gates, and CI for the full suite.

## 8. Risk & Trade-off Register

| Risk | Handling |
|---|---|
| The longer tests find a loss the short ones missed | This happened on Opus by the frozen rule, so A does not start (§5.0) |
| Testing again until a pass appears | Every round stays recorded in §5.0, and a later pass does not cancel the stop by itself |
| A mistyped sync flag without `--` still syncs every consumer | Not guarded (§3.5); part of L3 |
| Code lines cited here move before Phase 1 is built | The review-code fix moved none of them; they are pinned to `667aacf09`, so re-read them when Phase 1 starts |
| A dropped rule matters and no case tested it | §2.2 names the worst ones; A1 and A3 stop the trial |
| Claude follows a skill's "see `AGENTS.md`" and opens the whole file, losing the saving | The trial note says to open one section; A4 counts it |
| Other sessions are confused that Claude sees less than other agents | The trial note in `CLAUDE.md` says so |
| Repo code that starts `claude -p` also loses the rules | Stated in §1. Those calls use no tools and send their own prompt. Not tested |
| The short Gemini prompt drops the written verdict guide and scope rules | The files-in-scope block, the filters and the verdict logic still apply them |
| The synced tools change in consumers | Below |

**Consumers.** The sync carries none of the switches. Read on 2026-12-17: the committed ownership lists of the three consumer repos (about 1,390 paths each) name no `AGENTS.md`, `CLAUDE.md`, `.claude-context-allowlist.json` or `.claude/rules` file, and one unrelated file under `docs/reference/`. They do carry `check-context-drift.mjs`, `context-size.mjs`, `doc-ref-inputs.mjs`, `envelope.mjs` and `gemini-review.mjs`, so the Phase 1 **code** reaches them at their next sync with both switches off. P8 proves that a repo without the two settings behaves exactly as today.

The two new modules need no list entry: the sync walks the import graph and copies a bundle in one run, so a consumer cannot receive the CLI without them.

## 9. Testing Strategy

**Proof plan** (each item is first seen to fail for the stated reason):

| | Behaviour | Oracle and pass condition |
|---|---|---|
| P1 | The declared slim import is accepted, and the `AGENTS.md` import still is | Red test on today's checker (`ctx/missing-import`), then green |
| P2 | The check did not get weaker | Separate cases each exit 1: no import; undeclared import; both imports; file missing; one character changed (a file that differs only in CRLF passes); a path that leaves the repo; the slim import in a nested `CLAUDE.md`; `CLAUDE.md` not naming `AGENTS.md`. The existing poison test passes unedited |
| P3 | A dead path in the slim file is caught | A fixture with a dead `npm run` name turns `docs:context-refs:gate` red |
| P4 | Compact input equals the tested input | The test's patched code and the new code give the same prompt text for the same transcript. Fixture: a made-up transcript with the real field names and no real session content. Expected text is produced from it by the tested patch (git blob `058ad63bcd96` on the test branch) and committed with the fixture, so the test does not need that branch |
| P4b | More than one round survives | A made-up three-round transcript with a dismissed, a fixed, a reopened and a pre-existing finding: every finding and every ruling line appears, with its round. The same transcript made very large still keeps every round, and with `thin` or `gap` it gives today's bytes |
| P5 | Everything outside §3.2's conditions gets today's input | One case per condition, comparing full prompt bytes: plan mode, round 2, another provider, another model, `thin` and `gap` envelopes, adjudicator, batch, shadow, raw transcript |
| P6 | A bad switch file falls back loudly | Broken JSON, unknown key, and a link to a secret file: today's bytes, one warning, and the linked content never in the prompt |
| P7 | `_retryHint` survives; coverage note and store inputs are unchanged | Assertions on the second attempt's prompt and on `presented_dismissals` |
| P8 | Repos without the settings are unaffected | Build the sync bundle into a temporary folder: both new modules arrive, because the sync follows imports (`collectImportClosure`, `scripts/lib/sync-inventory.mjs`). From that folder, with neither setting, the checker and the assembled review input match the results from before the change |
| P9 | GPT's context is unchanged | `git diff` of `AGENTS.md` and `scripts/lib/context.mjs` is empty in every phase |
| P10 | The sync guard stops both bad spellings | Run through real `npm run` in a fixture: `--target=X` and `--dry-run` without `--` exit non-zero and name the fix; with `--` they work; plain `npm run sync` still selects all. No consumer is written. **Done** in `01ea50311`: `tests/npm-swallowed-flags.test.mjs` |
| P11 | The figures script does not turn missing data into a pass | Fixtures with a missing result, a call that died before and one that died after the input line was printed, a cancelled run and too few records each give "not measured" or the right count |
| P12 | Undo works | The rehearsal in §4, with its output in the PR |

Tests make no model calls. The full suite runs in CI only. After Phase 3 the first real compact review is read by a person before its verdict is relied on.

## 10. Decisions for Louis

**Answered 2026-12-17**, in Louis's words: "yes, agree with all 6, on 7 we can start now, I will still be doing a lot of coding so it is fine to start now".

- **L1 to L6**: yes, as recommended below.
- **L1 is conditional** on the longer tests allowing the trial. They do not today: **switch A is not cleared** (§5.0). The yes permits building Phase 1, which changes nothing while both switches are off.
- **L7**: start now, with no waiting for the holidays. This removes the holiday delay only; the start conditions in §5.0 still apply.

The table is kept as it was put to Louis.

| | Question | Recommendation |
|---|---|---|
| L1 | Run the trial, if the longer tests allow it (§5.0)? | Yes, on that condition, which is **not met today**. Decide after the supplementary result is in. Until then build nothing more; the sync guard is done |
| L2 | Switch only what Claude loads, with `AGENTS.md` unchanged, and reword the one recorded rule that forbids it (§3.1)? | Yes (§2.1). It differs from the original brief, which assumed `AGENTS.md` itself becomes slim |
| L3 | Use the tested slim file exactly, accepting that the rules in §2.2 leave Claude's context? | Yes, unchanged. The sync guard (§3.5) is in; its known gap, a mistyped flag without `--`, is part of what is accepted here |
| L4 | Let compact Gemini reviews cover audits with more than one round, a shape the test did not include? | Yes. Otherwise only about 3 in 10 code reviews qualify and the trial would take far longer |
| L5 | Start A first and B a week later? | Yes |
| L6 | Accept the start conditions in §5.0 and the stop rules in §5.2, and undo by default if nobody decides? | Yes |
| L7 | If the tests pass, start before or after the holidays? | After, unless normal work continues; a quiet period gives little evidence |

No size cap or baseline has to rise, and no gate is removed.

## 11. Execution Clustering

- **Cluster A** — Phases 1-1 — fix-gate: yes
  - Coupling: the checks, the compact input and their tests must be complete and inert before either switch exists.
- **Cluster B** — Phases 2-4 — fix-gate: final
  - Coupling: blocked until §5.0 is met; each switch is a single file whose safety rests on Cluster A, and the close-out acts on both.
- **Final gate**: consolidated Gemini review over the union diff, using today's full input.

## Appendix: the tested texts

Copied from the test branch at `8b2453326`, so that Louis can read what Claude would load and the build does not depend on an unpushed branch.

**Slim instruction file** (git blob `1c6c31b80c38`):

````markdown
# AGENTS.md: Claude Engineering Skills (slim)

Node.js CLI scripts and skill files for AI coding assistants. ESM only. This repo is public on GitHub.

## Never

- Stage by name only: never `git add -A`, `git add .` or `git add -u`. Leave unrelated uncommitted changes alone; never commit or stash them.
- Never send `.env`, credential files or secret values to anything that leaves the machine: an API, a commit, a document for someone else.
- Never hand-edit a generated or synced copy. `skills/<name>/` is the source and `.claude/skills/<name>/` is generated by `npm run skills:regenerate`. In a consumer repo, `scripts/.claude-skills/**` is upstream-owned: fix it here and re-sync.
- Never put personal paths in `.claude/settings.json`; use the gitignored `.claude/settings.local.json`.
- A green rerun never clears a head that failed. Only a new commit does.

## When you write code here

- A CLI's entry guard is `if (isInvokedAsScript(import.meta.url))` from `scripts/lib/cli-entry.mjs`. After writing to stdout, exit with `await finishAndExit(code)` from `scripts/lib/cli-io.mjs`, never `process.exit()`.
- Claude calls go through `createAnthropicClient()` in `scripts/lib/anthropic-client.mjs`. Name models by sentinel (`latest-sonnet`) through `resolveModel()`, never by a concrete id.
- Load env with `scripts/lib/load-env.mjs`. Spawn with `scripts/lib/child-process.mjs`. Zod is version 4.
- Store writes go through `durableWrite` and cross-skill writes through `scripts/cross-skill.mjs`.
- A new DB-gated test suite needs two edits: `scripts/db-test-container.mjs` and `.github/workflows/postgres-parity.yml`.
- A change lands with its test in the same commit.
- Which files are secret: ask `resolveAndClassify()` in `scripts/lib/sensitive-paths.mjs` and log skips with `formatSkipLog()` from the same file. Never write your own list.
- Which files are code: ask `scripts/lib/file-taxonomy.mjs`. Never keep your own extension list.

## Where to look

- Find existing code before writing new: `docs/architecture-map.md`, or `node scripts/cross-skill.mjs get-neighbourhood --json`.
- Store and migrations: `.claude/rules/postgres-store.md`. Consumer sync: `.claude/rules/consumer-sync.md`. Azure and providers: `.claude/rules/azure-provider.md`.
- Security incidents: `docs/security-strategy.md`. Everything else: `docs/reference/`.
- `npm run check` runs the gates and names what it wants fixed.
````

**Short Gemini review prompt** (the release-blocking block and the classification rubric are added after it, as today):

````text
You are the final, independent reviewer of a change. GPT audited it and Claude ruled on each finding. You have no stake in either.

Read the code yourself and report:
- new_findings: real defects in the files in scope that neither model reported. Name the input or state that triggers each one. Do not restate a finding already in the transcript. None is a valid answer.
- wrongly_dismissed: findings Claude dismissed that are in fact valid. Cite the original_finding_id and the code that proves it.

Verdict: APPROVE = ready to ship. CONCERNS = fixable issues. CONCERNS_REMAINING = some valid, some fairly disputed. REJECT = serious issues.
````

**Compact transcript**: JSON with one-space indent, holding `rounds[].round`, `rounds[].findings[]` (`id`, `severity`, `section`, `detail`) and `claude_resolutions`.
