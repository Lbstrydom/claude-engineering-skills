# Claude Engineering Skills

A bundle of **AI-pair-programming skills** for planning, auditing, testing, and shipping code. Works with Claude Code, VS Code Copilot, Cursor, Windsurf, and any terminal.

Three-model audit loop (Claude plans/codes, GPT audits, Gemini reviews) with adaptive learning, real-user persona testing against live URLs, and an architectural-memory layer that catches duplicate-function drift before code gets written.

## Quick Reference

**Slash commands** (Claude Code / Copilot / Cursor):

> **VS Code Copilot users**: skills load through TWO native mechanisms — the
> committed `.claude/skills/**` directory is auto-discovered by Copilot's
> [Agent Skills](https://code.visualstudio.com/docs/agent-customization/agent-skills)
> (the cross-agent open standard; also read by Copilot CLI and the cloud
> agent). Since VS Code 1.109 those skills surface directly as `/<name>` slash
> commands in Copilot Chat. [`AGENTS.md`](AGENTS.md) is picked up automatically
> as always-on project instructions. Skills need no setup; keys do — see below.

| When you want to… | Command |
|---|---|
| Design a feature (auto-detects backend / frontend / full-stack) | `/plan <task>` |
| Run the whole feature flow on autopilot | `/cycle <task>` |
| Iterate on a plan with GPT + Gemini (max 3 rounds) | `/audit-plan <plan-file>` |
| Audit code against its plan (multi-pass + Gemini final) | `/audit-code <plan-file>` |
| QA a deployed app as a persona (Playwright + P0–P3) | `/persona-test "<persona>" <url>` |
| Lock a fix's behaviour with a Playwright spec | `/ux-lock <commit-or-description>` |
| Pre-push quality gate (test + lint + commit + push) | `/ship-checked` |
| "Why is this code shaped this way?" | `/explain <file:line>` |
| Brainstorm with multiple LLMs (you drive convergence) | `/brainstorm <topic>` (add `--with-gemini`) |
| Sync AGENTS.md / CLAUDE.md across all AI agents | `/ai-context-management audit` |
| Bootstrap or add to per-repo security memory (incident log) | `/security-strategy bootstrap` · `/security-strategy add-incident` |

**Architectural-memory** (terminal):

| Command | What it does |
|---|---|
| `npm run arch:refresh` | Incremental: re-extract changed files, copy-forward the rest |
| `npm run arch:refresh:full` | Full rebuild from scratch |
| `npm run arch:render` | Generate `docs/architecture-map.md` (Mermaid + flat tables) |
| `npm run arch:drift` | Compute drift score for active snapshot |
| `npm run arch:duplicates` | List top cross-file duplicate clusters (refactor targets). Opt-in size floor: `--min-lines 6` skips symbols of 5 lines or fewer (default `0` = off; env `ARCH_DUPLICATE_MIN_LINES`) — [details](docs/reference/architecture-index.md) |
| `npm run security:refresh` | Re-parse `docs/security-strategy.md` and refresh the security_incidents Supabase index (auto-runs post-push from `/ship-checked`) |

**Requirements layer** (terminal) — a materialized view of the codebase's de-facto invariants, surfaced to `/audit-code` as a rubric:

| Command | What it does |
|---|---|
| `node scripts/requirements.mjs extract --files <a,b,…> [--runs N]` | Extract de-facto requirements from the given files (LLM ×N, merged) → `.requirements/candidates.json` + `gaps.json` |
| `node scripts/requirements.mjs reconcile` | Fold candidates + gap assessments + hand-curated `.requirements/overrides.json` into `.requirements/ledger.json` |
| `node scripts/requirements.mjs index` | Print the active requirements index |
| `node scripts/requirements.mjs render` | Render the ledger as a human-readable map → `docs/requirements-map.md` (Mermaid pie + grouped tables) |

Once `.requirements/ledger.json` exists, `/audit-code` automatically injects in-scope invariants as a rubric. See [`.requirements/README.md`](.requirements/README.md).

**Workflow**:

```
Full cycle (one command):       /cycle <task>     ← runs everything end-to-end

Atomic chain:
  /plan → /audit-plan → (you implement) → /audit-code → /persona-test → /ux-lock → /ship-checked

Side-channels (anytime):
  /brainstorm   — second opinion with OpenAI/Gemini, manual convergence
  /explain      — read-only context synthesis from arch-memory + git
  Arch-memory   — Claude Code ONLY: auto-fires on UserPromptSubmit for "fix" /
  consult hook    "add" / "implement" etc. Other hosts (Copilot, Cursor) have no
                  hook — there the AGENTS.md rule is run by hand.
```

---

## Using it in VS Code

**Which to use** (VS Code 1.151.1 on Windows, observed 2026-12-31): with a Claude subscription, the **Claude Code
extension**, which worked very well. Otherwise **Copilot**: it worked for a new user, an audit interrupted by closing the
window, `/click-test`, `/persona-test`, `/ux-lock` and a `/fleet` with three workers. VS Code's own **Claude** chat showed
"No models available" with a Claude subscription: it needs a Copilot plan that includes Claude models, or an API key.

A new folder opens in **Restricted Mode**, where the send button stays grey until you trust the folder.

1. **Pick the chat**: the Claude Code extension, or **Copilot** in the chat's Session Target list. The harness decides which
   instruction files load, not the model. Do not set up anything new for **Local**: VS Code removes it in February 2027. If
   you still use it, [its hooks need a setting](skills/fleet/references/vscode-hooks.md).
2. **Put keys in a file, not only in Windows variables.** An agent's shell may not see variables your terminal sees. Use
   `~/.audit-loop.env` (all repos) or the repo's `.env`. A company on Azure also sets `AUDIT_ROUTE=azure` in that shared
   file, so a lost setting refuses instead of using public OpenAI ([Azure work profile](docs/runbooks/azure-work-profile.md)).
3. **Check what the agent will use.** Run this from the chat, then from your own terminal; it warns when the two can differ:

   ```bash
   node scripts/check-setup.mjs
   ```

   In a repo that received the skills by sync, the path is `scripts/.claude-skills/check-setup.mjs`.
4. **Type `/<skill-name>`** in the chat, for example `/audit-plan`. Audits take minutes; how the agent runs them in the
   background, and writes commands on Windows, is in [host tools](docs/audit/shared-references/host-tools.md).
5. **On Windows**, if hooks fail or `node` is "not found" in the chat, follow the
   [VS Code hooks workaround](skills/fleet/references/vscode-hooks.md).

<!-- arch-map-discoverability:start -->
## Architecture

See [`docs/architecture-map.md`](docs/architecture-map.md) — generated index of every symbol in this repo, grouped by domain, with Mermaid diagrams. Regenerated on `/ship-checked` or via `npm run arch:render`.
<!-- arch-map-discoverability:end -->

## Quick Start

**Add the bundle to a repo** — one command, and the same one to update it later:

```bash
npx github:Lbstrydom/claude-engineering-skills /path/to/your/repo
```

That installs the skills into `<repo>/.claude/skills/`, the runners into
`<repo>/scripts/.claude-skills/`, maintains the managed `.gitignore` block, and
prompts for API keys. Nothing is written to your home directory. Add `--dry-run`
to see what would change.

**Use `npx` here even if your project is on pnpm, yarn or bun.** npm ships with
Node, so `npx` is present regardless of which manager your project uses, and it
is the only spelling of this command that works: `pnpm dlx github:…` fails with
`ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED` (verified 2026-08-15). Your project's own
package manager is detected separately — see
[Package managers](#package-managers) below.

> **Know what that command does.** It fetches this repo and runs its `prepare`
> script — remote code execution, by design, which is what any installer is.
> pnpm's refusal above is not a bug: pnpm is deny-by-default on lifecycle
> scripts and npm is allow-by-default, so `npx` is *also* the spelling with the
> weaker default. If you would rather read the code before it runs — or your
> policy requires it — clone first and install from a checkout you have
> inspected, which needs no lifecycle script on the target:
>
> ```bash
> git clone https://github.com/Lbstrydom/claude-engineering-skills.git
> cd claude-engineering-skills && npm run sync -- --target-path /path/to/your/repo
> ```
>
> Pin the one-liner to a reviewed revision with
> `npx github:Lbstrydom/claude-engineering-skills#<tag-or-sha> <dir>`; plain
> `npx github:…` takes whatever is on `main` at that moment.

**Then teach the agent to run your app, once.** This bundle cannot know how your project starts, so that part is a
skill of your own: in Claude Code run `/run-skill-generator` (other hosts: write `.claude/skills/<name>/SKILL.md` by
hand), read it, and commit it: the install does not git-ignore `.claude/skills/` (an older `.gitignore` line may, then use `git add -f`). Cover a clean start, opening one real screen and one quick test, with no secrets. Pick a
name this bundle does not use, so an update leaves it alone.

**Working on the bundle itself** (contributors):

```bash
git clone https://github.com/Lbstrydom/claude-engineering-skills.git
cd claude-engineering-skills
node setup.mjs
```

The wizard configures API keys, the learning database and dependencies. It does
**not** install skills anywhere: this repo's `.claude/skills/**` is committed, so
`git pull` is the whole update.

**Deploying from here into another repo**:

```bash
npm run sync -- --target-path /path/to/your/repo
```

`npm run sync` with no argument syncs every registered consumer. Full model:
[`docs/reference/skill-surface-ownership.md`](docs/reference/skill-surface-ownership.md).

> **Upgrading from a pre-2026-07-30 install?** Earlier versions wrote a
> machine-global copy to `~/.claude/skills/`, which shadows the correct
> repo-scoped one with undefined precedence. Remove it with
> `node scripts/install-skills.mjs --uninstall-legacy` (receipt-bounded — it
> cannot touch skills you wrote yourself).

### API keys

The wizard prompts for these (only `OPENAI_API_KEY` is required to start;
everything else degrades gracefully when absent — see
[`.env.example`](.env.example) for the full annotated list):

| Key | Unlocks |
|---|---|
| `OPENAI_API_KEY` | GPT auditor (required) |
| `GEMINI_API_KEY` | Gemini independent final review (falls back to Claude Opus) |
| `ANTHROPIC_API_KEY` | Claude Opus fallback reviewer, brief generation |
| `OPENROUTER_API_KEY` | OSS models (GLM) — tiered-pipeline discovery/triage, model-eval candidates |
| `AUDIT_DB_URL` | Cloud learning store (Supabase Postgres) — optional, local-only mode works without it |

### Corporate / Azure setup

Running behind **Azure AI Foundry / Azure OpenAI** (restricted-model
enterprise environments): the whole bundle runs on an opt-in Azure profile —
GPT via Azure OpenAI, the final reviewer via Foundry-hosted Claude, Azure
embeddings — activated purely by env vars, with zero drift from the public
setup (no Azure env set → byte-identical public behavior).

```bash
cp defaults/work-profile.env.example .env   # then fill in your endpoints + deployments
```

Full guide: [`docs/runbooks/azure-work-profile.md`](docs/runbooks/azure-work-profile.md)
(endpoint/deployment reference, provider precedence, quotas, rollback).

## Skills

All skills support **JS/TS** and **Python** (FastAPI, Django, Flask) with automatic stack detection.

| Skill | Purpose |
|-------|---------|
| **[plan](skills/plan/SKILL.md)** | Unified planner — auto-detects backend/frontend/full-stack scope, lazy-loads the right principle set |
| **[audit-plan](skills/audit-plan/SKILL.md)** | Iteratively audit a plan with GPT + Gemini final gate (max 3 rounds, rigor-pressure stop) |
| **[audit-code](skills/audit-code/SKILL.md)** | Multi-pass code audit, R2+ ledger suppression, debt capture, Gemini final review |
| **[cycle](skills/cycle/SKILL.md)** | End-to-end orchestrator: plan → audit-plan → impl gate → audit-code → persona-test → ux-lock → ship |
| **[explain](skills/explain/SKILL.md)** | Synthesises arch-memory + git history + AGENTS.md principles to answer "why is this here?" |
| **[ux-lock](skills/ux-lock/SKILL.md)** | Generates Playwright e2e specs that lock fixes' public DOM contracts (role, aria, data-testid — not CSS classes); verify-mode grades a plan against live impl |
| **[persona-test](skills/persona-test/SKILL.md)** | Drives a browser as a persona against a live URL → P0–P3 findings + qualitative debrief; results auto-correlate with audit findings |
| **[ship](skills/ship-checked/SKILL.md)** | Pre-push quality gate; warns on open persona-test P0s + missing regression specs |
| **[brainstorm](skills/brainstorm/SKILL.md)** | Concept-level multi-LLM thinking partner; user-driven manual convergence |
| **[ai-context-management](skills/ai-context-management/SKILL.md)** | Keeps AGENTS.md / CLAUDE.md aligned across Claude / Copilot / Cursor / Windsurf |
| **[nav-audit](skills/nav-audit/SKILL.md)** | System-level nav/IA audit — builds the whole nav graph from source, checks offered-vs-needed against the persona registry |
| **[visual-audit](skills/visual-audit/SKILL.md)** | Math-first paint audit — token conformance, light/dark theme parity, layout physics, focus/state signifiers |
| **[click-test](skills/click-test/SKILL.md)** | Structural DOM audit of a live app — semantic-HTML contracts across every interactive element |
| **[security-strategy](skills/security-strategy/SKILL.md)** | Maintains the per-repo security incident memory (`docs/security-strategy.md` + Supabase index) |
| **[skills](skills/skills/SKILL.md)** | Quick reference for every available skill, read directly from SKILL.md frontmatter |

`/plan-backend`, `/plan-frontend`, and `/audit-loop` were removed once their replacements (`/plan`'s auto-detected scope, and `/cycle` / atomic `/audit-plan` / `/audit-code`) fully covered their use cases — they are no longer installed or invokable.

**Cross-skill data flow**: every skill writes to a shared Supabase store via `scripts/cross-skill.mjs`. Plans link to audit runs (`plan_id`); ux-lock's Playwright specs link to source findings; persona-test P0/P1s become bandit reward labels; ship logs gate outcomes. See views: `audit_effectiveness`, `unlocked_fixes`, `regression_saves`, `ship_gate_effectiveness`.

### Discovering skills (cheatsheet `/skills`)

Don't memorise every skill — surface them on demand. The `/skills` skill reads SKILL.md frontmatter directly (so the listing can never drift) and renders a compact reference. Five entry points:

| Where you are | How to invoke |
|---|---|
| Claude Code (CLI / VS Code extension) | `/skills`, `/skills <name>`, `/skills --search "<term>"` |
| GitHub Copilot Chat (VS Code, JetBrains) | `/skills` (Agent Skills auto-discovered from `.claude/skills/`) |
| Cursor / Windsurf Chat | `/skills` (Agent Skills open standard) |
| VS Code Command Palette | `Cmd/Ctrl+Shift+P → Run Task → Skills: List all` (also `Skills: Detail for one skill`, `Skills: Search`, `Skills: Open SKILLS-INDEX.md`) |
| Plain terminal | `npm run skills:help` (or `npm run skills:help -- <name>`, `npm run skills:help -- --search "<term>"`) |
| Just browsing | [`docs/SKILLS-INDEX.md`](docs/SKILLS-INDEX.md) — auto-generated by `npm run skills:index` |

## Three-Model Audit Architecture

```
Claude/Copilot (plans + implements)
    ↓
GPT (5 parallel passes: structure, wiring, backend, frontend, sustainability)
    ↓ deliberation: accept / challenge / compromise
Gemini Pro, newest (independent final review: bias, consensus, missed issues)
    ↓
Adaptive learning (bandit arms, FP tracker, meta-assessment, prompt evolution)
```

1. **GPT audits** in 5 focused passes
2. **Claude triages** each finding — accept, challenge, or defer
3. **GPT deliberates** on challenges — sustain, overrule, or compromise
4. **Fixes applied**, then R2+ re-audits with suppression of resolved findings
5. **Gemini Pro** (the newest, via `latest-pro`) independent final review (catches blind spots in the GPT-Claude loop)
6. **Debt review** triggers when deferred findings reach critical mass
7. **Meta-assessment** periodically evaluates audit-loop quality, recommends prompt changes

**CLI entry point** (when not in an AI skill orchestrator):

```bash
node scripts/audit-loop.mjs code docs/plans/<name>.md       # Full orchestrated loop
node scripts/openai-audit.mjs code docs/plans/<name>.md     # GPT audit only
node scripts/gemini-review.mjs review <plan> <transcript>   # Gemini review only
```

**Scope control**: default audits only git-changed files. Override with `--scope full`, `--exclude-paths 'vendor/**'`, or a `.auditignore` file.

## Learning System

The audit loop gets smarter over time:

| Component | What it does |
|-----------|-------------|
| **Thompson Sampling** | Selects best-performing prompt variant per pass (bandit arms) |
| **FP Tracker** | Tracks recurring false positives with exponential decay; auto-suppresses patterns with <15% acceptance |
| **Meta-Assessment** | Every ~4 runs: evaluates FP rate, severity calibration, convergence speed; recommends prompt changes |
| **Prompt Evolution** | Creates experimental prompt variants, tests them via bandit, promotes winners |
| **Debt Review** | Clusters deferred findings by file/principle/recurrence; ranks refactor candidates by leverage |
| **User-Impact Reward** | Bandit also rewards findings that `/persona-test` later confirmed in a live browser |

Learning applies to **both** GPT audit passes and Gemini final review.

## Architectural Memory

Per-repo symbol-index in Supabase (with embeddings) catches duplicate-function drift before code gets written.

**Indexes**: every function, class, component, hook, route, method, and exported constant — name, file path, signature, body checksum, LLM-generated 1-line purpose summary, embedding vector. Snapshot-isolated per refresh.

**Catches drift via 5 surfaces**:
1. **Plan-time** — `/plan` consults the index in Phase 0.5; near-duplicates appear as a "Neighbourhood considered" callout
2. **Ad-hoc-fix time (Claude Code only)** — a `UserPromptSubmit` hook auto-fires on intent verbs (`fix`, `add`, `implement`, etc.) and prepends a consultation callout to Claude's context. This is *acceleration, not cross-agent enforcement*: Copilot, Cursor and other hosts get no hook and must run the consultation command from AGENTS.md by hand
3. **Audit-time** — `/audit-code --scope=full` inlines the full symbol catalogue
4. **Drift sweep** — weekly GH workflow opens a sticky issue when cosine-similar symbol pairs cluster
5. **Render** — locally-generated `docs/architecture-map.md` with Mermaid C4 diagrams per domain

**Setup per consumer repo**:

```bash
# Requires AUDIT_DB_URL (the cloud learning store DSN) in .env, then:
npm run arch:refresh:full
git add .audit-loop/repo-id package.json
git commit -m "feat(arch-memory): initial index"
```

> **Do not stage `docs/architecture-map.md`.** It is a Category A generated
> artifact (gitignored): its header carries a timestamp + commit sha + refresh_id
> and its body carries LLM-written domain summaries rendered from the cloud
> symbol index, so two renders of the same commit differ. Regenerate it locally
> with `npm run arch:render` whenever you need it. See the generated-artifact
> policy in [AGENTS.md](AGENTS.md).

> **Refreshes publish from the default branch only.** Each refresh becomes the active index, and the
> next incremental refresh anchors on it, so a branch snapshot would make `main` diff from a commit it
> never had and carry stale symbols forward. Off the default branch (or detached at a commit it does not
> contain) `arch:refresh` skips and says why. Opt out with `--allow-branch-publish` or
> `ARCH_REFRESH_ALLOW_BRANCH_PUBLISH=1`, then run `npm run arch:refresh:full` on the default branch.
> Details: [environment-variables.md](docs/reference/environment-variables.md#architectural-memory-refresh).

**Cost**: ~$0.50 for first full refresh of a 1000-symbol repo (Haiku purpose summaries + Gemini `gemini-embedding-001`). Steady-state ~$0 thanks to signature-hash caching. Per-prompt hook consultation: ~$0.0003.

**Tracked in consumer repos**: `.audit-loop/repo-id`, `.audit-loop/domain-map.json` (path-based domain rules), `package.json` arch:* scripts. **Generated locally, never staged**: `docs/architecture-map.md` (see above). Synced runtime files (`scripts/lib/symbol-index/*`, `scripts/symbol-index/*`, `.claude/hooks/arch-memory-check.sh`) are gitignored — managed by `npm run sync` from the source repo.

## Package managers

The bundle works in **npm, pnpm, yarn and bun** consumer repos. Which one
governs a repo is resolved by
[`scripts/lib/package-manager.mjs`](scripts/lib/package-manager.mjs) —
the `packageManager` field first, then the lockfile on disk, then npm — and
everything that installs a dependency or prints an install hint goes through it.

This matters because the managers are not interchangeable at the tree level:
npm cannot read pnpm's symlinked `node_modules` and aborts outright, while
`pnpm add` in an npm repo quietly leaves a second lockfile behind. A repo
carrying two managers' lockfiles is therefore reported ambiguous and left alone
rather than guessed at — declare a `packageManager` field to settle it.

**Adding a call site that installs a package or prints an install command? Route
it through that module.** A hardcoded `npm install` / `npx` is wrong advice in
three of the four supported managers, and in pnpm's case it corrupts the tree.

## Browser Tools

`/persona-test` and `/ux-lock` use Playwright via `.mcp.json` (auto-discovered by Claude Code). Required first-time install — in your project's own package manager:

```bash
npx playwright install chromium
```

```bash
pnpm exec playwright install chromium
```

(`yarn exec …` / `bunx …` for the other two. The skills print whichever matches
your repo, so you can copy the command out of the failure message.)

**`exec`, not `dlx`** — and this is a supply-chain point, not a style one.
`npx <bin>` runs the copy in `node_modules/.bin` when there is one and fetches
nothing; `pnpm dlx` **always** resolves and downloads a fresh copy, so it
re-fetches at run time a package your lockfile already pins. Measured
2026-08-15 against playwright 1.62.1: `npx playwright --version` fetched
nothing, `pnpm dlx playwright --version` downloaded 2 packages. Reserve
`dlx`/`bunx` for running something you have deliberately *not* installed.

Windows users — see [CLAUDE.md](CLAUDE.md#claude-code-only-notes) for the `npx.cmd` MCP override needed by Claude Code's process spawner. **VS Code Copilot on Windows** needs a different override — if a stdio MCP server fails with `ENOENT` on a VS Code older than 1.111, see [the Windows spawn-failure section](docs/audit/shared-references/browser-tool-detection.md#prerequisites-and-the-windows-spawn-failure) for the `.vscode/mcp.json` `cmd /c` fallback (the CLAUDE.md override above is Claude-Code-only and does not apply to Copilot).

## Supported Platforms

Skills are **repo-scoped**, never machine-global: they live in the repo's own
`.claude/skills/<name>/`. A SKILL.md cites its runner paths, and those depend on
the deployment layout (`scripts/X.mjs` here, `scripts/.claude-skills/X.mjs` in a
consumer), so one machine-wide copy cannot be correct in two repos — see
[`docs/reference/skill-surface-ownership.md`](docs/reference/skill-surface-ownership.md).

| Platform | Skill location | Invoke |
|----------|---------------|--------|
| **Claude Code** (CLI, VS Code, Desktop) | `<repo>/.claude/skills/<name>/` | `/<skill-name>` |
| **VS Code Copilot** (1.109+) | `<repo>/.claude/skills/<name>/` (Agent Skills) | `/<skill-name>` in Copilot Chat |
| **Cursor** | `<repo>/.claude/skills/` | `/<skill-name>` or terminal |
| **Windsurf** | `<repo>/.claude/skills/` | `/<skill-name>` or terminal |
| **Any terminal** | N/A | `node scripts/openai-audit.mjs code <plan-file>` (in a consumer: `scripts/.claude-skills/openai-audit.mjs`) |

## Environment Variables

| Variable | Required | Purpose |
|----------|----------|---------|
| `OPENAI_API_KEY` | **Yes** | GPT auditing |
| `GEMINI_API_KEY` | No | Gemini final review + Flash context briefs |
| `ANTHROPIC_API_KEY` | No | Claude Opus fallback + Haiku purpose summaries |
| `AUDIT_DB_URL` | No | Postgres DSN for the cloud learning store (Supabase pooler or self-hosted). Unset → local-only mode |
| `AUDIT_DB_SSL_MODE` | No | `require` (default) / `no-verify` (Supabase poolers) / `disable` (localhost non-TLS) |
| `META_ASSESS_INTERVAL` | No | Run meta-assessment every N audits (default 4) |
| `ARCH_RENDER_MAX_SYMBOLS` | No | Cap on symbols pulled into the rendered map (default 50000) |
| `ARCH_DRIFT_SCORE_THRESHOLD` | No | Drift score above this is RED (default 20) |
| `PERSONA_TEST_APP_URL` | No | Default app URL for `/persona-test list` |
| `PERSONA_TEST_REPO_NAME` | No | Repo name for cross-referencing audit findings |

## Learning Store

Set `AUDIT_DB_URL` to a Postgres 13+ DSN to enable cloud / cross-repo
persistence (debt ledger, audit history, bandit arms, FP patterns). Works
against Supabase (Session pooler, port 5432), self-hosted Postgres, RDS,
Neon, Railway, etc. Requires the `pgvector` and `pg_trgm` extensions.

Unset → local JSON files only, single audit session, zero cloud. See
[AGENTS.md → Postgres-Parity Store](AGENTS.md#postgres-parity-store-m1m4)
for the connection model + setup recipe.

Don't have a Postgres yet? [docs/runbooks/provisioning-postgres.md](docs/runbooks/provisioning-postgres.md)
picks a route (managed / Docker / your own box) and tells you how to check a
candidate provider works **before** you commit to it — `CREATEROLE` is a hard
requirement and several managed tiers withhold it.

## Security

- `.env` files are gitignored; API keys are never logged
- Sensitive file patterns excluded from external API calls
- All subprocess calls use `execFileSync` (no shell string interpolation)
- Brainstorm topic is run through `redactSecrets()` before sending to providers
- Installer verifies SHA checksums against manifest before writing files

See [SECURITY.md](SECURITY.md) for vulnerability reporting.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup and PR guidelines.

## License

MIT — see [LICENSE](LICENSE)
