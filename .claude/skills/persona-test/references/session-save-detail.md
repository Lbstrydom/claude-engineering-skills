---
summary: Phase 6/6b fields and repair.
---

# Session save + correlation summary — detail

The Phase 6 `record-persona-session` command, its payload, and the Phase 6b
read rules stay resident in SKILL.md. This file holds the field semantics and
history behind them, and the manual-repair steps.

`record-persona-session` and `record-correlation` are **side-effecting**: never
re-run or skip on inference; if this session's own output does not show it
completed, stop and report. Reading the response is **read-only/idempotent**
(re-run after a compaction).

## The payload file

`.audit/session-SUFFIX.json` is on disk before the CLI sanitises anything, so
write no secret into it: every URL without its query string and fragment, no
typed input value, no token. Delete it as soon as the command returns, whether
it succeeded or not. Do not keep it to re-post: a lost response does not prove
the session was not saved, and a second post mints a second session.

## Session id — why the CLI mints it

**Let the CLI mint the session ID.** Omit `sessionId` and the CLI mints a
collision-resistant one (`buildPersonaSessionId` — unix seconds + a
`crypto.randomUUID()` suffix) and returns it as `sessionKey`. The old hand-built
`persona-test-<unix timestamp>` shape collided across repos in the same second
and silently overwrote the other repo's session. Pass `sessionId` explicitly
ONLY to re-post an existing session (it is the idempotency key).

## `clickPath` edges

Across the Plan → **Act** → Reflect loop, accumulate **one entry per Act step** that
*moved or activated something* (click / navigate / open / submit) — this is the
path the persona actually reached, which `/nav-audit --bootstrap` seeds its contract
from.

- **Do not include typed input values.** `targetText` is the control's *visible
  label* (e.g. "Add bottle", "Cellar"), never what you typed. The store rejects any
  entry carrying a `value`/`input` key and sanitizes the URL + redacts `targetText`
  server-side — but don't send secrets in the first place.
- Omit the field entirely (don't send `[]`) if you didn't track a path — re-posting
  a session with `clickPath` omitted preserves any path already recorded.
- The store caps the stored path at 40 steps and drops malformed entries; you don't
  need to pre-trim, but keep it to the meaningful navigation steps.

## Response fields

Response `{"ok": true, "cloud": ..., "sessionId": "<uuid>", "sessionKey":
"<persona-test-…>", "existed": bool, "statsUpdated": bool, "statsReason": ...,
"correlationSummary": {...}, "verdictCap"?: {...}}`. `sessionId` is the row's uuid PK — that is the
one later phases pass as `personaSessionId`. `sessionKey` is the minted
`session_id` text, needed only to re-post this same session.
If `statsUpdated: false`, the session is preserved but the persona's
`last_tested_at`/`last_verdict` were NOT updated, and `statsReason` says why:
`no-persona-id` (an ad-hoc persona not in the registry — pass the registered
id when one exists), `stats-write-failed` (the update threw; see stderr), or
the rare `persona-not-found` (the persona was deleted mid-run). No reconciler
back-fills these fields; do not report them as self-healing.

## Phase 6b — the correlator became automatic (2026-07-13)

**As of 2026-07-13 this step is deterministic, not agent-discretionary.**
`record-persona-session` (Phase 6) runs the correlator automatically —
immediately after the session commits, matching every P0/P1 finding against
recent audit findings for the repo and writing `persona_audit_correlations`
rows itself. There is nothing to emit here; **do not call `record-correlation`
per finding** — that CLI now exists only for manual repair (see below), and
calling it redundantly for a finding the auto-correlator already wrote only
rewrites that row (same session, hash and `auditFindingId`). A different
`auditFindingId` adds a second row, a legitimate additional correlation — see
the schema's multi-row-per-pair note in `references/audit-correlation.md`.

## `correlationSummary` shape and fields

```json
{
  "attempted": true,
  "reason": null,
  "candidates": 4,
  "route": 1, "fuzzy": 1, "missed": 1,
  "skippedExisting": 0,
  "malformed": 0,
  "writeFailed": 0,
  "matcherVersion": 2
}
```

`route` counts matches whose file axis came from the finding's page URL naming
the audited file (`/score_entry` ↔ `2_score_entry.py`); `fuzzy` counts
matches on path/keyword token overlap alone. There is no `exact` tier since
matcher v2 — it compared two identities that could never be equal.

`malformed > 0` means
some P0/P1 findings were missing `element`/`observed` and were quarantined —
never hashed or matched (a missing-field finding degrading to a shared empty
identity would collide with every other malformed finding, corrupting ground
truth — quarantine is correct, not a bug).

## Manual repair — background

The auto-correlator's keyword matcher has real recall limits — a paraphrased
symptom description can miss a real audit finding it should have
matched. The store automatically retires the stale `audit_missed` row
when you supply a real `auditFindingId` — you never need to clean it up
yourself. `audit_false_positive` and `severity_overstated` require
human judgment (a flagged issue that couldn't be reproduced) and are
never auto-emitted.

The finding-hash contract is unchanged in spirit but the ALGORITHM changed
(2026-07-13): `personaFindingHash()` now lives in
`scripts/lib/persona/audit-correlator.mjs` — see the updated formula in
`references/audit-correlation.md` (the old `sha256(element+observed+code)`
inline formula is retired; compute it the same way the auto-correlator does
so a manual repair's hash matches the auto-emitted row it's correcting).

- Idempotent: the writer dedupes on `(persona_session_id, persona_finding_hash,
  audit_finding_id)`, so re-running is safe. Supplying a real `auditFindingId`
  for a hash that previously auto-emitted `audit_missed` automatically retires
  that stale NULL-match row — no separate cleanup step.

## Manual repair steps (Phase 6b)

Compute `personaFindingHash()` the same way the auto-correlator does
(`references/audit-correlation.md`) so the repair matches the row it corrects.
**When one of the two repair cases applies, run exactly one command per
finding being corrected** — payload via a Write-tool file under `.audit/`
passed as `--payload-file`, not a shell-quoted `--json` string or heredoc
(`references/shell-safe-payloads.md` §Manual correlation repair):

1. Write `.audit/correlation-repair-SUFFIX.json` (`SUFFIX`: 8 random hex
   characters, per invocation) with the Write tool:
   ```json
   {
     "personaSessionId": "the sessionId from Phase 6",
     "personaFindingHash": "personaFindingHash() of the persona finding",
     "personaSeverity": "P0|P1",
     "auditFindingId": "the matching audit_findings.id, or omit if none",
     "auditRunId": "the matched run id, or omit",
     "correlationType": "confirmed_hit | audit_missed | severity_understated | audit_false_positive | severity_overstated",
     "matchScore": 0.0,
     "matchRationale": "one line"
   }
   ```
2. Pass the path (do not pipe: PowerShell 5.1 corrupts non-ASCII text):
   ```bash
   node scripts/cross-skill.mjs record-correlation --payload-file .audit/correlation-repair-SUFFIX.json
   ```

Idempotent (dedupes on session + hash + audit finding). Do **not** loop this
over every P0/P1 finding. See §Manual repair — background, above,
and `references/audit-correlation.md` for the classification rules.

## Building `clickPath` (reachability evidence for `/nav-audit`)

One entry per Act step that *moved or activated something* (click / navigate /
open / submit):

```json
{ "step": <1-based step number>,
  "action": "click|navigate|type|fill|select|hover|scroll|press|submit|wait",
  "url": "<the page URL AFTER the step settled>",
  "targetText": "<visible label of the control you acted on, ≤80 chars, or null>" }
```

`targetText` is the control's visible label — typed input values stay out of
the payload. Omit the field (not `[]`) if you tracked no path.
See §`clickPath` edges above.

## Reporting the summary (Phase 6b)

Echo the counts — `candidates`, `route`, `fuzzy`, `missed`, `skippedExisting`,
`malformed`, `writeFailed` — into the report.

Use `record-correlation` **only** to:
1. **Repair a false auto-emitted `audit_missed`** into a real match (supplying
   a real `auditFindingId` retires the stale row automatically).
2. **Emit `audit_false_positive` or `severity_overstated`** — human-judgment
   types, never auto-emitted.

## Reading attempted and reason

`attempted: false` means the correlator didn't run at all — `reason` says why
(`disabled-by-flag`, `no-repo-identity`, `no-p0p1-findings`,
`p0p1-shape-mismatch`, `session-write-failed`). **`p0p1-shape-mismatch` is
never benign**: you declared `p0Count`/`p1Count` above zero but not one entry
in `findings` carried a `severity` of `P0`/`P1`, so nothing could be
correlated. Fix the payload and re-post — every finding needs `severity`
(see Phase 3), not a differently-named field. `attempted: true` with a `reason` still set
(`no-candidate-runs`, `candidate-read-failed`, `existence-check-failed`) means
it tried but couldn't compare against anything real — in BOTH cases, **zero
correlation rows were written**, which is correct (an empty candidate set is
not evidence of an audit miss — never treat it as one). `malformed > 0`
(findings missing `element`/`observed`) were quarantined, correctly.
`writeFailed > 0` is the one state
worth flagging loudly in the debrief (a real DB write failed for some
findings; already logged to stderr by the correlator).
