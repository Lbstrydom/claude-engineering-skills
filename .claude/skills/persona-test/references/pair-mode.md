---
summary: Pair mode steps and diff.
---

# Pair mode (`--pair`) — detail

Steps P1–P6 (parse, run A then B with a fresh cache-bust each, the overlap
rule, the worse-of OVERALL) are here; Step P7 (the `link-persona-pair` command)
is in SKILL.md. The report fence and the background follow the steps.

## Steps P1–P6

<!-- host-contract: input-acquisition; grammar=subcommand; empty=default -->
_This site: `subcommand` — absence of `--pair` is a normal single-persona run — do not infer pair mode from two persona names being mentioned._

P1, P4 and P5 are **read-only/idempotent** (re-run after a compaction). P2, P3
(browser runs that save sessions) and P7 are **side-effecting**: never re-run or
skip on inference; if this session's own output does not show it completed, stop
and report.

Two opposed personas surface disjoint findings. See §Why pair mode exists, below.

### Step P1 — Parse pair arguments

Parse from `$ARGUMENTS`:

<!-- host-contract: input-acquisition; grammar=subcommand; empty=ask-and-stop -->
_This site: `subcommand` — both personas must be quoted after `--pair`; one missing prints usage and stops._

1. **persona_a** — first quoted string after `--pair`
2. **persona_b** — second quoted string
3. **url** — URL in remaining args (or `PERSONA_TEST_APP_URL` env)
4. **focus** — anything after the URL

Required: both personas + url. If missing, output usage and STOP.

### Step P2 — Run persona A end-to-end

Run **Phases 0c → 6c** for persona A as if it were a solo run (its own Phase 1a
device resolution). Capture:
- `report_a` (Phase 5 report text)
- `findings_a` (the structured findings array used in Phase 5)
- `verdict_a`
- `session_id_a` (from Phase 6, may be null if memory disabled)

Then close the browser session (`browser_close`) — persona B gets a fresh
context, including a fresh cache-bust in Phase 1b. **Do not skip the
cache-bust for persona B** — it's not redundant; the browser context was
torn down.

### Step P3 — Run persona B end-to-end

Same flow for persona B. Capture `report_b`, `findings_b`, `verdict_b`,
`session_id_b`.

### Step P4 — Diff the findings

Two findings overlap if **either**:
- Same `element` selector AND same `severity`, OR
- Jaccard similarity of `observed` text ≥ 0.6 (token-level after lowercasing
  + stripping punctuation; ignore stopwords)

Classify each finding into:
- **CONSENSUS** — overlapping pair from A and B (high signal — both saw it)
- **A-ONLY** — finding from A with no overlap in B (coverage signal — A's expertise caught it)
- **B-ONLY** — finding from B with no overlap in A (coverage signal — B's expertise caught it)

### Step P5 — Emit pair report

Print both solo reports in full, then the `PAIR DIFF` fence (both devices and
verdicts in the header; CONSENSUS / A-ONLY / B-ONLY; overlap rate
`consensus / (consensus + a_only + b_only)`). See §Step P5 — the pair report fence, below, before rendering it.

OVERALL uses the solo vocabulary, and is the worse of the two solo verdicts
(`Blocked` > `Needs work` > `Ready for users`): the pair is ready for users
only when both personas' runs independently are — including each one's
lifecycle conjunct.

### Step P6 — Skip the secondary debrief

Each solo run already produced a Phase 5b debrief; do not write a pair debrief.

## Why pair mode exists

**Why pair mode exists**: two personas of opposed expertise surface disjoint
findings — in the wine-cellar-app session that motivated this feature,
Elena (sommelier) and Martha (newer drinker) overlapped on exactly 1 of
~12 findings. Solo runs miss half the issues an opposed-expertise pair
catches. Pair mode formalises that.

## Step P5 — the pair report fence

After both solo reports (printed in full so the reader sees per-persona
context), append:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  PAIR DIFF — <persona_a> ∥ <persona_b>
  URL: <url>
  Focus: <focus or "exploratory">
  A device: <preset_a> <WxH>   B device: <preset_b> <WxH>
  A verdict: <verdict_a>   B verdict: <verdict_b>
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━

CONSENSUS (<n>) — both personas saw these
────────────────────────────────────────────────────
  [P<n>] <title>
     A's framing: <observed_a — first 80 chars>
     B's framing: <observed_b — first 80 chars>
     Fix: <merged fix or A's if identical>

A-ONLY (<n>) — caught by <persona_a>'s expertise
────────────────────────────────────────────────────
  [P<n>] <title> — <observed_a — first 100 chars>
  ...

B-ONLY (<n>) — caught by <persona_b>'s expertise
────────────────────────────────────────────────────
  [P<n>] <title> — <observed_b — first 100 chars>
  ...

COVERAGE METRIC
────────────────────────────────────────────────────
  Overlap rate: <consensus / (consensus + a_only + b_only)>
  Interpretation:
    < 0.20  — Strong disjoint coverage. Both personas were the right call.
    0.20–0.50 — Healthy mix of consensus + coverage.
    > 0.50 — High overlap. Consider picking more dissimilar personas next time.

OVERALL: <Ready for users | Needs work | Blocked>
  Reason: <one sentence — the WORSE of verdict_a and verdict_b>
```

## Step P6 — why no pair debrief

Each solo run already produced a Phase 5b debrief. Don't generate a third
"pair debrief" — the two debriefs side-by-side are the artefact. Pair mode
is about finding-level diff, not narrative synthesis.

## Step P7 — responses and refusals

`overlapRate` is optional — the CLI derives it from the three counts and
REFUSES a supplied value that disagrees with them, so send the counts you
printed in Step P5. Response `{"ok": true, "cloud": true, "pairId": "<uuid>",
"overlapRate": <n>}`. A refusal exits 1 with a code naming it:
`PARENT_NOT_FOUND` (a session id matches no row) or `PARENT_NOT_OWNED` (the
sessions belong to different repos, or not to this one). With the cloud store
off it returns `{"ok": true, "cloud": false, "pairId": null}` — say in the
report that the pairing was not persisted rather than implying it was.
