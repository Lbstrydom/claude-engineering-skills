---
summary: Phase 0.5d — steer new modules into a feature folder when a target domain is near its size ceiling.
---

# Phase 0.5d — Budget steering

**The standard (Louis, 2026-12-05):** "when we raise a cap there is a genuine credible software development engineering
logic that is best in class and we don't just raise to get some code done, if that happens we need to fix structurally
first".

Grab-bag folders grow because new single-purpose code defaults into them. One consumer's shared folder went 16k → 19k
lines in a month, one routine-looking raise at a time. The planning step is where that default is cheapest to change.

## Run it

`DEST` is the branch the work will land on (usually `main`). Replace the two example paths with every path the plan
will create or touch, comma-separated and written out literally. Bash (`|| s=$?` keeps a `set -e` shell running on the
non-zero codes below):

```bash
s=0; node scripts/budget-crossing-gate.mjs --report --near-ceiling --base "origin/$DEST" --paths "src/feature/a.mjs,src/shared/b.mjs" || s=$?
echo "budget-crossing exit $s"
```

PowerShell (a native command's non-zero exit does not stop the script; read it from `$LASTEXITCODE`):

```powershell
$DEST = 'main'; node scripts/budget-crossing-gate.mjs --report --near-ceiling --base "origin/$DEST" --paths "src/feature/a.mjs,src/shared/b.mjs"; "budget-crossing exit $LASTEXITCODE"
```

It never blocks the plan. Exit 3 (`NOT ADOPTED`, no `.audit-loop/budget-crossings.json`): this phase adds one header
line, `- ⚠ **Size budgets**: not adopted (no .audit-loop/budget-crossings.json)`, and nothing else. Exit 4
(`ADOPTED ELSEWHERE`): one header line, `- **Size budgets**: not measured here (declared to <name>, <path or npm script>)`,
and steer by that gate's own rules. Exit 2 means nothing was measured (for example a shallow clone, or a declared gate
that does not exist): say so in the plan, never read it as "nothing near its ceiling".

## Render

- **`NEAR CEILING <name>: size/ceiling (pct%)`** → header line
  `- ⚠ **Near size ceiling**: \`<name>\` at <pct>% (last raised <date>)`. In the File-Level Plan, put each new
  single-purpose module in a **feature folder of its own** (a new domain with its own ceiling), not in that catch-all.
  Edits to existing files there are fine.
- **`SECOND CROSSING`** on a raise the plan would make → header line
  `- ⚠ **Second crossing**: \`<name>\` was raised within 30 days`. The plan must not raise it again. It carries a split by
  purpose (a phase that moves files into new domains), or a census, as its own phase. Louis's override is his decision,
  never a plan step.
- **Any planned raise**, first or second, states its engineering reason in §8 (Risk & Trade-off Register). "Needed the
  room" is not a reason.
