---
summary: Consistency runner and report.
---

# Consistency mode — runner steps and report fence

Companion to `consistency-mode.md` (grammar, contradiction kinds, exit codes).

Running the runner (Step C2) is **side-effecting** (drives the app, writes
the session ledger): never re-run or skip on inference; if this session's own output
does not show it completed, stop and report. Reading the exit code and rendering
the report are **read-only/idempotent** (re-run after a compaction).

Authoritative spec: [consistency-contract.md](https://github.com/Lbstrydom/claude-engineering-skills/blob/main/docs/reference/consistency-contract.md).
Full grammar, manifest schema, canary schema and flow details: [consistency-mode.md](consistency-mode.md).

## Exit-code follow-ups (Step C3)

- `0` — report success; surface contradictions count + any pending candidates.
- `2` — surface the failureReason from the ledger; investigate manifest drift or attribute regression before running again.
- `3` — surface failureReason; the rig itself needs fixing.
- `4` — surface stderr; disk full / permission issue, distinct from rig findings.
- `5` — suggest `npx playwright install chromium`; the runner emits this hint to stderr too.
- `6` — an APP regression, NOT a rig issue. Surface the failing step + selector from the ledger.

## What the runner does (SKILL.md Step C2)

Use this mode to detect cross-step UI/state contradictions (the engine says
"infeasible" but a CTA says "Reorganise") against a registered canary journey.

The runner:
1. Resolves `surfaces.json` from `.persona-test/` → `<repo-root>/` → `src/` (first match wins).
2. Loads `.persona-test/canaries/<name>.json` and validates against `CanaryDefinitionSchema`.
3. Drives Playwright through `canary.journeySteps[]` deterministically (no LLM in the loop).
4. Captures `{surfaceClaims, networkClaims}` synchronously per step via `scripts/lib/ux-lock/capture.mjs`.
5. Diffs DOM vs network ground truth via `scripts/lib/persona-test/consistency.mjs`.
6. Emits candidate `regression_specs` rows for P1+ contradictions (fingerprint-upserted).
7. Verifies the canary's `expectedContradictions` and decides the exit code.

The runner resolves the manifest + canary, drives `canary.journeySteps[]` with
no LLM in the loop, diffs DOM vs network ground truth, and checks
`expectedContradictions`.

## Report fence (Step C4)

Render the `CONSISTENCY MODE REPORT` fence (Canary, URL, Verdict, Exit,
counts; FINDINGS sorted P0 first, tie-break by surfaceId; OVERALL). On a
`broken` verdict, lead with the `⚠ RIG BROKEN` callout.

Render this fence to stdout:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  CONSISTENCY MODE REPORT
  Canary: <name>
  URL: <url>
  Verdict: <healthy | broken | partial | fatal | app-error>
  Exit: <code>
  Contradictions: <n>   Candidates emitted: <n>   Warnings: <n>
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

FINDINGS
────────────────────────────────────────────────────
  [<severity>] <kind> at <surfaceId>.<engineField>
     DOM:      <value>   (data-freshness="<freshness>")
     Engine:   <value>
     Selector: <selector>
     Detail:   <one-line>
  ...

OVERALL: <one-line verdict>
```

Sort findings by severity (P0 first), tie-break by surfaceId. If the canary
verdict is `broken`, lead with a one-line callout above the report:

```
⚠ RIG BROKEN — canary expected min:N contradictions, found M.
  Manifest drift or attribute regression suspected — fix before next run.
```

### Step C5 — Skip the persona debrief

Consistency mode does NOT produce a Phase 5b debrief. The exit code + the
findings fence is the entire report — rig output, not persona perception.
