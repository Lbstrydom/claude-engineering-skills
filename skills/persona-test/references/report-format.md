---
summary: The Phase 5 report fence — header, FINDINGS, COVERAGE, STEP TIMINGS and OVERALL layout.
---

# Phase 5 — report fence

The eligibility rules for OVERALL are in SKILL.md (Phase 5).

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
