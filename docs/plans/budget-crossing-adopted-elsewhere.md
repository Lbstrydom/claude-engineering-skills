# Plan: Second-crossing gate — "adopted elsewhere" declaration
- **Date**: 2026-12-05
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (CLI + library + skill prose) · stack `js-ts`
- **Target domain(s)**: `scripts`, `shared-lib`, `skills-content`
- ⚠ **Cross-domain work** — CLI, its library and three skills' reference prose; the crossing is intentional (the skills
  surface the CLI's outcomes).
- **Upstream issue**: `7525049e` (wine-cellar-app, MEDIUM), filed against `ba716116` (#593).
- **Builds on**: [budget-second-crossing.md](budget-second-crossing.md) (Complete, #593).

## 1. Context Summary

**What exists.** `scripts/budget-crossing-gate.mjs` (ba716116) applies the second-crossing rule from a consumer-owned
policy, `.audit-loop/budget-crossings.json`. A repo with no policy gets `NOT ADOPTED`, exit 0
(`scripts/budget-crossing-gate.mjs:34`, `scripts/lib/budget-crossing/evaluate.mjs:301` `exitCodeFor`, cd18296f).
wine-cellar-app (WCA) already enforces the same rule in its own `scripts/check-budget-raise-reasons.mjs` over
`tests/unit/contracts/_baselines/domainBudgets.json` (Louis, 2026-12-04), so it reads `NOT ADOPTED` forever: a
permanent line that looks like a gap, with no supported way to say the rule is enforced by another gate.

**Code Trace** (all at cd18296f):
- `main()` `scripts/budget-crossing-gate.mjs:105` → `evaluate()` `scripts/lib/budget-crossing/evaluate.mjs:250` →
  `openContext()` `evaluate.mjs:40` reads the policy blob at base and head (`cfgAt`, `evaluate.mjs:48`) →
  `parseConfig()` `scripts/lib/budget-crossing/config.mjs:41` (zod `ConfigSchema`, `config.mjs:31`, `budgets` min 1).
- Policy selection: base wins; base absent + head present = `adopting`; both absent = `none` (`evaluate.mjs:51-53`).
- Exit: `exitCodeFor()` `evaluate.mjs:301` — `global` → 2, `none` → 0 (2 with `--require-config`), refused → 1.
- Text: `printReport()` `budget-crossing-gate.mjs:63`; `--report` branch `budget-crossing-gate.mjs:150` (exit 0/2).
- Fleet: `fleetFindings()` `evaluate.mjs:313` — `none` without `--require-config` emits **zero findings**.
- Train: `budgetRefusal()` `scripts/lib/ship-train/commands.mjs:251` — refuses on `global` or refused/unmeasured rows.
- Unit: `measureSize()` `config.mjs:83` — `lines` = `split('\n').length`, matching `scripts/file-size-ratchet.mjs:86`.
- Surfaces: `skills/ship-checked/references/budget-crossing.md` (exit table), `skills/audit-code/references/budget-crossing.md`
  (verdict → finding table), `skills/plan/references/budget-steering.md` (header line).

**Neighbourhood considered.** `verifyEvidenceAtRevision` (`scripts/lib/campaign-contract.mjs:154`, band `precedent`,
above-floor-cluster): checks a named path is a committed regular file at a revision. Opened it. **Decision: sibling,
not reuse.** The gate already holds the head tree as a `path → blob` map (`lsTree`, `scripts/lib/budget-crossing/git.mjs:63`)
inside its time-bounded runner; calling `campaign-contract.mjs` would add a second `git ls-tree` per run outside that
budget and a cross-domain import for a one-line `Map.has`. The idea reused: existence is checked against the
**committed** tree at a named revision, never the working tree.

### WCA's measured reasons (issue 7525049e), and what this plan does with each

A trial adoption on a scratch commit at the head of WCA PR #1633 (`--base origin/main`, policy over `domainBudgets.json`):

| # | Measured | Genuine CES bug? | Disposition |
|---|---|---|---|
| 1 | **Members cannot express a first-match domain map.** WCA's `domain-map.json` is first-match (`public/js/shell/**` before `public/js/**`). `members.globs` has no order or exclusion, so a faithful policy needed 5,698 literal paths over 49 domains, stale on every new file. | No — an expressiveness limit, not a wrong answer. | **Deferred.** With the declaration, WCA no longer needs members. Build `kind: "first-match"` when a consumer that adopts CES's gate needs it (§8). |
| 2 | **The net-neutral move netted 54 lines of new behaviour away.** `MOVE domains/app-shell (2000 -> 3000): +998 lines here, covered by public/js/shared/cellarStorage.js -325, tests/unit/shared/engagementGating.test.js -240, …`. WCA's own checker verifies relocations token by token and found 54 new lines (a mixed-build reload guard). | **Yes, a real weakness** — the reference doc already states it as a limit ("an unrelated deletion … also covers a raise"); WCA measured it covering new behaviour, which Louis's rule says is refused ("+100 with −60 hides new code"). | **Filed with evidence, not fixed here** (§8 F1). Fixing it changes a verdict Louis ruled on 2026-12-05 ("compares file sizes only"), which is a plan decision for Louis. Independence: the declaration and the unit never call `netNeutralMove`. The reference doc gains WCA's measured instance under the stated limit. |
| 3 | **`lines` is off by one per file** against WCA's `wc -l`-measured ceilings. | **Yes, for any consumer whose ceilings are `wc -l` counts.** `lines` correctly matches CES's own ratchet, but the gate offers no unit that matches the other common convention, so near-ceiling percentages and new/deleted-file sizes are judged in a unit the ceilings were not measured in. | **Fixed here**: a third unit, `newlines`, counting `\n` bytes exactly as `wc -l` does. `lines` is unchanged. |

## 2. Proposed Architecture

```mermaid
graph LR
  P[".audit-loop/budget-crossings.json<br/>(base wins; head if adopting)"] --> C["config.mjs parseConfig<br/>budgets XOR adoptedElsewhere"]
  C --> O["evaluate.mjs openContext"]
  O -->|budgets| M["measured path<br/>(unchanged)"]
  O -->|adoptedElsewhere| V["verifyDeclaration<br/>path in head tree / npm script in head package.json"]
  V -->|present| E["policy: elsewhere → exit 4"]
  V -->|missing| B["global unmeasured: BROKEN DECLARATION → exit 2"]
  O -->|no policy| N["policy: none → exit 3 (2 with --require-config)"]
  M --> X["exit 0 pass / 1 refused / 2 unmeasured"]
```

(Mermaid MCP was not connected this session; the block is unvalidated.)

**The declaration** (consumer-owned, in the policy file, never synced):

```json
{
  "adoptedElsewhere": {
    "name": "check-budget-raise-reasons",
    "by": "scripts/check-budget-raise-reasons.mjs",
    "reason": "Domain budgets are first-match and relocations are verified token by token; that gate enforces the rule."
  }
}
```

- `by` has a closed grammar with two **verifiable** forms (#13):
  - `npm run <script>`, exactly, where `<script>` matches `^[A-Za-z0-9][A-Za-z0-9:._-]*$`. Verified when the head's
    `package.json` is a JSON object whose `scripts[<script>]` is a non-empty string.
  - Otherwise a **repo-relative path**: forward slashes, no leading `/`, no drive letter, no `\`, no empty, `.` or `..`
    segment, no whitespace at either end. Verified when the head tree holds that literal path as a **regular file**
    (mode `100644` or `100755`). A symlink (`120000`) is a blob in `ls-tree` but is refused: its blob is link text, not
    a gate (the precedent's own rule, `scripts/lib/campaign-contract.mjs:186`).
  - Anything else is a schema error, so a declaration can never name something the gate cannot check.
- `budgets` and `adoptedElsewhere` are mutually exclusive; a file with both, or neither, is invalid (#5 single source of
  truth: one file says either "measured here" or "measured there").
- **Existence is checked at the head**, the code being shipped: a PR that deletes the declared gate is a broken
  declaration in that PR.
- **Policy transitions** (base wins for loosening, never for tightening):

  | Base | Head | Applies | Verified |
  |---|---|---|---|
  | none | declaration | head's declaration (adopting) | head's `by` at head |
  | declaration | declaration | **head's** declaration — a rename of the gate updates `by` in the same PR | head's `by` at head |
  | declaration | budgets | **head's budgets, measured** (`adopting`): switching to CES's gate tightens | — |
  | declaration | none (deleted) | base's declaration, plus `the head removes the declaration` in the text | base's `by` at head |
  | budgets | declaration / none | base's budgets, measured (unchanged: a PR cannot escape its own measurement) | — |

  Letting a head declaration replace a base declaration is no loosening: both are trusted the same way, by name.

**Failure classes** — every verification failure is exit 2, with distinct text (#15):

| Condition | Class | Text |
|---|---|---|
| path absent at head; path is a symlink, directory or submodule; `package.json` absent at head; `package.json` not a JSON object; no such script, or empty | **broken declaration** — the claim is false | `UNMEASURED — BROKEN DECLARATION: <what>` |
| `git` cannot read the tree or blob; time limit exceeded | **could not check** — the instrument failed | `UNMEASURED — <git reason>` (as today) |

Both travel as `global` (JSON `global.verdict: "unmeasured"`, with `global.brokenDeclaration: true` for the first
class), so every surface already blocks on them: fleet `block`, ship-train `budget-crossing-unmeasured`, `--report`
exit 2, `/audit-code` HIGH.
- What "verified" means is stated wherever it prints: **the named gate exists; this gate did not run it and measured
  nothing.**

**Outcomes stay distinct** — in the text, the JSON and the exit code (#15, #19):

| Outcome | Text | JSON | Exit | Fleet finding | Train |
|---|---|---|---|---|---|
| measured, pass | per-key verdicts / `clean` | `policy: base\|adopting` | 0 | info per key | pass |
| measured, refused | `REFUSED …` | refused row | 1 | block | refuse |
| could not check | `UNMEASURED — …` | `global` | 2 | block | refuse |
| broken declaration | `UNMEASURED — BROKEN DECLARATION: …` | `global` + `adoptedElsewhere.verified: false` | 2 | block | refuse |
| not adopted | `NOT ADOPTED — …` | `policy: none` | **3** (2 with `--require-config`) | **info** (block with `--require-config`) | pass (unchanged) |
| adopted elsewhere | `ADOPTED ELSEWHERE: <name> (<by>) — … measured nothing` | `policy: elsewhere`, `adoptedElsewhere` | **4** (also with `--require-config`) | info | pass |

- **NOT ADOPTED moves from exit 0 to 3.** Today it shares exit 0 with a measured pass, which is exactly the "green
  having measured nothing" shape. Every caller is in this repo and synced together: `/ship-checked` stops only on 1
  or 2; `/audit-code` maps from the JSON; `/plan`'s `--report` maps 2 → "not measured"; fleet uses JSON findings (exit
  0); ship-train calls the library. CES's own CI runs `--require-config` on a repo that has a policy. No consumer runs
  the synced gate in CI (the consumer-adoption runbook: the synced tree is absent there).
- **`--require-config` accepts a declaration** (exit 4, not 2), as WCA asked: a declaration *is* a config. A CI step
  that wants to pass on it must accept 4 explicitly — it never becomes a silent 0.
- **`--report`** uses the same codes (0 / 2 / 3 / 4). Its "never blocks" property was the exit code; it now lives in
  the /plan step's prose, which names 3 and 4 as non-blocking, and in the gate-contract reason. **`--census`** with a
  declaration is exit 2 ("adopted elsewhere: no budgets here").
- **Migration guidance** (reference doc exit table and `--help`): a wrapper that treats every non-zero exit as failure
  must now handle 3 and 4 explicitly, capturing the code in an `||` list so `set -e` cannot exit first:
  `s=0; node … || s=$?; case $s in 0|3|4) ;; *) exit $s ;; esac`. The ship-checked reference gives that exact shape,
  and the caller-shape test runs it under `bash -e`.

**`newlines` unit.** `measureSize(buf, 'newlines')` counts `0x0A` bytes, so a file `a\nb\n` is 2 (as `wc -l`), where
`lines` says 3. Schema enum gains the value; nothing else changes (#4 no hardcoding: the consumer declares its unit).

## 6. Sustainability Notes

- Assumes a gate is a file or an npm script. A `Makefile` target or a CI job name would need a new verifiable form;
  the schema refuses free text so adding one is a deliberate, tested change.
- "Exists" is not "enforces": the declaration is trusted the way the override line is — printed verbatim, by name, so
  the human sees which gate is claimed. Checking that the named gate runs in CI or a hook is out of scope (§8).
- **Right-sizing.** Band-aid: let a consumer suppress the `NOT ADOPTED` line with a flag (silences without naming who
  enforces). Over-built: run the declared gate and parse its verdict (needs a cross-repo output contract). Chosen: a
  named, existence-checked declaration with its own exit code — the smallest thing that turns "nothing measured, no
  idea why" into "nothing measured here, measured by X, and X exists".

## 7. File-Level Plan

##### 7b. Implementation Phases

**Phase 1 — Library: declaration, verification, unit, exit codes.** Files:
`scripts/lib/budget-crossing/git.mjs` (modify: `entryAt`), `scripts/lib/budget-crossing/config.mjs` (modify: `AdoptedElsewhereSchema`, budgets XOR declaration, `parseDeclaredBy`,
`newlines` unit), `scripts/lib/budget-crossing/evaluate.mjs` (modify: `verifyDeclaration`, `policy: 'elsewhere'` in
`evaluate`/`candidates`/`censusFor`, `exitCodeFor` → `EXIT` codes, `fleetFindings` info for none/elsewhere).

**Phase 2 — CLI.** Files: `scripts/budget-crossing-gate.mjs` (modify: `ADOPTED ELSEWHERE` and `BROKEN DECLARATION`
text, `--report`/`--census` exit codes, `--help` exit table).

**Phase 3 — Tests.** Files: `tests/budget-crossing-gate-cli.test.mjs` (modify: positive controls for measured pass,
NOT ADOPTED = 3, ADOPTED ELSEWHERE = 4 by path and by npm script, broken declaration = 2, both-forms invalid),
`tests/budget-crossing-config.test.mjs` (modify: schema XOR, `by` forms, `newlines` counts),
`tests/budget-crossing-evaluate.test.mjs` (modify: fleet findings for elsewhere/none/broken; train refusal for broken).

**Phase 4 — Surfaces and docs.** Files: `skills/ship-checked/references/budget-crossing.md` (modify: exits 3 and 4 in
the table, card lines), `skills/audit-code/references/budget-crossing.md` (modify: `policy: "elsewhere"` row, broken
declaration row), `skills/plan/references/budget-steering.md` (modify: ADOPTED ELSEWHERE header line),
`skills/plan/gate-contract.json` (modify: `--report` reason text), `docs/reference/budget-second-crossing.md` (modify:
declaration, units, exits, WCA's measured move instance), `docs/runbooks/consumer-adoption.md` (modify: the
declaration option).

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run skills:check`, `npm run skills:size:gate`,
`npm run gates:check`, `npm run plans:index`, the three budget-crossing test files, `npm run guards:preflight`.

## 8. Risk & Trade-off Register

- **Exits 3 and 4 are a breaking change** (plan audit R1 H2, deliberated to LOW: keep the codes). A hand-written caller
  doing `gate || fail` would now fail on a repo without a policy or with a declaration. Mitigation: every known caller
  is enumerated and updated here, the migration shape is documented, and the caller-shape test runs it. The change is
  the point: exit 0 was a pass-shaped "measured nothing".
- **A declaration is trusted.** Nothing proves the named gate enforces a 30-day rule. Printed by name every run.
- **Deferred F1 — move netting (WCA reason 2).** Evidence: WCA trial above, plus the stated limit in
  `docs/reference/budget-second-crossing.md`. Proposed fix for Louis to rule on: credit a source's shrink only up to the
  lines it lost that reappear in the raised key (multiset of trimmed, non-blank lines), so growth is attributed per
  relocated content, not netted against any same-extension shrink. Tracked as a follow-up session proposal and an
  annotation on 7525049e.
- **Deferred F2 — first-match members (WCA reason 1).** No adopter needs it now (WCA declares instead).
- **Not done:** checking that the declared gate is wired into CI or a hook.

## 9. Testing Strategy

Proof plan — each oracle is a red-then-green CLI test against a throwaway repo (`tests/helpers/budget-crossing-repo.mjs`):

| Behaviour | Oracle | Pass condition |
|---|---|---|
| measured pass stays 0 | existing first-raise fixture | exit 0, no NOT ADOPTED / ADOPTED ELSEWHERE text |
| NOT ADOPTED | no policy on either side | exit 3 (2 with `--require-config`), `NOT ADOPTED` printed, no "clean" |
| ADOPTED ELSEWHERE (path) | policy declares `by: scripts/own-gate.mjs`, file committed | exit 4 (also with `--require-config`), names gate and path, says "measured nothing", no "clean" |
| ADOPTED ELSEWHERE (npm) | `by: npm run budgets:check`, script in head `package.json` | exit 4 |
| broken declaration | declared path absent at head; npm script absent | exit 2, `BROKEN DECLARATION` names the missing thing |
| base wins | base budgets, head swaps to a declaration while raising twice | exit 1 (still measured) |
| both forms / bad `by` | schema | exit 2 invalid policy |
| symlink declaration | `by` is a committed symlink to a real file | exit 2 broken (mode `120000`) |
| bad `package.json` | absent; `[]`; script `""` | exit 2 broken, each naming the cause |
| transitions | base decl → head decl with renamed `by`; base decl → head budgets with a second crossing; base decl → head none | 4; 1 (measured from head); 4 + "head removes the declaration" |
| `newlines` unit | `measureSize('a\nb\n')`, `''`, `'a'` | 2, 0, 0 (`lines`: 3, 1, 1) |
| `newlines` end to end | a `newlines` policy, `--report --near-ceiling` on a file whose `wc -l` count is exactly 90% | `NEAR CEILING` at 90% (with `lines` it would read 91%) |
| `--report` / `--census` | elsewhere fixture | `--report` exit 4 with the ADOPTED ELSEWHERE line; `--census` exit 2 |
| fleet | each outcome through `--format fleet-check` | elsewhere/none info; broken block; schema-valid output |
| train | `budgetRefusal` on elsewhere, none, broken reports | null, null, `budget-crossing-unmeasured` |
| caller shape | the ship-checked bash snippet under `bash -e` against fixtures exiting 3 and 4 | completes; against 1 and 2 it stops |

Negative control for the declaration check: the same fixture with the file present (4) and removed (2) — one variable.

## Final-gate items folded in (Gemini R1: approve_with_debt, 0 blocking)

- **G1 (MEDIUM)** — the mode check needs `git.mjs`: `lsTree` drops modes. Chosen: a new `entryAt(run, rev, path)` in
  `scripts/lib/budget-crossing/git.mjs` runs one bounded `git ls-tree -z --full-tree <rev> -- :(literal)<path>` and
  returns `{mode, type, id}` or null, called only in declaration mode. `lsTree` is unchanged. Phase 1 adds
  `scripts/lib/budget-crossing/git.mjs` (modify).
- **G2 (MEDIUM)** — base declaration with an **invalid** head policy (bad JSON, both forms, bad `by`) is exit 2
  `invalid policy at head`, never a fall-back to the base declaration. Test added to the transitions row.
- **G3 (LOW)** — grammar closes the gap: a `by` that starts with `npm` or contains any whitespace must match the
  `npm run <script>` form exactly, else it is a schema error. Test: `npm run`, `npm run a b`, `scripts/a b.mjs` refused.

## Audit trail

- /audit-plan R1 (GPT): H4 M1 → 4 accepted, H2 deliberated to LOW (keep distinct exit codes, document migration).
- R2: 1 HIGH (the `set -e` snippet) accepted and fixed. Acceptance 100% both rounds; stopped at 2 rounds with the
  plan converged to one fixable item.
- Final gate (Gemini, round 1): `approve_with_debt`, 0 blocking; G1–G3 folded in above.
