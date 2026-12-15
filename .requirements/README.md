# `.requirements/` — the de-facto requirements ledger

A **materialized view** of the codebase's de-facto requirements
(behavioural / safety / security / correctness / persistence invariants).
Generated + reconciled by `scripts/requirements.mjs`; do not hand-edit the
generated files. Plan: [`docs/plans/requirements-layer.md`](../docs/completed/requirements-layer.md).

| File | Origin | Committed? | Purpose |
|---|---|---|---|
| `candidates.json` | generated (`requirements extract`) | no — gitignored | raw 2×-merged extraction output; a transient input to `reconcile` |
| `gaps.json` | generated (`requirements extract`) | no — gitignored | gap-challenge assessments; a transient input to `reconcile` |
| `ledger.json` | generated (`requirements reconcile`) | **yes** | the reconciled requirements at every status (`active`, `needs-review`, `inferred-only`, `superseded`) — the single source of truth; the index is derived from it in-memory. Only `active` requirements enter the enforced `/audit-code` rubric. **Committed** so the rubric travels with the repo |
| `overrides.json` | **hand-curated** | **yes** (when present) | per-id `accept` / `reject` / edited `assertion` — the human's deltas-only refine surface |

> `candidates.json` + `gaps.json` are **gitignored extraction intermediates**
> — regenerable, noisy, absent from a fresh checkout; they exist only between
> `extract` and `reconcile`. `ledger.json` (and `overrides.json` when present)
> **are committed** — the ledger is the shared, diffable materialized view.
> A repo with no `ledger.json` yet simply has `/audit-code` run without a
> requirements rubric until the first `extract` → `reconcile`.

Workflow:

```bash
node scripts/requirements.mjs extract --files <a,b,...>   # → candidates.json + gaps.json
# (optionally edit .requirements/overrides.json to accept/reject/edit)
node scripts/requirements.mjs reconcile                   # → ledger.json
node scripts/requirements.mjs index                       # print the active index
node scripts/requirements.mjs render                      # → docs/requirements-map.md (human-readable)
```

Requirements are surfaced to `/audit-code` as an invariant rubric via
`scripts/lib/requirements/context.mjs`.

## Matching by meaning

`extract` runs the file `--runs` times, then asks a model (`scripts/lib/requirements/pairing.mjs`) which
rules in two lists are the SAME rule, per source file. It answers with list positions, at most one relation
per left entry; only `same` merges, and the code refuses out-of-range positions, unknown relations and a
`same` whose numbers disagree. All reads and all pairs go to `mergeRequirements` once, so a rule seen in
two of three reads has `seenInRuns: 2`.

On a refresh, `extract` also pairs every new candidate with the covered files' prior entries that no
candidate reaches by id or alias, and writes `rewords` to `candidates.json`. `reconcile` (pure, no provider)
folds those priors into one frozen id: an exact/alias match first, then `active`, then `needs-review`, then
the lowest id. The others become `identityAliases`, and every fold is printed with both ids and both texts.
`seenInRuns` stays a high-water mark, so two once-seen copies do not add up. An override is looked up by the
frozen id, through the aliases, so a decision keyed by a folded id still applies; two overrides that
resolve to one id and disagree stop `reconcile` before it writes.

A pairing call that fails or is cut off is halved once, then its group uses the old word-overlap rule and is
counted in `pairing.fallbackGroups` (printed as a warning): it is never read as "no duplicates". `extract`
prints the measured cost; the gap pass reports no usage, so it is named as not metered. Score the matcher
with `node scripts/requirements-pairing-eval.mjs --split tune --max-usd <n>` (`--dry-run` prints the calls
and the cost upper bound).
