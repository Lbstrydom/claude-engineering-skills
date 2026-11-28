# Plan: Harden the consumer `skills:hydrate` step — a tracked, tested bootstrap

- **Date**: 2026-11-28
- **Status**: Complete — implemented and audited (GPT 6 rounds, Gemini APPROVE); PR open
- **Author**: Claude + Louis
- **Scope**: backend (CLI + sync layout + doctor probe + docs; no UI). Stack `js-ts`.

> **Target domain(s)**: `scripts`, `shared-lib`
> - ⚠ **Cross-domain work** — a new CLI (`scripts`) plus the sync layout oracle and the
>   worktree-preflight oracle (`shared-lib`). The crossing is the point: the layout decides
>   where the bootstrap lands.

> **Citations are pinned to `c622c845`** (`origin/main`, 2026-11-28).

**Neighbourhood considered** (`get-neighbourhood`, k=8): every hit is `review` band —
`planHydration`, `pruneStale`, `resolveMainWorktree`, `resolveExplicitSource`,
`hydrationNotes`, `main` in `scripts/skills-hydrate.mjs`, and one unrelated test helper.
Nothing rose above the repo's noise floor; the hits are the code this plan reshapes.

---

## 1. Context Summary

**What exists today.** A consumer's synced tooling lives in the gitignored
`scripts/.claude-skills/`, so `git worktree add` never populates it. The remedy is a
`skills:hydrate` npm script. Its canonical text is `CONSUMER_HYDRATE_NPM_SCRIPT`, a
~1,200-char `node -e` one-liner (`scripts/lib/worktree-preflight.mjs:45 (c622c845)`),
quoted byte-for-byte in `docs/runbooks/consumer-adoption.md` §"Linked git worktrees" →
Remedy 1 and in `docs/audit/shared-references/worktree-preflight.md` (synced into every
skill's `references/`). `scripts/skills-hydrate.mjs` is the CES-side twin (`planHydration`
`:144`, `pruneStale` `:255`, `main` `:350`, all `c622c845`).

**Code Trace.**
- Consumer `npm run skills:hydrate` → the inline recipe: `git rev-parse --git-common-dir` →
  `p.resolve(dir)===p.resolve(src)` lexical compare (no `realpath`) → `f.cpSync(src,dir)` →
  recursive `prune` with `f.rmSync(dp,{recursive:true,force:true})` → copy
  `scripts/.sync-manifest.json` **if it exists**, else print "no bundle stamp" and exit 0
  (`worktree-preflight.mjs:45`).
- CES `npm run skills:hydrate` → `scripts/skills-hydrate.mjs:350 main` → `planHydration`
  (`:144`) → `fs.cpSync` (`:392`) → `pruneStale` (`:255`) → `copyFileSync` of the manifest
  when present; a missing stamp is a `copy` with a warning, exit 0.
- Doctor: `scripts/lib/doctor/probes.mjs:152 computeHydrationPlan` → `planHydration`;
  probe `hydration/remedy-missing` (`:191`) → `checkMarkerRemedies`
  (`worktree-preflight.mjs`) → `isCircularRemedy` / `hydrateStampCapability`
  (sha256 recognition of published recipes).
- Sync layout: `scripts/lib/sync-path-map.mjs` `sourceRelToDestRel` maps `scripts/<x>` →
  `scripts/.claude-skills/<x>`, with exact exceptions (`MANIFEST_PATH`, `EXPECTED_SCHEMA_*`,
  `OWN_MODEL_COVERAGE_*`). Non-importable assets ship from
  `scripts/lib/sync-inventory.mjs:60 CORE_ASSETS`. Tracked destinations need an EOL pin in
  `scripts/lib/sync-eol-pins.mjs:62 EOL_PIN_GLOBS` or the sync aborts that consumer.
- End-of-sync summary: `scripts/lib/sync-run-summary.mjs:27 describeCircularHydrate`,
  `:39 describeStamplessHydrate`, fed by `circularHydrateEntry` (`worktree-preflight.mjs`).

**Defects (consumer review, re-verified against the code above):**
1. **Fails open** — missing stamp → exit 0 in both copies.
2. **No stamp validation** — copied unparsed; malformed JSON is indistinguishable downstream
   from missing (`readBundleStamp` → null).
3. **Link hazard (data loss)** — lexical compare, no `realpath`, no link refusal, and
   recursive `rmSync`/`cpSync` that write and delete through a junction or symlink at (or
   inside) `scripts/.claude-skills`. One consumer already lost a `node_modules` through a
   junction.
4. **Untestable inline copy that drifts per consumer** — the sync never edits a consumer's
   `package.json`, so every published revision of the one-liner is permanent in each consumer
   that pasted it. Two consumers run stale copies today.
5. **Thin output** — `copied 2/2 items` names nothing, counts nothing; no dry run.

## 2. Proposed Architecture

### The bootstrap decision — a TRACKED, synced file, outside the gitignored tree

**Chosen:** a dependency-free CLI, source `scripts/hydrate-bootstrap.mjs`, which the sync
writes to **`.audit-loop/hydrate-bootstrap.mjs`** in every consumer — tracked, like the
migrations and `expected-schema.json` beside it. The canonical entry becomes one line:

```json
"skills:hydrate": "node .audit-loop/hydrate-bootstrap.mjs"
```

Why this and not the one-liner (settled against `sync-path-map.mjs` and
`.claude/rules/consumer-sync.md`):

- **The runbook's own rule admits it**: "anything that has to be present in every worktree
  must ride on tracked content" (`consumer-adoption.md` §Linked git worktrees). A synced file
  at a *tracked* destination rides on tracked content exactly as `package.json` does, once
  committed — the same footing every synced `.claude/skills/**` file already has.
- **It ends per-consumer drift (defect 4) structurally.** The one-liner can only be fixed by
  hand in each consumer, and two consumers already missed a fix. A synced file is updated by
  the next sync and committed with the rest of the sync's output.
- **It is a real file, so it is testable** — spawned against real git worktrees in tests,
  not reconstructed from a JSON string.
- **The layout change is one more exact pair in the single oracle**, the same shape as
  `EXPECTED_SCHEMA_SRC/DEST` and `OWN_MODEL_COVERAGE_SRC/DEST` (#5 single source of truth).
  `.audit-loop/` is the established CES-owned tracked namespace in consumers; dropping a
  CES file into the consumer's own `scripts/` would break the isolation rationale
  (`consumer-adoption.md` §Why isolated).

**Constraints this places on the file** (each enforced by a test, §9):
- **node: builtins only, no relative imports** — it runs in a fresh worktree with no
  `scripts/.claude-skills/` and possibly no `node_modules`.
- **Not imported by any synced module.** The import walker would pull it into the closure,
  and a relative specifier written for `scripts/` would not resolve from `.audit-loop/`. It
  ships as a `CORE_ASSETS` entry only.
- **No `node scripts/<owned>.mjs` text** — `sync-rewriter` rewrites such invocations in
  `.mjs` content; the shipped bytes must equal the source bytes.
- **No exports, no entry guard** — the `isInvokedAsScript` rule governs modules that both
  export and execute, where a guard decides whether import-time code runs. This file is
  only ever executed and exports nothing, so there is no guard to get wrong; a test asserts
  zero exports and zero non-`node:` imports, the condition this exception rests on. It sets
  `process.exitCode` and returns rather than calling `process.exit` (stdout drain).
- **`--help` is a pure read** (`help:readonly:gate`); every `rmSync` carries
  `{recursive:true, force:true, maxRetries:3, retryDelay:50}` (rmsync retry guard).

**Rejected alternatives (right-sizing):**
- *Band-aid*: patch the four defects into the one-liner. It stays a string nobody can run
  in a test, and the fix reaches no consumer that already pasted a copy.
- *Over-built*: have the sync edit `package.json`, or a bootstrap that self-updates from
  the main checkout. The sync deliberately never edits `package.json`; self-update is a
  second distribution channel with no current requirement.

### Bootstrap behaviour (the contract)

```mermaid
sequenceDiagram
  participant U as npm run skills:hydrate
  participant B as .audit-loop/hydrate-bootstrap.mjs
  participant G as git
  participant M as main checkout
  participant W as this worktree
  U->>B: argv (--dry-run, --json, --from)
  B->>G: rev-parse --git-common-dir (unless --from / SKILLS_SOURCE)
  B->>M: realpath + lstat source tree and stamp
  alt same realpath as cwd
    B-->>U: main checkout, exit 0 (or no tooling here, exit 1)
  else no source tree / no stamp / bad stamp / link anywhere
    B-->>U: refuse, name the item, exit 1, nothing written
  else ok
    B->>W: plan (add, update, unchanged, prune)
    opt not --dry-run
      B->>W: drop old stamp, write files, prune, write stamp LAST
    end
    B-->>U: per-item report with counts, exit 0
  end
```

**Trust model (stated, not implied).** Non-adversarial: the hazard is a junction or
symlink *left in place* (by a person, a tool, an old workaround), not a hostile process
racing the hydrator. The checks below make a leftover link a refusal; the per-operation
re-check and the lock narrow the window a concurrent *benign* writer could open. Defeating a
deliberate attacker with no-follow primitives is out of scope — Node offers no portable
`O_NOFOLLOW`-at-every-component on Windows.

Order of checks, **all before the first write** (#13 validation, #15 error handling):
1. Base = `--from`/`--from=` → `SKILLS_SOURCE` → parent of `git rev-parse
   --path-format=absolute --git-common-dir`. Unknown flag, or `--from` without a value →
   exit 2. git cannot answer → exit 1 (`no-git`).
2. Compare **`fs.realpathSync`** of cwd and base (defect 3). Equal → main checkout: exit 0
   with the source tree present, exit 1 (`no-tooling-here`) without it.
3. Source tree `base/scripts/.claude-skills` — absent → exit 1 (`no-tooling-in-main`). The
   tree, the stamp, or `base/scripts` being a link, or the tree containing any link →
   refuse (the sync never writes links). The source holds the sync's lock
   (`LAYOUT_CONSTANTS.SYNC_LOCK`) or in-progress journal (`IN_PROGRESS_JOURNAL`) → refuse
   (`source-busy`): a sync is writing it. The sync lock itself is never copied.
4. **Stamp** `base/scripts/.sync-manifest.json` — absent → **exit 1** (`no-stamp`, defect
   1). Otherwise it must parse, be an object, carry `commitSha` as a hex string of 7–64
   chars, and `files` as a non-empty object of string values — the fields
   `readBundleStamp` (`scripts/lib/upstream/commands.mjs:93 (c622c845)`) and the doctor's
   probes consume. Any miss → exit 1 (`bad-stamp`, defect 2). The full `SyncManifestSchema`
   needs zod, which the bootstrap cannot load; a parity test proves every manifest
   `writeManifest` produces passes. Read once; the copied bytes are the bytes validated.
5. **Destination links** — lstat `scripts`, `scripts/.claude-skills`,
   `scripts/.sync-manifest.json`, and every entry of the existing destination tree
   (no-follow walk). Any link → refuse naming the path and its target (defect 3). Also
   refuse if either real tree contains the other.
6. **Lock** — create `scripts/` if absent (one non-recursive `mkdir`, its parent being
   realpath(cwd), then re-checked as not a link), then `scripts/.hydrate.lock` exclusively
   (`wx`) beside the destination, so
   two hydrations of one worktree cannot interleave; held → exit 1 (`busy`), naming the
   lock. Removed in a `finally` on every exit path after it was taken.
7. Plan by content: each source file is `added`, `updated` (bytes differ) or `unchanged`;
   each destination entry absent from the source, **or of the other type** (file vs dir),
   is `pruned`.
8. `--dry-run` → print the plan, every would-prune path by name, exit 0, **no writes**
   (the lock is not taken either).
9. Execute, in this order: remove the old destination stamp; **prune first** (stale and
   type-conflicting entries, deepest first), so a file never blocks a directory that
   replaces it and vice versa; then write added/updated files; then re-read the source
   stamp and fail (`source-changed`) if its bytes differ from step 4's; finally copy the
   validated stamp bytes **last**. **Two boundaries**, re-checked before every `rmSync`,
   `mkdir` and write: (a) an entry of the tooling tree — its parent's realpath lies inside
   realpath(`scripts/.claude-skills`); (b) the tree root itself (created in a fresh
   worktree), the stamp and the lock — their parent's realpath is exactly
   realpath(cwd)`/scripts`, and `scripts` is not a link (created if absent, then
   re-checked). An interrupted run
   leaves no stamp rather than an old stamp over a new tree (honest partial state).
10. **Execution failures** — any error after step 6 (realpath, read, mkdir, write, prune,
    stamp) stops the run: exit 1, code `io-error` with the `phase` and `path`, the stamp
    left absent. Under `--json` exactly one object goes to stdout on success and on failure;
    diagnostics go to stderr.
11. Report (defect 5), one line per item, then a summary line:
   ```
   [hydrate] source: <base> (bundle <sha12>)
   [hydrate] scripts/.claude-skills: <n> files - <a> added, <u> updated, <s> unchanged, <p> pruned
   [hydrate] scripts/.sync-manifest.json: stamp <sha12> copied
   [hydrate] hydrated 2/2 items from <base>
   ```
   `--json` emits one object (`ok`, `code`, `dryRun`, `from`, `to`, `stamp`, `items[]` with
   counts and the pruned names).

Exit codes: 0 hydrated / dry run / main-checkout no-op; 1 refusal; 2 usage.

### `scripts/skills-hydrate.mjs` — plans, then delegates the copy

It keeps what only CES-side tooling can do: the source-repo no-op, the package-manager-aware
install hint (`displayDlx`), the EOL and key notes, and `planHydration` for the doctor. Its
copy branch **spawns the bootstrap** (`process.execPath`, inherited stdio) with the
resolved source as `--from`, so copy, prune and stamp logic exist **once** (#1 DRY). The
bootstrap is resolved from **the invoking installation**, never from the data source
(`--from` names data, not the executable): from `import.meta.dirname`, a consumer layout
(`<root>/scripts/.claude-skills/`) → `<root>/.audit-loop/hydrate-bootstrap.mjs`; the CES
layout → the sibling `scripts/hydrate-bootstrap.mjs`. Absent → exit 1 naming the path. A
child killed by a signal → exit 1 with the signal named; otherwise its exit code. `planHydration`
gains `no-stamp` as a `fail` (exit 1), so the two agree on fail-closed. `pruneStale` is
deleted (no caller left); `--dry-run` joins `KNOWN_FLAGS` and is passed through.

### Doctor + sync summary — recognise the retired recipes

`checkMarkerRemedies` gains three verdicts beside `missing`/`circular`/`stampless`:
- `outdated` — the body is a **retired canonical** inline recipe (recognised by sha256, as
  `hydrateStampCapability` already does); it fails open and deletes through links, so the
  doctor fails it and names the one-line replacement. The current one-liner's sha moves into
  the retired-stamping set.
- `bootstrapMissing` — the body runs `.audit-loop/hydrate-bootstrap.mjs` and the file is not
  there.
- `bootstrapUncommitted` — what a worktree made from `HEAD` receives is not the remedy on
  disk: `HEAD:package.json`'s `skills:hydrate` differs from the working tree's, or
  `git cat-file -e HEAD:.audit-loop/hydrate-bootstrap.mjs` fails. Staged-only counts as
  uncommitted. A git error, or no `HEAD`,
  is not claimed either way. A locally modified copy is not flagged: worktrees run the
  committed version, which still works; the runbook says to commit the sync's output.

`circularHydrateEntry` carries them; `sync-run-summary` prints one line per class.
`hydrateStampCapability` reads the new entry as `stamps`.

## 6. Sustainability Notes

- **Assumption**: the common git dir's parent is the main checkout (unchanged; bare-repo
  layouts remain a documented limit). `--from` stays the escape hatch.
- **Future fixes ship by sync**, not by hand-editing consumers. The retired-recipe sha list
  is the only hand-kept set, and it only ever grows when the inline era is over (now).
- **Pattern**: a tracked, dependency-free bootstrap at `.audit-loop/` is reusable for any
  future "must run before the tooling exists" step.

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — Bootstrap CLI**: the dependency-free hydrator with the contract above.
Files: `scripts/hydrate-bootstrap.mjs` (create), `tests/hydrate-bootstrap.test.mjs` (create).

**Phase 2 — Sync layout**: ship it to `.audit-loop/hydrate-bootstrap.mjs`, tracked and
LF-pinned. Files: `scripts/lib/sync-path-map.mjs` (modify — `HYDRATE_BOOTSTRAP_SRC/DEST` +
both directions), `scripts/lib/sync-inventory.mjs` (modify — `CORE_ASSETS`),
`scripts/lib/sync-eol-pins.mjs` (modify — `EOL_PIN_GLOBS`), `tests/sync-path-map.test.mjs`
(modify — round-trip + mapping).

**Phase 3 — CES CLI delegates**: Files: `scripts/skills-hydrate.mjs` (modify),
`scripts/lib/doctor/probes.mjs` (modify — pass `manifestExists`, read `no-stamp` as
unknown, new remedy details), `tests/skills-hydrate.test.mjs` (modify).

**Phase 4 — Canonical entry + recognition**: Files: `scripts/lib/worktree-preflight.mjs`
(modify — `CONSUMER_HYDRATE_NPM_SCRIPT`, retired sha, `outdated`/`bootstrapMissing`/
`bootstrapUncommitted`), `scripts/lib/sync-run-summary.mjs` (modify),
`docs/runbooks/consumer-adoption.md` (modify — Remedy 1 quote + properties + "commit the
file"), `docs/audit/shared-references/worktree-preflight.md` (modify).

**Close-out (not a phase)**: `node scripts/sync-shared-audit-refs.mjs`, `npm run
skills:regenerate`, `npm run bundle:deps` if the closure check asks, re-baseline
`.skill-size-baseline.json` for the shrunken shared reference, then `npm run skills:check`
and the full `check` through `node scripts/fleet.mjs lease run --kind test --`.

## 8. Risk & Trade-off Register

- **A consumer must commit the synced file** before worktrees have it. Mitigated by
  `bootstrapUncommitted` in the doctor and the runbook line; until then the old entry keeps
  working (it is `outdated`, not broken).
- **The pause seam**: the mid-run test needs one env var, `HYDRATE_BOOTSTRAP_TEST_PAUSE`,
  naming a release path. When set, after copying the child writes `<path>.ready` and waits
  (bounded at 10 s, then proceeds) until `<path>` exists. It only pauses — it writes
  nothing but the marker the test named — so it cannot make a run succeed. Test-only, and
  said so in the file.
- **A null `commitSha` is refused** (found while implementing): `SyncManifestSchema` allows
  it for a sync whose source git could not answer. Every sync runs from a git checkout of
  this repo, and a stamp with no sha is exactly the "cannot say which commit" state the
  fail-closed rule exists to stop, so the bootstrap refuses it; a parity test pins both
  halves (a real `buildConsumerManifest` output passes; its null-sha variant is refused).
- **Refusing every link is strict.** A consumer that deliberately junctions
  `scripts/.claude-skills` now gets a refusal instead of a copy. Accepted: that layout is
  exactly the reported data-loss shape, and the message names the link.
- **Doctor goes red for consumers on the old one-liner** until they swap. Intended — it is
  the migration nudge the two stale consumers need.
- **File modes are not replicated** (round 2 M2, dismissed): every synced tool runs as
  `node <file>`, and the sync itself writes bytes without modes.
- **Deferred**: a bare-repo layout; making hydrate a re-sync. Neither has a current
  requirement.

## 9. Testing Strategy

All in the same commit (Tier 3 — the consumer sync / relocation seam). Tests spawn the real
bootstrap in a temp main repo + `git worktree add` worktree; no network, no provider spend.

**Proof plan** — each behaviour has a red/green oracle, and the **negative control runs the
retired one-liner** (`CONSUMER_HYDRATE_NPM_SCRIPT` at `c622c845`, kept as a test fixture)
against the same fixture, showing the instrument sees the defect:

| Behaviour | Oracle | Pass | Negative control |
|---|---|---|---|
| no source | exit 1, `scripts/.claude-skills` not created | code 1 + absent | with a source tree: exit 0, files present |
| link target refused | dest is a junction/symlink to an outside dir holding a sentinel the source lacks | exit 1; sentinel still there; outside dir unchanged | the retired one-liner on the same fixture deletes the sentinel |
| nested link refused | `dest/lib` is a link | exit 1, nothing written | real dir: hydrates |
| missing stamp | no manifest in main | exit ≠ 0 | retired one-liner exits 0 |
| malformed stamp | `{not json`, and valid JSON without `commitSha` | exit ≠ 0 each | valid stamp: exit 0 and the sha printed |
| prune | file in dest the source dropped | removed, named, counted | a file the source still has is kept |
| `--dry-run` | stale file + new source file | nothing deleted or written; stale path printed | the same run without the flag deletes it |
| per-item counts | `added/updated/unchanged/pruned` | numbers match the fixture | — |
| type transitions | source dir replaces a dest file, and the reverse (nested too) | hydrated tree equals the source | — |
| fresh worktree | no `scripts/` directory at all (and, separately, `scripts/` without the tree) | tree created, stamp written | — |
| concurrency | a held `scripts/.hydrate.lock`; a source sync lock / journal | exit 1 `busy` / `source-busy`, nothing written | lock absent: hydrates |
| source changes mid-run | the pause seam holds the child after copying; the test rewrites the source stamp, then releases | exit 1 `source-changed`, no stamp in dest | unchanged stamp: exit 0 |
| execution failure | a write that fails (read-only target file) | exit 1 `io-error` with phase+path, one JSON object under `--json`, no stamp | — |
| delegation | `skills-hydrate.mjs --from <src without .audit-loop/>` | runs the installation's bootstrap, hydrates | bootstrap absent from the installation: exit 1 naming it |

Plus: `sync-path-map` round trip for the new pair; `computeEolPins` covers the new
destination; the bootstrap source has no non-`node:` import and passes the rewriter
unchanged; `planHydration` and the bootstrap print identical text for the shared branches
(main checkout, no tooling in main, no stamp); `checkMarkerRemedies` reads the new entry as
ok, the retired one-liners as `outdated`, a missing file as `bootstrapMissing`, an untracked
or staged-only one as `bootstrapUncommitted` (committed: clean; git error: not claimed); a
manifest written by `writeManifest` passes the bootstrap's stamp check (parity); the runbook and shared reference quote the new constant
(existing `checkDocumentedRecipes`).

Full suite and `check` run through the fleet lease; CI's full suite is the push-time run.

## Audit trail

- `/audit-plan` GPT: R1 7 HIGH (7 accepted, 3 as compromises), R2 1H 3M (3 accepted, file
  modes dismissed), R3 1H 1M (both folded in). Stopped at the 3-round default with
  acceptance still high; the R3 findings were sequencing details, now fixed.
