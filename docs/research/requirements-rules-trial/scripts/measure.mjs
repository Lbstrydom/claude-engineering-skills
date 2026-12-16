// node measure.mjs <worktree> <ledger.json> <groups.json> : rubric block size, unbounded and at 6,000.
import fs from 'node:fs'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { pathToFileURL } from 'node:url';
const [wt, ledgerFile, groupsFile] = process.argv.slice(2);
const lib = (p) => import(pathToFileURL(path.join(wt, 'scripts/lib', p)).href);
const { selectRubric } = await lib('requirements/context.mjs');
const { parseImports, resolveSpecifier } = await lib('module-graph.mjs');
const { estimateTokens } = await lib('repo-context.mjs');
const { partitionDiffScope } = await lib('diff-scope-admission.mjs');
const git = (...a) => execFileSync('git', a, { cwd: wt, encoding: 'utf8', maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'ignore'] });
const L = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
const wording = fs.readFileSync(path.join(path.dirname(groupsFile), 'wording.txt'), 'utf8').trim();
const repoFiles = new Set(git('ls-files').split('\n').filter(Boolean));
const FIXED = `<requirements_rubric>\n${wording}\n\n## In-scope invariants (enforce):\n</requirements_rubric>`;
const real = L.requirements.filter((r) => r.status === 'active' || r.status === 'inferred-only').map((r) => ({ ...r, was: r.status, status: 'active' }));
const covered = new Set(L.coveredFiles);
const scripts = [...repoFiles].filter((f) => f.startsWith('scripts/') && /\.(mjs|js|cjs|ts)$/.test(f));
const size = (f) => { try { return fs.statSync(path.join(wt, f)).size; } catch { return 0; } };
// Projection: each uncovered script borrows the rules of the covered script nearest to it in size.
const byFile = new Map(); for (const r of real) { const f = r.provenance[0]?.file; (byFile.get(f) || byFile.set(f, []).get(f)).push(r); }
const donors = scripts.filter((f) => covered.has(f) && byFile.has(f)).map((f) => [size(f), f]).sort((a, b) => a[0] - b[0]);
const proj = [];
for (const f of scripts.filter((x) => !covered.has(x))) {
  const s = size(f); const d = donors.reduce((b, c) => (Math.abs(c[0] - s) < Math.abs(b[0] - s) ? c : b));
  byFile.get(d[1]).forEach((r, i) => proj.push({ ...r, id: `${r.id}-P${proj.length}`, provenance: [{ file: f, anchor: '' }], appliesTo: [f] }));
}
console.log('rules shown-eligible', real.length, 'covered', covered.size, 'of which exist', [...covered].filter((f) => repoFiles.has(f)).length, 'scripts', scripts.length, 'uncovered scripts', scripts.filter((x) => !covered.has(x)).length, 'projected extra rules', proj.length, 'rules/covered file', (real.length / byFile.size).toFixed(1));
const importsOf = (targets, read) => { const s = new Set(); for (const t of targets) { let b; try { b = read(t); } catch { continue; } for (const spec of parseImports(b)) { const r = resolveSpecifier({ fromFile: t, specifier: spec, repoFiles }); if (r.kind === 'repo') s.add(r.resolved); } } return s; };
const measure = (rules, targets, imported) => {
  const all = selectRubric({ rules, targets, importedByTargets: imported, budgetTokens: 1e9, fixed: FIXED });
  const cut = selectRubric({ rules, targets, importedByTargets: imported, budgetTokens: 6000, fixed: FIXED });
  const rk = (l) => [0, 1, 2].map((k) => l.filter((x) => x.rank === k).length);
  return { tokens: estimateTokens(FIXED + all.section), n: all.inScope, byRank: rk(all.shown), omittedByRank: rk(cut.omitted), omitted: cut.omitted.length };
};
const q = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.max(0, Math.ceil(p * s.length) - 1)]; };
const med = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const report = (name, rows) => { const t = rows.map((r) => r.tokens); const over = rows.filter((r) => r.omitted).length; const sum = (k, i) => rows.reduce((a, r) => a + r[k][i], 0);
  console.log(`${name}: n=${rows.length} median ${med(t)} p90 ${q(t, 0.9)} max ${Math.max(...t)} | over 6000: ${over} (${(100 * over / rows.length).toFixed(0)}%) | in scope by rank ${[0, 1, 2].map((i) => sum('byRank', i))} omitted by rank ${[0, 1, 2].map((i) => sum('omittedByRank', i))}`); };
const inferredOnlyDirect = (targets, rules = real) => rules.filter((r) => r.was === 'active' || [...r.appliesTo, ...r.provenance.map((p) => p.file)].some((g) => targets.includes(g)));
const activeOnly = real.filter((r) => r.was === 'active');
const prs = git('log', '--first-parent', '--format=%H', `-${process.argv[5] || 40}`, 'HEAD').split('\n').filter(Boolean);
const out = { A: [], B: [], T: [], P: [], TP: [] }; let noCode = 0; const detail = [];
for (const c of prs) {
  const changed = git('diff', '--name-only', '--diff-filter=d', `${c}^1`, c).split('\n').filter(Boolean);
  const targets = partitionDiffScope({ files: changed }).auditable;
  if (!targets.length) { noCode++; continue; }
  const imp = importsOf(targets, (t) => git('show', `${c}:${t}`));
  const a = measure(real, targets, imp), p = measure([...real, ...proj], targets, imp);
  out.TP.push(measure(inferredOnlyDirect(targets, [...real, ...proj]), targets, imp)); out.A.push(a); out.P.push(p); out.T.push(measure(inferredOnlyDirect(targets), targets, imp)); out.B.push(measure(activeOnly, targets, imp));
  detail.push(`${c.slice(0, 8)} files ${targets.length} rules ${a.n} tok ${a.tokens} proj ${p.tokens}`);
}
console.log('PRs', prs.length, 'without auditable code', noCode); if (!process.argv[5]) console.log(detail.join('\n'));
report('PRs active only (today)', out.B); report('PRs inferred only for directly named files', out.T); report('PRs inferred only for directly named files, full script coverage', out.TP); report('PRs active+inferred', out.A); report('PRs active+inferred, full script coverage', out.P);
for (const [nm, k] of [['direct', out.T], ['direct full coverage', out.TP], ['active+inferred', out.A], ['full coverage', out.P]]) for (const lim of [6000, 8000, 10000, 12000, 16000, 20000, 24000, 30000]) console.log(nm, 'limit', lim, 'truncates', k.filter((r) => r.tokens > lim).length, '/', k.length);
const gs = JSON.parse(fs.readFileSync(groupsFile, 'utf8')); const G = [], GP = [], GT = [];
for (const g of gs) { const imp = importsOf(g, (t) => fs.readFileSync(path.join(wt, t), 'utf8')); G.push(measure(real, g, imp)); GP.push(measure([...real, ...proj], g, imp)); GT.push(measure(inferredOnlyDirect(g), g, imp)); }
report('groups as tested (inferred for named files)', GT); report('groups active+inferred', G); report('groups full coverage', GP); console.log(GT.map((x) => x.tokens), G.map((x) => x.tokens));
