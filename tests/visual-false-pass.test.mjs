/**
 * @fileoverview Two ways `--verify --gate` reported surfaces as verified without
 * checking them: the app's scripts never ran (static markup still captured), and
 * a surface root that matched but was not rendered. Real Chromium against a
 * self-served fixture; skips without Chromium locally, fails in CI.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from '../scripts/lib/child-process.mjs';
import { runExtract } from '../scripts/lib/visual/extract.mjs';

const CLI = fileURLToPath(new URL('../scripts/visual-audit.mjs', import.meta.url));

const page = (body, head = '') => `<!doctype html><html><head><style>body{margin:0;background:#fff;color:#111}</style>${head}</head><body>${body}</body></html>`;
const MAIN = '<main class="grid"><p>hello</p></main>';

/** @param {Record<string, {status?:number, type?:string, body?:string, destroy?:boolean}>} routes */
async function withServer(routes, fn) {
  const server = http.createServer((req, res) => {
    const route = routes[req.url.split('?')[0]] || { status: 404, type: 'text/plain', body: 'nope' };
    if (route.destroy) { req.socket.destroy(); return; }
    res.statusCode = route.status || 200;
    res.setHeader('content-type', route.type || 'text/html');
    res.end(route.body || '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { return await fn(`http://127.0.0.1:${server.address().port}/`); }
  finally { server.closeAllConnections(); server.close(); }
}

const js = (body) => ({ type: 'text/javascript', body });
const surface = (id, selector, extra = {}) => ({ id, selector, sourceGlobs: ['x/**'], excludeSelectors: [], allowOverlapWith: [], nodeBudget: 400, interactiveBudget: 50, ...extra });
const light = { name: 'light', apply: { mode: 'class', target: 'html', value: 'light' } };
const dark = { name: 'dark', apply: { mode: 'class', target: 'html', value: 'dark' } };
const desktop = { name: 'desktop', viewport: { width: 1024, height: 768 } };
const mobile = { name: 'mobile', viewport: { width: 375, height: 700 } };
const mainContract = { version: 1, surfaces: [surface('main', '.grid')], themes: [light] };

async function extract(t, routes, contract = mainContract, devices = [desktop]) {
  const result = await withServer(routes, (url) => runExtract({ url, contract, devices, timeoutMs: 15000 }));
  if (!result.ok && result.code === 'NO_CHROMIUM') {
    if (process.env.CI || process.env.GITHUB_ACTIONS) assert.fail('Chromium missing in CI');
    t.skip('Chromium not installed');
    return null;
  }
  assert.ok(result.ok, result.reason);
  return result;
}

function assertNotBooted(result, pattern) {
  assert.equal(result.perState.length, 0, 'a page that did not boot is not evidence');
  assert.equal(result.missingStates.length, 1);
  assert.match(result.missingStates[0].reason, pattern);
}

// ── Fault 1: the app did not boot ──

const BOOT_APP = page(MAIN, '<script type="module" src="/app.js"></script>');

for (const [name, routes, pattern] of [
  ['a missing static import (404)', { '/app.js': js("import './gone.js';") }, /gone\.js.*404/],
  ['a dropped module request', { '/app.js': js("import './gone.js';"), '/gone.js': { destroy: true } }, /gone\.js/],
  ['an HTML fallback served for a module', { '/app.js': js("import './gone.js';"), '/gone.js': { body: '<!doctype html>' } }, /gone\.js.*text\/html/],
  ['an uncaught error in the app\'s own script', { '/app.js': js("throw new Error('boot exploded');") }, /boot exploded/],
  ['an uncaught non-Error throw (no stack to attribute)', { '/app.js': js("throw 'plain string';") }, /plain string/],
]) {
  test(`capture is unverified on ${name}`, async (t) => {
    const result = await extract(t, { '/': { body: BOOT_APP }, ...routes });
    if (result) assertNotBooted(result, pattern);
  });
}

test('a healthy app with harmless noise stays verified', async (t) => {
  // The tracker quotes the app's own URL in its message: attribution goes by stack frames.
  const result = await withServer({ '/t.js': js("throw new Error('beacon to ' + location.href + ' broke');") }, (third) => extract(t, {
    '/': { body: page(`${MAIN}<img src="/gone.png">`, `<script src="http://127.0.0.1:1/analytics.js"></script><script src="${third}t.js"></script><script>fetch('/api/me')</script>`) },
  }));
  if (!result) return;
  assert.equal(result.perState.length, 1);
  assert.deepEqual(result.missingStates, []);
  assert.deepEqual(result.unverifiableSurfaces, []);
  assert.deepEqual(result.stylesheetFailures, []);
});

test('a failed same-origin stylesheet is reported without discarding the capture', async (t) => {
  const result = await extract(t, { '/': { body: page(MAIN, '<link rel="stylesheet" href="/gone.css">') } });
  if (!result) return;
  assert.equal(result.perState.length, 1, 'findings from a broken stylesheet must still be produced (exit 1)');
  assert.match(result.stylesheetFailures.join(), /gone\.css.*404/);
});

test('a script that fails only after a reach step marks the run unverified', async (t) => {
  const result = await extract(t, {
    '/': { body: page(`${MAIN}<button id="go" onclick="import('/lazy.js')">go</button><div id="late"><p>x</p></div>`) },
  }, { version: 1, themes: [light], surfaces: [surface('main', '.grid'), surface('late', '#late', { reach: [{ do: 'click', selector: '#go' }] })] });
  if (!result) return;
  assert.match(result.missingStates[0]?.reason ?? '', /lazy\.js/);
});

// ── Fault 2: a surface that is not rendered ──

const HIDDEN = {
  none: '<div id="s" style="display:none"><p>x</p></div>',
  ancestor: '<div style="display:none"><div id="s"><p>x</p></div></div>',
  visibility: '<div id="s" style="visibility:hidden"><p>x</p></div>',
  opacity: '<div style="opacity:0"><div id="s"><p>x</p></div></div>',
  collapsed: '<div style="height:0;overflow:hidden"><div id="s"><p>x</p></div></div>',
  drawer: '<div id="s" style="position:fixed;top:0;left:0;width:200px;transform:translateX(-100%)"><p>x</p></div>',
  emptyShell: '<div id="s"><p style="display:none">x</p></div>',
  clipPath: '<div style="clip-path:inset(100%)"><div id="s"><p>x</p></div></div>',
  closedCircle: '<div id="s" style="clip-path:circle(0)"><p>x</p></div>',
  clippedContentsText: '<div style="height:0;overflow:hidden"><div id="s" style="display:contents">hello<span style="display:none">x</span></div></div>',
  fixedInTransformedClip: '<div style="transform:translateZ(0);height:0;overflow:hidden"><div id="s"><p style="position:fixed;top:10px;left:10px">x</p></div></div>',
  fixedDrawerInScroller: '<div style="height:100px;overflow:auto"><div id="s" style="position:fixed;top:0;left:-500px;width:200px"><p>x</p></div></div>',
  fixedDrawerWithScroller: '<div style="position:fixed;top:0;left:-500px;width:200px;height:100px;overflow:auto"><div style="height:900px"></div><div id="s"><p>x</p></div></div>',
  rightDrawerOnClippedPage: '<style>body{overflow-x:hidden}</style><div id="s" style="position:absolute;top:0;left:10000px;width:200px"><p>x</p></div>',
};
const RENDERED = {
  contents: '<div id="s" style="display:contents"><p>x</p></div>',
  zeroBox: '<div id="s" style="width:0;height:0"><p style="position:absolute;width:100px">x</p></div>',
  belowFold: '<div style="height:3000px"></div><div id="s"><p>x</p></div>',
  belowFoldInFixedShell: '<div style="position:fixed;inset:0;overflow-y:auto"><div style="height:2000px"></div><div id="s"><p>x</p></div></div>',
  partlyClipped: '<div id="s" style="clip-path:inset(0 0 50% 0)"><p>x</p></div>',
  reachableByScrollingRight: '<div id="s" style="position:absolute;left:3000px;width:200px"><p>x</p></div>',
  visibleChild: '<div id="s" style="visibility:hidden"><p style="visibility:visible">x</p></div>',
  fixedInClip: '<div style="height:0;overflow:hidden"><div id="s"><p style="position:fixed;top:10px;left:10px">x</p></div></div>',
};

for (const [name, body] of Object.entries(HIDDEN)) {
  test(`a hidden surface (${name}) is unverifiable, with a reason`, async (t) => {
    const result = await extract(t, { '/': { body: page(body) } }, { version: 1, themes: [light], surfaces: [surface('s', '#s')] });
    if (!result) return;
    assert.deepEqual(result.unverifiableSurfaces, ['s']);
    assert.match(result.warnings.join(), /surface s: .*not rendered/);
  });
}

for (const [name, body] of Object.entries(RENDERED)) {
  test(`a rendered surface (${name}) stays verified`, async (t) => {
    const result = await extract(t, { '/': { body: page(body) } }, { version: 1, themes: [light], surfaces: [surface('s', '#s')] });
    if (result) assert.deepEqual(result.unverifiableSurfaces, []);
  });
}

test('a surface hidden in only one theme or device stays verified, and says where it was hidden', async (t) => {
  const body = '<div id="t"><p>x</p></div><div id="d"><p>x</p></div>';
  const head = '<style>.dark #t{display:none}@media (max-width:500px){#d{display:none}}</style>';
  const result = await extract(t, { '/': { body: page(body, head) } }, { version: 1, themes: [light, dark], surfaces: [surface('t', '#t'), surface('d', '#d')] }, [desktop, mobile]);
  if (!result) return;
  assert.deepEqual(result.unverifiableSurfaces, []);
  assert.match(result.warnings.join('\n'), /surface t: not rendered in .*desktop\/dark/);
  assert.match(result.warnings.join('\n'), /surface d: not rendered in .*mobile\/light/);
});

test('a reach surface whose root is still hidden after its steps is unverifiable', async (t) => {
  const result = await extract(t, { '/': { body: page('<button id="go">go</button><div id="s" style="display:none"><p>x</p></div>') } },
    { version: 1, themes: [light], surfaces: [surface('s', '#s', { reach: [{ do: 'click', selector: '#go' }] })] });
  if (result) assert.deepEqual(result.unverifiableSurfaces, ['s']);
});

test('a capture discarded for a boot failure does not count as having rendered a surface', async (t) => {
  const result = await extract(t, {
    '/': { body: page(`<div id="s"><p>x</p></div><button id="go" onclick="document.documentElement.classList.contains('dark')||import('/lazy.js')">go</button><div id="late"><p>x</p></div>`, '<style>.dark #s{display:none}</style>') },
  }, { version: 1, themes: [light, dark], surfaces: [surface('s', '#s'), surface('late', '#late', { reach: [{ do: 'click', selector: '#go' }] })] });
  if (result) assert.ok(result.unverifiableSurfaces.includes('s'));
});

// ── The gate's exit code ──

async function runGate(routes) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'va-false-pass-'));
  try {
    writeFileSync(path.join(root, 'visual-contract.json'), JSON.stringify(mainContract));
    return await withServer(routes, (url) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [CLI, '--verify', url, '--gate', '--scope', 'full', '--device', 'desktop', '--root', root], { cwd: root });
      let stderr = '';
      child.stderr.on('data', (d) => { stderr += d; });
      child.stdout.resume();
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stderr }));
    }));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

test('--gate exits 2 and prints why when the app did not boot; 2 on a failed stylesheet; 0 when healthy', async (t) => {
  const broken = await runGate({ '/': { body: BOOT_APP }, '/app.js': js("import './gone.js';") });
  if (/NO_CHROMIUM/.test(broken.stderr) && !process.env.CI) { t.skip('Chromium not installed'); return; }
  assert.equal(broken.status, 2, broken.stderr);
  assert.match(broken.stderr, /did not boot.*gone\.js/);

  const unstyled = await runGate({ '/': { body: page(MAIN, '<link rel="stylesheet" href="/gone.css">') } });
  assert.equal(unstyled.status, 2, unstyled.stderr);
  assert.match(unstyled.stderr, /gone\.css/);

  const healthy = await runGate({ '/': { body: page(MAIN) } });
  assert.equal(healthy.status, 0, healthy.stderr);
});
