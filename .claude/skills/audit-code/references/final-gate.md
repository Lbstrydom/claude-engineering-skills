---
summary: Step 7 commands.
---

# Step 7 — final review commands

## Route and coverage (read-only/idempotent)

> **Coverage rides into the review automatically.** The transcript builder projects each round's `_coverage`, and the
> review envelope opens with an **Audit Coverage** note naming what was NOT examined. Keep it in `--summary`: an APPROVE
> over it is an APPROVE of the examined files only. A coverage gap is not itself release-blocking.

Run the final gate: newest Gemini Pro (`latest-pro`; override `FINAL_REVIEW_MODEL`), else Claude Opus with no
`GEMINI_API_KEY`. On the Azure profile Foundry Claude is the **policy choice, not a fallback**: the GPT passes are
cross-vendor; only this gate shares a Claude author's family.

## Transcript, run id (read-only/idempotent) and review (side-effecting)

**Build the transcript first** — the reviewer reads a file no earlier step
writes. Never hand-assemble the JSON:

```bash
node scripts/build-audit-transcript.mjs --sid $SID --changed "$CHANGED"
```

It folds every round result and the ledger into `.audit/$SID-transcript.json`.
**`--changed` is the reviewer's scope filter**: pass the R1 list, or out-of-scope
findings stop being dropped (the builder warns).

Read the cloud run id from the LAST round's result, passing the path as an argument
(never a literal inside `-e`) — **`--run-id` arms the verdict write-back to
`audit_runs`; without it the verdict is persisted nowhere:**

```bash
ROUND=2   # the last round actually run
RUN_ID=$(node -e "const fs=require('fs'); try { process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8'))._cloudRunId||''); } catch { process.stdout.write(''); }" ".audit/$SID-r$ROUND-result.json")
```

A "cloud on but `--run-id` absent" warning means the extraction failed:
`convergence-report.md` §Step 7.

If `RUN_ID` is non-empty:

```bash
node scripts/gemini-review.mjs review "$PLAN_FILE" .audit/$SID-transcript.json --out .audit/$SID-gemini-result.json --run-id "$RUN_ID" 2>.audit/$SID-gemini-stderr.log
```

Otherwise (`RUN_ID` empty, cloud off):

```bash
node scripts/gemini-review.mjs review "$PLAN_FILE" .audit/$SID-transcript.json --out .audit/$SID-gemini-result.json 2>.audit/$SID-gemini-stderr.log
```

Add `--round 1` to the first run. **Hard cap: 2 rounds** (`--round 3` refused).
A `Code: PARTIAL` approve: re-run with `--batch` (the result's `_rerun`).

A `gemini-review.mjs review` run is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

## After the verdict

`blocked` names why in `gateDispositionDetail.reasons` (a release-blocking finding, a HIGH `wrongly_dismissed`,
`REJECT`, or coverage gate). `approve_with_debt` means every remaining finding is `release_blocking: false`.

Round 2 takes the round-1 result as structured memory (`--round 2 --prior`):
`gemini-gate.md` §Step 7.1 — read when round 1 is `blocked`.

Capture non-blocking findings as debt from the result that closed the gate
(`-v2` after round 2; release-blocking ones are never captured; `--dry-run`
previews):

```bash
node scripts/debt-auto-capture.mjs --final-review .audit/$SID-gemini-result.json --run $SID
```

The debt capture (no `--dry-run`) is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report.

The optional shadow reviewer is described in `convergence-report.md` §shadow A/B reviewer. Full transcript-building,
verdict routing, Step 7.1 deliberation and category-error handling: `gemini-gate.md`.
