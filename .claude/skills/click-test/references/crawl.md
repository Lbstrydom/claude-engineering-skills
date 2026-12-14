---
summary: Phase 3 - device-pass contract and pass loop, per-route navigation, readiness protocol and route statuses.
---

# Phase 3 — Crawl routes

Navigation and scanning are **read-only/idempotent** (re-run after a compaction); Phase 4b clicks are **side-effecting**: never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

### Get the device-pass contract (required; do not skip)

Before any browser work, call:

```bash
node scripts/lib/device-presets.mjs prep-matrix
```

Optional flags — add at most one, matching what your `$ARGUMENTS` contained (none if neither flag was passed): `--device PRESET`, `--devices "LIST"`, `--viewport WxH`.

<!-- host-contract: input-acquisition; grammar=path+flags; empty=default -->
_This site: `path+flags` — neither device flag present means a single `desktop` pass — do not synthesise a matrix._

The CLI returns `{kind: "click-test-prep", matrixMode, totalPasses, passes[]}`,
each pass carrying `device`, `expectedFirstMcpCall` and `logLine`
(→ `references/scan-rules-detail.md` §Device prep contract for the full shape).

The LLM does NOT pick device order, dimensions, or pass count — it walks
`passes` in array order, executing each `expectedFirstMcpCall` verbatim.
Mutual-exclusion conflicts (e.g. `--device` + `--devices`) cause the CLI
to exit non-zero with the error on stderr; surface that, do not proceed.

### Device pass loop

For each `pass` in `contract.passes` (in array order):

1. Echo `pass.logLine` to stderr.
2. Call `browser_resize` with `pass.expectedFirstMcpCall.args` verbatim
   — once per device-pass, BEFORE the first navigate.
3. Tag every finding from this pass with `device: pass.device.name`.
4. Run the per-route loop below.

Cache-bust (Phase 2) runs **once at session start**, not per device-pass —
service-worker state is global to the browser context.

### Per-route loop (within a device pass)

For each route in `routes`:

1. `browser_navigate({url: new URL(route, base).href})` — never string-concat
2. **Readiness protocol** (replaces vague "stable string" wait):
   a. Wait for `load` event (most MCPs do this implicitly on navigate).
   b. Poll: ready-selector matches AND `document.querySelector('[aria-busy="true"], [role="progressbar"]')` returns null.
   c. Timeout after `--ready-timeout` ms (default 8000).
   d. If timeout fires, classify the route as `coverageStatus: "readiness-timeout"`
      and skip its scan — do NOT scan a skeleton DOM.
   e. Time it as a `navigate` step (`references/performance-measurement.md` §7); each
      Phase 4b trigger attempted is an `action` step.
3. **Route execution status** — independent of finding count. Record one of:
   - `scanned` — set only after step 4's scanner output validates. (May still have findings.)
   - `auth-required` — per `references/run-contract.md` §Auth-gated routes (the one definition)
   - `navigation-error` — `browser_navigate` threw (rendered app-level 404/500 pages
     count as `scanned` unless the tool exposes a real response status and it's 4xx/5xx)
   - `readiness-timeout` — readiness selector never matched within timeout
   - `scanner-error` — `browser_evaluate` threw or returned schema-invalid shape
   - `skipped-external-anchor` — route resolved to a different origin
4. If readiness was met and no `auth-required`, `navigation-error` or `skipped-external-anchor` status applies, run **Phase 4 — Static scan** (one pass per settled DOM state — see Reminders); then record `scanned`, or `scanner-error`
5. If `with_modals` AND the scan output validated, run **Phase 4b — Dynamic-surface scan**
6. Record findings tagged with `{device, route, coverageStatus, via}`; record per-route
   element counts and dynamic-surface counts in the run metrics (Phase 4 schema).
