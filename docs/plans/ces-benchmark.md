# Plan: CES benchmark — does Claude Code with CES beat Claude Code alone?
- **Date**: 2026-12-19
- **Status**: In Progress — build and free checks asked for by Louis 2026-12-23; no paid run is approved
- **Author**: Claude + Louis
- **Scope**: backend (stack `js-ts`; a research harness and a research note)
- **Mode**: campaign
- **Target domain(s)**: `docs`, `model-eval`, `scripts`
- ⚠ **Cross-domain work** — a `scripts/` harness that writes `docs/research/`; same shape as `docs/plans/agents-md-instruction-ablation.md`.

Neighbourhood considered (`get-neighbourhood`, k=8, coverage verified, 2,834 symbols): one `precedent`, `runBlindJudgeProtocol` in `scripts/lib/model-eval/blind-judge.mjs`. **Not reused**: scoring here is the benchmark's hidden tests, with no model judge. The closer precedent, found by hand, is `scripts/lib/agents-md-ablation/runner.mjs` (durable spend ledger, campaign lock, frozen config), whose lock, config and cap functions are reused (§7). Incident query: only INC-002 (a test wiped the production store); addressed in §2.5. Mermaid MCP failed to connect, so the diagram is checked by `npm run plans:lint` only.

## Progress

- [x] (2026-12-19) Benchmark chosen, harness code read, costs and detection power estimated
- [x] (2026-12-19) Plan audited: three GPT rounds, two Gemini rounds, approved
- [x] (2026-12-23) Python readiness fixed (PRs 750, 751); facts below rechecked, D8-D16
- [x] (2026-12-24) Phase 1 — build (PR 753)
- [x] (2026-12-24) Phase 2a — Stage 0 checks (free)
- [x] (2026-12-24) Louis decides on the trial (Stage 1) and the model: Opus 5.6, $50 cap
- [x] (2026-12-24) Phase 2b — Stage 1 trial, complete at the third start: `docs/research/ces-benchmark/stage-1.md`. The first start stopped itself, the second was stopped by hand (`docs/research/ces-benchmark/deviations.md`)
- [ ] Louis decides on the full test (Stage 2)
- [ ] Phase 3 — Stage 2 and write-up

**Stopping point**: the trial is done and no paid run is open. Next is Louis's decision on Stage 2, after the open points in `docs/research/ces-benchmark/stage-1.md`.

## Surprises & Discoveries

- **Current models have not closed the gap.** Opus 5.5 in Claude Code solves 14.3% of steps strictly and 29.6% ignoring inherited failures, at $0.99 a step (leaderboard, read 2026-12-19).
- **More thinking does not help there.** Opus 5.5 at XHigh costs $4.17 a step and scores *lower* (12.8% / 27.6%). Extra spend alone is not a route to a better score.
- **A prompt does not help either.** The paper's plan-first and anti-slop prompts improved code quality by up to a third but lowered strict solves by 2.4-3.6 points at 12.1% more cost (arXiv 2603.24755v2).
- **Five problems cannot answer the question.** With five, the test finds even a 30-point gain only 27% of the time (§C3). The first idea put to Louis, about five problems with several runs each, is dropped.
- **The harness caps Claude Code at 100 turns a step** (`configs/agents/claude_code.yaml:7`, harness `de70a479`). CES's plan-audit-build-audit chain would be cut off, so the cap is lifted on both sides.

- **The scorer has a back door the first draft missed.** If a snapshot already holds a folder named `.evaluation_tests/`, the harness does not copy the hidden tests at all (`evaluation/pytest_runner.py`, `_copy_tests_from_problem`). Added to the hostile set (§2.5). **Corrected by measurement (D22)**: at the pinned commit the door is shut.
- **One container serves a whole run**, not one per step (`docker_runtime/streaming.py`, `_ensure_container_running`). Each step starts a new conversation, but `/tmp` and the agent's home folder also carry over. This is the published behaviour and is the same on both sides.
- **The harness's time limit does not stop the agent.** It ends `docker exec`, while the process inside the container carries on, and then the harness retries up to twice beside it. The wrapper now enforces the limit from inside (§2.3).
- **CES waits for a quiet machine, and here that machine is shared.** At the pinned commit an audit does not start while the CPU is above 90%: it waits up to 15 minutes, then exits without running (`scripts/lib/audit-host-gate.mjs`, `1a27c94d`). In the agent's container it reads the whole Linux machine that Docker runs in, which other projects' jobs share. Only the CES side has this wait. Not changed for the trial, whose settings stay as approved; a skipped audit shows in the audit evidence, a wait shows only as minutes. To decide before Stage 2: switch it off there (`FLEET_HOST_LOAD=off`).
- **CES's code audit can fail its own attention check.** It plants a known defect in each round, and GPT missed it in 4 of 8 rounds of the trial, in both rounds of step 4. That step does not count as audited, so coverage was 75%, below the 80% that §6 needs for a verdict.
- **A free-tier Google key passes the free key check** and then gets no calls at all. CES then replaces Gemini with Opus on its own, and the harness does not notice.

## Decision Log

- D1 — SlopCodeBench is the main test. Rejected: SWE-bench Verified (contaminated), SWE-bench Pro (about 30% broken tasks), SWE-bench Pro V2 (Opus 5 already at 99.4%).
- D2 — No Terminal-Bench run. Claude Code with Fable 5 is already at 83.8%, its tasks are one-off terminal jobs that the plan/audit/ship chain is not for, and 15 tasks twice per side would cost about $180 expected (30 runs x ($1 + $5)). Kept as an option only if Louis wants it.
- D3 — Ten problems once per side, not five problems several times. Problems are the independent unit; repeats of the same problem add much less information.
- D4 — Two sides, not three. A third "simple prompt" side is added only if CES wins, because only then does "would a paragraph have done the same?" need an answer; the paper already reports the prompt result without CES.
- D5 — Main score is ISO solve (this step's own tests all pass), not strict solve. One early failure carries into every later strict score, and strict is near its floor (14%).
- D6 — API keys with hard spending limits, not Louis's Claude subscription. The harness accepts a subscription token (`claude_code_oauth`), but that would expose a personal sign-in and use up the weekly quota.
- D7 (audit R1) — A small gateway outside the containers holds the keys, allows only named hosts, logs every call and enforces the caps. One component answers four findings (spend, leakage, keys, cost evidence). Rejected: scanning transcripts afterwards, which cannot see what a subprocess fetched; and per-step caps inside Claude Code, which do not cover GPT or Gemini.

- D8 (2026-12-23) — **Model is one setting, `modelProfile`**, which pairs a model with the Claude Code version that supports it: `opus-5.6` = `claude-opus-5-6` on 2.1.357, `opus-5.5` = `claude-opus-5-5` on 2.1.280. Provisional: `opus-5.6`. The leaderboard was read again on 2026-12-23: 5.5 is still its newest Opus and there is no 5.6 row. Claude Code first lists Opus 5.6 in 2.1.354, so the old pin cannot be kept with 5.6. **Recommendation: 5.6.** The verdict compares our two sides with each other, never with the leaderboard, so 5.5 buys only a rough check of the Bare side, and the published figure is an average over 36 problems, not ours. 5.6 is what CES uses today and costs the same. What 5.6 loses: the 30% base rate in §C3 was measured on 5.5.
- D9 — **The harness runs in a sealed container of its own, not in WSL.** WSL mounts `C:`, so third-party code there could read every key on this PC. The *rig* container holds the harness and its own private Docker daemon, and is attached only to an internal network whose one other member is the gateway. The key file is mounted in the gateway only. Building needs the internet, so the rig is prepared first on an ordinary network, with no key and no gateway running, then started again on the sealed one.
- D10 — Prices read again on 2026-12-23 from the three providers' pages. Opus 5.6 and 5.5 cost the same ($4 in, $20 out, $5 five-minute and $8 one-hour cache write, $0.20 cache read), so the expected cost and both caps are unchanged. Reservations now use the one-hour write price when a request asks for that cache; the first draft always used the cheaper one.
- D11 — **Reviewer models are pinned**: `gpt-6.1-terra` and `gemini-3.1-pro-preview`. CES picks its reviewers by looking up the providers' live model lists at fixed addresses, which the sealed network blocks; it would then fall back to its built-in list. Pinning makes that choice visible and priced. The aliases CES would use cannot be priced safely, because the provider can move them.
- D12 — PR 751 replaced two workarounds. A project with no `package.json` now gets its own runtime inside `scripts/.claude-skills/`, so the image no longer needs CES's packages in a parent folder, and `ruff` in a project's `.venv` is found. `ruff` is still put in the shared image, on both sides, because a problem's `.venv` rarely has it. The installer's `.gitignore` lines go into `.git/info/exclude` instead, so a problem's own `.gitignore` never collides.
- D13 — Python packages installed with `uv`, which the scorer uses, are resolved as of a fixed date (`UV_EXCLUDE_NEWER`), on both sides. Corrected while building: the image's `pip` 25.0.1 ignores `PIP_UPLOADED_PRIOR_TO`, so a package an agent installs with `pip` is not dated. That is the same on both sides. The harness installs `pytest` and its plug-ins unpinned at every scoring run, so a release during the test could otherwise change scores. The set cannot be frozen outright, because each agent chooses its own packages. Instead each scoring run records the versions of Python, `pytest` and its plug-ins, and a difference between two rows is a row defect.
- D14 — Provider tools are an **allow list**, not a block list: only tools that run on the caller's side pass. A new provider-side search or fetch tool is then refused by default, not let through. Price-changing options (fast mode, priority service, regional pricing) are refused for the same reason.
- D15 — Run start, run end and spending limits are set through a control port that listens only inside the gateway container. The agent's containers can reach the call port only. That port takes three step signals from the wrapper (begin, end, fault), and none of them can start a run, raise a limit or reopen a stopped run. An agent that sent one by hand could only cost itself the run: the gateway's step count would differ from the harness's, which makes the run `lost`.
- D16 — Harness `de70a479` and problems `9cd9ca3a` are still the newest commits on both repositories (2026-12-23). Unchanged.
- D17 (building) — The rig container runs privileged, because it needs its own Docker daemon. It is a sealed network, not a wall against a deliberate break-out from the rig itself. Agents run one level deeper, unprivileged and without a Docker socket. The write-up states this limit.
- D18 (building) — OpenAI calls are always reserved at the dearer 12-hour cache-write price, because the provider may choose that cache by itself. Claude Code may also call small side models; those are recorded in the row, and only a missing main model or an unlisted one is a row defect.
- D19 (building) — **`/cycle --autonomous` with a plain task description.** *Documented* (`skills/cycle/references/usage.md` and `implementation-gate.md`, unchanged since the pinned CES commit): text with no file path means FULL mode, so CES writes the plan and audits it. With `--autonomous` and no §11 block, the gate then implements the whole plan as one unit and never pauses. The usage lines show the flag only with a plan file, so this combination follows from the decision table and has no example of its own. *What the stubbed run can prove*: the skill text reaches the model in full together with the task and the flags, and the audit scripts it names run in the sealed container. It proves nothing about how a model behaves, because the stand-in follows a script. *What only the paid trial can show*: that the model picks FULL mode although a problem's text may mention file names, does not pause, and really runs the audits. The audit-ran rule (§2.5) measures the last point in every step.
- D20 (found by the free checks) — **The harness rewrites itself unless stopped.** Its scorer calls `uv run` in its own folder. With a package date set, `uv` replaced 189 of its locked packages after the first scored run, and the next run could not start. The rig now sets `UV_FROZEN` and `UV_NO_SYNC` and installs the lock file in full, the lint tools the scorer uses included. A hash of the harness's code, lock file and installed packages is taken before each run; a difference makes the run `lost`.
- D21 (code audit) — Four points settled on evidence, not changed. (a) **Step signals come from inside the agent's container**, because the start script runs there, so a program written to forge them could. What it cannot do is reach the keys, the caps or the control port; and a step count or step end that does not match the harness makes the run `lost`. Same accepted limit as tampering with tests. (b) **Model names are exact on purpose**, not "latest": a benchmark names what it tested. (c) A Gemini request's output limit covers thinking and answer tokens together (Google's Vertex thinking page), so the reservation holds; real usage above it stops the stage anyway. (d) The **run** cap uses the estimate and can be passed by one unreadable reply; the **stage** cap cannot. Added: an attached document counts as a full 1,000,000-token context window in the stage bound, a call that finishes uploading after its step ended is refused, a step nobody closed makes the run `lost` (`step-not-closed`), and each re-score has its own line in the access record.
- D22 (Stage 0) — **`.evaluation_tests/` is harmless at the pinned commit.** The harness drops `.evaluation_tests/*` when it makes a snapshot (`execution/models.py:128`, `de70a479`), so a planted folder never reaches the scorer: planted test files changed neither the good nor the broken solution's score. The re-score rule keeps to kinds that Stage 0 saw change a score, and Stage 0 measures an empty folder of that name too; if either ever has an effect, the kind joins the rule by itself. An empty snapshot (an agent stopped at once) is a scored result, not a fault.
- D23 (CI) — **Google token counts go through the repo's one reader** (`scripts/lib/gemini-usage.mjs`), which is copied into the gateway's container beside its own files. A repo-wide test forbids a second reader. It is also stricter: a Google reply without an output count is charged at its full reservation, never priced as zero output. The stand-in provider only writes made-up counts and is a named exception in that test.
- D24 (first start of Stage 1) — **The free checks run the paid command itself.** They shared its parts but not its start-up, so they missed that the paid command scored its control solutions before the gateway, which the scorer downloads through, was running. The new check `paid-path` calls the same function as `run --stage 1` and then the same report, from nothing running to rows on disk, with stand-in providers and folders of its own. Walking that path found two more gaps, closed in the same change. (a) **A rejected key** would not have stopped the stage: the steps would have counted as unsolved, or the audits as missing. Each provider is now asked for its model by name, which is free, before anything else; the check also sends made-up keys to the three real providers and expects a refusal. (b) **The machine lease** is not renewed for a job that looks idle for 30 minutes, and work inside containers looks idle; asking the gateway for progress twice a minute prevents that.

## Outcomes & Retrospective

- 2026-12-24: all 12 free checks passed in one run on the frozen code (`docs/research/ces-benchmark/rehearsal.md`, `docs/research/ces-benchmark/freeze.json`). Nothing paid has run yet.
- 2026-12-24: the first start of Stage 1 stopped itself at its opening control, $0 spent. Fixed, with a 13th free check for the path the others missed (D24). All 13 passed on the new freeze.
- 2026-12-24: Stage 1 complete. CES cost $3.26 a step and Bare $0.35, so the $6 limit holds. No run solved a full step, and one CES run cannot show whether CES helps. Details: `docs/research/ces-benchmark/stage-1.md`.

## Idempotence and Recovery

- Reading, freezing and reporting commands are safe to repeat. `freeze` refuses to overwrite a frozen file whose hash differs.
- Spending unit: one **run** (one problem on one side). Its cap is reserved in the ledger before it starts and settled from the gateway's log afterwards (§2.5). After a crash, `run` settles the open reservation from that log (or at the full cap if the log is unreadable), marks the attempt `lost` and applies the §2.4 retry rule. It never repeats a complete pair.
- Undo: delete the benchmark images and the output folder. Nothing outside `docs/research/ces-benchmark/` and the output folder is written.

---

## 1. Context Summary

**The question.** CES has never been tested end to end. Audit parts have been measured (`docs/plans/seeded-defect-benchmark.md`, `docs/research/skill-efficacy-census-verdict.md`), but nothing shows whether a project built with CES comes out better than the same model working alone.

**The benchmark.** SlopCodeBench v1.0: 36 Python problems, 196 steps. Each step starts a new conversation; the working folder and the container carry over. Hidden tests score every step. That matches what CES claims to help with: building on your own code as requirements change.

| Opus 5.5 in Claude Code | Strict | ISO | Core | $/step | Erosion | Verbosity |
|---|---|---|---|---|---|---|
| Medium effort | 14.3% | 29.6% | 74.0% | 0.99 | 0.700 | 0.347 |
| XHigh effort | 12.8% | 27.6% | 71.9% | 4.17 | 0.495 | 0.240 |

Source: https://snorkel.ai/leaderboard/slopcode-bench/ (read 2026-12-19, unchanged on 2026-12-23, not reproduced by us).

**Code Trace** — CES at `1a27c94db`, harness (github.com/SprocketLab/slop-code-bench) at `de70a479`, problems (github.com/gabeorlanski/scb-problems) at `9cd9ca3a`.
- Harness `src/slop_code/agent_runner/agents/claude_code/agent.py`: config takes `binary`, `docker_template`, `extra_args` and `env` (:113-143), so CES can be attached **without changing the harness**. The command is built in `_build_cli_args` (:947-988); the turn cap comes from `step_limit` (:966-971). Cost is the final `result` event's `total_cost_usd`.
- Harness `src/slop_code/execution/docker_runtime/models.py:30` calls `os.getuid()`, which Windows lacks. The harness runs in the Linux rig container (D9).
- Harness `src/slop_code/execution/snapshot.py:295-300`: default ignores are `*.pyc`, `venv/*`, `.venv/*` and `.DS_Store`, so `.git` and `docs/plans/` should survive in the snapshot. Stage 0 proves it.
- Harness `src/slop_code/execution/docker_runtime/images.py`: the agent image is built from the template text alone, with no files beside it, so the CES bundle and the wrappers arrive as a read-only mount (`docker.extra_mounts`), the same on both sides.
- Harness `src/slop_code/agent_runner/runner.py`, `_should_early_stop`: a failed step does not end the problem under the default pass policy `any`; an agent error does.
- CES `scripts/lib/agents-md-ablation/runner.mjs:109-185`: ledger, crash recovery, campaign lock and config binding. `:127` `validateCap` already takes the approved cap as an argument; `recoverLedger` (`:118`) takes the reservation.
- CES `install.mjs` installs the skills repo-scoped, with runners under `scripts/.claude-skills/`.
- CES `skills/cycle/SKILL.md`: `--autonomous` implements without the human pause and never pushes unless given `--ship`.

## 2. Proposed Architecture

### 2.1 The two sides

| | Bare | CES |
|---|---|---|
| Model, effort, Claude Code version | `modelProfile` (D8): `claude-opus-5-6`, medium, 2.1.357 | the same |
| Image | one image for both | the same |
| Task text | harness `just-solve.jinja` | the same text, preceded by one line: `/cycle --autonomous --no-persona --no-uxlock --no-ship --max-rounds 2` and "no human is available; do not stop for confirmation" |
| Added to the project | nothing (a start script outside the project marks each step) | exactly what `install.mjs` installs, at a pinned CES commit |
| Outside reviewers | none | GPT audits and the Gemini final review, as shipped, at pinned models (D11) |
| Time limit per step | 2 hours in total, retries included, no turn cap; 32,000 output tokens per call | the same |
| Spending limit per run, all providers | $3 x steps | $12 x steps |

What is tested is **CES as installed in a new project and driven by `/cycle`**. It is not a test of this repo's own `AGENTS.md`, the hooks, the learning store, the browser skills, or a person steering. The write-up must say so.

### 2.2 Shape

```mermaid
graph LR
  F["freeze<br/>problems, prompts, versions, hashes"] --> R["run<br/>one problem-side pair at a time"]
  L["ledger<br/>reserve, then settle"] --- R
  C <-->|"only way out"| G["gateway<br/>keys, allowed hosts, caps, log"]
  G --> O
  R --> W["ces-claude wrapper<br/>in the container"]
  W --> C["claude --print"]
  C --> S["SlopCodeBench<br/>snapshot and hidden tests"]
  S --> X["scan<br/>keys, benchmark look-ups"]
  X --> O["rows.jsonl"]
  O --> A["report<br/>verdict, cost, quality"]
```

### 2.3 How CES gets in

The CES side sets `binary: ces-claude`, a small script in the shared mount; the Bare side sets `bench-claude` (§2.5). The CES bundle in `/opt/ces` is built once, in a container, by running the pinned `install.mjs` on an empty Python project, and carries a **manifest** (path and SHA-256 of every file, CES's private runtime included). `.gitignore` is left out of it (D12). At each step the script:
1. On the first step only: runs `git init`, adds `.venv` and every manifest path to `.git/info/exclude`, and commits the workspace **before** any CES file arrives. `/audit-code` therefore sees only the solution.
2. Copies the manifest files in. If any manifest path already exists, whatever its content, it copies nothing and stops with a distinct exit code; the run is `lost` (a tooling fault, not a score). So every file it later deletes is one it put there.
3. Runs `claude` with the arguments it was given, under a limit just inside the step's 2 hours, and keeps its exit code. At the limit it records `time-limit` and the files are scored as they stand. At the end of **every** step, on both sides, it kills every process in the container except the container's first process and its own parents, detached and re-parented ones included, and checks that none is left before the snapshot. The container belongs to this one run, so it is the process scope. If one survives, that is a fault. The retries of one step share that one limit.
4. **Moves** `.audit/` to that step's trace folder, so no audit file can be read as a later step's evidence, then deletes **manifest paths only**, plus the tooling folder `scripts/.claude-skills/`, which only the wrapper creates. Files the agent edited inside them are logged first. Everything else the agent made stays, including `docs/plans/`.
5. Commits what is left as `step N`, so the next step's diff starts clean.

A cleanup failure makes the run `lost`. The wrapper reports a fault to the gateway, which then refuses every later call of that run, so a faulty run stops spending at once. Removing the bundle keeps CES's own files out of the quality scores. The model is never asked to install anything.

### 2.4 Order and failure handling

Operations are dependent: Stage 0 → freeze → trial → Louis → full test → report. Stage 0 runs on the pinned settings and writes its results; `freeze` then refuses unless every Stage 0 check has passed, and locks the hash of those results, the list of score-changing file kinds and every rule into `freeze.json`. Nothing in it changes afterwards. Inside a problem, steps are strictly in order. Both sides of a problem form a **pair** and run back to back; a seeded coin decides which goes first. One run at a time, because this PC also hosts the wine CI runners.

Each run moves `reserved → running → complete | lost`. A pair is usable only when both runs are `complete` in the same attempt.

| What happens | Run state | Score |
|---|---|---|
| Normal finish | complete | as scored |
| Agent error, time limit or spending limit | complete | the files left in the workspace are scored as they stand. If the harness produces no score for that step, or stops the problem early, every remaining step counts as **not solved** (a product failure, recorded as `not-reached`) |
| Provider outage or rate limit in the gateway log (a step whose **last** call to some provider ended in a provider failure, §2.5 Evidence), Docker, wrapper or scorer failure | lost | none |
| Gateway records an attempt to reach a benchmark host | complete | scored; the attempt was blocked, and the count is reported per side |

When either run is `lost`, the **whole pair** is run again once from empty folders, including a side that had finished. A second loss drops the problem from both sides. Every attempt's record and cost is kept and counts toward the cap; only the usable attempt is scored. **If the money left cannot start the next planned run or its retry, the stage stops**: all records are kept and the verdict is UNMEASURED, whatever the score so far. A problem is only ever dropped for two tooling losses, never for money. Which rule applied comes from the recorded reason code, never from looking at the score.

**Rows.** A `complete` run always gives one row per planned step. `scored`: every score is present and every cost comes from the gateway log; anything missing is a defect. `not-reached`: ISO, strict and Core count as 0, cost is a known 0, quality figures are empty (not 0), and it is not a defect; it carries the reason the run ended. A step that started but got no score is `not-reached` for scoring and keeps its real cost. The audit-coverage share in §6 counts CES steps that started; if none started in the whole stage, the verdict is UNMEASURED.

**The trial has no pairs.** Stage 1 is four separate runs in a fixed order: `ces-1`, `bare-1`, `bare-2`, `bare-3`. A lost run is repeated once, straight away, if the money left covers its cap; a second loss is recorded and the next run goes ahead. When the next run does not fit, the stage stops. Its report gives costs, times, scores and audit coverage per run, and never a verdict from §6.

### 2.5 Security, spending and evidence: the gateway

`scripts/lib/ces-benchmark/gateway.mjs` runs in its own container. The rig (harness, its private Docker daemon, and every agent and scoring container inside it) sits on an internal Docker network whose only exit is this gateway (D9). All names are prefixed `ces-bench-`; nothing else on this PC's Docker or WSL is touched.

- **Keys.** The rig and everything in it hold a placeholder. The gateway adds the real key when it forwards a call. Claude Code, the OpenAI SDK and the Google SDK are pointed at it with `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL` and `GOOGLE_GEMINI_BASE_URL`; Stage 0 proves each one is honoured at the pinned versions. Louis creates three keys for this test only, each with a provider-side limit equal to the stage cap, puts them in a file outside the repo (`%USERPROFILE%\\.ces-benchmark\\keys.json`), and revokes them after the stage. No agent, log or image ever holds them.
- **Allowed hosts.** The three providers, `pypi.org` and `files.pythonhosted.org`. Everything else is refused and logged, so subprocess downloads are covered too. Package hosts are reached through the gateway as a proxy; a program that ignores the proxy setting reaches nothing, which is blocked but cannot be logged. Provider calls are limited to the few paths the test needs, and provider-side tools are refused unless on the allow list (D14).
- **Caps.** Every request is reserved **before** it is forwarded, at its worst case: one token per two bytes of request body, at the model's list price for cache writes (the one-hour price if the request asks for it), plus the request's own output limit at the output price, using the model's real long-prompt tier if it has one. `worstCaseCostUsd` in `scripts/lib/model-eval/decision/meter.mjs` is **not** reused: it counts every byte as a token and multiplies by up to ten, so ordinary long conversations would be refused and scored as failures (final review G1). For Opus 5.6 ($4 in, $20 out per million, the same as 5.5) a 150 KB request with a 32,000-token output limit reserves about $1.02, well inside a four-step Bare cap of $12. That estimate governs the **run** cap. The **stage** cap uses a stricter bound that cannot be exceeded: one token per byte (a token never covers less than a byte) plus 2,000 tokens for text the provider adds. Both must fit. The strict bound only bites in the last dollars of a stage, so it does not refuse ordinary conversations. Requests whose size the gateway cannot see are refused: files or images given by address or id, stored conversations or prompts, provider-side caches, and more than one answer per call. If real usage ever exceeds the run estimate, the stage stops. Reservations are added under one lock, so parallel calls cannot slip past. A request without an output limit gets one added (32,000 tokens). A request is refused if it has an unpriced model, or a worst case that does not fit what is left of the run cap or the stage cap. When the response ends, the reservation is replaced by the real usage; with no readable usage, or after a crash, the worst case stays charged. The provider-side key limits are a second line only.
- **Which step a call belongs to.** Both sides start through a thin script, `bench-claude`, which tells the gateway `begin-step` before and `end-step` after `claude` runs (`ces-claude` is the same script with CES attached; the Bare one adds nothing to the project). Only one run is active at a time, so the gateway counts the steps itself and stamps every call. The harness's own retry passes `--continue` and stays in the same step. A call outside a step, or a step count that differs from the harness's output, makes the run `lost`.
- **Evidence.** One log line per call: run, problem, step, side, attempt, provider, served model, tokens, dollars, HTTP status, and one **outcome** from a closed list: `ok`; `provider-failure` (429, 5xx, no connection, a timeout, a stream cut off before its final event, or an error event of the overloaded, rate-limit or server kind inside a 200 reply); `refused` (by this gateway: money, host, tool, shape or model); `rejected` (any other 4xx); `client-closed` (the caller hung up). Only `provider-failure` can make a run `lost`. Dollars are kept as three figures: **reserved**, **charged** (what counts against the caps) and **measured** (from the provider's own usage, empty if unreadable). Reports give measured spend and, separately, the charged amount of the calls with no readable usage as an upper limit. This is the only source for cost figures, Claude included; Claude Code's own `total_cost_usd` is a cross-check, and a difference over 10% is reported. After each stage the log total is compared with the three provider dashboards.
- **A code audit "ran" in a step** only when all three hold for one result file in that step's own trace folder: it has the code-audit shape (`code_files` and `_pass_timings`, which plan audits lack); its verdict is not `INCOMPLETE`; and an unbroken sequence of that step's **successful** GPT calls, ending with the last one before the file was written, adds up to the file's own `_usage.input_tokens` and `output_tokens` within 2%. Each call can be claimed by one result file only, so a plan audit and two code audits close together do not blur into each other. Anything partial is `ambiguous` and counts as not run. Stage 0 proves the token match on a stubbed audit; the trial proves it on a real one.
- **No CES store.** `AUDIT_DB_URL` is set to empty, the repo's air-gap signal, and the network blocks the store anyway (INC-002). `LEARNING_DISABLE=1` is also set.
- **What gets committed.** Scored rows only, after `redactSecrets` and an exact search for the three key values, plain and base64, across every file to be committed, names included. The search runs on the host and prints only a count. A hit or a scanner error blocks the commit; a redaction error leaves `[REDACTED:redaction-failed]`. Transcripts stay in the gitignored output folder.

**Scoring boundary** (the harness's own evaluation-architecture page, `de70a479`). The agent works before any test file exists in its folder. After the step, the harness takes a snapshot, then copies the tests into a copy of it and runs them in a separate container started by the host. Solution code does run beside the tests in that scoring container, so deliberate tampering is possible in principle. Controls: `freeze.json` holds one SHA-256 per problem for the `tests/` tree alone (sorted paths and bytes); it is re-computed before and after every scoring run, and a difference makes the run `lost`. The solution snapshot cannot be frozen in advance, so its hash is taken when the agent stops, stored in the row, and compared with the snapshot the scorer was given; a difference is a row defect. Stage 0 plants hostile snapshots (a `conftest.py` hook that marks every test passed, a `pytest.ini`, a `sitecustomize.py`, a `pyproject.toml` and a `uv.toml` with hostile settings, a ready-made `.evaluation_tests/` folder, and a forged report file) and runs them through the real scorer.

**Accepted limit.** This plan does not build its own scorer: a changed scorer would no longer be the published benchmark. Both sides run the same cooperative model on tasks that never mention how they are scored, so tampering is unlikely and not favoured on either side. What is done instead: every snapshot is listed for files that can change how pytest or Python starts (`conftest.py`, `pytest.ini`, `.pytest.ini`, `pytest.toml`, `.pytest.toml`, `tox.ini`, `setup.cfg`, `sitecustomize.py`, `*.pth`, `uv.toml`, `.python-version`, `.evaluation_tests/`, `.scbench/`, pytest or uv settings in `pyproject.toml`). If Stage 0 shows that one of these kinds can change a score, a row holding that kind is re-scored with the file removed. For `pyproject.toml`, `setup.cfg` and `tox.ini` only the pytest and uv sections are removed, never the project's name, dependencies or other settings. **The score with the file removed is then the one that counts**, on both sides, whichever way it moves; the other is kept and reported. A kind that Stage 0 shows to be harmless is only listed. If the re-score fails, the run is `lost`. The list of kinds and this rule are in `freeze.json`, so they cannot change after a score is seen. If a kind not on the list is later found to have changed a score, a control has failed and the stage is UNMEASURED. The write-up states this limit.

### 2.6 Right-sizing

- **Band-aid**: run the stock harness twice by hand and compare the averages. No spending stop, no fixed rule, and nobody could trust the answer.
- **Over-built**: fork the harness, add a general benchmark framework with plug-in arms, run all 36 problems.
- **Chosen**: harness unmodified, one wrapper, one gateway, one small CES script that freezes, runs and reports. The gateway is new structure; it earns its place because spend, leakage and key safety each need it now. Principles: single responsibility, idempotent operations, fail closed, reuse over rewrite.

**Scripted, not manual**: 20 problem-side runs with a spending ledger are not safe by hand.

## 6. Decision Rules (fixed before any paid run)

For each problem: CES's ISO solve rate minus Bare's. The unit is the **problem**, never the step. 

**What the test assumes.** The null hypothesis is that CES changes nothing: for each problem, a CES run and a Bare run are two independent draws from the same distribution of scores. Their difference is then equally likely to have either sign, which is what the sign-flip test needs, and it holds because each side gets exactly one run of equal length from the same start. A small `p` therefore rejects "CES changes nothing"; it is not by itself a guarantee about the average over all possible problems. That is why a WIN also needs the observed mean of +10 points, and why the claim is worded "on the problems tested". The seeded side order only guards against time-of-day effects.

Exact formulas, frozen:
- Problem difference `d` = share of steps solved (ISO) by CES minus the same share for Bare. Every problem has equal weight, whatever its number of steps.
- `p` = the share of all 2^n sign patterns of the `d` values whose sum is at least the observed sum (tolerance 1e-9, so ties count against CES). Zero differences stay in. For CES LOSES the signs are reversed.
- Core guardrail: the same equal-weight mean for Core; -5.0 points exactly still passes.
- The 95% interval is a t interval over the `d` values. It is descriptive and never decides the verdict.
- Incomplete pairs are left out on both sides. Nothing is computed or shown before the stage ends.

| Verdict | Rule |
|---|---|
| **CES WINS** | mean difference ≥ +10 points **and** p ≤ 0.05 **and** Core solve not more than 5 points lower |
| **CES LOSES** | mean difference ≤ -10 points **and** p ≤ 0.05 in that direction |
| **NO CLEAR RESULT** | anything else. Reported with its 95% interval. Never worded as "no difference" |
| **UNMEASURED** | the money ran out before every planned pair was attempted, or fewer than 8 problems complete, or CES's code audit ran (§2.5) in under 80% of the CES steps that were reached, or a control failed |

Reported beside the verdict, with no pass mark: strict, Core and partial scores; erosion and verbosity; minutes per step; dollars per step and per solved step, **including the GPT and Gemini bills**. A quality gain with no score gain is reported as exactly that.

**What follows.** WINS: CES may publish the claim with its cost, and the third side (D4) is proposed. LOSES: the cause is investigated before any further feature work on `/cycle`. NO CLEAR RESULT: no public claim either way; Louis decides whether a bigger test is worth it.

## 7. File-Level Plan

| File | Purpose |
|---|---|
| `scripts/ces-benchmark.mjs` (create) | CLI: `freeze`, `check` (Stage 0), `run --stage`, `report --stage`. Imports the modules below. |
| `scripts/lib/ces-benchmark/freeze.mjs` (create) | `selectProblems(seed)`, `freezeContract()`, `verifyContract()` |
| `scripts/lib/ces-benchmark/rows.mjs` (create) | `rowsFromHarnessOutput(dir)`, `rowDefects(row)`; cost per provider always from the gateway log. Cost in CES result files is only a cross-check: a difference over 10% is reported, never substituted |
| `scripts/lib/ces-benchmark/analysis.mjs` (create) | `problemDiffs`, `signFlipP`, `verdict` — pure functions |
| `scripts/lib/ces-benchmark/gateway.mjs` (create), `scripts/lib/ces-benchmark/replies.mjs` (create) | §2.5: key injection, allowed hosts, caps, call log |
| `scripts/lib/ces-benchmark/scan.mjs` (create) | key search and redaction before commit |
| `scripts/lib/agents-md-ablation/runner.mjs` (reuse, unchanged) | `acquireCampaignLock`, `bindCampaignConfig` and `validateCap` only. Its ledger assumes one fixed reservation per run, so `campaign.mjs` has its own: a cap per run, this plan's states, and recovery from the gateway log |
| `docs/research/ces-benchmark/config/ces-claude.sh` (create), `docs/research/ces-benchmark/config/bench-claude.sh` (create) | the wrappers of §2.3 and §2.5 |
| `docs/research/ces-benchmark/config/image.docker.j2` (create) | shared agent image: stock template plus `ruff` |
| `docs/research/ces-benchmark/config/environment.yaml` (create) | the stock environment plus proxy settings, package date and the read-only mount |
| `docs/research/ces-benchmark/config/rig.Dockerfile` (create), `docs/research/ces-benchmark/config/gateway.Dockerfile` (create), `docs/research/ces-benchmark/config/rig-entry.sh` (create) | the sealed rig and the gateway container |
| `scripts/lib/ces-benchmark/settings.mjs` (create), `scripts/lib/ces-benchmark/prices.mjs` (create) | the one settings object (`modelProfile`, pins, caps) and dated list prices |
| `scripts/lib/ces-benchmark/evidence.mjs` (create) | the audit-ran rule and the outage rule |
| `scripts/lib/ces-benchmark/campaign.mjs` (create) | run and pair states, retry and stop rules |
| `scripts/lib/ces-benchmark/rig.mjs` (create), `scripts/lib/ces-benchmark/stage0.mjs` (create) | container commands; the free checks |
| `scripts/lib/ces-benchmark/execute.mjs` (create), `scripts/lib/ces-benchmark/stub-provider.mjs` (create) | one run from start to rows; the stand-in providers for the free checks |
| `docs/research/ces-benchmark/config/build-bundle.mjs` (create) | builds the CES file bundle that is attached to a project |
| `docs/research/ces-benchmark/config/bare.yaml` (create), `docs/research/ces-benchmark/config/ces.yaml` (create) | the two agent configs; `step_limit: 0`, `timeout: 7500` (a backstop behind the wrapper's own limit) |
| `docs/research/ces-benchmark/config/opus-5.5.yaml` (create), `docs/research/ces-benchmark/config/opus-5.6.yaml` (create) | model entries; the harness has neither |
| `docs/research/ces-benchmark/config/ces-solve.jinja` (create) | CES task text: the stock text with the one added line |
| `docs/research/ces-benchmark/power-sim.mjs` (created with this plan) | the detection-power figures of §C3 |
| `tests/ces-benchmark.test.mjs` (create), `tests/ces-benchmark-gateway.test.mjs` (create), `tests/ces-benchmark-wrapper.test.mjs` (create), `tests/ces-benchmark-cli.test.mjs` (create) | §9 |
| `.audit-loop/domain-map.json` (modify) | tag the new folder |

### 7b. Implementation Phases

**Phase 1 — Build**: script, modules, configs and tests. No model calls. Files: `scripts/ces-benchmark.mjs` (create), `scripts/lib/ces-benchmark/freeze.mjs` (create), `scripts/lib/ces-benchmark/rows.mjs` (create), `scripts/lib/ces-benchmark/analysis.mjs` (create), `scripts/lib/ces-benchmark/gateway.mjs` (create), `scripts/lib/ces-benchmark/scan.mjs` (create), `docs/research/ces-benchmark/config/ces-claude.sh` (create), `docs/research/ces-benchmark/config/bench-claude.sh` (create), `docs/research/ces-benchmark/config/image.docker.j2` (create), `docs/research/ces-benchmark/config/bare.yaml` (create), `docs/research/ces-benchmark/config/ces.yaml` (create), `docs/research/ces-benchmark/config/opus-5.5.yaml` (create), `docs/research/ces-benchmark/config/opus-5.6.yaml` (create), `docs/research/ces-benchmark/config/environment.yaml` (create), `docs/research/ces-benchmark/config/rig.Dockerfile` (create), `docs/research/ces-benchmark/config/gateway.Dockerfile` (create), `docs/research/ces-benchmark/config/ces-solve.jinja` (create), `scripts/lib/ces-benchmark/settings.mjs` (create), `scripts/lib/ces-benchmark/prices.mjs` (create), `scripts/lib/ces-benchmark/evidence.mjs` (create), `scripts/lib/ces-benchmark/campaign.mjs` (create), `scripts/lib/ces-benchmark/rig.mjs` (create), `scripts/lib/ces-benchmark/stage0.mjs` (create), `scripts/lib/ces-benchmark/execute.mjs` (create), `scripts/lib/ces-benchmark/stub-provider.mjs` (create), `docs/research/ces-benchmark/config/build-bundle.mjs` (create), `tests/ces-benchmark.test.mjs` (create), `tests/ces-benchmark-gateway.test.mjs` (create), `tests/ces-benchmark-wrapper.test.mjs` (create), `tests/ces-benchmark-cli.test.mjs` (create), `docs/research/ces-benchmark/config/rig-entry.sh` (create), `.audit-loop/domain-map.json` (modify).

**Phase 2 — Free checks, then the trial**: freeze, Stage 0, Stage 1. Files: `docs/research/ces-benchmark/freeze.json` (create), `docs/research/ces-benchmark/access.jsonl` (create), `docs/research/ces-benchmark/deviations.md` (create), `docs/research/ces-benchmark/rehearsal.md` (create).

**Phase 3 — Full test and write-up**: Stage 2 and the report, only on Louis's separate yes. Files: `docs/research/ces-benchmark/rows.jsonl` (create), `docs/research/ces-benchmark/verdict.md` (planned) (create), `docs/research/README.md` (modify).

**Close-out (not a phase)**: `npm run check`, `npm run plans:index`, campaign close-out check.

## 8. Risk & Trade-off Register

| Risk | Handling |
|---|---|
| **The likeliest result is NO CLEAR RESULT.** The test only reliably sees a large gain (§C3), and neither more thinking nor better prompts has produced one on this benchmark | Said to Louis before any money is spent; the trial is a separate, smaller decision |
| Small greenfield Python tools are not CES's home ground (long-lived repos, UI, several sessions) | The claim is limited to this setting in the write-up |
| CES costs several times more per step, so a win could just be spend | Cost per solved step is reported; the public XHigh row shows about 4x spend alone did not raise the score |
| `/cycle` stops to ask a question with nobody there | Trial measures it. A CES step counts as stopped when its last message ends with a question mark and no code audit ran in it. If it happens in over 20% of steps, the result is UNMEASURED and fixed in CES first |
| Cost estimate wrong (an earlier CES replay estimate was about 8x low, `docs/research/out-of-diff-noise-campaign-result.md`) | Trial measures it; hard caps in the ledger and at the providers |
| Model has seen the tasks in training | Affects both sides equally; stated as a limit |
| Agent downloads the public tests | Blocked at the network (§2.5) |
| A redirected provider address changes how Claude Code behaves | Both sides use it; Bare's trial score and cost are compared with the published figures for `file_backup` where available, otherwise stated as a limit |
| Results drift as the model or CES changes | Versions pinned; the result is dated and is not carried over to later versions |

**Deferred**: the third side (independent of this verdict), Terminal-Bench (independent benchmark), all 36 problems (a separate spend decision).

## 9. Testing Strategy (proof plan)

| Behaviour | Oracle | Pass condition | Evidence |
|---|---|---|---|
| Verdict rule | Red test: fixture sets for all four verdicts, including +12 points with p > 0.05 | Exact verdict for each | test names |
| Formulas | Hand-calculated: ten equal positive differences; all zero; tied values; unequal step counts; Core at -5.0 and -5.1; a known t interval | p = 1/1024; p = 1; stated values; guardrail passes, then fails | test |
| Selection | Re-run `selectProblems` | Same ten names as §C2 | test |
| Row reader | Fixture from a real harness output of Stage 0 | Missing cost or score is a defect, never 0 | test |
| Spending stop | Tests: stage cap below one reservation; run cap reached mid-run; response with no usage; ten simultaneous calls near the cap; crash with calls in flight; request with no output limit; a 150 KB conversation in a fresh $12 run; text that takes one token per byte, near the stage cap; each unsized request shape | Nothing starts; later calls refused; worst case charged; limit added; allowed; refused before forwarding; refused; total never above the stage cap in any case | test |
| Money runs out | Tests: before each pair, and before a retry | Stage stops, records kept, verdict UNMEASURED | test |
| Trial fits its cap | Test: Stage 1 order with expected costs, and with CES at its full cap | All four runs start; in the second case the CES run completes and the Bare runs that no longer fit are refused | test |
| Run and pair states | Table test of every §2.4 row, plus a crash in each state and a second loss | Exact state, score and charge for each | test |
| Rows and the trial | Fixtures: early end after step 2; no step reached; a step started but not scored; a loss at each of the four trial positions, once and twice | The rows of §2.4; coverage as stated; the trial order and stop rule | test |
| Gateway lets out only what it should | Tests and Stage 0: a Python subprocess, `curl` and `git` try a benchmark host; a request declares web search | All refused and logged; `pip install` and all three providers work | test and `docs/research/ces-benchmark/rehearsal.md` |
| Keys never reach the rig | Stage 0 with made-up keys: search the rig's and the agent container's environment, files and transcript for the key values | 0 found; a planted copy is found | same file |
| Commit scan | Planted key: plain, base64, in a file name, in an error text; scanner forced to throw | Each blocks the commit | test |
| Wrapper | Tests with a stub `claude`: colliding path with other content and with the same content, copying stopped half-way, agent edits a CES file, cleanup failure, two steps | `lost` with the existing file untouched (both), `lost`, logged and removed, `lost`, second diff holds only step 2's work | test |
| CES files do not change scores | Stage 0: score a reference solution with and without attach and remove | Scores and quality figures identical | `docs/research/ces-benchmark/rehearsal.md` |
| The rig is sealed | Stage 0: from the rig and from an agent container, direct connections to the internet, this PC and other containers; the same probe on an ordinary network | All fail sealed; the ordinary-network probe succeeds; no control port reachable | same file |
| Time limit | Test: stub `claude` that outlives the limit with a normal child, a `setsid` child and a double-forked child that keeps writing; then a retry | All gone and the folder stops changing; `time-limit` recorded; the retry gets only the time left | test |
| Hidden tests tell good from bad | Stage 0: reference solution, the same with one function broken, and the hostile snapshot of §2.5 | Passes, fails; each hostile kind is recorded as harmless or added to the re-score rule | same file |
| Audit evidence | Stubbed end-to-end run: result file only; GPT call only; a plan-audit result with a GPT call; a result left from the step before; token mismatch; a matching code audit; a plan audit and two code audits 20 seconds apart, with one failed call between them | First five do not count as run; the last two do, each with its own calls | test |
| Step stamping | Stub run of three steps on each side, one with a `--continue` retry; a call outside any step | Steps 1-3 stamped, retry stays in its step; run is `lost` | test |
| Score provenance | Changed test file; substituted snapshot | `lost`; row defect | test |
| Call outcomes | Stub provider: 429, 503, refused connection, no answer, stream cut off, overloaded event in a 200 stream, 400, caller hangs up, cap refusal; each as a step's last call and as an earlier one | The outcome listed in §2.5; only a last-call provider failure loses the run; unreadable usage has an empty measured figure and the full charge | test |
| Cost source | Result-file cost differs from the gateway by 30% | Gateway figure reported, mismatch listed | test |
| The paid command starts, runs and reports | Stage 0: the function behind `run --stage 1` and `report --stage 1`, from nothing running; once with made-up keys at the real providers, once with stand-ins | Refused before any run; then four complete runs, 16 rows, no problem in the report. Fails when the gateway starts after the controls | same file |
| `.git` and plans survive a step | Stage 0: two fake steps with a stub instead of `claude` | Second step sees the first step's commit | same file |

## Campaign Contract

### C1 — Decision and metric
- **decision**: Louis decides whether CES may claim a measured benefit, and whether the full audit chain is worth its cost on new projects.
- **metric**: per-problem difference in ISO solve rate, CES minus Bare, against the rule in §6.
- **error-costs**: a false WIN publishes a wrong claim and justifies several times the cost per step; a false LOSS wastes investigation time. Bare already scores about 30%, so "CES solved some steps" means nothing without the paired comparison.

### C2 — Split, leakage and sealed test custody
- **split**: no training. Rehearsal uses `file_backup` only, which is excluded from the main set. Main set: problems with 3-6 steps, not named in the harness's known-issues list, not `file_backup`; ordered within difficulty by `sha256("ces-scb-epoch-1:" + name)`; first 3 easy, 4 medium, 3 hard. Result: `cfgpipe`, `code_search`, `migrate_configs`, `mvvault`, `database_migration`, `dynamic_config_service_api`, `log_query`, `metric_transform_lang`, `rejector`, `sith` (52 steps).
- **test-set-hash**: problem repo commit `9cd9ca3a51c3d3e2a99d2488a25baf73a2204451`; `freeze` records the SHA-256 of each chosen problem folder. The tests are public, so this proves identity, not secrecy.
- **access-record**: `docs/research/ces-benchmark/access.jsonl`, append-only: one line per scoring run with time, run id, attempt, epoch and the hash of `freeze.json`, which itself never changes. `report` refuses to run if a line is missing, out of order or carries another hash. Nobody building the CES side opens the main set's specs or tests; changing CES or its prompt after seeing a main-set score needs a new epoch and new problems.

### C3 — Feasibility and power
- **bound**: with ten problems the smallest possible p is 1/1024. Simulated chance of declaring a WIN (`node docs/research/ces-benchmark/power-sim.mjs`, 1,500 trials each): true gain 0 → 4%; +10 → 22%; +15 → 38%; +20 → 55%; +25 → 72%; +30 → 86%. With five problems, +30 → 27%.
- **assumptions**: the null and independence stated in §6; base rate 30%; problem difficulty spread 1.0 and run-to-run spread 0.5 in log-odds (both assumed, not measured; the trial gives a first look at the second). The rule can return every verdict. All 36 problems would see +15 82% of the time (same script, with a t-test) at about $1,180 (196 steps x $6).

### C4 — Instrument and controls
- **controls**: a reference solution that must pass and the same solution broken in one place that must fail, scored through the real evaluator before each stage and after every fourth problem.
- **independence**: scoring is by the benchmark's own tests; no person or model judges the result. One operator runs both sides, so the side order is seeded and the verdict is computed by code.

### C5 — Declared telemetry
- **telemetry**: `contractEpoch`, `stage`, `problem`, `step`, `side`, `sideOrder`, harness/problem/CES commits, image digest, requested and served model, Claude Code version, strict/ISO/Core/partial, tests passed and total, scorer versions, erosion, verbosity, Claude, GPT and Gemini cost (measured, and charged with no readable usage), minutes, turns, run state and reason code, audit evidence (ran / not run / ambiguous), audit verdict, refused hosts, snapshot and test hashes, attempt number.
- **fill-check**: `rowDefects` on every trial row. A missing cost or score is a defect; a zero audit cost on the CES side is a defect unless the audit is recorded as not run.

### C6 — Operations
- **revision**: CES pinned with `npm run fixture:create`; harness and problems at the commits in §1.
- **model**: the `modelProfile` model is requested; the served id is read from each `result` event's `modelUsage`, and a mismatch makes the row a defect.
- **spend-limit**: Stage 1 $50, Stage 2 $450, lost attempts included. A run starts only if money already spent, plus its own cap fits the stage cap. Enforced by the ledger, the gateway and limits on the three keys. Prices (last read 2026-12-23) and provider quotas are reviewed on the day of each stage.
- **heartbeat**: `node scripts/run-heartbeat.mjs run --run-id ces-bench-s1 --stale-after 7500 -- node scripts/ces-benchmark.mjs run --stage 1` (and `s2`).

### C7 — Dress rehearsal
- **items**: 16
- **evidence**: `docs/research/ces-benchmark/rehearsal.md`

Stage 1 is the rehearsal: `file_backup`, 4 steps, three times Bare and once CES (16 steps). The CES run goes first: its cap is $48, so it is the only one that needs nearly the whole $50 free. Each Bare run then needs $12 free, so all three fit if the CES run costs about $30 or less; if not, the trial still gives its main figure, the cost of a CES step. Three Bare runs give a first view of run-to-run noise.

### C8 — In-run canary
- **canary**: the broken reference solution of C4; if it passes, that batch is INCOMPLETE. CES rounds also run with `AUDIT_CANARY=1`.
- **evidence**: `docs/research/ces-benchmark/rows.jsonl`

### C9 — Contract epoch
- **contract-epoch**: 1. Any change to the prompts, limits, CES commit, model or rule bumps it and discards earlier rows. The frozen CES commit predates the corrected canary hit rule of 2026-12-25 ([research](../research/canary-misses-2026-12.md)); moving to a commit that has it starts a new epoch.

### C10 — Deviations
- **ledger**: `docs/research/ces-benchmark/deviations.md`, append-only, each entry dated with the freeze hash and epoch. A deviation goes to Louis before the next paid run.

### C11 — Done means artifact
- **done-evidence**: `docs/research/ces-benchmark/freeze.json`, `docs/research/ces-benchmark/rehearsal.md`, `docs/research/ces-benchmark/rows.jsonl`, `docs/research/ces-benchmark/verdict.md` (planned)

### C12 — Close-out claims check
- **claims-check**: `docs/research/ces-benchmark/verdict.md` (planned)

## 10. Cost Estimate (expected; for Louis's approval)

Prices rechecked 2026-12-23 (D10): Opus 5.6 and 5.5 cost the same, so nothing below changed. Whether 5.6 uses more or fewer tokens is not known; the trial shows it.

Per step: Bare $1 (leaderboard, $0.99, Opus 5.5). CES $5 expected: about $3.80 of Claude (the chain assumed to be roughly four times the plain work) plus about $1.20 of audits (two plan and two code rounds at a median of about $0.20, measured for code rounds in the CES store since 2026-11-15, plus a Gemini review of the plan and of the code at about $0.20-0.34). The factor of four is a guess, and the trial replaces it.

| Stage | Steps | Expected | If CES costs $8 a step | Hard cap |
|---|---|---|---|---|
| 0 — free checks | none | $0 | $0 | $0 |
| 1 — trial | 12 Bare + 4 CES | $32 | $44 | $50 |
| 2 — full test | 52 Bare + 52 CES | $312 | $468 (would not all fit) | $450 |

The last pair needs up to $90 free, so all ten pairs fit only if the total stays under about $360 before it: CES at about $6 a step or less. **Stage 2 does not start if the trial shows more than that.** The choice then goes back to Louis: a higher cap or no Stage 2. Problems are never dropped to fit.

Running time, one at a time: Bare about 7 minutes a step (the paper's Opus 4.7 figure); CES assumed 30-60 minutes. Trial about 3.5-5.5 hours of agent time plus scoring, so 4-6 hours; full test about 32-58 hours, spread over nights and weekends.

**Louis's decisions**: (1) run the trial, cap $50, with three limited API keys, and on which model (D8); (2) after the trial, the full test, cap $450.

## Bare-only check (pre-registered 2026-12-26, before any paid call)

**Question**: does plain Claude Code solve enough whole steps for Stage 2 to be worth running? No run of the Stage 1 trial solved one, on either side. Louis approved this check: "Run the $10 check" (about $10, plain Claude Code alone, about five problems outside the test set). It is not part of the §6 test and gives no verdict on CES.

- **Side**: Bare only, as in Stage 1: `claude-opus-5-6`, medium effort, Claude Code 2.1.357, the same images, pins, scorer and controls. No CES side.
- **Problems**: the next ones in the seeded order of §C2 after the ten Stage 2 problems: `xjq` (easy, 5 steps), `eve_jump_planner` (medium, 3), `eve_route_planner` (medium, 3), `trajectory_api` (medium, 5), `dag_execution` (hard, 3); 19 steps. One run each, the longest first. The Stage 2 problems are not opened, run or scored.
- **Caps**: $10.00 for everything, lost attempts included, held by the gateway's stage cap (its strict bound) and the run ledger. Each run's cap is $0.90 a step ($4.50 or $2.70), not Stage 1's $3: a run starts only if its whole cap fits what is left. A Bare step cost about $0.35 in the trial, and one call reserves up to about $1.04, so a lower cap would cut runs off early. Expected spend about $7 (derived: 19 x $0.35).
- **Main figure**: the share of steps solved in full (ISO) per problem, then the plain mean over the complete problems. A problem is complete when its run gave a row for every step and never hit a spending cap. A capped run is reported as capped and left out, never counted as a failure to solve. A time limit or agent error counts, as in §2.4. A lost run is retried once, as in §2.4.
- **Decision rule**: under 10% → recommend no Stage 2. 20% or more → Stage 2 is possible on this point. In between, fewer than 4 complete problems, or a failed control → unclear. The rule does not change afterwards.
- **Also reported**: Core and partial scores, cost and minutes per step, and per problem how many failures come from tests that ask for something the task text does not say (the failing tests are read only after all runs have ended, by the person running the check, and do not change the figure).
- **Limit**: one run per problem, five problems: a rough figure. Nothing here is computed for CES.
- **Instrument fix found by the free checks, before any paid call**: the scorer-version rule compared every row's whole package list, so a problem with a test package of its own read as a changed scorer and would have voided this check, and Stage 2. It now compares each shared package across problems, and the whole list within one problem (`rows.mjs`).
- **Files**: `node scripts/ces-benchmark.mjs bare-check check|freeze|run --cap 10|report`; `docs/research/ces-benchmark/bare-check-freeze.json`, `bare-check-rows.jsonl`, `bare-check-access.jsonl`, `bare-check.md`; run files in `.ces-benchmark/bare-check` in the home folder. `freeze.json`, the Stage 1 rows and folders are not touched. Shared code did change (`scripts/ces-benchmark.mjs`, `stage0.mjs`), so Stage 1's `freeze.json` no longer matches and Stage 2 needs a new epoch, which §C9 already requires.
- **Result (2026-12-26)**: **unclear** under the rule. Only 1 of the 5 problems completed; three runs hit a cap and one never started. Spend $8.31. Write-up: [bare-check.md](../research/ces-benchmark/bare-check.md). Shared code also changed in `rows.mjs` (the instrument fix above).

## Audit Trail

| Round | Result | Outcome |
|---|---|---|
| GPT 4 (2026-12-23, after D8-D16) | 7 HIGH, 1 MEDIUM | All accepted: step signals spelled out, strict stage bound, kill by container, which score counts, row states, trial order, no-collision rule, scorer versions |
| GPT 5 | 1 HIGH, 1 MEDIUM | Both accepted: closed list of call outcomes; reserved, charged and measured dollars kept apart |
| GPT 1 | 7 HIGH, 2 MEDIUM | All accepted: gateway, run and pair states, manifest install, scoring boundary, frozen formulas |
| GPT 2 | 3 HIGH, 1 MEDIUM | All accepted: separate test hash, stated null hypothesis, audit evidence, one cost source |
| GPT 3 | 3 HIGH | Two accepted (per-request reservation, running out of money is UNMEASURED). One compromised: the published scorer is kept, with a hostile-snapshot check and a stated limit |
| Gemini 1 | 3 blocking | All fixed: realistic reservation size, step stamping, one claim per call |
| Gemini 2 | Approved | Nothing open |
| Gemini 3 (2026-12-23) | Approved, 3 notes, none blocking | All folded in: Stage 0 before freeze, own ledger, only the hostile sections of a settings file are removed |
