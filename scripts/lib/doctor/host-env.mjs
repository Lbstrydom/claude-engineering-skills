/**
 * @fileoverview doctor probe: can this Windows environment start the repo's hooks?
 *
 * VS Code's Claude agent host starts Claude Code with a short fixed variable list in Copilot-routed mode
 * (microsoft/vscode issue 344072): no PATHEXT, APPDATA, LOCALAPPDATA, COMSPEC or PROGRAMFILES. PowerShell then cannot
 * resolve `node` or `git`, and Claude Code may not find Git Bash. The documented workaround is an `env` block in the
 * USER's `~/.claude/settings.json`; this probe prints that block and never writes it.
 *
 * It judges the process it runs in, so it only says something about VS Code when it is run from the agent's own shell.
 *
 * @module scripts/lib/doctor/host-env
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const win = path.win32;

/** The variables that host leaves out, each with the value a standard Windows install gives it. */
const DEFAULTS = Object.freeze({
  PATHEXT: () => '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC',
  APPDATA: ({ home }) => win.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: ({ home }) => win.join(home, 'AppData', 'Local'),
  COMSPEC: ({ systemRoot }) => win.join(systemRoot, 'System32', 'cmd.exe'),
  PROGRAMFILES: ({ systemRoot }) => `${win.parse(systemRoot).root}Program Files`,
});

/** Windows variable names are case-insensitive, but only `process.env` itself behaves that way. */
function reader(env) {
  const byUpper = new Map(Object.entries(env).map(([k, v]) => [k.toUpperCase(), v]));
  return (name) => byUpper.get(name) || null;
}

/** An installed Git for Windows' bash.exe: beside a `git` on PATH, then the two standard install folders. */
function findGitBash(get, { home, systemRoot }, exists) {
  const roots = (get('PATH') ?? '').split(';').filter((d) => d && exists(win.join(d, 'git.exe'))).map((d) => win.dirname(d));
  roots.push(
    win.join(get('PROGRAMFILES') ?? DEFAULTS.PROGRAMFILES({ systemRoot }), 'Git'),
    win.join(get('LOCALAPPDATA') ?? DEFAULTS.LOCALAPPDATA({ home }), 'Programs', 'Git'),
  );
  return roots.map((r) => win.join(r, 'bin', 'bash.exe')).find(exists) ?? null;
}

/**
 * Pure verdict over an environment. `exists` answers for a regular FILE: a folder is not something Claude Code can start.
 *
 * @param {{platform: string, env: Record<string, string|undefined>, home: string, exists: (p: string) => boolean}} input
 * @returns {{status: 'pass'|'warn'|'not_applicable', detail: string}}
 */
export function evaluateHostEnv({ platform, env, home, exists }) {
  if (platform !== 'win32') return { status: 'not_applicable', detail: 'Windows only' };
  const get = reader(env);
  const places = { home, systemRoot: get('SYSTEMROOT') ?? 'C:\\Windows' };
  const missing = Object.keys(DEFAULTS).filter((name) => !get(name));
  const configured = get('CLAUDE_CODE_GIT_BASH_PATH');
  const badOverride = Boolean(configured) && !(win.basename(configured).toLowerCase() === 'bash.exe' && exists(configured));
  const gitBash = configured && !badOverride ? configured : findGitBash(get, places, exists);
  if (missing.length === 0 && gitBash && !badOverride) {
    return { status: 'pass', detail: `Git Bash at ${gitBash}; no variable missing in this shell (run doctor from the agent's own terminal to judge what the agent gets)` };
  }
  const block = Object.fromEntries(missing.map((name) => [name, DEFAULTS[name](places)]));
  if (gitBash && gitBash !== configured) block.CLAUDE_CODE_GIT_BASH_PATH = gitBash;
  const lines = [];
  if (missing.length) lines.push(`missing here: ${missing.join(', ')}.${missing.includes('PATHEXT') ? ' Without PATHEXT, PowerShell cannot find node or git.' : ''}`);
  if (badOverride) lines.push(`CLAUDE_CODE_GIT_BASH_PATH is not an existing bash.exe (${configured}).`);
  if (!gitBash) {
    lines.push('Git Bash was not found, so Claude Code runs shell-form hooks in PowerShell. Install Git for Windows, or set CLAUDE_CODE_GIT_BASH_PATH to an existing bash.exe.');
  }
  if (Object.keys(block).length) {
    lines.push(`merge this into your own ~/.claude/settings.json (check each value; doctor writes nothing), then start a new session:\n${JSON.stringify({ env: block }, null, 2)}`);
  }
  return { status: 'warn', detail: lines.join(' ') };
}

/** True for a regular file only; an unreadable path is not one. */
export function isRegularFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

export const HOST_ENV_PROBE = {
  id: 'machine/host-env',
  title: 'Windows variables and Git Bash the hooks need (VS Code can start Claude without them)',
  class: 'machine',
  fix: 'Follow the detail above. Put the variables in your USER settings, never in the project file, and never PATH or a secret.',
  run: () => evaluateHostEnv({ platform: process.platform, env: process.env, home: os.homedir(), exists: isRegularFile }),
};
