---
summary: Model per phase — launch contract, worker self-check, pass check, and the app residual.
---

# Model per phase

The rule (the user's, since 2026-11-13): **the strong role is for coordinators and for analysis or writing a plan. The worker
role, at medium effort, is for `/audit-plan`, `/audit-code`, final gates, implementation and landing.** On 2026-12-05 every worker in four repos
ran Opus through implementation and audits, because the app's `start_session` makes `model` optional and inherits the
coordinator's Opus, and the recipe sat only in a memory note. Prose that nothing forces decays.

**This is enforced by contract plus fail-closed self-checks, not by the app.** The app cannot be made to require `model`
(residual, below). Control sits at LAUNCH; the gates that run after the work (`/audit-code`, ship-commit, the AI-Models trailer)
only DETECT, because the spend has already happened.

## 0. Roles and fallback

A rule names a role. This table is the one place with exact ids, as today's examples:

| Role | Means | Today |
|---|---|---|
| strong (coordinate, analyse, plan) | the newest Opus the host offers | `claude-opus-5-6` |
| worker (audit, implement, land) | the newest Sonnet the host offers, medium effort | `claude-sonnet-5-6` |

If the host does not offer the model, take the closest one it does offer, say which one and why once, and carry on.
In VS Code Copilot, Opus 5.6 arrived 2026-12-21, needs a Pro+ plan or higher and is off by default in most
organisations, so its absence from the picker is normal.

## 1. Launch contract (coordinator)

Every `start_session` call states `model` AND `effort` explicitly. **Omission is a defect, even when it would have inherited the
right model**: an omitted field is a decision nobody made. The ROLE picks the model:

| Work | `model` | `effort` |
|---|---|---|
| implementation, audit, land | worker | `medium` |
| plan (analysis, writing a plan) | strong | `medium` |

- A **plan chip** is briefed to END ITS TURN after the plan draft, BEFORE `/audit-plan`, and send the coordinator "plan drafted:
  PLAN_PATH". The coordinator switches it ONCE (`set_session_model` to the worker model; a session cannot switch itself),
  reads `model` and `effort` back with `get_session` (the start result is not the check), then replies "go" to the SAME session, which
  already holds the draft. Where the host cannot switch a session, launch a fresh worker-model chip from a hand-over note instead
  (`handover-winddown.md`); never let the strong-model chip implement. Switch once: a switch re-reads the conversation uncached.
- A **card started later** (`own_initiative`, a `proposal_id`) carries the same rule: put the model and effort in the card. If the
  card cannot carry them, switch the session the moment it starts, before it does any work, and read it back.
- A `/cycle --autonomous` chip is a plan chip until the handoff, then an implementation chip.

## 2. Worker self-check (chip)

Before the FIRST of: writing implementation code, running `/audit-plan`, `/audit-code` or a final gate, or landing (cherry-pick,
merge), the worker reads its own model
(`get_session` with `session_id "self"`: fields `model` and `effort`; a fresh read each time, never one remembered from earlier).

- The worker model at `medium`: proceed. Where the host does not offer it, proceed on the closest offered model and say so once (§0).
- The strong model past planning while the worker model is on offer (the user's cost rule), another model while the worker model
  is on offer, the wrong effort, or the read fails: **fail closed.** Stop, message the parent coordinator ("on the strong model,
  past planning; switch me to the worker model at medium"), end the turn, and write no implementation. A message asking for the switch is NOT
  confirmation of it. Resume only when a fresh `get_session` self-read shows the worker model at `medium` (or, with no `get_session`, the coordinator's written confirmation).
- A plan chip is the one legitimate strong-model reader: it may stay on it until it ends its turn after the draft.
- A host with no `get_session` (VS Code, `hosts.md`): the read cannot succeed, so ask the coordinator to confirm the launch
  settings in writing and state them as unverified; never claim a model you did not read. The coordinator's written confirmation is the resume condition.

## 3. Coordinator-pass check (detects drift, does not prevent it)

Each pass, `list_sessions` with `linked: true`, then `get_session` each child that is past planning and still live (implementing,
auditing, landing, or idle with an unmerged branch); skip done, merged and archived children, so the reads stay bounded. Flag any not on the worker model at `medium`, or its stated fallback (an unreadable one too), and switch it, or ask it to hold. Say in the pass
note how many children were read; "none flagged" with zero read is not a result.

## 4. Residual: the app's optional `model`

Nothing stops a coordinator forgetting §1 except this contract and §3. A draft feature request the user may send; it is not sent
by any session:

> `start_session`: please make `model` required, or add per-role defaults (for example a `role` of plan / implement / audit
> that maps to a configured model and effort). Today an omitted `model` silently inherits the coordinator's, so a rule that
> workers run a cheaper model than coordinators fails by default and only a human-written convention holds it. A required
> field, or a role default, makes the cheaper choice the one that needs no memory.

## When this session cannot start sessions: propose or queue

A coordinator that is driven over Remote Control, or whose current turn was started by a peer's message or an automated event rather
than by the user, cannot start a session: the app refuses the call. Do not retry it and do not work around it from a shell. Record
the work where the user will see it instead: a proposal card (`start_session` with `initiation: own_initiative`, which the app
allows on such a turn), or `fleet propose` when no card can be shown. The user starts it on their next turn; a brief that was
queued launches on one "start them".
