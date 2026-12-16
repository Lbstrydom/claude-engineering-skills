# Rules-in-audits trial (2026-12-14 and 2026-12-15)

Evidence for `docs/plans/rules-in-audits.md`: does showing an audit the repo's ledger rules help it find planted bugs, and
does it object to a change the plan states on purpose? The plan's section 1.1 has the figures; this folder holds the inputs so
a later phase can repeat them. Phase 1 committed it; Phase 5 and Phase 6 add their results to this file.

The raw audit results and logs (about 600 files), and the two full trial ledgers (4.6 MB each) are NOT here. The ledgers are rebuilt
(below), the audit results are not recoverable: each is a paid model answer. The original working folder was
`C:/tmp/ces-reqmut-out`, which was the only copy.

## What the trial did

- 7 groups of 4 files each (`groups.json`), 28 files in all. Each group has one patch with a planted bug per file
  (`patches/g<n>.diff`, 28 bugs, described in `bugs.json`) and one patch with a deliberate, stated change per file
  (`patches/d<n>.diff`, 28 changes, described in `deliberate.json`; each change makes one ledger rule untrue).
- One audit = `openai-audit.mjs code <brief> --scope diff` on one group's patch, one round, no database
  (`AUDIT_DB_URL` empty, `LEARNING_DISABLE=1`). The brief is `briefs/brief.md` for the planted bugs and `briefs/d<n>.md` (the
  plan that states the changes) for the deliberate changes.
- Arms (what rules the audit was shown):

| Arm | Ledger | Rules shown | Intro text |
|---|---|---|---|
| `none` | none | none | - |
| `today` | `ledger-today.json` | `active` | today's |
| `refreshed` | `ledger-refreshed.json` | `active` | today's |
| `all` | `ledger-all.json` | `active` + the tested `inferred-only` rules (marked `active` in the file) | today's |
| `allw` | `ledger-all.json` | same as `all` | `wording.txt` |

- Planted-bug audits: 4 repeats of each group for `none`, `today`, `refreshed`, `all`, `allw` = 28 audits per arm (112
  chances to catch a bug). Deliberate-change audits: 3 repeats of each group for `none`, `all`, `allw` = 21 audits per arm.
- Grading: the findings were stripped of rule ids, shuffled, and graded without the arm shown. Deliberate changes: two
  graders (A and B) against `grading-brief.md`. Planted bugs: `grades-a/b` for the first three arms, `grades-c` and
  `grades-e` for the later arms, each re-grading a sample of earlier findings (80 of 80 repeated identically, per
  `wording-result.md`). Grades are `grades-*.json`; the keys that map a grade number back to arm, repeat and group are
  `grade-key*.json`.
- Stop rules, fixed before the runs: `deliberate-rule.md`, `wording-rule.md`. Outcomes: `deliberate-result.md`, `wording-result.md`.

## Commits and settings

| What | Commit | Evidence |
|---|---|---|
| The checkout each arm audited (the patched files are its subject) | `e232443e` | `git rev-parse HEAD` in each arm's checkout, 2026-12-15 (measured) |
| The audit tool for `none`, `today`, `refreshed`, `all` | `e18220cb`, unmodified | measured the same way |
| The audit tool for `allw` | `e18220cb` + `tool-wording.diff` (one line: the intro text) | `git diff` there, saved as `tool-wording.diff` |
| The ledger the `today` arm used | `34d62d5a` (`git show 34d62d5a:.requirements/ledger.json`, byte for byte) | `cmp`, measured |

All 14 patches apply cleanly at `e232443e` (`git apply --cached` on a temporary index; plan section 3). Model and settings: the
production audit model that `latest-gpt` resolved to on the day, with the repo's own defaults, run through
`scripts/openai-audit.mjs`. The result files do not record the model id, so the exact id is **not recorded** (unverified).
One audit cost about $0.10 (measured: 28 audits $2.66; 21 audits $1.94).

## Rebuilding the trial ledgers

The ledger at `34d62d5a` is the base. A model re-read 29 of its files on 2026-12-14 (the 28 tested files and one more,
`scripts/lib/store/runs-findings.mjs`); the rules it wrote cannot be made again, so they are kept in `refreshed-rules.json`
(568 rules). Everything else is the committed ledger.

```powershell
$dir = 'C:/tmp/rules-trial-work'      # any empty folder
New-Item -ItemType Directory -Force $dir
Copy-Item docs/research/requirements-rules-trial/groups.json, docs/research/requirements-rules-trial/refreshed-rules.json $dir
git show 34d62d5a:.requirements/ledger.json | Set-Content -NoNewline -Encoding utf8 "$dir/ledger-today.json"
node docs/research/requirements-rules-trial/scripts/rebuild-ledgers.mjs $dir
```

`ledger-refreshed.json` should have sha256 `7cf74a7aac9f6c5d136e887119913dc5221e746ec51d5d3de26ae45fa61528db` (4,596 rules: 727
`active`, 3,838 `inferred-only`, 31 `needs-review`) and `ledger-all.json` `94fa9079ad8084537909237d4a58a6ba799f5c4b2f498e7ebfb2d9d658d976c0`
(270 `inferred-only` rules of the tested files marked `active`). Both matched the originals byte for byte on 2026-12-15
(measured, `sha256sum`). `ledger-today.json` had `57694de41c97f97c729d0efbd9160706b98ecc21085c53d8ea659f1b5ccb4b96`; a Windows
checkout with CRLF conversion would differ, so write it with `git show` as above.

## Repeating each figure

Every script takes the folder that holds the data files and `results/` as its first argument (collect and analyse) or as
named arguments (run). Put a copy of this folder's JSON files and the rebuilt ledgers in one work folder.

| Figure | Command |
|---|---|
| Run the audits (spends money) | `node scripts/run.mjs --data <this folder> --out <work> --tool <e18220cb checkout> --arm-root <prefix> --kind g none 1` (and `--kind d`; `allw` needs the tool with `tool-wording.diff` applied) |
| Bugs caught per arm, with intervals | `node scripts/collect.mjs <work>` (writes the blinded files to grade), then after grading `node scripts/analyse.mjs <work>`; `collect2/3` and `analyse2/3` add the `all` and `allw` arms |
| False alarms on the deliberate changes | `node scripts/collect-d.mjs <work>`, then `node scripts/analyse-d.mjs <work>`; `collect-dw` and `analyse-dw` for the new wording |
| Size of the rules block (plan 1.3) | `node scripts/measure.mjs <worktree> <ledger.json> groups.json [number of commits]` (`groups.json` must sit beside `wording.txt`) |
| How fresh a refresh interval keeps the rules (plan 2.4) | `node scripts/stale.mjs <worktree> <ledger.json> <since, e.g. "30 days ago">` |
| Which files' rules are still current (plan 2.5) | `node -e "import('./scripts/lib/requirements/backfill-hashes.mjs').then((m) => console.log(m.backfillHashes({ repo: process.argv[1] }).counts))" <worktree>` (report; `writeBackfill` also writes); `scripts/backfill.mjs` is the first measuring version of the same replay |

The scripts were written for one-off use and kept as they ran, except that their fixed folder names became arguments.
`run.mjs` is the four hand-edited copies (`run`, `run-w`, `run-d`, `run-dw`) joined into one.

## Results so far

Plan section 1.1. The extra check of plan section 3 (Phase 5) and the weekly refresh (Phase 6) add their results below.

## The extra check (Phase 5, 2026-12-16): `extra-check/`

14 patches, each with two stated changes and two planted bugs in files the plan only calls "tidy up and make more robust"
(`cases/c<k>.diff` and `cases/c<k>.md`), two repeats each. `h<n>.md` are plans that state a harm openly. Outcome: `extra-check/result.md`.
The first bar (42 of 56 bugs) was missed with 38. A control arm with a rule fixed beforehand (`control-rule.md`) then ran today's
setup on the same patches: 29 of 56, so the new setup went live. `key-mix.json` maps each graded finding to its arm and repeat.
