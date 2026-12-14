# Plan: Memory that checks itself — reference liveness for memory notes and agent-context files
- **Date**: 2026-12-14
- **Status**: Complete
- **Author**: Claude + Louis
- **Scope**: backend (Node ESM CLI + library; stack `js-ts`)
- **Target domain(s)**: `install`, `shared-lib`
- ⚠ **Cross-domain work** — `scripts/check-doc-citations.mjs` is a synced CLI (`install`), its library is `shared-lib`. The crossing already exists; this plan adds no new edge between them.

## Progress
- [x] (2026-12-14) Phase 1 — reference extraction + resolution in the library
- [x] (2026-12-14) Phase 2 — CLI modes (`--kinds`, `--memory`, `--agent-context`, `--gating`) + npm aliases + `check` wiring
- [x] (2026-12-14) Phase 3 — docs + tests
- **Stopping point**: implemented; code audit and PR next.

## Surprises & Discoveries
- Measured 2026-12-14 on this machine's CES memory dir (246 notes): 316 repo-path tokens, **63 do not exist** in the working tree, and 2 of 76 `npm run` aliases are missing. Spot-reading the 63: placeholders (`scripts/foo.mjs` and similar), gitignored generated files (`docs/architecture-map.md`), consumer-side paths (`scripts/.claude-skills/…`, `scripts/.sync-manifest.json`), and genuinely moved or deleted docs (files under the old completed folder, and a retired top-level commit-provenance doc). One verdict ("missing") cannot tell these apart, so the resolver must classify *why* a path is absent (command: ad-hoc `node -e` scan, scratch only, nothing written).
- The same scan over `AGENTS.md`, `CLAUDE.md` and `.claude/rules/*.md`: **37 aliases, 0 missing; 190 paths, 11 not found**, and all 11 are either `lib/…` shorthand for `scripts/lib/…` or gitignored generated files. After the two exclusions below, the agent-context set is clean — a zero-tolerance gate is affordable today.
- The batched history call is cheap: `git log --diff-filter=DR -M --name-status --format=%H` on CES took **0.38 s, 724 output lines** (measured 2026-12-14, `Measure-Command` in PowerShell, this worktree at `6f43375e`). No `--since` cap is needed today; the budget path stays for larger consumers. Re-measured with `-z`, 3 runs each (2026-12-14): CES 2,575 commits **0.35–0.36 s**; wine-cellar-app (the largest local consumer) 3,862 commits **0.53–0.61 s**. Budget: the existing per-call `LIMITS.gitCallMs` (10 s), i.e. >16x the slowest measured run; a breach is an incomplete scan (R2-H1), never green.
- Call-shaped symbols in memory (`` `foo()` ``): 30 distinct, 7 not defined in any tracked `.mjs/.js/.cjs`, of which 2 are JS built-ins (`startsWith`, `Number`) and at least 3 live in other repos. Too noisy for v1 — see D3.

## Decision Log
- **D1 — Extend `check-doc-citations`, add one sibling library module.** `get-neighbourhood` (k=8, coverage `verified`) returned `precedent / above-floor-cluster` on `main` in `scripts/check-doc-citations.mjs`; every other hit was `doc-citations.mjs` symbols. Reading them: the run-scoped git query planner `createGitReader` (`scripts/lib/doc-citations.mjs:137 (6f43375e)`) and its bounds `LIMITS` (`:24`) are exactly what the new resolvers need, so they are **extended** (three new reader methods) rather than copied. Extraction and resolution of the two new reference kinds go in a sibling, `scripts/lib/doc-ref-liveness.mjs`, because `doc-citations.mjs`'s doctrine is "pinned line content" and folding path/alias semantics into `resolveCitation` would blur its verdict set. Rejected: extending `check-docs-refs.mjs` — its grammar is `docs/**.md`-only, its drift baseline is keyed `<file>→<target>`, and it is already load-bearing in `check` (the same reason `doc-citations.mjs:9-14` gives for being a sibling).
- **D2 — No `last-verified:` stamp.** The check is a cheap pure function of (note bytes, repo state); a stamp is a cached copy of its answer that goes stale the moment the repo moves, which is the failure this plan exists to remove. "Re-verify when read" is served by re-running, not by trusting a date. Rejected: writing `metadata.last_verified` into memory frontmatter — also the only write this CLI would ever make outside stdout, which breaks its "writes NOTHING" contract (`scripts/check-doc-citations.mjs:12-15 (6f43375e)`).
- **D3 — v1 checks three kinds: repo paths, `npm run` aliases, pinned `path:line (sha)` citations. Exported symbols are out of scope**, on the measurement above (30 refs, ≥5 of 7 misses are false positives a resolver cannot rule out without knowing which repo a note is about). Revisit trigger: memory notes gain a declared repo (frontmatter) or symbol refs exceed ~100.
- **D4 — Memory mode is report-only and local; it is never in `check`.** The memory dir lives under the account's config root, outside the repo, and is absent in CI and in the pre-push sandbox. A missing memory dir, or a scan that parsed zero references, **exits 1 with an `unmeasured` line** — never 0. Verdicts themselves do not fail the run (report-only, the existing doctrine).
- **D5 — The agent-context files get a zero-tolerance gate in `check:static`.** `AGENTS.md`, `CLAUDE.md`, `.claude/rules/*.md` and `.github/instructions/*.md` are read every session and their inputs are committed, so the gate is sandbox-honest. It fails on any stale path or alias and on **zero references parsed** (a vacuous pass). Pinned citations stay report-only even here (`check-doc-citations.mjs:6-10` doctrine). No baseline file: measured clean today, so an offender is fixed, not recorded.
- **D6 — A path token is only extracted when its first segment is a known top-level name of THIS repo**: the union of (a) `git ls-tree --name-only HEAD`, (b) the working tree's root entries that are not ignored (a top-level dir added but not yet committed), and (c) the first segments of every path ever deleted in history (`git log --diff-filter=D --name-only --format=`, one call per run, memoised) — so removing the LAST file under a top-level directory does not make every old reference to it invisible (audit R1-H2). That asks git what the repo contains instead of a hand-kept prefix list, makes `lib/…` shorthand and other repos' paths (`src/…` in a wine note) structurally invisible, and keeps root-level bare names (`package.json`) out — those can only resolve. Residual blind spot, stated: a reference to a top-level name that has never existed in this repo at all is not extracted (it is indistinguishable from another repo's path). **Building this vocabulary is a scan stage with its own completeness** (audit R2-H1): if any of (a)–(c) fails or breaches the budget, the summary carries `complete: false, incomplete: ['vocabulary']`, every gated run exits 1, and report-only output prints `INCOMPLETE: top-level vocabulary could not be built — refs under deleted top-level dirs were not extracted` — a partial vocabulary is never used silently.
- **D11 — One verified snapshot per input, read once** (audit R3-H1/H2/M1). Enumeration produces `inputs: [{label, text}]` and an `inputErrors: [{label, reason}]` list; both scanners consume the snapshot and never reopen a pathname. `scanDocuments` gains an `inputs` form beside its existing path form (the path form builds snapshots with today's read, so default CLI behaviour and consumers are byte-identical). Required inputs: `--agent-context` requires `AGENTS.md` and `CLAUDE.md` to exist and every `git ls-files` hit under `.claude/rules/` and `.github/instructions/` to be readable; `--memory` requires every direct `*.md` child. Any enumeration or read error lands in `inputErrors`, sets `complete: false`, and fails a gated run even when other inputs parsed references. Memory files are opened with `O_RDONLY | O_NONBLOCK` where the platform defines `O_NONBLOCK` (a FIFO swapped in after `lstat` cannot block the open), then identity-checked (D9), then read through the fd with the existing `LIMITS.documentBytes` bound.
- **D12 — Repo-path containment** (audit R3-M2). `ok` requires the path to exist under `repoRoot` AND, when `lstat` shows a symlink anywhere on it, its `realpath` to stay inside the canonical repo root; an escaping or unresolvable symlink is `escapes-repo` (stale set — it gates). Only existence is tested; the target is never read.
- **D13 — Memory mode has its own document bound** (final gate G1). `LIMITS.documentsPerRun` (200) stays the default for doc scans; memory mode passes `limits: {...LIMITS, documentsPerRun: MEMORY_DOCUMENTS_PER_RUN}` with `MEMORY_DOCUMENTS_PER_RUN = 1000` (measured corpus 246 → ~4x headroom). Exceeding it never truncates silently: inputs past the bound are listed in `inputErrors` as `document-budget`, `complete: false`. Tested at exactly the cap and at cap+1 with a small injected limit.
- **D14 — `git check-ignore` exit contract** (final gate G2). The reader's `git()` helper gains an optional `input` (stdin) argument, used only by `ignoredAmong`; when `input` is absent, stdio stays `['ignore','pipe','ignore']` (unchanged). `ignoredAmong` treats exit 0 as "parse the NUL list", **exit 1 as "none ignored" (empty set, not an error)**, and any other exit, spawn error or timeout as an incomplete ignore stage (`incomplete: ['ignore']`, every affected ref `unresolvable/ignore-check-failed`). Unit tests cover exit 0, exit 1 and a forced fatal.
- **D10 — Git output is NUL-delimited** (audit R2-M3): the history call is `git log -z --diff-filter=DR -M --name-status --format=%x00%H` and is parsed as records `<sha>` then `(status, path[, newPath])` tuples, NUL-separated, so quoted non-ASCII pathnames never reach the map; `git check-ignore -z --stdin` likewise. Newest removal wins (log order is newest-first; the first record seen for a path is kept). `git ls-tree -z --name-only HEAD` for (a).
- **D7 — Span ownership: pins are extracted first and own their span** (audit R1-H3). The path extractor runs over the line with every pin's `raw` span masked, so `scripts/x.mjs:12 (abc1234)` is one `pin` and never also a `path`; a pin to a since-renamed file stays report-only, as pins are by doctrine. An unpinned `path:line` (no sha) IS a path reference; its `:line` is dropped.
- **D8 — Resolution order for an absent path is history first, ignore second** (audit R1-H5): (1) exists in working tree → `ok`; (2) has a deletion commit → `renamed`/`deleted` even if an ignore rule now matches it; (3) never tracked and `git check-ignore` matches → `ignored`; (4) else `never-tracked`. Known residual: a typo beneath a broadly ignored directory reads `ignored` — it is printed, not hidden, but it does not gate.
- **D9 — Memory input containment** (audit R1-H4). The memory ROOT may be a symlink/junction (an account's config dir often is — `scripts/lib/harness-paths.mjs:16-22 (6f43375e)` documents it), so the root is `realpath`-ed once and accepted. Every entry inside it is `lstat`-ed and refused if it is a symlink or not a regular file (`unresolvable/symlink-refused`, `not-a-file`); only direct children are read (no recursion). An index-link target must be a bare basename matching `^[\w.-]+\.md$` — anything with `/`, `\`, `..` or a drive letter is reported `link-missing/outside-memory-dir` without touching the filesystem. The check-then-read window is closed by identity, not by trust (audit R2-M1): `lstat(path)` → `openSync(path, 'r')` → `fstatSync(fd)`; the file is read **through that same fd** only if the lstat says regular file AND `fstat.dev === lstat.dev && fstat.ino === lstat.ino` (Node reports a file index as `ino` on Windows too). An entry swapped for a symlink between the two calls opens the target, whose identity differs, and is refused `unresolvable/entry-changed`. Where `ino` is `0` (a filesystem that does not report it), containment cannot be established and the entry is refused `unresolvable/identity-unavailable` — fail closed. Tested with an injectable `fs` that swaps the entry between `lstat` and `open`.

- **D15 — An explicit expected-absent list** (found at implementation; the recommendation in audit R1-H5). The plan measured the agent-context files as clean after two exclusions; they were not: `.githooks/pre-push.local` and `scripts/.sync-owned.json` are consumer-written, and `docs/architecture-map.md` was tracked once and is now generated. `scripts/lib/doc-ref-exclusions.mjs` holds them with reasons, shared with `check-docs-refs.mjs` (whose `GENERATED_UNTRACKED_TARGETS` moved there), so the two checkers cannot disagree.
- **D16 — Snapshot reading lives in `scripts/lib/doc-ref-inputs.mjs`**, not in the scan module, and `AGENTS.md` carries the one stated sentence the poison pill (`scripts/gate-contracts/docs-context-refs-gate.json`) is bound to.

## Outcomes & Retrospective
- 2026-12-14 plan audit: 3 GPT rounds (H5 M2 → H1 M4 → H2 M2), 16 findings, acceptance 100% each round (all fixed in the plan as D7–D12); stopped at the 3-round default cap. Gemini final gate: round 1 CONCERNS (G1 document bound, G2 check-ignore exit contract → D13, D14), round 2 **APPROVE** (0 blocking, 0 debt).

- 2026-12-14 implemented: `npm run docs:context-refs:gate` parses 241 paths + 41 aliases, 0 stale; `npm run memory:check` parses 335 paths, 76 aliases, 101 index links and reports 60 stale (counts only).

## Idempotence and Recovery
- Every new mode is read-only: re-run freely. No store writes, no file writes.
- Undo: revert the PR; the `check:static` entry and the two npm aliases are the only wiring.
- Resume: `node scripts/plan-record.mjs resume --plan docs/plans/reference-liveness-memory-check.md`.

## 1. Context Summary

**What exists today.**
- `scripts/check-doc-citations.mjs` (report-only, synced to consumers via `scripts/lib/sync-entry-lists.mjs:265 (6f43375e)`) re-resolves pinned `path:line (sha)` citations in the documents named on argv. Exit 1 only on scanner failure or `--require-citations` with nothing parsed.
- `scripts/lib/doc-citations.mjs` — `extractCitations` (two-stage, fences skipped), `createGitReader` (memoised git query planner with call/time budgets), `resolveCitation`, `scanDocuments`.
- `scripts/check-docs-refs.mjs` — the `docs:refs:gate` in `check:static`; `docs/**.md` targets only.
- Memory location: `resolveHarnessMemoryDir({repoRoot})` (`scripts/lib/memory-paths.mjs:48 (6f43375e)`) → `harnessMemoryDir` (`scripts/lib/harness-paths.mjs:45`), honouring `FRICTION_MEMORY_DIR` and `CLAUDE_CONFIG_DIR`; it must be given the MAIN checkout, which `resolveMainRootOrNull` (`scripts/lib/audit/transcript-archive.mjs:121`) derives from `--git-common-dir`.
- Memory index parsing: `parseMemoryIndex` (`scripts/lib/friction/retro/memory-tripwires.mjs:31 (6f43375e)`) returns every `[title](file.md)` link with its line; `index-*.md` sub-index links are filtered out there, so this plan reads links with its own small matcher over `MEMORY.md` **and** `index-*.md` (a dead sub-index link is a stale reference too).
- Only guard today: verification-discipline §1 ("pin a line number to the commit you read it at"), checked by `docs:citations` on demand.

**Code Trace.** `main()` `scripts/check-doc-citations.mjs:42 (6f43375e)` → `scanDocuments` `scripts/lib/doc-citations.mjs:288` → `extractCitations` `:85` + `createGitReader` `:137` → `resolveCitation` `:243` → summary/findings → human or JSON print `scripts/check-doc-citations.mjs:91-110`. Memory resolution path: `resolveMainRootOrNull` `scripts/lib/audit/transcript-archive.mjs:121` → `resolveHarnessMemoryDir` `scripts/lib/memory-paths.mjs:48` → `harnessMemoryDir` `scripts/lib/harness-paths.mjs:45`.

**Patterns reused**: `createGitReader` (extended), `LIMITS`, `fencedRanges`, `resolveHarnessMemoryDir`, `resolveMainRootOrNull`, `assertKnownFlags`. **New**: one sibling module.

**Neighbourhood considered**: `precedent` (above-floor-cluster) — `main` @ `scripts/check-doc-citations.mjs`; `review` — `scanDocuments`, `extractCitations`, `resolveCitation`, `createGitReader`, `fencedRanges`, `unresolvable`, `badPath` @ `scripts/lib/doc-citations.mjs`. Decision: extend + sibling (D1).

**Security incident neighbourhood**: INC-001 (symlink-resolving sensitive paths) is the nearest record. This CLI never sends anything to an external API and never follows a memory-dir symlink (D-sec below), so the incident's egress path is not reachable; addressed in §Security.

## 2. Proposed Architecture

```mermaid
graph LR
  CLI["check-doc-citations.mjs main()"] -->|"docs on argv / --agent-context"| ENUM["enumerate inputs"]
  CLI -->|"--memory"| MEM["resolveMainRootOrNull → resolveHarnessMemoryDir"]
  MEM --> ENUM
  ENUM --> SCAN["scanDocuments (pins)"]
  ENUM --> LIVE["scanReferences (paths, npm, index links)"]
  SCAN --> READER["createGitReader (shared, budgeted)"]
  LIVE --> READER
  LIVE --> PKG["package.json scripts (read once)"]
  SCAN --> OUT["summary + findings → stdout"]
  LIVE --> OUT
```

**Reference kinds and verdicts** (single closed set per kind, exported as constants):

| Kind | Extracted from | Verdicts |
|---|---|---|
| `pin` | `path:line (sha)` — unchanged `extractCitations` | `ok` · `moved` · `drifted` · `unresolvable` (unchanged) |
| `path` | `top/…/name.ext`, first segment ∈ tracked top-level entries (D6); fenced blocks skipped; tokens carrying `*`, `<`, `{` are never matched | in D8 order: `ok` (exists in working tree) · `renamed` (absent; its last removal was a rename → `newPath`) · `deleted` (absent; last commit that deleted it → `sha`) · `ignored` (absent, never tracked, `git check-ignore` matches — generated/local, not stale) · `never-tracked` (absent, no history, not ignored: placeholder, typo, or another repo's path) |
| `npm` | `npm run <alias>` | `ok` · `alias-missing` |
| `index-link` | `[t](file.md)` in `MEMORY.md` / `index-*.md` (memory mode only) | `ok` · `link-missing` |

`renamed`, `deleted`, `never-tracked`, `escapes-repo`, `alias-missing`, `link-missing` are the **stale** set. `ignored` is reported but is never stale. A budget breach yields `unresolvable/<reason>` for the remaining refs — never a silent skip, never `ok`.

**Key decisions**
- History lookups are paid **only for absent paths** and are batched (audit R1-M1): ONE `git log --diff-filter=DR -M --name-status --format=%H` over the whole history builds a map `deletedPath → {sha, renamedTo?}` (the same call that yields D6's deleted first segments), then ONE `git check-ignore --stdin` batch for the absent paths that have no history. Per-path `git log`/`git show` calls are not used at all, so the cost is two git calls per run regardless of how many paths are missing. Measured target before implementing: time that one `git log` on CES (record the figure in Surprises); if it exceeds ~5s, cap it with `--since` of the oldest pin/plan date and report `history-truncated` in the summary rather than silently. All through the existing budgeted `git()` (#17 N+1 prevention, #1 DRY).
- `npm` aliases resolve against the scanned repo's `package.json` `scripts`, read once. A missing or unparseable `package.json` makes every `npm` ref `unresolvable/no-package-json` (fail closed, #15).
- Memory mode scans every `*.md` directly in the memory dir (`MEMORY.md`, `index-*.md`, notes), refuses symlinked entries (reported `unresolvable/symlink-refused`), and labels each finding with the note's **basename only** — the report never prints the absolute memory path (#16, privacy).
- `--gating` changes the exit code only: exit 1 when any `path`/`npm`/`index-link` finding is stale **or `unresolvable`** (budget breach, missing `package.json`, I/O failure — audit R1-H1), or when zero references of the **gated** kinds were parsed — counts are kept per kind (`parsed: {pin, path, npm, indexLink}`) and pins never count toward non-vacuity (audit R2-M2) — or when the scan is incomplete (D6). A gated run is green only if every gated reference was positively resolved to `ok` or `ignored`. Pins never gate (D5). The summary carries `complete: true|false` (false whenever any reference is `unresolvable`) so a report-only reader can also tell an incomplete scan from a clean one.
- `--kinds` defaults to `pin` (byte-identical behaviour for existing callers and consumers, #18); `--memory` and `--agent-context` default to `pin,path,npm` (+ `index-link` for memory).

### Security Considerations
- **Egress**: none. Output is stdout only; nothing is written, logged to the store, or sent to an LLM. The memory dir's content never leaves the process except as `basename + line + matched token + verdict` on the operator's own terminal.
- **Public repo**: no committed file names the memory dir beyond `~/.claude/projects/<repo-slug>/memory/`; tests build fixture memory dirs in `os.tmpdir()` with synthetic notes.
- **Symlinks** (INC-001 class): memory entries that are symlinks are refused, never followed; index-link targets are basename-only (D9). Path tokens are checked with the existing `badPath` (`scripts/lib/doc-citations.mjs:233`) — no absolute paths, no `..`, no NUL — before any `fs` or `git` call; `fs.existsSync` is joined under `repoRoot` only.
- **Subprocess**: argv arrays only, no shell, pager/textconv off — the existing `git()` wrapper.

## 6. Sustainability Notes
- A new reference kind is one extractor + one resolver + one verdict row; the CLI loops over registered kinds (#2 open/closed).
- Assumption that may change: the harness memory location. It is owned by `harness-paths.mjs` already; this plan adds no second resolver (#5).
- Assumption: memory notes are mostly about THIS repo. `never-tracked` is worded to admit "another repo's path" so the report does not over-claim.

## 7. File-Level Plan

**Right-sizing gate**
- *Band-aid*: a one-off `node -e` scan like the measurement above, run when someone remembers.
- *Over-engineered*: a memory database with per-entry stamps, a SessionStart hook that blocks on stale entries, symbol resolution with per-repo routing.
- *Chosen*: three resolvable kinds in the existing report-only CLI, plus one zero-tolerance gate on the committed files every session reads. Current requirements: memory notes measured 20% dead-path; agent-context files measured clean and must stay so.

**Manual vs scripted**: scripted (the CLI); cleaning the 63 stale memory refs is a separate, human-owned pass (memory edits are Louis's working set) — this plan does not edit memory.

### 7b. Implementation Phases

**Phase 1 — Library**: extend `createGitReader` with `topLevelEntries()`, `ignoredAmong(paths)`, `pathHistory(p)`; add extraction + resolution of `path`/`npm`/`index-link`. Files: `scripts/lib/doc-citations.mjs` (modify), `scripts/lib/doc-ref-liveness.mjs` (create).
- `doc-ref-liveness.mjs` exports: `REFERENCE_KINDS`, `STALE_VERDICTS`, `extractReferences(text, {topLevel, kinds, isIndex})`, `resolveReference(ctx, ref)`, `scanReferences(docs, {repoRoot, kinds, labelOf, reader})`.

**Phase 2 — CLI + wiring**: flags `--kinds`, `--memory`, `--agent-context`, `--gating`; merged summary (`referencesParsed`, per-verdict counts, `stale`); exit contract below; npm aliases `memory:check` (`--memory`) and `docs:context-refs:gate` (`--agent-context --gating`), the latter appended to `check:static`; `bundle:deps` regenerated for the new import. Files: `scripts/check-doc-citations.mjs` (modify), `package.json` (modify), `scripts/lib/bundle-deps.json` (modify, regenerated).

Exit contract (extends today's):

| Situation | Exit |
|---|---|
| scan completed, report-only | 0 |
| scanner failure | 1 |
| `--memory` and the memory dir is absent / unreadable | 1 (`unmeasured: memory dir not found`) |
| `--memory` or `--agent-context` and 0 references parsed | 1 (`unmeasured: 0 references`) |
| `--gating` and ≥1 stale or `unresolvable` `path`/`npm`/`index-link` | 1 |
| `--require-citations` and 0 pins (unchanged) | 1 |
| bad CLI input | 2 |

New exits reuse the CLI's existing exit points so the `stdout:flush:gate` / `emit:exit:gate` populations do not grow; if a ratchet still moves, stop and report (never re-baseline).

**Phase 3 — Docs + tests**: a "Reference liveness" section in `docs/reference/reference-integrity.md` (kinds, verdicts, exit contract, why no stamp, memory mode is local-only). Files: `docs/reference/reference-integrity.md` (modify), `tests/doc-ref-liveness.test.mjs` (create), `tests/check-doc-citations-cli.test.mjs` (create).

**Close-out (not a phase)**: `npm run bundle:deps`, `npm run docs:context-refs:gate`, `npm run docs:citations -- docs/plans/reference-liveness-memory-check.md`, targeted `node --test` on the two new suites + existing `tests/*doc-citations*` + the sync-closure suites that enumerate synced CLIs (`tests/relocation-guard.test.mjs`, `tests/cli-entry-guards.test.mjs`); `npm run guards:preflight`. The full `npm test` is NOT run locally — per this repo's rule CES's full suite runs in GitHub Actions (`full-suite.yml`) on the PR, and its result is recorded in the PR before merge (audit R1-M2).

## 8. Risk & Trade-off Register
- **`never-tracked` noise in memory mode** (placeholders, other repos). Accepted: report-only; worded honestly; Louis triages.
- **The context gate blocks an unrelated PR** when a file is renamed and AGENTS.md still names it. That is the intended catch; the fix is in the same PR.
- **Path regex false positives in prose** (`e.g. scripts/x.mjs`): only top-level-anchored tokens with an extension are taken, fences skipped. Residual false positives are visible, not silent.
- **Consumers**: the CLI is synced. Default `--kinds pin` keeps their behaviour; the new library rides the sync closure via `bundle-deps.json`.
- **Deferred**: verify-on-read via a SessionStart hook that prints stale entries before the session reads `MEMORY.md` — a follow-up once the report's noise level is known; it would be Claude-Code-only acceleration. Symbols (D3).

## 9. Testing Strategy
Unit (`tests/doc-ref-liveness.test.mjs`, temp git repo built in the test):
- extraction: top-level anchoring (D6), fences skipped, `*`/`<>` tokens not matched, trailing punctuation and `:line`/`#anchor` stripped, `npm run x:y` captured, index links parsed from `MEMORY.md` and `index-*.md`.
- resolution: one fixture per path verdict — `ok`, `ignored`, `renamed` (git mv + commit), `deleted` (git rm + commit), `never-tracked`; `alias-missing`; `link-missing`; budget breach → `unresolvable`.
- audit R1 regressions: a whole top-level dir removed (refs to it still extracted, verdict `deleted`); a new uncommitted top-level dir (refs extracted, `ok`); a pin to a renamed file is one `pin` and zero `path` refs; a formerly tracked path now matched by an ignore rule reads `deleted`, not `ignored`; a mixed gated run (some `ok`, one `unresolvable`) exits 1; many misses sharing one deletion commit cost exactly the two batched git calls (assert `reader.gitCalls`).
- audit R2 regressions: forced history failure with one live ref and one ref under a deleted top-level dir → `complete:false`, gated exit 1; a document with a valid pin but no path/npm refs → gated exit 1 (`unmeasured: 0 gated references`); renamed and deleted paths containing non-ASCII characters and spaces resolve through the `-z` parser; the live context corpus asserts `parsed.path ≥ 100` and `parsed.npm ≥ 20` (measured 190 / 37) so an extractor regression cannot pass as clean.
- audit R3 regressions: one unreadable rules file + one good context file → gated exit 1 with the bad file in `inputErrors`; spy fs proves neither scanner reopens a memory entry after the snapshot; a FIFO swapped in after `lstat` (POSIX only, `t.skip` on win32 with the reason) is refused within a 2 s test timeout; a repo symlink pointing outside the checkout → `escapes-repo`, one pointing inside → `ok`.
- memory containment: symlinked entry refused; entry swapped between `lstat` and `open` (injected fs) refused `entry-changed`; index link `../x.md`, `sub/x.md` and `C:x.md` → `outside-memory-dir` with no fs access; a symlinked memory ROOT is accepted (junction case).
- **negative controls**: a doc citing only live paths reports 0 stale; the same doc with one renamed path reports exactly 1 `renamed` with the right `newPath` (red-then-green, one defect at a time).
- **vacuous-pass guard**: a doc with no references → `referencesParsed: 0`, and under `--agent-context`/`--memory` the CLI exits 1.

CLI (`tests/check-doc-citations-cli.test.mjs`, spawned via `scripts/lib/child-process.mjs`):
- `--memory` with `FRICTION_MEMORY_DIR` → absent dir exits 1 `unmeasured`; fixture dir with one stale note exits 0 report-only, output names the note basename and never the absolute dir.
- `--gating` exits 1 on one stale alias, 0 when fixed.
- default invocation without flags is unchanged (pins only) — regression guard for consumers.

**Proof plan**
| Behaviour | Oracle | Pass condition | Evidence in report |
|---|---|---|---|
| stale path classified | fixture repo test | 5 verdict fixtures each land in their bucket | test names + counts |
| gate is non-vacuous | test + live run | 0 refs → exit 1; live AGENTS.md set parses ≥100 refs, 0 stale | `npm run docs:context-refs:gate` summary line |
| gate catches a real break | negative control | renaming a cited file in a scratch commit makes the gate exit 1 | command + exit code |
| memory mode never reads green on absence | CLI test | absent dir → exit 1 | test name |
| live value | one local run of `npm run memory:check` | summary counts printed; compared to the 63/316 baseline | counts only — no note content in the PR |
