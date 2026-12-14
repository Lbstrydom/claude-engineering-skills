---
summary: Report detail.
---

# Convergence report and final-gate detail — Steps 6–7

## Step 6 — named states

Per pass/wave/capability (`references/verification-discipline.md` §7):

| State | Meaning |
|---|---|
| `completed` | finished without error, applicable to the resolved scope — decoupled from finding count: a `completed` pass stays `completed` at 0, 1, or many findings |
| `errored` | started, did not complete (exception, timeout, non-2xx from a provider) |
| `ineligible` | does not apply to this repo's resolved language/scope (e.g. a frontend-specific pass on a backend-only diff) |
| `unavailable` | a concrete missing prerequisite — e.g. `AUDIT_DB_URL` unset for the architectural-memory catalogue |
| `not-reached` | the round's control flow did not get to this pass/wave before stopping (rare — see below) |
| `uncovered` | **file-level, from the result's `_coverage`, never from a pass:** changed files the audit did not (fully) examine — an unrecognised file type, an unreadable file, a deleted source file, a partial (head-cut or windowed) read. NOT `ineligible`: `ineligible` is an EXPECTED scope exclusion, and labelling a C# diff that way is exactly how twelve `.cs` files went unaudited under an APPROVE |

## Step 6 — the per-round execution record

**A per-round execution record.** `arch-memory` is resolved **once**, by
Step 0.5, before any round's Step 2 begins, and is never re-seeded — Step 0.5
is not inside the round loop, so a design that "transitions" it per round is
chronologically unexecutable. Its single resolved value (`completed` /
`unavailable` under `--scope=full`; `ineligible` under `--scope=diff`, since
Step 0.5 is `--scope=full only`) is carried forward and rendered identically
in every round's census. The five passes and three mechanical waves ARE
seeded fresh each round: at Step 2's round start, seed one row per
pass/wave identifier `pending`; each owning step transitions only its own
row(s) on its own invocation. An aborted round finalizes every untouched
pass/wave row as `not-reached` at round-end, never leaving it `pending` (a
mid-round state, never a reportable one). Step 6 renders the current
round's finalized pass/wave rows plus the once-resolved `arch-memory` row —
not cumulative across rounds for the former.

A Round 1 run selects every pass that fits the repo. An R2+ round may run a
chosen subset (`--passes`, `references/r2-plus-mode.md`): a pass or wave left out
on purpose is `ineligible (not selected this round: --passes …)`, never
`not-reached`. `not-reached` therefore still means an aborted run (killed
process, hard timeout). Step 5.0b's full-scope detector re-run is mandatory for
convergence to be assessed at all.

## Step 6 — wave rows over a change they could not read

**A wave row over a change it could not read says so.** The four JS/TS-only waves (`orphan-introduced`, `event-wiring-symmetry`,
`duplication`, `adjacency`) report `ineligible (0 of N changed files are js/ts; nothing was examined)` — never `completed`,
`ANALYZED_CLEAN`, `clean` or `not-triggered` — when none of the changed files is one they can read; a partial one adds
`examined k of n`. The tool pre-pass likewise names each project's state (`ok` / `failed` / `timeout` / `deadline_exceeded` /
`ambiguous_project` / `no_project` / `skipped_budget` / `no_tool`) in `_coverage.tools`; none of them is a clean lint.

## Step 6 — example report card

```
═══════════════════════════════════════
  CONVERGED (1 errored · 1 unavailable — see census) — Round 4
  Final: H:0 M:2 L:1
  Rounds: 4 | Time: 14m | Cost: ~$0.20
  Files changed: 6
  Remaining (accepted): [M3], [M7]

  CENSUS
    structure          completed
    wiring              completed
    backend             errored      (timeout after 90s)
    frontend            completed
    sustainability      completed
    quickfix (wave)     completed
    duplication (wave)  completed
    adjacency (wave)    completed
    arch-memory         unavailable  (AUDIT_DB_URL unset)
    file coverage       uncovered    (PARTIAL — 3 of 12 changed source file(s) not fully audited; 2 unrecognised file type(s): xyz ×2)
═══════════════════════════════════════
```

The suffix names **every kind present, with its own count** — never
hardcode one kind: a census with two non-`completed` rows of two different
kinds (as above) that names only one silently drops the other from the
top-level verdict, which is exactly the "issues masked by coverage gaps"
failure this section exists to prevent. A round with only `ineligible` rows
(an expected scope exclusion, e.g. no frontend passes on a backend-only
diff) names them `ineligible`, never folded into "errored" — mislabelling
an expected exclusion as a failure is its own honesty bug.

## Step 7 — why RUN_ID is read the way it is

```bash
# Pass --run-id <_cloudRunId> when the audit --out JSON carries one, so the
# final-review (and the optional shadow A/B reviewer) persist their per-finding
# results keyed to this audit_run. Read it from the audit result — pass the path
# as an ARGUMENT (process.argv[1]), never embed it as a literal string inside
# the -e source, so the SAME shell that resolved the audit's --out path resolves
# this one identically. (Artifacts now live in repo-relative `.audit/`, which
# every reader resolves the same way; under the old `/tmp/` layout Bash and Node
# disagreed outright — confirmed live 2026-07-26: Bash's /tmp landed in
# AppData/Local/Temp, Node's resolution of the same literal in C:\tmp, and the
# snippet threw MODULE_NOT_FOUND on a file that genuinely existed.) Found by tracing
# WHY a consumer repo's 101 real audit runs, over 30 days, all had a genuine
# Gemini verdict computed (visible in that session's own logs) but never
# persisted to audit_runs — this exact snippet was silently throwing inside
# $(...), which discards the failure and leaves RUN_ID empty with no visible
# error. fs.readFileSync + JSON.parse (not require — this is a data file, not a
# module) with a try/catch fails safe to an empty RUN_ID rather than crashing.
# ROUND = the last round actually run (matches the `-r$ROUND-result.json`
# convention Step 2/Step 3.5b/Step 6.6 already use — NOT a bare `-result.json`).
# gemini-review.mjs itself now warns loudly (2026-07-26) when cloud is enabled
# but --run-id is absent — if you see that warning, the extraction above
# failed; don't ignore it. Omit --run-id only when cloud is genuinely off.
```

## Step 7 — shadow A/B reviewer (optional, observation-only)

**Shadow A/B reviewer (optional, observation-only)**: set `FINAL_REVIEW_SHADOW`
(e.g. `claude-opus`) to run a second blind reviewer in parallel with the
primary — it never gates the build, attributes findings per `source_model`, and
persists the diff for `final-review-stats`. No-op when unset or under an Azure
profile. See `docs/plans/final-review-shadow-reviewer.md`.

## not-convergence remedies

- Unrecognised file type: `.auditignore` it, or report upstream.
- Required subject not read in full: fix the read; never `.auditignore` it.

## Step 6 — card and labels

Rendering the report is read-only/idempotent; saving the snapshot file is idempotent (rewrite it).

Attempted-but-failed is a different thing from never-attempted (`verification-discipline.md` §7).

Report card: `CONVERGED[ (<count> <kind> · … — see census)] — Round N | Final: H:x M:y L:z | Rounds | Time | Cost | Files changed | Remaining (accepted): [Mn]…`,
then a `CENSUS` block — one `<identifier>  <state>  (<reason>)` row per pass, wave,
`arch-memory` and `file coverage`.

Identifiers are the real pass and wave names, never invented labels. The `file coverage` row is rendered from the
round's `_coverage` (`node -p` the result JSON; `status`, `gate`, one-line suffix): `complete` → `completed`;
`partial` → `uncovered` with the suffix as its reason. Copy the suffix, never paraphrase it: it names the files.
