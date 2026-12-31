---
summary: VS Code hooks — why they do not start on Windows, the settings that help, and the effect of a hook error.
---

# Hooks in VS Code

Evidence labels as in `hosts.md`: `doc` = vendor documentation or source, `obs` = this repo's own run on that date.

## If hooks fail or block on Windows

Cause (doc: microsoft/vscode issue 344072, open on 2026-12-30): when VS Code sends Claude through Copilot, it starts Claude
Code with a short fixed list of variables. `PATHEXT`, `APPDATA`, `LOCALAPPDATA`, `COMSPEC`, `PROGRAMFILES` and
`CLAUDE_CODE_GIT_BASH_PATH` are missing. Without `PATHEXT`, PowerShell finds neither `node` nor `git` (obs 12-30).

Workaround until VS Code fixes it: add this to your **own** `~/.claude/settings.json`, with your user name and your real Git
path, then start a new session. Never put `PATH` or a secret there, and never use the project file: a project `env` block did
not help (obs 12-30).

```json
{
  "env": {
    "PATHEXT": ".COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC",
    "APPDATA": "C:\\Users\\YOU\\AppData\\Roaming",
    "LOCALAPPDATA": "C:\\Users\\YOU\\AppData\\Local",
    "COMSPEC": "C:\\Windows\\System32\\cmd.exe",
    "PROGRAMFILES": "C:\\Program Files",
    "CLAUDE_CODE_GIT_BASH_PATH": "C:\\Program Files\\Git\\bin\\bash.exe"
  }
}
```

`node scripts/doctor.mjs --only machine/host-env` checks the shell it runs in and prints the block with real values. It
changes nothing. Run in an ordinary terminal it judges that terminal, not the agent.

## The Local chat needs a setting

`code` = read from VS Code 1.151.1, not seen in the window. VS Code removes Local in February 2027.

- The hooks in `.claude/settings.json` are off there by default: nothing ran (obs 12-31). Turn on `chat.useClaudeHooks`, trust the
  folder and start a **new** chat; one already open stayed silent (obs 12-31).
- In the ordinary chat window that one setting should be enough, because `chat.hookFilesLocations` already lists the Claude
  files. The separate Agents window switches them off in that list, so it needs both (code; the test had both on).
- This is your own setting, not something the bundle turns on: it also starts the hooks in your personal
  `~/.claude/settings.json`.
- **Matchers are ignored** (code): every hook runs for every tool call and must check the tool itself, as ours do.
- Its tools are `create_file`, `run_in_terminal` and `apply_patch` (obs 12-31), and other edit tools (code). The hooks know them. In the window the guard refused a protected edit, a harmless new
  file went ahead, and the nudge refused a leading `grep` (obs 12-31).

## What a hook that cannot start does

| Host | A hook that fails to start | A `PreToolUse` hook that times out |
|---|---|---|
| Claude Code | the action goes ahead with a "hook failed" notice. Exception: on Windows without Git Bash a shell-form `PreToolUse` hook BLOCKS unless `onFailure` says otherwise (doc) | goes ahead, same exception (doc) |
| Copilot | a `PreToolUse` hook that exits non-zero DENIES the tool call (doc; obs 12-30: every edit and shell call was denied when `node` was not found). Other events log it and go on | goes ahead (doc) |
| VS Code Local | the action goes ahead with a warning; only exit code 2 blocks (code) | goes ahead with a warning (code) |

So a hook is not always harmless. Every hook this bundle registers therefore carries three launch forms:

- `command: "node"` with `args`, which Claude Code starts without a shell (needs Claude Code 2.1.139 or later), and
  `onFailure: "continue"`;
- `bash` and `powershell` strings, which Copilot uses instead (it ignores `args`), each ending in `exit 0`.

**No registered hook blocks when it cannot start, `synced-copy-guard` included.** That guard stops edits to generated copies.
Such an edit is overwritten by the next sync and the repo's own checks catch it, so a missed one costs little, while a guard
that blocks whenever Node is missing stops all work. A guard that did start still denies.

`install-cloud-deps.sh` does nothing under Copilot on purpose. The other `.sh`, `arch-memory-check.sh`, only starts the Node file
of the same name, for a repo whose own settings still call it.

Do not add a hook as a bare `command` string, or as `command` plus `args` alone: under Copilot the second runs `node` on the
event JSON, fails, and denies every matching tool call (obs 12-30).

## Copilot payloads this repo has recorded

- obs 11-26: `.github/hooks` (`version: 1`) fired prompt, pre and post tool events; an empty tool-event `matcher` skipped that
  entry, which is why the 11-23 run captured prompts only.
- obs 11-30: Bash, Read and a patch-string Edit. obs 12-05: `Write` as `{path, file_text}`, before and after the tool.
- obs 12-31: which edit tool Copilot offers depends on the model. `apply_patch` arrives as `Edit` with the patch text as
  `tool_input`; `edit` arrives as `Edit` with `{path, old_str, new_str}`. Its `powershell` tool arrives as `Bash`.

## What each hook does with each edit tool

One reader, `readToolEvent` in the synced library `hook-host.mjs`, turns every edit into a list of file changes. All hooks use it.

| Chat | Edit tool | Path guard | Quick-fix and syntax checks | Evidence |
|---|---|---|---|---|
| Copilot | `apply_patch` | every path, a move's source included | every file the patch adds or updates | obs 12-31, real runtime |
| Copilot | `edit`, `create` | yes | yes | obs 12-31, real runtime |
| Claude | `Edit`, `Write` | yes | yes | obs 12-31, extension binary |
| Claude | `NotebookEdit` | yes | not registered for it | test |
| Local | `create_file`, `apply_patch` | yes | yes | recorded events, replayed |
| Local | `replace_string_in_file`, `multi_replace_string_in_file`, `insert_edit_into_file`, `edit_notebook_file` | yes | yes | code; no recorded event |

- **An edit a hook cannot read completely, or cannot check because a library is missing, says "NOT checked"** in Copilot and Local. It is
  not refused.
- **Who sees the message**: in Copilot the model does. In Claude Code and Local the person and the model do. Measured on Claude Code
  2.1.358 (obs 12-31); for Local read from the code of VS Code 1.151.1, not seen live.
- **Prompt hooks** (architecture memory, retired skill folders) reach the model in all three. Copilot passes prompt output on only as JSON
  with a top-level `additionalContext`; plain text is dropped (obs 12-31).

Not covered: files changed by a shell command; and a patch that fails half-way, because the host reports it as a failed tool and starts
none of these hooks for it.

## What was tested (2026-12-30 and 31, Windows 11)

- The Copilot runtime bundled with VS Code 1.151.1, driven through its SDK with a local stand-in model: ordinary edits and
  commands ran, a protected edit and a `grep` command were denied, and nothing was blocked with `node` missing or the
  variables removed.
- Claude Code 2.1.318, and 2.1.353 from the VS Code extension, same method: the guard denied with the variables removed. On
  2.1.353 the old form also missed a protected edit after a `cd` into a subfolder; the new form did not.
- The VS Code window, 2026-12-31, Local chat only: see the Local section above.
- The VS Code window, 2026-12-31, Copilot harness: the same three results as Local. `chat.useClaudeHooks` was on for both
  runs, so whether Copilot needs it is not known.
- The edit reader and the prompt hooks' JSON output (12-31) ran in the Copilot runtime, not yet in the window.
- The Claude Code extension in the window (2.1.358, 2026-12-31, hooks before the edit reader): a protected edit and a `grep` command
  were refused; the quick-fix message was shown to the person, and the model did not receive it.
- VS Code's own Claude chat: not verified live. It listed no models under a claude.ai subscription sign-in.
- Not tested: Windows without Git installed, macOS.
