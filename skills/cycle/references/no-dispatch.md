---
summary: No-dispatch fallback — delegating a step inline, and the four invariants that survive it.
---

# No-dispatch fallback — delegating inline

> **Pass the delegated skill its arguments explicitly** — the plan path, the
> sub-command, the flags. `/cycle` already holds those values, so this is
> orchestrator-supplied input (rule 0 of `references/input-acquisition.md`),
> not inference — omitting them deadlocks an inline cycle
> (→ `references/orchestration-rationale.md` §No-dispatch — read when the reason is questioned).
>
> **Four invariants survive the fallback, and a run that breaks one is not a
> `/cycle` run:**
>
> 1. **Step order** — the sequence in `SKILL.md` is unchanged; inlining is a change of
>    mechanism, never of order.
> 2. **The Step 3 pause** — a default (non-`--autonomous`) cycle still stops at
>    the implementation gate. Inlining must not silently turn a paused cycle
>    into an autonomous one.
> 3. **Skip flags** — `--no-persona`, `--no-uxlock`, `--no-ship` are honoured
>    identically.
> 4. **Blocked propagation** — a `[BLOCKED]`, `AUDIT_NOT_RUN` or non-converged
>    result from an inlined skill reaches the Step 8 summary. It must not be
>    swallowed by the skill that ran inline.
>
> **What inlining is NOT**: it is not a subagent and gets no fresh context, so
> a long inlined skill consumes the parent conversation's budget. Say which
> steps ran inline in the Step 8 summary, so a reader can tell a dispatched run
> from an inlined one rather than assuming.
