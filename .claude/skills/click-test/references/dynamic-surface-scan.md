---
summary: Phase 4b — trigger discovery, per-trigger scan and close flow, destructive-trigger safety classifier.
---

# Phase 4b — Dynamic-surface Scan (`--with-modals` only)

Trigger discovery is read-only; each click is **side-effecting**: after a compaction, never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

Modals mount duplicate IDs only while open, which the static scan cannot see
(→ `references/scan-rules-detail.md` §Why `--with-modals` exists).

### Trigger discovery (one evaluate per route, before clicking)

```js
// browser_evaluate — returns DiscoveredTrigger[]
// DiscoveredTrigger = { idx, selector, role, accessibleName, regionKey,
//                       destructiveReason: string|null, disabled: bool,
//                       href: string|null, formAction: string|null }
```

The runner stores this array, then iterates by `idx`. Before each click:

1. `browser_evaluate` re-queries by the stored `selector` — if it returns
   null or a different element (compared by `idx → selector → accessibleName`
   triple), skip with `coverageStatus: "trigger-stale"`.
2. If `destructiveReason` is non-null → skip with that reason.
3. If `disabled === true` → skip with `"disabled"`.
4. Otherwise proceed to click.

The trigger candidate set: `[aria-haspopup="true"], [data-modal-trigger],
button[aria-controls], [role="combobox"]`.

### Per-trigger flow

1. **Safety classifier** — skip if the trigger is destructive (see below)
2. **URL snapshot** — record `currentUrl` before click
3. `browser_click(<trigger>)`
4. Wait for modal mount: poll for `[role="dialog"]`, `<dialog[open]>`, or
   `aria-expanded="true"` on the trigger, up to 1000ms. Timeout → log
   "trigger opened nothing" and skip.
5. Re-run the scanner — tag findings with `via: "modal:<accessible-name>"`
6. Close: `Escape` key → if dialog still mounted, click `[aria-label="Close"]`
   inside it → if still mounted, click outside the dialog at `(8, 8)`.
7. **Verify closed AND URL unchanged** — if URL changed, treat as
   navigation side-effect: re-navigate to the route's URL **then re-run
   the Phase 3 readiness protocol** (don't assume the page is ready
   immediately after navigation). Resume the trigger loop only once
   readiness is met. If dialog still mounted after all 3 close attempts,
   log `coverageStatus: "modal-stuck"` for this route and stop the
   dynamic scan for that route.
8. Continue to next trigger until **`--max-triggers`** (default 50) reached.
   Excess triggers logged as `skipped: budget-exceeded`.

### Safety classifier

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
