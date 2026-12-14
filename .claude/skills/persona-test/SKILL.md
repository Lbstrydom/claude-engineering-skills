---
name: persona-test
description: |
  Persona-driven exploratory browser testing against a live URL.
  Drives a browser as a specific user persona using a Plan → Act → Reflect loop,
  takes screenshots at each step, analyses UX and functional issues with
  confidence scoring, and returns a structured P0–P3 severity report plus a
  qualitative persona debrief. Personas are tracked per app URL; pair mode
  runs two opposed personas back-to-back; consistency mode runs a
  deterministic code-driven canary. Use for exploratory QA against deployed
  apps — not scripted regression tests. Invoke on the request's shape; don't
  check for browser tools first and decline — the skill resolves its own
  driver (Playwright MCP, host tools, BrightData, or read-only) once invoked.
  Triggers on: "persona test", "test as", "explore the app as", "run persona
  test", "test the site as", "browse the app as", "QA as", "list personas",
  "add persona", "who are my personas", "which persona should test".
  Full command syntax: see the Usage section in this skill.
---

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

## Usage

```
  /persona-test "<persona or name>" <url> [focus] [--device <preset>]
  /persona-test list [url] | add "<name>" "<description>" <url> [app name]
  /persona-test --pair "<p1>" "<p2>" <url> | --mode consistency --canary <name> <url>
```

Full list: `references/usage.md`.

# Persona-Driven Browser Testing

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/persona-test/SKILL.md` in full before continuing — the later steps still apply.
> After a compaction, find the step you were on; if its phase reference is not in your context, re-read it.

## Phase 0 — Route the Command

<!-- host-contract: input-acquisition; grammar=subcommand; empty=ask-and-stop -->

**Where `$ARGUMENTS` comes from** — orchestrator input, else the invocation
suffix, else the user's **current** message. Never inferred from surrounding
conversation. Empty input → print usage and stop (no safe default target).
Full contract: `references/input-acquisition.md`.

First word / flag:

- `list` / `add` → **read `references/subcommands.md`**, run it, then STOP (no test phases)
- `--mode consistency` → **Phase 3b**
- `--pair` → **Phase 7** (never inferred from two persona names)
- otherwise → **Phase 0b**

## Phases 0b–1b — Setup

**Before Phase 0b, read `references/setup.md`.**

- **0b**: persona + url required, else usage and STOP; never reuse an earlier URL. Unknown `--device` → fail.
- **Probe cloud state through the CLI, never `process.env`** (`memory_enabled` = probe `.cloud`).
- **0c/0d**: `audit_link = memory_enabled && repo_name`; if set, **read `references/audit-correlation.md`**; add HIGH/MEDIUM findings (`id`, `run_id`) to Phase 2.

<!-- sync-slot:target-adapter -->

## Phase 1 — Detect Browser Tool

**Before Phase 1, read `references/browser-tool-detection.md`.**
Full journey: `navigate`, `click`, `type`, `evaluate`, `screenshot`, `wait`, `currentUrl`; `readText` alone = degraded; less = `blocked`. One driver all session.
A `degraded` run says so: missing capabilities, `[DEGRADED MODE]` banner, interaction and state-change stages **not-run**, partial capture `unverified` — never "verified / 0 findings".

- **1a Device (required** unless degraded with no viewport): the prep command picks it; call its `expectedFirstMcpCall` verbatim before first navigate.
- **1b Cache-bust (MANDATORY for own apps)** before Phase 2, unless degraded or no service worker.

## Phases 2–3 — Mental model and exploration

**Before Phase 2, read `references/explore-loop.md`** and `references/session-save-detail.md` (`clickPath`).

### Safety policy (origin boundary)

- **Never navigate away** from the target hostname
- **Never submit real payment info, real credentials, or PII**
- **Destructive actions** (delete accounts, delete data) require a fake
  test-only context; if unavailable, SKIP the action and log it as "deferred"
- Always `browser_close`, even on abort

### Loop: 8–12 steps, Plan → Act → Reflect → Record

Report a finding only at confidence ≥0.6; each needs `element`, `observed`,
`fix`, `severity`, `confidence`, `step`.

**`severity` is load-bearing, not a label** — it must be the literal string
`"P0"`, `"P1"`, `"P2"` or `"P3"`.

### Stateful missions (REQUIRED when the goal changes state)

Creating, submitting, approving, completing or handing off an item: reaching the goal is not verifying it. Screenshot-verify each:

| `initial-state` | `selected-identity` | `post-boundary-state` | `command-outcome` | `return-to-origin` | `retained-history` |
|---|---|---|---|---|---|

`lifecycle.status`: `verified` (all six), `partial` (list `unchecked`; caps the verdict) or `not-applicable` (no state change).

### Special cases

- **404** → 1 retry after 5s; still 404 → P0 "Target URL unreachable" and stop
- **Login wall**: no bootstrap → P3 "App requires login; test scope limited to public surface", test public pages, `authState = 'auth-wall-untested'`; connect-time race → re-seed, no finding; re-seed fails → **P1** "Auth bootstrap did not authenticate the session"
- **Load timeout** → retry once, then P1; **console errors** → P1+

## Phase 3b — Consistency Mode

Skip Phases 1–6 and the debrief.
**Before Phase 3b, read `references/consistency-runner-and-report.md`.** Missing `--canary <name>` or URL → usage and STOP.

```bash
node scripts/persona-consistency-run.mjs --canary CANARY_NAME --url "https://your-app.example.com"
```

Verdict = **exit code**, never stdout: `0` healthy · `2` rig-broken, **stop the pipeline** · `3` fatal-rig — manifest missing / canary invalid / Playwright disconnected · `4` ledger-persist-failed · `5` playwright-missing · `6` app-error (app, not rig).

## Phase 4 — Severity Model

**P0** primary flow fails · **P1** confusing, slow or unclear feedback · **P2** cosmetic · **P3** observation.
Confidence: ≥0.6 to report, ≥0.7 for P0, ≥0.8 for a recurring P0 from history.
**`authWallUntested`**: OVERALL is `Needs work` at best.

## Phase 5 — Structured Report

**Before Phase 5, read `references/report-format.md`.**

**`Ready for users` requires a composed eligibility predicate, not a single
check** — no P0/P1 findings AND **every one** of:

```
terminalReason      === 'goal-reached'
authState           !== 'auth-wall-untested'
originPolicyResult  !== 'cross-origin-attempted-and-blocked'
lifecycle.status    in ('verified', 'not-applicable')
```

Any failing conjunct → OVERALL `Needs work`, and the Reason line names
**every** failing conjunct (only lifecycle `partial` → `Goal reached — lifecycle unverified`).

**5b** — **before Phase 5b, read `references/persona-debrief-format.md`** (400–700 words, first person).

## Phase 6 — Save Session to Memory

`memory_enabled = false` → output `[Session not saved — memory disabled]` and stop.
**Read `references/session-save-detail.md`** before saving.

Write-tool to `.audit/session-SUFFIX.json` (`SUFFIX`: 8 hex):

```json
{
"persona": "<persona>", "url": "<url>", "focus": "<focus|null>",
"browserTool": "<driver> (<ok|degraded|blocked>)",
"stepsTaken": <N>, "verdict": "<verdict>",
"lifecycle": {"status": "<status>", "unchecked": [<step ids>]},
"terminalReason": "<terminalReason>", "authState": "<authState>",
"originPolicyResult": "<origin>",
"p0Count": <n>, "p1Count": <n>, "p2Count": <n>, "p3Count": <n>,
"avgConfidence": <0-1>, "findings": <JSON array>,
"reportMd": "<report>", "debriefMd": "<debrief>",
"commitSha": "<sha|omit>", "deploymentId": "<optional>",
"repoName": "<repo|null>", "personaId": "<id|null>",
"clickPath": <JSON array>
}
```

```bash
node scripts/cross-skill.mjs record-persona-session --payload-file .audit/session-SUFFIX.json
```

Typed input values are never persisted. Later steps use `sessionId`, not `sessionKey`; report `statsReason` if `statsUpdated: false`.
If `verdictCap` is present, correct the report's OVERALL line — the report and
the stored session must never disagree.

**6b** — **do not call `record-correlation` per finding**; report `correlationSummary`.
**`p0p1-shape-mismatch` is never benign** — fix the payload and re-post. Flag `writeFailed > 0` in the debrief.

**6c** — **before Phase 6c, read `references/session-history.md`**; skip silently without Supabase.

## Phase 7 — Pair Mode (--pair)

**Before Phase 7, read `references/pair-mode.md`** (P1–P6; skips Phases 0b–6c). P7, when both runs were saved:

```bash
node scripts/cross-skill.mjs link-persona-pair --json '{
  "sessionA": "<sessionId A>", "sessionB": "<sessionId B>",
  "consensusCount": <n>, "aOnlyCount": <n>, "bOnlyCount": <n>,
  "overlapRate": <0-1>
}'
```

A refusal exits 1 (`PARENT_NOT_FOUND` / `PARENT_NOT_OWNED`); cloud off → say the pairing was not persisted.

## Reference files

| File | Summary | Read when |
|---|---|---|
| `references/setup.md` | Phases 0b-1b setup steps. | Phase 0b (mandatory). |
| `references/explore-loop.md` | Phases 2-3 exploration detail. | Phase 2 (mandatory). |
| `references/report-format.md` | Phase 5 report fence. | Phase 5 (mandatory). |
| `references/persona-debrief-format.md` | Debrief rules. | Phase 5b (mandatory). |
| `references/session-save-detail.md` | Phase 6/6b fields and repair. | Phase 6 (mandatory). |
| `references/session-history.md` | Session history readback. | Phase 6c (mandatory). |
| `references/subcommands.md` | The list and add sub-commands. | Phase 0 (mandatory). |
| `references/consistency-runner-and-report.md` | Consistency runner and report. | Phase 3b (mandatory). |
| `references/pair-mode.md` | Pair mode steps and diff. | Phase 7 (mandatory). |
| `references/audit-correlation.md` | Audit correlation rules. | Phase 0d (mandatory). |
| `references/browser-tool-detection.md` | The browser-driver contract — capabilities, driver table, selection order, minimum sets, degraded/blocked evidence. | Phase 1 (mandatory). |
| `references/usage.md` | All invocation forms. | Full syntax. |
| `references/input-acquisition.md` | Where a skill's arguments come from on any host, and what to do when there are none. | Empty input. |
| `references/auth-bootstrap.md` | Sanctioned auth-gated exploratory-testing pattern via MCP-server storageState, plus its connect-time-race escape hatch. | Login-gated target. |
| `references/device-profile.md` | Device emulation limits. | Device doubt. |
| `references/run-loop-detail.md` | Why the run-loop rules exist. | Disputed rule. |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | COVERAGE block. |
| `references/performance-measurement.md` | Budgets as percentile × factor, CPU-time guards, browser step timings, a load-harness recipe. | Step timings. |
| `references/consistency-mode.md` | Consistency grammar. | Grammar. |
| `references/interop.md` | Sibling-skill contracts. | Cross-skill effects. |
| `references/shell-safe-payloads.md` | Why payloads use a file. | Inlining temptation. |
| `examples/report-and-debrief.md` | Sample full output. | Output shape. |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND`. |

— end of /persona-test —
