# Plan: Model-per-phase in the /fleet coordinator tooling: launch contract plus fail-closed self-checks
- **Date**: 2026-12-05
- **Status**: Approved
- **Author**: Claude + Louis
- **Scope**: skill prose only (stack `js-ts`; no code symbols added)
- **Target domain(s)**: `skills-content`
- **Source**: /brainstorm (OpenAI + Gemini, debate round) on 2026-12-05; every decision below is Louis's.

Neighbourhood: no function, class or constant is added (prose in `skills/fleet/**` only), so the architectural-memory
consultation does not apply (doc-only exemption).

## 1. Problem

Louis's rule (since 2026-11-13): Opus 5.5 for coordinators and for analysis or writing a plan; Sonnet 5.5 medium for
`/audit-plan`, `/audit-code`, final gates, implementation and landing. On 2026-12-05 every worker in CES, WCA, STO and AIO ran
Opus through implementation and audits. The app's `start_session` makes `model` optional and inherits the coordinator's Opus;
no coordinator passed it, though the recipe sat in a memory note. Prose-only rules decayed.

## 2. Decisions (settled by the brainstorm)

1. Control at **launch**. Gates after the work (`/audit-code`, ship-commit, AI-Models trailers) only DETECT; the spend is done.
2. A live mid-session switch is fragile unless implementation is blocked until the switch is verified.
3. The app's `start_session` schema cannot be changed by us (residual; feature request drafted for the user, sent nowhere).

## 3. Change (smallest honest version)

| # | File | Change |
|---|---|---|
| 1 | `skills/fleet/references/model-per-phase.md` (new) | The launch contract, worker self-check, pass check, residual, draft feature request |
| 2 | `references/chip-preamble.md` | A `MODEL` line (self-check, fail closed) and a plan-chip handoff that ends the turn after the draft |
| 3 | `references/coordinator-playbook.md` §12 | State `model`/`effort` at launch; check linked children each pass |
| 4 | `references/coordination.md` rule 16 | Reworded to launch-time contract |
| 5 | `skills/fleet/SKILL.md` | Reference-index row only |

Not changed: `skills/cycle/SKILL.md` Step 3 (40966 chars, ratcheted; the chip-preamble `MODEL` line covers `/cycle` chips, and a
chip is the only caller of the autonomous path). `skills:size:gate` stays clean: net-neutral trims offset each addition.

## 3a. Round-1 audit rulings (GPT)

- H1 (parameters/effort): valid. The reference names `model`/`effort` as the `start_session` fields; the coordinator reads both
  back with `get_session` (the start result is not the check).
- H2 (trustworthy fields, failed reads): valid. The self-check reads `model` and `effort` fresh via `get_session` "self"; an
  unreadable, stale or mismatched read fails closed; a host without `get_session` says "unverified".
- H3 (plan-to-audit handoff): valid. Same session, one verified switch, coordinator replies "go"; the draft is in the session.
- M1 (no executable check): valid, deferred: prose a model follows, no code to test; the next plan chip's first live use is the
  check and the pass check records how many children were read.
- M2 (title overclaims): valid. Retitled; the residual (optional `model`) stays stated.

Round 2: H4 (switch operation) valid in part: `set_session_model` is named, the coordinator invokes it; the missing fallback
(host cannot switch -> fresh Sonnet chip from a hand-over note) is added. M3 (unbounded pass reads) valid: live children only.
Stop at 2 rounds: the remaining character is implementation detail.

Code audit round 1 (7 findings, all valid): checks widened from "Opus" to "not Sonnet at medium"; triggers now include final
gates and landing; hosts without `get_session` resume on the coordinator's written confirmation; the plan-chip handoff is marked
the one exception to PHASE LENGTH; the `<model>` placeholder removed.

## 4. Acceptance criteria

- Every claim of enforcement says "contract plus fail-closed self-checks, not the app", and names the residual.
- A request to switch is stated NOT to be confirmation of one; implementation resumes only on a fresh self-read showing Sonnet.
- The plan chip ends its turn after the draft, before `/audit-plan`.
- `npm run skills:regenerate`, `skills:check` and `skills:size:gate` are clean.

## 5. Risks

- A coordinator can still forget the contract: the pass check (§3 of the new reference) detects, it does not prevent.
- `get_session` may be absent on a host: the self-check then says the model unverified rather than claiming Sonnet.
