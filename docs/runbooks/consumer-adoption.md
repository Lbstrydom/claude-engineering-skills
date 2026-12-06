# Consumer-repo adoption

Guide for adopting `claude-engineering-skills` in a new consumer repo, and
for the one-time migration from the pre-isolation layout to the
`scripts/.claude-skills/` isolated layout.

---

## When to adopt

If you maintain a repo where you want Claude / Copilot / Cursor to use the
engineering-skills suite (`/plan`, `/audit-code`, `/audit-plan`,
`/persona-test`, `/click-test`, `/ux-lock`, `/ship-checked`, `/brainstorm`), and
you have a local checkout of `claude-engineering-skills` somewhere on your
machine, you can adopt the bundle into your repo.

This is **a per-developer-machine setup**. The synced tooling tree is
gitignored on the consumer side — it doesn't get committed and won't be
present on a fresh clone until you re-sync.

---

## Diagnostics — the doctor

> **Sync-contract verdicts (cluster B, 2026-10-25).** `check-setup` (and so the doctor) now **FAILS**, with the exact install
> command for your package manager, when a required bundle package is not durably declared in `package.json` — the sync only
> ever warned. A diverged file that is byte-identical to an *earlier* upstream version is replaced quietly as a stale snapshot
> (looked up in the source repo's history; any git doubt keeps the refusal). `sync:pr` says `clean-bundle-differs` /
> `clean-unverified` rather than `clean` when the consumer's bundle stamp is not the source's current commit, and commits the
> sync-managed `.gitignore` block (only when it is the sole change to that file). `upstream fix --commit` run in a consumer
> fetches the upstream commit before storing it.

Hitting friction? Before reaching for any of the scattered checks below
(sync isolation, worktree preflight, setup, azure/runner doctors — each is
still documented in its own section further down), run the **one** command
that covers every known adoption-friction class:

```bash
# RECOMMENDED — pinned to an immutable commit, once you know a good one
npx github:Lbstrydom/claude-engineering-skills#<sha> doctor [target-repo]

# once hydrated — inside the consumer repo
node scripts/.claude-skills/doctor.mjs

# quick, from anywhere, no hydration needed — resolves the default branch
# TIP at request time; prefer the pinned form above once you can
npx github:Lbstrydom/claude-engineering-skills doctor [target-repo]
```

`npx` is a stage-0 bootstrap prerequisite (Node.js + npm on YOUR machine), independent of
whatever package manager the target repo itself uses (round-3 audit M2/M12) — it runs
before any target-repo package manager can even be detected. The two `node scripts/…`
forms above use whichever manager already hydrated `scripts/.claude-skills/`.

Every finding carries a `Fix:` line. Advisory by default (exit 0 — findings
are payload, not failure); pass `--gate` for a CI-style exit code, `--json`
for machine-readable output, `--only <id,id,...>` to narrow what's printed
(never what `--gate` checks), `--consumer-root <path>` to diagnose a repo
other than the one the code runs in (`install.mjs doctor <target>` always
passes this explicitly).

**Two acquisition stages, two different trust properties — this is why the
pinned form is the recommended default, not just a "security-sensitive"
footnote.** `npx github:...` fetches this installer via npx's own spec
resolution (stage 0). An UNPINNED spec (no `#<sha>`) resolves the default
branch's TIP at request time — mutable, not integrity-verified —
and `install.mjs`'s `--ref` flag cannot protect this stage at all: it is
parsed only after the code stage 0 already fetched is running. `--ref` (or
the default branch) IS then resolved to an immutable SHA before
`install.mjs` acquires the bundle `doctor.mjs` runs from (stage 1) — that
part is reproducible regardless. The `#<sha>` form pins BOTH stages at once,
using nothing but an ordinary npx capability:
`npx github:Lbstrydom/claude-engineering-skills#<sha> doctor [target-repo]`.
Prefer it whenever you can supply a known-good commit; reach for the
unpinned form only for a quick, low-stakes first look.

**Closing an upstream report** (`cross-skill.mjs upstream fix|wont-fix`)
requires `--disposition probe:<doctor-probe-id>|test:<tracked-test-path>|exempt:<reason>`
— naming the doctor probe that now detects the failure class, the
regression test that closes it, or a written reason neither applies.
Ratcheted in `npm run check` by `upstream:coverage:gate`; see
[Reporting an upstream bug](#reporting-an-upstream-bug--file-it-dont-paste-it) below.

---

### GitHub token permissions — stop rediscovering the 403

`check-setup` (and the doctor's `machine/github-permissions` probe) reports
which GitHub token you are actually using and which permissions it holds:

```bash
node scripts/.claude-skills/check-setup.mjs
```

Every consumer running `/ship-checked`, `/audit-code` or `cross-skill.mjs` eventually
hits a `gh` command that dies on a bare `403`, and each one rediscovers by
trial and error which permission was missing. GitHub already answers that
question on every REST response — it is just not printed anywhere a human
looks. Measured 2026-08-28 with `gh api -i`:

```
repos/{owner}/{repo}/commits/main/check-runs → 403
X-Accepted-Github-Permissions: checks=read
```

The header comes back on `200`s and `403`s alike, so the section probes a
table of **read-only** endpoints and reads the required permission back out
of the response. **Permission names are never hardcoded** — a hardcoded table
is a claim about GitHub's authorization rules that nothing keeps current, and
it would drift silently the next time GitHub re-partitions a permission.

Two credential models, two headers, both handled (a classic `gho_`/`ghp_`
token gets **no** `X-Accepted-Github-Permissions` at all — verified live):

| Token | Required-access header | Granted set |
|---|---|---|
| Fine-grained PAT / App | `X-Accepted-Github-Permissions: checks=read` | probe outcome per endpoint |
| Classic PAT / OAuth | `X-Accepted-Oauth-Scopes: repo` | `X-Oauth-Scopes` on any response |

Reading what it tells you:

- **GRANTED / MISSING / UNKNOWN.** `403` is MISSING. `404` is deliberately
  UNKNOWN, never MISSING: GitHub answers `404` both when a fine-grained token
  cannot see a resource at all and when the resource genuinely does not exist
  (a repo with no branch protection). Calling that MISSING would send you to
  fix a permission that was never the problem.
- **Write access is documented, never probed.** Every endpoint that would
  prove a write permission has a side effect — dispatching a workflow, opening
  a PR, filing an issue. A setup doctor must not change what it inspects, so
  the write requirements are printed as a table and left untested.
- **Nothing here blocks.** Findings are PASS/WARN/INFO and never touch the
  exit code. A backend-only consumer that never opens a PR is correctly
  configured without `pull_requests=read`. The probe is `class: 'machine'` in
  the doctor for the same reason: it reads account state, not repo state.
- **No token at all is an INFO, not a warning.** A consumer that does not talk
  to GitHub has not misconfigured anything.

#### The token-source trap

The section names the source it used — `GH_TOKEN` (shell export),
`GITHUB_TOKEN`, the repo `.env`, or `gh`'s keyring — and, when more than one
is present, compares their **identities** (via `GET /user`) rather than their
values, which are never printed:

```
[PASS] Token source  GH_TOKEN (shell export) — OAuth token
[PASS] Authenticated as  Lbstrydom  (OAuth scopes: gist, read:org, repo, workflow)
[WARN] Multiple GitHub tokens configured, and they are DIFFERENT accounts
       GH_TOKEN (shell export) -> Lbstrydom; `gh` keyring -> louis-strydom_wartsila
```

This exists because a consumer lost significant time to exactly this: the
repo `.env` held one token while `gh` silently used a *different* keyring
token with different permissions, and nothing ever compared the two — so
every hour of debugging went into permissions on the token that was not being
used. `gh`'s own precedence is `GH_TOKEN` > `GITHUB_TOKEN` > keyring; the
repo `.env` is invisible to it entirely.

To make the keyring answer honestly, `gh auth token` is invoked with
`GH_TOKEN`/`GITHUB_TOKEN` scrubbed from its environment — `gh` echoes those
back when set, which would make the two sources agree by construction and the
warning could never fire.

**When the split is deliberate**, declare it in the repo's `.env` rather than
learning to ignore the warning:

```bash
# accepted values: shell | dotenv | keyring
GH_TOKEN_SOURCE_EXPECTED=dotenv
```

This is a **checked declaration, not a mute**. While it holds, the finding drops
to INFO and the source line is annotated `[declared: …]` — so a live marker looks
different from one that was silently ignored, which is what a typo in the
variable *name* would otherwise produce. The day the declared source stops
winning, it warns *harder* than the generic case, naming the intent no longer
being met; an unrecognised *value* is reported as invalid rather than accepted as
an opt-out. The declaration governs which token this tooling uses and cannot
change `gh`'s own precedence, so the INFO still states that a bare `gh` command
runs as the keyring account unless the `.env` token is exported.

### Store reachability, and telling new developers how to get a store

`machine/store-reachability` gives the audit store its own verdict, so a store
nobody can reach stops looking like "the tooling is fine, it just has no
history":

| Verdict | Meaning | Status |
|---|---|---|
| `reachable` | a connection was made and `SELECT 1` answered | pass |
| `configured-but-unreachable` | a DSN is configured and the store did not answer (cause: unreachable, TLS, auth, …) | warn |
| `unconfigured (local-only)` | no DSN anywhere; the tooling runs local-only | warn |

It is a `machine` probe: it describes this developer's network and tunnel, so it
advises and never gates a push. The detail never carries a host or a DSN.

How to get a store on a private network is organisation-specific (access
approval, a cloud CLI, a tunnel), and upstream deliberately knows none of it. A
consumer commits **`.audit-loop/store-setup.json`** and the doctor prints it
whenever the verdict is not `reachable`:

```json
{ "check": "pwsh tools/audit-store/setup-audit-store.ps1 -DryRun", "docs": "tools/audit-store/README.md" }
```

Both keys are optional, each at most 300 characters, no control characters.
`check` is **printed for a human to run, never executed** by the doctor. A file
that is present but unusable is reported as such (never as absent), and the file
must be committed — `.audit-loop/` is not ignored wholesale, so it travels with
every clone.

#### A store that must never be queried from outside: `"upstreamReachable": false`

If your organisation's policy forbids any read of the store from outside it, say
so in the same file (alone, or beside `check` / `docs`):

```json
{ "upstreamReachable": false }
```

The upstream maintainer's fan-out (`upstream:queues`, `stores:drift`) then **never
queries** that consumer: it is listed as `unreachable-by-policy <alias>` on every
path, never counted as an empty queue, and never added to a total. The value must
be a JSON boolean; anything else (`"no"`, `0`) is a problem, never coerced, and
an unreadable or malformed file is treated as private (`policy-undeterminable`) —
a typo in a privacy declaration must not become a query of the store it protects.
If another consumer resolves to the same store, that store is refused as
`shared-with-policy-consumer` rather than read through the other consumer. Your
own `doctor` prints `upstream: unreachable-by-policy` so you can see the
declaration took effect. Absent or `true` behaves exactly as before.

---

## Runtime prerequisites — and non-Node consumers

**The consumer repo does NOT have to be a Node repo.** The bundle ships in two
independent halves, and only one of them needs a Node runtime:

| Half | Needs | Works in a Python / Go / Databricks repo? |
|---|---|---|
| `.claude/skills/**` (skill `.md`) | nothing — Claude Code reads the markdown directly | **Yes, fully** |
| `scripts/.claude-skills/**` (`.mjs`) | Node + the bundle's deps resolvable from the consumer | **No** — see Tier 2 below |

The **target language is irrelevant to the skills' value** — `/audit-code`
sends a diff to GPT, and a Python diff audits exactly as well as a TypeScript
one; `/plan` is language-agnostic. What the `.mjs` half needs is a *runtime*,
not a matching language.

### Your package manager — npm, pnpm, yarn or bun

Nothing to configure: sync detects it from your repo and uses it. Detection is
evidence-ordered — the `packageManager` field in `package.json` first (an
explicit declaration, and what corepack itself obeys), then a lockfile, then npm
as the fallback. Carrying two lockfiles is reported rather than silently
resolved, because whichever one loses is somebody's broken CI.

This matters more than it sounds. Until 2026-08-15 dependency install was
hardcoded to `npm install --save-dev`, which in a **pnpm** repo is not a slower
route to the same place:

- pnpm's `node_modules` is a symlink farm over `.pnpm/`; `npm install` writes a
  flat tree beside it and updates `package-lock.json`, which pnpm ignores.
- `pnpm-lock.yaml` is untouched, so your next `pnpm install --frozen-lockfile`
  removes what npm added.
- Under pnpm's strict layout only **direct** dependencies get a top-level entry,
  so a package npm hoisted into place stops resolving once pnpm rebuilds.

The symptom is a dependency that works locally, fails in CI, and repairs itself
on the next sync — with nothing to attribute it to.

pnpm and yarn are driven through **corepack**, which ships inside Node, so
neither has to be on your `PATH` and a pinned `packageManager` version is
honoured. It also sidesteps a Windows-only trap: `pnpm`/`yarn`/`npx` on `PATH`
are `.cmd` shims, and Node ≥ 22.19 refuses to spawn a `.cmd` without a shell
(CVE-2024-27980 hardening). The `npx` fallback for `/ux-lock`'s Playwright
runner had been dead on Windows for exactly this reason; it now uses your
manager's own fetch-and-run verb (`npx` / `pnpm dlx` / `yarn dlx` / `bun x`).

One-shot install works under any of them:

```bash
npx github:Lbstrydom/claude-engineering-skills <dir>
```

```bash
pnpm dlx github:Lbstrydom/claude-engineering-skills <dir>
```

### The three adoption tiers

**Tier 1 — full sync (consumer has `package.json` + installed deps).**
The documented default. Everything in "What gets installed where" applies;
`node scripts/.claude-skills/X.mjs` resolves the bundle's imports from the
consumer's own `node_modules`. `npm run sync` installs them for you
(`ensureAuditDeps`) — you do not maintain the list.

> **The dependency set is DERIVED, not written down.** `requiredDeps()` in
> [`scripts/lib/install/deps.mjs`](../../scripts/lib/install/deps.mjs) computes
> it from the bundle's own import closure; `OPTIONAL_DEPS` beside it is the only
> hand-curated part (a semantic judgement the graph can't make: does absence
> degrade a feature or break an import?). To see the current set:
>
> ```bash
> node -e "import('./scripts/lib/install/deps.mjs').then(m=>console.log(m.requiredDeps().join('\n')))"
> ```
>
> This used to be a hardcoded list here and in `REQUIRED_DEPS`, and it drifted:
> on 2026-07-20 the bundle imported 17 packages against 10 declared. The gap
> was invisible until a consumer hit `ERR_MODULE_NOT_FOUND` at runtime —
> `@babel/traverse` aborted `/audit-plan` in wine-cellar-app before its first
> API call (upstream#57). Do not reintroduce a copy of the list; it will rot
> the same way. `tests/install-deps-contract.test.mjs` guards the derivation.

**Tier 2 — skills-only + source-repo driving (consumer has no `package.json`).**
The markdown half installs and works. The `.mjs` half lands but is **inert** —
nothing installs its deps, so every entry point fails to resolve on first
import. Recover the tooling half by running the scripts **from your
`claude-engineering-skills` checkout against the consumer's cwd**:

```bash
# from the CONSUMER repo's root (e.g. a Databricks / Python repo).
# PLAN_FILE = the plan you are auditing, relative to the consumer root.
PLAN_FILE=$(ls docs/plans/*.md | head -1)
AUDIT_ALLOW_FOREIGN_CWD=1 node C:/GIT/claude-engineering-skills/scripts/openai-audit.mjs code "$PLAN_FILE" --scope diff
```

```powershell
# PowerShell — set the source path and the plan once, then reuse them:
$SkillsRepo = "C:/GIT/claude-engineering-skills"
$PlanFile   = (Get-ChildItem docs/plans/*.md | Select-Object -First 1).FullName
$env:AUDIT_ALLOW_FOREIGN_CWD = "1"
node "$SkillsRepo/scripts/openai-audit.mjs" code "$PlanFile" --scope diff
```

`AUDIT_ALLOW_FOREIGN_CWD=1` is the **sanctioned** escape hatch, not a
workaround — see [`scripts/lib/assert-repo-root.mjs`](../../scripts/lib/assert-repo-root.mjs).
These scripts read their target from `process.cwd()`, so "script's repo ≠ cwd"
is the correct shape here. The consumer pre-push hook we generate uses the
identical pattern ([`install-prepush-hook.mjs`](../../scripts/install-prepush-hook.mjs)).
The source repo supplies the runtime and deps; the consumer supplies the code
under analysis.

> Prefer Tier 2 over adding a `package.json` to a repo that has no other
> reason to have one — a Node manifest in a Python repo is a lie about the
> project that every future reader has to decode.

**Tier 3 — private fork/mirror.** The bundle *is* the repo. See
"Two ways to deploy this bundle" §B below.

### The second axis: runtime ≠ language support

Tier is about whether the `.mjs` can **run**. It says nothing about whether a
given skill can **understand your code** — a separate axis, and the one that
surprises people:

> **Architectural memory (`arch:refresh` / `arch:render`) indexes JS/TS and
> Python.** [`symbol-index/refresh.mjs`](../../scripts/symbol-index/refresh.mjs)
> short-circuits unless `detectRepoStack` returns a stack in
> `ARCH_INDEXED_STACKS` (`js-ts`, `mixed`, `python`), emitting
> `reason: 'unsupported-stack'`; `arch:render` then writes its
> `repo-not-registered` stub. Python needs a Python >= 3.9 interpreter at
> refresh time (PATH, or `ARCH_INDEX_PYTHON`) — without one, every `.py` file
> is reported as **unparseable** in the coverage record, never as indexed.
> Java, C# and `.sql` are not indexed.

The `.mjs` half still has to RUN, so a Tier-2 consumer (no `package.json`)
cannot run `arch:refresh` itself however its code is written. Everything else
— `/plan`, `/audit-plan`, `/audit-code`, `/ship-checked`, and the browser lenses — is
language-agnostic and works regardless.

**Don't reason about this by hand — ask:**

```bash
node C:/GIT/claude-engineering-skills/scripts/skills-fit-check.mjs --repo-root .
```

It prints FITS / PARTIAL / MISMATCH per skill for the repo you point it at, and
is the authoritative answer — the architectural-memory verdict is coupled by
test to the extractor's real short-circuit, so it cannot quietly go stale.

`npm run sync` detects which tier a target is in and prints the applicable
mode. It **warns rather than aborts** on a Tier-2 target: the markdown half is
genuinely useful on its own, so refusing to sync would withdraw working value
to punish a missing `package.json`.

---

## What gets installed where

After adoption, your consumer repo's working tree contains:

| Where | What | Tracked? |
|---|---|---|
| `scripts/.claude-skills/` | All of the engineering-skills `.mjs` files (~250 files including transitive lib deps) | **NO** — gitignored via managed block |
| `.claude/skills/` | Skill `.md` files (Claude Code + Copilot Agent Skills read from here) | YES |
| `.vscode/mcp.json` | MCP server registrations (deep-merged with your existing values) | YES |
| root `.mcp.json` | **Opt-in**: shipped only if your `.sync-overrides.json` declares `"syncOptIn": [{"feature": "root-mcp-json", "reason": "…"}]`. Opted in, a server is written only where your `package.json` pins its package at an exact, installed version, as `node node_modules/<pkg>/<bin>` (never `npx`); the same rendering applies to `.vscode/mcp.json`. Not opted in: no file written or merged, gate 10 reads `not-applicable`. A copy an EARLIER bundle delivered (before 2026-11-23) to a consumer that has not opted in becomes the consumer's own file: it leaves `scripts/.sync-owned.json` and the managed `.gitattributes` line by design, the sync lists it as "no longer synced" but never deletes it (gc retires only the tooling dir, migrations and synced skills), so `sync:pr` never commits its removal. Delete it, keep it as yours, or opt in | YES |
| `.claude/hooks/`, `.claude/settings.json` | Claude Code hooks + settings (deep-merged) | YES |
| `scripts/.sync-manifest.json` | Authoritative file list + `layout: 'isolated'` | YES |
| `.audit-loop/migrations/*.sql` | Postgres-parity migrations (consumer applies via their own DB tooling, separate from any consumer-app Supabase migrations) | YES |

The skill `.md` files reference scripts via `node scripts/.claude-skills/X.mjs`
(the rewriter handles that on sync). Your `.vscode/mcp.json` is deep-merged,
not overwritten, so your custom MCP server registrations survive.

### May your own code `import` from `scripts/.claude-skills/`?

**No. Treat the synced tree as a process boundary, not a library.** Call it with
`execFileSync` / `spawn`; do not `import` from it in code you own.

Asked by a consumer (2026-07-20) who wanted `assertKnownFlags` from the synced
`lib/cli-io.mjs` and instead wrote a local copy with the same signature, worried
that a re-sync could break a DB-mutating operator script. **That instinct is
right**, and the reasoning generalises:

- **The tree is gitignored and overwritten wholesale.** An `import` from it is a
  dependency on a file your repo does not track, that no reviewer sees in a diff,
  and that the next `npm run sync` can change or remove. A rename upstream
  becomes a runtime failure in *your* script, and the GC pass deletes files that
  leave our payload.
- **It is absent on a fresh clone.** Nothing under `scripts/.claude-skills/` is
  committed, so a teammate who clones and runs your script gets
  `ERR_MODULE_NOT_FOUND` until they re-run sync from the source repo. A
  process-boundary call fails the same way but *loudly and locally*, at the call
  site, rather than at module load.
- **We do not version it as an API.** The synced modules are internal to the
  skills. They carry no deprecation policy, and we change signatures freely
  because the only supported callers are our own CLIs.

So: **copy the small helper, don't link it.** A forked copy is the intended
outcome here, not a workaround — it is tracked, reviewable, and stable across
syncs. Where a copy must stay behaviour-compatible with ours, the coupling that
matters is the *detector*, not the implementation: our `check-cli-flags.mjs`
recognises a guard by the name `assertKnownFlags`, so keeping that name is what
keeps a local copy compatible.

The reverse direction is unchanged and stricter: **never edit the synced copy
itself** — that is an upstream bug, fixed upstream and re-synced (see the
governance note in [AGENTS.md](../../AGENTS.md)).

---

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
in § "Linked git worktrees"; copy it from there, never from a paraphrase.)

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
git add -u   # picks up legacy file deletions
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

---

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

### Pre-push audit-hook refresh (2026-07)

If you installed the optional pre-push audit hook (`npm run hooks:install
--target <your-alias>`), **re-run it after a bundle update** to pick up the v2
plan-selection behaviour:

```bash
cd /path/to/claude-engineering-skills
npm run hooks:install -- --target <your-alias>
```

The hook is **version-stamped** (`# hook-version: N`) and the installer is
idempotent: a managed body is refreshed in place, an unmanaged (operator-authored)
pre-push hook is **refused, never clobbered**, and an already-current body is a
no-op. `npm run sync` does *not* auto-install git hooks (opt-in, per-consumer), so
this is a separate one-liner — surfaced as a reminder at the end of every sync.

**What v2 fixes**: the old body selected the newest `docs/plans/*.md` regardless
of its `Status:`, so it could re-audit a `Complete` plan on every push. v2 selects
via `check-plan-status.mjs --select` — only an *active* plan
(`Draft`/`Approved`/`In Progress`) is ever audited. A consumer that never
re-installs keeps the old behaviour — a strict improvement, never a regression.

The full version history is [`docs/reference/prepush-hook-changelog.md`](../reference/prepush-hook-changelog.md).

### Pre-push hook v17: plan-less audits, the snapshot, the invocation log (2026-11)

From the 2026-11-11 consumer feedback (theme 1). Re-install after the sync that
brings it (`npm run hooks:install -- --target <your-alias>`); the source checkout
must offer the `planless` and `snapshot` step capabilities, or the hook refuses.

- **No plan no longer means "refused" (or "skipped").** A code push the plan
  selector resolves no plan for — your `docs/plans/` is untracked, there is no
  `docs/plans/` directory in this worktree, or several plans are active and the
  push touches none — is audited **without a plan**: the pushed branch's own
  commit messages (secret-redacted, capped at 8 KB) are the stated intent, kept at
  `.audit/prepush/<tree12>-<base12>-<head12>-<pid>.intent.md`. The output says
  `auditing WITHOUT a plan … plan conformance is NOT checked`, and the verdict line
  reads `code audit (plan-less): …`. Write commit messages that say what the
  change is for: they are what the auditor reads as intent. An explicit
  `AUDIT_PREPUSH_PLAN=docs/plans/<plan>.md` still wins.
- **Still refused UNMEASURED**: the plan selector *failed* (it has not shown that
  no plan applies), `AUDIT_PREPUSH_PLAN` names a file that does not exist, or git
  handed the hook no push range. `AUDIT_PREPUSH_ALLOW_UNMEASURED=1` remains the
  one override.
- **The audit reads the pushed commit, not your working tree.** It runs in a
  detached worktree of the pushed head (`$TMP/ces-consumer-snap-<tree>-<pid>/tree`, with the checkout's `node_modules` linked beside it),
  removed on every exit path; a husk left by a killed push is swept by a later
  push. Uncommitted edits and untracked files are invisible to it, with exactly two
  declared exceptions: an untracked `.auditignore` is copied in (it only narrows
  what is read), and an untracked `.audit/tech-debt.json` is read read-only from
  the checkout (it only suppresses). A plan named by `AUDIT_PREPUSH_PLAN` that is
  untracked or edited locally is also read from the checkout, and the hook prints
  `plan read from the checkout, not the pushed commit`. Other local `.audit/` learning state is not copied,
  so a hook audit never overwrites the `.audit/last-audit-run.json` marker your
  `/audit-code` loop left.
- **Tooling notices are not findings.** An `ADJACENCY_INCOMPLETE` marker prints as
  `[prepush-hook] tooling: …` and is not counted in H/M/L; a git output overflow
  names its buffer size.
- **Invocation log.** Each run appends one line to
  `.audit/prepush/invocations.log`: time, pushed head, outcome (`disabled`,
  `allowed-unmeasured`, `clean`, `findings`, `refused`, `no-code`, `exempt`, `lane`,
  `reused`, `skipped`), and the override variables that were **set**
  (`allowed-unmeasured` is recorded only when that override decided the outcome).
  Past 256 KB it rotates to `invocations.log.1`; two hooks racing on the rotation
  can lose a few lines. `git push --no-verify` never runs the hook, so it is **not**
  observed here — this measures disabled and allowed-unmeasured pushes as a share
  of hook invocations, not a bypass rate.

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
[consumer-repo-layout.md](../reference/consumer-repo-layout.md) §Block holds). The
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

---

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

---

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
> worktree-preflight marker block in every SKILL.md carries the script below
> **inline**, generated from the same `CONSUMER_HYDRATE_NPM_SCRIPT` constant, so
> a blocked reader needs nothing but the skill file already in front of them.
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

---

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

---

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

---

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

## Diverging from the bundle deliberately (`.sync-overrides.json`)

Most of what the sync writes should never be edited locally. But some of it
legitimately has to differ per consumer — a repo-local adapter section in a
`SKILL.md`, an MCP launcher pinned to `node_modules` because the repo runs a
supply-chain pinning gate, a `.gitignore` entry for a runtime output. Before
2026-08-29 there was no way to say so, and the sync reverted such work silently.

### What the sync does now

Every intended write is compared against the sha the LAST sync recorded for that
destination (`scripts/.sync-manifest.json`). That comparison — not a comparison
against your `HEAD` — is what distinguishes an ordinary upstream update from
your own change:

| On disk vs. our last write | Tracked here? | What the sync does |
|---|---|---|
| identical | — | overwrites silently (nothing of yours is lost) |
| **changed** | yes | **REFUSES, and the run exits non-zero** |
| changed | no (gitignored tooling) | overwrites, and says so per file |
| changed, and declared in `.sync-overrides.json` | — | **holds** — your file is not touched |

A refusal is not a partial failure to be waved through: every other file in the
bundle still syncs, and the run fails so the reversion cannot pass unnoticed.

### Declaring a divergence

Create `.sync-overrides.json` at the consumer's repo root and **commit it**:

```json
{
  "version": 1,
  "overrides": [
    { "path": ".vscode/mcp.json", "reason": "pinned launchers; verify-mcp-server-pinning gates this" },
    { "glob": ".claude/skills/*/SKILL.md", "reason": "repo-electron-target sections; upstream report 5b1a121e" }
  ],
  "gitignoreExtra": [
    { "pattern": ".audit-loop/cache/", "reason": "local audit cache, never committed here" }
  ]
}
```

- `path` is exact; `glob` supports `*` (within one segment) and `**` (across).
  Paths are POSIX and repo-relative; backslashes are folded, so a pasted Windows
  path still matches.
- **`reason` is required on every entry.** A reasonless override is
  indistinguishable from a forgotten one a year later.
- **A malformed file ABORTS the target.** Failing open would silently resume
  overwriting exactly the paths you wrote it to protect, while the sync reported
  clean.
- **`gitignoreExtra` patterns are appended inside the sync's own managed fence.**
  The fence is rewritten wholesale each run, so a line you add inside it by hand
  is deleted on the next sync — declare it here instead and it survives.
- **`scripts/.claude-skills/**` may not be overridden.** That tree is
  upstream-owned; a local patch there is invisible to review and helps no other
  consumer. File it instead — see §Reporting an upstream bug below.

### When an overridden file also changes upstream

The sync holds your version and says so on every run. When upstream's bytes for
that path have MOVED since we last wrote it, it says that too, with both shas,
and records `upstreamMoved: true` in `.sync-receipt.json`. An override freezes a
path; it must never also freeze your knowledge that upstream moved on — review
periodically whether the divergence still applies.

**That paragraph was a DECLARED behaviour, not a holding one, until 2026-11-14.**
The question used to be asked of the previous receipt, which every run rewrites
with the current hash — so the warning fired on the single run where upstream
moved and was silent for ever after, while the hold went on being behind.
Measured across four consecutive syncs of a disposable consumer: run C (upstream
v1→v2) warned, runs D and E did not, and the consumer still held v1. That is how
a shared reference doc can sit two versions behind in ten skills' `references/`
with every sync green.

It now asks the **manifest base** — the hash of what the sync last actually
wrote there, which a hold never moves — so `upstreamMoved: true` is restated on
every run until you lift the override or upstream comes back to your form. It is
also retroactive: a hold that went stale months ago is reported on the first
sync after this ships, with no history needed.

`upstreamMovedBasis` names which comparand answered:

| basis | when | strength |
|---|---|---|
| `base` | every path whose outbound bytes are a function of upstream alone | exact, standing, retroactive |
| `receipt` | the deep-merged JSON configs (`.vscode/mcp.json`, `.claude/settings.json`) when the destination exists — their base carries YOUR keys too, so it is not a statement about upstream | one-shot, as before |
| `upstreamMoved: null` | no base and no prior record: we have never written that path and hold no comparand | undetermined, never "no" |

### Reconciling a manifest with the tree

`scripts/.sync-manifest.json` is meant to record **what the sync last wrote** to
each destination. For a path refused as diverged that is what it does — verified
2026-11-14 through the real CLI, across three consecutive syncs. So
`manifest !== disk` is not by itself corruption, and is never repairable by
rewriting the manifest: it is the signal the three-way comparison is built on.

> **OPEN (2026-11-14).** `storyline` holds 11 paths whose manifest entries are
> the CURRENT upstream hashes while disk holds other content — a state the
> refusal path does not produce, and which is not yet explained. Do not read the
> table below as a complete list of causes until that is measured; see
> `docs/plans/consumer-sync-durability.md` §6a.

Known causes:

| manifest ≠ disk, and… | what it is | what to do |
|---|---|---|
| the path is in `.sync-overrides.json` | a declared hold. `verify-sync-invariants` gate 2B reports it under `held` and passes | nothing; review the hold when `upstreamMoved` says upstream has moved past it |
| the last sync listed it under `divergenceRefused` in `.sync-receipt.json` | an undeclared divergence. The sync exits non-zero and names it | declare it, or discard it deliberately — never by editing the manifest |
| neither | an out-of-band edit of an upstream-owned file, or a hydration fault. Gate 2B FAILS on it | fix upstream and re-sync; `npm run sync -- --target <name>` rewrites the base from what it actually writes |

**There is no mass reconciliation, and that is deliberate.** A tool that
rewrote bases to match disk would adopt the consumer's content as upstream's
base — precisely the defect of 2026-08-29 (`0088db7c`), where a refusal recorded
the consumer's bytes and the next sync overwrote 16 `SKILL.md` as an ordinary
update. The base must only ever be set by an actual write. Any repair is
therefore either a declaration you make (`.sync-overrides.json`) or a real sync.

### Discarding a divergence on purpose

`npm run sync -- --target <name> --overwrite-diverged` consents to the
overwrite. Every path it consumes is printed and listed in the receipt. One
thing it cannot do: move an MCP launcher from a pinned local path to an
unpinned `npx -y …@latest` fetch. That is a supply-chain regression, refused by
construction whatever flags are passed.

### A consumer checkout behind origin (asked BEFORE the sync writes)

Coordinators merge sync PRs on GitHub while nobody pulls the consumer's main checkout, so it always lags (2026-10-24: storyline 17 commits behind, wine 46). The sync now fetches `origin/<default>` first and asks `classifyBaseLag` (`lib/sync-base-lag.mjs`; the same predicate `sync:pr` uses after the write, which stays as the backstop) for each target on its base branch:

| Checkout | The sync |
|---|---|
| current, ahead-only, or on another branch | proceeds, silently |
| behind, clean apart from files the sync itself wrote | restores those files to HEAD (the next write regenerates them), fast-forwards to `origin/<default>`, says so |
| behind with anything that is NOT sync output (a hand edit, an owned path whose hash no longer matches, an unreadable status) | **refuses that consumer**, naming the files and the remedy: commit or stash, `git -C "<repo>" pull --ff-only`, re-run |
| diverged (behind AND ahead) | refuses: push or `pull --rebase` the local commits first |
| origin unreachable / no `origin` | proceeds, with `base lag NOT CHECKED (<why>)` — an unasked question is not a clean answer |

`--dry-run` reports the fast-forward without performing it. `--allow-stale-base` accepts a stale base on purpose (and prints that it did); `sync:pr` will still refuse it if origin changed a path the sync wrote.

### `.sync-receipt.json` — the in-repo trace

Every sync writes a small, **committed** receipt at the consumer's root naming
the upstream commit, what was created/updated, what was held, and what was
refused. It exists because `scripts/.sync-manifest.json` is gitignored, which is
why the 2026-08-29 reversion left no evidence in the repo at all. Commit it with
the rest of the sync's output; a no-op sync does not rewrite it, so it does not
churn.

**It is APPEND-ONLY**: `recentSyncs` is a bounded list, newest first, capped at
10 entries with `olderSyncsDropped` counting what has aged out. Entry 0 is the
last sync. Older entries may be runs from **other sessions that nobody has
committed yet** — the sync writes to the working tree and never commits, so
until a human commits, the file is the only copy. A single object rewritten each
run made a second sync in that window destroy the first's record permanently
(upstream report `1fb43574`); a list makes it additive. You can commit an entry
you did not produce without vouching for it: each entry carries its own
`syncedAt` and `source.commitSha`, so committing the file records a log rather
than attesting to a sync you never observed.

CI can read it directly — for example, failing when an override has gone stale.
Written to accept **both** shapes, because a consumer that has not re-synced
since 2026-09-03 still carries a v1 single object, and a reader assuming one
shape breaks on every repo in the other state:

```bash
node -e "const r=require('./.sync-receipt.json');const l=(r.recentSyncs&&r.recentSyncs[0])||r;const s=(l.overridesHeld||[]).filter(h=>h.upstreamMoved);if(s.length){console.error('stale overrides:',s.map(h=>h.path).join(', '));process.exit(1)}"
```

No migration step is needed: the next sync converts a v1 receipt in place,
**keeping** the v1 record as the second entry. In the other direction, a sync
from an older bundle that meets a receipt version it cannot merge prints
`receipt not written` and leaves the file alone rather than replacing a newer
record with an older shape.

---

## Blocked on an upstream bug

Patching upstream-owned **source** in a fork or consumer is never allowed (see
the governance rule in AGENTS.md). A **runtime / env / DB** unblock — say an
`ALTER` while a schema migration is pending upstream — is acceptable if you:

1. report the bug so it is fixed here (`cross-skill.mjs upstream report`);
2. **label it `TEMP — pending upstream fix`** wherever it lives; and
3. **reconcile** once the fix lands (`git pull upstream` +
   `setup-postgres --migrate`, etc.).

Prefer waiting when it is not urgent. The failure this prevents is a local DB
workaround that *diverges* from the eventual upstream migration, or that leaves
the live schema silently ahead of the migration ledger.

---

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

---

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

---

## Sync internals (moved from AGENTS.md, 2026-07-13 sprawl trim)

### Migrations: tracked-only source, visible retirement (2026-11-22)

The migration set the sync ships to `.audit-loop/migrations/` is what **git tracks** under the source's `supabase/migrations/`
(`syncMigrationsReport`, via `listShippableMigrations`), never the directory listing. An untracked file is named in the sync
output (`refused … UNTRACKED source migration(s)`) and not shipped; if git cannot answer, the sync aborts for that target.
When upstream stops tracking a migration the manifest says the sync wrote, GC retires it from the consumer by the usual
rule: copy unchanged since the sync wrote it → removed (a working-tree deletion for the consumer to commit); edited →
`hold`; declared in `.sync-overrides.json` → `hold`, never deleted even under `--overwrite-diverged`. Held ones land in the
receipt's `retiredHeld`, which is how a consumer's "store behind this revision" refusal recognises an **orphaned** file and
stops advising `--migrate` for it.

### Why isolated

ai-organiser has its own `scripts/` with `automated-tests.js`,
`install-ffmpeg.js`, `persona-harness/`, etc. wine-cellar-app has
its own. Without isolation, our 40+ tooling files mix into theirs
and either (a) pollute the consumer's commits when tracked, or
(b) clutter `git status` when untracked. The `scripts/.claude-skills/`
subdir makes ownership obvious and structurally avoids name
collisions.

### What sync writes

`scripts/sync-to-repos.mjs` writes to each consumer:

| What | Where in consumer | Tracked? |
|---|---|---|
| Tooling files (`scripts/X.mjs` and subdirs) | `scripts/.claude-skills/X.mjs` etc. | No (gitignored) |
| Skill `.md` files (`.claude/skills/**`) | `.claude/skills/**` (rewritten — paths in body point at `scripts/.claude-skills/`) | Yes |
| Editor config (`.vscode/mcp.json`) | same path (rewritten if it references scripts) | Yes |
| Claude Code hooks + settings (`.claude/hooks/`, `.claude/settings.json`) | same path (rewritten) | Yes |
| Per-consumer manifest (`scripts/.sync-manifest.json`) | same path; layout=`isolated` | No (gitignored 2026-07-21 — Feature B of sync-ownership-from-content.md; `sync-isolation-verify` reads it from disk) |
| Migrations (`supabase/migrations/*.sql` in source) | `.audit-loop/migrations/*.sql` | Yes |

The managed `.gitignore` block also covers our **runtime outputs** (`AUDIT_RUNTIME_IGNORES`
in `sync-to-repos.mjs`: `.audit/cache-metrics.jsonl`, `.audit-loop/*-{observed,verify-result,drift-ledger}.json`,
`.audit-loop/arm-eval-toggle.json`, `.audit/tiered-shadow-log*.jsonl`, and
`docs/arm-eval/{sessions,worksheets}/*` — arm-eval exports are a *tracked* auditable
record in the SOURCE repo but local-only runtime output in consumers, where the
authoritative capture is the cloud `arm_eval_*` tables) so audit / `--verify` runs
don't churn in consumers. Because a `.gitignore` rule never untracks an
already-committed file, sync ALSO self-heals: after writing the block it
`git rm --cached`'s any tracked file matching those patterns
(`scripts/lib/sync-untrack.mjs`, faithful gitignore-glob semantics so `*` never
crosses `/` → a consumer's own files and `.audit-loop/migrations/*.sql` are never
swept; the consumer commits the resulting index change). Idempotent; dry-run
previews it.

### Key modules

- `scripts/lib/sync-path-map.mjs` — bidirectional path mapper (`sourceRelToDestRel`/`destRelToSourceRel`), single source of truth for the layout.
- `scripts/lib/sync-rewriter.mjs` — ownership-aware command rewriter. Only rewrites `node scripts/X.mjs` references when `X` is a file we own (consumer-owned `scripts/foo.js` stays untouched). Exports `COMMAND_REGEX` so the verifier reuses the same parser.
- `scripts/lib/sync-gitignore.mjs` — managed-block `.gitignore` manager. Validates marker state and aborts on malformed input (no fail-soft).
- `scripts/lib/sync-isolation-verify.mjs` — CLI verifier consumers run during migration (`--gates 1,2A,2B,2C,3,4,5,6,7,8,9`). Gate 9 lints every `.claude/skills/*/SKILL.md` for a known frontmatter key indented under a block scalar (parsed as text, silently inert) via `lib/skill-frontmatter-layout.mjs`; surfaced by `doctor` as `sync/skill-frontmatter-layout`.
- `scripts/lib/remove-legacy-synced.mjs` — migration helper. Reads the legacy manifest, hash-verifies each file (skips on mismatch — won't destroy locally-modified content), preflight-blocks on dirty tracked files unless `--force-dirty`.
- `scripts/lib/npm-script-enumerator.mjs` — extracts `npm run X` references from synced skill `.md` so the consumer's `package.json` scripts can be reconciled.

## Repo-specific push gates — `.githooks/pre-push.local`

`install-prepush-hook.mjs` regenerates `.git/hooks/pre-push` **wholesale** on
every run: it writes a single `HOOK_BODY` constant and preserves nothing. A
repo-specific gate appended to that file therefore works until the next sync
and is then silently gone — the "your fix is lost, and it's invisible to
review because the hook isn't tracked" failure mode, applied to hooks.

The managed hook's last step (`finish`, reached from every success path) is the
sanctioned extension point:

```sh
LOCAL_HOOK=".githooks/pre-push.local"
if [ "$PREPUSH_LOCAL_DISABLE" != "1" ] && [ -f "$LOCAL_HOOK" ]; then
  (
    unset $GIT_LOCAL_ENV_BASELINE $(git rev-parse --local-env-vars 2>/dev/null)
    exec sh "$LOCAL_HOOK"
  ) || exit $?
fi
```

Properties that make this the right seam:

- **Committed and reviewable.** Unlike `.git/hooks/*`, `.githooks/` is tracked,
  so a push gate is visible in review and survives a fresh clone.
- **Consumer-owned.** The installer never reads or writes it. Re-running
  `install-prepush-hook.mjs` (or a full `npm run sync`) leaves it untouched.
- **Genuinely blocking.** `|| exit $?` propagates the exit code, so a repo can
  express a hard gate — its own test suite, a schema check — without forking
  upstream tooling.
- **Bypassable the same way as everything else**: `PREPUSH_LOCAL_DISABLE=1`, or
  `git push --no-verify` for the whole chain.
- **Runs without git's repo-pointing env** (hook v9, 2026-10-08). Git exports
  `GIT_DIR` into a hook when you push from a linked worktree (measured, git
  2.54), and `GIT_DIR` beats cwd — so a test suite here that `git init`s a
  throwaway repo would write into YOUR `.git/config` (a consumer got
  `core.bare=true` and a fake identity that way). The local hook starts with
  `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, … unset and cwd at the checkout
  root, so `git` still finds this repo by discovery. A workaround that unsets
  them inside your own `pre-push.local` is now redundant but harmless.

Make it executable (`chmod +x`) and keep it `sh`-compatible — it is invoked via
`sh`, not bash, so it runs identically under Git Bash on Windows.

**Adopted example** — `wine-cellar-app` uses it to hold the full unit suite,
moved off `pre-commit` (which now lints staged files only). Worth copying if
your repo auto-deploys from `main`: push is the last boundary before code
leaves the machine, and it fires far less often than commit, so the gate stays
cheap enough that routing around it never becomes the rational move.

## Reporting an upstream bug — file it, don't paste it

Condensed out of AGENTS.md 2026-08-10; the governance rule ("a failure in
`scripts/.claude-skills/**` is an UPSTREAM bug — never patch the synced copy")
stays resident there.

**From the consumer:**

```bash
node scripts/.claude-skills/cross-skill.mjs upstream report --title "…" --affected-path <synced path>
```

The body goes on **stdin**. The command auto-captures the repo, the **bundle
sha**, and whether the cited path is really upstream-owned.

**From here (the source repo):** `npm run upstream:issues` to list, then
`upstream ack` / `upstream fix --commit <sha>` / `upstream wont-fix --id <id>`.
`/ship-checked` Step 0.5h prints the open count — **advisory**: cloud state nudges, never
blocks.

**Pass notes on stdin, not as an argv string.** Every `--note` accepts `-`, which
reads the note from stdin the way `upstream report` already reads its body:

```bash
printf '%s' 'the note, with a `backtick` and a $VAR, verbatim' | node scripts/cross-skill.mjs upstream fix --id THE_FULL_UUID --commit SHA --disposition test:tests/upstream-issue-annotation.test.mjs --note -
```

An argv note reaches the CLI already rewritten by the shell, and nothing
downstream can tell: closing `0f5d87a2` on 2026-08-30, an unescaped backtick ran
as command substitution and elided one sentence from the stored text.

**Correcting a note after the fact:** `upstream annotate --id THE_FULL_UUID --note -`.
The log is append-only by trigger and the four lifecycle values are CHECK'd, so
the only repairs previously available were both wrong — rewrite the append-only
row, or emit a second `fixed` event, corrupting the lifecycle record to fix a
typo. `annotate` appends a fifth, **state-neutral** `annotation` event: it is
rendered in the history and deliberately skipped by every state derivation, and
it is legal from a terminal state (that is the case it exists for). It requires
the **FULL uuid**, for a different reason than a closure does — a closure needs
it because the committed disposition ledger is keyed by what was typed; an
annotation needs it because the row it writes can never be moved or removed, and
a prefix that resolves to the wrong issue is undetectable.

**With the cloud off, an annotation is QUEUED, not discarded.** It write-aheads to
`.audit/upstream-annotation-outbox/` (its own directory — one payload shape per
validator) and every later `upstream` verb drains it, exactly as `upstream report`
has always worked. The envelope carries the event row's primary key, so a replay
after a lost acknowledgement conflicts on it instead of appending a second copy
of the note. A terminal refusal (the issue does not exist, or the id is
ambiguous) is moved to `rejected/` rather than retried — the drain is capped and
oldest-first, so one unfixable envelope at the head would starve every
correction behind it.

**Reading the log:** `upstream history --id THE_ID_OR_PREFIX --worksheet`. A prefix
is fine here (it is a read). The card marks annotations as state-neutral and
REPORTS — never reconciles — a disagreement between the folded event stream and
the row's `state` column, since the two are written in one transaction and can
only diverge via an out-of-band write.

**When your store is private by policy: `upstream report --export`.** A consumer
that declares `"upstreamReachable": false` (above) cannot have its reports read
by the maintainer, so the report travels by hand. Add `--export --slug SLUG` to
the same command (SLUG is `[a-z0-9-]{1,32}` and must not be one of your own
repo, owner or package names). The body must come on **stdin**: an argv `--body`
is refused with `--export`, because a backtick in it runs as command substitution.

```powershell
Get-Content body.txt | node scripts/.claude-skills/cross-skill.mjs upstream report --export --slug consumer-a --title "Sync drops a line" --severity HIGH --affected-path scripts/lib/file-io.mjs
```

1. The report is filed into **your own** store exactly as before (original text,
   gently redacted), and a second, sanitized rendering is written to
   `.audit/upstream-exports/<fingerprint>-<hash>.md` (gitignored), with your
   repo, owner and package names replaced by the slug. A `.json` record beside it
   holds the fingerprint, the file hash and whether filing succeeded, and no text.
2. The command prints `CES is a PUBLIC repository: whatever you paste there is
   public. Read the file before you paste it.` on stderr every time. Do that:
   read the whole file, then paste it into a new issue on the CES repository
   yourself. Nothing is ever sent for you.
3. The export is scanned first, and a hit (a hostname, DSN, IP address, email,
   home or drive path, secret shape) refuses the whole command with the category
   names: nothing is written or filed. The scan is a **screening aid for known
   shapes**, not proof the text is free of confidential meaning; the human read
   is the control. Rewrite the report and run it again; a re-run of unchanged
   text completes whatever step failed, and changed text makes a second file.

Matching a GitHub issue back to the local export record (`upstream match-issue`)
is planned, not built.

Why the worksheet exists (2026-07-31): prose reports arrived with a non-existent
path, against an unknowable version, for a bug fixed the day before. The
worksheet answers "already fixed?" mechanically. Two reports sat unread on
2026-08-01, one of them already fixed 45 minutes earlier. Bodies are readable by
every repo sharing the DSN. Plan:
[`upstream-issue-reports.md`](../plans/upstream-issue-reports.md).

### Five shapes consumers keep reporting (2026-08-08, extended 2026-09-03)

Check for these when adding a gate or a nudge. Each is a general defect class,
not a one-off. AGENTS.md carries the five one-line rules; the incidents and the
measured inert windows are here.

**(1) A read handing back a key its writer rejects.** `/ship-checked` 0.5e listed
unclosable rows for weeks because `unremediated_acceptances` projected
`audit_finding_id` while its only closer needs `--fingerprint` — two reports, one
column. **A new close-this-row nudge means a new row in**
[`view-writer-key-contract.test.mjs`](../../tests/view-writer-key-contract.test.mjs).

**(2) A gate judging files the repo does not own.** `context:check` scanned a
vendored, gitignored `.agents/skills/**/CLAUDE.md` and exited 1 on a clean repo.
The right predicate is **ignored AND untracked**, not a longer exclusion list
(which grows per vendoring tool). Ask it of the **candidates**, never of the
repo: a whole-repo `git ls-files --others --ignored` is megabytes of
`node_modules`, ENOBUFS past `spawnSync`'s 1MiB `maxBuffer`, and a fail-open
guard reads that as "nothing disowned" — inert 2026-08-08 → 08-10, green
throughout.

**(3) A check verifying one direction only.** `sync-isolation-verify` walked
manifest→disk, so 100 orphaned executables were invisible *by construction*. Gate
**2C** now walks disk→manifest over `scripts/.claude-skills/` alone — other
directories hold consumer-owned files, and flagging those earns a bypass. Ask of
any set comparison: **which side am I iterating, and what is unrepresentable from
it?**

**(4) A documented command whose tooling cannot be present where it runs.** A
linked git worktree receives only **tracked** content, so a remedy that rides on
a synced script or a `.claude/` hook is absent in exactly the tree that needs it.
It must ride on `package.json` instead. Gate: `npm run worktree:preflight:gate`.
Detail: §Linked git worktrees above.

**(5) A synced SKILL.md naming an `npm run` alias, or a `docs/` file outside the
sync closure.** The sync deliberately never merges scripts into a consumer's
`package.json` and ships one `docs/` file, so both pointers are claims about
another repo that nothing can make true. **Name synced tooling by path** —
`node scripts/<name>.mjs`, which the rewriter turns into
`scripts/.claude-skills/<name>.mjs` — and the text works in both layouts.

Shipped four times before the gate existed, which is why it is a class and not a
typo:

1. `skills:hydrate` plus a runbook pointer, across all 16 skills.
2. `/ai-context-management` inert in every consumer: its instructions were gated
   behind `npm run context:check` while only its detector was synced.
3. `/ship-checked` and `/security-strategy` appended `--if-present` to a missing alias —
   which **exits 0 having run nothing**, so the skill reported success.
4. Two shared references promised `.audit/` is swept "in every consumer" by a
   script the sync does not ship.

Gate: `npm run skills:consumer-refs:gate`. It is a **ratchet**, not a bright
line, because only intent can say whether an unreachable pointer is a defect:
an undeclared kind, a declared kind growing a new site, and a declaration
matching nothing all fail. Each entry in `.skill-consumer-refs-baseline.json`
carries a disposition and a written reason.

## Consumer pre-push hook: bounded steps (hook v11)

A hook that hangs gets bypassed (storyline, 2026-10: four hangs, then `AUDIT_PREPUSH_DISABLE=1` on most pushes). Since v11 every node step runs through `scripts/prepush-step.mjs` in the claude-engineering-skills checkout the hook discovers:

- **Budgets** — `AUDIT_PREPUSH_STEP_BUDGET_SEC` (default 60: plan-status probe, drift, selection, surfaces check) and the code audit's budget (v12: scaled to the diff, below; `AUDIT_PREPUSH_AUDIT_BUDGET_SEC` pins it). One `[prepush-hook] ▸ <step>` line per step, and a `still running (Ns of Ms)` heartbeat every `AUDIT_PREPUSH_PROGRESS_SEC` (30).
- **Fail closed** — an overrun kills the step's whole process tree and REFUSES the push (exit 1) naming the step, the time spent and the machine-lease holder, whatever `AUDIT_PREPUSH_BLOCK` says. A missing step runner also refuses: update the claude-engineering-skills checkout.
- **Merge pushes** — plan selection, the plan-status drift gate and the audit's `--files` scope use the branch's own non-merge commits that the default branch lacks (`branchOwnedChangedFiles`, `lib/push-range.mjs`), so what main brought in through a merge is not audited as this push's work. A merge push whose branch owns nothing skips the audit, with a line saying so.
- **The lease** — the hook acquires no machine lease, so there is nothing to wait on or re-enter; a held lease (anyone's) never delays it. The holder is only NAMED in a timeout refusal.

After the sync, each consumer must re-install the hook: `npm run hooks:install -- --target <name>` (from this repo).

### v12: an audit that did not run must not pass; a big audit is not redone

Both came from the first day of v11 (2026-10-23). Logic lives in `scripts/lib/prepush-audit-gate.mjs`; the hook calls it through `prepush-step.mjs audit-outcome | audit-reuse | audit-budget`.

- **Outcomes are read from the audit's own contract, never its prose.** `openai-audit.mjs` exits 0 for ANY completed run — findings live in its `--out` envelope's `verdict`, not in the exit code — 3 for INCOMPLETE, 1/2 when the CLI itself errored or refused (a missing credential, an uncaught throw such as the A1 integrity guard). The hook now passes the audit its own `--out` file (the step's stdout/stderr go to a separate capture shown only to a human).
  - **DID NOT RUN** (any non-zero exit, exit 0 without a recognised verdict, `INCOMPLETE`) → **UNMEASURED: the push is refused**, naming the cause. `AUDIT_PREPUSH_BLOCK` neither causes nor prevents it. The one override is `AUDIT_PREPUSH_ALLOW_UNMEASURED=1` (exactly `1`), and the output records that the push went through unmeasured. Before v12 this printed "config/key error → noise" and passed (storyline #427).
  - **RAN WITH FINDINGS** (`NEEDS_FIXES` / `SIGNIFICANT_ISSUES`, or a `PASS` carrying a HIGH/MEDIUM) → advisory, with the counts printed, unless `AUDIT_PREPUSH_BLOCK=1`.
  - **RAN CLEAN** → passes, and says it ran.
- **Reuse, keyed on TREE identity only.** If `.audit/last-audit-run.json`'s `auditedTree` equals the pushed commit's tree AND the store row says that run converged (`audit_runs.round_converged_after`), the audit is skipped and the hook prints which run it reused. A reused run is a converged `/audit-code` run (its findings already adjudicated), so it is not re-judged against `AUDIT_PREPUSH_BLOCK`, which gates the findings of an audit this push ran. A marker alone proves an audit ran, not that it passed, so a store that is off, unreachable (20s cap) or has no row means **re-run**, never "assume it passed". Branch name and recency are never consulted; a tree differing by one byte re-runs. The pushed commit comes from git's own stdin range, never an inferred one.
- **Budget scaled to the diff.** (v12's `300s + 20s/file + 0.1s/changed line` was too tight and is replaced in v13 below: `600s + 30s/file`.) Floor 600s, cap 2700s (`BUDGET` in `prepush-audit-gate.mjs`); a merge push is sized by the branch's own files; an unreadable size keeps the 600s floor. The `auditing` line states the budget and what it was scaled to. An audit that still outlives it is the same refusal as before (exit 124), never a skip.
- **The reproduction.** With no provider credentials reachable the audit does not crash — it exits 1 at its key gate — and with `~/.audit-loop.env` reachable keys resolve inside the CLI (`config.mjs` → `load-shared-env.mjs`), so "the shell exports nothing" is not itself the failure; the failure was the hook's reading of every non-zero exit. Pinned in `tests/prepush-audit-gate.test.mjs` §D.

**Rollout.** The hook runs the runner in the claude-engineering-skills checkout it discovers (and refuses, naming it, when that runner lacks the new subcommands), so that checkout must contain this change; then sync and re-install the hook from it: `npm run sync -- --target <name>` then `npm run hooks:install -- --target <name>`.

### v13: v12's first day in the field

Three fixes (fleet proposals eb21, f757, 33e2). **Consumers need a sync AND `hooks:install`** (the hook body changed, and it refuses a source checkout whose runner lacks `no-plan`).

- **Budget refit from the store, not a guess (eb21).** `600s + 30s per file`, cap 2700s; lines are not an input. Measured 2026-10-24 over the store's `audit_runs` (3000 code-audit rows, 610 of them round 1, which is what a pre-push audit is): round-1 p95 wall by files changed is 349s (3-6), 559s (6-10), 697s (10-16), 837s (16-25), 855s (25-40), 1167s (40-80); max 1823s. v12's formula covered 94.4% of them (storyline: 23 files, 1208 lines, budget 881s, audit 882s); this one covers 100%, and 99.3% with 25% headroom for the hook's own startup. `diff_lines_changed` is populated on only 122 of the 610 rows and explains less than the file count, so it is dropped. To re-fit, re-run the same query (`total_duration_ms` against `diff_files_changed`, `mode='code'`, `rounds=1`) when the pass set or the models change; the derivation is in the doc comment on `BUDGET`.
- **Reuse by patches (eb21; shared with f757).** A converged run is also reused when the tree differs but the branch's own non-merge commits (those `origin/main` lacks) have exactly the audited commits' **content fingerprints** (a per-commit hash of the commit's own `-U0 --binary --no-renames` diff with textconv/ext-diff off; only `index` lines and hunk line numbers are dropped, so whitespace and binary payload count; **not** `git patch-id`, which ignores whitespace and so cannot prove a Python re-indent or a string-literal edit unchanged) as a multiset: a squash-divergence cherry-pick recovery or a rebase moves the tree, not the branch's diff. The hook prints `range-diff-equivalent` and the run, round and commit count, never "the same tree". Refused (re-run) when: the marker has no `auditedSha`; the audit read an uncommitted tree (its sha is only the parent); a commit was added, dropped or amended (whitespace included); the range holds a **merge commit** of its own (what a merge introduces is in no non-merge commit); an own commit has an empty diff; more than 200 own commits; `origin/main` does not resolve; the store row did not converge. The residual risk is the accepted one of rebasing at all: identical patches on a new base are not proof of identical behaviour. Predicate: `scripts/lib/patch-equivalence.mjs`.
- **AI-Gate provenance uses the same predicate (f757).** `checkEvidenceProvenance` (`/ship-checked`) refused a marker whose audited sha left HEAD's history, so a ship that only rebased recorded `not-run`. With `patchEquivalence` it accepts the marker when the branch's own patches are the audited ones and says RANGE-DIFF-EQUIVALENT; the gate that follows still compares trees, so this supports `converged`, never `passed`.
- **No plan selected is UNMEASURED (33e2).** When the selector resolves no plan (none touched among several active, none active, or the selector itself failing) the hook used to `finish` having audited nothing (storyline #431). The audit is plan-keyed (`openai-audit.mjs code <plan-file>`), so a plan-less audit would need a stand-in plan and an unverified scope; v13 instead REFUSES with the cause, unless the push carries nothing a code audit reads — docs by extension (`.md .mdx .markdown .txt .rst`) or the sync-bookkeeping pair — or `AUDIT_PREPUSH_ALLOW_UNMEASURED=1`. An unknown push range is refused too (it cannot be shown to be docs-only). If this proves noisy in a repo that keeps all its plans Complete, the fix is a plan-less audit, not a softer default. A refusal runs no consumer `pre-push.local`.

### v14: the audit's report is kept (triage after the push)

Fleet proposal 39f0. Until v13 the hook wrote the audit's result envelope and the step's output to `mktemp` files and deleted both as soon as the outcome was read, so the H/M findings of an advisory run were gone when the push returned and could not be triaged (wine #1171/#1181/#1183, 2026-10-24). **Consumers need a sync AND `hooks:install`** (the hook body changed; no new runner subcommand).

- **Where.** `.audit/prepush/<pushed-tree-sha>.report.json` (the audit's envelope: verdict + findings) and `<pushed-tree-sha>.output.log` (the step's stdout/stderr), in the consumer repo. `.audit/*` is already in the managed `.gitignore` block, so nothing is staged. A re-push of the same tree replaces its own pair (latest attempt wins; an attempt that wrote nothing removes the earlier attempt's file and says so, so a stale report is never mistaken for the latest). The key is required: if the pushed commit's tree cannot be resolved the push is blocked with git's reason. A run that reused a converged audit (v12/v13) ran nothing, so keeps nothing.
- **Printed on every outcome.** After the verdict lines the hook prints `[prepush-hook] ▸ audit report.json kept: <path>` (and `output.log`) on pass, findings, UNMEASURED and timeout alike. When a file would be empty (a crash writes no envelope; a timeout may have written nothing) it says `none exists (the audit wrote nothing)` instead of leaving a path to a missing file. On a timeout (exit 124, still refused) whatever the audit had written is kept.
- **Same safety as before.** The files are created with `mktemp` *inside* `.audit/prepush/` (exclusive creation, no predictable-path fallback; the report is what the outcome is read from) and renamed to the tree-keyed names afterwards. If the directory or either file cannot be created the push is BLOCKED and no audit runs. A failed rename leaves the file at its `.tmp.*` path and the printed path says so.
- **Bounded.** The newest `AUDIT_PREPUSH_KEEP_REPORTS` (default 20; a positive decimal of at most 6 digits, leading zeros ignored; anything else - non-numeric, `0`/`00`, negative, fractional, longer - falls back to 20, never to "delete everything"); the files the current run just published are never pruned, so the retained set is them plus the newest N-1 others of each kind are retained, pruned after each run; `.tmp.*` leftovers from a killed hook are removed after a day. Pruning is best-effort and never changes the push's outcome.
- **Triage.** `jq '.findings[] | select(.severity=="HIGH" or .severity=="MEDIUM")' .audit/prepush/<tree>.report.json`; `git rev-parse HEAD^{tree}` gives the key for the commit you pushed.
- **The push base after a rebase (p-20261024154912-06f9, same release).** The hook used the remote tip (`REMOTE_SHA`) as the audit's base unconditionally. After a rebase onto main and a `--force-with-lease` push the remote tip is not an ancestor of the pushed commit, so `openai-audit` failed `not-an-ancestor` (an `auditScopeFatal`: refused UNMEASURED) and the stale base dragged main's files into the changed set, so plan selection picked a plan the branch never touched (storyline, head d069cd30). The remote tip is now used only when `git merge-base --is-ancestor` says it is in the pushed history (a fast-forward, unchanged); otherwise - rewritten history, or a new branch - the base is `git merge-base origin/main <pushed>`. The hook prints which: `push base: <sha> (fast-forward)` or `push base: <sha>, the merge-base with origin/main (rewritten history: ... | new branch)`, and `AUDIT_PUSH_RANGE_BASE` carries it. Cost of the fallback: a rebased branch is audited over its whole divergence from main, not just the last push's delta (the same scope a first push of it had).

## Adopting the second-crossing rule for size ceilings

A repo with size baselines (per-file or per-domain line or character ceilings) adopts the rule in one PR:

1. Write `.audit-loop/budget-crossings.json` naming each baseline, the JSON pointer to its `{key: number}` map, the
   unit, and (for domains) each key's globs. The PR that adds it is judged by its own policy.
2. **Where it is enforced in a consumer.** The synced tool lives in the gitignored `scripts/.claude-skills/`, which a CI
   checkout does not have (`skills:hydrate` cannot run in CI), so in a consumer the rule bites locally: `/ship-checked`
   (stops the ship), `/audit-code` (HIGH finding), `/plan` (steering) and `fleet ready`/`land` (step 3). A repo that wants
   a CI-side check keeps its own repo-owned step; wherever the gate does run it needs full history (`fetch-depth: 0`),
   since a shallow clone is exit 2, never a pass.
3. A minimal policy needs no member globs (`"members": {"kind": "globs", "globs": {}}`): the 30-day rule then works on
   the ceilings alone, and a census, a split or a net-neutral move is credited only for the keys you give globs.
4. If the repo lands through `/fleet`, add the `.fleet.json` check (`--format fleet-check --require-config`,
   `runIn: [ready, land]`, `severity: block`).
5. **Already enforced by your own gate?** Declare it instead of budgets:
   `{"adoptedElsewhere": {"name": …, "by": "<repo-relative path of your gate>" or "npm run your:script", "reason": …}}`. The gate
   then prints `ADOPTED ELSEWHERE` (exit 4, also under `--require-config`) rather than `NOT ADOPTED` (exit 3, or 2
   under `--require-config` as in the fleet check above), after checking that the named file or script exists. It does
   not run or verify your gate: wiring it into CI or a hook stays yours. A declaration naming something missing is exit 2.

The config shape, the verdicts and the evidence forms: [budget-second-crossing.md](../reference/budget-second-crossing.md).

## Adopting affected-only pre-push tests (required CI on the same host)

For a vitest repo whose REQUIRED CI check runs the full suite on the same machine as its local pushes (self-hosted
runners beside the sessions): running the full suite at pre-push too doubles the load for no extra assurance. Adopt in one PR:

1. Commit `.audit-loop/prepush-tests.json` with `"ciSameHost": true`, the vitest `filters` your unit suite runs (e.g.
   `["tests/unit"]`), any `vitestArgs` it needs (`--config=...`, `--project=...`), an optional `lintScript`, and
   `forceFullOn` globs for files whose change should always run everything (lockfile, vitest config, global setup),
   `alwaysRun` globs for tests that scan files instead of importing them (contract tests: they run on every push,
   docs-only included), and `"mentionScan": true` to also select tests whose text names a changed file (fixtures and
   SQL read through `fs`). A Markdown or other non-code change runs no tests unless one of those two selects some.
2. In `.githooks/pre-push.local`, replace the full unit-suite command with
   `node scripts/.claude-skills/prepush-affected-tests.mjs`, keeping its exit code authoritative.
3. Re-install the hook (v19 exports the target branch the CLI needs; an older hook makes every push run the full suite),
   from this repo, with your consumer's registry alias: `npm run hooks:install -- --target wine-cellar-app`.
4. Check it before the first real push: `node scripts/.claude-skills/prepush-affected-tests.mjs --dry-run --json`
   (no range set by hand = `no-push-range`, full: that is the fail-closed path working).

A push to `main` always runs the full suite; anything the CLI cannot establish runs the full suite and says why; a
docs-only push runs no tests and says `verdict=unmeasured`. Decision table, reasons and exit codes:
[prepush-affected-tests.md](../reference/prepush-affected-tests.md).
