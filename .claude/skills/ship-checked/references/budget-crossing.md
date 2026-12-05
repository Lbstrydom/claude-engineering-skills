---
summary: Step 0.5j — a size ceiling raised again within 30 days stops the ship without a move, census, split or override.
---

# Step 0.5j — Budget second crossing

**The standard (Louis, 2026-12-05):** "when we raise a cap there is a genuine credible software development engineering
logic that is best in class and we don't just raise to get some code done, if that happens we need to fix structurally
first".

Every raise of a size ceiling in this change must say *why* in engineering terms. A raise that only makes room for
code is fixed structurally instead. The gate enforces the repeat case: a ceiling raised again within 30 days of its
last raise. The ceilings are the baselines named in `.audit-loop/budget-crossings.json`.

## Run it

Run it **after the last commit** of the change (and again if anything is committed later): it judges committed
revisions, not the working tree. Put the PR body you are about to open in a file first, so the gate reads it as
evidence. `DEST` is the branch the PR targets (usually `main`):

```bash
git fetch origin "$DEST"
s=0; node scripts/budget-crossing-gate.mjs --base "origin/$DEST" --head HEAD --text-file .claude/tmp/pr-body.md || s=$?
echo "budget-crossing exit $s"
```

PowerShell (a native command's non-zero exit does not stop the script; read it from `$LASTEXITCODE`):

```powershell
$DEST = 'main'; git fetch origin $DEST
node scripts/budget-crossing-gate.mjs --base "origin/$DEST" --head HEAD --text-file .claude/tmp/pr-body.md; "budget-crossing exit $LASTEXITCODE"
```

The `|| s=$?` keeps a `set -e` shell from stopping on 3 or 4 before you act on the code (table below). The base is the destination
tip, not the merge-base. The gate computes the merge-base itself, so a raise that landed after your branch was cut
still counts. **Only exit 0 is a measured pass**; 3 and 4 measured nothing. Put their line in the ship card verbatim.

| Exit | Meaning | Do |
|---|---|---|
| 0 | no second crossing, or one carried by a net-neutral move, a census, a split or a declared override | continue; copy any `DECLARED OVERRIDE` line into the ship card |
| 1 | `REFUSED`: raised again within 30 days with no evidence | **stop the ship.** Fix it structurally: split the domain by purpose, or move the new module into a feature folder. If the raise is genuinely right, write a census (below) or ask Louis |
| 2 | could not check: shallow clone, unreadable revision or baseline, invalid policy, or `BROKEN DECLARATION` (the gate the policy names would not exist after the merge) | **stop.** `git fetch --unshallow`, fix the policy, or restore or re-point the declared gate; never ship it as checked |
| 3 | `NOT ADOPTED`: no `.audit-loop/budget-crossings.json` | continue; the card says `Budget second crossing: NOT ADOPTED (nothing measured)`, never "passed" |
| 4 | `ADOPTED ELSEWHERE`: the policy declares another gate enforces the rule, and that file or npm script exists in what the merge lands. The gate did not run it | continue; the card says `Budget second crossing: not measured here — declared to <name> (<path or npm script>)`. This skill does not check that the declared gate ran or passed: that is the repo's own CI or hook |

## The evidence forms

- **Net-neutral move** (automatic). The domain grew in this diff by no more than other files of the same kind shrank.
  The gate measures file sizes and never reads a "moved" claim.
- **Census.** Run `node scripts/budget-crossing-gate.mjs --census <budget-id>/<key>`, paste the block into the PR body,
  and fill in every `purpose: ?` with what each file is for. Every size and importer count is re-measured, so do not
  edit the numbers.
- **Split.** `git mv` files out of the domain into a new domain declared in the policy, with its own ceiling in the
  baseline.
- **Override:** `Budgets-override: <key> second crossing: <reason>`. **This is Louis's line. Never write it yourself,**
  not even to unblock a ship. It works on trust: every session uses the same GitHub login, so nothing can prove who
  wrote it.

`/fleet ready`/`land` and `ship-train` run the same gate again at landing, against the destination tip at that moment.
