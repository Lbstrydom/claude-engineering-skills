import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { powershellExe } from '../scripts/lib/powershell-exe.mjs';
import { REAP_WIN_ORPHANS_JS } from '../scripts/lib/fleet/reap.mjs';

const PWSH = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';

describe('powershellExe', () => {
  it('prefers PowerShell 7 by its absolute install path', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: 'C:\\Program Files' }, exists: (p) => p === PWSH, fresh: true }), PWSH);
  });

  it('falls back to Windows PowerShell 5.1 where 7 is not installed', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: 'C:\\Program Files' }, exists: () => false, fresh: true }), 'powershell.exe');
    assert.equal(powershellExe({ env: {}, exists: () => true, fresh: true }), 'powershell.exe', 'no Program Files root: nothing to look in');
  });

  it('finds the 64-bit install from a 32-bit process', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: 'C:\\Program Files (x86)', ProgramW6432: 'C:\\Program Files' }, exists: (p) => p === PWSH, fresh: true }), PWSH);
  });

  it('never resolves a bare pwsh through PATH', () => {
    const seen = [];
    powershellExe({ env: { ProgramFiles: 'C:\\Program Files', PATH: 'C:\\evil' }, exists: (p) => { seen.push(p); return false; }, fresh: true });
    assert.ok(seen.every((p) => /^C:\\Program Files\\PowerShell\\7\\pwsh\.exe$/.test(p)));
  });

  it('a throwing existence check falls back instead of crashing', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: 'C:\\Program Files' }, exists: () => { throw new Error('EPERM'); }, fresh: true }), 'powershell.exe');
  });

  it('the embedded orphan reaper launches the resolved PowerShell', () => {
    assert.ok(REAP_WIN_ORPHANS_JS.includes(`spawnSync(${JSON.stringify(powershellExe())},`));
    assert.doesNotMatch(REAP_WIN_ORPHANS_JS, /spawnSync\('powershell\.exe'/);
  });
});
