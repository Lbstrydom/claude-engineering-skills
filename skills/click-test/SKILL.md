---
name: click-test
description: |
  Structural DOM audit of a live app — walk every interactive element and
  assert semantic-HTML contracts (duplicate IDs, orphan labels, inputs without
  names, ARIA misuse, heading hierarchy, missing alt text, undersized touch
  targets). Complements /persona-test: persona-test catches narrative UX issues
  a real user would hit; click-test catches structural issues that hide in
  JS-rendered surfaces and silently break assistive tech, form submissions, or
  React reconciliation. Drives a browser via the shared driver contract; optional
  --with-modals opens each modal/dropdown and rescans; device presets and
  matrix mode cover responsive breakpoints.
  Triggers on: "click test", "click-test", "structural audit", "DOM audit",
  "accessibility audit", "duplicate ID check", "walk every element",
  "audit the DOM", "structural QA", "/click-test".
  Full command syntax: see the Usage section in this skill.
---

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
  /click-test <url> [--routes "/a,/b"] [--with-modals] [--scope a11y|forms|ids|all]
                    [--device <preset> | --devices "<p1>,<p2>" | --viewport WxH]
```

Full flags and examples: `references/arguments.md`.

# Click-Test — Structural DOM Audit

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/click-test/SKILL.md` in full before continuing — the later steps still apply.

Walk every interactive element and assert the structural HTML contract (the mechanical sibling of `/persona-test`).

---

## Phase 0 — Parse Arguments

Parse `$ARGUMENTS`:

<!-- host-contract: input-acquisition; grammar=path+flags; empty=ask-and-stop -->

**Where `$ARGUMENTS` comes from** — orchestrator-supplied input first, else
the host's verbatim invocation suffix, else the span of the user's **current**
message naming this skill or its subject. Never inferred from surrounding
conversation. This site is `path+flags`; on empty input, a URL is required — ask for it and stop. Never reuse a URL from earlier in the conversation; scanning the wrong origin is a real action against someone's site.
Full contract: `references/input-acquisition.md`.

Arguments: `url` (first URL-shaped token or `PERSONA_TEST_APP_URL`, validated with `new URL`), `--routes`, `--with-modals`, `--scope`, `--ready-selector`, `--ready-timeout` (8000), `--force-cache-bust`, `--max-triggers` (50), and at most ONE of `--device`/`--devices`/`--viewport`.
**Before parsing, read `references/arguments.md`** (route resolution, ready-selector rule, device presets).

Required: `url`. If missing, output usage and STOP. Unknown flags → fail
with usage. Duplicate flags → last wins, log a stderr warning.

---

## Phase 0b — Run Contract (recorded in report)

**Before the first navigation, read `references/run-contract.md`** — record the run-contract table verbatim in the Phase 6 report.
**Auth gate (every navigation, BEFORE the scan):** a cross-origin redirect, or a same-origin page with `[type=password]`, is `coverageStatus: "auth-required"` — never scan it, never log in (`references/auth-bootstrap.md`). The OVERALL verdict is then at most `Incomplete`, never `Clean`.

---

<!-- sync-slot:target-adapter -->

## Phase 1 — Detect Browser Tool

Resolve the driver via **the one oracle**, `references/browser-tool-detection.md` (read it).

**Minimum capability set**: `navigate`, `evaluate`, `click`, `keyboard`
(Escape press), `wait`, `currentUrl`. Verify each before the first scan and log
the chosen driver plus the capabilities matched.

**`evaluate` is non-negotiable** (static drivers cannot serve this skill). No degraded mode: an unmet set means abort before scanning with `[BLOCKED] <driver> missing capability: <cap>` — never a clean empty pass.

---

## Phase 2 — Pre-flight Cache-bust (own-app only by default)

Stale service workers mask real deploys. **Own-app hosts** (localhost, `*.railway.app`, `*.vercel.app`, `*.netlify.app`, `*.local`) → cache-bust unconditionally. **External hosts → do NOT** (it can log the operator out or destroy state) unless `--force-cache-bust`, with a loud warning.
**Read `references/run-setup.md` §Cache-bust script** before running it, then re-navigate and record `cacheBustMode: "own-app" | "forced" | "skipped-external" | "n/a"`.

---

## Phase 3 — Crawl Routes

**Before Phase 3, read `references/crawl.md`** — the device-pass contract (`device-presets.mjs prep-matrix`, walked in array order, never re-ordered) and the per-route readiness protocol.
A route whose readiness selector never matches is `readiness-timeout`: **never scan a skeleton DOM**. Status per route: `scanned` · `auth-required` · `navigation-error` · `readiness-timeout` · `scanner-error` · `skipped-external-anchor`.

---

## Phase 4 — Static Scan

`browser_evaluate` with the scanner from
[`references/dom-scanner.md`](references/dom-scanner.md). The scanner returns
a single result object — **validate before use** (a hostile or malformed
page could return anything from `browser_evaluate`):

**Read `references/scan-contract.md` before validating** (shape, aggregation incl. the matrix-mode `small-touch-target` downgrade). `findings` is capped at 999. Invalid → `coverageStatus: "scanner-error"`, skip its findings — never persist or report unvalidated output.
**Redact every `snippet`** (`scripts/lib/redact.mjs::redact`) before printing or persisting — DOM `outerHTML` can carry emails, tokens and customer content.

**Before filtering by `--scope`, read `references/scan-contract.md` §Finding taxonomy** (13 kinds, default severities, scope columns). Invalid scope → fail with usage.

---

## Phase 4b — Dynamic-surface Scan (`--with-modals` only)

Read `references/dynamic-surface-scan.md` before the first click: it holds
trigger discovery, the per-trigger click/scan/close flow, the destructive-trigger
safety classifier and `--max-triggers`. Apply the classifier to each trigger
before clicking it.

Read `references/dynamic-surface-scan.md` before the first click. **Never click a destructive trigger**: apply its safety classifier to every trigger first (delete/remove/reset/sign-out/cancel-subscription-class names, `data-destructive`, cross-origin or logout links, disabled controls) and log each skip with its reason.

---

## Phase 5 — Severity Model

The authoritative severity-per-kind mapping is the Phase 4 taxonomy table.
→ `references/scan-rules-detail.md` §Severity intuition — read when a kind's
severity is disputed (incl. the `form-field-no-name` P1-vs-P3 action rule).

**Perceivability:** every finding passes `__isPerceivable`; a non-rendered element is demoted to P3 with `perceivable:false` (`declaredSeverity` keeps the original). **Filter the headline on `perceivable`** and report capped findings separately. `small-touch-target` passes when any activating region is ≥24×24. → `references/scan-rules-detail.md`.

---

## Phase 6 — Structured Report

**Read `references/phase6-output-sample.md` before rendering.** Order: run contract (verbatim), FINDINGS (P0 first, then `kind`; snippets redacted), ROUTE COVERAGE per route, DYNAMIC SURFACES (`--with-modals`), STEP TIMINGS, OVERALL with a one-sentence reason.

```
OVERALL VERDICT RULES (deterministic precedence — first match wins):
  Coverage condition (referenced below):
    "covered"     = every route coverageStatus="scanned" AND
                    shadowGapCount == 0 AND iframeGapCount == 0 AND
                    no dynamic-scan failure
                    (failure = modal-stuck/budget-exceeded OR trigger-stale > 25% of triggers)
    "gaps"        = NOT covered

  1. Broken+Incomplete → any P0 finding AND gaps
  2. Has issues+Incomplete → any P1/P2 finding (no P0) AND gaps
  3. Broken             → any P0 finding AND covered
  4. Has issues         → any P1/P2 finding (no P0) AND covered
  5. Incomplete         → zero findings AND gaps
  6. Clean              → zero findings AND covered
```

---

## Phase 7 — Persistence (none in v1)

No `record-click-test` subcommand exists: the local Phase 6 report is the whole output; never claim a store write (`references/v1-scope-and-deployment.md`). One scanner pass per settled DOM state, deduped on `{device, route, via, kind, selector}`.

---

## Reference files

| File | Summary | Read when |
|---|---|---|
| `references/arguments.md` | Every click-test argument in full - URL, routes, scope, ready selector, device flags, and usage examples. | Phase 0 (mandatory). |
| `references/run-contract.md` | Phase 0b run contract - the defaults table recorded in every report, and the auth-required detection rules. | Phase 0b (mandatory). |
| `references/crawl.md` | Phase 3 - device-pass contract and pass loop, per-route navigation, readiness protocol and route statuses. | Phase 3 (mandatory). |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Unsubstituted or empty input. |
| `references/browser-tool-detection.md` | The browser-driver contract — capabilities, driver table, selection order, minimum sets, degraded/blocked evidence. | Phase 1. |
| `references/performance-measurement.md` | Budgets as percentile × factor, CPU-time guards, browser step timings, a load-harness recipe. | STEP TIMINGS. |
| `references/auth-bootstrap.md` | Sanctioned auth-gated exploratory-testing pattern via MCP-server storageState, plus its connect-time-race escape hatch. | Login-gated target. |
| `references/dom-scanner.md` | The full browser_evaluate scanner JS — every assertion's implementation, selector-stringifier helpers, severity mapping. | Phase 4 / 4b. |
| `references/scan-contract.md` | The Phase 4 scan-result schema to validate against, plus device-pass and per-route aggregation rules. | Phase 4 results, `--scope`. |
| `references/dynamic-surface-scan.md` | Phase 4b — trigger discovery, per-trigger scan and close flow, destructive-trigger safety classifier. | `--with-modals` (mandatory). |
| `references/run-setup.md` | Run setup — route resolution examples, device flags in full, and the cache-bust script. | Device flag, `--routes`, or Phase 2 cache-bust. |
| `references/scan-rules-detail.md` | Why the scan rules are what they are — perceivability, touch-target regions, severity intuition, FP notes, prep JSON. | Disputed severity or perceivability. |
| `references/phase6-output-sample.md` | Full Phase 6 output sample — finding entries, single-device and matrix ROUTE COVERAGE, CROSS-DEVICE, DYNAMIC SURFACES. | Phase 6 (mandatory). |
| `references/v1-scope-and-deployment.md` | Why v1 has no persistence, the R3-deferred v2 concerns, and the maintainer deployment recipe + acceptance checks. | Persistence, v2 or deployment. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` in a worktree and no hydrate bootstrap. |

— end of /click-test —
