/** @fileoverview doctor's `machine/host-env` verdict, over synthetic environments (no real machine state is read). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { evaluateHostEnv } from '../scripts/lib/doctor/host-env.mjs';
import { REGISTRY } from '../scripts/lib/doctor/registry.mjs';

const home = 'C:\\Users\\dev';
const FULL = {
  Path: 'C:\\Tools\\Git\\cmd;C:\\node', PATHEXT: '.EXE', APPDATA: 'a', LOCALAPPDATA: 'l', ComSpec: 'c', ProgramFiles: 'D:\\PF', SystemRoot: 'C:\\Windows',
};
const verdict = (env, files = [], platform = 'win32') => evaluateHostEnv({ platform, env, home, exists: (p) => files.includes(p) });
const blockOf = (detail) => JSON.parse(detail.slice(detail.indexOf('{'))).env;
const ON_PATH = ['C:\\Tools\\Git\\cmd\\git.exe', 'C:\\Tools\\Git\\bin\\bash.exe'];

describe('machine/host-env', () => {
  it('is registered, and as a machine probe so it can never gate', () => {
    assert.equal(REGISTRY.find((p) => p.id === 'machine/host-env')?.class, 'machine');
  });

  it('passes when nothing is missing, whatever case the names have', () => {
    assert.equal(verdict(FULL, ON_PATH).status, 'pass');
  });

  it('warns on the environment VS Code passes, and prints exactly the missing variables', () => {
    const { Path, SystemRoot } = FULL;
    const r = verdict({ Path, SystemRoot }, ON_PATH);
    assert.equal(r.status, 'warn');
    assert.deepEqual(blockOf(r.detail), {
      PATHEXT: '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC',
      APPDATA: 'C:\\Users\\dev\\AppData\\Roaming',
      LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local',
      COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
      PROGRAMFILES: 'C:\\Program Files',
      CLAUDE_CODE_GIT_BASH_PATH: 'C:\\Tools\\Git\\bin\\bash.exe',
    });
  });

  it('warns when Git Bash is nowhere, without inventing a path for it', () => {
    const r = verdict(FULL);
    assert.equal(r.status, 'warn');
    assert.match(r.detail, /Git Bash was not found/);
    assert.equal(r.detail.includes('{'), false, 'no block: there is no variable to add');
  });

  it('a configured path that does not exist does not count as Git Bash', () => {
    assert.equal(verdict({ ...FULL, CLAUDE_CODE_GIT_BASH_PATH: 'C:\\gone\\bash.exe' }).status, 'warn');
  });

  it('finds the standard and the per-user install when git is not on PATH', () => {
    const env = { ...FULL, Path: '' };
    assert.equal(verdict(env, ['D:\\PF\\Git\\bin\\bash.exe']).status, 'pass');
    assert.equal(verdict(env, ['l\\Programs\\Git\\bin\\bash.exe']).status, 'pass');
  });

  it('never prints PATH or an unrelated variable', () => {
    const r = verdict({ Path: 'C:\\private', MY_TOKEN: 'hunter2' });
    assert.doesNotMatch(r.detail, /private|hunter2|"PATH"/);
  });

  it('does not apply off Windows', () => {
    assert.equal(verdict({}, [], 'linux').status, 'not_applicable');
  });
});
