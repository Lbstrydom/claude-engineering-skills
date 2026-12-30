# Environment variables — full table

Moved out of `AGENTS.md` (2026-08-10) under its progressive-disclosure rule: a
lookup table is consulted *when you need a variable*, not every session, so it is
duplicated depth rather than a resident invariant. AGENTS.md keeps the handful of
rows whose **semantics constrain how you write code** (the kill switch, the
coupled timeout, the DSN pooler rule, the observation-only hint) plus a pointer
here.

Azure work-profile variables are documented separately in
[`docs/runbooks/azure-work-profile.md`](../runbooks/azure-work-profile.md).

## LLM providers + models

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `OPENAI_API_KEY` | Yes | — | GPT access (audit model defaults to latest pinned GPT) |
| `GEMINI_API_KEY` | No | — | Gemini final review (Step 7 falls back to Claude Opus if absent) |
| `AUDIT_ROUTE` | No | unset | The **audit skills'** own route, while `AZURE_OPENAI_ENDPOINT` keeps the profile on for everything else: `direct` (GPT on `OPENAI_API_KEY`, final review Gemini → Opus, `/brainstorm` OpenAI + Gemini; no direct key = no route, never a silent Azure fallback), `azure` (Azure only: every public provider is refused even with its key set; profile off = no route), unset = today's behaviour. Any other value fails before spend. Read only by audit-family processes (`openai-audit.mjs`, `gemini-review.mjs`, `brainstorm-round.mjs`); embeddings stay on the index's route. [Runbook](../runbooks/azure-work-profile.md#keeping-the-audits-off-azure-audit_route) · `scripts/lib/audit-route.mjs`. VS Code users set it (and the keys, Azure settings and `AUDIT_FORBID_DEGRADED`) in `~/.audit-loop.env`: an editor agent may not get launch-only variables ([runbook](../runbooks/azure-work-profile.md)). |
| `AUDIT_LOOP_ENV_KEEP_INHERITED` | No | unset | `1` makes a child process keep every value its parent's env loader injected. By default a child RECOMPOSES: values a parent loaded from its own `.env` stack or `~/.audit-loop.env` (recorded by name and a short digest in `_AUDIT_LOOP_ENV_INJECTED`, never the value) are dropped and reloaded from the child's own checkout, so a child in another worktree is not ruled by its parent's files. A launcher that deliberately re-sets a key to the byte-identical value cannot be told apart from an untouched one; this is its opt-out. `scripts/lib/load-shared-env.mjs`. |
| `OPENAI_AUDIT_MODEL` | No | `latest-gpt` | Model sentinel or concrete ID (see AGENTS.md "Model Resolution") |
| `OPENAI_AUDIT_REASONING` | No | `high` | Default GPT reasoning tier AND the ceiling every audit pass is clamped to (`medium` turns the backend/frontend `high` passes down to `medium`; `low` passes stay `low`). Mirror it with `FINAL_REVIEW_REASONING_EFFORT` for the final reviewer. |
| `FINAL_REVIEW_MODEL` | No | `latest-pro` | The final reviewer's model sentinel or concrete ID. **Canonical name since 2026-09-07**; `GEMINI_REVIEW_MODEL` is a working, deprecated alias (canonical wins when both are set; the alias warns once when it contributes). Renamed because the role is provider-agnostic -- `FINAL_REVIEW_PROVIDER`, `selectProvider()`, an Opus fallback and a grok shadow arm all exist -- so naming its model after one vendor was legacy. The default moved `latest-pro` -> `latest-flash` the same day on cost ([experiment-6](../research/experiment-6-adjudicator-swap-and-the-unreachable-rule.md)), and back to `latest-pro` on 2026-10-10 by owner decision: the final reviewer runs the best available Gemini, resolved at runtime (experiment-6 §9). Read via `finalReviewModelSpec()` (config.mjs), which is the ONLY place the default lives -- a second copy in `gemini-review.mjs` silently reverted the tier switch at runtime. |
| `FINAL_REVIEW_TIMEOUT_MS` | No | `270000` | Final-review timeout -- sized for the CONSOLIDATED union-diff gate, not a per-cluster one (120s->180s 2026-07-31; 180s->270s 2026-08-10 after a 31-file union review timed out at 180s then ran 142s/130s). **COUPLED**: the watchdog floor is `2x timeout + 60000`, so 270s is the most the `FINAL_REVIEW_HARD_DEADLINE_MS` default admits -- raise both together. `GEMINI_REVIEW_TIMEOUT_MS` is a working, deprecated alias. Read via `finalReviewTimeoutMs()`. |
| `ANTHROPIC_API_KEY` | No | — | Claude Haiku fallback for brief generation (sdk backend only) |
| `CLAUDE_BACKEND` | No | `sdk` | Routing for Claude calls: `sdk` (raw API) or `cli` (`claude -p` headless — draws from Max 20x Agent SDK $200/mo credit from 2026-06-15). **`cli` THROWS on a call passing `system`, `tools` or `tool_choice`**, whether chosen here or explicitly: it cannot honour them (`tools`/`tool_choice` are dropped outright; `system` IS passed as `--system-prompt` but is outranked by the agent persona on a structured-output contract, so it is not *reliably* honoured — never say cli ignores it), and the fix is a `{backend:'sdk'}` pin at the call site (gated by `npm run anthropic:pin:gate`), never a silent swap. See AGENTS.md "Anthropic Backend Routing". |
| `CLAUDE_BIN` | No | `claude` | Path/name of the `claude` CLI (cli backend only) |
| `CLAUDE_FINAL_REVIEW_MODEL` | No | `latest-opus` | Claude Opus override (Step 7 fallback) |
| `BRIEF_MODEL_GEMINI` | No | `latest-flash` | Brief-generation Gemini model |
| `BRIEF_MODEL_CLAUDE` | No | `latest-haiku` | Brief-generation Claude model |
| `META_ASSESS_MODEL` | No | `latest-flash` | Meta-assessment Gemini model |
| `META_ASSESS_GPT_FALLBACK` | No | `latest-gpt-mini` | Meta-assessment GPT fallback when `GEMINI_API_KEY` is absent |
| `XAI_API_KEY` | No | — | xAI Grok access for the shadow final reviewer (`FINAL_REVIEW_SHADOW=xai`) and `scripts/grok-effort-preflight.mjs`. Native provider (own base URL/credential pair via `resolveXaiCreds()` in `model-resolver.mjs`), not an OpenRouter gateway route — no `X.AI_API_KEY` variant; the dot is unreachable as a shell variable name. |
| `ALIBABA_CLOUD_API_KEY` | No | — | Alibaba Cloud Model Studio access for the shadow final reviewer (`FINAL_REVIEW_SHADOW=alibaba`) — currently the qwen bake-off campaign arm. Native provider via `resolveAlibabaCreds()` in `model-resolver.mjs`; must be set together with `ALIBABA_CLOUD_BASE_URL`. |
| `ALIBABA_CLOUD_BASE_URL` | No | — | The Alibaba Cloud Model Studio **workspace** gateway (OpenAI-compatible `/compatible-mode/v1`) — a per-account host, not a universal endpoint, so there is no code fallback. Model ids routed here must be in `ALIBABA_POOL` (`model-resolver.mjs`) — a curated allowlist; qwen only as of 2026-08-17 (deepseek moved to its own direct API below after repeated timeouts on this workspace at real review size). |
| `DEEPSEEK_API_KEY` | No | — | DeepSeek's own direct API for the shadow final reviewer (`FINAL_REVIEW_SHADOW=deepseek`) — the deepseek bake-off campaign arm, moved off the Alibaba workspace 2026-08-17. Native provider via `resolveDeepseekCreds()` in `model-resolver.mjs`; the base URL (`https://api.deepseek.com/v1`) is a universal public endpoint hardcoded in code, unlike Alibaba's per-account gateway — only the key belongs here. Model ids must be in `DEEPSEEK_POOL` (`deepseek-v4-pro` / `deepseek-v4-flash` — no dated-snapshot suffix, unlike the Alibaba-hosted pin). |

## Shadow final review

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `FINAL_REVIEW_SHADOW` | No | — | Opt-in **shadow** final reviewer (observation-only A/B): `claude-opus` \| `anthropic` \| `gemini` \| `openrouter` \| `xai` \| `alibaba` \| `deepseek` — the key set of `SHADOW_PROVIDER_SPECS` (`scripts/lib/final-review/provider-specs.mjs`), verified 2026-09-04. The row previously named four, while the credential rows above documented `=alibaba` and `=deepseek`, so the document contradicted itself. Runs a second blind reviewer in parallel with the primary; never gates the build. No-op when unset or under an Azure profile. |
| `FINAL_REVIEW_SHADOW_MODEL` | No | per-provider | Concrete model / sentinel for the shadow reviewer. Unset → derived from the provider (`claude-opus`→`latest-opus`, `gemini`→`latest-pro`, `xai`→`latest-grok`). A family mismatch is a logged no-op. |
| `FINAL_REVIEW_SHADOW_SCOPE` | No | `full` | Envelope scope the shadow reviewer receives: `full` (byte-identical to the primary's own envelope — the historical baseline), `thin` (blind; drops repo-context, narrows code files to the in-scope diff, budget-capped — see `THIN_ENVELOPE_MAX_CHARS` in `scripts/lib/final-review/envelope.mjs`), or `gap` (thin + non-blind — also sees the primary reviewer's findings, projected and capped; campaign-ineligible per KD-5, since a gap shadow is conditioned on its own arm's primary result and isn't comparable across a cohort). An active campaign (`--campaign-digest` passed to `gemini-review.mjs`) requires a valid value and refuses `gap` outright, both before any provider call; outside a campaign an invalid value warns and falls back to `full` (the most expensive envelope, so a typo can't silently buy the cheap one). `--envelope-scope` on the CLI takes precedence over this variable. |
| `CAMPAIGN_HMAC_KEY_<CAMPAIGN_ID>` | Campaign-only | — | Per-campaign worksheet-integrity secret, name derived by `hmacKeyRefFor()` (`scripts/lib/store/campaign.mjs`) as `CAMPAIGN_HMAC_KEY_` + the campaign id uppercased with non-alphanumerics folded to `_` (e.g. campaign id `final-review-scoped-2026q3` → `CAMPAIGN_HMAC_KEY_FINAL_REVIEW_SCOPED_2026Q3`). Generate fresh per campaign (`crypto.randomBytes(32).toString('hex')`) — never reuse or rotate an existing campaign's key, which would orphan its human dispositions. |

`FINAL_REVIEW_{BASE_URL,API_KEY,MODEL,HARD_DEADLINE_MS}` (provider-agnostic
gateway + termination watchdog) are documented in the
[azure-work-profile runbook](../runbooks/azure-work-profile.md)
§Provider-agnostic final review.

## Audit store (Postgres)

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `AUDIT_DB_URL` | No | — | **Postgres DSN** for the audit-loop store. Supabase users: dashboard → Connect → **Session pooler** (URI, port 5432). Unset → local-only mode (#16 graceful degradation). Replaces the legacy `SUPABASE_AUDIT_*` triplet (postgres-parity M4). |
| `TELEMETRY_CONSUMER_ALIAS` | No | — | The alias this consumer exports under (`[a-z0-9-]{1,32}`; the reader's expected-exporters list names the same alias). Opt-in telemetry export for a store CES cannot reach: `npm run telemetry:export` ([plan](../plans/private-store-telemetry-path.md)). |
| `TELEMETRY_EXPORT_PUSH` | No | — | `1` is `--push` for `telemetry:export`: after writing, `git add`/`commit`/`push` the one file when the drop directory is itself a Git work-tree root (refused, before anything is published, when it is not). |
| `TELEMETRY_DROP_DIR` | No | — | Directory the export file is written to (a private-Git-repo clone, a synced folder, …). The exporter never creates it. `--push` additionally `git add`/`commit`/`push`es the one file when it is a Git work tree. |
| `AUDIT_DB_SSL_SERVERNAME` | No | — | TLS `servername` (SNI + certificate name check). Set to the server's real hostname when connecting through a tunnel/port-forward on `127.0.0.1`, so `require` can verify. |
| `AUDIT_DB_SSL_CA` | No | — | Path to a PEM CA bundle to verify the server against. An unreadable, empty or non-PEM file throws (never silently falls back). With either of these two set, the DSN must not carry `sslrootcert`/`sslcert`/`sslkey` (refused), and its `sslmode` is ignored in favour of `AUDIT_DB_SSL_MODE`. |
| `AUDIT_DB_SSL_MODE` | No | `require` | TLS mode: `require` (default; strict verify), `no-verify` (accept self-signed — needed for Supabase poolers), `disable`. |
| `AUDIT_DB_POOL_MAX` | No | `4` | Maximum simultaneous pg connections. Increase only when the audit-loop's chunked upserts demand it. |
| `AUDIT_ALLOW_SCHEMA_BEHIND` | No | — | `1` lets `openai-audit.mjs` proceed when the store is provably behind this checkout (a bundled migration absent from `public.audit_loop_migrations`). Unset, the audit **refuses before spending**: a behind store rejects the `audit_runs` INSERT, so the run cannot be registered, no gate-evidence marker is written, and the commit reads `AI-Gate: not-run` however clean the audit was. The override keeps the findings and accepts that loss — it is announced at start and again at the end. Fail-OPEN either way: only a definite set difference blocks. |
| ~~`SUPABASE_AUDIT_*`~~ | — | — | **Sunset in M4** (postgres-parity). The audit-loop now uses `AUDIT_DB_URL` exclusively; the legacy URL + anon-key + service-role-key triplet was tied to the old `@supabase/supabase-js` PostgREST path which has been removed. The runtime DSN's credential is the access control — no separate write-role key. |

## Audit behaviour

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `SUPPRESS_SIMILARITY_THRESHOLD` | No | `0.35` | Jaccard threshold for R2+ suppression (0.0-1.0). Calibrated against a labelled corpus — do not retune casually; the 2026-08-14 re-raise that prompted Layer 3 scored **0.508** against it, so the matcher was working and the threshold was not the defect. |
| `AUDIT_DISMISSAL_REOPEN_REQUIRES_DECLARATION` | No | `true` | Layer 3. When true (default), a **dismissed** ledger entry whose file changed reopens only if the re-raise sets `is_reopened: true`; otherwise it is suppressed with a `declared=no` reason and counted in `reopenTelemetry.relitigationSuppressed`. `fixed`/`verified` entries are unaffected — they always reopen on touch, because regression detection must not depend on the model noticing. Set to `false` to restore the pre-2026-08-14 uniform behaviour. |
| `AUDIT_AUTHOR_TIER_HINT` | No | — | **Observation-only** (never routes). Optional author-model hint (concrete id e.g. `claude-sonnet-4-6`, or a logical tier `economy\|standard\|frontier`) read by the `author_tier` recorder in `openai-audit.mjs` to capture actual-vs-suggested tier + the ladder partition key. A concrete id populates the partition key; a bare logical tier leaves it null. See [`docs/plans/model-tier-observation.md`](../plans/model-tier-observation.md). |
| `AUDIT_TOOLS_DEADLINE_MS` | No | `900000` | Wall-clock budget for the whole **project-scoped** tool pre-pass (today: `dotnet build` / `dotnet format` for C#). One monotonic deadline is set once; every process gets `min(its own timeout, time left)` and is killed (process tree, not just the direct child) when it expires, recorded as `deadline_exceeded` — never as clean. Positive integer, clamped to `[10000, 3600000]`; a malformed value falls back to the default with a warning. Parsed in `scripts/lib/tool-run-config.mjs` (`toolRunConfig`); the effective value is recorded in the result's `_coverage.toolPolicy`. |
| `AUDIT_DOTNET_RESTORE` | No | off | Opt **in** to NuGet restore during the dotnet tools. Exactly `1` or `true`; any other set value warns and means off. Off by default so the audit never touches the network on its own: an unrestored project fails with `NETSDK1004` and is reported as `failed` with a `dotnet restore` hint, never as a clean build. Note MSBuild evaluates repository- and package-controlled `.targets` during a build (the same trust class as an ESLint config or `npx` resolution); `--no-tools` disables all of it. |
| `AUDIT_META_REVIEW_T1` | No | off | `on`/`1`/`true`/`yes` turns on the automatic meta-review at a round refused past the soft cap (T1, plan and code). Off by default since 2026-11-25 (why: the Pilot 1 write-up, PR 521). The round-4 trigger has its own setting (`AUDIT_META_REVIEW_T2`). |
| `AUDIT_META_REVIEW_T2` | No | off | `on`/`1`/`true`/`yes` turns on the automatic meta-review at code round 4 when a round signal fires (T2). Off by default since 2026-11-25. |
| `AUDIT_META_REVIEW` | No | on | `off`/`0`/`false`/`no` disables the meta-review entirely, both opt-ins included (`--no-meta-review` does the same for one run). |
| `AUDIT_CANARY` | No | off | Exactly `1` plants a known-answer canary (an authorization check written as an assignment, ~400 chars) into every wave-2 correctness pass of a **legacy** code audit (`scripts/lib/audit/canary.mjs`). With it on, only a canary **detected** in every planted pass is evidence: `missed`, `not-planted` (no eligible pass ran) and `unsupported-pipeline` (tiered pipeline) make the round `INCOMPLETE` (exit 3, no convergence). A report counts as detected when it names the plant and either words the defect as an assignment used for a comparison, or quotes the planted line and plainly says that an unprivileged user gets in. The canary finding is stripped before the ledger, store and counts. Recorded as `_canary` on the round. Unset ⇒ byte-identical prompts and results. |
| `AUDIT_STAGE_CAPTURE_DIR` | No | unset | Per-stage recall capture (`scripts/lib/model-eval/stage-recall.mjs`). When set, `finding-assembly.mjs` writes a `stage-findings/v1` artifact for the `raw` and `post-verification` stages into this directory, bound to a corpus entry by `AUDIT_STAGE_CAPTURE_ENTRY_ID` + `AUDIT_STAGE_CAPTURE_CORPUS_REV` (all three required; an unbound capture is skipped with a stderr note, never guessed). `final-gate` runs in `gemini-review.mjs` and is not captured. Unset => no write, byte-identical behaviour. Never throws. |

## GitHub (check-setup "GitHub" section)

Read by `check-setup.mjs` and the doctor's `machine/github-permissions` probe.
Nothing here is required, and nothing here blocks — absence of a GitHub token is
a supported state, not a misconfiguration.

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `GH_TOKEN` / `GITHUB_TOKEN` | No | — | The GitHub token the checks probe with. Resolved in `gh`'s own precedence (`GH_TOKEN` > `GITHUB_TOKEN` > `gh` keyring), with the repo `.env` slotted under genuine shell exports. A value present in `.env` is attributed to the FILE even though `load-env.mjs` has already put it in `process.env`. Not consumed by this repo's own tooling beyond the check — it is read to answer "which token would `gh` use here, and what does it grant?". |
| `GH_TOKEN_SOURCE_EXPECTED` | No | — | Declares which source SHOULD win in this repo: `shell` \| `dotenv` \| `keyring`. A **falsifiable declaration, not a mute**: when it holds, the "multiple tokens, different accounts" finding drops from WARN to INFO and the source line is annotated `[declared: …]`; when the declared source stops winning it WARNS *harder* than the generic case, naming the intent that is no longer met. An unrecognised value is reported as invalid rather than treated as an opt-out, so a typo cannot suppress the warning by accident. Set it in the repo `.env` next to the token it describes. Example: a work repo whose `.env` holds a work PAT while the `gh` keyring is logged into a personal account sets `GH_TOKEN_SOURCE_EXPECTED=dotenv`. It does **not** change `gh`'s precedence — a bare `gh` command still uses the keyring unless the `.env` token is exported. |

## persona-test

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `PERSONA_TEST_APP_URL` | No | — | Default app URL for persona-test list/add (per-project `.env`) |
| `PERSONA_TEST_REPO_NAME` | No | — | Repo name for cross-referencing audit-loop findings (per-project `.env`) |

## Memory-health gate

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `MEMORY_HEALTH_WINDOW_DAYS` | No | `30` | Lookback window |
| `MEMORY_HEALTH_FUZZY_RATE` | No | `0.15` | Fuzzy re-raise rate trigger threshold |
| `MEMORY_HEALTH_CLUSTER_MEDIAN` | No | `5` | Cluster density trigger threshold (median similar pairs/repo) |
| `MEMORY_HEALTH_RECURRENCE_RATE` | No | `0.10` | Fixed-finding recurrence rate trigger threshold |
| `MEMORY_HEALTH_MIN_FINDINGS` | No | `50` | Minimum findings in window to report a trigger (below → INSUFFICIENT_DATA) |
| `MEMORY_HEALTH_RPC_TIMEOUT_MS` | No | `480000` | Caller-side bound on `memory_health_metrics` (the function's own `SET statement_timeout` is inert). Sized under the maintenance runner's 600s spawn budget for this check so a runaway is a loud `57014`, not a silent kill. Measured 292s on the NAS store (2026-09-29). |

See [`memory-health-gate.md`](memory-health-gate.md) for what these thresholds
govern.

## Learning system

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `LEARNING_DISABLE` | No | — | Set to `1` to disable all adaptive-learning live behaviour and telemetry recording (single env-var kill switch). |
| `AUDIT_CALL_RECORD` | No | on | `0` disables the per-call request/response records `openai-audit.mjs code --resume` replays (and so refuses `--resume`). Detail: `skills/audit-code/references/resume.md`. |
| `AUDIT_CALL_RECORD_KEEP` | No | `5` | How many audited-tree record directories to keep; the current tree is never pruned. |
| `FLEET_CACHE` | No | on | `off` disables /fleet's commit-id cache (`<git-common-dir>/fleet-cache/oid-results.json`): merge-bases, changed files, patch-ids and counts keyed by full object ids, which cannot go stale. Off only for tests that count git processes, or to rule the cache out while debugging. |
| `FLEET_GIT_STATUS_TIMEOUT_MS` | No | 5000 | Per-call timeout (ms) of /fleet's worktree `git status` probes (`status`, claim overlap evidence, `next`). A probe past it reads **unmeasured, not clean**, and its reason names this variable. Raise it on a machine whose disk is slow (a cold cache, an on-access scanner); the shared probe deadline (15 s) grows to admit at least one probe. Not a positive integer ⇒ the default. |
| `FLEET_HANDOVER_REPO_TIMEOUT_MS` | No | 120000 | Time (ms) `fleet handover winddown`, `prepare` and `receive` give EACH repo, claim checks included, from the start of its turn. What it does not reach is named and reads not measured (exit 5 when nothing blocks). Not a positive integer up to 2^31-1 ⇒ the default. |
| `FLEET_TELEMETRY` | No | on | `off` (or `0`/`false`) stops /fleet spooling one usage event per verb and spawning the drain to `fleet_events`. `LEARNING_DISABLE=1` also stops it. Detail: `skills/fleet/references/telemetry.md`. |
| `LEARNING_REPO_NAME` | Required for weekly-review | — | Per-repo gate for `weekly-review.mjs`. Aborts if missing — prevents cross-tenant data leakage in the digest issue body. **Must be the `owner/repo` slug** (matches `audit_repos.name`, derived from the git origin URL via `resolveRepoIdentity()`) — the bare repo name silently misses the lookup (`{posted:false, reason:'unknown-repo'}`), which is exactly how this sat broken for weeks in every consumer before 2026-07-22. `install.mjs`/`setup.mjs` now derive it automatically; don't hand-type it. |
| `LEARNING_QUEUE_CAP_PER_TYPE` | No | `64` | Per-`decision_type` bounded sub-queue cap. Increase for high-throughput audits. |

## Remediation-state verification reconciler

`scripts/remediation-reconcile.mjs` — the out-of-band writer for `accepted`/
`severity_adjusted` findings stuck `pending`/`planned` outside the live-audit-
round lifecycle's reach. [`docs/plans/remediation-state-verification-reconciler.md`](../plans/remediation-state-verification-reconciler.md).

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `AUDIT_REMEDIATION_RECONCILE_ENABLED` | No | `true` | Set to `false` to disable the reconciler entirely (both the `/ship-checked` 0.5e capped call and the `remediation-reconcile` weekly-maintenance entry check this before any DB/LLM call). |
| `AUDIT_REMEDIATION_RECONCILE_MODEL` | No | `latest-sonnet` (sentinel — see [Model Resolution](model-resolution.md)) | The verifier model. A real code-reading judgment call per file batch, not a naming/labelling task — Haiku is too weak, Opus is unnecessary. |

## Consumer dependency install

`scripts/lib/install/deps.mjs` — the per-phase ceilings on the package-manager
install the sync runs in a consumer repo. They are **ceilings on a network
operation, not budgets**: on a warm cache both phases finish in seconds, and a
generous ceiling only changes how long a wedged install takes to give up.

Two numbers, not one, because the optional phase downloads `playwright` and the
required phase does not. A single 120s cap covering both was measured on
2026-09-04 killing installs that then turned out to have succeeded, and — since
a caller had independently chosen a 240s bound for the whole sync — killing the
caller too. A cap-kill is now reported as `dependency install timed out`, kept
distinct from a manager-reported failure, and adjudicated by re-probing
`node_modules` rather than by the exit code.

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `AUDIT_DEPS_INSTALL_TIMEOUT_MS` | No | `300000` | Ceiling on the REQUIRED-dep install phase. A non-integer or non-positive value falls back to the default — it never disables the cap. |
| `AUDIT_DEPS_OPTIONAL_INSTALL_TIMEOUT_MS` | No | `600000` | Ceiling on the OPTIONAL-dep phase (`codeowners-utils`, `proper-lockfile`, `playwright`). Higher than the required phase by design. |

## Architectural-memory refresh

`scripts/symbol-index/refresh.mjs` (`npm run arch:refresh`) publishes only from
the default branch: HEAD attached to it (resolved from `origin/HEAD`, falling
back to `main`/`master`), or detached at a commit it contains. Anywhere else it
skips the whole refresh with `{"skipped":true,"reason":"not-default-branch"}`
and exit 0, because the next incremental refresh anchors on whatever was
published last and copies forward the symbols of files its diff does not touch.
A branch snapshot made that anchor a commit `main` never had, and stale symbols
survived as false duplicate clusters. Guard: `refresh-publish-guard.mjs`.
When the guard cannot decide, the skip names the real cause instead: `git-exec-failed` (git did not answer in time — a timeout; retry), `default-branch-unresolvable` (no such default branch), `head-unresolvable`. A timed-out git probe is retried once.

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `ARCH_REFRESH_ALLOW_BRANCH_PUBLISH` | No | — | Set to `1` to publish a refresh from a non-default branch or an off-branch detached HEAD. Same effect as `--allow-branch-publish`. Only `1` opts in. The next incremental refresh on the default branch will anchor on this snapshot, so run `npm run arch:refresh:full` on the default branch afterwards. |
| `ARCH_INDEX_PYTHON` | No | — (probes `py -3`, `python`, `python3` on Windows; `python3`, `python` elsewhere) | The Python interpreter (>= 3.9) the symbol index uses to parse `.py` files (`lib/symbol-index/python-extract.mjs`). When set it is the ONLY interpreter tried: an unusable one makes every `.py` file report as unparseable in coverage, never silently falls back to another. Unset and none found → the same unparseable report, with the remedy printed. |

## Path-scoped rules

| Variable | Required | Default | Purpose |
|----------|----------|---------|---------|
| `AUDIT_PATH_RULES` | No | unset (ON) | `0` stops `/audit-code` appending the `.claude/rules/*.md` files that match the files in scope (`<path_rules>`). Without rule files the prompt is byte-identical either way. A rule the reviewer did not receive is `[path-rules]` on stderr and `_pathRules` on the round (`docs/reference/path-scoped-rules.md`). |
