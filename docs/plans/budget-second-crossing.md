# Plan: Second-crossing rule for size budgets (census or split, not another raise)
- **Date**: 2026-12-05
- **Status**: Approved (Louis, 2026-12-05) — In Progress
- **Author**: Claude + Louis
- **Scope**: backend (a synced CLI and its library, fleet/train wiring, skill prose; no UI). Stack: `js-ts`.
- **Target domain(s)**: `scripts`, `shared-lib`, `ship`, `skills-content`
- ⚠ **Cross-domain work**: four domains. Each crossing is one phase (§7b); the library sits in `shared-lib` and is
  consumed by the other three.

## 1. Context Summary

**The rule (Louis, 2026-12-04).** A size or budget domain (a folder, a module group, or one file, with a ceiling in a
committed baseline) that is raised a second time within 30 days must not simply be raised again. The second raise
needs one of three things in the PR: a **census** of what the domain holds (each file, its size and its real
importers), a **split** of the domain by purpose into new domains, or an explicit **owner override line**.

**The standard, in Louis's words (2026-12-05)**, which every skill text this plan touches carries, for every new and
existing consumer through the sync: *"when we raise a cap there is a genuine credible software development engineering
logic that is best in class and we don't just raise to get some code done, if that happens we need to fix structurally
first"*. The gate enforces the repeat case mechanically; the prose in `/plan`, `/audit-code`, `/ship-checked` and the
reference doc states the standard for every raise, first or second: a raise must carry its engineering reason, and a
raise made only to get code in is fixed structurally instead.

**Why.** In one consumer, a shared frontend folder went 16k → 17k → 18k → 19k lines in November, and its script
library went 13k → 14k → 15k. Both were grab-bags that new single-purpose code defaulted into. Each raise looked
routine; the pattern only showed across raises.

**What exists today (read at `5cc17a2a`).**

- **CES's own ratchets are per-file, not per-domain.** `scripts/lib/size-ratchet.mjs:38` (`diffAgainstBaseline`,
  `5cc17a2a`) is the shared decision core of `scripts/file-size-ratchet.mjs` (lines, `.file-size-baseline.json`,
  `files` map) and `scripts/skill-size-ratchet.mjs` (characters, `.skill-size-baseline.json`, `files` map). Accepting
  growth is "a reviewed hand edit of that one entry" (`size-ratchet.mjs:66`). Neither ships to consumers: they are in
  no entry list of `scripts/lib/sync-entry-lists.mjs`.
- **One consumer has domain budgets and a local version of this rule** (merged 2026-12-04 in its restructure PR):
  a JSON baseline with `bands`, `budgets` and a `raised` map of `YYYY-MM-DD` stamps; a pure
  `secondCrossingProblems({raises, newCode, base, head, text, today})`; and an override line
  `Budgets-override: <domain> second crossing: <reason>`. It keeps dates as **stamps in the baseline** because its CI
  fetches the base at depth 1, and it exempts pure relocations (`move`/`split` raises whose files are verified as
  moved, token by token). The other two consumers have no domain budget file today.
- **Sync closure.** A CLI ships only if named in an entry list (`sync-entry-lists.mjs:20` `CORE_ENTRY`); its imports
  follow via `collectImportClosure` (`scripts/lib/module-graph.mjs:226`). Precedent for a shipped gate over a
  **consumer-owned** config: `scripts/check-windowed-views.mjs` (`sync-entry-lists.mjs:76`) and the checklist CLI,
  whose rules live in the consumer's `.audit-loop/checklist.json` that no sync list names.
- **Date from git history.** `activationFor` (`scripts/lib/friction/retro/registry.mjs:217`, `5cc17a2a`) already reads
  `git log --first-parent --format=%H%x09%cI%x09%ce <mainRef> -- <json>` for the landing time of a JSON entry.
- **Import graph.** `parseImports` and `resolveSpecifier` (`scripts/lib/module-graph.mjs:169`, `:82`) resolve
  relative ESM/CJS specifiers against a repo file list.
- **Fleet.** `fleet ready`/`land` run consumer checks declared in `.fleet.json` `checks[]`
  (`scripts/lib/fleet/config.mjs:108`); a check reads JSON on stdin and prints `{schemaVersion:1, findings:[...]}`
  (`scripts/lib/fleet/checks.mjs:36-45`); a `block` finding stops approval.
- **Train.** `decidePr` (`scripts/lib/ship-train/commands.mjs:205`) refuses per PR; `gatherPrFacts` (`:160`) calls
  `gh pr view` but does not ask for the body.
- **Ship.** `/ship-checked` reads commit message text (`scripts/ship-commit.mjs:309-350`); no step reads a PR body.
- **Audit/plan.** `/audit-code` Step 5.0b turns a deterministic CLI's exit 1 into a convergence block
  (`skills/audit-code/SKILL.md:463-478`); `/plan` Phase 0.5b turns `compute-target-domains` output into ⚠ header lines.

**Code Trace.** Raise today: author edits a baseline JSON → `file-size-ratchet.mjs` → `diffAgainstBaseline`
(`size-ratchet.mjs:38`) sees the new mark, passes → nothing records that this entry was raised last week. The new path:
`budget-crossing-gate.mjs` → `readBudgetConfig` → `raisedKeys(base, head)` → `raiseHistory` (git log of the baseline
on the base ref) → `evaluate` (window, then override / census / split) → one verdict per key → exit 0/1/2.

**Neighbourhood considered.** `get-neighbourhood` (k=8) returned 8 candidates, all band `review` (below this repo's
noise floor; nearest `verifyExemptionProvenance`, `scripts/check-gate-poison-pills.mjs:238`, which dates entries from
git log). Greenfield. By hand: the
closest code is the consumer's `secondCrossingProblems` (re-designed here, not copied: its stamp source and its
relocation verifier are specific to that repo) and `activationFor` (its git-log reading is the pattern reused).

## 2. Proposed Architecture

```mermaid
graph LR
  CFG[".audit-loop/budget-crossings.json<br/>(consumer-owned)"] --> LIB
  BASE["baseline JSON at base ref<br/>+ its first-parent git log"] --> LIB
  TEXT["PR body + commit messages"] --> LIB
  LIB["scripts/lib/budget-crossing/*<br/>pure decisions"] --> CLI["scripts/budget-crossing-gate.mjs"]
  CLI --> SHIP["/ship-checked step"]
  CLI --> FLEET["fleet ready/land<br/>(.fleet.json check)"]
  LIB --> TRAIN["ship-train decidePr"]
  CLI --> AUDIT["/audit-code step (finding)"]
  CLI --> PLAN["/plan Phase 0.5d (steer)"]
```

(Mermaid not validated: the Mermaid MCP failed to connect this session; `plans:lint` still runs.)

### 2.1 Consumer config (data-driven, #4, #5)

`.audit-loop/budget-crossings.json`, owned by each repo (never synced), validated by a Zod schema:

```json
{
  "windowDays": 30,
  "nearCeilingPct": 90,
  "budgets": [
    { "id": "domains", "file": "tests/unit/contracts/_baselines/domainBudgets.json", "ceilings": "/budgets",
      "unit": "lines", "members": { "kind": "globs", "globs": { "shared-frontend": ["public/js/shared/**"] } } },
    { "id": "file-size", "file": ".file-size-baseline.json", "ceilings": "/files", "unit": "lines",
      "members": { "kind": "path" } }
  ]
}
```

- `ceilings` is a JSON pointer to a `{key: number}` map. A **raise** of key K is a value that went up, or K appearing,
  between two versions of the file. A key that disappears is not a raise.
- `members` says which files a key holds: `path` (the key is a file, as in CES's per-file baselines) or `globs`
  (declared per key). Census and split need members; without them they return `unmeasured`, never pass.
- **Identity.** A key is named `<budget-id>/<key>` in every command and evidence line. A bare `<key>` is accepted only
  when exactly one budget has it; an ambiguous bare key is refused. Keys are matched literally (escaped), never as a
  pattern.
- **Policy revision.** The config is read **at the base revision** (the destination tip): the reviewed policy is the
  one that applies, and a PR cannot loosen the policy it is judged by; deleting or editing the config at the head
  changes nothing for that PR. Two exceptions, neither able to loosen anything: (a) **adoption** — no config at the
  base but one at the head: the head config applies (verdict prefix `adopting`), so the PR that introduces the rule
  passes its own check; (b) **new keys** — a key absent from the base config takes its member globs from the head
  config, so a split can declare its new domain in the same PR. Existing keys always keep their base globs, so a split
  must be a physical move out of K's base-glob territory; narrowing K's globs cannot manufacture one. No config on
  either side → `no-config` (§2.4 outcome table).
- **Renames.** A key absent at the base whose head members equal the full base member set of a key that disappeared
  is a rename: it inherits that key's raise history. Anything else new is a new key (first crossing).
- **Moves count, unless the diff shows they are net-neutral (Louis, 2026-12-05).** A raise of K is a **net-neutral
  move**, and needs no evidence, when in the same diff (`mb → head`) the code it received left somewhere else at least as
  fast: K's measured growth `Δ_K` (members' size at head minus at `mb`, in K's unit) is covered by the shrink of files
  **outside K's members** with an extension K's members have (a deleted or renamed-away file shrinks by its whole
  size). Credit is allocated once: two raised keys cannot spend the same shrink. Measured from file sizes at the two
  revisions only; a commit message saying "move" is never read. A move that hides new code (destination +100, source
  −60) is not net-neutral and is judged as an ordinary raise. Stated limit: the credit is size, not content, so an
  unrelated deletion of the same kind of code in the same diff also covers a raise; the standard is net-neutral or
  better, which is what this measures.

### 2.2 "Crossed within 30 days", derived from git history (#5, #11, #17)

- **Range.** `--base` is the destination tip and need not be an ancestor of `--head`. The CLI computes
  `mb = merge-base(base, head)`: **what this PR raises** is the baseline diff `mb → head`; **history and config** come
  from `base` itself, so a raise that landed on the destination after the branch was cut is in the walk. No merge-base
  or a missing object → `unmeasured`.
- **Raise history**, one walk per baseline for all keys, **two subprocesses**: `git log --first-parent --raw
  --format=%H%x09%cI <base> -- <file>` gives each commit's old and new blob ids, and one `git cat-file --batch` reads
  every blob; each version is parsed once and diffed for every key. Each
  increase or appearance is a raise event dated by that commit's **committer date**; on a squash-merged main that is the
  merge time (the pattern `activationFor` relies on).
- **Absent vs error.** A file absent at the parent (or a root commit) means every key in it appeared: those are raise
  events. A git failure that is not "does not exist" is an error → `unmeasured`. The two are told apart by the git
  message, as the consumer's reader does.
- **Evaluation date `asOf`** = the later of the PR head commit's committer date and the base tip's committer date.
  It is a function of two commits, so every re-run gives the same answer, and it is never earlier than the latest raise
  on the base. A gap below zero (skewed or rewritten dates) counts as inside the window. `--as-of <ISO date>`
  overrides it, for tests and for a recorded re-evaluation.
- **When it is evaluated.** At review (`/audit-code`), at ship (`/ship-checked`) and again **at landing** (`fleet
  ready`/`land`, `ship-train`) against the destination's current tip, so a raise that landed on the base meanwhile is
  seen before merge. **Binding to the landing**: `ship-train` evaluates against the base OID it pins
  (`readBasePinning`) and its existing pinning refusal fires if the destination moves before the merge; `fleet land`
  re-runs its checks for each landing in its serial loop. Residual: two PRs merged by hand outside both surfaces can
  each pass against the same tip; the next PR that raises that key sees both raises.
- **Window.** Second crossing ⇔ this PR raises K and K has a raise event with `0 ≤ asOf − event < windowDays` days, or
  `asOf − event < 0`. Day 30 itself is outside.
- **Shallow clone.** If `git rev-parse --is-shallow-repository` is true, history is `unmeasured`, full stop: no
  date-based guess at completeness (commit dates need not be monotonic). The remedy printed is `git fetch --unshallow`
  (or `fetch-depth: 0` in CI).

### 2.3 What makes a second crossing acceptable (#13)

**Evidence text** = every commit message in `mb..head` (always read from git, so evidence works before a PR exists)
plus the PR body when one exists. A missing or unreadable PR body only removes evidence: it can turn a pass into a
refusal, never a refusal into a pass.

1. **Override**: a line `Budgets-override: <key> second crossing: <reason>` with a non-empty reason; the line is the
   consumer's existing text, so its PR history stays valid. **It is a declaration, not an authentication**: every
   session here uses the same GitHub login, so no check can tell who wrote it. Three things hold it to the owner: the
   skill prose says an agent never writes this line (it is Louis's, like the `--waive` flags); the train and fleet
   approval cards print every override verbatim, so the human click that approves a landing approves it in sight; and
   the CLI's output labels it `declared override`, never "approved".
2. **Census**: a block opened by `Budget-census: <key>` and one line per member file,
   `- <path> | <size> | importers: <n|unmeasured> | purpose: <word>`. Verified: every member listed once and nothing
   extra; `<size>` equals the head file's size in the declared unit; for `.mjs/.js/.cjs` `importers` equals the static
   relative-import count from one module-graph index built per revision (`parseImports` + `resolveSpecifier`), and a
   line also states `unresolved: <n>` specifiers in that file; any other file says `importers: unmeasured`; `purpose`
   is not `?`. The census is therefore a **static, scoped** importer measurement with its coverage on every line, not a
   claim of completeness. `--census <key>` prints the block measured, with `purpose: ?` to fill in.
3. **Split**: there is a key N absent from the base config, and `git diff -M --name-status -z mb head` reports at
   least one rename `R` (git's own one-to-one pairing, so an edited move still counts) whose old path matches K's base
   globs and whose new path matches N's head globs and **not** K's base globs; and no head file matches both K's base
   globs and N's head globs; and N has a numeric ceiling in the head baseline (a split into an unbudgeted domain is no split). Copies (`C`), deletions and additions do not count. Needs `globs` members; otherwise
   `unmeasured`.

### 2.4 One outcome contract, every surface (#15, #16)

`evaluate({config, base, head, asOf, text})` returns per raised key one verdict, and every surface maps it the same way:

| Verdict | Meaning | CLI exit | Fleet finding | Train | /audit-code | /ship-checked |
|---|---|---|---|---|---|---|
| `first` | no raise in window | 0 | none | pass | none | pass |
| `move` / `override` / `census` / `split` | net-neutral move, or second crossing with evidence | 0 | `info` (override: `warn`, printed verbatim) | pass, printed on card | none (override listed) | pass, printed |
| `refused` | second crossing, no valid evidence | 1 | `block` | refuse `budget-second-crossing` | HIGH finding | stop |
| `unmeasured` | history, members or text unreadable | 2 | `block` | refuse `budget-crossing-unmeasured` | HIGH finding | stop |
| `no-config` | no config at base or head | 0, or 2 with `--require-config` | `block` with `--require-config` | n/a (CES has config) | none | pass |

The worst verdict decides the exit. The fleet check always exits 0 when it produced valid JSON: the verdict travels as
findings (a non-zero exit is fleet's `check-failed`, which already blocks a `severity:'block'` check). Every enforcing
surface passes `--require-config` once the repo has adopted the rule.

### 2.5 The CLI and where it bites

`scripts/budget-crossing-gate.mjs`:

- **Enforce**: `--base <oid|ref> --head <oid|ref> [--pr N | --text-file F] [--as-of D] [--require-config] [--json]`.
  Both ends are resolved to commit ids and checked with `isSafeGitRevision`; the range semantics are §2.2's (`--base`
  is the destination tip, the diff is from the merge-base). An unresolvable end or no merge-base is exit 2.
- **Candidates** (`--report`): which keys this diff raises and their last raise date, with no evidence judged; and
  with `--near-ceiling --paths a,b`, the keys at or above `nearCeilingPct` of their ceiling whose members match the
  paths. Never used to block.
- `--census <key>` prints the block. `--format fleet-check` reads fleet's stdin document and prints
  `{schemaVersion:1, findings}`.
- Contracts: `isInvokedAsScript`, `--selfcheck-relocation`, read-only `--help`, `finishAndExit`, `emit({ok:false})`.
  Repo root via `findRepoRootFromScript`, so it runs from `scripts/.claude-skills/` in a consumer.

| Surface | `--base` → `--head` (the gate computes the merge-base itself) | Text | Mode |
|---|---|---|---|
| `/ship-checked` Step 0.5j | destination tip (`origin/<base>`, fetched) → `HEAD` | commits + the drafted PR body file | enforce |
| `fleet ready` / `land` | fleet's resolved base tip → the session branch head (from fleet's stdin document) | commits + PR body via `gh pr view` if a PR exists | enforce, `.fleet.json` check with `severity:'block'` |
| `ship-train` `decidePr` | the fetched destination tip (`baseOid`) → `facts.headOid` (already fetched by `gatherPrFacts`) | commits + `body`, now requested in `gatherPrFacts` | enforce (library call, no subprocess) |
| `/audit-code` Step 5.0c | destination tip (fetched) → `HEAD` | commits + PR body if a PR exists | enforce; `refused`/`unmeasured` → HIGH `[BudgetCrossing]` finding blocking convergence |
| CES CI (`static-gates.yml`, new step, `if: github.event_name == 'pull_request'`) | `base.sha` → `head.sha` (`fetch-depth: 0` already). Not on push to main: a push event has no PR number, the squash message need not carry the body, and a landed change has nothing left to refuse; landing is gated by train/fleet | commits + the PR body read at run time via `--pr` (`GITHUB_TOKEN`, `pull-requests: read`); the workflow already re-runs on `edited`, so adding the override to the body re-checks | enforce, `--require-config` |
| `/plan` Phase 0.5d | destination tip → `HEAD` | none | candidates + near-ceiling only: ⚠ header lines steering new single-purpose modules into a feature folder |

### Right-sizing gate

- **Band-aid**: an AGENTS.md sentence asking reviewers to notice repeat raises. Invisible across PRs, which is the
  whole failure.
- **Over-engineered**: a generic per-language relocation verifier, a stamp store, an authenticated approval service.
- **Chosen**: one library + one CLI over a consumer-declared config, git history as the only date source, three
  evidence forms (two verified mechanically, one a declaration surfaced to the human approver).

## 6. Sustainability Notes

- Assumes a baseline is JSON with a `{key: number}` map. A YAML or per-line baseline needs one reader function beside
  `readCeilings` in `scripts/lib/budget-crossing/config.mjs`.
- Assumes squash merges. A merge-commit history still works (first-parent), dated by the merge commit.
- Window, threshold and override text are config with defaults (#4); the override default is the consumer's line.
- **Cost**: two git subprocesses per baseline whatever its history length, plus one import index per revision only
  when a census is claimed. **Objective (expected, measured in Phase 2)**: p95 under 2 s on CES's real history over 10
  runs; `timeLimitMs` (config, default 30 000) bounds the whole evaluation, and exceeding it is `unmeasured`, never a
  pass (tested with a 1 ms limit). The walk is never pruned by date: dates are not monotonic.

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — Library core**: config schema and identity, ceilings reader, raise diff, history walk, window decision,
evidence parsing, census measurement, split check, the outcome contract. Pure functions with injected
`runGit`/`readFile`. Files: `scripts/lib/budget-crossing/config.mjs` (create), `scripts/lib/budget-crossing/history.mjs`
(create), `scripts/lib/budget-crossing/evidence.mjs` (create), `scripts/lib/budget-crossing/census.mjs` (create),
`scripts/lib/budget-crossing/evaluate.mjs` (create), `tests/budget-crossing-evaluate.test.mjs` (create),
`tests/budget-crossing-history.test.mjs` (create), `tests/budget-crossing-evidence.test.mjs` (create).

**Phase 2 — CLI, sync enrolment, CES dogfood**: Files: `scripts/budget-crossing-gate.mjs` (create),
`scripts/lib/sync-entry-lists.mjs` (modify: `CORE_ENTRY`), `scripts/lib/sync-isolation-verify.mjs` (modify:
`CLI_SMOKE_SET`), `.audit-loop/budget-crossings.json` (create), `package.json` (modify: a `budget:crossing:gate` script only;
the gate is NOT in `check`/pre-push, whose text is commit messages only and would refuse a PR whose evidence is in its body), `.github/workflows/static-gates.yml` (modify: one step, `pull-requests: read`), `scripts/gate-contracts/budget-crossing-gate.json` (create: binds the AGENTS.md line to the CLI and its tests, with a poison-pill fixture that raises a key twice and expects exit 1), `tests/fixtures/poison/budget-crossing/` (create), `tests/budget-crossing-gate-cli.test.mjs` (create).

**Phase 3 — Fleet and train**: Files: `scripts/lib/ship-train/commands.mjs` (modify: `gatherPrFacts` requests `body`
and passes commit messages; `decidePr` calls `evaluate` and refuses), `tests/ship-train-budget-crossing.test.mjs`
(create), `.fleet.json` (modify: one `checks[]` entry, `severity:'block'`), `tests/budget-crossing-fleet-check.test.mjs`
(create).

**Phase 4 — Skills**: Files: `skills/ship-checked/SKILL.md` (modify), `skills/ship-checked/references/budget-crossing.md`
(create), `skills/audit-code/SKILL.md` (modify), `skills/audit-code/references/budget-crossing.md` (create),
`skills/plan/SKILL.md` (modify), `skills/plan/references/budget-steering.md` (create). Each SKILL.md is already over the
12,000-char limit (plan 33,207, audit-code 40,478, ship-checked 56,894 baselined chars): each edit is a step pointer
plus a reference-table row, **net-non-growing**, paid for by condensing an existing paragraph of the same file into its
reference, measured with `npm run skills:size:gate` before commit. The fleet playbook (11,992 chars) is not touched:
the `.fleet.json` entry is documented in `docs/reference/budget-second-crossing.md`.

**Phase 5 — Docs**: Files: `docs/reference/budget-second-crossing.md` (create: config, derivation, outcome table,
evidence forms, fleet entry, consumer adoption), `AGENTS.md` (modify: one tripwire line; 59,731 bytes against a 79,000
cap), `docs/runbooks/consumer-adoption.md` (modify: adoption step, including the deeper CI fetch).

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run bundle:deps` (the new shipped closure), `npm run skills:check`, `npm run check` (incl. `bundle:deps:check`, `gates:check`), `npm test`.

### 11. Execution Clustering

- **Cluster A** — Phases 1-2 — fix-gate: yes
  - Coupling: the CLI is a thin shell over `evaluate`; the outcome table and the exit codes are one seam.
- **Cluster B** — Phases 3-5 — fix-gate: final
  - Coupling: train, fleet, three skills and the docs all restate the outcome table and the override line;
    reviewing them together catches a wording drift between them.
- **Final gate**: consolidated final review over the union diff.

## 8. Risk & Trade-off Register

- **Shallow CI clones.** The consumer with a depth-1 CI must deepen its fetch to adopt this; until then the gate is
  `unmeasured` there and blocks, loudly. Chosen over in-file stamps because stamps are a second, hand-written record
  that can disagree with history.
- **The override is not authenticated** (§2.3). Mitigated by prose, by verbatim display on the approval card and by
  the human click; an agent writing the line is a rule violation the gate cannot detect.
- **Relocations count.** A pure move into a domain raised last week needs the override. Accepted: rare, and honest.
- **Census importers are static and JS-family only**, with coverage stated per line.
- **Deferred**: generic relocation verification; authenticated approvals.

## 9. Testing Strategy

Red-then-green, one defect at a time.

- Move rule: a net-neutral move (destination +100, source −100) passes without evidence; a move hiding new code
  (destination +100, source −60) is refused; one shrink cannot cover two raised keys; a source of another extension
  does not count.
- `evaluate`: first raise passes; second raise at day 29 refused, day 30 passes; negative gap refused; `--as-of`
  honoured; override with empty reason, for another key, or as an ambiguous bare key refused; each verdict maps to the
  outcome-table exit code.
- `history`: throwaway repos with `GIT_COMMITTER_DATE`: raise, lower, re-raise; key added then raised; baseline created
  in a root commit; a non-monotonic date sequence; a shallow clone is `unmeasured`; a missing object is `unmeasured`,
  not "absent".
- `evidence`/`census`/`split`: missing member, extra file, wrong size, wrong importer count each refused;
  `purpose: ?` refused; a correct census passes; split with overlapping globs refused; cosmetic new key with no moved
  file refused; rename inherits history.
- CLI: config read at base (a head-only config edit or deletion does not apply); the adopting PR (config only at
  head) passes its own check; a split declaring its new key's globs in the same PR is accepted, a split made by
  narrowing K's globs is not; absent config `no-config` exit 0, exit 2 with `--require-config`; a destination tip that
  advanced past the branch point (not an ancestor of head) still sees the raise that landed there; no merge-base exit 2; `--format fleet-check` output passes `CheckOutputSchema` and carries
  `block` for `refused` and `unmeasured`; `--help` under the read-only preload.
- Train: `decidePr` refuses `refused` and `unmeasured`, passes with override and prints it.
- **Positive control**: in a throwaway clone of CES, land a first raise of one `.file-size-baseline.json` entry on a
  local `main` (the controlled destination), then cut a branch from it that raises the same entry again; run the gate
  with `--base main`: exit 1; add the override line to a commit: exit 0. Separately, a branch cut BEFORE the first raise
  and raising the same entry is refused against the advanced `main`. Record subprocess count and wall time (10 runs).
- **Proof plan**: each verdict gets a red test first; the pass condition is the verdict and exit code; the PR body
  reports the positive control's exit codes and timings.

## 12. Decisions (approved by Louis 2026-12-05, relayed by the CES coordinator)

All five approved; #2 changed: a move is exempt when the diff shows it net-neutral or better by file sizes (§2.1),
never on a text claim. The docs say plainly that the override works on trust (same gh login for every session) and
that adopting needs `fetch-depth: 0` in CI. The original proposals, for the record:

1. **Date source**: git history of the baseline (this plan) instead of the consumer's in-file `raised` stamps. That
   consumer's CI must fetch full history to adopt it.
2. **Relocations count**: no exemption line; a relocation that is a second crossing carries the override.
3. **Override line**: keep `Budgets-override: <key> second crossing: <reason>`; agents never write it; it is shown on
   the approval card, not authenticated.
4. **CES dogfood**: apply the rule to CES's own two size baselines.
5. **Audit severity**: a second crossing without evidence, or one that cannot be measured, is a HIGH finding that
   blocks `/audit-code` convergence.

## Audit trail

- **GPT plan audit**: 3 rounds (SID `audit-plan-1796450754926-293228`). R1 H9 M4, all 13 accepted (100%). R2 H5, all
  accepted (100%). R3 H2 M2, all accepted (100%). Stopped at the requested 2-3 rounds; each round bought real
  corrections (time model, unverified exemption, split predicate, outcome contract, landing range, bootstrap).
- **Final gate (Gemini)**: round 1 CONCERNS, blocked (2 HIGH: gate-contract/bundle-deps step, check:static evidence
  mismatch; 1 MEDIUM: split into an unbudgeted key), all fixed. Round 2 (cap) CONCERNS, blocked on 1 MEDIUM (the CI
  step on push-to-main events); a concrete design defect, fixed in place (PR events only). No third round by rule;
  escalated with the plan for Louis's approval.
