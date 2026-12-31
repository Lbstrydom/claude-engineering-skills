/**
 * @fileoverview The ONE host oracle for the repo's hooks (VS Code cluster D,
 * docs/plans/vscode-compatibility.md §2, §7b Phase 4).
 *
 * Copilot runs `.claude/settings.json` hooks, but its tool-event payload and its
 * output contract differ from Claude Code's. Every hook asks this module; none
 * re-derives the host or re-parses a tool event.
 *
 * Four exports:
 *   - `detectHookHost(payload)`        -> 'claude-code' | 'copilot' | 'vscode-local' | 'unknown'
 *   - `normaliseToolEvent(payload)`    -> `{kind:'file',...}` | `{kind:'shell',...}` | null
 *   - `editedPaths(payload)`           -> every path an edit names, multi-file edits included
 *   - `formatHookOutput(host, event, kind, reason)` -> the stdout object, or null
 *
 * Two invariants that shape every line below:
 *   1. `unknown` behaves EXACTLY as today (the Claude shape), so a misdetection
 *      fails toward current behaviour, never toward silence.
 *   2. A field this module does not know yields `null` (the hook exits 0 with no
 *      output, as before). Field names for Copilot `tool_input` are NOT published;
 *      Bash and Write are mapped from recorded evidence (Write: live pre- and
 *      post-tool events, 2026-12-05, one session on VS Code 1.148.0). Other
 *      shapes, including the Edit patch string, still normalise to `null`.
 *
 * VS Code's Local harness (docs/plans/vscode-live-test-repairs.md) sends Claude's envelope PLUS a `timestamp`, and
 * reads Claude's output shape, so only its tool names tell it apart. `create_file`, `run_in_terminal` and
 * `apply_patch` are mapped from recorded events (2026-12-31, VS Code 1.151.1); the other edit tools from that
 * version's own tool schemas. It ignores hook matchers, so every hook is started for every tool.
 *
 * Copilot's own patch tool arrives as an `Edit` whose `tool_input` IS the patch text (recorded 2026-11-30).
 *
 * Multi-file tools (both patch tools, `multi_replace_string_in_file`) normalise to `null`, so no hook sees a partial
 * patch and no path skips the sensitive-path check (INC-001). `editedPaths` names their paths for a hook that
 * judges paths only and reads no file. This module
 * returns a RAW `filePath`; the caller MUST run its sensitive-path short-circuit on
 * it before any read or scan.
 *
 * @module scripts/lib/hook-host
 */

/** @typedef {'claude-code'|'copilot'|'vscode-local'|'unknown'} HookHost */
/**
 * @typedef {{kind:'file', op:'edit'|'write', filePath:string, text?:string}
 *   | {kind:'shell', shell:'bash'|'powershell', command:string}} ToolEvent
 *   `text` is absent when the payload carries no text field; a path-only event is
 *   still a valid `file` event (syntax-check needs only the path).
 */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmptyString = (v) => typeof v === 'string' && v.length > 0;

/** Local's own tools: names neither Claude Code nor Copilot uses. Value: the edit's op and its text field. */
const LOCAL_FILE_TOOLS = Object.freeze({
  create_file: { op: 'write', text: 'content' },
  replace_string_in_file: { op: 'edit', text: 'newString' },
  insert_edit_into_file: { op: 'edit', text: 'code' },
  edit_notebook_file: { op: 'edit', text: 'newCode' },
});
const LOCAL_SHELL_TOOL = 'run_in_terminal';
const LOCAL_MULTI_REPLACE = 'multi_replace_string_in_file';
/** Copilot has a tool of this name too, so it needs the envelope as well. */
const PATCH_TOOL = 'apply_patch';
/** A patch's file headers. Content lines start with a space, `+` or `-`, so they never match. */
const PATCH_HEADER = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm;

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
  const hasTranscript = Object.hasOwn(payload, 'transcript_path');
  if (typeof payload.transcript_path === 'string') return 'claude-code';
  if (
    !hasTranscript
    && typeof payload.timestamp === 'string' && payload.timestamp.length > 0
    && typeof payload.hook_event_name === 'string' && payload.hook_event_name.length > 0
  ) return 'copilot';
  return 'unknown';
}

/**
 * Normalise a tool event to the one shape the hooks consume.
 *
 * Claude shape:
 *   Bash  -> `{kind:'shell', shell:'bash', command}`
 *   PowerShell -> `{kind:'shell', shell:'powershell', command}`
 *   Edit -> `{kind:'file', op:'edit', filePath, text?}`   (`text` = `new_string`)
 *   Write -> `{kind:'file', op:'write', filePath, text?}`  (`text` = `content`)
 * NotebookEdit -> `{kind:'file', op:'edit', filePath: notebook_path, text?}` (`text` = `new_source`)
 * `filePath` is `file_path` or `filePath`. A variant missing a REQUIRED field
 * (`command`, `filePath`) is `null`; a missing optional `text` is not.
 * Copilot: recorded Bash uses `command`; recorded Write uses `path` and `file_text`.
 * VS Code Local: `filePath` and a per-tool text field; the event does not name the shell, so it is
 * read as the platform's default (PowerShell on Windows, a POSIX shell elsewhere).
 *
 * @param {unknown} payload parsed stdin JSON
 * @param {{platform?: string}} [opts]
 * @returns {ToolEvent|null}
 */
export function normaliseToolEvent(payload, { platform = process.platform } = {}) {
  if (!isObject(payload)) return null;
  const input = isObject(payload.tool_input) ? payload.tool_input : {};
  if (detectHookHost(payload) === 'copilot') {
    if (payload.tool_name === 'Bash') {
      return nonEmptyString(input.command) && input.command.trim()
        ? { kind: 'shell', shell: 'bash', command: input.command }
        : null;
    }
    if (payload.tool_name === 'Write' && nonEmptyString(input.path)) {
      return typeof input.file_text === 'string'
        ? { kind: 'file', op: 'write', filePath: input.path, text: input.file_text }
        : { kind: 'file', op: 'write', filePath: input.path };
    }
    return null;
  }
  if (Object.hasOwn(LOCAL_FILE_TOOLS, String(payload.tool_name))) {
    if (!nonEmptyString(input.filePath)) return null;
    const { op, text } = LOCAL_FILE_TOOLS[payload.tool_name];
    const event = { kind: 'file', op, filePath: input.filePath };
    return typeof input[text] === 'string' ? { ...event, text: input[text] } : event;
  }
  switch (payload.tool_name) {
    case LOCAL_SHELL_TOOL:
      return nonEmptyString(input.command) && input.command.trim()
        ? { kind: 'shell', shell: platform === 'win32' ? 'powershell' : 'bash', command: input.command }
        : null;
    case 'Bash':
    case 'PowerShell':
      return nonEmptyString(input.command) && input.command.trim()
        ? { kind: 'shell', shell: payload.tool_name === 'Bash' ? 'bash' : 'powershell', command: input.command }
        : null;
    case 'Edit':
    case 'Write': {
      const filePath = input.file_path || input.filePath;
      if (!nonEmptyString(filePath)) return null;
      const op = payload.tool_name === 'Edit' ? 'edit' : 'write';
      const raw = op === 'edit' ? input.new_string : input.content;
      return typeof raw === 'string' ? { kind: 'file', op, filePath, text: raw } : { kind: 'file', op, filePath };
    }
    case 'NotebookEdit': {
      const filePath = input.notebook_path;
      if (!nonEmptyString(filePath)) return null;
      return typeof input.new_source === 'string'
        ? { kind: 'file', op: 'edit', filePath, text: input.new_source }
        : { kind: 'file', op: 'edit', filePath };
    }
    default:
      return null;
  }
}

const patchPaths = (text) => (typeof text === 'string'
  ? [...new Set([...text.matchAll(PATCH_HEADER)].map((m) => m[1].trim()).filter(Boolean))] : []);

/**
 * Every path an edit names, a move's target included; `[]` for anything that is not a recognised edit. For hooks that
 * judge PATHS only: a multi-file edit still has no `normaliseToolEvent`, so nothing scans part of one.
 *
 * @param {unknown} payload parsed stdin JSON
 * @returns {string[]} raw paths, in order, without repeats
 */
export function editedPaths(payload) {
  if (!isObject(payload)) return [];
  if (typeof payload.tool_input === 'string') return payload.tool_name === 'Edit' ? patchPaths(payload.tool_input) : [];
  if (detectHookHost(payload) !== 'vscode-local' || ![PATCH_TOOL, LOCAL_MULTI_REPLACE].includes(payload.tool_name)) {
    const event = normaliseToolEvent(payload);
    return event?.kind === 'file' ? [event.filePath] : [];
  }
  const input = isObject(payload.tool_input) ? payload.tool_input : {};
  if (payload.tool_name === PATCH_TOOL) return patchPaths(input.input);
  const named = Array.isArray(input.replacements) ? input.replacements.map((r) => r?.filePath) : [];
  return [...new Set(named.filter(nonEmptyString))];
}

/**
 * Build the stdout object for a host. `claude-code`, `vscode-local` and `unknown` reproduce
 * today's envelopes byte for byte once the caller `JSON.stringify`s the result.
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
    : { systemMessage: reason };
}
