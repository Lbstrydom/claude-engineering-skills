# Plan: Audit routing on the Azure work profile — env layering, AUDIT_ROUTE, route line, bundle stamp
- **Date**: 2026-11-28
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM CLIs + libs; no UI)
- **Target domain(s)**: `audit-orchestration`, `fleet`, `shared-lib`
- ⚠ **Cross-domain work** — touches >1 domain; the crossings are intentional (one env/credential seam read by audit CLIs and by fleet).

## 1. Context Summary

Detected scope: backend · stack `js-ts` · no Python.

A consumer coordinator running CES tooling under the Azure work profile hit four
problems in one day. All four sit on the env/credential seam, which is Tier 3
(sensitive-path egress: a wrong route sends source to the wrong provider on the
wrong credential).

1. **A worktree `.env` silently replaces the main checkout's.** A one-line
   worktree `.env` (`FINAL_REVIEW_PROVIDER=gemini`) hid every key in the main
   `.env`; `OPENAI_API_KEY` fell through to `~/.audit-loop.env`, whose key was
   stale, and the audit died on a 401 that read as "bad key".
2. **No way to keep audits off Azure while the profile stays on.** The arch
   index and the drift task must stay on Azure (one embedding space; summaries
   ride the Azure GPT route since #535), but `azureConfig.active` is a single
   switch for everything.
3. **The audit never says which route it used.** A plan audit's GPT rounds ran
   on Azure unnoticed.
4. **Fleet warns "synced tooling has no bundle stamp" in every hydrated
   worktree** of a consumer whose main checkout has the stamp.

### Code Trace (pinned to `c840f6e8`)

- **Item 1.** Every CLI imports `scripts/lib/load-env.mjs` → `loadSharedEnv()`
  `scripts/lib/load-shared-env.mjs:236 (c840f6e8)` → `loadCwdLayer()`
  `:47` → `discoverLocalEnvPath()` `scripts/lib/shared-cloud-config.mjs:203 (c840f6e8)`.
  That function returns the FIRST `.env` in `chainWithinRepo(cwd, repoRoot)`
  (`:143`) — in a linked worktree that is the worktree's own `.env` — and
  consults `ctx.mainRoot` (`:213`) only when the walk found nothing. One file
  is pinned into `DOTENV_CONFIG_PATH` and loaded (`:54`). `config.mjs:28`
  calls the same `loadSharedEnv()`; it holds no order of its own. The doctor
  view `readEnvLayers()` (`load-shared-env.mjs:171`) and `resolveCloudConfig()`
  (`shared-cloud-config.mjs:464`, called from `scripts/check-setup.mjs:177,239,898`
  and `scripts/doctor.mjs:218`) all take that one path, so check-setup and
  the runtime agree with each other and are both wrong in the same way.
  The 2026-08-15 / 2026-08-17 incident notes (`load-env.mjs` docblock,
  `discoverLocalEnvPath` docblock) fix the invariant this plan must keep: the
  repository decides, and a `.env` ABOVE the repo root is never reachable from
  inside a work tree.
- **Item 2.** `buildAzureConfig()` `scripts/lib/config.mjs:880 (c840f6e8)` sets
  `active` from `AZURE_OPENAI_ENDPOINT` alone; `azureConfig` (`:999`) is a frozen
  module snapshot. Audit-path readers: `openai-audit.mjs:745` (key gate) and
  `:787` (`createOpenAIClient({purpose:'gpt'})`, which reads `azureConfig` at
  `scripts/lib/openai-client.mjs:146`); `wireModel()` and the request-route
  record in `scripts/lib/audit/llm-helpers.mjs:179,268`; the final-review
  auto-detect `selectProvider()` `scripts/lib/final-review/providers.mjs:379`
  (default `azureActive = azureConfig.active`); /brainstorm via
  `resolveProviderAvailability()` / `defaultProviders()`
  `scripts/lib/provider-availability.mjs:39,135` (called from
  `scripts/brainstorm-round.mjs:227,781,824`) and its OpenAI adapter
  `scripts/lib/brainstorm/openai-adapter.mjs:15,23`; and every bare
  `createAnthropicClient()` in an audit process, which ADOPTS the Azure Claude
  route via `resolveClaudeRouteFromEnv()` (`scripts/lib/anthropic-client.mjs:464`,
  `scripts/lib/azure-claude-route.mjs:119`). The pre-push audit is the hook body
  written by `scripts/install-prepush-hook.mjs:390`, which runs
  `openai-audit.mjs` as a child with the inherited env — it honours whatever
  `openai-audit.mjs` honours.
- **Item 3.** The only route line is `checkAuditReadiness()`
  `scripts/lib/install/audit-readiness.mjs:70 (c840f6e8)` inside `check-setup`;
  `gemini-review.mjs ping` prints a route (`scripts/gemini-review.mjs:676`), a
  review does not. Key-file attribution already exists as a pure function:
  `resolveVariable()` / `credentialSource()` `scripts/lib/env-provenance.mjs:84,184`
  over `readEnvLayers()` — but it reports a LAYER label (".env"), not the file.
- **Item 4.** `staleBundleWarning()` `scripts/lib/fleet/bundle-stamp.mjs:38 (c840f6e8)`
  reads `<worktree>/scripts/.sync-manifest.json` and `<main>/scripts/.sync-manifest.json`;
  `scripts/skills-hydrate.mjs:99` writes exactly that path, and so does the
  canonical consumer one-liner `CONSUMER_HYDRATE_NPM_SCRIPT`
  `scripts/lib/worktree-preflight.mjs:44`. **The paths agree; the path is not the
  cause.** Measured on this machine 2026-11-28 (`git worktree list` + a stat of
  each worktree's manifest, plus each consumer's `package.json` `skills:hydrate`):
  three consumers' `skills:hydrate` is an inline `node -e` copy of the one-liner
  from before it copied the manifest (it copies `scripts/.claude-skills` and
  never names `.sync-manifest.json`), and every hydrated worktree of those three
  has tooling and no manifest (5/5, 5/5, 4/4 sampled). The fourth consumer uses
  its own tracked hydrator script and its worktrees DO have the stamp (5/5).
  `package.json` is the consumer's: the sync never rewrites it
  (`scripts/lib/sync-run-summary.mjs:27` "Printed, never applied"), so the
  stale recipe is permanent, and fleet's remedy — "run `npm run skills:hydrate`"
  — re-runs the recipe that cannot stamp. The warning is a loop.

### Patterns reused vs new

Reused: `discoverLocalEnvPath`'s git-context boundary, `readEnvLayers` /
`composeEnvLayers`, `resolveVariable` (env-provenance), `resolveProviderAvailability`
as the ONE route oracle, `createOpenAIClient`'s existing `options.azure` and
`options.fetch` injection, `checkMarkerRemedies` / `circularHydrateEntry` and the
sync summary's circular-hydrate block. New: one side-effect-free module
(`scripts/lib/audit-route.mjs`) and one formatter (`scripts/lib/audit-route-line.mjs`).

### Neighbourhood considered

`get-neighbourhood` (cloud, coverage `verified`): `resolveCloudConfig` banded
`precedent / above-floor-cluster`; everything else `review`. Opened it: it resolves
the DSN bundle from (process, local, shared) — the same three-layer shape this plan
extends. **Decision: extend, not sibling** — `resolveCloudConfig` takes the layered
local stack instead of one path (§7), so check-setup's view cannot drift from the
runtime's.

## 2. Proposed Architecture

```mermaid
graph LR
  subgraph Env
    D[discoverLocalEnvLayers] --> L[loadCwdLayer: worktree then main, override:false]
    D --> R[readEnvLayers: local stack + per-file attribution]
  end
  subgraph Route
    AR[audit-route.mjs: parseAuditRoute + declareRoutePurpose] --> PA[provider-availability: auditAzureConfig + resolveProviderAvailability]
    AR --> AC[anthropic-client ambient adoption]
  end
  PA --> OA[openai-audit.mjs]
  PA --> GR[gemini-review / selectProvider]
  PA --> BR[brainstorm-round + openai-adapter]
  PA --> LH[llm-helpers wireModel + route]
  R --> RL[route-line.mjs]
  PA --> RL
  RL --> OA
  RL --> GR
  subgraph Fleet
    WP[worktree-preflight: isStamplessRemedy] --> BS[bundle-stamp warning]
    WP --> DP[doctor probe hydration/remedy-missing]
    WP --> SS[sync run summary]
  end
```

### Item 1 — layered local `.env` (one oracle)

- `discoverLocalEnvLayers(cwd)` in `shared-cloud-config.mjs` returns the ordered
  list of local `.env` files, highest precedence first:
  `[nearest-in-repo (as today), main-checkout root .env]`. The second entry is
  added only when `cwd` is in a LINKED worktree, the main root differs from the
  repo root, and the main `.env` exists. Outside a work tree: unchanged (the
  unbounded walk, one file). The repo-root boundary is untouched — the only file
  added is `--git-common-dir/..`/`.env`, which the existing `main-worktree`
  branch already reaches; nothing above a root becomes reachable (#11, #16).
- `discoverLocalEnvPath()` becomes `discoverLocalEnvLayers()[0]?.path ?? null`
  — same answer as today for every caller that wants "the" file (`set-provider`
  writes, notices). **One decision function, two views** (#5).
- `loadCwdLayer()` loads each layer in order with dotenv `override:false`:
  the worktree's keys land first and win, the main `.env` fills the gaps; the
  shell still wins over both. It pins `DOTENV_CONFIG_PATH` to the top file (as
  today, for every reader of that variable) and records the pin it WROTE in
  `_AUDIT_LOOP_ENV_PINNED=<that same path>`.
- **Child-process protocol** (R2-H1). A pin is **loader-created** iff
  `DOTENV_CONFIG_PATH` equals `_AUDIT_LOOP_ENV_PINNED` byte-for-byte; anything
  else — no sentinel, or a sentinel naming a different file because the child
  (or its launcher) replaced the pin — is an **operator pin** and loads exactly
  that one file. A loader-created pin is NOT authoritative for a child: the
  child re-runs `discoverLocalEnvLayers` from its OWN cwd, so its FILE stack
  is the one for where it runs, and a same-cwd child gets the same stack the
  parent had. **Values the parent already loaded still arrive as inherited and
  outrank the child's files** (dotenv `override:false`, exactly as today for
  every child of every loader). This plan does not change that precedence; the
  route line makes it visible (an inherited value that differs from the
  child's file is reported as `launch environment`). Reconciling
  loader-injected from launcher-set values is deferred (Out of Scope below).
  The sentinel binds to the exact path, so an inherited sentinel can never
  attach an underlay to a pin it did not write. No separate underlay variable
  exists — discovery is the one oracle, re-asked.
- **The notice** (stderr, once per process tree, sentinel like
  `_AUDIT_LOOP_SHARED_LOADED`): `[env] worktree .env layered over the MAIN
  checkout's .env (<worktree path> over <main path>): the worktree overrides
  N main key(s): A, B, C; every other main key now fills the gaps.` Key NAMES
  only; values are never read into the message. With zero overlap it still says
  the main `.env` now fills the gaps (the behaviour change must be visible once).
- **A discovered layer that cannot be read** (R1-H4). Discovery stats; the load
  reads. ENOENT between the two (a race, or a deletion) is "absent" — the same
  answer discovery would now give. Any other read error, or a dotenv parse
  failure, prints one stderr line naming the FILE and the error code
  (`[env] .env layer unreadable (EACCES): <path> — its keys are NOT loaded`),
  never a value, and the layer contributes nothing. It does not abort: a CLI
  that cannot read a `.env` today proceeds silently; it now proceeds LOUDLY,
  and the route line (Item 3) names the file each credential actually came
  from, so a lower-layer key standing in for an unread one is visible on the
  very line an operator reads. The doctor view (`readEnvLayers`) already
  returns per-layer `errors`; it gains one entry per unreadable local file.
- `readEnvLayers()` and `resolveCloudConfig()` take the same stack:
  `local` = the composition (top over underlay), plus `localFiles:
  [{path, parsed}]` so attribution can name the FILE. check-setup and doctor
  pass `discoverLocalEnvLayers(repoPath)` paths, so a check-setup in a worktree
  reports the DSN and keys the runtime will actually see (#5, #19).

### Item 2 — `AUDIT_ROUTE=direct|azure` (per purpose, one oracle)

- `scripts/lib/audit-route.mjs` (side-effect-free, no `config.mjs` import, so
  `anthropic-client.mjs` may use it): `AUDIT_ROUTE_VAR = 'AUDIT_ROUTE'`;
  `parseAuditRoute(env)` → `'direct' | 'azure' | 'default'` (unset/blank =
  `default`), **throws** `AuditRouteError` naming the variable and the two legal
  values on anything else; `declareRoutePurpose('audit')` / `routePurpose()` —
  process-local state, set first thing in the `main()` of `openai-audit.mjs`,
  `gemini-review.mjs` and `brainstorm-round.mjs`; `auditAvoidsAzure(env)` =
  purpose is `audit` AND route is `direct`.
- **Why a process purpose, not an env check at each site**: the arch index, the
  drift task and an audit read the SAME `.env`; the switch must therefore bind
  to what the process IS, and an audit process is the unit (the pre-push hook
  spawns `openai-audit.mjs`, which declares itself). Undeclared processes —
  `arch:refresh`, drift, summarise, embed — never consult `AUDIT_ROUTE`, so they
  stay on Azure by construction.
- `provider-availability.mjs` (THE oracle) gains `auditAzureConfig({azure, env, purpose})`:
  the azure snapshot an audit may use — the inert (inactive) snapshot when the
  route is `direct`, else `azure` unchanged. **Purpose is an explicit argument**
  (R1-H2) of `auditAzureConfig`, `resolveProviderAvailability(provider, {purpose})`
  and `defaultProviders({purpose})`; the declared process purpose is only the
  DEFAULT, for shared libraries (`llm-helpers`, the two client seams) that
  cannot know who called them. So `check-setup`'s readiness line passes
  `purpose: 'audit'` explicitly and agrees with an audit run under every
  `AUDIT_ROUTE` value without declaring check-setup itself an audit. New reasons:
  `direct` + no `OPENAI_API_KEY` → unavailable, "AUDIT_ROUTE=direct but
  OPENAI_API_KEY is not set — no direct GPT route (Azure is deliberately not
  used for audits)"; `AUDIT_ROUTE=azure` + profile inactive → unavailable,
  "AUDIT_ROUTE=azure but the Azure work profile is not active".
  `azure-claude` under `direct` → unavailable. **Never a silent fallback to
  Azure** (the requirement).
- Call sites move from `azureConfig` to the oracle: `openai-audit.mjs` key gate
  → `resolveProviderAvailability('openai')` (exit 1 with its reason) and
  `createOpenAIClient({purpose:'gpt', azure: auditAzureConfig()})`;
  `llm-helpers.mjs` `wireModel()` + route record; `brainstorm/openai-adapter.mjs`
  client + model; `final-review/providers.mjs` `selectProvider` default
  `azureActive` and an explicit `azure-claude` choice under `direct` →
  `ProviderNotReadyError` naming both settings (an explicit contradiction fails
  loud, it does not pick a winner); `install/audit-readiness.mjs` so check-setup's
  `audit route:` line agrees.
- `anthropic-client.mjs` ambient adoption: `auditAvoidsAzure(process.env)` →
  no ambient Azure route. So the audit's own Claude calls (brief, helpers)
  leave Azure too.
- **Enforced at the two client seams, not only at the call sites** (R1-H3). A
  call site that forgets the oracle must not reach Azure under `direct`:
  `createOpenAIClient` throws `AuditRouteError` for purpose `gpt` or
  `foundry-claude` when handed an ACTIVE azure snapshot while
  `auditAvoidsAzure()`; `createAnthropicClient` throws when handed an explicit
  `azureRoute` while `auditAvoidsAzure()`. Both before any request.

**Route-policy matrix** (audit purpose; `active` = `AZURE_OPENAI_ENDPOINT` set):

| AUDIT_ROUTE | profile | GPT auditor | final review (auto) | explicit `azure-claude` | ambient Claude | brainstorm default | `embed` |
|---|---|---|---|---|---|---|---|
| unset / `default` | active | Azure | azure-claude | Azure | Azure | openai + azure-claude | Azure |
| unset / `default` | inactive | public (`OPENAI_API_KEY`) or no route | Gemini → Opus | not ready (today) | public | openai + gemini | public |
| `azure` | active | Azure | azure-claude | Azure | Azure | openai + azure-claude | Azure |
| `azure` | inactive | **no route** (AUDIT_ROUTE=azure, profile off) | **not ready** | not ready | public | openai + gemini (both report the azure-off reason for openai) | public |
| `direct` | active | public, else **no route** | Gemini → Opus, else not ready | **not ready** (contradiction) | public | openai + gemini | **Azure** (one vector space) |
| `direct` | inactive | public, else no route | Gemini → Opus | not ready | public | openai + gemini | public |

`AUDIT_ROUTE=azure` under an active profile is today's behaviour said
explicitly; its value is a hard failure when the profile is OFF (no silent
public egress for a repo that asked for Azure). "Not ready" is a
`ProviderNotReadyError` / `available:false` whose reason names `AUDIT_ROUTE`.
- **Out of the switch, deliberately**: `purpose:'embed'` clients. An audit that
  queries architectural memory must embed into the SAME vector space the index
  was built in (AGENTS.md: a deployment switch is a different vector space), so
  `embed` keeps `azureConfig` in every process. Documented in the runbook.
- Invalid value: each declaring CLI calls `parseAuditRoute` at declaration →
  `Error: AUDIT_ROUTE="x" is not valid — use direct or azure (or unset it)`,
  exit 1, before any spend.

### Item 3 — the route line

`scripts/lib/audit-route-line.mjs` `formatRouteLine({label, providers, env, layers})`,
pure. Per provider: name, route (`azure` / `public`), the credential VARIABLE the
route reads, and where it came from — `launch environment`, the exact `.env`
FILE path (from `localFiles`, top first), or the `~/.audit-loop.env` path — plus
`AUDIT_ROUTE=<value|default>`. Never a value; the formatter receives values only
through `resolveVariable` and emits names/paths. One stderr line:

`[route] audit: gpt=azure via AZURE_OPENAI_API_KEY from C:\repo\.env · AUDIT_ROUTE=default`

**Provenance across a parent→child spawn** (R1-M1). A child inherits the
parent's composed env, so every loaded value arrives as "launch environment".
The child reconstructs the file stack through
the child-process protocol (Item 1: a loader-created pin means re-discover
from the child's cwd), and `resolveVariable` already lists the
lower layers holding the SAME value in `equalTo`; the route line names that
file with `(via parent process)` — the file is where the value lives either way.
A launch value that DIFFERS from every file is a real override and is named as
`launch environment`. An operator pin does not match `_AUDIT_LOOP_ENV_PINNED`, so
its child sees exactly the pinned file. Values are compared in-process and never printed.

Printed at the start of every `openai-audit.mjs` run (after the key gate, before
the first call) and every `gemini-review.mjs review` (after `selectProvider`).
Credential variable per provider is one table in the module (azure GPT →
`AZURE_OPENAI_API_KEY`; public GPT → `OPENAI_API_KEY`; gemini → `GEMINI_API_KEY`;
claude-opus → `ANTHROPIC_API_KEY`; azure-claude → the resolved route's
`credentialVar`; openrouter / openai-compatible → `FINAL_REVIEW_API_KEY`, else
`OPENROUTER_API_KEY`).

### Item 4 — the stamp a stale recipe can never write

- `worktree-preflight.mjs` `isStamplessRemedy(body, scripts)`: an inline
  `node -e` hydrate program that copies `scripts/.claude-skills` but never names
  `.sync-manifest.json` (following `npm run x` indirection the way
  `isCircularRemedy` does). A file-based hydrator (`node scripts/x.mjs`) is NOT
  judged — its body is not visible, and a false "stampless" on a working
  hydrator is worse than silence. `checkMarkerRemedies` returns `stampless: []`
  and folds it into `ok`.
- `bundle-stamp.mjs` `staleBundleWarning`: worktree stamp missing + main stamp
  present → ask `checkMarkerRemedies(worktree)`. Stampless recipe →
  "this repo's package.json `skills:hydrate` predates the stamp copy, so
  re-running it will NOT stamp this tree — replace it with the canonical entry
  (`doctor` probe `hydration/remedy-missing` prints it), then re-run it here".
  **Never "copy the stamp alone"** (R1-H1): a stamp copied over older tooling
  would certify that tooling as the main checkout's bundle. The remedy is
  always the recipe that copies tooling AND stamp in one run.
  Otherwise → "this tree was hydrated before its hydrator copied the stamp, or
  not since — run `npm run skills:hydrate`" (the second cause, said as such).
- `doctor/probes.mjs` `hydration/remedy-missing` fails on a stampless recipe with
  the canonical one-liner as the fix; `sync-run-summary.mjs` lists stampless
  consumers next to circular ones, so the maintainer sees all of them at every
  sync. **The consumer's `package.json` is still never edited by upstream.**

## 6. Sustainability Notes

- `AUDIT_ROUTE` is per purpose, with exactly one purpose today. A second purpose
  (e.g. `INDEX_ROUTE`) would be one more declared purpose in `audit-route.mjs`,
  not a new mechanism — but none is added now (no requirement).
- The local `.env` stack is an ordered list, so "a package `.env` over the repo
  root `.env`" (today: replaces it) could become layered later by one change to
  `discoverLocalEnvLayers`. Not done here: no report asks for it.

### Right-sizing gate

- **Band-aid** — document "blank `AZURE_OPENAI_ENDPOINT` per command" and tell
  people to copy the main `.env` into worktrees.
- **Over-engineered** — a per-call-site route registry with a config file mapping
  every client construction to a route.
- **Chosen** — one process purpose + one oracle view (`auditAzureConfig`) + a
  layered list from the existing discovery; each serves a current report.

## 7. File-Level Plan

##### 7b. Implementation Phases

**Phase 1 — Layered local env**: worktree `.env` over main `.env`, one oracle,
override notice, attribution. Files: `scripts/lib/shared-cloud-config.mjs` (modify),
`scripts/lib/load-shared-env.mjs` (modify), `scripts/lib/load-env.mjs` (modify — docblock),
`scripts/check-setup.mjs` (modify), `scripts/doctor.mjs` (modify),
`tests/local-env-discovery.test.mjs` (modify), `tests/env-provenance.test.mjs` (modify).

**Phase 2 — AUDIT_ROUTE oracle + call sites**: Files: `scripts/lib/audit-route.mjs` (create),
`scripts/lib/provider-availability.mjs` (modify), `scripts/openai-audit.mjs` (modify),
`scripts/lib/audit/llm-helpers.mjs` (modify), `scripts/lib/brainstorm/openai-adapter.mjs` (modify),
`scripts/brainstorm-round.mjs` (modify), `scripts/lib/final-review/providers.mjs` (modify),
`scripts/gemini-review.mjs` (modify), `scripts/lib/anthropic-client.mjs` (modify),
`scripts/lib/openai-client.mjs` (modify), `scripts/lib/install/audit-readiness.mjs` (modify),
`tests/audit-route.test.mjs` (create).

**Phase 3 — Route line**: Files: `scripts/lib/audit-route-line.mjs` (create),
`scripts/openai-audit.mjs` (modify), `scripts/gemini-review.mjs` (modify),
`tests/audit-route-line.test.mjs` (create).

**Phase 4 — Stampless hydrate recipe**: Files: `scripts/lib/worktree-preflight.mjs` (modify),
`scripts/lib/fleet/bundle-stamp.mjs` (modify), `scripts/lib/doctor/probes.mjs` (modify),
`scripts/lib/sync-run-summary.mjs` (modify), `scripts/sync-to-repos.mjs` (modify),
`tests/fleet-bundle-stamp-hydrate.test.mjs` (create).

**Phase 5 — Docs**: Files: `docs/runbooks/azure-work-profile.md` (modify),
`docs/reference/environment-variables.md` (modify).

**Close-out (not a phase)**: `npm run bundle:deps` (new import edges), the size
ratchet re-baseline only if a governed file shrinks, `npm run check`, the
targeted suites, then the full suite in CI.

Phases 2→3 are a dependency chain (the route line reads the oracle); Phase 1 feeds
Phase 3's file attribution. No §11 block: the four items share one seam and ship
as one PR, so they are audited as ONE unit over the union diff.

## 8. Risk & Trade-off Register

- **Behaviour change for every worktree with its own `.env`**: keys it never had
  now arrive from the main `.env`. That is the requested fix; the notice names
  it once per process tree. Risk: a worktree that deliberately had FEWER keys
  (e.g. to stay cloud-off) now sees the main DSN. Mitigation: the air-gap
  signal still works — an EMPTY DSN line in the worktree `.env` is present and
  wins under `override:false`, and `sharedLayerPlan` keeps treating it as
  "cloud off". Tested.
- **`DOTENV_CONFIG_PATH` semantics**: an operator pin stays single-file; only our
  own pin matches `_AUDIT_LOOP_ENV_PINNED`. Subprocess tests assert: a child
  in a worktree with a loader-created pin from a main-checkout parent
  re-discovers (gets keys only the worktree stack has); a child that replaces
  an inherited pin (exactly the new file, no underlay); a same-cwd child (same
  stack as the parent).
- **`AUDIT_ROUTE=direct` with the profile on egresses audit payloads to public
  OpenAI/Gemini**. That is the explicit, operator-set intent (Louis's request),
  the same class as `FINAL_REVIEW_PROVIDER=gemini`; the route line makes it
  visible on every run. Default (unset) is byte-identical to today.
- **Process purpose is mutable module state**: set once in three `main()`s,
  never in a library. A library that builds a client in an undeclared process
  gets today's behaviour — safe default.
- **Deferred**: editing the three consumers' `package.json` (consumer-owned; each
  coordinator's job — the sync summary and doctor now name the line to change).

## 9. Testing Strategy

Tier 3 applies (env/credential seam). Every test carries a negative control;
spawned CLIs scrub `AZURE_*`, `*_API_KEY`, `DOTENV_CONFIG_PATH`, `_AUDIT_LOOP_*`
and set `AUDIT_LOOP_DISABLE_SHARED=1` / a temp `HOME` so no real key is read. No
live provider calls: requests are captured through `createOpenAIClient`'s
injected `fetch`.

- **Item 1** (`tests/local-env-discovery.test.mjs`, real temp git repo + `git
  worktree add`): main `.env` = `A=main-a, B=main-b`, worktree `.env` = `A=wt-a`;
  a child `node -e "import load-env; print A,B"` sees `A=wt-a, B=main-b`.
  Notice names `A` and not `wt-a`/`main-a`. **Negative controls**: an
  operator-set `DOTENV_CONFIG_PATH` to the worktree file → `B` unset; a `.env`
  ABOVE the main repo root stays unread (`C` from it is unset); an empty DSN
  line in the worktree `.env` still blocks the main DSN.
- **Item 2** (`tests/audit-route.test.mjs`): `parseAuditRoute` legal/blank/invalid
  (throws, message names `AUDIT_ROUTE`); with purpose `audit` + `AUDIT_ROUTE=direct`
  + an active synthetic azure snapshot, `createOpenAIClient({purpose:'gpt',
  azure: auditAzureConfig(...), fetch})` → captured request URL host is
  `api.openai.com`, not the Azure host. **Negative control**: same with
  `AUDIT_ROUTE` unset → the captured URL is the Azure host. `direct` with no
  `OPENAI_API_KEY` → `available:false`, reason names `AUDIT_ROUTE=direct`, and
  never `route:'azure'`. Undeclared purpose + `direct` → Azure (arch index stays).
  `selectProvider(null)` under `direct` does not return `azure-claude`;
  explicit `azure-claude` + `direct` throws. Anthropic ambient adoption off
  under `direct` (captured URL is not the Azure host).
- **Item 2, entry point** (`tests/audit-route.test.mjs`, subprocess; R1-M2):
  spawn `openai-audit.mjs plan <tiny plan>` with two local HTTP servers — one as
  `OPENAI_BASE_URL`, one as `AZURE_OPENAI_ENDPOINT` (+ a fake key/deployment) —
  each recording the first request and answering 400. `AUDIT_ROUTE=direct` →
  only the public server is hit; **negative control** unset → only the Azure
  server. `AUDIT_ROUTE=bogus` → exit 1 naming `AUDIT_ROUTE`, NEITHER server hit
  (fails before any request). `direct` + no `OPENAI_API_KEY` → exit 1 "no
  route", neither hit. Store/learning off (`AUDIT_DB_URL=''`, `LEARNING_DISABLE=1`),
  temp `HOME`. The pre-push audit is the hook running this same CLI with the
  inherited env, so this test covers it. `embed` under declared `audit` + `direct`
  keeps the Azure URL (unit, captured `fetch`). Client-seam enforcement: an
  active snapshot handed to `createOpenAIClient({purpose:'gpt'})` under
  `direct` throws; an explicit `azureRoute` to `createAnthropicClient` throws.
  `check-setup`'s readiness route equals the audit's under `direct`, `azure`
  and default.
- **Item 4, stamp honesty**: after the fix, a worktree whose tooling is older
  than main's is never reported current by any remedy the warning names (the
  warning never suggests a stamp-only copy).
- **Item 3** (`tests/audit-route-line.test.mjs`): layers with
  `OPENAI_API_KEY=sk-test-SECRETVALUE` in a worktree `.env` file → the line
  contains that FILE path and `OPENAI_API_KEY`, and does not contain
  `SECRETVALUE`. **Negative control**: the key in the launch env → the line says
  `launch environment`, not the file.
- **Item 4** (`tests/fleet-bundle-stamp-hydrate.test.mjs`): temp main repo with
  `scripts/.claude-skills/fleet.mjs` + `scripts/.sync-manifest.json` + a
  `package.json` whose `skills:hydrate` is the PRE-stamp one-liner; add a
  worktree, run that recipe with `npm run skills:hydrate`, then
  `staleBundleWarning` → names the stale recipe and the copy remedy. **Negative
  control**: the canonical `CONSUMER_HYDRATE_NPM_SCRIPT` → hydrate stamps the
  tree and the warning is null. A file-based hydrator is not judged stampless.

**Proof plan**: each behaviour change's oracle is the red test above, run first
against the unmodified code (red), then green. Report evidence: the test names,
the red/green pair, and the full-suite CI run on the PR head.

**Close-out commands**: `node --test` on the five files above, `npm run check`,
`npm run guards:preflight`.

## Out of Scope (Future)

- **Reconciling parent-loaded values in a child that runs in a different
  checkout** (plan-audit R3-H1). A child inherits every value its parent's
  loader injected, and under dotenv `override:false` those outrank the child's
  own `.env` files. That is the precedence every child of every loader has
  today; this plan neither creates nor widens it. **Independence**: the four
  fixes here act inside one process's load (worktree over main), at the audit
  route oracle, at the route line and at fleet's stamp check — none of them
  reads or writes the inherited-versus-loaded distinction, and the route line
  reports such a value honestly as `launch environment`. Fixing it needs a
  record of which keys the loader injected (names, never values) and a rule for
  a launcher that deliberately re-sets one — its own design.
- **Editing the three consumers' `package.json` `skills:hydrate`** — consumer
  owned; the doctor probe and the sync summary now name the line to replace.

## Audit trail

- Plan audit (GPT): R1 H:4 M:2 (acceptance 100%, H4/M2 compromise), R2 H:1
  (accepted), R3 H:1 (overclaim corrected; inheritance reconciliation deferred
  above with its independence). Stopped at the 3-round default cap.
- Code audit (GPT, SID audit-code-1795873958397-82604): R1 H:15 M:10 L:1 (88%
  accepted; H3 dismissed by deliberation; M7 brainstorm 400-retry and M8
  provider-env sibling scopes deferred as pre-existing and independent, captured
  as debt) · R2 H:8 M:2 (H5/H6 compromised to narrow fixes; coverage invalid that
  round from a duplicated `--changed` path, so it was re-run as R3) · R3 H:6 M:6
  (pivot on the third recurrence of the stamp-detector concern: static analysis
  replaced by exact recognition of published recipes; H3 dismissed) · R4 H:2 M:1 ·
  R5 H:2 M:2 · R6 H:3, all on the narrow malformed-`AUDIT_ROUTE` line check, fixed
  after R6 (per-line, Unicode whitespace). **Not converged to 2 stable rounds at
  the 6-round cap**; the residual concern narrowed each round to that one
  fail-closed check.
- Final gate: Gemini (gemini-4-argon) APPROVE, gate `approve`, 0 blocking, 0 debt,
  Code: FULL, round 1 of 2, over the union diff at e36c6c03.
