---
summary: Phase 0b run contract - the defaults table recorded in every report, and the auth-required detection rules.
---

# Phase 0b — Run contract

**Read-only/idempotent** (re-run after a compaction).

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
running — see [`auth-bootstrap.md`](auth-bootstrap.md).
The OVERALL verdict
becomes at most `Incomplete` (never `Clean`) when any route is
`auth-required`.
→ `references/scan-rules-detail.md` §Auth-gated routes — read when a target is login-gated.
