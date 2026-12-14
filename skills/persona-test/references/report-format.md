---
summary: Phase 5 report fence.
---

# Phase 5 — report fence

The eligibility rules for OVERALL are in SKILL.md (Phase 5).
Rendering is **read-only/idempotent** (re-run after a compaction).

## Severity labels (Phase 4)

| Code | Label | Rule |
|---|---|---|
| **P0** | BROKEN | Primary flow fails; user cannot complete their intent |
| **P1** | DEGRADED | Flow completes but is confusing, slow, or missing clear feedback |
| **P2** | COSMETIC | Visual / layout / polish issue; flow works |
| **P3** | OBSERVATION | Not a bug — preference, suggestion, or informational note |

An `authWallUntested` run with 0 P0s means "0 P0s on the public shell", not on
the app. The eligibility cap is enforced in code too: `record-persona-session`
stores `Needs work` for a claimed `Ready for users` whose payload fails any
conjunct — including a MISSING `lifecycle`, which is unreported, not verified —
and says so in the response's `verdictCap`.

## Ordering and derivation

Sort findings P0 first, ties by confidence descending. Every field in the
COVERAGE block is rendered directly from the session work-record (Phase 3) —
never recomposed here. `Reached` is `unique(pathname)` over `visitedSurfaces`;
the step fraction is `stepCount.completed/cap`. For why `terminalReason` alone
is not enough, plus a worked Reason line: `run-loop-detail.md` §Phase 5.

If `audit_link = true` and Phase 0d candidates match the persona findings,
append an **AUDIT CORRELATIONS** section mapping each P0/P1 to a possible
root-cause audit finding. Keyword-matched — tag as "verify before assuming
causation".

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  PERSONA TEST REPORT
  Persona: <persona>
  URL: <url>
  Focus: <focus or "exploratory">
  Device: <preset_name> <WxH> (touch=<bool>, resolved-from=<description|explicit|fallback>)
  Driver: <browser_driver> (<browser_status>) — <N> steps — <duration>
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

FINDINGS
────────────────────────────────────────────────────
  [P<n>] <title> (confidence: <n>)
     Element:  <selector>
     Observed: <what happened>
     Fix:      <specific recommendation>
  ...

COVERAGE (relative to this persona's own session — not an inventory scan)
────────────────────────────────────────────────────
  Reached:        /  →  /cellar  →  /cellar/add   (3 unique screens, 9/12 steps)
  Loop ended:     <terminalReason>
  Focus:          <declaredFocus>
  Origin:         <originPolicyResult>
  Auth:           <authState>
  Lifecycle:      <verified | partial (unchecked: <step ids>) | not-applicable>

  Not a surface-complete scan — for that, run /nav-audit or /click-test.

STEP TIMINGS: <overall> — from judge-step-timings (§7)

OVERALL: <Ready for users | Needs work | Blocked>
  Reason: <one sentence>
```
