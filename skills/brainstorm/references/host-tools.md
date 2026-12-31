---
summary: Host tools, provider check, long runs, Windows.
---

# Host tools, long runs and Windows

> **GENERATED COPY — do not edit.** The canonical is
> [`docs/audit/shared-references/host-tools.md`](https://github.com/Lbstrydom/claude-engineering-skills/blob/main/docs/audit/shared-references/host-tools.md).
> Regenerate with `node scripts/sync-shared-audit-refs.mjs`; `npm run check`
> fails on drift. Links above were re-spelled for this location — a target
> outside this skill's own directory becomes an absolute upstream URL,
> because this copy is copied again into `.claude/skills/`, then into
> consumer repos, and a packaged skill ships only its own directory — no
> relative path reaches anything else. So this file is NOT byte-identical
> to the canonical by design.

Read this before the first command when the host is VS Code, or when a command can run for minutes. Claude Code users: the
first column is what you already do.

## Roles

`doc` = vendor documentation, `code` = read from VS Code 1.151.1, `obs` = run by this repo, `untested` = nobody has run it.

| Role | Claude Code | Claude in VS Code | Copilot | If the host has none |
|---|---|---|---|---|
| ask the user | `AskUserQuestion` | the same tool (code, untested) | an ask-questions tool, name untested | ask in chat and end the turn |
| start a subagent | `Agent` | the same tool (code, untested) | a subagent tool (doc) | do the step in this chat, and say the result is not independent |
| open another skill | `Skill` | the same tool (code, untested) | not documented | read that skill's `SKILL.md` and follow it |
| write a file | `Write`, `Edit` | the same tools (code) | its edit and create-file tools (obs) | a shell write, never for text with quotes in it |
| run in the background | Bash `run_in_background` | the same (code) | the terminal tool's background mode (code) | tell the user to run the command |
| wait for the finish | a completion notice | it wakes the session; VS Code may show nothing (code, untested) | a new turn starts when it finishes (code) | check the run journal below; never guess |

Waiting on OTHER sessions is different: that is `/fleet`, whose `hosts.md` names the session tools and whose
`vscode-pulse.md` covers a VS Code coordinator.

## Not found by search is not missing

VS Code's file search skips git-ignored folders, and synced tooling lives in one (obs 12-31: an agent reported a script missing
that was there). So run the command; never conclude from a search that it is absent. If it answers "cannot find module", compare the path
in that error: the script you ran means the tooling is absent, so hydrate it (`references/worktree-preflight.md`); another
path or a package name means a dependency is missing, which is a different repair.
To check without running, test the path itself (`Test-Path`, `ls`): that sees ignored files.

## Check the provider first

Before the first audit in a chat, run this in the agent's own shell and show the user its `audit route:` line. It sends no
code. Stop if it is not the provider they expect.

```bash
node scripts/check-setup.mjs
```

A chat can lose or regain variables between commands, so bind each GPT audit command to that answer: the line prints the
value to use, `azure` or `direct` (public OpenAI). `azure` never uses a public provider and `direct` never uses Azure, so a changed route
refuses. Then run the check again and ask again. It binds the provider, not the exact Azure address.

```bash
AUDIT_ROUTE=azure node scripts/openai-audit.mjs plan PLAN_FILE --mode plan --out .audit/SID-r1-result.json
```

```powershell
$old=$env:AUDIT_ROUTE; try { $env:AUDIT_ROUTE='azure'; node scripts/openai-audit.mjs plan PLAN_FILE --mode plan --out .audit/SID-r1-result.json } finally { $env:AUDIT_ROUTE=$old }
```

The final review is bound the same way only when the user set `AUDIT_ROUTE` themselves: a company on Azure GPT with Gemini as
reviewer would otherwise be refused. Show its own route line instead.

## Long runs

An audit usually takes 2 to 9 minutes, and VS Code stops waiting for a command after 2 minutes by default while the command
keeps running (code). So say that it takes minutes, start it in the background under the run journal, and never start it twice.

Bind the route on the journal command itself; the audit it starts inherits it.

```bash
AUDIT_ROUTE=azure node scripts/run-heartbeat.mjs run --run-id SID-r1-a1 --stale-after 900 -- node scripts/openai-audit.mjs plan PLAN_FILE --mode plan --out .audit/SID-r1-result.json 2>>.audit/SID-r1-a1-stderr.log
```

```powershell
$old=$env:AUDIT_ROUTE; try { $env:AUDIT_ROUTE='azure'; node scripts/run-heartbeat.mjs run --run-id SID-r1-a1 --stale-after 900 -- node scripts/openai-audit.mjs plan PLAN_FILE --mode plan --out .audit/SID-r1-result.json 2>>.audit/SID-r1-a1-stderr.log } finally { $env:AUDIT_ROUTE=$old }
```

The run id is the audit's session id, the round and the attempt. A used id is refused and nothing starts (obs): `already in
use` means that round exists. Check it and read its result; do not pick a new id, and do not say you ran it again. Keep
`2>>`: `2>` would empty the first run's log on a refusal.

The first chat may still be working after an interruption, even with its window closed: look for it in the chat list before
you start the work in a new one. A `host busy … waiting` line is a wait, not a hang: tell the user it, with its maximum.

After "timed out", or in a reopened chat:

```bash
node scripts/run-heartbeat.mjs check --run-id SID-r1-a1
```

| State | Do |
|---|---|
| `RUNNING` | wait; do not start another |
| `ENDED_OK` with the result file | read it |
| `ENDED_FAILED`, or `ENDED_OK` without the file | show the log's last lines. A retry is the same round with the next attempt (`-a2`); say it may cost again |
| `STALE`, `UNKNOWN` | never healthy and never "start again": show the state and process id, and ask |
| `STALE`, `processes are gone` | the run is dead. Its id stays used: retry the round as `-a2`, and first say from its log whether it had paid (a run still waiting for a free processor had not) |

Closing a window leaves the audit running; quitting VS Code (File, Exit) stops it (obs 12-31).

Start the next round only when this one has a readable result file and its ledger entries are written. Move a half-written
file aside.

## Windows: no shell variables

A variable may not survive between an agent's commands, and `SID=…`, `$([ … ])` and `${R:?…}` fail in PowerShell (obs). So
write the literal value into each command: replace `SID`, `PLAN_FILE` and the round number above with real ones, and put the
session id in your first status line. State that must survive lives in the `.audit/` files named by that id. `2>` redirection
works in PowerShell too (obs).

- **Diff base**: the `--base` chosen in round 1 if there was one, kept for every round; else `HEAD` when
  `git status --porcelain` prints anything, `HEAD~1` when it does not.
- **Untracked-file patch step**: run it in Git Bash. `node scripts/doctor.mjs --only machine/host-env` prints where it is;
  quote the path, and never use the `bash` on `PATH`, which can be WSL. No Git Bash: list the untracked files and ask the user
  to stage them or install Git for Windows. Never run round 2 on a partial patch.
