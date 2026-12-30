# Plan: a coordinator in VS Code learns when a worker needs it
- **Date**: 2026-12-30
- **Status**: In progress
- **Author**: Claude + Louis
- **Scope**: backend (one read-only fleet verb, skill prose; no UI)
- **Target domain(s)**: `fleet`, `skills-content`

## 1. Context

**Type of work**: tooling. **Outcomes**, each proved in section 6:

1. In Copilot in VS Code, a coordinator is woken when a worker is ready, waiting, finished or silent past its lease.
   In the Claude host it is woken only by the worker's own message, because VS Code offers nothing else that is visible. Whatever
   woke it, the coordinator then sees every worker that needs it.
2. When nothing happens, it costs at most one coordinator turn an hour, and none once every worker it names is finished.
3. Sessions in the desktop app behave exactly as before.

The desktop app tells a coordinator when a session it started ends a turn. VS Code does not: `send_message` returns no reply, and
nothing tells the creating session that its child finished. This is the third of three PRs in
[vscode-only-users.md](vscode-only-users.md). The tooling freeze exempts VS Code work.

### Which triggers really work

| Trigger | Copilot in VS Code | Claude in VS Code (agent host) | Evidence |
|---|---|---|---|
| A worker sends the coordinator a message | opens a turn | opens a turn | documented: VS Code 1.151.1 source, a message is a prompt. Replies can get lost (microsoft/vscode 347909) |
| A finished background command | wakes an idle session, in a visible turn | wakes it, but VS Code shows nothing | wake: observed 2026-12-30 in both runtimes against a stand-in model. Visibility: read in the source, not seen in the window |
| A cron automation | starts a NEW session per run | the same | documented; it cannot target an existing chat |
| An MCP server | cannot wake a chat | cannot | microsoft/vscode 351590, open |

In the Claude host, `claudeSdkMessageRouter.ts` returns early when no user prompt is open. A woken coordinator there would act and
spend unseen, so it must never arm a background wait.

### Code trace (all at 70d436783)

`scripts/fleet.mjs:96` `main` parses with `scripts/lib/fleet/argv.mjs:66` `parseVerbArgs` and dispatches.
`scripts/lib/fleet/registry.mjs:266` `readSessions` reads every record without a lock or a git call, and reports an unreadable one.
A record holds its state, `ready`, each open wait with its `since`, and its lease end. Nothing waits for one to change. Times in
a record cannot serve as a cursor: `scripts/lib/fleet/commands.mjs:724` `cmdReady` stamps the time the command STARTED and writes
the record after its checks, so a `ready` can appear with a time older than the coordinator's last read.

**Neighbourhood considered**: verified coverage, every hit in the `review` band. `scripts/run-heartbeat.mjs watch` is the nearest
relative: it polls one run's journal, not the registry.

## 2. Decisions

1. **The worker reports first.** In VS Code each worker's launch prompt carries the coordinator's session link. When it is ready,
   finished, blocked or needs an answer, the worker records that in the fleet CLI, THEN sends one message. The record is the
   authority; the message is only a nudge, so a lost one costs time, not information.
2. **Every coordinator turn starts with a read**, on both hosts: `fleet watch` with no cursor (it prints and exits at once), then
   the host's session list for sessions that need input. That catches a worker stuck on a permission prompt, which the registry
   cannot see. No worker is messaged just to ask.
3. **Copilot only: one background wait.** The same verb with a cursor waits, started as ONE detached background command. It exits
   when something new needs the coordinator, or after a time limit. That is playbook 6a's own rule, so 6a needs no exception.
   Detached, because the session then reports idle at once (observed).
4. **Claude in VS Code: no background wait**, for the reason above. If a message is lost there, nothing wakes the coordinator; the
   remedy is the user saying "check the workers", and the prose says so plainly. The code enforces it: Claude Code sets
   `CLAUDECODE` in every shell it starts, and a waiting `fleet watch` refuses (exit 3) when it is set. That also covers the
   extension's own panel, which is unchecked. The prose allows the wait in Copilot only, so an unknown host does not arm it.
5. **Contact a worker only when it looks stuck**: its lease ran out, or the host lists it as neither running nor finished. One
   message, then tell the user. A permission prompt is always the user's to answer.
6. **It ends by itself.** Every named worker finished: no watch is armed.

**Cost.** A watch reads small local files every 10 s: no model, git or network call. The model cost is one coordinator turn per
exit. With the 60-minute limit a silent hour is one turn. Reads send no messages; a worker sends about one per phase, against
VS Code's limit of 100 an hour per session.

### `fleet watch [--after <cursor>] [--id <worker>]… [--minutes <n>] [--json]`

It lists what needs the coordinator now, and a cursor for what it listed. An **item** is one of:

| Item | Identity | Shown while |
|---|---|---|
| ready | session, generation, commit | the state is `ready` |
| waiting on a session or a person | session, kind, ref, `since` | the wait is open (`ci`, `train`, `external` have their own signals) |
| lease ran out | session, lease end | the record is not finished and its lease end has passed |
| finished | session, generation | the record became `done` or `abandoned` in the last 24 hours |

- **Without `--after`** it prints every item and exits at once. **With it**, it waits, polling every 10 s, and exits at the first
  poll that finds an item the cursor does not hold. Every exit prints the next cursor and the exact command to run.
- **A finish is never lost with its message**: any read in the next 24 hours lists it, cursor or not.
- **The cursor is the set of items already shown**, as short hashes. It is compared by identity, never by
  time, so an event during a read, two events in one instant and a late-written `ready` are each reported once.
- **It reports what is true now, not a history.** A wait opened and closed between two polls needed nobody and is not reported.
- **Scope.** All of the repo's workers: a repo has one coordinator. `--id`, repeatable, narrows items and the idle test to named
  workers. The coordinator chose those ids in the launch prompts, so it can name a worker that has not claimed yet: that worker
  counts as pending, keeps the watch open, and is listed at the time limit as "no record yet". The prose always passes `--id`.
- **Exits**: 0 for new items, for the time limit and for no live worker; the text and the JSON `outcome` (`changed`, `limit`,
  `idle`; `snapshot` without a cursor) tell them apart. 1 when the registry cannot be read completely on three polls in a row: it
  says that it is no longer watching. A snapshot of an incomplete registry exits 1 at once and prints no cursor.
- **Idle**: every named worker is finished. One silent past its lease (4 hours by default) keeps the watch open, because a slow
  worker can still turn ready; the coordinator stops paying for a dead one by releasing it or no longer naming it. Without `--id` nothing can be pending, so
  idle then needs ten minutes with no live claim. A new item always wins over idle and over the time limit, so the last worker
  finishing reads `changed`, and only the next watch reads `idle`.
- `--minutes`: a whole number from 1 to 240, default 60. A malformed cursor is a usage error, never read as an empty one.

**An item is a state, not a command.** A read without a cursor lists an open item every time, as `fleet status` does, and a message
and a watch can both point at the same one. So the coordinator acts on what is true when it acts: the prose has it re-read before
acting, and its actions already check for themselves (a merge is pinned to the audited head, `release` changes nothing on a finished session).
Nothing records "handled": the item goes away when the worker's record changes.

**One watch at a time.** At the end of a turn the coordinator looks at its host's list of running background commands. A watch still
running stays if its `--id` list names every unfinished worker. If a worker was launched since, the coordinator arms a new
watch that names them all, then stops the old one, in that order so nothing is missed. If the host cannot list or stop commands, it
arms a new one and the old one ends by itself. The worst case is then one spare turn per leftover watch, so a lock or an owner file is not worth its own failure modes.

**Right-sizing.** Band-aid: a shell loop over `fleet status` in the prose; it differs per shell and runs git and `gh` each time.
Over-built: a daemon or a notification service per host. Chosen: one verb over data the registry already has.

**Rejected**: a cron automation. Each run is a new paid session even when nothing changed, and it needs the agent host running.

### Prose

- New `skills/fleet/references/vscode-pulse.md`: what a coordinator and a worker do on each host, with the exact command.
- `skills/fleet/references/hosts.md`: the role table gets the real tool names, and a pointer to the new file.
- `skills/fleet/references/coordinator-playbook.md` 6a: one clause pointing at `fleet watch`.
- `skills/fleet/references/chip-preamble.md`: a bracketed REPORT line, for hosts that do not notify the coordinator.
- Shared prose names roles; tool names appear only in the host files.

## 3. Files

- `scripts/lib/fleet/watch.mjs` (create): `attention(sessions, {now, ids, cursor})`, pure; `cmdWatch(ctx, flags, deps)`, the loop with an
  injected clock, sleep and reader.
- `scripts/fleet.mjs` (modify): dispatch. `scripts/lib/fleet/argv.mjs` (modify): flags and summary.
- `skills/fleet/SKILL.md`, `skills/fleet/references/usage.md` and the four files under Prose (modify or create), plus their generated copies.
- `tests/fleet-watch.test.mjs` (create).

## 4. Risks

- **The window is not tested here**: that needs a signed-in VS Code. The manual check joins `docs/runbooks/vscode-host-smoke.md` (modify).
- **Host restart**: a detached command may not survive one. The read at the start of each turn covers it.
- **Two watches** cost a spare turn, never a wrong result (section 2).
- **A worker blocked before it claims** has no record. Its message and the session list cover it.

## 5. Out of scope

Desktop app behaviour; automatic answers to workers; `handover prepare --to vscode`, `touch --all` and rollup-claim clean-up.

## 6. Proof plan

| Outcome | Oracle | Pass condition |
|---|---|---|
| 1 | red tests per item kind, each with a control where the cursor already holds it | the new item exits the watch and is named; the held one does not |
| 1 | red test: a `ready` whose time is older than the cursor but was written after it | it is reported |
| 1 | red test: two chained waits over two workers | each is reported exactly once |
| 1 | red test: a worker that finished before any read, then a read an hour later and one two days later | listed, then not listed |
| 1 | red test: two reads of an unchanged item, then its record changes | same item and cursor twice, then gone |
| 1 | red test: `CLAUDECODE` set | the wait refuses, exit 3; the snapshot still works |
| 1 | red test: `--id` with an unrelated worker going ready | nothing is reported, and idle ignores it |
| 1 | real use: the Copilot runtime from VS Code 1.151.1 with a stand-in model, `fleet watch` detached in a fixture repo, a second process running `fleet ready` | an idle session starts a new turn whose input names the worker |
| 1 | red test: a named worker that claims and goes ready in minute 40, with no message | reported; if it never claims, the time limit lists it as "no record yet" |
| 1 | red test: the last named worker finishes during a watch | `changed` first; the next watch, with the new cursor, `idle` |
| 1 | red test: a named worker's lease ends, then it goes ready with no message | both are reported; the watch does not go `idle` between them |
| 2 | red tests with an injected clock: the time limit, idle with and without `--id` | exits `limit` and `idle` |
| 2 | red test: an unreadable record | exit 1, "no longer watching", never a quiet `limit` |
| 3 | check against the source: the diff | no desktop-app instruction changes; the new prose is under VS Code headings |
