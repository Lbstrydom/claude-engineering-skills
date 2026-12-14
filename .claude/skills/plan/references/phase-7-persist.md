---
summary: Phases 6.5 to 7.5 - Mermaid validation, the plan file header, Depends on, and the upsert-plan call.
---

# Phases 6.5 to 7.5 — validate and persist

Phase 6.5 validation is **read-only/idempotent** (re-run it after a compaction). Saving the plan file and `upsert-plan` in Phase 7
(a store write that also dispatches arm-eval capture) are **side-effecting**: never re-run or skip on inference; if this
session's own output does not show it completed, stop and report the observed state. Phase 7.5 has no action of its own.

## Phase 6.5 — Validate diagrams (optional, graceful)

If the plan contains a ` ```mermaid ` block AND the Mermaid MCP is available
this session, validate each block before persisting — a syntax error otherwise
renders as a red error box in GitHub.

**The tool is `mcp__mermaid__generate_mermaid_diagram`**, from the `mermaid`
server, where the repo registers it. Pass the block as
`mermaid` and `outputType: "mermaid"` — that echoes the source back instead of
rendering an image, so validation costs nothing. Invalid syntax comes back as an
MCP error carrying the parser's line and column; that error IS the validation.
(Tool-name history: `authoring-rationale.md` §Phase 6.5 — read when the tool seems unavailable.)

- **MCP available** → validate each block; fix any reported syntax error
  in place before Phase 7.
- **MCP not available** → **skip and proceed, never fail.** The Mermaid MCP
  is an optional convenience, never an install dependency — Mermaid
  renders natively in GitHub and VS Code preview, so an unvalidated block
  still works for the reader. Say once, in one line, that it was not validated.

**This does not replace `plans:lint`, and neither replaces the other** (two
blind spots → `authoring-rationale.md` §Phase 6.5 — read when one looks redundant).

## Phase 7 — Persist the Plan

Save to `docs/plans/<descriptive-name>.md`. Create `docs/plans/` if
needed. Metadata header:

```markdown
# Plan: <Feature Name>
- **Date**: <today's date>
- **Status**: Draft | Approved | In Progress | Complete | Superseded
- **Author**: Claude + <user>
- **Scope**: backend | frontend | full-stack   ← from Phase 0
```

**If this plan must not ship before another plan lands**, say so as a
structured line, not only in prose (→ `authoring-rationale.md`
§Phase 7 `Depends on:` — read when tempted to leave it as prose):

```markdown
- **Depends on**: docs/plans/<other-plan>.md — <why, e.g. "wait for Cluster F to land first">
```

One line per dependency; `/cycle` Step 0.5 reads it back with
`node scripts/check-plan-status.mjs --check-deps <this-plan>` — a nudge, never a gate.

Register in the cross-skill store so audit-plan/audit-code + ux-lock can link:

Include the user's ORIGINAL task description as `taskText` in the SAME payload
— that is what arm-eval scores the arms on. **Write the
payload to a file with the Write tool, then pipe it via `--stdin`** — never
inline it into a shell single-quoted string (an apostrophe in the task text
corrupts the call; → `authoring-rationale.md` §Phase 7 payload — read when asked why).

1. Write `.claude/tmp/upsert-plan.json` with the Write tool:
   ```json
   {
     "path": "docs/plans/*.md",
     "skill": "plan",
     "status": "draft",
     "taskText": "the user's original task description, verbatim"
   }
   ```
2. Pipe it in:
   ```bash
   cat .claude/tmp/upsert-plan.json | node scripts/cross-skill.mjs upsert-plan --stdin
   ```

Update status as implementation progresses.

### Phase 7.5 — Arm-eval capture (AUTOMATIC — no action)

`upsert-plan` fires arm-eval capture itself — never run `arm-eval-maybe-capture`
too (→ `authoring-rationale.md` §Phase 7.5 — read when asked how capture works).
