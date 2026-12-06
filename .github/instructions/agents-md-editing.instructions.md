---
description: 'Editing AGENTS.md: the size cap, the kernel budget, the tripwire-vs-dossier test and the 28 gate-quoted sentences.'
applyTo: 'AGENTS.md, CLAUDE.md, docs/reference/agents-md-dossiers.md'
paths:
  - "AGENTS.md"
  - "CLAUDE.md"
  - "docs/reference/agents-md-dossiers.md"
---

# Editing AGENTS.md — path-scoped rules

Moved from the head of `AGENTS.md` (text verbatim, links re-rooted to the repo root), where a one-paragraph stub
now sits. This file and `.github/instructions/agents-md-editing.instructions.md` are byte-identical twins
(Claude Code reads the first, the VS Code Copilot harness the second);
`tests/path-scoped-instructions-twins.test.mjs` fails when they differ.

>
> **This file holds load-bearing invariants, not dossiers — it's loaded every
> session, so size is a cost.** Subsystem-grade operational detail (connection
> recipes, env tables, migration mechanics) belongs in `docs/` with a short
> *what-it-is / when-you-need-it / pointer* stub here, mirroring the skill
> `SKILL.md` + `references/` pattern (the size limit is the skill-markdown ratchet). **Enforced since 2026-07-13**: `npm run context:check` (run by
> the pre-push hook and `/ship-checked` Step 4) fails on
> `ctx/oversized-agents-md` above **79000 characters**
> (`DEFAULT_MAX_AGENTS_MD_CHARS` in `scripts/check-context-drift.mjs`) — condense
> a dossier section to a stub + `docs/<topic>.md` rather than raising the cap.
>
> **The test for a line: would an agent that never opens the linked doc still
> avoid the mistake?** A line that *describes* a subsystem moves; a **tripwire**,
> one that stops a mistake an agent would make unprompted, stays resident whatever
> its section's size — shortened, not relocated. **And 28 sentences here are
> quoted character-for-character by gate contracts** (`statedIn: AGENTS.md`), so
> `npm run check` fails on any rewording: list them before editing —
> [gate-honesty.md](../../docs/reference/gate-honesty.md) §`stated` is a VERBATIM quote.

> **Kernel budget.** Everything before `<!-- agents-md:kernel-end -->` must fit 30720 bytes: a host that
> truncates AGENTS.md (Codex reads 32 KiB by default) drops the tail silently, so the rules whose loss is a
> safety failure sit above the marker. Devin reads only 16 KiB per file; that is not enforced, so keep the
> most critical sections first. `npm run context:check` fails when the head is
> over budget, or a heading listed in `kernelHeadings` (`.claude-context-allowlist.json`) falls after the marker or
> has the marker inside its section.
> Rename such a heading and its `kernelHeadings` entry in the same commit.
