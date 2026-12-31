/**
 * @fileoverview A consumer's audit reads the consumer's change, not the skills bundle's own files (docs/plans/vscode-live-test-repairs.md
 * section 2.8). A real git repo stands in for a fresh install: bundle files untracked, one user file changed.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { execFileSync } from '../scripts/lib/child-process.mjs';
import { buildChangeRecord } from '../scripts/lib/audit/change-record.mjs';
import { mkdtemp, rmrf } from './helpers/fixtures.mjs';
import { git } from './lib/hook-test-helpers.mjs';

const ROOT = path.join(import.meta.dirname, '..');
const OWNED = ['.audit-loop/migrations/001_first.sql', '.windowed-views.json', '.claude/skills/plan/SKILL.md'];
const BOOKKEEPING = ['.sync-receipt.json', 'scripts/.sync-owned.json'];
let repo;

const write = (rel, text) => {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
};
const lines = (args) => execFileSync('git', args, { cwd: repo, encoding: 'utf-8' }).split('\n').filter(Boolean);
const record = (opts = {}) => buildChangeRecord({
  diffChanged: lines(['diff', '--name-only', 'HEAD']), untrackedFiles: lines(['ls-files', '--others', '--exclude-standard']),
  baseSha: 'HEAD', allowInfraScope: false, excludePatterns: [], applyExclusions: (f) => f, repoRoot: repo,
  run: (cmd, args, o) => execFileSync(cmd, args, { ...o, cwd: repo }), countLines: () => 1, ...opts,
});

before(() => {
  repo = mkdtemp('audit-owned-');
  git(['init', '-q', '-b', 'main'], repo);
  git(['config', 'user.email', 'a@b.c'], repo);
  git(['config', 'user.name', 'a'], repo);
  write('.gitignore', 'scripts/.claude-skills/\n.cache/\n');
  write('sync_config.py', 'x = 1\n');
  git(['add', '.gitignore', 'sync_config.py'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  write('sync_config.py', 'x = 2\n');
  write('tests/test_sync_config.py', 'assert True\n');
  for (const rel of OWNED) write(rel, 'select 1;\n');
  for (const rel of BOOKKEEPING) write(rel, JSON.stringify({ version: 1, paths: OWNED }));
  write('scripts/.claude-skills/lib/sync-config.mjs', 'export {};\n');
  write('.cache/sync_config.data.json', '{}\n');
});
after(() => rmrf(repo));

describe('--scope diff in a repo that received the bundle', () => {
  it('a fresh, uncommitted install: only the user\'s files are in scope, and the rest is recorded as left out', () => {
    const r = record();
    assert.deepEqual(r.candidates.sort(), ['sync_config.py', 'tests/test_sync_config.py']);
    assert.deepEqual(r.excluded.infra.sort(), [...OWNED, ...BOOKKEEPING].sort());
    assert.equal(r.changed.length, OWNED.length + BOOKKEEPING.length + 2, 'a file left out is still a changed file');
  });
  it('--allow-infra-scope still admits them', () => {
    assert.ok(record({ allowInfraScope: true }).candidates.includes(OWNED[0]));
  });
  it('without an ownership record nothing is left out: absence is not a claim', () => {
    const saved = fs.readFileSync(path.join(repo, BOOKKEEPING[1]));
    write(BOOKKEEPING[1], '{ not json');
    try {
      const { candidates } = record();
      for (const rel of [OWNED[0], ...BOOKKEEPING]) assert.ok(candidates.includes(rel), rel);
    } finally { fs.writeFileSync(path.join(repo, BOOKKEEPING[1]), saved); }
  });
});

describe('fuzzy plan-path discovery', () => {
  it('offers neither the bundle\'s files nor git-ignored ones', () => {
    const plan = '# Sync config\n\nChange the sync config script and its migrations.\n\n## Sync config\n';
    const url = new URL('../scripts/lib/plan-paths.mjs', import.meta.url).href;
    const out = execFileSync(process.execPath, ['--input-type=module', '-e',
      `import { extractPlanPaths } from ${JSON.stringify(url)}; process.stdout.write(JSON.stringify(extractPlanPaths(${JSON.stringify(plan)}).found))`],
    { cwd: repo, encoding: 'utf-8', env: { ...process.env, NODE_PATH: path.join(ROOT, 'node_modules') } });
    const found = JSON.parse(out);
    assert.ok(found.includes('sync_config.py'), `control: discovery ran (${out})`);
    assert.deepEqual(found.filter((f) => !/^(sync_config\.py|tests\/test_sync_config\.py)$/.test(f)), []);
  });
});
