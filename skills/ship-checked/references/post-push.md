---
summary: Steps 6.5-7: after the push.
---

# After the push: Steps 6.5-7

Read before Step 6.5. Incident history: `post-push-advisories.md`.

## Step 6.5 — Security Memory Refresh + Capture Hint (after successful push)

**Effect: side-effecting** — after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. (the refresher writes the store).

If push succeeded AND `docs/security-strategy.md` exists in the repo,
run the refresher to keep the Supabase index in sync with markdown (only ever
publishes pushed state — R3-H3 design constraint). Surface the result line
briefly.

Run the refresher command in SKILL.md Step 6.5.

**Call the script by path, never `npm run security:refresh`** — that alias
exists in the source repo only (`post-push-advisories.md` §6.5).

After refresh, regex-match the HEAD commit subject against
`/fix.*\bsecurity\b|\bcve\b|\bvuln\b|\bleak\b|\binjection\b|\bauth\b|\bxss\b|\bcsrf\b|\brce\b/i`
(word-boundary-anchored on purpose). If matched, emit a single passive log line
(NOT an interactive prompt — this skill runs to completion without asking, which
is the whole contract in its `description`; a prompt here would strand the
push mid-flight):

```
⚠ Security-relevant commit detected: "<subject>".
  Run `/security-strategy add-incident from-commit <sha>` to draft an
  incident memory entry from this fix.
```

The user reads this and decides whether to invoke `/security-strategy`
themselves. No blocking, no prompt, no input.

If `docs/security-strategy.md` doesn't exist → no-op (don't suggest
bootstrap on every push; that's noise).

## Step 6.6 — Friction closure (after successful push, advisory)

**Effect: read-only/idempotent** — re-run after a compaction.

Completes the friction-feedback loop (plan: `docs/plans/friction-feedback-loop.md`
C10). This step surfaces friction notes that the just-pushed commit may have
resolved, so a recurring papercut gets marked closed instead of recurring forever.

> **Rule (all hosts)** — after a successful push, pending friction notes are
> surfaced once, and the step is accepted when the session-review command has
> run and its output reported. **Portable path**: the command below, which is
> in the sync closure and works everywhere. **Accelerator (Claude Code only)**:
> a `UserPromptSubmit` hook injects `> Relevant prior friction` callouts during
> the session and records a breadcrumb, so the notes are already in view.
>
> On a host with no hooks the session-review call is usually empty — a correct
> empty, never evidence that no friction existed. Why:
> `post-push-advisories.md` §6.6.

If push succeeded, list pending injected-but-unlinked friction:

```bash
node scripts/cross-skill.mjs quality session-review
```

For each pending note, emit a single passive line with the ready link command
(NOT an interactive prompt — this skill runs to completion without asking, same as
the Step 6.5 security hint):

```
⚠ Prior friction you were warned about: "<title>" (<memory_name>).
  If this commit fixed it: node scripts/cross-skill.mjs quality link \
    --memory <memory_name> --kind commit --ref <HEAD sha>
```

Cloud-off, no breadcrumb, or no pending notes → **no-op (silent)** — never noise.
`quality link` is idempotent + local-first; the user decides whether to run it.
Advisory; never blocks the ship.

## Step 6.7 — Final-review credit (after successful push, advisory)

**Effect: read-only/idempotent** — re-run after a compaction.

**Run AFTER the commit lands**, so the sha handed to `--commit` is the real one.
`$REPO` is the `owner/repo` slug (same value `LEARNING_REPO_NAME` uses — the
bare repo name silently misses the lookup):

```bash
node scripts/cross-skill.mjs final-review-pending --repo "$REPO" --render --commit "$(git rev-parse --short HEAD)"
```

Print its stdout verbatim. That is the whole integration — the command renders
the finished card, so there is nothing to parse and no formatting decision here.
**Advisory only — the reader always exits 0** across its three result states
(`ready` / `disabled` / `unavailable`), emitting empty output when cloud is off
or nothing is pending. A missing label is not a reason to stop a ship. **You
choose which finding a commit fixed** — the card infers none. When it lists items
or an `axisConflicts` line, or you need more than one page, read
`final-review-card.md`.

## Step 6.8 — Consumer-side verification (after successful push, advisory)

**Effect: side-effecting** — after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. The verification is repeatable; writing the note is not.

`git push` exiting 0 proves the transfer completed. **It proves nothing about
the receiver's view** — and a generated artifact can pass every check against
its *source* while the built output carries real defects. So fetch the thing
back the way a consumer gets it, and check **that**.

**A feature-branch push publishes nothing to consumers** (since 2026-10-10 the
pre-push hook syncs only when the default branch is updated, so unmerged tooling
never reaches them). For a branch/PR ship, the synced-bundle row is `unverified
(blocked: not merged)` until the PR merges and the source repo re-syncs its
consumers from an up-to-date default branch.

Pick the row(s) this push actually produced:

The table of artifact, consumer-side retrieval and subject check is in SKILL.md
Step 6.8.

### Step 6.8 row detail

- **The pushed commit**: the clean install is `npm ci`, or the repo’s own package manager’s equivalent. `skills:hydrate` (the Worktree preflight) copies the gitignored tooling tree in, as the pre-push run had it. Do not inject `.env` through e.g. `NODE_OPTIONS="-r dotenv/config"`: children spawned with a cwd outside the tree inherit the preload and die on `MODULE_NOT_FOUND`. Without the hydrate, tests that need the tooling tree skip and the run reads green having run less: a different skip count is a different suite, not a confirmation. This catches tracked-vs-ignored and case-only path faults invisible locally.
- **The synced consumer bundle**: the verifier is authoritative; note the `lib/` segment, it is a module rather than a top-level script. `runGates` refuses a linked worktree at `preflight` with exit 2 (why: `flow-rationale.md` §Step 6.8). `npm run sync:dry` from here is the pre-check, not the verdict.
- **The skill manifest**: re-derive from the pushed sha, not the working tree; regenerated bytes identical.

**Write the outcome with `pending-note write` (body on stdin) — never by
re-opening the status.md entry you just pushed** (status.md is append-only;
this step runs AFTER that entry's commit already landed, so re-opening it
means a second commit and a second push). Include in the file: the immutable
locator (full sha / digest / bundle version), the retrieval command actually
run, and the observed result. Write it with:

Use the `pending-note write` command in SKILL.md Step 6.8.

It resolves the MAIN checkout itself (never hand-write the path) and stamps the
filename with the shipped sha and the time; the **next** run's Step 2 drains
it. Never force a push for a note. Why:
`post-push-advisories.md` §6.8.

**Three terminal states, and only three**: `verified`, `failed`, `unverified`.
**`unverified` must name a concrete blocked prerequisite** — "no network in this
environment", "no consumer checkout on this machine" — never a bare "not
applicable". A missing prerequisite is a fact; an undefined *impossible* is an
excuse. **Never inherit the producer-side green.**

Advisory by construction: the push already happened, so this cannot block it —
and per the gate-level rule, machine and remote state may advise where repo
state may block. → `verification-discipline.md` §6.

## Step 7 — Emit Ship Event (always)

**Effect: side-effecting** — after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

After commit + push completes (or is blocked), record the outcome:

```bash
node scripts/cross-skill.mjs record-ship-event --json '{
  "outcome": "shipped" | "blocked" | "warned" | "overridden" | "aborted",
  "blockReasons": ["test-failure","lint-failure","type-check-failure","format-failure","open-p0","missing-regression-spec","secrets-detected"],
  "openP0Count": <from Step 0.5a>,
  "openP1Count": <from Step 0.5a>,
  "missingSpecCount": <from Step 0.5b>,
  "overriddenByUser": <true if any override flag was used>,
  "overrideFlag": "<e.g. --no-tests or null>",
  "stackDetected": "js-ts" | "python" | "mixed" | "unknown",
  "framework": "<fastapi|django|flask|null>",
  "durationMs": <wall-clock ms from step 0.5 to now>
}'
```

**Outcome semantics**:
- `shipped` — everything passed, commit pushed
- `warned` — shipped despite non-blocking warnings
- `overridden` — user passed `--no-tests` or similar
- `blocked` — blocking check failed, push did not occur
- `aborted` — Claude aborted (secrets detected, nothing to commit, etc.)

`blockReasons` is always an array — empty on `shipped`, populated otherwise.

Fire-and-forget — do not block on output. If cloud mode is off, CLI
prints `{"ok":true,"cloud":false}` and returns 0.

**Close-out** (read-only): `post-push-advisories.md` §Close-out.
