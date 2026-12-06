# Plan: Post-cap audit-delta routing (per-repo opt-in)
- **Date**: 2026-12-06
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend (CLI + skill prose; no UI)
- **Target domain(s)**: `audit-orchestration`

## 1. Context Summary

Stack `js-ts`, scope `backend`. Louis (2026-12-06, relayed by WCA): *"Yes but ces should make this right?"* — the
wine-only practice of auditing small post-cap commits with `audit-delta.mjs` (#612) becomes a CES rule, opt-in per repo.

**What exists today**

- `scripts/audit-delta.mjs` (e61fec2c) audits `<from>..<head>` for a small commit after a finished audit. It needs
  `--from <audited-sha>` by hand; `scripts/lib/audit/delta-run.mjs` reads the parent evidence from
  `.audit/last-audit-run.json` (`GATE_EVIDENCE_RELPATH`, `scripts/lib/audit/gate-evidence.mjs:44 (e61fec2c)`), whose
  `auditedSha`/`auditedTree` name the last audited round. Refusal semantics live in
  `scripts/lib/audit/delta-verify.mjs` (`DELTA_EMPTY` at `:85`, `DELTA_OVER_SIZE`, governance/sensitive paths, …).
- A capped round (exit 4) writes **no** gate evidence (`round-cap-and-structural-card.md` §The cap is enforced in
  code), so after a CAP the marker still names the last round that ran — exactly the `<from>` a delta needs. The final
  gate (`gemini-review.mjs`, hard 2-round cap) never rewrites the marker, so commits made to answer a final-gate round 2
  are also "after the audited sha".
- The structural-or-stop card is rendered by `renderStructuralCard` (`scripts/lib/audit/structural-card.mjs:308
  (e61fec2c)`) and built by `buildStructuralCard` (`:549`), used by both `scripts/audit-structural-card.mjs` and
  `openai-audit.mjs`'s cap refusal. Its "Human call" block lists STOP / STRUCTURAL / CONTINUE and says nothing about
  commits after a STOP.
- `skills/audit-code/references/delta-verify.md` documents the CLI as a manual tool; `skills/audit-code/SKILL.md` only
  routes a cap to "a human call; then REQUIRED Step 7".
- Consumer-owned config precedent: `.audit-loop/budget-crossings.json` (`scripts/lib/budget-crossing/config.mjs:17
  (e61fec2c)`): a Zod `strictObject`, "consumer-owned: no sync list names it", absence = not adopted.

**Code Trace**: cap refusal `openai-audit.mjs` → `buildStructuralCard` `structural-card.mjs:549` →
`renderStructuralCard` `:308` (Human-call block `:355-362`). Delta: `audit-delta.mjs:main` → `runDelta`
`delta-run.mjs` → `evaluateDelta` `delta-verify.mjs:85` → `formatDeltaNote` (the `Audit-Delta:` line).

**Neighbourhood considered**: `get-neighbourhood` (coverage `verified`) returned only `review`-band hits inside
`structural-card.mjs` (`defaultReadProposals`, `readMatchingCard`, `isCorroborated`) — nothing occupies "read an
opt-in and route post-cap commits". Proceed greenfield.

## 2. Proposed Architecture

```mermaid
graph LR
  CFG[".audit-loop/post-cap-delta.json<br/>(consumer-owned)"] --> POL["post-cap-route.mjs<br/>readPostCapPolicy / decidePostCapRoute"]
  EV[".audit/last-audit-run.json<br/>auditedSha"] --> POL
  POL --> CARD["structural-card.mjs<br/>renderStructuralCard: 'After a STOP' line"]
  POL --> CLI["audit-delta.mjs --post-cap"]
  CLI --> RUN["delta-run.mjs runDelta (unchanged)"]
  RUN --> LINE["Audit-Delta: PASS ... (PR body)"]
  RUN -->|exit 2/3/5| HUMAN["human call"]
```

**One new pure-ish module, `scripts/lib/audit/post-cap-route.mjs`** (#1 single source of truth, #2 SRP):

- `POST_CAP_DELTA_CONFIG = '.audit-loop/post-cap-delta.json'`.
- `PolicySchema = z.strictObject({ _description: z.string().optional(), enabled: z.boolean() })` — `enabled` is
  **required**, so `{}` is an error, not a silent off (#13).
- `readPostCapPolicy({ root })` (`root` = `git rev-parse --show-toplevel`, resolved once by a shared `resolveRepoRoot(cwd)` in this module and used by the card, the CLI and the marker read, so a subdirectory invocation sees the repo's opt-in — R1 M1) → `{ enabled: false, source: 'absent' }` | `{ enabled, source: 'config' }` |
  `{ enabled: false, source: 'invalid', error }`. Off by default; an unreadable/invalid file is OFF **and says so**
  (fail closed, never silently).
- `decidePostCapRoute({ policy, evidence, facts })` (pure; a seventh action `not-capped` (`NOT_AT_CAP`, exit 2) refuses an audit with no stop evidence, and a marker is checked for well-formedness first: audit R1 H1/H3/H4; `facts = { headSha, headTree, branch, sidRunId, sidAuditedSha }` is gathered by the CLI via git and the SID's result file, so the function never reads git; any fact that is null/unresolvable, incl. a detached HEAD, yields `unresolved`, a human call) → `{ action, reason }` where `action` ∈
  `off` (not opted in / invalid) · `unresolved` · `foreign-evidence` (`EVIDENCE_RUN_MISMATCH` / `EVIDENCE_BRANCH_MISMATCH`) · `no-evidence` (no marker or no `auditedSha`) · `nothing` (HEAD == auditedSha) ·
  `delta` (`from: evidence.auditedSha`). **Marker binding (R1 H1, R3 H1):** `--post-cap` requires `--sid <SID>` (the capped audit's session id, which the skill
  flow holds). The CLI reads that SID's latest `.audit/<SID>-r<N>-result.json` (a capped round writes none, so this is the
  last round that ran) for `_cloudRunId` and `_auditedSha`, and trusts the marker only if `marker.runId == _cloudRunId`
  and `marker.auditedSha == _auditedSha` (else `foreign-evidence`, `EVIDENCE_RUN_MISMATCH`, a human call). So an unrelated
  later same-branch audit that overwrote the marker is refused, and `NOTHING_AFTER_AUDIT` is only reachable for the
  capped run's own marker. Also the marker's `auditedBranch` must equal the checked-out branch; `runDelta`'s existing validation then requires
  `auditedTree` == `from`'s tree and `from` an ancestor; `nothing` requires HEAD's tree == `auditedTree`, never just a
  sha match. The printed `Audit-Delta:` line names the run id, and the PR body cites it next to the capped audit's own
  line, so the coordinator can check it is the capped run's marker.
- `renderPostCapCardLines(policy)` → the card lines (below). Policy text is owned here, not duplicated in the card.

**`audit-delta.mjs --post-cap`** (#3 extend the existing CLI, no new entry point → no sync-list change): `--from`
becomes optional with `--post-cap`; the CLI reads the policy and the marker and:

| decision | output | exit |
|---|---|---|
| `off` | `{ok:false, code:'NOT_OPTED_IN', note}` — note says absent/disabled; for an invalid file `code:'POLICY_INVALID'` and the note carries the parse error | 2 |
| `no-evidence` | `{ok:false, code:'NO_AUDIT_EVIDENCE'}` | 1 (cannot run) |
| `nothing` | `{ok:true, code:'NOTHING_AFTER_AUDIT'}`, no `Audit-Delta:` line | 0 |
| `foreign-evidence` | `{ok:false, code:'EVIDENCE_BRANCH_MISMATCH'}` | 2 |
| `unresolved` | `{ok:false, code:'UNRESOLVED_GIT_STATE'}` (detached HEAD, unresolvable branch/tree, `--sid` with no result file → `NO_SID_RESULT`) | 1 |
| `delta` | exactly today's `runDelta` with `from = auditedSha` (PASS/REFUSED/UNMEASURED/FAIL, same exits) | 0/2/3/5 |

`--post-cap` with an explicit `--from` is refused (`--from` and `--post-cap` are exclusive, and `--post-cap` requires `--sid`): one source for `<from>`.
`from` is **always the marker's `auditedSha`**, so a second post-cap commit re-audits the whole range from the audited
sha (cumulative and conservative: every size cap applies to the whole range; no chain bookkeeping). The
`Audit-Delta:` line goes to stdout inside the JSON (`note`, as today) and, on PASS, also to stderr verbatim so the
skill can paste it.

**The card** (`renderStructuralCard`, code mode only — a plan audit has no commits to route): after the Human-call
block, one line from `renderPostCapCardLines`:

- opted in: `After a STOP: commits after the audited sha → node scripts/audit-delta.mjs --post-cap --sid "$SID" --plan "$PLAN_FILE";
  paste its Audit-Delta: line in the PR body. Over its limits (exit 2/3/5) → human call.`
- off: `After a STOP: post-cap delta routing is OFF for this repo (opt in: .audit-loop/post-cap-delta.json
  {"enabled": true}); commits after the stop are a human call.`
- invalid: `… post-cap delta routing UNREADABLE (<error>) — treated as OFF; commits after the stop are a human call.`

`buildStructuralCard` reads the policy once (`cwd`) and stores `card.postCapDelta = { enabled, source, error? }`;
the renderer stays pure (#11 testability).

**Skill flow** (`skills/audit-code/SKILL.md`, net-neutral size): the cap row and Step 7 gain one pointer —
"Commits after a CAP or a final-gate round 2: `references/delta-verify.md` §Post-cap routing". The new section in
`delta-verify.md` (well under 12K) states the rule:

1. Trigger: the audit stopped CAPPED (GPT exit 4) or the final gate hit its 2-round cap, and commits landed after the
   marker's `auditedSha`.
2. Opted in → run `node scripts/audit-delta.mjs --post-cap --sid "$SID" --plan "$PLAN_FILE"`. Exit 0 with `code: PASS` prints an
   `Audit-Delta:` line: paste it in the PR body next to the audit's line. Exit 0 with `NOTHING_AFTER_AUDIT` prints no
   line and needs none. Every other outcome (exit 1 `NO_AUDIT_EVIDENCE`, exit 2, 3, 5) is a human call.
3. **Boundary (human calls, never automated):** stopping at the cap itself (STOP/STRUCTURAL/CONTINUE); any exit other
   than a PASS or NOTHING_AFTER_AUDIT 0 (1, 2 incl. `NOT_OPTED_IN`/`POLICY_INVALID`/`DELTA_*`, 3, 5); and the merge decision. A refusal never makes a change pass.
   **Model (Louis, 2026-12-06):** the delta audit runs on GPT only: `audit-delta.mjs` calls `openai-audit.mjs`, whose
   `latest-gpt` sentinel resolves to gpt-6.1-terra. No Claude/Sonnet reviewer and no final-gate pass is added to the
   delta path; the documented boundary says so.
4. Opt-in recipe for a consumer: commit `.audit-loop/post-cap-delta.json` `{"enabled": true}`. CES itself does not
   opt in in this PR (Louis's call); wine opts in in its own PR.

`gate-contract.json` gains one entry binding the stated "off by default" rule to `post-cap-route.mjs` and its test.

## 6. Sustainability Notes

- Right-sizing — **band-aid**: a sentence in the card telling the operator to remember audit-delta (no opt-in, no
  `<from>` discovery; stays a wine habit). **Over-engineered**: a general `.audit-loop/config.json` policy framework
  with per-skill keys, or a ship-time hook that auto-runs deltas. **Chosen**: one consumer-owned file with one key,
  read by one module, plus one flag on the existing CLI — the current requirement is "on for wine, off elsewhere".
- If more audit-loop knobs appear later, the module's reader is the seam to migrate to a shared config file.
- Assumption: the gate-evidence marker keeps naming the last audited round after a cap (true by construction: a
  refused round writes no evidence). If that changes, `no-evidence`/wrong `from` would surface as
  `DELTA_PARENT_UNAUDITED`, never a pass.

## 7. File-Level Plan

- `scripts/lib/audit/post-cap-route.mjs` (create) — `POST_CAP_DELTA_CONFIG`, `readPostCapPolicy`,
  `decidePostCapRoute`, `renderPostCapCardLines`. Imports `zod`, `node:fs`, `node:path`. Imported by
  `scripts/audit-delta.mjs` and `scripts/lib/audit/structural-card.mjs`.
- `scripts/audit-delta.mjs` (modify) — exports `mapDeltaOutcome`; `--post-cap` flag, mutual exclusion with `--from`, read marker
  (`GATE_EVIDENCE_RELPATH`) + policy, map decision to output/exit, echo the PASS line to stderr.
- `scripts/lib/audit/structural-card.mjs` (modify) — read policy in `buildStructuralCard`, carry it on the card,
  render the line in code mode.
- `skills/audit-code/references/delta-verify.md` (modify) — §Post-cap routing (rule, boundary, opt-in recipe,
  `--post-cap` exit table); update `summary:` and the SKILL.md index row together if the summary changes.
- `skills/audit-code/SKILL.md` (modify, net-neutral chars) — pointer in the cap row / Step 7.
- `skills/audit-code/gate-contract.json` (modify) — `post-cap-delta-opt-in` entry.
- `tests/post-cap-route.test.mjs` (create) — policy reader + decision + card lines.
- `tests/audit-delta-run.test.mjs` or a new `tests/audit-delta-post-cap.test.mjs` (create) — CLI `--post-cap` in a
  temp git repo: off → exit 2 `NOT_OPTED_IN`; on + HEAD==audited → 0 `NOTHING_AFTER_AUDIT`; `--from` + `--post-cap`
  refused; on + one commit → reaches `runDelta` (check-only path, no spend); a unit test of an exported `mapDeltaOutcome(out)` (PASS/REFUSED/UNMEASURED/FAIL/error → output, exit code, PASS-only stderr echo) with an injected `runDelta` stub covers every outcome and runner-error propagation (R1 M3); branch-mismatch marker → exit 2; marker run id ≠ the SID result's `_cloudRunId` → exit 2 `EVIDENCE_RUN_MISMATCH`; detached HEAD → `unresolved`; run from a subdirectory finds the opt-in.
- `tests/structural-card.test.mjs` (modify) — the three card lines; plan mode prints none.
- `scripts/lib/bundle-deps.json` (regenerate) — new lib module enters `audit-delta.mjs`'s sync closure.

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run bundle:deps`, `npm run skills:check`,
`npm run skills:size:gate`, `npm run gates:check`, targeted `node --test`, `npm run guards:preflight`.

## 8. Risk & Trade-off Register

- **`from` = marker sha, re-audited cumulatively**: a second post-cap commit spends a second (bigger) delta rather
  than chaining. Accepted: simpler, conservative, and the size caps bound it.
- **Marker overwritten by a later unrelated audit** in the same checkout: refused by the SID↔marker run-id match, the
  branch check and `runDelta`'s tree validation (R3 H1); the run id also appears in the PR line.
- **Invalid config reads as OFF**: safe direction (human call), and printed, so not silent.
- **Deferred**: no ship-time enforcement that a post-cap PR carries an `Audit-Delta:` line (the coordinator checks,
  as today). Deferred as a true scope boundary: this plan routes; merge policy stays human.

## 9. Testing Strategy

Unit: `readPostCapPolicy` (absent / `{enabled:true}` / `{enabled:false}` / `{}` / malformed JSON / unknown key),
`decidePostCapRoute` (all six actions: off, no-evidence, unresolved, foreign-evidence, nothing, delta), `renderPostCapCardLines` (three variants). CLI integration in a temp repo
with a fabricated marker (no network: `--check-only` for the `delta` path). Card: code mode carries the line, plan
mode does not.

**Proof plan**: each new guard seen red first — e.g. `{}` config must fail validation (remove `enabled` required →
test goes red); `--post-cap` with policy off must exit 2 (invert the check → red). Pass condition: all named tests
green, `skills:check`/`gates:check`/`skills:size:gate` green.

## Audit trail

- /audit-plan SID audit-plan-1796544152150-338212: R1 H2 M3, R2 (plan unchanged by an edit error, re-found same), R3 H2 after fixes; every finding accepted and fixed (acceptance ~100%). Round 4 hit the soft cap (exit 4 CAPPED, card written): a human call, not overridden; the plan was productive at the cap, so the stop is the cap, not convergence. Final gate (gemini-4-neon, round 1): CONCERNS, approve_with_debt, 1 non-blocking MEDIUM (six-action contract), folded in above.
