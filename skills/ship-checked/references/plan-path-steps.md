---
summary: Steps 5 and 5.8: plan and overlap.
---

# Steps 5 and 5.8 - both apply only when a plan path was passed to the skill

## Step 5 - update the plan

**Effect: side-effecting** (edits the plan): after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

**Resuming after a blocked `/cycle --autonomous` run?** Treat the plan path as
required, not optional — `/cycle`'s Step 7 handoff card names it explicitly
(`/ship-checked docs/plans/<name>.md`) for exactly this reason: a bare run here
skips this step entirely, and the plan's `Status:`/Implementation Log never
picks up what the autonomous run did.

1. **Read the plan**
2. **Compare against git diff** — which planned items were implemented?
3. **Update plan metadata**: `Status: Draft` → `In Progress` → `Complete`
4. **Mark completed items** in the file-level table
5. **Add implementation log entry** at the bottom:

```markdown
## Implementation Log

### <Today's Date>
- Completed: <what was built>
- Remaining: <what is left>
- Deviations: <any changes from the original plan and why>
```

6. **Flag deviations** — if implementation diverged, note what changed and why.

## Step 5.8 - pre-push staleness check

**Effect:** the checks are read-only/idempotent; an approved rebase is **side-effecting**.

A different PR may have merged to the default branch first, touching files this
run also touched — which surfaces later as `mergeable: CONFLICTING` and can read
like a CI flake. Catch it here (→ `references/flow-rationale.md` §Step 5.8 —
read when a PR shows CONFLICTING or no CI run):

```bash
DEFAULT_BRANCH=$(gh repo view --json defaultBranchRef -q .defaultBranchRef.name 2>/dev/null || echo main)
git fetch origin "$DEFAULT_BRANCH"
BASE=$(git merge-base HEAD "origin/$DEFAULT_BRANCH")
git diff --name-only "$BASE" "origin/$DEFAULT_BRANCH"   # touched upstream since this branch's base
```

Intersect that list with the plan's declared scope — §7's File-Level Plan,
plus §7b/§11 `Files:` bullets when present (reuse the paths Step 5 already
read from the plan). An empty intersection: proceed silently, nothing to
report.

A non-empty intersection is a pause, not a stop: name the overlapping files and
upstream commit(s), and let the operator pick rebase now (preferred, as below)
or push and resolve on GitHub — say which. After a rebase or merge that
resolved real overlap, re-run the full suite: zero conflict markers prove nothing.
