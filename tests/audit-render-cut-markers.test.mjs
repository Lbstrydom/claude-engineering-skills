/**
 * @fileoverview An audit render cut never reads as damage in the file (docs/plans/audit-render-cut-markers.md).
 *
 * Field case: a 266,864-char `styles.css` with an 11-line append was CHUNKED (no CSS profile), every chunk carried a
 * 2000-CHARACTER head (`.ai-organi` at the cut) glued on with a `\n\n` the file does not contain, and chunk 1 printed
 * lines 1… twice. The sustainability pass raised six false MEDIUMs and a false LOW about a broken selector and a
 * duplicated opening block. Each test below carries a negative control: the same check run against the old shape fails.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const { buildAuditUnits, chunkLargeFile, extractImportHead } = await import('../scripts/lib/code-analysis.mjs');
const { renderChunkContext } = await import('../scripts/lib/audit/map-reduce-scheduler.mjs');
const { chunkHeadLines, strictChunkRanges } = await import('../scripts/lib/finding-scope.mjs');
const {
  gapMarkerFor, headCutBody, isRenderMarkerLine, prefixRange, wholeLinePrefix,
} = await import('../scripts/lib/hunk-window.mjs');
const { readFilesAsContextDetailed } = await import('../scripts/lib/audit-scope.mjs');
const { readFilesAsAnnotatedContextDetailed } = await import('../scripts/lib/diff-annotation.mjs');
const { locateQuote, applyLineResolution, createSnapshotReader } = await import('../scripts/lib/audit/finding-lines.mjs');
const { RENDER_MARKER_BLOCK } = await import('../scripts/lib/prompt-seeds.mjs');
const { ProducerFindingSchema } = await import('../scripts/lib/schemas.mjs');
const { assembleFindings } = await import('../scripts/lib/audit/finding-assembly.mjs');
const { minimalFinalizationData } = await import('./helpers/multi-pass-audit-fixtures.mjs');

const BASE_FINDING = {
  id: 'H1', severity: 'HIGH', category: 'Malformed CSS', section: 'styles.css', detail: 'broken selector',
  risk: 'r', recommendation: 'x', is_quick_fix: false, is_mechanical: false, principle: 'Test',
  classification: { sonarType: 'BUG', effort: 'EASY', sourceKind: 'MODEL', sourceName: 'test' },
  is_reopened: false, importance: 'important', pre_existing: false, newly_reachable: false,
};

/** A same-shape fixture: ~266 KB of `.ai-organiser-*` rules, plus an 11-line append. */
function bigStylesheet() {
  let css = '';
  for (let i = 0; css.length < 266_800; i++) css += `.ai-organiser-key-status-${i} {\n  display: flex;\n  gap: 4px;\n}\n\n`;
  return css + Array.from({ length: 11 }, (_, i) => `.ai-organiser-appended-${i} { color: red; }`).join('\n') + '\n';
}

function tmpDir(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

/**
 * Walk a rendered chunk: every non-marker line must be the NEXT file line, every gap marker must name exactly the lines
 * skipped, and the walk must end at the file's end. Proves no split token, every cut marked, nothing shown twice.
 * @returns {string|null} the first violation, or null
 */
function checkChunkRender(rendered, fileLines) {
  const lines = rendered.split('\n');
  // Either header form (old `(chunk)` or new `(chunk: lines …)`): the check judges the BODY, so a negative control fails
  // on the body's own defect, not on a header mismatch (code audit R1-M5).
  if (!/^\/\/ .+ \(chunk(?::[^)]*)?\)$/.test(lines[0])) return `bad header: ${lines[0]}`;
  let cursor = 1;
  for (const l of lines.slice(1)) {
    const m = /\.\.\. \[lines (\d+)-(\d+) not shown\] \.\.\.$/.exec(l);
    if (m) {
      if (Number(m[1]) !== cursor) return `gap starts at ${m[1]}, expected ${cursor}`;
      cursor = Number(m[2]) + 1;
      continue;
    }
    if (l !== fileLines[cursor - 1]) return `line ${cursor} rendered as ${JSON.stringify(l.slice(0, 60))}`;
    cursor++;
  }
  return cursor === fileLines.length + 1 ? null : `render ends at line ${cursor - 1} of ${fileLines.length} with no marker`;
}

/**
 * The pre-fix render, rebuilt independently of the new code: the old 2000-CHARACTER head, the old line chunking
 * (`floor(maxChunkTokens * 4 / 80)` lines per chunk from line 1, `maxChunkTokens = floor(30000 * 0.8)`) and the old
 * `\n\n` template. Returns every old unit's text.
 */
function oldRenders(file, source) {
  const head = source.slice(0, 2000);
  const lines = source.split('\n');
  const per = Math.max(1, Math.floor(Math.floor(30000 * 0.8) * 4 / 80));
  const out = [];
  for (let i = 0; i < lines.length; i += per) out.push(`// ${file} (chunk)\n${head}\n\n${lines.slice(i, i + per).join('\n')}`);
  return out;
}

describe('D1+D2: the reproduced 266 KB stylesheet render', () => {
  let dir; let file; let source; let fileLines; let units;
  before(() => {
    dir = tmpDir('render-cut-');
    file = path.join(dir, 'styles.css');
    source = bigStylesheet();
    fs.writeFileSync(file, source);
    fileLines = source.split('\n');
    units = buildAuditUnits([file], 30000);
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  it('the fixture has the field case shape: chunked, several units', () => {
    assert.ok(source.length > 266_000);
    assert.ok(units.length > 5 && units.every((u) => u.strategy === 'chunked'));
  });

  it('every unit: no split token, every cut marked by its real lines, nothing rendered twice', () => {
    for (const [i, u] of units.entries()) {
      const r = renderChunkContext('styles.css', u.chunk);
      assert.equal(checkChunkRender(r, fileLines), null, `unit ${i}`);
    }
  });

  it('negative control: the old renders of the same file fail the same check, each on a named body defect', () => {
    const old = oldRenders('styles.css', source);
    assert.equal(old.length, units.length, 'the same unit count: the line chunking itself is unchanged');
    const headLines = source.slice(0, 2000).split('\n');
    const fragment = headLines.at(-1);
    assert.equal(new Set(fileLines).has(fragment), false, 'the old head ends in a line that is not in the file (a split token)');
    // every old unit: the walk reaches the split line at the end of the head, and fails THERE
    for (const r of old) {
      assert.equal(checkChunkRender(r, fileLines), `line ${headLines.length} rendered as ${JSON.stringify(fragment.slice(0, 60))}`);
    }
    // chunk 1 printed lines 1… twice: its body after the head starts again at line 1
    const body0 = old[0].split('\n').slice(1 + headLines.length + 1);
    assert.equal(body0[0], fileLines[0], 'old chunk 1 repeats the head');
    // the new head is whole lines of the file
    assert.ok(units[0].chunk.imports.split('\n').every((l) => new Set(fileLines).has(l)));
  });

  it('chunk 1 does not print its head twice; a later chunk opens with the head, then a marker', () => {
    const r0 = renderChunkContext('styles.css', units[0].chunk).split('\n');
    assert.equal(r0.filter((l) => l === fileLines[0]).length, 1);
    const r1 = renderChunkContext('styles.css', units[1].chunk).split('\n');
    const k = units[1].chunk.importLines;
    assert.ok(k > 0);
    assert.equal(r1[k + 1], `// ... [lines ${k + 1}-${units[1].chunk.items[0].startLine - 1} not shown] ...`);
  });

  it('budget: the new render is never more than 200 chars longer than the old one', () => {
    const old = oldRenders('styles.css', source);
    for (const [i, u] of units.entries()) {
      assert.ok(renderChunkContext('styles.css', u.chunk).length <= old[i].length + 200, `unit ${i}`);
    }
  });
});

describe('D1: head representation edge cases', () => {
  it('an oversized first line gives an empty head (K = 0); a later chunk opens with the leading gap marker', () => {
    const src = `${'.x{color:red}'.repeat(300)}\n${Array.from({ length: 400 }, (_, i) => `.r${i} { gap: 1px; }`).join('\n')}`;
    const chunks = chunkLargeFile(src, 'min.css', 500);
    assert.ok(chunks.length > 2);
    assert.equal(chunks[0].importLines, 0);
    assert.equal(chunks[0].imports, '');
    const lines = src.split('\n');
    const later = renderChunkContext('min.css', chunks[2]);
    assert.equal(later.split('\n')[1], `// ... [lines 1-${chunks[2].items[0].startLine - 1} not shown] ...`);
    for (const c of chunks) assert.equal(checkChunkRender(renderChunkContext('min.css', c), lines), null);
    assert.deepEqual(strictChunkRanges(chunks[2]).filter(([s]) => s === 1 && chunks[2].items[0].startLine !== 1), []);
  });

  it('a blank first line followed by an oversized line gives importLines 1 (text alone cannot say so)', () => {
    const src = `\n${'a'.repeat(3000)}\nb`;
    assert.deepEqual(extractImportHead(src, { id: 'unknown' }), { text: '', lines: 1 });
    const item = { source: 'b', startLine: 3 };
    assert.deepEqual(strictChunkRanges({ imports: '', importLines: 1, items: [item] }), [[3, 3], [1, 1]]);
    // negative control: the same chunk WITHOUT the explicit count (an older producer) loses the head line
    assert.deepEqual(strictChunkRanges({ imports: '', items: [item] }), [[3, 3]]);
  });

  it('importLines equals strictChunkRanges\' head range for LF, CRLF, final-newline and no-final-newline files', () => {
    const body = Array.from({ length: 600 }, (_, i) => `.r${i} { gap: 1px; }`);
    for (const src of [body.join('\n'), body.join('\n') + '\n', body.join('\r\n'), body.join('\r\n') + '\r\n']) {
      const [c] = chunkLargeFile(src, 'a.css', 500);
      const head = strictChunkRanges(c).find(([s, e]) => s === 1 && e === c.importLines);
      assert.ok(c.importLines > 0 && head, `head range [1, ${c.importLines}] present`);
      assert.equal(c.imports.split('\n').length, c.importLines);
    }
  });

  it('wholeLinePrefix never splits a line', () => {
    assert.equal(wholeLinePrefix(['abc', 'def'], 6), 1);
    assert.equal(wholeLinePrefix(['abc', 'def'], 7), 2);
    assert.equal(wholeLinePrefix(['abcdefgh'], 3), 0);
  });
});

describe('D1: reader head cuts end on a line boundary', () => {
  let dir; let cwd0;
  before(() => { cwd0 = process.cwd(); dir = tmpDir('render-cut-readers-'); process.chdir(dir); });
  after(() => { process.chdir(cwd0); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

  const bodyBefore = (context) => {
    const open = /`{3}[a-z]*\n/.exec(context);
    assert.ok(open, 'a fenced block');
    const start = open.index + open[0].length;
    return context.slice(start, context.indexOf('\n... [TRUNCATED', start));
  };

  it('plain and annotated readers: the shown body is whole lines; ranges match the actual cut', () => {
    const raw = Array.from({ length: 2000 }, (_, i) => `.ai-organiser-rule-${i} { gap: ${i}px; }`).join('\n') + '\n';
    fs.writeFileSync('s.css', raw);
    const plain = readFilesAsContextDetailed(['s.css'], { maxPerFile: 4000, maxTotal: 60000 });
    const annotated = readFilesAsAnnotatedContextDetailed(['s.css'], null, { maxPerFile: 4000, maxTotal: 60000 });
    for (const { context, stats } of [plain, annotated]) {
      const shown = bodyBefore(context);
      assert.ok(raw.startsWith(shown + '\n'), 'the cut is followed by a newline in the file: no split line');
      assert.match(context, /\.\.\. \[TRUNCATED at a line boundary — \d+ of \d+ chars not shown\]/);
      if (stats.headTruncated[0].ranges) assert.deepEqual(stats.headTruncated[0].ranges, [prefixRange(raw, shown.length)]);
    }
    // negative control: the old character cut of the same file split a line
    assert.equal(raw.startsWith(raw.slice(0, 4000) + '\n'), false);
  });

  it('a single line over budget keeps the character cut and says mid-line', () => {
    const raw = '.a{b:c}'.repeat(2000);
    fs.writeFileSync('m.css', raw);
    const { context } = readFilesAsContextDetailed(['m.css'], { maxPerFile: 4000, maxTotal: 60000 });
    assert.match(context, /\.\.\. \[TRUNCATED mid-line — \d+ of \d+ chars not shown\]/);
  });

  it('a short first line then an oversized one still uses the budget, labelled mid-line (code audit R1-M3)', () => {
    for (const first of ['', '/* header */']) {
      const text = `${first}\n${'x'.repeat(9000)}`;
      const { body, shown } = headCutBody(text, 4000);
      assert.equal(shown, 4000, `first line ${JSON.stringify(first)}: the budget is used`);
      assert.match(body.split('\n').at(-1), /TRUNCATED mid-line/);
    }
    // control: when whole lines fill the budget, the cut stays on a line boundary
    assert.match(headCutBody(`${'a'.repeat(3000)}\n${'b'.repeat(3000)}`, 4000).body, /TRUNCATED at a line boundary/);
  });
});

describe('chunk head count and unlocatable chunks', () => {
  it('chunkHeadLines: explicit count wins; a hand-built head ending in a newline does not count a phantom line', () => {
    assert.equal(chunkHeadLines({ imports: '', importLines: 1 }), 1);
    assert.equal(chunkHeadLines({ imports: 'a\n' }), 1);
    assert.equal(chunkHeadLines({ imports: 'a\r\n' }), 1);
    assert.equal(chunkHeadLines({ imports: 'a\nb' }), 2);
    // the renderer and the scope ranges agree on it: lines a, b, c; head `a\n`; an item at line 3 → line 2 is a gap
    const chunk = { imports: 'a\n', lineCount: 3, items: [{ source: 'c', startLine: 3 }] };
    assert.equal(checkChunkRender(renderChunkContext('f.css', chunk), ['a', 'b', 'c']), null);
    assert.deepEqual(strictChunkRanges(chunk), [[3, 3], [1, 1]]);
  });

  it('an unlocatable chunk marks every edge with an unknown range, never an invented one', () => {
    for (const chunk of [{ items: [{ source: 'only' }] }, { imports: 'h', items: [{ source: 'p1' }, { source: 'p2' }] }]) {
      const lines = renderChunkContext('f.css', chunk).split('\n');
      assert.equal(lines[0], '// f.css (chunk: lines unknown)');
      assert.ok(isRenderMarkerLine(lines[1]) && isRenderMarkerLine(lines.at(-1)), 'leading and trailing edges marked');
      for (let i = 1; i < lines.length - 1; i++) {
        if (!isRenderMarkerLine(lines[i])) assert.ok(isRenderMarkerLine(lines[i - 1]) && isRenderMarkerLine(lines[i + 1]), 'every part is fenced by markers');
      }
      assert.ok(lines.every((l) => !/\d+-\d+ not shown/.test(l)), 'no invented line numbers');
    }
  });
});

describe('D3/D4: markers, the prompt and quote classification', () => {
  const fileLines = ['.a {', '  color: red;', '}', '', '.b {', '  color: blue;', '}', '.a {'];

  it('RENDER_MARKER_RES matches every marker the renderers emit, and the prompt names each form', () => {
    const samples = [
      gapMarkerFor('//')(3, 9), gapMarkerFor(null)(3, 9), gapMarkerFor('#')('?', '?'),
      headCutBody('a\nb\nc', 3).body.split('\n').at(-1), headCutBody('abcdef', 3).body.split('\n').at(-1),
      renderChunkContext('x.css', { imports: '', importLines: 0, lineCount: 9, items: [{ source: 'q', startLine: 4 }] }).split('\n')[0],
      '### big.js [WINDOWED — shows lines 1-40, 120-260 of 900, centred on the diff]',
    ];
    for (const s of samples) assert.ok(isRenderMarkerLine(s), s);
    assert.equal(isRenderMarkerLine('.ai-organiser-key-status-set {'), false);
    for (const form of ['not shown]', '[TRUNCATED', '[WINDOWED', '(chunk: lines']) assert.ok(RENDER_MARKER_BLOCK.includes(form), form);
  });

  it('a quote containing a renderer marker is render-marker (flagged, kept)', () => {
    assert.equal(locateQuote(fileLines, '}\n// ... [lines 9-120 not shown] ...\n.b {').status, 'render-marker');
  });

  it('a quote joining two real but non-adjacent lines is across-cut (flagged, kept)', () => {
    assert.equal(locateQuote(fileLines, '}\n  color: blue;').status, 'across-cut');
  });

  it('a file that really contains a marker-shaped line anchors when quoted, and is never refused', () => {
    const lines = ['x', '// ... [lines 1-2 not shown] ...', 'y'];
    assert.equal(locateQuote(lines, '// ... [lines 1-2 not shown] ...').status, 'anchored');
    assert.equal(locateQuote(lines, 'y\n// ... [lines 1-2 not shown] ...').status, 'across-cut');
  });

  it('control: a paraphrase stays not-found, a real line anchors, a repeated line stays ambiguous', () => {
    assert.equal(locateQuote(fileLines, '.ai-organi').status, 'not-found');
    assert.equal(locateQuote(fileLines, '  color: blue;').status, 'anchored');
    assert.equal(locateQuote(fileLines, '.a {').status, 'ambiguous');
  });

  it('applyLineResolution flags both artifact kinds, removes nothing, and a real defect quoted beside a marker survives', () => {
    const reader = { read: () => ({ status: 'ok', lines: fileLines, lineSet: new Set(fileLines) }) };
    const mk = (id, lineQuote, detail) => ({ ...BASE_FINDING, id, lineQuote, detail, _primaryFile: 'styles.css', _pass: 'Sustainability', _hash: id });
    const findings = [
      mk('M1', '  color: red;\n// ... [lines 9-120 not shown] ...', 'a real defect on a line quoted beside a marker'),
      mk('M2', '}\n  color: blue;', 'juxtaposed rules'),
      mk('M3', '  color: blue;', 'a real defect inside a shown window'),
    ];
    const out = applyLineResolution(findings, { llmPrefixes: new Set(['Sustainability']), reader });
    assert.deepEqual(findings.map((f) => f.id), ['M1', 'M2', 'M3'], 'nothing is removed');
    assert.deepEqual(out.renderArtifacts.map((a) => [a.id, a.reason]), [['M1', 'render-marker'], ['M2', 'across-cut']]);
    assert.equal(findings[2].lineStart, 6);
    assert.match(out.line, /\[render-artifact\] flagged M1 \(render-marker\) styles\.css/);
  });
});

describe('D4 end to end through the REAL assembleFindings', () => {
  let repo; let sha; let cwd0;
  const git = (...args) => execFileSync('git', args, { cwd: repo, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  const css = ['.a {', '  color: red;', '}', '', '.b {', '  color: blue;', '}', ''].join('\n');
  before(() => {
    cwd0 = process.cwd();
    repo = tmpDir('render-cut-e2e-');
    git('init', '-q'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('config', 'core.autocrlf', 'false');
    fs.writeFileSync(path.join(repo, 'styles.css'), css);
    git('add', '--', 'styles.css'); git('commit', '-q', '-m', 'v1'); sha = git('rev-parse', 'HEAD');
    process.chdir(repo);
  });
  after(() => { process.chdir(cwd0); fs.rmSync(repo, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

  it('flagged findings stay in allFindings and the counts; renderArtifacts names them by id and hash', async () => {
    const wire = [
      { ...BASE_FINDING, id: 'H1', severity: 'HIGH', detail: 'brace before a render cut', lineQuote: '}\n// ... [lines 9-120 not shown] ...' },
      { ...BASE_FINDING, id: 'M1', severity: 'MEDIUM', detail: 'juxtaposed rules', lineQuote: '}\n  color: blue;' },
      { ...BASE_FINDING, id: 'L1', severity: 'LOW', detail: 'real defect in a shown window', lineQuote: '  color: blue;' },
    ].map((f) => ProducerFindingSchema.parse(f));
    const assembled = await assembleFindings(minimalFinalizationData({
      ctx: { auditedSha: sha }, backendPassNames: ['backend'],
      backendResults: [{ result: { pass_name: 'backend', findings: wire, quick_fix_warnings: [] }, usage: {}, latencyMs: 0 }],
    }));
    assert.equal(assembled.allFindings.length, 3, 'nothing is dropped');
    assert.equal(assembled.high, 1, 'a flagged HIGH still counts');
    assert.equal(assembled.allFindings.find((f) => f.detail === 'real defect in a shown window').lineStart, 6);
    const byHash = new Map(assembled.allFindings.map((f) => [f._hash, f.detail]));
    assert.deepEqual(assembled.renderArtifacts.map((a) => [a.reason, byHash.get(a._hash)]), [
      ['render-marker', 'brace before a render cut'], ['across-cut', 'juxtaposed rules'],
    ]);
  });

  it('control: with no artifact the result carries no renderArtifacts field', async () => {
    const wire = [ProducerFindingSchema.parse({ ...BASE_FINDING, lineQuote: '  color: blue;' })];
    const assembled = await assembleFindings(minimalFinalizationData({
      ctx: { auditedSha: sha }, backendPassNames: ['backend'],
      backendResults: [{ result: { pass_name: 'backend', findings: wire, quick_fix_warnings: [] }, usage: {}, latencyMs: 0 }],
    }));
    assert.equal('renderArtifacts' in assembled, false);
    assert.equal(assembled.high, 1);
  });

  it('the snapshot reader caches the line set once per file', () => {
    const reader = createSnapshotReader({ cwd: repo, auditedSha: sha });
    const a = reader.read('styles.css');
    assert.ok(a.lineSet instanceof Set && a.lineSet.has('.b {'));
    assert.equal(reader.read('styles.css'), a);
  });
});
