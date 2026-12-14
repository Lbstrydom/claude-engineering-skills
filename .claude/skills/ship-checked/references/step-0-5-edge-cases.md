---
summary: Step 0.5a/b/e conditional cases - unmeasured card, legacy read, lost-window and ceiling cards, dangling locks.
---

# Step 0.5 - conditional cases

`SKILL.md` keeps each query, the rule for reading its payload and the main warning cards. Read a section here when the
payload puts you in that case. Everything here is non-blocking unless it says otherwise.

## 0.5a - persona gate: unmeasured, failed read, pending verification

**Check `measured` BEFORE reading any count** (same rule as Step 0.5b).
`measured: false` means the gate asked nothing — report it as UNMEASURED,
naming the resolution it attempted, and never as "gate silent":

```
⚠ UX GATE — UNMEASURED (<reason>)
  No repo slug resolved (tried: --repo, PERSONA_TEST_REPO_NAME, git remote).
  This is NOT "no open P0s" — nothing was read.
  Scope it: node scripts/cross-skill.mjs persona-outcomes summary --repo owner/name
```

**Closed failure semantics — never a NEW blocker**:
- `cloud: false` → proceed without the UX gate, exactly as today.
- `measured: false` → print the UNMEASURED card above, then proceed.
- `sessionId: null` **with `measured: true`** → the gate is genuinely silent —
  name the repo it resolved (`scope.slug`, `scope.mode`).
- `ok: false` (a real store/query failure) → log one warning line and fall
  back to the legacy raw read, same `measured`/`scope` fields:
  ```bash
  node scripts/cross-skill.mjs get-persona-sessions-by-repo     --limit 1 --p0-only     --select persona,focus,verdict,p0_count,p1_count,created_at,debrief_md
  ```
  (uses that session's raw `p0_count`/`p1_count` as `open_p0_count`/`open_p1_count`).

**`pendingVerification*` is neither open nor clear** — a `fixed` label from the
very session being read has no newer evidence either way. When
`pendingVerificationP0 > 0`, print one line and proceed:

```
  <n> P0 fix(es) awaiting verification — re-run /persona-test to confirm.
```

## 0.5b - the window, dangling locks, re-running specs

**Watch `agedOut` — it should be 0**: non-zero means obligations expired from the
14-day window while a locking practice was live (a real leak). `prePractice`
expired before this repo's first lock (`practiceStart`) — not an obligation. Read
past the window with `--all-ages`; `total`/`byMode` then describe the unwindowed
set:

```bash
node scripts/cross-skill.mjs list-unlocked-fixes --all-ages
```

**`danglingLocks` — a recorded lock whose test file is no longer there.**
`count: null` means the question went unasked (cloud off, unresolved repo, a
read that threw) — distinct from `0`. When `count > 0`, print the sampled rows
and act on each:

```bash
node scripts/cross-skill.mjs repoint-regression-spec --finding FINDING_UUID --test tests/dangling-regression-lock.test.mjs --description "why the old artefact went away"
```

`--delete` instead of `--test` where no test discharges the finding at all —
that is the honest outcome, not a lesser one: the finding returns to
`unlocked_fixes` and gets raised again. The command refuses a missing target
path, an unresolvable repo, and an ambiguous `(repo, finding)`. Incident
history + why each of these rules exists: `references/pre-ship-gate-queries.md`
§0.5b.

If `agedOutByMode.code > 0`, print it too — lead with the CODE split, not the
mixed `agedOut` total (a plan row can never be locked, so it is never a lost
obligation):

```
⚠ OBLIGATIONS LOST TO THE WINDOW (non-blocking)
  <agedOutByMode.code> code fix(es) aged out of the 14-day window UNLOCKED,
  after this repo started locking (<practiceStart>)
  (+ <agedOutByMode.plan> plan finding(s), which cannot be locked — not an obligation).
  Waiting is not a way to clear this gate. Read them:
    node scripts/cross-skill.mjs list-unlocked-fixes --all-ages
  Then either lock them, or write them off in status.md so the decision is on
  the record — an obligation discharged by silence is the thing this counts.
```

A plan-only `agedOut` (`agedOutByMode.code == 0`) prints nothing — that banner
would be a false alarm. Do **not** print `prePractice` as a backlog — it is
bookkeeping for findings that predate the practice, not work anybody owes.

**Re-running existing regression specs before a push** (optional gate): drive
them through the deterministic runner with the ship `run_context` so the
`regression_spec_runs` rows are tagged correctly and written without the model:

```bash
node scripts/ux-lock-run.mjs spec --specs 'tests/e2e/*.spec.js' --commit "$(git rev-parse HEAD)" --run-context ship-gate
```

Optional: `--url BASE_URL` when the specs need a non-default base URL.

A non-zero exit means a locked contract broke — treat as a `test-failure`
block reason. Cloud off → it still runs + prints; Playwright missing → exit 5
(skip the gate, don't fail the ship on a missing optional dep).

## 0.5e - the two bounds and the ceiling card

**Two bounds, and only one of them forgets**: `notYetDue` (under the 7-day
floor) is in flight — **never add it to `agedOut`, never report it as a
backlog**; mention it only if `total` is 0 and `notYetDue` is not. `agedOut`
(over the 30-day ceiling, after `practiceStart`) is a real leak. `prePractice`
is not an obligation. `--all-ages` drops both bounds; `total`/`byMode` then
describe the unwindowed set:

```bash
node scripts/cross-skill.mjs list-unremediated-acceptances --all-ages
```

If `agedOut > 0`, print it separately — split by mode, since the two halves
close by different acts (a code row needs a fix; a plan row is an obligation
only while its plan is still in flight):

```
⚠ ACCEPTANCES LOST TO THE CEILING (non-blocking)
  <agedOutByMode.code> code finding(s) passed the 30-day ceiling still unremediated,
  after this repo started recording remediations (<practiceStart>)
  (+ <agedOutByMode.plan> plan section(s) — an obligation only while that plan is
  still in flight; on a Complete plan it is a shipped design doc, write it off).
  <agedOutBySeverity.HIGH> of the <agedOut> are HIGH, across both modes.
  They will not appear above again. Read them:
    node scripts/cross-skill.mjs list-unremediated-acceptances --all-ages
  Then remediate, or close the loop with close-finding, or write them off
  (close-finding --as dismissed, reasoning in status.md) — an obligation
  discharged by silence is what this counts.
```

## 0.5e - reading a page

The payload echoes the resolved `limit` (store clamps to 200), so a short page
can be told from an exhausted one. `list-unlocked-fixes` pages the same way.
