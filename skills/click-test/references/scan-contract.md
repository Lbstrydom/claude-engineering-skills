---
summary: The Phase 4 scan-result schema to validate against, plus device-pass and per-route aggregation rules.
---

# Phase 4 — scan-result contract and aggregation

## Result shape

```js
// pseudo-Zod (canonical contract — runner enforces, report consumes)
ClickTestFinding = {
  kind: enum("duplicate-id", "orphan-label", "input-no-name",
             "button-no-name", "link-no-name", "form-field-no-name",
             "duplicate-aria-label", "aria-hidden-focusable",
             "empty-link", "heading-skip", "img-no-alt",
             "small-touch-target", "positive-tabindex"),  // 13 kinds
  severity: enum("P0","P1","P2","P3"),   // EFFECTIVE severity — capped to P3 when !perceivable
  declaredSeverity: enum("P0","P1","P2","P3"),  // the kind's intrinsic severity, pre-cap
  perceivable: boolean,      // was the element RENDERED in the captured state?
  selector: string.max(500),
  snippet: string.max(200),  // outerHTML truncated; redact before persist
  detail: string.max(500),
  device: string,            // preset name ("desktop", "mobile", …) or "custom"
}
ClickTestScanResult = {
  schemaVersion: literal(1),
  routeUrl: string,                  // the final navigated URL
  device: string,                    // matches each finding's device tag
  elementsScanned: number,           // document.querySelectorAll('*').length at scan time
  interactiveElementsScanned: number, // count of button/a/input/select/textarea/[role=button|link]
  findings: ClickTestFinding[].max(999),  // reject >999 — flags scanner-error
  shadowGapCount: number,            // open shadow roots not traversed
  iframeGapCount: number,            // iframes not traversed
}
```

## Aggregation

**Device-pass aggregation** (when `--devices` produces multiple device passes):
each finding's `device` field is set by the runner from the active pass — the
scanner does not need to know. Findings dedupe by `{device, route, via, kind, selector}` —
the same duplicate-id on `mobile` AND `desktop` is reported twice (correctly:
it's two regressions that may have different fix sites if responsive CSS
hides one). The Phase 6 report's PER-DEVICE COVERAGE table surfaces which
device flagged which.

`small-touch-target` is **device-sensitive**: when both desktop and mobile
passes ran, downgrade desktop-pass `small-touch-target` findings by one
severity (P2 → P3) — the mobile pass is the authoritative read.

**Per-route aggregation** when `--with-modals` produces multiple scan results
(one static + one per opened modal): the per-route record stores the static
scan's `elementsScanned` / `interactiveElementsScanned` as the route totals
(modals are subsets, not additions). For `shadowGapCount` / `iframeGapCount`,
take the **max** observed across passes (NOT sum — each modal pass re-scans
the whole DOM, so the static gaps would be double-counted). `findings` are
unioned and deduped by `{device, route, via, kind, selector}`.
Each finding's `via` field records its origin (`static` or `modal:<accessible-name>`).

## Finding taxonomy (canonical rule registry)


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

## Validation, aggregation and redaction (Phase 4, detail)

The full result shape is in `references/scan-contract.md` — read it before
validating. `findings` is capped at 999 (more is a scanner error).

If validation fails, classify the route as `coverageStatus: "scanner-error"`
and skip its findings — never persist or report unvalidated output.

**Aggregation**: under `--devices` or `--with-modals`, merge and dedupe results
by the rules in `references/scan-contract.md` §Aggregation (they include a
matrix-mode severity downgrade for `small-touch-target`).

**Redaction**: before printing or persisting any `snippet`, run it through
the existing redactor (named in `SKILL.md` Phase 4; `redact` for string-typed
content; use `redactObject` if the runner ever boxes the snippet inside a
larger payload). DOM `outerHTML` can contain emails, tokens in `data-*`
attributes, hidden form values, customer content. The default scanner
already truncates to 200 chars; redaction is the second layer.
