/** record-symbol-definitions reports requested vs mapped, so a short id map is never read as a complete write (drift burndown Phase 4). */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { recordSymbolDefinitionsCmd } from '../scripts/lib/cross-skill/commands/arch-refresh.mjs';

const run = (defs, map) => recordSymbolDefinitionsCmd({ payload: () => ({ repoId: 'r', definitions: defs }), deps: { recordSymbolDefinitions: async () => map } });

describe('recordSymbolDefinitionsCmd receipt', () => {
  it('a complete mapping reports requested === mapped and no partial flag', async () => {
    const r = await run([{ k: 1 }, { k: 2 }], { a: 1, b: 2 });
    assert.deepEqual([r.requested, r.mapped, r.partial], [2, 2, undefined]);
  });
  it('a short mapping is flagged partial, not reported as a clean write', async () => {
    const r = await run([{ k: 1 }, { k: 2 }, { k: 3 }], { a: 1 });
    assert.deepEqual([r.requested, r.mapped, r.partial], [3, 1, true]);
  });
  it('an empty mapping for a non-empty request still throws WRITE_UNVERIFIED', async () => {
    await assert.rejects(() => run([{ k: 1 }], {}), (e) => e.code === 'WRITE_UNVERIFIED' || /unverified|no id mapping/i.test(e.message));
  });
});
