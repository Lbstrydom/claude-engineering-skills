# Consumer adoption: Prerequisites and what gets installed

Part of [Consumer-repo adoption](../consumer-adoption.md).

## Runtime prerequisites — and non-Node consumers

**The consumer repo does NOT have to be a Node repo.** The bundle ships in two
independent halves, and only one of them needs a Node runtime:

| Half | Needs | Works in a Python / Go / Databricks repo? |
|---|---|---|
| `.claude/skills/**` (skill `.md`) | nothing — Claude Code reads the markdown directly | **Yes, fully** |
| `scripts/.claude-skills/**` (`.mjs`) | Node + the bundle's deps (and npm, when the repo has no `package.json`) | **Yes** — see Tier 2 below |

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
> [`scripts/lib/install/deps.mjs`](../../../scripts/lib/install/deps.mjs) computes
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

**Tier 2 — private runtime (consumer has no `package.json`).**
The markdown half installs as usual. The sync also installs the `.mjs` half's
dependencies into the gitignored `scripts/.claude-skills/`: about 131 MB, from
this repo's own lockfile, with `npm ci --omit=dev --ignore-scripts`, so no
dependency lifecycle script runs. Nothing outside that directory is written. You
do not need to add a `package.json`, and you should not: a Node manifest in a
Python repo is a lie about the project that every future reader has to decode.

- **npm only.** The runtime is this bundle's own npm tree. npm ships with Node.
- **Once private, it stays private**, even if a root `package.json` appears later.
- **Offline or failed install.** The sync exits non-zero and says why. The skill
  markdown still works, and an older runtime stays in place. Retry by re-running
  the same sync or install command.
- **A damaged runtime.** The sync checks that every installed package is there, not the
  contents of each file. If an import fails inside
  `scripts/.claude-skills/node_modules`, delete that folder and re-run the sync. The
  same applies when the sync says the folder holds something it did not write.
- **Do not run an audit while the runtime is being replaced.** Audits take no
  lock; the sync prints a note when it replaces one.
- **Linked worktrees** get a copy when you hydrate them (`skills:hydrate`).

**If npm cannot install here** (no registry access), run the scripts from your
`claude-engineering-skills` checkout against the consumer's cwd instead:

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
workaround — see [`scripts/lib/assert-repo-root.mjs`](../../../scripts/lib/assert-repo-root.mjs).
These scripts read their target from `process.cwd()`, so "script's repo ≠ cwd"
is the correct shape here. The consumer pre-push hook we generate uses the
identical pattern ([`install-prepush-hook.mjs`](../../../scripts/install-prepush-hook.mjs)).
The source repo supplies the runtime and deps; the consumer supplies the code
under analysis.

**Tier 3 — private fork/mirror.** The bundle *is* the repo. See
"Two ways to deploy this bundle" §B in [setup-and-deployment.md](setup-and-deployment.md#b-as-a-private-forkmirror-the-bundle-is-the-repo-on-a-private-remote).

### The second axis: runtime ≠ language support

Tier is about whether the `.mjs` can **run**. It says nothing about whether a
given skill can **understand your code** — a separate axis, and the one that
surprises people:

> **Architectural memory (`arch:refresh` / `arch:render`) indexes JS/TS and
> Python.** [`symbol-index/refresh.mjs`](../../../scripts/symbol-index/refresh.mjs)
> short-circuits unless `detectRepoStack` returns a stack in
> `ARCH_INDEXED_STACKS` (`js-ts`, `mixed`, `python`), emitting
> `reason: 'unsupported-stack'`; `arch:render` then writes its
> `repo-not-registered` stub. Python needs a Python >= 3.9 interpreter at
> refresh time (PATH, or `ARCH_INDEX_PYTHON`) — without one, every `.py` file
> is reported as **unparseable** in the coverage record, never as indexed.
> Java, C# and `.sql` are not indexed.

The `.mjs` half still has to RUN: a Tier-2 consumer (no `package.json`) runs it
from its private runtime, as `node scripts/.claude-skills/symbol-index/refresh.mjs`
(there is no `npm run` alias there). Everything else
— `/plan`, `/audit-plan`, `/audit-code`, `/ship-checked`, and the browser lenses — is
language-agnostic and works regardless.

**Don't reason about this by hand — ask:**

```bash
node C:/GIT/claude-engineering-skills/scripts/skills-fit-check.mjs --repo-root .
```

It prints FITS / PARTIAL / MISMATCH per skill for the repo you point it at, and
is the authoritative answer — the architectural-memory verdict is coupled by
test to the extractor's real short-circuit, so it cannot quietly go stale.

`npm run sync` detects which tier a target is in and says so.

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
governance note in [AGENTS.md](../../../AGENTS.md)).
