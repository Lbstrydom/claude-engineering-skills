# Plan: make the 18 skills work for people who only have VS Code
- **Date**: 2026-12-30
- **Status**: Draft — nothing is built until Louis approves the ranked list in §2.1
- **Author**: Claude + Louis
- **Scope**: backend (skill prose, docs, one setup check, consumer sync; no UI)
- **Target domain(s)**: `docs`, `install`, `shared-lib`, `skills-content`
- ⚠ **Cross-domain work**: each crossing is its own small PR (§7b).
- ⚠ **Untagged paths**: `README.md` (a root document, not code).
- **Depends on**: docs/plans/vscode-only-users.md — its PR 1 to 3 (branch `claude/vscode-support-9b6e47`, not on `main` when this
  was written) own the hooks, handover and coordinator pulse. PR 5 here waits for its PR 3.

## Progress

- [x] Findings for all 18 skills (2026-12-30 22:30)
- [ ] Louis approves the ranked list
- [ ] PR 1 to PR 5

**Stopping point**: findings and plan written; no fix is built.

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
- **D4 — one host-tools reference, not host branches in each skill.** Rejected: "if Copilot, if Claude" text in 18 files that sit within
  about 600 characters of their 12,000 cap.

## Outcomes & Retrospective

Nothing shipped yet.

## Idempotence and Recovery

Every PR is prose or a report-only check and is undone by reverting it. Agent files delivered to a consumer are removed by the sync's
retirement pass (§2.4). Resume with `node scripts/plan-record.mjs resume --plan docs/plans/skills-on-vscode.md`.

## 1. Context

**Type of work:** tooling and instructions. **Outcomes, in plain words:**

1. A VS Code user who set up keys wrongly for VS Code is told so before an audit runs, and a company user's code never moves to a
   different provider without a warning. Check: the setup check warns in both cases; a test fails without the change.
2. A VS Code user can follow README from nothing to a finished audit, and a long audit is neither reported as failed nor started twice. Check:
   Louis's manual check (§9.2), steps 1 to 4.
3. A VS Code user can pick a ready-made Coordinator or Worker agent. Check: manual check step 6.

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

**Execution order:** PR 1 to 4 are independent. PR 5 depends on the sibling's PR 3 and on step 5 of the manual check.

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

`checkAuditReadiness` gains an optional `filesOnlyEnv`: the same layers without the launch layer. It asks the **same** route function for both views.

| Full view | Files-only view | Result |
|---|---|---|
| a route | same route | no extra line |
| a route | none | WARN: "An agent in VS Code may have no audit key" |
| `azure` | `public` | WARN: "An agent in VS Code would send audits to public OpenAI instead of Azure"; fix: put the Azure settings **and** `AUDIT_ROUTE=azure` in the shared file |
| any other difference | — | WARN naming both routes |
| policy flag on | policy flag off | WARN: the rule is lost in VS Code |

- It is a warning, because the terminal route really works and command-line users must see no new failure. Variable names only, never values.
- Values a parent process injected from a file carry an injection record. The files-only view is composed from the file layers themselves, so such values do not count as launch-only.
- If a key file cannot be read, the line says "not measured" and never "same".
- When the layers are not supplied, as today for the doctor's caller, the doctor adapter passes them too; a missing view prints "not measured".
- `scripts/check-setup.mjs` has 998 lines and a 1,000-line ceiling, so the logic lives in `scripts/lib/install/audit-readiness.mjs` and the caller changes in place. The false `.env` line becomes
  "not in this folder (keys can also come from ~/.audit-loop.env)".
- Docs: `docs/runbooks/azure-work-profile.md` and `docs/reference/environment-variables.md` say that VS Code users keep keys, Azure settings, `AUDIT_ROUTE` and
  `AUDIT_FORBID_DEGRADED` in the shared file.

**Security.** This closes a path where source code can reach a provider the user did not choose. It adds no reader of secrets: the layers are already loaded in this process.
The limit is stated in the docs: it warns only if someone runs the check. `AUDIT_ROUTE=azure` in the file is the setting that refuses at audit time.

### 2.3 PR 2 — host tools and long runs

One new canonical file, `docs/audit/shared-references/host-tools.md`, copied by the existing sync into `audit-plan`, `audit-code`, `cycle`, `brainstorm` and `ship-checked`:

1. **A role table**: ask the user, start a subagent, open another skill, write a file, run in the background, wait for the finish. Columns: Claude Code, Claude in VS Code, Copilot. Each cell has an
   evidence label. A role the host lacks says what to do instead; for "open another skill" it is "read that skill's `SKILL.md` and follow it".
2. **Long commands**: start audits and final reviews in the background. Tell the user it has started and usually takes 2 to 9 minutes. "Timed out" means the tool stopped waiting, **not** that the audit
   failed: check whether the process still runs and whether the `--out` file exists before anything else. Never start a second run while the first may be alive.
3. **Show the route line** from the log as soon as it is there, and stop if it is not the provider the user expects.
4. **Windows**: fenced `bash` blocks need Git Bash. In PowerShell, save the block to a file under `.audit/` and run that file with Git's `bash.exe`, not the `bash` on PATH, which can be WSL. Variables do not
   carry over between separate runs, so set them in the same file.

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
  keeps the rule in `docs/reference/skill-surface-ownership.md` that one name never sits in two discovered roots. **If manual check step 5 shows Copilot listing the Claude ones, PR 5 ships `.claude/agents/` only**, and the `.github/agents/` files are not created.
- **Retired surfaces.** These are agents, not skills. `.github/skills/`, `.github/prompts/`, `.agents/skills/` and `~/.claude/skills/` stay retired; `docs/reference/skill-surface-ownership.md` gains a short section saying so and naming the two agent folders.
- **Delivery.** Add the exact files (not whole folders) to `scripts/lib/sync-inventory.mjs`, and both folders to the "stays at the same path" list in `scripts/lib/sync-path-map.mjs`. The `ces-` prefix keeps clear of a consumer's own agents, and an
  existing unowned file is refused by the current collision check. Retirement covers only `ces-*` paths that the manifest owns. `scripts/sync-to-repos.mjs` is at its size ceiling, so the prefix list is moved into
  `scripts/lib/sync-path-map.mjs` and that file does not grow. Consumers must commit the agent files, because a VS Code New Worktree holds committed files only (doc).

### 2.5 Right-sizing

- **Band-aid:** a README paragraph about keys. The check would still say PASS.
- **Over-engineered:** a host-detection layer, per-host copies of every skill, or an extension.
- **Chosen:** one comparison in an existing check, one shared reference and four short agent files. Each serves a finding above.

**Manual or scripted:** by hand. There are five pointer edits, and the existing sync script makes the copies.

## 6. Sustainability

- Host facts change monthly. They stay in one table with labels and dates; skills name roles, not products.
- If Microsoft fixes issues 350692 and 344072, the PR 1 comparison stays correct: it describes our own layers, not VS Code's filter.
- If VS Code drops handoffs, the plain sentence remains.

## 7. File-level plan

### 7b. Phases (one PR each, each under about 500 changed lines)

**Phase 1 — keys and provider**: compare the two views; correct the false line; say where settings live. Files: `scripts/lib/install/audit-readiness.mjs` (modify), `scripts/check-setup.mjs` (modify),
`scripts/lib/doctor/probes.mjs` (modify), `tests/audit-readiness.test.mjs` (modify), `docs/runbooks/azure-work-profile.md` (modify), `docs/reference/environment-variables.md` (modify).

**Phase 2 — host tools and long runs**: the shared reference and five pointers. Files: `docs/audit/shared-references/host-tools.md` (create), `scripts/sync-shared-audit-refs.mjs` (modify), `skills/audit-plan/SKILL.md` (modify),
`skills/audit-code/SKILL.md` (modify), `skills/cycle/SKILL.md` (modify), `skills/brainstorm/SKILL.md` (modify), `skills/ship-checked/SKILL.md` (modify), `tests/host-tools-reference.test.mjs` (create).

**Phase 3 — first-run path**: a short "VS Code" section, then stale claims and small wording. Files: `README.md` (modify), `docs/runbooks/mcp-tooling.md` (modify), `docs/reference/skill-surface-ownership.md` (modify),
`skills/skills/SKILL.md` (modify), `skills/harness-retro/SKILL.md` (modify).

**Phase 4 — browser tools**: fill the VS Code column, with `runPlaywrightCode` running `page.evaluate` as the page-JavaScript route; say what to do when Playwright MCP times out. The file is over the size limit, so it must not grow: the edit
removes as much as it adds. Files: `docs/audit/shared-references/browser-tool-detection.md` (modify), `tests/browser-driver-mapping.test.mjs` (create).

**Phase 5 — agents**: §2.4. Files: `.github/agents/ces-coordinator.agent.md` (create), `.github/agents/ces-worker.agent.md` (create), `.claude/agents/ces-coordinator-claude.md` (create), `.claude/agents/ces-worker-claude.md` (create),
`scripts/lib/sync-inventory.mjs` (modify), `scripts/lib/sync-path-map.mjs` (modify), `scripts/sync-to-repos.mjs` (modify), `docs/reference/skill-surface-ownership.md` (modify), `skills/fleet/references/background-runs.md` (modify),
`tests/agent-files.test.mjs` (create), `tests/sync-path-map.test.mjs` (modify).

**Close-out (not a phase)**, per PR: `node scripts/sync-shared-audit-refs.mjs`, `npm run skills:regenerate`, `npm test`, `npm run guards:preflight`.

## 8. Risks and what is deferred

| Risk | Answer |
|---|---|
| The warning annoys people who never use VS Code | One line, never a failure, and only when the two views differ |
| Advice rests on code reading, not a live session | Labels say so; the manual check comes before PR 5 and its results correct the tables |
| Clash with the sibling session | PR 1 touches `scripts/lib/doctor/probes.mjs`, which the sibling also edits: it waits for the sibling's PR 1 to merge. Fleet files wait for its PR 3 |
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
| Unreadable key file, or layers not supplied | red test | "not measured", never "same" |
| Five skills reach the reference | red test in `tests/host-tools-reference.test.mjs` | every role has a cell for every host; removing one row fails |
| Browser column is complete | red test in `tests/browser-driver-mapping.test.mjs` | each of the nine capabilities names a VS Code tool or says "none" |
| Agent files | red test in `tests/agent-files.test.mjs` | every path they name exists; names are unique across both folders; under 40 lines; the approval rule is present |
| Consumer delivery | tests on a temporary consumer | files arrive at the same path; a consumer's own agent is untouched; an edited retired file is kept |
| Real use | manual check below | recorded by Louis with the VS Code version |

### 9.2 Manual check for Louis (about 15 minutes; needs a signed-in VS Code)

Steps 1 to 5 can be done today. Write down the VS Code version and what you saw for each.

1. Open this repo in VS Code, start a **Copilot** chat, and send: `Run node scripts/check-setup.mjs and show me its first section.` Do you see `audit route: public`, `azure` or `MISSING`?
2. Send the same in a **Claude** chat. Is the answer the same?
3. In Copilot, type `/audit-plan docs/plans/skills-on-vscode.md`. This costs one normal audit. Does it finish by itself? Does it ever say "timed out" or start a second time?
4. In Copilot, send: `Run this exactly in your terminal: SID=test1; echo "id is $SID"`. Do you get `id is test1`, or an error?
5. Create `.claude/agents/zz-test.md` containing the four lines `---`, `name: zz-test`, `description: test`, `---` and then the word `Hello`. Does `zz-test` appear in the agent list of a Copilot chat? Of a Claude chat? Delete the file afterwards.
6. After PR 5: pick **CES Coordinator** in each harness and ask "What is everyone working on?" It should run the fleet status command and show a table.

## 11. Execution clustering

- **Cluster A** — Phases 1-1 — fix-gate: yes
  - Coupling: the setup check, its doctor caller and the documents that name the file to use must agree.
- **Cluster B** — Phases 2-4 — fix-gate: yes
  - Coupling: README and the browser table point at the host-tools reference. Still three PRs.
- **Cluster C** — Phases 5-5 — fix-gate: final
  - Coupling: agent files, the sync map and retirement are one delivery contract.
- **Final gate**: one consolidated Gemini review over the union diff, after the last GPT round.
