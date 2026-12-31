---
summary: How a VS Code coordinator learns a worker needs it, what the worker does, and what is not tested.
---

# Coordinator pulse in VS Code

VS Code does not tell a coordinator that a session it started has ended a turn. Hosts that do tell it need none of this.
A worker's fleet id is its branch name. Put that branch in its launch prompt, and pass the same names as `--id` every time: a watch
on any other id sleeps through the worker's `ready` (obs 12-31).

Pick `ces-coordinator` or `ces-worker` in the chat's agent picker. Copilot ignored a prompt file's `agent:` line (obs 12-31) and
ran the coordinator as a subagent, where a finished watch woke nobody. Never run the coordinator as a subagent.

## What a coordinator does each turn

1. Read. This prints and returns at once:

   ```bash
   node scripts/fleet.mjs watch --id feat/export-button --id feat/csv-import
   ```

2. List the host's sessions that need input (`list_sessions`, status `inputNeeded`; `get_session_context` for one). A worker
   stopped at a permission prompt shows only here.
3. Act on what is true now: read again just before you act. An item stays listed until the worker's record changes.

A command that shows no output is not an empty answer: read again. In VS Code's Local chat the first read twice showed nothing
(obs 12-31), as did a plain directory listing; the same read printed in 30 of 30 runs outside it, so the chat's capture is the
likely cause, not proven.

Do not message a worker just to ask how it is.

## Copilot: arming the detached wait

At the end of a turn, while any worker is unfinished or has no record yet, start ONE detached background command: the `next:`
line your read printed. It looks like this (`w1` alone is the empty cursor):

```bash
node scripts/fleet.mjs watch --after w1 --id feat/export-button --id feat/csv-import --minutes 10
```

It returns when something new needs you, when the time limit passes, or when every named worker is finished. That starts a new turn.
A named worker with no record after 5 minutes counts as news.

A detached watch can keep your turn open (obs 12-31): the user's messages then queue until it returns, and "send now"
delivers one but ends the watch. So keep waits at about 10 minutes, and arm again.

To see the workers, the user opens VS Code's **Agents window** (title bar button, or Ctrl+Shift+Alt+A): it lists them under
their coordinator, and a waiting worker is approved there. The normal window does not show them (obs 12-31).

- **First check the running background commands.** A watch that names every unfinished worker stays. If you launched a
  worker since, start a new watch naming them all, THEN stop the old one (only a watch you started). If you cannot see or
  stop what is running, start one: a leftover watch ends by itself and costs a spare turn.
- **Arm nothing** when the output says `arm no watch`.
- `changed` or `limit`: handle it, then arm again. At the limit, look up any `no record yet` worker in the session list.
- Exit 1, `no longer watching`: a registry record is unreadable. Tell the user.

## Claude in VS Code: no wait

Do not arm a wait. A finished background command does wake the session, but VS Code shows nothing, so you would act and
spend unseen. A waiting `watch` exits 3 in a Claude Code shell. Read at the start of each turn. If a worker's message is
lost, nothing wakes you: tell the user they can say "check the workers".

Only Copilot gets the wait. On a host you cannot identify, do not arm it.

## What the worker does

When it is ready, finished, blocked or needs an answer: record that in the fleet CLI FIRST, then send ONE message
(`send_message`) to the coordinator's session link from its launch prompt. One of:

```bash
node scripts/fleet.mjs ready --id feat/export-button
node scripts/fleet.mjs release --id feat/export-button
node scripts/fleet.mjs touch --id feat/export-button --waiting-on human:export-format
```

The record is what counts. The message is only a nudge, so a lost one costs time, not information.

## When to contact a worker

Only when it looks stuck: its lease ran out, or the host lists it as neither running nor finished. Send one message, then
tell the user. A slow worker can outlast its lease, so keep naming it; release it, or stop naming it, only once you know it
is dead. A permission prompt is always the user's to answer.

## Cost

A watch reads small local files every 10 s, with no model, git or network call. You pay one coordinator turn each time it
returns, so a silent hour is one turn. A worker sends about one message per phase; VS Code allows 100 an hour per session.

## Evidence, 2026-12-30 and 31

- **Observed**, against a stand-in model: in both the Copilot and the Claude runtime a finished background command woke an
  idle session. In Copilot, `fleet watch` run detached let the session report idle at
  once; when a worker ran `ready`, a new turn started within 12 seconds and its input named the worker.
- **Documented** (VS Code 1.151.1 source): a message opens a turn; the Claude host does not show a turn woken by a
  background command; the tool names above. Replies can get lost (microsoft/vscode 347909).
- **Observed in the window**, 2026-12-31, VS Code 1.151.1, the **Local** chat: a waiting `watch` returned `changed` and named the
  worker. It had refused first, because VS Code had been opened with `code` from a Claude Code shell and its terminals
  inherited `CLAUDECODE`. Start VS Code from the desktop or an ordinary terminal.
- **Observed in the window**, 2026-12-31, the **Copilot** harness, agent picked in the picker: the worker's `ready` ended the detached
  watch, and a new coordinator turn started by itself within seconds.
- **Not tested**: the pulse in the window with the Claude harness. The manual check is in the host smoke runbook.
