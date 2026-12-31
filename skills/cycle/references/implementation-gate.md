---
summary: Step 3 - gate decision table, empty-diff guard, pause card.
---

# Step 3 — Implementation gate

The gate decision and the empty-diff guard are **read-only/idempotent** (re-run after a compaction). Implementing under `--autonomous` is **side-effecting**: never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

**Decision table (one source of truth — the bullets below elaborate).** The gate is a
pure function of three inputs: the parsed mode, whether the plan carries a §11 block
(`hasClustering`), and the `--autonomous` flag. Only `SKIP_TO_CODE` means the human
already implemented, so only it bypasses the gate (straight to Step 4 audit).
`SKIP_PLAN` skips Step 1 alone — its plan has been audited in Step 2 but not
implemented, so it meets this gate exactly like FULL. `REMEDIATE` never reaches
this step; its own remediation gate is Step R.

| Mode | `hasClustering` | `--autonomous` | Action |
|---|---|---|---|
| FULL / SKIP_PLAN (plan generated/audited, not yet implemented) | no | no | **Pause** for the human (card below) |
| FULL / SKIP_PLAN | no | **yes** | **Degenerate single-cluster autonomous** (whole plan as one unit; audit with Step 3C's `cycle-cluster-scope.mjs … --audit`, never a bare `openai-audit.mjs code PLAN --scope diff`) |
| FULL / SKIP_PLAN | yes | no | **Pause** + print cluster guidance; resume `--cluster <ID>` |
| FULL / SKIP_PLAN | yes | **yes** | **Step 3C** clustered autonomous loop |
| SKIP_TO_CODE (already implemented) | any | any | **Empty-diff guard first** (below); then **no gate** — go to Step 4 audit (per-cluster if `--cluster`, else union diff) |

- **Tests during implementation:** run tests with the project's own environment (`.venv`, a new worktree's from the main checkout, or what `detect-stack --include-env-manager` reports); never install into a global interpreter without the user's yes.
- **No §11 block + default (no `--autonomous`)** → `/cycle` **pauses here** for
  the human to implement; output the "paused at implementation gate" card below.
- **One unit is still scoped.** Write the plan's declared files to the scope file and run Step 3C's audit block. A bare
  `--scope diff` audits every uncommitted file in the folder, the plan's or not.
- **Before acting on a §11 block or `--autonomous`**, read
  `cluster-gates.md` §Implementation gate bullets. With no §11 block,
  `--autonomous` runs the whole plan as one cluster, never a silent pause. With a
  §11 block and no `--autonomous`, the pause resumes with the **required**
  `--cluster <ID>`.
- **SKIP_TO_CODE empty-implementation guard (do this BEFORE auditing).**
  `code` assumes the human already implemented — but an *approved-but-unimplemented*
  plan (e.g. resumed straight after `/audit-plan`, zero commits since) yields an
  **empty implementation diff**, and auditing nothing returns a misleading green.
  So before Step 4, compute the diff base (the plan's commit, or `--baseline-ref`,
  else the dirty-aware base `/audit-code` uses) and check that it carries out at
  least one of the plan's implementation steps.
  **POSIX shell only** (Git Bash on Windows), not PowerShell:
  ```bash
  BASE=$([ -n "$(git status --porcelain)" ] && echo HEAD || echo HEAD~1)   # or the plan commit / --baseline-ref
  { git diff "$BASE" --name-only; git ls-files --others --exclude-standard; } | sort -u
  ```
  Decide from the names; **open no file for this** (the audit reads content, with
  its own sensitive-path filter). **EMPTY** means no listed path belongs to the
  plan. A matching path alone proves nothing (an unrelated edit, a stray note), so
  **show the user the matching paths and ask whether they implement the plan**,
  whatever the flags; no answer, or a no, is EMPTY.
  If empty → **do NOT audit a no-op.** Tell the operator the plan looks
  unimplemented and offer the fork, naming the EXACT command for each side
  (adding `--autonomous` to a `code` run does nothing): (1) re-run as
  `/cycle plan <plan-file> --autonomous` (let `/cycle` implement it), or
  (2) implement manually then re-run `/cycle code <plan-file>` unchanged.
  → `orchestration-rationale.md` §Step 3 — read when the guard or the fork is questioned.

```
═══════════════════════════════════════
  /cycle paused at implementation gate
  Plan: docs/plans/<name>.md
  Resume with: /cycle code docs/plans/<name>.md
═══════════════════════════════════════
```
