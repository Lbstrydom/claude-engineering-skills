/**
 * @fileoverview The second-crossing rule, applied to one change: a size ceiling raised again within `windowDays` of
 * its last raise is refused unless the diff shows a net-neutral move, or the change carries a verified census, a
 * verified split, or the owner's override line.
 *
 * The standard (Louis, 2026-12-05): "when we raise a cap there is a genuine credible software development engineering
 * logic that is best in class and we don't just raise to get some code done, if that happens we need to fix
 * structurally first".
 *
 * Range: `base` is the destination tip and need not be an ancestor of `head`. What the change raises is the baseline
 * diff merge-base → head; history and policy come from `base`, so a raise that landed after the branch was cut is
 * seen. The evaluation date is the later of the two commits' committer dates (never the clock), so a re-run gives the
 * same answer. Plan: docs/plans/budget-second-crossing.md.
 * @module scripts/lib/budget-crossing/evaluate
 */
import { CONFIG_PATH, parseConfig, readCeilings, measureSize, membersOf, extensionOf, resolveEvidenceKey } from './config.mjs';
import {
  GitReadError, isShallow, resolveCommit, mergeBase, commitDate, lsTree, readBlobs, diffRaw, renames, commitMessages,
} from './git.mjs';
import { raiseEvents, eventsInWindow } from './history.mjs';
import { findOverrides, findCensusBlocks, buildImportIndex, isImportMeasured, censusRow, censusProblems, overrideLine } from './evidence.mjs';

/** Verdicts, worst last. `move`/`census`/`split`/`override` pass; `refused` and `unmeasured` block. */
export const VERDICTS = Object.freeze(['first', 'move', 'census', 'split', 'override', 'refused', 'unmeasured']);

const SHALLOW = 'shallow clone: the history is incomplete; run `git fetch --unshallow` (CI: `fetch-depth: 0`)';

/**
 * Opens the revisions, the policy and lazy caches for one evaluation.
 * @returns {{ok: true, ctx: object} | {ok: false, reason: string}}
 */
function openContext({ run, base, head, prBody = '', asOf = null }) {
  try {
    if (isShallow(run)) return { ok: false, reason: SHALLOW };
    const baseSha = resolveCommit(run, base);
    const headSha = resolveCommit(run, head);
    const mb = mergeBase(run, baseSha, headSha);
    const trees = { base: lsTree(run, baseSha), mb: lsTree(run, mb), head: lsTree(run, headSha) };
    const cfgBlobs = readBlobs(run, [trees.base.get(CONFIG_PATH), trees.head.get(CONFIG_PATH)]);
    const cfgAt = (t) => (t.get(CONFIG_PATH) ? parseConfig(cfgBlobs.get(t.get(CONFIG_PATH)).toString('utf8')) : null);
    const baseCfg = cfgAt(trees.base);
    const headCfg = cfgAt(trees.head);
    let policy = 'base';
    let config = baseCfg;
    if (!baseCfg) { policy = headCfg ? 'adopting' : 'none'; config = headCfg; }
    if (config && !config.ok) return { ok: false, reason: `${CONFIG_PATH} at ${policy === 'base' ? 'base' : 'head'} is invalid: ${config.reason}` };
    const dates = [commitDate(run, headSha), commitDate(run, baseSha)];
    const asOfIso = asOf ?? (Date.parse(dates[0]) >= Date.parse(dates[1]) ? dates[0] : dates[1]);
    const text = `${commitMessages(run, mb, headSha)}\n${prBody}`;
    const ctx = {
      run, baseSha, headSha, mb, trees, policy, config: config?.config ?? null,
      headConfig: headCfg?.ok ? headCfg.config : null, asOf: asOfIso, text, cache: {},
    };
    return { ok: true, ctx };
  } catch (e) {
    if (e instanceof GitReadError) return { ok: false, reason: e.message };
    throw e;
  }
}

/** The member rule for a key: the policy's, or (for a key the policy does not know) the head config's. */
function memberRule(ctx, budget, key) {
  if (budget.members.kind === 'path' || budget.members.globs[key]) return budget;
  const headBudget = ctx.headConfig?.budgets.find((b) => b.id === budget.id);
  return headBudget?.members.kind === 'globs' && headBudget.members.globs[key] ? headBudget : budget;
}

function blob(ctx, id) {
  if (!id) return null;
  ctx.cache.blobs ??= new Map();
  if (!ctx.cache.blobs.has(id)) for (const [k, v] of readBlobs(ctx.run, [id])) ctx.cache.blobs.set(k, v);
  return ctx.cache.blobs.get(id);
}

function preloadBlobs(ctx, ids) {
  ctx.cache.blobs ??= new Map();
  for (const [k, v] of readBlobs(ctx.run, [...ids].filter((id) => id && !ctx.cache.blobs.has(id)))) ctx.cache.blobs.set(k, v);
}

function ceilingsAt(ctx, tree, budget) {
  const id = ctx.trees[tree].get(budget.file);
  return id ? readCeilings(JSON.parse(blob(ctx, id).toString('utf8')), budget.ceilings) : {};
}

function changedRows(ctx) {
  if (!ctx.cache.diff) {
    ctx.cache.diff = diffRaw(ctx.run, ctx.mb, ctx.headSha);
    preloadBlobs(ctx, ctx.cache.diff.flatMap((r) => [r.oldBlob, r.newBlob]));
  }
  return ctx.cache.diff;
}

function renameList(ctx) {
  ctx.cache.renames ??= renames(ctx.run, ctx.mb, ctx.headSha);
  return ctx.cache.renames;
}

/**
 * A net-neutral move: the key grew in this diff, and files outside it of the same kind shrank by at least as much.
 * Sizes only; a commit message is never read. Credit is spent once across raised keys (`ctx.cache.spent`). A renamed
 * key is compared with its predecessor's members (`mbKey`), so a rename alone is not growth.
 * @returns {string|null} the reason when it is a move
 */
function netNeutralMove(ctx, rule, key, unit, mbKey = key) {
  const mbMembers = membersOf(mbKey === key ? rule : memberRule(ctx, rule, mbKey), mbKey, ctx.trees.mb.keys());
  const headMembers = membersOf(rule, key, ctx.trees.head.keys());
  if (!mbMembers || !headMembers) return null;
  const inMb = new Set(mbMembers);
  const inHead = new Set(headMembers);
  const exts = new Set([...mbMembers, ...headMembers].map(extensionOf));
  const size = (id) => measureSize(blob(ctx, id), unit);
  let growth = 0;
  const sources = [];
  for (const r of changedRows(ctx)) {
    if (inHead.has(r.path) || inMb.has(r.path)) {
      growth += (inHead.has(r.path) ? size(r.newBlob) : 0) - (inMb.has(r.path) ? size(r.oldBlob) : 0);
    } else if (exts.has(extensionOf(r.path))) {
      const shrink = size(r.oldBlob) - size(r.newBlob);
      if (shrink > 0) sources.push({ file: r.path, shrink });
    }
  }
  if (growth <= 0) return null;
  ctx.cache.spent ??= new Map();
  const avail = sources.map((s) => ({ ...s, left: s.shrink - (ctx.cache.spent.get(`${unit}:${s.file}`) ?? 0) })).filter((s) => s.left > 0);
  if (avail.reduce((n, s) => n + s.left, 0) < growth) return null;
  let need = growth;
  const used = [];
  for (const s of avail.sort((a, b) => b.left - a.left || a.file.localeCompare(b.file))) {
    if (need <= 0) break;
    const take = Math.min(need, s.left);
    ctx.cache.spent.set(`${unit}:${s.file}`, (ctx.cache.spent.get(`${unit}:${s.file}`) ?? 0) + take);
    need -= take;
    used.push(`${s.file} -${take}`);
  }
  return `net-neutral move: +${growth} ${unit} here, covered by ${used.join(', ')}`;
}

function importIndex(ctx) {
  if (!ctx.cache.index) {
    const js = [...ctx.trees.head].filter(([p]) => isImportMeasured(p));
    preloadBlobs(ctx, js.map(([, id]) => id));
    ctx.cache.index = buildImportIndex(new Map(js.map(([p, id]) => [p, blob(ctx, id)])), ctx.trees.head.keys());
  }
  return ctx.cache.index;
}

/** @returns {Array<{file: string, size: number}>|null} the key's members at the head, measured */
function measuredMembers(ctx, rule, key, unit) {
  const files = membersOf(rule, key, ctx.trees.head.keys());
  if (!files) return null;
  preloadBlobs(ctx, files.map((f) => ctx.trees.head.get(f)));
  return files.map((f) => ({ file: f, size: measureSize(blob(ctx, ctx.trees.head.get(f)), unit) }));
}

/** A split: a file renamed out of K's base globs into a new key's globs, no overlap, the new key budgeted. */
function splitInto(ctx, budget, key, mbMap, headMap) {
  if (budget.members.kind !== 'globs' || !budget.members.globs[key]) return null;
  const inK = (p) => membersOf(budget, key, [p]).length === 1;
  for (const n of Object.keys(headMap).filter((k) => !(k in mbMap) && k !== key)) {
    const rule = memberRule(ctx, budget, n);
    if (rule.members.kind !== 'globs' || !rule.members.globs[n]) continue;
    const inN = (p) => membersOf(rule, n, [p]).length === 1;
    if ([...ctx.trees.head.keys()].some((p) => inK(p) && inN(p))) continue;
    const moved = renameList(ctx).filter((r) => inK(r.from) && inN(r.to) && !inK(r.to));
    if (moved.length) return `split into ${budget.id}/${n}: ${moved.length} file(s) moved out (${moved.slice(0, 3).map((r) => r.to).join(', ')})`;
  }
  return null;
}

/** A key new at the head that holds exactly the (renamed) members of a key that disappeared inherits its history. */
function renamedFrom(ctx, budget, key, mbMap, headMap) {
  const rule = memberRule(ctx, budget, key);
  const now = membersOf(rule, key, ctx.trees.head.keys());
  if (!now?.length) return null;
  const moved = new Map(renameList(ctx).map((r) => [r.from, r.to]));
  for (const d of Object.keys(mbMap).filter((k) => !(k in headMap))) {
    const was = membersOf(memberRule(ctx, budget, d), d, ctx.trees.mb.keys());
    if (!was?.length) continue;
    const mapped = new Set(was.map((f) => moved.get(f) ?? f));
    if (mapped.size === now.length && now.every((f) => mapped.has(f))) return d;
  }
  return null;
}

function judgeRaise(ctx, budget, key, mbMap, headMap, events, evidence) {
  const name = `${budget.id}/${key}`;
  const base = { budgetId: budget.id, key, name, from: mbMap[key] ?? null, to: headMap[key] };
  const histKey = key in mbMap ? key : (renamedFrom(ctx, budget, key, mbMap, headMap) ?? key);
  const all = events.get(histKey) ?? [];
  const lastRaise = all.reduce((m, e) => (!m || Date.parse(e.date) > Date.parse(m) ? e.date : m), null);
  const inWindow = eventsInWindow(all, ctx.asOf, ctx.config.windowDays);
  const out = { ...base, lastRaise, inheritedFrom: histKey !== key ? histKey : null };
  if (!inWindow.length) return { ...out, verdict: 'first', reason: lastRaise ? `last raise ${lastRaise}, outside ${ctx.config.windowDays} days` : 'no earlier raise' };
  const rule = memberRule(ctx, budget, key);
  const move = netNeutralMove(ctx, rule, key, budget.unit, histKey);
  if (move) return { ...out, verdict: 'move', reason: move };
  const mine = (n) => {
    const r = resolveEvidenceKey(n, ctx.config, evidence.keys);
    return r.budgetId === budget.id && r.key === key;
  };
  const override = evidence.overrides.find((o) => mine(o.name) && o.reason.trim());
  if (override) return { ...out, verdict: 'override', reason: 'declared override (works on trust)', overrideLine: override.line };
  const census = [...evidence.census].find(([n]) => mine(n));
  if (census) {
    const members = measuredMembers(ctx, rule, key, budget.unit);
    if (!members) return { ...out, verdict: 'unmeasured', reason: `a census is claimed but ${name} has no member rule` };
    const problems = censusProblems(census[1], members, importIndex(ctx));
    if (!problems.length) return { ...out, verdict: 'census', reason: `census of ${members.length} file(s)` };
    return { ...out, verdict: 'refused', reason: `census does not match the head: ${problems.slice(0, 5).join('; ')}` };
  }
  const split = splitInto(ctx, budget, key, mbMap, headMap);
  if (split) return { ...out, verdict: 'split', reason: split };
  return {
    ...out, verdict: 'refused',
    reason: `raised again within ${ctx.config.windowDays} days (last ${inWindow.map((e) => e.date).sort().at(-1)}). `
      + 'A second crossing is censused and split by purpose, not raised: fix it structurally first. '
      + `Carry a census (--census ${name}), a split, or Louis's line \`${overrideLine(name)}\`.`,
  };
}

/**
 * Apply the rule to one change.
 * @param {{run: import('./git.mjs').RunGit, base: string, head: string, prBody?: string, asOf?: string|null,
 *   clock?: () => number}} opts
 * @returns {{policy: string|null, asOf: string|null, results: object[], global: {verdict: 'unmeasured', reason: string}|null}}
 */
export function evaluate(opts) {
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const open = openContext(opts);
  if (!open.ok) return { policy: null, asOf: null, results: [], global: { verdict: 'unmeasured', reason: open.reason } };
  const { ctx } = open;
  if (!ctx.config) return { policy: 'none', asOf: ctx.asOf, results: [], global: null };
  const results = [];
  try {
    const maps = new Map();
    for (const b of ctx.config.budgets) {
      try { maps.set(b.id, { mb: ceilingsAt(ctx, 'mb', b), head: ceilingsAt(ctx, 'head', b) }); } catch (e) {
        if (e instanceof GitReadError) throw e;
        results.push({ budgetId: b.id, key: null, name: b.id, verdict: 'unmeasured', reason: `${b.file} is not a readable baseline (${e.message})` });
      }
    }
    const keys = [...maps].flatMap(([id, m]) => [...new Set([...Object.keys(m.mb), ...Object.keys(m.head)])].map((key) => ({ budgetId: id, key })));
    const evidence = { keys, overrides: findOverrides(ctx.text), census: findCensusBlocks(ctx.text) };
    for (const b of ctx.config.budgets) {
      if (!maps.has(b.id)) continue;
      const { mb, head } = maps.get(b.id);
      const raised = Object.keys(head).filter((k) => !(k in mb) || head[k] > mb[k]).sort();
      if (!raised.length) continue;
      if (clock() - started > ctx.config.timeLimitMs) throw new GitReadError(`time limit ${ctx.config.timeLimitMs} ms exceeded`);
      const events = raiseEvents(ctx.run, ctx.baseSha, b);
      for (const key of raised) results.push(judgeRaise(ctx, b, key, mb, head, events, evidence));
    }
  } catch (e) {
    if (!(e instanceof GitReadError)) throw e;
    return { policy: ctx.policy, asOf: ctx.asOf, results, global: { verdict: 'unmeasured', reason: e.message } };
  }
  return { policy: ctx.policy, asOf: ctx.asOf, results, global: null };
}

/**
 * The exit code for a report: 0 pass, 1 refused, 2 could not check (or `requireConfig` with no policy).
 * @param {{policy: string|null, results: object[], global: object|null}} report
 */
export function exitCodeFor(report, { requireConfig = false } = {}) {
  if (report.global) return 2;
  if (report.policy === 'none') return requireConfig ? 2 : 0;
  if (report.results.some((r) => r.verdict === 'unmeasured')) return 2;
  return report.results.some((r) => r.verdict === 'refused') ? 1 : 0;
}

/**
 * The same report as /fleet check findings (`{schemaVersion: 1, findings}`): refused and unmeasured block, an override
 * is a warning printed verbatim, everything else informs.
 */
export function fleetFindings(report, { requireConfig = false } = {}) {
  const findings = [];
  if (report.global) findings.push({ level: 'block', message: `budget second crossing: unmeasured — ${report.global.reason}` });
  if (report.policy === 'none' && requireConfig) findings.push({ level: 'block', message: `budget second crossing: no ${CONFIG_PATH}` });
  for (const r of report.results) {
    const level = r.verdict === 'refused' || r.verdict === 'unmeasured' ? 'block' : r.verdict === 'override' ? 'warn' : 'info';
    findings.push({ level, message: `${r.name}: ${r.verdict} — ${r.reason}`, ...(r.overrideLine ? { evidence: r.overrideLine } : {}) });
  }
  return { schemaVersion: 1, findings };
}

/**
 * Candidates only, judging no evidence: the keys this change raises and their last raise, plus (with `paths`) the keys
 * at or above `nearCeilingPct` of their ceiling that hold any of those paths. For /plan and /audit-code context.
 * @param {{run: import('./git.mjs').RunGit, base: string, head: string, paths?: string[]}} opts
 */
export function candidates(opts) {
  const open = openContext(opts);
  if (!open.ok) return { ok: false, reason: open.reason };
  const { ctx } = open;
  if (!ctx.config) return { ok: true, policy: 'none', raised: [], nearCeiling: [] };
  const raised = [];
  const nearCeiling = [];
  try {
    for (const b of ctx.config.budgets) {
      const mb = ceilingsAt(ctx, 'mb', b);
      const head = ceilingsAt(ctx, 'head', b);
      const events = raiseEvents(ctx.run, ctx.baseSha, b);
      const last = (k) => (events.get(k) ?? []).reduce((m, e) => (!m || Date.parse(e.date) > Date.parse(m) ? e.date : m), null);
      for (const k of Object.keys(head).filter((x) => !(x in mb) || head[x] > mb[x]).sort()) {
        const inWindow = eventsInWindow(events.get(k) ?? [], ctx.asOf, ctx.config.windowDays).length > 0;
        raised.push({ name: `${b.id}/${k}`, from: mb[k] ?? null, to: head[k], lastRaise: last(k), secondCrossing: inWindow });
      }
      if (!opts.paths?.length) continue;
      for (const [k, ceiling] of Object.entries(head)) {
        const rule = memberRule(ctx, b, k);
        const holds = opts.paths.some((p) => (rule.members.kind === 'path' ? p === k : membersOf(rule, k, [p])?.length === 1));
        if (!holds) continue;
        const members = measuredMembers(ctx, rule, k, b.unit) ?? [];
        const size = members.reduce((n, m) => n + m.size, 0);
        const pct = ceiling > 0 ? Math.round((size / ceiling) * 100) : 100;
        if (pct >= ctx.config.nearCeilingPct) nearCeiling.push({ name: `${b.id}/${k}`, size, ceiling, pct, lastRaise: last(k) });
      }
    }
  } catch (e) {
    if (!(e instanceof GitReadError)) throw e;
    return { ok: false, reason: e.message };
  }
  return { ok: true, policy: ctx.policy, asOf: ctx.asOf, raised, nearCeiling };
}

/**
 * The census block for a key at the head, measured, with `purpose: ?` for the author to fill in.
 * @returns {{ok: true, text: string} | {ok: false, reason: string}}
 */
export function censusFor(opts) {
  const open = openContext({ ...opts, base: opts.head });
  if (!open.ok) return { ok: false, reason: open.reason };
  const { ctx } = open;
  if (!ctx.config) return { ok: false, reason: `no ${CONFIG_PATH}` };
  try {
    const keys = ctx.config.budgets.flatMap((b) => Object.keys(ceilingsAt(ctx, 'head', b)).map((key) => ({ budgetId: b.id, key })));
    const r = resolveEvidenceKey(opts.name, ctx.config, keys);
    if (!r.budgetId) return { ok: false, reason: r.ambiguous ? `${opts.name} is ambiguous; use <budget-id>/<key>` : `${opts.name} is not a budget key` };
    const budget = ctx.config.budgets.find((b) => b.id === r.budgetId);
    const members = measuredMembers(ctx, memberRule(ctx, budget, r.key), r.key, budget.unit);
    if (!members) return { ok: false, reason: `${r.budgetId}/${r.key} has no member rule (declare its globs)` };
    const index = importIndex(ctx);
    return { ok: true, text: [`Budget-census: ${r.budgetId}/${r.key}`, ...members.map((m) => censusRow(m.file, m.size, index))].join('\n') };
  } catch (e) {
    if (!(e instanceof GitReadError)) throw e;
    return { ok: false, reason: e.message };
  }
}
