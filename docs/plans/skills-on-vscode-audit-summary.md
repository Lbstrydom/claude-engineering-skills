# Audit summary — VS Code PR 1 (keys and provider)

- **Plan**: [skills-on-vscode.md](skills-on-vscode.md) §2.2
- **Code audit**: `audit-code-1798666583238-96236`, three GPT rounds, then two Gemini rounds (2026-12-30)

| Round | High / Medium | Outcome |
|---|---|---|
| GPT 1 | 2 / 4 | four fixed; two dropped after rebuttal (a planned warning; the audit's own view of the plan) |
| GPT 2 | 0 / 2 | both fixed |
| GPT 3 | 0 / 2 | both fixed |
| Gemini 1 | 1 / 0 (+1 Low) | blocked: the plan wrongly expected the doctor command to show the warning. Plan corrected; end-to-end test added |
| Gemini 2 | 0 / 0 | approve |

**Not covered**: nothing was run inside VS Code; the warning is a cautious comparison, not an observation of the host.
`check-setup` already crashes on a half-configured Azure profile (before this change), so no warning prints there.

## PR 5 — Coordinator and Worker agents (2026-12-31)

GPT round 1: PASS, no findings (lint not run). Gemini: APPROVE, nothing open.
Not run: either agent inside VS Code (manual check B5). Untested hosts are listed in [skill-surface-ownership.md](../reference/skill-surface-ownership.md) §3c.

## PR 4 — browser tool names (2026-12-31)

GPT round 1: PASS, one MEDIUM (the mapping test accepted any VS Code tool in any cell), fixed. Gemini: APPROVE, nothing open.
Not run: any browser step inside VS Code (manual check B4).

## PR 2 — host tools and long runs (2026-12-31)

| Round | High / Medium | Outcome |
|---|---|---|
| GPT 1 | 2 / 0 | both fixed: the journal commands did not carry `AUDIT_ROUTE` |
| GPT 2 | 0 / 0 | pass |
| Gemini (branch) | 0 blocking | two smaller findings fixed (`--mode plan` in the examples, a retry test) |
| Gemini (after merging main) | 0 / 0 | approve |

The consumer-refs baseline entry for the new reference's banner was approved by the repo owner.
**Not run**: anything inside VS Code (manual checks B1 to B3).

## PR 3 — first-time setup (2026-12-31)

GPT round 1: PASS, one MEDIUM dismissed (the claim predates the change). Gemini round 1: blocked on a missing "untested" label and a heading, both fixed; round 2: approve.
The diff is unchanged since that approval; only `origin/main` was merged in.
**Not run**: anything inside VS Code.
