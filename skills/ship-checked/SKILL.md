---
name: ship-checked
description: |
  Our /ship: syncs docs, runs the repo's checks, then commits and pushes. The built-in /ship skips all of these.
  Optionally updates a plan. Updates status.md (session log), keeps AGENTS.md canonical, and handles git workflow.
  Use when the user is ready to commit and push their work.
  Recommend it on: "ship it", "commit and push", "push my changes", "ready to ship".
  DO NOT INVOKE THIS SKILL ON YOUR OWN INITIATIVE — it commits and pushes, which is not
  undoable once the push lands. Run it only when the user asked for it in their own words
  this turn. If they merely approved a design ("looks good, ship it" about a plan), say
  it is available and stop. Their invocation IS the approval that lets every step skip
  confirmation, which is exactly why it cannot be self-invoked.
  Full command syntax: see the Usage section in this skill.
disable-model-invocation: true
allowed-tools: Bash(node scripts/cross-skill.mjs detect-stack --include-env-manager)
---

# Ship: Sync Docs → Commit → Push

> The last line of this skill is an end marker naming it between em-dashes; if it is missing,
> re-read `.claude/skills/ship-checked/SKILL.md`. After a compaction, find the step you were
> on; if its phase reference is not in your context, re-read it.

> **Explicit invocation only** (host-neutral, not just frontmatter): run it only when the user asked this turn, in their own words,
> to commit and push. "Looks good, ship it" about a plan or design is assent to the *idea*:
> offer this skill, never run it. A built-in `/ship` run (no `AI-*` trailers) ran no gate: say so.

## Usage

`/ship-checked [docs/plans/<name>.md] [--no-tests|--ignore-p0|--skip-ux-lock]` or `--train`.
See `references/usage.md`. Never add an override flag yourself.

<!-- host-contract: input-acquisition; grammar=path+flags; empty=default -->

`$ARGUMENTS`: orchestrator input, else the invocation suffix, else the user's **current**
message; never a path from earlier conversation. Empty → ship without updating a plan.
`references/input-acquisition.md`.

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

Do not `cd` to the main checkout: these commands would commit the **wrong tree**, silently.

## Phase 0 — Repo Stack Detection

**VS Code or a long run: read `references/host-tools.md` first.**

**Before Phase 0, read `references/pre-ship-gates.md`.**

```bash
node scripts/cross-skill.mjs detect-stack --include-env-manager
```

## Step 0.5 — Pre-Ship Gate Queries (non-blocking by default)

A failed query is logged, never a new blocker. Order: a, b, e, g, j, h, i, f, then 0.5c, 0.5d.
**Before Step 0.5e, read `references/pre-ship-nudges.md`.**

### 0.5a — Persona-test P0s

Never pass `--repo "$PERSONA_TEST_REPO_NAME"`. `measured: false` means the gate asked nothing:
report UNMEASURED, never "gate silent".

### 0.5b — Unlocked fixes

`measured:false` is not a clean backlog; count `byMode.code`. To lock with a test,
the writer refuses a missing path or empty rationale.

### 0.5e — Unremediated acceptances

Never blocks, no override flag. Count `byMode.total`; print the UNREMEDIATED ACCEPTANCES
card. Verify a row against code, then `close-finding` (not `final-review-record-fix`). Next page:

```bash
node scripts/cross-skill.mjs list-unremediated-acceptances --limit 20 --after eyJ2IjoxLCJraW5kIjoidW5yZW1lZGlhdGVkIiwic2V2ZXJpdHlSYW5rIjowLCJhY2NlcHRlZEF0IjoiMjAyNi0wOS0xMyAxMDowMDowMC4wMDAwMDErMDAiLCJmaW5kaW5nSWQiOiIxMTExMTExMS0xMTExLTQxMTEtODExMS0xMTExMTExMTExMTEifQ
```

### 0.5g — Migration realization gate (ENFORCED by the binary, checked HERE too)

`node scripts/ship-commit.mjs --check-migrations` — on a block, apply migrations first.

### 0.5j — Budget second crossing (BLOCKS)

Between commit and push (§6.3), run `node scripts/budget-crossing-gate.mjs --base "origin/$DEST" --text-file .claude/tmp/pr-body.md`:
exit 1 or 2 **stops the ship**. `references/budget-crossing.md`.

### 0.5h — Upstream queue (source-repo only)

Never blocks, and there is no override flag.

### 0.5i — Stalled campaigns (source-repo only, advisory)

### 0.5f — Override flags

<!-- host-contract: input-acquisition; grammar=path+flags; empty=default -->

Override flags are read ONLY from the invocation; **no flag means no override.**

## Step 0.5c — Architecture refresh (advisory)

## Step 0.5d — Dashboard (advisory, source-repo only)

## Step 1 — Assess What Changed

**Before Steps 1–5.8, read `references/docs-sync.md`.**

## Step 1.5 — Close-out claims check

**Read `references/claims-check.md`.** In a write-up or status report every figure is traced and
labelled `measured` / `derived` / `expected`, citations pinned
(`node scripts/check-doc-citations.mjs <doc>`); settle an untraceable one with `/investigate`
before the commit. No write-up → say so.

## Step 2 — Update status.md

```bash
node scripts/lib/worktree-preflight.mjs pending-note read
```

With `docs/status/entries/README.md` the entry is a NEW file there, else top of `status.md`.
**Before writing it, read `references/status-md-format.md`.**

## Step 3 — Update CLAUDE.md (if needed)

## Step 4 — AGENTS.md ↔ CLAUDE.md alignment

Never copy CLAUDE.md over AGENTS.md. Run `node scripts/check-context-drift.mjs --strict`.

## Step 5 — Update Plan (if plan path in arguments)

<!-- host-contract: input-acquisition; grammar=path+flags; empty=default -->

No path → skip; never search for one. Else **read `references/plan-path-steps.md`**. Required after a blocked
`/cycle --autonomous` run.

## Step 5.8 — Overlap check

With a plan path, off the default branch: overlap with it pauses the ship; after resolving a
real one, re-run the full suite.

## Step 6 — Stage, Commit, Push

**Before Step 6, read `references/commit-push.md`.** The invocation is the approval.

### 6.1 Stage

By name. Never `.env`, credentials, `node_modules/` or generated files.

### 6.2 Provenance

Never hand-write `AI-*` lines. `--gate`: `passed`, `converged`, `waived`, `not-run`;
a non-converged run refuses either and leaves `waived`.
**`--no-tests` caps the gate.** With hooks skipped the helper forces `waived` or `not-run`.

### 6.3 Commit and push

**Both of these are now REQUIRED, and `ship-commit` refuses without them.**
(`--expect-head`, `--expect-branch` / `--expect-detached`; omit only after a FRESH audit.)
**`--path` is MANDATORY, not conditional**, one per file.

Run the block in `references/commit-push.md` §6.3.

Exit `2`: follow `AGENT FIX:` (max 2 retries); `1`: report, do not loop. On `post-commit-drift`
**do not push.** No force push, no bare `git commit`. Report the undo command; merge only when the user said to (`references/ci-merge.md`).

## Step 6.5 — Security memory refresh

**Before Steps 6.5–7, read `references/post-push.md`.** Advisory, after a successful push, never prompting.

```bash
node scripts/security-memory/refresh-incidents.mjs
```

## Step 6.6 — Friction closure

<!-- host-contract: hook-rule; rule=friction-closure-after-push; portable=node scripts/cross-skill.mjs quality session-review; accelerator=.claude/hooks/UserPromptSubmit -->

## Step 6.7 — Final-review credit

Advisory: the reader always exits 0.

## Step 6.8 — Consumer-side verification

An unmerged branch publishes nothing to consumers: that bundle row is `unverified (blocked: not merged)`.

| Artifact | Consumer-side retrieval | Subject check |
|---|---|---|
| the pushed commit | `git fetch`; `git worktree add --detach "$VERIFY_DIR" "$PUSHED_SHA"`; frozen clean install, `skills:hydrate`, then **exactly the command the pre-push hook runs**. Do not inject the main checkout's `.env` into the tests. A bare `git clone` is valid only when no test reads the tooling tree. Remove the worktree after | green, **both the passed and the skipped count equal to the pre-push run's** |
| the synced consumer bundle | `node scripts/.claude-skills/lib/sync-isolation-verify.mjs`, run *in the consumer's MAIN checkout*. A linked worktree cannot answer this | no unexpected diffs or orphans |
| the skill manifest | re-derive from the pushed sha | identical bytes |

```bash
node scripts/lib/worktree-preflight.mjs pending-note write
```

States: `verified`, `failed`, `unverified`. **`unverified` must name a concrete blocked prerequisite**,
never bare "not applicable". **Never inherit the producer-side green.**

## Step 7 — Emit Ship Event (always)

Also when `blocked` or `aborted`.

## Train mode (`/ship-checked --train`)

**Source-repo-gated.** A coordinator needs the user's standing grant; its flags are user-typed only.
**Before any verb of `node scripts/ship-train.mjs plan | message | land | verify | sync`, read
`references/train-mode.md`.** PRs merged without this skill: `references/record-catchup.md` (merge stays human).

## Reference files

| File | Summary | Read when |
|---|---|---|
| `references/pre-ship-gates.md` | Phase 0 and Steps 0.5a-0.5b. | Phase 0 (mandatory). |
| `references/pre-ship-nudges.md` | Steps 0.5e-0.5j, 0.5f, 0.5c, 0.5d. | Step 0.5e (mandatory). |
| `references/claims-check.md` | Step 1.5: figure provenance. | Step 1.5 (mandatory). |
| `references/docs-sync.md` | Steps 1-5.5: docs and status. | Step 1 (mandatory). |
| `references/status-md-format.md` | status.md entry template. | Step 2 (mandatory). |
| `references/plan-path-steps.md` | Steps 5 and 5.8: plan and overlap. | Step 5 (mandatory). |
| `references/commit-push.md` | Steps 6.0-6.3: stage, commit, push. | Step 6 (mandatory). |
| `references/post-push.md` | Steps 6.5-7: after the push. | Step 6.5 (mandatory). |
| `references/usage.md` | Flags and arguments. | A flag. |
| `references/train-mode.md` | --train runbook. | `--train`. |
| `references/record-catchup.md` | Ship record for PRs merged without it. | A PR merged without this skill. |
| `references/ci-merge.md` | CI wait and safe merge. | CI wait or merge. |
| `references/budget-crossing.md` | Step 0.5j: second ceiling raise. | A ceiling rises. |
| `references/step-0-5-edge-cases.md` | Step 0.5a/b/e conditional cases. | 0.5a/b/e unmeasured or aged out. |
| `references/pre-ship-gate-queries.md` | Step 0.5 incident history. | A nudge is debugged. |
| `references/upstream-triage.md` | Triaging upstream reports. | Closing an upstream report. |
| `references/migration-credentials.md` | Which role applies migrations. | `--migrate` refused. |
| `references/python-environment-discovery.md` | Python pre-push commands. | Python in the diff. |
| `references/architecture-and-dashboard-refresh.md` | Step 0.5c/d background. | 0.5c/d fails. |
| `references/commit-provenance-deep-dive.md` | AI-Gate and identity detail. | Provenance refusal. |
| `references/final-review-card.md` | Reading the final-review card. | 6.7 lists items. |
| `references/post-push-advisories.md` | Steps 6.5-7 history and close-out. | Close-out. |
| `references/flow-rationale.md` | Why the flow is shaped so. | A rule is questioned. |
| `references/host-tools.md` | Host tools, provider check, long runs, Windows. | VS Code; long runs. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Reading arguments. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Step 6.8. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | No hydrate bootstrap. |

— end of /ship-checked —
