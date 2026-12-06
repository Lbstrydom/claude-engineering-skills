/**
 * @fileoverview wine reports 1f91afb9 (nondeterministic capture) and 65edfb56 (gate
 * must print every blocker). Pure settle logic + a repeat-run equality test against a
 * fixture whose content and stylesheet arrive LATE (the shape that made two runs of an
 * identical tree disagree), + the render contract for blockers.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createSettleTracker, captureVerdict } from '../scripts/lib/visual/capture-settle.mjs';
import { runExtract } from '../scripts/lib/visual/extract.mjs';
import { renderHuman, buildJson } from '../scripts/lib/visual/render.mjs';

test('settle tracker needs two consecutive equal fingerprints', () => {
  const t = createSettleTracker({ minStableMs: 0 });
  assert.equal(t.push('a', 0), false);
  assert.equal(t.push('b', 60), false);
  assert.equal(t.push('b', 120), true);
  assert.equal(t.settled, true);
  const u = createSettleTracker({ minStableMs: 0 });
  u.push('a', 0); u.push('a', 60); // settled
  u.push('c', 120);
  assert.equal(u.settled, false, 'a change resets the run');
  // two equal samples 60ms apart are NOT enough: the fingerprint must hold for the minimum window
  const w = createSettleTracker({ minStableMs: 300 });
  w.push('a', 0); w.push('a', 60);
  assert.equal(w.settled, false, 'equal but too short a quiet window');
  for (let ms = 120; ms <= 300; ms += 60) w.push('a', ms);
  assert.equal(w.settled, true, 'held for >= 300ms');
});

test('captureVerdict: unsettled or moved-during-read is unverified, never ok', () => {
  assert.equal(captureVerdict({ settled: false, fingerprint: 'x', samples: 9 }, 'x').ok, false);
  assert.equal(captureVerdict(null, 'x').ok, false);
  assert.equal(captureVerdict({ settled: true, fingerprint: 'x', samples: 3 }, 'y').ok, false);
  assert.equal(captureVerdict({ settled: true, fingerprint: 'x', samples: 3 }, null).ok, false);
  assert.equal(captureVerdict({ settled: true, fingerprint: 'x', samples: 3 }, 'x').ok, true);
});

// Static first child satisfies the old childElementCount>0 wait; the real content and the
// stylesheet that styles it arrive after load (async fetch + injected <link>).
const LATE = `<!doctype html><html><head></head><body><main class="grid"><p>loading</p></main>
<script>
setTimeout(()=>{const l=document.createElement('link');l.rel='stylesheet';l.href='/late.css';document.head.appendChild(l);},150);
setTimeout(()=>{const b=document.createElement('button');b.textContent='Pay';document.querySelector('.grid').appendChild(b);},250);
</script></body></html>`;
const LATE_CSS = 'button{background:#3366ff;color:#ffffff;border:0}';
const CHURN = `<!doctype html><html><body><main class="grid"><button>x</button></main>
<script>let i=0;setInterval(()=>{document.querySelector('button').style.color='rgb('+(i++%200)+',0,0)';},15);</script></body></html>`;

async function serve(page, fn) {
  const server = http.createServer((req, res) => {
    if (req.url === '/late.css') { setTimeout(() => { res.setHeader('content-type', 'text/css'); res.end(LATE_CSS); }, 200); return; }
    res.setHeader('content-type', 'text/html'); res.end(page);
  });
  await new Promise((r) => server.listen(0, r));
  try { return await fn(`http://127.0.0.1:${server.address().port}/`); } finally { server.close(); }
}
const contract = {
  version: 1,
  surfaces: [{ id: 'main', selector: '.grid', sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50 }],
  themes: [{ name: 'light', apply: { mode: 'class', target: 'html', value: 'light' } }],
};
const devices = [{ name: 'desktop', viewport: { width: 800, height: 600 } }];
const norm = (r) => JSON.stringify(r.perState.map((s) => s.nodes.map((n) => [n.tag, n.computed.color, n.computed['background-color'], n.rect.width, n.rect.height])));

test('repeat-run equality: late content + late stylesheet capture identically, at the SETTLED values', async (t) => {
  const runs = [];
  for (let i = 0; i < 3; i++) runs.push(await serve(LATE, (url) => runExtract({ url, contract, devices, timeoutMs: 15000 })));
  if (!runs[0].ok && runs[0].code === 'NO_CHROMIUM') {
    if (process.env.CI || process.env.GITHUB_ACTIONS) assert.fail('Chromium missing in CI');
    t.skip('Chromium not installed'); return;
  }
  for (const r of runs) {
    assert.ok(r.ok);
    assert.equal(r.perState.length, 1, `state captured: ${JSON.stringify(r.warnings)}`);
    const button = r.perState[0].nodes.find((n) => n.tag === 'button');
    assert.ok(button, 'late-rendered button is in the capture');
    assert.equal(button.computed['background-color'], 'rgb(51, 102, 255)', 'late stylesheet was applied before sampling');
  }
  assert.equal(norm(runs[1]), norm(runs[0]));
  assert.equal(norm(runs[2]), norm(runs[0]));
});

test('a page that never stops moving is UNVERIFIED (missingStates), not a source of findings', async (t) => {
  const r = await serve(CHURN, (url) => runExtract({ url, contract, devices, timeoutMs: 15000, settleMs: 700 }));
  if (!r.ok && r.code === 'NO_CHROMIUM') { t.skip('Chromium not installed'); return; }
  assert.equal(r.perState.length, 0);
  assert.equal(r.missingStates.length, 1);
  assert.match(r.missingStates[0].reason, /settle|changed while/);
});

test('renderHuman prints EVERY blocker (even P2 beyond the 40-line cut) before the advisory list', () => {
  const p1 = Array.from({ length: 50 }, (_, i) => ({ class: 'contrast_failure', severity: 'P1', surfaceId: 's', nodeKey: `k${i}`, device: 'd', theme: 't', gateEligible: true }));
  const blockers = Array.from({ length: 6 }, (_, i) => ({ class: 'unadapted_text_color', severity: 'P2', surfaceId: 's', nodeKey: `blk${i}`, device: 'd', theme: 't', gateEligible: true }));
  const findings = [...p1, ...blockers];
  const text = renderHuman({ staticMode: false, url: 'u', findings, blockers, gateBlockers: 6, scorecard: [] });
  for (let i = 0; i < 6; i++) assert.ok(text.includes(`blk${i}`), `blocker blk${i} printed`);
  assert.ok(text.indexOf('BLOCKING findings (6)') < text.indexOf('Findings: 56'));
  const json = buildJson({ staticMode: false, url: 'u', findings, blockers, gateBlockers: 6 });
  assert.equal(json.blockingFindings.length, 6);
  assert.ok(json.blockingFindings[0].divergenceKey.startsWith('unadapted_text_color:s:blk'));
  // no blockers → no BLOCKING section
  assert.ok(!renderHuman({ staticMode: false, url: 'u', findings: p1, scorecard: [] }).includes('BLOCKING findings'));
});
