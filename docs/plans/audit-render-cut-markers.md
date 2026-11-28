# Plan: An audit render cut never reads as damage in the file

- **Date**: 2026-11-28
- **Status**: Complete — implemented 2026-11-28; code audit converged (R2 PASS); final gate in §9
- **Author**: Claude + Louis
- **Scope**: backend (audit render path + finding post-processing; no UI)

> **Target domain(s)**: `shared-lib` (`code-analysis.mjs`, `hunk-window.mjs`, `audit-scope.mjs`,
> `diff-annotation.mjs`, `prompt-seeds.mjs`), `audit-orchestration` (`map-reduce-scheduler.mjs`,
> `finding-lines.mjs`, `finding-assembly.mjs`, `run-finalization.mjs`, `finalization-contract.mjs`), `tests`.
>
> **All `file:line` citations are pinned to commit `97ab8a81`.**

---

## 1. Context Summary

### The field case (measured)

A consumer's round-1 code audit (SID `audit-code-1795872934392-11780`, cloud run `d20d4e36…`) appended 11
lines to a 266,864-char `styles.css`. The sustainability pass raised six MEDIUM findings and one LOW
(`7cb38485`, `37986f6e`, `fe10e112`, `e33b2cca`, `5dd67814`, `f2f67f5f`, `a8aef1e4`) describing an
unfinished `.ai-organi` selector and a duplicated "opening block". At the audited commit the file has no
`.ai-organi` fragment, its braces balance and the rule occurs once. All seven are false.

### Root cause (verified, not assumed)

The hypothesis given was "the render cut the file mid-token, and/or windows overlapped". **It holds, but in
the map-reduce chunk path, not the hunk-window path.**

1. 266,864 chars ≈ 66.7K tokens > the 30K unit budget, so `buildAuditUnits`
   (`scripts/lib/code-analysis.mjs:302` @97ab8a81) CHUNKS the file.
2. CSS has no language profile (`_coverage.analysis.chunking: "unsupported"`), so `extractImportBlock`
   (`code-analysis.mjs:49-56`) returns `source.slice(0, 2000)` — **a character cut, mid-token**. The 2000th
   character of the consumer file falls inside `.ai-organiser-…`, leaving `.ai-organi`.
3. With no boundaries, `chunkLargeFile` (`:126-139`) line-chunks the WHOLE file from line 1 and attaches
   that same 2000-char head to **every** chunk.
4. `runOneMapUnit` (`scripts/lib/audit/map-reduce-scheduler.mjs:231`) renders
   `` `// ${file} (chunk)\n${imports}\n\n${items.join('\n\n')}` `` — no marker at either cut, a `\n\n`
   glue the file does not contain, and in chunk 1 the head is printed **twice** (head block, then lines
   1… again).

Evidence that pins it, from the result file's own findings:

- `fe10e112`'s `lineQuote` is `".ai-organi\n\n.ai-organiser-chat-context-count {"` — the cut fragment, the
  scheduler's `\n\n` glue, then the first line of a chunk. M4–M8 each name a DIFFERENT "following"
  selector: each is the first selector of a different chunk, behind the same head.
- `a8aef1e4` ("the opening block is repeated … a stray `.ai-organi` fragment between the copies") is chunk 1:
  head, glue, then line 1 again.
- `_coverage.read.byPass.sustainability.charsRendered` 34,037 is one chunk's item text
  (`chunkUnitReadStats`), confirming the sustainability pass read chunked units.
- Same-shape reproduction (`make.mjs`, 266,850-char synthetic CSS, `buildAuditUnits(…, 30000)`): 20 units;
  the head block ends `"…gap: 4p"` (mid-token), joins `\n\n` to `.ai-organiser-rule-240 {`, and unit 0's
  first item starts with the head text verbatim.

The hunk-window path (`hunk-window.mjs`) is not the culprit: it cuts on line boundaries and marks every
elided span. But two sibling **head cuts** share the defect class: `plainFileBlocks`
(`scripts/lib/audit-scope.mjs:222`) and `_buildFileBlock` (`scripts/lib/diff-annotation.mjs:380`) both do
`raw.slice(0, maxPerFile)` — mid-token — for an oversized file with no hunk evidence. Their marker does exist
(`... [TRUNCATED — N chars total]`), so they are a smaller exposure, but the same rule fixes them.

### What already exists (reuse, do not rebuild)

- `gapMarkerFor` / `renderRanges` / `unionRanges` (`hunk-window.mjs:216-243`) — the one gap-marker format.
- `strictChunkRanges` (`scripts/lib/finding-scope.mjs:49`) — a chunk's item line ranges, and it already
  treats the import block as lines `[1, imports.split('\n').length]`. Arch-memory band `precedent`
  (`chunkLineRanges`, above-floor-cluster) — this plan extends that space rather than adding a sibling.
- `locateQuote` / `applyLineResolution` (`scripts/lib/audit/finding-lines.mjs:88,148`) — every LLM-pass
  finding's `lineQuote` is already matched against the file **at the audited commit**. The natural place for a
  mechanical check.
- `LINE_ANCHOR_BLOCK` (`scripts/lib/prompt-seeds.mjs:285`) — a per-run block appended to producer passes at
  `legacy-production-audit.mjs:879`, NOT a `PASS_PROMPTS` seed, so it does not roll out through the
  prompt registry's seed path.

## 2. Proposed Architecture

Three layers, each closing a different hole; none raises a budget.

### D1 — Every cut is line-aligned (source of the fragment)

New pure helper in `hunk-window.mjs`: `wholeLinePrefix(lines, maxChars) → K` — the largest `K` such that
`lines.slice(0, K).join('\n').length <= maxChars` (lines split on `\n`, so a CRLF file keeps its `\r` inside
each line and the count is git's LF count). **One representation**: a head is always "lines `[1, K]`,
joined with `\n`, no trailing newline" — exactly what the boundary path already returns
(`lines.slice(0, boundaries[0]).join('\n')`). Because text alone cannot tell `K = 0` from `K = 1` with an
empty first line (plan audit R2-M1), the count travels EXPLICITLY: a new internal
`extractImportHead(source, profile) → {text, lines: K}` (the public `extractImportBlock` returns its `.text`,
unchanged signature), every chunk carries `importLines: K`, and `strictChunkRanges` reads
`chunk.importLines` when it is an integer (falling back to today's `imports.split('\n').length` for a chunk
from an older producer). `K === 0` (the first line alone is over budget — a minified file) is a legal
answer. Used by:

- `extractImportBlock`'s two degraded returns (`code-analysis.mjs:50,55`): the head is lines `[1, K]`;
  with `K === 0` the head is `''` and `importLines: 0` — **a partial line is never a head** (R1-H3);
  `strictChunkRanges` adds no head range for `importLines: 0`, so scope and coverage agree.
- `plainFileBlocks` and `_buildFileBlock` head cuts: render whole lines `[1, K]` of the text they were
  going to cut (the annotated reader's text may carry annotation lines, so the marker speaks in characters,
  not file lines): `... [TRUNCATED at a line boundary — ${T - shown} of ${T} chars not shown]`. With
  `K === 0` the reader has nothing whole to show, so it keeps today's char cut and says so:
  `... [TRUNCATED mid-line — ${T - shown} of ${T} chars not shown]`. Render meta (`charsRendered`, `ranges` via `prefixRange`) is computed from the ACTUAL cut, so
  coverage stays exact.

### D2 — A chunk renders as ranges with markers, never twice (source of the glue and the repeat)

`chunkLargeFile` stamps each chunk with `lineCount` (the file's) — additive; `imports` keeps its meaning
(lines `[1, K]`, which `strictChunkRanges` already assumes). New pure `renderChunkContext(filePath, chunk)`
in `map-reduce-scheduler.mjs`, replacing the inline template at `:231`:

- header `// <file> (chunk: lines <ranges> of <N>)`;
- rendering is over ordered SOURCE RANGES: the head range `[1, min(K, first.startLine-1)]` (empty when
  `K = 0`, or when chunk 1's items start at line 1 — so the head is **never rendered twice**), then each
  item's range;
- a gap marker `gapMarkerFor(commentPrefixFor(file))` → `... [lines X-Y not shown] ...` is printed
  wherever the ranges leave lines out: **before the first range when it starts after line 1** (a later
  chunk with `K = 0`, R2-M2), between ranges, and after the last range when it ends before line N;
  adjacent ranges join with `\n` (consecutive file lines);
- a chunk without `lineCount` (a hand-built test chunk, an older producer) renders its trailing gap as
  unknown rather than guessing N.

`chunkUnitReadStats` is unchanged (it never credited the head: under-crediting stays the safe direction).

**Budget (R1-M2, rebutted with numbers).** A chunk is packed to `floor(30000 × 0.8)` = 24,000 estimated
tokens (`code-analysis.mjs:306`), leaving 6,000 tokens of the unit budget unused by design. D2 adds one
header and at most `items + 1` marker lines (a line-fallback chunk has one item → ≤ 2 markers, ~120
chars ≈ 30 tokens) and REMOVES the duplicated head (≤ 2,000 chars ≈ 500 tokens) from chunk 1; D3 adds
~75 tokens to the system prompt. Net change per unit is within ±600 tokens against 6,000 of headroom, and
`computePassLimits(context.length, …)` already sizes the call from the FINAL rendered string, so the
request size is accounted where it always was. No repartitioning is needed; the test in §6.1 asserts the
rendered unit is never longer than the old render plus 200 chars.

### D3 — The model is told what a marker is (one paragraph, per run)

New `RENDER_MARKER_BLOCK` in `prompt-seeds.mjs`, appended beside `LINE_ANCHOR_BLOCK` at
`legacy-production-audit.mjs:879` (same line; the file is over the size ratchet, so no line is added):

> Lines such as `... [lines X-Y not shown] ...`, `... [TRUNCATED …]`, a `[WINDOWED …]` header or a
> `(chunk: …)` header are inserted by the audit's renderer where it left part of the file out. They are not
> in the file and are never evidence about it: the file continues normally on both sides. Do not report a
> defect that exists only where shown code meets such a marker.

**Cost**: ~75 input tokens per producer-pass call (≈ 5–9 calls per round, more with map-reduce units), on
the stable system prefix, so mostly cache-hit after the first call. It is NOT a `PASS_PROMPTS` seed edit,
so no prompt-registry revision rolls out; it reaches every consumer on their next sync like any code change.

### D4 — A quote built across a renderer seam is caught and flagged, never refused

Even with D1–D3, a model can still quote across a shown discontinuity. Two cases (plan audit R1-H1: "every
quoted line exists somewhere" does NOT prove a render cut; code audit R1-H1..H3, three passes independently:
a marker in a quote does not prove the DEFECT false either — a real defective line can be quoted beside a
marker). So D4 **catches and flags; it never removes a finding**:

| Case | Test (all against the audited file, after the consecutive match failed) | Action |
|---|---|---|
| **`render-marker`** | a quote line matches a renderer marker's exact shape (`RENDER_MARKER_RES`: the gap line, the `[TRUNCATED …]` line, a `(chunk: …)` / `[WINDOWED …]` header) **and is not itself a line of the file** | **flagged, kept** — the quote is no location evidence; a reviewer verifies the claim |
| **`across-cut`** | no quote line is a marker, at least one non-blank quote line exists, and **every** non-blank quote line is a line of the file, yet not consecutively | **flagged, kept** |

Anything else stays `not-found` (a paraphrase), unchanged. A source file that really contains a
marker-shaped line anchors normally (the consecutive match succeeds first) or, if quoted non-consecutively,
is `across-cut` — the "not itself a line of the file" clause.

Mechanical refusal was considered and rejected: the field class is closed at its source by D1–D3 (no
fragment, glue or repeat is rendered any more), and the residual class cannot be proven false from the
quote alone.

The marker regexes live beside the renderers in `hunk-window.mjs` (`RENDER_MARKER_RES`) and are tested
against the renderers' actual output, so detection cannot drift from rendering.

**Shape, ordering, persistence (R1-H4).** `applyLineResolution` runs where it already does
(`finding-assembly.mjs:472`): after `populateFindingMetadata`, **before** ledger suppression, severity
counts (`:840`), verdict, debt capture, ledger and cloud writes. Every finding stays in `allFindings`. It
returns `renderArtifacts: Array<{id, severity, _hash, _pass, _primaryFile, lineQuote, reason:
'render-marker'|'across-cut'}>` — keyed by `_hash` to the kept finding, which holds the full detail.
`assembleFindings` returns it as `renderArtifacts` (declared `.optional()` in `finalization-contract.mjs`,
present only when non-empty); `run-finalization.mjs` stamps `mergedResult._renderArtifacts`; `schemas.mjs`
declares it optional on the result. One stderr line names each (`[render-artifact] flagged M4
(render-marker) … verify the claim against the file`). Nothing here can throw past the existing call: it is
pure over strings already read.

**Cost (R1-M1).** The snapshot reader already reads each file once per run; it additionally caches a
`Set` of the file's lines on first need, so each quote line is one set lookup — O(quote lines) per finding,
no re-scan.

The seven field findings: M5/M7/M8 quote `.ai-organi`, which is not a file line — they stay `not-found`
under D4, and D1 removes their cause (no fragment is ever rendered). D4 catches the residual class.

## 3. Execution Model

Single process, pure functions; no concurrency change. D1–D3 change bytes sent to the model; D4 changes
post-processing only. No store, no migration.

## 4. Sustainability Notes

- One gap-marker format (`gapMarkerFor`) across hunk windows and chunks — no second dialect.
- Line-alignment lives in one helper; three call sites, no copies.
- `finding-assembly.mjs` is at 997 lines: its edit is net +2 lines, staying under the 1000-line ratchet.

## 5. File-Level Plan

| File | Change |
|---|---|
| `scripts/lib/hunk-window.mjs` (modify) | `wholeLinePrefix`, `RENDER_MARKER_RES` |
| `scripts/lib/code-analysis.mjs` (modify) | `extractImportHead` (degraded path whole lines); chunks carry `importLines` + `lineCount` |
| `scripts/lib/finding-scope.mjs` (modify) | `strictChunkRanges` reads `importLines` when present |
| `scripts/lib/audit/map-reduce-scheduler.mjs` (modify) | `renderChunkContext`; `runOneMapUnit` uses it |
| `scripts/lib/audit-scope.mjs` (modify) | head cut line-aligned, meta from the actual cut |
| `scripts/lib/diff-annotation.mjs` (modify) | same |
| `scripts/lib/prompt-seeds.mjs` (modify) | `RENDER_MARKER_BLOCK` |
| `scripts/lib/audit/legacy-production-audit.mjs` (modify) | append the block at `:879` (same line) |
| `scripts/lib/audit/finding-lines.mjs` (modify) | `render-marker` / `across-cut` statuses; cached line set; `applyLineResolution` flags + returns `renderArtifacts` |
| `scripts/lib/audit/finding-assembly.mjs` (modify) | carry `renderArtifacts` |
| `scripts/lib/audit/finalization-contract.mjs` (modify) | optional `renderArtifacts` |
| `scripts/lib/audit/run-finalization.mjs` (modify) | stamp `_renderArtifacts` |
| `scripts/lib/schemas.mjs` (modify) | optional `_renderArtifacts` on the result |
| `tests/audit-render-cut-markers.test.mjs` (create) | the tests in §6 |

## 6. Testing Strategy

`tests/audit-render-cut-markers.test.mjs`, each with a negative control (the same assertion shown to fail
against the old behaviour, reconstructed inline):

1. **Reproduced render never splits a token, marks every cut** — 266 KB synthetic CSS + an 11-line append,
   `buildAuditUnits(…, 30000)`, every unit rendered by `renderChunkContext`: every rendered non-marker line
   is a line of the file; every discontinuity is a marker naming the right range; no file line appears twice
   in one unit. Negative control (R2-M3): baseline units built SEPARATELY with the old char-sliced head
   (`source.slice(0, 2000)`) and the old template yield a non-file line (the fragment) and a repeated head;
   the revised units on the same file yield neither.
   Also: an oversized first line (K = 0) gives an empty head in chunk 1 and in a later chunk, and the later
   chunk's render opens with exactly `[lines 1-(start-1) not shown]`; a blank first line followed by an
   oversized line gives `importLines: 1`; `importLines` equals `strictChunkRanges`'s head range for LF, CRLF, final-newline and no-final-newline
   files; the rendered unit is ≤ old render + 200 chars.
2. **Head cuts line-aligned** — `plainFileBlocks` via `readFilesAsContextDetailed` and the annotated
   reader: the body before `[TRUNCATED` ends on a whole line; a single-line file over budget says `mid-line`;
   `stats.headTruncated[0].ranges` equals `prefixRange` of the actual cut.
3. **Quote across a cut is caught** — a quote containing a rendered gap marker line → `render-marker`,
   flagged; a quote joining two non-adjacent real lines → `across-cut`, flagged; a file that really
   contains a marker-shaped line, quoted → anchored; a repeated-line file quoted → still `ambiguous`.
4. **A real defect is still reported** — a finding quoting a real consecutive line → `anchored`, kept; a
   real defect quoted BESIDE a marker → flagged and kept (code audit R1-H1..H3). A paraphrase → `not-found`.
5. **End to end through the REAL `assembleFindings`** (the harness `finding-lines.test.mjs` already uses):
   two flagged + one anchored finding → all three in `allFindings` and the counts; `renderArtifacts` names
   the two by `_hash`.
6. `RENDER_MARKER_RES` matches every marker the renderers emit (`gapMarkerFor`, the two `TRUNCATED`
   forms, the chunk header) and `RENDER_MARKER_BLOCK` names each form, so detection and prompt cannot drift
   from the renderer.

Existing suites to keep green: `finding-lines`, `hunk-window`, `code-analysis`/chunk-scope,
`map-reduce-scheduler`, `audit-scope`/`diff-annotation` readers, file-coverage.

## 7. Implementation Phases

Single cohesive unit (below the §11 threshold): D1 → D2 → D3 → D4 → tests, one commit.

## 8. Risk & Trade-off Register

| Risk | Mitigation |
|---|---|
| Changing reader bytes breaks byte-pinned tests | Only over-budget files change; update pins to the line-aligned cut, never loosen to "contains". |
| D4 drops a real finding | It drops nothing: both kinds are flagged and kept, listed in `_renderArtifacts`. |
| Prompt edit cost | ~75 tokens/call on the cached prefix; not a seed edit. |
| CSS line-chunks still begin mid-RULE | Now behind an explicit `[lines 1-X not shown]` marker plus D3. Rule-boundary chunking for CSS is a language-profile feature — out of scope (debt, below). |

**Debt (named, not silent)**: a CSS language profile with rule boundaries would make chunks start on a
rule. Independent of this fix: D2's marker makes a mid-rule chunk start legible without it.

## 9. Audit Trail

| Round | Verdict | Outcome |
|---|---|---|
| Plan R1 (GPT) | NEEDS_REVISION H:4 M:2 | H1 accepted (refuse only `render-marker`; joins flagged, kept); H2 accepted (one head representation, no trailing newline); H3 accepted (K = 0 ⇒ empty head, never a partial line); H4 accepted (shape, ordering, persistence, e2e test via real `assembleFindings`); M1 accepted (cached line set); M2 rebutted with the 6,000-token headroom figure (D2). |
| Plan R2 (GPT) | NEEDS_REVISION H:0 M:3 | M1 accepted (`importLines` carried explicitly); M2 accepted (leading gap marker); M3 accepted (baseline units built separately). |
| Plan final gate (Gemini) | APPROVE, gate approve (blocking 0, debt 0) | — |
| Code R1 (GPT) | SIGNIFICANT_ISSUES H:3 M:5 L:1 | H1–H3 accepted (three passes: a marker in a quote does not prove the defect false — D4 now flags, never refuses); M1 accepted (bounded head cut via `lastIndexOf`); M2 accepted (one `chunkHeadLines` count shared by renderer and scope); M3 accepted (short-then-oversized head uses the budget, labelled mid-line); M4 accepted (unlocatable chunk edges marked); M5 accepted (old units rebuilt independently, body defect asserted); L1 accepted (stage by name). |
| Code R2 (GPT) | PASS H:0 M:2 | M1 dismissed (chunk items never end in a newline; a hand-built one counts its trailing line in its own range); M2 accepted (prompt says *standalone* lines; marker-shaped text in source is ordinary code). |
