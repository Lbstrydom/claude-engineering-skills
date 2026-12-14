/**
 * @fileoverview The env-isolation helper must not itself leak env.
 *
 * Behavioural (not source-scan): these drive the real helper and assert on
 * `process.env` afterwards.
 *
 * Plan: docs/plans/debt-burndown-workstreams.md §4 WS-B4.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PROVIDER_ENV_VARS, withScrubbedProviderEnv } from './helpers/provider-env.mjs';

const K = 'ANTHROPIC_BASE_URL';

describe('withScrubbedProviderEnv', () => {
  it('scrubs inside the scope and restores exactly afterwards', async () => {
    process.env[K] = 'https://ambient.example';
    await withScrubbedProviderEnv(() => {
      assert.equal(process.env[K], undefined, 'must be scrubbed inside');
    });
    assert.equal(process.env[K], 'https://ambient.example', 'must be restored after');
    delete process.env[K];
  });

  it('restores after a THROWING body (a failing test must not leak)', async () => {
    process.env[K] = 'https://ambient.example';
    await assert.rejects(() => withScrubbedProviderEnv(() => { throw new Error('boom'); }), /boom/);
    assert.equal(process.env[K], 'https://ambient.example');
    delete process.env[K];
  });

  it('preserves unset-vs-empty (presence is what the resolvers read)', async () => {
    delete process.env[K];
    await withScrubbedProviderEnv(() => {});
    assert.equal(Object.prototype.hasOwnProperty.call(process.env, K), false,
      'an absent var must not come back as an empty string');

    process.env[K] = '';
    await withScrubbedProviderEnv(() => {});
    assert.equal(process.env[K], '', 'an empty var must come back empty, not absent');
    delete process.env[K];
  });

  it('cleans up a `set` key that is OUTSIDE the managed list (Gemini G1)', async () => {
    const CUSTOM = 'WS_B4_CUSTOM_PROBE';
    assert.ok(!PROVIDER_ENV_VARS.includes(CUSTOM), 'precondition: not managed');
    assert.equal(process.env[CUSTOM], undefined);

    await withScrubbedProviderEnv(() => {
      assert.equal(process.env[CUSTOM], 'injected', 'set must apply inside the scope');
    }, { set: { [CUSTOM]: 'injected' } });

    assert.equal(Object.prototype.hasOwnProperty.call(process.env, CUSTOM), false,
      'an injected key outside `vars` must not leak into every subsequent test');
  });

  it('`set` applies AFTER scrubbing, so a managed var can be forced', async () => {
    process.env[K] = 'ambient';
    await withScrubbedProviderEnv(() => {
      assert.equal(process.env[K], 'forced');
    }, { set: { [K]: 'forced' } });
    assert.equal(process.env[K], 'ambient');
    delete process.env[K];
  });

  it('a genuinely NESTED scope does not deadlock on its own owner', async () => {
    const out = await withScrubbedProviderEnv(async () => {
      return withScrubbedProviderEnv(() => 'nested-ok');
    });
    assert.equal(out, 'nested-ok');
  });

  it('concurrent scopes serialise instead of interleaving', async () => {
    // The G1 class: with a global counter, once A awaited, B saw depth>0 and
    // bypassed the queue, mutating env underneath A.
    process.env[K] = 'original';
    const seen = [];
    await Promise.all([
      withScrubbedProviderEnv(async () => {
        process.env[K] = 'A';
        await new Promise((r) => setTimeout(r, 30));
        seen.push(['A', process.env[K]]);
      }),
      withScrubbedProviderEnv(async () => {
        process.env[K] = 'B';
        await new Promise((r) => setTimeout(r, 10));
        seen.push(['B', process.env[K]]);
      }),
    ]);
    for (const [who, val] of seen) assert.equal(val, who, `${who} saw its own value, not the other scope's`);
    assert.equal(process.env[K], 'original', 'the outer value survives both scopes');
    delete process.env[K];
  });
});

describe('the two scrub layers stay in sync', () => {
  it('every ROUTING selector the runner scrubs is also scrubbed per-test', async () => {
    // The layers differ on purpose — the runner never scrubs credentials
    // (CI injects keys by env; a key with no routing selector is inert), while
    // this helper may. What must NOT drift is the routing half: a selector the
    // runner knows about but this list misses could still steer a test that
    // sets up its own env. Comparing the two lists is what found four missing.
    const { SCRUBBED_ROUTING_ENV } = await import('../scripts/run-tests.mjs');
    const missing = SCRUBBED_ROUTING_ENV.filter((k) => !PROVIDER_ENV_VARS.includes(k));
    assert.deepEqual(missing, [],
      `routing selectors scrubbed by run-tests.mjs but not by PROVIDER_ENV_VARS: ${missing.join(', ')}`);
  });

  it('does NOT require the runner to scrub credentials (that would break CI)', async () => {
    const { SCRUBBED_ROUTING_ENV } = await import('../scripts/run-tests.mjs');
    const creds = SCRUBBED_ROUTING_ENV.filter((k) => /API_KEY/.test(k));
    assert.deepEqual(creds, [],
      'the runner layer must stay routing-only — CI legitimately injects API keys by env');
  });
});

it('concurrent NESTED siblings take turns: one never sees the other\'s environment', async () => {
  const KEY = 'C3_NESTED_PROBE';
  const seen = [];
  const sibling = (value, ms) => withScrubbedProviderEnv(async () => {
    await new Promise((r) => setTimeout(r, ms));
    seen.push([value, process.env[KEY]]);
  }, { set: { [KEY]: value } });
  await withScrubbedProviderEnv(() => Promise.all([sibling('a', 20), sibling('b', 5)]));
  assert.deepEqual(seen, [['a', 'a'], ['b', 'b']]);
  assert.equal(process.env[KEY], undefined, 'and nothing leaks out');
});


it('an owner whose callback rejects still waits for a queued sibling before restoring', async () => {
  const KEY = 'C3_NESTED_REJECT_PROBE';
  let seen;
  await assert.rejects(withScrubbedProviderEnv(() => Promise.all([
    withScrubbedProviderEnv(async () => { throw new Error('first'); }),
    withScrubbedProviderEnv(async () => { await new Promise((r) => setTimeout(r, 10)); seen = process.env[KEY]; }, { set: { [KEY]: 'kept' } }),
  ])), /first/);
  assert.equal(seen, 'kept');
  assert.equal(process.env[KEY], undefined);
});

it('a descendant that opens a scope after its owner returned takes its turn at the top level', async () => {
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const order = [];
  const scoped = (name) => withScrubbedProviderEnv(async () => { order.push(`${name}+`); await nap(20); order.push(`${name}-`); });
  let late;
  await withScrubbedProviderEnv(async () => { late = nap(5).then(() => scoped('late')); });
  await Promise.all([scoped('next'), late]);
  assert.deepEqual(order, ['next+', 'next-', 'late+', 'late-']);
});
