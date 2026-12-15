// node stale.mjs WORKTREE LEDGER SINCE [last N PRs]
// With a refresh every N days, how many of a PR's changed, covered files still have current rules at the PR's base?
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const [wt, ledgerFile, since] = process.argv.slice(2);
const git = (...a) => execFileSync('git', a, { cwd: wt, encoding: 'utf8', maxBuffer: 1e9 });
const ledger = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
const covered = ledger.coveredFiles;
const rulesOf = new Map();
for (const r of ledger.requirements) for (const f of new Set(r.provenance.map((p) => p.file))) rulesOf.set(f, (rulesOf.get(f) || 0) + 1);

const log = git('log', '--first-parent', '--format=%H %ct', `--since=${since}`, 'HEAD').trim().split('\n')
  .map((l) => l.split(' ')).map(([h, t]) => ({ h, t: Number(t) })).reverse();
const treeOf = (c) => new Map(git('ls-tree', '-r', c, 'scripts').trim().split('\n').map((l) => {
  const [meta, f] = l.split('\t');
  return [f, meta.split(' ')[2]];
}));
const trees = log.map((c) => treeOf(c.h));
const DAY = 86400;
const start = log[0].t;

for (const period of [1, 2, 3, 7]) {
  const s = { files: 0, fresh: 0, rules: 0, freshRules: 0, prs: 0, all: 0, none: 0, refreshes: 0, refreshed: 0 };
  for (let phase = 0; phase < period; phase++) {
    let snap = null;
    let next = start + phase * DAY;
    for (let i = 1; i < log.length; i++) {
      const base = trees[i - 1];
      while (log[i].t >= next) {
        if (snap) { s.refreshes++; s.refreshed += covered.filter((f) => base.get(f) && base.get(f) !== snap.get(f)).length; }
        snap = base;
        next += period * DAY;
      }
      if (!snap) continue;
      const changed = covered.filter((f) => base.get(f) && base.get(f) !== trees[i].get(f));
      if (!changed.length) continue;
      const current = changed.filter((f) => snap.get(f) === base.get(f));
      const sum = (l) => l.reduce((a, f) => a + (rulesOf.get(f) || 0), 0);
      s.prs++; s.files += changed.length; s.fresh += current.length; s.rules += sum(changed); s.freshRules += sum(current);
      if (current.length === changed.length) s.all++;
      if (!current.length) s.none++;
    }
  }
  const pct = (a, b) => `${(100 * a / b).toFixed(0)}%`;
  const per = s.refreshed / s.refreshes;
  console.log(`every ${period}d: changed covered files current ${pct(s.fresh, s.files)} (rules ${pct(s.freshRules, s.rules)}); PRs all current ${pct(s.all, s.prs)}, none current ${pct(s.none, s.prs)}; files per refresh ${per.toFixed(1)} = $${(per * 0.032).toFixed(2)}; per 30d $${(per * 0.032 * 30 / period).toFixed(2)}`);
}
console.log('commits', log.length, 'days', ((log.at(-1).t - start) / DAY).toFixed(1));
