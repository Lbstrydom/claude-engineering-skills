---
summary: Duplication wave.
---

# Duplication wave (Wave 5, automatic)

Alongside the 5 core passes, `/audit-code` always runs a mechanical
**duplication** check. It parses the working tree in process (no store, index,
embeddings or subprocess), picks look-alike pairs for each new/changed function
by code overlap plus name, and has the model judge them in batches. A kept pair
becomes a `[Duplication]` finding that gates convergence like `quickfix`
(`is_quick_fix`). Identical copies (25+ tokens, or 6+ lines between two test
files) are reported without asking the model; at most 10 matches are shown per
review (test-copies-production first), the rest are listed in the result JSON,
as are pairs the model dropped (`_duplicationReview` in the round JSON). Only top-level functions are read, not code
inside `it`/`test`/callbacks. A pair whose copy was edited since the base is
flagged: keep it if the other copy needs the same change.
**Scope**: JS/TS-family files (`.js .jsx .mjs .cjs .ts .tsx`, ts-morph); other
languages are outside coverage, never "clean". Sensitive paths are never read.
Anything the wave could not cover (oversized or unparsable file, matches past a
limit) makes it `unmeasured`, never a clean line.

## Suppressing an intentional duplicate

Put a pragma immediately above the declaration, on EITHER side of the pair:

```js
// @duplicate-justification: target=scripts/lib/nav/schema.mjs:sha256 reason=nav-audit and visual-audit are deliberately independent sister lenses (AGENTS.md), not accidental duplication
```

It silences that pair only, unless the changed copy has drifted from the other
since the base. Matching accepts any comment syntax (`//`, `#`, `/* */`,
`<!-- -->`). Test files are scanned, so a pragma in one is read too; the repo-wide stale-pragma sweep skips `*.md`. A `target` that no longer exists gives a
`[Duplication] Orphaned suppression pragma` finding.

## Opting out

`--passes <csv>` omitting `duplication` skips it for one run. No `.env` var and
no store are needed.

Plan: `docs/plans/duplication-wave-live-matching.md`.
