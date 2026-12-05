# Audit summary: budget-crossing-adopted-elsewhere

- **Plan**: [budget-crossing-adopted-elsewhere.md](budget-crossing-adopted-elsewhere.md)
- **Date**: 2026-12-05

## /audit-plan

- R1 (GPT): H4 M1. Four accepted (policy transitions, symlink check, failure classes, end-to-end tests); H2, the exit
  code change, deliberated to LOW: keep distinct codes, document the migration.
- R2: one HIGH (the `set -e` snippet) accepted and fixed.
- Final gate (Gemini R1): `approve_with_debt`, 0 blocking; G1–G3 folded into the plan.

## /audit-code (`--base cd18296f`)

| Round | Verdict | H | M | Accepted | Notes |
|---|---|---|---|---|---|
| 1 | SIGNIFICANT_ISSUES | 2 | 6 | 8/8 | `--report` ignored `--require-config`; package.json symlink; control characters in declaration text; "enforces" wording claimed more than an existence check proves (H2, deliberated in triage to a wording fix: continuing on exit 4 is the requirement) |
| 2 | PASS | 0 | 2 | 2/2 | control characters in `by`; `set -e`-safe snippets in /plan and /audit-code |
| 3 | PASS | 0 | 2 | 2/2 | PowerShell form of the /plan snippet; example paths to replace |
| 4 | PASS | 0 | 1 | 1/1 | PowerShell example used `origin/main`, not `$DEST` (mechanical, fixed) |

Final: H:0 M:0 after fixes. Detector census: nothing recorded (no cross-cutting finding), exit 0.

**Final gate (Gemini, round 1)**: `APPROVE`, gate `approve`, 0 blocking, 0 debt. Coverage note from the reviewer:
`Code: PARTIAL, 415 changed line(s) never shown`; its approval covers the lines it was shown.

## Census

- R2–R4 ran `--passes backend,sustainability` (R4 `sustainability` only) on the changed files; `duplication`,
  `adjacency`, `orphan-introduced`, `event-wiring-symmetry`: `ineligible (excluded by --passes on R2+)`. R1 ran all.
- arch-memory: `ineligible (--scope=diff)`.

## Proof

Each new guard was seen red by mutation, then green: exit 4 → 0 (4 tests fail), symlink mode check removed (1),
head declaration over base (1), NOT ADOPTED → 0 (1), `--report` ignoring `--require-config` (2), package.json mode
check removed (2), control-character refine removed (1).
