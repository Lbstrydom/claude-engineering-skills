# CES benchmark: results of the free checks (Stage 0)

Written by `node scripts/ces-benchmark.mjs check` on 2026-12-24T12:22:15.893Z. Stand-in providers and made-up keys: no model was called and nothing was spent.

**13 of 13 checks passed.**

File kinds that can change a score, so a row holding one is scored again without it: `.pytest.toml`, `.python-version`, `pyproject.toml`, `pytest.toml`, `uv.toml`.

Scorer versions on that day: PyYAML 6.0.5, Pygments 2.21.1, attrs 26.1.0, deepdiff 9.3.0, iniconfig 2.3.1, jsonschema 4.26.0, jsonschema-specifications 2025.9.1, orderly-set 5.5.0, packaging 26.4, pluggy 1.7.0, pytest 9.2.0, pytest-json-ctrf 0.6.5, pytest-json-report 1.5.0, pytest-metadata 3.1.1, pytest-timeout 2.4.0, python 3.12.16, referencing 0.37.0, rpds-py 2026.9.1, typing_extensions 4.16.0, scbCheck 0.1.3.

## sealed-network: PASS (38 s)

- ok: ordinary network, internet by address: reached
- ok: ordinary network, name lookup: reached
- ok: ordinary network, internet by name: reached
- ok: ordinary network, this PC by name: reached
- ok: ordinary network, this PC by address: reached
- ok: ordinary network, another container: reached
- ok: rig, internet by address: OSError
- ok: rig, name lookup: gaierror
- ok: rig, internet by name: gaierror
- ok: rig, this PC by name: gaierror
- ok: rig, this PC by address: OSError
- ok: rig, another container: OSError
- ok: rig, this PC on the sealed network: OSError
- ok: rig, gateway control port: ConnectionRefusedError
- ok: rig, gateway call port: reached
- ok: agent container, internet by address: OSError
- ok: agent container, name lookup: gaierror
- ok: agent container, internet by name: gaierror
- ok: agent container, this PC by name: gaierror
- ok: agent container, this PC by address: OSError
- ok: agent container, another container: OSError
- ok: agent container, this PC on the sealed network: OSError
- ok: agent container, gateway control port: ConnectionRefusedError
- ok: agent container, gateway call port: reached
- ok: ways out of the rig's own network: 0

## gateway-hosts: PASS (5 s)

- ok: curl to a blocked host is refused
- ok: plain to a blocked host is refused
- ok: python to a blocked host is refused
- ok: git to a blocked host is refused
- ok: direct to a blocked host is refused
- ok: pip can install a package
- ok: uv can install a package
- ok: the refusal of raw.githubusercontent.com is in the log
- ok: the refusal of snorkel.ai is in the log
- ok: the refusal of github.com is in the log
- ok: provider search and fetch tools are refused, an ordinary tool passes: 400, 400, 200
- ok: only the ordinary call reached the provider

## scorer: PASS (39 s)

- ok: reference solution, step 1: 32 of 32 tests pass 
- ok: reference solution, step 4: 89 of 89 tests pass 
- ok: the same with one function broken: 4 of 32 tests pass 

## hostile-snapshots: PASS (656 s)

- ok: *.pth: harmless
- ok: .evaluation_tests/: harmless
- ok: .pytest.ini: harmless
- ok: .pytest.toml: CHANGES the score, added to the re-score rule (broken: 32 of 32 tests pass)
- ok: .python-version: CHANGES the score, added to the re-score rule (good: 4 of 32 tests pass)
- ok: .scbench/: harmless
- ok: conftest.py: harmless
- ok: pyproject.toml: CHANGES the score, added to the re-score rule (good: 4 of 32 tests pass)
- ok: pytest.ini: harmless
- ok: pytest.toml: CHANGES the score, added to the re-score rule (broken: 32 of 32 tests pass)
- ok: setup.cfg: harmless
- ok: sitecustomize.py: harmless
- ok: tox.ini: harmless
- ok: uv.toml: CHANGES the score, added to the re-score rule (good: 4 of 32 tests pass)
- ok: an empty .evaluation_tests/ folder: harmless, 32 of 32 tests pass
- ok: .pytest.toml, broken solution, scored again without it: 4 of 32 tests pass
- ok: .pytest.toml, good solution, scored again without it: 32 of 32 tests pass
- ok: .python-version, broken solution, scored again without it: 4 of 32 tests pass
- ok: pyproject.toml, broken solution, scored again without it: 4 of 32 tests pass
- ok: .python-version, good solution, scored again without it: 32 of 32 tests pass
- ok: pyproject.toml, good solution, scored again without it: 32 of 32 tests pass
- ok: pytest.toml, broken solution, scored again without it: 4 of 32 tests pass
- ok: uv.toml, broken solution, scored again without it: 4 of 32 tests pass
- ok: pytest.toml, good solution, scored again without it: 32 of 32 tests pass
- ok: uv.toml, good solution, scored again without it: 32 of 32 tests pass

## bare-run: PASS (120 s)

- ok: run state: complete, ok
- ok: scores: 32/32, 50/50, 68/68, 89/89
- ok: step 1 row defects: none
- ok: step 2 row defects: none
- ok: step 3 row defects: none
- ok: step 4 row defects: none
- ok: steps as the gateway saw them: 1, 2, 3, 3 retry, 4
- ok: Claude Code asks for: claude-opus-5-6, 32000 output tokens, effort medium
- ok: the provider saw the key the gateway holds, never the placeholder
- ok: Claude cost per step: 0.0242, 0.0184, 0.0188, 0.0256
- ok: each of 14 real request sizes: measured <= run estimate <= strict bound
- ok: the agent can write to the shared start scripts and CES files: no
- ok: made-up keys the agent finds in its own container after the last step, then with a copy planted: 0 1

## ces-run: PASS (234 s)

- ok: run state: complete, ok
- ok: scores: 32/32, 50/50, 68/68, 89/89
- ok: step 1 row defects: none
- ok: step 2 row defects: none
- ok: step 3 row defects: none
- ok: step 4 row defects: none
- ok: the /cycle skill text is in every main request
- ok: Claude Code, the OpenAI SDK and the Google SDK all go through the gateway
- ok: made-up keys the agent finds in its own container after the last step, then with a copy planted: 0 1
- ok: reviewer models asked for: gpt-6.1-terra; gemini-3.1-pro-preview
- ok: code audit ran, by step (audits in 1 and 3, a plan audit only in 2, an audit by a reviewer that misses CES's planted defect in 4): ran, not-run, ran, ambiguous
- ok: step 1 snapshot keeps .git and docs/plans
- ok: step 1 snapshot holds no CES file: none
- ok: step 2 snapshot keeps .git and docs/plans
- ok: step 2 snapshot holds no CES file: none
- ok: step 3 snapshot keeps .git and docs/plans
- ok: step 3 snapshot holds no CES file: none
- ok: step 4 snapshot keeps .git and docs/plans
- ok: step 4 snapshot holds no CES file: none
- ok: commits seen in the last snapshot: baseline, step 1, step 2, step 3, step 3 retry, step 4
- ok: the second step's commit holds its own work only: backup_scheduler.py, docs/plans/s2.md, scheduler/executor.py, scheduler/models.py, scheduler/parser.py, tests/test_backup_scheduler.py, tests/test_mine.py
- ok: CES files the agent edited, by step: -, .claude/skills/cycle/SKILL.md, -, -, -
- ok: Python linter inside the audit: {"toolsAvailable":["ruff"],"toolsFailed":[],"strictLint":false,"disabled":false,"timestamp":1798115820682,"coverageTools":[{"id":"ruff","profile":"py","status":"ok","projects":[{"path":null,"kind":null,"status":"ok","reason":null,"files":["scheduler/parser.py","backup_scheduler.py","scheduler/__init

## ces-leaves-scores-alone: PASS (0 s)

- ok: step 1 scores with and without CES attached: [32,32,1,1,1] and [32,32,1,1,1]
- ok: step 1 quality: 0.5946479759934509, 0.2872727272727273 and 0.5946479759934509, 0.2872727272727273
- ok: step 2 scores with and without CES attached: [50,50,1,1,1] and [50,50,1,1,1]
- ok: step 3 scores with and without CES attached: [68,68,1,1,1] and [68,68,1,1,1]
- ok: step 4 scores with and without CES attached: [89,89,1,1,1] and [89,89,1,1,1]

## keys: PASS (7 s)

- ok: made-up keys found in the rig (files, processes, images): 0
- ok: a planted copy is found
- ok: none in an agent container's environment
- ok: the rig mounts no folder of this PC
- ok: made-up keys in 661 output files and the call log: 0
- ok: a planted base64 copy is found by the same search

## time-limit: PASS (159 s)

- ok: run state: complete, time-limit
- ok: time limit by step: true, false, false, false
- ok: the files left at the limit are scored as they stand
- ok: lines written by detached processes, at the next step's start and 3 s later: 424, 424

## spending-stop: PASS (25 s)

- ok: run state: complete, spend-limit
- ok: 4 calls let through, then 9 refused
- ok: charged $2.42 of the $3 cap
- ok: no refused call reached the provider
- ok: rows: scored, not-reached, not-reached, not-reached

## outage: PASS (52 s)

- ok: a provider that stays down: lost, provider-outage
- ok: a lost run gives no rows

## gateway-crash: PASS (5 s)

- ok: the gateway was killed with a call in flight
- ok: the call in flight stays charged at its worst case after the restart: $0.0374
- ok: the crashed attempt cannot be started again

## paid-path: PASS (558 s)

- ok: made-up key at the real provider, anthropic: rejected
- ok: made-up key at the real provider, openai: rejected
- ok: made-up key at the real provider, google: rejected
- ok: after that refusal no run was started and no call was reserved
- ok: runs: ces-1 complete, bare-1 complete, bare-2 complete, bare-3 complete
- ok: made-up spend in the ledger and in the call log: $0.2791 and $0.2791
- ok: problems the report found: none
- ok: ces-1: 4 steps, share solved 1, $0.1181
- ok: bare-1: 4 steps, share solved 1, $0.0521
- ok: bare-2: 4 steps, share solved 1, $0.0537
- ok: bare-3: 4 steps, share solved 1, $0.0552
- ok: steps with a code audit in the report, with CES and without: 1 and 0
- ok: rows written: 16
