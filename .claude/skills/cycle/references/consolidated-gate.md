---
summary: Steps 3C.1-3C.2 - close-out and union-diff final review.
---

# Close-out and the consolidated final review (Step 3C)

Close-out commands, fixes and each review round are
**side-effecting**: never re-run or skip on inference; if this session's own output does not show it completed, stop and report.
Rebuilding the transcript and re-checking deferrals are **read-only/idempotent** (re-run after a compaction).

## Step 3C.1 — Close-out execution (autonomous)

The loop only iterates §7b phases, so the plan's unclustered close-out
(e.g. `npm run skills:regenerate` + `npm run skills:check`, build/codegen)
would never run. After the last cluster clears and **before** the
consolidated gate, parse and execute the plan's close-out step(s),
surfacing failures. (Human path leaves close-out to the operator.)

## Step 3C.2 — Consolidated Gemini gate (closed loop, mandatory)

**First, the deferrals come due.** Step 4a lets a cluster defer a finding that
belongs to a *later* cluster; this is where that debt is settled, because there
is no later cluster left. Before invoking the reviewer, re-check every
`deferred-declared` finding accumulated across the run: each must now be
satisfied (the file exists, the migration ran, the phase landed). **Any that
remain are the plan's own §7b work, unimplemented** — halt and summarize rather
than asking Gemini to bless an incomplete change set. This check is what makes
4a a deferral instead of a dismissal, so it is not optional and not
Gemini's job.

After all clusters (+ close-out), run **one** Gemini review over the
**union diff** — mandatory regardless of per-cluster GPT convergence, and a
**closed loop** driven by the result's code-computed `gateDisposition` (not the
verdict word): `approve` → done; `approve_with_debt` → done, capture the
non-blocking findings with `node scripts/debt-auto-capture.mjs --final-review .audit/$SID-gemini-result.json`;
`blocked` → deliberate, apply fixes scoped to the union diff (the per-cluster
out-of-scope stop does NOT apply here — no active cluster; touched `gate-clear`
clusters are flagged `stale` for the next run), **re-run as round 2** with
`--round 2 --prior .audit/$SID-gemini-result.json` (the round-1 `--out`).
**Max 2 consolidated rounds — a hard cap enforced by `gemini-review.mjs`,
which refuses `--round 3`.** A round-2
`blocked` is handed back to the user with its named blocking items (a concrete
**design/correctness** defect: fix it, then escalate — see `gemini-gate.md`);
**implementation-completeness** nits ("specify the store step", parameter
placement) are non-blocking by definition and close as debt, since the classic
`/audit-code` path (Step 4) already verified the code against the real
implementation. Exit on `approve`/`approve_with_debt`, the capped stop, or
explicit handback. Never replaced by GPT rebuttal.

**Between consolidated rounds, apply `gemini-gate.md`'s Step 7.1 deliberation
protocol exactly — this closed loop is the SAME one, not a second one.** For
each `CONCERNS`/`REJECT` finding decide ACCEPT / PARTIAL / CHALLENGE (a
CHALLENGE must cite evidence); fix the accepted findings; then **rebuild the
transcript before re-running Gemini**, passing `--summary` describing what
round 1 decided per finding — fixed, or challenged-and-why; without it round 2
re-raises the same findings. → `references/clustered-execution.md` §3C.2 round 2 — read when round 2 repeats round 1.

Invocation: build the
transcript the way `/audit-code` does (`changed_files`=union file set,
accumulated per-cluster findings as the `rounds[]` trail), then
`node scripts/gemini-review.mjs review <target> <transcript.json> --batch --out …` (`--batch`: a union diff too big for one envelope) —
reuse `/audit-code`'s transcript path, no new gate machinery. **Pass one
`--ledger <path>` per cluster** (`.audit/$CLUSTER_SID-ledger.json` each) —
`build-audit-transcript.mjs`'s `--ledger` flag is repeatable (mirroring
`--result`); one ledger alone drops the other clusters' resolutions
(→ `references/clustered-execution.md` §3C.2 one `--ledger` — read when a cluster's resolutions are missing). **Concrete transcript
shape + the no-`GEMINI_API_KEY` degradation ladder (Opus fallback → independent
adversarial agent over the union diff → only-then skip) are in
`references/gemini-gate.md`** (the same contract /audit-code's Step 7 follows) — when no provider key is present, run the
independent-agent substitute rather than skipping the mandatory gate. Generated
`.claude/skills/**` copies are byte-verified by `skills:check`, not
re-reviewed. Then continue to Step 5 (Step 7 still ends even a fully autonomous run in the blocked handoff).
