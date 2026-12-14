---
summary: Run setup — route resolution examples, device flags in full, and the cache-bust script.
---

# Run setup — routes, devices, cache-bust

Route and device resolution are read-only; the cache-bust is **side-effecting**: after a compaction, never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

## Route resolution (Phase 0, item 2)

Examples:
- `--routes` omitted, base `https://host/app` → scans `https://host/app`
- `--routes "/"` against base `https://host/app` → scans `https://host/`
- `--routes "settings"` against base `https://host/app/` → scans `https://host/app/settings`

## Device selection (Phase 0, item 9)

Three mutually-exclusive ways to pick the viewport
(and adjacent emulation flags). Specify at most one; supplying two → fail
with usage:
- `--device <preset>` — one of `desktop`, `desktop-large`, `tablet`,
  `mobile`, `mobile-small` (canonical registry:
  [`scripts/lib/device-presets.mjs`](https://github.com/Lbstrydom/claude-engineering-skills/blob/main/scripts/lib/device-presets.mjs)).
  Sets viewport + `isMobile` + `hasTouch` flags. Unknown name → fail.
- `--devices "<p1>,<p2>,...">` — **matrix mode**. Each preset runs the full
  route crawl independently; findings are tagged with `device` and merged.
  Cost is multiplicative — be explicit, this is opt-in.
- `--viewport <W>x<H>` — legacy direct viewport (W and H in `[320, 4096]`).
  Synthesises a `custom` device record with `isMobile/hasTouch` inferred
  from width (`<768 → mobile/touch`). Kept for back-compat; prefer `--device`.
- None of the above → default device = `desktop` (1280×720). Identical to
  today's behaviour for callers passing nothing.

The selected device is applied via a single `browser_resize` call before
the first `browser_navigate` of each route (matrix mode resizes once per
device-pass). UA emulation, real touch events, and DPR scaling are NOT
provided — MCP browser drivers don't expose context-level launch options. For
full emulation, use `/persona-test --mode consistency` (code-driven Playwright).

## Cache-bust script (Phase 2)

Cache-bust script (when it runs). Both APIs (`serviceWorker`, `caches`) can
be undefined globally in non-secure contexts (HTTP-only test URLs) —
referencing them throws `ReferenceError` BEFORE optional chaining is
evaluated. Always check `typeof` first.

**Before evaluating, substitute `TARGET_ORIGIN`** with the origin of the
resolved `url`; the script removes nothing on any other origin.

```js
// browser_evaluate
(async () => {
  // The origin of `url`, own app or --force-cache-bust alike: a redirect can land on someone else's.
  const TARGET = 'TARGET_ORIGIN'; // REPLACE with new URL(url).origin before evaluating
  if (location.origin !== TARGET) return { unregistered: 0, cachesDeleted: 0, failed: [`wrong-origin ${location.origin}`] };
  let unregistered = 0, cachesDeleted = 0;
  const failed = []; // what failed: "list-sw", "sw <scope>", "list-caches", "cache <name>"
  // Count what was removed, not what was found: both calls resolve to false on failure.
  const remove = async (items, op, label) => (await Promise.all(items.map(async (item) => {
    const ok = await op(item).catch(() => false);
    if (!ok) failed.push(label(item));
    return ok;
  }))).filter(Boolean).length;
  const miss = (label) => () => { failed.push(label); return []; };
  if (typeof navigator !== 'undefined' && navigator.serviceWorker) {
    const regs = await navigator.serviceWorker.getRegistrations().catch(miss('list-sw'));
    unregistered = await remove(regs, (r) => r.unregister(), (r) => `sw ${r.scope}`);
  }
  if (typeof caches !== 'undefined') {
    const keys = await caches.keys().catch(miss('list-caches'));
    cachesDeleted = await remove(keys, (k) => caches.delete(k), (k) => `cache ${k}`);
  }
  return { unregistered, cachesDeleted, failed };
})()
```

Then `browser_navigate(url)` again to force a fresh fetch. Log result:
`[cache-bust] unregistered <n> SW, cleared <n> caches (<cacheBustMode>)`, or, when
`failed` is non-empty, the same line ending `, FAILED: <failed entries> (stale
assets may remain)` (say so in the report too), or
`[cache-bust] skipped (external host; pass --force-cache-bust to override)`.

## Cache-bust rules (Phase 2)

Service workers silently serve stale bundles, masking real deploys. The
cache-bust is **mandatory for own-app hostnames**, where clearing user state
costs nothing. **For external URLs**: do NOT cache-bust by default — clearing
`serviceWorker` + `caches` on a third-party origin can log out the operator,
remove offline data, or alter the very state being measured. Require the
explicit `--force-cache-bust` flag — and even then, warn loudly on stderr.

| Hostname class | Default behaviour |
|---|---|
| Own-app: loopback, `*.local` / `*.internal`, or a URL this app declares (`PERSONA_TEST_APP_URL`, a registered persona's `appUrl`) or the user says is theirs | Cache-bust runs unconditionally |
| External, including an undeclared `*.railway.app` / `*.vercel.app` / `*.netlify.app` host (shared hosting domains, not proof of ownership) | Skip cache-bust. `--force-cache-bust` overrides with stderr warning |
| Any driver without `evaluate` | Unreachable — click-test aborts `blocked` before this point (Phase 1) |

When it runs, execute §Cache-bust script above, navigate to the URL again, and log the result line it gives.

Record `cacheBustMode: "own-app" | "forced" | "skipped-external" | "n/a"`
in the run contract for the Phase 6 report.
