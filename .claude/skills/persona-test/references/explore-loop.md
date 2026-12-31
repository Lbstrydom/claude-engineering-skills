---
summary: Phases 2-3 exploration detail.
---

# Exploration loop (Phases 2 and 3)

Phase 2 is **read-only/idempotent** (re-run after a compaction). Every Act step
in Phase 3 is **side-effecting** (it acts on the live app): never re-run or skip
on inference; if this session's own output does not show it completed, stop and
report. The safety policy and verdict gates are in SKILL.md.

**Files this run makes.** Save screenshots under `.audit/persona-shots/` (git-ignored), never the project root: pass that
path as the screenshot's file name. Before the report, delete what this run left elsewhere (root `*.png`,
`.playwright-mcp/`), and only what it made.

## Phase 2 — Build the Persona's Mental Model

Before driving, articulate the persona's profile in 5 dimensions:

| Dimension | Prompt |
|---|---|
| **Background** | Age range, tech comfort, relevant domain knowledge, attitudes |
| **Intent** | What are they trying to accomplish? What success looks like to them |
| **First actions** | The 3 things they'd naturally try within 30 seconds of landing |
| **Patience budget** | Low (phone, distracted) / Medium (desktop, curious) / High (research mode) |
| **Abandonment threshold** | What would make them close the tab / uninstall |

If `audit_link = true` and Phase 0d returned candidates, append the
**Known Code Fragilities** list (silently sharpens Reflect — do not leak
to the persona's "voice").

## Phase 3 — each step (8–12 steps)

1. **Plan** — one sentence: "This persona would next try X because Y."
2. **Act** — take the action (click, type, navigate), timed in-page — navigation → ready, action → settled
   (`references/performance-measurement.md` §7; run `step-timing-ready` before step 1); screenshot immediately after.
3. **Reflect** — answer:
   - Did the observed state match the expectation? (Yes / No / Partial)
   - Does anything visible suggest a P0–P3 finding? (cite the element)
   - What does this persona try next?
4. **Record** — append to the session work-record below. This is not
   optional bookkeeping: Phase 5's COVERAGE block renders **only** from this
   record, never composed fresh at report time (`references/verification-discipline.md`
   §7's reciprocal warning).

## Stateful mission checklist

→ `references/run-loop-detail.md` §Phase 3 — the incident behind this.

For a stateful mission, verify each of these six steps, by screenshot, and
record which you could not:

| Step id | Verify |
|---|---|
| `initial-state` | The state before acting — the queue/list/count as it stands |
| `selected-identity` | The immutable identity of what was selected (id, name, row) — note it before acting |
| `post-boundary-state` | After a rerender or a navigation boundary, the SAME identity is still the one in play |
| `command-outcome` | The command's own outcome — the success state, not just the absence of an error |
| `return-to-origin` | Back at the origin screen, it reflects the change |
| `retained-history` | History/progress survives: completed items stay visible as completed, counts agree |

## Session work-record (append-only)

| Field | Definition |
|---|---|
| `visitedSurfaces` | ordered list of `{path, action}`, appended after each Act step. Identity = normalized pathname (query/hash stripped, redirect followed to final URL); the list is a **chronological transition log**, not a deduped set — a reload is a repeat entry, not a new reach. Phase 5's "N screens" figure is `unique(pathname)` over this list, computed at render time |
| `stepCount` | `{completed, cap}` — `cap` is this loop's configured budget (8–12, or an explicit override); `completed` is the number of Act steps actually executed |
| `declaredFocus` | the `--focus` argument verbatim, or the literal string `"none — exploratory"` |
| `originPolicyResult` | one of `same-origin-only` (default; nothing cross-origin attempted) / `cross-origin-attempted-and-blocked` (the persona tried; the safety policy refused) / `n/a` |
| `terminalReason` | **exhaustive, closed enum** — set once, when the loop stops: `goal-reached` / `step-budget-exhausted` / `abandonment-threshold-hit` / `auth-wall-blocked` / `tool-error` / `safety-refusal` |
| `authState` | `n/a-no-auth-encountered` / `authenticated-via-bootstrap` / `auth-wall-untested` (the last aligns with `authWallUntested`) |
| `lifecycle` | `{status, unchecked}` from the stateful mission checklist — `verified` / `partial` (+ the unchecked step ids) / `not-applicable` |

## Other special cases

- **Page-load timeout** — retry once with viewport reset; if it still times out,
  emit P1 "Slow initial load (>15s)" and continue.
- **Visible JS errors / console errors** — P1 or higher with the exact error text.

You are the persona — every click and judgement is from their perspective. Be
specific: "button looks bad" is useless; "CTA [7] has no hover state on mobile
390px" is actionable. The verdict matters — it drives whether the user ships or
fixes.

## Login wall — branch detail

1. **No bootstrap configured** — the run did **not** cover the app's primary
   authenticated surfaces, and the report must say so even when it finds 0 P0s
   there.
2. **Configured, and this looks like the connect-time race** (short-lived
   token, session has been running a while, a `storageState` file exists on
   disk) — a rig problem, not signal about the product. Attempt the escape
   hatch in `references/auth-bootstrap.md` (re-seed, then inject the refreshed
   `storageState` via `browser_evaluate` and reload). If it clears the login
   wall, continue normally — do **not** emit a finding for the recovery; the
   report's Auth coverage line may note the mid-session refresh as context.
3. **The escape hatch fails after a fresh re-seed** (or the app's session is
   HttpOnly-cookie-based and unrecoverable in-session) — a genuine setup
   regression (`references/auth-bootstrap.md`).
