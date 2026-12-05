/**
 * @fileoverview A throwaway consumer repo with a FAKE vitest at node_modules/vitest/vitest.mjs, for driving
 * scripts/prepush-affected-tests.mjs end to end. The fake answers `list --changed` and `run` from a JSON script whose
 * path is in FAKE_VITEST_SCRIPT (outside the repo, so it never dirties the tree) and appends every invocation's argv
 * to the script's `log` file. It proves the CLI's logic; vitest's real contract is checked against the real runner
 * (docs/plans/prepush-affected-tests.md section 9).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const FAKE = `import fs from 'node:fs';
import path from 'node:path';
const script = JSON.parse(fs.readFileSync(process.env.FAKE_VITEST_SCRIPT, 'utf8'));
const argv = process.argv.slice(2);
fs.appendFileSync(script.log, JSON.stringify(argv) + '\\n');
const opt = (name) => { const a = argv.find((x) => x.startsWith(name + '=')); return a ? a.slice(name.length + 1) : null; };
const abs = (p) => path.resolve(process.cwd(), p);
if (argv[0] === 'list') {
  const l = script.list ?? {};
  if (l.touch) fs.writeFileSync(l.touch, 'written by the selector');
  if (l.hangMs) await new Promise((res) => setTimeout(res, l.hangMs));
  if (l.raw !== undefined) fs.writeFileSync(opt('--json'), l.raw);
  else if (!l.noFile) fs.writeFileSync(opt('--json'), JSON.stringify((l.files ?? []).map((f) => ({ file: abs(f) }))));
  process.exit(l.exit ?? 0);
}
if (argv[0] === 'run') {
  const r = script.run ?? {};
  if (r.touch) fs.writeFileSync(r.touch, 'written by the run');
  if (r.grandchildMarker) {
    const { spawn } = await import('node:child_process');
    const code = 'require("fs").writeFileSync(' + JSON.stringify(r.grandchildMarker + '.started') + ', "up"); setTimeout(() => require("fs").writeFileSync(' + JSON.stringify(r.grandchildMarker) + ', "alive"), ' + (r.grandchildAfterMs ?? 6000) + ')';
    spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  }
  if (r.sleepMs) await new Promise((res) => setTimeout(res, r.sleepMs));
  const targets = argv.filter((a, i) => i > 0 && !a.startsWith('-'));
  const files = r.files ?? targets.filter((t) => /\\.test\\./.test(t));
  const report = r.raw !== undefined ? r.raw : JSON.stringify({ numTotalTests: r.total ?? files.length, numPassedTests: r.passed ?? files.length,
    testResults: files.map((f) => ({ name: abs(f) })) });
  if (!r.noReport) fs.writeFileSync(opt('--outputFile.json'), report);
  process.exit(r.exit ?? 0);
}
process.exit(9);
`;

export const ZERO = '0'.repeat(40);

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/**
 * Build the fixture: a base commit on main, a feature commit changing `files`, the fake vitest installed (gitignored),
 * and `.audit-loop/prepush-tests.json` committed in the BASE commit.
 * @param {{config?: object|null, files?: Record<string, string|null>, packageJson?: object, extra?: Record<string, string>}} o
 *   `files` values: text to write, or null to delete
 */
export function makeConsumer({ config = undefined, files = { 'src/a.mjs': 'export const a = 2;\n' }, packageJson = { name: 'fx', version: '1.0.0', private: true }, extra = {} } = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'prepush-affected-'));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'fixture@example.invalid']);
  git(repo, ['config', 'user.name', 'Fixture']);
  git(repo, ['config', 'core.autocrlf', 'false']);
  const write = (rel, text) => { const p = path.join(repo, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
  write('.gitignore', 'node_modules/\n');
  write('package.json', `${JSON.stringify(packageJson, null, 2)}\n`);
  write('src/a.mjs', 'export const a = 1;\n');
  write('src/b.mjs', 'export const b = 1;\n');
  write('tests/a.test.mjs', "import '../src/a.mjs';\n");
  write('tests/b.test.mjs', "import '../src/b.mjs';\n");
  write('docs/guide.md', '# guide\n');
  const cfg = config === undefined
    ? { version: 1, ciSameHost: true, runner: 'vitest', filters: ['tests'], forceFullOn: ['package.json', 'vitest.config.*'], defaultBranches: ['main'] }
    : config;
  if (cfg !== null) write('.audit-loop/prepush-tests.json', typeof cfg === 'string' ? cfg : `${JSON.stringify(cfg, null, 2)}\n`);
  for (const [rel, text] of Object.entries(extra)) write(rel, text);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);
  const baseSha = git(repo, ['rev-parse', 'HEAD']);
  git(repo, ['checkout', '-q', '-b', 'feat']);
  for (const [rel, text] of Object.entries(files)) {
    if (text === null) git(repo, ['rm', '-q', rel]);
    else write(rel, text);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '--allow-empty', '-m', 'work']);
  const headSha = git(repo, ['rev-parse', 'HEAD']);
  write('node_modules/vitest/vitest.mjs', FAKE);
  const scriptPath = path.join(base, 'fake-script.json');
  const logPath = path.join(base, 'fake-log.jsonl');
  const setScript = (s) => fs.writeFileSync(scriptPath, JSON.stringify({ log: logPath, ...s }));
  setScript({});
  const calls = () => (fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const pushEnv = (over = {}) => ({
    AUDIT_PUSH_RANGE_BASE: baseSha, AUDIT_PUSH_RANGE_HEAD: headSha, AUDIT_PUSH_REMOTE_REF: 'refs/heads/feat',
    AUDIT_PUSH_PUBLISHED_REFS: '1', FAKE_VITEST_SCRIPT: scriptPath, ...over,
  });
  const dispose = () => fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  return { repo, baseSha, headSha, setScript, calls, pushEnv, write, git: (args) => git(repo, args), dispose };
}
