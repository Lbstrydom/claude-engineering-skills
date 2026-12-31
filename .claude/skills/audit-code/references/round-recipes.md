---
summary: Steps 1-2 commands.
---

# Round recipes — Step 1 and Step 2 detail

Step 1–2 commands and why they are shaped the way they are.

## Status cards (every step)

Kickoff: `/audit-code — Starting | Plan: <path> | Max 6 rounds | SID: $SID`. Then a status card after every phase
(compact format); never dump raw JSON; show every fix with file + line reference; batch all user decisions into one
prompt; show pass timings from stderr. Cost: `cost ≈ (input × 2.5 + output × 10) / 1M`. `AUDIT_DB_URL` (optional)
enables cloud learning.

## Unrelated changes in the tree

When the folder holds uncommitted paths that are not this work and the plan names its files, pass round 1
`--files "a,b"` with those files (it then ignores `--scope`). Without it every uncommitted path is audited, and the
round cannot converge on findings about files the plan never named.

## Dirty-aware base — the over-capture it prevents

**Dirty-aware base (default) + the `--base` override (read this before clustered/resumed audits).**
With no `--base`, `openai-audit.mjs` resolves the diff base by the working
tree's state: **dirty → `HEAD`** (audit only your *uncommitted* work) /
**clean → `HEAD~1`** (audit your last commit). This prevents the over-capture
failure where an **already-shipped + already-audited** prior commit gets
re-pulled into scope and floods the audit with out-of-scope findings (observed
in ai-organiser: 33/34 findings were a previous audited cluster). The resolved
base is logged as `[scope] base resolved to <ref> …`.

⚠ **When the prior commit was already audited but you have BOTH committed and
uncommitted work** (e.g. resuming a clustered build where Cluster A/B is
committed and Cluster C is in-flight), pass `--base` explicitly to scope to
exactly the new work — e.g. `--base <clusterStartRef>` or `--base HEAD` — and
likewise scope the Gemini gate's `--diff` to the same range. Never rely on the
default to separate audited-from-unaudited across a commit boundary.

## Why `git diff --output`, not a shell redirect

`--output` makes git write the patch bytes itself. A PowerShell `>` re-encodes
them (UTF-16 on 5.1, CRLF on 7.x); the parser now tolerates both, but git's own
bytes are what the annotations were built for.

## The untracked-file append — `|| true` and the stderr log

The trailing `|| true` is required — `git diff --no-index` always exits 1 when the
compared files differ (expected on every invocation here, since one side is
always `/dev/null`), and `xargs` propagates that as its own nonzero exit even
on full success. But `2>/dev/null` used to throw away genuine `git ls-files`/
`xargs`/`git diff` failures alongside that expected exit, leaving no way to
tell "normal" from "broken" apart. Redirecting stderr to a file instead makes
real failures observable: `git diff --no-index` writes nothing to stderr for
the expected differ-from-`/dev/null` case, so any content in
`.audit/$SID-untracked-diff-stderr.log` is a genuine error — check it before
trusting the diff patch.

## R2+ scope is always the diff

**R2+'s scope is always the diff, not Round 1's `--scope` flag** — `--files`
is set on every R2+ invocation, and `openai-audit.mjs` ignores `--scope`
whenever `--files` is explicitly provided. This is deliberate, not a
propagation gap to close: Round 1's `--scope diff|plan|full` chooses what to
*discover*; once you're fixing specific findings, `$CHANGED`/`$FILES`
self-corrects to whatever you actually touched, which is the right R2+ scope
regardless of how broad Round 1 was. Do not add `--scope "$SCOPE"` here
expecting it to widen R2+ back to Round 1's scope — it would be silently
ignored by the same `--files` precedence rule.

## Requirements rubric (automatic)

When `.requirements/ledger.json` exists, every code-audit pass is given a
`<requirements_rubric>` block — the repo's de-facto invariants (security /
safety / correctness / behavioural / persistence) the diff must not
violate. It is assembled by `getRequirementsContext` and injected through
the shared prompt builder. A code audit WITH a plan is told the plan outranks the rules (a
behaviour the plan states makes a rule out of date: no finding for it) and gets `active` rules plus the
`inferred-only` rules of the files the change names; `--planless`, plan audits and brainstorm keep the
older wording and `active` rules only. A rule is shown only when each file it was read from still has the content hash
recorded in the ledger, compared with that file at the branch's fork point from `origin/<default>`. In-scope
rules are ranked (changed file named exactly, then a glob, then a file the change imports), taken one per governing
file in turn, and shown whole until the 12,000-token budget is spent; none is cut.
A `[requirements] ... [N omitted — budget]` stderr line, an
"N in-scope rule(s) not shown" line in the block, and `_requirementsRubric`
(`inScope`, `shown`, `omitted` as a count) on the round mean the reviewer did
not get every rule; the index of other rules (a count per kind, never rule text) is then left out. No flag needed —
ledger absent → audit is unaffected. "N in-scope rule(s) hidden" (block and stderr; `staleCount`, `noHashCount`,
`unverifiedCount` on the round) means rules were left out because their files changed since they were read, were never
hashed, or could not be compared; the fix is `node scripts/requirements.mjs extract --files <…>` then
`reconcile` for those files. `[N uncovered]` marks target files with no rules at all.
See `docs/plans/requirements-layer.md`.

## Path rules (automatic)

When the repo has `.claude/rules/*.md`, the audit appends the rule files whose `paths:` match the files in scope (the
audit's own change list, else the plan-referenced files) to the rubric as `<path_rules>` (12,000 characters, whole files
only). A rule file changed in the audit is left out and reviewed as code. `[path-rules] PARTIAL` (over budget) or
`UNMEASURED` (a rule unreadable, invalid, a symlink or unredactable) on stderr, and `_pathRules` on the round, mean the
reviewer did not receive every applicable rule. `AUDIT_PATH_RULES=0` turns it off.

## Round 2+ diff

Run in the same shell call as Step 2's `BASE=` line. Never `git diff --quiet` (it ignores untracked files). Use
`--output`, never a PowerShell `>`. The untracked append is POSIX shell only (Git Bash on Windows), even on a
Windows/Copilot host:

```bash
git diff --no-textconv --output=.audit/$SID-diff.patch "$BASE" -- .
git ls-files --others --exclude-standard -z | xargs -0 -r -I{} git diff --no-index --no-color -- /dev/null "{}" >> .audit/$SID-diff.patch 2>.audit/$SID-untracked-diff-stderr.log || true
cat .audit/$SID-untracked-diff-stderr.log   # non-empty = a real failure occurred, not the expected exit
```

**A non-empty stderr log is a genuine failure — check it before trusting the patch.**

## Round 2+ variables

Set these in the same shell call as Step 2's R2+ command. CHANGED = the exact files you edited this round,
comma-separated, no globs: the CLI splits on commas, so a pattern reaches it literally.

```bash
CHANGED="scripts/openai-audit.mjs,tests/audit-skill-shell-recipes.test.mjs"
FILES="$CHANGED"                            # + any dependent you also want in scope
PASSES="sustainability"                     # e.g. sustainability,backend — per r2-plus-mode.md
```

## Step labels

Choosing the scope and building the diff patch are read-only/idempotent (restart the patch from its first command).
Each `openai-audit.mjs` run (Round 1 and Round 2+) is **side-effecting**: after a compaction, never re-run or skip on inference; if this session's own output does not show it completed, stop and report. R2+ mode changes the prompt rubric and enables ledger-driven
suppression; flag contract, pass selection and tool pre-pass: `r2-plus-mode.md`. A results card per round:
`ROUND N AUDIT — <verdict> | H:x M:y L:z | Deduped: d | Cost: ~$… | Top: [H1] …`.

GPT does not know what is new versus pre-existing — it flags everything in scope, so choose the scope deliberately:
`diff` after implementing a phase, `plan` for a large refactor, `full` is slowest and catches cross-cutting issues.

Until 2026-09-06 a requested `--scope full` ran as a diff audit and reported a clean result over a fraction of what was
asked.

Automatic waves need no flag: the requirements rubric and path rules (`.requirements/ledger.json` →
`<requirements_rubric>`, matching `.claude/rules/*.md` → `<path_rules>`) and the duplication wave (Wave 5). Act on any `[stale]` or `[path-rules]` line. A `[Duplication]`
finding that is intentional, a pragma not honoured, or turning the wave off: `duplication-wave.md`; an intentional
duplicate takes a `@duplicate-justification` pragma above the declaration.
