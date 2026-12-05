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
 * seen. The evaluation date is the later of the two commits' committer dates, capped at the present: a re-run gives the
 * same answer, and a commit dated in the future cannot stretch the gap. Every git subprocess runs under the remaining
 * time budget (`timeLimitMs`); running out is `unmeasured`, never a pass. Plan: docs/plans/budget-second-crossing.md.
 * @module scripts/lib/budget-crossing/evaluate
 */
import { CONFIG_PATH, parseConfig, readCeilings, measureSize, membersOf, extensionOf, resolveEvidenceKey, parseDeclaredBy } from './config.mjs';
import {
  GitReadError, isShallow, resolveCommit, mergeBase, commitDate, lsTree, entryAt, readBlobs, diffRaw, renames, commitMessages,
} from './git.mjs';
import { raiseEvents, eventsInWindow } from './history.mjs';
import { findOverrides, findCensusBlocks, buildImportIndex, isImporterScanned, censusRow, censusProblems, overrideLine } from './evidence.mjs';

/** Verdicts, worst last. `move`/`census`/`split`/`override` pass; `refused` and `unmeasured` block. */
export const VERDICTS = Object.freeze(['first', 'move', 'census', 'split', 'override', 'refused', 'unmeasured']);

const SHALLOW = 'shallow clone: the history is incomplete; run `git fetch --unshallow` (CI: `fetch-depth: 0`)';
const DEFAULT_TIME_LIMIT_MS = 30000;
const own = (map, key) => Object.hasOwn(map, key);

/** A runner that hands every subprocess the time left, and refuses to start one once it is gone. */
function boundedRun(run, clock, deadline) {
  return (args, o = {}) => {
    const left = deadline.at - clock();
    if (left <= 0) throw new GitReadError(`time limit exceeded before git ${args[0]}`);
    return run(args, { ...o, timeoutMs: left });
  };
}

/**
 * Which policy judges the change. The base wins whenever the head would loosen it; a head may only tighten:
 *   base budgets                 → base, measured (a PR cannot escape its own measurement)
 *   base none / declaration, head budgets → head, measured (`adopting`)
 *   base none / declaration, head declaration → head's declaration (a renamed gate updates `by` in the same PR)
 *   base declaration, head none  → base's declaration, noting that the head drops it
 *   either side invalid where it would apply, or a head that is invalid when the base is a declaration → invalid
 * @returns {{ok: true, policy: string, config: object|null, declaration: object|null} | {ok: false, reason: string}}
 */
function choosePolicy(baseCfg, headCfg) {
  const invalid = (side, c) => ({ ok: false, reason: `${CONFIG_PATH} at ${side} is invalid: ${c.reason}` });
  const declared = (cfg, at, headDrops = false) => ({ ...cfg.config.adoptedElsewhere, declaredAt: at, headDropsDeclaration: headDrops });
  if (baseCfg && !baseCfg.ok) return invalid('base', baseCfg);
  if (baseCfg?.config.budgets) return { ok: true, policy: 'base', config: baseCfg, declaration: null };
  // The base has no policy, or only a declaration: a valid head applies, an invalid head fails closed.
  if (headCfg && !headCfg.ok) return invalid('head', headCfg);
  if (headCfg?.config.budgets) return { ok: true, policy: 'adopting', config: headCfg, declaration: null };
  if (headCfg) return { ok: true, policy: 'elsewhere', config: headCfg, declaration: declared(headCfg, 'head') };
  if (baseCfg) return { ok: true, policy: 'elsewhere', config: baseCfg, declaration: declared(baseCfg, 'base', true) };
  return { ok: true, policy: 'none', config: null, declaration: null };
}

const GATE_MODES = new Set(['100644', '100755']);

/**
 * Checks that the declared gate exists at one revision (`where` names it in the text): a regular file at the path, or a
 * non-empty npm script in that revision's package.json. "Exists" is all it proves; the declared gate is not run. A false claim is `broken`; a git read that
 * fails throws GitReadError (could not check), so the two never share a reason.
 * @returns {{ok: true, check: string} | {ok: false, reason: string}}
 */
function verifyAt(ctx, sha, where) {
  const by = parseDeclaredBy(ctx.declaration.by);
  // A regular file only: a symlink is also a blob, but its content is link text, never the gate or the package file.
  const regularFile = (p) => {
    const e = entryAt(ctx.run, sha, p);
    if (!e) return { ok: false, reason: `${p} does not exist at ${where}` };
    if (e.type !== 'blob' || !GATE_MODES.has(e.mode)) return { ok: false, reason: `${p} at ${where} is ${e.type} mode ${e.mode}, not a regular file` };
    return { ok: true, id: e.id };
  };
  if (by.kind === 'path') {
    const f = regularFile(by.path);
    return f.ok ? { ok: true, check: `${by.path} is a committed file at ${where}` } : f;
  }
  const pkgFile = regularFile('package.json');
  if (!pkgFile.ok) return { ok: false, reason: `npm run ${by.script}: ${pkgFile.reason}` };
  let pkg;
  try { pkg = JSON.parse(blob(ctx, pkgFile.id).toString('utf8')); } catch (e) {
    if (e instanceof GitReadError) throw e;
    return { ok: false, reason: `npm run ${by.script}: package.json at ${where} is not JSON (${e.message})` };
  }
  if (pkg === null || typeof pkg !== 'object' || Array.isArray(pkg)) return { ok: false, reason: `npm run ${by.script}: package.json at ${where} is not a JSON object` };
  const script = pkg.scripts !== null && typeof pkg.scripts === 'object' && Object.hasOwn(pkg.scripts, by.script) ? pkg.scripts[by.script] : undefined;
  if (typeof script !== 'string' || !script.trim()) return { ok: false, reason: `npm run ${by.script}: package.json at ${where} defines no such script` };
  return { ok: true, check: `npm script "${by.script}" is defined at ${where}` };
}

/**
 * Checks the declared gate exists in what the merge would land, by the three-way rule for its one file (the gate, or
 * package.json for an npm script): if this change left that file exactly as at the merge-base, the merge takes the
 * destination's version, so it is checked at the base; otherwise this change's version wins, checked at the head.
 * Limit: when both sides edit package.json, the head's copy is read, not a line-level merge.
 */
function verifyDeclaration(ctx) {
  const by = parseDeclaredBy(ctx.declaration.by);
  const file = by.kind === 'path' ? by.path : 'package.json';
  const key = (e) => (e ? `${e.mode} ${e.id}` : null);
  const untouched = key(entryAt(ctx.run, ctx.headSha, file)) === key(entryAt(ctx.run, ctx.mb, file));
  return untouched
    ? verifyAt(ctx, ctx.baseSha, 'the base (this change leaves it as at the merge-base)')
    : verifyAt(ctx, ctx.headSha, 'the head');
}

/**
 * The declaration's outcome. Broken is a global `unmeasured` marked `brokenDeclaration`, so every surface that blocks on
 * an unmeasured gate blocks on it too.
 * @returns {{adoptedElsewhere: object, global: object|null}}
 */
function declarationOutcome(ctx) {
  const v = verifyDeclaration(ctx);
  const adoptedElsewhere = { ...ctx.declaration, verified: v.ok, check: v.ok ? v.check : v.reason };
  return v.ok
    ? { adoptedElsewhere, global: null }
    : { adoptedElsewhere, global: { verdict: 'unmeasured', brokenDeclaration: true, reason: `BROKEN DECLARATION: adoptedElsewhere names "${ctx.declaration.by}" — ${v.reason}` } };
}

/** One line for any surface: who enforces the rule, and that this gate measured nothing. */
export function describeAdoptedElsewhere(a) {
  return `ADOPTED ELSEWHERE: ${a.name} (${a.by}) is declared to enforce the second-crossing rule; this gate measured `
    + 'nothing and did not run it. '
    + `Declared in ${CONFIG_PATH}${a.declaredAt === 'base' ? ' at the base' : ''}: ${a.reason}`
    + `${a.headDropsDeclaration ? ' (the head removes the declaration; the base still applies to this change)' : ''}`;
}

/**
 * Opens the revisions, the policy and lazy caches for one evaluation.
 * @returns {{ok: true, ctx: object} | {ok: false, reason: string}}
 */
function openContext({ run, base, head, prBody = '', asOf = null, now = Date.now, deadline = null, started = 0 }) {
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
    const chosen = choosePolicy(baseCfg, headCfg);
    if (!chosen.ok) return chosen;
    const { policy, config, declaration } = chosen;
    if (deadline && config?.ok) deadline.at = started + config.config.timeLimitMs;
    const latest = Math.max(Date.parse(commitDate(run, headSha)), Date.parse(commitDate(run, baseSha)));
    const asOfIso = asOf ?? new Date(Math.min(latest, now())).toISOString();
    const text = `${commitMessages(run, mb, headSha)}\n${prBody}`;
    const ctx = {
      run, baseSha, headSha, mb, trees, policy, config: declaration ? null : config?.config ?? null, declaration,
      headConfig: headCfg?.ok ? headCfg.config : null, asOf: asOfIso, text, cache: {},
      headBudgets: new Map((headCfg?.ok ? headCfg.config.budgets ?? [] : []).map((b) => [b.id, b])),
    };
    return { ok: true, ctx };
  } catch (e) {
    if (e instanceof GitReadError) return { ok: false, reason: e.message };
    throw e;
  }
}

/** The member rule for a key: the policy's, or (for a key the policy does not know) the head config's. */
function memberRule(ctx, budget, key) {
  if (budget.members.kind === 'path' || own(budget.members.globs, key)) return budget;
  const headBudget = ctx.headConfig?.budgets?.find((b) => b.id === budget.id);
  return headBudget?.members.kind === 'globs' && own(headBudget.members.globs, key) ? headBudget : budget;
}

/** A key's members in one tree, computed once per (rule, key, tree). */
function membersIn(ctx, rule, key, tree) {
  ctx.cache.members ??= new Map();
  const k = `${rule === ctx.headBudgets?.get(rule.id) ? 'head' : 'policy'}|${rule.id}|${key}|${tree}`;
  if (!ctx.cache.members.has(k)) ctx.cache.members.set(k, membersOf(rule, key, ctx.trees[tree].keys()));
  return ctx.cache.members.get(k);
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

/** Changed files merge-base → head; blobs are read only for the rows a caller selects (never every changed blob). */
function changedRows(ctx) {
  ctx.cache.diff ??= diffRaw(ctx.run, ctx.mb, ctx.headSha);
  return ctx.cache.diff;
}

function renameList(ctx) {
  ctx.cache.renames ??= renames(ctx.run, ctx.mb, ctx.headSha);
  return ctx.cache.renames;
}

/**
 * A net-neutral move: the key grew in this diff, and files outside it of the same kind shrank by at least as much.
 * Sizes only; a commit message is never read. Credit is spent once across raised keys, as a FRACTION of each source
 * file's shrink, so a lines budget and a chars budget cannot both spend the same deletion. A renamed key is compared
 * with its predecessor's members (`mbKey`), so a rename alone is not growth. Only the member files and same-extension
 * candidates are read.
 * @returns {string|null} the reason when it is a move
 */
function netNeutralMove(ctx, rule, key, unit, mbKey = key) {
  const mbMembers = membersIn(ctx, mbKey === key ? rule : memberRule(ctx, rule, mbKey), mbKey, 'mb');
  const headMembers = membersIn(ctx, rule, key, 'head');
  if (!mbMembers || !headMembers) return null;
  const inMb = new Set(mbMembers);
  const inHead = new Set(headMembers);
  const exts = new Set([...mbMembers, ...headMembers].map(extensionOf));
  const mine = (p) => inHead.has(p) || inMb.has(p);
  const rows = changedRows(ctx).filter((r) => mine(r.path) || exts.has(extensionOf(r.path)));
  preloadBlobs(ctx, rows.flatMap((r) => [r.oldBlob, r.newBlob]));
  const size = (id) => measureSize(blob(ctx, id), unit);
  let growth = 0;
  const sources = [];
  for (const r of rows) {
    if (mine(r.path)) {
      growth += (inHead.has(r.path) ? size(r.newBlob) : 0) - (inMb.has(r.path) ? size(r.oldBlob) : 0);
    } else {
      const shrink = size(r.oldBlob) - size(r.newBlob);
      if (shrink > 0) sources.push({ file: r.path, shrink });
    }
  }
  if (growth <= 0) return null;
  ctx.cache.spent ??= new Map();
  const avail = sources.map((s) => ({ ...s, left: s.shrink * (1 - (ctx.cache.spent.get(s.file) ?? 0)) })).filter((s) => s.left > 0);
  if (avail.reduce((n, s) => n + s.left, 0) < growth) return null;
  let need = growth;
  const used = [];
  for (const s of avail.sort((a, b) => b.left - a.left || a.file.localeCompare(b.file))) {
    if (need <= 0) break;
    const take = Math.min(need, s.left);
    ctx.cache.spent.set(s.file, (ctx.cache.spent.get(s.file) ?? 0) + take / s.shrink);
    need -= take;
    used.push(`${s.file} -${Math.round(take)}`);
  }
  return `net-neutral move: +${growth} ${unit} here, covered by ${used.join(', ')}`;
}

function importIndex(ctx) {
  if (!ctx.cache.index) {
    const js = [...ctx.trees.head].filter(([p]) => isImporterScanned(p));
    preloadBlobs(ctx, js.map(([, id]) => id));
    ctx.cache.index = buildImportIndex(new Map(js.map(([p, id]) => [p, blob(ctx, id)])), ctx.trees.head.keys());
  }
  return ctx.cache.index;
}

/** @returns {Array<{file: string, size: number}>|null} the key's members at the head, measured */
function measuredMembers(ctx, rule, key, unit) {
  const files = membersIn(ctx, rule, key, 'head');
  if (!files) return null;
  preloadBlobs(ctx, files.map((f) => ctx.trees.head.get(f)));
  return files.map((f) => ({ file: f, size: measureSize(blob(ctx, ctx.trees.head.get(f)), unit) }));
}

/** A split: a file renamed out of K's base globs into a new key's globs, no overlap, the new key budgeted. */
function splitInto(ctx, budget, key, mbMap, headMap) {
  if (budget.members.kind !== 'globs' || !own(budget.members.globs, key)) return null;
  const inK = (p) => membersOf(budget, key, [p]).length === 1;
  for (const n of Object.keys(headMap).filter((k) => !own(mbMap, k) && k !== key)) {
    const rule = memberRule(ctx, budget, n);
    if (rule.members.kind !== 'globs' || !own(rule.members.globs, n)) continue;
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
  const now = membersIn(ctx, rule, key, 'head');
  if (!now?.length) return null;
  const moved = new Map(renameList(ctx).map((r) => [r.from, r.to]));
  for (const d of Object.keys(mbMap).filter((k) => !own(headMap, k))) {
    const was = membersIn(ctx, memberRule(ctx, budget, d), d, 'mb');
    if (!was?.length) continue;
    const mapped = new Set(was.map((f) => moved.get(f) ?? f));
    if (mapped.size === now.length && now.every((f) => mapped.has(f))) return d;
  }
  return null;
}

/**
 * The keys this change raises: above the merge-base value (or new), and above the destination's value where it has one.
 * A PR that re-raises a ceiling to a value main already reached adds no raise to the merge; main's raise is history.
 */
function raisedKeys(mb, head, base) {
  return Object.keys(head).filter((k) => (!own(mb, k) || head[k] > mb[k]) && (!own(base, k) || head[k] > base[k])).sort();
}

function judgeRaise(ctx, budget, key, mbMap, headMap, events, evidence) {
  const name = `${budget.id}/${key}`;
  const base = { budgetId: budget.id, key, name, from: own(mbMap, key) ? mbMap[key] : null, to: headMap[key] };
  const histKey = own(mbMap, key) ? key : (renamedFrom(ctx, budget, key, mbMap, headMap) ?? key);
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
  // Every evidence form is judged before a verdict is chosen: a census that fails (or cannot be measured) never hides
  // a valid split, and its diagnostic is kept for when nothing else carries the raise.
  let censusFailure = null;
  if (census) {
    const members = measuredMembers(ctx, rule, key, budget.unit);
    if (!members) censusFailure = { verdict: 'unmeasured', reason: `a census is claimed but ${name} has no member rule` };
    else if (!members.length) censusFailure = { verdict: 'unmeasured', reason: `a census is claimed but ${name} holds no files at the head` };
    else {
      const problems = censusProblems(census[1], members, importIndex(ctx));
      if (!problems.length) return { ...out, verdict: 'census', reason: `census of ${members.length} file(s)` };
      censusFailure = { verdict: 'refused', reason: `census does not match the head: ${problems.slice(0, 5).join('; ')}` };
    }
  }
  const split = splitInto(ctx, budget, key, mbMap, headMap);
  if (split) return { ...out, verdict: 'split', reason: split };
  if (censusFailure) return { ...out, ...censusFailure };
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
  const deadline = { at: started + DEFAULT_TIME_LIMIT_MS };
  const open = openContext({ ...opts, run: boundedRun(opts.run, clock, deadline), deadline, started });
  if (!open.ok) return { policy: null, asOf: null, results: [], global: { verdict: 'unmeasured', reason: open.reason } };
  const { ctx } = open;
  if (ctx.declaration) {
    try { return { policy: 'elsewhere', asOf: ctx.asOf, results: [], ...declarationOutcome(ctx) }; } catch (e) {
      if (!(e instanceof GitReadError)) throw e;
      return { policy: 'elsewhere', asOf: ctx.asOf, results: [], adoptedElsewhere: { ...ctx.declaration, verified: false, check: e.message }, global: { verdict: 'unmeasured', reason: e.message } };
    }
  }
  if (!ctx.config) return { policy: 'none', asOf: ctx.asOf, results: [], global: null };
  const results = [];
  try {
    const maps = new Map();
    for (const b of ctx.config.budgets) {
      try { maps.set(b.id, { mb: ceilingsAt(ctx, 'mb', b), head: ceilingsAt(ctx, 'head', b), base: ceilingsAt(ctx, 'base', b) }); } catch (e) {
        if (e instanceof GitReadError) throw e;
        results.push({ budgetId: b.id, key: null, name: b.id, verdict: 'unmeasured', reason: `${b.file} is not a readable baseline (${e.message})` });
      }
    }
    const keys = [...maps].flatMap(([id, m]) => [...new Set([...Object.keys(m.mb), ...Object.keys(m.head)])].map((key) => ({ budgetId: id, key })));
    const evidence = { keys, overrides: findOverrides(ctx.text), census: findCensusBlocks(ctx.text) };
    for (const b of ctx.config.budgets) {
      if (!maps.has(b.id)) continue;
      const { mb, head } = maps.get(b.id);
      if (ctx.trees.mb.has(b.file) && !ctx.trees.head.has(b.file)) {
        results.push({ budgetId: b.id, key: null, name: b.id, verdict: 'unmeasured', reason: `${b.file} is deleted in this change: removing a budget is the owner's decision, not a pass` });
        continue;
      }
      const raised = raisedKeys(mb, head, maps.get(b.id).base);
      if (!raised.length) continue;
      if (clock() > deadline.at) throw new GitReadError(`time limit ${ctx.config.timeLimitMs} ms exceeded`);
      const events = raiseEvents(ctx.run, ctx.baseSha, b);
      for (const key of raised) results.push(judgeRaise(ctx, b, key, mb, head, events, evidence));
    }
    if (clock() > deadline.at) throw new GitReadError(`time limit ${ctx.config.timeLimitMs} ms exceeded`);
  } catch (e) {
    if (!(e instanceof GitReadError)) throw e;
    return { policy: ctx.policy, asOf: ctx.asOf, results, global: { verdict: 'unmeasured', reason: e.message } };
  }
  return { policy: ctx.policy, asOf: ctx.asOf, results, global: null };
}

/**
 * The exit codes. Only 0 is a measured pass; 3 and 4 measured nothing and never read as one. 3 and 4 do not block a
 * ship, but a caller that treats every non-zero exit as failure must handle them explicitly.
 */
export const EXIT = Object.freeze({ PASS: 0, REFUSED: 1, UNMEASURED: 2, NOT_ADOPTED: 3, ADOPTED_ELSEWHERE: 4 });

/**
 * The exit code for a report: 0 measured pass, 1 refused, 2 could not check (including a broken declaration, and no
 * policy under `requireConfig`), 3 not adopted, 4 adopted elsewhere (a declaration is a config, so also under
 * `requireConfig`).
 * @param {{policy: string|null, results: object[], global: object|null}} report
 */
export function exitCodeFor(report, { requireConfig = false } = {}) {
  if (report.global) return EXIT.UNMEASURED;
  if (report.policy === 'none') return requireConfig ? EXIT.UNMEASURED : EXIT.NOT_ADOPTED;
  if (report.policy === 'elsewhere') return EXIT.ADOPTED_ELSEWHERE;
  if (report.results.some((r) => r.verdict === 'unmeasured')) return EXIT.UNMEASURED;
  return report.results.some((r) => r.verdict === 'refused') ? EXIT.REFUSED : EXIT.PASS;
}

/**
 * The exit code for a `candidates()` result, through the same rule as a judged run, so `--report` can never drift from
 * it (no policy is 3, or 2 under `requireConfig`; a declaration is 4; unmeasured is 2). Raised keys are not judged
 * here, so a measured report is 0.
 */
export function exitCodeForCandidates(c, opts = {}) {
  if (!c.ok) return EXIT.UNMEASURED;
  return exitCodeFor({ policy: c.policy, results: [], global: null }, opts);
}

/**
 * The same report as /fleet check findings (`{schemaVersion: 1, findings}`): refused and unmeasured block, an override
 * is a warning printed verbatim, everything else informs.
 */
export function fleetFindings(report, { requireConfig = false } = {}) {
  const findings = [];
  if (report.global) findings.push({ level: 'block', message: `budget second crossing: unmeasured — ${report.global.reason}` });
  if (report.policy === 'none') {
    findings.push(requireConfig
      ? { level: 'block', message: `budget second crossing: no ${CONFIG_PATH}` }
      : { level: 'info', message: `budget second crossing: NOT ADOPTED — no ${CONFIG_PATH}, nothing measured` });
  }
  if (report.policy === 'elsewhere' && !report.global) findings.push({ level: 'info', message: `budget second crossing: ${describeAdoptedElsewhere(report.adoptedElsewhere)}` });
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
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const deadline = { at: started + DEFAULT_TIME_LIMIT_MS };
  const open = openContext({ ...opts, run: boundedRun(opts.run, clock, deadline), deadline, started });
  if (!open.ok) return { ok: false, reason: open.reason };
  const { ctx } = open;
  if (ctx.declaration) {
    try {
      const d = declarationOutcome(ctx);
      if (d.global) return { ok: false, reason: d.global.reason, brokenDeclaration: true, adoptedElsewhere: d.adoptedElsewhere };
      return { ok: true, policy: 'elsewhere', asOf: ctx.asOf, adoptedElsewhere: d.adoptedElsewhere, raised: [], nearCeiling: [] };
    } catch (e) {
      if (!(e instanceof GitReadError)) throw e;
      return { ok: false, reason: e.message };
    }
  }
  if (!ctx.config) return { ok: true, policy: 'none', raised: [], nearCeiling: [] };
  const raised = [];
  const nearCeiling = [];
  try {
    for (const b of ctx.config.budgets) {
      const mb = ceilingsAt(ctx, 'mb', b);
      const head = ceilingsAt(ctx, 'head', b);
      const events = raiseEvents(ctx.run, ctx.baseSha, b);
      const last = (k) => (events.get(k) ?? []).reduce((m, e) => (!m || Date.parse(e.date) > Date.parse(m) ? e.date : m), null);
      for (const k of raisedKeys(mb, head, ceilingsAt(ctx, 'base', b))) {
        const inWindow = eventsInWindow(events.get(k) ?? [], ctx.asOf, ctx.config.windowDays).length > 0;
        raised.push({ name: `${b.id}/${k}`, from: own(mb, k) ? mb[k] : null, to: head[k], lastRaise: last(k), secondCrossing: inWindow });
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
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const deadline = { at: started + DEFAULT_TIME_LIMIT_MS };
  const open = openContext({ ...opts, base: opts.head, run: boundedRun(opts.run, clock, deadline), deadline, started });
  if (!open.ok) return { ok: false, reason: open.reason };
  const { ctx } = open;
  if (ctx.declaration) return { ok: false, reason: `adopted elsewhere (${ctx.declaration.name}, ${ctx.declaration.by}): ${CONFIG_PATH} declares no budgets here` };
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
