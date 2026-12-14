---
summary: Steps 6.0-6.3: stage, commit, push.
---

# Stage, commit, push: Steps 6.0-6.3

Read before Step 6.

### 6.0 Sync manifest — no action (source repo)

**Effect: read-only/idempotent** — re-run after a compaction.

**Do not `git add` `scripts/.sync-manifest.json` in the source repo** — it is
gitignored Category A (timestamp + HEAD sha). Consumers track their **own**
manifest. → `flow-rationale.md` §Step 6.0 — read when the manifest
shows up as a change.

### 6.1 Stage

**Effect: read-only/idempotent** — re-run after a compaction.

Stage relevant files by name (be specific):

```bash
git add scripts/lib/*.mjs tests/*.test.mjs   # your changed source files
git add status.md                    # or the new docs/status/entries/<file>.md
git add CLAUDE.md AGENTS.md          # only if modified
git add docs/plans/*.md              # only if plan was updated
# NOTE: do NOT `git add scripts/.sync-manifest.json` in the source repo — it's
# gitignored here (Category A; regenerated every sync). Consumers track their own.
# NOTE: do NOT `git add dashboard/index.html` — it and dashboard/telemetry.html
# are gitignored (Category A; rebuilt by Step 0.5d, never committed).
```

**Do not stage**: `.env`, credentials, `node_modules/`, temp/generated files — a staged secret stays in history after a revert.

If untracked files look unintentional (temp, OS files), skip silently.
Include all source, docs, tests, and config.

### 6.2 Commit message + provenance values

**Effect: read-only/idempotent** — re-run after a compaction.

Follow project convention:

```
<type>: <concise description>

<optional body with WHY if significant>
```

Types: `feat`, `fix`, `refactor`, `docs`, `style`, `test`, `chore`.
Keep first line under 72 chars. Body explains WHY, not WHAT.

**Pass the message as a file or on stdin** (not `-m`, no shell interpolation).
**Prefer stdin** — `--message-file -` (use `-`, not `/dev/stdin`). The file
route is `.claude/tmp/ship-commit-msg-<epoch>.txt`, deleted once the commit
lands; never your session scratchpad dir — `--message-file` refuses any path
outside `repoRoot`. Why: `commit-provenance-deep-dive.md`.

Leave out any `AI-*` lines — the helper is their only writer and rejects
them (`reserved-trailer`).

Decide the provenance values (full convention: `docs/reference/commit-provenance.md`):
- `--models` — comma list of models that participated this session
  (e.g. `claude` alone; `claude,gemini,gpt` when the audit loop ran).
- `--gate` — four values. The first two are **verified** (the helper queries the
  run's `audit_runs` row); the last two are **declared**.
  - `passed` — fresh evidence, the store says the run converged, **and the
    committed tree IS the audited tree**.
  - `converged` — the same evidence and the same store verdict, but the
    **committed tree DIFFERS from the audited tree**. This is the
    audited-then-remediated ship: the audit ran, its findings were accepted and
    **fixed**, so the tree moved *because of the gate*. Not a bypass, and it must
    not be labelled as one.
  - `waived` — a declared disposition with no verified verdict: shipped past a
    gate via `--ignore-p0`/`--no-tests`/etc., OR verification unavailable (cloud
    off / run not found / run did not converge).
  - `not-run` — no fresh evidence at all (docs-only ships).

`passed` and `converged` clear the identical store bar and are mutually
exclusive halves of one comparison — asking for one on the wrong tree state
points at the other, and `--no-tests` always caps the verdict downward
(`waived` or `not-run`), never up. `passed` is rare **by design** (Steps 2-5
write status.md/CLAUDE.md between audit and commit, so even a clean audit
usually lands on `converged`) — do not hand-write evidence or reorder a ship
to chase it. `--no-run-id --gate not-run` disclaims a marker inherited from
an unrelated prior audit. Full rationale for each value, `--no-run-id`, and
the freshness rule: `commit-provenance-deep-dive.md`.

### 6.3 Commit and push

**Effect: side-effecting** — after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. Commit, push and merge are all side effects.

**The invocation IS the user's approval.** Proceed directly — no
confirmation prompts.

**Both of these are now REQUIRED, and `ship-commit` refuses without them.** POSIX shell only (Git Bash on Windows).

```bash
# Capture the worktree identity ONCE, at the start of the ship (Step 0 if you
# ran one), and pass that exact pair to every ship-commit invocation in the run.
SHIP_HEAD=$(git rev-parse HEAD)
SHIP_BRANCH=$(git symbolic-ref --quiet --short HEAD)   # empty ⇒ detached
EPOCH=$(date +%s)
MODELS="claude-opus-5-5,gpt-6.1-terra"   # the models that actually did the work this ship
GATE=not-run                     # passed | converged | waived | not-run — see AI-Gate above

DEST=main                        # the branch this change targets
node scripts/ship-commit.mjs --message-file ".claude/tmp/ship-commit-msg-$EPOCH.txt" --skill ship-checked --models "$MODELS" --gate "$GATE" --expect-head "$SHIP_HEAD" --expect-branch "$SHIP_BRANCH" --path "path/to/your-file" --path "path/to/your-test" --path status.md &&   # your files; the status entry ships WITH them
  SHIP_COMMIT=$(git rev-parse HEAD) && [ "$(git rev-parse "$SHIP_COMMIT^")" = "$SHIP_HEAD" ] &&   # still ours
  git fetch -q origin "$DEST" &&
  node scripts/budget-crossing-gate.mjs --base "origin/$DEST" --head "$SHIP_COMMIT" --text-file .claude/tmp/pr-body.md &&   # 0.5j: BLOCKS
  git push origin "$SHIP_COMMIT:refs/heads/${SHIP_BRANCH:?detached HEAD: set SHIP_BRANCH to the destination branch first}"   # push exactly what the gate read
```

The chain is the order: **commit, budget gate (0.5j), push**. A non-zero gate
leaves the commit local and unpushed. The `--path` list must name the status
entry file (`status.md`, or the new `docs/status/entries/` file). Run the
`pending-note clear` line from Step 2 (`docs-sync.md`) only after
`git show "$SHIP_COMMIT":status.md` (or the entry file) shows the drained notes.

Identity is a precondition, not a warning: a concurrent session can move HEAD
between your first command and your commit. **On a detached HEAD** pass
`--expect-detached` instead of `--expect-branch` — a head with no ref
disposition is `incomplete-expectation` → exit 2. You may omit both flags
only when a FRESH audit ran this session; `pre-bundle-evidence` means pass them
explicitly. Full rationale: `commit-provenance-deep-dive.md`.

**Shared working tree — `--path` is MANDATORY, not conditional.** `ship-commit`
refuses an unscoped commit outright: it cannot know whose staged entries the
index holds, so it requires you to declare what you are shipping. There is no
override flag, deliberately. Add one `--path <file>` per file you
are shipping.

It commits those paths only and leaves every other index entry staged. Do
**not** fall back to a bare `git commit -- <paths>` — it drops the `AI-*`
provenance trailers, which is exactly what this helper exists to prevent.

**A directory is refused, not expanded** — pass each file, including for a
deleted directory (`commit-provenance-deep-dive.md` §Step 6.3 scoping
detail — read when a `--path` refusal surprises you).

On `post-commit-drift` it exits 1 and prints a recovery command: **do not push.**

Exit contract: `0` = committed (trailers appended). `2` = input rejected —
fix exactly what the `AGENT FIX:` stderr lines say and re-invoke (max 2
retries, then report). `1` = operational failure — report it; do not
loop. **Fallback (stale consumer sync only)**: if the helper script does
not exist on disk, fall back to `git commit -F <message-file>` and print
one line: `provenance trailers skipped (helper unavailable — re-run npm
run sync)`.

If push fails (behind remote, etc.), inform the user and suggest the
fix. Do not force push: it can overwrite commits others have pulled.

**Undo note**: report `Pushed <old>..<new> to origin/<branch>; undo: git revert --no-edit -m 1 $(git rev-list --first-parent <old>..<new>)`
(a new branch: close its PR).

**CI on the pushed head**: `node scripts/ci-merge.mjs --pr <n> --wait-only` reports every check; add `--merge` only when the user said to merge (`ci-merge.md`).

**Continuing work in the same worktree after a squash merge: rebase, never
merge** — check mergeability before assuming a CI trigger is broken. Why, and
the multi-commit caveat: `commit-provenance-deep-dive.md` §Continuing
work after a squash merge.
