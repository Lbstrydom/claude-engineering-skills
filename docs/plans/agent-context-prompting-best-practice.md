# Plan: Agent-context prompting best practice + lean always-loaded context
- **Date**: 2026-12-06
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`). Mostly docs: `AGENTS.md`, rules twins, `skills/**` markdown. One small code change: a byte-budget check in `context:check`.
- **Target domain(s)**: `claudemd-management`, `install`, `brainstorm`, `skills-content`
- ⚠ **Cross-domain work**: the context check (`install`/`claudemd-management`), the brainstorm policy reader (`brainstorm`) and skill prose (`skills-content`). The crossings are deliberate: each reader moves in the same commit as the text it reads.
- ⚠ **Untagged paths**: `AGENTS.md`, `.claude/rules/*.md`. These are repo-root instruction files, which no domain owns. No rule is needed.
- **Builds on**: `docs/plans/agents-md-kernel-shrink.md` (stages 1-4 done; stage 5 still Louis's call) and `docs/plans/path-scoped-context.md` (the rules-twin pattern).

Neighbourhood considered: `get-neighbourhood` for the one new symbol (a kernel byte-budget check) returned 8 candidates, all in the `review` band. The closest are `checkPair`, `runDriftCheck` and `readContextConfig`. The new check therefore goes next to `checkAgentsSize` in the same file, not in a new module.

---

## 0. Research summary (Phase 1 deliverable)

Sources were read 2026-12-06 through Exa. Each one is tagged **[vendor]** (a provider's own docs), **[paper]** or **[practitioner]**.

### 0.1 What current guidance says

| # | Finding | Source |
|---|---|---|
| R1 | Write instructions as plain directives and give the reason. The guide's own example rewrites "NEVER use ellipses" as the reason plus the rule, because "Claude can generalize from the explanation". | [vendor] Anthropic, *Prompting best practices* §Add context |
| R2 | Newer models follow the system prompt more closely, so prompts that used aggressive language to stop older models under-triggering now **over-trigger**. "Where you might have said 'CRITICAL: You MUST use this tool when…', you can use more normal prompting." | [vendor] same page, §Tool usage |
| R3 | Tell the model what to do rather than what not to do. | [vendor] same page, §Control the format |
| R4 | **Fable 5.2 treats an instruction containing "never" as absolute.** If you want the model to keep responsibility for an action, write "ask for approval before deleting files", not "never delete files". Cautions also pile up across memory, notes and instruction files, so delete the ones whose reason no longer holds and rewrite absolute rules with their scope and reason. | [vendor] *Prompting Claude Fable 5.2* §Keep caution from piling up, §Review prompts designed for earlier models |
| R5 | Sonnet 5 / 5.5 follow instructions literally and do not generalise from one item to the next. State the scope of a rule explicitly. | [vendor] *Prompting Claude Sonnet 5*, *Sonnet 5.5* |
| R6 | CLAUDE.md: aim for under 200 lines per file, because "longer files consume more context and reduce adherence". `@imports` **do not** reduce context cost. Path-scoped `.claude/rules` load only when a matching file is touched. Block-level HTML comments are **stripped** before injection. `/doctor prompt-audit` flags instructions written for older models. | [vendor] code.claude.com *Memory*; *Best practices* §Keep CLAUDE.md short |
| R7 | "If Claude keeps ignoring a line that is in CLAUDE.md, adding IMPORTANT probably won't fix it." Either the file is too long or the rule belongs in a hook. | [vendor] code.claude.com *Best practices* |
| R8 | Path-scoped rules and nested CLAUDE.md files load into the message history, so **compaction summarises them away**. A rule that must survive compaction belongs in an unscoped file. | [vendor] code.claude.com *Context window* |
| R9 | Skills: the description listing always loads. Each entry is capped at 1,536 chars, and the whole listing has a budget of about 1% of the context window. **A loaded SKILL.md stays in context across turns**, so every line is a recurring cost. Keep SKILL.md under 500 lines and keep references one level deep. | [vendor] code.claude.com *Skills*; platform *Skill authoring best practices* |
| R10 | **Codex reads AGENTS.md up to `project_doc_max_bytes`, which defaults to 32 KiB, and truncates the rest silently.** Devin includes 16 KiB per file. Copilot code review: about 1,000 lines per instruction file is the practical limit, and "very long instruction files may result in some instructions being overlooked". | [vendor] Codex *AGENTS.md* docs + `codex-rs/core/src/agents_md.rs`; [practitioner] specmatter.com; GitHub Docs *Customize code review* |
| R11 | AGENTS.md spec: free Markdown, no schema. The nearest file wins, and nested files are the scaling mechanism. | [vendor] agents.md |
| R12 | Context files that carry **unnecessary requirements** lower task success and raise cost by about 20%, and agents follow what is written. Human-written files beat LLM-generated ones but should "describe only minimal requirements". | [paper] Gloaguen et al., *Evaluating AGENTS.md*, arXiv 2602.11988 |
| R13 | Instruction count matters: IFScale reaches 68% at 500 instructions, and degradation is uniform across all instructions rather than hitting the newest ones. | [paper] IFScale (via HumanLayer, Modern Web Labs) |
| R14 | Counter-evidence: a factorial study (1,650 Claude Code sessions) found **no detectable effect** of file size (25-500 lines) or instruction position on adherence for a single trivial rule. The strongest measured effect was within-session drift. | [paper] McMillan, arXiv 2605.10039 |
| R15 | A compressed docs **index** that is always in context (8 KB) beat on-demand skills (100% vs 53-79%). The agent reads the files the index points to. With passive context there is no decision point. | [practitioner/vendor eval] Vercel, *AGENTS.md outperforms skills* |

**Reading of the evidence.** Size alone is weakly evidenced for Claude (R14 vs R6/R13). **Truncation is a hard effect** for other hosts (R10). Emphasis and absolutes now cost something on the current models (R2, R4). The cheapest wins with real effect, in order:
1. make sure every host actually *receives* the safety rules;
2. replace shouting and absolute "never" with a plain rule, its scope and its reason;
3. keep an always-loaded **index** with pointers (R15), with detail moved to deterministic loaders (path-scoped rules, R6) rather than model-chosen ones.

### 0.2 What CES already does well

- A size cap with a sprawl gate (`context:check`, 79K chars), and a written test for each line ("would an agent that never opens the linked doc still avoid the mistake?"). This is the tripwire-vs-dossier split that R6/R12 recommend.
- Path-scoped rules with Copilot twins, verified live (2026-11-23), plus the measured caveat that `@import` inside a rule loads at session start.
- Skills use progressive disclosure: a SKILL.md, `references/` one level deep, and `summary:` rows byte-checked against the index.
- Enforcement lives in code and gates rather than prose emphasis (`Where enforcement lives`). This matches R7: rules that cannot have exceptions are gates.
- Most rules carry their **measurement/reason**, which is R1's recommendation.
- The memory index → `index-*.md` sub-index pattern, which is the same shape as R15's index.

### 0.3 What CES is missing (beyond gaps 1-3)

| # | Gap | Measured (2026-12-06, `e61fec2c`) |
|---|---|---|
| M1 | **Codex truncation drops the safety rules.** AGENTS.md is 60,318 bytes, and Codex's default budget ends at **line 491 of 870**. Everything after that is invisible to Codex: Architectural Memory (MANDATORY), Security incident memory, Scope discipline (stage by name), Personal config (public repo), Sensitive paths, Do NOT (credentials to external APIs). Devin's 16 KiB ends at line 247. | `node -e` byte-offset probe, §9 |
| M2 | **SKILL.md bodies are 3-5x their own target.** 9 of 18 exceed the 12,000-char limit: ship-checked 57,483; persona-test 44,576; cycle 42,075; audit-code 40,222; plan 33,609; click-test 31,732. Per R9 the body stays in context for the rest of the session once loaded. The ratchet stops growth but does not drive shrinkage. | `wc -c skills/*/SKILL.md` |
| M3 | **Absolute "never" where a scoped rule is meant.** 94 AGENTS.md lines contain "never". Per R4, Fable 5.2 reads each one as absolute. Many have a better positive form ("use X") and are not absolutes at all. | `grep -ci '\bnever\b' AGENTS.md` |
| M4 | **Editor-only instructions are always loaded.** The AGENTS.md preamble (about 1.7K chars: how to edit AGENTS.md, gate-quote warning, cap) matters only to a session editing AGENTS.md. That is exactly what a path-scoped rule with `paths: AGENTS.md` loads on. | lines 8-24 |
| M5 | No periodic prompt audit. R6's `/doctor prompt-audit` / `claude-api prompt-audit` exists and CES never runs it. Its findings for this repo are folded into §7 (P3/P4). | — |

Full prompt-audit report (subagent, read-only): see §12.

---

## 1. Context Summary

**Code Trace** (pinned `e61fec2c`):
- Size oracle: `agentsMdCharCount` and `DEFAULT_MAX_AGENTS_MD_CHARS` in `scripts/lib/claudemd/context-size.mjs`, with `ConfigSchema` (strict, keys `allowlist`, `maxClaudeMdLines`, `maxAgentsMdChars`, `maxAgentsMdLines`). Consumed by `checkAgentsSize` at `scripts/check-context-drift.mjs:240 (e61fec2c)`, which `runDriftCheck` calls at `:362`. `check-context-drift.mjs` ships to consumers, so the new check runs there too.
- Heading readers that a rename breaks:
  - `POLICY_SECTIONS` at `scripts/lib/brainstorm/policy-context.mjs:44 (e61fec2c)` reads `## Do NOT` and `## Dependencies (CRITICAL — check versions before flagging issues)` by exact text. A rename reports through `missingSections` and does not crash.
  - `ARCH_SECTION_HEADING` at `scripts/lib/doc-sections.mjs:17`.
  - The accepted-debt parser `scripts/lib/accepted-debt-registry.mjs` reads `## Accepted Technical Debt`.
- Gate quotes: 28 `statedIn: AGENTS.md` fragments, listed with their current line in §12.1. They are matched by substring, so **moving** a unit is safe; **rewording** one requires updating its contract in the same commit.
- Twin rule files: `.claude/rules/*.md` ≡ `.github/instructions/*.instructions.md`, enforced by `tests/path-scoped-instructions-twins.test.mjs`.
- Checklist anchors: `scripts/lib/checklist/gen.mjs` quotes AGENTS.md sentences. `scripts/lib/checklist/pilot.mjs` is **hash-frozen**, and `tests/checklist-gen-pilot.test.mjs` pins exactly 5 `unanchored` entries.
- Skill markdown: `skills:check` checks frontmatter and `summary:` byte-match. `.skill-size-baseline.json` is drift-only, so a shrink fails until re-baselined (`--update-baseline`). The canonical shared refs in `docs/audit/shared-references/` are copied by `sync-shared-audit-refs.mjs`.

**Patterns reused**: the stub + verbatim dossier move (`agents-md-dossiers.md`, same H2), rules twins, `--update-baseline` for shrinks.

## 2. Proposed Architecture

```mermaid
graph LR
  K["AGENTS.md kernel, before the kernel-end marker, at most 32 KiB"] --> T["AGENTS.md tail: subsystem stubs and pointers"]
  CC["context check: kernel byte budget"] -->|reads marker offset| K
  R1["rules: agents-md-editing, paths AGENTS.md"] -.->|loads on edit| K
  R2["rules: sensitive-paths, azure, anthropic-backend"] -.->|loads on matching file| T
  T -->|verbatim moves| D["docs/reference/agents-md-dossiers.md"]
  S["skills SKILL.md + references"] -->|regenerate| G[".claude/skills generated copy"]
```

**Decisions**
1. **Kernel first, marked, budget-checked** (#5 single source of truth, #19 observability). Reorder AGENTS.md so that every safety tripwire (the list in P2) sits before `<!-- agents-md:kernel-end -->`. `context:check` fails when that marker's byte offset is greater than `maxKernelBytes` (default 30720: the Codex 32 KiB default minus 2 KiB headroom). Without a marker the check only gives advice, and only when the file exceeds the budget. That keeps consumers unbroken while still telling them where Codex will cut.
   - Claude Code strips block-level HTML comments (R6), so the marker costs nothing there.
   - Reordering is safe for gate quotes (substring match) and heading readers (they look sections up by heading, not position).
2. **Plain rule + scope + reason** replaces shouting and bare absolutes (R1-R5). The keep list stays firm, stated plainly with its reason: credentials/egress, destructive git (`git add -A`, stash, `rm --cached`), the public-repo personal-path rule, `--no-verify` outside the CES feature-branch carve-out, approval boundaries, and assertion contracts where a model breaking them makes a gate lie (e.g. `/plan` §10 "never reference CSS class names").
3. **Editor-only text moves to a path-scoped rule** (M4). `.claude/rules/agents-md-editing.md` plus its Copilot twin, with `paths: AGENTS.md, CLAUDE.md, docs/reference/agents-md-dossiers.md`, holds the AGENTS.md editing preamble verbatim. A one-line stub stays in AGENTS.md and keeps gate fragment #4 (`npm run context:check` (run by…)). Codex and Cursor get a cue line, as `path-scoped-context.md` does.
4. **Subsystem detail moves to deterministic loaders, not model-chosen ones** (R15 vs R9). Three more rules twins take the non-gate-quoted detail of §Sensitive paths + VCS, §Azure AI Foundry and §Anthropic Backend Routing (the candidates the 2026-11-23 hand-over left unscheduled). The resident tripwire line of each stays in the kernel.
   - Trade-off R8: compaction summarises path-scoped text away. That is acceptable only for detail that is needed while the file is open. Rules needed while writing new call sites anywhere stay resident (e.g. `createAnthropicClient()`, never `new Anthropic()`).
5. **Skill bodies: tone pass now, size later.** Shrinking 9 SKILL.md bodies is 9 separate reviewable moves. This PR does the tone pass and re-baselines the shrinks it produces. The size work is a follow-up (§8 Deferred).

**Right-sizing**
- **Band-aid extreme**: raise Codex's `project_doc_max_bytes` in the README and leave the file as it is. This does not reach Devin or Copilot code review, and it puts the burden on every consumer.
- **Over-engineered extreme**: a per-host budget table with simulated truncation per agent, and a generated "kernel" file.
- **Chosen**: one marker plus one byte budget with the Codex default, because the current requirement is that safety rules reach Codex, the smallest known budget (Devin's 16 KiB is per file and noted as advice). No per-host table.

## 6. Sustainability Notes
- **Assumption**: Codex's default stays 32 KiB. It is a config key (`maxKernelBytes`), so a change is a one-line edit.
- New tripwires default into the kernel. The marker makes "where does this go" a visible decision at edit time.
- The tone rules (§7 P3) are recorded in the new rule file. Future edits to AGENTS.md see them when the file is opened.

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — Kernel byte budget in context:check.** Add `DEFAULT_MAX_KERNEL_BYTES = 30720` (the 32 KiB Codex default minus 2 KiB headroom, because Codex adds a global `~/.codex` AGENTS.md and the separator to the same budget; it is the file's own budget, and the check cannot see a host's other instruction files), `KERNEL_END_MARKER = '<!-- agents-md:kernel-end -->'` and `kernelByteOffset(text)` (UTF-8 bytes before the marker, or `null`) to the size oracle, plus optional `maxKernelBytes` and `kernelHeadings` in `ConfigSchema`. In the gate, add `checkAgentsKernel`:
- `kernelHeadings` (optional config list of H2 headings, set by CES to its safety list in `.claude-context-allowlist.json`): every listed heading must start before the marker. A missing marker, or a listed heading after it, gives `ctx/agents-md-kernel-missing-heading` (`warn`). Without this a repo could pass by deleting the marker or by putting the marker above the safety rules. Consumers that set no list get the offset check only.
- marker present and offset greater than budget → `ctx/agents-md-kernel-over-budget`, severity `warn`. This follows the existing `checkAgentsSize` severity semantics and fails `--strict`, the mode `check` runs.
- marker absent, no `kernelHeadings` configured, and file bytes greater than budget → an advisory note naming the line where a 32 KiB reader stops. It never affects exit.
- **Files**: `scripts/lib/claudemd/context-size.mjs` (modify), `scripts/check-context-drift.mjs` (modify), `tests/check-context-drift.test.mjs` (modify), `tests/context-size.test.mjs` (modify), `.claude-context-allowlist.json` (modify: CES `kernelHeadings`), `scripts/gate-contracts/context-check.json` (modify: add the kernel clause to the existing contract if its `stated` fragment changes; otherwise untouched).

**Phase 2 — AGENTS.md: kernel reorder + editor preamble to a rule.**
- **Reorder** so that the kernel (before the marker) holds:
  - the 3-line header;
  - Project Overview and Skill Chain (short form);
  - Scope discipline;
  - Personal config;
  - Sensitive paths + VCS (tripwire lines);
  - Do NOT / credentials;
  - Architectural Memory (rule + bands);
  - Security incident memory;
  - Consumer-repo layout "Upstream-owned — never patch the synced copy";
  - Testing: pre-push fail-closed, full suite in Actions, spend-bearing runs pin;
  - Postgres store invariants;
  - Anthropic backend gotchas (pin, `max_tokens` unenforced);
  - Model Resolution;
  - Code Style;
  - the Dependencies table.

  Subsystem stubs follow the marker. Section **text** is unchanged in this phase (pure move) so the diff is reviewable. Moves are by whole H2 (`git diff --color-moved` shows them as moves).
- **Editor rule**: move the editor-only preamble paragraphs (size cap, "test for a line", 28-gate-quote warning, "Moved detail", path-specific tripwires note) verbatim into `.claude/rules/agents-md-editing.md` plus its twin. Leave a one-line stub carrying gate fragment #4.
- **Files**: `AGENTS.md` (modify), `.claude/rules/agents-md-editing.md` (create), `.github/instructions/agents-md-editing.instructions.md` (create), `docs/reference/agents-md-dossiers.md` (modify: pointer entry for the preamble move), `tests/checklist-gen-pilot.test.mjs` (modify only if `unanchored` changes; each new entry named, per the 2026-11-23 precedent).

**Phase 3 — AGENTS.md tone pass.** Same commit as any contract update it forces.
- **The 4 all-caps headlines** (`THE CORPUS IS THE REPO…`, `RETAGGING A MODULE…`, `AN UNMEASURED ROUND MUST NOT…`, `A BACKEND MUST NOT ACCEPT…`) become sentence-case bold leads, with the measurement kept. Gate-quoted #9 (`WHY`) and #23 stay byte-identical.
- **Headings**: `## Dependencies (CRITICAL — …)` becomes `## Dependencies (check versions before flagging issues)`, and `## Do NOT` becomes `## Use these instead`. The bullets are rewritten as "use Y (not X), because …". `POLICY_SECTIONS` becomes a list of alias groups (new heading first, old heading second), so a consumer that has synced the reader but not yet the new AGENTS.md still resolves `## Do NOT` and `## Dependencies (CRITICAL — …)`, and one on the new text resolves the new headings. The comment in `sensitive-egress-gate.mjs` is updated in the same commit, and a test covers both spellings.
- **The 94 "never" lines**, each classified as one of:
  - (a) **keep**: a true absolute on the keep list; keep it, plainly, with its reason;
  - (b) **positive**: lead with the action and keep "not X" as a clause;
  - (c) **scoped**: rewrite as "ask before…" or "only when…";
  - (d) **gate-quoted**: untouched.

  The classification table goes in the PR body. Budget: net chars per H2 ≤ 0 (no growth).
- **Files**: `AGENTS.md` (modify), `scripts/lib/brainstorm/policy-context.mjs` (modify), `.claude-context-allowlist.json` (modify: the `kernelHeadings` entries follow the renamed headings in the same commit; `context:check --strict` is run after Phase 3), `scripts/lib/sensitive-egress-gate.mjs` (modify, comment only), `tests/` naming `POLICY_SECTIONS` (modify as found by grep), `scripts/gate-contracts/*.json` (modify only for a reworded fragment).

**Phase 4 — Skills and shared-reference tone pass.** In `skills/**` and `docs/audit/shared-references/*.md`, rewrite each `Do NOT` (20), `MUST` (13), `NEVER` (10) and `CRITICAL` (4) as a plain imperative plus its reason. Apply the same keep list and (a)-(d) classes. Prompt-audit findings in these files (§12) are applied where they fall in the same classes. Then run `node scripts/sync-shared-audit-refs.mjs` first, then `npm run skills:regenerate`, and `--update-baseline` for the shrunk files; `summary:` rows must stay byte-matched.
- **Files**: `skills/*/SKILL.md` (modify, about 12 files), `skills/*/references/*.md` (modify), `docs/audit/shared-references/*.md` (modify), `.claude/skills/**` (regenerated), `.skill-size-baseline.json` (modify).

**Phase 5 — Subsystem rules twins (narrowed to Azure during implementation, see the Implementation log).** Reachability rules: only a unit that is **not** a tripwire and **not** gate-quoted moves, each moved unit is listed in the PR body (source heading → rule file), the rule `paths:` cover every directory the section's text addresses (e.g. `scripts/**/*anthropic*`, `tests/*anthropic*`), and the kernel stub of each section says in one line which file holds the rest. Codex/Cursor, which do not load rules, are reached through the stub plus the verbatim copy in `agents-md-dossiers.md`. The live canary covers each new rule, not only the editing rule. Move the non-gate-quoted detail of §Sensitive paths + VCS (`paths`: `scripts/lib/sensitive-paths.mjs`, `scripts/lib/vcs.mjs`, `scripts/lib/subprocess.mjs`, `scripts/lib/secret-patterns.mjs`), §Azure AI Foundry (`scripts/lib/provider-availability.mjs`, `scripts/lib/azure*.mjs`, `scripts/lib/embed*.mjs`) and §Anthropic Backend Routing (`scripts/lib/anthropic-client.mjs`) verbatim into rules twins. The kernel keeps each section's tripwire line. Gate-quoted #1 stays in AGENTS.md.
- **Files**: `.claude/rules/sensitive-paths.md`, `.claude/rules/azure-provider.md`, `.claude/rules/anthropic-backend.md` (create), the 3 `.github/instructions/*.instructions.md` twins (create), `AGENTS.md` (modify).

**Phase 6 — Prompt-audit corrections (stale facts and conflicts, §12.2).** Apply the findings the audit rated high or medium:
- **Dependencies table**: drop the drifting patch-version column, so `package.json` is the oracle. Keep the major-version API traps (Zod 4, openai v7, genai `v1beta`) and the zod row's text.
- **SKILL.md target**: the "≤3K tokens" claim at AGENTS.md:216 points to the size gate as the rule.
- **Shadow collectors**: change the count at :624 to agree with :608 CLOSED. "No new collector" keeps its force.
- **ux-lock**: replace the bare `git stash` at `skills/ux-lock/SKILL.md:156` with a copy-aside recipe that also covers uncommitted changes and new files: copy the fixed file to `.claude/tmp/`, revert only the working tree (`git show <pre-fix-sha>:<path> > <path>`, which does not touch the index, or delete the file if the fix created it), run the spec to confirm RED, then copy the fixed file back and remove the `.claude/tmp/` copy on both pass and abort. If the file had staged or uncommitted pre-fix edits, the copy-aside of the working-tree file is the baseline, not the sha. No commit, stash or index write is needed, so nothing shared is touched. Bare stash conflicts with AGENTS.md scope discipline, and the stash stack is shared.
- **CLAUDE.md**: :48 claims `npm test` covers only `scripts/lib/**`; correct it. Point the `#`-key memory default at :31 to path-scoped rules or docs, not AGENTS.md.
- **Client reuse**: reconcile AGENTS.md:856 ("reuse the client from `main()`") with :568 (`createAnthropicClient()`, which is cached).
- **Fleet chip preamble**: replace the hard-coded `claude-sonnet-5-5` in its STOP rule (and 8 other skill sites) with the role ("the execution model the coordinator set"), so chips do not halt at the next release.

**Files**: `AGENTS.md` (modify), `CLAUDE.md` (modify), `skills/ux-lock/SKILL.md` (modify), `skills/fleet/references/chip-preamble.md` (modify), other `skills/**` sites naming the model (modify).

**Close-out (not a phase)**, in this order after the last content edit, so Phase 6 is not left unregenerated: `node scripts/sync-shared-audit-refs.mjs` first (it changes skill references), then `npm run skills:regenerate` (it copies them), `--update-baseline` for the skill-size ratchet, then `npm run check` (context:check --strict, gates:check, skills:check, checklist:gen:check, docs:refs:gate, twins test), `npm run guards:preflight`, the full `npm test` suite runs in GitHub Actions for CES PRs (AGENTS.md §Testing), and locally the AGENTS.md-naming test files are run by name (the 155-file list from the stage-3 hand-over, via `fs`); `npm run check` is the pre-push gate that guards the generated copies. Then push `--no-verify` (CES feature branch).

### 7c. Consumer recommendations (for each coordinator; CES does not edit these files)

| Repo | Measured | Recommendation |
|---|---|---|
| wine-cellar-app | AGENTS.md **90,921** chars, CLAUDE.md 380; 0 rules files | Codex/Devin see about the first third. (1) Put a kernel-end marker after the safety rules and let the synced `context:check` (Phase 1) report the offset. (2) Path-scope backend/frontend/migration sections into `.claude/rules` + `.github/instructions` twins. Wine is Copilot-heavy, so the `applyTo` twins pay double. (3) Run the tone pass rules (§7 P3 classes) on its "never"/MUST lines. |
| ai-organiser | AGENTS.md **55,584**, CLAUDE.md 2,373 | Over the Codex budget: same marker step. Plugin-specific sections (Obsidian API, build) are natural `paths:` candidates. |
| storyline | AGENTS.md **28,588**, CLAUDE.md 3,255 | Fits 32 KiB. Run the tone pass only. Its 2026-10-26 research (deterministic selection, no LLMLingua compression) still stands. |
| All, incl. personal memory | `MEMORY.md` loads its first 200 lines / 25 KB | Per R4 ("caution piling up"), review memory entries phrased "never…" and delete the ones whose reason no longer holds. Louis's call. |

## 8. Risk & Trade-off Register
- **A reorder breaks a position-dependent reader.** Mitigation: the known readers look up by heading or substring (§1). Phase 2 runs the 155+ AGENTS.md-naming test files (the stage-3 list) and `checklist:gen:check`.
- **A tone rewrite weakens a safety rule.** Mitigation: the keep list (§2.2). A reviewer checks every (a) line in the PR-body table. For (b) and (c) rewrites the PR body also carries a before/after pair per line, and `/audit-code` is told to compare permission, exception and ordering semantics line by line, not only emphasis counts. The audit prompt names credentials/egress/destructive git explicitly.
- **Moving the preamble to a rule hides it from Codex/Cursor editors.** Mitigation: a stub line naming the rule file. These hosts read AGENTS.md raw, so the cue is visible.
- **Compaction drops path-scoped detail (R8).** Only detail that is needed while the matching file is open moves (Decision 4).
- **R14 says size and position effects are undetectable for Claude.** This plan does not claim adherence gains from shrinking. Its claims are (1) delivery to truncating hosts, measured as a byte offset, and (2) alignment with the vendor's own wording guidance. No Claude adherence figure is asserted.
- **Deferred**: SKILL.md size reduction (M2). One follow-up plan, one skill per PR, largest first (ship-checked, persona-test, cycle, audit-code), each moving procedure blocks into `references/` with a SKILL.md index row. It is deferred because it is 9 independent reviewable moves, not because it is harder. AGENTS.md stage 5 (gate-quoted units) stays Louis's call.

## 9. Testing Strategy and Proof Plan

| Behaviour | Oracle | Pass condition | Evidence in report |
|---|---|---|---|
| Kernel over budget fails | new unit test: marker at byte 30721 → finding `ctx/agents-md-kernel-over-budget`, `--strict` exit ≠ 0. **Red first**: run it against the pre-change gate (no finding) | red before, green after | test names + both runs |
| Kernel under budget passes; no marker + big file advises only | unit tests (offset 30720 exactly → no finding; marker removed or a `kernelHeadings` entry after the marker → `ctx/agents-md-kernel-missing-heading`; no marker, 60K file → advisory, exit 0) | as stated | test output |
| Real AGENTS.md kernel fits | `context:check --strict` on the branch, plus the probe `node -e "const b=require('fs').readFileSync('AGENTS.md');console.log(b.indexOf('<!-- agents-md:kernel-end -->'))"` | offset ≤ 30720; every P2 kernel heading's offset < marker | offsets before (no marker; Codex cut at line 491) / after |
| Gate quotes intact | `npm run gates:check` | exit 0, 28 `stated` found | output tail |
| Heading readers intact | brainstorm policy-context tests + `loadPolicyPack` returns `missingSections: []` on real AGENTS.md | `[]` | output |
| Twins byte-identical | `tests/path-scoped-instructions-twins.test.mjs` | pass with 7 pairs | count |
| Rules load live | `claude -p` canary as in `path-scoped-context.md`, one per new rule: Read a matching file → that rule present; absent before | present/absent | transcript line |
| Skills valid + baseline | `skills:check`, `skills:size:gate` | exit 0 after `--update-baseline` | sizes before/after |
| Emphasis reduced | `grep -rhoE '\b(Do NOT\|MUST\|NEVER\|CRITICAL)\b' skills docs/audit/shared-references AGENTS.md \| sort \| uniq -c` | every remaining hit is in the keep list or gate-quoted (listed) | before/after counts |
| Session cost | `claude -p "/context all"` memory-files row, before/after (measured, carry command) | AGENTS.md tokens not higher | figures |

## 11. Execution Clustering
- **Cluster A** — Phases 1-2 — fix-gate: yes
  - Coupling: the marker Phase 2 places is what Phase 1's check measures. The test for the real file needs both.
- **Cluster B** — Phases 3-6 — fix-gate: final
  - Coupling: all four rewrite or relocate instruction prose under the same keep list and (a)-(d) classes. Phase 5 moves text that Phase 3 has just reworded, and Phase 6 edits the same AGENTS.md sections.
- **Final gate**: consolidated Gemini review over the union diff.

## 12. Appendices

### 12.1 Gate-quoted AGENTS.md fragments (28, at `e61fec2c`)

| # | Contract | Line | Fragment (start) |
|---|---|---|---|
| 1 | anthropic-pin-gate | 580 | npm run anthropic:pin:gate |
| 2 | bundle-deps-check | 160 | `npm run bundle:deps` / `bundle:deps:check` |
| 3 | checklist-gen-check | 156 | byte-identical (no clocks/shas/network): `.claude/skills/**` |
| 4 | context-check | 12 | `npm run context:check` (run by |
| 5 | db-enrolment-gate | 443 | npm run db:enrolment:gate |
| 6 | docs-architecture-intent-check | 33 | This doc + `.audit-loop/domain-map.json` together enforce |
| 7 | docs-synced-links-gate | 325 | npm run docs:synced-links:gate |
| 8 | emit-exit-gate | 546 | npm run emit:exit:gate |
| 9 | gitignore-policy-gate | 78 | An ignored path declares WHY it is ignored |
| 10 | help-readonly-gate | 141 | npm run help:readonly:gate |
| 11 | mcp-parity-gate | 247 | VS Code Copilot reads root `.mcp.json` directly and only forwards … |
| 12 | own-model-coverage-gate | 120 | A capture column with no coverage entry is a column nobody will notice stops filling. |
| 13 | parity-check-coupling | 540 | `parity:check-coupling` fails on any `<schema>.` |
| 14 | plans-index-check | 158 | status-bucketed plans index (`plans:index` / `plans:index:check`) |
| 15 | requirements-map-check | 159 | `docs/requirements-map.md` (`requirements:map` / …) |
| 16 | size-ratchet-gate | 114 | Oversized files may not grow |
| 17 | skills-check | 218 | generated copy — run `npm run skills:regenerate` |
| 18 | skills-check | 249 | Every reference file has `summary:` YAML frontmatter that must byte-match |
| 19 | skills-check | 242 | `description` is required, **max 1024 chars** |
| 20 | skills-check | 243 | indented under `description: \|` it is description TEXT, parsed, |
| 21 | skills-consumer-refs-gate | 323 | npm run skills:consumer-refs:gate |
| 22 | skills-size-gate | 134 | Skill markdown may not grow |
| 23 | stdout-flush-gate | 88 | An exit that stdout can reach must drain first |
| 24 | upstream-coverage-gate | 369 | npm run upstream:coverage:gate |
| 25 | visual-contract-doc-gate | 779 | silently until `npm run visual-contract-doc:gate` compared |
| 26 | windowed-views-gate | 102 | A figure compared over time is a trend only if the population is stable. |
| 27 | worktree-preflight-gate | 321 | Gate: `npm run worktree:preflight:gate` |
| 28 | skills/audit-code | 617 | `comparedRuns` counts only rows the collector stamped with the … `TIERED_SHADOW_CONTRACT_EPOCH` |

### 12.2 Prompt-audit findings

Run: `claude-api prompt-audit` procedure, read-only subagent, 2026-12-06, at `e61fec2c`.
- **Scope**: 134 files (AGENTS.md, CLAUDE.md, 3 rules, 18 SKILL.md, the skills' references, 11 canonical shared references).
- **Full report and proposed diff**: `side-session-notes/local_04ff9953…/ces-prompt-audit-report-2026-12-06.md` (outside the repo).
- **Counts**:
  - Group 1, dated prompt text: 9 (pressure language 4, fossils 3, over-specification 1, code ownership 1).
  - Group 2, brittle configuration: 11 (stale facts 5, cross-file conflicts 5, history narrative 1).
  - Group 3, skill descriptions: 1 (low).
- **Older-model idioms**: none found. That means 0 hits for "think step by step", scratchpad tags, "be thorough", word caps and retired model ids.
- **Path and command drift**: about zero. All 64 `node scripts/*.mjs` commands, 53 lib modules and every `npm run` name resolve. **The drift is in numbers and counts, which no gate checks.**

| Finding | Location | Confidence | Phase |
|---|---|---|---|
| Dependency pins stale (openai 7.8.0 vs 7.65.0; dotenv 17.4.2 vs 18.0.10), under a CRITICAL header | AGENTS.md:381-388 | high (spot-checked against `package.json`) | 3 (header), 6 |
| `npm test` "only exercises `scripts/lib/**`" is false | CLAUDE.md:48 | high (spot-checked) | 6 |
| "SKILL.md ≤3K tokens" vs 13 of 18 over 12K bytes | AGENTS.md:216 | high | 6 |
| Shadow A/B CLOSED vs "exactly two are open" | AGENTS.md:608 vs :624 | high | 6 |
| Bare `git stash` in a skill step | skills/ux-lock/SKILL.md:156 | high (spot-checked) | 6 |
| `#`-key memory defaults to AGENTS.md, against its own size rule | CLAUDE.md:31-37 | medium | 6 |
| "(MANDATORY) … you MUST run" duplicates the hook's nudge | AGENTS.md:647, :655 | medium | 3 |
| "Reuse the client from `main()`" vs `createAnthropicClient()` | AGENTS.md:856 vs :568 | medium | 6 |
| Built-in browser pane named as primary, but no row in the driver table | AGENTS.md:373 | medium (flag only) | — (follow-up) |
| Hard-coded `claude-sonnet-5-5` in a STOP rule | skills/fleet/references/chip-preamble.md:33 (+8 sites) | medium | 6 |
| `**CRITICAL**: Do NOT use GPT…` | docs/audit/shared-references/gemini-gate.md:234 | medium | 4 |
| 16 dated incident narratives | AGENTS.md | low: they are the measurements the tripwire test keeps | — (kept) |

## Audit trail
- /audit-plan R1 (GPT): SIGNIFICANT_GAPS H6 M1, 7/7 accepted and fixed. R2: NEEDS_REVISION M2, 2/2 accepted. Stopped at two rounds: no HIGH left.
- Final gate R1 (Gemini): CONCERNS, 1 blocking and 2 debt, all fixed in the plan. R2: APPROVE.

## Implementation log
- **Phases 1-2** (commit `706eb340`): `ctx/agents-md-kernel-*` findings, `maxKernelBytes` (30720) and `kernelHeadings` config; AGENTS.md kernel is 27,740 bytes (Codex's 32 KiB cut used to land at line 491 of 870); editing preamble moved verbatim to `agents-md-editing` rules twins.
- **Phase 3**: three of the four all-caps headlines rewritten. `RETAGGING A MODULE CHANGES EVERY EDGE` stays: `scripts/lib/checklist/pilot.mjs:163` is a hash-frozen instrument that anchors on it, so rewording it is Louis's call (re-freeze). `(MANDATORY)` on the Architectural Memory heading stays: `scripts/lib/repo-context.mjs:34` reads that heading. `## Do NOT` became `## Use these instead` and the Dependencies heading lost `CRITICAL`; `POLICY_SECTIONS` takes alias groups so a consumer on the old AGENTS.md still resolves (`tests/policy-context-aliases.test.mjs`). Of the 94 "never" lines, the audit found about 40 are already "do X, never Y" with a reason; those stay, since they already follow the guide. The `never` lines were not rewritten wholesale.
- **Phase 4**: 12 skill/reference files, 31 replacements; skill-size ratchet stayed clean, so no re-baseline was needed.
- **Phase 5, narrowed to the Azure section**: the other two candidates (§Sensitive paths + VCS, §Anthropic Backend Routing) are entirely tripwires with an incident each, and Anthropic Routing hosts gate fragment #1 and applies at every call site, so they stay resident (compaction risk R8). The Azure stub keeps the sentence `scripts/lib/checklist/pilot.mjs` anchors on, so the frozen pilot needs no change.
- **Phase 6**: Dependencies table shows majors only (`package.json` is the pin oracle); "≤3K tokens" claim, the "exactly two shadows open" count (the runbook still says two; AGENTS.md now points at it), the client-reuse conflict, CLAUDE.md `npm test` scope and `#`-key default, ux-lock bare `git stash`, fleet chip-preamble model id. **Follow-up, not in this PR**: `docs/runbooks/model-eval-harness.md:198` still lists the final-review A/B as open although AGENTS.md records it CLOSED 2026-07-28.
