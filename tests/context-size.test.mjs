/**
 * @fileoverview The shared AGENTS.md size oracle (scripts/lib/claudemd/context-size.mjs):
 * the unit is CHARACTERS of the decoded text, and the cap resolution agrees with the
 * gate (`check-context-drift.mjs`) it was extracted from.
 *
 * Plan: docs/plans/dashboard-home-summary.md §2 (Health strip, AGENTS.md size).
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  agentsMdCharCount, resolveMaxAgentsMdChars, DEFAULT_MAX_AGENTS_MD_CHARS,
} from '../scripts/lib/claudemd/context-size.mjs';
import { runDriftCheck } from '../scripts/check-context-drift.mjs';


function withRepo(agents, config, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-size-'));
  try {
    fs.writeFileSync(path.join(dir, 'AGENTS.md'), agents);
    if (config !== undefined) fs.writeFileSync(path.join(dir, '.claude-context-allowlist.json'), config);
    return fn(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

describe('agentsMdCharCount', () => {
  test('counts characters of the decoded text, never bytes', () => {
    const text = 'é'.repeat(100) + '—'.repeat(50); // 150 chars, 100*2 + 50*3 = 350 bytes
    assert.notEqual(Buffer.byteLength(text, 'utf8'), text.length, 'fixture must separate bytes from chars');
    assert.equal(agentsMdCharCount(text), 150);
    assert.equal(agentsMdCharCount('abc'), 3);
    assert.equal(agentsMdCharCount(''), 0);
  });

  test('a file on disk: char count differs from statSync size when non-ASCII', () => {
    withRepo('# Δ\n' + 'é'.repeat(10), undefined, (dir) => {
      const file = path.join(dir, 'AGENTS.md');
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(fs.statSync(file).size > text.length);
      assert.equal(agentsMdCharCount(text), text.length);
    });
  });
});

describe('resolveMaxAgentsMdChars', () => {
  test('default when no config', () => {
    withRepo('x', undefined, (dir) => assert.deepEqual(resolveMaxAgentsMdChars(dir), { cap: DEFAULT_MAX_AGENTS_MD_CHARS, source: 'default', problem: null }));
    assert.equal(DEFAULT_MAX_AGENTS_MD_CHARS, 79000);
  });
  test('a valid config wins', () => {
    withRepo('x', JSON.stringify({ maxAgentsMdChars: 1234 }), (dir) => assert.deepEqual(resolveMaxAgentsMdChars(dir), { cap: 1234, source: 'config', problem: null }));
  });
  test('M14: a config problem is REPORTED with the gate\'s own text, never silently replaced by the default', () => {
    for (const [name, cfg, kind] of [
      ['bad JSON', '{nope', /Failed to parse/],
      ['schema-invalid (unknown key)', JSON.stringify({ maxAgentsMdChars: 100, surprise: 1 }), /Invalid config at/],
      ['non-positive', JSON.stringify({ maxAgentsMdChars: -5 }), /Invalid config at/],
      ['wrong type', JSON.stringify({ maxAgentsMdChars: 'big' }), /Invalid config at/],
      ['retired field', JSON.stringify({ maxAgentsMdLines: 1200 }), /"maxAgentsMdLines" was retired 2026-08-01/],
    ]) {
      withRepo('x', cfg, (dir) => {
        const r = resolveMaxAgentsMdChars(dir);
        assert.equal(r.source, 'default', name);
        assert.match(r.problem, kind, name);
      });
    }
  });
  test('M14: an UNREADABLE config (a directory in its place) is a problem too', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-size-'));
    try {
      fs.mkdirSync(path.join(dir, '.claude-context-allowlist.json'));
      const r = resolveMaxAgentsMdChars(dir);
      assert.match(r.problem, /Failed to parse/);
    } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
  test('the retired field with a valid cap still reports the problem but keeps the cap (the gate does the same)', () => {
    withRepo('x', JSON.stringify({ maxAgentsMdLines: 1200, maxAgentsMdChars: 5000 }), (dir) => {
      const r = resolveMaxAgentsMdChars(dir);
      assert.equal(r.cap, 5000);
      assert.match(r.problem, /retired/);
    });
  });
  test('a missing root yields the default and no problem', () => {
    assert.deepEqual(resolveMaxAgentsMdChars(path.join(os.tmpdir(), 'definitely-not-here-ctx-size')), { cap: DEFAULT_MAX_AGENTS_MD_CHARS, source: 'default', problem: null });
  });
});

describe('parity with check-context-drift.mjs (one oracle, not a copy)', () => {
  const agents = '# AGENTS.md\n\n' + 'é'.repeat(300) + '\n';
  const cases = [
    ['valid cap below size', JSON.stringify({ maxAgentsMdChars: 100 })],
    ['valid cap above size', JSON.stringify({ maxAgentsMdChars: 100000 })],
    ['absent config', undefined],
    ['unparseable config', '{nope'],
    ['schema-invalid config', JSON.stringify({ maxAgentsMdChars: 100, extra: true })],
  ];
  for (const [name, cfg] of cases) {
    test(name, () => {
      withRepo(agents, cfg, (dir) => {
        const cap = resolveMaxAgentsMdChars(dir).cap;
        const { findings } = runDriftCheck(dir);
        const oversized = findings.filter((f) => f.ruleId === 'ctx/oversized-agents-md');
        const size = agentsMdCharCount(agents);
        assert.equal(oversized.length, size > cap ? 1 : 0, `size ${size} vs cap ${cap}`);
        if (oversized.length) {
          assert.match(oversized[0].message, new RegExp(`is ${size} characters .* the ${cap}-character`));
        }
      });
    });
  }
});

describe('kernel byte budget (ctx/agents-md-kernel-*)', () => {
  const MARK = '<!-- agents-md:kernel-end -->';
  const ruleIds = (dir) => runDriftCheck(dir).findings.map((f) => f.ruleId);

  test('kernelByteOffset counts UTF-8 bytes before the marker, null without one', async () => {
    const { kernelByteOffset } = await import('../scripts/lib/claudemd/context-size.mjs');
    assert.equal(kernelByteOffset('abc'), null);
    assert.equal(kernelByteOffset('é—\n' + MARK), 6); // 2 + 3 bytes + the newline
  });

  test('over budget fails: marker one byte past the budget', () => {
    withRepo('# A\n' + 'x'.repeat(30716) + '\n' + MARK + '\n', undefined, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-over-budget'));
    });
  });

  test('exactly at budget passes', () => {
    withRepo('# A\n' + 'x'.repeat(30715) + '\n' + MARK + '\n', undefined, (dir) => {
      assert.ok(!ruleIds(dir).includes('ctx/agents-md-kernel-over-budget'));
    });
  });

  test('no marker and a big file is advisory only (info), never a warn', () => {
    withRepo('# A\n' + 'x'.repeat(40000) + '\n', undefined, (dir) => {
      const f = runDriftCheck(dir).findings.filter((x) => x.ruleId.startsWith('ctx/agents-md-kernel'));
      assert.deepEqual(f.map((x) => [x.ruleId, x.severity]), [['ctx/agents-md-kernel-unmarked', 'info']]);
    });
  });

  test('kernelHeadings: heading after the marker, a missing heading, and a removed marker all fail', () => {
    const cfg = JSON.stringify({ kernelHeadings: ['## Rules'] });
    withRepo('# A\n## Rules\nx\n' + MARK + '\n## Tail\n', cfg, (dir) => {
      assert.ok(!ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'), 'heading before marker passes');
    });
    withRepo('# A\n' + MARK + '\n## Rules\nx\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'), 'heading after marker fails');
    });
    withRepo('# A\n## Other\n' + MARK + '\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'), 'absent heading fails');
    });
    withRepo('# A\n## Rules\nx\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'), 'removed marker fails');
    });
  });

  test('maxKernelBytes config overrides the default', () => {
    withRepo('# A\n' + 'x'.repeat(200) + '\n' + MARK + '\n', JSON.stringify({ maxKernelBytes: 100 }), (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-over-budget'));
    });
  });

  test('a configured heading with the marker INSIDE its section fails (rules below the marker)', () => {
    const cfg = JSON.stringify({ kernelHeadings: ['## Safety'] });
    withRepo('# A\n## Safety\n' + MARK + '\nthe rules live down here\n## Tail\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'));
    });
    // positive control: the marker sits after the whole section, only a comment before the next H2
    withRepo('# A\n## Safety\nthe rules\n' + MARK + '\n<!-- note -->\n## Tail\n', cfg, (dir) => {
      assert.ok(!ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'));
    });
  });

  test('a heading inside a fenced code block or an HTML comment is not a section', () => {
    const cfg = JSON.stringify({ kernelHeadings: ['## Safety'] });
    withRepo('# A\n```md\n## Safety\n```\n' + MARK + '\n## Safety\nreal one, below the marker\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'), 'the fenced example must not satisfy the check');
    });
    withRepo('# A\n<!--\n## Safety\n-->\n' + MARK + '\n## Safety\nbelow\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-missing-heading'), 'the commented example must not satisfy the check');
    });
  });

  test('an example of the marker in prose, inline code or a fence is not the marker', () => {
    const cfg = JSON.stringify({ maxKernelBytes: 100 });
    // the only marker is the real one, far past the budget; the early examples must not be measured instead
    const FENCE = '```';
    const early = 'Put ' + MARK + ' after the rules.\n' + FENCE + '\n' + MARK + '\n' + FENCE + '\n';
    withRepo('# A\n' + early + 'x'.repeat(300) + '\n' + MARK + '\n', cfg, (dir) => {
      assert.ok(ruleIds(dir).includes('ctx/agents-md-kernel-over-budget'), 'measured the example, not the real marker');
    });
    withRepo('# A\nsee ' + MARK + ' in the docs\n' + 'x'.repeat(300) + '\n', cfg, (dir) => {
      assert.ok(!ruleIds(dir).includes('ctx/agents-md-kernel-over-budget'), 'inline mention treated as a marker');
    });
  });
});
