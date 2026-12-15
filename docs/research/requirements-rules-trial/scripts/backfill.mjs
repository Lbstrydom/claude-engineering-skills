// node backfill.mjs <worktree> : replay ledger.json's history; per covered file, the commit its current rules were extracted from; is its content unchanged at HEAD?
import { execFileSync } from 'node:child_process';
const wt = process.argv[2]; const git = (...a) => execFileSync('git', a, { cwd: wt, encoding: 'utf8', maxBuffer: 1e9, stdio: ['ignore', 'pipe', 'ignore'] });
const P = '.requirements/ledger.json';
const commits = git('log', '--reverse', '--format=%H', 'HEAD', '--', P).trim().split('\n');
const sha = new Map(); let prev = new Map(), prevSha = null;
const sig = (l) => { const m = new Map(l.coveredFiles.map((f) => [f, []])); for (const r of l.requirements) for (const p of r.provenance) m.get(p.file)?.push(`${r.id}|${r.assertion}|${r.seenInRuns}`); return new Map([...m].map(([k, v]) => [k, v.sort().join('\n')])); };
for (const c of commits) { const l = JSON.parse(git('show', `${c}:${P}`)); const s = sig(l);
  if (l.extractionSourceSha !== prevSha) { let n = 0; for (const [f, v] of s) if (prev.get(f) !== v) { sha.set(f, l.extractionSourceSha); n++; } console.log(c.slice(0, 8), 'extraction', l.extractionSourceSha.slice(0, 8), 'files re-extracted', n); }
  prev = s; prevSha = l.extractionSourceSha; }
const tree = (c) => { try { return new Map(git('ls-tree', '-r', c).trim().split('\n').map((x) => { const [m, f] = x.split('\t'); return [f, m.split(' ')[2]]; })); } catch { return null; } };
const head = tree('HEAD'); const cache = new Map(); let same = 0, changed = 0, gone = 0, unk = 0; const ruleN = { same: 0, changed: 0, gone: 0 }; const l = JSON.parse(git('show', `HEAD:${P}`)); const st = new Map();
for (const f of prev.keys()) { const s = sha.get(f); if (!cache.has(s)) cache.set(s, tree(s)); const t = cache.get(s); const k = !head.has(f) ? 'gone' : !t ? 'unk' : t.get(f) === head.get(f) ? 'same' : 'changed'; st.set(f, k); if (k === 'same') same++; else if (k === 'changed') changed++; else if (k === 'gone') gone++; else unk++; }
console.log({ same, changed, gone, unk });
const rs = {}; for (const r of l.requirements) { const ks = new Set(r.provenance.map((p) => st.get(p.file) ?? 'uncovered')); const k = [...ks].sort().join('+') + ':' + r.status; rs[k] = (rs[k] || 0) + 1; } console.log(rs);
const landed = new Map(); let pv = new Map(), ps = null; for (const c of commits) { const x = JSON.parse(git('show', c + ':' + P)); const s = sig(x); if (x.extractionSourceSha !== ps) for (const [f, v] of s) if (pv.get(f) !== v) landed.set(f, c); pv = s; ps = x.extractionSourceSha; }
let strict = 0, rulesStrict = 0; const ok = new Set(); for (const [f, k] of st) if (k === 'same' && tree(landed.get(f)).get(f) === head.get(f)) { strict++; ok.add(f); } console.log('same at source, at landing commit and at HEAD:', strict);
const naive = tree(l.extractionSourceSha); if (naive) { let n = 0; for (const f of prev.keys()) if (head.has(f) && naive.get(f) === head.get(f) && st.get(f) === 'changed') n++; console.log('files the ledger-wide sha would wrongly call unchanged', n); }
