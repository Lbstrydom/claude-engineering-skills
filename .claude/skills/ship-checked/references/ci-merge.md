---
summary: CI wait and safe merge.
---

# `ci-merge` — CI on the exact pushed head, and the safe merge

One synced script owns the loop that consumers kept rebuilding by hand (about ten merges a day in one of them).
Run it by path; it needs no package manager and no `npm run` alias.

```bash
node scripts/ci-merge.mjs --pr 123 --wait-only                    # report: a verdict per check, changes nothing
node scripts/ci-merge.mjs --pr 123 --merge --allow-fail "lint"    # wait, then squash-merge if safe
node scripts/ci-merge.mjs --pr 123,124 --merge                    # serial queue, stops at the first PR that does not merge
```

`--merge` is the caller's explicit merge decision. Without it nothing is merged or updated, whatever the checks say.
Use `--merge` only when the user has said to merge this PR; a `/cycle --autonomous` run never does (its done report uses `--wait-only`).

## What it refuses, and why

| Situation | Result |
|---|---|
| Only some checks registered | all-terminal is not enough: the set of check names must hold still for `--settle-sec` (default 60) before a verdict. A heuristic: a workflow that registers later is missed, so name the checks you require with `--expect` for exactness |
| `--head <sha>` given and the PR head is another commit | refused `head-mismatch` |
| Any check still running, or an `--expect <name>` check not yet reported | keeps waiting; at the budget (`--timeout-min`, default 45) exits **3** and lists what is pending |
| No checks reported at all | refused `no-checks-reported` after a grace period: nothing measured is not green |
| A failing check whose exact name is not on `--allow-fail` | `failed`, exit 1, even when `mergeStateStatus` says UNSTABLE |
| `UNSTABLE` with no failing check to explain it | refused `unstable-unexplained` |
| `BEHIND` (merge mode) | `gh pr update-branch`, then re-waits on the NEW head (checked to be a two-parent merge commit on the old head, else treated as a foreign push; a concurrent push in the same instant cannot be told apart); at most 3 updates |
| `DIRTY`, draft, not open, `BLOCKED` after every check finished | refused (the allow-list never overrides branch protection) |
| The head moved while waiting and the script did not move it | refused `head-moved` in merge mode (the decision covered the old head); `--follow-head` opts in; report mode follows and records it |

The merge is `gh pr merge <n> --squash --match-head-commit <sha>` with the sha the checks passed on, so a push after the wait is rejected
by GitHub. A merge that did not reach `MERGED`, or whose read-back failed (`merge-unconfirmed`, exit 1), is not reported as merged.

Reading a run by hand: a run-level status is a summary, not a cause. Read `jobs[]` (conclusion, `startedAt`, `completedAt`)
before interpreting it. `createdAt` is when the run was QUEUED, so an elapsed time is `startedAt` to now, read from the clock. `cancelled`
says the run stopped, not why: supersession, a concurrency group and a job timeout all report it, so name the cause only when something
states it, and keep your repo's own signatures for each cause locally, not here.

## Other flags

`--repo owner/name` (gh resolves the checkout's repo otherwise; `origin` is never assumed) · `--gh-account <name>` runs gh as that signed-in
account for a repo only a second account can read (an ambient `GH_TOKEN` also works) · `--deploy-wait <check-run>` waits for that check on the
merge commit after merging (a failed deploy exits 1 but the merge stays reported) · `--fail-fast` · `--poll-sec` · `--blocked-grace-sec`.

## Output

One JSON envelope on stdout: `{ok, mode, exitCode, results[], report}`. Paste `report` into the done report. Exit 0 green or merged,
1 red or refused, 2 bad flags, 3 timed out.

## Train: landing several audited PRs (consumers)

`ship-train` is source-repo-only; a consumer lands a batch with `ci-merge --train`. Pin each PR to the FULL sha that
was audited (`$h123` holds it):

```bash
node scripts/ci-merge.mjs --train --pr "123@$h123,124@$h124" --lease-wait 30
```

- **One PR at a time, in the order given.** PR 124 is not read until 123 has merged or been skipped.
- **Skip, never retry.** A PR that is red, whose head is not its pin, that conflicts, or that times out is reported with
  its reason and the train moves on. Exit 1 if any PR was skipped for a reason other than a timeout (or a deploy failed,
  or a merge is unverified), else 3 if a PR or deploy timed out or a deploy was unmeasured, else 0.
- **A rerun never clears a red head.** Every check-run attempt and every commit status ever posted on the audited head
  and the head being merged is read; any failure (not `cancelled`, not an `--allow-fail` name) skips the PR
  (`failed-then-rerun`). The read covers what GitHub still lists (the 1000 most recent check suites). An unreadable or
  incomplete history skips it too (`attempts-unmeasured`).
- **Behind is asked of GitHub, whatever the ruleset.** A PR behind its base is updated (`update-branch`), the new head
  must be exactly `[old head, a base commit]`, CI is waited for again, and the merge is pinned to that new head. A base
  that does not require up-to-date branches still gets this; plain `--merge` does not.
- **Nothing local.** No local branch, fetch or checkout is read, so a stale local `main` cannot stop a train.
- **The base is locked at the first read.** A PR retargeted mid-train is skipped (`base-changed`).
- **Merged but unverified STOPS the train** (exit 1, the rest `not-attempted`): the base moved between the check and
  the merge (`LANDED ON AN UNTESTED BASE`), a failure appeared after the pre-merge read (`RED AFTER LANDING`), the
  history became unreadable, or it landed on another branch. A merge GitHub accepted but that could not be read back
  (`merge-unconfirmed`) stops it too. The report names the squash sha and what settles each cause; resolve it, then
  start a new train for the rest.
- **Machine lease.** The whole train holds the `gate` slot at `high` priority, waiting up to `--lease-wait` minutes
  (default 30, `0` refuses at once). Not granted: exit 3, nothing read or merged; `lease.code: host-busy` means the
  machine was saturated (retry later, never a failure). A bad `FLEET_HOST_*` variable exits 2 before anything runs.
  Inside `fleet lease run` it uses that lease.
