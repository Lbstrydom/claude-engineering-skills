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
   triple), skip with `coverageStatus: "trigger-stale"`. Re-run the Safety
   classifier on the element as it is now: an earlier click can change its
   target, and `destructiveReason` is the fresh result, not discovery's.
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
   "trigger opened nothing", skip steps 5-6 and still do step 7's URL check.
5. Re-run the scanner — tag findings with `via: "modal:<accessible-name>"`
6. Close: `Escape` key → if the dialog is still open (or the trigger is still
   `aria-expanded="true"`), click `[aria-label="Close"]`
   inside it, only after that control passes the Safety classifier too. **Never
   click by coordinates**: whatever sits there was never classified.
7. **Verify closed AND URL unchanged** — if URL changed, treat as
   navigation side-effect: re-navigate to the route's URL **then re-run
   the Phase 3 readiness protocol** (don't assume the page is ready
   immediately after navigation). Resume the trigger loop only once
   readiness is met. A surface still **open** (rendered and visible, or `aria-expanded="true"`; a
   closed `<dialog>` stays in the DOM) after both close attempts is handled the same
   way (re-navigate); if it opens again on the fresh load,
   log `coverageStatus: "modal-stuck"` for this route and stop the
   dynamic scan for that route.
8. Continue to next trigger until **`--max-triggers`** (default 50) reached.
   Excess triggers logged as `skipped: budget-exceeded`.

### Safety classifier

Skip a trigger if **any** of these match (case-insensitive, accent-folded). Check
the element **and every `a`, `button` or `[role="button"]` ancestor**: a
click on a child activates its parents.

- Accessible name (computed: `aria-label`, `aria-labelledby`, visible text,
  `title` — in that order) matches `/^(delete|destroy|remove|purge|reset|sign\s*out|log\s*out|cancel\s*subscription|deactivate|close\s*account|drop|truncate|wipe)/i`
- `data-destructive="true"` or `data-action` value matches the regex above
- `role="link"` with `href` pointing to a different origin
- An `href`, a `formaction` or the control's form `action` (`el.form`, which also
  covers a `form="id"` attribute) matches, **anywhere
  in the URL**, tested after `decodeURIComponent` is applied until the text stops
  changing, at most 3 times (undecodable, or still changing after 3 → skip the
  trigger; `%2564elete` is `delete` to a server that decodes twice)
  (so `/accounts/123/delete` counts, whatever the button is called):
  `/(delete|destroy|remove|purge|reset|sign[-_+\s]*out|log[-_+\s]*out|unsubscribe|cancel|deactivate|close[-_+\s]*account|drop|truncate|wipe)/i`
- Its form has `method` or `_method` of `delete`
- `aria-disabled="true"` or `[disabled]` (don't click disabled controls)

Log each skipped trigger with reason: `skipped-destructive: <accessible-name> (matched: <pattern>)`.

**Deduplication**: two triggers are dupes when they share `(accessibleName, role, closest [role="dialog"]/section ancestor)`. Skip dupes after the first.
