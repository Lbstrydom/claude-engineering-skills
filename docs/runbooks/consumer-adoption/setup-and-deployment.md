# Consumer adoption: Repo setup, troubleshooting and deployment shapes

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Main-branch protection (baseline-ratchet safety)

**Why.** Any consumer that runs a **main-derived ratchet** — a Snyk baseline,
a schema round-trip baseline, or any status check that compares a PR against
the state on `main` — has a latent failure: a branch cut *before* the current
baseline landed on `main` fails the ratchet on **phantom findings** (findings
that already exist on `main`), even on a PR touching nothing security-related.
The fix is the native GitHub lever **"Require branches to be up to date before
merging"** (`strict_required_status_checks_policy` on the status-check ruleset
rule): it forces every PR current with `main` before checks run, so the ratchet
always compares against the landed baseline.

**Apply it.** Three invocation forms, by where you are:

```bash
# From THIS source repo (has the npm scripts) — target any repo by name:
node scripts/ensure-branch-protection.mjs --repo Lbstrydom/wine-cellar-app          # dry-run
node scripts/ensure-branch-protection.mjs --repo Lbstrydom/wine-cellar-app --apply  # write

# From this source repo against itself (npm shorthand; auto-detects origin):
npm run protect:main            # dry-run
npm run protect:main:apply      # write

# From a CONSUMER repo checkout (no npm script there — run the synced copy;
# auto-detects that repo's origin):
node scripts/.claude-skills/ensure-branch-protection.mjs            # dry-run
node scripts/.claude-skills/ensure-branch-protection.mjs --apply    # write
```

Requires the `gh` CLI authenticated with **admin** on the target repo.

**Strengthen-only, by design.** The tool sets the flag on an **existing**
status-check ruleset; it **never creates** protection where none exists. A
direct-push consumer with no PR/ratchet flow has nothing to strengthen and is
left as-is (imposing a PR workflow there is a *workflow* change, not a safety
fix). Idempotent — re-running is a no-op once strict is on. Add
`protect:main:apply` to a new consumer's adoption checklist.

> **Not automatic on `git clone`.** Server-side settings can't be applied by a
> clone — git has no post-clone hook, and a clone must not be able to silently
> change a repo's settings. So this is a **one-command setup step**, not a hook.
> Background + the general invariant: memory
> `project_baseline_ratchet_needs_branch_current`.

## Troubleshooting

### Sync aborts on `.gitignore` malformed marker

The managed-block manager fails-fast on malformed marker state (duplicate
blocks, orphan markers, out-of-order markers). If sync aborts with a
message like:

```
ABORT  .gitignore preflight: .gitignore has orphan begin marker at line 42
```

…manually consolidate the markers in `.gitignore` (delete the orphan) and
re-run sync.

### Sync aborts on "unowned collision"

The sync preflight scans every destination it intends to write. If a
file already exists at that path AND isn't in the prior manifest, it's
flagged as foreign. This protects you from sync accidentally
overwriting consumer-owned files at the same path.

Resolution: identify whether the file is yours or stale. If yours, move
it out of `scripts/.claude-skills/`. If stale (e.g. from an aborted
migration), delete it and re-run sync.

### Mid-sync crash recovery

If sync crashes after writing some files but before completing, you'll
see `scripts/.sync-in-progress.json` left behind. The next sync run
detects this and treats listed destinations as "owned by the
interrupted prior run", re-attempting writes idempotently. No manual
recovery needed.

### Modified tracked files in legacy removal

`remove-legacy-synced.mjs` aborts by default when it detects modified
tracked files (i.e. files where your working tree differs from the
git index). This protects against destroying in-flight work.

To proceed anyway (only if you're sure you don't want the modifications):

```bash
node scripts/.claude-skills/lib/remove-legacy-synced.mjs \
  --consumer-root . --legacy-manifest /tmp/legacy-manifest.json \
  --force-dirty
```

The `--force-dirty` flag is logged in the JSON summary so PR reviewers
can see it was used.

## Private / corporate consumers (keep the name out of this public repo)

`scripts/lib/consumer-repos.mjs` is committed to this **public** repo, so don't
add a corporate consumer there. Instead create a **gitignored local override**
on the dev machine:

```bash
cp scripts/lib/consumer-repos.local.example.json scripts/lib/consumer-repos.local.json
# edit: { "repos": [ { "name": "audit-loop", "alias": "work", "path": "../audit-loop" } ] }
```

`path` is absolute or relative to the repo root; the consumer must sit beside
this clone (e.g. `C:\GIT\claude-engineering-skills` + `C:\GIT\audit-loop`).
`consumer-repos.local.json` is gitignored and never leaves the machine; local
entries merge into `--target` resolution (and win on alias collision).

## Keeping a consumer updated (one-directional)

Sync is **canonical → local clone → consumer**. Nothing pushes back to
`claude-engineering-skills`, and nothing auto-commits the consumer. One command
pulls canonical + re-hydrates the consumer:

```bash
npm run sync:refresh -- --target work          # pull canonical, sync into the consumer
npm run sync:refresh -- --target work --no-pull # sync only (offline / pinned clone)
```

It prints the consumer's tracked changes (skill `.md`, prompts, manifest,
migrations) so you can review and `git commit && git push` them to the
consumer's OWN remote by hand. The synced `scripts/.claude-skills/**` tooling is
gitignored on the consumer, so it never appears in that push (re-hydrate a fresh
clone with another `sync:refresh`). **Never edit the synced tooling in the
consumer — fix it upstream here and re-sync.**

## Two ways to deploy this bundle

There are two distinct shapes — pick by whether the target repo has **its own
code** worth keeping.

### A) As a consumer (layer the skills INTO an existing repo)
The repo has its own application code; you want `/plan`, `/audit-code`, `/ship-checked`,
etc. available inside it. Use the sync flow above (`npm run sync:refresh --
--target <alias>`). Tooling lands gitignored under `scripts/.claude-skills/`;
only skill `.md` + config are tracked. This is the right shape for
`wine-cellar-app`, `ai-organiser`, and any product repo.

### B) As a private fork/mirror (the bundle IS the repo, on a private remote)
The target repo has **nothing of its own** — it exists only to run this bundle
(e.g. an old, redundant tooling checkout you want to retire). Don't make it a
thin consumer (you'd get a near-empty repo). Instead make it a fork that tracks
this canonical repo as `upstream` and pushes to your private remote as `origin`:

```bash
git clone <canonical-url> <repo>
cd <repo>
git remote rename origin upstream          # canonical (read-only, pull updates)
git remote add origin <your-private-url>    # your backup remote (push here)
git push -u origin main --force             # replaces any old unrelated history

# stay updated — one-directional, no automation:
git pull upstream main      # latest canonical
git push origin main        # mirror to your private remote
```

#### Keeping a *shared* fork updated — `npm run update-auditloop`

The two-line "stay updated" recipe above is the **owner's** flow: it ends in a
push to a private remote, so it belongs to whoever owns that remote. When several
people clone the fork, they need the other half — update my clone, touch no
remote — and they need it to be one command:

```bash
npm run update-auditloop
```

It fast-forwards the current branch from its configured upstream, reinstalls
dependencies when they need it, verifies the generated skills, and **never
pushes**. There is no push code in the script, and the test suite asserts that on
the commands actually issued rather than on the source reading well.

What it will not do, deliberately: it refuses a dirty tracked tree, refuses a
detached `HEAD`, and never merges, rebases, resets, stashes, or force-updates to
resolve divergence. A fork's `main` should hold no local commits; when it does,
that is a fact for a human, not something a script should quietly paper over.
Untracked and gitignored files (`.env`, `consumer-repos.local.json`, local notes)
do **not** block an update.

The dependency step runs `npm ci` — never `npm install`, which can rewrite the
lockfile and leave the tree dirty for the *next* update — under either of two
conditions: the pull changed `package.json`/`package-lock.json`, **or**
`npm ls --depth=0` reports an unhealthy tree. The second condition is the one
that matters in practice: if an earlier run fast-forwarded and then died during
install, `HEAD` is already current on the retry, so only the health check can
still spot the broken tree.

A `skills:check` failure is reported as a warning and still exits `0`. It
describes the commit you just pulled, not anything you did — report it upstream
instead of regenerating locally.

Exit codes: `0` updated (including the advisory skills warning) · `1` dirty tree,
detached `HEAD`, pull failure, or dependency failure · `2` bad arguments.

**Not the same command as `sync:refresh`** — the distinction is worth holding
onto, because both sound like "update my skills":

| | updates | use when |
|---|---|---|
| `npm run update-auditloop` | **this clone of the bundle**, from its own upstream | the bundle IS the repo (shape B) |
| `npm run sync:refresh -- --target <alias>` | a **separate product repo**, by copying the bundle into it | the skills are layered into your app (shape A) |

Teammates on a clone that predates this command need one manual bootstrap
(`git pull --ff-only && npm ci`) to acquire it; every update after that is the
one-liner.

Secrets live in a gitignored `.env` (or `~/.audit-loop.env`), so they never
reach either remote. The fork is fully self-contained + runnable from a fresh
clone — including the Azure work profile, which ships in this bundle. Keep the
fork's `main` identical to upstream (no local commits on `main`) so pulls stay
fast-forward; put any machine-specific config in the gitignored `.env` or the
gitignored `consumer-repos.local.json`, not in tracked files.
