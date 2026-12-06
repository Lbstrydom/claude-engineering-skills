# Plan: delta verify — an honest, cheap audit of a small commit that lands after a capped audit
- **Date**: 2026-12-06
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (one pure evaluator, one orchestrator, one CLI, one skill reference; no UI) · stack `js-ts`
- **Target domain(s)**: `audit-orchestration`, `scripts`
- **Origin**: upstream report `7a73f3f4` (wine, 2026-12-05/06: PRs #1649, #1651, #1630, #1657, placement A4). Louis asked 2026-12-06 to fix every reported issue fully.

## 1. Problem

Five wine PRs hit a cap (audit-code 6 or Gemini 2) and then took 1-3 small, tested, red-proven fixes. The only options were
`--past-cap` (a full round) or a human call. Each needed Louis, to answer a question the evidence could answer: *is this
small change inside what was audited, and did someone look at it?*

## 2. Design

`node scripts/audit-delta.mjs --from <audited-sha> --plan <plan> [--head] [--base] [--allow-new-files "<reason>"] [--check-only]`

1. Resolve git facts: ancestor?, merge commits in range?, `numstat -M` per file.
2. Find the PARENT evidence for exactly `<from>`: `.audit/last-audit-run.json` (`auditedSha === from`), or a prior delta record
   whose head is `<from>` (chain). The original scope is the PR diff at `<from>` (`merge-base(base, from)..from`).
3. `evaluateDelta` (pure) → refusals or eligible. A refusal calls no audit and writes nothing; exit 2 = run a full round.
4. Eligible: one scoped `openai-audit code --round 1` over the delta diff only. It is a fresh round-1 SUBJECT (the delta),
   not a continuation, so it neither consumes nor evades the cap counter; the size caps are what bound it.
5. `deltaVerdict` fails closed: PASS needs a findings list, `runStatus` complete, coverage complete+pass, `_auditedSha`/`_auditedTree`
   equal to the recorded head, audit exit 0, and no HIGH/MEDIUM. Anything else is UNMEASURED (exit 3). The head must be the
   checked-out HEAD of a clean tree, before and after.
6. Only PASS writes `.audit/delta-<head12>.json` (names parent run + sha, head sha/tree, size, depth, `countsAsRound:false`)
   and prints the one-line `Audit-Delta:` note for the PR body.

## 3. What it must NEVER let through (each is a refusal code with a test)

1. A delta with no parent evidence for exactly `<from>` — it extends an audit, it cannot be the first one.
2. A rewritten history or a merge commit in the range — code in the head that the delta diff does not show.
3. A big change in small steps — per-delta caps (3 files, 60 lines, 200,000 patch bytes), cumulative cap (150), chain depth (2),
   chain records immutable and keyed parent+head (a shorter path to the same head cannot reset depth); binary/unknown size
   counts as over. No option lifts a cap; over a cap the answer is a full round.
4. A file outside the original audit scope, unless `--allow-new-files` carries a 15+ char reason; it still counts toward size.
5. The audit machinery, gates, hooks, CI, baselines, lockfiles, migrations, CODEOWNERS or merge path; any sensitive path.
   **Never overridable**: a delta must not be able to edit the thing that judges it.
6. An unmeasured delta read as a pass (INCOMPLETE, no result, withheld convergence).
7. A delta that upgrades its parent: it records WHICH run it extends and nothing about that run's convergence.

## 4. Honest limits

- The original scope's base comes from the parent audit's own result when it is on disk; otherwise it is the caller's `--base`,
  an attestation (it must be an ancestor of the audited sha, and is recorded and cited as `caller-base`). Persisting the audited base in the gate-evidence
  marker itself is the clean fix and a change to that writer, left out of this PR.

- Local `.audit/` files are provenance, necessary not sufficient (same status as the gate-evidence marker). The cited line
  carries both shas and the parent run id so a coordinator can check them against the PR and the store.
- Chain records are local files bound to the head's real tree and a complete-PASS shape; a record is reused only when every field
  it would record (parent run, depth, cumulative lines, scope base, reason) is identical, else it is a refused conflict. One audit
  per range at a time (a `.lock`). They are still provenance a local user can write: the coordinator's check of the cited line
  against the PR head and the store is the control, not the file.
- The plan file is context for the auditor, not part of a record's identity: the same range reuses its PASS whatever `--plan` is
  passed. The subject is the diff, which the record binds by sha and tree.
- The audit CLI writes the one shared `.audit/last-audit-run.json`; the delta snapshots it first and restores it after (a restore
  failure is an error and writes no record). The range lock is per delta record, not per marker, so run one audit at a time per
  working tree; a concurrent full audit in the same tree can be overwritten by the restore. Declared, not engineered away.
- No store write: the extension is recorded locally and in the PR note, not as an `audit_runs` row. A store column would be a
  migration for a convenience; the merge decision does not read it.
- Gemini's 2-round final-review cap is a separate gate and is unchanged: a delta does not re-run it. A final-review-capped PR
  whose delta passes still carries the original Gemini verdict for the original head only, and the PR note says so.

## 5. Tests (red first)

`tests/audit-delta-verify.test.mjs` (pure evaluator: positive control + one refusal per NEVER, boundary at the cap,
unknown-size, all reasons reported together, verdict/record/note), `tests/audit-delta-run.test.mjs` (real git repo, audit
injected: pass writes a record; refusal and `--check-only` spend nothing; FAIL/UNMEASURED write nothing; chain depth;
merge-in-range refused).

## 6. Acceptance

Both test files green and red before the modules existed; `skills:check`, `skills:size:gate`, `cli:flags:gate`, `emit:exit:gate`,
`stdout:flush:gate`, `help:readonly:gate`, `knip:gate`, `bundle:deps:check`, `plans:index:check` green.
