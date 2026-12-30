# Plan: a coordinator in VS Code learns when a worker needs it
- **Date**: 2026-12-30
- **Status**: Draft
- **Author**: Claude + Louis
- **Scope**: backend (one read-only fleet verb, skill prose; no UI)
- **Target domain(s)**: `fleet`, `skills-content`

## 1. Context

**Type of work**: tooling. **Outcomes**, each proved in section 6:

1. In VS Code, a coordinator hears about a worker that is ready, waiting or finished without the user asking it to look.
2. When nothing happens, it costs at most one coordinator turn an hour, and none once no worker is live.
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

`scripts/fleet.mjs:96` `main` parses with `scripts/lib/fleet/argv.mjs:66` `parseVerbArgs`, builds `ctx` (`now` is stamped before any
read), and dispatches. `scripts/lib/fleet/render.mjs:140` prints that time as `observed`. A worker's `ready` stamps `ready.at`
(`scripts/lib/fleet/commands.mjs:724`); `--waiting-on` stamps each wait's `since` and keeps it when repeated
(`scripts/lib/fleet/commands.mjs:142`); `release` sets a terminal state. `scripts/lib/fleet/registry.mjs:266` `readSessions` reads
every record without a lock or a git call, and reports an unreadable one. So the registry already holds each event with its time.
Nothing waits for one.

**Neighbourhood considered**: verified coverage, every hit in the `review` band. `scripts/run-heartbeat.mjs watch` is the nearest
relative: it polls one run's journal, not the registry.

## 2. Decisions

1. **The worker reports first.** In VS Code each worker's launch prompt carries the coordinator's session link. When it is ready,
   blocked or needs an answer, the worker records that in the fleet CLI, THEN sends one message. The record is the authority; the
   message is only a nudge, so a lost one costs time, not information.
2. **Every coordinator turn starts with a read**, on both hosts: `fleet status`, then the host's session list for sessions that
   need input. That catches a worker stuck on a permission prompt, which the registry cannot see. No worker is messaged just to ask.
3. **Copilot only: one background wait.** New read-only verb `fleet watch`, started as ONE detached background command. It exits
   when something needs the coordinator, or after a time limit. That is playbook 6a's own rule, so 6a needs no exception. Detached,
   because the session then reports idle at once (observed).
4. **Claude in VS Code: no background wait**, for the reason above. It relies on 1 and 2. The Claude Code extension's own panel is
   unchecked, so it is treated the same.
5. **Contact a worker only when it looks stuck**: its lease ran out, or the host lists it as neither running nor finished. One
   message, then tell the user. A permission prompt is always the user's to answer.
6. **It ends by itself.** No live worker: no watch is armed.

**Cost.** A watch reads small local files every 10 s: no model, git or network call. The model cost is one coordinator turn per
exit. With the 60-minute limit a silent hour is one turn. Reads send no messages; a worker sends about one per phase, against
VS Code's limit of 100 an hour per session.

### `fleet watch [--since <time>] [--minutes <n>] [--json]`

It exits at the first poll that finds an event at or after `--since` (default: the command's start):

| Event | Read from |
|---|---|
| ready | `ready.at`, while the state is `ready` |
| waiting on a session or a person | a wait's `since`, for kinds `session` and `human` (`ci`, `train` and `external` have their own signals) |
| finished | `updatedAt` of a `done` or `abandoned` record |
| lease ran out | `leaseExpiresAt` of a live record, between `--since` and now |

- **No missed event.** `--since` takes the `observed` time of the status just read. That time is stamped before the read, so an event
  during it is reported again rather than lost. Every exit prints the time to pass next, so waits chain without a gap.
- **Exits**: 0 for a change, for the time limit and for "no live worker"; the text and the JSON `outcome` (`changed`, `limit`, `idle`)
  tell them apart. 1 when the registry cannot be read completely on three polls in a row: it says that it is no longer watching.
- **Idle** needs ten minutes with no live claim, so a watch armed just after a launch does not stop before the worker claims.
- `--minutes`: a whole number from 1 to 240, default 60. An unreadable or future `--since` is a usage error.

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

- `scripts/lib/fleet/watch.mjs` (create): `watchEvents(sessions, {since, now})`, pure; `cmdWatch(ctx, flags, deps)`, the loop with an
  injected clock, sleep and reader.
- `scripts/fleet.mjs` (modify): dispatch. `scripts/lib/fleet/argv.mjs` (modify): flags and summary.
- `skills/fleet/SKILL.md`, `skills/fleet/references/usage.md` and the four files under Prose (modify or create), plus their generated copies.
- `tests/fleet-watch.test.mjs` (create).

## 4. Risks

- **The window is not tested here**: that needs a signed-in VS Code. The manual check joins `docs/runbooks/vscode-host-smoke.md` (modify).
- **Host restart**: a detached command may not survive one. The read at the start of each turn covers it.
- **Two watches** would wake the coordinator twice. The prose says one at a time; a lock is not worth its failure modes.
- **A worker blocked before it claims** has no record. Its message and the session list cover it.

## 5. Out of scope

Desktop app behaviour; automatic answers to workers; `handover prepare --to vscode`, `touch --all` and rollup-claim clean-up.

## 6. Proof plan

| Outcome | Oracle | Pass condition |
|---|---|---|
| 1 | red tests per event, each with a control one millisecond before `--since` | the event exits the watch and is named; the control does not |
| 1 | red test: an event between the status read and the start of the watch | it is reported |
| 1 | real use: the Copilot runtime from VS Code 1.151.1 with a stand-in model, `fleet watch` detached in a fixture repo, a second process running `fleet ready` | an idle session starts a new turn whose input names the worker |
| 2 | red tests with an injected clock: the time limit, idle after ten minutes, and a claim that arrives in minute nine | exits `limit` and `idle`; the late claim keeps it watching |
| 2 | red test: an unreadable record | exit 1, "no longer watching", never a quiet `limit` |
| 3 | check against the source: the diff | no desktop-app instruction changes; the new prose is under VS Code headings |
