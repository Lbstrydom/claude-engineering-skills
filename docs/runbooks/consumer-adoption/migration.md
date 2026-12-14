# Consumer adoption: One-time migration recipe

Part of [Consumer-repo adoption](../consumer-adoption.md).

## One-time migration recipe

This section covers consumers who were using the **pre-isolation** layout
(tooling files at the canonical `scripts/X.mjs` paths in their repo).
Skip if you're a brand-new consumer.

### Step 1 — verify pre-migration state

In your consumer repo:

```bash
# Verify the legacy manifest exists and has `layout: 'legacy'` (or no layout field at all)
jq '.layout // "legacy"' scripts/.sync-manifest.json
# Expect: "legacy" (or no output → treat as legacy)
```

```bash
# Verify git status is clean OR has only changes you've explicitly approved
# for the migration. The migration runner will pause to ask if it finds anything.
git status --porcelain
```

### Step 2 — snapshot the legacy manifest

The legacy manifest is the authoritative "what is ours" record. Copy it
somewhere safe BEFORE the new sync runs, because step 3 will overwrite it.

```bash
cp scripts/.sync-manifest.json /tmp/legacy-manifest.json
```

### Step 3 — hydrate the new layout

From the **source repo** (claude-engineering-skills checkout):

```bash
cd /path/to/claude-engineering-skills
npm run sync -- --target <ai|wine|your-alias>
```

This:

- Reads your consumer's prior manifest (legacy layout)
- Writes new tooling files under `scripts/.claude-skills/...`
- Rewrites every `node scripts/X.mjs` reference in `.claude/skills/**/*.md`,
  `.claude/hooks/`, `.claude/settings.json`,
  `.vscode/mcp.json` to point at the new path — but ONLY for files we own.
  Your `scripts/automated-tests.js`-style consumer commands stay untouched.
- Writes a new `scripts/.sync-manifest.json` with `layout: 'isolated'`.
- Appends a managed block to your consumer `.gitignore` excluding
  `scripts/.claude-skills/`.

### Step 4 — verify hydration

Back in your consumer repo:

```bash
node scripts/.claude-skills/lib/sync-isolation-verify.mjs \
  --consumer-root . \
  --legacy-manifest /tmp/legacy-manifest.json \
  --gates 2B,3,4,5,6,7 \
  --format json
```

All gates must pass. If any fails, STOP — fix the underlying issue
before proceeding. The verifier output explains each failure.

### Step 5 — remove legacy files

Now that the new layout is hydrated and verified, delete the old tracked
tooling files from your `scripts/` root:

```bash
node scripts/.claude-skills/lib/remove-legacy-synced.mjs \
  --consumer-root . \
  --legacy-manifest /tmp/legacy-manifest.json
```

This script:

- Validates every legacy path is safe (no `..`, no traversal, no shell metacharacters)
- **Hash-verifies** each file against the legacy manifest — files you've
  locally modified are skipped and reported (not destroyed)
- Preflight-aborts on dirty tracked files (use `--force-dirty` only if you
  know what you're doing)
- `git rm -f --cached` each tracked legacy file, `fs.unlink` from disk
- Tolerates `ENOENT` for files already gone

### Step 6 — final verification

```bash
node scripts/.claude-skills/lib/sync-isolation-verify.mjs \
  --consumer-root . \
  --gates 1,2A \
  --format json
```

Gate 2A asserts no `scripts/.claude-skills/**` paths appear in `git status`
(neither uncommitted nor committed-but-clean). Should be empty.

### Step 7 — reconcile your `package.json` scripts

If your consumer's `package.json` has `npm run` scripts that invoke
`node scripts/X.mjs` paths matching our tooling, update those to point at
`scripts/.claude-skills/X.mjs`. The verifier's gate 5 lists every stale
reference.

**The sync never writes to your script table — deliberately.** Nothing this
bundle installs will add, rename or remove an entry in your `package.json`; a
SKILL step has no business editing a consumer's scripts, and a sync that did it
would fight whatever your repo already calls those verbs. The consequence is
the one thing to internalise: **an `npm run <alias>` you see in a skill exists
in the source repo only.** Skill text names synced tooling by path
(`node scripts/.claude-skills/X.mjs`) precisely so it works without an alias,
and `npm run skills:consumer-refs:gate` in the source repo fails on any skill
that forgets. Adding your own aliases is welcome — the arch/debt/hydrate set
below is the conventional starting point — but nothing depends on them.

### Step 7b — optional npm aliases

Everything below is reachable by path already; these just save typing. Names
are a convention, not a contract. Replace `ARCH_DOC_PATH` with wherever your
repo keeps its rendered architecture doc.

(`skills:hydrate` is deliberately absent here — it has one canonical spelling,
in [§ "Linked git worktrees"](linked-worktrees.md#linked-git-worktrees--the-tooling-tree-is-not-there); copy it from there, never from a paraphrase.)

```json
{
  "arch:refresh":    "node scripts/.claude-skills/symbol-index/refresh.mjs",
  "arch:render":     "node scripts/.claude-skills/symbol-index/render-mermaid.mjs --out ARCH_DOC_PATH",
  "debt:health":     "node scripts/.claude-skills/debt-health-check.mjs",
  "dashboard":       "node scripts/.claude-skills/build-dashboard.mjs serve",
  "dashboard:build": "node scripts/.claude-skills/build-dashboard.mjs all"
}
```

### The local dashboard in a consumer

`build-dashboard.mjs` syncs with the bundle, so the dashboard works in a
consumer — it is opt-in and unwired, not absent. Run it by path:

```bash
node scripts/.claude-skills/build-dashboard.mjs all        # reference + telemetry
node scripts/.claude-skills/build-dashboard.mjs serve      # build, then serve
node scripts/.claude-skills/build-dashboard.mjs telemetry  # just the audit view
node scripts/.claude-skills/build-dashboard.mjs --help     # every mode and flag
```

Output lands in your repo's `dashboard/` as `index.html` + `telemetry.html`.
Both are **Category A** generated artifacts — derived from mutable store state,
so two builds of one commit can differ. Gitignore them; never commit them.

The Architecture tab wants a populated symbol index, so on a cold repo run
`symbol-index/refresh.mjs` then `symbol-index/render-mermaid.mjs` before
`build-dashboard.mjs all`. (In the source repo those three are chained behind
`npm run dashboard:setup`; that alias is not part of what you receive.)

`/ship-checked` and `/audit-code` each rebuild the dashboard as an advisory step, but
both gate that step on being in the source repo and skip it silently here —
your builds are yours to trigger.

### Step 8 — commit + PR

```bash
git status   # should show: skill .md modifications, .gitignore append, manifest update, legacy file deletions
git checkout -b chore/isolate-engineering-skills-tooling
git add .gitignore scripts/.sync-manifest.json .claude/ .github/ .vscode/
git add -u -- scripts/   # legacy file deletions only; never a repo-wide -u
git diff --cached --stat # everything staged must be part of this migration
git commit -m "chore: isolate engineering-skills tooling under scripts/.claude-skills/"
git push -u origin chore/isolate-engineering-skills-tooling
```

The migration commit should contain ONLY:

- Deletions for every legacy tracked file
- Modifications to skill `.md` files (path rewrites)
- `.gitignore` append (managed block)
- `scripts/.sync-manifest.json` update (layout flip + key updates)
- Modifications to `.vscode/mcp.json`, `.claude/settings.json`, etc.
  (path rewrites)

Anything else in `git status` is unrelated work — do NOT bundle it.
