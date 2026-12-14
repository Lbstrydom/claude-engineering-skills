---
summary: Steps 1-5.5: docs and status.
---

# Documentation sync: Steps 1-5.5

Read before Step 1. Step 1.5 is in `claims-check.md`; Steps 5 and 5.8 are in `plan-path-steps.md`.

## Step 1 — Assess What Changed

**Effect: read-only/idempotent** — re-run after a compaction.

Before updating docs, understand the current state:

1. `git status` — modified, added, untracked files
2. `git diff --stat` — change summary
3. `git diff` on key changed files — what was actually done
4. `git log -5 --oneline` — recent commit style and context

Build a mental model of: what features/fixes were implemented, which
files were created vs modified, which area was affected, whether new
patterns were established.

## Step 2 — Update status.md

**Effect: side-effecting** — after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

Drain any consumer-verification notes a PRIOR ship left (Step 6.8 writes one
instead of force-pushing a status.md-only commit). This is how such a note ever
reaches git without a second push:

Run the `pending-note read` command in SKILL.md Step 2.

It prints EVERY pending note, oldest first, each under an HTML comment naming
its file — there can be more than one, because a ship does not happen after
every note. Prepend them, in that order, as a single
`### Consumer Verification (previous ship)` subsection above the new entry —
see `status-md-format.md`. **Do not delete them yet**: until the entry is
committed, a note file is the only durable copy. After Step 6.3's commit
holds the entry, delete exactly the notes you prepended, with the
`pending-note clear --notes …` line the read printed for you. Pass those names verbatim: a note that arrived between the read and the
clear must survive to the next drain, which is why `clear` refuses to delete
everything it happens to find. (Where the notes live and why:
`flow-rationale.md` §Step 2 — read when a note seems missing.)

Write the session log entry. **If the status-entries marker named in SKILL.md Step 2 exists, the
entry is a NEW file in that directory** (`<YYYY-MM-DD>-<HHMMSS>-<slug>.md`, UTC; `status.md`
takes no new entry). Otherwise add it at the TOP of `status.md` (create the
standard header if absent), newest first. Template, rules and optional sections
(UX, Persona, Regression Lock, Plan Verify, Consumer Verification):
`status-md-format.md`.

### Step 2b — Backlog snapshot line (one command, advisory)

**Effect: read-only/idempotent** — re-run after a compaction.

Include a **`Backlog:`** line in the entry, so the standing queues are trended
in the log instead of being rediscovered every few weeks:

```bash
node scripts/backlog-snapshot.mjs
```

Paste its single stdout line into the entry. It reads every queue itself, at one
instant, read-only, and **writes nothing** — you insert the line as part of the
entry you are already authoring. Never let a script write `status.md`.

A queue it could not read renders **`unmeasured`**, never `0`. The command always
exits 0; it is a nudge, never a gate. (Incident: `flow-rationale.md`
§Step 2b.)

## Step 3 — Update CLAUDE.md (if needed)

**Effect: read-only/idempotent** — re-run after a compaction. A repeated edit is a no-op.

Review whether the current session introduced anything that should be
captured:

- [ ] New route files or API endpoints? → Backend Structure
- [ ] New frontend modules? → Frontend Structure
- [ ] New service patterns? → document the pattern
- [ ] New env vars? → Environment Variables table
- [ ] New conventions or rules? → Do / Do NOT sections
- [ ] New test files or patterns? → Testing section

Also check for outdated info — file structure descriptions, code
examples, config values.

**If changes needed**: edit CLAUDE.md, keeping existing style.
**If no changes needed**: skip — do not make cosmetic edits.

## Step 4 — Verify AGENTS.md ↔ CLAUDE.md alignment (do NOT mirror)

**Effect: read-only/idempotent** — re-run after a compaction.

**`AGENTS.md` is the canonical shared context** (every agent — Claude Code,
Copilot, Cursor, Codex, Windsurf — reads it). **`CLAUDE.md` is a thin addendum**
that `@./AGENTS.md`-imports it and holds only Claude-Code-only notes. They are
**not** byte-mirrors.

- **Do not copy `CLAUDE.md` over `AGENTS.md`** — a thin CLAUDE.md would overwrite
  and destroy the canonical file.
- Put **shared** content in `AGENTS.md`; **Claude-only** notes in `CLAUDE.md`.
- Then run **the context-drift check in SKILL.md Step 4** — it enforces the topology (CLAUDE.md
  `@`-imports AGENTS.md, stays ≤ the line cap, only allowlisted Claude-only
  headings, no shared-section drift). Fix any findings by moving shared content
  to AGENTS.md — **never** by mirroring.
- If a repo is still in the legacy full-mirror state (CLAUDE.md == AGENTS.md),
  migrate it with **`/ai-context-management migrate`** (flips to AGENTS.md-canonical
  + thin CLAUDE.md); do not hand-resolve.

## Step 5.5 — removed: no plan archive step

**Effect: read-only/idempotent** — re-run after a compaction.

A completed plan stays in `docs/plans/` as `Status: Complete`; never move it
(`flow-rationale.md` §Step 5.5).
