---
summary: Every click-test argument in full - URL, routes, scope, ready selector, device flags, and usage examples.
---

# Arguments

**Read-only/idempotent** (re-run after a compaction).

## Usage examples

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

## Parsing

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
