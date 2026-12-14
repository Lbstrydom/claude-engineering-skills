---
summary: Steps 3-5.1 detail.
---

# Steps 3–5.1 — triage, fix, verify

## Step 3 — detail (read-only/idempotent)

**You are a peer, not a subordinate.** For each finding, record the three orthogonal judgements.

GPT findings carry `is_mechanical: true/false`. Stability compares `_hash`; `findingGateClass` (`lib/finding-tags.mjs`, sole reader of
the finding tags) reports `nit` and pre-existing-not-reachable findings without counting them, and counts unstated or
contradictory tags. **Mechanical**: deterministic fix, no deliberation.
**Architectural**: judgement call, needs deliberation.

Settle a contested HIGH/MEDIUM finding with a quoted line first (`node scripts/verify-findings.mjs`). A verdict is
evidence for triage, not a ruling; send `inconclusive`, `over-cap` and `failed` items, and any verdict you still
dispute, to rebuttal (`contested-verification.md`, both commands). Sending a rebuttal is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

A pre-existing finding in a file you changed: prove independence before deferring. A shared *table* alone is not
enough for same-file load-bearing, nor a shared request/file/subsystem for independence.

## Execution order — critical

**Wait for rebuttal BEFORE fixing.**

1. Send rebuttal (if rebut HIGH/MEDIUM findings from triage)
2. Wait for rebuttal response
3. Write adjudication ledger (Step 3.5)
4. Record triage outcomes — automatic next-round (Step 3.5b); manual CLI only for the final/1-round case
5. Capture deferrable debt (Step 3.6)
6. Fix ALL findings together (Step 4)
7. Run tests
8. Verification audit (Step 5) — debt suppression runs automatically

## Steps 3.5 – 3.6 — ledger, outcomes, debt

Step 3.5 (ledger write) is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. Writer invocation and status semantics: `ledger-format.md`. Keep a `_priorRuling`
finding named with its category; same concern reworded → `sameConcernAs`, a different defect in the same file →
`newConcern`. Three linked dismissals hard-suppress the next raise.

Step 3.5b (outcomes) is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. `write-ledger-entries.mjs` labels the round it just triaged, and each R2+
`openai-audit.mjs` re-checks the prior round idempotently, so the **final** round is labelled too (cloud tables, and
`.audit/outcomes.jsonl` locally). Best-effort: a failure logs `[finalize] WARN` and the audit proceeds. Inside
`/cycle` it is fully covered.

Step 3.6 (debt capture) is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. Persist out-of-scope valid findings to `.audit/tech-debt.json` so future audits suppress
them automatically. A rejected capture is a lost suppression; re-running after fixing the listed entries is idempotent.
Per-reason fields, capture flow, sensitivity-scan rules and status card: `debt-capture.md`.

## Step 4 — fixing (read-only/idempotent only once checked: read the tree before repeating an edit)

Track which files you modify — Step 5's `--changed` needs them. After fixing, update the fixed items' ledger entries to
`remediationState: 'fixed'`.

> **Read `finding.verification` before you triage on `finding.severity`.**
> The existence gate checks every "X is missing" claim against the repo inventory and
> attaches `verification`. `finding.severity` is never rewritten, so a
> **`verification.verification === 'refuted'`** finding still reads `HIGH` in
> `findings[]` while the verdict counts it as `verdictSeverity: 'LOW'`.
>
> - `refuted` — **do not fix.** The cited file exists; the claim is a
>   `--scope diff` context artefact. Fixing it means editing a file that was
>   never missing. The stderr log names these: `[verify-gate] … REFUTED`.
> - `confirmed` / `requires_verification` — triage normally at `severity`.
>   A `requires_verification` on a list claim may say "N of M cited path(s) DO
>   exist" — the claim is partly false; verify the rest before acting.
>
> Triage on `effectiveSeverity(finding)` from
> [`finding-verification.mjs`](https://github.com/Lbstrydom/claude-engineering-skills/blob/main/scripts/lib/audit/finding-verification.mjs),
> never on a hand-rolled copy of the rule.

Card: `FIXING — N findings | Auto-fixed (mechanical): a | Per recommendation: b | Compromises: c | Skipped (LOW): d | Files modified: …`;
then list each fix: `[ID] description → file:lines`. The ledger update to `fixed` is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

Step 4.5 (read-only/idempotent): a green suite does not distinguish "the fix worked" from "the check stopped looking". Only
revert-and-watch-it-go-red does, and it costs seconds. Confirm the restore happened before moving on.

## Step 5 — verify and loop

After fixes, re-audit using R2+ mode (back to Step 2):

1. Collect files modified during Step 4 → `--changed`
2. Compute scope: changed + importers → `--files`
3. Regenerate the diff with Step 2's Round 2+ recipe exactly — dirty-aware `BASE`,
   the untracked-file append, and the stderr-log check
4. Build `--passes` from file types
5. Run R2+ audit with `--round <N> --ledger --diff --changed --files`

Track churn by `_hash` (resolved/recurring/new); "resolved" needs a verdict → `fix-verdict.md`.
Card: `ROUND N → ROUND N+1 (R2+ mode) | H:x M:y L:z | New: n | Suppressed: s | Stable: k/2`.

The R2+ audit run (step 5 above) is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. Building the diff, the lists and the passes is read-only/idempotent.

Step 5.0b (detector re-run) and Step 5.0c (budget gate) are read-only/idempotent. Detector exit 0 = every detector reached zero and every match is
dispositioned. Step 5.0b: full scope, because a detector limited to
the diff misses the unfixed members of the class (`detector-census.md` §Step 5.0b, when a result is disputed). A
detector that errors is never folded into "reached zero"; `baseline` reports progress, never the pass condition.

## Step 5.1 — debt resolution prompt

After verification, reopened debt topics with no matching finding this round are candidates for resolution. Full prompt
and resolver invocation: `debt-capture.md`. Resolving an entry is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.
