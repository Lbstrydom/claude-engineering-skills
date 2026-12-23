# How well does CES work on a pure-Python project?

<!-- population: not-store-derived — measured by running CES on two throwaway fixture projects; no audit-store figures -->

**Answer:** CES is ready for the SlopCodeBench trial only after two fixes: as installed into a project with no `package.json`, every audit runner crashes, and once that is worked around, `ruff` in an unactivated `.venv` is skipped while the verdict still reads `PASS`. The model passes do read Python, but of the mechanical checks only `ruff`, the symbol index and a configured architecture check work; duplication and orphan detection examine nothing.

- **Measured:** 2026-12-23, `origin/main` @ `0c85c5d3a`, Windows 11, Node 22.24.0, Python 3.15.3, a global ruff 0.14.10 on `PATH` (the fixture's `.venv`, never activated, holds 0.17.8).
- **Fixtures:** a small Python CLI and a JavaScript twin with the same planted defects (unused function, duplicated function, circular import, missing import target, fake secret, swallowed exception).
- **No paid calls.** A local stub on `127.0.0.1` stood in for the model providers, recorded every request and returned empty results. `AUDIT_DB_URL` empty, `LEARNING_DISABLE=1`, isolated `HOME`, dummy keys. One `detect-stack` call (local, `cloud: 'none'`) ran without that isolation and loaded the shared env file; it makes no store or model call.
- Paths below are source paths at `0c85c5d3a`. "Measured" means run here; "derived" means read from code.

## Two workarounds needed to measure anything

1. `node install.mjs <dir> --yes --ref 0c85c5d3a…` fails on both twins: `Install failed: spawnSync npm.cmd EINVAL`, exit 1, nothing written (`install.mjs:373-376`). The end-to-end test substitutes that step (`install.mjs:499-508`). I ran the installer's two remaining steps by hand, unchanged: `npm ci --omit=dev` in the bundle cache, then `sync-to-repos.mjs --target-path <dir> --no-prompt`. Windows only (derived), so not a container problem.
2. The sync then says `tier 2 no package.json — skill markdown will work; the .mjs half will be INERT here`, exit 0. Confirmed: `check-setup`, `detect-stack` and `openai-audit` all die with `ERR_MODULE_NOT_FOUND` (`dotenv`, `zod`). The JS twin got 13 packages added to its `package.json`. To measure the checks, I linked the JS twin's `node_modules` into the folder **above** both projects. Everything below for Python assumes that.

## Parts

| Part | Verdict on Python | Evidence |
|---|---|---|
| Install | **fails loudly** on Windows (both languages) | `spawnSync npm.cmd EINVAL` |
| Runners in a no-`package.json` project | **fails loudly** | `ERR_MODULE_NOT_FOUND`; the install itself exits 0 |
| `check-setup.mjs` | weaker | Runs after workaround. "Declared bundle packages not checked: no package.json". Exit 1 on both twins because the cloud store is off |
| `detect-stack` | works | `stack: python`, `stackKinds: ['python']`, `environmentManager: venv` |
| Skills fit check | weaker | `Test runner: (none detected)` for a project with only `[tool.pytest.ini_options]`; it reads declared dependencies only (`scripts/lib/fit-check/detect.mjs:214-217`) |
| File classification, language profile | works | `_coverage`: 6 `profiled`, 3 `declarative`, 0 `uncovered` |
| Context building and diff scope | works | All `.py` files in scope and sent in ```` ```python ```` fences (read from the recorded requests) |
| Secret redaction before sending | works | The raw fake key is in no recorded request on either twin; `REDACTED` is |
| Frontend and wiring passes | not applicable, **says so** | `SKIPPED … UI code in any other framework was NOT checked` |
| Linter pre-pass, `ruff` on `PATH` | works, better than the twin | Found `E722 Do not use bare except`. The twin's `eslint` failed: no `eslint.config.*` |
| Linter pre-pass, `ruff` only in `.venv` | **silently does nothing** | `py/ruff not available`, `py/flake8 not available`, then `Verdict: PASS \| H:0 M:0 L:0`, `_coverage.status: complete`. Only `_toolCapability.status: no_tool` records it (`scripts/lib/linter.mjs:452-454`) |
| Model passes (structure, backend, sustainability, quick-fix wave) | **not measured** for quality | Requests carry the Python code. The preflight estimated $0.14 of GPT per code-audit round on this fixture (expected, not billed) |
| Duplication wave | **silently does nothing** | Py: `INELIGIBLE — 0 of 11 changed file(s) are js/ts`. JS twin, same defect: `usableNames is an identical copy of … unusedHelper (overlap 1.00)`. The log says so; the verdict line does not |
| Adjacency wave | **silently does nothing** | Py `INELIGIBLE`; JS `3 statement(s) judged` |
| Event-wiring waves | not applicable | `INELIGIBLE` (js/ts/html) |
| Orphan / dead-code wave | **silently does nothing** (named in the verdict line) | Removing the only import of `export`: JS twin `Orphan Introduced (left-orphan)`; Py `SKIPPED_NO_GRAPH`. It reads only the js-ts graph (`scripts/lib/audit/orphan-pass.mjs:124-128`) |
| Unused function | **no mechanical check** (both) | Model-only (`dead_code` field) |
| Architecture-intent pass | works **when configured** | New project: `SKIPPED_NO_ARCH_INTENT_DOC`, on both. After adding the doc and domain map: `3 violations`, `ANALYZED_WITH_FINDINGS`. The installer supplies neither file |
| Symbol extractor | works | 9 symbols, `pythonParsed: 5`, `pythonFailed: 0` |
| Import graph and coverage | weaker | 6 edges, 5/5 files, `unresolved: 1` for the missing import. Nothing reports that unresolved import, or the cycle, as a finding (no cycle check in either language) |
| Neighbourhood, incident memory, duplicate/drift reports | **silently does nothing** without a store (both) | `{"ok":true,"cloud":false,"records":[]}`, hint says so. The hint names `npm run arch:refresh`, which a Python project has no way to run |
| `/cycle` cluster scope script | works | Accepted `.py` files and built the audit argv; rejected out-of-scope edits |
| Plan audit context | weaker | Inventory lists the `.py` files; the dependency block reads `package.json` only (`scripts/openai-audit.mjs:969-979`), so no Python dependencies are given |
| Quick-fix hook | weaker | JS: 3 of 7 probes hit (empty `catch`, `eslint-disable`, `test.skip`). Python: 1 of 7 (`# noqa`); silent on `except: pass`, `except Exception: pass`, `# type: ignore`, `pytest.mark.skip`, `verify=False` (patterns at `scripts/lib/quickfix-patterns.mjs:85-231`) |
| Syntax-check hook | **silently does nothing** | Broken `.py`: silent; broken `.mjs`: hit. `.mjs` only, by design |
| Arch-memory, cloud-install and other hooks | not measured | The first needs a store; the second runs only in a cloud session. The others exit 0 and are language-neutral |
| Pre-ship test and lint discovery | not measured | Skill prose, not code (`skills/ship-checked/references/python-environment-discovery.md`). It does describe probing through `.venv`, which the audit's linter does not do. `--no-ship` skips it in the trial |
| Gemini final review | not measured | Needs a paid call |

## Skill text (read, not run)

- `/plan` loads `python-*-profile.md` for Python files (`skills/plan/SKILL.md:83`). No npm assumption found on the planning path.
- `/cycle`, `/audit-plan`, `/audit-code` call `node scripts/…` by path, which the sync rewrites. `npm run` mentions in them are source-repo-only or optional.
- The installed `.claude/settings.json` allows `npm test*` and `python3 *` but not `pytest`, `ruff` or `python`.

## In the benchmark container (all derived)

- The plan's bundle is "Node 22 and the CES bundle" copied by manifest (the benchmark plan, §2.3 and §7, in PR 737). With no `package.json` in the problem folder, the runners will not resolve packages. The image must put the 13 packages in a parent of the workspace (ES modules ignore `NODE_PATH`).
- `ruff` must be on `PATH`, or the linter is silently absent. A problem's `.venv` is unlikely to hold it.
- The install appends to `.gitignore`. §2.3 step 2 marks a run `lost` if a manifest path exists with other content, so a problem that writes its own `.gitignore` needs a rule.
- `check-setup` exits 1 with the store off; an agent may read that as a blocker. `/cycle` Step 0 asks it to read the route lines, which pass.
- Places that stop for a person: plan final review still `CONCERNS` after round 2 (`skills/cycle/SKILL.md:91`); a fix outside the cluster's scope (`:128`); the audit round cap (`skills/audit-plan/SKILL.md`, "human call"); a missing audit route (`AUDIT_NOT_RUN`). The plan's "do not stop for confirmation" line is an instruction to the model, not a switch; none of these was exercised.
- Missing files the installer does not supply: `docs/architecture-intent.md` and `.audit-loop/domain-map.json` (architecture and, on JS, orphan checks stay off).

## Gaps, ranked by effect on audit quality

| # | Gap | Smallest sensible fix | Size |
|---|---|---|---|
| 1 | No `package.json` means no runners, so no audit at all | Sync writes its own `package.json` + install under `scripts/.claude-skills/` when the project has none (for the trial alone: packages in the image) | needs a plan |
| 2 | `ruff` in `.venv` skipped, verdict `PASS` | Probe `.venv`/`venv` first; put `no_tool` in the verdict line | tiny |
| 3 | No duplication check for Python | Feed the existing Python symbol extractor into the duplication detector | needs a plan |
| 4 | No orphan check for Python | Feed the Python import graph into the orphan detector | needs a plan |
| 5 | Verdict line omits `INELIGIBLE` waves | List them beside `skipped:` | tiny |
| 6 | Quick-fix hook has almost no Python patterns | Add bare/swallowing `except`, `type: ignore`, `pytest.mark.skip`, `verify=False` | tiny |
| 7 | Unresolved import counted, never reported | Emit it as a finding | tiny |
| 8 | Plan audit gets no Python dependencies | Read `pyproject.toml` / `requirements.txt` | tiny |
| 9 | `install.mjs` fails on Windows (every language) | Spawn `npm` through a shell or `cmd /c`; test the real step | tiny |

## Recommendation

**Ready after named fixes.** Fix gaps 1 and 2 (for the trial, both can be done in the benchmark image: packages in a parent folder, `ruff` on `PATH`), and have Stage 0 assert that a code audit ran **and** that `_toolCapability` shows `ruff` `ok`. Gaps 3 and 4 need not block a small trial, but the write-up must say that on Python CES's structural checks are off, so the trial mostly tests the plan/audit process and the outside model reviews.

## Seen, not diagnosed

The symbol extractor cruised 0 of 4 files on the **JavaScript** twin (`ratio: 0`, so no import edges), although the architecture pass read the same files. Not a Python gap; not investigated.
