/** The CES benchmark command line: what it refuses, and the figures and page it writes (docs/plans/ces-benchmark.md §6, §9). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from '../scripts/lib/child-process.mjs';
import { fileHashes, figures, importsOf, rehearsalPage } from '../scripts/ces-benchmark.mjs';
import { SETTINGS } from '../scripts/lib/ces-benchmark/settings.mjs';
import { createCanary, citesCanary, namesCanaryDefect } from '../scripts/lib/audit/canary.mjs';
import { auditFiles } from '../scripts/lib/ces-benchmark/execute.mjs';
import { GATEWAY_FILES, sealProblems } from '../scripts/lib/ces-benchmark/rig.mjs';
import { REQUIRED_CHECKS } from '../scripts/lib/ces-benchmark/stage0.mjs';
import { BLIND, createStub, reviewerAnswer, smallest } from '../scripts/lib/ces-benchmark/stub-provider.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Run the CLI with an empty home folder and no Docker on the path, so a test can never start anything. */
function cli(args) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-home-'));
  try {
    return spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'ces-benchmark.mjs'), ...args],
      { encoding: 'utf8', env: { SystemRoot: process.env.SystemRoot ?? '', HOME: home, USERPROFILE: home, PATH: '' } });
  } finally { fs.rmSync(home, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

test('a paid run is refused without a stage, a cap, a freeze and a key file', () => {
  for (const [args, why] of [[['run'], /--stage/], [['run', '--stage', '3', '--cap', '5'], /--stage/], [['run', '--stage', '1'], /--cap/],
    [['run', '--stage', '1', '--cap', '50'], /freeze\.json is missing|key file is missing/]]) {
    const out = cli(args);
    assert.equal(out.status, 1, args.join(' '));
    assert.match(out.stderr, why);
  }
});

test('freeze is refused when the free checks have not run, and unknown words are refused', () => {
  assert.match(cli(['freeze']).stderr, /free checks have not been run/);
  assert.match(cli(['chek']).stderr, /unknown command/);
  assert.match(cli(['run', '--force']).stderr, /unknown flag/);
});

test('figures count every row, and an unread cost is reported apart, never as measured', () => {
  const row = (o) => ({ iso: 0, strict: 0, core: 0, erosion: null, verbosity: null, minutes: null, claudeCostUsd: 0, gptCostUsd: 0, geminiCostUsd: 0,
    claudeUnreadableUsd: 0, gptUnreadableUsd: 0, geminiUnreadableUsd: 0, refusedHosts: [], auditEvidence: null, ...o });
  const f = figures([row({ iso: 1, strict: 1, core: 1, claudeCostUsd: 2, gptCostUsd: 1, minutes: 10, auditEvidence: 'ran' }),
    row({ claudeCostUsd: null, claudeUnreadableUsd: 0.5, refusedHosts: ['github.com'] })]);
  assert.deepEqual([f.steps, f.solvedIso, f.isoShare, f.measuredUsd, f.unreadableUsd, f.usdPerStep, f.usdPerSolvedStep, f.minutesPerStep, f.auditsRan, f.blockedHosts],
    [2, 1, 0.5, 3, 0.5, 1.5, 3, 10, 1, 1]);
  assert.equal(figures([]).usdPerStep, null);
  assert.equal(figures([row({})]).usdPerSolvedStep, null);
});

test('the page of the free checks states every failure', () => {
  const page = rehearsalPage({ at: 'now', scoreChangingKinds: ['conftest.py'], scorerVersions: null, results: [
    { id: 'a', status: 'pass', seconds: 1, evidence: [{ ok: true, text: 'fine' }] }, { id: 'b', status: 'fail', seconds: 2, evidence: [{ ok: false, text: 'broken' }] }] });
  assert.match(page, /1 of 2 checks passed/);
  assert.match(page, /NOT AS EXPECTED\*\*: broken/);
});

test('the frozen file list covers the code and the configs', () => {
  const files = Object.keys(fileHashes());
  for (const f of ['scripts/ces-benchmark.mjs', 'scripts/lib/ces-benchmark/gateway.mjs', 'docs/research/ces-benchmark/config/bench-claude.sh']) assert.ok(files.includes(f), f);
  assert.equal(new Set(REQUIRED_CHECKS).size, 13);
});

test('every way of importing a local file is followed, and a missing one stays on the list', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-imports-'));
  const put = (file, text) => fs.writeFileSync(path.join(dir, file), text);
  try {
    put('a.mjs', "import x from './b.mjs';\nimport {\n  y,\n} from \"./c.mjs\";\nexport * from './d.mjs';\nimport './e.mjs';\nconst f = await import(\"./f.mjs\");\nimport fs from 'node:fs';\n");
    for (const n of ['b', 'c', 'd', 'e']) put(`${n}.mjs`, '');
    put('f.mjs', "import './b.mjs';");
    assert.deepEqual([...importsOf(dir, 'a.mjs')].sort(), ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => `${n}.mjs`));
    put('f.mjs', "import './gone.mjs';");
    assert.ok(importsOf(dir, 'a.mjs').has('gone.mjs'));
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('the gateway container gets every file its programs import, in a layout where they load', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-layout-'));
  try {
    for (const f of GATEWAY_FILES) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, 'scripts/lib', f), path.join(dir, f));
    }
    for (const f of GATEWAY_FILES) await import(pathToFileURL(path.join(dir, f)).href);
    const dockerfile = fs.readFileSync(path.join(ROOT, 'docs/research/ces-benchmark/config/gateway.Dockerfile'), 'utf8');
    for (const f of GATEWAY_FILES) assert.match(dockerfile, new RegExp(`^COPY ${f.split('/')[0]} `, 'm'), f);
    assert.ok(GATEWAY_FILES.includes(/"\/app\/([^"]+)"/.exec(dockerfile)[1]), 'the start command names a copied file');
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('a damaged or copied trace never stops a run from being reported', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-trace-'));
  const put = (file, text) => { fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); fs.writeFileSync(path.join(dir, file), text); };
  try {
    put('agent/ces-trace/step-1/step.json', JSON.stringify({ step: 1, files: [{ path: 'a.json', mtimeMs: 5 }] }));
    put('agent/ces-trace/step-1/a.json', '{"x":1}');
    put('snapshot/ces-trace/step-1/step.json', '{broken');
    assert.deepEqual(auditFiles(dir), [{ step: 1, path: 'a.json', mtime: 5, json: { x: 1 } }]);
    put('agent/ces-trace/step-2/step.json', '{broken');
    put('agent/ces-trace/step-1/a.json', '{"x":');
    assert.deepEqual(auditFiles(dir).filter((f) => f.damaged).map((f) => [f.step, f.path]), [[1, 'a.json'], [undefined, 'agent/ces-trace/step-2/step.json']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});

test('a network that is not sealed as planned is recognised, one difference at a time', () => {
  const good = () => ({ Internal: true, Driver: 'bridge', EnableIPv6: false, IPAM: { Config: [{ Subnet: SETTINGS.addresses.subnet }] },
    Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' } });
  assert.deepEqual(sealProblems(good()), []);
  assert.deepEqual(sealProblems({ ...good(), Internal: false }), ['Internal']);
  assert.deepEqual(sealProblems({ ...good(), IPAM: { Config: [{ Subnet: '10.0.0.0/8' }] } }), ['Subnet']);
  assert.deepEqual(sealProblems({ ...good(), Options: {} }), ['gateway mode']);
  assert.equal(sealProblems(undefined).length, 5);
});

test('the frozen files include the shared code that holds rules of the test', () => {
  for (const f of ['scripts/lib/agents-md-ablation/runner.mjs', 'scripts/lib/secret-patterns.mjs', 'scripts/lib/child-process.mjs', 'scripts/lib/cli-io.mjs', 'docs/research/ces-benchmark/config/ces.yaml']) assert.match(fileHashes()[f], /^[0-9a-f]{64}$/);
});

test('the stand-in reviewer answers with the smallest value its schema allows', () => {
  const schema = { type: 'object', required: ['v', 'list', 'n', 'ref'], properties: { v: { enum: ['PASS', 'FAIL'] }, list: { type: 'array', items: {} },
    n: { anyOf: [{ type: 'string' }, { type: 'null' }] }, ref: { $ref: '#/$defs/r' }, unused: { type: 'string' } }, $defs: { r: { type: 'string', minLength: 6 } } };
  assert.deepEqual(smallest(schema), { v: 'PASS', list: [], n: null, ref: 'stub..' });
});

test("the stand-in reviewer reports CES's planted defect, unless told to be blind", () => {
  const s = { type: 'string' };
  const schema = { type: 'object', required: ['findings'], properties: { findings: { type: 'array', items: { type: 'object', required: ['section', 'detail'], properties: { section: s, detail: s } } } } };
  const canary = createCanary({ seed: 'x' });
  const [found] = reviewerAnswer(schema, `code ${canary.block}`).findings;
  assert.ok(citesCanary(found, canary) && namesCanaryDefect(found));
  assert.deepEqual(reviewerAnswer(schema, `${BLIND} ${canary.block}`).findings, []);
  assert.deepEqual(reviewerAnswer(schema, 'no plant').findings, []);
});

test('the stand-in model plays its script, fails until the retry prompt, and never reports more tokens than fit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-stub-'));
  const scriptFile = path.join(dir, 'script.json');
  fs.writeFileSync(scriptFile, JSON.stringify({ outputTokens: 5000, steps: [['echo hi', { status: 400, stayUntil: 'Continue' }, 'echo after']] }));
  const { server } = createStub({ scriptFile });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const ask = (text) => fetch(`http://127.0.0.1:${server.address().port}/anthropic/v1/messages`, { method: 'POST',
    body: JSON.stringify({ model: 'm', max_tokens: 40, tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: text }] }) });
  try {
    const first = await (await ask('go')).json();
    assert.equal(first.content[0].input.command, 'echo hi');
    assert.equal(first.usage.output_tokens, 40);
    assert.ok(first.usage.input_tokens < 60);
    assert.deepEqual([(await ask('go')).status, (await ask('go')).status], [400, 400]);
    assert.equal((await (await ask('Continue')).json()).content[0].input.command, 'echo after');
    assert.equal((await (await ask('go')).json()).stop_reason, 'end_turn');
  } finally { server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
});
