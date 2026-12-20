# Local Weekly Maintenance Checks

Optional, default-OFF local replica of this repo's 5 weekly GitHub Actions
maintenance workflows, for operators whose org blocks GitHub-hosted Actions
runners (or who just prefer local-only). See
[`AGENTS.md`](../../AGENTS.md#local-weekly-maintenance-checks-opt-in) for the
one-paragraph pointer; this doc is the operational depth.

## What it replicates

Each check runs as an independent subprocess (a skip or failure never crashes
the whole run). `tests/backlog-c4-three.test.mjs` fails unless this table and
`CHECKS` in `scripts/maintenance-checks.mjs` list the same keys.

| Check | Source workflow | What it does | Required env |
|---|---|---|---|
| `arch-maintenance` | `architectural-drift.yml` | Incremental architectural-memory refresh + snapshot render (`docs/architecture-map.md`, read by the dashboard) + drift sweep + retention prune (bundled — the workflow runs these as one job, each step independent of the previous step's exit) | `AUDIT_DB_URL` |
| `migration-drift` | `migration-drift.yml` | Postgres migration-ledger drift check | `AUDIT_DB_URL` |
| `model-freshness` | `model-freshness.yml` | Live provider catalog vs `STATIC_POOL` | none (public catalogs) |
| `memory-health` | `memory-health.yml` | Findings-memory trigger metrics | `AUDIT_DB_URL` |
| `learning-weekly-review` | `learning-weekly-review.yml` | Recurring-issue digest | `AUDIT_DB_URL`, `LEARNING_REPO_NAME` |
| `concern-report` | *(ad hoc weekly routine, [docs/plans/concern-identity-suppression.md](../plans/concern-identity-suppression.md))* | `node scripts/concern-telemetry-report.mjs --days 7 --out .audit/concern-report.json` — is re-raise hard-suppress firing, are `sameConcernAs` links being made, how many re-raises are kept beside a prior ruling. Read-only; the full readout is in `.audit/concern-report.json` because the runner keeps only a 6-line tail. | `AUDIT_DB_URL` |
| `cache-hitrate` | *(ad hoc weekly routine)* | `AUDIT_CACHE_SEED` payoff check | `AUDIT_DB_URL` |
| `fleet-telemetry` | *(ad hoc weekly routine, [docs/plans/fleet-telemetry.md](../plans/fleet-telemetry.md))* | `node scripts/cross-skill.mjs fleet-telemetry stats --days 14 --fail-on high` — /fleet golden signals, session flow and weakness rules over 14 days. Fails on a HIGH weakness (error rate, a crash kind, a latency regression between tool versions, a drain not reaching the store); thin data is `insufficient`, never clean. This is where the thresholds in `scripts/lib/fleet/telemetry-insights.mjs` get reviewed against real data. | `AUDIT_DB_URL` |
| `debt-health` | *(ad hoc weekly routine)* | `.audit/tech-debt.json` ledger health: stale entries (>`DEBT_HEALTH_TTL_DAYS`, default 180d), recurring entries (>=`DEBT_HEALTH_RECURRENCE_THRESHOLD` distinct audit runs, default 3), and any configured per-path budget violations (see `debt-review.mjs`/`debt-budget-check.mjs`) | none (local file only) |
| `debt-ledger-claims` | *(ad hoc weekly routine)* | `docs/plans/*.md` "captured to / named in the debt ledger" claims vs. whether the cited `topicId` actually resolves in `.audit/tech-debt.json` | none (local files only) |
| `debt-capture-trail` | *(ad hoc weekly routine)* | Every `ruling: 'defer'` entry across `.audit/*-ledger.json` (round ledgers, Step 3.5) vs. `.audit/tech-debt.json` (Step 3.6) — catches a debt-capture invocation that never ran, which `debt-health` cannot see because it only ever reads `tech-debt.json` itself | none (local files only) |
| `context-staleness` | *(none — git-only report, never a gate)* | Flags `AGENTS.md`/`CLAUDE.md` citations to code that moved after the citing line did | none (git only) |
| `capture-canary` | *(none — own-model capture, source-repo only)* | `node scripts/capture-completeness.mjs canary` then `report --days 7` — writes and reads back one synthetic event, then reconciles start events against completions. | `AUDIT_DB_URL` |
| `ledger-flush` | *(none — own-model capture, [docs/plans/own-model-full-capture.md](../plans/own-model-full-capture.md))* | `node scripts/capture-completeness.mjs flush-ledger` — delivers the repo's spooled decision-ledger events to the store. Its own check, open to consumers: while it rode the source-repo-only `capture-canary`, a consumer's spool had no scheduled flush. A failed flush fails the check. | `AUDIT_DB_URL` |
| `ledger-pr-sweep` | *(none — own-model capture, [docs/plans/own-model-pr-derived-work-items.md](../plans/own-model-pr-derived-work-items.md))* | `node scripts/cross-skill.mjs ledger sweep-prs` then `ledger sweep-reverts` — derives `task`/`outcome` ledger rows from THIS repo's pull requests of the last 30 days (deterministic ids, so a re-run changes nothing) and links its unlinked audit runs to their PR's work item (NULL-only, purge-safe). Open to consumers: each repo sweeps its own PRs, because one machine's `gh` account cannot see every repo. The `gh` account is resolved PER REPO (declared `CES_GH_ACCOUNTS=owner=account,...`, else the repo owner's login, else any logged-in account that can read the repo) and passed as `GH_TOKEN` to every call, never the active account; none can see it -> `unavailable:gh-account`. `capture-completeness report` runs this sweep first (`--no-sweep` skips it); an unavailable or partial sweep is printed and the report exits 3. `gh` absent or unauthenticated fails the check (`unavailable` is never a pass). Preview with `ledger sweep-prs --dry-run` (writes nothing). | `AUDIT_DB_URL` |
| `runner-health` | *(no dedicated workflow — new, [docs/plans/self-hosted-runner-management.md](../plans/self-hosted-runner-management.md))* | `node scripts/actions-runner-doctor.mjs local --json --strict` — flags an unhealthy/unregistered/unreachable self-hosted runner on THIS machine. Advisory identity findings never gate, even here. | none (`gh` optional — degrades to `unknown` per install without it) |
| `workflow-cadence` | *(none — asks GitHub about THIS repo's crons, [docs/reference/workflow-cadence-doctor.md](../reference/workflow-cadence-doctor.md))* | `node scripts/workflow-cadence-doctor.mjs --strict` — did each workflow in `.workflow-cadence.json` actually run, and pass, on its declared triggering event? A cron that stops firing produces no run, no failure and no notification, so nothing else here can see it. `--strict` is required because `runCheck` keys status on the exit code and the doctor is advisory by default. Watches with `requireMeasurement` also read each success's check-run annotations for the `audit-loop-no-measurement` marker (a green run that skipped its work is `unmeasured`, not `ok`). | `GITHUB_TOKEN` (`actions: read`; `checks: read` for `requireMeasurement`) |
| `telemetry-export` | *(none — opt-in, [docs/runbooks/telemetry-export.md](telemetry-export.md))* | `node scripts/telemetry-export.mjs --if-older-than 24` — writes a redacted `telemetry-export/v1` summary into `TELEMETRY_DROP_DIR` for a store CES cannot reach; a recent export means it reads and writes nothing. Skipped unless BOTH env names are set. | `TELEMETRY_CONSUMER_ALIAS`, `TELEMETRY_DROP_DIR` |
| `remediation-reconcile` | *(no dedicated workflow, [docs/plans/remediation-state-verification-reconciler.md](../plans/remediation-state-verification-reconciler.md))* | `node scripts/remediation-reconcile.mjs --apply` — the out-of-band reconciler for `accepted`/`severity_adjusted` findings stuck `remediation_state` `pending`/`planned` (unbounded by age; the live-audit-round lifecycle is session-scoped, round-diff-scoped, and 14-day-bounded, so it can never reach these on its own). Verifies each stuck finding whose file changed since acceptance against current code (LLM judgment call, or mechanically when the file was simply deleted) and writes `verified`/tracking columns accordingly. Never blocks. | `AUDIT_DB_URL` (an absent Claude credential degrades to the free mechanical path only) |
| `accepted-debt` | *(none — source-repo-only, see [`AGENTS.md`](../../AGENTS.md#accepted-technical-debt))* | AGENTS.md's "Accepted Technical Debt" table's revisit-trigger predicates vs. actual repo state | none (local repo state only) |
| `drift-run` | *(none — source-repo-only, [docs/plans/drift-new-copies-rule.md](../plans/drift-new-copies-rule.md) section 2.5)* | `node scripts/drift-run-check.mjs --repo Lbstrydom/ai-organiser` — did `arch:drift` actually run? Each measured run writes `~/.audit-loop/drift-runs/<owner>%2F<repo>.json`; this fails (exit 1, repo named) when the record is missing or older than 14 days, exit 2 when it cannot be read. Catches a job that never started, which an UNMEASURED report cannot. Only ai-organiser for now. | none (local home folder only) |
| `requirements-refresh` | *(none — source-repo-only, [docs/plans/rules-in-audits.md](../plans/rules-in-audits.md) section 2.4)* | `node scripts/requirements-refresh.mjs --max-usd 5` — reads again the files whose rules were extracted from older content and opens ONE pull request with the new ledger and `docs/requirements-map.md`. **Spends money**: at most $5 a run (the script refuses a call that could pass it), no batch starts after 40 minutes, 60-minute step limit. Never merges: a person merges the PR. A push starts it weekly, only on a machine that turned weekly maintenance on; running the checks by hand starts it too, and spends. Status follows the exit code: `attention` when a refresh PR is still open (nobody merged last week's; the link is in the output), when another refresh holds the lock, or on any failure; `ok` when it opened a PR, found nothing to refresh, or stopped at its limit (a PR for the part done is opened); `skipped` without `OPENAI_API_KEY`. Preview without spending: `node scripts/requirements-refresh.mjs --dry-run`. | `OPENAI_API_KEY` |
| `slice-recurrence` ⏳ **one-shot, retires** | *(none — answers one question about one commit)* | Did god-module slice 1 (`a7db0baf`) stop the usage-accounting finding cluster recurring on `legacy-production-audit.mjs`? **Silent no-op until 2026-09-10.** | `AUDIT_DB_URL` |

**`slice-recurrence` is the only entry here that is not a standing concern, and
it is meant to be deleted.** It sits in this runner rather than in a scheduler
for the reason the next section gives, plus one specific to it: a date reminder
cannot tell *"the cluster stopped"* apart from *"nobody audited this file for
four weeks"*. So it carries a denominator — `audit_pass_stats` rows for the
`duplication`/`adjacency` passes — and reports `unknown` rather than green when
the window measured nothing. It has a hard zero baseline that makes it
seen-to-fail by construction: before the fix, **0 of 779** stored rows for those
two passes carried a non-zero `input_tokens`, while the already-extracted passes
carried them on most runs. Verified live on the day it shipped: 24 pass runs and
0 new findings still returned `unknown`, which is the false green it exists to
refuse. **Retire it** (script + `CHECKS` entry + the key in
`tests/maintenance-checks.test.mjs` + `tests/slice-recurrence-check.test.mjs` +
this row) once it reports a non-`unknown` verdict and that verdict is recorded in
the slice log of [`audit-backlog-triage-hardening.md`](../plans/audit-backlog-triage-hardening.md).

`debt-health` is the periodic counterpart to `/audit-code`'s per-audit debt
capture (Step 3.6, `skills/audit-code/references/debt-capture.md`): capture
happens automatically on every audit round, but nothing previously surfaced
the accumulating backlog back to an operator — `debt-review.mjs` (LLM or
`--local-only` clustering into refactor candidates) and
`debt-budget-check.mjs` (opt-in per-path policy gate) existed as standalone
CLIs with no scheduled caller. This check closes that gap without an LLM
call or any required env, so it runs the same in a fresh clone as it does
here.

`debt-capture-trail` closes a DIFFERENT gap `debt-health` cannot see, since
"capture happens automatically" above describes the intent, not a guarantee:
Step 3.6 is a manual CLI invocation an LLM-driven audit session is only
*instructed*, in prose, to run — nothing mechanical enforces that it did.
`debt-health-check.mjs` only ever reads `.audit/tech-debt.json` itself, so a
`ruling: 'defer'` that was never captured leaves that file looking exactly as
healthy as one with nothing to capture — it stayed green through an 11-day
stretch in a real consumer repo where 517 defer rulings across daily audit
runs were silently never written. `debt-capture-trail` reads the round
ledgers (`.audit/*-ledger.json`, Step 3.5) directly and cross-checks every
deferred entry against the debt ledger by `topicId`.

`arch-maintenance` runs **incremental** refresh (`symbol-index/refresh.mjs`),
not `arch:refresh:full` — the workflow uses `:full` because CI is stateless;
a local machine already has the incremental cache, and `:full` makes real
LLM calls (Gemini embeddings + Claude summaries) that aren't worth spending
unattended. Note this check is **not** read-only: refresh writes to the
shared symbol index and prune deletes retained rows past their TTL. That's
safe to run opportunistically (idempotent/incremental, same as the GH
Actions job) but it does mean running the local path alongside working CI
means real writes happen twice, not a harmless double-read.

## Why opportunistic, not an OS scheduler

The obvious design is `schtasks`/`launchd`/cron — this repo deliberately
does **not** do that. Two incidents already burned this exact failure class:
the weekly cache-hitrate cloud routine was silently dead for months on stale
env vars, and a tiered-recall shadow-validation window read "met" while
every run was a silent fallback. An OS-scheduled job compounds that risk —
wrong PATH (`node` not resolved outside a login shell), wrong cwd, a `.env`
never loaded (scheduled tasks don't source your shell profile), and the
machine asleep at trigger time. Triggering from the pre-push hook instead
guarantees the run fires inside a live, correctly-configured session — the
same shell environment, cwd, and loaded `.env` as the push itself, on a
machine that is, by definition, not asleep.

Instead, `scripts/maintenance-checks.mjs --opportunistic` is invoked from
every `git push` (via the pre-push hook, unconditionally, cheap). It is a
silent no-op unless **both** hold:

1. `AUDIT_LOOP_WEEKLY_MAINTENANCE=1` is set (the opt-in gate).
2. The last recorded run (`.audit-loop/last-maintenance.json`, gitignored)
   is more than `AUDIT_LOOP_MAINTENANCE_INTERVAL_DAYS` days old (default 7)
   — OR a check that was previously skipped for missing env now has that
   env available (so adding `AUDIT_DB_URL` doesn't leave DB-backed checks
   waiting out the rest of the week).

The checks then run **detached in the background** (`round-1 code-audit
H1` — an earlier version merely appended `|| true`, which suppresses the
exit code but not the ~40-minute worst-case blocking wait for 6 sequential
checks). `git push` returns immediately; output goes to
`.audit-loop/last-maintenance.log` (gitignored), and a single-instance lock
(`.audit-loop/.maintenance.lock`) stops two quick pushes from running
DB-mutating checks concurrently. This means nobody watches the run live —
check `npm run maintenance:status` or the log file afterward, the same way
you'd check a CI run's log after the fact.

## Enabling it

Either:

- During `node setup.mjs`, answer **yes** at Step 4 ("Schedule weekly local
  maintenance checks?"). Default is **No** — a fresh clone with default
  answers behaves byte-identical to today.
- Or manually add `AUDIT_LOOP_WEEKLY_MAINTENANCE=1` to `.env`.

No separate install step is needed — the trigger lives in the pre-push hook
you already have (`npm run hooks:install`), and it reads the env var live at
push time.

## Commands

```bash
npm run maintenance:run       # run all checks now, human output (foreground, not backgrounded)
npm run maintenance:run -- --json   # machine-readable
npm run maintenance:status    # show the last recorded run, without running anything
```

`--opportunistic` is the flag the hook uses internally; you don't need it
for a manual run — `maintenance:run` always runs regardless of the opt-in
flag or overdue check (an explicit manual invocation is its own consent),
and runs in the foreground so you see output live, unlike the backgrounded
push-triggered path above.

## Verifying it's running

```bash
npm run maintenance:status
```

prints the last run's timestamp, mode (`manual` / `opportunistic`), and each
check's status (`ok` / `attention` / `skipped`). If you've enabled the
opt-in and pushed at least once since, you should see a `mode: opportunistic`
entry within `AUDIT_LOOP_MAINTENANCE_INTERVAL_DAYS` days. For an
`attention`-status check, `.audit-loop/last-maintenance.log` has the actual
output from that push-triggered run.

## How this differs from GitHub Actions

If your org's Actions runners work fine, you don't need this — the 5
workflows in `.github/workflows/` already do the same job, with the added
benefit of a sticky GitHub issue when a check trips (this local path has no
equivalent; check the log file or `maintenance:status` instead). The two
are not mutually exclusive, but note `arch-maintenance` writes to and prunes
the shared architectural-memory store (see above) — running both means
those writes happen twice, not a harmless double-read.

## Moved from AGENTS.md (2026-11-02)

> **Verbatim snapshot** of what AGENTS.md said here before the 2026-11-02 trim
> (docs/plans/skill-best-practice-alignment.md, Track C), kept so no rule is lost.
> Where it disagrees with the sections above, **the sections above are current**.

AGENTS.md's "Local Weekly Maintenance Checks (opt-in)" section was condensed to a
stub to cut the per-session context cost (plan:
`docs/plans/skill-best-practice-alignment.md` Track C); the cadence-observation and
`audit-loop-no-measurement` rules stay resident there. Its full former text,
verbatim (link targets re-based to this file):

Optional, default-OFF local replica of the weekly maintenance checks, for orgs
that block Actions runners — **and, in THIS repo, the only runner of the four
store-backed ones** (arch-maintenance, migration-drift, memory-health,
learning-weekly-review) since their Actions crons were deleted 2026-09-13: a
GitHub-hosted runner cannot reach the NAS store, so every scheduled run had
skipped on `AUDIT_DB_URL not set` and exited 0. Opportunistic — from the
pre-push hook when overdue, **not** an OS scheduler (avoids the
wrong-PATH/cwd/asleep-at-trigger class). Enable via `setup.mjs` Step 4 or
`AUDIT_LOOP_WEEKLY_MAINTENANCE=1` (set on the maintainer's machine;
`npm run maintenance:status` shows the heartbeat). [Detail](local-maintenance-checks.md).

**Sibling tools**, both advisory: `npm run runner:doctor` (self-hosted-runner
viability; `local`/`remove` inventory + teardown on THIS machine — health from
GitHub, never the local service manager, [detail](actions-runner-doctor.md))
and `npm run cadence:doctor`. **A cron that stops firing produces no run, no
failure and no notification — nothing, which looks exactly like a quiet week**,
so a cadence is OBSERVED, never trusted for having been configured. **The event
filter is the load-bearing part** (unfiltered read `OK` where `event=schedule`
read `NEVER-RAN`). Watch list: committed `.workflow-cadence.json`. **Every non-OK
outcome warns — including its own API call failing, and its watch list being
ABSENT while the repo has crons**; a checker that goes quiet when it cannot tell
reproduces the defect it detects. **`ok` means "the run did not fail", not "the
thing it measures is current"** — a fail-open branch exiting 0 is `success` (5 of
THIS repo's 6 watched crons were green-and-skipping for months, 2026-09-13). A skip
branch therefore emits `::notice title=audit-loop-no-measurement::<reason>`
(`lib/measurement-marker.mjs`), and a watch with `requireMeasurement: true` reads
it back from check-run annotations → verdict `unmeasured`; never grep the job log
for it. [Detail](../reference/workflow-cadence-doctor.md).
