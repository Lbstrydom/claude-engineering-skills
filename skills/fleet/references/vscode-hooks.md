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
- Its tools are `create_file`, `run_in_terminal` and `apply_patch` (obs 12-31), and other edit tools (code). The hooks know them, and the
  guard checks every file a patch names. In the window the guard refused a protected edit, a harmless new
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

The two `.sh` hooks do nothing under Copilot on purpose: one only installs cloud dependencies, and Copilot discards the
output of the other.

Do not add a hook as a bare `command` string, or as `command` plus `args` alone: under Copilot the second runs `node` on the
event JSON, fails, and denies every matching tool call (obs 12-30).

## Copilot payloads this repo has recorded

- obs 11-26: `.github/hooks` (`version: 1`) fired prompt, pre and post tool events; an empty tool-event `matcher` skipped that
  entry, which is why the 11-23 run captured prompts only.
- obs 11-30: Bash, Read and a patch-string Edit. obs 12-05: `Write` as `{path, file_text}`, before and after the tool.
- The hooks understand Bash and Write from committed fixtures. In the window, 2026-12-31, a Copilot chat's `apply_patch` changed a
  synced `SKILL.md` and no hook answered (obs). The guard now reads every path the patch text names; later that day it refused
  the same `apply_patch` edit there (obs). No hook reads a patch's content, so the quick-fix and syntax checks still skip those edits.

## What was tested (2026-12-30 and 31, Windows 11)

- The Copilot runtime bundled with VS Code 1.151.1, driven through its SDK with a local stand-in model: ordinary edits and
  commands ran, a protected edit and a `grep` command were denied, and nothing was blocked with `node` missing or the
  variables removed.
- Claude Code 2.1.318, and 2.1.353 from the VS Code extension, same method: the guard denied with the variables removed. On
  2.1.353 the old form also missed a protected edit after a `cd` into a subfolder; the new form did not.
- The VS Code window, 2026-12-31, Local chat only: see the Local section above.
- The VS Code window, 2026-12-31, Copilot harness: the same three results as Local. `chat.useClaudeHooks` was on for both
  runs, so whether Copilot needs it is not known. The nudge calls Copilot's PowerShell tool "Bash"; only the wording is off.
- Not tested: the Claude harness in the window, Windows without Git installed, macOS.
