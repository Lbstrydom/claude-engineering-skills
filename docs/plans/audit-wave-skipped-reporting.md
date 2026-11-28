# Plan: A route-less audit wave reports itself SKIPPED, never as 0 findings
- **Date**: 2026-11-28
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (js-ts) — principle set: `engineering-principles.md`
- **Target domain(s)**: `arch-memory`, `audit-orchestration`, `shared-lib`
- ⚠ **Cross-domain work** — touches >1 domain; the crossings are intentional (an oracle in `shared-lib`, read by an `arch-memory` query and an `audit-orchestration` wave).

## 1. Context Summary

**Field evidence.** A consumer ran three code audits with `AZURE_OPENAI_ENDPOINT` blanked (a workaround #548
has since made unnecessary: under `AUDIT_ROUTE=direct` embeddings keep the Azure route). The duplication wave
needs an embedding route that lands in the vector space the architectural index was built in; it ran on none
of the three audits, and no summary line, banner or final-gate envelope said so.

**What exists today** (all read at `c622c845`):

- The duplication wave already has an `unavailable` state with a reason and a `_wave` record:
  `scripts/lib/audit/duplication-pass.mjs:107` (`c622c845`) sets `waveRan = 'unavailable'` and the summary text
  `Duplication: SKIPPED (unavailable — …)`; `waveRecord` (`scripts/lib/audit/wave-eligibility.mjs:62`) carries
  it into the coverage ledger, `_coverage.waves` (`scripts/lib/audit/file-coverage.mjs:164`, schema;
  `:571`, builder). `finding-assembly.mjs:236-244` collects every wave's record.
- **Nobody reads `_coverage.waves`.** `formatCoverageSuffix` (`scripts/lib/coverage-format.mjs:51`) words files,
  required subjects and unrecognised types, never waves. It is the ONE wording used by the summary line
  (`formatAuditSummaryLine`, `scripts/lib/audit/findings-pipeline.mjs:398`), the converged banner
  (`scripts/audit-loop.mjs:425`) and the final-gate coverage block (`coverageBlockFor`,
  `scripts/lib/final-review/envelope.mjs:95`). The census exists; it has no reader. That is the silent drop:
  `Verdict: PASS | H:0 M:0 L:0 | 40s`, byte-identical to a run where duplication looked and found nothing.
- **A missing embedding route is not asked about up front.** `runDuplicationAnalysis`
  (`scripts/lib/audit/duplication-detector.mjs:167`) reads the snapshot, extracts symbols on both sides, then
  embeds per candidate. The route question is only answered by `generateIntentEmbedding`
  (`scripts/lib/neighbourhood-query.mjs:105`) THROWING (provider/provenance `EMBEDDING_MISMATCH`), or
  `embedText` throwing `EMBED_FAILED` (`scripts/lib/embed-text.mjs:235`, no Gemini key). Either throw lands in
  the detector's catch-all (`duplication-detector.mjs:332`) as `state:'failed'`, which the pass turns into a
  generic MEDIUM "detector failed — see local logs" finding (`duplication-report.mjs:219`). So the route case
  reads either as nothing (when an earlier `unavailable` fires) or as an internal crash plus a MEDIUM the
  author cannot fix in code. Neither is "skipped: no embedding route".
- **The provider-availability oracle** (`scripts/lib/provider-availability.mjs`, `resolveProviderAvailability`)
  answers "does a route exist?" for chat voices only; its own docblock (`:15`) says embeddings keep
  `azureConfig` in every process (#548). There is no embed-route answer anywhere except as a throw.

**Code Trace.** `runLegacyProductionAudit` → `shouldRunPass('duplication')`
(`legacy-production-audit.mjs:1431`) → `runDuplicationPass` (`duplication-pass.mjs:44`) →
`runDuplicationAnalysis` (`duplication-detector.mjs:167`) → `a.getRepoId` / `a.getActiveSnapshot` →
`a.extractSymbolsForFiles` → per candidate `a.embedText` → `generateIntentEmbedding`
(`neighbourhood-query.mjs:105`) → `embedText` (`embed-text.mjs:167`). Back up: report → `_wave`
(`duplication-pass.mjs:184`) → `assembleFindings` passRegistry → `buildCoverageReport({waves})`
(`finding-assembly.mjs:245`) → `_coverage` → `formatAuditSummaryLine` (`openai-audit.mjs:395`) /
`countFindings().coverage` → converged banner (`audit-loop.mjs:425`) / `coverageBlockFor` (envelope).

**Which other passes can drop on a missing route or credential?** Measured from the code, not assumed:

| Pass / wave | Needs beyond the audit's own GPT route | Today on absence |
|---|---|---|
| duplication | embedding route + arch-memory store | `unavailable` (store) / `failed` (route) — record unread |
| adjacency | the audit's own GPT route only (bouncer) | n/a — no GPT route ⇒ the whole audit refuses to start |
| orphan-introduced, event-wiring-symmetry | local graph / files | `SKIPPED_*` state → wave `unavailable` — record unread |
| architecture | observed graph (DB, gitignored) | `SKIPPED_NO_GRAPH` — not a wave; its registry `summary` already names it |

So the only pass that can drop on a missing ROUTE is duplication; the waves that drop on a missing
precondition (store, graph) share the same unread `_coverage.waves` record. The one shared path is therefore
**the wave record + its one reader**, not a new per-pass mechanism.

**Patterns reused**: `waveRecord` / `_coverage.waves` (the census), `formatCoverageSuffix` (the one wording),
the provider-availability oracle file. **New**: one oracle function, one wave-rendering helper.

**Neighbourhood considered** (`get-neighbourhood`, k=8): every hit `review` band (below this repo's noise
floor) — `formatCoverageSuffix`, `requiredSubjectsLine`, `resolveProviderAvailability`,
`runDuplicationAnalysis` — i.e. the files being extended, no sibling implementation to reuse.

## 2. Proposed Architecture

```mermaid
sequenceDiagram
  participant Pass as runDuplicationPass
  participant Det as runDuplicationAnalysis
  participant Or as resolveEmbedRoute (provider-availability)
  participant Cov as _coverage.waves
  participant Fmt as formatCoverageSuffix
  Pass->>Det: changed files
  Det->>Det: repoId + active snapshot
  Det->>Or: snapshot.activeEmbeddingModel
  Or-->>Det: {available:false, reason}
  Det-->>Pass: state unavailable, reason "no embedding route — …"
  Pass->>Cov: _wave {state: unavailable, reason}
  Cov->>Fmt: waves not measured
  Fmt-->>Pass: "skipped: duplication (no embedding route — …)" on summary line, banner, final gate
```

**D1 — One embed-route oracle** (#5 single source of truth, #16 graceful degradation). Add
`resolveEmbedRoute(activeModel, {azure, env})` to `scripts/lib/provider-availability.mjs`, returning
`{available, route:'azure'|'public'|null, code:null|'NO_ROUTE'|'EMBEDDING_MISMATCH', reason}`. It asks
whether a route exists **into the index's vector space**, never whether a public env var is set:

- index built on Gemini (`/gemini|^models\//`) + Azure profile active → `EMBEDDING_MISMATCH`;
- index built on Gemini, profile off → `GEMINI_API_KEY` set ? public : `NO_ROUTE`;
- index built on Azure + profile off → `EMBEDDING_MISMATCH` (reason names the fix: "index built on Azure
  (`<model>`) but the Azure work profile is not active — set AZURE_OPENAI_ENDPOINT…; AUDIT_ROUTE=direct keeps
  embeddings on Azure"). **This is a mismatch, never `NO_ROUTE`**, because a set `GEMINI_API_KEY` is a route —
  to the WRONG vector space. Today's guard (`neighbourhood-query.mjs:117`, `c622c845`) already throws
  `EMBEDDING_MISMATCH` here, before any provider is reached; the oracle keeps that.
- index built on Azure + profile active + provenance ≠ `azureProvenanceId(azure)` → `EMBEDDING_MISMATCH`;
- otherwise available, route `azure`.

**The input is the snapshot's `activeEmbeddingModel`, and for an Azure index that field IS the provenance.**
`arch:refresh` writes `activeEmbeddingModel: embedProfile.provenanceId` (`scripts/symbol-index/refresh.mjs:691`,
`c622c845`), the endpoint-qualified id `azureProvenanceId` builds (`embed-text.mjs:70`); the Azure branch
compares the two exactly as `generateIntentEmbedding` does today (`neighbourhood-query.mjs:134`). A legacy
bare-name Azure index (`text-embedding-3-large`) therefore mismatches and asks for the one `arch:refresh --full`
that clears it — unchanged behaviour. A snapshot with no model/dim never reaches the oracle: the detector
already returns `unavailable` for it (`duplication-detector.mjs:191`). So the contract is
`resolveEmbedRoute(activeModel: string, {azure?, env?})`, with `activeModel` required non-empty (an empty one returns `EMBEDDING_MISMATCH`, fail-closed — what the replaced guard threw for it — never "available").

**`azureProvenanceId` moves into `provider-availability.mjs`** (a pure one-line formatter over the config
snapshot), and `embed-text.mjs` imports it from there and re-exports it unchanged, so every existing importer
(`neighbourhood-query.mjs`, `embed-text.mjs` itself) keeps working and the oracle stays free of SDK/client
imports (`provider-availability.mjs` keeps importing only `config.mjs` and `audit-route.mjs`).

It reads `azureConfig` raw, never `auditAzureConfig` (#548: embeddings keep Azure under `AUDIT_ROUTE=direct`).
`generateIntentEmbedding` calls it for its guards and **throws on every `EMBEDDING_MISMATCH`** with the
oracle's `code` and the message text it throws today, so there is one statement of the rule, not two, and no
caller of `generateIntentEmbedding` (the duplication wave, `get-neighbourhood`, the arch-query commands) can
reach a provider in the wrong vector space. `NO_ROUTE` (Gemini index, no key) is not thrown there: `embedText`
already throws `EMBED_FAILED` for it before any call, and that contract is unchanged.

**D2 — The detector preflights the route** (#16, #11). New adapter `embedRoute(activeModel)` (default: the
oracle) is asked right after the snapshot read and BEFORE extraction. `!available` →
`{state:'unavailable', reason:'no embedding route — <oracle reason>'}`. The existing pass branch
(`duplication-pass.mjs:107`) already maps `unavailable` to `waveRan:'unavailable'` and a `SKIPPED` summary;
no pass change is needed. A mid-loop throw (a route that existed at preflight and then failed) stays
`failed` — that IS an error, and keeps its finding.

**D3 — The census gets its reader: ONE shared "skipped: <reason>" path** (#1 DRY, #19 observability).
`coverage-format.mjs` exports `unmeasuredWaves(cov)` = waves whose state is `unavailable` or `errored`, and
`formatCoverageSuffix` appends `skipped: duplication (<reason>); errored: adjacency (<reason>)` (reasons
one-lined and capped at 160 chars). Because the summary line, the converged banner and the final-gate block
all already call `formatCoverageSuffix`, every surface shows the skip with no per-surface code. A run whose
waves all completed prints byte-identically to today.

**D4 — Final gate is told, in words** (#19). `coverageBlockFor` already emits its block whenever the suffix is
non-empty; add one list of the unmeasured waves and an instruction **worded per state**:
`unavailable` → "did not run, or withheld its results — it reported no findings for this change; do not read
its silence as a clean result"; `errored` → "failed part-way — any finding it left is a diagnostic of the
failure, not a review of the change". It says *withheld / reported no findings*, never *examined nothing*:
`event-wiring-symmetry`'s partial-corpus case scanned part of the corpus and then withheld every result (it
returns `emptyResult`, `event-wiring-pass.mjs:159`), and an errored duplication wave carries its
detector-failed MEDIUM (`duplication-report.mjs:219`). No change to the envelope when nothing was skipped.

**Every wave renders through ONE describer** — `describeUnmeasuredWave(w)` in `coverage-format.mjs`, used by
the suffix (D3) and the envelope list (D4) alike: `<id> (<reason>)`, the reason passed through the existing
`oneLine` (control characters and line separators neutralised) and capped at 160 chars with a visible
`… (truncated)` marker. The envelope list sits under its own heading as data, below the instruction text,
never interleaved with it. The ledger (`_coverage.waves[].reason`) keeps the full reason.

**A skip-only block must not tell the reviewer that files went unread.** Today's block always ends with
"Treat every file listed above as UNREVIEWED" and opens "which changed files the audit actually examined"
(`envelope.mjs:108-116`, `c622c845`). When every file was examined and only a wave was skipped, the file
lines are gated on `listed.length > 0`: the file-list heading, the UNREVIEWED instruction and "say which part
of the change was unexamined" appear only when files are listed; the wave section has its own heading
(`### Mechanical waves that reported no review`) and its own instruction. The header line is reworded to
`## Audit Coverage — what the audit actually examined` only when waves are listed, so a files-only block stays
byte-identical to today.

**D4b — The converged banner is a tested function, not inline prose.** `audit-loop.mjs:425-427` prints
`NOT a full audit of the change — <suffix>` whenever `formatCoverageSuffix` is non-empty, which is what
carries the skip into the banner. Those lines move, unchanged in output, into an exported
`convergedBannerNotes(coverage)` returning the lines to print, which the loop calls; the test asserts on it.

**D5 — Operator-filtered waves read as such.** A wave excluded by `--passes` gets reason
`excluded by --passes` instead of today's `not run` (`finding-assembly.mjs:242`); it is still rendered,
because an unmeasured wave is unmeasured whoever chose it, and the reason tells the reader it was chosen.

**D6 — Convergence: a skipped wave does NOT block convergence — decided explicitly.** `countFindings`
(`audit-loop.mjs:81`) and `isConverged` stay unchanged; the skip rides `counts.coverage` into the banner as
`NOT a full audit of the change — skipped: duplication (…)`. Reasons:
(a) the duplication wave's preconditions (a cloud store, an `arch:refresh`ed index, an embed route) are
legitimately absent on a supported install — local-only mode is "not an error" (AGENTS.md env table) — so
blocking would make convergence unreachable there forever, a gate nobody can satisfy; (b) the other
unmeasured waves are already in this state today and do not block; (c) the change that matters is that the
skip can no longer be mistaken for a clean wave, which is a reporting fault, and the reporting fix closes it.
The verdict word is unchanged (`PASS` still means "no counted findings"); the suffix beside it says the wave
did not run. Revisit trigger: a consumer that declares duplication mandatory (no such setting exists today).

## 6. Sustainability Notes
- A future wave that can drop on a missing precondition needs only to return a `_wave` with
  `state:'unavailable'` + reason; the rendering is shared.
- A new embedding provider extends `resolveEmbedRoute` only.

**Right-sizing.** Band-aid: print a stderr line from the duplication pass (stderr is not the result JSON, the
summary or the gate). Over-engineered: a per-pass "skip registry" with severity, mandatory-pass config and a
convergence policy table. Chosen: one oracle + one reader of the census that already exists — the current
requirement is exactly "a skipped wave is visible on the three surfaces".

## 7. File-Level Plan

##### 7b. Implementation Phases

**Phase 1 — Embed-route oracle + detector preflight**: D1, D2. Files:
`scripts/lib/provider-availability.mjs` (modify), `scripts/lib/embed-text.mjs` (modify — `azureProvenanceId` re-export), `scripts/lib/neighbourhood-query.mjs` (modify),
`scripts/lib/audit/duplication-detector.mjs` (modify), `tests/duplication-detector.test.mjs` (modify — the
fake-adapter base gains `embedRoute` so existing fixtures never consult the live environment).

**Phase 2 — The census reader on every surface**: D3–D5. Files: `scripts/lib/coverage-format.mjs` (modify),
`scripts/lib/final-review/envelope.mjs` (modify), `scripts/lib/audit/finding-assembly.mjs` (modify),
`scripts/audit-loop.mjs` (modify — `convergedBannerNotes`), `tests/audit-wave-skipped-reporting.test.mjs` (create).

**Close-out (not a phase)**: `npm run skills:check`, `npm run check` (via `fleet lease run`), full `npm test`
via `fleet lease run --kind test`.

## 8. Risk & Trade-off Register
- **More suffix text on many runs.** Any run without an arch-memory store (local-only installs, CI) now shows
  `skipped: duplication (repo not found …)`. That is the honest reading; it was silently wrong before.
- **Existing exact-string tests** that build ledgers with unmeasured waves may need their expectations
  updated; a ledger with no `waves` (or all completed) is byte-identical, so only tests that DID record a skip
  change — each such change is the fix being visible.
- **`event-wiring-symmetry`'s partial corpus** is recorded as `unavailable` with reason
  `partial corpus — N file(s) skipped`; it renders as `skipped: event-wiring-symmetry (partial corpus …)`.
  Accurate for findings: that state withholds every result (`emptyResult`). The reason is rendered verbatim so
  the reader sees it was partial, and the gate wording (D4) says "reported no findings", not "examined
  nothing". The eligibility `partial` state (some changed files not JS/TS) stays unrendered, as today.
- **Deferred**: the store-absent reason (`repo not found in architectural-memory store`) is printed for both
  "store not configured" and "repo not registered"; distinguishing them is a separate wording fix
  (independent: neither D1–D5 reads that string).

## 9. Testing Strategy
New `tests/audit-wave-skipped-reporting.test.mjs`, each with a negative control, no live provider spend:
1. **Oracle matrix** — `resolveEmbedRoute` over injected `azure`/`env`, with real-shaped snapshot models (an
   endpoint-qualified `azureProvenanceId`, a legacy bare Azure name, `gemini-embedding-001`): Azure-built index
   + profile off + `GEMINI_API_KEY` SET → `EMBEDDING_MISMATCH`, never available; Azure-built + active +
   matching provenance → available (negative control); different endpoint or deployment, or legacy bare name →
   `EMBEDDING_MISMATCH`; Gemini index ± key (`public` / `NO_ROUTE`); Gemini index + Azure active → mismatch;
   empty model → `EMBEDDING_MISMATCH` (fail-closed).
1b. **`generateIntentEmbedding` keeps refusing the wrong vector space** — Azure-built model, profile off, a
   Gemini key set → rejects with `code:'EMBEDDING_MISMATCH'` (asserted via the existing
   `tests/neighbourhood-query.test.mjs` pattern; no provider client is constructed).
2. **No embedding route → duplication reported skipped with its reason** — `runDuplicationAnalysis` with
   `embedRoute` unavailable returns `state:'unavailable'`, reason starting `no embedding route —`, and
   `extractSymbolsForFiles`/`embedText` are never called. **Negative control**: `embedRoute` available → it
   runs (extract and embed are called).
3. **Pass-level** — `runDuplicationPass` with `__runDuplicationAnalysis` returning that report → `_wave`
   `{state:'unavailable', reason}`, zero findings, summary contains `SKIPPED`.
4. **Summary line shows the skip** — `formatAuditSummaryLine({verdict:'PASS', H/M/L 0, coverage})` with a
   duplication `unavailable` wave contains `skipped: duplication (no embedding route`. **Negative control**:
   all waves `completed` → exactly `Verdict: PASS | H:0 M:0 L:0 | 12s`.
5. **A skip never reads as zero findings** — the two lines in (4) are NOT equal, and the skip line is never
   the bare counts-only shape.
6. **Final gate** — `coverageBlockFor` on a transcript whose round carries that ledger names the wave with
   the `unavailable` wording; an `errored` duplication wave gets the errored wording (never "reported no
   findings"); a 1,000-char reason containing `
` and ` ` renders on one line, ≤ 160 chars of reason
   plus the `(truncated)` marker, while the ledger keeps the full text. A skip-only ledger (every file examined)
   yields a block with the wave section and WITHOUT the "Treat every file listed above as UNREVIEWED" line; a
   files-only ledger yields today's block byte-identically. Negative control → `''`.
7. **Converged banner** — `convergedBannerNotes(counts.coverage)` for a PASS round with a skipped wave returns
   a line starting `NOT a full audit of the change — ` and naming `skipped: duplication`; `countFindings` leaves
   `failed`/`coverageBlocked` false for it (D6, convergence not blocked). **Negative control**: all waves
   completed → `[]` (the banner prints nothing extra, as today).

Proof plan: each test is red before its phase (verified by running the new file on the base commit first) and
green after; the negative controls show the instrument can read a clean run as clean.

## Audit trail
- **Plan audit R1** (GPT, NEEDS_REVISION H:2 M:2 L:0): 4/4 accepted (100%). H1 — an Azure-built index with the
  profile off is a vector-space MISMATCH (a Gemini key is a route to the wrong space), not NO_ROUTE; fixed in D1.
  H2 — traced `activeEmbeddingModel` = provenance id (`refresh.mjs:691`); fixed in D1. M1 — gate wording
  says "reported no findings"; fixed in D4. M2 — banner made a tested function; D4b.
- **Plan audit R2** (GPT, H:0 M:2 L:0): 2/2 accepted. M1 — gate wording per wave state (errored waves keep a
  diagnostic finding); M2 — one bounded describer for suffix and envelope. Stopped after R2: H:0, both MEDIUMs
  were wording/bounding refinements of D4 now fixed; a third round would audit the same two paragraphs.
- **Plan final gate R1** (gemini-4-argon, CONCERNS, blocked 1 / debt 1): G1 (debt) — move `azureProvenanceId`
  into the oracle file, re-export from `embed-text.mjs`; accepted. G2 (blocking) — a skip-only block must not
  carry the file-level UNREVIEWED instruction; accepted, D4.
- **Code audit** (GPT): R1 SIGNIFICANT_ISSUES H:2 M:4 — H1/H2/M2 one defect (an unanchored `gemini` substring
  classified an endpoint-qualified Azure provenance as Gemini; inherited from the old guard, load-bearing once the
  oracle gates the wave) fixed by classifying provenance by shape; M1 any pass reporting `_wave` joins the census;
  M3 wave reasons fenced as data with backticks neutralised; M4 dismissed (the move, re-exported). R2 PASS H:0 M:0
  L:0; R3 (every pass and wave) PASS H:0 M:0 L:0. Converged.
- **Code final gate** (gemini-4-argon): R1 APPROVE, Code: PARTIAL (275 of 725 changed lines unshown); R2 `--batch`
  APPROVE, Code: FULL (12/12 files, every changed line).
