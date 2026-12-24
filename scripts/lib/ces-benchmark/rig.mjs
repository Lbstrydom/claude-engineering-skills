/**
 * @fileoverview Container commands of the CES benchmark (docs/plans/ces-benchmark.md D9, §2.5): prepare the rig on an
 * ordinary network, seal it, start the gateway, run one problem on one side, and copy the results out.
 *
 * Third-party code runs only inside the rig container. The key file is mounted in the gateway container only. Every
 * Docker object made here is named `ces-bench-*`, and nothing else is ever stopped or removed.
 *
 * Limit: the rig is a privileged container, because it runs a Docker daemon of its own. It stops accidents and ordinary
 * network access; it is not a wall against code written to break out of a privileged container. Agents and solutions run
 * one level deeper, in ordinary unprivileged containers without any Docker socket.
 *
 * @module scripts/lib/ces-benchmark/rig
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from '../child-process.mjs';
import { SETTINGS, activeProfile } from './settings.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..', '..');
export const CONFIG_DIR = path.join(REPO_ROOT, 'docs', 'research', 'ces-benchmark', 'config');

export const OBJECTS = Object.freeze({
  buildNetwork: 'ces-bench-build', // ordinary network: preparation only, no key and no gateway on it
  sealedNetwork: SETTINGS.names.network,
  outNetwork: 'ces-bench-out', // the gateway's own way out
  rig: SETTINGS.names.rig,
  prepRig: 'ces-bench-rig-prep',
  bundler: 'ces-bench-bundle',
  gateway: SETTINGS.names.gateway,
  stub: 'ces-bench-stub',
  dockerVolume: 'ces-bench-docker', // the rig's private image store
  optVolume: 'ces-bench-opt', // the CES bundle and the wrappers, mounted read-only in every agent container
  rigImage: 'ces-bench-rig:build',
  gatewayImage: 'ces-bench-gw:build',
});
export const NODE_IMAGE = 'node:22-bookworm';
export const RUN_USER = 'bench';
/** Files of the config folder the rig needs; the model files join the harness's own list of models. */
const RIG_CONFIGS = ['environment.yaml', 'image.docker.j2', 'bare.yaml', 'ces.yaml', 'ces-solve.jinja'];
const MODEL_CONFIGS = ['opus-5.5.yaml', 'opus-5.6.yaml'];
const MAX_KEPT_OUTPUT = 32 * 1024 * 1024;

export class DockerError extends Error { constructor(m, status) { super(m); this.name = 'DockerError'; this.status = status; } }

/** Run `docker ARGS`. Resolves {status, stdout, stderr}; throws on failure unless `check` is false. */
export function docker(args, { input = null, timeoutMs = 120000, check = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    const kept = { stdout: [], stderr: [] };
    let size = 0;
    let timedOut = false;
    for (const k of ['stdout', 'stderr']) child[k].on('data', (d) => { size += d.length; if (size <= MAX_KEPT_OUTPUT) kept[k].push(d); });
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const out = { status: timedOut ? null : code, timedOut, stdout: Buffer.concat(kept.stdout).toString('utf8'), stderr: Buffer.concat(kept.stderr).toString('utf8') };
      if (size > MAX_KEPT_OUTPUT) return reject(new DockerError(`docker ${args[0]} wrote more than ${MAX_KEPT_OUTPUT} bytes`, code));
      if (check && out.status !== 0) return reject(new DockerError(`docker ${args.slice(0, 3).join(' ')} failed (${timedOut ? 'timeout' : code}): ${(out.stderr || out.stdout).trim().slice(-800)}`, code));
      return resolve(out);
    });
    if (input !== null) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}

/** Run a bash script inside a container; the script goes in on stdin, so nothing needs quoting. */
export function inContainer(container, script, { user = null, env = {}, workdir = null, ...opts } = {}) {
  const args = ['exec', '-i', ...(user ? ['-u', user] : []), ...(workdir ? ['-w', workdir] : [])];
  for (const [k, v] of Object.entries(env)) args.push('-e', `${k}=${v}`);
  return docker([...args, container, 'bash', '-s'], { ...opts, input: script });
}
export const inRig = (script, opts = {}) => inContainer(OBJECTS.rig, script, { user: RUN_USER, ...opts });

async function exists(kind, name) { return (await docker([kind, 'inspect', name], { check: false })).status === 0; }

/** Remove containers made by this module. Refuses any other name. */
export async function removeContainers(names) {
  for (const n of names) {
    if (!n.startsWith('ces-bench-')) throw new Error(`refusing to remove "${n}": not a ces-bench object`);
    if (await exists('container', n)) await docker(['rm', '-f', n]);
  }
}

/** What is wrong with an existing sealed network; empty when it is what `ensureNetworks` would make. */
export function sealProblems(net) {
  const want = { Internal: true, Driver: 'bridge', EnableIPv6: false };
  const bad = Object.keys(want).filter((k) => net?.[k] !== want[k]);
  if (net?.IPAM?.Config?.length !== 1 || net.IPAM.Config[0].Subnet !== SETTINGS.addresses.subnet) bad.push('Subnet');
  if (net?.Options?.['com.docker.network.bridge.gateway_mode_ipv4'] !== 'isolated') bad.push('gateway mode');
  return bad;
}

async function ensureNetworks() {
  for (const n of [OBJECTS.buildNetwork, OBJECTS.outNetwork]) if (!await exists('network', n)) await docker(['network', 'create', n]);
  if (!await exists('network', OBJECTS.sealedNetwork)) {
    // `isolated` gives this PC no address on the network either, so the rig cannot reach ports published by other containers
    await docker(['network', 'create', '--internal', '--subnet', SETTINGS.addresses.subnet, '-o', 'com.docker.network.bridge.gateway_mode_ipv4=isolated', OBJECTS.sealedNetwork]);
  }
  const bad = sealProblems(JSON.parse((await docker(['network', 'inspect', OBJECTS.sealedNetwork])).stdout)[0]);
  if (bad.length) throw new Error(`the network ${OBJECTS.sealedNetwork} is not sealed as planned (${bad.join(', ')}): remove it and start again`);
}

const rigMounts = ['-v', `${OBJECTS.dockerVolume}:/var/lib/docker`, '-v', `${OBJECTS.optVolume}:/bench/opt`];

async function waitForDocker(container) {
  for (let i = 0; i < 60; i++) {
    if ((await docker(['exec', '-u', RUN_USER, container, 'docker', 'version'], { check: false })).status === 0) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new DockerError(`the Docker daemon inside ${container} did not start`, null);
}

/** Send files to a container as text with LF line endings, whatever this checkout uses. */
async function putFiles(container, files) {
  for (const { from, to, mode = '0644', owner = `${RUN_USER}:${RUN_USER}` } of files) {
    const text = fs.readFileSync(from, 'utf8').replaceAll('\r\n', '\n');
    const dir = path.posix.dirname(to);
    await docker(['exec', '-i', '-u', 'root', container, 'sh', '-c', `mkdir -p ${dir} && cat > ${to} && chmod ${mode} ${to} && chown ${owner} ${to}`], { input: text });
  }
}

/** Put the current configs and wrappers in a rig. Safe to repeat. */
export async function putConfigs(container) {
  const at = (name) => path.join(CONFIG_DIR, name);
  await docker(['exec', '-u', 'root', container, 'sh', '-c', `mkdir -p /bench/config /bench/opt/bin && chown -R ${RUN_USER}:${RUN_USER} /bench/config /bench/opt`]);
  await putFiles(container, [
    ...RIG_CONFIGS.map((n) => ({ from: at(n), to: `/bench/config/${n}` })),
    ...MODEL_CONFIGS.map((n) => ({ from: at(n), to: `/bench/harness/configs/models/${n}` })),
    { from: at('bench-claude.sh'), to: '/bench/opt/bin/bench-claude', mode: '0755' },
    { from: at('ces-claude.sh'), to: '/bench/opt/bin/ces-claude', mode: '0755' },
  ]);
}

/** Build the CES bundle from the pinned commit in a throwaway container, and store it in the shared volume. */
async function buildBundle(log) {
  log('building the CES bundle from the pinned commit');
  await removeContainers([OBJECTS.bundler]);
  const tar = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-')), 'ces.tar');
  try {
    const git = await new Promise((resolve, reject) => {
      const c = spawn('git', ['-C', REPO_ROOT, 'archive', '--format=tar', '-o', tar, SETTINGS.pins.ces], { stdio: ['ignore', 'ignore', 'pipe'] });
      let err = ''; c.stderr.on('data', (d) => { err += d; }); c.on('error', reject); c.on('close', (code) => resolve({ code, err }));
    });
    if (git.code !== 0) throw new Error(`git archive of the pinned CES commit failed: ${git.err.trim()}`);
    await docker(['run', '-d', '--name', OBJECTS.bundler, '--network', OBJECTS.buildNetwork, '-v', `${OBJECTS.optVolume}:/bench/opt`, NODE_IMAGE, 'sleep', '3600'], { timeoutMs: 600000 });
    await docker(['cp', tar, `${OBJECTS.bundler}:/ces.tar`]);
    await docker(['cp', path.join(CONFIG_DIR, 'build-bundle.mjs'), `${OBJECTS.bundler}:/build-bundle.mjs`]);
    const out = await inContainer(OBJECTS.bundler, 'set -e\nmkdir -p /ces && tar -xf /ces.tar -C /ces\nrm -rf /bench/opt/bundle\nnode /build-bundle.mjs /ces /bench/opt/bundle\nchown -R 1000:1000 /bench/opt\n', { timeoutMs: 600000 });
    log(`bundle: ${out.stdout.trim()}`);
  } finally {
    await removeContainers([OBJECTS.bundler]);
    fs.rmSync(path.dirname(tar), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}

/** Build every image. Uses the internet, no key and no gateway; a repeat uses what is already there. */
export async function prepare({ log = () => {} } = {}) {
  await ensureNetworks();
  log('building the rig image');
  await docker(['build', '-t', OBJECTS.rigImage, '--build-arg', `HARNESS_COMMIT=${SETTINGS.pins.harness}`, '--build-arg', `PROBLEMS_COMMIT=${SETTINGS.pins.problems}`, '-f', path.join(CONFIG_DIR, 'rig.Dockerfile'), CONFIG_DIR], { timeoutMs: 1800000 });
  await buildBundle(log);
  await removeContainers([OBJECTS.rig, OBJECTS.prepRig]);
  await docker(['run', '-d', '--name', OBJECTS.prepRig, '--privileged', '--network', OBJECTS.buildNetwork, ...rigMounts, OBJECTS.rigImage]);
  await waitForDocker(OBJECTS.prepRig);
  await putConfigs(OBJECTS.prepRig);
  log('building the harness base image and the shared agent image');
  await inContainer(OBJECTS.prepRig, '.venv/bin/slop-code docker build-agent /bench/config/bare.yaml /bench/config/environment.yaml', { user: RUN_USER, workdir: '/bench/harness', timeoutMs: 2400000 });
  await removeContainers([OBJECTS.prepRig]);
  await buildGatewayImage();
}

/** Every file the gateway's container holds, under scripts/lib and in the same layout, so its imports resolve there too. */
export const GATEWAY_FILES = ['gemini-usage.mjs', ...['gateway', 'prices', 'replies', 'stub-provider'].map((f) => `ces-benchmark/${f}.mjs`)];

async function buildGatewayImage() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-bench-gw-'));
  try {
    fs.mkdirSync(path.join(dir, 'ces-benchmark'));
    for (const f of GATEWAY_FILES) fs.copyFileSync(path.join(HERE, '..', f), path.join(dir, f));
    await docker(['build', '-t', OBJECTS.gatewayImage, '-f', path.join(CONFIG_DIR, 'gateway.Dockerfile'), dir], { timeoutMs: 600000 });
  } finally { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
}

/** Start the rig on the sealed network. Its only neighbour there is the gateway. */
export async function startRig() {
  await ensureNetworks();
  await removeContainers([OBJECTS.prepRig, OBJECTS.rig]);
  await docker(['run', '-d', '--name', OBJECTS.rig, '--privileged', '--network', OBJECTS.sealedNetwork, '--ip', SETTINGS.addresses.rigIp, ...rigMounts, OBJECTS.rigImage]);
  await waitForDocker(OBJECTS.rig);
  await putConfigs(OBJECTS.rig);
}

/**
 * Start the gateway. `keysFile` is mounted read-only here and nowhere else. `providerUrls` points it at stand-in
 * providers for the free checks.
 */
export async function startGateway({ keysFile, dataDir, providerUrls = null }) {
  await ensureNetworks();
  await buildGatewayImage();
  await removeContainers([OBJECTS.gateway]);
  fs.mkdirSync(dataDir, { recursive: true });
  const env = ['-e', 'CES_BENCH_KEYS_FILE=/run/ces-bench/keys.json', '-e', 'CES_BENCH_LOG=/data/calls.jsonl'];
  if (providerUrls) env.push('-e', `CES_BENCH_PROVIDER_URLS=${JSON.stringify(providerUrls)}`);
  await docker(['run', '-d', '--name', OBJECTS.gateway, '--network', OBJECTS.outNetwork, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only',
    '-v', `${keysFile}:/run/ces-bench/keys.json:ro`, '-v', `${dataDir}:/data`, ...env, OBJECTS.gatewayImage]);
  await docker(['network', 'connect', '--ip', SETTINGS.addresses.gatewayIp, OBJECTS.sealedNetwork, OBJECTS.gateway]);
  for (let i = 0; i < 40; i++) {
    try { return await control('GET', '/status'); } catch { await new Promise((r) => setTimeout(r, 250)); }
  }
  const logs = await docker(['logs', '--tail', '20', OBJECTS.gateway], { check: false });
  throw new DockerError(`the gateway did not start: ${(logs.stderr || logs.stdout).trim().slice(-800)}`, null);
}

/** Call the gateway's control port, which only listens inside its own container. */
export async function control(method, route, body = null) {
  const code = `const r = await fetch('http://${SETTINGS.addresses.controlHost}:${SETTINGS.addresses.controlPort}${route}', ${JSON.stringify({ method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) })}); process.stdout.write(JSON.stringify({ status: r.status, body: await r.json() }));`;
  const out = await docker(['exec', '-i', OBJECTS.gateway, 'node', '--input-type=module', '-'], { input: code, timeoutMs: 60000 });
  const reply = JSON.parse(out.stdout);
  if (reply.status !== 200) throw new Error(`gateway ${route}: ${reply.status} ${JSON.stringify(reply.body)}`);
  return reply.body;
}

/** One SHA-256 for a folder in the rig: every path and every byte, in a fixed order. An empty folder is an error unless the caller expects it. */
export async function hashFolder(dir, { mayBeEmpty = false } = {}) {
  if (!/^\/[\w./-]+$/.test(dir)) throw new Error(`unexpected folder name: ${dir}`);
  const out = await inRig(`set -euo pipefail\ncd ${dir}\nfind . \\( -type f -o -type l \\) -print0 | LC_ALL=C sort -z | while IFS= read -r -d '' f; do if [ -L "$f" ]; then printf 'link %s %s\\n' "$(readlink "$f")" "$f"; else sha256sum "$f"; fi; done | sha256sum | cut -c1-64\n`, { timeoutMs: 300000 });
  const hash = out.stdout.trim();
  if (!/^[0-9a-f]{64}$/.test(hash) || (!mayBeEmpty && hash === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')) throw new Error(`could not hash ${dir}`);
  return hash;
}

/** The harness's run file for one side. */
export function runConfig({ side, runDir }) {
  return [
    `agent: /bench/config/${side}.yaml`,
    'environment: /bench/config/environment.yaml',
    `prompt: ${side === 'ces' ? '/bench/config/ces-solve.jinja' : 'just-solve'}`,
    'model:', '  provider: anthropic', `  name: ${SETTINGS.modelProfile}`,
    `thinking: ${SETTINGS.effort}`,
    'pass_policy: any',
    `save_dir: ${runDir}`, 'save_template: out', '',
  ].join('\n');
}

/**
 * Let the agent solve one problem on one side, without scoring it: scoring is a separate command (`scoreRun`), so the
 * snapshots can be hashed before the scorer sees them. Returns the exit code and log tail. Only a placeholder key is used.
 */
export async function runHarness({ side, problem, attemptId, timeoutMs }) {
  if (!['bare', 'ces'].includes(side) || !/^[\w-]+$/.test(problem) || !/^[\w.-]+$/.test(attemptId)) throw new Error('unexpected run name');
  const runDir = `/bench/runs/${attemptId}`;
  const version = activeProfile(SETTINGS).claudeCodeVersion;
  const script = [
    'set -u', `if [ -e ${runDir} ]; then echo "${runDir} already exists" >&2; exit 98; fi`,
    `mkdir -p ${runDir}`, `cat > ${runDir}/run.yaml <<'YAML'`, runConfig({ side, runDir }) + 'YAML',
    `grep -q '^version: ${version}$' /bench/config/${side}.yaml || { echo "the agent file does not name Claude Code ${version}" >&2; exit 97; }`,
    `.venv/bin/slop-code run --config ${runDir}/run.yaml --problem ${problem} --no-evaluate --no-live-progress > ${runDir}/harness.log 2>&1`,
    'code=$?', `tail -n 40 ${runDir}/harness.log`, 'exit $code', '',
  ].join('\n');
  return inRig(script, { workdir: '/bench/harness', check: false, timeoutMs, env: { ANTHROPIC_API_KEY: 'ces-bench-placeholder', SCBENCH_PROBLEMS_PATH: '/bench/problems', HOME: '/home/bench' } });
}

const CALLS = `http://${SETTINGS.addresses.gatewayIp}:${SETTINGS.addresses.callPort}`;
/** The harness fetches its quality tool (`scb-check`, at a fixed version) in the rig itself, so the scorer needs the way out too. */
const SCORER_ENV = { SCBENCH_PROBLEMS_PATH: '/bench/problems', HOME: '/home/bench', HTTPS_PROXY: CALLS, https_proxy: CALLS, UV_EXCLUDE_NEWER: SETTINGS.packageDate };

/** The harness's own code, lock file and installed files (name, size, time) as one hash: a run that changes them is not the pinned harness. */
export async function harnessState() {
  const out = await inRig('set -euo pipefail\ncd /bench/harness\n{ git rev-parse HEAD; git status --porcelain; git diff; git ls-files -o --exclude-standard -z | xargs -0r sha256sum; find .venv -name __pycache__ -prune -o \\( -type f -o -type l \\) -printf "%P %s %T@ %l\\n" | LC_ALL=C sort; } | sha256sum | cut -c1-64\n');
  return out.stdout.trim();
}

/** Score a finished run with the harness's own `eval` command, on the snapshots it saved. */
export async function scoreRun({ problem, attemptId, timeoutMs = 3600000 }) {
  const runDir = `/bench/runs/${attemptId}`;
  const script = `.venv/bin/slop-code eval ${runDir}/out --problem ${problem} --pass-policy any --overwrite -e /bench/config/environment.yaml > ${runDir}/eval.log 2>&1\ncode=$?\ntail -n 40 ${runDir}/eval.log\nexit $code\n`;
  return inRig(script, { workdir: '/bench/harness', check: false, timeoutMs, env: SCORER_ENV });
}

/** Score one folder as step `step` of a problem; returns the parsed evaluation, or null when the scorer gave none. */
export async function scoreFolder({ dir, problem, step, out }) {
  const script = `rm -rf ${out}\n.venv/bin/slop-code --quiet eval-snapshot ${dir} -o ${out} -p ${problem} -c ${step} -e /bench/config/environment.yaml > ${out}.log 2>&1\nf=$(find ${out} -name evaluation.json | head -1)\nif [ -n "$f" ]; then cat "$f"; else tail -c 1500 ${out}.log >&2; exit 1; fi\n`;
  const done = await inRig(script, { workdir: '/bench/harness', check: false, timeoutMs: 900000, env: SCORER_ENV });
  if (done.status !== 0) return { evaluation: null, detail: done.stderr.trim().slice(-600) };
  return { evaluation: JSON.parse(done.stdout), detail: null };
}

/** A problem's own test packages, read from its settings inside the rig; nothing else of the problem leaves it. */
export async function testDependencies(problem) {
  if (!/^[\w-]+$/.test(problem)) throw new Error('unexpected problem name');
  const out = await inRig(`.venv/bin/python -c "import json, yaml; print(json.dumps(yaml.safe_load(open('/bench/problems/${problem}/config.yaml')).get('test_dependencies') or []))"\n`, { workdir: '/bench/harness' });
  return JSON.parse(out.stdout);
}

/** The versions the scorer gets today for Python, pytest and its plug-ins, asked in the image it scores in. */
export async function scorerVersions(testDependencies = []) {
  const deps = ['pytest', 'pytest-json-ctrf', 'pytest-json-report', 'pytest-timeout', 'jsonschema', 'deepdiff', ...testDependencies];
  if (deps.some((d) => !/^[\w.<>=~!,[\]-]+$/.test(d))) throw new Error('unexpected test dependency name');
  const ask = `import importlib.metadata as m, json, platform; print(json.dumps({'python': platform.python_version(), **{d.metadata['Name']: d.version for d in m.distributions()}}))`;
  const script = `docker run --rm -i -u 1000:1000 --entrypoint bash slop-code:ces-bench-py312 -s <<'EOS'\nuvx --quiet ${deps.map((d) => `--with '${d}'`).join(' ')} --from pytest python - <<'EOP'\n${ask}\nEOP\nEOS\n`;
  const versions = JSON.parse((await inRig(script, { timeoutMs: 300000 })).stdout.trim().split('\n').at(-1));
  return Object.fromEntries(Object.entries(versions).sort());
}

/** The image agents run in, by digest. */
export async function agentImage() {
  const name = `slop-code:claude_code-${activeProfile(SETTINGS).claudeCodeVersion}-ces-bench-py312`;
  const out = await inRig(`docker image inspect --format '{{.Id}}' ${name}\n`);
  return { name, digest: out.stdout.trim() };
}

/** Copy a folder out of the rig. */
export async function copyOut(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  await docker(['cp', `${OBJECTS.rig}:${from}`, to], { timeoutMs: 600000 });
}

/** Stop the rig and the gateway. Images and volumes stay, so the next start is quick. */
export async function stopAll() { await removeContainers([OBJECTS.rig, OBJECTS.gateway, OBJECTS.stub, OBJECTS.prepRig, OBJECTS.bundler]); }
