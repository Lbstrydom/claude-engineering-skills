# Plan: one edit reader for every hook, in every VS Code chat
- **Date**: 2026-12-31
- **Status**: In Progress
- **Author**: Claude + Louis
- **Scope**: backend (hooks, their shared library, the hook registration, host documentation; no UI)
- **Target domain(s)**: `shared-lib`, `scripts`, `skills-content`, `tests`

## Progress

- [x] (2026-12-31 14:55) Facts measured against the Copilot runtime of VS Code 1.151.1 and the Claude binary of its extension (section 1).
- [x] (2026-12-31) Plan audit: GPT round 1 five HIGH, all taken in; round 2 clean; Gemini approved, its one MEDIUM taken in (section 2c).

- [x] (2026-12-31) Phases 1 to 3 implemented, tests seen failing first. Real runs: section 9, last rows.

**Stopping point**: code audit, then the PR. The coordinator retests in the window.

## Surprises & Discoveries

- **Copilot does deliver prompt-event output.** The documents here say it drops it. Measured: a `UserPromptSubmit` hook that prints
  `{"additionalContext": "..."}` reaches the model; plain text and Claude's nested shape do not. Our hook prints plain text.
- **Copilot's ordinary `edit` tool is read by no hook, the path guard included.** It arrives as `Edit` with
  `{path, old_str, new_str}`. The stand-in models named `claude-*` and `gemini-*` were offered `edit` and no `apply_patch`.
- **The path guard's patch-header scan is weaker than Copilot's parser.** Copilot accepts an indented file header, and reads a lone
  carriage return as a line end. Both were applied to disk.

## Decision Log

- D1: one function, `readToolEvent`, replaces `normaliseToolEvent` and `editedPaths`. Rejected: keeping either name as a wrapper; two
  readers are how the `edit` tool was missed. The new name also makes a half-updated install fail visibly instead of silently.
- D2: the prompt hook moves to Node and `arch-memory-check.sh` stays as a launcher of a few lines. Rejected: starting Git Bash from Copilot's PowerShell
  string (`bash` there can be WSL, and Git Bash is not on every PATH); deleting the `.sh` (the sync never deletes a hook from a consumer, and a
  consumer holding its own `settings.json` still names it).
- D3: added text is a list of separate runs. Rejected: joining all added lines, which can invent a pattern from two distant hunks.
- D4: no `PostToolUseFailure` registration for a patch that failed half-way. It would run on every failed Claude Code edit too, and the event does not say which files
  were written. The model is told that the patch failed. The limit is documented and goes to the coordinator in the final report.
- D5 (audit H1): the guard warns, and does not deny, when it cannot read an edit. Every patch in the recorded corpus that the reader calls incomplete was
  refused by Copilot itself, and a denial on every new payload shape would stop all editing after a VS Code update.
- D6 (audit H2): for a moved file no hook prints anything taken from the file's own content, because a source that was a link cannot be resolved any more.

## Outcomes & Retrospective

Measured on 2026-12-31 with the shipped `.claude/settings.json` and hooks:

- **Copilot runtime, both model kinds, source and consumer layout**: `apply_patch`, `edit` and `create` get the quick-fix and syntax messages, a protected file is refused, the
  prompt callout is in the model's request, and nothing of a sensitive file is.
- **Claude Code 2.1.358 (extension binary)**: 17 hook runs over nine tool calls; output of the old and new hooks is byte-identical, except the change below.
- **Added on 2026-12-31, after the live test showed the gap**: in Claude Code the quick-fix and syntax messages reached the person and never the model. They now also go out as
  `hookSpecificOutput.additionalContext`. On that binary the model received 0 of the 4 messages before and 4 after; the other 13 hook outputs stayed byte-identical and nothing was
  blocked. Where this plan says Claude Code's output does not change, these two messages are the exception. Local shares the shape, and its code passes the field to the model.
- **Local**: every edit tool replayed through the registered PowerShell strings, all checks act. Its own runtime was not driven.
- **Not proven**: the VS Code window (the coordinator's retest), VS Code's own Claude chat (no models under a claude.ai subscription), macOS, and Local's four `code` tools as recorded events.

## Idempotence and Recovery

Every step is an ordinary edit plus a test and can be repeated. After editing `skills/**` run `npm run skills:regenerate`. To resume: read Progress,
then run the test files in section 7.

## 1. Context

**Type of work**: tooling repair. The freeze exempts VS Code adaptation. No new hook, gate, skill or collector.

Outcomes:

1. An edit made with any edit tool of Copilot, Claude or Local, and reported by the host as done, gets the same checks: path guard, quick-fix scan,
   syntax check. (A patch that fails half-way is a stated limit: D4.)
2. An edit by a known Copilot or Local edit tool that a hook cannot read completely is reported as not checked. It never looks clean. Claude Code's own tools have
   fixed shapes and keep today's behaviour byte for byte.
3. The architecture-memory reminder reaches a Copilot chat and a Local chat.

### Code trace (read at aa10745d)

- `scripts/lib/hook-host.mjs:100` `normaliseToolEvent`: one file or `null`; for Copilot only `Bash` and `Write`.
- `scripts/lib/hook-host.mjs:176` `editedPaths`: paths of patches and batches; for Copilot's object-shaped `Edit` it asks
  `normaliseToolEvent`, gets `null` and returns `[]`.
- `.claude/hooks/synced-copy-guard.mjs` `run`: first look over raw path fields, then `editedPaths`; `[]` means a silent allow.
- `.claude/hooks/quickfix-scan.mjs` `main` and `.claude/hooks/syntax-check.mjs` `main`: exit unless the event is one file.
- `.claude/hooks/arch-memory-check.sh`: exits on a Copilot host; `.claude/settings.json` also starts it with `exit 0` there.
- `scripts/lib/sensitive-paths.mjs` `resolveAndClassify`: a path that cannot be resolved is sensitive.
- `scripts/lib/sync-inventory.mjs` `CLAUDE_CODE_FILES` and `scripts/lib/sync-entry-lists.mjs` ship the hooks. `deepMerge`
  replaces arrays, so a consumer gets the new registration.

### Measured facts (2026-12-31; method: `docs/plans/vscode-live-test-repairs.md`, loopback stand-in model)

| Question | Answer |
|---|---|
| Copilot edit payloads | `create` -> `Write {path, file_text}`; `edit` -> `Edit {path, old_str, new_str}`; `apply_patch` -> `Edit` with the patch text as `tool_input`, whether the model sent it as text or as `{input}` |
| Copilot PowerShell tool | arrives as `Bash`; on Windows the tool list has `powershell` and no `bash` |
| Copilot search tool | `grep`, or `rg` for the GPT stand-in |
| Prompt event output | only top-level `additionalContext` is delivered; two hooks on one event are both delivered |
| `PostToolUse` | fires only for an edit that was applied; a failed one fires `PostToolUseFailure` |
| Patches applied by Copilot | also: indented header, CRLF, lone CR as line end, `<<EOF` wrapper, no `@@`, pure rename, blank line in a hunk, the same file twice, empty new file |
| Patches refused by Copilot | text before or after the patch, no end marker, unknown or lower-case header, blank line after an added file, unprefixed hunk line |
| Local's parser (code) | splits on LF only, takes an unprefixed hunk line as context, tolerates a missing end marker |
| Local's prompt event (code) | reads `hookSpecificOutput.additionalContext` or `additionalContext` from JSON; plain text is dropped; on Windows it starts the `powershell` string |
| Claude Code 2.1.358 (extension binary) | its events carry `transcript_path` and no `timestamp`; Local's carry both |

**Neighbourhood considered**: verified coverage, all `review`. Closest are the functions being replaced, and `parseDiffText`
(unified diff, another grammar). Nothing to reuse.

**Incident INC-001** (a path judged by its spelling) applies: section 2c.

## 2. Design

```mermaid
graph LR
  P[tool event on stdin] --> R[readToolEvent]
  R -->|edit: changes, complete| G[synced-copy-guard]
  R -->|edit: changes, complete| Q[quickfix-scan]
  R -->|edit: changes, complete| S[syntax-check]
  R -->|shell| N[bash-grep-nudge]
  Q --> C[classifyEditedFiles]
  S --> C
```

### a. The reader

`readToolEvent(payload, {platform})` returns one of:

- `{kind:'shell', shell, command}`, as today;
- `{kind:'edit', changes, complete, reason?}`; a change is `{kind:'add'|'update'|'delete'|'move', path, from?, added}`;
- `null` for anything that is not an edit or a shell call.

`added` is a list of text runs: the whole new text for a whole-file or replace tool, one run per block of consecutive `+` lines for a patch. `add`
means the whole content was given (a `Write` may overwrite). `move` has the target in `path` and the source in `from`.

| Host | Tool | Source |
|---|---|---|
| Claude Code, unknown | `Edit`, `Write`, `NotebookEdit` | as today |
| Copilot | `Write`, `Edit` object, `Edit` text | recorded |
| Local | `create_file`, `apply_patch` | recorded |
| Local | `replace_string_in_file`, `insert_edit_into_file`, `edit_notebook_file`, `multi_replace_string_in_file` | code |

**Completeness.** A known edit tool of Copilot or Local whose input the reader does not understand gives `complete:false` with the changes read so
far; a batch with one bad entry too. Claude Code and unknown hosts keep `null` for a missing path, so nothing changes there. `reason` comes from a closed list and never contains payload text.

**Patch grammar.** One line parser, a superset of both hosts' parsers:

- line ends are CRLF, LF and lone CR (Copilot's rule). Local splits on LF only, so a lone CR is ambiguous there: the reader still lists what it finds, and says
  `complete:false`;
- where an operation may start, a header is recognised after trimming; inside a hunk, a line starting with a space is content;
- an unprefixed or blank hunk line is context;
- a `<<EOF` wrapper is removed;
- an unknown line where an operation must start, an unknown `***` line, or a missing begin or end marker gives `complete:false`. Parsing goes on at the next
  header, so a later file is still found.

### b. The hooks

- **quickfix-scan**: for each change that is not a delete, scan each added run. One message with one block per file, at most ten files, then a count of
  the rest. One telemetry record per file, as today.
- **syntax-check**: every distinct `.mjs` file on disk after the edit, one after another. The registered timeout is 10 seconds. One deadline, 7.5 seconds after the hook starts,
  covers all files: each `node --check` child is killed at 5 seconds (today's limit) or at the deadline, whichever is first. That leaves 2.5 seconds for the shell and Node to
  start (measured 0.4, 8 runs) and for the output. Files not reached or killed are named as not checked, in at most ten names and a count. Normal cost is
  about 0.2 seconds a file (measured: whole hook, median 193 ms, 15 runs). One file in Claude Code behaves as today, silence on a timeout included.
- **Both**: `complete:false` adds the line "part of this edit could not be read, so it was NOT checked", also when nothing else was found. For one readable file the
  output is byte for byte today's.
- **synced-copy-guard**: judges `path` and `from` of every change. For a Copilot or Local edit event it always asks the reader; the first look stays as the
  shortcut for Claude Code and as the fallback when the library is missing, and accepts an indented header. If nothing is denied and the edit was not read completely, it
  gives its existing "NOT checked" warning, whether or not a protected path was seen (D5).
- **bash-grep-nudge**: Copilot's `Bash` follows the platform, as Local's terminal does: PowerShell rules and wording on Windows. For Copilot it names
  "grep (or rg)".
- Relative paths resolve against the event's `cwd`, else the process's.

A hook that finds an old library without `readToolEvent` treats it as absent: today's fallback path and its line on stderr.

### c. Sensitive paths (Security Considerations)

New in `scripts/lib/sensitive-paths.mjs`: `classifyEditedFiles(changes, {repoRoot})`, used by both content hooks before any scan or read. It returns one verdict per resolved
target path. "Sensitive" and "moved" belong to the target for the whole edit: a patch may move a sensitive file and then update it under its new name, or move it twice, and every later
change of that file inherits both. Each verdict is `resolveAndClassify` on the target. For a move it also judges the source, which is gone from the disk: its spelling, and its spelling under the resolved
parent folder. A source whose parent cannot be resolved is sensitive. A source that was itself a link with an innocent name cannot be recognised afterwards, so for every move
syntax-check prints only the new path and the line number, not Node's excerpt, and quickfix-scan prints only text the patch added (D6). One sensitive file is skipped alone and silently, as today; the others are still checked.

### d. The prompt hooks

- `formatPromptContext(host, text)` in `hook-host.mjs`: plain text for Claude Code and unknown hosts (unchanged bytes), `{additionalContext}` for Copilot, Claude's nested
  JSON for Local. `legacy-surface-advisory.mjs` uses it too.
- `detectHookHost` calls an event with no tool, a `timestamp` and a `transcript_path` Local. If Claude Code ever adds a `timestamp`, the
  nested JSON is a shape it documents.
- `.claude/hooks/arch-memory-check.mjs` is a port of the shell script: same triggers, same queries, same text. The two queries run side by side,
  each child killed at 8 seconds, which leaves 4 of the registered 12 for start-up and output; whatever answered in time is printed. `arch-memory-check.sh` only starts it. All three launch forms start the Node file.
- The existing shell test suite runs unchanged through the launcher, and the port is compared with the old script (taken from git) on the same stub answers.

## 6. Sustainability

- **Band-aid**: map the patch string to its first file. **Over-built**: a plug-in table of host adapters with a schema each.
  **Chosen**: one function over the shapes that were recorded, and an explicit "not checked" for the next unknown one.
- Assumption: VS Code keeps these shapes. When it does not, the hooks say "not checked" for an edit tool they know. An edit tool with a new name is still silent;
  a live retest after a VS Code update is what finds that.
- Manual edits, no script: few sites, each different.

## 7. Files

**Phase 1 — reader and tool hooks**: `scripts/lib/hook-host.mjs` (modify), `scripts/lib/sensitive-paths.mjs` (modify), `.claude/hooks/quickfix-scan.mjs` (modify),
`.claude/hooks/syntax-check.mjs` (modify), `.claude/hooks/synced-copy-guard.mjs` (modify), `.claude/hooks/bash-grep-nudge.mjs` (modify),
`tests/hook-host.test.mjs` (modify), `tests/synced-copy-guard.test.mjs` (modify), `tests/hook-edit-reader.test.mjs` (create),
`tests/fixtures/hook-payloads/copilot/patch-corpus.json` (create), `tests/fixtures/hook-payloads/copilot/pretooluse.edit-object.json` (create).

**Phase 2 — prompt hooks**: `.claude/hooks/arch-memory-check.mjs` (create), `.claude/hooks/arch-memory-check.sh` (modify),
`.claude/hooks/legacy-surface-advisory.mjs` (modify), `.claude/settings.json` (modify), `scripts/lib/sync-entry-lists.mjs` (modify),
`tests/hook-arch-memory-check.test.mjs` (modify), `tests/hook-launch-form.test.mjs` (modify), `tests/hook-lib-closure-synced.test.mjs` (modify).

**Phase 3 — documents**: `skills/fleet/references/vscode-hooks.md` (modify), `docs/reference/enforcement-mechanisms.md` (modify), `AGENTS.md` (modify),
`docs/plans/vscode-compatibility.md` (modify).

**Close-out (not a phase)**: `npm run skills:regenerate`, `npm run plans:index`, `npm run check`, `npm run guards:preflight`.

## 8. Risks and limits

- **A patch that fails half-way** fires no `PostToolUse`, so the files already changed are not checked. Documented (D4).
- **Shell writes** are not edits and stay outside every hook, as today.
- **Local and Claude Code show quick-fix and syntax messages to the user**, Copilot gives them to the model. Unchanged.
- **The reminder costs one embedding per matching prompt** in Copilot, as in Claude Code. `ARCH_MEMORY_HOOK_DISABLE=1` turns it off.
- **The runtime is not the window.** The coordinator retests there. Local's four `code` tools are not recorded.

## 9. Proof plan

Every row is a test seen failing first, except the last three.

| Outcome | Oracle | Pass condition |
|---|---|---|
| 1 | `patch-corpus.json`: patches with what the Copilot runtime did to the disk | for every applied patch the reader is complete and lists exactly the files added, modified, moved and deleted |
| 1 | real quickfix and syntax processes, per Copilot and Local edit tool, a two-file edit | both files reported; a clean edit is silent |
| 1 | an unchanged context line, a removed line and a deleted file that hold a pattern | silent |
| 1 | two added lines in distant hunks that only together form a pattern | silent |
| 1 | the guard on Copilot's `edit` object, an indented header and a CR-hidden header naming a synced copy | denied in Copilot's shape |
| 1 | INC-001: a patch with one sensitive file (by name, through a link, as a move source) and one ordinary broken file | the ordinary one is reported; nothing of the sensitive one appears in stdout, stderr or telemetry |
| 2 | unknown header, missing end marker, unknown object shape, a batch with one bad entry | "NOT checked", and the readable files are still checked |
| 1 | a sensitive file moved and then updated, or moved twice, in one patch | nothing of it is scanned or printed |
| 1 | a moved file whose content does not parse, its source once a link to a sensitive file | new path and line number only; no content in stdout, stderr or telemetry |
| 2 | a lone CR in a Local patch | "NOT checked", and the paths found are still judged |
| 2 | unreadable edit events with no protected path in sight, at the guard | the warning, in the host's shape |
| 2 | a hung `node --check` child, more files than the deadline allows, and a hung prompt query, each started through the registered launch string | the hook ends inside its registered timeout and names what was not checked |
| 2 | an old library without `readToolEvent` | the stderr line, and Claude's shape still works |
| 3 | the prompt hook as a process, per host | JSON for Copilot and Local that contains the callout; plain text for Claude Code |
| 1, 3 | consumer layout: the hooks and libraries from the sync closure in a temporary tree | same results |
| all | Claude Code snapshots | existing byte-for-byte tests unchanged; old and new prompt hook give equal bytes |
| 1, 3 | real use: the shipped `settings.json` in the Copilot runtime and the Claude extension binary | the model request holds each message |
| all | `npm test` in CI, `npm run check` | green |
