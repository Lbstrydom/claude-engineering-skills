# Plan: visual-audit — fix the six wine-cellar-app upstream reports (determinism, gate output, provenance, reach, pinning)

- **Date**: 2026-12-06
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend
- **Stack**: js-ts · **Target domain**: `visual-audit` (single; no cross-domain work)

## 1. Context

wine-cellar-app filed six `/visual-audit` reports (2026-11-23 .. 2026-12-05). On 2026-12-05 an optional wine
check flipped between two runs of an identical tree, so the CI gate is currently unreliable. Louis asked for every
report to be fixed fully. Two PRs: **PR1** (determinism + gate output) lands first because every later finding is
untrustworthy while the capture is not repeatable; **PR2** (provenance, reach, pinning) is stacked on it.

| Report | Class | PR |
|---|---|---|
| `1f91afb9` capture sampled before styles settle | MEDIUM | 1 |
| `65edfb56` `--gate` prints first 40 sorted, not the blockers | MEDIUM | 1 |
| `50ad0f9a` tokened colour on non-interactive node gates as `theme_unmapped_token` | MEDIUM | 2 |
| `380d6064` + `c8a81b23` (duplicates) no way to reach interaction-opened surfaces | MEDIUM | 2 |
| `32e707f2` CI hydrate from unpinned main | LOW | 2 |

## 2. Design

### 2.1 Settled capture (`1f91afb9`) — extract.mjs
The existing settle (`load` state, freeze CSS after flip, `document.fonts.ready`) misses late-rendered content and
late-injected stylesheets: `waitForFunction(childElementCount>0)` is satisfied by the first static child, so a
surface whose body renders after an async fetch is sampled partially, and a sheet injected after `load` is not
waited on. Both read as a different node set / UA-default colours on a loaded runner.

- `settleCapture(page, {settleMs})`: bounded `networkidle`, every `link[rel~=stylesheet]` loaded or errored,
  `document.fonts.ready`, two `requestAnimationFrame`s, then poll a **style fingerprint** (element count + per
  element tag + colour/background/border/opacity/size over the surface subtrees and `html`/`body`) until two
  consecutive samples are equal.
- After the style read, the fingerprint is read AGAIN; a mismatch means the page moved under the capture.
- A state that never settles, or whose post-read fingerprint differs, is **excluded and recorded in
  `missingStates`** (`unverified`), exactly like a failed theme apply — never a finding source. Under `--gate`
  `missingStates` is already exit 2.
- Fingerprint/compare logic is a pure module `capture-settle.mjs` (testable without a browser); the in-page
  sampler is its only browser half.
- Proof: a fixture with late JS-rendered content + a late-injected delayed stylesheet is captured 3x; the
  normalised evidence must be identical and carry the styled values (positive control: the pre-fix code fails it).
  An always-mutating fixture must land in `missingStates`.

### 2.2 Gate prints every blocker (`65edfb56`) — render.mjs, visual-audit.mjs
`renderHuman` takes `blockers` (the post-scope, post-baseline findings that failed the novelty check) and prints
ALL of them, regardless of severity or the 40-line cap, in a `BLOCKING` section before the advisory list (which
skips what was already printed). `buildJson` carries `blockingFindings` with each `divergenceKey`.

### 2.3 Declarations for every judged node (`50ad0f9a`) — extract.mjs
`collectDeclarations` ran only inside the interactive pseudo-state loop. Declarations are now collected for every
contracted node whose colour properties the parity tier judges, in a separate CDP pass that does not depend on
interactivity; the interactive budget keeps bounding only the pseudo-state forcing. A node whose provenance could
not be collected (CDP failure) is marked `provenance:'unavailable'` and `theme_unmapped_token` is **not** emitted
for it (unverified, surfaced as a warning), never a false literal.

### 2.4 Declared `reach` steps (`380d6064`, `c8a81b23`) — schema.mjs, extract.mjs, docs
`SurfaceSchema.reach`: ordered steps `{click}`, `{type, text}`, `{press}`, `{waitFor}`, `{goto}` (same-origin path
only), all selectors strict strings. Run per device x theme **after** the settle and **before** that surface is
captured. A failing step, or a surface still empty afterwards, makes the surface unverifiable — never clean.
Scope firewall preserved: steps reach a surface, the checks stay computed-style only. Docs example and schema
key sets stay in lock-step (`visual-contract-doc:gate`).

### 2.5 Attributable + pinnable bundle (`32e707f2`) — visual-audit.mjs, docs
First log line prints the bundle identity (`visual-audit bundle <sha>`; from the sync receipt / `git rev-parse` when
available, else `unknown`). `ci-gate-and-verify.md` documents hydrating a pinned ref (`ref:` on checkout) and the
pinned release tag convention; the hydrate step itself is the consumer's (wine pins on its side).

## 6. Risks
- Fingerprint cost on very large surfaces: capped by `nodeBudget`, bounded by `settleMs`.
- `reach` steps are the first interaction in the extractor: bounded by timeout, same-origin `goto` only.

## 7. Acceptance
- Repeat-run equality test green; always-mutating page is `unverified`.
- Gate with >40 findings prints every blocker; JSON carries `blockingFindings`.
- Tokened non-interactive node does not gate; fixture covers it.
- `reach` schema validates, a click-opened surface is captured, a failing step is `unverified`.
- Empirical run against wine-cellar-app in a quiet lease slot before ship.
