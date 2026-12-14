# Consumer adoption: Linked git worktrees

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Linked git worktrees — the tooling tree is not there

**Caught at push time (2026-12-06).** CES's own `prepush-check` and, since managed hook v20, a **consumer's managed pre-push hook** (re-run `npm run hooks:install -- --target wine` (your consumer's alias) after the sync; the probe is the synced `scripts/.claude-skills/worktree-hydration-check.mjs`, found in the worktree, else the main checkout, else the source checkout) refuse an unhydrated checkout BEFORE the audit and `.githooks/pre-push.local` (CES: before the lease and the sandbox): `pre-push NOT RUN`, each remedy once (`npm ci`, `npm run skills:hydrate`, and your own), exit 1, nothing verified. It checks `node_modules` (every declared dependency, and each npm workspace's, must resolve as Node resolves it), `scripts/.claude-skills/` (consumers only) and any generated input you declare in the tracked `.worktree-required-inputs.json`: `{"inputs": [{"path": "public/index.html", "remedy": "npm run prebuild"}]}`. A malformed declaration is itself a refusal. In a linked worktree it also refuses a STALE hydrated tree: the bundle stamp (`commitSha` in `scripts/.sync-manifest.json`) must equal the main checkout's, else `npm run skills:hydrate` (re-run it in each worktree after a re-sync). Code: `scripts/lib/worktree-hydration.mjs`, probe `scripts/worktree-hydration-check.mjs`, hook block `scripts/lib/prepush-hydration-block.mjs`.

**Symptom.** Any synced command dies with a bare Node error carrying no
diagnosis:

```
Error: Cannot find module 'C:\repo\.claude\worktrees\my-branch\scripts\.claude-skills\check-context-drift.mjs'
  code: 'MODULE_NOT_FOUND'
```

**Why.** `scripts/.claude-skills/` is gitignored by design (consumers never
commit synced files), and `git worktree add` never populates ignored paths.
The tree is present in the main checkout and absent in every linked worktree.

What makes it a trap rather than an inconvenience is that **only tracked content
is guaranteed to reach a worktree**, and the bundle straddles that line.
Measured across three live worktrees of one consumer, 2026-08-13:

| worktree | `.claude/skills/` | `.claude/hooks/` (ignored half) | `scripts/.claude-skills/` |
|---|---|---|---|
| harness-created | present | present | **absent** |
| harness-created | present | present | **absent** |
| `git worktree add` by hand | absent | absent | **absent** |

Claude Code copies `.claude/` into the worktrees it creates, ignored files
included; a hand-made `git worktree add` copies nothing ignored. So in a
harness-created worktree the synced **SKILL.md arrives and the tooling it
instructs does not** — same class as the `check-cli-flags` /
`check-npm-run-args` gaps recorded above (the instruction ships, the tool does
not), on a new axis: *location* rather than bundle contents. In a hand-made
worktree neither arrives, which is less confusing but no more usable.

The design consequence, and the reason the remedy below is shaped the way it
is: **anything that has to be present in every worktree must ride on tracked
content.** `package.json` qualifies. A synced script does not, and neither does
a `.claude/` hook — which is why there is no auto-detector here. Reported by a
consumer 2026-08-13.

It affects the whole synced surface, not one script: every
`scripts/.claude-skills/*.mjs` that an npm script or a SKILL.md step names
(`check-context-drift`, `ship-commit`, `cross-skill`, `visual-audit`,
`symbol-index/*`, …). `/ship-checked` fails on its **first** command — Phase 0's
`detect-stack` — before reaching the `context:check` most people notice.

### Do NOT sync into a worktree

`npm run sync -- --target-path <worktree>` looks like the remedy and is not.
Verified 2026-08-13 against a live consumer worktree: it aborts with
`would ABORT — 1 unowned collision(s)`, because the ownership manifest
(`scripts/.sync-manifest.json`) is itself gitignored and therefore absent
there — so **every worktree reads as a fresh repo full of unowned files**.
`--adopt-orphans` clears the abort by overwriting *tracked* files (in the
reporting consumer, a committed `.audit-loop/expected-schema.json`). Don't.

### Shipping FROM a worktree — the private registry (fixed 2026-08-28)

The same class, on the source side, and it cost a consumer a stale bundle before
it was found. `scripts/lib/consumer-repos.local.json` — the gitignored registry
naming private/corporate consumers that must not appear in this public repo — is
absent from every linked worktree, because `git worktree add` copies only
tracked content. A `/ship-checked` from a worktree therefore resolved **only** the two
committed `BASE_REPOS` and printed:

```
Sync complete
  Targets: 2/2 reached  Created: 2  Updated: 78  Unchanged: 1420  Errors: 0
```

`2/2` was true of the list it built and silent about the list it should have
built, so a private consumer went stale with nothing in the push output to hint
at it. Note this is the *second half* of the 2026-07-30 fix: that one anchored
the registry's consumer **paths** to the main checkout, but the lookup of the
**file listing them** was left behind on `import.meta.dirname`.

`consumer-repos.mjs` now looks in the running checkout first and falls back to
`<main-checkout>/scripts/lib/`, so a worktree inherits the main checkout's
registry. Falling back — rather than committing the registry — is the only
option that keeps private consumer paths out of a public repo, which is the
whole reason the file is gitignored. When the fallback is used, the sync says
so, in both real and `--dry-run` runs:

```
  Private consumer registry read from the MAIN checkout (this worktree has none): …
```

That line exists because **no count can report a list that was silently short** —
`N/N reached` counts the list it was handed. If you are shipping from a worktree
and a private consumer matters, check the target list (`→ <name>` lines), not
the summary.

### Remedy 1 — hydrate the worktree (preferred when working there)

> **This page does not reach a consumer — the skill files do.** `docs/runbooks/`
> is not in the sync's `CORE_ASSETS`, so in a consumer repo this runbook is
> simply absent, and in an unadopted one the `skills:hydrate` script is absent
> too. A reader who hit the failure and followed the old preflight pointer
> therefore found nothing at either end and concluded no remedy existed —
> reported 2026-08-27 after a session of manual workarounds. Since then the
> worktree-preflight marker block in every SKILL.md names the tracked bootstrap
> **by path**, and `references/worktree-preflight.md` beside it carries the script
> below, so a blocked reader needs nothing but the skill in front of them.
> This page keeps the rationale — the part they do not need while blocked.


Copy the main checkout's tree. The destination is gitignored in the worktree
too, so nothing tracked is touched, and plain `npm run <script>` then works
unchanged — which is why this beats rewiring every npm script to be
worktree-aware.

Add one script to the consumer's `package.json`. `package.json` is tracked, so
it is present in every worktree — that is what makes this bootstrappable at all:

```json
"skills:hydrate": "node .audit-loop/hydrate-bootstrap.mjs"
```

**Commit `.audit-loop/hydrate-bootstrap.mjs` with the rest of the sync's output.**
The sync writes it (source: `scripts/hydrate-bootstrap.mjs`), and it is TRACKED,
like the migrations beside it — that is how it reaches a worktree that has no
`scripts/.claude-skills/` yet. Until it is committed, a worktree made from HEAD
does not have it; `doctor` (`hydration/remedy-missing`) and the sync's end-of-run
summary both say so. A worktree whose branch predates that commit can still be
hydrated by running the main checkout's copy by path from inside it, with `$MAIN`
set to the main checkout's path: `node "$MAIN/.audit-loop/hydrate-bootstrap.mjs"`.

Then, in the worktree:

```bash
npm run skills:hydrate
npm run skills:hydrate -- --dry-run   # what would be added, updated and deleted; writes nothing
```

Properties worth knowing, each pinned by `tests/hydrate-bootstrap.test.mjs`:

- In the **main checkout** it is a no-op that says so — it never re-syncs, and
  never masks a stale bundle as a fresh one. The check compares **real** paths, and
  it still exits 1 when the main checkout's own stamp is absent or malformed.
- With **no tooling in the main checkout** it exits **1** naming the path,
  rather than leaving you with a half-populated tree.
- With **no bundle stamp, or a malformed one** (anything the sync's manifest
  schema rejects, or no hex `commitSha`) it exits **1** before writing anything (fail-closed since
  2026-11-28; it used to copy and warn, and two consumers' worktree sessions ran
  on tooling that could not say which upstream commit it came from). A valid
  stamp's sha is printed.
- It **refuses every symlink or junction** — at `scripts/`,
  `scripts/.claude-skills/`, the stamp, or anywhere inside either tree. A copy or
  delete through a link reaches another tree; one consumer lost a `node_modules`
  that way. Every write and delete re-checks that its target resolves inside the
  worktree. Remove the link and re-run.
- It **converges, not just overlays**: entries the source no longer has are
  pruned (by name in the report), including a file that became a directory or
  the reverse.
- It **reports each item by name with counts** (`N files - a added, u updated,
  s unchanged, p pruned`, then the stamp). `--json` prints one object.
- It **refuses while a sync is writing the source** (its lock or in-progress
  journal present), serialises hydrations of one worktree with
  `scripts/.hydrate.lock`, and, if the source stamp changed while it copied,
  leaves the worktree **without** a stamp rather than with one that may not
  describe it.
- It **copies, so it can go stale.** Re-run it in each worktree after a
  re-sync from `claude-engineering-skills`.

**The old inline `node -e` one-liner is retired.** It lived in each consumer's
`package.json`, which the sync never edits, so every published revision stayed
wherever it was pasted; it exited 0 without a stamp and copied and deleted
through links. `doctor` reports a known copy of it as `outdated` — replace it
with the entry above.

### The manifest travels with the tree (fixed 2026-09-07)

`scripts/.sync-manifest.json` is a **sibling** of `scripts/.claude-skills/`,
gitignored by the same rule that makes hydration necessary — so a hydrator that
thinks in terms of "the tooling tree" copies the code and leaves the provenance
behind. Every hydrated worktree then ran with no bundle stamp:
`readBundleStamp` returns `null`, so an upstream report files as
**"version unknown (no-stamp)"** and cannot be aged against the source, its
affected path cannot be ownership-checked, and `doctor`'s orphan and staleness
probes both go blind. The symptom is invisible in the line an operator reads —
`ok: true, created: true`, with the nulls in a JSON blob beside it.

Reported by a consumer 2026-09-07 (upstream 5bc7ff30) whose own hand-rolled
hydrator had made the identical omission independently, which says the split is
easy to miss rather than that one consumer got it wrong. The bootstrap (and
`scripts/skills-hydrate.mjs`, which delegates the copy to it) carries both items
and, since 2026-11-28, refuses to hydrate at all when the stamp is absent or
malformed.

**This does NOT make a worktree able to run `sync-isolation-verify`** — the
opposite. The manifest records what the last sync wrote to the MAIN checkout's
disk, so comparing it against files hydrate just copied reports agreement it
manufactured. That refusal used to happen by accident (no manifest ⇒
`manifest missing` ⇒ exit 2); it is now explicit, and `runGates` rejects a
proven linked worktree at `preflight` naming the main checkout as the remedy.

Node-only, no dependencies: `node <file>` survives both `sh` and `cmd.exe`,
which a `$(…)` shell substitution in an npm script does not. It assumes the common
git dir's parent *is* the main checkout — true for a normal repo, wrong for a
bare-repo-plus-worktrees layout.

> **`node_modules` is the second gitignored absence, and hydrating does not
> cover it.** A worktree *nested* inside the checkout — which is where Claude
> Code puts them, `.claude/worktrees/<name>` — is fine: Node walks up and finds
> the main checkout's copy (`prepush-sandbox.md` §2.2). A worktree created
> OUTSIDE the tree (`git worktree add ../my-branch`) has no upward path to it,
> and the hydrated tooling then dies on `Cannot find package 'dotenv'` instead.
> Verified both ways 2026-08-13: identical commit, `npm run context:check` clean
> in the nested worktree and `ERR_MODULE_NOT_FOUND` in a `C:/tmp` one. Run
> `npm install` there, and **do not hand-link `node_modules`** — that hides the
> resolution bug from the next person.

### Remedy 2 — one-off, without hydrating

Run the main checkout's **script file** while keeping cwd in the worktree
(bash / Git Bash; not `cmd.exe`):

```bash
node "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/scripts/.claude-skills/check-context-drift.mjs" --strict
```

### The cwd trap — do not `cd` to the main checkout

Reaching for the main checkout by changing directory into it silently changes
*what is being measured or written*:

- `ship-commit.mjs` and `cross-skill.mjs` would read the main checkout's HEAD,
  branch and `commit_sha` — committing and attributing the wrong tree.
- `check-context-drift.mjs` takes its repo root from **cwd**
  (`path.resolve(args.repo || '.')`), so a clean result obtained from the main
  checkout describes the main checkout, not the branch you are shipping. Pass
  `--repo <worktree>` if you must run it from elsewhere.

**`.env` is the one thing you no longer have to `cd` for** (fixed 2026-08-15).
It is gitignored, so it exists only in the main checkout — and every CLI used to
load it with `import 'dotenv/config'`, which reads `${cwd}/.env` and nothing
else. From a worktree that found nothing, so the command ran with no
`OPENAI_API_KEY`, no `AUDIT_DB_URL`, and no error: the tell is a **failure with
zero latency**, because nothing was ever called. Entry points now import
`lib/load-env.mjs`, which walks up and then asks git for the main worktree root
(`--git-common-dir`), so the main checkout's `.env` is found from a worktree,
from a subdirectory, and from a worktree stored outside the checkout entirely.

Do not "fix" this by copying `.env` into a worktree — you get a second copy that
drifts from the first, and the copy is what a stale credential incident is made
of.

### Pre-push hooks: fail loudly, do not skip

A guard of the shape below — the natural thing to write, and present in a real
consumer's `.githooks/pre-push.local` — degrades to a **pass** in a worktree:

```sh
if [ -f "$GATE" ]; then node "$GATE" --gating || exit $?; else echo "skipped"; fi
```

The push proceeds ungated and the run reads clean. That is the sandbox-honesty
rule (AGENTS.md): a check that can go green having checked nothing needs to
fail, not skip. Resolve the gate against the common git dir, or exit non-zero
naming `npm run skills:hydrate`.

### Running `/fleet` sessions without permission prompts

Concurrent sessions stall on a prompt for fleet's own CLI unless the repo
allows it. Add a project allow rule to the committed `.claude/settings.json`:

```json
{ "permissions": { "allow": ["Bash(node scripts/.claude-skills/fleet.mjs:*)"] } }
```

It names no personal folder, so it is safe in a public repo (personal paths
belong in the gitignored `.claude/settings.local.json`). It does not change how
the host delivers messages between sessions whose permission modes differ:
that is host behaviour, which is why `/fleet` coordinates through `fleet next`
and directives in the shared registry instead of messages
(`.claude/skills/fleet/references/coordination.md`).
