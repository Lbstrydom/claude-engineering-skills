---
summary: A plan's living record — the five sections, their field rules, and the bar that a fresh session resumes from the file.
---

# The living record

Every plan `/plan` writes carries these five `## ` sections, directly under the metadata
header, and they are kept current during implementation. The bar: **a fresh session with no
history can resume from the plan file alone** (an expired sign-in, a lost worktree, a
hand-over must not need a re-brief).

| Section | What goes in it |
|---|---|
| `## Progress` | Checkboxes, each done one stamped `(YYYY-MM-DD HH:MM)`. Ends with `**Stopping point**:` — what is done, what remains. Update it at every stopping point, never in arrears. |
| `## Surprises & Discoveries` | Anything that contradicted the plan, each with an evidence snippet: the command and its output, or a pinned `file:line`. |
| `## Decision Log` | `D1 — the choice. Rejected: the alternative and why.` Record the decision when made, including ones taken mid-implementation. |
| `## Outcomes & Retrospective` | What shipped, what was measured, what the plan got wrong. One entry per stopping point. |
| `## Idempotence and Recovery` | Which steps are safe to re-run, how to undo each, and the exact commands that resume the work. |

Keep the headings exactly as written: `plan-record.mjs` matches them by name.

```bash
node scripts/plan-record.mjs scaffold --plan docs/plans/my-plan.md   # adds only the missing headings
node scripts/plan-record.mjs check    --plan docs/plans/my-plan.md   # exit 1 lists what is missing
node scripts/plan-record.mjs resume   --plan docs/plans/my-plan.md   # done/open items, stopping point, baseline
```

`/cycle --autonomous` writes the stopping point in one fixed form so `resume` can read it:

```text
**Stopping point**: Cluster A gate-clear at 1a2b3c4d; next: Cluster B
```
