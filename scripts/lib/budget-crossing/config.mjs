/**
 * @fileoverview The second-crossing rule's consumer-owned policy: which baseline files hold size ceilings, where the
 * `{key: number}` map sits in each, the unit, and which files each key holds.
 *
 * The standard behind it (Louis, 2026-12-05): a cap is raised only for a credible, best-in-class engineering reason,
 * never just to get code in; when that happens the fix is structural first. This module only describes the budgets;
 * `evaluate.mjs` applies the rule. Plan: docs/plans/budget-second-crossing.md §2.1.
 *
 * Pure: no filesystem or git access.
 * @module scripts/lib/budget-crossing/config
 */
import { z } from 'zod';
import { canonicalizeEol } from '../file-io.mjs';
import { globToRegExp } from '../gate-provenance/registry.mjs';

/** Repo-relative path of the policy. Consumer-owned: no sync list names it. */
export const CONFIG_PATH = '.audit-loop/budget-crossings.json';

const MembersSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('path') }),
  z.strictObject({ kind: z.literal('globs'), globs: z.record(z.string(), z.array(z.string().min(1)).min(1)) }),
]);

const BudgetSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'lower-case letters, digits and dashes'),
  file: z.string().min(1),
  ceilings: z.string().regex(/^(\/[^/]*)+$/, 'a JSON pointer such as /files'),
  unit: z.enum(['lines', 'newlines', 'chars']),
  members: MembersSchema,
});

const NPM_RUN = /^npm run ([A-Za-z0-9][A-Za-z0-9:._-]*)$/;

/**
 * What a declaration's `by` names, in its closed grammar: `npm run <script>` exactly, or a plain repo-relative path.
 * Anything that starts with `npm` or holds whitespace must be the npm form, so a malformed command never passes as a
 * path. Pure; the caller verifies the thing exists.
 * @param {string} by
 * @returns {{kind: 'npm', script: string} | {kind: 'path', path: string} | {error: string}}
 */
export function parseDeclaredBy(by) {
  // Printed in the gate's output and passed to git: no control character (an ANSI escape, a NUL) gets either far.
  if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/.test(by)) return { error: `${JSON.stringify(by)} holds a control character` };
  if (/^npm(\s|$)/.test(by) || /\s/.test(by)) {
    const m = NPM_RUN.exec(by);
    return m ? { kind: 'npm', script: m[1] } : { error: `"${by}" is neither "npm run <script>" nor a path without spaces` };
  }
  if (by.startsWith('/') || /^[A-Za-z]:/.test(by) || by.includes('\\')) return { error: `"${by}" is not a repo-relative path with forward slashes` };
  if (by.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) return { error: `"${by}" has an empty, "." or ".." segment` };
  return { kind: 'path', path: by };
}

/**
 * A consumer whose own gate enforces the rule names it here instead of declaring budgets. The gate then measures
 * nothing and says who does, after checking that the named file or npm script exists at the head.
 */
// Printed inside the gate's own output: a control character (a newline, an ANSI escape) could forge a verdict line.
const printable = (field) => z.string().trim().min(1).refine((s) => !/[\u0000-\u001f\u007f-\u009f]/.test(s), `${field} must be one line of printable text`);
const AdoptedElsewhereSchema = z.strictObject({
  name: printable('name'),
  by: z.string().min(1).superRefine((by, c) => {
    const p = parseDeclaredBy(by);
    if (p.error) c.addIssue({ code: 'custom', message: p.error });
  }),
  reason: printable('reason'),
});

export const ConfigSchema = z.strictObject({
  _description: z.string().optional(),
  windowDays: z.number().int().positive().default(30),
  nearCeilingPct: z.number().positive().max(100).default(90),
  timeLimitMs: z.number().int().positive().default(30000),
  budgets: z.array(BudgetSchema).min(1).optional(),
  adoptedElsewhere: AdoptedElsewhereSchema.optional(),
}).superRefine((c, ctx) => {
  // One file says either "measured here" or "measured there", never both and never neither.
  if (!c.budgets === !c.adoptedElsewhere) {
    ctx.addIssue({ code: 'custom', message: 'declare exactly one of budgets (measured by this gate) or adoptedElsewhere (measured by another gate)' });
  }
});

/**
 * @param {string} text the config file's content
 * @returns {{ok: true, config: z.infer<typeof ConfigSchema>} | {ok: false, reason: string}}
 */
export function parseConfig(text) {
  let raw;
  try { raw = JSON.parse(text); } catch (e) { return { ok: false, reason: `not JSON (${e.message})` }; }
  const r = ConfigSchema.safeParse(raw);
  if (!r.success) {
    return { ok: false, reason: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
  }
  const seen = new Set();
  for (const b of r.data.budgets ?? []) {
    if (seen.has(b.id)) return { ok: false, reason: `duplicate budget id "${b.id}"` };
    seen.add(b.id);
  }
  return { ok: true, config: r.data };
}

/**
 * The `{key: number}` map a JSON pointer names inside a parsed baseline.
 * @param {unknown} json
 * @param {string} pointer RFC 6901
 * @returns {Record<string, number>}
 */
export function readCeilings(json, pointer) {
  let node = json;
  for (const raw of pointer.split('/').slice(1)) {
    const seg = raw.replaceAll('~1', '/').replaceAll('~0', '~');
    // Own properties only: `/files/__proto__` or `/constructor` must be "no map", never an inherited object.
    node = node !== null && typeof node === 'object' && Object.hasOwn(node, seg) ? node[seg] : undefined;
  }
  if (node === null || typeof node !== 'object' || Array.isArray(node)) throw new Error(`no map at ${pointer}`);
  for (const [k, v] of Object.entries(node)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${pointer}/${k} is not a number`);
  }
  return /** @type {Record<string, number>} */ ({ ...node });
}

/**
 * A file's size in a budget's unit: `lines` splits on `\n` as file-size-ratchet.mjs does (a file ending in a newline
 * is one more than `wc -l`), `newlines` counts `\n` bytes exactly as `wc -l` does (for ceilings measured that way),
 * `chars` folds CRLF first (skill-size-ratchet.mjs). Absent → 0.
 * @param {Buffer|null} buf
 * @param {'lines'|'newlines'|'chars'} unit
 */
export function measureSize(buf, unit) {
  if (!buf) return 0;
  if (unit === 'newlines') {
    let n = 0;
    for (const b of buf) if (b === 0x0a) n += 1;
    return n;
  }
  return unit === 'chars' ? canonicalizeEol(buf).toString('utf8').length : buf.toString('utf8').split('\n').length;
}

/**
 * The files a key holds, among `files`. `null` when the budget declares no member rule for the key (a census or a
 * split cannot be measured then; the caller reports `unmeasured`).
 * @param {{members: {kind: 'path'} | {kind: 'globs', globs: Record<string, string[]>}}} budget
 * @param {string} key
 * @param {Iterable<string>} files repo-relative, forward slashes
 * @returns {string[]|null}
 */
export function membersOf(budget, key, files) {
  const list = [...files];
  if (budget.members.kind === 'path') return list.includes(key) ? [key] : [];
  if (!Object.hasOwn(budget.members.globs, key)) return null;
  const globs = budget.members.globs[key];
  const res = globs.map(globRe);
  return list.filter((f) => res.some((re) => re.test(f.replaceAll('\\', '/'))));
}

const GLOB_CACHE = new Map();
/** A member glob as a segment-aware regex (`*` inside one segment, `**` across segments), compiled once. */
function globRe(glob) {
  if (!GLOB_CACHE.has(glob)) GLOB_CACHE.set(glob, globToRegExp(glob));
  return GLOB_CACHE.get(glob);
}

/** `.mjs` for `a/b.test.mjs`; '' when the basename has no dot. */
export function extensionOf(p) {
  const base = p.slice(p.lastIndexOf('/') + 1);
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(i) : '';
}

/**
 * Which budget key an evidence line names. `<budget-id>/<key>` is always accepted; a bare `<key>` only when exactly one
 * budget has it. A key may itself contain slashes (a path key), so both readings are tried, and two hits are ambiguous.
 * @param {string} name
 * @param {{budgets: Array<{id: string}>}} config
 * @param {Array<{budgetId: string, key: string}>} keys every key known on either side
 * @returns {{budgetId: string, key: string} | {ambiguous: true} | {unknown: true}}
 */
export function resolveEvidenceKey(name, config, keys) {
  const hits = [];
  const slash = name.indexOf('/');
  if (slash > 0) {
    const id = name.slice(0, slash);
    const rest = name.slice(slash + 1);
    if (config.budgets.some((b) => b.id === id)) {
      for (const k of keys) if (k.budgetId === id && k.key === rest) hits.push(k);
    }
  }
  for (const k of keys) if (k.key === name && !hits.includes(k)) hits.push(k);
  if (hits.length === 1) return { budgetId: hits[0].budgetId, key: hits[0].key };
  return hits.length ? { ambiguous: true } : { unknown: true };
}
