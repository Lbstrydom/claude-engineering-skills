# Consumer-repo adoption

Guide for adopting `claude-engineering-skills` in a new consumer repo, and
for the one-time migration from the pre-isolation layout to the
`scripts/.claude-skills/` isolated layout.

This page is an index. The text lives in [`consumer-adoption/`](consumer-adoption/), split by topic;
every section heading is kept below so a `§Section` citation or a `#anchor` link still lands here.

| Topic file | Covers |
|---|---|
| [diagnostics.md](consumer-adoption/diagnostics.md) | the doctor, GitHub token permissions, store reachability |
| [runtime-and-layout.md](consumer-adoption/runtime-and-layout.md) | runtime, package manager, adoption tiers, installed paths |
| [migration.md](consumer-adoption/migration.md) | pre-isolation layout to `scripts/.claude-skills/` |
| [updating.md](consumer-adoption/updating.md) | re-sync, debt ledger, block holds, fresh clones and CI, sync output |
| [linked-worktrees.md](consumer-adoption/linked-worktrees.md) | hydration, the cwd trap, worktree pre-push hooks |
| [setup-and-deployment.md](consumer-adoption/setup-and-deployment.md) | branch protection, troubleshooting, private consumers, consumer or fork |
| [divergence.md](consumer-adoption/divergence.md) | `.sync-overrides.json`, stale checkouts, the sync receipt |
| [sync-internals.md](consumer-adoption/sync-internals.md) | migrations, isolation, what sync writes, key modules |
| [push-gates.md](consumer-adoption/push-gates.md) | `pre-push.local`, hook versions, size ceilings, affected-only tests |
| [upstream-bugs.md](consumer-adoption/upstream-bugs.md) | being blocked, reporting, the recurring shapes |

## When to adopt

If you maintain a repo where you want Claude / Copilot / Cursor to use the
engineering-skills suite (`/plan`, `/audit-code`, `/audit-plan`,
`/persona-test`, `/click-test`, `/ux-lock`, `/ship-checked`, `/brainstorm`), and
you have a local checkout of `claude-engineering-skills` somewhere on your
machine, you can adopt the bundle into your repo.

This is **a per-developer-machine setup**. The synced tooling tree is
gitignored on the consumer side — it doesn't get committed and won't be
present on a fresh clone until you re-sync.

## Diagnostics — the doctor

[diagnostics.md](consumer-adoption/diagnostics.md#diagnostics--the-doctor)

### GitHub token permissions — stop rediscovering the 403

[diagnostics.md](consumer-adoption/diagnostics.md#github-token-permissions--stop-rediscovering-the-403)

### Store reachability, and telling new developers how to get a store

[diagnostics.md](consumer-adoption/diagnostics.md#store-reachability-and-telling-new-developers-how-to-get-a-store)

## Runtime prerequisites — and non-Node consumers

[runtime-and-layout.md](consumer-adoption/runtime-and-layout.md#runtime-prerequisites--and-non-node-consumers)

### Your package manager — npm, pnpm, yarn or bun

[runtime-and-layout.md](consumer-adoption/runtime-and-layout.md#your-package-manager--npm-pnpm-yarn-or-bun)

### The three adoption tiers

[runtime-and-layout.md](consumer-adoption/runtime-and-layout.md#the-three-adoption-tiers)

### The second axis: runtime ≠ language support

[runtime-and-layout.md](consumer-adoption/runtime-and-layout.md#the-second-axis-runtime--language-support)

## What gets installed where

[runtime-and-layout.md](consumer-adoption/runtime-and-layout.md#what-gets-installed-where)

### May your own code `import` from `scripts/.claude-skills/`?

[runtime-and-layout.md](consumer-adoption/runtime-and-layout.md#may-your-own-code-import-from-scriptsclaude-skills)

## One-time migration recipe

[migration.md](consumer-adoption/migration.md#one-time-migration-recipe)

### Step 1 — verify pre-migration state

[migration.md](consumer-adoption/migration.md#step-1--verify-pre-migration-state)

### Step 2 — snapshot the legacy manifest

[migration.md](consumer-adoption/migration.md#step-2--snapshot-the-legacy-manifest)

### Step 3 — hydrate the new layout

[migration.md](consumer-adoption/migration.md#step-3--hydrate-the-new-layout)

### Step 4 — verify hydration

[migration.md](consumer-adoption/migration.md#step-4--verify-hydration)

### Step 5 — remove legacy files

[migration.md](consumer-adoption/migration.md#step-5--remove-legacy-files)

### Step 6 — final verification

[migration.md](consumer-adoption/migration.md#step-6--final-verification)

### Step 7 — reconcile your `package.json` scripts

[migration.md](consumer-adoption/migration.md#step-7--reconcile-your-packagejson-scripts)

### Step 7b — optional npm aliases

[migration.md](consumer-adoption/migration.md#step-7b--optional-npm-aliases)

### The local dashboard in a consumer

[migration.md](consumer-adoption/migration.md#the-local-dashboard-in-a-consumer)

### Step 8 — commit + PR

[migration.md](consumer-adoption/migration.md#step-8--commit--pr)

## Updating later

[updating.md](consumer-adoption/updating.md#updating-later)

### Selector-policy update (2026-07)

[updating.md](consumer-adoption/updating.md#selector-policy-update-2026-07)

### Pre-push audit-hook refresh (2026-07)

[push-gates.md](consumer-adoption/push-gates.md#pre-push-audit-hook-refresh-2026-07)

### Pre-push hook v17: plan-less audits, the snapshot, the invocation log (2026-11)

[push-gates.md](consumer-adoption/push-gates.md#pre-push-hook-v17-plan-less-audits-the-snapshot-the-invocation-log-2026-11)

### Tech-debt ledger: one file per entry (2026-10)

[updating.md](consumer-adoption/updating.md#tech-debt-ledger-one-file-per-entry-2026-10)

### Migrating a whole-file hold to a block hold (2026-11)

[updating.md](consumer-adoption/updating.md#migrating-a-whole-file-hold-to-a-block-hold-2026-11)

## Fresh-clone workflow

[updating.md](consumer-adoption/updating.md#fresh-clone-workflow)

### CI is a fresh clone — install, do not hydrate

[updating.md](consumer-adoption/updating.md#ci-is-a-fresh-clone--install-do-not-hydrate)

### `scripts/.sync-owned.json` — commit it

[updating.md](consumer-adoption/updating.md#scriptssync-ownedjson--commit-it)

### Telling sync output apart from your own uncommitted work

[updating.md](consumer-adoption/updating.md#telling-sync-output-apart-from-your-own-uncommitted-work)

## Linked git worktrees — the tooling tree is not there

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#linked-git-worktrees--the-tooling-tree-is-not-there)

### Do NOT sync into a worktree

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#do-not-sync-into-a-worktree)

### Shipping FROM a worktree — the private registry (fixed 2026-08-28)

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#shipping-from-a-worktree--the-private-registry-fixed-2026-08-28)

### Remedy 1 — hydrate the worktree (preferred when working there)

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#remedy-1--hydrate-the-worktree-preferred-when-working-there)

### The manifest travels with the tree (fixed 2026-09-07)

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#the-manifest-travels-with-the-tree-fixed-2026-09-07)

### Remedy 2 — one-off, without hydrating

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#remedy-2--one-off-without-hydrating)

### The cwd trap — do not `cd` to the main checkout

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#the-cwd-trap--do-not-cd-to-the-main-checkout)

### Pre-push hooks: fail loudly, do not skip

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#pre-push-hooks-fail-loudly-do-not-skip)

### Running `/fleet` sessions without permission prompts

[linked-worktrees.md](consumer-adoption/linked-worktrees.md#running-fleet-sessions-without-permission-prompts)

## Main-branch protection (baseline-ratchet safety)

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#main-branch-protection-baseline-ratchet-safety)

## Troubleshooting

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#troubleshooting)

### Sync aborts on `.gitignore` malformed marker

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#sync-aborts-on-gitignore-malformed-marker)

### Sync aborts on "unowned collision"

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#sync-aborts-on-unowned-collision)

### Mid-sync crash recovery

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#mid-sync-crash-recovery)

### Modified tracked files in legacy removal

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#modified-tracked-files-in-legacy-removal)

## Private / corporate consumers (keep the name out of this public repo)

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#private--corporate-consumers-keep-the-name-out-of-this-public-repo)

## Diverging from the bundle deliberately (`.sync-overrides.json`)

[divergence.md](consumer-adoption/divergence.md#diverging-from-the-bundle-deliberately-sync-overridesjson)

### What the sync does now

[divergence.md](consumer-adoption/divergence.md#what-the-sync-does-now)

### Declaring a divergence

[divergence.md](consumer-adoption/divergence.md#declaring-a-divergence)

### When an overridden file also changes upstream

[divergence.md](consumer-adoption/divergence.md#when-an-overridden-file-also-changes-upstream)

### Reconciling a manifest with the tree

[divergence.md](consumer-adoption/divergence.md#reconciling-a-manifest-with-the-tree)

### Discarding a divergence on purpose

[divergence.md](consumer-adoption/divergence.md#discarding-a-divergence-on-purpose)

### A consumer checkout behind origin (asked BEFORE the sync writes)

[divergence.md](consumer-adoption/divergence.md#a-consumer-checkout-behind-origin-asked-before-the-sync-writes)

### `.sync-receipt.json` — the in-repo trace

[divergence.md](consumer-adoption/divergence.md#sync-receiptjson--the-in-repo-trace)

## Blocked on an upstream bug

[upstream-bugs.md](consumer-adoption/upstream-bugs.md#blocked-on-an-upstream-bug)

## Keeping a consumer updated (one-directional)

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#keeping-a-consumer-updated-one-directional)

## Two ways to deploy this bundle

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#two-ways-to-deploy-this-bundle)

### A) As a consumer (layer the skills INTO an existing repo)

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#a-as-a-consumer-layer-the-skills-into-an-existing-repo)

### B) As a private fork/mirror (the bundle IS the repo, on a private remote)

[setup-and-deployment.md](consumer-adoption/setup-and-deployment.md#b-as-a-private-forkmirror-the-bundle-is-the-repo-on-a-private-remote)

## Sync internals (moved from AGENTS.md, 2026-07-13 sprawl trim)

[sync-internals.md](consumer-adoption/sync-internals.md#sync-internals-moved-from-agentsmd-2026-07-13-sprawl-trim)

### Migrations: tracked-only source, visible retirement (2026-11-22)

[sync-internals.md](consumer-adoption/sync-internals.md#migrations-tracked-only-source-visible-retirement-2026-11-22)

### Why isolated

[sync-internals.md](consumer-adoption/sync-internals.md#why-isolated)

### What sync writes

[sync-internals.md](consumer-adoption/sync-internals.md#what-sync-writes)

### Key modules

[sync-internals.md](consumer-adoption/sync-internals.md#key-modules)

## Repo-specific push gates — `.githooks/pre-push.local`

[push-gates.md](consumer-adoption/push-gates.md#repo-specific-push-gates--githookspre-pushlocal)

## Reporting an upstream bug — file it, don't paste it

[upstream-bugs.md](consumer-adoption/upstream-bugs.md#reporting-an-upstream-bug--file-it-dont-paste-it)

### Five shapes consumers keep reporting (2026-08-08, extended 2026-09-03)

[upstream-bugs.md](consumer-adoption/upstream-bugs.md#five-shapes-consumers-keep-reporting-2026-08-08-extended-2026-09-03)

## Consumer pre-push hook: bounded steps (hook v11)

[push-gates.md](consumer-adoption/push-gates.md#consumer-pre-push-hook-bounded-steps-hook-v11)

### v12: an audit that did not run must not pass; a big audit is not redone

[push-gates.md](consumer-adoption/push-gates.md#v12-an-audit-that-did-not-run-must-not-pass-a-big-audit-is-not-redone)

### v13: v12's first day in the field

[push-gates.md](consumer-adoption/push-gates.md#v13-v12s-first-day-in-the-field)

### v14: the audit's report is kept (triage after the push)

[push-gates.md](consumer-adoption/push-gates.md#v14-the-audits-report-is-kept-triage-after-the-push)

## Adopting the second-crossing rule for size ceilings

[push-gates.md](consumer-adoption/push-gates.md#adopting-the-second-crossing-rule-for-size-ceilings)

## Adopting affected-only pre-push tests (required CI on the same host)

[push-gates.md](consumer-adoption/push-gates.md#adopting-affected-only-pre-push-tests-required-ci-on-the-same-host)

## AI co-author lines (opt-in)

A `commit-msg` hook can remove `Co-authored-by:` lines that name an AI assistant, whichever tool wrote the commit.
Human co-authors, bots such as Dependabot and `AI-*` trailers stay. It never blocks a commit. The hook is the switch:
`ship-commit` and `ci-merge` strip only where a `commit-msg` hook names `commit-msg-strip.mjs`. The public installer
adds no hook.

To turn it on for a sync target, set `"stripAiCoAuthors": true` on its entry in the gitignored local consumer registry
(the built-in targets have it), then run from the source checkout:

```powershell
npm run hooks:install -- --target wine
```

The hook goes into the repo's effective hooks folder. A `commit-msg` hook of your own is left alone and reported, with
the line to add to it. A hooks folder outside the repo (a global `core.hooksPath`) is not written. This repository
carries its own `.githooks/commit-msg`.

An agent that commits with an AI identity as the git author is outside the hook's reach; `ci-merge` still supplies a
clean squash body for it.

