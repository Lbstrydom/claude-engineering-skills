---
summary: Steps 0.5e-0.5j, 0.5f, 0.5c, 0.5d.
---

# Pre-ship nudges: Steps 0.5e-0.5j, 0.5f, 0.5c, 0.5d

Read before Step 0.5e. The 0.5j budget gate is stated in full in SKILL.md.

### 0.5e — Accepted findings that were never remediated

**Effect: side-effecting** — after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. (the reconcile pass and `close-finding` write the store).

**First, a capped auto-reconcile pass** (best-effort, never blocks, no
override flag) — closes what the live-audit lifecycle's session/round/14-day
bounds will never revisit on their own:

```bash
node scripts/remediation-reconcile.mjs --apply --cap 5 2>/dev/null
```

Swallow any failure like every other 0.5-step. Report its one-line summary
alongside the nudge below: `Auto-reconciled: <resolved> verified
(<mechanicallyResolved> of those by file-deletion, no LLM call), <stillPresent>
still open, <uncertain> uncertain` — `resolved` already includes the
mechanically-resolved count. `AUDIT_REMEDIATION_RECONCILE_ENABLED=false` opts
out entirely; an absent Claude credential degrades to the free
mechanical-resolution path only, never a failure.

```bash
node scripts/cross-skill.mjs list-unremediated-acceptances
```

Returns `{ok, cloud, scope:{mode,repoId,slug}, measured, reason, rows, shown,
total, byMode:{total,code,plan}, allAges, agedOut, agedOutByMode:{code,plan},
agedOutBySeverity:{HIGH,MEDIUM}, notYetDue, prePractice, practiceStart}`.

**Check `measured` BEFORE reading the count** — identical contract to 0.5b.
`measured:false` means *nothing was measured*; an empty `rows` then means "not
applicable", **not** "no unremediated acceptances".

**`notYetDue` is in flight — never add it to `agedOut` or report it as a
backlog.** `agedOut` is a real leak; `prePractice` is not an obligation
(bounds and `--all-ages`: `step-0-5-edge-cases.md` §0.5e).

**Use `byMode.total` as `unremediated_count` — not `rows.length`** (capped
at 20). `byMode.plan` rows depend on the plan's status:
- **Plan still in flight** → real work; treat it as an obligation.
- **Plan marked Complete** → write the class off: record it as `dismissed`
  (the store has no "written off" state) with the real reasoning in
  `status.md`. A write-off covers the *document* obligation only.

`accepted` is not evidence of a fix, and a row can also be already fixed with
nobody having written it down. Treat each row as a
hypothesis about current code, verify it, then close it in the right
direction (`--state fixed` or a dismissal) rather than assuming either.

If `> 0`, print — never blocks, no override flag. **Show the first 5 rows as
returned** (HIGH first, then oldest first — do not re-sort). To read past the
default 20-row page, pass the payload's `nextCursor` back as `--after` (a keyset
cursor — never `--offset`); `nextCursor: null` is the end
(→ `flow-rationale.md` §0.5e — read when paging while closing rows):

The paging command (`--limit 20 --after`) is in SKILL.md §0.5e.

```
⚠ UNREMEDIATED ACCEPTANCES (non-blocking)
  <byDisposition.open> open · <byDisposition.acceptedPermanent> permanently accepted
  <n> finding(s) you accepted were never marked fixed (showing <=5):
    • [<severity>] <primary_file> — accepted <days_open>d ago
  Either remediate them, or close the loop honestly — per row:
    node scripts/cross-skill.mjs close-finding --finding <audit_finding_id> \
      --as fixed --commit <sha that fixed it>
    (or --as dismissed / --as accepted-permanent, each with --reason "...")
  Leaving them open is fine — leaving them open SILENTLY is what this catches.
```

**`byDisposition.acceptedPermanent` is a decision, not a backlog — print it,
do not chase it.** Those rows are excluded from `open`/`total`; `open === total`
always.

If `agedOut > 0`, print the ceiling card as well, split by mode
(`step-0-5-edge-cases.md` §0.5e).

**Close rows with `close-finding`, by the row's `audit_finding_id`** — not
`finalize-outcomes` (it needs a live round's `--ledger`/`--result`) and not
`final-review-record-fix`, which only resolves final-review-pass rows and so
answers `no-match` for an ordinary audit finding. `--as fixed` takes `--commit`;
`--as dismissed` (not a defect, or
a written-off plan section) and `--as accepted-permanent` (real, declined on
the merits) take `--reason`. A finding outside this repo is refused.

Judge the list before echoing it: an `audit_mode = 'plan'` row's `primary_file`
is a plan SECTION reference, not a file — say so rather than printing it as a
code path; a `remediation_state = 'planned'` row with a live plan is in flight —
drop it from the printed list.

### 0.5g — Migration realization gate (ENFORCED by the binary, checked HERE too)

**Effect: read-only/idempotent** — re-run after a compaction. Applying migrations is side-effecting.

**Run the read-only preflight now, before Steps 1–6.2's doc work and the
pre-push hook's readiness suite** — not just at Step 6.3:

Run the `--check-migrations` command in SKILL.md §0.5g.

- **The real enforcement stays at Step 6.3** — `ship-commit.mjs` performs the
  check again inside the commit path and exits 2 there regardless of whether
  this preflight ran. This early run is advisory, not a substitute gate.
- **Unconditional when the cloud store is on** — NOT gated on the push range
  touching `supabase/migrations/` (why: `pre-ship-gate-queries.md` §0.5g).
- **Cloud off / unreachable / no ledger ⇒ silently skipped**, never a block.
- **On a block**: run `node scripts/setup-postgres.mjs --migrate`, then
  continue — Step 6.3 will pass without a retry once applied.

**Source-repo only: also run `npm run stores:drift`** for the consumers' own stores and print it verbatim (never
blocks); it and a `--migrate` refused with `42501` → `migration-credentials.md`.

### 0.5h — Upstream issue queue (advisory, source-repo only)

**Effect: read-only/idempotent** — re-run after a compaction.

**Source-repo-gated** — run ONLY when `package.json.name === "claude-engineering-skills"`.
```bash
npm run upstream:queues 2>/dev/null
```

Print its stdout verbatim — it renders the finished card, reading **every
registered consumer's own store** (fingerprint plus consumer names, never a DSN
or hostname).

**Never blocks, and there is no override flag** — the queue is cloud state,
not repo state; it always exits 0. **Read the `unqueried` / `no store` lines,
and do not treat the count as complete when either is present** —
`NOTHING WAS CHECKED` means an unasked question, not a clean queue.

Triage is a separate act (owning store, FULL uuid, freshness):
`upstream-triage.md` — read before closing any report. Incident history: `pre-ship-gate-queries.md` §0.5h.

### 0.5i — Stalled comparison campaigns (advisory, source-repo only)

**Effect: read-only/idempotent** — re-run after a compaction.

**Source-repo-gated** — run ONLY when `package.json.name === "claude-engineering-skills"`.
```bash
node scripts/campaign.mjs stale 2>/dev/null
```

**Never blocks, no override flag** — collection state is cloud state the
commit cannot change. Silent when no campaign is stalled, the store is
unreachable, or a campaign has never collected at all (never-started is not
stalled). Prints its own card; pass it through verbatim. Do **not** collect now
because of it — collection is spend-bearing and revision-pinned, a deliberate
scheduled act (`pre-ship-gate-queries.md` §0.5i).

### 0.5f — Override flags

**Effect: read-only/idempotent** — re-run after a compaction.

If `$ARGUMENTS` contains `--no-tests`, `--ignore-p0`, or `--skip-ux-lock`,

<!-- host-contract: input-acquisition; grammar=path+flags; empty=default -->
_This site: `path+flags` — **no flag means no override.** Each of these disables a gate, so they are read ONLY from the invocation — a conversation that merely mentions skipping tests must never become one._

record which override is active — it goes into the ship_event.

(Why this is `0.5f`, not `0.5d`: `flow-rationale.md` §0.5f — read
before renumbering any Step 0.5 sub-step.)

## Step 0.5c — Architectural Memory Refresh (advisory)

**Effect: read-only/idempotent** — re-run after a compaction.

If the architectural memory is configured for this repo (per the
`docs/plans/architectural-memory.md` rollout), refresh the per-repo
symbol-index and regenerate `docs/architecture-map.md` so the LOCAL map matches
what's about to ship. The map itself is **never committed** — see below.

```bash
# Determine since-commit (last shipped). Use upstream/origin HEAD as a proxy
# when no ship event has been recorded yet.
LAST=$(git rev-parse "@{upstream}" 2>/dev/null || git rev-parse "HEAD~1")
node scripts/symbol-index/refresh.mjs --since-commit "$LAST" || true
node scripts/symbol-index/render-mermaid.mjs || true
# NOTE: do NOT `git add docs/architecture-map.md` — it is gitignored (Category A).
```

**Nothing from this step is ever staged** (`docs/architecture-map.md` is Category A),
and it **never blocks a ship**: every failure mode skips under `|| true`. →
`architecture-and-dashboard-refresh.md` §0.5c — read when debugging it.

## Step 0.5d — Regenerate the Local Dashboard (advisory, source-repo only)

**Effect: read-only/idempotent** — re-run after a compaction.

**Source-repo-gated** — run this ONLY when
`package.json.name === "claude-engineering-skills"` (same gate as Step 6.0).
Skip silently in consumer repos (→ `architecture-and-dashboard-refresh.md`
§0.5d — read when a consumer asks to build its dashboard). Never blocks the ship.

```bash
node scripts/build-dashboard.mjs reference 2>&1
```

Run it WITHOUT `|| true` — read the exit code, never mask it. It regenerates the
gitignored (Category A, never staged) `dashboard/index.html` + `telemetry.html`;
non-zero means a degraded build → print a one-line heads-up and continue.
