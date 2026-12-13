/**
 * An input a command cannot read must stop it, not stand in as "nothing to check" or a default.
 * Plan: docs/plans/debt-section-d-audit-engine.md.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { extractDomainMapDomains, extractDocDomains } from '../scripts/check-architecture-intent-drift.mjs';
import { parseArgs } from '../scripts/skills-fit-check.mjs';
import { parseDays } from '../scripts/audit-metrics.mjs';
import { validateGroup } from '../scripts/check-gitignore-policy.mjs';

describe('domain map and intent doc', () => {
  it('refuses a `rules` that is not a list, and accepts an empty one', () => {
    assert.throws(() => extractDomainMapDomains('{"rules":{}}'), /not an array/);
    assert.equal(extractDomainMapDomains('{"rules":[]}').size, 0);
  });
  it('keeps a fence open past a marker followed by text', () => {
    const doc = ['## Domains', '```', '```not-a-close', '### `fake`', '```', '### `real`'].join('\n');
    assert.deepEqual([...extractDocDomains(doc)], ['real']);
  });
  it('ignores headings inside fenced code', () => {
    const doc = ['```md', '## Domains', '### `fake`', '```', '## Domains', '### `real`', '```', '## Next', '```', '### `also-real`', '## Other'].join('\n');
    assert.deepEqual([...extractDocDomains(doc)], ['real', 'also-real']);
  });
});

describe('command arguments', () => {
  it('fit-check refuses an unknown argument and a --repo-root with no path', () => {
    assert.throws(() => parseArgs(['--jsn']), /unknown argument/);
    assert.throws(() => parseArgs(['--repo-root']), /needs a path/);
    assert.throws(() => parseArgs(['--repo-root', '--json']), /needs a path/);
    assert.equal(parseArgs(['--json']).json, true);
  });
  it('metrics refuses a window that is not a positive integer', () => {
    assert.equal(parseDays([]), 30);
    assert.equal(parseDays(['--days', '7']), 7);
    for (const bad of [['--days'], ['--days', '0'], ['--days', '7d'], ['--days', '-3']]) assert.throws(() => parseDays(bad), /positive integer/);
    assert.throws(() => parseDays(['--days', '999999999']), /at most/);
  });
  it('device presets refuses a flag with no value', () => {
    const r = spawnSync(process.execPath, ['scripts/lib/device-presets.mjs', 'prep-matrix', '--device'], { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--device needs a value/);
  });
});

describe('gitignore declaration tokens', () => {
  it('does not take an empty value from the next line', () => {
    const problems = validateGroup({ comment: 'Category: P\nDurable home:\nRecoverable: from the store\nDisposable: no', patterns: ['x'], line: 1 });
    assert.match(problems.join('\n'), /requires `Durable home:`/);
  });
});
