import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { powershellExe } from '../scripts/lib/powershell-exe.mjs';
import { REAP_WIN_ORPHANS_JS } from '../scripts/lib/fleet/reap.mjs';

const PF = 'C:\\Program Files';
const exe = (major) => `${PF}\\PowerShell\\${major}\\pwsh.exe`;
/** A fake Program Files: `dirs` maps a PowerShell folder name to whether it holds pwsh.exe. */
const fs = (dirs) => ({
  list: (d) => { if (d !== `${PF}\\PowerShell`) throw new Error('ENOENT'); return Object.keys(dirs); },
  exists: (p) => Object.entries(dirs).some(([n, has]) => has && p === exe(n)),
});

describe('powershellExe', () => {
  it('prefers PowerShell 7 by its absolute install path', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({ 7: true }), fresh: true }), exe(7));
  });

  it('takes the highest installed major, so a PowerShell 8 wins with no code change', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({ 7: true, 8: true }), fresh: true }), exe(8));
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({ 10: true, 9: true }), fresh: true }), exe(10), 'numeric, not string, order');
  });

  it('skips preview folders and folders without pwsh.exe', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({ 7: true, '8-preview': true, 9: false }), fresh: true }), exe(7));
  });

  it('falls back to Windows PowerShell 5.1 where no PowerShell 7+ is installed', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({}), fresh: true }), 'powershell.exe');
    assert.equal(powershellExe({ env: {}, list: () => ['7'], exists: () => true, fresh: true }), 'powershell.exe', 'no Program Files root');
    assert.equal(powershellExe({ env: { ProgramFiles: 'D:\\none' }, ...fs({ 7: true }), fresh: true }), 'powershell.exe', 'no PowerShell folder');
  });

  it('PowerShell 6 is never chosen: 6 alone falls back to 5.1, 6 beside 7 takes 7', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({ 6: true }), fresh: true }), 'powershell.exe');
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, ...fs({ 6: true, 7: true }), fresh: true }), exe(7));
  });

  it('a relative or drive-relative Program Files root is never searched', () => {
    for (const root of ['tools', 'C:tools', '.\\x']) {
      const looked = [];
      const out = powershellExe({ env: { ProgramFiles: root }, list: (d) => { looked.push(d); return ['7']; }, exists: () => true, fresh: true });
      assert.equal(out, 'powershell.exe', root);
      assert.deepEqual(looked, [], root);
    }
    assert.equal(powershellExe({ env: { ProgramFiles: '\\\\srv\\share' }, list: () => ['7'], exists: () => true, fresh: true }), '\\\\srv\\share\\PowerShell\\7\\pwsh.exe', 'a UNC root is fully qualified');
  });

  it('the 5.1 fallback is the absolute System32 path when SystemRoot is known', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF, SystemRoot: 'C:\\WINDOWS' }, ...fs({}), fresh: true }),
      'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    assert.equal(powershellExe({ env: { SystemRoot: 'WINDOWS' }, ...fs({}), fresh: true }), 'powershell.exe', 'a relative SystemRoot is not trusted');
  });

  it('finds the 64-bit install from a 32-bit process', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: 'C:\\Program Files (x86)', ProgramW6432: PF }, ...fs({ 7: true }), fresh: true }), exe(7));
  });

  it('finds a 32-bit install under Program Files (x86) from a 64-bit process', () => {
    const X86 = 'C:\\Program Files (x86)';
    const x86exe = `${X86}\\PowerShell\\7\\pwsh.exe`;
    assert.equal(powershellExe({
      env: { ProgramFiles: PF, ProgramW6432: PF, 'ProgramFiles(x86)': X86 },
      list: (d) => (d === `${X86}\\PowerShell` ? ['7'] : (() => { throw new Error('ENOENT'); })()),
      exists: (p) => p === x86exe, fresh: true,
    }), x86exe);
  });

  it('never resolves a bare pwsh through PATH', () => {
    const seen = [];
    const f = fs({ 7: false });
    powershellExe({ env: { ProgramFiles: PF, PATH: 'C:\\evil' }, list: f.list, exists: (p) => { seen.push(p); return false; }, fresh: true });
    assert.ok(seen.length > 0 && seen.every((p) => p.startsWith(`${PF}\\PowerShell\\`)));
  });

  it('a throwing existence check falls back instead of crashing', () => {
    assert.equal(powershellExe({ env: { ProgramFiles: PF }, list: () => ['7'], exists: () => { throw new Error('EPERM'); }, fresh: true }), 'powershell.exe');
  });

  it('the embedded orphan reaper launches the resolved PowerShell', () => {
    assert.ok(REAP_WIN_ORPHANS_JS.includes(`spawnSync(${JSON.stringify(powershellExe())},`));
    assert.doesNotMatch(REAP_WIN_ORPHANS_JS, /spawnSync\('powershell\.exe'/);
  });
});
