# Plan: Python readiness fixes (installer, private runtime, venv tools, quick-fix patterns)

- **Date**: 2026-12-23
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (js-ts tooling; the audited consumer is Python)
- **Target domain(s)**: `install`, `shared-lib`, `claude-hooks`
- ⚠ **Cross-domain work** — four independent fixes that share one evidence document, not one design.
- ⚠ **Near size ceiling**: `scripts/sync-to-repos.mjs` at 100% (1801/1801). New code goes in `scripts/lib/install/`; the file must not grow.

## Progress

- [x] (2026-12-23 10:10) Reproduced all four gaps on Windows 11, Node 22.24.0
- [x] (2026-12-23 11:00) Plan audited: GPT 2 rounds (5H, then 3H; rebuttal settled 2), then the final gate
- [x] (2026-12-23 11:00) Phase 1 to 4 implemented, each red then green
- [x] (2026-12-23 11:00) End-to-end on throwaway projects (Windows): fresh sync, audit with and without `ruff`, offline update
- [x] (2026-12-23 11:30) Code audited
- [ ] PR open, CI green

**Stopping point**: code audited; next: PR and CI.

## Surprises & Discoveries

- `dependency-cruiser` and `ts-morph` are REQUIRED bundle packages but sit in this repo's `devDependencies`, so
  `npm ci --omit=dev` (the installer's own step) omits them. Command:
  `node -e` over `scripts/lib/bundle-deps.json` against `package-lock.json` (`dev: true` on both).
- A spike `npm ci --omit=dev --ignore-scripts --no-bin-links` of the runtime set: 157 packages, 7.3 s, 131 MB,
  10,255 files, no symlinks (measured, warm npm cache).

## Decision Log

- D1 — a private runtime inside `scripts/.claude-skills/`. Rejected: writing a root `package.json` into a Python repo
  (the runbook calls it "a lie about the project"); a machine-global install (a second discovery surface, no version
  pin per consumer); driving from the source checkout (today's workaround, needs a CES clone on every machine).
- D2 — the runtime's lock IS the source lock. Rejected: a derived, pruned lock (about 40 lines of graph walking that
  could disagree with npm); an unlocked `npm install` (transitives float in a tool that reads source code).
- D3 — a failed private install makes the sync exit non-zero. Rejected: a warning, because "✓ Installed" over runners
  that cannot start is the defect being fixed.
- D4 — the project's own environment outranks `PATH`. A repo pins its linter version in its environment.
- D5 — an unavailable tool is NAMED in the verdict line but does not block convergence, the same treatment an
  unavailable wave gets.

## Outcomes & Retrospective

Pending.

## Idempotence and Recovery

Every phase is an ordinary code edit; `git revert` undoes it. In a consumer, the private runtime is recreated by
re-running the sync and removed by deleting `scripts/.claude-skills/`, which the sync already rehydrates.

## 1. Context Summary

Evidence and original measurements: `docs/research/python-readiness.md`. Reproduced on this branch at `a463b6af2`:

| Gap | Command | Observed |
|---|---|---|
| 1 | `execFileSync('npm.cmd', ['--version'])` on Node 22.24.0 | `spawnSync npm.cmd EINVAL` |
| 2 | `node scripts/sync-to-repos.mjs --target-path` into a fresh Python repo, then `openai-audit.mjs code` there | sync exit 0; the runner dies `ERR_MODULE_NOT_FOUND: Cannot find package 'zod'` |
| 3 | audit with `ruff` only in `.venv` | `ruff not available`, `Verdict: PASS` with no mention |
| 4 | seven Python probes through the synced hook | 1 of 7 hits (`# noqa`) |

**Code Trace** (all at `a463b6af2`):

- `install.mjs:373` `installDeps` → `execFileSync('npm.cmd')`; default `installDepsFn` of `bootstrap()` and
  `runDoctor()`. The e2e suite stubs exactly this function, which is why the defect shipped.
- `scripts/sync-to-repos.mjs:763` tier-2 notice → `:1642` `ensureAuditDeps` → `scripts/lib/install/deps.mjs:448`
  returns `no-package-json` → `scripts/lib/install/bundle-deps.mjs:255` `measured:false`.
- `scripts/lib/linter.mjs:122` `isToolAvailable` → `:148` `runTool` → `coverageToolsFrom` →
  `scripts/lib/audit/file-coverage.mjs:280` `_coverage.tools` → never read by
  `scripts/lib/coverage-format.mjs:97` `formatCoverageSuffix`, the one source of the verdict line's suffix.
- `scripts/lib/quickfix-patterns.mjs:85` `PATTERNS` → `matchPatterns` → `.claude/hooks/quickfix-scan.mjs`.

**Neighbourhood considered**: every candidate banded `review` (nothing above this repo's noise floor); the nearest are
the functions being changed (`installDeps`, `classifyConsumerRuntime`, `runProjectTool`). Greenfield is right for the two
new modules. **Incidents**: the path-canonicalisation incident applies to the runtime writer (see Security).

## 2. Proposed Architecture

```mermaid
graph LR
  S[sync-to-repos] --> E[ensureConsumerRuntime]
  E -->|root package.json, no private manifest| A[ensureAuditDeps]
  E -->|otherwise| P[ensurePrivateRuntime]
  P --> M[package.json + lock + .npmrc in a staging directory]
  M --> N[npm ci --omit=dev there]
  N --> V[re-probe npm's own hidden lockfile]
  V -->|complete| R[publish by rename]
  V -->|incomplete| X[sync error, old runtime kept]
```

### Fix 1 — installer

`installDeps` runs `packageManagerInvocation('npm')` (`node npm-cli.js`, no shell) through
`scripts/lib/child-process.mjs`. The bundle is an npm repo with an npm lock, so naming npm is correct here; the
CONSUMER's manager is still decided by `detectPackageManager`. Both modules use `node:` builtins only, so the import is
legal before dependencies exist. A failure reports npm's own stderr tail.

### Fix 2 — private runtime

Node resolves a runner's imports by walking up from `scripts/.claude-skills/`, so a `node_modules` there needs no
change in any runner. The directory is already gitignored and upstream-owned.

- **Prerequisite**: move `dependency-cruiser` and `ts-morph` to `dependencies` in this repo. They are runtime imports of
  the bundle; a test pins "every bundle package is a production dependency". The installer's own `--omit=dev` bundle
  gains them too.
- **Which home** (`runtimeHome(repoRoot)`, one oracle): a private manifest or a `node_modules` already there → private (sticky, so adding a
  `package.json` later cannot leave a stale shadow in front of the root's packages); else a root `package.json` →
  the consumer's own; else private. A `package.json` that exists but does not parse still means "the consumer's own".
- **What is written** (three files, through `writeConsumerFile`, which contains the destination):
  `package.json` (own name, `private`, and the source's `dependencies`, `devDependencies`, `overrides`, `engines`; no
  scripts), `package-lock.json` (the source lock, root name changed), and `.npmrc` (`omit=dev`, `bin-links=false`,
  `ignore-scripts=true`, so `check-deps.mjs --fix`, which runs a plain install there, behaves the same).
- **Install, staged**: inside the per-consumer lock the payload sync already holds, before it is released, so payload and
  runtime are one serialized transaction and a second sync cannot interleave. Delete any leftover `.runtime-staging/`, create it through containment, write the three files there and run
  `npm ci --omit=dev --include=prod --ignore-scripts --no-bin-links --no-audit --no-fund` through `packageManagerInvocation('npm')`,
  capped by `installTimeouts()`. The options are command-line flags because an inherited `npm_config_*` variable outranks
  a project `.npmrc`. `--no-bin-links` matters: `.bin` symlinks would make the worktree hydrator refuse the tree on POSIX.
- **Publish by rename**, only after the staged tree verifies: move the old `node_modules` to `.runtime-previous`, move the staged one in
  (put the old one back if that fails). `package.json` is written before the modules move, because it is the ownership mark:
  a `package.json` or `node_modules` found there without it is refused, never replaced. The lock is written last. Then delete the old tree and the staging directory. npm therefore
  never writes through an existing path, a linked `node_modules` is moved as a link and never followed, and a failed or
  offline update leaves the previous runtime working.
- **Recovery needs no journal**, because each interruption point leaves a state the next sync can tell apart. First step of
  every run: `.runtime-previous` with no `node_modules` → move it back; with a `node_modules` → the new tree had landed,
  delete the old one. Then the completeness check below decides whether to build. Interrupted before the metadata
  writes, the files differ, so it rebuilds. A metadata write failure is a reported error.
- **Do not run an audit while its runtime is being replaced.** Audits take no lock, and in the gap between the two renames an
  import can fail or resolve from a root `node_modules`. The sync prints this when it replaces an existing runtime.
  If concurrent use becomes a requirement, the durable option is versioned runtime directories.
- **Judged by re-probe, never by exit code**: complete when the non-optional production entries of the lock and the
  entries of `node_modules/.package-lock.json` (npm's own content record, written last) match exactly by path and version
  (an extra one is allowed only if the lock lists it as optional), and each required bundle package has its
  `package.json` on disk. "Nothing to do" additionally needs the three files byte-identical to what would be written, so
  a removed, added or bumped package, or a changed integrity hash, reinstalls, and an unchanged re-sync installs nothing.
  Every recorded package must also have its `package.json` on disk. Installed file contents are not re-hashed; npm verified them at install, as in every other consumer.
- **Failure**: the sync reports the reason, the retry (re-run the same sync command, which takes the lock and applies the same
  options), whether an older runtime is still in place, that the skill markdown still works, and counts an error
  (non-zero exit). Dry run only says what it would do.
- **Ownership (sync gate 2C)**: the runtime's entries (`package.json`, `package-lock.json`, `.npmrc`, `node_modules/`,
  `.runtime-staging/`, `.runtime-previous/`) are declared once as `LAYOUT_CONSTANTS.PRIVATE_RUNTIME_ENTRIES`. The gate exempts them ONLY when
  `package.json` there carries the runtime's own name; without it, any of them is an orphan as before. The gate does not
  look inside `node_modules`: its contents belong to npm's record, which the re-probe compares exactly. The requirement
  that states the gate's two exceptions (`REQ-persistence-e56d5956` in `.requirements/ledger.json`) is updated in the
  same commit.
- **Hydration** needs no change: it copies regular files, so a linked worktree gets a working runtime. It refuses while
  the sync lock is held.
- **Health checks**: `makeInstalledProbe` resolves from the tooling directory, which is where the runners resolve from
  (identical answers for a root install, since the walk continues upward). `assessDeclaredBundleDeps` reads the private
  manifest when that is the home and never suggests editing a root manifest that does not exist. For a private home the
  git-HEAD "declared but not committed" comparison does not apply (the file is gitignored by design), and every
  missing-package remedy in `checkBundleDependencies` says to re-run the sync instead of naming an add command.

### Fix 3 — project environment tools

- New `scripts/lib/venv-tools.mjs`: `venvToolCandidates(command, {root, platform})` returns, in order, `.venv` then
  `venv`; `Scripts/<cmd>.exe` (then `bin/<cmd>.exe`, the MSYS layout) on Windows and `bin/<cmd>` on POSIX.
- `language-profiles.mjs` marks `ruff` and `flake8` with `projectEnv: 'python'`. `runTool` picks the first candidate that
  exists AND answers its probe, then the bare command on `PATH`, then the existing fallback tool. A copied or
  foreign-platform environment therefore falls through instead of failing.
- `no_tool` results carry a reason that names where it looked, in the existing per-project `reason` field of
  `_coverage.tools[].projects[]` (`coverageToolsFrom` fills it from the result's `stderr`), so the strict ledger schema
  does not change. The rendered reason is one-lined and capped like a wave's.
- `formatCoverageSuffix` gains one part: `tools not run: ruff (no_tool: …)`, for every tool whose state is not `ok` or
  `not_applicable`. The leading `Verdict: X | H:a M:b L:c | Ns` shape is unchanged, and a run whose tools all ran prints
  what it always did. The human-readable report prints the same suffix.

### Fix 4 — quick-fix patterns

Four entries, all `langGuard: /\.pyi?$/`:

| Name | Fires on | Must stay silent on |
|---|---|---|
| `py-swallowed-exception` (medium) | `except:` / `except Exception:` / `except BaseException:` (with or without `as e`) whose whole body is `pass` or `...`, same line or next | `except KeyError: pass`; a handler that does anything; a `pass` or header carrying an explanatory comment |
| `py-type-ignore-no-code` (medium) | `# type: ignore` at end of line | `# type: ignore[arg-type]`; `# type: ignore  # reason` |
| `py-skip-no-reason` (medium) | `@pytest.mark.skip`, `@pytest.mark.skip()`, `@unittest.skip` without an argument, bare `pytest.skip()` | `skip(reason="…")`, `skip("…")`, `skipif(…)` |
| `py-tls-verify-disabled` (high) | `verify=False` as a call argument, `ssl._create_unverified_context`, `ssl.CERT_NONE` | `verify=True`, `verify=ca_path`, `verify == False`, `should_verify=False` |

The existing `disabled-assertion` pattern has no language guard and matches any `.skip(`, so it would still flag a Python skip
WITH a reason; it stops applying to Python files, where `py-skip-no-reason` replaces it.

Known miss: `verify = False` alone on a line with no comma or parenthesis. In an edit snippet it is the same text as an
ordinary assignment, which must stay silent.

`# noqa` and `pylint: disable` already exist. `time.sleep` is deliberately not a pattern: it is ordinary in polling and
rate-limit code, and the JS twin does not flag `setTimeout` either. The hook's existing suppression comment applies.

## Security Considerations

- Every path the installer creates, renames or deletes goes through `assertContainedDestination`; a symlinked tooling
  directory is refused before npm runs, and npm only ever writes into a directory created moments earlier.
- `--ignore-scripts` as a flag: no dependency lifecycle script runs in a consumer. Two packages have one (`protobufjs`,
  `fsevents`); neither is needed at runtime (verified by the end-to-end audit).
- Versions and integrity hashes come from this repo's reviewed lock.
- Running `.venv/bin/ruff` executes a repo-controlled binary. That is the trust the module already states for
  repo-configured linters, and `--no-tools` still turns it off.

## Audit trail

- GPT round 1 (5 HIGH): staging plus rename, exact completeness, conditional gate exemption and command-line options came
  from it. Not taken: hashing every installed file.
- GPT round 2 (3 HIGH): runtime moved inside the consumer lock. Rebuttal: recovery without a journal (compromise, MEDIUM),
  concurrent readers documented rather than coordinated (compromise, LOW). Stopped there: the remaining pressure was for
  transaction machinery around a rebuildable cache.
- Final gate (Gemini, round 1): `approve_with_debt`, 0 blocking, 3 MEDIUM, all folded in above: where the `no_tool` reason
  lives, health-check wording for a private home, and `disabled-assertion` overlapping the Python skip pattern.
- Code audit (GPT, 3 rounds, then the final gate): ownership checks before anything is replaced, on-disk presence of every
  package, and the reason shown per status came from it. The final gate overturned one of my dismissals: raw tool output did
  reach the final reviewer's prompt. It now gets the tool id and status only.

## 6. Sustainability Notes

- **Band-aid**: tell Python users to `npm install` in a parent directory. **Over-engineered**: a pluggable runtime
  provider with per-manager private installs. **Chosen**: one directory, one manager, the source's own lock; it serves
  the current requirement (audits start in a repo without a root manifest).
- Assumption: npm ships with Node. A Node without npm gets the actionable failure.
- Dependabot bumps need no extra step: the private files are generated at sync time from the source manifest and lock.

## 7. File-Level Plan

### 7b. Implementation Phases

**Phase 1 — installer**: spawn npm without a shell. Files: `install.mjs` (modify), `tests/install-bootstrap.test.mjs`
(modify).

**Phase 2 — private runtime**: Files: `package.json` (modify), `package-lock.json` (modify),
`scripts/lib/install/private-runtime.mjs` (create), `scripts/lib/install/runtime-home.mjs` (create),
`scripts/lib/install/bundle-deps.mjs` (modify), `scripts/lib/sync-path-map.mjs` (modify),
`scripts/lib/sync-isolation-verify.mjs` (modify), `scripts/sync-to-repos.mjs` (modify),
`.file-size-baseline.json` (modify, only downward), `.requirements/ledger.json` (modify), `docs/runbooks/consumer-adoption/runtime-and-layout.md` (modify),
`tests/private-runtime.test.mjs` (create), `tests/install-deps-contract.test.mjs` (modify).
`runtime-home.mjs` is separate because `bundle-deps.mjs` syncs to consumers and must not import source-only code.

**Phase 3 — project environment tools**: Files: `scripts/lib/venv-tools.mjs` (create), `scripts/lib/linter.mjs` (modify),
`scripts/lib/language-profiles.mjs` (modify), `scripts/lib/coverage-format.mjs` (modify),
`scripts/lib/final-review/envelope.mjs` (modify), `scripts/openai-audit.mjs`
(modify, no growth), `tests/venv-tools.test.mjs` (create), `tests/coverage-surface.test.mjs` (modify).

**Phase 4 — quick-fix patterns**: Files: `scripts/lib/quickfix-patterns.mjs` (modify),
`tests/quickfix-patterns.test.mjs` (modify).

**Close-out (not a phase)**: `npm run plans:index`, `npm run bundle:deps`, `npm run check`, the affected suites.

## 8. Risk & Trade-off Register

- A skills-only Python consumer now downloads about 131 MB on its first sync, and an offline one gets a failing exit
  code. Accepted: the markdown is still written first, and the message says so.
- Each linked worktree copies that runtime when hydrated. Accepted; measured in the end-to-end step.
- More verdict lines will name a missing `eslint` or `tsc`. That is the honest state, and it does not block.
- Only the repo root's `.venv` and `venv` are searched. Environments kept outside the tree (Poetry's default, pipenv) and
  per-package environments in a monorepo are reported as not run, by name.
- A runner started in a tree that was never synced still dies on Node's own `ERR_MODULE_NOT_FOUND`: static imports link
  before any code of ours can run. The sync, the doctor and check-setup are where the message can be given.
- Out of scope: Python duplicate/orphan checks, plan-audit Python dependencies, unresolved Python imports, benchmarks,
  and `INELIGIBLE` waves in the verdict line (fix 3 does not need it).

## 9. Testing Strategy

**Proof plan**

| Behaviour | Oracle | Pass condition |
|---|---|---|
| Installer step | red test running the REAL `installDeps` on a tiny npm fixture with a lock and no dependencies | red `EINVAL` on Windows before; exits cleanly after |
| Home selection | table test over the four manifest states | exact home per row |
| Runtime install | fake installer: complete, partial, extra package, throws-but-complete, exits-0-but-empty | only an exact tree reports `installed`; the rest fail, name the retry and leave the previous runtime untouched |
| Interruption | each point: after set-aside, after move-in, before metadata, metadata write throws | previous runtime restored or new one kept; the next run ends complete |
| No write-through | existing `node_modules` is a link to an outside directory | the outside directory is unchanged |
| Install options | capture argv with a hostile `npm_config_ignore_scripts=false`; a real `npm ci` of a local package with an install script | flags present; the script did not run |
| Runtime files | test over the REAL source manifest and lock | every bundle package present and not `dev` in the lock |
| Sync gate 2C | runtime entries with and without the runtime manifest, plus one stray file | with: only the stray file is an orphan; without: all are |
| Hydration | fixture tooling tree with a runtime | the worktree copy resolves a package |
| Venv lookup | table test, both platforms; real executable in a `.venv` with `PATH` emptied | found; broken candidate falls through |
| Verdict line | `no_tool` / `failed` / `ok` / absent `tools` | named / named / unchanged / unchanged |
| Patterns | every row of the table above, positive and negative | exact pattern names |

**End to end** (Windows, under `C:\tmp`): the installer's real `installDeps`; sync into a fresh Python repo, then
`openai-audit.mjs` there against a local model stub; the same with `ruff` only in `.venv` and off `PATH`; the synced hook
over the seven probes. **Not tested**: a real Linux or macOS machine beyond what CI runs.
