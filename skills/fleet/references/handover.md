---
summary: Moving to another Claude Code account — handover prepare and receive, the scheduler step, exit codes, follow-ups.
---

# Moving to another Claude Code account (`fleet handover`)

Repos, worktrees, uncommitted files and this registry are on disk, so they carry
over on their own. What stays with the old ACCOUNT is everything under its
config root (`CLAUDE_CONFIG_DIR`, else `~/.claude`):
- the harness memory of EVERY repo (`projects/*/memory`);
- scheduled tasks;
- user settings.

Session transcripts, cross-session messages and task chips cannot move at all.
Put every coordinator session in the same permission mode before posting anything
to it: a host holds a message between sessions whose modes differ.

- **Old account, first:** `fleet handover winddown` (`references/handover-winddown.md`):
  the standard directive per coordinator, measured readiness, the context file, the
  safe-to-archive list. Prepare refuses until the context is complete and
  every claim is parked; `--winddown-waived "<reason>"` overrides it, recorded in
  the handover.
- **Old account:** `fleet handover prepare` is read-only towards every repo, and
  runs from ANY repo with the bundle. It records:
  - a hash manifest of all memory;
  - every live claim (worktree, branch, uncommitted files, ready, waiting-on)
    with a resume prompt; a claim whose work already landed is listed under
    "merged but not released" with its `release` command instead;
  - **unregistered work**, with the same verdicts `status` prints, plus two handover-only measures: gitignored files
    outside `archiveIgnore` count as work (a worktree whose only copy of a journal is ignored is not clean; the main checkout
    is skipped), and a commit a pushed TAG holds (`ls-remote`, verified now) is remote-held. Blocking items
    hold work that exists nowhere else: claim each from INSIDE its worktree,
    push it, or settle it with the user. Prepare exits 3 while any remain;
  - whether each repo's PR state could be read, naming the account needed when not;
  - open directives and trains, scheduled tasks and settings presence;
  - the account identity, by whitelist only: `oauthAccount`'s account id,
    address and organisation id, and the NAMES of MCP servers (never values;
    nothing else in `.claude.json`, which also holds tokens, is read);
  - folder anomalies (case-duplicate or worktree-slug memory dirs, a missing
    `MEMORY.md`).

  It covers the invoking repo, plus every registered consumer when the source
  repo resolves, plus each `--repo`; an unresolved source is a WARNING, never
  a silent narrower scope. Output goes to `<git-common-dir>/fleet/handover/`
  (a `.json` manifest and a `.md` with the coordination prompt).
- **BEFORE YOU RELAUNCH.** Relaunching the app runs every overdue one-off task at
  once, and one such catch-up run once left a production database read-only for
  about 50 minutes. When scheduled tasks are listed, prepare's text and markdown
  open with this step, done in the OLD account: call `list_scheduled_tasks`; for
  every enabled one-off whose `fireAt` has passed and whose `lastRunAt` is absent
  or earlier than `fireAt`, disable it (`update_scheduled_task`) or re-date it;
  then run prepare again with `--scheduler-checked`. Until then prepare exits 3
  ("not ready: scheduler step unconfirmed"), artefacts written. The CLI cannot
  read the scheduler, so the flag is the operator saying the step was done:
  **passing `--scheduler-checked` without having done it is a violation.**
  When the registry flow is installed (below), tasks created by hand since the
  last `schedule-reconcile` run are adopted into `registry.json` on its next
  daily run; prepare says so, and `run_scheduled_task schedule-reconcile` adopts
  them now. Read its one-line report before relaunching.
- **Tasks travel in full.** Prepare copies each task's `SKILL.md` into
  `<git-common-dir>/fleet/handover/handover-<id>-tasks/` with the sha256 of the
  bytes written, and receive re-hashes the copies. The cron, `fireAt`, `enabled`
  and `lastRunAt` are not on disk (under the registry flow below, `registry.json`
  holds the intended cron, never `lastRunAt`): save the `list_scheduled_tasks` answer (JSON)
  to a file and pass `--scheduler-snapshot <file>`. A malformed snapshot, a
  duplicate id, or an id with no task on disk fails prepare, and so does a task
  that cannot be copied; nothing is published. Without the snapshot each task
  says `schedule: unknown (no --scheduler-snapshot)`.
- **Recorded at prepare:** the machine lease (holder, waiters, windows, turn, or
  why it could not be read), and a memory-backup reminder: your own command when
  `FLEET_MEMORY_BACKUP_CMD` is set, else a generic line. Memory is never copied
  into a repo.
- **New account, first:** the prompt opens with a fixed order: the CI queue
  (`gh run list` in progress and queued, `fleet lease status`), then a lease
  window for anything running, and only then discovery. Session ids die with the
  account, so peers are named by title (`<REPO>: Coordinator`) and resolved with
  `list_sessions`.
- **New account:** receive prints the departing coordinator's context FIRST; read it
  before anything else and never re-ask what it lists as decided. Paste the
  coordination prompt into ONE session, in any repo.
  It resumes that repo's sessions directly, and starts one coordinator chip per
  OTHER repo with work, inside that repo (spawn_task `cwd`). Each chip gets its
  own repo's section of the handover. Then run
  `fleet handover receive --from <json>`.
  - *Same config root:* it verifies every hash.
  - *Different config root:* it copies missing memory files additively (staged,
    hash-checked, published with a no-clobber hard link, under a lock) and never
    overwrites a differing file; that is a CONFLICT for you to decide.
  - It prints `memory <dir> → <path>` for every memory dir, in the spelling on
    disk: confirm each is where this account reads that repo's memory.
  - It refuses (exit 3) when a newer `handover-*.json` sits beside the given one,
    or when that check cannot run; `--allow-older` receives an older one on purpose.
- **Exit codes.** `1` (receive): a memory file could not be decided, copied or
  verified; this outranks everything. `3`: a blocking step remains (a memory
  conflict, blocking unregistered work, the scheduler step, the lock held, a
  newer manifest); it wins over `5` and the text names both. `5`: nothing
  blocks, but something was not measured (`code: unmeasured`; the list is in
  `handover-winddown.md`, with the per-repo time budget). `0`: done. **Exit 0 may carry
  `followUps`**, printed as "follow-ups (not failures)": scheduled tasks to
  confirm or recreate, settings or MCP-server differences, a repo whose PR state
  cannot be read, an account change, claims waiting on the switch, work done after
  prepare (`delta`) and the stale-session sweep (`session-sweep`). They are
  work to do, not failures; `--dry-run` classifies the same way.
- **Scheduled tasks after the switch.** Schedules belong to the ACCOUNT; task
  prompts (`<config root>/scheduled-tasks/<id>/SKILL.md`) are on disk and shared.
  Receive sees task FILES only ("files present; scheduler registration not
  checked here").
  - **Registry flow** (`scheduled-tasks/schedule-reconcile/SKILL.md` exists):
    `scheduled-tasks/registry.json` is the source of truth, and the daily
    `schedule-reconcile` task makes each account match it. Receive prints this
    step as its FIRST follow-up, ahead of every per-task line: if
    `list_scheduled_tasks` has no `schedule-reconcile`, create it from its
    `SKILL.md` (same taskId, the cron in `registry.json`), then run it and read
    its one-line report. **Never hand-recreate a task the registry covers**; the
    `scheduled-tasks` follow-up names the ids it does not cover, and only those
    are confirmed by hand. An unreadable registry is named as such: fix it
    before recreating anything.
  - **No registry flow:** call `list_scheduled_tasks`, diff its ids against the
    handover's list, skip a one-off whose `fireAt` has passed (spent), and
    recreate only what is still wanted.

  Either way, report every task whose `lastRunAt` is later than the handover's
  creation time: those fired because of the switch.
- **Claims waiting on the switch.** A session parked for the switch uses exactly
  `--waiting-on human:account-switch` (case, spaces, `_` and `-` are folded).
  Receive lists each such claim with a `fleet touch --id <id> --unwait human:<ref>`
  command that drops exactly the switch wait inside the registry transaction (no
  snapshot of the others, so a wait added since cannot be lost). It asks the target repo's OWN flag table first: a fleet that predates `--unwait` is told to sync, never handed `--clear-waiting`; any other `human`
  wait gets a one-line note, so a differently worded one is still shown.
- **Work done AFTER prepare (the delta).** Prepare is often run at the last few
  percent of credits, and the old account keeps working. Receive therefore reports,
  per repo, everything newer than the manifest's `createdAt`: commits
  (`git log --all --since-as-filter`, which unlike `--since` does not stop at an older-dated commit), PRs updated (`gh pr list --state all --search
  updated:>=`), live claims touched and proposals created. It runs `git fetch
  --all` first; under `--dry-run` (which writes nothing) or when the fetch fails
  the text says the log is **as of the last fetch**. **Every field is measured or
  UNMEASURED**: a `gh` that cannot read the repo (a remote needing a different gh
  account answers "Could not resolve to a Repository") prints `PRs: UNMEASURED
  (reason)`, never "none". A `delta` follow-up summarises it; fold the listed
  work into the resume prompts before acting on them.
- **Stale-session sweep.** Receive's `session-sweep` follow-up (a different or
  unknown account only; the same account has no stale stint) tells the arriving
  account to call `list_sessions` and archive every session last active before the
  handover's `createdAt`, EXCEPT sessions whose worktree is bound to a live fleet
  claim (named in the follow-up) or holds work no claim covers (`fleet archive-check`
  must say CLEAN: it counts gitignored files; leave open, list for the user). Never
  resume a pre-handover session. `archive_session` removes the worktree by default.
  **Archiving on the DEPARTING account IS allowed (D2), only for a worktree the winddown
  safe list names, after the shared-worktree and cascade check and with a
  `git worktree list` re-check after each archive**
  (`references/handover-winddown.md`). Two limits shape the instruction: `list_sessions` returns at most
  100 per call and the tail spans many older stints, so the sweep is bounded below
  by the start of this account's previous stint (the second-newest older manifest
  beside this one; none found means page through all, and ask the user before archiving past 300),
  and claims are read only in the handover's repos (a session elsewhere stays open until that repo is checked). `archive_session` can be refused by the host's permission classifier, so the
  sweep ends by listing **what could not be archived** and what was left older than
  the bound, never implying all were.
- Unregistered work is RE-PROBED at receive, so claiming or pushing it since
  prepare clears it. Commit WIP in sessions you own before preparing; prepare
  flags uncommitted work, it never commits it.
