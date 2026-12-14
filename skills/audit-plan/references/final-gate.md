---
summary: Step 6 commands - building the transcript and running the final reviewer in plan mode with the run id.
---

# Step 6 — Final review commands

Building the transcript is idempotent; the `gemini-review.mjs` call is **side-effecting** (paid, writes the verdict): after a compaction, never re-run or skip on inference: if this session's own output does not show it completed, stop and report the observed state.

Run the final reviewer — the newest Gemini Pro by default (`latest-pro`, resolved at runtime; override with `FINAL_REVIEW_MODEL`) as the final gate. Falls back to Claude Opus when
`GEMINI_API_KEY` is absent.

**Build the transcript first** — the reviewer reads a file no earlier step
writes. One command; never hand-assemble the JSON:

```bash
node scripts/build-audit-transcript.mjs --sid $SID
```

It folds every `.audit/$SID-r<N>-result.json` and `.audit/$SID-ledger.json` into
`.audit/$SID-transcript.json` (mode inferred from the `audit-plan-` prefix).

```bash
RUN_ID=$(node -e "const fs=require('fs'); try { process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],'utf8'))._cloudRunId||''); } catch (e) { process.stderr.write('RUN_ID: result artifact unreadable (' + e.message + ') - the verdict will NOT be written back'); }" ".audit/$SID-r$ROUND-result.json")
node scripts/gemini-review.mjs review "$PLAN_FILE" .audit/$SID-transcript.json --mode plan --round 1 --run-id "$RUN_ID" --out .audit/$SID-gemini-result.json 2>.audit/$SID-gemini-stderr.log
```

**`--mode plan` is as load-bearing here as it is in Step 2** (it defaults to `code`,
which flags the absent implementations). **`--run-id` arms the `gemini_verdict`
write-back** — omit it and the verdict is recorded nowhere (measurement in
`references/convergence-evidence.md`).

## Acting on the disposition

Act on the result's code-computed `gateDisposition` (the `verdict` word is the
reviewer's own): `approve` → done. `approve_with_debt` → done — every remaining
finding is `release_blocking: false`; record each (id, severity, one line) in
the plan's Remaining / debt section (or `node scripts/debt-auto-capture.mjs
--final-review .audit/$SID-gemini-result.json`); never ask the user to override
it. `blocked` → deliberate on the named blocking items, edit the plan, re-run
as round 2 with `--round 2 --prior .audit/$SID-gemini-result.json --out
.audit/$SID-gemini-result-v2.json`.
