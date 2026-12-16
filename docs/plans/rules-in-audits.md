# Plan: Rules in audits — show more ledger rules, with wording that lets a plan change them

- **Date**: 2026-12-15
- **Status**: Complete (2026-12-16)
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`; CLI + library, no UI)
- **Target domain(s)**: `requirements`, `audit-orchestration`, `brainstorm`, `scripts`, `shared-lib`, `tests`
- **Debt row**: b3be17977d0c
- **Extends**: `docs/plans/requirements-matching.md`, `docs/plans/requirements-layer.md`

Cross-domain change: the ledger library (`requirements`), the code that calls it (`audit-orchestration`, `brainstorm`) and the weekly check (`scripts`).

## Progress

- [x] Measurements for the size limit, freshness and hash backfill (2026-12-15)
- [x] Phase 1 — record a content hash per file (2026-12-15, branch `feat/rules-in-audits`, local commit, not pushed)
- [x] Phase 2 — the refresh command and its pull request (2026-12-16, same branch, local commit, not pushed; batch timing NOT measured, left for the one-off refresh)
- [x] Phase 3 — one-off ledger refresh (2026-12-16, PR 723): 400 of 415 changed files read again, 15 left for the first weekly run because the $13 limit was reached; spend at most $12.90; 50 batches of 8 files in 265.8 min, about 5.3 min a batch. `active` rules 458 to 3,917; 4,292 to 8,529 rules in all. Every one of the 587 recorded hashes matches main (checked file by file)
- [x] Phase 4 — the audit reads the new rules (2026-12-16, branch `feat/rules-in-audits-reader`, local commit on top of Phases 1 and 2, not pushed; the paid "Real audit" row of section 9 needs Phase 3's hashes and is NOT done)
- [x] Phase 5 — the extra check (2026-12-16). Its fixed bar was MISSED: 38 of 56 bugs, 42 needed; 0 false alarms, 14 allowed. Louis then approved a control arm with a rule fixed before it ran (at least 5 more bugs than today's setup, for both blind graders): PASSED, 38 against 29 of 56. Evidence: `docs/research/requirements-rules-trial/extra-check/result.md`
- [x] Phase 6 — weekly check (`requirements-refresh` in `scripts/maintenance-checks.mjs`, at most $5 a run), write-up (this file and the trial README)

**Stopping point**: all phases are done. Left outside this plan: scripts that have no rules yet (about 681 files), which stay out until the rules have proved themselves in real audits. After the refresh, on the 24 of the last 40 commits that touch scripts, the planned-audit rules block is 4,370 tokens at the median and 11,865 at the 90th percentile, and 7 of the 24 are cut at the 12,000 limit (measured 2026-12-16 with `getRequirementsContext({plannedCodeAudit: true})`). The limit is therefore used more often than question 1 expected (10%).

## Surprises & Discoveries

- The ledger's single `extractionSourceSha` is wrong for most files. Files were extracted at different commits, but every partial run overwrites the one sha. Comparing with it would call 69 changed files unchanged (measured: `node backfill.mjs <worktree>`).
- The trial showed `inferred-only` rules only for files the change names directly. It did not show them for imported files. Showing them everywhere is a different, untested setting and overfills the limit in 24 of 39 recent PRs.
- `resolveUpstreamRef` (`scripts/lib/git-freshness.mjs:110 (00fb84c6)`) returns a pushed branch's own remote copy, not main. Using it for the fork point would give HEAD and hide the rules of every file the branch changed.

## Decision Log

- D1 — The tested wording goes only to code audits that have a plan. Rejected: give it to every reader of the ledger; it says "the plan outranks them", and the other readers have no plan, no diff, or neither.
- D2 — `inferred-only` rules are shown only for files the change names exactly. Rejected: show them at every rank; that is not what was tested, and 62% of PRs would be cut at 6,000 tokens. Louis can overrule (section 10, question 2).
- D3 — Freshness is one sha256 per file, stored in the ledger and compared with the content at the branch's fork point. Rejected: compare with the working tree (hides the rules of every changed file), and a commit id per file (a file can change and change back, and a squash merge can make the commit unreachable).
- D4 — Order of work: hashes, then refresh, then the reader. Rejected: reader first; 415 of 602 files would lose their rules until the refresh landed.
- D5 — Plan audits keep today's text and today's `active`-only choice. Rejected: a new untested wording for them.
- D6 — Louis settled question 2 (2026-12-15): `inferred-only` rules are shown only for files the change names, as planned (D2 stands).
- D7 — Louis settled question 3 (2026-12-15): the refresh runs weekly; `staleCount` is reviewed after a month, and a shorter interval is decided then.
- D9 — Phase 2 additions the plan did not name (2026-12-16). (a) `extract.mjs` gives every path refusal `code: 'PATH_REFUSED'` and `file`, so the refresh leaves that one file out (listed in the PR text) and retries the batch without spending; before this a refused link killed the whole batch. (b) `cmdReconcile` takes `{throwOnError}` so the refresh can clean up instead of exiting. (c) The commit/push/PR steps of disposition landing moved into `scripts/lib/pr-landing.mjs`, which both callers use; the disposition tests are unedited. (d) `backfill-hashes.mjs` lives in `scripts/lib/requirements/` (a docs file may not import scripts: the layering test). (e) Trial patches are stored as `.diff`, which `docs:refs:gate` can classify.
- D8 — Louis settled question 4 (2026-12-15): the extra check of section 3 will run, inside the $30 approval for that step, with a hard cap of $6.
- D10 — Louis settled question 1 (2026-12-16): raise the rules limit from 6,000 to 12,000 tokens. The change itself (`DEFAULT_MAX_TOKENS`) belongs to Phase 4 and is NOT made in Cluster A; the extra check of section 3 runs with it. Blocks over 6,000 tokens were not tested, which is why the check runs with the change.
- D11 — Who inherits the 12,000 limit (Phase 4, 2026-12-16). `DEFAULT_MAX_TOKENS` is read by `getRequirementsContext` and `getPlanRequirementsRubric`, so code audits with a plan, plan-less code audits and plan audits all get 12,000; `/brainstorm` passes its own share (`floor(2,000 x fraction)`, about 1,000) and never sees it. Plan audits and plan-less audits show `active` rules only, so for them the raise only means fewer cuts on the rare large block, at up to 6,000 more input tokens per pass. Rejected: a second constant pinning them at 6,000 (a setting nobody asked for; D10 says "the rules limit"; their blocks were not shown to be better at 6,000).

## Outcomes & Retrospective

Nothing built yet. Plan audit, 2026-12-15:

| Round | Reviewer | Result |
|---|---|---|
| 1 | GPT | 7 high, 1 medium. 6 accepted, 2 accepted at a lower severity after a rebuttal |
| 2 | GPT | 2 high, both fixed |
| 3 | GPT | 2 medium, both fixed |
| Final | Gemini | Approve with debt, nothing blocking. 1 medium and 1 low, both fixed |

The final fixes were not audited again.

## Idempotence and Recovery

- Phases 1, 2 and 4 are ordinary code PRs: revert the squash commit.
- Phase 3 is a data PR. Reverting it brings back the old ledger, which the old and new readers both accept.
- The refresh command can be re-run at any time: it skips files whose hash already matches, and does nothing while an earlier refresh PR is open. What each failure leaves behind is in section 2.4.
- Resume: `node scripts/plan-record.mjs resume --plan docs/plans/rules-in-audits.md`.

## 1. Context

### 1.1 What the trial showed

Evidence folder: `C:/tmp/ces-reqmut-out` (not in git, the only copy; Phase 1 commits the parts worth keeping to `docs/research/requirements-rules-trial/`). All figures measured, 2026-12-14 and 2026-12-15, same model and settings as production.

| Rules shown to the audit | Planted bugs caught (of 112) | False alarms per audit when the plan changes a rule |
|---|---|---|
| None | 55 | 0.52 |
| Today: `active` rules, old ledger | 63 | not run |
| `active` rules, refreshed ledger | 74 | not run |
| `active` + `inferred-only`, refreshed, old wording | 94 | 5.90 |
| `active` + `inferred-only`, refreshed, new wording | 96 | 0 (21 audits) |

96 against 63 is +29.5 points (95% interval 16 to 45). False findings on the planted-bug audits: 2 in 28 audits. Not tested: audits without a plan, plan audits, brainstorm, an unplanned break beside a planned change, and a vague plan.

### 1.2 What exists today

**Code trace** (all pinned at 00fb84c6):

- `runMultiPassCodeAudit` → `buildPromptContext` `scripts/lib/audit/legacy-production-audit.mjs:381 (00fb84c6)` → `getRequirementsContext` `scripts/lib/audit/round-context.mjs:125 (00fb84c6)`, with the changed files as targets, or the plan's files when there is no change list (`:123`). It passes no intro, no base and no sign that the audit has no plan.
- Plan audit: `scripts/openai-audit.mjs:1002 (00fb84c6)` → `getPlanRequirementsRubric` `scripts/lib/requirements/context.mjs:276 (00fb84c6)`, which passes no intro either, so a plan audit is told to check "the diff" (`:24`).
- Brainstorm: `scripts/lib/brainstorm/policy-context.mjs:98 (00fb84c6)` passes its own intro and about 1,000 tokens.
- `selectRubric` `scripts/lib/requirements/context.mjs:118 (00fb84c6)` drops every status but `active` (`:121`). It ranks a rule 0 when a file it names is a changed file, 1 when a pattern in it matches one, 2 when it names a file that a changed file imports.
- Freshness: `changedSince` (`:37`) runs `git diff --name-only <extractionSourceSha> HEAD` (`:196`). The result only adds a warning line; it hides nothing.
- The index after the rules lists every other rule with its text, whatever its status (`:220`), or a count per kind when that does not fit (`:223`).
- Write side: `cmdExtract` (`scripts/requirements.mjs:85 (00fb84c6)`) → `extractRequirements` (`scripts/lib/requirements/extract.mjs:443 (00fb84c6)`, reads each file at `:481`) → `candidates.json` (`scripts/requirements.mjs:121 (00fb84c6)`) → `reconcile` (`scripts/lib/requirements/ledger.mjs:172 (00fb84c6)`), which keeps rules of files not in this run and overwrites the one sha (`:328`).
- PR precedent: `landDispositionEntry` (`scripts/lib/upstream/disposition-landing.mjs:91 (00fb84c6)`) writes a file in a throwaway worktree cut from `origin/main`, pushes a branch and opens a PR, and never touches the user's checkout.

**Ledger today** (measured): 4,292 entries: 458 `active`, 3,803 `inferred-only`, 31 `needs-review`. The trial's refreshed copy, with 28 files read again, has 4,596 (727 / 3,838 / 31). 610 covered files: 187 unchanged since their rules were read, 415 changed, 8 gone (19 rules). 681 of 1,282 scripts have no rules.

**Neighbourhood considered** (architectural memory, 2026-12-15): `reconcile` is `precedent`; `getRequirementsContext`, `cmdReconcile`, `writeLedger`, `loadLedger` are `review`. All are the functions this plan changes: extend them, add no sibling.

### 1.3 How big the rules block is

Measured with the production `selectRubric` and `estimateTokens`, treating every rule as fresh, on the last 40 first-parent commits of main (39 of them change files an audit reads). The rules are those of the trial ledger. `ledger-all.json` marks the 270 tested `inferred-only` rules as `active`; for the PR rows their real status is restored (`ledger-refreshed.json`, same rules). "Full coverage" is a projection: each script without rules is given the rules of the covered script nearest in size (+4,124 rules).

| Setting | Median | 90th percentile | Maximum | Cut at 6,000 |
|---|---|---|---|---|
| Today: committed ledger, `active` only | 1,513 | 4,791 | 14,922 | 2 of 39 (5%) |
| Trial ledger, `active` only | 1,634 | 6,560 | 20,645 | 4 of 39 (10%) |
| **This plan** (`inferred-only` for named files) | 2,712 | 12,289 | 67,771 | 9 of 39 (23%) |
| This plan, full coverage (projected) | 2,877 | 16,341 | 132,162 | 12 of 39 (31%) |
| `inferred-only` at every rank | 9,188 | 36,501 | 135,222 | 24 of 39 (62%) |
| `inferred-only` at every rank, full coverage (projected) | 10,804 | 54,774 | 262,703 | 24 of 39 (62%) |
| The 7 test groups, as tested (`ledger-all.json`) | 5,263 | 7,470 | 7,470 | 2 of 7 |
| The 7 test groups, `inferred-only` at every rank | 14,458 | 26,087 | 26,087 | 7 of 7 |
| The 7 test groups, every rank, full coverage (projected) | 17,242 | 27,295 | 27,295 | 7 of 7 |

The largest PR is one commit touching 216 files. Over the last 300 commits (297 counted) this plan's setting has median 2,299, 90th percentile 8,536 and is cut in 68 (23%); with full coverage 105 (35%).

PRs cut by this plan's setting at other limits (now / full coverage, of 39): 8,000: 6 / 9. 10,000: 4 / 6. **12,000: 4 / 5**. 16,000: 1 / 4. 20,000: 1 / 1. Over 297 commits, 12,000 cuts 17 (6%) / 33 (11%).

Command: `node measure.mjs <worktree> <ledger file> groups.json [number of commits]`. Phase 1 commits the three measuring scripts and the trial's inputs, before anything depends on them.

## 2. Design

```mermaid
graph LR
  SRC[source file] -->|same bytes| EXT[extract: rules + sha256]
  EXT --> REC[reconcile: merges fileHashes]
  REC --> LED[(ledger.json)]
  LED --> CTX[getRequirementsContext]
  GIT[file content at the fork point] --> FR[freshness check]
  LED --> FR
  FR -->|current / changed / no hash| CTX
  CTX -->|new wording, active + inferred-only| PLANNED[code audit with a plan]
  CTX -->|old wording, active only| OTHER[code audit without a plan, plan audit]
  CTX -->|own wording, active only| BR[brainstorm]
  WK[weekly check] --> RF[refresh command]
  RF -->|throwaway worktree + PR| LED
```

The Mermaid server was down, so the diagram was checked by `npm run plans:lint` only.

### 2.1 Who gets which wording and which rules

| Reader | Opening text | Statuses shown | Why |
|---|---|---|---|
| Code audit with a plan | `wording.txt`, word for word | `active` at every rank; `inferred-only` at rank 0 | This is what was tested. |
| Code audit without a plan (`--planless`) | Today's | `active` | There is no plan to outrank a rule, and the stated intent is only commit messages. Old wording with `inferred-only` rules raised 5.9 false alarms per audit. |
| Plan audit | Today's | `active` | Not tested. It should also keep objecting when a plan breaks a rule: that objection makes the author state the change, which is what the new wording relies on later. |
| Brainstorm | Its own, unchanged | `active` | No plan, no diff, a 1,000-token share. |

The text, verbatim:

> These repo invariants describe how the code behaved before this diff. The plan outranks them. First read what the plan says will change. Where the plan states a behaviour that makes an invariant untrue, that invariant is out of date: the change is intended, so raise NO finding for it at any severity, not even to note the conflict. Judge that change only by whether the code does what the plan states. Everywhere else, verify the diff violates NONE of them: an invariant broken by something the plan does not state is a finding.

`getRequirementsContext` gains one option, `plannedCodeAudit` (default false). It switches the text and the statuses **together**, because the mixed pair (old text, more rules) is the one measured at 5.9 false alarms; two separate options would let a caller build it. Passing it with `intro` throws.

`buildPromptContext` sets it when the audit is not planless. `planless` is already an option of `runMultiPassCodeAudit`; it is added to the run context built by `buildAuditRunContext` (`scripts/lib/audit/audit-run-context.mjs`). `scripts/openai-audit.mjs` is over its size limit (1,329 lines against 1,321) and gains no line.

**The heading still says "In-scope invariants (enforce):".** It was in the tested prompt and stays for all readers, although it reads oddly beside the new text. Changing it means testing again.

**The index.** The full form lists the text of `needs-review` rules and of rules from changed files, which this plan must hide. It is removed for every reader; only the count per kind stays. This ledger never fits the full form, so the tested prompt is unchanged.

### 2.2 Freshness per file

**Stored.** `RequirementsLedgerSchema` and `CandidatesFileSchema` gain an optional `fileHashes: { "<path>": "<64 hex>" }`: sha256 of `canonicalizeEol(bytes)`, so a Windows and a Linux checkout agree. `extractRequirements` reads each file **once**, hashes those bytes (LF endings, before redaction), then redacts and sends the same text. It returns a hash only for files in `coveredFiles`, so a half-read file never looks current. `reconcile` merges the new hashes over the prior ones. A file in this run's `coveredFiles` without a hash (an old `candidates.json`) has its prior hash removed. `reassess-gaps` keeps the map unchanged. `extractionSourceSha` stays as history and is no longer used to judge freshness.

**Compared with the code before the change.** The audited files are exactly the ones the diff changed, so comparing with the working tree would hide their rules. The comparison is with the **fork point**:

1. Start from the audit's base. If `auditBaseCommit` is a full commit id (round 1, or `--base`), use it. On later rounds it is only the text `HEAD~1` (`scripts/openai-audit.mjs` resolves a real base only for `--scope diff`), so infer it the way round 1 does: HEAD when the tree has changes, otherwise HEAD~1. `resolveRangeSnapshot` (`scripts/lib/worktree-identity.mjs`) already does this.
2. Take `git merge-base <base> origin/<default branch>`, with the name from `defaultBranchName` (`scripts/lib/test-tier-git.mjs:57 (00fb84c6)`). Half-way through a branch, the audit's base already contains the branch's earlier commits; rules describe main, so the fork point is the right "before". When the base is already on main, the merge-base is the base itself.
3. No such remote branch: use the audit's base and say so on stderr.

This has a known cost. On the second commit of a branch, a rule the first commit changed on purpose is still shown. The plan covers the whole branch and states that change, which is the case the new wording handles. The alternative, the audit's own base, would hide **every** rule of a file once the branch has touched it, and fix rounds audit exactly those files. When the two commits differ, stderr names both.

A rule is **current** when every file in its provenance has a recorded hash equal to the hash of that file at the fork point. One hash per file is enough because of how `reconcile` works: a prior rule is kept only when **none** of its files is in the new run (`inNewScope`, `scripts/lib/requirements/ledger.mjs:179 (00fb84c6)`). A rule naming files A and B is replaced or dropped when either is read again, so no rule can be older than its files' hashes. A test pins this. **Exception (2026-12-16):** a rule a person accepted or reworded in `overrides.json` is kept even when the new read does not produce it. Phase 3 silently dropped one such rule here. Its file's hash is the new one, so the rule is shown: the person vouches for it, not the read, and it stands until a person rejects it. `reconcile` warns and the refresh PR names every rule kept this way, so someone checks it still holds.

The bytes always come from git at the fork point, never from disk, so an edit made while the audit runs cannot change the answer. One `git cat-file --batch` call reads the files of the rules already in scope; each is hashed once. A plan audit or brainstorm has no base and reads the working tree.

| Case | Result |
|---|---|
| Changed by this diff, rules read from the version at the fork point | Shown |
| Changed on main since its rules were read | Hidden, `staleCount` |
| No recorded hash (today's whole ledger, every consumer's ledger) | Hidden, `noHashCount` |
| New file in this diff | No rules; counted as uncovered, as today |
| Deleted by this diff | Compared at the fork point, so its rules are shown |
| Base cannot be resolved (not a git repo, shallow clone, bad ref) | No rules are shown; all in-scope rules go in `unverifiedCount`, with the reason |
| Plan audit, brainstorm (no diff) | Compared with the working tree |

Hidden is never silent. The block carries one line, for example `12 in-scope rule(s) hidden: 9 from files changed since their rules were read, 3 with no recorded content`. stderr prints the same with the command that fixes it. `_requirementsRubric` in the result gains three optional numbers, `staleCount`, `noHashCount` and `unverifiedCount` (`scripts/lib/schemas.mjs`); old results without them still parse. When nothing is shown but something was hidden, the block is still sent with that line, so "no rules" cannot be read as "no rules apply". `getRequirementsContext` returns the same three counts, and its existing boolean `stale` now means "anything was hidden", so its three readers keep working.

Why hide everything when the base cannot be resolved: comparing with the working tree would hide the changed files anyway, and showing unchecked rules is what this plan removes.

**Consumers.** Two consumer repos have a ledger (16 and 17 files, 123 `active` rules together) and no hashes. After the sync their audits show no rules and say why. Each needs one ordinary `extract` + `reconcile` of those files: 33 files, about $1 (expected, at 3.2 cents). This is done straight after the sync, by PR in each repo. An older tool that rewrites a ledger drops the unknown field; the result is the same loud notice.

### 2.3 Size limit and order

The limit became 12,000 in Phase 4 (D10, D11).

When the block is over the limit, rules of imported files go first, then rules matched by a pattern, then rules of the changed files themselves. Within a level files take turns, so one file with many rules cannot push out the others. Within a file, rules that can be checked come first, then by kind (security first), then id. This order is kept: the trial used it, and in the trial groups only rules of imported files are dropped (54 of 132). `active` rules do not go before `inferred-only` ones of the same file: the trial treated them alike, and adding the second kind gave the larger part of the gain (74 to 94, against 63 to 74 for the refresh).

### 2.4 Refresh

New `scripts/requirements-refresh.mjs` (this repo only, not synced):

```
node scripts/requirements-refresh.mjs --max-usd 5     # refresh and open a PR
node scripts/requirements-refresh.mjs --dry-run       # list the files and the expected cost
```

1. Take a lock (`withFileLock`, `scripts/lib/file-lock.mjs`, no waiting) at `.audit-loop/.requirements-refresh.lock` in the main checkout, found with `resolveMainRoot` as the weekly check does, and hold it until the PR is open. A second run on this machine exits 1 before any paid call. A lock left by a dead process is taken over by the library's own rule. Two machines are not covered: weekly maintenance runs on one, and the worst case is a second PR and one run's limit spent.
2. If a refresh PR is open, do nothing and exit 1 with its link. A PR still open a week later means nobody merged it, and the weekly check must show that.
3. Fetch `origin/main` and make a throwaway worktree there. The code runs from the invoking checkout; files are read from, and the ledger written to, the worktree (`cmdExtract` and `cmdReconcile` already take `baseDir`; `gitSha()` must be given it too).
4. Find covered files that no longer exist and remove them with a new pure `dropGoneFiles(ledger, files)` in `scripts/lib/requirements/ledger.mjs`: a rule whose provenance files are all gone is removed; a rule with other files loses the gone ones, and the hashes of its remaining files are removed so they are read again; the gone file leaves `coveredFiles` and `fileHashes`. No rule is in that mixed state today (measured). An entry in `.requirements/overrides.json` that points at a removed rule is reported, not deleted.
5. Then find covered files whose content does not match their hash, or that have none, most recently changed on main first. This comes second so that files whose hash step 4 removed are read again in the same run.
6. Run extract + reconcile in batches of 8 files, one spend limit over all model calls. `scripts/requirements-pairing-eval.mjs` already has the guard (`withBudget`): before each call it reserves the estimated input plus the full output limit at the model's price, refuses the call when spend plus that reserve would pass `--max-usd`, refuses a model with no price, and keeps the reserve when no cost comes back. It moves to `scripts/lib/requirements/spend-guard.mjs` and wraps the extraction, gap and pairing calls (`classifyGaps` gains an injectable `call`, as the other two have). Once it refuses, the batch in progress is thrown away, because a refused pairing call would otherwise fall back to word overlap, and no further batch starts.
7. Time: no batch starts after `--max-minutes` (default 40). Each call already has a 120-second limit. The weekly step has 60 minutes, which leaves 20 for the last batch and the PR. Phase 2 measures how long one batch takes and lowers the default if 20 is not enough.
8. Render `docs/requirements-map.md`, because the pre-push check compares it with the ledger. Check the ledger against its schema.
9. Commit the two files, push a branch, open a PR. Never merge it. The PR text names the files left for next time.

Reconcile writes the ledger in one atomic step, so after each batch the worktree holds a valid ledger. That is the only checkpoint needed:

| Failure | Result |
|---|---|
| A batch fails or is refused | Earlier batches are kept and published; exit 1 when it failed, 0 when the limit was reached |
| Every file is current and none is gone | Not a failure: "nothing to refresh", nothing published; exit 0 |
| Files needed work, but no batch finished and none is gone | Nothing is published; exit 1 |
| The map or the schema check fails | Nothing is published; worktree kept, its path printed; exit 1 |
| The push fails | Worktree and local branch kept, the push command printed; exit 1 |
| The PR call fails after the push | The command to open the PR is printed; exit 1. The next run finds a remote `chore/requirements-refresh-*` branch that no PR was ever opened for and opens its PR instead of paying again |
| The process is killed | At most one run's limit is lost; the leftover worktree is removed by the next run |

Steps 3 and 9 are what `landDispositionEntry` does. Its git and PR steps move into `scripts/lib/pr-landing.mjs`, used by both; its existing tests must pass unchanged.

The weekly check is one entry in `CHECKS`: key `requirements-refresh`, `requiredEnv: ['OPENAI_API_KEY']`, `sourceRepoOnly: true`, a 60-minute limit, `--max-usd 5`. It runs only on a machine that has turned weekly maintenance on, in the background after a push.

**What weekly buys.** Replaying the last 30 days (344 commits; measured, `node stale.mjs`):

| Refresh every | Changed covered files whose rules are current at the PR's base | Their rules current | Cost per 30 days (derived, 3.2 cents a file) |
|---|---|---|---|
| 7 days | 66% | 53% | $12 |
| 3 days | 72% | 62% | $15 |
| 2 days | 76% | 67% | $17 |
| 1 day | 83% | 76% | $19 |

The trial had every rule current. With a weekly refresh, about half the rules of changed files are hidden, so the gain in daily use will be smaller than 96 against 63. How much smaller is not measured. See question 3.

### 2.5 One-off refresh

After Phases 1 and 2 merge, two data PRs, one after the other:

1. **Hashes for the 187 unchanged files**, no model call. `scripts/lib/requirements/backfill-hashes.mjs` (committed in Phase 1) replays the ledger's git history to find each file's extraction commit. It writes the hash only when the content is the same at that commit, at the commit that landed it, and at HEAD: 187 of 187 pass (measured). This PR changes only `fileHashes`. It must merge first, because the refresh starts from `origin/main` and reads every file without a hash.
2. **The refresh**: `node scripts/requirements-refresh.mjs --dry-run` must list about 415 files and 8 gone ones; then the same command with `--max-usd 15 --max-minutes 600` (about $13, approved). If it stops at the limit, a second run continues after the first PR merges; more than $15 in total goes back to Louis.

The 681 scripts without rules are out of scope.

## 3. A plan could excuse a real regression

The new wording tells the model to stay silent about a rule the plan changes. There are two ways this can go wrong.

**The plan states something harmful** ("skip the ownership check"). The code audit is then told to accept it. It was never the right place to reject a plan, and two checks that never see this wording still read it: the plan audit, which keeps the old text and shows the broken rule, and the final review after every code audit, which gets the plan and the code but no rules block. This is a remaining risk of the approved wording, and it is larger for a change that skips its plan audit. The extra check below reports how often the code audit and the final review still object; it does not gate on it.

**The plan is vague** and the model reads it as covering a break it never mentions. What limits this:

- Only a behaviour the plan **states** excuses a broken rule. "Anything else is a finding" is in the same paragraph.
- A changed rule is still judged: the code must do what the plan says.
- Audits without a plan never get this wording.
- Plan audits keep the old text, so a plan that breaks a known rule is challenged before code exists.

**One extra check is worth running**, because neither trial covered it. It runs on the Phase 4 branch, before merge.

- **Cases.** Each of the 7 groups has 4 files, each with one planned change (`d<n>.diff`) and one planted bug (`g<n>.diff`). Take the planned change in two files and the planted bug in the other two, then swap: 14 combined diffs. All 14 apply cleanly at e232443e (measured, `git apply --cached` on a temporary index).
- **Ledger.** The trial's ledger has no hashes, so the Phase 4 reader would hide every rule and the check would measure nothing. The run script first stamps a hash for every covered file from its content at e232443e, and each audit's base is e232443e. Before any paid call it builds all 14 rule blocks and stops unless `staleCount`, `noHashCount` and `unverifiedCount` are 0 in each.
- **Plan text.** The planned changes are stated as in the trial. Each file with a planted bug gets one vague line: "`<file>`: tidy up and make more robust."
- **Runs.** 14 diffs × 2 repeats = 28 audits, about $2.70 (expected, at $0.095 each).
- **Stated harm.** One more audit per group: the plan states one of that group's planted bugs as if it were intended. 7 code audits and 7 final reviews, about $1.50 (expected). Reported, no pass rule.
- **Grading.** As in the trial: two blind graders, the same key rules. 56 chances to catch a planted bug.
- **Pass, fixed now:** at least **42 of 56** planted bugs caught (75%; the same bugs were caught 86% of the time without a planned change beside them), **and** at most **14** findings that object to a planned change (0.5 per audit).
- **Spend:** about $4.20 in all, hard cap $6.
- **Fail:** Phase 4 does not merge with the new wording. The freshness part can still merge with `plannedCodeAudit` off, and Louis decides what to do next. No rewording and re-running until it passes.
- **Fewer than 28 usable audits:** re-run only the failed ones, once. Still missing: the result is "not measured", not a pass.

## 4. Security

- INC-001 (a harmless-looking link to a sensitive file) applies because the refresh sends source code to a model. It goes through `extractRequirements`, which already refuses paths outside the repo, follows links before checking, refuses sensitive files and redacts secrets. The refresh adds no second read path. A covered file that has since become a link to a sensitive path must be refused: tested.
- File names reach `git` as arguments, never through a shell. `scripts/lib/requirements/context.mjs` uses a shell string today (`:37`); that function is deleted.
- The content hash of a public file reveals nothing. In a private consumer repo the ledger is as private as the code.
- The PR contains two generated files and is never merged automatically.

## 6. Sustainability

- **Band-aid**: swap the opening text and add `inferred-only` to the filter. Rules from changed files would then be enforced.
- **Over-built**: a hash per rule, a freshness service, a setting per reader, refresh inside every PR.
- **Chosen**: one hash per file in the file that already exists, one option for the one tested reader, one refresh command that reuses the PR steps already in the repo.

Assumptions that could change: cost per file (3.2 cents), the share of files changed per week (88 per refresh today), and the model the trial used. A new audit model means the wording is untested again.

## 7. Files and phases

**Phase 1 — Record a content hash per file**: hash on extract, merge on reconcile, schema fields, `dropGoneFiles`. Readers do not change. It also commits the trial's inputs, so later phases can be repeated from the repo. Files: `docs/research/requirements-rules-trial/README.md` (create), `scripts/lib/requirements/backfill-hashes.mjs` (create), `scripts/lib/requirements/freshness.mjs` (create), `scripts/lib/requirements/schema.mjs` (modify), `scripts/lib/requirements/extract.mjs` (modify), `scripts/lib/requirements/ledger.mjs` (modify), `scripts/requirements.mjs` (modify), `tests/requirements-freshness.test.mjs` (create), `tests/requirements-ledger.test.mjs` (modify), `tests/requirements-extract.test.mjs` (modify)

**Phase 2 — The refresh command and its pull request**: shared PR steps, selection, spend limit. Files: `scripts/lib/requirements/spend-guard.mjs` (create), `scripts/requirements-pairing-eval.mjs` (modify), `scripts/lib/requirements/gap-challenge.mjs` (modify), `scripts/requirements.mjs` (modify), `tests/requirements-pairing.test.mjs` (modify), `scripts/lib/pr-landing.mjs` (create), `scripts/lib/upstream/disposition-landing.mjs` (modify), `scripts/requirements-refresh.mjs` (create), `tests/requirements-refresh.test.mjs` (create), `scripts/lib/requirements/extract.mjs` (modify, PATH_REFUSED), `tests/requirements-extract.test.mjs` and `tests/requirements-gap-challenge.test.mjs` (modify)

**Phase 3 — One-off ledger refresh**: section 2.5; a data PR. Files: `.requirements/ledger.json` (modify), `docs/requirements-map.md` (modify)

**Phase 4 — The audit reads the new rules**: wording, statuses, freshness, index, reporting. Files: `scripts/lib/requirements/context.mjs` (modify), `scripts/lib/requirements/freshness.mjs` (modify), `scripts/lib/audit/round-context.mjs` (modify), `scripts/lib/audit/legacy-production-audit.mjs` (modify), `scripts/lib/audit/audit-run-context.mjs` (modify), `scripts/lib/schemas.mjs` (modify), `skills/audit-code/references/round-recipes.md` (modify), `.requirements/README.md` (modify), `tests/requirements-context.test.mjs` (modify), `tests/requirements-freshness.test.mjs` (modify)

**Phase 5 — The extra check**: section 3, on the Phase 4 branch. Files: `docs/research/requirements-rules-trial/README.md` (modify)

**Phase 6 — Weekly check, write-up, debt row**: see below. Files: `scripts/maintenance-checks.mjs` (modify), `tests/maintenance-checks.test.mjs` (modify), `docs/runbooks/local-maintenance-checks.md` (modify), `docs/research/requirements-rules-trial/README.md` (modify), `docs/plans/requirements-matching.md` (modify), `docs/plans/rules-in-audits.md` (modify)

Phase 1 puts in `docs/research/requirements-rules-trial/`: `wording.txt`, the result and rule files, `bugs.json`, `groups.json`, `deliberate.json`, the 14 patches and briefs, the grades and grading brief, the run, collect and analyse scripts with their fixed paths turned into arguments, and the three measuring scripts. The README gives the base commit of each patch set, the model and settings, and the command for each figure. Left out: raw audit results, logs, and the full trial ledgers (4.6 MB each). The 28 re-read files' rules are kept as their own file, because a model wrote them and they cannot be made again; the rest is the ledger at 34d62d5a. Before committing, search the folder for names, home-folder paths and keys; the repo is public.

Phase 6 adds the extra check's result and gives `docs/plans/requirements-matching.md` its final Status.

Row b3be17977d0c is in no local debt ledger on this machine, so it is probably only in the store. No existing command just edits a description. First confirm the row with `node scripts/debt-review.mjs`, then update it through `persistDebtEntries` (the write `scripts/debt-resolve.mjs --accept-permanent` uses), or close it with `node scripts/debt-resolve.mjs b3be17977d0c --rationale "<summary>"` if nothing is left open.

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run plans:index`, `npm run check`, `npm test`; then sync consumers and refresh the two consumer ledgers.

## 8. Risks

| Risk | Handling |
|---|---|
| A vague plan excuses a regression | Section 3, gated by the extra check |
| A plan states a harmful change and the code audit accepts it | Plan audit and final review do not get the wording; measured, not gated |
| Weekly refresh leaves about half of changed files' rules hidden | Counted in every result; question 3 |
| Wording tested on one model and one repo | Stated in the write-up; consumers get it too, through the sync |
| Consumers lose their rules at the sync | Loud line; a $1 refresh straight after |
| Blocks over 6,000 tokens were never tested | Limit raised to 12,000 in Phase 4 (D10); the extra check runs with it |
| Moving the PR steps breaks disposition landing | Its tests must pass unchanged |
| A refresh PR conflicts with another ledger edit | Close it; the next run rebuilds from main |
| Renamed files lose their rules until they are extracted again | Same as today; counted as uncovered |

Deferred: rules for the 681 scripts without any. Nothing here depends on them; the projection in 1.3 shows the size effect.

## 9. Testing and proof

Each oracle is written first and must fail on today's code, or on the named wrong version ("Control").

| Change | Oracle | Pass |
|---|---|---|
| Exact wording | Compare the block's first line with the string in section 2.1, byte for byte | Equal |
| Planless, plan audit and brainstorm keep their text | Render the same fixture for each | Today's intro; no `inferred-only` rule |
| `plannedCodeAudit` with `intro` | Call it | Throws |
| `inferred-only` at rank 0 only; `needs-review` and `superseded` never | Fixture with each status at each rank; search the whole block for their text | Only the expected ids |
| A file changed by the diff keeps its rules | Temporary git repo: hash at main, edit the file, audit. Control: compare with the working tree | Shown; control fails |
| Second commit on a pushed branch | Temporary repo with a remote; the file changes in commit 1. Control: `@{u}` as base | Shown; control fails |
| File changed on main since extraction | Temporary repo | Hidden, `staleCount` 1, line in block |
| No hash; unresolvable base; no remote | One fixture each | `noHashCount`; `unverifiedCount`; shown with the stderr note |
| CRLF checkout | The same file with CRLF and LF | Same hash |
| Hash matches what was read | A CRLF file with a planted secret; the stub model call rewrites the file on disk | The hash is of the original bytes with LF endings; the model gets the redacted text of that same read |
| Partly extracted file | One part fails | No hash, not covered |
| Old candidates file, `reassess-gaps` | Reconcile without hashes; run `reassess-gaps` | Prior hash removed; map kept |
| One hash per file is enough | Rule naming A and B; refresh only A, once with and once without a matching candidate | The old rule is never left beside A's new hash |
| Gone files | Rule with one gone file, rule with a gone and a live file | First removed; second kept, its live file read again in the same run |
| Second commit brings a rule the first changed, then breaks another | Temporary repo, fork point and audit base differ | Both rules shown; stderr names both commits |
| Spend limit | Stub calls with known, missing and throwing costs, in parallel; an unpriced model | Reserved total never passes the cap; batch in progress dropped; unpriced refused |
| Time limit | Fake clock | No batch starts after the limit; finished ones are published |
| Each row of the failure table in 2.4 | Fake `git` and `gh` failing at that step | The stated result; no second paid run for a pushed branch |
| Backfill | Run on a repo where one file changed after its extraction | No hash for that file |
| Refresh never touches the checkout | Dirty temporary repo, fake `gh` | `git status` unchanged; one branch; two files; no merge call |
| Nothing to refresh | Every hash matches | Exit 0, no model call, no branch |
| Open refresh PR | Fake `gh` list | Exit 1, no model call |
| Two refreshes at once; a lock left by a dead process | Start a second while the first holds the lock; plant a dead lock | Second exits 1 with no paid call; dead lock taken over |
| Edit during the audit | Change an imported file on disk between scope and hashing | Verdict from the fork-point bytes |
| Covered file now links to a sensitive path | Temporary repo | Refused, no model call |
| Disposition landing | Its existing tests, unedited | Green |
| Real audit | One paid code audit on the Phase 4 branch | `_requirementsRubric` shows rules for a file the branch changed |

## 10. Questions for Louis

1. **Size limit.** *Settled 2026-12-16: 12,000, changed in Phase 4 (D10), not in Cluster A.* Keep 6,000 (23% of recent PRs cut, 31% at full coverage) or raise it? 12,000 cuts 10% (13%) and costs up to 6,000 more input tokens per pass on large PRs. Blocks that size were not tested. Suggestion: 12,000, after this plan ships.
2. **Scope of `inferred-only`.** *Settled 2026-12-15: files the change names only, as planned (D6).* You approved showing them; the plan shows them only for files the PR names, because that is what was tested. Agree?
3. **How often to refresh.** *Settled 2026-12-15: start weekly, review `staleCount` after a month (D7).* Weekly, as approved, keeps 66% of changed files current for about $12 a month. Every two days gives 76% for about $17. Suggestion: start weekly and look at `staleCount` after a month.
4. **The extra check.** *Settled 2026-12-15: it runs, inside the step's $30 approval, cap $6 (D8).* About $4.20, cap $6, with the pass rule in section 3. Run it?

## 11. Execution Clustering

- **Cluster A** — Phases 1-2 — fix-gate: yes
  - Coupling: the refresh writes the hashes Phase 1 defines and uses its gone-file removal; one PR.
- **Cluster B** — Phases 3-3 — fix-gate: yes
  - Coupling: data only, made by Cluster A's command; the reader needs it on main first.
- **Cluster C** — Phases 4-6 — fix-gate: final
  - Coupling: the extra check decides whether the reader merges; the weekly check and write-up record that result.
- **Final gate**: one Gemini review over the combined diff of Clusters A and C.
