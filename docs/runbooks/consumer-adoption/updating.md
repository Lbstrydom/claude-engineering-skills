# Consumer adoption: Updating a consumer and fresh clones

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Updating later

After the initial migration, future updates from the source repo are:

```bash
cd /path/to/claude-engineering-skills
git pull
npm run sync -- --target <your-alias>
```

The sync is **idempotent**: re-running it against an already-current
consumer produces no diff. The `.gitignore` managed block, the manifest
hashes, and the skill `.md` rewrites all short-circuit when unchanged.

### Selector-policy update (2026-07)

`/ux-lock` now enforces a selector priority ladder on the specs it generates
(`getByRole` → `getByLabel`/`getByPlaceholder` → `getByText` → `getByTestId` →
justified-structural CSS with a `// selector-policy: structural — <reason>`
marker), and `scripts/.claude-skills/ux-lock-run.mjs` lints every spec it runs
(plus local-helper imports) for unmarked structural selectors and app-module
imports. Re-sync to pick this up, and run `setup-postgres --migrate` for the
`selector_policy_violations` telemetry columns.

**Existing consumer specs are NOT rewritten by this change.** The lint defaults
to warn, so legacy structural-selector suites keep running unchanged;
`--strict-selectors` is opt-in per run (recommended for newly generated specs).

### Tech-debt ledger: one file per entry (2026-10)

The debt ledger moved from one file (`.audit/tech-debt.json`) to one file per
entry (`.audit/tech-debt/entries/<topicId>.json`, plus an optional
`.audit/tech-debt/budgets.json`). Two branches that each record debt about
different entries now merge with **zero conflicts** — distinct entries are distinct
paths. (Two branches that change the SAME field of the SAME entry still conflict on that one
small file, by design: it is a real disagreement.) The top-level
`lastUpdated` that every writer bumped is gone from both forms. Plan and proof:
`docs/plans/debt-ledger-per-entry-files.md` in the source repo; upstream report
`d338aa8a`.

**If your ledger is gitignored (the default): nothing to do.** The next debt
write migrates it automatically — an untracked file has no git consequences.

**If you COMMIT your ledger** (you `git add -f`'d `.audit/tech-debt.json`), the
writers keep using the single file — minus `lastUpdated`, so most conflicts stop
at once — until you move it, deliberately, in **one commit on your default
branch**. A writer never does this for you: it runs inside a feature branch, and
deleting a committed file in N parallel branches is the conflict storm this
change exists to end.

1. **Sync.** The managed `.gitignore` rule is now `.audit/*` (was `.audit/`).
   For a consumer that adds nothing, the two ignore exactly the same paths; the
   difference is that a negation below it can now take effect — git cannot
   re-include anything under an excluded *directory*.
2. **Re-include the ledger directory**, through the sanctioned channel (never by
   editing inside the managed fence) — in `.sync-overrides.json`:
   ```json
   "gitignoreExtra": [
     { "pattern": "!.audit/tech-debt/", "reason": "debt ledger is committed here (shared across sessions)" }
   ]
   ```
   then re-sync. The line is rendered inside the managed block, after `.audit/*`.
3. **On your default branch, with every in-flight debt-recording PR landed if you
   can** (fewer stale branches, step 5), run the move and commit it:
   ```bash
   node scripts/.claude-skills/debt-ledger-migrate.mjs --dry-run
   node scripts/.claude-skills/debt-ledger-migrate.mjs
   ```
   It copies every entry into a staging directory, verifies it, publishes it with
   one rename, and only then deletes the single file. It **refuses, changing
   nothing,** if git would ignore any destination (skipped step 2), if git cannot
   be asked, or if two copies of an entry disagree (`--prefer dir|legacy`
   decides). It never touches the index: it prints the one staging command
   (`git add -A -- .audit/tech-debt .audit/tech-debt.json`).
4. **Update your own references to the old path** in the same commit — anything
   that reads `.audit/tech-debt.json` directly (a contract test, a scope config,
   a `.fleet.json` `hotFiles` entry) should read the directory, or go through the
   bundle's reader. Duplicate topicIds are now unrepresentable, so a
   no-duplicates contract test can be retired.
5. **Stale branches** cut before the migration commit that still edit the single
   file hit ONE modify/delete conflict on it when they merge. Keep the file
   (`git add .audit/tech-debt.json`), commit the merge, then reconcile:
   ```bash
   node scripts/.claude-skills/debt-ledger-migrate.mjs --stale-ref HEAD^2
   ```
   `--stale-ref` is the stale branch's tip *before* the merge. Merged the stale
   branch **into main**: its tip is the merge commit's second parent, `HEAD^2`.
   Merged main **into the stale branch** (updating it): its tip is the first
   parent, `HEAD^1` (also `ORIG_HEAD` straight after the merge). Pick the wrong
   one and it is refused — that side already contains the migration commit. It
   applies only what
   that branch changed against its own merge-base: entries deleted on main after
   the migration stay deleted, and an entry both sides edited is refused until
   you pick a side with `--prefer`. Until you reconcile, readers ignore the kept
   file (with one warning) and writers never touch it.

### Migrating a whole-file hold to a block hold (2026-11)

If `.sync-overrides.json` holds a whole SKILL.md only to keep one inserted block,
swap it for a block hold so the rest of the file receives upstream again (contract:
[consumer-repo-layout.md](../../reference/consumer-repo-layout.md) §Block holds). The
skill must carry an upstream slot (`<!-- sync-slot:target-adapter -->` in
click-test, nav-audit, persona-test and visual-audit today).

1. Copy the block's lines, delimiters included, **verbatim** into a fragment file,
   e.g. `.sync-blocks/nav-audit.target-adapter.md`. Your own guard scripts that grep
   for your delimiters keep working: the fragment lands in the file as-is.
2. In `.sync-overrides.json`, delete the `overrides` entry for that path and add a
   `blocks` entry (`path`, `slot`, `from`, `reason`). Commit both, together with
   the held SKILL.md as it is now: the migration never replaces uncommitted bytes.
3. Dry-run the sync from claude-engineering-skills. It refuses the file with
   `block-hold-migration-blocked` and prints the consent token for exactly these
   bytes, `"adoptHeldFile": "sha256:…"`. Read the diff it shows. Everything outside
   your block becomes upstream's text again, so anything else you changed in the
   held copy is replaced (recoverable from git, and visible in the sync PR).
4. Add that `adoptHeldFile` value to the block entry, commit, and sync. The file is
   rewritten as upstream plus your spliced block, recorded in the receipt as
   `divergedOverwritten` with reason `block-hold-migration`.
5. Remove `adoptHeldFile` when the sync says it is spent. It is inert after
   adoption; a token for an older version of the held file never adopts a newer one.

```powershell
npm run sync -- --target $Target --dry-run
```

Do not use `--overwrite-diverged` for this: it overwrites every diverged file in
the target, not just the one you are migrating.

**A stranded manifest entry: `node scripts/.claude-skills/sync-repin.mjs --all`.** When a sync PR was closed or never merged, the
gitignored `scripts/.sync-manifest.json` keeps its hashes while the files are `origin/main`'s, so every later sync refuses them as
consumer edits. `sync-repin` re-pins a path only when disk == the default-branch blob AND manifest != disk, refuses (and names why)
anything else, supports `--dry-run`, and writes a `_notes` line with the required `TEMP - pending upstream fix` label (the next sync
drops it). `sync-status.mjs --help` prints usage. **`npm run sync` refuses a consumer that has an unmerged `chore/sync-*` PR open** (it would strand that PR's paths in the manifest, 137f312d): merge it and `git pull --ff-only` first; `--allow-open-sync-pr` is the deliberate override. Upstream reports: `upstream list --summary` is the compact one-line-per-report view.

**Your own path rules must allow `.sync-blocks/`.** A new top-level directory can
fail your repo's own gates even when every sync check is green: the sync cannot
see a repo-local path allowlist, a phase gate's allowed prefixes, or a test that
requires every directory to be a mapped domain or a named exclusion. Add the
directory to each of those in the same PR as the migration (measured 2026-11-28: a
consumer's first CI run failed on two such coupled edits while all three of its
sync guards passed).

## Fresh-clone workflow

If you (or a teammate) clone the consumer repo on a new machine, the
tooling tree under `scripts/.claude-skills/` won't be there — it's
gitignored. To populate it:

```bash
# In the consumer repo:
git clone <consumer-repo-url>
cd consumer-repo

# In the source repo:
cd /path/to/claude-engineering-skills
npm run sync -- --target <your-alias>
```

That single `sync` command hydrates the tooling tree at the right paths
and you can start using `/audit-code`, `/persona-test`, etc.

### CI is a fresh clone — install, do not hydrate

`actions/checkout` produces a **plain clone**, and `scripts/.claude-skills/`
is gitignored, so it is not there. `npm run skills:hydrate` is the *worktree*
remedy and cannot help: it copies the tooling BETWEEN worktrees of one
checkout, and in a plain clone the git common dir IS the clone, so it
resolves as its own main checkout with nothing to copy from. Before
2026-09-04 that read `[hydrate] main checkout — nothing to do` and exited 0,
and the next `arch:*` step died on a bare `MODULE_NOT_FOUND` with nothing
tying it back. It now fails there and names the remedy.

In a CI job, install the bundle:

```bash
npx github:Lbstrydom/claude-engineering-skills .
```

Or, if you must hydrate from a runner-local checkout, name it explicitly —
which also makes the coupling deliberate rather than implicit:

```bash
node scripts/.claude-skills/skills-hydrate.mjs --from /path/to/consumer-main-checkout
```

`SKILLS_SOURCE=/path/to/checkout` is the env equivalent, for setting it once
per job.

### `scripts/.sync-owned.json` — commit it

Every sync writes this file listing the paths it maintains. **Commit it.**
It is how anything running in a fresh clone answers *"is this file mine to
fix?"* offline: git-ignore state cannot classify `.claude/hooks/**` or
`.claude/skills/**` (you commit those), those files cannot carry a sync
banner, and `scripts/.sync-manifest.json` — which does cover them — is
gitignored on both sides.

It carries paths only: no timestamp, no commit sha, so it does not churn.
It changes when the set of managed paths changes, which is a real thing to
review. Compare against it **case-insensitively** — a consumer's debt ledger
citing `skill.md` against a manifest spelling `SKILL.md` misfiled six
upstream-owned entries as their own work.

`npm run debt:review` reads it: entries citing only upstream-owned files are
listed but excluded from leverage ranking, because nobody in your repo can
refactor them — and `debt-resolve.mjs` would delete the record of a
still-open defect. **Report those instead**:
`node scripts/.claude-skills/cross-skill.mjs upstream report --affected-path <path>`.

### Telling sync output apart from your own uncommitted work

**Symptom.** `git status` after a sync shows a pile of modified
`.claude/skills/**` files plus `.sync-receipt.json`, and nothing says whether
that's the sync or something you were mid-edit on. Left untriaged this reads
exactly like your own unfinished work (observed for real: a batch of it sat
uncommitted in `storyline` until someone opened
`scripts/.sync-manifest.json` — gitignored, easy to forget exists — and
diffed each file by hand).

**Fix.** `node scripts/.claude-skills/sync-status.mjs` reads your dirty `git
status` and classifies every path as sync-owned (using the `.sync-owned.json`
sidecar above + git-ignore state — the same oracle `debt:review` trusts) vs
your own. It prints a ready-to-run `git add … && git commit -m "…"` for the
sync-owned group and never stages or commits anything itself — the sync
deliberately never commits into your tree either (see the receipt's own
rationale: it's your tree, your hooks, your staged work, none of which a sync
should touch). `--format json` for scripting; `sync-to-repos.mjs` itself
prints the same "safe to commit" line at the end of every run against a
target it can reach directly.

**Zero-touch variant (maintainer side).** From the upstream repo,
`npm run sync:pr` (optionally `-- --target wine`, `--dry-run`, `--no-merge`)
runs that same classification against every registered consumer and, for the
sync-owned group only, creates a `chore/sync-<upstream-sha>` branch, commits by
pathspec, pushes (your pre-push hook still runs), opens the PR and arms squash
auto-merge — so the artifacts land once your required checks pass, without a
ruleset bypass. A consumer whose registry entry (`scripts/lib/consumer-repos.mjs`)
sets `merge: 'manual'` — wine, whose coordinator merges its own sync PRs — gets
no auto-merge by default; `--merge` / `--no-merge` override the registry, and
each consumer's output names which source decided. Rules to know: a receipt-only change opens no PR (the receipt
changes on every run), and a checkout that is off its base branch or ahead of
`origin/<base>` is skipped with a named reason rather than forked from. The
branch always forks from a **freshly fetched** `origin/<base>` (the base is
the remote's default branch unless `--base` names one) — never from the
checkout's local branch, which in the 2026-10-12 wine incident sat 30+ commits
behind and missed the previous sync PR. A checkout that is behind is fine when
origin left every synced path alone; when origin changed one (any landed sync
changes `.sync-receipt.json`) or `.sync-overrides.json`, it is skipped as
`stale-base-collision` naming the paths: discard the synced changes,
`git pull --ff-only`, re-run the sync, then `sync:pr`. A fetch that fails is
an error, not a skip. If your pre-push hook refuses the push, its full output
is kept under the upstream repo's `.claude/tmp/sync-pr/` and the failing tests
are listed by name.
