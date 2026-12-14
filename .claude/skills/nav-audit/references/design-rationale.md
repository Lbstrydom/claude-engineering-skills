---
summary: Why nav-audit keeps a static engine beside --verify, and which existing mechanisms already serve coverage honesty.
---

# Design rationale

## Why a static engine at all

Static analysis cannot model arbitrary data-driven nav (`data-view="${x}"`,
`switchView(el.dataset.view)`) — `--verify` is where the authority lives. The
static engine is kept for what live can't do: the pre-deploy gate + completeness
(orphans/unreachable a live crawl never clicks into). Its unit of analysis is the whole
navigation graph — all entry points × all destinations — and it answers: *is
the information architecture coherent — is what's offered what's needed, and
is it sequenced right?* A finding here (e.g. "two nav models coexist") is
literally invisible to a journey test; a journey finding ("this form is dense")
is invisible to a structural map.

It is **static / code-derived, not browser-driven** — for completeness (the
code contains every entry point and destination, including the rarely-hit ones
where orphans and redundancy hide), determinism, and near-zero cost. The static
graph is a set of **hypotheses, not truth** (~80% recall); `--verify` (v1.1)
raises confidence against the live app.

## Coverage honesty, and what is deliberately not (yet) here

- **Coverage honesty, and what is deliberately not (yet) here**
  (`references/verification-discipline.md` §7): two existing mechanisms are
  already instances of the kernel's obligations — the `coverage-gap` finding
  kind above (a surface the model can't confirm is reachable is *reported*,
  not silently dropped) and the `authLiveness` degradation table (a run
  without a live auth sentinel degrades authoritative `misplaced`/`missing`
  verdicts to `unverified`, "rather than asserting a scorecard for the wrong
  surface"). A full per-run subject-line and per-edge taxonomy-classified
  rendering is **deferred, by name**: nav-audit's structured output is
  rendered by `scripts/nav-audit.mjs`, not composed from this file, so
  closing that gap is a code change outside this doc's own scope.

## The three modes in full

1. **static-only** (`/nav-audit`, no URL) — route/destination **inventory** + the
   pre-deploy **CI drift-gate** on declared-intent edges. Runs on a PR with no
   URL. **Low confidence on data-driven nav** (the persona scorecard
   shows `?` and the audit says "run --verify"); honest by design.
2. **live-verified** (`/nav-audit --verify <url>`) — drives the live app across
   viewports and **authoritatively attributes each destination to its nav layer**,
   resolving the scorecard to `pass` / `misplaced` / `missing`. This is the
   trustworthy mode for dynamic/server-rendered nav. It ALSO runs the
   layer-attribution finding classes (competing-models, over-exposure/redundancy,
   sequencing) over the **live** evidence and emits them as **Live findings**
   (`source:'live'`) — so the system-level findings fire on data-driven apps the
   static taxonomy can't model (v1.3 #4). Findings are state-scoped: a destination
   in `primary@mobile` and `secondary@desktop` is responsive duplication, NOT
   over-exposure. To surface destinations hidden behind collapsed menus, a bounded
   **activation pass** opens hamburgers / collapsed sub-tab rows and re-snapshots
   (single-level, navigation-guarded, ≤8 per viewport; disable with `--no-activate`).
3. **contract-backed live** (a committed `nav-contract.json` + `--verify`) — the
   full IA audit: per-persona offered-vs-needed verdicts grounded in live DOM
   evidence. `--bootstrap --from-url <url>` drafts the contract's `navLayers` from
   the live app so you edit a smart baseline instead of a blank page.

Static analysis cannot model arbitrary data-driven nav — `--verify` is where the
authority lives; the static engine is kept for the pre-deploy gate + completeness
(orphans/unreachable a live crawl never clicks into), and its graph is a set of
**hypotheses, not truth** (~80% recall). → `references/design-rationale.md` §Why a
static engine at all — read when asked why static analysis is kept beside `--verify`.
