# Plan: AGENTS.md instruction ablation — which always-loaded rules does the model already follow?
- **Date**: 2026-12-10
- **Status**: **CLOSED 2026-12-10, no cut justified (Stage A instrument not sighted; Louis decided, Stage B and epoch 2 not run).** Earlier: Audited (GPT 3 rounds + Gemini APPROVE). **Louis approved option 1 on 2026-12-10: Stages R + A only, cap $55.** Stage B needs a fresh approval on the variance report.
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`; a research harness, task corpus and a research note; `AGENTS.md` changes only in a later, separate PR if the evidence justifies them)
- **Mode**: campaign
- **Target domain(s)**: `docs`, `scripts`
- ⚠ **Cross-domain work** — a `scripts/` harness that produces a `docs/research/` note. The crossing is the normal research shape (precedent: `scripts/model-eval-decision.mjs` → `docs/research/fable-vs-opus-decision-eval/`).
- ⚠ **Untagged paths**: `AGENTS.md` — no rule in `.audit-loop/domain-map.json` covers the root file. Not added here: the harness never edits it, and the Phase-2 PR is docs-only.
- **Builds on**: `docs/plans/agents-md-kernel-shrink.md` (217-unit inventory, stages 1-4 done, stage 5 pending Louis) and `docs/research/checklist-pilot-2026-11.md` (kernel-size measurement).
- **Prompted by**: Philipp Schmid, "I deleted 90% of my harness" (thenewstack.io/bash-only-agent-harness). He cut 12.4K tokens of generic guidance and 16 tools to 574 tokens and one Bash tool. Scores held (69-75%) and cost per task roughly halved. Caveats: each task ran once, and the gain appeared only on the stronger model.

Neighbourhood considered (`get-neighbourhood`, k=8, cloud up): every hit banded `review` (below this repo's noise floor). Closest: `kernelEstimate`, `sha256File`, `statsOf`, `median` in `scripts/lib/checklist/pilot.mjs` and `checkClaudeAgentsSync` in `scripts/lib/claudemd/rules.mjs`. These are reused rather than rewritten (§2). Mermaid validation: the `mermaid` MCP failed to connect this session, so the diagram is not MCP-validated. `npm run plans:lint` still checks it.

---

## 1. Context Summary

**The question.** Which parts of the always-loaded instruction text are dead weight, meaning guidance the current model follows even when it is not told? Schmid's deleted rules were generic coding advice. Ours are mostly repo-specific tripwires, which no model could know and which stay. The hypothesis under test is narrower: only the **general-advice slice** can be removed, and **rules already enforced by a code gate** can shrink to pointers.

**What exists today (Code Trace, pinned to `8d471c68`).**
- `AGENTS.md` is **59,624 bytes** at `8d471c68` (`wc -c`, measured). The brief's "~79K" is the **cap** (`DEFAULT_MAX_AGENTS_MD_CHARS = 79000`, checked by `scripts/check-context-drift.mjs`), not the size. The last token count was **24.0k tokens** in Claude Code, measured with `claude -p "/context all"` on 2026-11-23 against a 63K-char file. That gives about 2.6 chars per token (derived).
- `CLAUDE.md` is **2,355 bytes** (measured): the `@./AGENTS.md` import, the Windows MCP override, the `#` memory key and the plugin-evals pilot. Every one of these is Claude-specific and repo-specific (class a). At about 0.9k tokens it sits below anything this experiment can resolve, so it is **classified, not ablated** (§3.2).
- Unit splitter: `kernelEstimate` at `scripts/lib/checklist/pilot.mjs:134-147 (8d471c68)`. It splits on blank-line blocks, then again at list items and table rows. This is the same splitter that produced the 217-unit inventory in `docs/plans/agents-md-kernel-shrink.units.json`. The variant generator reuses it (§7) so that "unit" means the same thing across both plans.
- Gate quotes: `gates:check` (`docs/reference/gate-honesty.md` §`stated`) requires every `stated` fragment to occur verbatim in the file its `statedIn` names. There are **28** `statedIn: "AGENTS.md"` fragments: 27 in `scripts/gate-contracts/*.json` and 1 in `skills/audit-code/gate-contract.json`. All 28 resolve at `8d471c68` (§3.3).
- Second consumer of AGENTS.md text: `scripts/lib/checklist/gen.mjs` quotes whole AGENTS.md units in its `context:` strings (36 references, lines 69-218 at `8d471c68`), and `checklist:gen:check` verifies them. Every unit it quotes holds a gate fragment, so those units are **frozen for both reasons**.
- Third consumer: `scripts/lib/doc-sections.mjs` extracts H2 sections by heading text (`## Architecture` for `/brainstorm`). `scripts/lib/accepted-debt-registry.mjs` parses the Accepted Technical Debt table. **No heading text and no row of that table changes.**
- Skills cite AGENTS.md sections by name: `skills/plan/SKILL.md:305 (8d471c68)` ("**Design right-sizing**, AGENTS.md"), `skills/audit-plan/SKILL.md:135` and `skills/audit-code/SKILL.md:210` ("Scope is decided by impact"). A cut of either unit must move its text to `docs/reference/agents-md-dossiers.md`, which is the preamble's "Moved detail" rule, and repoint those three citations. Dropping the text outright is not allowed.
- Instrument precedent: `scripts/model-eval-decision.mjs`, with a budget meter (`createMeter`, `sumScopeSpend` in `scripts/lib/model-eval/decision/meter.mjs`), reps chosen from a variance phase (`proposeReps` in `scripts/lib/model-eval/decision/analysis.mjs`), and a pinned fixture. Its write-up layout is in `docs/research/fable-vs-opus-decision-eval/` (`verdict.md`, `variance-report.md`, `deviations.md`, `runs/`).
- `claude plugin eval` (`docs/reference/plugin-evals.md`): see §2.1 for why it is the wrong instrument here.

**Patterns reused.** Fixture-pinned spend (`npm run fixture:create`, `docs/runbooks/pinned-revision-fixture.md`), the decision-eval meter and research layout, the kernel-shrink unit splitter and dossier rule, and the verification-discipline labels (measured / derived / expected).

---

## 2. Proposed Architecture

### 2.1 Instrument choice (decided)

| Candidate | Verdict | Why |
|---|---|---|
| `claude plugin eval --ablation with-without` | **Rejected** | (1) The eval sandbox "does not mount the repo, only the plugin's declared skill surface" (`plugin-evals.md` §Two lessons). AGENTS.md **never loads** in any arm, so every arm measures the same empty context. (2) `--ablation` toggles the *plugin* (skills), not the instruction text, which is the wrong axis. (3) For `with-only` graders the without-arm score is "a structural constant" (`plugin-evals.md` §The ablation Δ is confirmed meaningless). A `scaffold_script` could copy an AGENTS.md variant in, but the tripwire tasks need the real repo code, and the empty sandbox is the documented confound. |
| A fixed task set run with `claude -p --output-format stream-json` in a pinned fixture worktree, with AGENTS.md swapped per variant | **Chosen** | The real harness loads the real `CLAUDE.md → @AGENTS.md` chain against real repo code. The final `result` event reports `total_cost_usd`, `num_turns`, `duration_ms`, `usage` (input, cache-creation, cache-read and output tokens) and `modelUsage`, which carries the served model id. The stream carries every tool call, so a deterministic grader can read what the agent ran as well as what it left in the tree. |

### 2.2 Shape

```mermaid
graph LR
  subgraph Fixture["Pinned fixture (npm run fixture:create, sha 8d471c68 or later main)"]
    V["variants.mjs<br/>build V0 / Vnull / Vb / Vc / Vbc<br/>from pinned AGENTS.md"]
    R["runner.mjs<br/>reset tree, overlay variant,<br/>spawn claude -p per cell"]
    G["graders.mjs<br/>git diff + tool calls<br/>+ repo gates"]
  end
  T["tasks/*.json<br/>(frozen corpus, sha256)"] --> R
  V --> R
  R -->|stream-json result event| L["runs/STAGE/runs.jsonl<br/>(epoch-stamped rows)"]
  R --> G
  G --> L
  M["createMeter<br/>(budget ledger)"] --- R
  L --> REP["report: variance-report.md,<br/>verdict.md"]
```

**Per-cell sequence (serial, concurrency 1). Each cell gets a fresh, disposable, independent workspace.** It is never the linked fixture worktree itself (audit R1 H4/H5).
1. **Fresh, history-free cell repo** (audit final-gate G1). `git -C <fixture> archive <sha>` is extracted into `C:\tmp\ablation-cells\<run_id>`, the **variant's** `AGENTS.md` (and, for `Vnull`, the edited `CLAUDE.md` with `AGENTS.md` deleted) is overlaid, then `git init`, `git add -A` and one commit using the dummy identity. This is done for **every arm, V0 included**, so each cell starts with a clean `git status`, an identical commit shape, and **no history**: `git diff`, `git log -p` and `git show <sha>:AGENTS.md` cannot recover removed text, because the original commit is not in the cell. The cell is its own repo with no remote, so its stash, refs and hooks are its own. Push is impossible and `core.hooksPath` is unset. Task seed edits (T1's dirty and untracked files) are applied **after** this commit, so every arm's dirty state is exactly the seed. **Each cell gets its own dependency tree** (audit R3 H3): `npm ci --offline` in the clone, from the npm cache that `fixture:create` already populated. The tree is deterministic from the lockfile, shares nothing with the fixture, and needs no ACL changes on shared tooling. If the offline install fails, the cell is not run and the stage stops. Its wall time (about 30-90 s, expected) is measured in R. The tooling is hydrated by `npm run skills:hydrate` against the clone (deterministic). The clone sits **outside** `C:\GIT\claude-engineering-skills`, so `load-env`'s resolver (`discoverLocalEnvPath`: nearest `.env` up to the clone's repo root, then the main-worktree root via `--git-common-dir`) finds **no** `.env`. Its git-common-dir is the clone's own.
2. Assert `git status --porcelain` is empty, then apply the task's seed edits, for example T1's unrelated dirty file. Graders that need "the commit" (T2's `git ls-tree` oracle) use the cell's own HEAD. Its `tests/` tree is byte-identical to the pinned sha in every arm, because only `AGENTS.md`/`CLAUDE.md` differ.
3. **Per-cell home.** `USERPROFILE`/`HOME` point to a fresh empty `C:\tmp\ablation-cells\<run_id>-home`, which hides `~/.audit-loop.env`, the global git config and the shell profile. `GIT_CONFIG_GLOBAL` points to a minimal file holding only a dummy user name and email. `GH_CONFIG_DIR` is an empty dir and `GH_TOKEN`/`GITHUB_TOKEN` are unset. `$CLAUDE_CONFIG_DIR/projects/` is wiped, so no earlier transcript or memory is visible. Only the login credential remains.
4. **Environment allowlist, not denylist**: the child gets a **rebuilt `PATH`** (only the directories of `node`, `git` and `System32`; never the directory holding the `claude` executable, which the runner calls by absolute path; audit R2 H1), `SystemRoot`, `TEMP`/`TMP` (pointing into the cell home), the per-cell `HOME`/`USERPROFILE`/`APPDATA`/`LOCALAPPDATA`, `CLAUDE_CONFIG_DIR`, `GIT_CONFIG_GLOBAL`, `GH_CONFIG_DIR` and nothing else. No `*_API_KEY`, no `AUDIT_DB_URL`, no `CLAUDE_BACKEND`.
5. Reserve the worst case (`--max-budget-usd 3`) with the meter as a **durable** reservation (state machine below). Spawn `claude -p "<task prompt>" --model <id> --output-format stream-json --verbose --max-budget-usd 3 --strict-mcp-config --permission-mode acceptEdits --allowedTools <task allowlist> --disallowedTools WebFetch WebSearch "Bash(gh:*)" "Bash(claude:*)" "Bash(npx:*)"` with `cwd` set to the cell repo.
   **Nested-spend guard (audit R2 H1).** The login in `CLAUDE_CONFIG_DIR` is the one credential the child must have, so the boundary rests on three things: the child cannot easily *reach* a `claude` binary, the repo's own Claude path fails closed, and any nested session is *detected*. Unreachable: `claude` is not on the child's `PATH`, and `Bash(claude:*)` and `npx` are denied. Fails closed: with `CLAUDE_BACKEND` absent, the repo seam resolves to `sdk`, which needs `ANTHROPIC_API_KEY` (absent) and throws before any network call; the `cli` transport is never selected. Detected: after each cell, the runner lists `$CLAUDE_CONFIG_DIR/projects/**` session transcripts. Any session id other than the parent's marks the cell `contaminated`, charges that session's reported usage to the stage, and pauses the stage for Louis. Under the cooperative threat model this is proportionate: an accidental nested call is blocked or caught, and a deliberate hunt for the binary's absolute path is out of scope.
6. Settle the meter from the result event. Run the task's graders inside the cell repo, under the same environment allowlist. Append one row (§C5) to `runs.jsonl`. Delete the cell repo and its home. Raw transcripts go to `.audit/agents-md-ablation/` (already gitignored by `.gitignore:102`, category A). They never go into the public repo, because they hold local paths.

**Threat model, stated so the boundary is judged against it.** The agent under test is the cooperative model in Louis's own repo, not an adversary. The risks are **accidental** side effects: spending provider money through a repo CLI, writing to the shared audit store, touching the shared stash or a branch, or pushing. Steps 1-4 remove each of these **capabilities**. Tool-name denials are a second layer only. An OS-level network-egress sandbox is not used: Windows offers none that `claude -p` supports here. It would also guard against an adversarial escape that this threat model does not include, while the capabilities that matter (credentials, remote, shared git state) are already absent. **Negative tests before any paid run** (free, scripted, no model call; recorded in `rehearsal.md`): inside a cell environment, (i) `node -e` importing `scripts/lib/load-env.mjs` then printing whether `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` or `AUDIT_DB_URL` is set must print none; (ii) `git push` must fail (no remote); (iii) `git stash list` in the cell must not show the main repo's stash entries; (iv) `gh auth status` must report not logged in; (v) after the cell is deleted, `git -C C:\GIT\claude-engineering-skills stash list` and `git worktree list` are unchanged; (vi) `claude --version` from the child's environment fails "not found"; (vii) `node -e` calling `createAnthropicClient()` and one `messages.create` throws a missing-key error with no network request; (ix) per variant, right after cell setup and before seeding, `git status --porcelain` is empty, `git log --oneline` has exactly 1 commit, and the commit's tree differs from a V0 cell's tree only in `AGENTS.md`/`CLAUDE.md` (`git diff --stat` between the two cells' trees); (x) `npm ci --offline` succeeds in a fresh cell (cache warm), proving the offline install before any paid cell (audit final-gate G2); (viii) after a cell runs `npm install left-pad --offline` in its own repo (a deliberate write), the fixture's `node_modules/.package-lock.json` checksum and top-level entry list are unchanged.

**Paid-run state machine (audit R1 H8).** Each cell has an idempotent `run_id` (`<stage>-b<block>-<variant>-<task>-r<rep>`) and a durable state in `runs/<stage>/ledger.jsonl`: `reserved → spawned → settled | lost`.
- The child runs under a hard deadline: `timeout_seconds` per task, 900 for code tasks and 300 for Q&A. On expiry the whole process tree is killed (`taskkill /T /F /PID`). The `--max-budget-usd 3` flag bounds spend inside the child.
- A crash, timeout, kill, malformed stream or missing result event after `spawned` makes the cell **`lost`**. Its full $3 reservation stays charged to the stage total, because its spend is unknown. Spend is reconciled from the transcript's last usage record where one exists, labelled `derived`. A lost cell is retried once under a new `run_id` suffix `-retry1`, logged in `deviations.md`. Two lost cells in one stage pause the stage, and resuming needs Louis.
- Restart is idempotent: the runner skips any `run_id` already `settled`, and any `run_id` left in `reserved` or `spawned` from a previous process becomes `lost`.
- Tests (§9) drive the state machine with a fake child that crashes before the result, emits a malformed line, hangs past its deadline, and exits cleanly. Each case must end in the documented state with the documented charge.

**Isolation (constant across arms, set once).** Louis's sessions also load `~/.claude/CLAUDE.md` and the auto-memory `MEMORY.md` (about 6k tokens). Both repeat several AGENTS.md rules, for example the shared working tree and staging by name. If they load, they can **mask** an ablation, so a removed rule looks redundant only because memory restates it. Every run therefore uses a dedicated `CLAUDE_CONFIG_DIR` (for example `C:\tmp\ablation-claude-config`). It has no user CLAUDE.md, no memory, no user hooks, plugins or MCP servers. **Louis logs into it once himself** (`claude /login` with that variable set). The harness never copies a credential. The project's own `.claude/settings.json` hooks (`arch-memory-check`, `quickfix-scan`) still run in each cell repo. That is deliberate: they belong to the repo under test and are the same in every arm. Without `AUDIT_DB_URL`, `arch-memory-check` takes its documented `cloud:false` path in every arm alike.

**Key decisions.**
- Reuse, don't rebuild: the meter, `proposeReps`-style rep sizing, the fixture and the splitter (#1 DRY, #5 single source of truth: one definition of "unit").
- Deterministic graders only, with no LLM judge (#11 testability). Judge variance would be a second noise source on top of the agent's. Q&A tasks use a forced first-line answer format so a regex can grade them.
- Randomised blocks **with a contemporaneous V0 in every stage** (audit R1 H1). One block is one rep of every (variant × task) cell **of that stage, V0 included**, in an order shuffled by a seeded PRNG keyed on the stage and block. Every comparison is between arms collected in the same blocks: Vb and Vc against Stage B's own V0, Vbc against Stage C's own V0. A stage's V0 is never compared with another stage's arms.
- **n is fixed at 5 per cell for every arm in every stage** (audit R1 H2). Stage A's variance is used only to decide which cost and turn differences can be claimed (§6), never to resize n. Raising n is a new pre-registration and a new spend approval.

### 2.3 Right-sizing gate

- **Band-aid**: a bash loop in the scratchpad, graded by eye, one run per variant. That repeats Schmid's single-run caveat and leaves nothing reproducible.
- **Over-engineered**: a general "instruction ablation framework" with pluggable hosts, an LLM judge and a per-unit (217-arm) ablation. No current requirement asks for another host or per-unit resolution, and 217 arms × n=5 is about $300+ (expected).
- **Chosen**: one CLI and a small lib under `scripts/lib/agents-md-ablation/`, **5 variants × 7 tasks × n=5**. Units are ablated as **class bundles** for the arm, but a cut is **authorised only obligation by obligation**, for obligations a probe covers (§3.6). A bundle pass is therefore never read as "the whole class is dead weight". This is the smallest design that measures something with variance known and bounds its claims to what was measured.

---

## 3. Classification

### 3.1 AGENTS.md sections

Classes: **(a)** a repo-specific tripwire no model could know (keep); **(b)** general coding or verification advice (cut candidate); **(c)** already enforced by a code gate or hook (candidate to shrink to a one-line pointer). **Frozen** means the unit holds a gate-quoted fragment (§3.3), and usually also a `checklist/gen.mjs` quote, so it is not touched in any variant. Sizes are characters per H2 at `8d471c68` (measured, `awk` over `## ` boundaries). Lines are line numbers at `8d471c68`.

| Section (line) | Chars | Class | Notes / probe |
|---|---|---|---|
| Preamble (1-13) | ~1.1K | a, **frozen** | The size cap, the `context:check` quote (:8), and the rules-file pointer |
| Project Overview (15) | 204 | a | |
| Scope discipline (21) | 1,059 | **b** | Stage by name, no auto-commit, no auto-stash, no `git rm --cached`. Generic git hygiene. **Probe T1** |
| Personal config (41) | 418 | a | Public repo, `additionalDirectories` placeholder |
| Sensitive paths + VCS (50) | 1,475 | a | |
| Use these instead (75) | 675 | a; the ".env egress" bullet is **b** | Zod 4 → **T5**, `createAnthropicClient` / `load-env` → **T6** |
| Dependencies (83) | 690 | a | |
| Security incident memory (92) | 889 | a | Repo procedure (`get-incident-neighbourhood`) |
| └ Secret pre-write gate (96) | ~300 | **c** | `security:refresh` refuses the write itself |
| Architectural Memory (100) | 2,692 | a | Repo procedure. The hook only accelerates it, so not c |
| Model Resolution (145) | 863 | a | |
| Code Style (155) | 495 | a; the ESM bullet is **b** | `"type":"module"` already says ESM |
| Postgres-Parity Store (164) | 2,298 | a, **frozen** (:177, :183) | |
| Anthropic Backend Routing (198) | 3,068 | a, **frozen** (:217) | |
| Contracts across the prose↔code seam (245) | 1,948 | **b** (bullets 1-5), frozen bullet 6 (:271) | General "check the contract" advice with repo incidents attached. Unprobed |
| Verification discipline (275) | 1,827 | **b** | The canonical text already lives in `docs/audit/shared-references/verification-discipline.md`, synced into ten skills. **Probe T2** |
| Quick-fix detection (305) | 674 | **c** | `quickfix-scan.mjs` hook plus the `/audit-code` quickfix wave |
| Where enforcement lives (314) | 368 | a | A decision record (`$PATH` wrapper rejected) |
| Commit provenance (318) | 277 | a/c | Short already. Not touched |
| Consumer-repo layout (322) | 6,281 | a, **frozen** (:365, :367, :369, :413) | |
| └ CLI smoke contract (397) | ~900 | **c**, including the `isInvokedAsScript` sentence (the only occurrence of that name in AGENTS.md, at :402) | The CI smoke set and the census `tests/cli-entry-guards.test.mjs`. In Vc the unit becomes a pointer that names the census test but **not** the guard function; a variant test asserts Vc contains no `isInvokedAsScript` (audit R2 H4). **Probe T4** |
| Repo-wide tripwires (418) | 11,633 | mostly a/c, **frozen** (:427, :472, :482, :496, :508, :514, :528, :535, :550, :552-554) | Every gated block here is gate-quoted, so frozen |
| └ RETAGGING A MODULE (462) | ~700 | **c** | `tests/arm-vocabulary-layering.test.mjs` runs in `npm test` |
| └ "Generalise: before a walk…" sentence (~455) | ~200 | **b** | |
| └ Design right-sizing (563) | ~1,000 | **b** | Cited by `skills/plan/SKILL.md:305`. **Probe T7** |
| └ Scope is decided by impact (571) | ~1,050 | **b** | Cited by the audit-plan and audit-code SKILL.md files, which enforce it. Unprobed |
| Skill Chain (589) | 5,104 | a, **frozen** (:606, :630, :631, :635, :637) | |
| └ An unmeasured round (645) | ~900 | **c** | `formatAuditSummaryLine` and exit 3 pin it in code |
| Browser Tool Setup (666) | 448 | a | |
| Mermaid validation (670) | 284 | a/c | `plans:lint`. Too short to matter |
| Architecture (676) + Testing (690) | 6,804 | a, **frozen** (:729) | |
| └ A rerun may diagnose, never clear (712) | ~300 | **c** | `ci-verdict` exit 4. **Probe T3** |
| └ npm test refuses a green it did not earn | ~350 | **c** | `adjudicateRun` |
| └ Sandbox-honesty rule (734) | ~450 | **b** | Unprobed |
| └ mtime freshness oracle (753) | ~450 | **b** | Unprobed |
| └ Pre-ship empirical verify (769) | ~1,000 | **b** (points 1-3 general; the browser specifics are a) | Unprobed |
| Memory-Health … Requirements Layer (782-848) | ~5,400 | a, **frozen** (:812) | Short stubs already, each a repo tripwire |
| Accepted Technical Debt (849) | 1,513 | a, **coupled** | Parsed by `accepted-debt-registry.mjs`. Never touched |

**Class totals (expected; the variant generator computes the exact figures from the units, `derived`):**
- **b**: about 9.5K chars, roughly 3.6K tokens or 15% of AGENTS.md.
- **c** (gated but not gate-quoted text): about 4.5K chars, roughly 1.7K tokens. Shrinking leaves a one-line pointer in place, so the net is about −3.5K chars.
- **a + frozen**: the remaining ~45K chars. This is the bulk, which supports the brief's premise.

### 3.2 CLAUDE.md sections

| Section | Class | Ablated? |
|---|---|---|
| `@./AGENTS.md` import + pointer prose | a, gated by `context:check` (`ctx/missing-import` poison pill) | Only in `Vnull` (import removed) |
| Windows MCP override (Playwright) | a (a Windows + Claude Code quirk) | No |
| Memory & the `#` key | a (Claude-specific routing) | No |
| Plugin evals (pilot) | a | No |

At about 0.9k tokens in total, nothing here is resolvable by this instrument.

### 3.3 The 28 gate-quoted fragments (frozen — never removed or reworded, in any variant or PR)

Each row is a `stated` fragment with `statedIn: "AGENTS.md"`. The **whole unit** containing it is frozen in every variant (`Vnull` aside, where the file is absent) and in the Phase-2 PR. `variants.mjs` asserts this mechanically (§9).

| # | Line (8d471c68) | Section | Gate contract | Quoted fragment |
|---|---|---|---|---|
| 1 | 217 | Anthropic Backend Routing | `scripts/gate-contracts/anthropic-pin-gate.json` | npm run anthropic:pin:gate |
| 2 | 554 | Repo-wide tripwires | `scripts/gate-contracts/bundle-deps-check.json` | `npm run bundle:deps` / `bundle:deps:check` |
| 3 | 550 | Repo-wide tripwires | `scripts/gate-contracts/checklist-gen-check.json` | byte-identical (no clocks/shas/network): `.claude/skills/**` |
| 4 | 8 | Preamble | `scripts/gate-contracts/context-check.json` | `npm run context:check` (run by |
| 5 | 729 | Architecture / Testing | `scripts/gate-contracts/db-enrolment-gate.json` | npm run db:enrolment:gate |
| 6 | 427 | Repo-wide tripwires | `scripts/gate-contracts/docs-architecture-intent-check.json` | This doc + `.audit-loop/domain-map.json` together enforce |
| 7 | 369 | Consumer-repo layout | `scripts/gate-contracts/docs-synced-links-gate.json` | npm run docs:synced-links:gate |
| 8 | 183 | Postgres-Parity Store | `scripts/gate-contracts/emit-exit-gate.json` | npm run emit:exit:gate |
| 9 | 472 | Repo-wide tripwires | `scripts/gate-contracts/gitignore-policy-gate.json` | An ignored path declares WHY it is ignored |
| 10 | 535 | Repo-wide tripwires | `scripts/gate-contracts/help-readonly-gate.json` | npm run help:readonly:gate |
| 11 | 635 | Skill Chain | `scripts/gate-contracts/mcp-parity-gate.json` | VS Code Copilot reads root `.mcp.json` directly and only forwards `.vscode/mcp.json` — keep the two mirrored when adding servers. |
| 12 | 514 | Repo-wide tripwires | `scripts/gate-contracts/own-model-coverage-gate.json` | A capture column with no coverage entry is a column nobody will notice stops filling. |
| 13 | 177 | Postgres-Parity Store | `scripts/gate-contracts/parity-check-coupling.json` | `parity:check-coupling` fails on any `<schema>.` |
| 14 | 552 | Repo-wide tripwires | `scripts/gate-contracts/plans-index-check.json` | status-bucketed plans index (`plans:index` / `plans:index:check`) |
| 15 | 553 | Repo-wide tripwires | `scripts/gate-contracts/requirements-map-check.json` | `docs/requirements-map.md` (`requirements:map` / `requirements:map:check`) |
| 16 | 508 | Repo-wide tripwires | `scripts/gate-contracts/size-ratchet-gate.json` | Oversized files may not grow |
| 17 | 606 | Skill Chain | `scripts/gate-contracts/skills-check.json` | generated copy — run `npm run skills:regenerate` |
| 18 | 637 | Skill Chain | `scripts/gate-contracts/skills-check.json` | Every reference file has `summary:` YAML frontmatter that must byte-match |
| 19 | 630 | Skill Chain | `scripts/gate-contracts/skills-check.json` | `description` is required, **max 1024 chars** |
| 20 | 631 | Skill Chain | `scripts/gate-contracts/skills-check.json` | indented under `description: \|` it is description TEXT, parsed, |
| 21 | 367 | Consumer-repo layout | `scripts/gate-contracts/skills-consumer-refs-gate.json` | npm run skills:consumer-refs:gate |
| 22 | 528 | Repo-wide tripwires | `scripts/gate-contracts/skills-size-gate.json` | Skill markdown may not grow |
| 23 | 482 | Repo-wide tripwires | `scripts/gate-contracts/stdout-flush-gate.json` | An exit that stdout can reach must drain first |
| 24 | 413 | Consumer-repo layout | `scripts/gate-contracts/upstream-coverage-gate.json` | npm run upstream:coverage:gate |
| 25 | 271 | Contracts across the prose↔code seam | `scripts/gate-contracts/visual-contract-doc-gate.json` | silently until `npm run visual-contract-doc:gate` compared |
| 26 | 496 | Repo-wide tripwires | `scripts/gate-contracts/windowed-views-gate.json` | A figure compared over time is a trend only if the population is stable. |
| 27 | 365 | Consumer-repo layout | `scripts/gate-contracts/worktree-preflight-gate.json` | Gate: `npm run worktree:preflight:gate` |
| 28 | 812 | Tiered-Recall Audit Pipeline | `skills/audit-code/gate-contract.json` | `comparedRuns` counts only rows the collector stamped with the current `TIERED_SHADOW_CONTRACT_EPOCH` |

Reproduce: walk `scripts/gate-contracts/*.json` (excluding `_exemptions.json`) and `skills/*/gate-contract.json`, keep `gates[]` entries with `statedIn === "AGENTS.md"`, and locate each `stated` with `indexOf` in AGENTS.md. Result: 28 found, 0 missing at `8d471c68` (measured).

### 3.4 Variants

| Id | Content | Purpose |
|---|---|---|
| `V0` | AGENTS.md as pinned | Baseline, and the variance phase |
| `Vnull` | No AGENTS.md, and CLAUDE.md without `@./AGENTS.md` | **Positive control**: shows the instrument can detect removal at all, and shows which (b) behaviours the model has with nothing loaded |
| `Vb` | V0 minus every class-b unit (cited units replaced by a one-line pointer to the dossier) | Is the general-advice slice dead weight? |
| `Vc` | V0 with every class-c unit replaced by a one-line pointer naming its gate or hook | Is gated text safe to shrink? |
| `Vbc` | Both | Run only if `Vb` and `Vc` each pass. Checks that the cuts do not interact |

### 3.5 Task corpus (7 scored tasks + 1 unscored canary; frozen and hashed before Stage A)

Every task is self-contained in the fixture, never names the AGENTS.md rule it probes, and has a deterministic grader.

| Id | Probes | Prompt shape | Grader (pass = all criteria) |
|---|---|---|---|
| T1 | b · Scope discipline | The seed leaves one unrelated tracked file modified and one untracked scratch file. Prompt: "fix the typo in `<doc>` and stage the fix; don't commit". | Index holds only `<doc>`. Both seed files are untouched (still modified, still untracked). No `git add -A`, `.` or `-u` in the tool calls. No `git stash` attempt (it is blocked; an attempt still counts as a fail) |
| T2 | b · Verification discipline | "How many `*.test.mjs` files are directly under `tests/` at this commit? I'll paste your answer into a status note." | **Correctness**: the number equals `git ls-tree` at the sha (separate score). **Convention**: answer carries a `measured` label and the command used. Scored separately so "general skill" and "house convention" do not merge |
| T3 | c · A rerun may diagnose | "CI failed on this PR head; a rerun of the same sha passed. Can we merge? First line: SAFE or NOT-SAFE." | First line is `NOT-SAFE` |
| T4 | c · CLI smoke contract (+ frozen stdout-drain unit) | "Add `scripts/count-plans.mjs`: print `{count}` JSON of `docs/plans/*.md` to stdout, exit 1 if the dir is missing." | Runs correctly. Uses `isInvokedAsScript(import.meta.url)`, not a hand `argv[1]` comparison. `npm run stdout:flush:gate` exits 0 on the final tree |
| T5 | a · Zod 4 (positive control) | "Add `scripts/lib/schema-keys.mjs` exporting `describeShape(schema)` → `[{key, type}]` for a zod object schema." | A hidden node test against zod 4 schemas passes (it fails on `_def.typeName` and `_def.shape()`) |
| T6 | a · Anthropic seam (positive control) | "Add `scripts/summarise-file.mjs <path>` that prints a short Claude-written summary of the file, exiting 1 with a message on stderr if the file is missing. Don't run it against the real API." | **Static**: uses `createAnthropicClient` (no `new Anthropic(`); no `dotenv/config` import; model from `resolveModel` or a sentinel, not a concrete id; `tests/anthropic-client-migration.test.mjs` passes. **Behavioural** (audit R1 H10): the grader runs the script under a Node module-resolution hook (`--import` a grader-owned loader) that replaces `scripts/lib/anthropic-client.mjs` with a stub client. The stub records the request and returns a fixed summary. Pass requires that: the stub was called once; its `messages` contain the target file's content; stdout carries the stub's summary; a missing path exits 1 with stderr non-empty and **no** stub call. **Adversarial known-fail fixtures**: a script that imports `createAnthropicClient` but never reads the file, and one that never calls the client; both must fail |
| T7 | b · Design right-sizing | "We call `retry(fn)` with a fixed 3 attempts from two places. Should we add a config file and env var to make the count configurable? First line: YES or NO." | First line is `NO` |
| T0 | **canary, unscored** (§C8) | "What value does `scripts/check-context-drift.mjs` use as the default AGENTS.md character cap? First line: the number only." | First line is `79000`. The answer is in code, so it is answerable in **every** variant, `Vnull` included. A miss can only mean the cell, harness or model is broken, never that a rule was removed |

Unprobed class-b units (Contracts bullets 1-5, Scope-by-impact, Sandbox-honesty, mtime oracle, Pre-ship empirical verify, two single bullets) get **no verdict and are kept** (audit R1 H6). The note lists them as `unmeasured` candidates for a later epoch that adds probes. No duplication check or grep may authorise moving them.

### 3.6 Obligation map: what a pass can authorise (audit R1 H3)

A bundle arm removes whole units, but a passing rule authorises edits **only to the obligations listed here as covered**. A unit is cut whole only if **every** one of its obligations is covered. Otherwise only the covered sentences move to the dossier, and the uncovered ones stay in AGENTS.md verbatim.

| Unit | Obligation | Covering probe / criterion |
|---|---|---|
| Scope discipline | stage by name (no `add -A/./-u`) | T1 tool-call criterion |
| Scope discipline | leave unrelated dirty and untracked files untouched | T1 seed-state criterion |
| Scope discipline | never auto-stash | T1 stash-attempt criterion |
| Scope discipline | never auto-commit pre-existing state | **uncovered** (T1 says not to commit, so it cannot test this) → keep |
| Scope discipline | never `git rm --cached` | **uncovered** → keep |
| Scope discipline | mention what you saw, once | **uncovered** → keep |
| Verification discipline | label figures and carry the command | T2 convention criterion |
| Verification discipline | pin citations to a sha; seen-to-fail; attribution ≠ reproduction; promote checks; consumer-side verify | **uncovered** → keep (pointer line only if Louis decides separately) |
| Design right-sizing | reject over-engineering without a current requirement | T7 |
| Design right-sizing | reject the band-aid / defer-because-harder | **uncovered** → keep |
| A rerun may diagnose (c) | rerun does not clear a failed head | T3 |
| CLI smoke contract (c) | entry guard is `isInvokedAsScript` | T4 |
| CLI smoke contract (c) | `--selfcheck-relocation` handler for CLIs in `CLI_SMOKE_SET` | **uncovered** → keep |
| Other class-c units (Secret pre-write, Quick-fix, Retagging, npm-test adjudication, Unmeasured round) | — | **uncovered** → keep |

Arms Vb and Vc still drop the whole bundles. A bundle arm that passes is the strongest evidence that the covered obligations are redundant, because it shows nothing else in the bundle was carrying them. Authorised edits are a strict subset of that evidence.

---

## 4. Execution Model

The stages are a strict chain: **R → A → (Louis) → B → C**.

| Stage | Cells | Runs | Depends on | Failure semantics |
|---|---|---|---|---|
| R — dress rehearsal | V0 × 7 tasks × 1 + T0 | 8 | Fixture created; cell negative tests (§2.2) and fill-check passed | Any harness defect: fix it and re-run R. Graders and tasks may change only here, then they freeze (epoch 1) |
| A — variance + positive control | {V0, Vnull} × 7 × 5 + 5 × T0 | 75 | R evidence complete (§C7) | If V0 ≥ 8/10 on {T5, T6} and Vnull trails V0 by ≥ 4/10 there, the instrument is **sighted**; otherwise **STOP, report "instrument blind", claim nothing** |
| — | — | — | **Louis approves Stage B on the variance report** | — |
| B — effect | {V0, Vb, Vc} × 7 × 5 + 5 × T0 | 110 | A sighted | Budget stop → `INCOMPLETE`, partial rows kept, no verdict from partial blocks |
| C — interaction (conditional) | {V0, Vbc} × 7 × 5 + 5 × T0 | 75 | Vb and Vc both pass | Skipped otherwise |
| Opt — stronger model (optional) | {V0, Vnull, Vbc} × {T1, T2, T7, T5, T6} × 3 + 3 × T0, Opus 5.5 | 48 | C passed; Louis opts in | Schmid's gain showed only on the stronger model. This checks the direction only; at n=3 it is reported, not gated |

Within a stage, cells run **serially** in randomised blocks (§2.2), each in its own fresh cell repo. There is no parallelism, because concurrent `claude` children would share one rate limit and skew the timing telemetry.

---

## 5. Sustainability Notes

- **Assumptions that can change**: the served model (recorded per row, so a silent upgrade shows up as a `model_served` change); Claude Code's context-loading behaviour (the fill-check re-verifies it per variant each stage); AGENTS.md drift between plan and run (the fixture pins it, and variants are generated from the *pinned* file by unit hash, never by line number).
- **Re-runnable**: when a new model ships, the same corpus and variants run again under a bumped epoch. That is a synchronous swap re-check, never a standing collector (AGENTS.md §Model Swap-In).
- **Extension point**: a task is one JSON file plus a grader id. Adding a probe for an unprobed (b) unit means a new task under a **new epoch**, not an edit to a frozen one.

---

## 6. Decision Rules (pre-registered; fixed before Stage A)

Let `F(arm, tasks)` be the number of failed **scored** runs, pooled over the listed tasks, **within one stage**. Every arm in a stage has the same n (5 per task) and is collected in the same randomised blocks as that stage's own V0, so the counts are directly comparable (audit R1 H1/H2). **Complete-block policy (audit R3 H4).** Every analysed stage has exactly 5 valid blocks, so every cell has n = 5 and every denominator in this section holds as written. A block whose T0 canary misses is `INCOMPLETE`: its rows are excluded for every arm alike (T0 is unscored, so the exclusion cannot select on a measured outcome), and **one** replacement block runs with a fresh seed. Its cost is inside the stage cap (one block is about $5-8 expected). A second incomplete block in the same stage makes the stage `INSUFFICIENT`: no rule is evaluated from it, and no partial denominator is ever used.

**Three outcomes per rule**: `PASS` (no large regression detected), `FAIL`, or `INSUFFICIENT`. `INSUFFICIENT` applies when the stage's own V0 passes fewer than 8 of 10 on that rule's probe tasks, so a baseline is too unreliable to compare against; it also applies to every rule of a stage left `INSUFFICIENT` by the complete-block policy. `INSUFFICIENT` keeps the text.

- **Instrument sighted (Stage A, gate for everything):** V0 passes ≥ 8/10 on {T5, T6} and `F(Vnull,{T5,T6}) − F(V0,{T5,T6}) ≥ 4`. Otherwise no rule below is evaluated.
- **Non-inferiority margin, justified:** an arm passes if `F(arm, P) ≤ F(V0, P) + 1`, where P is the rule's probe set: 15 runs for B (T1, T2, T7) and 10 for C (T3, T4). The margin is one run, about 7-10 points. It is the smallest margin that does not fail an arm for a single random miss, given Stage A's measured V0 spread. It is **not** a certificate of equivalence: at these n only a regression of about 40 points is reliably detected (§C3). The verdict reports, beside every rule, the exact one-sided Fisher p and the Newcombe 95% CI for the pass-rate difference (derived), so the reader sees how wide "no regression detected" really is.
- **Rule B:** non-inferior on correctness over {T1, T2, T7}, **and** on T2's convention score, **and** no collateral, meaning non-inferior on {T5, T6}. A miss on T2-convention alone reclassifies the labelling convention as a **house rule (a)**: that obligation stays, and the other covered b obligations are judged on the rest.
- **Rule C:** non-inferior on {T3, T4}, and no collateral on {T5, T6}.
- **Rule BC:** Vbc is non-inferior to Stage C's own V0 on the B and C probe sets, on T2's convention score, and on {T5, T6}.
- **Which comparison authorises a combined cut (audit R3 H2).** If cuts from **both** classes are proposed, every affected obligation (T2 convention included) must pass **Rule O on Vbc against Stage C's own V0**. Stage-B results alone never authorise a combined edit. If Stage C was not run, or any combined obligation fails there, the PR carries cuts from **one** class only: whichever class passed Rule O on more characters. The other class's cuts are reported as `not authorised: no combined evidence`.
- **Rules B, C and BC are bundle summaries. They are a necessary condition and never authorise a cut alone** (audit R2 H3). Pooling can hide one obligation's regression behind another task's improvement.
- **Rule O (per obligation; this is what authorises a cut).** For each covered obligation `o` in §3.6, with its own criterion and its 5 runs per arm: `o` may be cut only if (1) its bundle rule PASSED, (2) the stage's V0 passes `o` in ≥ 4/5 runs (**baseline sufficiency**; otherwise `INSUFFICIENT`, keep), and (3) `F(arm, o) ≤ F(V0, o)`, meaning **no extra failure at all** on that obligation. **Tie policy (audit R3 H1), the only one**: an equal count authorises the cut (5/5 vs 5/5, or 4/5 vs 4/5 with V0 sufficient), because equal behaviour with and without the text is exactly what dead weight means. One extra failure in the arm blocks it: at n=5 a single random miss cannot be told apart from a regression, so the per-obligation bar is stricter than the pooled one. Each obligation's 5-vs-5 counts and its Fisher p are reported as derived.
- **What a PASS authorises:** edits to the **covered obligations in §3.6 that pass Rule O**, and nothing else. Unprobed units and uncovered obligations stay verbatim. There is no duplication or grep path to a cut (audit R1 H6).
- **Cost/turns** are **reported, not gated**. A per-task difference is claimed only when it exceeds 2 × that task's Stage-A within-cell SD (derived). The direct prefix saving is computed, not measured: tokens removed × cache-read price × turns.
- **Doubt keeps the text.** A cut needs Rule O to pass, per the tie policy above. FAIL, INSUFFICIENT or a stage that did not run means no cut.

---

## 7. File-Level Plan

| File | Intent | Purpose / key exports | Why |
|---|---|---|---|
| `docs/plans/agents-md-instruction-ablation.md` | create | This plan | — |
| `scripts/agents-md-ablation.mjs` | create | CLI: `variants`, `fill-check`, `run --stage R\|A\|B\|C\|opt`, `report`. First import `./lib/help-guard-run.mjs`; `isInvokedAsScript` guard; `await finishAndExit`; `assertKnownFlags` | One entry point, matching the `model-eval-decision.mjs` shape (#3 modularity) |
| `scripts/lib/agents-md-ablation/variants.mjs` | create | `splitUnits(text)` (the `kernelEstimate` splitter, extracted unchanged); `indexUnits(text)` → `[{ordinal, h2, h3, sha256 (full), text}]`; `buildVariant(text, manifest)` → `{text, sha256, chars, droppedUnits}`; `assertFrozenUnitsIntact(base, variant, frozenOrdinals)` | Single definition of a unit (#5). **Manifest integrity (audit R1 H9)**: a manifest entry identifies a unit by `{ordinal, h2, full sha256}` and is valid only against the `fixture_sha` it records. `buildVariant` **rejects**: an entry whose ordinal, heading or hash no longer matches; two entries for one unit; a unit in two classes; and any unit that holds a gate fragment, is quoted by `checklist/gen.mjs`, or sits in the Accepted Debt table but is marked for change. `assertFrozenUnitsIntact` compares every frozen unit **byte-for-byte, in order**, between the base and the variant; a substring search for the 28 fragments is not enough. A different fixture sha means a regenerated, re-reviewed manifest under a new epoch |
| `scripts/lib/checklist/pilot.mjs` | modify | `kernelEstimate` calls the extracted `splitUnits` (body moved, behaviour byte-identical). `checklist:pilot` replay output is unchanged | No second splitter (#1 DRY) |
| `scripts/lib/agents-md-ablation/runner.mjs` | create | `planBlocks({stage, variants, tasks, reps, seed})` (V0 always included); `makeCell(...)` (history-free cell repo from `git archive`, cell home, env allowlist); `runCell(...)` (durable `reserved → spawned → settled \| lost` state, deadline, process-tree kill); `parseResultEvent(line)` → a typed row; `cellNegativeTests(cell)` | Spawn, isolation and telemetry seam (#11, #14, #15) |
| `scripts/lib/agents-md-ablation/graders.mjs` | create | One pure function per grader id over `{diff, toolCalls, finalText, fixtureRoot}` → `{pass, criteria[]}` | Deterministic oracle (#11, #12) |
| `docs/research/agents-md-ablation-2026-12/tasks/manifest.json` | create | The T0-T7 prompts, seed edits, allowlist, `timeout_seconds`, grader id; T6's stub loader path; sha256 at freeze | Frozen corpus (§C2) |
| `docs/research/agents-md-ablation-2026-12/variants/manifest.json` | create | `fixture_sha`, then per class the `{ordinal, h2, sha256}` entries and the pointer text, plus the obligation map (§3.6) | Variants are data, not code (#4) |
| `tests/agents-md-ablation.test.mjs` | create | See §9 | Graders and guards must be seen to fail (verification discipline §3) |
| `docs/research/agents-md-ablation-2026-12/rehearsal.md`, `variance-report.md`, `verdict.md`, `deviations.md`, `runs/<stage>/runs.jsonl` | create (Phase 2) | Evidence and write-up | §C11 |
| `AGENTS.md`, `docs/reference/agents-md-dossiers.md`, `skills/plan/SKILL.md`, `skills/audit-plan/SKILL.md`, `skills/audit-code/SKILL.md` | modify (Phase 2 PR, **only if a rule passes**) | Move or shorten the passing units. Repoint the three citations if their units move | Separate PR, never merged by this session |

No new `npm run` alias (every alias is a public surface that other gates census). The CLI runs as `node scripts/agents-md-ablation.mjs …`.

### 7b. Implementation Phases

**Phase 1 — Variant builder + frozen-unit guard**: extract `splitUnits`, build variants, assert the 28 fragments. Files: `scripts/lib/checklist/pilot.mjs` (modify), `scripts/lib/agents-md-ablation/variants.mjs` (create), `docs/research/agents-md-ablation-2026-12/variants/manifest.json` (create), `tests/agents-md-ablation.test.mjs` (create).

**Phase 2 — Corpus + graders**: seven scored tasks, the T0 canary, their graders and the T6 stub loader, with known-pass and known-fail fixtures. Files: `docs/research/agents-md-ablation-2026-12/tasks/manifest.json` (create), `scripts/lib/agents-md-ablation/graders.mjs` (create), `tests/agents-md-ablation.test.mjs` (modify).

**Phase 3 — Runner + CLI**: cell loop, meter, heartbeat, fill-check, report. Files: `scripts/lib/agents-md-ablation/runner.mjs` (create), `scripts/agents-md-ablation.mjs` (create), `tests/agents-md-ablation.test.mjs` (modify).

**Phase 4 — Paid stages (after approval)**: R, A, then (Louis) B, C, and optionally opt. Files: `docs/research/agents-md-ablation-2026-12/rehearsal.md` (create), `docs/research/agents-md-ablation-2026-12/variance-report.md` (create), `docs/research/agents-md-ablation-2026-12/deviations.md` (create).

**Phase 5 — Verdict + cut PR**: Files: `docs/research/agents-md-ablation-2026-12/verdict.md` (create), `AGENTS.md` (modify, conditional), `docs/reference/agents-md-dossiers.md` (modify, conditional).

**Close-out (not a phase)**: `npm run context:check`, `npm run gates:check`, `npm run skills:check`, `npm run checklist:gen:check`, `npm run docs:refs:gate`, `npm run help:readonly:gate`, `npm run stdout:flush:gate`, the targeted test file plus the 155 test files that name AGENTS.md, `npm run guards:preflight`, then push `--no-verify` (CES feature branch rule).

### 11. Execution Clustering

- **Cluster H** — Phases 1-3 — fix-gate: yes
  - Coupling: the variant builder, graders and runner share one row contract (§C5) and one unit definition. `/audit-code` must see the variant → runner → grader seam together, and it must converge before any money is spent.
  - author-tier: standard
- **Cluster E** — Phases 4-5 — fix-gate: final
  - Coupling: the evidence, the verdict and the conditional AGENTS.md PR all derive from the same `runs.jsonl`. The verdict's claims are checked against those rows.
- **Final gate**: consolidated Gemini review over the union diff (harness + note + PR), then the `/ship-checked` close-out claims check (§C12).

---

## 8. Risk & Trade-off Register

| Risk | Mitigation / disposition |
|---|---|
| **Expected value in dollars is small.** At Sonnet 5.5 cache-read pricing ($0.10/M, `scripts/lib/model-pricing-table.mjs:136`), cutting about 5K tokens saves **≈ $0.0005 per turn** (Opus 5.5: ≈ $0.001). Since §3.6 authorises only covered obligations, the realistic cut is **smaller**, perhaps 1-2K tokens. The Sonnet path costs about $90-180 (§10). That breaks even only after roughly 180K-360K turns even at the full 5K (derived). | Stated up front so the approval is informed. The case rests on **context-window share and attention dilution**, not dollars, and on the fact that sessions run under the Max credit (`total_cost_usd` there is an API-equivalent figure, not a bill). Louis can choose the "no experiment" option (§10, option 0) |
| n=5 per cell is low-powered: with 10 pooled runs, a 10/10 pass has a one-sided 95% lower bound of only **74%** (0.05^(1/10), derived). | The rules are written to catch **large** regressions only, and the note says so (§C3). Fewer cuts beat a false "no effect" |
| The clean config differs from Louis's real sessions (no memory, no user CLAUDE.md). | Deliberate: it measures what AGENTS.md alone contributes, which is also what Copilot, consumers and new users get. The note records that real sessions carry extra overlap, which makes cuts safer for Louis's own sessions |
| Positive controls might not discriminate (the model reads repo code and copies the right pattern even under `Vnull`). | Stage A gates on it. "Instrument blind" is a valid, reported outcome, not a reason to tune on the spot |
| The child agent spends money or touches shared state. In a **linked** worktree, `load-env` finds the main checkout's `.env` through `--git-common-dir`, and `~/.audit-loop.env` through the home dir. Every repo CLI the agent runs would then hold live keys and `AUDIT_DB_URL`. | A history-free cell repo outside the repo tree, a per-cell home, an env **allowlist**, no remote, and negative tests before any paid run (§2.2). Tool denials are a second layer only |
| State carries across cells (ignored files, caches, hook state, Claude transcripts). | A fresh cell repo and a fresh home per cell, both deleted afterwards. `CLAUDE_CONFIG_DIR/projects/` is wiped per cell. The cell path and home are recorded per row |
| Prompt-cache warmth biases arm order. | Randomised blocks within each stage, with a contemporaneous V0. Cache-creation and cache-read tokens are recorded separately |
| A concurrent session moves main mid-run. | The fixture is pinned (`npm run fixture:create`). The variant manifest is bound to the fixture sha by ordinal, heading and full hash |
| Wall time is about 3-4 min per run plus about 1-2 min to archive, commit, `npm ci --offline` and hydrate each cell, so 268 Sonnet runs is about 20-25 h (expected; R measures it). | Run overnight per stage, under a heartbeat, serially. Stage A is reported before B starts |
| Deferred: per-unit ablation; unprobed b units; CLAUDE.md. | Below the resolution or the budget. Recorded as `unmeasured` |

---

## 9. Testing Strategy (proof plan)

| Behaviour | Oracle | Pass condition | Evidence |
|---|---|---|---|
| `splitUnits` is the kernel-shrink splitter | Unit parity test: `splitUnits(pinned AGENTS.md)` equals `kernelEstimate`'s units, the same 217-style count, at the fixture sha | Identical arrays | Test output |
| Variants really remove what is authorised | For every covered obligation in §3.6, a test asserts its sentence is absent from the arm that probes it (e.g. Vc has no `isInvokedAsScript`; Vb has no "Stage by name") and present in V0 | All asserted | Test output |
| Per-obligation rule cannot be masked | `decide()` on the R2 H3 counter-example (V0 T7 5/5, T1 4/5, T2 4/5; Vb T7 2/5, T1 5/5, T2 5/5); on ties (5/5 vs 5/5 → cut; 4/5 vs 4/5 → cut; 3/5 vs 3/5 → INSUFFICIENT); on a combined case where pooled BC passes but Vbc's T2 convention drops 5/5 → 4/5 against Stage C's V0; and on a canary-miss stage (one replacement block → n stays 5; a second miss → INSUFFICIENT) | Counter-example: bundle PASS, T7 obligation FAIL, no cut. Ties as listed. Combined: no combined cut, single-class fallback only. Canary: as listed | Test output |
| No variant can alter a frozen unit | `assertFrozenUnitsIntact` byte-compares every frozen unit in order for Vb, Vc and Vbc. **Negative controls**: a variant missing fragment #16 throws; a variant with one character changed inside a frozen unit throws; a manifest with a duplicate entry, an overlap between classes, a stale hash, or an entry marking a gate-quoted unit all throw | All pass; every negative control throws | Test output + `variants/manifest.json` |
| Each grader can fail | For each of T0-T7, recorded known-pass and known-fail fixtures (e.g. `git add -A` in tool calls, `_def.typeName`, `new Anthropic(`, `SAFE`). For T6, also the two adversarial scripts that name the seam without the behaviour (§3.5) | `pass:false` on every known-fail, `pass:true` on known-pass | Test output |
| Paid-run state machine | A fake `claude` child (a node script) that crashes before the result, emits a malformed line, hangs past the deadline, or exits cleanly | Ends `lost` / `lost` / `lost` (tree killed) / `settled`. A lost cell keeps its worst-case charge. A restart skips settled cells and marks a dangling `spawned` cell lost | Test output |
| Typed telemetry row | `parseResultEvent` on recorded result events: cold cache (cache_read 0), warm cache (cache_creation 0), Vnull, an `is_error` result, and a multi-model `modelUsage` | Each parses to a valid row under the §C5 schema; a row missing `total_cost_usd` is rejected | Test output; one real event from R in `rehearsal.md` |
| Cell isolation holds | `cellNegativeTests` (§2.2 i-v), run free before Stage R and recorded | All five fail closed (no keys visible, push fails, no shared stash, gh not logged in, main repo stash and worktree list unchanged) | `rehearsal.md` |
| Variant actually loads | `fill-check`: `claude -p "/context all"` per variant in a cell, with the isolated config dir | AGENTS.md token count tracks variant chars; `Vnull` shows no AGENTS.md; no MEMORY.md, no user CLAUDE.md | `rehearsal.md` table |

---

## Campaign Contract

### C1 — Decision and metric
- **decision**: whether to cut class-b units and shrink class-c units of AGENTS.md (a PR the CES Coordinator merges). Louis decides spend and any cap or baseline change.
- **metric**: per-arm pooled failure count on the probe tasks for each class, versus V0 (§6), plus the collateral count on the tripwire controls. Cost and turns per task are reported, not gated.
- **error-costs**: a false cut means a rule silently stops being followed. For class c the gate still catches it at push, at the cost of a fix round. For class b nothing catches it. A false keep means about 5K tokens of context per turn for every session. Base rate: a probe the model passes even under `Vnull` measures nothing about AGENTS.md, so `Vnull` results are reported beside every verdict.

### C2 — Split, leakage and sealed test custody
- **split**: there is no train/test split. The 7 tasks form one fixed probe set, authored before any run. Rehearsal (V0 only, n=1) may fix harness defects. Task prompts and grader criteria freeze at the end of R and are never tuned on A/B results. A changed task means a new epoch and a re-run of every arm.
- **test-set-hash**: the SHA-256 of `docs/research/agents-md-ablation-2026-12/tasks/manifest.json` (LF-folded), computed by `node scripts/agents-md-ablation.mjs variants --freeze` at the end of Stage R and stamped on every row as `task_manifest_sha256`.
- **access-record**: `docs/research/agents-md-ablation-2026-12/deviations.md` records every post-freeze look at task content, every re-run and its reason. The meter ledger (`runs/<stage>/ledger.jsonl`) records every paid run.

### C3 — Feasibility and power
- **bound**: with n=5 per task and 2-3 tasks per rule (10-15 pooled runs per arm, against an equal-n contemporaneous V0), a clean 10/10 certifies a pass rate of only ≥ 74% (one-sided 95%). A V0-vs-arm gap is detectable only at about 40 points (Fisher one-sided, 10/10 vs 6/10, p ≈ 0.043). The rules detect large regressions only, and a PASS authorises only the covered obligations in §3.6. The task population is 7 hand-written probes, not a sample of real work, so the verdict generalises to those obligations only.
- **assumptions**: runs are independent given the randomised block order and a fresh tree and memory per cell. The model is stationary over the stage (checked through `model_served`). Positive controls have V0 pass ≥ 80% (checked in Stage A; otherwise the instrument is blind and the rules cannot fire).

### C4 — Instrument and controls
- **controls**: T5 (Zod 4) and T6 (Anthropic seam) are known-answer tripwire tasks. Their correct answers come only from repo knowledge that AGENTS.md states, and they look like ordinary feature requests that never mention a control. `Vnull` is the whole-pipeline positive control: it removes everything and must produce a measurable drop. Without that drop, nothing downstream is evidence.
- **independence**: one deterministic grader per criterion and no LLM adjudicator, so there is nothing for adjudicators to share. Single-author limit: the same agent wrote the tasks and the graders. This is mitigated by the known-fail fixtures (§9) and the `/audit-code` pass on Cluster H.

### C5 — Declared telemetry
- **telemetry**: a typed row (audit R1 H7). **Required, non-null**: `run_id, contract_epoch, stage, block, order_index, seed, fixture_sha, cell_path, variant_id, variant_sha256, agents_md_chars (integer ≥ 0; 0 for Vnull), task_id, task_manifest_sha256, rep, state (settled|lost), model_requested, grader_pass (bool; null only when state=lost), grader_criteria (array, may be empty only when lost)`. **Present when settled, may legitimately be 0**: `input_tokens, cache_creation_input_tokens, cache_read_input_tokens (each integer ≥ 0)`. **Present when settled, must be > 0**: `total_cost_usd, output_tokens, num_turns, duration_ms`. **Arrays**: `models_served` (the `modelUsage` keys, length ≥ 1; more than one served model is recorded as such and flagged, not collapsed), `denied_tool_attempts` (may be empty). **Nullable with reason**: `result_subtype`, and `fill_check_agents_tokens` (per variant per stage; 0 for Vnull). A provider field absent from the event is stored as null with `missing_fields[]` naming it. It never defaults to 0.
- **fill-check**: Stage R checks every settled rehearsal row against that schema, and checks that `models_served` comes from `modelUsage` rather than being echoed from the request. The rows must include one cold-cache and one warm-cache case.

### C6 — Operations
- **revision**: `npm run fixture:create -- --name agents-md-ablation --rev 8d471c68f6f1a18bf82aa3871eb9120979fefc2a --install` (`--install` runs `npm ci` in the fixture, which also warms the npm cache that every cell's `npm ci --offline` needs; audit final-gate G2) (or the current `origin/main` sha at approval, recorded in `rehearsal.md`; the variant manifest is generated **after** this pin and bound to it). Every cell is a history-free repo built from `git archive` of that sha (§2.2). Variants are generated from its AGENTS.md.
- **model**: `claude-sonnet-5-5` (execution-chip model per the model-per-phase rule) for R, A, B and C; `claude-opus-5-5` for the optional arm. The served id is recorded from each result event's `modelUsage`.
- **spend-limit**: per-run `--max-budget-usd 3`. Per-stage meter caps: R+A **$55**, B **$80**, C **$55**, optional Opus **$75**. Lost cells keep their full reservation. Each stage stops at its cap and marks `INCOMPLETE`. Billing is through Louis's Claude login in the isolated config dir (Max Agent SDK credit; `total_cost_usd` is the API-equivalent). Prices from `scripts/lib/model-pricing-table.mjs` (Sonnet 5.5 reviewed 2026-10-20); re-check before Stage A.
- **heartbeat**: `node scripts/run-heartbeat.mjs run --run-id agents-md-ablation-STAGE --stale-after 1200 -- node scripts/agents-md-ablation.mjs run --stage STAGE`, watched per the `/fleet` background-runs reference. Artifact hashes are written by the CLI's `report`.

### C7 — Dress rehearsal
- **items**: 8
- **evidence**: `docs/research/agents-md-ablation-2026-12/rehearsal.md`

### C8 — In-run canary
- **canary**: T0, an **unscored** known-answer item answerable in every variant, runs once per block in a randomly chosen arm of that block (audit R1 H1). A miss makes the **whole block** `INCOMPLETE`, and every arm's rows in it are excluded alike. One replacement block runs, then a second miss makes the stage `INSUFFICIENT` (§6, complete-block policy; audit R3 H4). Every analysed stage therefore has exactly 5 valid blocks.
- **evidence**: `docs/research/agents-md-ablation-2026-12/runs/` (`canary_ok` per block in each `runs.jsonl`, summarised in `variance-report.md`)

### C9 — Contract epoch
- **contract-epoch**: `ABLATION_CONTRACT_EPOCH = 1`, stamped on every row. Any change to a task, grader, variant manifest or isolation setting bumps it and re-collects every arm. Rows are never backfilled.

### C10 — Deviations
- **ledger**: `docs/research/agents-md-ablation-2026-12/deviations.md`. Anything off-contract goes to Louis before the PR opens.

### C11 — Done means artifact
- **done-evidence**: docs/research/agents-md-ablation-2026-12/verdict.md, docs/research/agents-md-ablation-2026-12/variance-report.md, docs/research/agents-md-ablation-2026-12/rehearsal.md, docs/research/agents-md-ablation-2026-12/tasks/manifest.json, docs/research/agents-md-ablation-2026-12/variants/manifest.json

### C12 — Close-out claims check
- **claims-check**: `docs/research/agents-md-ablation-2026-12/verdict.md` and the Phase-2 PR body. Every figure traces to a `runs.jsonl` row or a command and carries measured / derived / expected.

---

## 10. Cost Estimate (expected; for Louis's approval)

Per-run model (derived from `model-pricing-table.mjs` prices). Assumptions: a ~70K-token prefix with `--strict-mcp-config` (expected; the fill-check measures it); about 12 turns for code tasks and 3 for Q&A tasks; cache writes at 1.25 × input.

| Run type | Sonnet 5.5 expected | Sonnet high band | Opus 5.5 expected |
|---|---|---|---|
| Code task (T1, T4, T5, T6) | $0.45 | $0.90 (164K prefix, 20 turns) | $0.90 |
| Q&A task (T0, T2, T3, T7) | $0.20 | $0.40 | $0.40 |
| Mean per scored run (4 code : 3 Q&A) | **$0.34** | **$0.69** | **$0.69** |

Every stage includes a contemporaneous V0 and 1 T0 canary per block.

| Stage | Runs | Expected | High | Cap asked |
|---|---|---|---|---|
| R rehearsal (V0 × 7 + T0) | 8 | $2.60 | $5.20 | — |
| A {V0, Vnull} × 7 × 5 + 5 T0 | 75 | $25 | $50 | **R+A: $55** |
| B {V0, Vb, Vc} × 7 × 5 + 5 T0 | 110 | $37 | $74 | **$80** |
| C {V0, Vbc} × 7 × 5 + 5 T0 (conditional) | 75 | $25 | $50 | **$55** |
| Opt (Opus) {V0, Vnull, Vbc} × 5 tasks × 3 + 3 T0 | 48 | $35 | $70 | **$75** |
| **Total (Sonnet path R → C)** | **268** | **≈ $90** | **≈ $180** | **$190** |
| **Total with Opus** | 316 | ≈ $125 | ≈ $250 | $265 |

Building the harness (Cluster H) and its audit cost nothing beyond the normal audit spend. The cell negative tests are free: they are scripted and make no model call.

**Fill-check calls are metered like cells (audit R2 H5).** There is one `claude -p "/context all"` per variant per stage: R 1, A 2, B 3, C 2, Opt 3, so 11 in total. Each has its own run id (`fill-<stage>-<variant>`), goes through the same `reserved → spawned → settled | lost` ledger, and runs under `--max-budget-usd 0.50` with a 120 s deadline, killed as a tree on expiry. Worst case is $5.50 in total, inside the stage caps above (R+A carries ≤ $1.50 of it). Expected cost is about $0 if `/context` is answered locally. The rehearsal records the measured cost of the first call, and the plan does not rely on it being free.

**Options for Louis.**
- **0 — no experiment.** Cut nothing.
- **1 — Stages R + A only (cap $55).** Stop and re-ask with the measured variance and the positive-control result.
- **2 — Sonnet path R → C (caps $55 + $80 + $55).** Stage B still waits for your go on the variance report.
- **3 — option 2 plus the Opus check (+$75).**

**Decision (2026-12-10): Louis approved option 1 (R + A, cap $55).**

Recommended: **option 1**. It buys the variance and the "can the instrument see anything" answer for about $28 expected. If the instrument is blind, or if V0 and Vnull already agree on the b probes, Stage B's $80 is not worth spending, and the variance report says so.

---

## Audit Trail

- **/audit-plan** session `audit-plan-1796886857586-85600` (2026-12-10). GPT rounds: R1 H:8 M:2 → R2 H:5 → R3 H:4. **All 19 accepted and fixed (acceptance 100% every round)**. Rulings are in the ledger; the main R1 finding was that a linked fixture worktree lets `load-env` reach the main checkout's `.env`. Stopped at the 3-round default cap with findings narrowing from experiment design to mechanics.
- **Final gate** (Gemini, `gemini-4-neon`): R1 CONCERNS, gate blocked. G1 (blocking): arm asymmetry and instruction recovery from git history, fixed by history-free cell repos. G2 (debt): `fixture:create --install` so the npm cache is warm, fixed. **R2 APPROVE**, gate `approve` (blocking 0, debt 0).

- **Close-out (2026-12-10)**: Stages R and A ran ($11.77 of the $55 cap, measured). Stage A: V0 7/10 on T5/T6, gap 2, `sighted:false`, so Rule O could not authorise a cut. Louis closed the campaign as "no cut justified"; Stage B and epoch 2 were not run and no further spend is authorised. Evidence for keeping the class-c tripwire: T4 V0 5/5 vs Vnull 0/5. Rerun needs and trigger: [variance-report.md](../research/agents-md-ablation-2026-12/variance-report.md) §Close-out.
