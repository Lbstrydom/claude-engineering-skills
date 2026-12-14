---
summary: Step 3.5b — the manual triage-outcome command, for when the automatic recording did not run.
---

# Recording triage outcomes by hand — Step 3.5b

**Manual fallback — only if that WARN appeared**, or on **non-Claude-Code / cloud-off
CI** where the orchestrator path didn't fire (inside `/cycle` it is fully covered):

```bash
ROUND=2   # the round number just completed
node scripts/write-code-outcomes.mjs --result ".audit/$SID-r$ROUND-result.json" --ledger .audit/$SID-ledger.json --round "$ROUND"
```

Both paths share `finalizeRoundOutcomes`, so they are idempotent (cloud re-labels; the
local append is marker-guarded). The ledger must already carry per-finding rulings
(Step 3.5): **`labelled: 0` with a non-zero `total` is a failure to fix, never a pass.**
