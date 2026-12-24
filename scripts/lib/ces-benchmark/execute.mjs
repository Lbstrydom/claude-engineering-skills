/**
 * @fileoverview One paid (or stubbed) run from start to rows (docs/plans/ces-benchmark.md §2.4, §2.5): open the run at the
 * gateway, let the agent solve, hash the snapshots, score them, hash everything again, and turn the output into rows.
 * The free checks use this same path with stand-in providers, so what they prove is what a paid run does.
 *
 * @module scripts/lib/ces-benchmark/execute
 */
import fs from 'node:fs';
import path from 'node:path';
import { SETTINGS } from './settings.mjs';
import { readCalls } from './gateway.mjs';
import { auditFilesCostUsd, auditRan, hostileKinds, runReason, sanitised } from './evidence.mjs';
import { readHarnessSummary, rowsFromHarnessOutput } from './rows.mjs';
import { atomicWriteFileSync } from '../file-io.mjs';
import { appendAccess } from './freeze.mjs';
import * as rig from './rig.mjs';

const listFiles = (root, dir = root) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const full = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === '.git' && dir === root ? [] : listFiles(root, full);
  return [path.relative(root, full).split(path.sep).join('/')];
});
/** Folders of the kinds that change scoring by merely existing, empty or not. */
const markerFolders = (root, dir = root) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !(e.name === '.git' && dir === root)).flatMap((e) => {
  const full = path.join(dir, e.name);
  return e.name === '.evaluation_tests' || e.name === '.scbench' ? [path.relative(root, full).split(path.sep).join('/')] : markerFolders(root, full);
});

/** The step.json folders the CES wrapper left in the saved trace of one step, as evidence.mjs wants them. */
export function auditFiles(checkpointDir) {
  if (!fs.existsSync(checkpointDir)) return [];
  // the snapshot holds the agent's own files, never the trace
  const records = listFiles(checkpointDir).filter((f) => f.includes('ces-trace/') && f.endsWith('/step.json') && !f.includes('/edited/') && !f.startsWith('snapshot/'));
  return records.flatMap((record) => {
    const dir = path.join(checkpointDir, path.dirname(record));
    let trace = null;
    try { trace = JSON.parse(fs.readFileSync(path.join(checkpointDir, record), 'utf8')); } catch { /* reported below */ }
    const files = trace?.files ?? [];
    if (!Number.isInteger(trace?.step) || !Array.isArray(files) || files.some((f) => typeof f?.path !== 'string')) return [{ damaged: true, path: record }];
    const { step } = trace;
    return files.filter((f) => f.path.endsWith('.json')).flatMap((f) => {
      try { return [{ step, path: f.path, mtime: f.mtimeMs, json: JSON.parse(fs.readFileSync(path.join(dir, f.path), 'utf8')) }]; } catch { return [{ step, damaged: true, path: f.path }]; }
    });
  });
}

/** Re-score a snapshot without the files that can change a score (§2.5 Accepted limit). Null when it holds none. */
export async function rescore({ kinds, copy, remote, problem, step, onScore = () => {} }) {
  const files = [...new Set([...listFiles(copy), ...markerFolders(copy)])];
  const found = hostileKinds(files, (p) => fs.readFileSync(path.join(copy, p), 'utf8'));
  const active = found.filter((f) => kinds.includes(f.kind));
  if (!active.length) return { found, result: null };
  const clean = `/bench/runs/rescore${remote.replaceAll(/\W+/g, '-')}`;
  await rig.inRig(`set -e\nrm -rf ${clean}\ncp -a ${remote} ${clean}\n`);
  for (const f of active) {
    if (!/^[\w./ +@-]+$/.test(f.path)) throw new Error('unexpected file name in a snapshot');
    if (['pyproject.toml', 'setup.cfg', 'tox.ini'].includes(f.kind)) {
      const text = sanitised(f.kind, fs.readFileSync(path.join(copy, f.path), 'utf8'));
      await rig.docker(['exec', '-i', '-u', rig.RUN_USER, rig.OBJECTS.rig, 'sh', '-c', `cat > '${clean}/${f.path}'`], { input: text });
    } else {
      // a folder kind goes as a whole: an empty `.evaluation_tests/` would still stop the hidden tests being copied
      const parts = f.path.split('/');
      const target = f.kind.endsWith('/') ? parts.slice(0, parts.indexOf(f.kind.slice(0, -1)) + 1).join('/') : f.path;
      await rig.inRig(`rm -rf '${clean}/${target}'\n`);
    }
  }
  onScore();
  const { evaluation, detail } = await rig.scoreFolder({ dir: clean, problem, step, out: `${clean}-out` });
  if (!evaluation) throw new Error(`re-scoring step ${step} gave no result: ${detail}`);
  return { found, result: { kinds: [...new Set(active.map((f) => f.kind))], evaluation } };
}

/**
 * @param {object} input
 * @param {object} input.run - a planned run plus {attempt, attemptId, stageCapUsd} from campaign.mjs
 * @param {string} input.outDir - host folder for this stage's output (never inside the repo)
 * @param {string} input.logFile - the gateway's call log on the host
 * @param {string[]} input.scoreChangingKinds - from freeze.json
 * @param {{file: string, freezeHash: string}|null} input.access - the access record of §C2
 */
export async function executeRun({ run, outDir, logFile, scoreChangingKinds, access = null, stepLimitSeconds = SETTINGS.stepLimitSeconds,
  testDependencies = [], log = () => {} }) {
  const { problem, attemptId } = run;
  const tests = `/bench/problems/${problem}/tests`;
  const name = attemptId.replace('#', '-');
  const remote = `/bench/runs/${name}/out`;
  const local = path.join(outDir, name);
  if (fs.existsSync(local)) throw new Error(`${local} already exists`);
  const facts = { testsChanged: false, rescoreFailed: false, dockerFailure: false, harnessFailure: false };
  const testsHash = await rig.hashFolder(tests);
  const image = await rig.agentImage();
  const harness = await rig.harnessState();

  await rig.control('POST', '/run/start', { runId: run.runId, stage: String(run.stage), problem, side: run.side, attempt: run.attempt,
    runCapUsd: run.capUsd, stageCapUsd: run.stageCapUsd, stepLimitSeconds });
  let solved;
  try {
    log(`${attemptId}: solving`);
    // three tries per step at most (the harness's own retries), all inside one step limit; the rest is slack for clean-up
    solved = await rig.runHarness({ side: run.side, problem, attemptId: name, timeoutMs: (run.steps * (stepLimitSeconds + 600) + 900) * 1000 });
  } catch (err) {
    facts.dockerFailure = true;
    log(`${attemptId}: ${err.message}`);
  }
  const end = await rig.control('POST', '/run/end');
  if (solved?.timedOut) facts.harnessFailure = true;

  const scoring = {};
  let scorings = 0;
  /** One line in the access record for every time the hidden tests are used, re-scores included (§C2). */
  const onScore = () => {
    scorings++;
    if (access) appendAccess(access.file, { at: new Date().toISOString(), runId: run.runId, attempt: run.attempt, epoch: SETTINGS.contractEpoch, freezeHash: access.freezeHash });
  };
  const checkUnchanged = async () => {
    if (await rig.hashFolder(tests) !== testsHash) facts.testsChanged = true;
    if (await rig.harnessState() !== harness) facts.harnessFailure = true;
  };
  const snapshot = (step) => `${remote}/${problem}/checkpoint_${step}/snapshot`;
  // an agent stopped at once leaves an empty folder: that is a result, not a fault
  const hashSnapshot = (step) => rig.hashFolder(snapshot(step), { mayBeEmpty: true });
  if (!facts.dockerFailure) {
    const present = (await rig.inRig(`for n in $(seq 1 ${run.steps}); do [ -d ${remote}/${problem}/checkpoint_$n/snapshot ] && echo $n; done; true\n`)).stdout.split('\n').filter(Boolean).map(Number);
    if (!present.length) facts.harnessFailure = true;
    else if (!solved.timedOut) {   // after a timeout the harness may still be writing: nothing is scored
      for (const step of present) scoring[step] = { snapshotHash: await hashSnapshot(step), testsHash };
      log(`${attemptId}: scoring ${present.length} steps`);
      onScore();
      const scored = await rig.scoreRun({ problem, attemptId: name });
      if (scored.status !== 0) facts.scorerFailure = true;
      const versions = await rig.scorerVersions(testDependencies);
      for (const step of present) Object.assign(scoring[step], { scorerSnapshotHash: await hashSnapshot(step), scorerVersions: versions });
      await checkUnchanged();
    }
    await rig.copyOut(`/bench/runs/${name}`, local);
  }

  const calls = readCalls(logFile).filter((c) => c.runId === run.runId && Number(c.attempt) === run.attempt);
  const dir = path.join(local, 'out');
  const rescores = {};
  const seenKinds = {};
  if (!facts.scorerFailure && !facts.testsChanged && !facts.harnessFailure) {
    for (const step of Object.keys(scoring).map(Number)) {
      try {
        const r = await rescore({ kinds: scoreChangingKinds, copy: path.join(dir, problem, `checkpoint_${step}`, 'snapshot'), remote: snapshot(step), problem, step, onScore });
        if (r.found.length) seenKinds[step] = r.found;
        if (r.result) rescores[step] = r.result;
      } catch (err) { facts.rescoreFailed = true; log(`${attemptId}: ${err.message}`); }
    }
    if (Object.keys(rescores).length) await checkUnchanged();
  }
  // a timeout ends only this side of `docker exec`; a fresh rig ends whatever still runs inside
  if (solved?.timedOut || facts.scorerFailure || facts.rescoreFailed || facts.dockerFailure) await rig.startRig();
  const summary = readHarnessSummary({ dir, problem, steps: run.steps });
  const verdict = runReason(calls, { ...summary, ...facts, scorerFailure: facts.scorerFailure || summary.scorerFailure });

  const audits = {};
  if (run.side === 'ces') {
    for (let step = 1; step <= run.steps; step++) {
      const all = auditFiles(path.join(dir, problem, `checkpoint_${step}`));
      const files = all.filter((f) => f.step === step && !f.damaged);
      const ran = auditRan({ files, calls: calls.filter((c) => c.step === step) });
      // a damaged trace proves neither that an audit ran nor that it did not
      audits[step] = { status: ran.status === 'not-run' && all.some((f) => f.damaged) ? 'ambiguous' : ran.status, verdict: ran.verdict, filesCostUsd: auditFilesCostUsd(files) };
    }
  }
  const rows = rowsFromHarnessOutput({ dir, plan: run, calls, run: verdict, meta: { imageDigest: image.digest }, scoring, audits, rescores });
  const out = { state: verdict.state, reason: verdict.reason, chargedUsd: end.chargedUsd, stopStage: verdict.stopStage ?? null, gateway: end, scorings, seenKinds, facts, rows, dir };
  if (fs.existsSync(local)) atomicWriteFileSync(path.join(local, 'result.json'), `${JSON.stringify(out, null, 1)}\n`);
  return out;
}
