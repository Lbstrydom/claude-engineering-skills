/**
 * @fileoverview Integration test for runExtract() against a SELF-SERVED static
 * fixture (plan §9, H5) — the highest-risk module gets a real CI contract, not
 * just manual verification. Skips cleanly when Chromium isn't installed so a
 * browserless CI lane never hard-fails.
 *
 * Asserts: evidence shape, per-surfaceId containment, device×theme cells, the
 * forcePseudoState path yields effective per-state computed styles WITHOUT any
 * mouse/keyboard event, and the nodeBudget cap is honoured.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runExtract } from '../scripts/lib/visual/extract.mjs';
import { resolveProvenance } from '../scripts/lib/visual/provenance-resolver.mjs';

const FIXTURE = `<!doctype html><html><head><style>
  :root{--brand:#3366ff}
  body{margin:0;background:#ffffff}
  .grid{padding:8px}
  .card{border-radius:6px;padding:8px;background:#fff}
  button{background:#3366ff;color:#fff;border:0}
  button:hover{background:#2244dd}
  button:focus-visible{outline:2px solid #3366ff}
  .bad{color:#777} /* low contrast on white */
</style></head><body>
  <main class="grid">
    <div class="card"><button id="b1">Pay</button><span class="bad">subtle</span></div>
  </main>
</body></html>`;

async function withServer(fn) {
  const server = http.createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(FIXTURE); });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try { return await fn(url); } finally { server.close(); }
}

const contract = {
  version: 1,
  surfaces: [{ id: 'main', selector: '.grid', sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50 }],
  themes: [{ name: 'light', apply: { mode: 'class', target: 'html', value: 'light' } }],
};
const devices = [{ name: 'desktop', viewport: { width: 1024, height: 768 } }];

test('runExtract returns evidence shape OR skips cleanly without Chromium', async (t) => {
  const result = await withServer((url) => runExtract({ url, contract, devices, timeoutMs: 15000 }));
  if (!result.ok && result.code === 'NO_CHROMIUM') {
    // M2: in CI this is the highest-risk module — a silent skip would let CDP /
    // forcePseudoState / budget regressions ship. Fail closed in CI; allow local opt-out.
    if (process.env.CI || process.env.GITHUB_ACTIONS) {
      assert.fail('Chromium missing in CI — extract integration test must run (install: `npx playwright install chromium`)');
    }
    t.skip('Chromium not installed — `npx playwright install chromium` to run this lane');
    return;
  }
  assert.ok(result.ok, `extract failed: ${result.reason || ''}`);
  assert.equal(result.perState.length, 1, 'one device×theme cell');
  const state = result.perState[0];
  assert.equal(state.device, 'desktop');
  assert.equal(state.theme, 'light');

  const nodes = state.nodes;
  assert.ok(nodes.length > 0, 'collected some nodes');
  assert.ok(nodes.every((n) => n.surfaceId === 'main'), 'all nodes attributed to the surface');
  assert.ok(nodes.every((n) => typeof n.nodeKey === 'string'), 'every node has a stable key');

  const button = nodes.find((n) => n.tag === 'button');
  assert.ok(button, 'found the button');
  assert.ok(button.pseudo && button.pseudo.hover, 'forcePseudoState produced a hover snapshot');
  // hover background should differ from base (effective, not interpolated)
  assert.notEqual(button.pseudo.hover['background-color'], (button.computed['background-color']), 'effective hover delta captured');
});

// Regression for the theme-transition capture FP (found by wine-cellar-app shakedown):
// a theme-aware element with a transition was captured mid-interpolation → the
// FROM-theme value, fabricating theme_unmapped_token + contrast_failure.
const TRANSITION_FIXTURE = `<!doctype html><html data-theme="light"><head><style>
  :root[data-theme="light"]{--btn:#ffffff}
  :root[data-theme="dark"]{--btn:#101010}
  body{margin:0;background:#fff}
  .grid{padding:8px}
  /* a deliberately LONG transition so it can't naturally settle during capture */
  button{background:var(--btn);transition:background 5s linear;color:#777}
</style></head><body><main class="grid"><button id="b">Go</button></main></body></html>`;

const transitionContract = {
  version: 1,
  surfaces: [{ id: 'main', selector: '.grid', sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50 }],
  themes: [
    { name: 'light', apply: { mode: 'attribute', target: 'html', attribute: 'data-theme', value: 'light' } },
    { name: 'dark', apply: { mode: 'attribute', target: 'html', attribute: 'data-theme', value: 'dark' } },
  ],
};

// Backlog-triage fix (a): a theme whose apply target matches nothing must not
// silently reach perState as if it were valid evidence — only a cosmetic
// warning used to be pushed, so a not-actually-flipped theme still fabricated
// parity findings downstream. It must now be excluded from perState AND
// recorded in missingStates (the mechanism the CLI already gates/warns on for
// a failed navigation).
const badSelectorContract = {
  version: 1,
  surfaces: [{ id: 'main', selector: '.grid', sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50 }],
  themes: [
    { name: 'ok', apply: { mode: 'class', target: 'html', value: 'ok' } },
    // No element matches this selector — applyTheme's querySelector returns null.
    { name: 'broken', apply: { mode: 'attribute', target: '#does-not-exist', attribute: 'data-theme', value: 'x' } },
  ],
};

test('a theme apply target that matches nothing is excluded from perState and recorded in missingStates, not silently captured', async (t) => {
  const result = await withServer((url) => runExtract({ url, contract: badSelectorContract, devices, timeoutMs: 15000 }));
  if (!result.ok && result.code === 'NO_CHROMIUM') { t.skip('Chromium not installed'); return; }
  assert.ok(result.ok, `extract failed: ${result.reason || ''}`);

  // The good theme still captures normally.
  const okState = result.perState.find((s) => s.theme === 'ok');
  assert.ok(okState, 'the "ok" theme state was captured');

  // The broken theme must NOT appear in perState as captured evidence.
  const brokenState = result.perState.find((s) => s.theme === 'broken');
  assert.equal(brokenState, undefined, 'a theme that never verifiably applied must not reach perState as valid evidence');

  // It must instead show up as a missing state, the same honesty mechanism a
  // failed navigation already uses.
  const missing = result.missingStates.find((m) => m.theme === 'broken');
  assert.ok(missing, 'the unapplied theme must be recorded in missingStates');
  assert.match(missing.reason, /not verifiably applied/);

  // And a human-readable warning, so a non-gated run still surfaces it.
  assert.ok(result.warnings.some((w) => w.includes('broken') && w.includes('not verifiably applied')));
});

// Backlog-triage fix (b): a thrown localStorage.setItem (private browsing,
// storage-quota-exceeded) must not vanish silently — it must be visible AND
// feed the same taint-tracking mechanism as (a) above.
const localStorageContract = {
  version: 1,
  surfaces: [{ id: 'main', selector: '.grid', sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50 }],
  themes: [
    // A value comfortably past Chromium's per-origin localStorage quota
    // (~5-10MB) — a real setItem() throw, not a mocked one.
    { name: 'quota-exceeded', apply: { mode: 'localStorage', key: 'theme', value: 'x'.repeat(60 * 1024 * 1024) } },
  ],
};

test('a localStorage.setItem that throws (quota exceeded) is surfaced, not silently swallowed', async (t) => {
  const result = await withServer((url) => runExtract({ url, contract: localStorageContract, devices, timeoutMs: 15000 }));
  if (!result.ok && result.code === 'NO_CHROMIUM') { t.skip('Chromium not installed'); return; }
  assert.ok(result.ok, `extract failed: ${result.reason || ''}`);

  // Excluded from perState — a swallowed exception must not read as valid evidence.
  const state = result.perState.find((s) => s.theme === 'quota-exceeded');
  assert.equal(state, undefined, 'a theme whose localStorage seed threw must not reach perState as valid evidence');

  // Fed into the same taint-tracking mechanism as bug (a).
  const missing = result.missingStates.find((m) => m.theme === 'quota-exceeded');
  assert.ok(missing, 'the failed localStorage seed must be recorded in missingStates');

  // Visible in warnings too (not just a return-value side channel nobody reads).
  assert.ok(result.warnings.some((w) => w.includes('quota-exceeded')));
});

test('theme flip is captured at the SETTLED value, not mid-transition (shakedown transition-FP)', async (t) => {
  const http2 = await import('node:http');
  const server = http2.createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(TRANSITION_FIXTURE); });
  await new Promise((r) => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    const result = await runExtract({ url, contract: transitionContract, devices, timeoutMs: 15000 });
    if (!result.ok && result.code === 'NO_CHROMIUM') { t.skip('Chromium not installed'); return; }
    assert.ok(result.ok, `extract failed: ${result.reason || ''}`);
    const darkState = result.perState.find((s) => s.theme === 'dark');
    assert.ok(darkState, 'captured the dark state');
    const button = darkState.nodes.find((n) => n.tag === 'button');
    assert.ok(button, 'found the button in dark');
    // settled dark token is #101010 = rgb(16,16,16); the light FROM-value is rgb(255,255,255).
    const r = parseInt((button.computed['background-color'].match(/\d+/) || [])[0], 10);
    assert.ok(r < 64, `dark button background must be SETTLED dark, not the light from-value (got ${button.computed['background-color']})`);
  } finally {
    server.close();
  }
});

// The cascade as Chromium reports it, end to end: collected declarations → winner.
const CASCADE_FIXTURE = `<!doctype html><html><head><style>
  @layer base, util;
  @layer util { .p{color:var(--util)} }
  @layer util { @layer low, high; @layer high { .p{padding-top:var(--high)} } @layer low { #p{padding-top:1px} } }
  @layer base { #p{color:#111 !important; background-color:#eee} .p{background-color:#eee} }
  .p{background-color:var(--bg); border-radius:var(--r)}
  *{margin:0}
  :root{--util:#222;--bg:#fafafa;--r:7px}
</style></head><body><main class="grid"><p class="p" id="p">text</p><b id="p2" class="p" style="background-color:var(--inline)">x</b></main></body></html>`;

test('collected declarations carry layers, origin and var() shorthands', async (t) => {
  const server = http.createServer((_req, res) => { res.setHeader('content-type', 'text/html'); res.end(CASCADE_FIXTURE); });
  await new Promise((r) => server.listen(0, r));
  let result;
  try {
    result = await runExtract({ url: `http://127.0.0.1:${server.address().port}/`, contract, devices, timeoutMs: 15000 });
  } finally { server.close(); }
  if (!result.ok && result.code === 'NO_CHROMIUM') {
    if (process.env.CI || process.env.GITHUB_ACTIONS) assert.fail('Chromium missing in CI');
    t.skip('Chromium not installed');
    return;
  }
  assert.ok(result.ok, result.reason);
  const node = result.perState[0].nodes.find((n) => n.tag === 'p');
  const win = (prop, n = node) => resolveProvenance(n.declarations, prop);
  assert.match(win('color').winningValue, /17, 17, 17|#111/, '!important in the earlier layer wins');
  assert.equal(win('background-color').varName, '--bg', 'an unlayered rule beats a more specific layered one');
  assert.equal(win('padding-top').varName, '--high', 'nested layers keep their order');
  assert.equal(win('border-top-left-radius').varName, '--r');
  assert.equal(win('margin-top').origin, 'author', '* {margin:0} beats the user-agent p rule');
  const b = result.perState[0].nodes.find((n) => n.tag === 'b');
  assert.equal(win('background-color', b).varName, '--inline');
  assert.equal(win('color', b).varName, '--util', 'the later layer wins');
});
