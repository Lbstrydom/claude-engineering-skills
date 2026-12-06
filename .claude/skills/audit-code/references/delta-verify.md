---
summary: Delta verify: a cheap audit of a small commit after the audit.
---

# Delta verify — a small fix after the audit

`node scripts/audit-delta.mjs --from <audited-sha> --plan "$PLAN_FILE" [--head HEAD] [--base <audited-base>] [--allow-new-files "<reason>"] [--check-only]`

For a small, tested commit that landed AFTER a finished (often capped) code audit. It audits only `<from>..<head>`, is
**not a round** (a delta is its own size-capped subject, so the cap counter is untouched), and on PASS writes
`.audit/delta-<from12>-<head12>.json` (immutable) and prints one line the PR body cites:
`Audit-Delta: PASS <from12>..<head12> N file(s), M lines, depth D, extends run <id> (delta audit, not a full round)`.
`--check-only` decides eligibility with no spend.

**Exit codes:** 0 PASS (or ELIGIBLE) · 1 cannot run · **2 REFUSED: run a full round** · 3 UNMEASURED (the delta audit was
incomplete) · 5 FAIL (a HIGH or MEDIUM finding). Only 0 is a pass; a refusal never makes the change pass.

## What it refuses (each is a code with a test; none is a way around the audit)

| Code | Refuses |
|---|---|
| `DELTA_PARENT_UNAUDITED` | no evidence that exactly `<from>` was audited: `.audit/last-audit-run.json` must have a valid run id and time and an `auditedTree` equal to `<from>`'s tree (or a prior delta record whose head is `<from>`). A delta extends an audit; it cannot be the first one |
| `DELTA_NOT_ANCESTOR`, `DELTA_HAS_MERGE` | history rewritten, or a merge commit in the range: code the delta diff does not show |
| `DELTA_OVER_SIZE` | over 3 files, 60 changed lines or 200,000 patch bytes, or a binary file (unknown size). No option lifts it |
| `DELTA_CUMULATIVE_OVER`, `DELTA_CHAIN_TOO_LONG` | over 150 lines across deltas, or a third delta on one audit: a big change cannot ride in small steps |
| `DELTA_OUT_OF_SCOPE` | a file outside the original audit scope (the PR diff at `<from>`, from the base the parent audit's own result recorded; with no such result on disk pass `--base`: it must be an ancestor of `<from>` (for a moved branch pass `git merge-base <ref> <from>`) and is recorded as `scope.source: caller-base`, an attestation the record says it is), unless `--allow-new-files "<reason, 15+ chars>"`; it still counts toward every size cap |
| `DELTA_GOVERNANCE_PATH` | the audit and its imports, gates, hooks, CI, baselines, any lockfile or package manifest, migrations, CODEOWNERS or the merge path: never overridable |
| `DELTA_SENSITIVE_PATH` | any sensitive path: never overridable |
| `DELTA_EMPTY` | nothing to audit |

The audit reads the working tree, so `--head` must be the checked-out HEAD of a clean tree, before and after; the result must be complete, fully covered and name that exact sha and tree, and the audit must exit 0. A delta records WHICH run it extends and says nothing about whether that run converged: it widens the audited head, it never
upgrades an unconverged audit. The delta audit's own result counts every HIGH/MEDIUM finding regardless of a model's
"pre-existing" tag, and an INCOMPLETE audit is UNMEASURED, never PASS.

**Merge record.** Cite the `Audit-Delta:` line in the PR body next to the original audit's line; the coordinator binds the
merge to the head named in that line (`--match-head-commit`). Local records are provenance, necessary not sufficient: check
the head sha and run id in the line against the PR.

## Post-cap routing (opt-in, off by default)

A repo opts in by committing `.audit-loop/post-cap-delta.json` as `{"enabled": true}` (consumer-owned; a missing,
invalid or `false` file is OFF, and an invalid one says why). CES itself ships it off.

**When:** the code audit stopped CAPPED (GPT exit 4) or the final gate hit its 2-round cap, and commits landed after
the audited sha. The structural-or-stop card prints the matching line under its human-call choices.

```bash
node scripts/audit-delta.mjs --post-cap --sid "$SID" --plan "$PLAN_FILE"
```

`--sid` is the capped audit's session. `<from>` is the gate-evidence marker's audited sha, trusted only if the marker's
run id and sha equal the SID's last round result (a capped round writes none, so that is the last round that ran) and
its branch is the checked-out one; a later audit overwriting the marker is refused (`runDelta` re-pins the run id). The SID must also show a stop that is still current: a code structural card past round 6 with no later result (a CONTINUE makes it stale), or a final-gate round-2 result that is `blocked` and read the last code round; otherwise `NOT_AT_CAP`. `--plan` is read relative to where you ran it. The marker must be well-formed (run id, time, sha, tree, branch). Exclusive with `--from` and `--head`: it audits the checked-out HEAD.

| Outcome | Exit | Do |
|---|---|---|
| `PASS` | 0 | paste the printed `Audit-Delta:` line in the PR body next to the audit's line |
| `NOTHING_AFTER_AUDIT` | 0 | nothing landed; no line needed |
| `NOT_OPTED_IN`, `POLICY_INVALID`, `EVIDENCE_RUN_MISMATCH`, `EVIDENCE_BRANCH_MISMATCH`, `NOT_AT_CAP`, `REFUSED` (`DELTA_*`) | 2 | human call: a full round, or the person decides |
| `NO_AUDIT_EVIDENCE`, `UNRESOLVED_GIT_STATE`, `NO_SID_RESULT`, cannot run | 1 | human call |
| `UNMEASURED` / `FAIL` | 3 / 5 | human call |

**Boundary (human calls, never automated):** stopping at the cap itself (STOP / STRUCTURAL / CONTINUE), anything over
audit-delta's limits, every non-pass exit above, and the merge. The delta audit runs on GPT only (`openai-audit.mjs`,
`latest-gpt`); no Claude reviewer or final-gate pass is added on this path.
