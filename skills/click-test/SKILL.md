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
Usage:
  /click-test <url>                                         — scan the URL's initial render (default device: desktop)
  /click-test <url> --routes "/a,/b,/c"                     — scan multiple routes
  /click-test <url> --with-modals                           — also open + scan each modal/dropdown
  /click-test <url> --scope a11y|forms|ids|all              — focus the assertion set (default: all)
  /click-test <url> --device <preset>                       — run in a specific device preset
  /click-test <url> --devices "<p1>,<p2>,..."               — matrix mode: run in each preset, merge findings
Device presets: desktop (default) | desktop-large | tablet | mobile | mobile-small
Examples:
  /click-test http://localhost:3000
  /click-test http://localhost:3000 --with-modals --scope a11y
  /click-test https://myapp.railway.app --device mobile                            — mobile only
  /click-test https://myapp.railway.app --devices "desktop,mobile" --with-modals   — cross-device coverage
```

# Click-Test — Structural DOM Audit

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/click-test/SKILL.md` in full before continuing — the later steps still apply.

Walk every interactive element on each target route and assert the structural
HTML contract. **Not a persona test** — the mechanical sibling of
`/persona-test`; run both, their findings rarely overlap.
→ `references/scan-rules-detail.md` §click-test vs /persona-test.

---

## Phase 0 — Parse Arguments

Parse `$ARGUMENTS`:

<!-- host-contract: input-acquisition; grammar=path+flags; empty=ask-and-stop -->

**Where `$ARGUMENTS` comes from** — orchestrator-supplied input first, else
the host's verbatim invocation suffix, else the span of the user's **current**
message naming this skill or its subject. Never inferred from surrounding
conversation. This site is `path+flags`; on empty input, a URL is required — ask for it and stop. Never reuse a URL from earlier in the conversation; scanning the wrong origin is a real action against someone's site.
Full contract: `references/input-acquisition.md`.

1. **url** — first URL-shaped token (or `PERSONA_TEST_APP_URL` env). Validate
   with `new URL(value)` — reject non-URL with usage error.
2. **routes** — `--routes "/a,/b,/c"` (comma-separated). When omitted, the
   default target is **the base URL itself** (preserves any path prefix —
   `https://host/app` is scanned, not `https://host/`). When provided, each
   token is resolved as `new URL(routeToken, base).href` — supports absolute
   routes, root-relative routes (explicit `/` means origin-root), and
   path-relative routes. Empty/whitespace tokens dropped. Duplicates after
   normalisation dropped. Worked examples: `references/run-setup.md` §Route resolution.
3. **with_modals** — `--with-modals` flag (default: off)
4. **scope** — `--scope a11y|forms|ids|all` (default: `all`). Unknown value →
   fail with usage.
5. **ready_selector** — `--ready-selector "<css>"` (optional). Default:
   `[data-testid=app-ready], [data-click-test-ready=true]`. If neither
   attribute exists in the app, **pass an explicit selector** that
   uniquely identifies the loaded state — do not fall back to generic
   `main` / `#root` (those match on skeleton DOMs and produce false
   "scanned" verdicts on still-loading pages).
6. **ready_timeout_ms** — `--ready-timeout 8000` (default 8000).
7. **force_cache_bust** — `--force-cache-bust` flag (default: off, see Phase 2).
8. **max_triggers_per_route** — `--max-triggers 50` (default 50, Phase 4b only).
9. **device / viewport** — at most one of `--device <preset>`,
   `--devices "<p1>,<p2>,..."` (matrix mode, cost is multiplicative, opt-in) or
   `--viewport <W>x<H>`; supplying two → fail with usage. None → `desktop`
   (1280×720). Unknown preset name → fail. → `references/run-setup.md`
   §Device selection — read when any of these three flags was passed.

Required: `url`. If missing, output usage and STOP. Unknown flags → fail
with usage. Duplicate flags → last wins, log a stderr warning.

---

## Phase 0b — Run Contract (recorded in report)

Capture these defaults at the start of each session and include them
verbatim in the Phase 6 report so two runs against the same commit can be
compared:

| Field | Default | Override |
|---|---|---|
| Device | `desktop` (1280×720, touch=false) | `--device <preset>` / `--devices "<list>"` (matrix) / `--viewport WxH` (legacy) |
| Browser | whatever the selected driver provides (Playwright MCP = Chromium) | — |
| Locale / timezone | tool default (do NOT randomise) | — |
| Auth | none by default — public surface only | pre-authenticate the shared MCP session; see "Auth-gated routes" below |
| Network idle | wait for `load` + ready-selector or 8000ms | `--ready-timeout` |

**Auth-gated routes**: after each navigation, BEFORE running the static
scan, check:

1. **Cross-origin redirect** (OAuth / SSO): if `new URL(location.href).origin !==
   new URL(targetUrl).origin`, classify as `coverageStatus: "auth-required"`
   regardless of DOM content. Catches OAuth providers (Google, Okta, Auth0)
   that redirect to a third-party domain — never scan accessibility of those
   pages and attribute findings to the audited app.
2. **Same-origin password form**: if URL is same-origin AND DOM contains
   `[type=password]`, classify as `coverageStatus: "auth-required"`. Catches
   first-party login walls.

click-test does not log in itself. If primary surfaces need a login,
pre-authenticate the shared driver connection via `--storage-state` before
running — see [`references/auth-bootstrap.md`](references/auth-bootstrap.md).
The OVERALL verdict
becomes at most `Incomplete` (never `Clean`) when any route is
`auth-required`.
→ `references/scan-rules-detail.md` §Auth-gated routes — read when a target is login-gated.

---

<!-- sync-slot:target-adapter -->

## Phase 1 — Detect Browser Tool

Resolve the driver through the **one detection oracle** —
[`references/browser-tool-detection.md`](references/browser-tool-detection.md).
Do not restate its ladder here; click-test declares only what it needs.

**Minimum capability set**: `navigate`, `evaluate`, `click`, `keyboard`
(Escape press), `wait`, `currentUrl`. Verify each before the first scan and log
the chosen driver plus the capabilities matched.

**`evaluate` is non-negotiable and it is what excludes static drivers.** The DOM
scan *is* a `page.evaluate` call, so a fetch-and-parse driver can never serve
click-test however well it parses HTML. There is no degraded mode here: an unmet
set means abort before scanning with
`[BLOCKED] <driver> missing capability: <cap>` — never a clean empty pass, which
would report "no findings" from a page nobody scanned.

---

## Phase 2 — Pre-flight Cache-bust (own-app only by default)

Service workers silently serve stale bundles, masking real deploys. The
cache-bust is **mandatory for own-app hostnames**, where clearing user state
costs nothing. **For external URLs**: do NOT cache-bust by default — clearing
`serviceWorker` + `caches` on a third-party origin can log out the operator,
remove offline data, or alter the very state being measured. Require the
explicit `--force-cache-bust` flag — and even then, warn loudly on stderr.

| Hostname class | Default behaviour |
|---|---|
| Own-app (localhost / `*.railway.app` / `*.vercel.app` / `*.netlify.app` / `*.local`) | Cache-bust runs unconditionally |
| External | Skip cache-bust. `--force-cache-bust` overrides with stderr warning |
| Any driver without `evaluate` | Unreachable — click-test aborts `blocked` before this point (Phase 1) |

When it runs, execute the script in `references/run-setup.md` §Cache-bust script
(read it then), navigate to the URL again, and log the result line it gives.

Record `cacheBustMode: "own-app" | "forced" | "skipped-external" | "n/a"`
in the run contract for the Phase 6 report.

---

## Phase 3 — Crawl Routes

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
   - `scanned` — readiness met AND scanner output validated. (May still have findings.)
   - `auth-required` — landed on login (URL changed AND `[type=password]` present)
   - `navigation-error` — `browser_navigate` threw (rendered app-level 404/500 pages
     count as `scanned` unless the tool exposes a real response status and it's 4xx/5xx)
   - `readiness-timeout` — readiness selector never matched within timeout
   - `scanner-error` — `browser_evaluate` threw or returned schema-invalid shape
   - `skipped-external-anchor` — route resolved to a different origin
4. If state is `scanned`, run **Phase 4 — Static scan** (one pass per settled DOM state — see Reminders)
5. If `with_modals` AND state is `scanned`, run **Phase 4b — Dynamic-surface scan**
6. Record findings tagged with `{device, route, coverageStatus, via}`; record per-route
   element counts and dynamic-surface counts in the run metrics (Phase 4 schema).

---

## Phase 4 — Static Scan

`browser_evaluate` with the scanner from
[`references/dom-scanner.md`](references/dom-scanner.md). The scanner returns
a single result object — **validate before use** (a hostile or malformed
page could return anything from `browser_evaluate`):

The full result shape is in `references/scan-contract.md` — read it before
validating. `findings` is capped at 999 (more is a scanner error).

If validation fails, classify the route as `coverageStatus: "scanner-error"`
and skip its findings — never persist or report unvalidated output.

**Aggregation**: under `--devices` or `--with-modals`, merge and dedupe results
by the rules in `references/scan-contract.md` §Aggregation (they include a
matrix-mode severity downgrade for `small-touch-target`).

**Redaction**: before printing or persisting any `snippet`, run it through
the existing redactor (`scripts/lib/redact.mjs::redact` for string-typed
content; use `redactObject` if the runner ever boxes the snippet inside a
larger payload). DOM `outerHTML` can contain emails, tokens in `data-*`
attributes, hidden form values, customer content. The default scanner
already truncates to 200 chars; redaction is the second layer.

### Finding taxonomy (canonical rule registry)

13 rules, 1:1 with the `kind` enum above:

| Kind | Default severity | In `ids` | In `forms` | In `a11y` |
|---|---|---|---|---|
| `duplicate-id` | P0 | ✓ | ✓ | ✓ |
| `orphan-label` | P0 | — | ✓ | ✓ |
| `input-no-name` | P0 | — | ✓ | ✓ |
| `button-no-name` | P0 | — | — | ✓ |
| `link-no-name` | P1 | — | — | ✓ |
| `form-field-no-name` | P1 / **P3 when the form has no `action`** | ✓ | ✓ | — |
| `duplicate-aria-label` | P2 *(see note)* | — | — | ✓ |
| `aria-hidden-focusable` | P1 | — | — | ✓ |
| `empty-link` | P1 | — | — | ✓ |
| `heading-skip` | P2 | — | — | ✓ |
| `img-no-alt` | P2 | — | — | ✓ |
| `small-touch-target` | P2 | — | — | ✓ |
| `positive-tabindex` | P2 | — | — | ✓ |

`button-no-name` and `link-no-name` are separate kinds (one rule per kind)
so the severity is unambiguous in the enum. The scanner emits one or the
other based on element type — never both for the same node.

`--scope all` → keep everything. `--scope <name>` → keep rows with `✓` in
that column. Invalid scope → fail with usage.

`duplicate-aria-label` note: high false-positive rate on grid/card layouts,
so the scanner only fires it within the same `role` + parent region.
→ `references/scan-rules-detail.md` §duplicate-aria-label FP note.

---

## Phase 4b — Dynamic-surface Scan (`--with-modals` only)

Read `references/dynamic-surface-scan.md` before the first click: it holds
trigger discovery, the per-trigger click/scan/close flow, the destructive-trigger
safety classifier and `--max-triggers`. Apply the classifier to each trigger
before clicking it.

### Safety classifier — destructive-trigger filter

Skip a trigger if **any** of these match (case-insensitive, accent-folded):

- Accessible name (computed: `aria-label`, `aria-labelledby`, visible text,
  `title` — in that order) matches `/^(delete|destroy|remove|purge|reset|sign\s*out|log\s*out|cancel\s*subscription|deactivate|close\s*account|drop|truncate|wipe)/i`
- `data-destructive="true"` or `data-action` value matches the regex above
- `role="link"` with `href` pointing to a different origin or matching
  `/logout|signout|delete/i`
- Inside a form whose `action` matches the destructive regex
- `aria-disabled="true"` or `[disabled]` (don't click disabled controls)

Log each skipped trigger with reason: `skipped-destructive: <accessible-name> (matched: <pattern>)`.

**Deduplication**: two triggers are dupes when they share `(accessibleName, role, closest [role="dialog"]/section ancestor)`. Skip dupes after the first.

---

## Phase 5 — Severity Model

The authoritative severity-per-kind mapping is the Phase 4 taxonomy table.
→ `references/scan-rules-detail.md` §Severity intuition — read when a kind's
severity is disputed (incl. the `form-field-no-name` P1-vs-P3 action rule).

### Perceivability cap (2026-07-30)

`push()` runs every finding through `__isPerceivable(el)` — one call site, so all
13 kinds get it. A finding on an element that is not **rendered** in the captured
state (`display:none`, `visibility:hidden`, `opacity:0`,
`content-visibility:hidden`, `[inert]`, detached, or zero-size) is **demoted to
P3** and tagged `perceivable:false`; `declaredSeverity` preserves what the kind
would otherwise have been.

**Filter the headline on `perceivable`,** and report capped findings separately
so the count stays honest — 704 findings with 6 perceivable is a very different
report from 704 undifferentiated ones.

→ `references/scan-rules-detail.md` §Perceivability — the field incident,
the release-scope note, and the canonical predicate source.

### Touch targets are measured over activating regions

`small-touch-target` passes when any region that activates the control (its box
or a label) is ≥24×24. → `references/scan-rules-detail.md` §Touch targets — read
when a touch-target finding looks false.

---

## Phase 6 — Structured Report

Header: the Phase 0b run contract, verbatim (layout in
`references/phase6-output-sample.md`).

Then, in order:
- **FINDINGS (<total>)** — per finding `[P<n>] <kind> <subject>` then Device,
  Route, Via, Selector, Detail, Snippet (redacted).
- **ROUTE COVERAGE** — one line per route: `<route> — <coverageStatus> —
  <n> elements — <n> findings (P0:n, …)` or `skipped (<reason>)`; under
  `--devices`, grouped per `device=<name> (<WxH>)` plus a **CROSS-DEVICE**
  section (shared / desktop-only / mobile-only counts + one interpretation line).
- **DYNAMIC SURFACES** (`--with-modals`) — per device+route: triggers total,
  scanned, skipped-destructive, modal-stuck.
- **STEP TIMINGS** — the judge's output (§7).
- **OVERALL** — `<Broken | Broken+Incomplete | Has issues | Incomplete | Clean>`
  plus a one-sentence Reason.

→ `references/phase6-output-sample.md` — read before rendering, for the full sample.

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

Sort findings P0 first, then by `kind` alphabetical so similar issues group.

---

## Phase 7 — Persistence (Out of Scope for v1)

v1 does not persist findings: no `record-click-test` subcommand exists, so do
not invent one or claim a store write. The local Phase 6 report is the whole
output — print, read, fix, re-run.
→ `references/v1-scope-and-deployment.md` — read when asked why, what v2 adds,
which R3 audit concerns were deferred, or how this skill is deployed.

---

## Reminders

- **One scanner pass per settled DOM state** — per route per device, plus one per opened
  dynamic surface. Dedup in JS on `{device, route, via, kind, selector}`: a finding in both
  static + modal states is reported once, on two devices twice (responsive CSS can
  differ per viewport).

---

## Reference files

| File | Summary | Read when |
|---|---|---|
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Reading $ARGUMENTS on a host that does not substitute it, or deciding what empty input means at a site. |
| `references/browser-tool-detection.md` | The browser-driver contract — capabilities, driver table, selection order, minimum sets, degraded/blocked evidence. | Phase 1 driver selection — resolving which driver to use, or diagnosing a `blocked` result. |
| `references/performance-measurement.md` | Budgets as percentile × factor, CPU-time guards, browser step timings, a load-harness recipe. | Phase 3 step 2e and Phase 6 (STEP TIMINGS). |
| `references/auth-bootstrap.md` | Sanctioned auth-gated exploratory-testing pattern via MCP-server storageState, plus its connect-time-race escape hatch. | The target's primary surfaces need a login — pre-authenticate the shared driver connection before scanning, so `auth-required` routes are not coverage gaps. |
| `references/dom-scanner.md` | The full browser_evaluate scanner JS — every assertion's implementation, selector-stringifier helpers, severity mapping. | About to run Phase 4 or Phase 4b. |
| `references/scan-contract.md` | The Phase 4 scan-result schema to validate against, plus device-pass and per-route aggregation rules. | About to validate or merge Phase 4 scan results. |
| `references/dynamic-surface-scan.md` | Phase 4b — trigger discovery, per-trigger scan and close flow, destructive-trigger safety classifier. | `--with-modals` was passed — before the first click in Phase 4b. |
| `references/run-setup.md` | Run setup — route resolution examples, device flags in full, and the cache-bust script. | A device flag or `--routes` was passed and needs resolving, OR the Phase 2 cache-bust is about to run. |
| `references/scan-rules-detail.md` | Why the scan rules are what they are — perceivability, touch-target regions, severity intuition, FP notes, prep JSON. | A finding's severity or perceivability is disputed, a touch-target finding looks false, OR the prep contract shape is unclear. |
| `references/phase6-output-sample.md` | Full Phase 6 output sample — finding entries, single-device and matrix ROUTE COVERAGE, CROSS-DEVICE, DYNAMIC SURFACES. | About to render the Phase 6 report. |
| `references/v1-scope-and-deployment.md` | Why v1 has no persistence, the R3-deferred v2 concerns, and the maintainer deployment recipe + acceptance checks. | Asked about persistence, /ship-checked integration or v2 scope, OR deploying/syncing this skill. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | A command dies with `MODULE_NOT_FOUND` in a linked worktree AND the hydrate bootstrap file is absent. |

— end of /click-test —
