/**
 * @fileoverview wine reports 50ad0f9a (declarations never collected for non-interactive
 * nodes → tokened colour gates as theme_unmapped_token) and 380d6064 / c8a81b23 (no way to
 * reach interaction-opened surfaces: declared `reach` steps).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { runExtract } from '../scripts/lib/visual/extract.mjs';
import { runThemeParity } from '../scripts/lib/visual/theme-parity.mjs';
import { VisualContractSchema, computeContractDigest } from '../scripts/lib/visual/schema.mjs';

const PAGE = `<!doctype html><html><head><style>
  :root{--hdr:#722f37}
  body{margin:0;background:#fff}
  .hdr{background-color:var(--hdr);color:#ffffff;padding:8px}
  .lit{background-color:#123456;color:#ffffff;padding:8px}
  #open{padding:4px}
  .modal{display:none;padding:12px;background:#eee}
  .modal.open{display:block}
</style></head><body>
  <main class="grid"><div class="hdr"><span class="title">Header</span></div><div class="lit"><span>Literal</span></div></main>
  <button id="open" onclick="document.querySelector('.modal').classList.add('open');document.querySelector('.modal').innerHTML='<p class=msg>Opened</p>'">Open</button>
  <section class="modal"></section>
</body></html>`;

async function serve(fn) {
  const server = http.createServer((_q, res) => { res.setHeader('content-type', 'text/html'); res.end(PAGE); });
  await new Promise((r) => server.listen(0, r));
  try { return await fn(`http://127.0.0.1:${server.address().port}/`); } finally { server.close(); }
}
const surface = (o) => ({ sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50, ...o });
const themes = [{ name: 'light', apply: { mode: 'class', target: 'html', value: 'light' } }];
const devices = [{ name: 'desktop', viewport: { width: 800, height: 600 } }];
const run = (url, surfaces) => runExtract({ url, contract: { version: 1, surfaces, themes }, devices, timeoutMs: 15000 });
const skipIfNoChromium = (t, r) => { if (!r.ok && r.code === 'NO_CHROMIUM') { if (process.env.CI || process.env.GITHUB_ACTIONS) assert.fail('Chromium missing in CI'); t.skip('Chromium not installed'); return true; } return false; };

test('declarations are collected for NON-interactive nodes: a tokened div background carries provenance', async (t) => {
  const r = await serve((url) => run(url, [surface({ id: 'main', selector: '.grid' })]));
  if (skipIfNoChromium(t, r)) return;
  const nodes = r.perState[0].nodes;
  const hdr = nodes.find((n) => n.tag === 'div' && n.computed['background-color'] === 'rgb(114, 47, 55)');
  assert.ok(hdr, 'tokened header div captured');
  assert.equal(hdr.interactive, false);
  assert.equal(hdr.provenance, 'collected');
  assert.equal(hdr.matched['background-color']?.usesToken, true, 'var(--hdr) provenance resolved on a non-interactive node');
  const lit = nodes.find((n) => n.tag === 'div' && n.computed['background-color'] === 'rgb(18, 52, 86)');
  assert.equal(lit.matched['background-color']?.usesToken, false, 'a literal stays a literal');
});

test('parity: an `unavailable`-provenance node never yields theme_unmapped_token; a collected literal still does', () => {
  const node = (theme, extra) => ({ surfaceId: 's', nodeKey: 'k', device: 'd', theme, hasText: true, computed: { color: '#222222' }, ...extra });
  const mk = (extra) => runThemeParity({ light: [node('light', extra)], dark: [node('dark', extra)] }, {}).filter((f) => f.class === 'theme_unmapped_token');
  assert.equal(mk({ provenance: 'unavailable' }).length, 0);
  assert.equal(mk({ provenance: 'collected', matched: {} }).length, 1);
  assert.equal(mk({}).length, 1, 'legacy evidence without the field behaves as before');
  // provenance lost in the OTHER theme only must also suppress (audit r1 #17)
  const out = runThemeParity({ light: [node('light', { provenance: 'collected', matched: {} })], dark: [node('dark', { provenance: 'unavailable' })] }, {}).filter((f) => f.class === 'theme_unmapped_token');
  assert.equal(out.length, 0);
  // order independence: literal in dark, tokened in light must also be suppressed
  const rev = runThemeParity({ light: [node('light', { provenance: 'collected', matched: {} })], dark: [node('dark', { provenance: 'collected', matched: { color: { usesToken: true } } })] }, {}).filter((f) => f.class === 'theme_unmapped_token');
  assert.equal(rev.length, 0, 'token in either theme means mapped');
});

test('reach: a click-opened surface is captured; without reach it is unverifiable', async (t) => {
  const withReach = await serve((url) => run(url, [
    surface({ id: 'main', selector: '.grid' }),
    surface({ id: 'modal', selector: '.modal', reach: [{ do: 'click', selector: '#open' }, { do: 'waitFor', selector: '.modal .msg' }] }),
  ]));
  if (skipIfNoChromium(t, withReach)) return;
  assert.deepEqual(withReach.unverifiableSurfaces, []);
  const nodes = withReach.perState[0].nodes;
  assert.ok(nodes.some((n) => n.surfaceId === 'modal' && n.tag === 'p'), 'modal content captured after reach');
  assert.ok(nodes.some((n) => n.surfaceId === 'main'), 'base surface still captured');
  assert.ok(new Set(nodes.map((n) => n.auditInstanceId)).size === nodes.length, 'instance ids are unique across groups');

  const without = await serve((url) => run(url, [surface({ id: 'modal', selector: '.modal' })]));
  assert.deepEqual(without.unverifiableSurfaces, ['modal']);
});

test('reach: a failing step makes the surface UNVERIFIED with a warning, never clean; the cell survives', async (t) => {
  const r = await serve((url) => runExtract({ url, contract: { version: 1, surfaces: [surface({ id: 'main', selector: '.grid' }), surface({ id: 'modal', selector: '.modal', reach: [{ do: 'click', selector: '#nope' }] })], themes }, devices, timeoutMs: 3000 }));
  if (skipIfNoChromium(t, r)) return;
  assert.deepEqual(r.unverifiableSurfaces, ['modal']);
  assert.equal(r.perState.length, 1);
  assert.ok(r.warnings.some((w) => /reach step 1 \(click\) failed/.test(w)));
});

test('schema: reach validates a closed step vocabulary; the digest of a contract without reach is unchanged', () => {
  const base = { version: 1, surfaces: [{ id: 'a', selector: '.a' }] };
  const ok = VisualContractSchema.safeParse({ ...base, surfaces: [{ id: 'a', selector: '.a', reach: [{ do: 'click', selector: '#x' }, { do: 'type', selector: '#q', text: 'ab' }, { do: 'press', key: 'Control+K' }, { do: 'waitFor', selector: '.m' }, { do: 'goto', path: '/p?x=1' }] }] });
  assert.ok(ok.success, JSON.stringify(ok.error?.issues));
  for (const bad of [{ do: 'eval', code: 'x' }, { do: 'click' }, { do: 'goto', path: 'https://evil.example/' }, { do: 'goto', path: '//evil.example/' }, { do: 'goto', path: '/\\evil.example/' }, { do: 'click', selector: '#x', extra: 1 }]) {
    assert.ok(!VisualContractSchema.safeParse({ ...base, surfaces: [{ id: 'a', selector: '.a', reach: [bad] }] }).success, `rejected: ${JSON.stringify(bad)}`);
  }
  assert.equal(VisualContractSchema.parse(base).surfaces[0].reach.length, 0, 'defaults to []');
  assert.equal(computeContractDigest(VisualContractSchema.parse(base)), computeContractDigest({ ...VisualContractSchema.parse(base), surfaces: [{ ...VisualContractSchema.parse(base).surfaces[0], reach: undefined }] }), 'an absent reach and the [] default hash the same');
  assert.notEqual(computeContractDigest(VisualContractSchema.parse(base)), computeContractDigest({ ...VisualContractSchema.parse(base), surfaces: [{ id: 'a', selector: '.a', reach: [{ do: 'click', selector: '#x' }] }] }), 'a declared reach does');
});

test('reach: a goto that REDIRECTS off the audited origin fails the step (surface unverified)', async (t) => {
  const other = http.createServer((_q, res) => { res.setHeader('content-type', 'text/html'); res.end('<html><body>other</body></html>'); });
  await new Promise((r) => other.listen(0, r));
  const otherUrl = `http://127.0.0.1:${other.address().port}/`;
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/jump')) { res.statusCode = 302; res.setHeader('location', otherUrl); res.end(); return; }
    res.setHeader('content-type', 'text/html'); res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, r));
  try {
    const r = await run(`http://127.0.0.1:${server.address().port}/`, [surface({ id: 'main', selector: '.grid' }), surface({ id: 'modal', selector: '.modal', reach: [{ do: 'goto', path: '/jump' }] })]);
    if (skipIfNoChromium(t, r)) return;
    assert.deepEqual(r.unverifiableSurfaces, ['modal']);
    assert.ok(r.warnings.some((w) => /off the audited origin/.test(w)), JSON.stringify(r.warnings));
  } finally { server.close(); other.close(); }
});

test('reach: a click that SCHEDULES an off-origin navigation never reaches the other host', async (t) => {
  let hits = 0;
  const other = http.createServer((_q, res) => { hits++; res.setHeader('content-type', 'text/html'); res.end('<html><body class="grid"><p>other</p></body></html>'); });
  await new Promise((r) => other.listen(0, r));
  const otherUrl = `http://127.0.0.1:${other.address().port}/`;
  const page = PAGE.replace("onclick=\"", `onclick="setTimeout(()=>{location.href='${otherUrl}'},50);`);
  const server = http.createServer((_q, res) => { res.setHeader('content-type', 'text/html'); res.end(page); });
  await new Promise((r) => server.listen(0, r));
  try {
    const r = await run(`http://127.0.0.1:${server.address().port}/`, [surface({ id: 'main', selector: '.grid' }), surface({ id: 'modal', selector: '.modal', reach: [{ do: 'click', selector: '#open' }, { do: 'waitFor', selector: '.modal .msg' }] })]);
    if (skipIfNoChromium(t, r)) return;
    assert.equal(hits, 0, 'the off-origin host was never contacted');
  } finally { server.close(); other.close(); }
});
