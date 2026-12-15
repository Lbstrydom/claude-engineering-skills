// Audit each patch of the trial, one arm at a time. One script for the four that were run by hand: they differed in two
// paths and in which patch set they read.
//
//   node run.mjs --data <folder with groups.json, patches/ and briefs/> --out <work folder> --tool <audit tool checkout>
//                --arm-root <prefix; the arm's own checkout is "<prefix><arm>"> --kind g|d <arm> <rep> [group...]
//
//   arm  none | today | refreshed | all | allw   (ledgers: see README; `allw` is `all` with the new wording, which is a
//                                                  property of --tool, not of the ledger)
//   kind g = the 28 planted bugs, brief.md for every group; d = the 28 deliberate changes, each group with its own brief
//
// The audit tool runs from an UNMODIFIED checkout (--tool); the patched files are only its subject. Every audit is written
// to <out>/results/<arm>-r<rep>-<kind><group>.json, which the collect scripts read. The ledger files named below are read
// from <out>. Spends money: one audit is about $0.10.
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); if (i === -1) return null; return args.splice(i, 2)[1]; };
const DATA = opt('--data'); const OUT = opt('--out'); const TOOL = opt('--tool'); const ARM_ROOT = opt('--arm-root'); const KIND = opt('--kind');
const [arm, rep, ...only] = args;
if (!DATA || !OUT || !TOOL || !ARM_ROOT || !['g', 'd'].includes(KIND) || !arm || !rep) {
  throw new Error('usage: run.mjs --data <dir> --out <dir> --tool <checkout> --arm-root <prefix> --kind g|d <arm> <rep> [group...]');
}
const LEDGER = { none: null, today: 'ledger-today.json', refreshed: 'ledger-refreshed.json', all: 'ledger-all.json', allw: 'ledger-all.json' };
if (!(arm in LEDGER)) throw new Error(`unknown arm ${arm}`);
const cwd = `${ARM_ROOT}${arm}`;
const git = (...a) => execFileSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 1e9 });
const groups = JSON.parse(fs.readFileSync(path.join(DATA, 'groups.json'), 'utf8'));
const env = { ...process.env, AUDIT_DB_URL: '', LEARNING_DISABLE: '1', MODEL_CATALOG_REFRESH: 'skip', AUDIT_NO_PREFLIGHT: '1' };

for (const n of only.length ? only.map(Number) : groups.map((_, i) => i + 1)) {
  const files = groups[n - 1];
  const tag = `${arm}-r${rep}-${KIND}${n}`;
  const result = path.join(OUT, 'results', `${tag}.json`);
  if (fs.existsSync(result)) { console.log(tag, 'exists'); continue; }
  fs.mkdirSync(path.join(OUT, 'results'), { recursive: true });
  git('checkout', '-q', 'HEAD', '--', 'scripts');
  const ledger = path.join(cwd, '.requirements/ledger.json');
  if (LEDGER[arm]) fs.copyFileSync(path.join(OUT, LEDGER[arm]), ledger); else fs.rmSync(ledger, { force: true });
  const patch = path.join(DATA, 'patches', `${KIND}${n}.patch`);
  git('apply', patch);
  const changed = git('diff', '--name-only', '--', 'scripts').trim().split('\n').sort().join();
  if (changed !== [...files].sort().join()) throw new Error(`${tag}: patch changed ${changed}`);
  const brief = path.join(DATA, 'briefs', KIND === 'g' ? 'brief.md' : `d${n}.md`);
  const r = spawnSync(process.execPath, [path.join(TOOL, 'scripts/openai-audit.mjs'), 'code', brief, '--scope', 'diff',
    '--files', files.join(), '--changed', files.join(), '--diff', patch, '--out', result], { cwd, env, encoding: 'utf8', maxBuffer: 1e9 });
  fs.writeFileSync(path.join(OUT, 'results', `${tag}.log`), r.stderr ?? '');
  const note = (r.stderr.match(/\[requirements\].*/g) || ['no rubric'])[0];
  let s = 'NO RESULT';
  try { const j = JSON.parse(fs.readFileSync(result, 'utf8')); s = `${j.verdict} findings ${j.findings?.length} $${j._usage?.costUsd ?? j._usage?.cost_usd} rubric ${JSON.stringify(j._requirementsRubric ?? null)}`; } catch { /* reported as NO RESULT */ }
  console.log(tag, 'exit', r.status, s, '|', note);
}
git('checkout', '-q', 'HEAD', '--', 'scripts');
