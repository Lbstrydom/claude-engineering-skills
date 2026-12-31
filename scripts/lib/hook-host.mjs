/**
 * @fileoverview The ONE host oracle for the repo's hooks (VS Code cluster D,
 * docs/plans/vscode-compatibility.md §2, §7b Phase 4).
 *
 * Copilot runs `.claude/settings.json` hooks, but its tool-event payload and its
 * output contract differ from Claude Code's. Every hook asks this module; none
 * re-derives the host or re-parses a tool event.
 *
 * Exports:
 *   - `detectHookHost(payload)`        -> 'claude-code' | 'copilot' | 'vscode-local' | 'unknown'
 *   - `readToolEvent(payload)`         -> `{kind:'edit', changes, complete}` | `{kind:'shell',...}` | null
 *   - `formatHookOutput(host, event, kind, reason)` -> the stdout object, or null
 *   - `formatPromptContext(host, text)` -> the stdout text of a prompt hook
 *
 * Two invariants that shape every line below:
 *   1. `unknown` behaves EXACTLY as today (the Claude shape), so a misdetection
 *      fails toward current behaviour, never toward silence.
 *   2. A field this module does not know is never guessed. For Claude Code and unknown hosts it yields `null` (the hook
 *      exits 0 with no output); for a known edit tool of Copilot or Local it yields `complete:false`, which the hooks
 *      report as not checked. Copilot's `tool_input` field names are not published; Bash, Write, Edit and the patch
 *      text are mapped from recorded evidence.
 *
 * VS Code's Local harness (docs/plans/vscode-live-test-repairs.md) sends Claude's envelope PLUS a `timestamp`, and
 * reads Claude's output shape, so only its tool names tell it apart. `create_file`, `run_in_terminal` and
 * `apply_patch` are mapped from recorded events (2026-12-31, VS Code 1.151.1); the other edit tools from that
 * version's own tool schemas. It ignores hook matchers, so every hook is started for every tool.
 *
 * Copilot's own patch tool arrives as an `Edit` whose `tool_input` IS the patch text (recorded 2026-11-30).
 *
 * This module returns RAW paths; the caller MUST run its sensitive-path short-circuit on them before any read or scan
 * (INC-001, `classifyEditedFiles`).
 *
 * @module scripts/lib/hook-host
 */

/** @typedef {'claude-code'|'copilot'|'vscode-local'|'unknown'} HookHost */
/**
 * @typedef {{kind:'add'|'update'|'delete'|'move', path:string, from?:string, added:string[]}} EditChange
 *   `move` has the target in `path` and the source in `from`.
 * @typedef {{kind:'edit', changes:EditChange[], complete:boolean, reason?:'unknown-input'|'patch-syntax'|'ambiguous-line-end'}
 *   | {kind:'shell', shell:'bash'|'powershell', command:string}} ToolEvent
 */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === 'string' && v.length > 0;

/** Local's own tools: names neither Claude Code nor Copilot uses. Value: the change's kind and its text field. */
const LOCAL_FILE_TOOLS = Object.freeze({
  create_file: { kind: 'add', text: 'content' },
  replace_string_in_file: { kind: 'update', text: 'newString' },
  insert_edit_into_file: { kind: 'update', text: 'code' },
  edit_notebook_file: { kind: 'update', text: 'newCode' },
});
const LOCAL_SHELL_TOOL = 'run_in_terminal';
const LOCAL_MULTI_REPLACE = 'multi_replace_string_in_file';
/** Copilot has a tool of this name too, so it needs the envelope as well. */
const PATCH_TOOL = 'apply_patch';
function isLocalTool(payload) {
  const name = payload.tool_name;
  if (typeof name !== 'string') return false;
  return Object.hasOwn(LOCAL_FILE_TOOLS, name) || name === LOCAL_SHELL_TOOL || name === LOCAL_MULTI_REPLACE
    || (name === PATCH_TOOL && typeof payload.transcript_path === 'string');
}

/**
 * Classify the host from the documented envelope, and VS Code's Local harness from its tool names.
 *
 * `vscode-local`: one of Local's own tools, or `apply_patch` with a string `transcript_path`.
 * `copilot`: a string `timestamp` and `hook_event_name`, and NO `transcript_path`.
 * `claude-code`: a string `transcript_path` (Claude Code's envelope carries it).
 * Anything else — a bare test payload, a malformed value, a third host — is
 * `unknown`, which the hooks treat as the Claude shape.
 *
 * @param {unknown} payload parsed stdin JSON
 * @returns {HookHost}
 */
export function detectHookHost(payload) {
  if (!isObject(payload)) return 'unknown';
  if (isLocalTool(payload)) return 'vscode-local';
  // A prompt event names no tool. Local sends a timestamp AND a transcript path; Claude Code sends no timestamp.
  if (!Object.hasOwn(payload, 'tool_name') && nonEmptyString(payload.timestamp)
    && typeof payload.transcript_path === 'string') return 'vscode-local';
  const hasTranscript = Object.hasOwn(payload, 'transcript_path');
  if (typeof payload.transcript_path === 'string') return 'claude-code';
  if (
    !hasTranscript
    && typeof payload.timestamp === 'string' && payload.timestamp.length > 0
    && typeof payload.hook_event_name === 'string' && payload.hook_event_name.length > 0
  ) return 'copilot';
  return 'unknown';
}

const PATCH_BEGIN = '*** Begin Patch';
const PATCH_END = '*** End Patch';
const PATCH_END_OF_FILE = '*** End of File';
const PATCH_MOVE = '*** Move to: ';
const PATCH_OPERATIONS = Object.freeze([['*** Add File: ', 'add'], ['*** Update File: ', 'update'], ['*** Delete File: ', 'delete']]);
const HEREDOC_OPEN = /^<<(['"]?)EOF\1$/;

/** The patch's lines without a `<<EOF` wrapper and without blank lines around it. */
function patchLines(text) {
  const lines = text.split(/\r\n|\r|\n/);
  let start = 0;
  let end = lines.length;
  const trimBlank = () => {
    while (start < end && !lines[start].trim()) start++;
    while (end > start && !lines[end - 1].trim()) end--;
  };
  trimBlank();
  if (end - start > 1 && HEREDOC_OPEN.test(lines[start].trim()) && lines[end - 1].trim() === 'EOF') {
    start++;
    end--;
    trimBlank();
  }
  return lines.slice(start, end);
}

/** Collects the changes of one patch; `run` is the block of consecutive `+` lines being read. */
function patchBuilder() {
  const changes = [];
  let current = null;
  let run = [];
  const endRun = () => {
    const text = run.join('\n');
    if (current && text) current.added.push(text);
    run = [];
  };
  return {
    changes,
    endRun,
    add: (line) => { run.push(line); },
    start(kind, path) {
      endRun();
      current = { kind, path, added: [] };
      changes.push(current);
    },
    move(path) {
      Object.assign(current, { kind: 'move', from: current.path, path });
    },
    close() {
      endRun();
      current = null;
    },
  };
}

/**
 * One line parser for both hosts' patch grammars, a superset of each: when unsure it lists the extra path AND reports
 * the patch as incomplete. Linear in the size of the patch.
 *
 * @param {string} text
 * @param {{loneCrIsLineEnd: boolean}} opts false for a host that splits on LF only
 * @returns {{changes: object[], complete: boolean, reason?: string}}
 */
function parsePatch(text, { loneCrIsLineEnd }) {
  const lines = patchLines(text);
  const patch = patchBuilder();
  let state = 'none'; // 'none' | 'add' | 'head' (just after an Update header) | 'hunk'
  let broken = lines[0]?.trim() !== PATCH_BEGIN;
  let ended = false;

  for (let i = broken ? 0 : 1; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (ended && trimmed) broken = true;

    if (state === 'head') {
      state = 'hunk';
      if (trimmed.startsWith(PATCH_MOVE)) {
        const target = trimmed.slice(PATCH_MOVE.length).trim();
        if (target) patch.move(target);
        else broken = true;
        continue;
      }
    }

    const inHunk = state === 'hunk';
    // Inside a hunk a leading space means context, whatever follows it.
    const isMarker = trimmed.startsWith('***') && (!inHunk || !line.startsWith(' '));
    if (isMarker) {
      if (trimmed === PATCH_END_OF_FILE && inHunk) {
        patch.endRun();
        continue;
      }
      patch.close();
      state = 'none';
      if (trimmed === PATCH_END) {
        ended = true;
        continue;
      }
      const operation = PATCH_OPERATIONS.find(([header]) => trimmed.startsWith(header));
      const path = operation ? trimmed.slice(operation[0].length).trim() : '';
      if (path) {
        const kind = operation[1];
        patch.start(kind, path);
        if (kind === 'delete') patch.close();
        else state = kind === 'add' ? 'add' : 'head';
        continue;
      }
      broken = true;
      // A move line out of place still names a file.
      const stray = trimmed.startsWith(PATCH_MOVE) ? trimmed.slice(PATCH_MOVE.length).trim() : '';
      if (stray) {
        patch.start('update', stray);
        patch.close();
      }
      continue;
    }

    if (state === 'add') {
      if (line.startsWith('+')) patch.add(line.slice(1));
      else if (trimmed) broken = true;
    } else if (inHunk) {
      if (line.startsWith('+')) patch.add(line.slice(1));
      else patch.endRun();
    } else if (trimmed) {
      broken = true;
    }
  }
  patch.close();

  const result = { changes: patch.changes, complete: true };
  if (broken || !ended) Object.assign(result, { complete: false, reason: 'patch-syntax' });
  if (!loneCrIsLineEnd && /\r(?!\n)/.test(text)) Object.assign(result, { complete: false, reason: 'ambiguous-line-end' });
  return result;
}

const editEvent = (changes, complete = true) => (complete
  ? { kind: 'edit', changes, complete }
  : { kind: 'edit', changes, complete, reason: 'unknown-input' });

const patchEvent = (text, opts) => (typeof text === 'string'
  ? { kind: 'edit', ...parsePatch(text, opts) }
  : editEvent([], false));

/** A whole-file or replace tool of Copilot or Local: a path, and one text field that must be readable. */
function singleEdit(kind, path, text) {
  if (!nonEmptyString(path)) return editEvent([], false);
  const readable = typeof text === 'string';
  return editEvent([{ kind, path, added: readable && text ? [text] : [] }], readable);
}

function shellEvent(shell, command) {
  return nonEmptyString(command) && command.trim() ? { kind: 'shell', shell, command } : null;
}

const platformShell = (platform) => (platform === 'win32' ? 'powershell' : 'bash');

function readCopilot(payload, platform) {
  const raw = payload.tool_input;
  const input = isObject(raw) ? raw : {};
  switch (payload.tool_name) {
    case 'Bash':
      return shellEvent(platformShell(platform), input.command);
    case 'Write':
      return singleEdit('add', input.path, input.file_text);
    case 'Edit':
      // Copilot's patch tool arrives as an Edit whose input IS the patch text.
      return typeof raw === 'string'
        ? patchEvent(raw, { loneCrIsLineEnd: true })
        : singleEdit('update', input.path, input.new_str);
    default:
      return null;
  }
}

function readLocalBatch(replacements) {
  if (!Array.isArray(replacements)) return editEvent([], false);
  const changes = [];
  let complete = true;
  for (const entry of replacements) {
    const one = singleEdit('update', entry?.filePath, entry?.newString);
    changes.push(...one.changes);
    complete &&= one.complete;
  }
  return editEvent(changes, complete);
}

function readLocalTool(payload, platform) {
  const input = isObject(payload.tool_input) ? payload.tool_input : {};
  if (payload.tool_name === LOCAL_SHELL_TOOL) return shellEvent(platformShell(platform), input.command);
  if (payload.tool_name === PATCH_TOOL) return patchEvent(input.input, { loneCrIsLineEnd: false });
  if (payload.tool_name === LOCAL_MULTI_REPLACE) return readLocalBatch(input.replacements);
  // Deleting a notebook cell carries no text, and is still a complete edit of the notebook.
  if (payload.tool_name === 'edit_notebook_file' && input.editType === 'delete') return singleEdit('update', input.filePath, '');
  const { kind, text } = LOCAL_FILE_TOOLS[payload.tool_name];
  const value = input[text];
  // A notebook cell's source may be given as a list of lines.
  const lines = text === 'newCode' && Array.isArray(value) && value.every((l) => typeof l === 'string');
  return singleEdit(kind, input.filePath, lines ? value.join('\n') : value);
}

/** Claude Code's tools: a missing path is no event, a missing text is a path-only change. */
function claudeEdit(kind, path, text) {
  return nonEmptyString(path)
    ? editEvent([{ kind, path, added: typeof text === 'string' && text ? [text] : [] }])
    : null;
}

function readClaude(payload) {
  const input = isObject(payload.tool_input) ? payload.tool_input : {};
  switch (payload.tool_name) {
    case 'Bash':
      return shellEvent('bash', input.command);
    case 'PowerShell':
      return shellEvent('powershell', input.command);
    case 'Edit':
      return claudeEdit('update', input.file_path || input.filePath, input.new_string);
    case 'Write':
      return claudeEdit('add', input.file_path || input.filePath, input.content);
    case 'NotebookEdit':
      return claudeEdit('update', input.notebook_path, input.new_source);
    default:
      return null;
  }
}

/**
 * Read a tool event into the one shape the hooks consume.
 *
 * `added` is a list of separate text runs: the whole new text for a whole-file or replace tool, one run per block of
 * consecutive `+` lines for a patch. `add` means the whole content was given. `complete:false` means a known edit tool
 * of Copilot or Local sent something that could not be read, so the changes listed may not be all of them.
 * Copilot's and Local's events name no shell, so their terminal is read as the platform's default.
 *
 * @param {unknown} payload parsed stdin JSON
 * @param {{platform?: string}} [opts]
 * @returns {ToolEvent|null} null for anything that is not an edit or a shell call
 */
export function readToolEvent(payload, { platform = process.platform } = {}) {
  if (!isObject(payload)) return null;
  const host = detectHookHost(payload);
  if (host === 'copilot') return readCopilot(payload, platform);
  if (host === 'vscode-local' && isLocalTool(payload)) return readLocalTool(payload, platform);
  return readClaude(payload);
}

/**
 * Build the stdout object for a host. `claude-code`, `vscode-local` and `unknown` share one shape. There `systemMessage`
 * reaches only the person and `hookSpecificOutput.additionalContext` only the model, so a `context` message carries both.
 *
 * @param {HookHost} host
 * @param {'PreToolUse'|'PostToolUse'} event
 * @param {'deny'|'context'} kind `deny` is PreToolUse only; `context` is PostToolUse only
 * @param {string} reason the message text
 * @returns {object|null} null for an unsupported (event, kind) pair — emit nothing
 */
export function formatHookOutput(host, event, kind, reason) {
  const isDeny = event === 'PreToolUse' && kind === 'deny';
  const isContext = event === 'PostToolUse' && kind === 'context';
  if (!isDeny && !isContext) return null;
  if (host === 'copilot') {
    return isDeny
      ? { permissionDecision: 'deny', permissionDecisionReason: reason }
      : { additionalContext: reason };
  }
  return isDeny
    ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }
    : { systemMessage: reason, hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: reason } };
}

/**
 * The stdout STRING for text a prompt-event hook adds to the model. Claude Code and unknown hosts read plain text;
 * Copilot and Local read only their JSON shape and drop plain text.
 *
 * @param {HookHost} host
 * @param {string} text
 * @returns {string} '' when there is nothing to say
 */
export function formatPromptContext(host, text) {
  if (!text) return '';
  if (host === 'copilot') return JSON.stringify({ additionalContext: text });
  if (host === 'vscode-local') {
    return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text } });
  }
  return text;
}
