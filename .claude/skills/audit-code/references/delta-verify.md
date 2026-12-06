---
summary: Delta verify - audit a small post-audit commit range; refusals, exit codes, Audit-Delta line.
---

# Delta verify — a small fix after the audit

`node scripts/audit-delta.mjs --from <audited-sha> --plan "$PLAN_FILE" [--head HEAD] [--base origin/main] [--allow-new-files "<reason>"] [--check-only]`

For a small, tested commit that landed AFTER a finished (often capped) code audit. It audits only `<from>..<head>`, is
**not a round** (a delta is its own size-capped subject, so the cap counter is untouched), and on PASS writes
`.audit/delta-<head12>.json` and prints one line the PR body cites:
`Audit-Delta: PASS <from12>..<head12> N file(s), M lines, depth D, extends run <id> (delta audit, not a full round)`.
`--check-only` decides eligibility with no spend.

**Exit codes:** 0 PASS (or ELIGIBLE) · 1 cannot run · **2 REFUSED: run a full round** · 3 UNMEASURED (the delta audit was
incomplete) · 5 FAIL (a HIGH or MEDIUM finding). Only 0 is a pass; a refusal never makes the change pass.

## What it refuses (each is a code with a test; none is a way around the audit)

| Code | Refuses |
|---|---|
| `DELTA_PARENT_UNAUDITED` | no evidence that exactly `<from>` was audited (`.audit/last-audit-run.json`, or a prior delta record whose head is `<from>`). A delta extends an audit; it cannot be the first one |
| `DELTA_NOT_ANCESTOR`, `DELTA_HAS_MERGE` | history rewritten, or a merge commit in the range: code the delta diff does not show |
| `DELTA_OVER_SIZE` | over 3 files or 60 changed lines, or a binary file (unknown size). No option lifts it |
| `DELTA_CUMULATIVE_OVER`, `DELTA_CHAIN_TOO_LONG` | over 150 lines across deltas, or a third delta on one audit: a big change cannot ride in small steps |
| `DELTA_OUT_OF_SCOPE` | a file outside the original audit scope (the PR diff at `<from>`), unless `--allow-new-files "<reason, 15+ chars>"`; it still counts toward every size cap |
| `DELTA_GOVERNANCE_PATH` | the audit, its gates, hooks, CI, baselines, lockfiles, migrations, CODEOWNERS or the merge path: never overridable |
| `DELTA_SENSITIVE_PATH` | any sensitive path: never overridable |
| `DELTA_EMPTY` | nothing to audit |

A delta records WHICH run it extends and says nothing about whether that run converged: it widens the audited head, it never
upgrades an unconverged audit. The delta audit's own result counts every HIGH/MEDIUM finding regardless of a model's
"pre-existing" tag, and an INCOMPLETE audit is UNMEASURED, never PASS.

**Merge record.** Cite the `Audit-Delta:` line in the PR body next to the original audit's line; the coordinator binds the
merge to the head named in that line (`--match-head-commit`). Local records are provenance, necessary not sufficient: check
the head sha and run id in the line against the PR.
