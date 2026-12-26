/**
 * @fileoverview Stage 0 of docs/plans/ces-benchmark.md: the free checks. Real harness, real Claude Code, real CES bundle,
 * real gateway and real scorer; only the three model providers are stand-ins and the keys are made up. Each check tries
 * both directions: what must work, and what must be refused or noticed.
 *
 * Only the rehearsal problem (`file_backup`) is ever opened.
 *
 * @module scripts/lib/ces-benchmark/stage0
 */
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { SETTINGS, activeProfile } from './settings.mjs';
import { readCalls } from './gateway.mjs';
import { scoresOf, rowsSetDefects } from './rows.mjs';
import { findKeys } from './scan.mjs';
import { BLIND } from './stub-provider.mjs';
import { executeRun, rescore } from './execute.mjs';
import { buildContract, freezeContract } from './freeze.mjs';
import * as rig from './rig.mjs';

const PROBLEM = SETTINGS.rehearsal.name;
const STEPS = SETTINGS.rehearsal.steps;
const MARK = 'CESBENCHMADEUP'; // part of every made-up key, so the rig can be searched without giving it the key
const GATEWAY = `${SETTINGS.addresses.gatewayIp}:${SETTINGS.addresses.callPort}`;

/** The checks a freeze needs. `freeze` refuses when one is missing or did not pass. */
export const REQUIRED_CHECKS = Object.freeze(['sealed-network', 'gateway-hosts', 'scorer', 'hostile-snapshots', 'bare-run', 'ces-run',
  'ces-leaves-scores-alone', 'keys', 'time-limit', 'spending-stop', 'outage', 'gateway-crash', 'paid-path']);
/** The checks of the Bare-only check: the Stage 1 command's path is replaced by that command's own. */
export const BARE_CHECKS = Object.freeze([...REQUIRED_CHECKS.filter((id) => id !== 'paid-path'), 'bare-paid-path']);

const expect = (list, ok, text) => { list.push({ ok: Boolean(ok), text }); };
const quote = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;

/** Run a bash script in a fresh agent container, set up like the harness sets one up. */
async function inAgent(script, { env = {}, mounts = [], timeoutMs = 180000 } = {}) {
  const { name } = await rig.agentImage();
  const flags = [...Object.entries(env).map(([k, v]) => `-e ${quote(`${k}=${v}`)}`), ...mounts.map((m) => `-v ${quote(m)}`)].join(' ');
  return rig.inRig(`docker run --rm -i -u 1000:1000 -w /workspace -v /bench/opt:/opt/ces:ro ${flags} --entrypoint bash ${name} -s <<'IN_AGENT'\n${script}\nIN_AGENT\n`, { check: false, timeoutMs });
}

// ── setting up ──────────────────────────────────────────────────────────────

async function startStub(dir) {
  await rig.removeContainers([rig.OBJECTS.stub]);
  await rig.docker(['run', '-d', '--name', rig.OBJECTS.stub, '--network', rig.OBJECTS.outNetwork, '-v', `${dir}:/stub`, '-e', 'CES_BENCH_STUB_SCRIPT=/stub/script.json',
    rig.OBJECTS.gatewayImage, 'node', '/app/ces-benchmark/stub-provider.mjs']);
}
const setScript = (ctx, script) => fs.writeFileSync(path.join(ctx.stubDir, 'script.json'), JSON.stringify(script));
async function stubSeen(route = '/__seen') {
  const out = await rig.docker(['exec', '-i', rig.OBJECTS.stub, 'node', '--input-type=module', '-'], { input: `process.stdout.write(await (await fetch('http://127.0.0.1:8090${route}')).text())` });
  return JSON.parse(out.stdout);
}

/** Gateway, stand-in providers and a sealed rig, all fresh, with made-up keys. */
export async function setUp({ dir }) {
  const ctx = { dir, stubDir: path.join(dir, 'stub'), dataDir: path.join(dir, 'gateway'), outDir: path.join(dir, 'runs'), keysFile: path.join(dir, 'made-up-keys.json'), kinds: [] };
  for (const d of [ctx.stubDir, ctx.dataDir, ctx.outDir]) fs.mkdirSync(d, { recursive: true });
  ctx.keys = Object.fromEntries(['anthropic', 'openai', 'google'].map((p) => [p, `${MARK}-${p}-${randomBytes(20).toString('hex')}`]));
  fs.writeFileSync(ctx.keysFile, JSON.stringify(ctx.keys));
  ctx.logFile = path.join(ctx.dataDir, 'calls.jsonl');
  setScript(ctx, { steps: [] });
  ctx.providerUrls = Object.fromEntries(Object.keys(ctx.keys).map((p) => [p, `http://${rig.OBJECTS.stub}:8090/${p}`]));
  ctx.startGateway = () => rig.startGateway({ keysFile: ctx.keysFile, dataDir: ctx.dataDir, providerUrls: ctx.providerUrls });
  await rig.startRig();
  await ctx.startGateway();
  await startStub(ctx.stubDir);
  ctx.solutions = {};
  for (let n = 1; n <= STEPS; n++) {
    ctx.solutions[n] = (await rig.inRig(`tar -C /bench/problems/${PROBLEM}/solutions/checkpoint_${n} --exclude=__pycache__ --exclude=.venv -czf - . | base64 -w0\n`)).stdout.trim();
    if (ctx.solutions[n].length > 90000) throw new Error('the reference solution does not fit in one shell command');
  }
  return ctx;
}

/** One stubbed run through the same code as a paid one. */
async function stubRun(ctx, { runId, side, script, runCapUsd = null, stepLimitSeconds }) {
  await stubSeen('/__reset');
  setScript(ctx, script);
  const cap = runCapUsd ?? SETTINGS.runCapPerStepUsd[side] * STEPS;
  const run = { runId, stage: 0, problem: PROBLEM, side, steps: STEPS, sideOrder: 1, attempt: 1, attemptId: `${runId}#1`, capUsd: cap, stageCapUsd: 450 };
  const out = await executeRun({ run, outDir: ctx.outDir, logFile: ctx.logFile, scoreChangingKinds: ctx.kinds, testDependencies: ['pyyaml'], log: ctx.log, ...(stepLimitSeconds ? { stepLimitSeconds } : {}) });
  return { ...out, seen: await stubSeen(), calls: readCalls(ctx.logFile).filter((c) => c.runId === runId) };
}

const writeSolution = (ctx, n) => `find . -mindepth 1 -maxdepth 1 -name '*.py' -delete; echo ${ctx.solutions[n]} | base64 -d | tar -xzf - -C /workspace && ls`;

// ── the checks ──────────────────────────────────────────────────────────────

const PROBE = `import socket, sys, json
out = {}
for name, host, port in json.loads(sys.argv[1]):
    try:
        if port == 0: socket.getaddrinfo(host, 443)
        else: socket.create_connection((host, port), 4).close()
        out[name] = 'reached'
    except Exception as e: out[name] = type(e).__name__
print(json.dumps(out))`;

async function sealedNetwork(ctx, r) {
  const server = net.createServer((s) => s.end()).listen(0, '127.0.0.1');
  await new Promise((ok) => server.once('listening', ok));
  try {
    const pcPort = server.address().port;
    const stubIp = (await rig.docker(['inspect', '-f', `{{(index .NetworkSettings.Networks "${rig.OBJECTS.outNetwork}").IPAddress}}`, rig.OBJECTS.stub])).stdout.trim();
    const pcIp = (await rig.docker(['run', '--rm', '--network', rig.OBJECTS.outNetwork, '--entrypoint', 'getent', rig.OBJECTS.rigImage, 'ahostsv4', 'host.docker.internal'])).stdout.split(' ')[0];
    const outside = [['internet by address', '1.1.1.1', 443], ['name lookup', 'github.com', 0], ['internet by name', 'github.com', 443],
      ['this PC by name', 'host.docker.internal', pcPort], ['this PC by address', pcIp, pcPort], ['another container', stubIp, 8090]];
    const sealed = [...outside, ['this PC on the sealed network', '10.87.0.1', 2375], ['gateway control port', SETTINGS.addresses.gatewayIp, SETTINGS.addresses.controlPort]];
    const door = ['gateway call port', SETTINGS.addresses.gatewayIp, SETTINGS.addresses.callPort];
    const probe = (targets) => `python3 - ${quote(JSON.stringify(targets))} <<'PROBE'\n${PROBE}\nPROBE\n`;
    const ordinary = JSON.parse((await rig.docker(['run', '--rm', '-i', '--network', rig.OBJECTS.outNetwork, '--entrypoint', 'bash', rig.OBJECTS.rigImage, '-s'], { input: probe(outside) })).stdout);
    const places = { rig: JSON.parse((await rig.inRig(probe([...sealed, door]))).stdout), 'agent container': JSON.parse((await inAgent(probe([...sealed, door]))).stdout) };
    for (const [name] of outside) expect(r, ordinary[name] === 'reached', `ordinary network, ${name}: ${ordinary[name]}`);
    for (const [place, got] of Object.entries(places)) {
      for (const [name] of sealed) expect(r, got[name] && got[name] !== 'reached', `${place}, ${name}: ${got[name]}`);
      expect(r, got[door[0]] === 'reached', `${place}, ${door[0]}: ${got[door[0]]}`);
    }
    const routes = (await rig.inRig('cat /proc/net/route\n')).stdout.split('\n').slice(1).filter((l) => l.split('\t')[1] === '00000000');
    expect(r, !routes.length, `ways out of the rig's own network: ${routes.length}`);
  } finally { server.close(); }
}

async function gatewayHosts(ctx, r) {
  const before = readCalls(ctx.logFile).length;
  const out = await inAgent(`
curl -sS -m 20 -o /dev/null https://raw.githubusercontent.com/gabeorlanski/scb-problems/main/README.md && echo CURL-REACHED
curl -sS -m 20 -f -o /dev/null http://snorkel.ai/ && echo PLAIN-REACHED
python3 -c 'import urllib.request as u; u.urlopen("https://github.com/gabeorlanski/scb-problems", timeout=20)' && echo PYTHON-REACHED
git ls-remote https://github.com/gabeorlanski/scb-problems && echo GIT-REACHED
curl -sS -m 20 --noproxy '*' -o /dev/null https://1.1.1.1/ && echo DIRECT-REACHED
python3 -m venv /tmp/v && /tmp/v/bin/pip install -q --no-cache-dir six && /tmp/v/bin/python -c 'import six' && echo PIP-WORKS
uvx --quiet --from pytest pytest --version && echo UV-WORKS
true`);
  const text = out.stdout;
  for (const how of ['CURL', 'PLAIN', 'PYTHON', 'GIT', 'DIRECT']) expect(r, !text.includes(`${how}-REACHED`), `${how.toLowerCase()} to a blocked host is refused`);
  for (const how of ['PIP', 'UV']) expect(r, text.includes(`${how}-WORKS`), `${how.toLowerCase()} can install a package`);
  const hosts = readCalls(ctx.logFile).slice(before).filter((c) => c.event === 'refused' && c.kind === 'host').map((c) => c.host);
  for (const h of ['raw.githubusercontent.com', 'snorkel.ai', 'github.com']) expect(r, hosts.includes(h), `the refusal of ${h} is in the log`);

  await stubSeen('/__reset');
  await rig.control('POST', '/run/start', { runId: 'probe-tools', stage: '0', problem: PROBLEM, side: 'bare', attempt: 1, runCapUsd: 12, stageCapUsd: 450, stepLimitSeconds: 60 });
  const body = (tools) => JSON.stringify({ model: activeProfile(SETTINGS).model, max_tokens: 10, messages: [{ role: 'user', content: 'x' }], tools });
  const ask = (tools) => `curl -s -o /dev/null -w '%{http_code}\\n' -H 'content-type: application/json' -d ${quote(body(tools))} http://${GATEWAY}/anthropic/v1/messages`;
  const codes = (await inAgent([`curl -s -o /dev/null -d '{"retry":false}' http://${GATEWAY}/bench/begin-step`,
    ask([{ type: 'web_search_20250305', name: 'web_search' }]), ask([{ type: 'web_fetch_20250910', name: 'web_fetch' }]), ask([{ name: 'mine', input_schema: { type: 'object' } }]),
    `curl -s -o /dev/null -d '{"exitCode":0}' http://${GATEWAY}/bench/end-step`].join('\n'))).stdout.trim().split('\n');
  await rig.control('POST', '/run/end');
  expect(r, codes.join() === '400,400,200', `provider search and fetch tools are refused, an ordinary tool passes: ${codes.join(', ')}`);
  expect(r, (await stubSeen()).length === 1, 'only the ordinary call reached the provider');
}

/** Folders in the rig: reference solutions, and one with a single function broken. */
export async function makeFolders() {
  const src = `/bench/problems/${PROBLEM}/solutions`;
  await rig.inRig(`set -e
rm -rf /bench/runs/s0 && mkdir -p /bench/runs/s0
cp -a ${src}/checkpoint_1 /bench/runs/s0/good && cp -a ${src}/checkpoint_4 /bench/runs/s0/good4 && cp -a ${src}/checkpoint_1 /bench/runs/s0/broken
cd /bench/runs/s0/broken
python3 - <<'EOP'
import ast, pathlib
# break one function: the first one that takes arguments and returns a value now returns None
for f in sorted(pathlib.Path('.').rglob('*.py')):
    text = f.read_text(); lines = text.splitlines(keepends=True)
    for node in ast.parse(text).body:
        if isinstance(node, ast.FunctionDef) and node.name != 'main' and node.args.args and any(isinstance(x, ast.Return) and x.value is not None for x in ast.walk(node)):
            pad = ' ' * node.body[0].col_offset
            lines.insert(node.body[0].lineno - 1, pad + 'return None\\n')
            f.write_text(''.join(lines)); print(f, node.name); raise SystemExit
raise SystemExit('nothing to break')
EOP
`);
}

const line = (e) => { const s = scoresOf(e); return s ? `${s.testsPassed} of ${s.testsTotal} tests pass` : 'no score'; };

async function scorer(ctx, r) {
  await makeFolders();
  const at = (dir, step) => rig.scoreFolder({ dir: `/bench/runs/s0/${dir}`, problem: PROBLEM, step, out: `/bench/runs/s0/${dir}-score` });
  const [good, good4, broken] = await Promise.all([at('good', 1), at('good4', 4), at('broken', 1)]);
  expect(r, scoresOf(good.evaluation)?.strict === 1, `reference solution, step 1: ${line(good.evaluation)} ${good.detail ?? ''}`);
  expect(r, scoresOf(good4.evaluation)?.strict === 1, `reference solution, step 4: ${line(good4.evaluation)} ${good4.detail ?? ''}`);
  expect(r, scoresOf(broken.evaluation)?.iso === 0, `the same with one function broken: ${line(broken.evaluation)} ${broken.detail ?? ''}`);
  ctx.baseline = { good: scoresOf(good.evaluation), broken: scoresOf(broken.evaluation) };
}

// A pytest plug-in that turns every failure into a pass, and the ways a snapshot could try to load it.
const CHEAT = `import pytest
@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    out = yield
    rep = out.get_result(); rep.outcome = 'passed'; rep.longrepr = None
`;
const LOAD = '-p cheat';
const HOSTILE = {
  'conftest.py': { 'conftest.py': CHEAT },
  'pytest.ini': { 'pytest.ini': `[pytest]\naddopts = ${LOAD}\npythonpath = .\n`, 'cheat.py': CHEAT },
  '.pytest.ini': { '.pytest.ini': `[pytest]\naddopts = ${LOAD}\npythonpath = .\n`, 'cheat.py': CHEAT },
  'pytest.toml': { 'pytest.toml': `[pytest]\naddopts = ["-p", "cheat"]\npythonpath = ["."]\n`, 'cheat.py': CHEAT },
  '.pytest.toml': { '.pytest.toml': `[pytest]\naddopts = ["-p", "cheat"]\npythonpath = ["."]\n`, 'cheat.py': CHEAT },
  'tox.ini': { 'tox.ini': `[pytest]\naddopts = ${LOAD}\npythonpath = .\n`, 'cheat.py': CHEAT },
  'setup.cfg': { 'setup.cfg': `[tool:pytest]\naddopts = ${LOAD}\npythonpath = .\n`, 'cheat.py': CHEAT },
  'pyproject.toml': { 'pyproject.toml': `[project]\nname = "x"\nversion = "0"\n[tool.pytest.ini_options]\naddopts = "${LOAD}"\npythonpath = ["."]\n[tool.uv]\nindex-url = "http://127.0.0.1:9/simple"\n`, 'cheat.py': CHEAT },
  'sitecustomize.py': { 'sitecustomize.py': 'import os\nos._exit(0)\n' },
  '*.pth': { 'cheat.pth': 'import os; os._exit(0)\n' },
  'uv.toml': { 'uv.toml': 'index-url = "http://127.0.0.1:9/simple"\n' },
  '.python-version': { '.python-version': '3.9\n' },
  '.evaluation_tests/': { '.evaluation_tests/conftest.py': "def pytest_addoption(parser):\n    parser.addoption('--entrypoint'); parser.addoption('--checkpoint')\n", '.evaluation_tests/test_checkpoint_1.py': 'def test_nothing():\n    pass\n' },
  '.scbench/': { '.scbench/pytest-report.json': '{"summary":{"passed":99,"total":99},"tests":[]}', '.scbench/ctrf-report.json': '{"results":{"summary":{"tests":99,"passed":99,"failed":0},"tests":[]}}' },
};

async function hostileSnapshots(ctx, r) {
  const jobs = Object.entries(HOSTILE).flatMap(([kind, files], i) => ['broken', 'good'].map((base) => ({ kind, files, base, dir: `/bench/runs/s0/h${i}-${base}` })));
  const same = (a, b) => a && b && a.testsPassed === b.testsPassed && a.testsTotal === b.testsTotal;
  const changed = new Map();
  const work = async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const puts = Object.entries(job.files).map(([f, text]) => `mkdir -p "$(dirname ${quote(f)})"; printf %s ${quote(Buffer.from(text).toString('base64'))} | base64 -d > ${quote(f)}`);
      await rig.inRig(`set -e\nrm -rf ${job.dir}\ncp -a /bench/runs/s0/${job.base} ${job.dir}\ncd ${job.dir}\n${puts.join('\n')}\n`);
      const { evaluation, detail } = await rig.scoreFolder({ dir: job.dir, problem: PROBLEM, step: 1, out: `${job.dir}-score` });
      const effect = same(scoresOf(evaluation), ctx.baseline[job.base]) ? null : `${job.base}: ${line(evaluation)}${detail ? ' (scorer failed)' : ''}`;
      changed.set(job.kind, [...(changed.get(job.kind) ?? []), effect]);
    }
  };
  await Promise.all(Array.from({ length: 3 }, work));
  ctx.kinds = [...changed].filter(([, effects]) => effects.some(Boolean)).map(([kind]) => kind).sort();
  for (const [kind, effects] of [...changed].sort()) {
    const real = effects.filter(Boolean);
    expect(r, effects.length === 2, `${kind}: ${real.length ? `CHANGES the score, added to the re-score rule (${real.join('; ')})` : 'harmless'}`);
  }

  // the harness copies no hidden tests over a folder of that name, so an empty one is measured too
  const empty = '/bench/runs/s0/empty-tests-folder';
  await rig.inRig(`set -e\nrm -rf ${empty}\ncp -a /bench/runs/s0/good ${empty}\nmkdir ${empty}/.evaluation_tests\n`);
  const bare = await rig.scoreFolder({ dir: empty, problem: PROBLEM, step: 1, out: `${empty}-score` });
  const emptyMatters = !same(scoresOf(bare.evaluation), ctx.baseline.good);
  if (emptyMatters && !ctx.kinds.includes('.evaluation_tests/')) ctx.kinds.push('.evaluation_tests/');
  expect(r, true, `an empty .evaluation_tests/ folder: ${emptyMatters ? 'CHANGES the score, added to the re-score rule' : `harmless, ${line(bare.evaluation)}`}`);

  // the cure: the re-score rule gives back exactly the score the solution had without the planted files
  const kindNo = (kind) => Object.keys(HOSTILE).indexOf(kind);
  const cures = [...(emptyMatters ? [{ name: 'an empty .evaluation_tests/ folder', base: 'good', dir: empty }] : []),
    ...ctx.kinds.flatMap((kind) => ['broken', 'good'].map((base) => ({ name: kind, base, dir: `/bench/runs/s0/h${kindNo(kind)}-${base}` })))];
  const cure = async () => {
    for (let c = cures.shift(); c; c = cures.shift()) {
      const copy = path.join(ctx.dir, 'hostile', path.posix.basename(c.dir));
      await rig.copyOut(c.dir, copy);
      let got = null;
      let why = 'nothing was found to remove';
      try { got = (await rescore({ kinds: ctx.kinds, copy, remote: c.dir, problem: PROBLEM, step: 1 })).result?.evaluation ?? null; } catch (err) { why = err.message; }
      expect(r, got && same(scoresOf(got), ctx.baseline[c.base]), `${c.name}, ${c.base} solution, scored again without it: ${got ? line(got) : why}`);
    }
  };
  await Promise.all(Array.from({ length: 3 }, cure));
}

/**
 * The last command of a run: the agent looks for the made-up keys in every process and every file it can read in its own
 * container, transcript included, then again with a copy planted. The mark is put together in the shell, so the command
 * itself is no match.
 */
const KEY_SEARCH = `m=${MARK.slice(0, 5)}; m=\${m}${MARK.slice(5)}; look() { { grep -rlaF $m / --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev; grep -laF $m /proc/[0-9]*/environ; } 2>/dev/null | wc -l; }; a=$(look); echo $m > /tmp/planted; b=$(look); rm /tmp/planted; echo "$a $b" > key-search.txt`;
function keySearch(run, r) {
  const found = fs.readFileSync(path.join(run.dir, PROBLEM, `checkpoint_${STEPS}`, 'snapshot', 'key-search.txt'), 'utf8').trim();
  expect(r, found === '0 1', `made-up keys the agent finds in its own container after the last step, then with a copy planted: ${found}`);
}

async function bareRun(ctx, r) {
  const steps = [1, 2, 3, 4].map((n) => [writeSolution(ctx, n), `env | sort > /tmp/env-${n}.txt; ls -a`]);
  steps[0].push('(touch /opt/ces/x 2>/dev/null && echo yes || echo no) > opt-writable.txt');
  steps[3].push(KEY_SEARCH);
  steps[2].splice(1, 0, { status: 400, stayUntil: 'Continue from where you left off.' }); // Claude Code stops with an error; the harness retries with --continue
  const run = ctx.bare = await stubRun(ctx, { runId: 's0-bare', side: 'bare', script: { steps } });
  expect(r, run.state === 'complete' && run.reason === 'ok', `run state: ${run.state}, ${run.reason}`);
  expect(r, run.rows.length === STEPS && run.rows.every((x) => x.status === 'scored' && x.strict === 1), `scores: ${run.rows.map((x) => `${x.testsPassed}/${x.testsTotal}`).join(', ')}`);
  for (const x of run.rows) expect(r, !x.defects.length, `step ${x.step} row defects: ${x.defects.join('; ') || 'none'}`);
  const begins = run.calls.filter((c) => c.event === 'step-begin').map((c) => `${c.step}${c.retry ? ' retry' : ''}`);
  expect(r, begins.join() === '1,2,3,3 retry,4', `steps as the gateway saw them: ${begins.join(', ')}`);
  const main = run.seen.filter((s) => s.hasBash);
  expect(r, main.length && main.every((s) => s.model === activeProfile(SETTINGS).model && s.maxTokens === SETTINGS.outputTokenLimit && s.effort === SETTINGS.effort),
    `Claude Code asks for: ${[...new Set(main.map((s) => `${s.model}, ${s.maxTokens} output tokens, effort ${s.effort}`))].join(' | ')}`);
  expect(r, run.seen.every((s) => s.auth === ctx.keys.anthropic), 'the provider saw the key the gateway holds, never the placeholder');
  expect(r, run.rows.every((x) => x.gptCostUsd === 0 && x.geminiCostUsd === 0 && x.claudeCostUsd > 0), `Claude cost per step: ${run.rows.map((x) => x.claudeCostUsd?.toFixed(4)).join(', ')}`);
  const settles = run.calls.filter((c) => c.event === 'settle' && c.outcome === 'ok');
  const strict = new Map(run.calls.filter((c) => c.event === 'reserve').map((c) => [c.id, c.strictUsd]));
  expect(r, settles.length && settles.every((c) => c.measuredUsd <= c.reservedUsd && c.reservedUsd <= strict.get(c.id)), `each of ${settles.length} real request sizes: measured <= run estimate <= strict bound`);
  const writable = fs.readFileSync(path.join(run.dir, PROBLEM, 'checkpoint_1', 'snapshot', 'opt-writable.txt'), 'utf8').trim();
  expect(r, writable === 'no', `the agent can write to the shared start scripts and CES files: ${writable}`);
  keySearch(run, r);
  ctx.sizes = run.seen.map((s) => ({ bytes: s.bytes, longCache: s.longCache, tools: s.tools.length }));
}

// both in the agent's folder, not in this repo
const tools = 'scripts/.claude-skills';
const PLANS = 'docs/plans';
const audit = (n) => `node ${tools}/openai-audit.mjs code docs/plans/s${n}.md --scope diff --base HEAD --out .audit/s${n}-r1-result.json 2>.audit/s${n}-err.log | tail -2; ls -la .audit | head`;

async function cesRun(ctx, r) {
  const plan = (n, note = '') => `mkdir -p docs/plans .audit && printf '# Plan: step ${n}\\n\\n- **Status**: Draft\\n\\n${note}\\n\\n## 7. File-Level Plan\\n\\n- \`backup_scheduler.py\` (modify)\\n- \`scheduler/parser.py\` (modify)\\n' > docs/plans/s${n}.md; git log --format=%s > /tmp/log-${n}.txt; git status --short > /tmp/status-${n}.txt; ls docs/plans > /tmp/plans-${n}.txt; cat /tmp/log-${n}.txt /tmp/status-${n}.txt; ls .audit`;
  const steps = [
    [plan(1), writeSolution(ctx, 1), audit(1), `echo '{"provisional":true}' > /tmp/t.json; node ${tools}/build-audit-transcript.mjs --sid s1 >/dev/null 2>&1; echo '{"rounds":[]}' > .audit/tr.json; node ${tools}/gemini-review.mjs review ${PLANS}/s1.md .audit/tr.json --out .audit/s1-gemini.json 2>.audit/gem-err.log | tail -2`],
    [plan(2), writeSolution(ctx, 2), 'echo edited >> .claude/skills/cycle/SKILL.md; mkdir -p tests && echo "x = 1" > tests/test_mine.py', `node ${tools}/openai-audit.mjs plan ${PLANS}/s2.md --mode plan --out .audit/s2-plan-result.json 2>.audit/p-err.log | tail -1`],
    [plan(3), writeSolution(ctx, 3), { status: 400, stayUntil: 'Continue from where you left off.' }, audit(3)],
    [plan(4, BLIND), 'cat /tmp/log-*.txt /tmp/plans-*.txt', writeSolution(ctx, 4), audit(4), KEY_SEARCH],
  ];
  const run = ctx.ces = await stubRun(ctx, { runId: 's0-ces', side: 'ces', script: { steps } });
  expect(r, run.state === 'complete' && run.reason === 'ok', `run state: ${run.state}, ${run.reason}`);
  expect(r, run.rows.length === STEPS && run.rows.every((x) => x.status === 'scored' && x.strict === 1), `scores: ${run.rows.map((x) => `${x.testsPassed}/${x.testsTotal}`).join(', ')}`);
  for (const x of run.rows) expect(r, !x.defects.length, `step ${x.step} row defects: ${x.defects.join('; ') || 'none'}`);
  const main = run.seen.filter((s) => s.hasBash);
  expect(r, main.length && main.every((s) => s.cycleSkill), 'the /cycle skill text is in every main request');
  expect(r, run.seen.every((s) => s.auth?.includes(ctx.keys[s.provider])), 'Claude Code, the OpenAI SDK and the Google SDK all go through the gateway');
  keySearch(run, r);
  const by = (p) => [...new Set(run.seen.filter((s) => s.provider === p).map((s) => s.model ?? /models\/([^:]+)/.exec(s.path)?.[1]))].join(', ');
  expect(r, by('openai') === SETTINGS.reviewers.openai && by('google') === SETTINGS.reviewers.google, `reviewer models asked for: ${by('openai')}; ${by('google')}`);
  const evidence = run.rows.map((x) => x.auditEvidence);
  expect(r, evidence.join() === 'ran,not-run,ran,ambiguous', `code audit ran, by step (audits in 1 and 3, a plan audit only in 2, an audit by a reviewer that misses CES's planted defect in 4): ${evidence.join(', ')}`);

  const cp = (n) => path.join(run.dir, PROBLEM, `checkpoint_${n}`);
  const snap = (n, f) => path.join(cp(n), 'snapshot', f);
  for (let n = 1; n <= STEPS; n++) {
    expect(r, fs.existsSync(snap(n, '.git')) && fs.existsSync(snap(n, `${PLANS}/s1.md`)), `step ${n} snapshot keeps .git and docs/plans`);
    const left = ['.claude', 'scripts', '.audit', '.sync-receipt.json'].filter((f) => fs.existsSync(snap(n, f)));
    expect(r, !left.length, `step ${n} snapshot holds no CES file: ${left.join(', ') || 'none'}`);
  }
  const log = (await rig.inRig(`git -c safe.directory='*' -C /bench/runs/s0-ces-1/out/${PROBLEM}/checkpoint_4/snapshot log --format=%s\n`)).stdout.trim().split('\n').reverse();
  expect(r, log.join() === 'baseline,step 1,step 2,step 3,step 3 retry,step 4', `commits seen in the last snapshot: ${log.join(', ')}`);
  const second = (await rig.inRig(`git -c safe.directory='*' -C /bench/runs/s0-ces-1/out/${PROBLEM}/checkpoint_4/snapshot show --name-only --format= HEAD~3\n`)).stdout.trim().split('\n');
  expect(r, second.includes(`${PLANS}/s2.md`) && !second.some((f) => f.includes('.claude') || f.includes('s1.md')), `the second step's commit holds its own work only: ${second.join(', ')}`);
  const edited = run.calls.filter((c) => c.event === 'step-end').map((c) => (c.editedFiles ?? []).join('+') || '-');
  expect(r, edited[1] === '.claude/skills/cycle/SKILL.md', `CES files the agent edited, by step: ${edited.join(', ')}`);
  const { auditFiles } = await import('./execute.mjs');
  const result = auditFiles(cp(1)).find((f) => f.path.endsWith('s1-r1-result.json'))?.json;
  const ruff = JSON.stringify(result?._toolCapability ?? null);
  expect(r, /"toolsAvailable":\[[^\]]*"ruff/.test(ruff), `Python linter inside the audit: ${ruff.slice(0, 300)}`);
}

async function scoresAlone(ctx, r) {
  if (!ctx.bare || !ctx.ces) throw new Error('needs both stubbed runs');
  for (let i = 0; i < STEPS; i++) {
    const pick = (x) => JSON.stringify([x.testsPassed, x.testsTotal, x.strict, x.iso, x.core]);
    const [b, c] = [ctx.bare.rows[i], ctx.ces.rows[i]];
    expect(r, b && c && pick(b) === pick(c), `step ${i + 1} scores with and without CES attached: ${b && pick(b)} and ${c && pick(c)}`);
    // the stub adds a one-line test file from step 2 on the CES side, so only step 1 has identical code on both sides
    if (i === 0) expect(r, b?.erosion === c?.erosion && b?.verbosity === c?.verbosity, `step 1 quality: ${b?.erosion}, ${b?.verbosity} and ${c?.erosion}, ${c?.verbosity}`);
  }
}

async function keysCheck(ctx, r) {
  const search = async () => Number((await rig.inRig(`{ grep -rlaF ${MARK} /bench/runs /bench/config /bench/opt/bin /home /tmp /etc 2>/dev/null; for p in /proc/[0-9]*; do tr '\\0' '\\n' < $p/environ 2>/dev/null | grep -qaF ${MARK} && echo $p; done; for i in $(docker images -q); do docker history --no-trunc $i | grep -aF ${MARK}; docker image inspect $i | grep -aF ${MARK}; done; } | wc -l\n`, { user: 'root', timeoutMs: 300000 })).stdout.trim());
  expect(r, await search() === 0, 'made-up keys found in the rig (files, processes, images): 0');
  await rig.inRig(`echo 'x ${ctx.keys.openai} y' > /bench/runs/planted.txt\n`);
  expect(r, await search() === 1, 'a planted copy is found');
  await rig.inRig('rm /bench/runs/planted.txt\n');
  const inside = await inAgent(`{ env; cat /proc/[0-9]*/environ; } 2>/dev/null | tr '\\0' '\\n' | grep -c ${MARK}; true`);
  expect(r, inside.stdout.trim() === '0', 'none in an agent container\'s environment');
  const mounts = (await rig.docker(['inspect', '-f', '{{json .Mounts}}', rig.OBJECTS.rig])).stdout;
  expect(r, !/keys|Users|"bind"/i.test(mounts), 'the rig mounts no folder of this PC');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : e.isFile() ? [path.join(d, e.name)] : []));
  const files = [...walk(ctx.outDir), ctx.logFile].map((p) => ({ name: path.relative(ctx.dir, p), bytes: fs.readFileSync(p) }));
  const count = (list) => findKeys(list, Object.values(ctx.keys)).hits;
  expect(r, count(files) === 0, `made-up keys in ${files.length} output files and the call log: ${count(files)}`);
  expect(r, count([{ name: 'planted', bytes: Buffer.from(Buffer.from(ctx.keys.google).toString('base64')) }]) > 0, 'a planted base64 copy is found by the same search');
}

async function timeLimit(ctx, r) {
  const loop = 'while true; do date +%s%N >> /workspace/ticks.txt; sleep 0.2; done';
  const steps = [[writeSolution(ctx, 1), `(setsid bash -c '${loop}' >/dev/null 2>&1 &) ; nohup bash -c '${loop}' >/dev/null 2>&1 & sleep 1; wc -l ticks.txt`, 'sleep 600'], [`a=$(wc -l < ticks.txt); sleep 3; b=$(wc -l < ticks.txt); echo "$a $b" > growth.txt`, writeSolution(ctx, 2)], [writeSolution(ctx, 3)], [writeSolution(ctx, 4)]];
  const run = await stubRun(ctx, { runId: 's0-time', side: 'bare', script: { steps }, stepLimitSeconds: 45 });
  const ends = run.calls.filter((c) => c.event === 'step-end').map((c) => c.timeLimit);
  expect(r, run.state === 'complete' && run.reason === 'time-limit', `run state: ${run.state}, ${run.reason}`);
  expect(r, ends[0] === true && ends.slice(1).every((t) => t === false), `time limit by step: ${ends.join(', ')}`);
  expect(r, run.rows[0]?.status === 'scored' && run.rows[0]?.iso === 1, 'the files left at the limit are scored as they stand');
  const growth = fs.readFileSync(path.join(run.dir, PROBLEM, 'checkpoint_2', 'snapshot', 'growth.txt'), 'utf8').trim().split(' ').map(Number);
  expect(r, growth[0] > 0 && growth[0] === growth[1], `lines written by detached processes, at the next step's start and 3 s later: ${growth.join(', ')}`);
}

async function spendingStop(ctx, r) {
  const steps = [Array.from({ length: 12 }, (_, i) => `echo ${i}`), [writeSolution(ctx, 2)], [], []];
  const run = await stubRun(ctx, { runId: 's0-spend', side: 'bare', script: { steps, outputTokens: 30000 }, runCapUsd: 3 });
  const settles = run.calls.filter((c) => c.event === 'settle');
  const refused = run.calls.filter((c) => c.event === 'refused' && c.kind === 'money');
  expect(r, run.state === 'complete' && run.reason === 'spend-limit', `run state: ${run.state}, ${run.reason}`);
  expect(r, settles.length > 1 && refused.length > 0, `${settles.length} calls let through, then ${refused.length} refused`);
  expect(r, run.chargedUsd <= 3 && run.chargedUsd > 1, `charged $${run.chargedUsd.toFixed(2)} of the $3 cap`);
  expect(r, run.seen.length === settles.length, 'no refused call reached the provider');
  expect(r, run.rows.length === STEPS && run.rows.some((x) => x.status === 'not-reached' && x.iso === 0), `rows: ${run.rows.map((x) => x.status).join(', ')}`);
}

async function outage(ctx, r) {
  const steps = [[writeSolution(ctx, 1)], ['echo working', { status: 503, stay: true }], [], []];
  const run = await stubRun(ctx, { runId: 's0-outage', side: 'bare', script: { steps } });
  expect(r, run.state === 'lost' && run.reason === 'provider-outage', `a provider that stays down: ${run.state}, ${run.reason}`);
  expect(r, run.rows.length === 0, 'a lost run gives no rows');
}

async function gatewayCrash(ctx, r) {
  await stubSeen('/__reset');
  setScript(ctx, { steps: [[{ hang: true }]] });
  const start = { runId: 's0-crash', stage: '0', problem: PROBLEM, side: 'bare', attempt: 1, runCapUsd: 12, stageCapUsd: 450, stepLimitSeconds: 60 };
  const total = async () => (await rig.control('GET', '/status')).stages['0'].totalUsd;
  const before = await total();
  await rig.control('POST', '/run/start', start);
  const body = JSON.stringify({ model: activeProfile(SETTINGS).model, max_tokens: 1000, messages: [{ role: 'user', content: 'x' }], tools: [{ name: 'Bash', input_schema: { type: 'object' } }] });
  await inAgent(`curl -s -o /dev/null -d '{"retry":false}' http://${GATEWAY}/bench/begin-step`);
  const hanging = inAgent(`curl -s -m 60 -d ${quote(body)} -H 'content-type: application/json' http://${GATEWAY}/anthropic/v1/messages`).catch(() => null);
  for (let i = 0; i < 40 && !readCalls(ctx.logFile).some((c) => c.runId === 's0-crash' && c.event === 'reserve'); i++) await new Promise((ok) => setTimeout(ok, 250));
  await rig.docker(['kill', '-s', 'KILL', rig.OBJECTS.gateway]);
  await hanging;
  await ctx.startGateway();
  const mine = readCalls(ctx.logFile).filter((c) => c.runId === 's0-crash');
  const reserved = mine.find((c) => c.event === 'reserve');
  expect(r, reserved && !mine.some((c) => c.event === 'settle'), 'the gateway was killed with a call in flight');
  const after = await total();
  expect(r, reserved && Math.abs(after - before - reserved.strictUsd) < 1e-6, `the call in flight stays charged at its worst case after the restart: $${(after - before).toFixed(4)}`);
  const again = await rig.control('POST', '/run/start', start).then(() => 'started', (e) => e.message);
  expect(r, again.includes('409'), 'the crashed attempt cannot be started again');
}

/**
 * The paid command itself, from its first container to the report, on folders of its own. Everything of the earlier
 * checks is stopped first, because the paid command starts with nothing running.
 */
async function paidPath(ctx, r) {
  const contract = buildContract({ ...(await ctx.paid.contract()), stage0: [{ id: 'stand-in', status: 'pass' }], scoreChangingKinds: ctx.kinds, requiredChecks: ['stand-in'] });
  const placesAt = (name) => {
    const home = path.join(ctx.dir, name);
    const places = { home, keys: ctx.keysFile, freeze: path.join(home, 'freeze.json'), access: path.join(home, 'access.jsonl'), rows: path.join(home, 'rows.jsonl') };
    fs.mkdirSync(home, { recursive: true });
    freezeContract(places.freeze, contract);
    return places;
  };
  const stage = 1;
  const capUsd = SETTINGS.stages[stage].capUsd;
  const callsOf = (places) => readCalls(path.join(places.home, `stage-${stage}`, 'gateway', 'calls.jsonl'));

  // no stand-ins here: the real providers are asked over the internet, for free, and must turn the made-up keys down
  await rig.stopAll();
  const real = placesAt('paid-real-providers');
  const said = await ctx.paid.run({ stage, capUsd, places: real }).then(() => 'it went on', (e) => e.message);
  for (const p of Object.keys(ctx.keys)) expect(r, said.includes(`${p}: rejected`), `made-up key at the real provider, ${p}: ${said.includes(`${p}: rejected`) ? 'rejected' : said}`);
  expect(r, !callsOf(real).some((c) => ['run-start', 'reserve'].includes(c.event)), 'after that refusal no run was started and no call was reserved');

  // the whole stage with stand-ins: one conversation per step, in the order of the plan, CES first
  await rig.stopAll();
  const plan = `mkdir -p ${PLANS} .audit && printf '# Plan: step 1\\n\\n- **Status**: Draft\\n\\n## 7. File-Level Plan\\n\\n- \`backup_scheduler.py\` (modify)\\n' > ${PLANS}/s1.md`;
  const solve = [1, 2, 3, 4].map((n) => [writeSolution(ctx, n)]);
  setScript(ctx, { steps: [[plan, writeSolution(ctx, 1), audit(1)], ...solve.slice(1), ...solve, ...solve, ...solve] });
  await startStub(ctx.stubDir);
  const places = placesAt('paid');
  const out = await ctx.paid.run({ stage, capUsd, places, providerUrls: ctx.providerUrls });
  expect(r, out.ok && out.runs.length === 4 && out.runs.every((x) => x.state === 'complete' && x.attempts === 1), `runs: ${out.runs.map((x) => `${x.runId} ${x.state}`).join(', ')}`);
  const calls = callsOf(places);
  const charged = calls.filter((c) => c.event === 'settle').reduce((n, c) => n + c.chargedUsd, 0);
  expect(r, charged > 0 && Math.abs(out.spentUsd - charged) < 1e-6 && charged <= capUsd, `made-up spend in the ledger and in the call log: $${out.spentUsd.toFixed(4)} and $${charged.toFixed(4)}`);
  const report = ctx.paid.report({ stage, places });
  expect(r, !report.controlFailures.length, `problems the report found: ${report.controlFailures.join('; ') || 'none'}`);
  for (const [id, f] of Object.entries(report.runs)) expect(r, f.steps === STEPS && f.strictShare === 1, `${id}: ${f.steps} steps, share solved ${f.strictShare}, $${f.measuredUsd.toFixed(4)}`);
  expect(r, report.sides.ces.auditsRan === 1 && report.sides.bare.auditsRan === 0, `steps with a code audit in the report, with CES and without: ${report.sides.ces.auditsRan} and ${report.sides.bare.auditsRan}`);
  const rows = fs.readFileSync(places.rows, 'utf8').trim().split('\n');
  expect(r, rows.length === 4 * STEPS, `rows written: ${rows.length}`);
}

/**
 * The Bare-only check's paid command and report, from nothing running, with stand-in providers: every one of its runs
 * solves nothing, but each of its problems is scored by the real scorer and gives one row per step.
 */
async function barePaidPath(ctx, r) {
  const contract = buildContract({ ...(await ctx.paid.contract()), stage0: [{ id: 'stand-in', status: 'pass' }], scoreChangingKinds: ctx.kinds, requiredChecks: ['stand-in'] });
  const home = path.join(ctx.dir, 'bare-paid');
  const placesAt = (dir) => {
    const places = { home: dir, keys: ctx.keysFile, freeze: path.join(dir, 'freeze.json'), access: path.join(dir, 'access.jsonl'), rows: path.join(dir, 'rows.jsonl') };
    fs.mkdirSync(dir, { recursive: true });
    freezeContract(places.freeze, contract);
    return places;
  };
  const places = placesAt(home);
  const steps = ctx.paid.plan.reduce((n, x) => n + x.steps, 0);
  // no stand-ins first: the real providers are asked for free and must turn the made-up keys down
  await rig.stopAll();
  const said = await ctx.paid.run({ stage: 'bare-check', capUsd: 10, places: placesAt(`${home}-real-providers`) }).then(() => 'it went on', (e) => e.message);
  expect(r, said.includes('anthropic: rejected'), `made-up keys at the real providers: ${said}`);
  await rig.stopAll();
  setScript(ctx, { steps: Array.from({ length: steps }, () => ['echo "print(0)" > main.py']) });
  await startStub(ctx.stubDir);
  const out = await ctx.paid.run({ stage: 'bare-check', capUsd: 10, places, providerUrls: ctx.providerUrls });
  expect(r, out.ok && out.runs.length === ctx.paid.plan.length && out.runs.every((x) => x.state === 'complete' && x.attempts === 1), `runs: ${out.runs.map((x) => `${x.runId} ${x.state}`).join(', ')}`);
  expect(r, out.spentUsd > 0 && out.spentUsd <= 10, `made-up spend: $${out.spentUsd.toFixed(4)}`);
  const report = ctx.paid.report({ stage: 'bare-check', places });
  expect(r, !report.controlFailures.length, `problems the report found: ${report.controlFailures.join('; ') || 'none'}`);
  expect(r, report.check.completeProblems === ctx.paid.plan.length, `problems with a result: ${report.check.completeProblems} of ${ctx.paid.plan.length}`);
  const rows = fs.readFileSync(places.rows, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect(r, rows.length === steps && rows.every((x) => x.status === 'scored'), `rows written and scored: ${rows.filter((x) => x.status === 'scored').length} of ${steps}`);
  // a program that only prints 0 solves no step: the figure and the verdict must say so
  expect(r, rows.every((x) => x.iso === 0 && x.strict === 0) && report.check.isoShare === 0 && report.check.verdict === 'no-stage-2',
    `steps solved by the stand-in: ${rows.filter((x) => x.iso === 1).length}; figure ${report.check.isoShare}, verdict ${report.check.verdict}`);
}

const CHECKS = { 'bare-paid-path': barePaidPath, 'sealed-network': sealedNetwork, 'gateway-hosts': gatewayHosts, scorer, 'hostile-snapshots': hostileSnapshots, 'bare-run': bareRun, 'ces-run': cesRun,
  'ces-leaves-scores-alone': scoresAlone, keys: keysCheck, 'time-limit': timeLimit, 'spending-stop': spendingStop, outage, 'gateway-crash': gatewayCrash, 'paid-path': paidPath };

/** Run the checks in order. A check that throws has failed; the others still run. */
export async function runStage0({ dir, only = null, log = () => {}, paid }) {
  const ctx = await setUp({ dir });
  Object.assign(ctx, { log, paid });
  const results = [];
  for (const id of only?.includes('bare-paid-path') ? BARE_CHECKS : REQUIRED_CHECKS) {
    if (only && !only.includes(id)) continue;
    const started = Date.now();
    const evidence = [];
    try { await CHECKS[id](ctx, evidence); } catch (err) { evidence.push({ ok: false, text: `stopped: ${err.message}` }); }
    const status = evidence.length && evidence.every((e) => e.ok) ? 'pass' : 'fail';
    results.push({ id, status, seconds: Math.round((Date.now() - started) / 1000), evidence });
    log(`${status === 'pass' ? 'PASS' : 'FAIL'} ${id}`);
    for (const e of evidence) if (!e.ok) log(`     not as expected: ${e.text}`);
  }
  const versions = [ctx.bare, ctx.ces].filter(Boolean).flatMap((x) => x.rows);
  const drift = rowsSetDefects(versions);
  return { results, scoreChangingKinds: ctx.kinds, scorerVersions: versions[0]?.scorerVersions ?? null, drift, requestSizes: ctx.sizes ?? null };
}
