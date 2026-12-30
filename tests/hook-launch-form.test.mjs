/**
 * @fileoverview The registered hooks must START in every host, and a hook that cannot start must never block.
 *
 * Each handler in `.claude/settings.json` is launched the way its host launches it, not by calling the script directly:
 *   - Claude Code: `command` + `args`, no shell (or `command` through a shell when there are no `args`);
 *   - Copilot: the `powershell` string on Windows, the `bash` string elsewhere (it ignores `args`, and it DENIES a tool
 *     call whose preToolUse command exits non-zero).
 * The cut-down environment is the one VS Code's Claude agent host passes on Windows (microsoft/vscode issue 344072).
 * Off Windows those variables do not exist; there the subfolder cwd is what tells the forms apart.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawnSync } from '../scripts/lib/child-process.mjs';
import { IS_WIN, resolveGitBash } from './helpers/git-bash.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude', 'settings.json'), 'utf-8')).hooks;
const HANDLERS = Object.entries(HOOKS).flatMap(([event, groups]) => groups.flatMap((g) => g.hooks.map((h) => ({ event, h }))));
const nameOf = (h) => /hooks\/([\w-]+\.(?:mjs|sh))/.exec(JSON.stringify(h))[1];
const GUARD = HANDLERS.find(({ h }) => nameOf(h) === 'synced-copy-guard.mjs').h;
const OLD_GUARD = { type: 'command', command: 'node .claude/hooks/synced-copy-guard.mjs' };
const PROTECTED_FILE = path.join(REPO_ROOT, '.claude', 'skills', 'plan', 'SKILL.md');

const CUT = /^(PATHEXT|APPDATA|LOCALAPPDATA|COMSPEC|PROGRAMFILES.*|PROGRAMW6432|CLAUDE_CODE_GIT_BASH_PATH)$/i;
const pick = (keep) => Object.fromEntries(Object.entries(process.env).filter(([k]) => keep(k)));
const cutEnv = () => ({ ...pick((k) => !CUT.test(k)), SYNCED_COPY_GUARD_DISABLE: '' });
const fullEnv = () => ({ ...process.env, SYNCED_COPY_GUARD_DISABLE: '' });
/** An environment whose PATH names no folder at all, so neither `node` nor `bash` can be found. */
const noNodeEnv = () => ({ ...pick((k) => !/^path$/i.test(k)), PATH: path.join(REPO_ROOT, 'no-such-folder') });

const POWERSHELL = (IS_WIN ? ['pwsh.exe', 'powershell.exe'] : ['pwsh'])
  .flatMap((exe) => (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, exe)))
  .find((p) => fs.existsSync(p));
const BASH = IS_WIN ? resolveGitBash() : '/bin/bash';
const inShell = {
  powershell: (text, opts) => spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', text], opts),
  bash: (text, opts) => spawnSync(BASH, ['-c', text], opts),
};

const payload = (host, file) => JSON.stringify({
  ...(host === 'claude' ? { transcript_path: 't' } : { timestamp: '2026-12-30T00:00:00Z' }),
  hook_event_name: 'PreToolUse', tool_name: 'Write', cwd: REPO_ROOT,
  tool_input: host === 'claude' ? { file_path: file, content: 'x' } : { path: file, file_text: 'x' },
});

/** Claude Code without Git Bash: exec form when there are `args`, else the command text in PowerShell (`sh` off Windows). */
function asClaude(h, { env = cutEnv(), file = PROTECTED_FILE, cwd = path.join(REPO_ROOT, 'scripts') } = {}) {
  const opts = { cwd, env, input: payload('claude', file), encoding: 'utf-8' };
  const fill = (s) => s.replaceAll('${CLAUDE_PROJECT_DIR}', REPO_ROOT);
  if (h.args) return spawnSync(h.command, h.args.map(fill), opts);
  return inShell[IS_WIN ? 'powershell' : 'bash'](fill(h.command), opts);
}

/** Copilot: the shell-specific string, or `command` when there is none; cwd is the repository root. */
function asCopilot(h, shell, { env = fullEnv(), file = PROTECTED_FILE } = {}) {
  return inShell[shell](h[shell] ?? h.command, { cwd: REPO_ROOT, env, input: payload('copilot', file), encoding: 'utf-8' });
}

const shells = [['powershell', POWERSHELL], ['bash', BASH]];
const needs = (exe) => (exe ? false : 'that shell is not installed here');

describe('registered hooks start in every host', () => {
  it('Claude Code can still deny with the cut-down environment, from a subfolder', { skip: IS_WIN && needs(POWERSHELL) }, () => {
    const r = asClaude(GUARD);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(asClaude(GUARD, { file: path.join(REPO_ROOT, 'package.json') }).stdout, '', 'control: an ordinary file passes');
    const old = asClaude(OLD_GUARD);
    assert.notEqual(old.status, 0, 'control: the old form cannot start here');
    assert.equal(old.stdout.includes('deny'), false);
  });

  for (const [shell, exe] of shells) {
    it(`Copilot can still deny through its ${shell} string`, { skip: needs(exe) }, () => {
      const r = asCopilot(GUARD, shell);
      assert.equal(r.status, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).permissionDecision, 'deny');
      assert.equal(asCopilot(GUARD, shell, { file: path.join(REPO_ROOT, 'package.json') }).stdout.trim(), '');
    });

    it(`no hook blocks through its ${shell} string when node is not on PATH`, { skip: needs(exe) }, () => {
      assert.ok(HANDLERS.length >= 7, 'vacuous-pass guard');
      assert.notEqual(asCopilot(OLD_GUARD, shell, { env: noNodeEnv() }).status, 0, 'control: the old form fails, which Copilot reads as a deny');
      for (const { h } of HANDLERS) {
        const r = asCopilot(h, shell, { env: noNodeEnv() });
        assert.equal(r.status, 0, `${nameOf(h)}: ${r.stderr}`);
        assert.equal(r.stdout.trim(), '', nameOf(h));
      }
    });

    it(`a shell-form hook exits 0 in ${shell} when bash is not on PATH`, { skip: needs(exe) }, () => {
      const shellForm = HANDLERS.filter(({ h }) => !h.args);
      assert.equal(shellForm.length, 2);
      for (const { h } of shellForm) {
        const r = inShell[shell](h.command.replaceAll('${CLAUDE_PROJECT_DIR}', REPO_ROOT), { cwd: REPO_ROOT, env: noNodeEnv(), input: '{}', encoding: 'utf-8' });
        assert.equal(r.status, 0, `${nameOf(h)}: ${r.stderr}`);
      }
    });
  }
});

describe('every registration declares all three launch forms', () => {
  for (const { event, h } of HANDLERS) {
    it(`${event}: ${nameOf(h)}`, () => {
      assert.equal(h.onFailure, 'continue', 'a hook that cannot start must not block (Claude Code)');
      for (const shell of ['bash', 'powershell']) assert.match(h[shell] ?? '', /(^|; )exit 0$/, `${shell}: Copilot denies on a non-zero exit`);
      if (nameOf(h).endsWith('.mjs')) {
        assert.equal(h.command, 'node');
        assert.deepEqual(h.args, [`\${CLAUDE_PROJECT_DIR}/.claude/hooks/${nameOf(h)}`]);
      } else {
        assert.match(h.command, /; exit 0$/);
      }
    });
  }
});
