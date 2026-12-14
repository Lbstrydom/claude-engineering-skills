# Path-scoped rules: the diff-selected tier

A rule file is a tripwire list that loads only when it matters. It replaces the diff-triggered checklist
(removed 2026-12-14, `docs/plans/checklist-removal-path-rules.md`).

## Where it loads

| Reader | Source | When |
|---|---|---|
| Claude Code | `.claude/rules/<topic>.md`, `paths:` | a matching file is read or edited |
| VS Code Copilot | `.github/instructions/<topic>.instructions.md`, `applyTo:` | a matching file is in context |
| `/audit-code` reviewer | the same `.claude/rules/` files, as `<path_rules>` | a file in scope matches |
| Other hosts | by hand | AGENTS.md names the file to open |

The two files are byte-identical twins carrying both keys (`tests/path-scoped-instructions-twins.test.mjs`).

## Authoring

- One topic per file.
- Each bullet earns its place with an incident or a gate.
- Narrow `paths:`. A match-everything glob (`**`, `**/*`, `*`) is refused: that is AGENTS.md by another name.
- A rule file without `paths:` is unconditional (loaded every session) and is not injected into the audit.
- Plain files only: no symlinks, under 64 KB, at most 50 files.

## Moving a gate-stated sentence out of AGENTS.md

A gate contract may set `statedIn` to `.claude/rules/<name>.md`. `gates:check` requires the sentence verbatim, a
path-scoped rule, and a glob matching the gate's `implementation`. That check cannot know everywhere the gate applies,
so move a sentence only when the rule's `paths:` cover that too; otherwise it stays in AGENTS.md. Each move is its own
PR, reviewed as an AGENTS.md change.

## The audit block

The reviewer gets the matching rules as repository-supplied claims, subordinate to the audit instructions. A selected
rule that is part of the change is named but not injected. Budget 12,000 characters, whole files only; what did not
fit is named in the block and recorded on the round (`_pathRules`). `AUDIT_PATH_RULES=0` disables it.

## Consumers

No setup: add `.claude/rules/` (and the Copilot twins) and the next `/audit-code` picks them up. The audit reads
`.claude/rules/` only, so a Copilot-only repo's instructions are not injected.
