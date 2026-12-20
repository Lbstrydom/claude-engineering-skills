import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  escapeMarkdown,
  escapeMermaidLabel,
  mermaidId,
  renderMermaidContainer,
  groupByDomain,
  renderArchitectureMap,
  renderNeighbourhoodCallout,
  renderDriftIssue,
} from '../scripts/lib/arch-render.mjs';
import { DEFAULT_EXT_ALLOWLIST } from '../scripts/lib/sensitive-egress-gate.mjs';

describe('escapeMarkdown', () => {
  it('escapes pipes', () => assert.equal(escapeMarkdown('a|b'), 'a\\|b'));
  it('strips newlines', () => assert.equal(escapeMarkdown('a\nb'), 'a b'));
  it('handles null/undefined', () => assert.equal(escapeMarkdown(null), ''));
});

describe('escapeMermaidLabel', () => {
  it('strips angle brackets and pipes', () => {
    assert.equal(escapeMermaidLabel('foo<bar|baz>'), 'foo bar baz ');
  });
  it('caps length', () => {
    assert.ok(escapeMermaidLabel('x'.repeat(120)).length <= 60);
  });
});

describe('mermaidId — collisions merge nodes silently', () => {
  // Deferred at audit round 1, fixed here. Mermaid MERGES nodes sharing an id,
  // so every collision below used to drop a symbol from the diagram while the
  // flat table kept listing it — a picture that looks complete and is not.

  it('normalisation no longer collides: a-b.mjs vs a_b.mjs', () => {
    // Both collapse to the same stem; only the digest separates them now.
    assert.notEqual(mermaidId('file', 'a-b.mjs'), mermaidId('file', 'a_b.mjs'));
  });

  it('truncation no longer collides: keys sharing their first 40 chars', () => {
    const shared = 'src/very/deeply/nested/module/path/aaaaaaaa';
    assert.ok(shared.length >= 40, 'fixture must exceed the 40-char cut');
    assert.notEqual(mermaidId('file', `${shared}/one.mjs`), mermaidId('file', `${shared}/two.mjs`));
  });

  it('two records sharing file + symbolName are distinct via uniqueKey', () => {
    // Overloads, re-exports and a re-indexed rename all produce this shape.
    const a = mermaidId('sym', 'lib/x.mjs_foo', 'id-aaa');
    const b = mermaidId('sym', 'lib/x.mjs_foo', 'id-bbb');
    assert.notEqual(a, b);
  });

  it('is deterministic — same input yields the same id', () => {
    // The byte-determinism guarantee of the whole map rests on this.
    assert.equal(mermaidId('file', 'a/b.mjs'), mermaidId('file', 'a/b.mjs'));
    assert.equal(mermaidId('sym', 'k', 'u'), mermaidId('sym', 'k', 'u'));
  });

  it('emits only characters Mermaid accepts in an identifier', () => {
    const id = mermaidId('sym', 'a/b-c.mjs::weird name!', 'x');
    assert.match(id, /^[A-Za-z0-9_]+$/);
  });

  it('renderMermaidContainer emits unique node ids for colliding inputs', () => {
    // End-to-end: the unit guarantee is worthless if a call site drops uniqueKey.
    const symbols = [
      { id: 's1', symbolName: 'foo', filePath: 'a-b.mjs', startLine: 1, endLine: 2 },
      { id: 's2', symbolName: 'foo', filePath: 'a_b.mjs', startLine: 1, endLine: 2 },
      { id: 's3', symbolName: 'foo', filePath: 'a_b.mjs', startLine: 9, endLine: 9 },
    ];
    const out = renderMermaidContainer('dom', symbols);
    const symIds = [...out.matchAll(/^\s{2}(sym_[A-Za-z0-9_]+)\[/gm)].map(m => m[1]);
    assert.equal(symIds.length, 3, 'every symbol must emit a node');
    assert.equal(new Set(symIds).size, 3, 'no two symbol nodes may share an id');
  });
});

describe('groupByDomain', () => {
  it('groups by domainTag with stable ordering', () => {
    const symbols = [
      { domainTag: 'b', filePath: 'b.mjs', symbolName: 'y' },
      { domainTag: 'a', filePath: 'a.mjs', symbolName: 'x' },
      { domainTag: 'a', filePath: 'a.mjs', symbolName: 'w' },
    ];
    const g = groupByDomain(symbols);
    assert.deepEqual([...g.keys()], ['a', 'b']);
    assert.equal(g.get('a').length, 2);
    assert.equal(g.get('a')[0].symbolName, 'w');
  });
  it('sends untagged to _other', () => {
    const g = groupByDomain([{ filePath: 'x.mjs', symbolName: 'a' }]);
    assert.ok(g.has('_other'));
  });
});

describe('renderArchitectureMap — partial-coverage banner', () => {
  const base = {
    repoName: 'r', generatedAt: '2026-05-01T00:00:00Z', commitSha: 'abc1234',
    refreshId: '00000000-0000-4000-8000-000000000001',
    drift: 0, threshold: 20, status: 'GREEN', symbols: [], violations: [],
  };

  it('warns when the repo carries unindexed symbol-bearing sources', () => {
    // Sibling of the Truncated banner: both mean "this document is
    // incomplete". A map that reads complete while covering half a repo is
    // the failure — a reader takes "absent" for "does not exist".
    const { markdown } = renderArchitectureMap({ ...base, unindexedStackKinds: ['python'] });
    assert.match(markdown, /Partial coverage/);
    assert.match(markdown, /python/);
    assert.match(markdown, /JS\/TS portion ONLY/);
  });

  it('names every unindexed kind, not just the first', () => {
    const { markdown } = renderArchitectureMap({
      ...base, unindexedStackKinds: ['python', 'java'],
    });
    assert.match(markdown, /python, java/);
  });

  it('states the allowlist DERIVED from the extractor, not a hardcoded copy', () => {
    // Round-2 audit finding: the module imports the allowlist as its single
    // source of truth and then restated it in prose — the exact drift the
    // import exists to prevent. Pin the derivation: widening the extractor
    // must change what the banner tells the reader.
    const { markdown } = renderArchitectureMap({ ...base, unindexedStackKinds: ['python'] });
    for (const ext of DEFAULT_EXT_ALLOWLIST) {
      assert.ok(markdown.includes(ext), `banner must name ${ext} from the real allowlist`);
    }
  });

  it('is SILENT for a pure JS/TS repo — a banner that always fires is unread', () => {
    const { markdown } = renderArchitectureMap({ ...base, unindexedStackKinds: [] });
    assert.doesNotMatch(markdown, /Partial coverage/);
  });

  it('defaults to silent when the caller omits the field entirely', () => {
    // Back-compat: every existing call site predates this parameter.
    const { markdown } = renderArchitectureMap({ ...base });
    assert.doesNotMatch(markdown, /Partial coverage/);
  });
});

describe('renderArchitectureMap', () => {
  it('starts with the sticky marker', () => {
    const { markdown } = renderArchitectureMap({
      repoName: 'r', generatedAt: '2026-05-01T00:00:00Z', commitSha: 'abc1234',
      refreshId: '00000000-0000-4000-8000-000000000001',
      drift: 0, threshold: 20, status: 'GREEN',
      symbols: [], violations: [],
    });
    assert.ok(markdown.startsWith('<!-- audit-loop:architectural-map -->'));
  });
  it('includes timestamp + commit + refresh_id in header', () => {
    const { markdown } = renderArchitectureMap({
      repoName: 'r', generatedAt: '2026-05-01T00:00:00Z', commitSha: 'abc1234',
      refreshId: '00000000-0000-4000-8000-000000000001',
      drift: 0, threshold: 20, status: 'GREEN',
      symbols: [], violations: [],
    });
    assert.match(markdown, /Generated: \d{4}-\d{2}-\d{2}T.*commit: [0-9a-f]{7,}.*refresh_id: [0-9a-f-]{36}/);
  });
  it('includes drift score line', () => {
    const { markdown } = renderArchitectureMap({
      repoName: 'r', generatedAt: '2026-05-01T00:00:00Z', commitSha: 'abc',
      refreshId: 'rid', drift: 5, threshold: 20, status: 'GREEN',
      symbols: [], violations: [],
    });
    assert.match(markdown, /Drift score: \d+ \/ threshold \d+/);
  });
  it('includes "How to regenerate" + "How to interpret" footers', () => {
    const { markdown } = renderArchitectureMap({
      repoName: 'r', generatedAt: 't', commitSha: 'c', refreshId: 'r',
      drift: 0, threshold: 20, status: 'GREEN',
      symbols: [], violations: [],
    });
    assert.ok(markdown.includes('## How to regenerate'));
    assert.ok(markdown.includes('## How to interpret'));
  });
  it('marks duplicates with [DUP] in table and dup class in mermaid', () => {
    const symbols = [
      { id: 'a', symbolName: 'foo', kind: 'function', filePath: 'a.mjs', startLine: 1, endLine: 2, purposeSummary: '' },
      { id: 'b', symbolName: 'bar', kind: 'function', filePath: 'b.mjs', startLine: 1, endLine: 2, purposeSummary: '' },
    ];
    const dups = new Set(['a', 'b']);
    const { markdown } = renderArchitectureMap({
      repoName: 'r', generatedAt: 't', commitSha: 'c', refreshId: 'rid',
      drift: 5, threshold: 20, status: 'AMBER',
      symbols, violations: [], dupSymbolIds: dups,
    });
    assert.ok(markdown.includes('[DUP]'));
    assert.ok(markdown.includes(':::dup'));
  });
  it('every classDef has both fill: and color:', () => {
    const { markdown } = renderArchitectureMap({
      repoName: 'r', generatedAt: 't', commitSha: 'c', refreshId: 'rid',
      drift: 0, threshold: 20, status: 'GREEN',
      symbols: [{ id: 'x', symbolName: 'x', kind: 'function', filePath: 'a.mjs', startLine: 1, endLine: 2 }],
      violations: [],
    });
    const classDefs = (markdown.match(/^classDef [^\n]+$/gm) || []);
    assert.ok(classDefs.length > 0);
    for (const c of classDefs) {
      assert.ok(c.includes('fill:'), `classDef missing fill: ${c}`);
      assert.ok(c.includes('color:'), `classDef missing color: ${c}`);
    }
  });
  it('is byte-deterministic for identical input', () => {
    const args = {
      repoName: 'r', generatedAt: '2026-05-01T00:00:00Z', commitSha: 'abc',
      refreshId: 'rid', drift: 0, threshold: 20, status: 'GREEN',
      symbols: [
        { id: 'b', symbolName: 'b', kind: 'function', filePath: 'b.mjs', startLine: 1, endLine: 2 },
        { id: 'a', symbolName: 'a', kind: 'function', filePath: 'a.mjs', startLine: 1, endLine: 2 },
      ],
      violations: [],
    };
    const r1 = renderArchitectureMap(args).markdown;
    const r2 = renderArchitectureMap(args).markdown;
    assert.equal(r1, r2);
  });
});

describe('renderNeighbourhoodCallout', () => {
  it('cloud-off state includes refresh hint', () => {
    const { markdown } = renderNeighbourhoodCallout({ records: [], cloudStatus: 'cloud-off' });
    assert.ok(markdown.includes('npm run arch:refresh'));
  });
  it('error state includes "consultation failed"', () => {
    const { markdown } = renderNeighbourhoodCallout({ records: [], cloudStatus: 'error', hint: 'RPC_ERROR' });
    assert.match(markdown, /consultation failed/);
  });
  it('empty records over a verified snapshot emits "No near-duplicates found"', () => {
    const { markdown } = renderNeighbourhoodCallout({
      records: [], cloudStatus: 'ok', targetPaths: ['x.mjs'],
      coverage: { status: 'verified', reason: null, eligible: 10 },
    });
    assert.match(markdown, /No near-duplicates found/);
  });

  it('empty records with NO coverage verdict is unknown, never greenfield', () => {
    const { markdown } = renderNeighbourhoodCallout({ records: [], cloudStatus: 'ok', targetPaths: ['x.mjs'] });
    assert.doesNotMatch(markdown, /greenfield|No near-duplicates found/i);
    assert.match(markdown, /unknown \(no coverage verdict\)/);
    assert.match(markdown, /absence of evidence/i);
  });
  // ── unindexed file types — absence of evidence vs evidence of absence ────
  //
  // AGENTS.md makes this consultation mandatory before writing a new symbol
  // and reads empty records as "proceed greenfield". For a .go/.java target
  // there are no rows to match because nothing was ever indexed, so the
  // greenfield wording would be a confident wrong answer — and would invite
  // exactly the duplicate arch-memory exists to prevent. (`.py` was the
  // example until Python joined the allowlist — plan
  // docs/plans/python-arch-memory-indexing.md.)
  it('empty records for an UNINDEXED path must NOT say greenfield', () => {
    const { markdown } = renderNeighbourhoodCallout({
      records: [], cloudStatus: 'ok', targetPaths: ['api/users.go'],
    });
    assert.doesNotMatch(markdown, /greenfield/i);
    assert.doesNotMatch(markdown, /No near-duplicates found/);
    assert.match(markdown, /not indexed/i);
    assert.match(markdown, /absence of evidence/i);
    assert.match(markdown, /api\/users\.go/);
  });

  it('a .py target is now an INDEXED type (no "not indexed" disclaimer)', () => {
    const { markdown } = renderNeighbourhoodCallout({
      records: [], cloudStatus: 'ok', targetPaths: ['api/users.py'],
    });
    assert.doesNotMatch(markdown, /not indexed/i);
  });

  // The extension says a type CAN be indexed; only the snapshot's coverage
  // verdict says this refresh DID read it (a refresh with no Python interpreter
  // reports every .py as unparseable).
  it('empty records over a NON-verified snapshot must NOT say greenfield, whatever the type', () => {
    const { markdown } = renderNeighbourhoodCallout({
      records: [], cloudStatus: 'ok', targetPaths: ['api/users.py'],
      coverage: { status: 'degraded', reason: 'below_floor', eligible: 40 },
    });
    assert.doesNotMatch(markdown, /greenfield/i);
    assert.match(markdown, /absence of evidence/i);
    assert.match(markdown, /degraded \(below_floor\)/);
  });

  it('empty records over a VERIFIED snapshot still says greenfield (negative control)', () => {
    const { markdown } = renderNeighbourhoodCallout({
      records: [], cloudStatus: 'ok', targetPaths: ['api/users.py'],
      coverage: { status: 'verified', reason: null, eligible: 40 },
    });
    assert.match(markdown, /greenfield/i);
  });

  it('empty records for an INDEXED path over a verified snapshot still says greenfield (no false alarm)', () => {
    const { markdown } = renderNeighbourhoodCallout({
      records: [], cloudStatus: 'ok', targetPaths: ['lib/x.mjs'],
      coverage: { status: 'verified', reason: null, eligible: 10 },
    });
    assert.match(markdown, /greenfield/i);
    assert.doesNotMatch(markdown, /not indexed/i);
  });

  it('a mixed target list warns even when the JS half returned records', () => {
    const { markdown } = renderNeighbourhoodCallout({
      cloudStatus: 'ok',
      targetPaths: ['lib/x.mjs', 'api/users.go'],
      totalCandidatesConsidered: 1,
      records: [{
        symbolName: 'foo', filePath: 'lib/x.mjs', startLine: 10,
        kind: 'function', purposeSummary: 'does foo',
        similarityScore: 0.91, hopScore: 1.0, score: 0.95, recommendation: 'reuse',
      }],
    });
    const partialLine = markdown.split('\n').find(l => l.includes('Partial'));
    assert.ok(partialLine, 'expected a Partial caveat line');
    assert.match(partialLine, /api\/users\.go/);
    // The INDEXED path must not be named as unindexed — the caveat has to be
    // precise about which target it disclaims, or it just reads as noise.
    assert.doesNotMatch(partialLine, /lib\/x\.mjs/);
  });

  it('non-empty emits a blockquote callout starting with "Neighbourhood considered"', () => {
    const { markdown } = renderNeighbourhoodCallout({
      cloudStatus: 'ok',
      targetPaths: ['x.mjs'],
      totalCandidatesConsidered: 1,
      records: [{
        symbolName: 'foo', filePath: 'lib/x.mjs', startLine: 10,
        kind: 'function', purposeSummary: 'does foo',
        similarityScore: 0.91, hopScore: 1.0, score: 0.95, recommendation: 'reuse',
      }],
    });
    assert.match(markdown, /^> \*\*Neighbourhood considered\*\*/);
  });
});

describe('renderDriftIssue', () => {
  const base = { drift: { score: 5 }, threshold: 20, status: 'GREEN', generatedAt: 't', commitSha: 'a6b035b3', refreshId: 'r', repoName: 'x' };
  it('a stale index says how far behind, and that the report is not the current code', () => {
    const { markdown } = renderDriftIssue({
      ...base, freshness: { state: 'behind', behind: 40, detail: '40 commits behind origin/main' },
    });
    assert.match(markdown, /\*\*Index freshness:\*\* ⚠ 40 commits behind origin\/main/);
    assert.match(markdown, /measures a6b035b3, not the current code/);
  });
  it('an off-branch index is as loud as a stale one', () => {
    const { markdown } = renderDriftIssue({
      ...base, freshness: { state: 'off-branch', behind: null, detail: 'a6b035b3 is not on origin/main (published from another branch)' },
    });
    assert.match(markdown, /\*\*Index freshness:\*\* ⚠ a6b035b3 is not on origin\/main/);
    assert.match(markdown, /not the current code/);
  });
  it('a current index says so; an unmeasurable one says unknown, never current', () => {
    assert.match(renderDriftIssue({ ...base, freshness: { state: 'current', behind: 0, detail: 'at the tip of origin/main' } }).markdown,
      /\*\*Index freshness:\*\* at the tip of origin\/main/);
    const unk = renderDriftIssue({ ...base, freshness: { state: 'unknown', behind: null, detail: 'a6b035b3 is not in this clone\'s history' } }).markdown;
    assert.match(unk, /\*\*Index freshness:\*\* unknown — a6b035b3 is not in this clone's history/);
  });
  it('no freshness supplied renders no freshness line (other renderers unchanged)', () => {
    assert.doesNotMatch(renderDriftIssue(base).markdown, /Index freshness/);
  });
  it('starts with sticky marker', () => {
    const { markdown } = renderDriftIssue({
      drift: { score: 25 }, threshold: 20, status: 'RED',
      generatedAt: '2026-05-01T00:00:00Z', commitSha: 'abc', refreshId: 'rid',
      repoName: 'r',
    });
    assert.ok(markdown.startsWith('<!-- audit-loop:architectural-drift -->'));
  });
  it('collapses long tail under <details>', () => {
    const clusters = Array.from({ length: 8 }, (_, i) => ({
      label: `cluster ${i}`, similarity: 0.9, members: [{ symbolName: `s${i}`, filePath: 'a.mjs' }],
    }));
    const { markdown, longTailHidden } = renderDriftIssue({
      drift: { score: 30 }, threshold: 20, status: 'RED',
      generatedAt: 't', commitSha: 'c', refreshId: 'r',
      repoName: 'x', clusters,
    });
    assert.ok(markdown.includes('<details>'));
    assert.ok(markdown.match(/<summary>Long tail/));
    assert.equal(longTailHidden, 3);
  });
});

describe('renderDriftIssue — the copies sections (drift-new-copies-rule plan, section 2.4)', () => {
  const base = { drift: { score: 108 }, threshold: 20, status: 'GREEN', generatedAt: 't', commitSha: 'a6b035b3', refreshId: 'r', repoName: 'x' };
  const group = (name, n) => ({ kind: 'function', name, files: Array.from({ length: n }, (_, i) => `src/${name}${i}.js`) });
  const list = (over) => ({ mode: 'list', new: [], gone: [], belowRule: [], listed: 3, ...over });

  it('no copies argument: the report is the one every consumer already gets', () => {
    const { markdown } = renderDriftIssue(base);
    assert.doesNotMatch(markdown, /recorded list|New copies|trend/i);
    assert.match(markdown, /0 metrics fired for 4 weeks/);
  });
  it('score mode adds one line saying how to create the list, and keeps the old decision rule', () => {
    const { markdown } = renderDriftIssue({ ...base, copies: { mode: 'score', new: null, gone: null, belowRule: null, listed: null } });
    assert.match(markdown, /No recorded list of known copies/);
    assert.match(markdown, /--update-copies-list/);
    assert.match(markdown, /0 metrics fired for 4 weeks/);
  });
  it('list mode labels the score a trend and states its own rule', () => {
    const { markdown } = renderDriftIssue({ ...base, copies: list() });
    assert.match(markdown, /Drift score:\*\* 108 \/ threshold 20 \(a trend only/);
    assert.match(markdown, /Red when any copy is new/);
    assert.doesNotMatch(markdown, /0 metrics fired for 4 weeks/);
  });
  it('a score or layering count that was not read says unknown, never 0', () => {
    for (const status of ['UNKNOWN', 'RED']) {
      const { markdown } = renderDriftIssue({ ...base, status, drift: { score: null, layering_violations: undefined }, copies: list() });
      assert.match(markdown, /Drift score:\*\* unknown \//);
      assert.match(markdown, /Layering violations [^\n]*\*\* unknown/);
    }
    assert.match(renderDriftIssue({ ...base, drift: { score: 0, layering_violations: 0 } }).markdown, /Drift score:\*\* 0 \//);
  });
  it('new copies come first, with the rename hint', () => {
    const n = { ...group('f', 3), newFiles: ['src/f2.js'], possibleRenames: ['src/old.js'] };
    const { markdown } = renderDriftIssue({ ...base, copies: list({ new: [n], gone: [group('g', 2)], belowRule: [group('h', 2)] }) });
    assert.ok(markdown.indexOf('## New copies') < markdown.indexOf('## Recorded copies that are gone'));
    assert.ok(markdown.indexOf('## Recorded copies that are gone') < markdown.indexOf('## Short copies in two files'));
    assert.match(markdown, /\*\*f\*\* in 3 files, 1 new: `src\/f2\.js`; possible rename of `src\/old\.js`/);
  });
  it('a group of 1,000 files shows 10 and says "990 more"; 25 groups show 20 and say 5 more', () => {
    const huge = { ...group('huge', 1000), newFiles: group('huge', 1000).files, possibleRenames: [] };
    const { markdown } = renderDriftIssue({ ...base, copies: list({ new: [huge] }) });
    assert.match(markdown, /and 990 more/);
    assert.equal((markdown.match(/src\/huge\d+\.js/g) || []).length, 10);
    const moved = { ...huge, possibleRenames: Array.from({ length: 300 }, (_, i) => `src/old${i}.js`) };
    assert.match(renderDriftIssue({ ...base, copies: list({ new: [moved] }) }).markdown, /and 290 more \(edit/);
    const many = Array.from({ length: 25 }, (_, i) => ({ ...group(`n${i}`, 2), newFiles: group(`n${i}`, 2).files, possibleRenames: [] }));
    const r = renderDriftIssue({ ...base, copies: list({ new: many }) }).markdown;
    assert.match(r, /New copies \(these turn the check red\) \(25\)/);
    assert.match(r, /and 5 more groups not shown/);
    assert.equal((r.match(/\*\*n\d+\*\*/g) || []).length, 20);
  });
});
