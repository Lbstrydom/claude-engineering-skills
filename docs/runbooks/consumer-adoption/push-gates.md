# Consumer adoption: Pre-push hooks and gates

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Repo-specific push gates — `.githooks/pre-push.local`

`install-prepush-hook.mjs` regenerates `.git/hooks/pre-push` **wholesale** on
every run: it writes a single `HOOK_BODY` constant and preserves nothing. A
repo-specific gate appended to that file therefore works until the next sync
and is then silently gone — the "your fix is lost, and it's invisible to
review because the hook isn't tracked" failure mode, applied to hooks.

The managed hook's last step (`finish`, reached from every success path) is the
sanctioned extension point:

```sh
LOCAL_HOOK=".githooks/pre-push.local"
if [ "$PREPUSH_LOCAL_DISABLE" != "1" ] && [ -f "$LOCAL_HOOK" ]; then
  (
    unset $GIT_LOCAL_ENV_BASELINE $(git rev-parse --local-env-vars 2>/dev/null)
    exec sh "$LOCAL_HOOK"
  ) || exit $?
fi
```

Properties that make this the right seam:

- **Committed and reviewable.** Unlike `.git/hooks/*`, `.githooks/` is tracked,
  so a push gate is visible in review and survives a fresh clone.
- **Consumer-owned.** The installer never reads or writes it. Re-running
  `install-prepush-hook.mjs` (or a full `npm run sync`) leaves it untouched.
- **Genuinely blocking.** `|| exit $?` propagates the exit code, so a repo can
  express a hard gate — its own test suite, a schema check — without forking
  upstream tooling.
- **Bypassable the same way as everything else**: `PREPUSH_LOCAL_DISABLE=1`, or
  `git push --no-verify` for the whole chain.
- **Runs without git's repo-pointing env** (hook v9, 2026-10-08). Git exports
  `GIT_DIR` into a hook when you push from a linked worktree (measured, git
  2.54), and `GIT_DIR` beats cwd — so a test suite here that `git init`s a
  throwaway repo would write into YOUR `.git/config` (a consumer got
  `core.bare=true` and a fake identity that way). The local hook starts with
  `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, … unset and cwd at the checkout
  root, so `git` still finds this repo by discovery. A workaround that unsets
  them inside your own `pre-push.local` is now redundant but harmless.

Make it executable (`chmod +x`) and keep it `sh`-compatible — it is invoked via
`sh`, not bash, so it runs identically under Git Bash on Windows.

**Adopted example** — `wine-cellar-app` uses it to hold the full unit suite,
moved off `pre-commit` (which now lints staged files only). Worth copying if
your repo auto-deploys from `main`: push is the last boundary before code
leaves the machine, and it fires far less often than commit, so the gate stays
cheap enough that routing around it never becomes the rational move.

## Consumer pre-push hook: bounded steps (hook v11)

A hook that hangs gets bypassed (storyline, 2026-10: four hangs, then `AUDIT_PREPUSH_DISABLE=1` on most pushes). Since v11 every node step runs through `scripts/prepush-step.mjs` in the claude-engineering-skills checkout the hook discovers:

- **Budgets** — `AUDIT_PREPUSH_STEP_BUDGET_SEC` (default 60: plan-status probe, drift, selection, surfaces check) and the code audit's budget (v12: scaled to the diff, below; `AUDIT_PREPUSH_AUDIT_BUDGET_SEC` pins it). One `[prepush-hook] ▸ <step>` line per step, and a `still running (Ns of Ms)` heartbeat every `AUDIT_PREPUSH_PROGRESS_SEC` (30).
- **Fail closed** — an overrun kills the step's whole process tree and REFUSES the push (exit 1) naming the step, the time spent and the machine-lease holder, whatever `AUDIT_PREPUSH_BLOCK` says. A missing step runner also refuses: update the claude-engineering-skills checkout.
- **Merge pushes** — plan selection, the plan-status drift gate and the audit's `--files` scope use the branch's own non-merge commits that the default branch lacks (`branchOwnedChangedFiles`, `lib/push-range.mjs`), so what main brought in through a merge is not audited as this push's work. A merge push whose branch owns nothing skips the audit, with a line saying so.
- **The lease** — the hook acquires no machine lease, so there is nothing to wait on or re-enter; a held lease (anyone's) never delays it. The holder is only NAMED in a timeout refusal.

After the sync, each consumer must re-install the hook: `npm run hooks:install -- --target <name>` (from this repo).

### v12: an audit that did not run must not pass; a big audit is not redone

Both came from the first day of v11 (2026-10-23). Logic lives in `scripts/lib/prepush-audit-gate.mjs`; the hook calls it through `prepush-step.mjs audit-outcome | audit-reuse | audit-budget`.

- **Outcomes are read from the audit's own contract, never its prose.** `openai-audit.mjs` exits 0 for ANY completed run — findings live in its `--out` envelope's `verdict`, not in the exit code — 3 for INCOMPLETE, 1/2 when the CLI itself errored or refused (a missing credential, an uncaught throw such as the A1 integrity guard). The hook now passes the audit its own `--out` file (the step's stdout/stderr go to a separate capture shown only to a human).
  - **DID NOT RUN** (any non-zero exit, exit 0 without a recognised verdict, `INCOMPLETE`) → **UNMEASURED: the push is refused**, naming the cause. `AUDIT_PREPUSH_BLOCK` neither causes nor prevents it. The one override is `AUDIT_PREPUSH_ALLOW_UNMEASURED=1` (exactly `1`), and the output records that the push went through unmeasured. Before v12 this printed "config/key error → noise" and passed (storyline #427).
  - **RAN WITH FINDINGS** (`NEEDS_FIXES` / `SIGNIFICANT_ISSUES`, or a `PASS` carrying a HIGH/MEDIUM) → advisory, with the counts printed, unless `AUDIT_PREPUSH_BLOCK=1`.
  - **RAN CLEAN** → passes, and says it ran.
- **Reuse, keyed on TREE identity only.** If `.audit/last-audit-run.json`'s `auditedTree` equals the pushed commit's tree AND the store row says that run converged (`audit_runs.round_converged_after`), the audit is skipped and the hook prints which run it reused. A reused run is a converged `/audit-code` run (its findings already adjudicated), so it is not re-judged against `AUDIT_PREPUSH_BLOCK`, which gates the findings of an audit this push ran. A marker alone proves an audit ran, not that it passed, so a store that is off, unreachable (20s cap) or has no row means **re-run**, never "assume it passed". Branch name and recency are never consulted; a tree differing by one byte re-runs. The pushed commit comes from git's own stdin range, never an inferred one.
- **Budget scaled to the diff.** (v12's `300s + 20s/file + 0.1s/changed line` was too tight and is replaced in v13 below: `600s + 30s/file`.) Floor 600s, cap 2700s (`BUDGET` in `prepush-audit-gate.mjs`); a merge push is sized by the branch's own files; an unreadable size keeps the 600s floor. The `auditing` line states the budget and what it was scaled to. An audit that still outlives it is the same refusal as before (exit 124), never a skip.
- **The reproduction.** With no provider credentials reachable the audit does not crash — it exits 1 at its key gate — and with `~/.audit-loop.env` reachable keys resolve inside the CLI (`config.mjs` → `load-shared-env.mjs`), so "the shell exports nothing" is not itself the failure; the failure was the hook's reading of every non-zero exit. Pinned in `tests/prepush-audit-gate.test.mjs` §D.

**Rollout.** The hook runs the runner in the claude-engineering-skills checkout it discovers (and refuses, naming it, when that runner lacks the new subcommands), so that checkout must contain this change; then sync and re-install the hook from it: `npm run sync -- --target <name>` then `npm run hooks:install -- --target <name>`.

### v13: v12's first day in the field

Three fixes (fleet proposals eb21, f757, 33e2). **Consumers need a sync AND `hooks:install`** (the hook body changed, and it refuses a source checkout whose runner lacks `no-plan`).

- **Budget refit from the store, not a guess (eb21).** `600s + 30s per file`, cap 2700s; lines are not an input. Measured 2026-10-24 over the store's `audit_runs` (3000 code-audit rows, 610 of them round 1, which is what a pre-push audit is): round-1 p95 wall by files changed is 349s (3-6), 559s (6-10), 697s (10-16), 837s (16-25), 855s (25-40), 1167s (40-80); max 1823s. v12's formula covered 94.4% of them (storyline: 23 files, 1208 lines, budget 881s, audit 882s); this one covers 100%, and 99.3% with 25% headroom for the hook's own startup. `diff_lines_changed` is populated on only 122 of the 610 rows and explains less than the file count, so it is dropped. To re-fit, re-run the same query (`total_duration_ms` against `diff_files_changed`, `mode='code'`, `rounds=1`) when the pass set or the models change; the derivation is in the doc comment on `BUDGET`.
- **Reuse by patches (eb21; shared with f757).** A converged run is also reused when the tree differs but the branch's own non-merge commits (those `origin/main` lacks) have exactly the audited commits' **content fingerprints** (a per-commit hash of the commit's own `-U0 --binary --no-renames` diff with textconv/ext-diff off; only `index` lines and hunk line numbers are dropped, so whitespace and binary payload count; **not** `git patch-id`, which ignores whitespace and so cannot prove a Python re-indent or a string-literal edit unchanged) as a multiset: a squash-divergence cherry-pick recovery or a rebase moves the tree, not the branch's diff. The hook prints `range-diff-equivalent` and the run, round and commit count, never "the same tree". Refused (re-run) when: the marker has no `auditedSha`; the audit read an uncommitted tree (its sha is only the parent); a commit was added, dropped or amended (whitespace included); the range holds a **merge commit** of its own (what a merge introduces is in no non-merge commit); an own commit has an empty diff; more than 200 own commits; `origin/main` does not resolve; the store row did not converge. The residual risk is the accepted one of rebasing at all: identical patches on a new base are not proof of identical behaviour. Predicate: `scripts/lib/patch-equivalence.mjs`.
- **AI-Gate provenance uses the same predicate (f757).** `checkEvidenceProvenance` (`/ship-checked`) refused a marker whose audited sha left HEAD's history, so a ship that only rebased recorded `not-run`. With `patchEquivalence` it accepts the marker when the branch's own patches are the audited ones and says RANGE-DIFF-EQUIVALENT; the gate that follows still compares trees, so this supports `converged`, never `passed`.
- **No plan selected is UNMEASURED (33e2).** When the selector resolves no plan (none touched among several active, none active, or the selector itself failing) the hook used to `finish` having audited nothing (storyline #431). The audit is plan-keyed (`openai-audit.mjs code <plan-file>`), so a plan-less audit would need a stand-in plan and an unverified scope; v13 instead REFUSES with the cause, unless the push carries nothing a code audit reads — docs by extension (`.md .mdx .markdown .txt .rst`) or the sync-bookkeeping pair — or `AUDIT_PREPUSH_ALLOW_UNMEASURED=1`. An unknown push range is refused too (it cannot be shown to be docs-only). If this proves noisy in a repo that keeps all its plans Complete, the fix is a plan-less audit, not a softer default. A refusal runs no consumer `pre-push.local`.

### v14: the audit's report is kept (triage after the push)

Fleet proposal 39f0. Until v13 the hook wrote the audit's result envelope and the step's output to `mktemp` files and deleted both as soon as the outcome was read, so the H/M findings of an advisory run were gone when the push returned and could not be triaged (wine #1171/#1181/#1183, 2026-10-24). **Consumers need a sync AND `hooks:install`** (the hook body changed; no new runner subcommand).

- **Where.** `.audit/prepush/<pushed-tree-sha>.report.json` (the audit's envelope: verdict + findings) and `<pushed-tree-sha>.output.log` (the step's stdout/stderr), in the consumer repo. `.audit/*` is already in the managed `.gitignore` block, so nothing is staged. A re-push of the same tree replaces its own pair (latest attempt wins; an attempt that wrote nothing removes the earlier attempt's file and says so, so a stale report is never mistaken for the latest). The key is required: if the pushed commit's tree cannot be resolved the push is blocked with git's reason. A run that reused a converged audit (v12/v13) ran nothing, so keeps nothing.
- **Printed on every outcome.** After the verdict lines the hook prints `[prepush-hook] ▸ audit report.json kept: <path>` (and `output.log`) on pass, findings, UNMEASURED and timeout alike. When a file would be empty (a crash writes no envelope; a timeout may have written nothing) it says `none exists (the audit wrote nothing)` instead of leaving a path to a missing file. On a timeout (exit 124, still refused) whatever the audit had written is kept.
- **Same safety as before.** The files are created with `mktemp` *inside* `.audit/prepush/` (exclusive creation, no predictable-path fallback; the report is what the outcome is read from) and renamed to the tree-keyed names afterwards. If the directory or either file cannot be created the push is BLOCKED and no audit runs. A failed rename leaves the file at its `.tmp.*` path and the printed path says so.
- **Bounded.** The newest `AUDIT_PREPUSH_KEEP_REPORTS` (default 20; a positive decimal of at most 6 digits, leading zeros ignored; anything else - non-numeric, `0`/`00`, negative, fractional, longer - falls back to 20, never to "delete everything"); the files the current run just published are never pruned, so the retained set is them plus the newest N-1 others of each kind are retained, pruned after each run; `.tmp.*` leftovers from a killed hook are removed after a day. Pruning is best-effort and never changes the push's outcome.
- **Triage.** `jq '.findings[] | select(.severity=="HIGH" or .severity=="MEDIUM")' .audit/prepush/<tree>.report.json`; `git rev-parse HEAD^{tree}` gives the key for the commit you pushed.
- **The push base after a rebase (p-20261024154912-06f9, same release).** The hook used the remote tip (`REMOTE_SHA`) as the audit's base unconditionally. After a rebase onto main and a `--force-with-lease` push the remote tip is not an ancestor of the pushed commit, so `openai-audit` failed `not-an-ancestor` (an `auditScopeFatal`: refused UNMEASURED) and the stale base dragged main's files into the changed set, so plan selection picked a plan the branch never touched (storyline, head d069cd30). The remote tip is now used only when `git merge-base --is-ancestor` says it is in the pushed history (a fast-forward, unchanged); otherwise - rewritten history, or a new branch - the base is `git merge-base origin/main <pushed>`. The hook prints which: `push base: <sha> (fast-forward)` or `push base: <sha>, the merge-base with origin/main (rewritten history: ... | new branch)`, and `AUDIT_PUSH_RANGE_BASE` carries it. Cost of the fallback: a rebased branch is audited over its whole divergence from main, not just the last push's delta (the same scope a first push of it had).

### Pre-push audit-hook refresh (2026-07)

If you installed the optional pre-push audit hook (`npm run hooks:install
--target <your-alias>`), **re-run it after a bundle update** to pick up the v2
plan-selection behaviour:

```bash
cd /path/to/claude-engineering-skills
npm run hooks:install -- --target <your-alias>
```

The hook is **version-stamped** (`# hook-version: N`) and the installer is
idempotent: a managed body is refreshed in place, an unmanaged (operator-authored)
pre-push hook is **refused, never clobbered**, and an already-current body is a
no-op. `npm run sync` does *not* auto-install git hooks (opt-in, per-consumer), so
this is a separate one-liner — surfaced as a reminder at the end of every sync.

**What v2 fixes**: the old body selected the newest `docs/plans/*.md` regardless
of its `Status:`, so it could re-audit a `Complete` plan on every push. v2 selects
via `check-plan-status.mjs --select` — only an *active* plan
(`Draft`/`Approved`/`In Progress`) is ever audited. A consumer that never
re-installs keeps the old behaviour — a strict improvement, never a regression.

The full version history is [`docs/reference/prepush-hook-changelog.md`](../../reference/prepush-hook-changelog.md).

### Pre-push hook v17: plan-less audits, the snapshot, the invocation log (2026-11)

From the 2026-11-11 consumer feedback (theme 1). Re-install after the sync that
brings it (`npm run hooks:install -- --target <your-alias>`); the source checkout
must offer the `planless` and `snapshot` step capabilities, or the hook refuses.

- **No plan no longer means "refused" (or "skipped").** A code push the plan
  selector resolves no plan for — your `docs/plans/` is untracked, there is no
  `docs/plans/` directory in this worktree, or several plans are active and the
  push touches none — is audited **without a plan**: the pushed branch's own
  commit messages (secret-redacted, capped at 8 KB) are the stated intent, kept at
  `.audit/prepush/<tree12>-<base12>-<head12>-<pid>.intent.md`. The output says
  `auditing WITHOUT a plan … plan conformance is NOT checked`, and the verdict line
  reads `code audit (plan-less): …`. Write commit messages that say what the
  change is for: they are what the auditor reads as intent. An explicit
  `AUDIT_PREPUSH_PLAN=docs/plans/<plan>.md` still wins.
- **Still refused UNMEASURED**: the plan selector *failed* (it has not shown that
  no plan applies), `AUDIT_PREPUSH_PLAN` names a file that does not exist, or git
  handed the hook no push range. `AUDIT_PREPUSH_ALLOW_UNMEASURED=1` remains the
  one override.
- **The audit reads the pushed commit, not your working tree.** It runs in a
  detached worktree of the pushed head (`$TMP/ces-consumer-snap-<tree>-<pid>/tree`, with the checkout's `node_modules` linked beside it),
  removed on every exit path; a husk left by a killed push is swept by a later
  push. Uncommitted edits and untracked files are invisible to it, with exactly two
  declared exceptions: an untracked `.auditignore` is copied in (it only narrows
  what is read), and an untracked `.audit/tech-debt.json` is read read-only from
  the checkout (it only suppresses). A plan named by `AUDIT_PREPUSH_PLAN` that is
  untracked or edited locally is also read from the checkout, and the hook prints
  `plan read from the checkout, not the pushed commit`. Other local `.audit/` learning state is not copied,
  so a hook audit never overwrites the `.audit/last-audit-run.json` marker your
  `/audit-code` loop left.
- **Tooling notices are not findings.** An `ADJACENCY_INCOMPLETE` marker prints as
  `[prepush-hook] tooling: …` and is not counted in H/M/L; a git output overflow
  names its buffer size.
- **Invocation log.** Each run appends one line to
  `.audit/prepush/invocations.log`: time, pushed head, outcome (`disabled`,
  `allowed-unmeasured`, `clean`, `findings`, `refused`, `no-code`, `exempt`, `lane`,
  `reused`, `skipped`), and the override variables that were **set**
  (`allowed-unmeasured` is recorded only when that override decided the outcome).
  Past 256 KB it rotates to `invocations.log.1`; two hooks racing on the rotation
  can lose a few lines. `git push --no-verify` never runs the hook, so it is **not**
  observed here — this measures disabled and allowed-unmeasured pushes as a share
  of hook invocations, not a bypass rate.

## Adopting the second-crossing rule for size ceilings

A repo with size baselines (per-file or per-domain line or character ceilings) adopts the rule in one PR:

1. Write `.audit-loop/budget-crossings.json` naming each baseline, the JSON pointer to its `{key: number}` map, the
   unit, and (for domains) each key's globs. The PR that adds it is judged by its own policy.
2. **Where it is enforced in a consumer.** The synced tool lives in the gitignored `scripts/.claude-skills/`, which a CI
   checkout does not have (`skills:hydrate` cannot run in CI), so in a consumer the rule bites locally: `/ship-checked`
   (stops the ship), `/audit-code` (HIGH finding), `/plan` (steering) and `fleet ready`/`land` (step 3). A repo that wants
   a CI-side check keeps its own repo-owned step; wherever the gate does run it needs full history (`fetch-depth: 0`),
   since a shallow clone is exit 2, never a pass.
3. A minimal policy needs no member globs (`"members": {"kind": "globs", "globs": {}}`): the 30-day rule then works on
   the ceilings alone, and a census, a split or a net-neutral move is credited only for the keys you give globs.
4. If the repo lands through `/fleet`, add the `.fleet.json` check (`--format fleet-check --require-config`,
   `runIn: [ready, land]`, `severity: block`).
5. **Already enforced by your own gate?** Declare it instead of budgets:
   `{"adoptedElsewhere": {"name": …, "by": "<repo-relative path of your gate>" or "npm run your:script", "reason": …}}`. The gate
   then prints `ADOPTED ELSEWHERE` (exit 4, also under `--require-config`) rather than `NOT ADOPTED` (exit 3, or 2
   under `--require-config` as in the fleet check above), after checking that the named file or script exists. It does
   not run or verify your gate: wiring it into CI or a hook stays yours. A declaration naming something missing is exit 2.

The config shape, the verdicts and the evidence forms: [budget-second-crossing.md](../../reference/budget-second-crossing.md).

## Adopting affected-only pre-push tests (required CI on the same host)

For a vitest repo whose REQUIRED CI check runs the full suite on the same machine as its local pushes (self-hosted
runners beside the sessions): running the full suite at pre-push too doubles the load for no extra assurance. Adopt in one PR:

1. Commit `.audit-loop/prepush-tests.json` with `"ciSameHost": true`, the vitest `filters` your unit suite runs (e.g.
   `["tests/unit"]`), any `vitestArgs` it needs (`--config=...`, `--project=...`), an optional `lintScript`, and
   `forceFullOn` globs for files whose change should always run everything (lockfile, vitest config, global setup),
   `alwaysRun` globs for tests that scan files instead of importing them (contract tests: they run on every push,
   docs-only included), and `"mentionScan": true` to also select tests whose text names a changed file (fixtures and
   SQL read through `fs`). A Markdown or other non-code change runs no tests unless one of those two selects some.
2. In `.githooks/pre-push.local`, replace the full unit-suite command with
   `node scripts/.claude-skills/prepush-affected-tests.mjs`, keeping its exit code authoritative.
3. Re-install the hook (v19 exports the target branch the CLI needs; an older hook makes every push run the full suite),
   from this repo, with your consumer's registry alias: `npm run hooks:install -- --target wine-cellar-app`.
4. Check it before the first real push: `node scripts/.claude-skills/prepush-affected-tests.mjs --dry-run --json`
   (no range set by hand = `no-push-range`, full: that is the fail-closed path working).

A push to `main` always runs the full suite; anything the CLI cannot establish runs the full suite and says why; a
docs-only push runs no tests and says `verdict=unmeasured`. Decision table, reasons and exit codes:
[prepush-affected-tests.md](../../reference/prepush-affected-tests.md).
