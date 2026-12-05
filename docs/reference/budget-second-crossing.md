# Second-crossing rule for size ceilings

**The standard (Louis, 2026-12-05), for every repo that takes these skills:**

> "when we raise a cap there is a genuine credible software development engineering logic that is best in class and
> we don't just raise to get some code done, if that happens we need to fix structurally first"

Every raise of a size ceiling says why, in engineering terms. A raise made only to get code in is fixed structurally
instead. The gate below enforces the case that cannot be seen one PR at a time: **a ceiling raised a second time within
30 days**. In one consumer, a shared frontend folder went 16k → 17k → 18k → 19k lines in a month, and its script
library went 13k → 14k → 15k. Both were grab-bags that new single-purpose code defaulted into. Each raise looked routine,
and the pattern only showed across raises.

Tool: `scripts/budget-crossing-gate.mjs` (synced to consumers as `scripts/.claude-skills/budget-crossing-gate.mjs`).
Library: `scripts/lib/budget-crossing/`. Plan and audit trail: [`budget-second-crossing.md`](../plans/budget-second-crossing.md).

## The policy file

`.audit-loop/budget-crossings.json` belongs to each repo. No sync list names it. It declares which baselines hold ceilings:

```json
{
  "windowDays": 30,
  "nearCeilingPct": 90,
  "timeLimitMs": 30000,
  "budgets": [
    { "id": "domains", "file": "budgets/<domains>.json", "ceilings": "/budgets",
      "unit": "lines", "members": { "kind": "globs", "globs": { "shared": ["src/shared/**"] } } },
    { "id": "file-size", "file": ".file-size-baseline.json", "ceilings": "/files", "unit": "lines",
      "members": { "kind": "path" } }
  ]
}
```

- `ceilings` is a JSON pointer to a `{key: number}` map. A **raise** is a key whose value went up, or a key that
  appeared.
- `members` says which files a key holds. `path` means the key is a file. `globs` gives the patterns per key.
  A census and a split need members.
- `unit` is `lines`, counted as `split('\n')` (`file-size-ratchet.mjs`; a file ending in a newline counts one more than
  `wc -l`), `newlines`, counting `\n` bytes exactly as `wc -l` does (for ceilings measured that way; added 2026-12-05
  after wine-cellar-app measured the one-per-file difference), or `chars`, counted after CRLF → LF
  (`skill-size-ratchet.mjs`). Use the unit your ceilings were measured in.
- Evidence names a key as `<budget-id>/<key>`. A bare `<key>` is accepted only when one budget has it.
- **Which policy applies.** The policy is the one at the **destination** (`--base`), so a PR cannot loosen the rule it
  is judged by. Deleting the file in a PR changes nothing for that PR. Two exceptions:
  - **Adopting PR.** If the base has no policy and the head does, the head's applies.
  - **New split keys.** A key the base policy does not know takes its globs from the head, so a split can declare its new
    domain in the same PR.

## Adopted elsewhere: a repo whose own gate enforces the rule

A repo that already enforces the second-crossing rule with its own gate declares it instead of declaring budgets:

```json
{ "adoptedElsewhere": { "name": "check-budget-raise-reasons", "by": "npm run budgets:check",
  "reason": "first-match domain budgets; relocations verified token by token" } }
```

- **`by`** is a repo-relative path (a committed regular file; a symlink is refused) or exactly `npm run <script>` (the
  head's `package.json` defines it, non-empty). Anything else is an invalid policy. A file holds either `budgets` or
  `adoptedElsewhere`, never both.
- The gate checks that the named thing **exists in what the merge lands**, prints `ADOPTED ELSEWHERE: <name> (<by>) … this gate
  measured nothing` and exits **4**. It does not run that gate; existence is all it proves. If the named thing is
  missing, it prints `UNMEASURED — BROKEN DECLARATION: …` and exits **2**, which stops a ship like any unmeasured run.
- Transitions: base budgets always win (a PR cannot swap its own measurement for a declaration). A base declaration
  gives way to a head declaration (a renamed gate updates `by` in the same PR) or to head budgets (adopting this gate
  tightens). A head that deletes the declaration still gets the base's, verified the same way, with a note. An invalid
  head policy is exit 2.

## How "within 30 days" is derived

Dates come from **git history, never the clock**.

- **History** is the first-parent log of the baseline on the destination tip. Each commit that raises a key is a raise
  event, dated by its committer date. On a squash-merged main, that is the landing time. Reading it costs two
  subprocesses per baseline (`git log --raw`, then one `git cat-file --batch`).
- **What the PR raises** is the baseline diff from merge-base(base, head) to head. **`--head` is the change's own head**: in CI,
  `pull_request.head.sha`, never the merge commit. A merge commit against a base older than its first parent would carry
  main's later raises into this change (wine-cellar-app's own checker blamed a docs-only PR that way, 2026-12-05);
  `tests/budget-crossing-evaluate.test.mjs` pins both the shape and the workflows. `--base` need not be an ancestor of
  the head, so a raise that landed after the branch was cut is in the walk.
- **The evaluation date** is the later of the head commit's committer date and the destination tip's, capped at the
  present (a future-dated commit cannot stretch the gap), so a re-run gives the same answer once that date has passed.
- **A raise** is a key above its merge-base value (or new) **and** above the destination's value: re-raising to a value
  main already reached adds nothing to the merge, so main's raise is history, not this change's. A gap below zero counts as inside the window, and day 30 itself is outside. `--as-of` overrides it.
- **A shallow clone is `unmeasured` (exit 2), never a pass.** In CI that means `fetch-depth: 0`. A repo whose CI fetches
  the base at depth 1 must deepen it before adopting the gate.
- **A renamed key** inherits its history when its members are exactly the renamed members of a key that disappeared.

## What makes a second crossing acceptable

**Evidence** is every commit message from the merge-base to the head, plus the PR body when one is given (`--pr`,
`--text-file`). A body that cannot be read only removes evidence.

| Verdict | Meaning | Exit | Fleet finding |
|---|---|---|---|
| `first` | no raise of the key in the window | 0 | info |
| `move` | **net-neutral move**: the key's growth in this diff is covered by files of the same kind, outside it, that shrank by at least as much | 0 | info |
| `census` | a `Budget-census:` block that matches the head exactly | 0 | info |
| `split` | a file moved out of the key into a new, budgeted key | 0 | info |
| `override` | the owner's line, `Budgets-override: <key> second crossing: <reason>` | 0 | warn, printed verbatim |
| `refused` | none of the above | 1 | block |
| `unmeasured` | shallow clone, unreadable revision or baseline, invalid policy, broken declaration, census with no member rule, time limit | 2 | block |

Run outcomes that judge no key: **NOT ADOPTED** (no policy) is exit **3** (2 with `--require-config`), a fleet info
finding; **ADOPTED ELSEWHERE** is exit **4** (also with `--require-config`), a fleet info finding. Only exit 0 is a
measured pass. A wrapper under `set -e` captures the code before acting on it:
`s=0; node … || s=$?; case $s in 0|3|4) ;; *) exit $s ;; esac`. `--report` uses the same codes.

- **Move (Louis, 2026-12-05).** The move check compares file sizes only. No commit message is read. Destination +100
  with source −100 passes. Destination +100 with source −60 hides new code and is refused. One shrink pays for one
  raise. Stated limit: the check measures size, not content, so an unrelated deletion of the same kind of code in the
  same diff also covers a raise. The standard is "net-neutral or better", and that is what the check measures.
  **Measured instance (wine-cellar-app, 2026-12-05, upstream issue 7525049e):** a trial at the head of its PR #1633
  read `MOVE domains/app-shell (2000 -> 3000)`, netting +998 lines against unrelated shrinkage (a shared module −325, a
  test file in another domain −240, …), while that repo's token-by-token relocation check found 54 new lines of
  behaviour inside the move. Content-attributed moves are an open follow-up for Louis to rule on:
  [plan](../plans/budget-crossing-adopted-elsewhere.md) §8.
- **Census.** Generate it with `--census <budget-id>/<key>`, then fill in each `purpose: ?`:
  `- <path> | <size> | importers: <n> | unresolved: <m> | purpose: <text>`. Every member, its size, its importer count
  and its own unresolved relative imports are recomputed at the head. Importers are a **static, scoped** count: relative
  ESM `import`/`export … from` and string-literal `import()`, read from JS and TypeScript files. Only `.mjs`/`.js`
  members get a count. CommonJS `require()` is not read, so a `.cjs` member, like any other file, reads
  `importers: unmeasured`.
- **Split.** `git diff -M` must show a rename from a path in the key's base globs to a path in a new key's globs (and
  outside the old key's). The new key needs a ceiling in the head baseline, and no file may sit in both keys.
- **The override works on trust.** Every session uses the same GitHub login, so nothing can prove who wrote the line.
  It is Louis's line, and **agents never write it**. Every surface prints it as a *declared* override, so the human who
  approves the landing sees it.

## Where it runs

| Surface | `--base` → `--head` | Evidence | Effect |
|---|---|---|---|
| `/ship-checked` | fetched destination tip → `HEAD`, after the last commit | commits + drafted PR body (`--text-file`) | exit 1 or 2 stops the ship; 3 and 4 go on the card |
| `/audit-code` | fetched destination tip → `HEAD` | commits + PR body if one exists | `refused`/`unmeasured` is a HIGH `[BudgetCrossing]` finding |
| `/plan` | `--report --near-ceiling --paths <targets>` | none | ⚠ lines steering new single-purpose modules into a feature folder |
| `fleet ready` / `land` | fleet's `baseOid` → each session or train source | commits + PR body | a `.fleet.json` check (below) |
| `ship-train` | the pinned destination tip → each PR head | commits + PR body | refuses `budget-second-crossing` / `budget-crossing-unmeasured` |
| CES CI (`static-gates.yml`) | PR `base.sha` → `head.sha` | commits + PR body (`--pr`) | PR events only |

The `.fleet.json` entry:

```json
{ "name": "budget-second-crossing", "script": "scripts/.claude-skills/budget-crossing-gate.mjs",
  "args": ["--format", "fleet-check", "--require-config"], "runIn": ["ready", "land"], "severity": "block" }
```

In this repo the script path is `scripts/budget-crossing-gate.mjs`.

## Adopting it in a consumer

1. Write `.audit-loop/budget-crossings.json` for your baselines. That PR is the adopting PR, judged by its own policy.
2. Make every CI job that runs the gate fetch full history (`fetch-depth: 0`).
3. Add the `.fleet.json` check above if the repo lands through `/fleet`.
4. A repo-local raise check, such as one that verifies relocations token by token, can keep running beside this one.
   This gate adds the 30-day rule and nothing that check would have to re-implement.
