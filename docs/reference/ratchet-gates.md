# Drift-only ratchet gates — the stdout drain and the two size ratchets

**What it is**: the measurements and fine print behind three gates AGENTS.md states
as one-paragraph rules, all built in `scripts/knip-gate.mjs`'s shape (a committed
baseline, a non-zero exit only for drift, shrinks fail too):

| Gate | Rule in one line | Enforcer | Baseline |
|---|---|---|---|
| `npm run stdout:flush:gate` | an exit that stdout can reach must drain first (`await finishAndExit(code)`) | [`scripts/check-stdout-flush.mjs`](../../scripts/check-stdout-flush.mjs) | `.stdout-flush-baseline.json` |
| `npm run size:ratchet:gate` | oversized `scripts/**` files may not grow | [`scripts/file-size-ratchet.mjs`](../../scripts/file-size-ratchet.mjs) | `.file-size-baseline.json` |
| `npm run skills:size:gate` | skill markdown may not grow | [`scripts/skill-size-ratchet.mjs`](../../scripts/skill-size-ratchet.mjs) | `.skill-size-baseline.json` |

**When you need it**: adding a CLI exit after a stdout write, re-baselining either
gate, or deciding whether a flagged site is a real finding.

**Why it lives here**: AGENTS.md is loaded every session and enforced at 92,000
characters (`npm run context:check`); depth belongs in `docs/` behind a short
stub. The passages below were relocated from AGENTS.md on 2026-10-03 **verbatim
apart from link paths** — nothing was lost. The authoritative detail also lives
in each enforcer's `@fileoverview` header and in
[stdout-flush-drain-gate.md](../plans/stdout-flush-drain-gate.md).

---

## An exit that stdout can reach must drain first

On Windows a piped `process.stdout` is asynchronous — `npm run x`, `x | tee` and
every CI capture are pipes — so `process.exit()` **discards whatever has not
flushed**. Use **`await finishAndExit(code)`**
([cli-io.mjs](../../scripts/lib/cli-io.mjs)) after writing to stdout. In a
**synchronous** function it cannot be awaited: hand the decision to the async
caller, and never fire `void finishAndExit(code)` and fall through — that returns
immediately and the exit still truncates.

`npm run stdout:flush:gate` ratchets the population drift-only (growth AND
unrecorded shrink fail); `--report` for the triaged census, **221 sites at
2026-09-04, 108 carrying a JSON envelope a caller parses** — where a truncation
is a parse error blamed on the wrong thing, not merely a lost tail.

**Deliberate non-findings**: a `stderr` write before an exit, and the
`--selfcheck-relocation` smoke contract's exact two-statement body.

Plan: [stdout-flush-drain-gate.md](../plans/stdout-flush-drain-gate.md).

## A spawned process is hidden by default

On Windows a child of a console-less (detached) process opens a visible console
window unless the spawn passes `windowsHide`. `scripts/lib/child-process.mjs`
passes it by default. `tests/hidden-spawns.test.mjs` (in `npm test`; report with
`npm run spawn:hidden:gate`) ratchets `.hidden-spawn-baseline.json`. A new direct use of child_process fails the gate,
and so does an unrecorded shrink. A standalone hook passes `windowsHide: true` itself.

## Oversized files may not grow

`npm run size:ratchet:gate` ratchets every `scripts/**` file already over 1000
lines against `.file-size-baseline.json`, drift-only in knip-gate's shape. **A
shrink fails too** — asking you to re-baseline — because a baseline pinned at the
historical high-water mark lets a file grow back unchallenged.

**The measurement that motivated it.** Over the 60 days to 2026-09-04, two
decompositions removed 3,652 lines and were outpaced by 4,551 lines of unmanaged
growth across 11 other files.

## Test helpers may not be re-copied

`tests/test-helper-dup-ratchet.test.mjs` (in `npm test`, no separate CLI) fails when a `tests/**` file declares a
top-level `const` whose syntax tree equals that of a helper exported from the consolidated section of
`tests/helpers/fixtures.mjs`, **under any local name**. Drift-only against `.test-helper-dup-baseline.json`
(`file:name` entries; an entry whose copy is gone fails too). Baseline is empty: 58 copies across 72 files were
consolidated on 2026-12-13, taking `arch:drift` from 211. A genuine variant is kept under its own name, never
merged. Positive control: a renamed copy is flagged; negative control: a body that differs is not.
Plan: [test-helper-consolidation.md](../plans/test-helper-consolidation.md).

## Skill markdown may not grow

`npm run skills:size:gate` ratchets the size, in **characters** of the LF-canonical
text, of every `*.md` under `skills/` plus the canonical
`docs/audit/shared-references/`, against `.skill-size-baseline.json`. It shares its
decision core with the file-size ratchet ([size-ratchet.mjs](../../scripts/lib/size-ratchet.mjs)).
The generated copies of the shared references (`findSyncTargets()`'s targets) and
`.claude/skills/**` are never governed, and a symbolic link anywhere in a governed
tree fails the run.

**The hard ceiling is the limit itself.** 12,000 chars is the documented ≤3K-token
SKILL.md target at 4 chars/token. A file at or over it is baselined and may not grow
(beyond a 200-char tolerance); a file under it is not baselined, so crossing it reads
`NEW>LIMIT`.

**`skills/<name>/SKILL.md` has a hard cap** (2026-12-14): at or over the limit it fails
as `OVER-CAP` whatever the baseline says, a baseline naming one is invalid, and no
tolerance applies. A context compaction re-attaches only the first 5,000 tokens of a
skill, so only a file that fits entirely keeps its later gates (characters are a
proxy: 12,000 stays inside 5,000 tokens down to 2.4 characters per token)
([plan](../plans/skill-spine-restructure.md) D2). Other files keep the ratchet.

**The measurement that motivated it** (2026-10-14, `wc -c` at 8561d31f): 13 of 17
SKILL.md files over 12,000 chars (`ship` 69,993; `persona-test` 59,449; `audit-code`
57,024; `cycle` 47,804; `click-test` 45,355), `skills/fleet/references/coordination.md`
27,911 after growing twice that day. The SKILL.md ≤3K-token target had been prose
nothing enforced.

**Remedy for a failure:** move detail into `references/<topic>.md` (progressive
disclosure, [skill-reference-format.md](skill-reference-format.md)); do not raise the
baseline. After a trim, lock it in with
`npm run skills:size:gate -- --update-baseline` (ratchets down only).

Plan: [skill-markdown-size-ratchet.md](../plans/skill-markdown-size-ratchet.md).

## Skill description total

`check-skill-descriptions.mjs` (in `skills:check`) ratchets the characters of all skill descriptions, which every session loads, against `.skill-description-budget.json` (tolerance 100). Growth fails; so does an unrecorded shrink (`--update-baseline` lowers only). Measured at introduction: 14,586 chars over 18 skills.
