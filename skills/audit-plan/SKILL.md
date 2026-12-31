---
name: audit-plan
description: |
  Iteratively audit a plan file (docs/plans/*.md) with GPT + final gate (Gemini/Claude).
  Multi-round refinement with an acceptance-rate early-stop (3 rounds default).
  Ledger-driven suppression on R2+ rounds prevents finding churn.
  Judges the plan DOCUMENT before anyone builds it. "Was the plan actually
  built?" is /ux-lock verify — that reads a live app, this reads only the file.
  Triggers on: "audit the plan", "iterate on the plan", "plan-audit",
  "audit docs/plans/", "review the plan", "is this plan good",
  "check the plan", "/audit-plan".
  Usage: /audit-plan <plan-file>             — Audit existing plan iteratively
  Usage: /audit-plan <task-description>      — Generate plan with /plan, then audit
---

# Plan Audit Loop

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/audit-plan/SKILL.md` in full before continuing — the later steps,
> including the mandatory final gate, still apply.
> After a compaction, find the step you were on; if its phase reference is not in your
> context, re-read it.

**Input**: `$ARGUMENTS` — either a plan file path (PLAN_AUDIT) or a task
description with no path (PLAN_CYCLE: generate-then-audit).

<!-- host-contract: input-acquisition; grammar=path+flags; empty=ask-and-stop -->

**Where `$ARGUMENTS` comes from** — orchestrator-supplied input first, else
the host's verbatim invocation suffix, else the span of the user's **current**
message naming this skill or its subject. Never inferred from surrounding
conversation. This site is `path+flags`; on empty input, ask whether to audit an existing plan or generate one, and stop — the two modes cost differently and are not interchangeable.
Full contract: `references/input-acquisition.md`.


> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

---

## Step 0 — Parse Input and Validate

**VS Code or a long run: read `references/host-tools.md` first.**

| Input | Mode |
|---|---|
| `<plan-file>` | PLAN_AUDIT — audit existing plan iteratively |
| `<task description>` (no path) | PLAN_CYCLE — generate plan, then audit |

Validate: the helper scripts resolve and a GPT **route** exists (`OPENAI_API_KEY` or an Azure profile). `GEMINI_API_KEY` for Step 6 (else Claude Opus); `AUDIT_DB_URL` optional.

**If a prerequisite does not resolve, follow `references/prerequisite-ladder.md`** — do not proceed as though it did, do not die mid-flow, and report `AUDIT_DEGRADED` / `AUDIT_NOT_RUN` so a run that did not happen stays distinguishable from a pass.

Initialise session ID: `SID=audit-plan-$(node -e "process.stdout.write(Date.now()+'-'+process.pid)")`.

Kickoff: `/audit-plan — [MODE] — Starting | Plan: <path> | 3 rounds default | SID: $SID`.

---

## Step 1 — Plan Generation (PLAN_CYCLE only)

<!-- host-contract: no-dispatch; preserves=step-order,step3-pause,skip-flags,blocked-propagation -->

Generate the plan with `/plan` (`--scope=…` if detection is wrong) into `docs/plans/<name>.md`; skip for PLAN_AUDIT. No skill dispatch on this host → follow `.claude/skills/plan/SKILL.md` inline, then return here; blocked results must still reach this skill.

---

## Step 2 — Run Plan Audit

```bash
# PLAN_FILE = the ONE plan path invoked, assigned verbatim (never a glob).
node scripts/openai-audit.mjs plan "$PLAN_FILE" --mode plan --out .audit/$SID-r1-result.json 2>.audit/$SID-r1-stderr.log
```

**Critical**: always pass `--mode plan`; without it, absent implementations get flagged.

**Round 2+** (ledger-driven suppression):

```bash
node scripts/openai-audit.mjs plan "$PLAN_FILE" --mode plan --round 2 --ledger .audit/$SID-ledger.json --out .audit/$SID-r2-result.json 2>.audit/$SID-r2-stderr.log
```

No `--passes`/`--diff`/`--changed`. Card per round:
`ROUND N PLAN AUDIT — <verdict> | H:x M:y L:z | Cost: ~$… | Top: [H1] …`.

---

## Step 3 — Triage (validity × scope × action)

Judge each finding on three axes: **validity** (`valid`/`invalid`/`uncertain`), **scope** (`in-scope`/`out-of-scope`: a section the plan owns) and **action** (`fix-now`/`defer`/`dismiss`/`rebut`).

### Triage rules

- `validity=invalid` → action is `dismiss` or `rebut`
- `validity=uncertain` → action is `rebut` (GPT deliberation)
- `validity=valid` + `scope=in-scope` + HIGH/MEDIUM → `fix-now`
- `validity=valid` + `scope=out-of-scope` + **load-bearing** → `fix-now` (fold into the plan)
- `validity=valid` + `scope=out-of-scope` + **independent** → `defer` to "Out of Scope (Future)" plan section
- `validity=valid` + `scope=in-scope` + LOW → operator choice

**Scope is decided by impact, not ownership.** A concern the design depends on is load-bearing: fold it into the plan (or state the assumption and how it is validated), **never silent-defer it**. A `defer` names the independence in one sentence; if you can't write it truthfully, it's load-bearing. Cited module/table the design reads or writes → `references/triage-rubrics.md` §Same-module independence.

**Before triaging, read `references/triage-rubrics.md`** — grounding, test-premise lint, living record, campaign and §11 clustering rubrics. Their gates: an ungrounded non-trivial plan (no `file:line` refs and call path in §1) is **HIGH `ungrounded-plan`**; each `campaign-contract-check.mjs` problem is HIGH and exit 2 is never "complete"; a malformed §11 block that would build un-audited coupled code is HIGH; `author-tier:` is never a finding.

### Tiered rebuttal

Rebutted HIGH and MEDIUM findings **always** go to GPT deliberation; LOW is Claude's call:

Command: `references/triage-rubrics.md` §Rebuttal command (read above).

### Convergence — early-stop on rigor pressure

**Key on the ACCEPTANCE RATE, not the finding count** (printed by `write-ledger-entries`): **≥ ~⅔ accepted as fix-now → continue** (within the cap); **≤ ~⅓ → STOP** (rigor pressure); in between, or a rising HIGH count, judge by finding character. **STOP** when R2+ findings push for v2 features or parser deps. → `references/convergence-evidence.md` §decision tables.

**Cap: 3 rounds, 5 absolute — enforced by `openai-audit.mjs`.** Round 4 exits
`4` (`CAPPED`), a stop for a human call, never a retry, unless the **meta-review**
(`references/meta-review.md`, off unless `AUDIT_META_REVIEW_T1=on`) admits it. On `META_STOP`/`_STRUCTURAL` run its debt command;
on `PAST_CAP_REQUIRED` present the card (`references/round-cap-and-structural-card.md`)
to the operator: STOP / STRUCTURAL / CONTINUE, their call.
**Implementation-completeness** findings belong to the code audit. Record the call in the plan's audit trail.

Stopping with deferrals → append `## Out of Scope (Future)` to the plan, with rationale.

**Step 6 (final review) is MANDATORY** regardless of convergence; no silent skip: Gemini → Opus → an **independent adversarial review agent** → else `FINAL_GATE_SKIPPED`, never claiming full final-gate validation.

---

## Step 3.5 — Update Adjudication Ledger

**Read `references/ledger-format.md`**, then write ledger entries for every finding before Step 4 (they drive R2+ suppression). Write the `--triage` file with an editor, never a shell string.

**Step 3.5b — record triage outcomes** (automatic). **Only if a `[finalize] WARN` line appeared**, run the fallback in `references/convergence-evidence.md` §Step 3.5b. `labelled: 0` with a non-zero `total` is a failure, never a pass. **Every round, also** record dismissed scope-pressure findings with `write-plan-outcomes.mjs` (command: `references/triage-rubrics.md` §Plan outcomes).

**Wait for the rebuttal BEFORE editing the plan**: rebuttal → ledger → edit → re-audit.

---

## Step 4 — Edit Plan

Apply fixes via `Edit`: ALL HIGH addressed (fix or defer-with-rationale), MEDIUM until ≤2 remain, LOW optional. Then set fixed ledger entries to `remediationState: 'fixed'`.

## Step 5 — Verify and Loop (R2+)

Re-audit the same path (Step 2) with `--round <N>` and `--ledger`; track churn by `_hash`. Stop per the convergence rule above.

---

## Step 6 — Final Independent Review (MANDATORY)

**Before Step 6, read `references/final-gate.md`** — build the transcript
(`build-audit-transcript.mjs`, never hand-assemble it), then run `gemini-review.mjs review` with
**`--mode plan`** (it defaults to `code`) and **`--run-id`** (it arms the `gemini_verdict` write-back;
omit it and the verdict is recorded nowhere).

Act on the code-computed `gateDisposition` (not the `verdict` word): `approve` → done. `approve_with_debt` → done; record each `release_blocking: false` finding in the plan's Remaining / debt section, never ask the user to override. `blocked` → deliberate on the blocking items, edit the plan, re-run as round 2 (`references/final-gate.md`).

### Gemini round cap — **max 2 rounds** (symmetric with the GPT cap)

**Hard cap: 2 Gemini rounds** (`--round 3` is refused). Still `blocked` after round 2: a concrete design defect → fix it and escalate to the user; detail or diminishing nits → **STOP** and fold into the plan. Record the stop decision. → `references/convergence-evidence.md` §Gemini stop table.

---

## UX Rules

Status card per phase; never dump raw JSON; show plan edits with file + line; batch user decisions.

---

## Reference files

This skill's canonical flow is above. The files below cover specialised
situations — read them only when the trigger applies.

| File | Summary | Read when |
|---|---|---|
| `references/final-gate.md` | Step 6 commands - building the transcript and running the final reviewer in plan mode with the run id. | Step 6 (mandatory). |
| `references/host-tools.md` | Host tools, provider check, long runs, Windows. | VS Code; long runs. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Unsubstituted or empty input. |
| `references/triage-rubrics.md` | Step 3 rubrics in full — impact-test detail, grounding, test-premise lint, and the §11 execution-clustering checks. | Step 3 (mandatory). |
| `references/convergence-evidence.md` | Why the stop rules are what they are — acceptance-rate evidence, Gemini-cap rationale, outcome-recording fallback. | A stop decision, or a `[finalize] WARN` at Step 3.5b. |
| `references/ledger-format.md` | Adjudication ledger schema + writer invocation example for each finding outcome. | Step 3.5 — writing ledger entries. |
| `references/gemini-gate.md` | Step 7 Gemini independent review protocol — transcript, verdict handling, re-review loop. | Step 6. |
| `references/meta-review.md` | Automatic meta-review at the round cap: triggers, guard, records, overrides, opt-out. | Exit 4 `META_*`, or a round admitted. |
| `references/round-cap-and-structural-card.md` | Enforced GPT round cap (plan 3/5, code 6/8), exit 4 CAPPED, and the structural-or-stop card read at the cap. | A round exited 4, OR the audit reached round 3 without converging. |
| `references/prerequisite-ladder.md` | Step 0 prerequisite ladder — absent helper bundle or auditor route, and reporting a run that did not happen. | A Step 0 prerequisite did not resolve. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Grounding a `file:line` citation. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` in a worktree and no hydrate bootstrap. |

— end of /audit-plan —
