<!-- population: not-store-derived — a write-up of CI runs, plan hashes and local reproduction attempts; no audit-store figure is claimed -->

# Unexplained CI-only failure: the "UNMANIFESTED orphan" subtest, shard 4 (2026-12-06)

**Status: writer FOUND and reproduced on 2026-12-31; see the last section.** The sections before it are kept as written at the time ("not reproduced").
Debt-ledger topic `a64c1d9e0b7f` stays open until the fix is on main.

## What failed

- Test: `tests/sync-prior-upstream-rewritten.test.mjs:356`, suite "storyline's case: the f3b37321-era rewritten render is updated, not refused", subtest
  "an UNMANIFESTED orphan holding the earlier rendered version is proved ours by content (the real scan and resolver)".
- Run `47635264418` at `f4d871e5` (merge `8958c1e6` into main `33415615`), CI plan **`21820a0d3bd5`**, the test in **shard 4**. Failed identically when the failed job was re-run.
- Symptom: the sync exits 1 with `ABORT 1 unowned collision(s)` on `.claude/skills/fleet/references/chip-preamble.md` ("no banner and differs from source").
  The three sibling subtests of the same suite, which use the same prior-upstream resolver on the manifested path, passed in that run.
- On main the test sat in shard 1; the PR's new test files moved it to shard 4.

## What was tried (all green)

- Run `47645915216` at `cf0bd2e4`, plan **`0445eabd29e3`** (main had moved: #623, #624): the test ran in **shard 2**, `ok 5` twice. Different plan, different shard: it proves nothing about the failure.
- The exact merge commit, on Windows and in `node:22` Linux (Docker): alone, three times in a row, six in parallel, with the 36 sync/hook/prepush files of its shard, and as the **full plan-`21820a0d3bd5` shard 4**
  (`run-tests.mjs --shard 4/4`, 347 files, same order, `CI=true`, container-local filesystem). The other failures in that run were environmental (no git remote, no Chromium, a worktree `zod` import, git env) and none was in this test.

## Recurrence (2026-12-06, #625)

The same subtest failed again on #625's CI (run `47653389910`, shard 2, yet another plan), and this time the instrument spoke:
`prior-upstream history: {"logCalls":0,"batchCalls":0,"blobsRead":0,...}`. `logCalls: 0` means `git log` never ran, so `blobsOf` returned null before logging, or `matches` was never asked.
That leaves: `historyIsComplete()` false (`git rev-parse --is-shallow-repository` errored or said `true`), an empty disk hash (`consumerHashState` not `present`), or the oracle never consulted (`expected` null: the render threw).
The stats now separate these, PER COLLIDING PATH (printed on its `collide` line): `asked` (0 or absent = never consulted), `nullWhy` (`no-disk-hash` | `history-incomplete` | `log-failed` | `blob-load-failed` | `blob-unanswered`) and `hashState` (the consumer file's hash state), plus the run-wide `shallowProbe` (status, stdout, error code, and a CLASS of the stderr - `dubious-ownership`, `not-a-git-repository`, `permission-denied`, `other`, `none` - never its text, which can carry a checkout path) on the aggregate line.
Reading the code for (3): `sanitizeGitEnv` only deletes git-local `GIT_*` variables (it keeps `HOME`/`GIT_CONFIG_*`), and falls back to the static baseline if its own `rev-parse --local-env-vars` fails, so it cannot by itself make the probe fail; a dubious-ownership refusal would show as `shallowProbe.stderrKind`. The third branch is the one nothing in the code rules out: the orphan scan reads the source with `readSourceOrNull(srcRel)` from the WORKING TREE, so a sibling test that rewrites `skills/` or `.claude/skills/` in this checkout at that instant leaves `sourceText` null, `expected` null, and the oracle is never asked (no `asked` on its collide line, `logCalls: 0`) - a concurrency cause that moves with the shard plan. Not shown; the per-path `asked` is what separates it.
So the next recurrence names its branch. It is not a shard-4 artifact: it moved shards with the plan, which fits an environment or concurrency cause (a sibling touching the repository's `.git`, or git refusing the source checkout on the runner) better than file co-scheduling.

## Code path

`scripts/sync-to-repos.mjs` orphan scan, then `decideUnmanifested` (`scripts/lib/sync-outbound.mjs`), then `priorUpstream.matches` (`scripts/lib/sync-divergence.mjs`, `createPriorUpstreamResolver`):
last 100 versions of the path from `git log` in the source checkout, a run-wide blob budget (2000), and `null` when the source is shallow. A `null` or `false` with a rendered `expected` yields the collision.
It has not been shown which of the three it was.

## The instrument

The ABORT block of the sync now appends `(prior-upstream history: {logCalls, blobsRead, exhausted, renderFailures, slotIncomparable, ...})` (#622, `cf0bd2e4`).
`exhausted: true` is the blob budget, `renderFailures > 0` a render that threw, and all-zero counts with a negative answer an honest "no earlier version matched".

## CI-only suspects (none shown)

1. **`actions/checkout` default fetch-depth versus the history bound.** The workflow uses `fetch-depth: 0` for the suite, and the resolver returns `null` on any shallow source, so a shallow checkout would read as "unknown", not "no".
   But the resolver also reads only the **last 100 versions of the path** in the history reachable from the checked-out ref (the merge ref in CI), so a merge-ref history that differs in shape from a full local clone could push the f3b37321-era version out of the window.
   The suite's history-dependent DIAGNOSTIC ("f3b37321 is among the last 100 versions of the path") passed in the failing run, which argues against this, but it checks the repository history, not the exact git invocation the sync made.
2. git version or git configuration on the runner.
3. Timing or co-scheduling under that shard plan.

## Recurrences and the second instrument (2026-12-13, #653)

The subtest failed twice on #653 (heads `ec3b5267`, `596bb0fd`, run `49097951374` shard 3, plan `d3c8aa7808a8`) with `nullWhy: history-incomplete`,
`logCalls: 0`, `shallowProbe {status 0, stdout "true"}`: the probe itself succeeded and said shallow, while subtest 2 of the same suite, seconds earlier,
needed complete history and passed. Two `node:22` container runs of that shard (git trace2 on every process, a 10 ms watcher on the checkout's
`.git/shallow`, once with GitHub as origin on the PR merge ref) never produced the file. The writer is unknown. `shallowProbe.shallowFile`
(oids, mtime, age) and the test's `a64c1d9e0b7f shallow diagnostics` block now record it: read the commit subject first.

## The writer: Playwright (2026-12-31, PR 778)

It recurred (run `52960531900`, shard 4) and `shallowProbe.shallowFile` held one oid, `8046ff93`: main's tip, which is the PR's **base commit**. The file was 43 ms old.

**Writer found.** In a GitHub pull-request job (`GITHUB_ACTIONS` set, base sha read from `GITHUB_EVENT_PATH`) Playwright's test runner collects commit information and runs, in its
working directory, `git fetch origin <PR base sha> --depth=1 --no-tags ...` (`gitDiff` in `playwright/lib/runner/index.js`, version 1.62.1). A depth fetch writes `.git/shallow`.
`tests/ux-lock-run.test.mjs` has cases that start the real Playwright with the repository as working directory. When one overlapped the storyline suite, that suite's
resolver read "shallow" and correctly answered "unknown".

This accounts for the earlier evidence: it moved with the shard plan (both files must share a shard and overlap), and the container runs had no GitHub pull-request variables, so
Playwright never fetched. The runs of #625 and #653 were pull-request runs too, but recorded no oid, so for them this is the likely cause, not a measured one.

Reproduced in a disposable full clone of the PR merge, with `GITHUB_ACTIONS=true` and an event file naming that base:

| Run | Result |
|---|---|
| `tests/ux-lock-run.test.mjs` alone, without the GitHub variables | clone stays complete |
| the same, with them | all pass, and `.git/shallow` holds `8046ff93` |
| together with this suite, before the fix | the orphan subtest fails, `nullWhy: history-incomplete` (subtest 2 failed as well) |
| the same, after the fix | all pass, clone stays complete |

**Fix, first step (PR 778, on main)**: that test file started the CLI without `GITHUB_ACTIONS`, so Playwright did not fetch. The product rule that a shallow source
answers "unknown" is unchanged, and this suite was not isolated: the cause is gone.

**Fix in the product (2026-12-31)**: `scripts/lib/playwright-runner.mjs` still passed the CI variables on, so `/ux-lock` in a consumer's own pull-request job made that checkout shallow
for the steps after it. When the event payload has a `pull_request.base.sha`, it now points `GITHUB_EVENT_PATH` at a temporary copy of the payload without that one field. `GITHUB_ACTIONS` and
the rest of the event stay visible to the consumer's config and specs. The test-only workaround is gone; `tests/ux-lock-run.test.mjs` holds a control in which Playwright run directly does make a throwaway checkout shallow, and the same
job run through `ux-lock-run`, which must not.

**Ruled out**: the per-run test temp folder added in PR 778. The fault predates it, and the reproduction ran `node --test` directly, without `run-tests.mjs`.

**Cost of the fix**: in a pull-request job, specs and config run by `/ux-lock` see no `pull_request.base.sha` in the event (`GITHUB_BASE_REF` still names the base branch).

**Not covered**: Playwright started outside `runPlaywrightJson` (a consumer's own `npx playwright test` step) still fetches, unless its config sets `captureGitInfo: { diff: false }`.
