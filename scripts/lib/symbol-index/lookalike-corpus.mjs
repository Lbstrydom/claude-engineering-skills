/**
 * @fileoverview The live code corpus behind look-alike search: read the repo's own JS/TS files from the working tree and
 * parse their top-level functions and classes in process. No store, no embedding, no subprocess.
 *
 * Every file goes through `admitFile` BEFORE it is opened and `readAdmittedSource` reads exactly what was admitted, so a
 * symlink into a sensitive target never enters the corpus. A file refused by policy (or gone) is an exclusion; a file that
 * is too large, unreadable or does not parse is a gap, because the corpus is then smaller than the repo.
 *
 * @module scripts/lib/symbol-index/lookalike-corpus
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { admitFile, MAX_FILE_BYTES } from './file-admission.mjs';
import { readAdmittedSource, READ_OUTCOME } from './admitted-read.mjs';
import { enumerateFilesWithOwnership } from './file-enumeration.mjs';
import { isThinDelegate } from './thin-delegate.mjs';
import { signatureHash } from '../symbol-index.mjs';
import { parsePragmaLine, resolvePragmasToDefinitions } from '../duplicate-justification-pragma.mjs';

/** What the TypeScript parser reads, and the one definition callers pre-filter paths with; `.vue`/`.svelte` and Python are outside this corpus. */
export const SOURCE_EXT_RE = /\.(m?[jt]sx?|c[jt]s)$/;
const EXCERPT_PADDING_LINES = 2;
export const EXCERPT_MAX_CHARS = 3000;
/** String literals at least this long are not worth matching on as words. */
const MAX_WORD_STRING_CHARS = 40;
/** Admission refusals that are policy, not damage to the corpus. */
const POLICY_REFUSALS = new Set(['lexical-skip', 'resolution-failed', 'escaped-repo', 'sensitive', 'extension-not-allowlisted']);

let tsPromise = null;
/** The TypeScript compiler API that `ts-morph` ships, imported on first use. Rejects with `code: 'PARSER_UNAVAILABLE'`. */
export function loadTypeScript() {
  tsPromise ??= import('ts-morph').then((m) => m.ts, (cause) => {
    tsPromise = null;
    throw Object.assign(new Error('the TypeScript parser could not be loaded'), { code: 'PARSER_UNAVAILABLE', cause });
  });
  return tsPromise;
}

/** Top-level functions, classes and function-valued variables, as the symbol index extracts them. */
function declarationsOf(ts, sf) {
  const K = ts.SyntaxKind;
  const out = [];
  for (const st of sf.statements) {
    if (st.kind === K.FunctionDeclaration && st.body) {
      const name = st.name?.text || '(anonymous)';
      out.push({
        name, kind: 'function', node: st, root: st, dropExport: true,
        signature: `function ${st.name?.text || ''}(${st.parameters.map((p) => p.getText(sf)).join(',')})`,
        bodyText: st.body.getText(sf).slice(1, -1),
      });
    } else if (st.kind === K.ClassDeclaration) {
      const text = st.getText(sf);
      out.push({ name: st.name?.text || '(anonymous)', kind: 'class', node: st, root: st, dropExport: false, signature: `class ${st.name?.text || ''}`, bodyText: text });
    } else if (st.kind === K.VariableStatement) {
      for (const d of st.declarationList.declarations) {
        const init = d.initializer;
        if (!init || (init.kind !== K.ArrowFunction && init.kind !== K.FunctionExpression) || !d.name.text) continue;
        out.push({ name: d.name.text, kind: 'function', node: d, root: init, dropExport: false, signature: `const ${d.name.text} = ${K[init.kind]}`, bodyText: d.getText(sf) });
      }
    }
  }
  return out;
}

/**
 * The comparable content of one declaration. `kinds` is the token shape (bound names `v`, property names `.name`, other
 * identifiers `I`, strings `S`, numbers `N`, regexes `R`; the symbol's own name and comments are left out), `words` the
 * identifying leaves, `exact` the same token run with non-local names and literals verbatim.
 */
function featuresOf(ts, sf, { root, name, dropExport, kind }) {
  const wrapped = kind === 'function';
  const K = ts.SyntaxKind;
  const locals = new Set();
  const calls = new Set();
  const bind = (n) => {
    if (!n) return;
    if (n.kind === K.Identifier) locals.add(n.text);
    else if (n.elements) n.elements.forEach((e) => bind(e.name));
  };
  const scan = (n) => {
    if ((n.kind === K.Parameter || n.kind === K.VariableDeclaration || n.kind === K.BindingElement) && n.name) bind(n.name);
    if (n.kind === K.CallExpression) {
      const e = n.expression;
      const callee = e.kind === K.PropertyAccessExpression ? e.name.text : e.text;
      if (callee) calls.add(callee);
    }
    ts.forEachChild(n, scan);
  };
  scan(root);

  // The measured cutoffs were taken with function-like symbols wrapped as `const x = <fn>`, whose two tokens sit in every
  // such run; kept so the scores stay equal to the measured ones.
  const kinds = wrapped ? ['const', '='] : [];
  const exact = [];
  const localIds = new Map(); // locals numbered by first appearance, so `a - b` and `b - a` differ while a consistent rename does not
  const localId = (t) => { if (!localIds.has(t)) localIds.set(t, localIds.size); return `v${localIds.get(t)}`; };
  const words = new Set();
  // Nodes whose `name` is a property, not a reference: `{ x: v }` keeps `x` even when `x` is also a local.
  const keyed = new Set([K.PropertyAssignment, K.PropertyDeclaration, K.MethodDeclaration, K.GetAccessor, K.SetAccessor, K.PropertySignature, K.MethodSignature, K.JsxAttribute]);
  const strings = new Set([K.StringLiteral, K.NoSubstitutionTemplateLiteral, K.TemplateHead, K.TemplateMiddle, K.TemplateTail]);
  const walk = (n) => {
    const children = n.getChildren(sf);
    if (children.length === 0) {
      const t = n.getText(sf);
      if (!t) return;
      if (dropExport && n.parent === root && (n.kind === K.ExportKeyword || n.kind === K.DefaultKeyword)) return;
      if (n.kind === K.Identifier) {
        const prop = n.parent?.kind === K.PropertyAccessExpression && n.parent.name === n;
        // `{ x }` and `({ x }) =>` name a property AND a binding in one token: the property is content, so only `exact` carries it.
        const p = n.parent;
        const key = prop || (p?.name === n && keyed.has(p.kind)) || (p?.kind === K.BindingElement && p.propertyName === n);
        if (p?.name === n && (p.kind === K.ShorthandPropertyAssignment
          || (p.kind === K.BindingElement && !p.propertyName && !p.dotDotDotToken && p.parent?.kind === K.ObjectBindingPattern))) exact.push(`:${t}`);
        // The symbol's own name is left out, except as a property: `x.parse` inside `parse` is real content for `exact`.
        if (t === name) { if (key) exact.push(`.${t}`); return; }
        const local = !prop && locals.has(t);
        kinds.push(local ? 'v' : prop ? `.${t}` : 'I');
        exact.push(key ? `.${t}` : local ? localId(t) : `I:${t}`);
        if (!local) words.add(t);
      } else if (strings.has(n.kind)) {
        kinds.push('S'); exact.push(t);
        if (t.length < MAX_WORD_STRING_CHARS) words.add(`"${t.replace(/^['"`}]|['"`]$|\$\{$/g, '')}`);
      } else if (n.kind === K.RegularExpressionLiteral) {
        kinds.push('R'); exact.push(t); words.add(t);
      } else if (n.kind === K.NumericLiteral) {
        kinds.push('N'); exact.push(t); words.add(`#${t}`);
      } else { kinds.push(t); exact.push(t); }
      return;
    }
    for (const c of children) {
      if (c.kind >= K.FirstJSDocNode && c.kind <= K.LastJSDocNode) continue;
      walk(c);
    }
  };
  walk(root);
  const identity = crypto.createHash('sha1').update(exact.join('\u0000')).digest('hex');
  return { kinds, wrapperTokens: wrapped ? 2 : 0, words: [...words], calls: [...calls], identity };
}

/**
 * Which declaration each pragma in the file justifies, by the module's own resolution rules: the next declaration within the
 * gap limit, and a declaration claimed by more than one pragma is justified by none. Resolved against EVERY declaration
 * (thin delegates included), so a pragma above a skipped delegate is never handed to the function after it.
 * @returns {Map<number, {target:{file:string, symbolName:string}, reason:string}>} declaration index -> justification
 */
function justificationsOf(lines, decls) {
  const FILE = '';
  const pragmas = [];
  lines.forEach((line, i) => {
    const p = parsePragmaLine(line);
    if (p) pragmas.push({ pragmaFile: FILE, pragmaLine: i + 1, ...p });
  });
  const out = new Map();
  if (pragmas.length === 0) return out;
  const candidates = decls.map((d, i) => ({ filePath: FILE, symbolName: d.name, kind: d.kind, startLine: d.startLine, definitionId: String(i) }));
  for (const r of resolvePragmasToDefinitions(pragmas, candidates).resolved) {
    const cut = r.target.indexOf(':');
    out.set(Number(r.definitionId), { target: { file: r.target.slice(0, cut), symbolName: r.target.slice(cut + 1) }, reason: r.reason });
  }
  return out;
}

/**
 * Parse one file's text into its top-level symbols. Thin one-call delegates are skipped, as the symbol index skips them.
 *
 * @param {string} filePath repo-relative, forward slashes
 * @param {string} text
 * @returns {Promise<Array<{path:string, name:string, kind:'function'|'class', startLine:number, endLine:number, signatureHash:string,
 *   excerpt:string, justification:{target:{file:string, symbolName:string}, reason:string}|null, tokens:string[], tokenCount:number,
 *   words:string[], calls:string[], identity:string}>>}
 */
export async function parseSymbols(filePath, text) {
  const ts = await loadTypeScript();
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.ESNext, true);
  // createSourceFile recovers from syntax errors instead of throwing; a recovered tree would be compared as if it were the file.
  if (sf.parseDiagnostics?.length > 0) throw Object.assign(new Error(`${filePath}: ${sf.parseDiagnostics.length} syntax error(s)`), { code: 'PARSE_FAILED' });
  const lines = text.split('\n');
  const decls = declarationsOf(ts, sf).map((d) => ({ ...d, startLine: sf.getLineAndCharacterOfPosition(d.node.getStart(sf)).line + 1 }));
  const justifications = justificationsOf(lines, decls);
  const symbols = [];
  decls.forEach((d, i) => {
    if (d.kind === 'function' && isThinDelegate(d.bodyText)) return;
    const { startLine } = d;
    const endLine = sf.getLineAndCharacterOfPosition(d.node.end).line + 1;
    const f = featuresOf(ts, sf, d);
    symbols.push({
      path: filePath, name: d.name, kind: d.kind, startLine, endLine,
      signatureHash: signatureHash({ symbolName: d.name, signature: d.signature, bodyText: d.bodyText }),
      excerpt: excerptOf(lines, startLine, endLine),
      justification: justifications.get(i) ?? null,
      tokens: f.kinds, tokenCount: f.kinds.length - f.wrapperTokens, words: f.words, calls: f.calls, identity: f.identity,
    });
  });
  return symbols;
}

/** The declaration with its padding lines, cut at the limit; a padded text over the limit starts at the declaration, so a long line above cannot push it out. */
function excerptOf(lines, startLine, endLine) {
  const to = Math.min(lines.length, endLine + EXCERPT_PADDING_LINES);
  const padded = lines.slice(Math.max(0, startLine - 1 - EXCERPT_PADDING_LINES), to).join('\n');
  return (padded.length <= EXCERPT_MAX_CHARS ? padded : lines.slice(startLine - 1, to).join('\n')).slice(0, EXCERPT_MAX_CHARS);
}

/**
 * Admit, read and parse one repo file.
 * @returns {Promise<{status:'ok', symbols:object[]}|{status:'excluded'}|{status:'gap', reason:'too-large'|'unreadable'|'parse-failed'}>}
 */
export async function loadFileSymbols(repoRoot, rel, { includePath = () => true } = {}) {
  if (!SOURCE_EXT_RE.test(rel) || !includePath(rel)) return { status: 'excluded' };
  const abs = path.join(repoRoot, rel);
  const admission = admitFile(abs, { repoRoot });
  if (!admission.admitted) {
    if (POLICY_REFUSALS.has(admission.reason)) return { status: 'excluded' };
    if (admission.reason === 'stat-error') return admission.error?.code === 'ENOENT' ? { status: 'excluded' } : { status: 'gap', reason: 'unreadable' };
    return { status: 'gap', reason: admission.reason === 'size-cap' ? 'too-large' : 'unreadable' };
  }
  const read = readAdmittedSource(admission, { maxBytes: MAX_FILE_BYTES, readmit: () => admitFile(abs, { repoRoot }) });
  if (!read.ok) {
    if (read.outcome === READ_OUTCOME.SIZE_CAP) return { status: 'gap', reason: 'too-large' };
    if (read.outcome === READ_OUTCOME.READ_ERROR && read.detail === 'ENOENT') return { status: 'excluded' };
    return { status: 'gap', reason: 'unreadable' };
  }
  try {
    return { status: 'ok', symbols: await parseSymbols(rel, read.bytes.toString('utf8').replace(/^\uFEFF/, '')) };
  } catch (err) {
    if (err?.code === 'PARSER_UNAVAILABLE') throw err;
    return { status: 'gap', reason: 'parse-failed' };
  }
}

/**
 * Does a working-tree file mention a name? A word search over the admitted text, for a caller that must tell "the name is
 * gone" from "it was never a parsed function" (a constant, a method, a thin delegate).
 *
 * `absent` and `missing` are the only answers that say the name is not there; anything the policy refuses, the path
 * leaving the repo, or a file that cannot be read is `unknown`, never a claim.
 * @returns {{status:'missing'|'absent'|'found'|'unknown'}}
 */
export function findNameInFile(repoRoot, rel, name) {
  const root = path.resolve(repoRoot);
  const abs = path.resolve(root, rel);
  const back = path.relative(root, abs);
  if (back === '' || back.startsWith('..') || path.isAbsolute(back)) return { status: 'unknown' };
  // A path that does not exist is the only thing admission cannot say apart from a resolution failure, so ask the filesystem.
  try { fs.lstatSync(abs); } catch (err) { return { status: err?.code === 'ENOENT' ? 'missing' : 'unknown' }; }
  const admission = admitFile(abs, { repoRoot });
  if (!admission.admitted) return { status: 'unknown' };
  const read = readAdmittedSource(admission, { maxBytes: MAX_FILE_BYTES, readmit: () => admitFile(abs, { repoRoot }) });
  if (!read.ok) return read.outcome === READ_OUTCOME.READ_ERROR && read.detail === 'ENOENT' ? { status: 'missing' } : { status: 'unknown' };
  const text = read.bytes.toString('utf8');
  const parts = String(name).split('.').filter(Boolean);
  if (parts.length === 0) return { status: 'unknown' };
  const word = (w) => new RegExp(`(?<![\\w$])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w$])`).test(text);
  return { status: parts.every(word) ? 'found' : 'absent' };
}

/**
 * Every symbol of the repo's own JS/TS files, as the working tree has them now.
 *
 * @param {{repoRoot: string, includePath?: (rel: string) => boolean}} opts
 * @returns {Promise<{symbols: object[], excluded: number, gaps: Array<{path:string, reason:string}>, degraded: false|string}>}
 *   `degraded` is the ownership scan's warning when git could not say which files the repo owns.
 */
export async function loadSymbols({ repoRoot, includePath = () => true }) {
  await loadTypeScript();
  const walk = enumerateFilesWithOwnership(repoRoot, null);
  const symbols = [];
  const gaps = [];
  let excluded = 0;
  for (const abs of walk.files) {
    const rel = path.relative(repoRoot, abs).split(path.sep).join('/');
    if (!SOURCE_EXT_RE.test(rel)) continue;
    const r = await loadFileSymbols(repoRoot, rel, { includePath });
    if (r.status === 'ok') symbols.push(...r.symbols);
    else if (r.status === 'excluded') excluded++;
    else gaps.push({ path: rel, reason: r.reason });
  }
  return { symbols, excluded, gaps, degraded: walk.degraded ? (walk.warning || 'ownership scan degraded') : false };
}
