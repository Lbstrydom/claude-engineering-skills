/**
 * The command lines in the host-tools reference work from PowerShell: the route binding holds for one command and is
 * put back, after a success and after a failure, and the journal line runs and refuses a second start
 * (docs/plans/skills-on-vscode.md §2.3, §9.1). The audit itself is replaced by a stand-in script: this tests the shell
 * forms, not a model call.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from '../scripts/lib/child-process.mjs';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readerOf } from './helpers/fixtures.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reference = readerOf(REPO)('docs/audit/shared-references/host-tools.md');
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0;
const skip = !hasPwsh && 'pwsh is not installed';
const fwd = (p) => p.split(path.sep).join('/');

function workspace(exitCode) {
  const dir = mkdtemp('host-tools-ps-');
  const stub = path.join(dir, 'stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; fs.writeFileSync(process.argv[process.argv.indexOf('--out') + 1], process.env.AUDIT_ROUTE ?? ''); process.exit(${exitCode});\n`);
  return { dir, stub };
}
const pwsh = (script) => spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', script], { cwd: REPO, encoding: 'utf8', env: { ...process.env, AUDIT_ROUTE: 'direct' } });

describe('host-tools reference in PowerShell', () => {
  const line = () => [...reference.matchAll(/```powershell\n([\s\S]*?)```/g)][0][1].trim();

  for (const exitCode of [0, 1]) {
    test(`route binding: azure inside the command, old value afterwards (command exit ${exitCode})`, { skip }, () => {
      const { dir, stub } = workspace(exitCode);
      const out = path.join(dir, 'r1.json');
      const cmd = line()
        .replace('node scripts/openai-audit.mjs plan PLAN_FILE --mode plan', () => `node '${fwd(stub)}'`)
        .replace('.audit/SID-r1-result.json', () => `'${fwd(out)}'`);
      assert.ok(cmd.includes(fwd(stub)), 'vacuous-pass guard: the documented line was rewritten to the stand-in');
      const r = pwsh(`${cmd}; Write-Output "after=$env:AUDIT_ROUTE"`);
      assert.equal(fs.readFileSync(out, 'utf8'), 'azure', r.stderr);
      assert.match(r.stdout, /after=direct/, r.stderr);
    });
  }

  test('the documented journal command: the audit it starts gets the approved route, and the same id is refused', { skip }, () => {
    const { dir, stub } = workspace(0);
    const out = path.join(dir, 'r1.json');
    const documented = [...reference.matchAll(/```powershell\n([\s\S]*?)```/g)].map((m) => m[1].trim()).find((b) => b.includes('run-heartbeat.mjs run '));
    const cmd = documented
      .replace('SID-r1-a1', 'ps-1')
      .replace(' -- node scripts/openai-audit.mjs plan PLAN_FILE --mode plan', () => ` --dir '${fwd(dir)}' -- node '${fwd(stub)}'`)
      .replace('.audit/SID-r1-result.json', () => `'${fwd(out)}'`);
    assert.ok(cmd.includes(' -- node ') && cmd.includes(fwd(stub)), 'the documented bare -- is what runs');
    const first = pwsh(`${cmd}; Write-Output "after=$env:AUDIT_ROUTE"`);
    assert.equal(fs.readFileSync(out, 'utf8'), 'azure', first.stderr);
    assert.match(first.stdout, /after=direct/, first.stderr);
    fs.rmSync(out, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    pwsh(cmd);
    assert.ok(!fs.existsSync(out), 'the refused start ran the command');
  });

  test('every documented command that starts an audit binds the route', () => {
    const starts = reference.split('\n').filter((l) => /openai-audit\.mjs (plan|code) /.test(l));
    assert.ok(starts.length >= 4, 'vacuous-pass guard');
    for (const l of starts) assert.match(l, /AUDIT_ROUTE/, l.slice(0, 80));
  });
});
