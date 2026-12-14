---
summary: Steps 7-8 - ship handoff card and summary template.
---

# Ship handoff and summary

Step 7's push and PR (`--ship` only) are **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. The handoff card and Step 8 are **read-only/idempotent**.

Note skipped steps and why in the summary; warn at the top on any non-success.

## Step 7 — Ship (unless --no-ship)

> **`/ship-checked` cannot actually be invoked from here — by design, every time.**
> Its frontmatter carries `disable-model-invocation: true`, which refuses
> ANY programmatic call, even from inside `/cycle`'s own
> orchestration; `--autonomous` does NOT authorize shipping (`orchestration-rationale.md` §Step 7).
>
> **Without `--ship`, nothing is pushed or published**: no `git push`, `gh pr create` or side session, whatever a
> brief or plan step says; commits stay local. **With `--ship`**: push the branch, open ONE PR, never merge, then `node scripts/ci-merge.mjs --pr <n> --wait-only` into the done report (`ci-wait.md`).
>
> So Step 7 always ends in a **blocked handoff** (after the push + PR when `--ship`), never "Invoke it."
> Show this card and stop — name the plan path so the human never has to go
> hunting for it (a bare run with no argument is a second manual step, not
> a resume command):
>
> ```
> ═══════════════════════════════════════
>   /cycle blocked at Step 7 (ship)
>   /ship-checked requires explicit user invocation — it cannot be called
>   programmatically, even from /cycle's own orchestration.
>   Resume with: /ship-checked docs/plans/<name>.md
> ═══════════════════════════════════════
> ```

## Step 8 — Cycle Summary

```
═══════════════════════════════════════
  /cycle complete — <PLAN-NAME>
  Plan:        docs/plans/<name>.md
  Audit-plan:  3 rounds, APPROVE
  Clusters:    A in-cluster H:0 (2 deferred→C); B in-cluster H:0 (autonomous)  ← only if hasClustering
  Audit-code:  4 rounds, CONVERGED, H:0 M:1 L:2                 ← classic path (no §11)
  Final review: APPROVE (<provider> / <model>) over union diff ← only if hasClustering
  Persona:    0 P0, 1 P1 (deferred)
  UX-lock:    2 specs generated
  Ship:       BLOCKED — run: /ship-checked docs/plans/<name>.md
  Total time: 18m
  Total cost: ~$1.40
═══════════════════════════════════════
```

The `Audit-code:` line carries the round's coverage suffix as written, including an `UNMEASURED:` wave when a limit was reached.

**The `Ship:` line is BLOCKED unless the user already ran `/ship-checked` themselves in
this same turn** — Step 7 can never invoke it (see Step 7's note), so
"commit abc1234 pushed to main" is only correct after the human has actually
typed `/ship-checked docs/plans/<name>.md` and it completed. Never print a commit sha
here on the assumption that Step 7 "ran" — it didn't.

If any step was skipped, note why. If any step exited non-success,
surface as a warning at the top. For clustered runs, show the per-cluster
gate result and the preflight outcome.
