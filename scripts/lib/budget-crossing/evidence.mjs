/**
 * @fileoverview The evidence a second crossing may carry: the owner override line and the census block.
 *
 * **The override works on trust.** Every session on this machine uses the same GitHub login, so nothing here can tell
 * who wrote `Budgets-override: <key> second crossing: <reason>`. It is Louis's line: agents never write it, and every
 * surface prints it verbatim as a DECLARED override so the human approving the landing sees it.
 *
 * **The census is measured, not read.** Each member file, its size and its static importer count are recomputed at the
 * head and compared; only `purpose` is the author's. Importers are counted over relative ESM `import`/`export from`
 * and string-literal `import()` in JS and TypeScript files (module-graph.mjs): scoped and static, with the file's own
 * unresolved relative specifiers on the same line. Only `.mjs`/`.js` members get a count; CommonJS `require()` is
 * not read, so a `.cjs` member (and every other kind of file) reads `unmeasured`.
 * Plan: docs/plans/budget-second-crossing.md §2.3.
 * @module scripts/lib/budget-crossing/evidence
 */
import { parseImports, resolveSpecifier, isBareSpecifier, RESOLVABLE_EXTENSIONS } from '../module-graph.mjs';
import { LANGUAGES } from '../file-taxonomy.mjs';
import { extensionOf } from './config.mjs';

/** Files whose imports are read to count importers: JS members are imported from TypeScript too. */
const extsOf = (id) => LANGUAGES.find((l) => l.id === id)?.extensions ?? [];
const IMPORTER_EXTENSIONS = new Set([...extsOf('js'), ...extsOf('ts')].filter((e) => e !== '.cjs'));
/**
 * Files whose importer count is a measurement. CommonJS `require()` is NOT read (resolving it needs CommonJS extension
 * and index rules, and a raw-text scan cannot tell a call from a comment), so a `.cjs` member reads `unmeasured`.
 */
const MEASURED_EXTENSIONS = new Set(RESOLVABLE_EXTENSIONS.filter((e) => extsOf('js').includes(e) && e !== '.cjs'));

/** The override line's fixed text; `<name>` is a key as `resolveEvidenceKey` reads it. */
export function overrideLine(name, reason = '<reason>') {
  return `Budgets-override: ${name} second crossing: ${reason}`;
}

/**
 * Every override line in the text, by the name it gives.
 * @param {string} text
 * @returns {Array<{name: string, reason: string, line: string}>}
 */
export function findOverrides(text) {
  const out = [];
  for (const m of text.matchAll(/^[ \t]*(Budgets-override:[ \t]+(.+?)[ \t]+second crossing:[ \t]*(.*?))[ \t]*$/gm)) {
    out.push({ name: m[2], reason: m[3], line: m[1] });
  }
  return out;
}

/**
 * Census blocks: `Budget-census: <name>` then one `- path | size | importers: n | unresolved: m | purpose: text` line
 * per member, until a line that is not a `- ` row.
 * @returns {Map<string, Array<{raw: string, fields: string[]}>>} name → rows (last block for a name wins)
 */
export function findCensusBlocks(text) {
  const blocks = new Map();
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const head = lines[i].match(/^[ \t]*Budget-census:[ \t]+(\S(?:.*\S)?)[ \t]*$/);
    if (!head) continue;
    const rows = [];
    for (i += 1; i < lines.length && /^[ \t]*- /.test(lines[i]); i++) {
      rows.push({ raw: lines[i].trim(), fields: lines[i].trim().slice(2).split(' | ').map((f) => f.trim()) });
    }
    i -= 1;
    blocks.set(head[1], rows);
  }
  return blocks;
}

/**
 * Importer counts over one revision's tree, built once and reused for every census.
 * @param {Map<string, Buffer>} jsFiles path → content, for the `.mjs/.js/.cjs` files of the tree
 * @param {Iterable<string>} allFiles every tracked path (resolution targets)
 * @returns {{importers: Map<string, number>, unresolved: Map<string, number>}}
 */
export function buildImportIndex(jsFiles, allFiles) {
  const repoFiles = new Set(allFiles);
  const importers = new Map();
  const unresolved = new Map();
  for (const [file, buf] of jsFiles) {
    let miss = 0;
    const targets = new Set();
    for (const spec of parseImports(buf.toString('utf8'), { dynamic: true })) {
      if (isBareSpecifier(spec)) continue;
      const r = resolveSpecifier({ fromFile: file, specifier: spec, repoFiles });
      if (r.resolved) targets.add(r.resolved); else miss += 1;
    }
    for (const t of targets) importers.set(t, (importers.get(t) ?? 0) + 1);
    unresolved.set(file, miss);
  }
  return { importers, unresolved };
}

/** True for a file the index reads for its imports (JS and TypeScript). */
export function isImporterScanned(file) {
  return IMPORTER_EXTENSIONS.has(extensionOf(file));
}

/** True for a file whose importers the index can count (a resolvable JS module). */
export function isImportMeasured(file) {
  return MEASURED_EXTENSIONS.has(extensionOf(file));
}

/**
 * The census row a file should carry, measured.
 * @param {string} file @param {number} size @param {{importers: Map<string, number>, unresolved: Map<string, number>}} index
 */
export function censusRow(file, size, index, purpose = '?') {
  const measured = isImportMeasured(file);
  const imp = measured ? String(index.importers.get(file) ?? 0) : 'unmeasured';
  const unr = measured ? String(index.unresolved.get(file) ?? 0) : 'n/a';
  return `- ${file} | ${size} | importers: ${imp} | unresolved: ${unr} | purpose: ${purpose}`;
}

/**
 * Problems with a census block against the measured members. Empty = a valid census.
 * @param {Array<{raw: string, fields: string[]}>} rows
 * @param {Array<{file: string, size: number}>} members measured at the head
 * @param {{importers: Map<string, number>, unresolved: Map<string, number>}} index
 * @returns {string[]}
 */
export function censusProblems(rows, members, index) {
  const problems = [];
  const want = new Map(members.map((m) => [m.file, m]));
  const seen = new Set();
  for (const { raw, fields } of rows) {
    const [file, size, imp, unr, purpose] = fields;
    if (fields.length !== 5) { problems.push(`malformed census row: ${raw}`); continue; }
    if (!want.has(file)) { problems.push(`${file} is not a member at the head`); continue; }
    if (seen.has(file)) { problems.push(`${file} is listed twice`); continue; }
    seen.add(file);
    const expected = censusRow(file, want.get(file).size, index, '').split(' | ');
    if (size !== expected[1]) problems.push(`${file}: size ${size}, measured ${expected[1]}`);
    if (imp !== expected[2]) problems.push(`${file}: "${imp}", measured "${expected[2]}"`);
    if (unr !== expected[3]) problems.push(`${file}: "${unr}", measured "${expected[3]}"`);
    const p = purpose.replace(/^purpose:\s*/, '');
    if (!purpose.startsWith('purpose:') || !p || p === '?') problems.push(`${file}: purpose not filled in`);
  }
  for (const file of want.keys()) if (!seen.has(file)) problems.push(`${file} is a member but not in the census`);
  return problems;
}
