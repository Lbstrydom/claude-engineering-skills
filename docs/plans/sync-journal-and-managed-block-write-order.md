# Plan: sync journal precondition, fresh managed-block write, future-receipt refusal
- **Date**: 2026-12-13
- **Status**: Complete — shipped in the PR that adds this plan (audit-code converged, Gemini final gate approve)
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`)
- **Target domain(s)**: `install`, `shared-lib`, `fleet`

## 1. Context Summary

Seven open Q2 (unremediated acceptance) rows name three write-ordering defects in `scripts/sync-to-repos.mjs`, plus two siblings.

| # | Defect | Row ids |
|---|--------|---------|
| 1 | A failed in-progress journal write was logged and payload writes continued. A first sync killed before the manifest commit left files with no ownership record. | ca73efc0, be5b0a16 |
| 2 | Managed `.gitignore` / `.gitattributes` content was rendered at preflight and written after the payload from that snapshot, overwriting an edit made in between. | a8fecea2, ba8a0d40 |
| 3 | A future-version receipt was only warned about at commit time, after payload writes; the rollback preflight could not use its history. | 27ed88ba |
| 4 | `step-back-card.mjs` suggested command: already single-quoted via `shellQuoteSingle` (#642); only a regression test is missing. | b509eed8 |
| 5 | `coordinator-grant.mjs` recognised fences and comments, not other Markdown HTML blocks. | c6550d0b |

## 2. Design

- New `scripts/lib/sync-managed-write.mjs`: `beginJournal` (returns `{ok}`, never throws) and `applyManagedBlock` (re-reads the file, recomputes the block, writes; refuses an unreadable existing file; no-op when current).
- `sync-to-repos.mjs`: a failed journal aborts that target before any payload write (`totalErrors++`, `continue`); the two block writes call `applyManagedBlock` with a fresh read, preflight stays as the fail-fast validation; `priorReceipt.status === 'unsupported'` refuses the target at preflight ("history unreadable"). The commit-time `unsupported` branch remains as a backstop. Net line change is negative, so the size ratchet is not touched.
- `coordinator-grant.mjs`: `fencedAt` becomes `containerAt`, which keeps the CommonMark fence rules and also reports the first line outside a fence that could open an HTML block (`<tag`, `</tag`, `<?`, `<!X`; not `<!--`). Any such line above the marker refuses (fail closed). Three audit rounds found a new hole each time in a reader that tried to decide where each of CommonMark's seven HTML block kinds ENDS, so the pivot is to refuse rather than parse; the operator moves the grant above the HTML. The comment check reads only lines outside fences.
- Managed blocks are applied before the journal and payload; a failure stops the target before any payload. The remaining read-to-rename window is the atomic write's, not closable without an OS lock.

## 3. Acceptance Criteria

- [ ] An unwritable journal exits non-zero and leaves no payload file (`tests/sync-managed-write.test.mjs`).
- [ ] A line added to `.gitignore` after preflight survives (`applyManagedBlock` unit cases).
- [ ] A version-99 receipt refuses the target, is untouched, and nothing is delivered.
- [ ] An HTML opener above the section refuses the grant; one shown inside a closed code fence does not.
- [ ] A `$(...)` / backtick sid, dir and plan stay inert in the step-back command.
- [ ] `npm run size:ratchet:gate` stays clean without a baseline raise.
