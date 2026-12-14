# Plan: Debt section D — legacy production audit and solo-control

- **Date**: 2026-12-13
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend
- **Target domain(s)**: `audit-engine` (legacy audit), solo-control instrument, repo gates

## Progress

- [x] (2026-12-13) All 39 open ledger entries on the two files verified against `02509088`; 19 closed (3 fixed, 4 obsolete, 12 duplicate).
- [x] (2026-12-13) Phase 1 — split the legacy audit
- [x] (2026-12-13) Phase 2 — legacy failure honesty
- [x] (2026-12-13) Phase 3 — split solo-control
- [x] (2026-12-13) Phase 4 — solo-control rename egress
- [x] (2026-12-13) Phase 5 — solo-control spend and unit identity
- [x] (2026-12-13) Phase 6 — solo-control human work, resume, usage
- [x] (2026-12-13) Phase 7 — strict input parsing leftovers

**Stopping point**: audited (two rounds) and approved by the final review; next: PR, CI, merge by the coordinator, then close the 20 fixed ledger entries.

## Surprises & Discoveries

- `buildAuditRunContext` still degrades an unreadable `--diff` to `null` (`scripts/lib/audit/legacy-production-audit.mjs:1645-1660` (02509088)); the tiered path (`scripts/openai-audit.mjs:479`, `:528`) never reaches the legacy read that throws.
- Solo-control is live: `/audit-code` Step 6.5b runs `run`. Its three retro subcommands (`apparatus-bc`, `sonnet-gemini-retro`, `solo-pass-retro`) look like finished one-off follow-ups. Deletion is Louis's.
- A failed `recordRunStart` or repository lookup records no lost write, so the run can read `complete` with no cloud row (pre-existing; raised by the Cluster A audit). Fixing it needs a structured result from `scripts/lib/store/`, which another session owns: follow-up.
- The split modules tripped the layering test: `lib/solo-control/**` may import only shared libraries, so the six command modules are tagged with the script's own domain.
- A re-merge now refuses any sheet its map cannot vouch for, including one merged before this change (override: `--overwrite-labeled`).

## Decision Log

- D1 — split before fixing, each split a move with no behaviour change. Rejected: fixing inside the two oversized files, which the size ratchet forbids to grow.
- D2 — importers follow the moved code. Rejected: re-exporting it from the old module, which keeps the god module as a hub.
- D3 — retro subcommands are moved, not deleted.
- D4 — call ids gain an optional unit part, omitted when absent, so ids already on disk do not change.
- D6 — Cluster A's audit fixes are verified by one union audit over all clusters (round 2): a per-cluster round 2 refuses once later clusters have edited other files.
- D5 — no `upsert-plan` registration: it starts a paid arm-eval capture.

## Outcomes & Retrospective

The union audit found a second egress hole the plan missed: `git -C` alone never treats an unchanged file as a copy source, so a copied `.env` was sent as an addition. Fixed with `--find-copies-harder -l0`. Final review: APPROVE with four LOW notes, not acted on (second fence scanner in the intent-drift check; a `null` sync manifest throws; `--device ""` falls back to the default; three fixes lack a case in the older test files).

## Idempotence and Recovery

Every phase is a source edit on branch `claude/debt-d-audit-engine`; re-running a phase is safe, and `git revert` of its commit undoes it. The 19 ledger closures are already written (run id `debt-section-d-2026-12-13`). Resume from the Stopping point line.

## 1. Context Summary

Backend, js-ts. Two files over 1000 lines hold 20 open debt entries: `scripts/lib/audit/legacy-production-audit.mjs` (1699 baselined) and `scripts/solo-control-audit.mjs` (2217).

**Code Trace** (all at `02509088`):
- `scripts/openai-audit.mjs:479` → `buildAuditRunContext` `scripts/lib/audit/legacy-production-audit.mjs:1523` → `runLegacyProductionAuditImpl` `:279` → waves → `finalizeRun` `:1485`.
- `scripts/solo-control-audit.mjs:283` `finalizeDiff` ← `extractDiff` `:317`, `extractAuditedDiff` `:342`; `cmdRun` `:585`; `cmdApparatus` `:1017`; `cmdMerge` `:1785`.
- `scripts/lib/solo-control/completion.mjs:189` `resumeArmFile`; `scripts/lib/solo-control/ledger.mjs:26` `computeCallId`.

**Reused**: the existing sibling modules of both files, `durableWrite`, `positiveInt` run guards, `assertResumableProvenance`, `scripts/lib/sensitive-paths.mjs` (no new classifier).

## 2. Proposed Architecture

```mermaid
graph LR
  openai-audit --> audit-run-context
  audit-run-context --> diff-input
  openai-audit --> legacy-production-audit
  legacy-production-audit --> run-setup
  legacy-production-audit --> round-context
  legacy-production-audit --> mechanical-waves
  legacy-production-audit --> diff-input
  solo-control-audit --> diff-extraction
  solo-control-audit --> cold-pass
  solo-control-audit --> retro-commands
  solo-control-audit --> adjudication-commands
  diff-extraction --> sensitive-paths
```

Design principles: one owner per decision (#2, #5), split by responsibility (#2, #3), fail loudly (#15), human work never overwritten (#13).

**Right-sizing**: band-aid = patch each entry inside the two files and raise the size baseline. Over-built = a wave plugin framework and a solo-control state database. Chosen = move whole responsibilities into sibling modules and fix each root cause at its single owner.

## 7. File-Level Plan

### Root causes and entries

| Root cause | Ledger entries | Fix |
|---|---|---|
| One module owns everything | 7befbe1b5c38, 8919f9eaf7cb | Split; one per-pass read-budget table |
| Failure reads as success or absence | ac91b7475c8a, 6befd0ff2300, 1ce64b0c886a | One diff reader that throws; a logged line per silent catch; orphan-metrics serialisation inside its `try` |
| Same rule written more than once or too narrowly | 9f66b86ea982, a589d3568572 | `deriveRunStatus`; `fileOf` strips a trailing note |
| Egress classified on one side of a rename | 751e744475a1 | `--name-status -z`; skip when either side is sensitive |
| Artifact does not name what produced it | 511c13c26654, 62163247957e, 13c43ea3d971 | Only the base arm writes the pregate artifact; it records its spend ids; credit exactly those; remove the stale artifact before regenerating |
| Unit and repo identity dropped | d0106ff614c0, 6153b57e92d6, e107664684ab | Resume and call ids keyed by unit; external findings are matched to the target repository |
| Human or prior work silently lost or re-paid | 0b249c55453f, 221f6a5b581e, df0db4f52659, ee50357d5aa7 | Cluster/match edits count as protected work; judge only ungraded rows; usage saved per commit; retro resume checks provenance |
| Permissive input parsing | a662b6847e6c, dbbd9b3a7d5b | Reject malformed or missing input at each listed parser |

### 7a. Contracts

**Diff input** (`readDiffFile`). No `--diff`: `null`, nothing read. A readable empty file: the empty string, as today. A missing or unreadable path: throw. The context builder reads before any provider call or store write, so an unreadable diff fails there for both paths. The legacy path reads the file itself only when `ctx.diffText` is `undefined` (library callers that build their own ctx).

**Failure effects** (Phase 2). No failure changes from nonfatal to fatal except the diff read.

| Site | Effect |
|---|---|
| learning telemetry record, run telemetry, finalization and persistence catches | stays nonfatal, one stderr line naming the step and error |
| orphan-metrics line serialisation | moves inside the existing `try`; nonfatal, logged |
| unreadable `--diff` | run aborts |

`deriveRunStatus(writeOutcomes, ledgerWriteError)` is the existing expression verbatim, moved. Its callers, their timing and the completion-row rewrite do not change.

**Rename egress**. Extraction takes one inventory, `git diff --name-status -z` with rename and copy detection, over the same range as the content diff, parsed by the existing `parseNameStatusZ` in `scripts/lib/audit/file-coverage.mjs`. A record whose old or new path is sensitive contributes neither path to the pathspec and is counted through `formatSkipLog`. A failed or unparsable inventory throws. Limit, stated not solved: a move that git reports as delete plus add is judged by each path alone; content redaction and the egress gate still apply to it.

**Pregate artifact**. Only the base-arm label writes it. It records `gptModel` (as now) and the `spendIds` of the pass calls that produced it. A regenerating run deletes it before its first paid call and publishes the new one atomically after the last, so an interrupted run leaves none and `--gate-only` refuses, which is the safe state. Gate-only credits exactly the recorded spend ids; an artifact without them is credited as today (latest base-arm rows). Paid calls are already in the call ledger one by one. Two concurrent apparatus runs are not supported, as today.

**Unit identity**. The unit is the existing `resumeKey` (`auditedSha:auditedTree`). Discovered units pass it to `computeCallId` and write it as `unit` on the ledger row; manual commits pass none, so their ids are unchanged. `commitArmCompletion` groups a commit's rows by `unit` and takes the worst group; when any row carries a unit, unit-less rows of that commit are ignored for cell counting (they predate units and cannot be assigned to one). Resume drops findings by unit key (`perCommit` stays as history, the appended entry winning); a finding with no `unitKey` is dropped when its commit is re-run, for a manual or a discovered unit: it cannot be assigned to a unit, so the re-run supersedes it, as completion does. Test: a discovered unit resumed against a pre-unit arm file leaves no unit-less finding for that commit. Arm files need no migration.

**Repo identity**. The target repository of a commit is the `owner/repo` slug of the origin remote of the local root that holds it (`locateCommit`, `repoIdentityFor`), compared case-insensitively with `audit_repos.name`. `EXTERNAL_FINDINGS_SQL` joins `audit_repos`, selects the name and `repo_id`, and keeps `repo_id` in `DISTINCT ON`, so another repository's run cannot displace the target's row. `scopeExternalToUnits` keeps matching rows and logs the dropped count. Merge refuses, with no override, a commit whose rows match no target (foreign only) or whose target cannot be resolved (no local root or remote): dropping them would read as "found nothing". Tests: matching only, foreign only, mixed, unresolvable.

**Note on `fileOf`**. The unchanged string is checked against the flagged set first. Only then is one trailing ` (note)` after whitespace removed and the result re-checked. A filename that contains parentheses and ends in an extension is never stripped. Tests: annotated path, flagged file with spaces and parentheses, unflagged annotated path (dropped).

**Human work** (merge). The blind map stores each row's prefilled `cluster` and `matches`. A sheet row is protected when `label`, `proof` or `pattern` is non-empty, or `cluster` or `matches` differs from the map. A map without those fields cannot prove the sheet untouched: refuse. `--overwrite-labeled` stays the override.

**Judge resume**. A row is graded when the seeded grade map holds its blind id (the existing identity and content check). Without `--force` only ungraded rows are sent; batch numbers start after the commit's graded rows so cluster ids stay unique. The checkpoint stays one atomic write per commit.

**Usage and retro resume**. `cmdRun` adds each commit's tokens to `out.usage` before that commit's checkpoint. Retro commands store their model and settings and call `assertResumableProvenance` before covering commits; a file with no provenance is refused unless `--force`.

**Parsers** (Phase 7).

| Parser | Rejects (non-zero exit, message names the input) | Still valid |
|---|---|---|
| `check-architecture-intent-drift.mjs` domain map | `rules` present and not an array | empty array |
| same, doc sections | headings inside fenced code ignored | unchanged otherwise |
| `npm-script-enumerator.mjs` | `manifest.files` missing or empty | non-empty list |
| `device-presets.mjs` `parseCliFlag` | flag present with no value | flag absent |
| `skills-fit-check.mjs` | unknown argument, `--repo-root` with no value | current flags |
| `audit-metrics.mjs` | days not a positive integer | flag absent (30) |
| `check-gitignore-policy.mjs` `token()` | a value taken from the next line | same-line value |

### 7b. Implementation Phases

**Phase 1 — split the legacy audit**: moves only. Files: scripts/lib/audit/legacy-production-audit.mjs (modify), scripts/lib/audit/audit-run-context.mjs (create), scripts/lib/audit/run-setup.mjs (create), scripts/lib/audit/round-context.mjs (create), scripts/lib/audit/mechanical-waves.mjs (create), scripts/openai-audit.mjs (modify), tests/audit-run-context-census.test.mjs (modify), tests/audit-identity-ctx-seam.test.mjs (modify), tests/audit-store-durability-call-site.test.mjs (modify), tests/legacy-production-audit-hardening.test.mjs (modify), tests/orphan-scope-refs.test.mjs (modify), tests/finding-lines.test.mjs (modify), tests/run-finalisation-awaited.test.mjs (modify), tests/tiered-pipeline-wiring.test.mjs (modify), tests/tiered-shadow-compare.test.mjs (modify), .file-size-baseline.json (modify), .claude/rules/postgres-store.md (modify), .github/instructions/postgres-store.instructions.md (modify)

- `audit-run-context.mjs`: `buildAuditRunContext` and provider construction.
- `run-setup.mjs`: cloud run start, spill drain, cloud false-positive policy, debt memory and escalation.
- `round-context.mjs`: round 2+ ledger preflight, ruling re-check inputs, impact set.
- `mechanical-waves.mjs`: architecture, orphan, event-wiring, duplication and adjacency wave runners.
- A source-pinning test follows its code to the new file and keeps its assertion.

**Phase 2 — legacy failure honesty**. Files: scripts/lib/audit/diff-input.mjs (create), scripts/lib/audit/read-budgets.mjs (create), scripts/lib/audit/audit-run-context.mjs (modify), scripts/lib/audit/legacy-production-audit.mjs (modify), scripts/lib/audit/map-reduce-scheduler.mjs (modify), scripts/lib/audit/run-setup.mjs (modify), scripts/lib/audit/run-persistence.mjs (modify), scripts/lib/audit/run-telemetry.mjs (modify), scripts/lib/audit/run-finalization.mjs (modify), scripts/lib/audit/orphan-metrics.mjs (modify), scripts/lib/audit/architecture-pass.mjs (modify), tests/audit-failure-honesty.test.mjs (create), tests/audit-store-durability-call-site.test.mjs (modify)

- `diff-input.mjs` `readDiffFile(diffFile)`: returns the text or throws the message now at `legacy-production-audit.mjs:336-348`. The context builder calls it, so every path fails the same way; the legacy path reuses `ctx.diffText`.
- `deriveRunStatus(writeOutcomes, ledgerWriteError)` replaces the three copies.

**Phase 3 — split solo-control**: moves only. Files: scripts/solo-control-audit.mjs (modify), scripts/lib/solo-control/diff-extraction.mjs (create), scripts/lib/solo-control/cold-pass.mjs (create), scripts/lib/solo-control/retro-commands.mjs (create), scripts/lib/solo-control/adjudication-commands.mjs (create), .file-size-baseline.json (modify)

- `_internals` keeps its names so the 18 test files that import it are unchanged.
- Literal `createAnthropicClient({ backend: 'sdk' })` pins stay literal.

**Phase 4 — rename egress**. Files: scripts/lib/solo-control/diff-extraction.mjs (modify), tests/solo-control-rename-egress.test.mjs (create)

- Test in a temporary git repo: `.env` renamed to a source file, and a source file renamed to `.env`; neither side's content appears in the extracted diff, and both are counted as skipped.

**Phase 5 — spend and unit identity**. Files: scripts/solo-control-audit.mjs (modify), scripts/lib/solo-control/completion.mjs (modify), scripts/lib/solo-control/ledger.mjs (modify), scripts/lib/solo-control/store-queries.mjs (modify), scripts/lib/solo-control/unit-scope.mjs (modify), tests/solo-control-identity.test.mjs (create)

**Phase 6 — human work, resume, usage**. Files: scripts/solo-control-audit.mjs (modify), scripts/lib/solo-control/adjudication-commands.mjs (modify), scripts/lib/solo-control/retro-commands.mjs (modify), scripts/lib/solo-control/hardening-guards.mjs (modify), tests/solo-control-resume-guards.test.mjs (create)

**Phase 7 — strict input parsing**. Files: scripts/check-architecture-intent-drift.mjs (modify), scripts/lib/npm-script-enumerator.mjs (modify), scripts/lib/device-presets.mjs (modify), scripts/skills-fit-check.mjs (modify), scripts/audit-metrics.mjs (modify), scripts/check-gitignore-policy.mjs (modify), tests/strict-input-parsing.test.mjs (create)

- Architecture-intent: a non-array `rules` is an error; section start and end skip fenced code.
- An empty or missing manifest file list is an error; a flag with no value is an error; unknown arguments are an error; `token()` does not cross a newline.

**Close-out (not a phase)**: `npm run size:ratchet:gate`, `npm run bundle:deps`, `npm run check`

## 8. Risk & Trade-off Register

- A move can drop a variable the finalization bag reads. Guard: `tests/legacy-audit-smoke.test.mjs` runs the whole function, and the context census covers destructured keys.
- Throwing on an unreadable diff in the builder stops a tiered run that used to continue on no diff. Intended.
- Synced consumers receive the new legacy modules; the sync closure comes from imports, checked by `bundle:deps:check`.
- Deferred: deleting the retro subcommands (Louis).

## 9. Testing Strategy

**Proof plan**: each behaviour fix has a test that fails on the old code and passes on the new: diff read, run status, `fileOf`, rename egress, pregate ownership and crediting, unit-scoped resume, call ids, repo refusal, protected merge edits, ungraded-only judging, usage checkpoint, retro provenance, each strict parser. The splits are proved by the existing suites and the size gate. Report evidence: full suite result and `size:ratchet:gate`. No paid solo-control or eval run is made.

## 11. Execution Clustering

- **Cluster A** — Phases 1-2 — fix-gate: yes
  - Coupling: both edit the legacy audit and its new modules; Phase 2 fixes code Phase 1 moves.
- **Cluster B** — Phases 3-6 — fix-gate: yes
  - Coupling: all edit solo-control and `scripts/lib/solo-control/`; fixes land in the modules Phase 3 creates.
- **Cluster C** — Phase 7 — fix-gate: final
  - Coupling: independent parsers with one rule, reject bad input.
- **Final gate**: one consolidated independent review over the union diff.
