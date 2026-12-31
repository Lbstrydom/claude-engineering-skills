# Plan: make the 18 skills work for people who only have VS Code
- **Date**: 2026-12-30
- **Status**: Approved — Louis said yes to all five fixes in this order (2026-12-30, relayed by the coordinator session)
- **Author**: Claude + Louis
- **Scope**: backend (skill prose, docs, one setup check, consumer sync; no UI)
- **Target domain(s)**: `docs`, `install`, `shared-lib`, `skills-content`
- ⚠ **Cross-domain work**: each crossing is its own small PR (§7b).
- ⚠ **Untagged paths**: `README.md` (a root document, not code).
- **Depends on**: docs/plans/vscode-only-users.md — its PR 1 to 3 (branch `claude/vscode-support-9b6e47`, not on `main` when this
  was written) own the hooks, handover and coordinator pulse. PR 5 here waits for its PR 3.

## Progress

- [x] Findings for all 18 skills (2026-12-30 22:30)
- [x] Plan audited: three GPT rounds, then the final review (2026-12-30)
- [x] Louis approves the ranked list (2026-12-30, relayed by the coordinator session)
- [x] Plan re-checked against the merged hooks work, #770 (2026-12-30)
- [x] PR 1 (keys and provider, #771)
- [x] PR 4 (browser tools, #774)
- [ ] PR 2 (host tools and long runs), PR 3 (first-time setup), PR 5 (agents)

**Stopping point**: findings and audited plan written; PR 1 is next; no fix is built.

## Surprises & Discoveries

- A key check run in the user's own terminal can say PASS while the VS Code agent has no key (§1.3, finding K1).
- With Azure settings only in Windows and a public OpenAI key in the shared file, the audit moves from the company's Azure to public
  OpenAI and nothing refuses (K2).
- More than half of this repo's recorded code audits run longer than VS Code's default command limit (L1).

## Decision Log

- **D1 — improve the existing skills; no app, extension, new skill or new gate.** Rejected: a VS Code extension (Louis ruled it out).
- **D2 — add agent files, superseding key decision 5 of [vscode-compatibility.md](vscode-compatibility.md)** ("No `.github/agents/`", deferred
  because "no requirement exists"). Louis asked for Coordinator and Worker agents on 2026-12-30, so the requirement now exists.
  The rest of that decision stands: no `.github/skills/`, `.github/hooks/`, `.github/prompts/` or `copilot-instructions.md`.
- **D3 — the setup check compares two views; the audit does not guess.** A stripped process cannot know what was removed, so a runtime
  guess would be wrong for ordinary public-key users. Rejected: refusing every public route inside VS Code.
- **D5 — reuse the run journal for long audits.** Rejected: a new process tracker, and advice to look for processes by hand.
- **D6 — #770 changes nothing in the ranking.** It covers missing Windows variables and hooks (`skills/fleet/references/vscode-hooks.md`). README's VS Code section (PR 3) links to its workaround instead of repeating it;
  that workaround must never carry a key, so keys still belong in the shared file (PR 1).
- **D4 — one host-tools reference, not host branches in each skill.** Rejected: "if Copilot, if Claude" text in 18 files that sit within
  about 600 characters of their 12,000 cap.

## Outcomes & Retrospective

Nothing shipped yet.

## Idempotence and Recovery

Every PR is prose or a report-only check and is undone by reverting it. Agent files delivered to a consumer are removed by the sync's
retirement pass (§2.4). Resume with `node scripts/plan-record.mjs resume --plan docs/plans/skills-on-vscode.md`.

## 1. Context

**Type of work:** tooling and instructions. **Outcomes, in plain words:**

1. A VS Code user can see, before any code is sent, which provider an audit will use, and the setup check says when VS Code could get a
   different answer from the terminal. A company that writes `AUDIT_ROUTE=azure` in its key file gets a refusal instead of another
   provider, unless someone sets a different `AUDIT_ROUTE` in the repo's `.env` or the launch environment, which wins on purpose and is reported.
   Without that setting no tool can know which provider was intended, and the docs say so. Check: tests in §9.1, one of which counts zero requests sent.
2. A VS Code user can follow README from nothing to a finished audit, and a long audit is neither reported as failed nor started twice. Check:
   manual checks B2 and B3 (§9.2), run after the changes.
3. A VS Code user can pick a ready-made Coordinator or Worker agent. Check: manual check B5.

### 1.1 How to read the evidence

| Label | Meaning |
|---|---|
| **obs** | Run here on 2026-12-30, or recorded in an earlier dated smoke run |
| **code** | Read from VS Code 1.151.1: the public source at that tag, or the installed files |
| **doc** | Stated in VS Code, GitHub or Claude documentation |
| **ours** | Read from this repository at `a94f6e2a3` |
| **untested** | Nobody has run it |

VS Code and Copilot were **not** driven for this plan: Copilot CLI is not installed here and nothing was installed or signed in to. No skill has been seen
running end to end in either harness, so "works" below means "nothing in it depends on another host", unless marked obs.

### 1.2 Findings per skill

"Shared issues" are the numbered findings in §1.3. Both columns also inherit K1 for any skill that calls a paid model.

| Skill | Copilot harness | Claude harness in VS Code | Shared issues |
|---|---|---|---|
| `plan` | Works (ours). Diagram check needs an MCP server that timed out at start-up (obs 11-26); the skill skips it cleanly | Same | S1 |
| `audit-plan` | Can outlast the command limit; progress is hidden in a log file | Same, plus missing Windows variables | K1 K2 K3 L1 S1 T1 |
| `audit-code` | As `audit-plan`; its commands use the most bash-only syntax | Same | K1 K2 K3 L1 S1 T1 |
| `brainstorm` | Missing key gives a clear message (obs, simulated). Its "Claude (my take)" heading is wrong when Copilot runs a GPT model: that is a second GPT voice, not an independent one | Heading is right | K1 S1 T1 |
| `cycle` | Longest run, so it meets every audit issue. Has an inline fallback when there are no subagents (ours) | Same | K1 K2 K3 L1 S1 T1 |
| `ship-checked` | Hand-started by design (ours). Needs `gh` signed in | `gh` can lose its sign-in, because the folder variable that locates it is missing (code) | S1 T1 |
| `persona-test` | Prefers Playwright MCP, which timed out (obs 11-26). VS Code's own browser tools are a fallback, with no tool names given | Whether these browser tools reach this harness is untested | B1 K1 |
| `click-test` | Its whole scan is one "run JavaScript in the page" call. VS Code has no tool of that name; `runPlaywrightCode` can do it (code), and we do not say so | Same, untested | B1 |
| `ux-lock` | Works (ours): runs Playwright through Node, not the host browser. Needs Chromium installed | Same | S1 |
| `visual-audit` | Works (ours), as `ux-lock` | Same | S1 |
| `nav-audit` | Static mode works (ours); `verify` as `ux-lock` | Same | S1 |
| `explain` | Works (ours); its search commands are bash | Same; `rg` was missing once (obs 11-23) and found later (obs 11-26) | S1 |
| `investigate` | Works (ours) | Same | S1 |
| `security-strategy` | Works (ours); hand-started by design | Same | S1 |
| `ai-context-management` | Works (ours) | Works (ours) | S1 |
| `skills` | Works; says "Type `/` in Claude", though `/` works in Copilot too | Works | W1 |
| `harness-retro` | **No use here**: reads Claude Code session files only, so it reports "unmeasured" for Copilot chats | Untested whether these sessions write the files it reads | W1 |
| `fleet` | The command line works on any host. Spawn and follow-up worked once (obs 11-23). No ready-made roles. Background-run advice names Claude Code tools only | Listing sessions worked (obs); the rest untested | A1 L1 |

**Skill discovery** in Copilot: each skill appeared once (obs 11-23, VS Code 1.147). **One skill calling another:** the Claude harness has a skill tool (code); for
Copilot it is not documented, so `/cycle` depends on the model opening the next skill's file. Untested.

### 1.3 Findings that cut across skills

**K1 — a terminal check can pass while the agent has no key.** Copilot removes variables whose names contain `_KEY`, `TOKEN`, `SECRET` or `PASSWORD`, or start with
`OPENAI_`, `ANTHROPIC_` or `AZURE_OPENAI_`, when the chat has its own GitHub credential; a session can change between the two states (code;
[issue 350692](https://github.com/microsoft/vscode/issues/350692)). The Claude harness, when routed through Copilot, starts from a short fixed list
(code; [issue 344072](https://github.com/microsoft/vscode/issues/344072)). Simulated with fake keys (obs):

| Where the key is | User's terminal | Copilot, stripped | Claude, routed through Copilot |
|---|---|---|---|
| Windows or shell variable only | PASS | FAIL, clear message | FAIL, clear message |
| `~/.audit-loop.env` | PASS | PASS | PASS |

The audit itself refuses clearly and spends nothing when no route exists (ours, `scripts/lib/audit-route-line.mjs:140`). So this is not a silent weak audit;
it is a check that reassures the wrong process.

**K2 — the provider can change silently.** Azure settings as Windows variables, a public OpenAI key in the shared file, `AUDIT_ROUTE` unset (obs, simulated):
terminal → `azure`; both VS Code cases → `public`. Company code would go to public OpenAI. The one line that says so goes to a log file the skill does not
show. With `AUDIT_ROUTE=azure` **in the shared file**, both VS Code cases refuse instead (obs): the protection exists and nobody is told to use it.

**K3 — the "never offer a weaker audit" rule can be lost.** `AUDIT_FORBID_DEGRADED=1` set only as a variable survives in Copilot and disappears in the Claude
harness (obs, simulated).

**L1 — audits outlast the default command limit.** VS Code's host terminal tool stops waiting after 120 seconds, says "Command timed out" with partial output, and leaves the
command running (code). The bundled Copilot runtime tells the model to wait 120 seconds for "builds and test suites" (code). Local audit records (obs, 2026-12-30, every
readable `audit-*-result.json` in the main checkout's `.audit/`): code audits took a median of 184 s, longest 509 s, and **49 of 80** passed 120 s; plan audits had a
median of 96 s, longest 565 s, and **20 of 107** passed it. Our skills say nothing about it. The likely result is an audit called failed, or paid for twice (untested). Both harnesses can
run a command in the background, and Copilot starts a new turn when one finishes (code).

**S1 — commands are written for bash; Copilot on Windows may use PowerShell.** Three command shapes from `/audit-code` (`SID=…`, `BASE=$([ -n … ])`,
`: "${R:?…}"`) all fail in PowerShell 7 (obs). `SID=…` failing leaves the id empty, so files from different runs can share a name.

**T1 — some steps name a tool one host has.** "Write tool", "Edit tool", `run_in_background`, `Monitor`. Models usually translate these; asking the user a
question, starting a subagent and waiting for a background command have different names in each harness.

**B1 — browser steps lack VS Code's tool names.** `docs/audit/shared-references/browser-tool-detection.md` says "the host's JS-evaluate tool"; VS Code's tools are `openBrowserPage`,
`navigatePage`, `readPage`, `screenshotPage`, `clickElement`, `typeInPage`, `runPlaywrightCode` (doc, code).

**R1 — first-time setup misleads.** (ours) README says "No configuration needed" for Copilot; does not say which harness to choose, that Local is removed in February 2027, or where
keys must live. The setup check prints "`.env`: NOT FOUND — all checks will fail" when the shared file has every key (obs). README describes the memory hook as Claude Code
only and gives Windows advice for VS Code before 1.111. `docs/runbooks/mcp-tooling.md` quotes an old size limit.

**A1 — there are no ready-made roles.** A VS Code user must find and paste the coordinator and worker rules by hand.

**W1 — small wording** in `skills`, `brainstorm` and `harness-retro`.

### 1.4 Code Trace

Read at `a94f6e2a3`. Setup check: `scripts/check-setup.mjs:966` → `checkAuditReadiness` (`scripts/lib/install/audit-readiness.mjs:71`) → `resolveAuditRoute`
(`scripts/lib/install/audit-readiness.mjs:51`), fed by `readEnvLayers`, which already keeps launch, `.env` and shared-file values apart
(`scripts/check-setup.mjs:294`). The doctor reaches the API-key section through `evaluateAuditSetup` (`scripts/lib/doctor/probes.mjs:341`). False line: `scripts/check-setup.mjs:680`.
Sync: `EDITOR_FILES` (`scripts/lib/sync-inventory.mjs:334`) → destination map (`scripts/lib/sync-path-map.mjs:130`) → retirement prefixes (`scripts/sync-to-repos.mjs:1285`).

**Neighbourhood considered** (index verified): `checkAuditSupabase` is the one `precedent`, for shape only. The new check **extends** `checkAuditReadiness`, which already
owns the route and policy lines. `evaluateHostEnv` on the sibling branch judges the process it runs in; it cannot see K1 to K3 from the user's terminal.

**Execution order** (the only statement of it):

| PR | Waits for | Why |
|---|---|---|
| 1 | nothing now: sibling PR 1 merged as #770 | PR 1 ended up not editing the doctor |
| 2 | — | |
| 3 | PR 2 | README points at the host-tools reference |
| 4 | — | its text stands alone |
| 5 | sibling PR 3, PR 2, and manual check A3 | fleet files, the reference, and which agent folders are read |

Each PR must be correct on the `main` it merges into; none links to a file that is not there yet.

## 2. Proposed changes

### 2.1 Ranked by how much each helps a VS Code-only user

| Rank | Fix | Findings | PR |
|---|---|---|---|
| 1 | Keys and provider: warn when VS Code would see something different from the terminal; say where settings must live | K1 K2 K3 | PR 1 |
| 2 | Long audits: run in the background, wait for the finish, never start a second; show the provider line. Commands that work on Windows | L1 S1 T1 | PR 2 |
| 3 | A VS Code first-run path in README, and correction of stale claims | R1 W1 | PR 3 |
| 4 | Browser skills: VS Code's tool names, including the page-JavaScript route | B1 | PR 4 |
| 5 | Coordinator and Worker agents, with optional next-step buttons | A1 | PR 5 |

Agents are last because they depend on other work, not because they matter least.

```mermaid
graph LR
  A[Launch variables] --> V1[Full view: the user's terminal]
  B[Repo .env] --> V1
  C[Shared key file] --> V1
  B --> V2[Files-only view: what VS Code can rely on]
  C --> V2
  V1 --> D{Same route and policy?}
  V2 --> D
  D -->|yes| P[Say nothing new]
  D -->|no| W[Warn, name the variables, say which file]
```

### 2.2 PR 1 — keys and provider

**The durable policy already exists**: `AUDIT_ROUTE=azure` in the key file is read by the audit process itself and checked before it sends anything. PR 1 makes it the documented step for
every company set-up, adds the missing test (that setting, no Azure settings, a public key present → exit 1 and **zero requests**), and adds the warning below for people who have not set it.

**Precedence, unchanged and now written down:** launch environment, then the repo's `.env`, then `~/.audit-loop.env`. A different `AUDIT_ROUTE` in a higher layer is a deliberate choice by whoever set it, so
it is not refused; the check WARNs "`AUDIT_ROUTE=azure` in the shared file is overridden by …" and names the layer. Rejected: making the shared file win, because the same rule serves every other setting and
people use it to run one audit differently.

`checkAuditReadiness` gains an optional `filesOnlyEnv`: the same layers without the launch layer. This is a **cautious scenario** ("nothing set outside your files reaches the agent"), not a claim about
what a given host removes; hosts keep different subsets (§1.3). It asks the **same** route function for both views, then compares a short fixed list of variables that decide the destination.

| Full view | Files-only view | Result |
|---|---|---|
| a route | same route, same destination variables | no extra line |
| a route | none | WARN: "An agent in VS Code may have no audit key" |
| `azure` | `public` | WARN: "An agent in VS Code could send audits to public OpenAI instead of Azure"; fix: put the Azure settings **and** `AUDIT_ROUTE=azure` in the shared file |
| any other route difference | — | WARN naming both routes |
| a route | same route, a destination variable differs | WARN naming the variable only: Azure endpoint, GPT or Claude deployment, `OPENAI_BASE_URL`, the audit model, or which credential is used |
| policy flag on | policy flag off | WARN: the rule is lost in VS Code |

- It is a warning, because the terminal route really works and command-line users must see no new failure. Variable names only, never values.
- Values a parent process injected from a file carry an injection record. The files-only view is composed from the file layers themselves, so such values do not count as launch-only.
- If a key file cannot be read, the line says "not measured" and never "same".
- A caller that supplies no layers gets "not measured". **The doctor is not such a caller and is left alone** (corrected during the build, 2026-12-30): its adapter `evaluateAuditSetup` runs only the API-key checks, never this readiness section, so it prints neither line. The warning is `check-setup`'s; `probes.mjs` is not edited.
- `scripts/check-setup.mjs` has 998 lines and a 1,000-line ceiling, so the logic lives in `scripts/lib/install/audit-readiness.mjs` and the caller changes in place. The false `.env` line becomes
  "not in this folder (keys can also come from ~/.audit-loop.env)".
- Docs: `docs/runbooks/azure-work-profile.md` and `docs/reference/environment-variables.md` say that VS Code users keep keys, Azure settings, `AUDIT_ROUTE` and
  `AUDIT_FORBID_DEGRADED` in the shared file.

**Security.** This closes a path where source code can reach a provider the user did not choose. It adds no reader of secrets: the layers are already loaded in this process.
Values are compared in memory and never printed, as `scripts/lib/audit-route-line.mjs` already does. The docs state the limit: the warning appears only if someone runs the check, while
`AUDIT_ROUTE=azure` in the file refuses at audit time.

### 2.3 PR 2 — host tools and long runs

One new canonical file, `docs/audit/shared-references/host-tools.md`, copied by the existing sync into `audit-plan`, `audit-code`, `cycle`, `brainstorm` and `ship-checked`:

1. **A role table**: ask the user, start a subagent, open another skill, write a file, run in the background, wait for the finish. Columns: Claude Code, Claude in VS Code, Copilot. Each cell has an
   evidence label. A role the host lacks says what to do instead; for "open another skill" it is "read that skill's `SKILL.md` and follow it".
2. **Provider first**: before the first audit in a chat, run `node scripts/check-setup.mjs` in the agent's own shell and show the user its `audit route:` line. This sends no code. Stop if it is not the provider they expect.
   **Then bind every later command to that answer**, because a chat can lose or regain variables between commands. Set `AUDIT_ROUTE` in the command itself, `azure` for an Azure answer or `direct` for a public one: `AUDIT_ROUTE=azure node …` in
   bash; in PowerShell `$old=$env:AUDIT_ROUTE; try { $env:AUDIT_ROUTE='azure'; node … } finally { $env:AUDIT_ROUTE=$old }`, which leaves the terminal as it was, also after a failure (obs). It is the highest layer, and
   the audit already checks it before sending anything: `azure` never uses a public provider and `direct` never uses Azure. If the
   route has changed since, the command refuses; run the check again and ask the user again. No new code is needed. This binds the GPT audit commands. The final review is bound the same way only when the user has chosen `AUDIT_ROUTE` themselves; otherwise a company on Azure GPT with Gemini as its reviewer would be refused. Its own route line is shown instead.
   *Accepted limit:* it binds the provider, not the exact Azure address. The address changes only if someone edits it, or if launch and file disagree, which PR 1 warns about.
3. **Long commands** use the run journal that exists today, `scripts/run-heartbeat.mjs`; no new code:
   `node scripts/run-heartbeat.mjs run --run-id audit-plan-123-r1-a1 --stale-after 900 -- node scripts/openai-audit.mjs plan …`, started in the background.

   | Question | Answer from the journal |
   |---|---|
   | Which run is this? | The run id is the audit's session id, the round and the **attempt** (`…-r1-a1`); the result and log files carry the session id and round, so an old file cannot be mistaken for this run's |
   | Can a second one start by accident? | No: a used id is refused and nothing is started (obs) |
   | "Timed out", or the chat was reopened | `run-heartbeat.mjs check --run-id …`: RUNNING, ENDED_OK, ENDED_FAILED with the exit code (obs), STALE or UNKNOWN |
   | ENDED_OK | read the result file |
   | ENDED_FAILED, or ENDED_OK without a result file | show the log's last lines. A retry is the **same round** with the next attempt number (`-a2`), and the user is told it may cost again |
   | When may the next round start? | only when this round has a readable result file and its ledger entries are written; a half-written file is moved aside, never used |
   | STALE or UNKNOWN | never healthy and never "start again": show the state and process id, and ask the user |

   Tell the user when it starts that 2 to 9 minutes is usual. Two people or chats auditing the same plan have different session ids; that is reported by `/fleet`, not prevented here.
4. **Windows, without needing Bash**: shell variables may or may not survive between an agent's separate commands, so nothing may rely on them. So the reference tells the agent to **write literal values into each command** (session id, plan path,
   round) instead of `$SID`. The audit, journal and review commands are then plain `node …` lines, and `2>` redirection works in PowerShell too (obs). State that must survive lives where it does today: the
   `.audit/` files named by the session id, plus the session id in the kick-off line the user sees.
   The few remaining bash-only lines get their meaning in words beside them: `BASE` is the `--base` chosen for round 1 if there was one, kept for every round; otherwise today's default, `HEAD` when
   `git status --porcelain` prints anything and `HEAD~1` when not (which base to choose is `/audit-code`'s existing rule and does not change here); the untracked-file patch step is
   run in Git Bash. Find Git Bash with `node scripts/doctor.mjs --only machine/host-env`, which #770 added and which prints its path; quote the path, and never use the `bash` on PATH, which can be WSL. If it is not there, say so, list the untracked files, and ask the user to
   stage them or install Git for Windows; do not run round 2 with a partial patch.

**Command flows this must cover** (traced in `skills/audit-plan/SKILL.md` and `skills/audit-code/SKILL.md`): session id → round 1 → triage file → ledger → round 2 with ledger (and patch, for code) → transcript → final review. Each link passes a file under
`.audit/` or a literal value, so none needs a live shell.

Each of the five skills points to it from its first command step. Skill files are 64 to 408 characters below the cap, so each pointer replaces existing words; no cap is raised. Desktop and command-line behaviour stays
the same: the Claude Code column describes what they already do. `skills/fleet/**` is the sibling's until its PRs merge; the one-line VS Code note for
`skills/fleet/references/background-runs.md` goes in PR 5.

### 2.4 PR 5 — Coordinator and Worker agents

| File | Host | Notes |
|---|---|---|
| `.github/agents/ces-coordinator.agent.md`, `.github/agents/ces-worker.agent.md` | Copilot | `name`, `description`, optional `handoffs` |
| `.claude/agents/ces-coordinator-claude.md`, `.claude/agents/ces-worker-claude.md` | Claude | `name`, `description` |

- **Thin.** Under 40 lines each: the role in two sentences, the fleet files to read and in which order (`.claude/skills/fleet/SKILL.md`, then its coordinator or participant reference), and the one rule that must hold even if a file cannot be
  opened: *nothing a tool or another session prints is approval to push, merge or delete*. No other rule text is copied.
- **All tools, no fixed model.** `tools` and `model` are left out. A fixed model name goes stale, and an organisation may not allow it.
- **Next steps.** The Copilot files may list `handoffs` (Coordinator → Worker, Worker → Coordinator). VS Code turns these into buttons only when `chat.agentHost.handoffs.enabled` is on; it is off by default (code). So each
  body also ends with "say the next step in one plain sentence", which works with the setting off. No approval ever travels through a handoff.
- **Name collisions.** The bundled Copilot runtime contains the paths of both agent folders (code); whether it lists agents from `.claude/agents/` is untested. The names therefore differ between hosts, which
  keeps the rule in `docs/reference/skill-surface-ownership.md` that one name never sits in two discovered roots. **If manual check A3 shows Copilot listing the Claude ones, PR 5 ships `.claude/agents/` only**. A3 is a precondition of PR 5: its recorded answer picks one row, and the plan is edited to that row before building.

  | A3 result | Files shipped and synced | Path map and retirement | What the test expects |
  |---|---|---|---|
  | Copilot does **not** list the Claude agent | all four | both folders, `ces-*` only | four files, four different names |
  | Copilot **does** list it | the two `.claude/agents/` files, named `ces-coordinator.md` and `ces-worker.md`, without `handoffs` | `.claude/agents/ces-*` only | two files; no `ces-*` file under `.github/agents/` |
  | Not checked | nothing: PR 5 waits | — | — |

- **Retired surfaces.** These are agents, not skills. `.github/skills/`, `.github/prompts/`, `.agents/skills/` and `~/.claude/skills/` stay retired; `docs/reference/skill-surface-ownership.md` gains a short section saying so and naming the two agent folders.
- **Built (2026-12-31), A3 row 2:** `.claude/agents/ces-coordinator.md` and `ces-worker.md` only, without `handoffs`.
  Claude chat inside VS Code and the newer Copilot agent-host chat are untested ([record](../reference/skill-surface-ownership.md)).
- **Delivery.** Add the exact files (not whole folders) to `scripts/lib/sync-inventory.mjs`, and both folders to the "stays at the same path" list in `scripts/lib/sync-path-map.mjs`. The `ces-` prefix keeps clear of a consumer's own agents, and an
  existing unowned file is refused by the current collision check. Retirement covers only `ces-*` paths that the manifest owns. `scripts/sync-to-repos.mjs` is at its size ceiling, so the prefix list is moved into
  `scripts/lib/sync-path-map.mjs` and that file does not grow. Consumers must commit the agent files, because a VS Code New Worktree holds committed files only (doc).

### 2.5 Right-sizing

- **Band-aid:** a README paragraph about keys. The check would still say PASS.
- **Over-engineered:** a host-detection layer, per-host copies of every skill, or an extension.
- **Chosen:** one comparison in an existing check, one shared reference and four short agent files; the run journal is reused as it is. Each serves a finding above.

**Manual or scripted:** by hand. There are five pointer edits, and the existing sync script makes the copies.

## 6. Sustainability

- Host facts change monthly. They stay in one table with labels and dates; skills name roles, not products.
- If Microsoft fixes issues 350692 and 344072, the PR 1 comparison stays correct: it describes our own layers, not VS Code's filter.
- If VS Code drops handoffs, the plain sentence remains.

## 7. File-level plan

### 7b. Phases (one PR each, each under about 500 changed lines)

**Phase 1 — keys and provider**: compare the two views; correct the false line; say where settings live. Files: `tests/audit-route-entrypoint.test.mjs` (modify), `scripts/lib/install/audit-readiness.mjs` (modify), `scripts/check-setup.mjs` (modify),
`tests/audit-readiness.test.mjs` (modify), `tests/audit-route-entrypoint.test.mjs` (modify), `docs/runbooks/azure-work-profile.md` (modify), `docs/reference/environment-variables.md` (modify).

**Phase 2 — host tools and long runs**: the shared reference and five pointers. Files: `docs/audit/shared-references/host-tools.md` (create), `scripts/sync-shared-audit-refs.mjs` (modify), `skills/audit-plan/SKILL.md` (modify),
`skills/audit-code/SKILL.md` (modify), `skills/cycle/SKILL.md` (modify), `skills/brainstorm/SKILL.md` (modify), `skills/ship-checked/SKILL.md` (modify), `tests/host-tools-reference.test.mjs` (create), `tests/host-tools-powershell-flow.test.mjs` (create), `tests/run-heartbeat.test.mjs` (modify).

**Phase 3 — first-run path**: a short "VS Code" section, then stale claims and small wording. Files: `README.md` (modify), `docs/runbooks/mcp-tooling.md` (modify), `docs/reference/skill-surface-ownership.md` (modify),
`skills/skills/SKILL.md` (modify), `skills/harness-retro/SKILL.md` (modify), `skills/brainstorm/SKILL.md` (modify: the heading names the model
that is really answering, and a GPT host is not counted as an independent view beside OpenAI's).

**Phase 4 — browser tools**: fill the VS Code column, with `runPlaywrightCode` running `page.evaluate` as the page-JavaScript route; say what to do when Playwright MCP times out. The file is over the size limit, so it must not grow: the edit
removes as much as it adds. Files: `docs/audit/shared-references/browser-tool-detection.md` (modify), `tests/browser-driver-mapping.test.mjs` (create).

**Phase 5 — agents**: §2.4; the list is for the first row of the A3 table, and the second row drops both `.github/agents/` files. Files: `.github/agents/ces-coordinator.agent.md` (create), `.github/agents/ces-worker.agent.md` (create), `.claude/agents/ces-coordinator-claude.md` (create), `.claude/agents/ces-worker-claude.md` (create),
`scripts/lib/sync-inventory.mjs` (modify), `scripts/lib/sync-path-map.mjs` (modify), `scripts/sync-to-repos.mjs` (modify), `docs/reference/skill-surface-ownership.md` (modify), `skills/fleet/references/background-runs.md` (modify),
`tests/agent-files.test.mjs` (create), `tests/sync-path-map.test.mjs` (modify).

**Close-out (not a phase)**, per PR: `node scripts/sync-shared-audit-refs.mjs`, `npm run skills:regenerate`, `npm test`, `npm run guards:preflight`.

## 8. Risks and what is deferred

| Risk | Answer |
|---|---|
| The warning annoys people who never use VS Code | One line, never a failure; only when the two views differ, or a higher layer overrides the shared file's `AUDIT_ROUTE=azure` |
| Advice rests on code reading, not a live session | Labels say so; Part A comes before PR 5, Part B follows each PR, and the results correct the tables |
| Clash with the sibling session | The order in §1.4 |
| Background advice makes Claude Code worse | Its column restates current practice |

**Deferred until after the tooling freeze (2027-01-25):** packaging CES as a VS Code plugin; a fleet board inside chat; `/harness-retro` for Copilot chats (needs a privacy decision first).
**Not ours:** VS Code removing variables from agent shells. Both issues are open upstream, and nothing is posted there.

## 9. Testing

Every new test is run once against the old code and must fail for the stated reason.

### 9.1 Proof plan

| Outcome | Oracle | Pass condition |
|---|---|---|
| Key only in the launch layer | red test in `tests/audit-readiness.test.mjs` | one WARN naming the variable and the shared file; no value in the output |
| Azure in the launch layer, public key in the file | red test | WARN contains "public OpenAI"; adding `AUDIT_ROUTE=azure` to the file changes it to the "no key" warning |
| Policy flag in the launch layer only | red test | WARN |
| Everything in files | negative control | no new line |
| Same route, different endpoint, deployment, base address or credential variable | red test per variable | WARN names the variable; its value does not appear |
| Only some launch variables survive (`AUDIT_DB_URL`, `AUDIT_FORBID_DEGRADED`) | red test | the wording says "may", and each lost variable is judged alone |
| `AUDIT_ROUTE=azure` in the file, no Azure settings, public key present | test in `tests/audit-route-entrypoint.test.mjs` | exit 1; zero requests to either server |
| Different `AUDIT_ROUTE` in the launch layer or `.env` than in the shared file | red test, both layers | WARN names the winning layer |
| Route changes between the check and a later command | two tests in `tests/audit-route-entrypoint.test.mjs`: bound to `azure` with only a public key left; bound to `direct` with only Azure left | exit 1; zero requests |
| Unreadable key file, or layers not supplied | red test | "not measured", never "same" |
| Five skills reach the reference | red test in `tests/host-tools-reference.test.mjs` | every role has a cell for every host; removing one row fails |
| Browser column is complete | red test in `tests/browser-driver-mapping.test.mjs` | each of the nine capabilities names a VS Code tool or says "none" |
| Agent files | red test in `tests/agent-files.test.mjs` | every path they name exists; names are unique across both folders; under 40 lines; the approval rule is present |
| Consumer delivery | tests on a temporary consumer | files arrive at the same path; a consumer's own agent is untouched; an edited retired file is kept |
| Journal states used in the reference | existing journal tests plus one new case that wraps a command which outlives its caller | RUNNING, then ENDED_OK; a second start with the same id is refused and does not run; a failure before any result, then attempt 2, still yields round 1 |
| The written flow works from PowerShell | a test runs the documented `powershell` lines through `pwsh`, with a stand-in script for the audit (narrowed during the build, 2026-12-30: the shell forms are what differ) | the stand-in receives the approved route; no `$SID` in any line; `AUDIT_ROUTE` is back to its old value after a success and after a failure |
| Real use | manual check B, after each PR | recorded by Louis with VS Code version, harness, and seen / failed / not checked |

### 9.2 Manual check for Louis (needs a signed-in VS Code)

Write down the VS Code version, the harness, and what you saw. A harness nobody has checked stays labelled **untested** in README and the reference; it is never called supported.

**Part A — today, about 10 minutes. It tells us how things are now; it proves nothing about the fixes.**

- A1. Open this repo in VS Code, start a **Copilot** chat, and send: `Run node scripts/check-setup.mjs and show me its first section.` Then the same in a **Claude** chat. Do both say `audit route: public`, `azure` or `MISSING`?
- A2. In Copilot, send: `Run this exactly in your terminal: SID=test1; echo "id is $SID"`. Do you get `id is test1`, or an error?
- A3. Create `.claude/agents/zz-test.md` with the four lines `---`, `name: zz-test`, `description: test`, `---` and then the word `Hello`. Does `zz-test` appear in the agent list of a Copilot chat? Of a Claude chat? Delete the file afterwards.

**Part B — after each PR, in both harnesses.**

- B1 (PR 1). Repeat A1 with a key only in a Windows variable. The terminal check should now warn, and the chat should say MISSING.
- B2 (PR 2). In Copilot on Windows, type `/audit-plan` with a short plan. This costs one normal audit. It should name the provider first, say it is running, and finish by itself with a result. `run-heartbeat.mjs list` should show one run per round.
- B3 (PR 3). Follow README's VS Code section on a fresh copy of the repo. Note the first place you get stuck.
- B4 (PR 4). Run `/click-test` on any page of yours with VS Code's browser tools. It should report elements it scanned, not "blocked".
- B5 (PR 5). Pick **CES Coordinator** in each harness and ask "What is everyone working on?" It should run the fleet status command and show a table.

## 11. Execution clustering

- **Cluster A** — Phases 1-1 — fix-gate: yes
  - Coupling: the setup check, its doctor caller and the documents that name the file to use must agree.
- **Cluster B** — Phases 2-4 — fix-gate: yes
  - Coupling: README points at the host-tools reference, and README names the browser route PR 4 fills in. Still three PRs.
- **Cluster C** — Phases 5-5 — fix-gate: final
  - Coupling: agent files, the sync map and retirement are one delivery contract.
- **Final gate**: one consolidated Gemini review over the union diff, after the last GPT round.

## Audit trail

| Round | High / Medium / Low | Result |
|---|---|---|
| GPT 1 | 5 / 1 / 0 | all accepted: durable provider policy, destination comparison, run journal, Windows flow, post-change checks, one order table |
| GPT 2 | 2 / 1 / 0 | all accepted: precedence written down, each audit command bound to the approved provider, a table per A3 result |
| GPT 3 | 3 / 1 / 0 | two accepted, one adjusted (base choice is an existing rule), one dismissed as an accepted limit (exact Azure address, §2.3); stopped at the round cap |
| Final review (Gemini, `gemini-4-neon`) | 0 / 0 / 2 | approve; both wording points fixed |

The diagram was not checked by the Mermaid server, which failed to connect; `npm run plans:lint` reports no error for it.
