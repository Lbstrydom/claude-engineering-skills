/**
 * @fileoverview Unit tests for scripts/maintenance-checks.mjs — the local
 * replica of the 5 weekly GH Actions maintenance workflows.
 *
 * Tier 1 (deterministic seam) per AGENTS.md's testing doctrine: env-gating
 * and overdue-heartbeat logic have crisp inputs/outputs, so this is
 * test-first, not eval-style. Subprocess-spawning behaviour (runCheck's
 * happy path) is exercised indirectly by the CLI smoke test
 * (tests/relocation-selfcheck-smoke.test.mjs) and by hand against the real
 * store — this suite covers the pure logic: which checks get skipped, when
 * a run is due, and the round-1 audit fixes (per-step capture, newly-
 * eligible-check forcing, lock acquisition).
 */

import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import {
  CHECKS,
  missingEnv,
  positiveIntEnv,
  isOverdue,
  hasNewlyEligibleCheck,
  writeHeartbeat,
  loadHeartbeat,
  runCheck,
  runExclusive,
} from '../scripts/maintenance-checks.mjs';
// Direct import, not a re-export of maintenance-checks.mjs (final-review-
// credit-queue fp 9341e368): in ESM, importing a re-export still evaluates
// the WHOLE re-exporting module's top-level scope, which is exactly the
// config.mjs-import + scheduler-machinery cost the extraction to
// lib/is-source-repo.mjs exists to avoid.
import { isSourceRepo } from '../scripts/lib/is-source-repo.mjs';

describe('maintenance-checks — CHECKS manifest', () => {
  // An explicit inventory, so a check cannot be added silently. Note the set is
  // NOT "the GH workflows" — `cache-hitrate` has never had a workflow file, and
  // `context-staleness` is local-only by design (git-only, no cloud, and a
  // report rather than a gate). Retitled 2026-07-20; the old "6 replicated
  // workflows" wording was already inaccurate when cache-hitrate joined.
  it('declares the exact weekly-maintenance inventory', () => {
    const keys = CHECKS.map((c) => c.key).sort();
    assert.deepEqual(keys, [
      'accepted-debt',
      'arch-maintenance',
      'cache-hitrate',
      'capture-canary',
      'concern-report',
      'context-staleness',
      'debt-capture-trail',
      'debt-health',
      'debt-ledger-claims',
      'drift-run',
      'fleet-telemetry',
      'learning-weekly-review',
      'ledger-flush',
      'ledger-pr-sweep',
      'memory-health',
      'migration-drift',
      'model-freshness',
      'remediation-reconcile',
      'requirements-refresh',
      'runner-health',
      // One-shot, and deliberately listed here anyway: this inventory is what
      // makes its REMOVAL as deliberate as its addition. When slice-recurrence
      // retires (see scripts/slice-recurrence-check.mjs's header), this line
      // goes with it and the test turns red until someone does.
      'slice-recurrence',
      'telemetry-export',
      'workflow-cadence',
    ].sort());
  });

  it('every check declares a non-empty steps array + requiredEnv array', () => {
    for (const c of CHECKS) {
      assert.equal(typeof c.key, 'string');
      assert.ok(Array.isArray(c.steps) && c.steps.length > 0);
      for (const step of c.steps) {
        assert.equal(typeof step.script, 'string');
        assert.ok(Array.isArray(step.args));
      }
      assert.ok(Array.isArray(c.requiredEnv));
    }
  });

  it('arch-maintenance bundles refresh + render + drift + prune as one check (not four)', () => {
    // render sits right after refresh: the dashboard's Architecture tab reads the rendered
    // snapshot, which only ever aged while the weekly check refreshed the index alone.
    const c = CHECKS.find((c) => c.key === 'arch-maintenance');
    assert.equal(c.steps.length, 4);
    assert.deepEqual(c.steps.map((s) => s.script), [
      'symbol-index/refresh.mjs',
      'symbol-index/render-mermaid.mjs',
      'symbol-index/drift.mjs',
      'symbol-index/prune.mjs',
    ]);
  });

  it('every step script resolves to a real sibling file (round-1 audit M6 — the relocation smoke flag alone never exercises CHECKS resolution)', () => {
    const scriptsDir = path.resolve(import.meta.dirname, '..', 'scripts');
    for (const c of CHECKS) {
      for (const step of c.steps) {
        const resolved = path.join(scriptsDir, step.script);
        assert.ok(fs.existsSync(resolved), `${c.key}: ${step.script} does not exist at ${resolved} — a renamed/moved sibling script would silently break this check`);
      }
    }
  });

  it('ledger-flush is OPEN to consumers and the canary no longer carries the flush (a consumer spool had no scheduled flush)', () => {
    const flush = CHECKS.find((c) => c.key === 'ledger-flush');
    assert.notEqual(flush.sourceRepoOnly, true);
    assert.deepEqual(flush.steps, [{ script: 'capture-completeness.mjs', args: ['flush-ledger'] }]);
    const canary = CHECKS.find((c) => c.key === 'capture-canary');
    assert.ok(!canary.steps.some((s) => s.args.includes('flush-ledger')));
  });

  it('ledger-pr-sweep is OPEN to consumers (each repo sweeps its own PRs), needs the store, and sweeps PRs then observes reverts', () => {
    const c = CHECKS.find((x) => x.key === 'ledger-pr-sweep');
    assert.notEqual(c.sourceRepoOnly, true);
    assert.deepEqual(c.requiredEnv, ['AUDIT_DB_URL']);
    assert.deepEqual(c.steps.map((s) => [s.script, ...s.args]), [['cross-skill.mjs', 'ledger', 'sweep-prs'], ['cross-skill.mjs', 'ledger', 'sweep-reverts']]);
  });

  it('requirements-refresh: source-repo only, needs OPENAI_API_KEY, spends at most $5, opens a PR and never merges (plan section 2.4)', async () => {
    const c = CHECKS.find((x) => x.key === 'requirements-refresh');
    assert.ok(c, 'requirements-refresh must be in CHECKS');
    assert.equal(c.sourceRepoOnly, true);
    assert.deepEqual(c.requiredEnv, ['OPENAI_API_KEY']);
    assert.equal(c.steps.length, 1);
    const [step] = c.steps;
    assert.equal(step.script, 'requirements-refresh.mjs');
    assert.deepEqual(step.args, ['--max-usd', '5']);
    assert.ok(!step.args.includes('--dry-run'), 'a dry run would report green having refreshed nothing');
    // The script's own time limit plus 20 minutes for the last batch and the PR must fit in the step's budget.
    const { parseRefreshArgs } = await import('../scripts/requirements-refresh.mjs');
    const { maxMinutes } = parseRefreshArgs(step.args);
    assert.equal(step.timeoutMs, 60 * 60 * 1000);
    assert.ok(maxMinutes + 20 <= step.timeoutMs / 60_000, `script limit ${maxMinutes} min + 20 must fit in ${step.timeoutMs / 60_000} min`);
    // It must never merge: neither the check nor the script it runs names a merge.
    const src = fs.readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'requirements-refresh.mjs'), 'utf-8');
    assert.doesNotMatch(src, /['"]merge['"]/, 'the refresh script must not call gh pr merge');
  });

  it('requirements-refresh is skipped, with the missing name, when OPENAI_API_KEY is absent (never ok)', () => {
    const c = CHECKS.find((x) => x.key === 'requirements-refresh');
    const saved = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    try {
      const r = runCheck(c);
      assert.equal(r.status, 'skipped');
      assert.match(r.reason, /OPENAI_API_KEY/);
    } finally {
      if (saved !== undefined) process.env.OPENAI_API_KEY = saved;
    }
  });

  it('a refresh that refuses (exit 1: open PR, lock held) is attention and its outcome reaches the output, not ok', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-refresh-'));
    try {
      const stub = path.join(dir, 'stub-refresh.mjs');
      fs.writeFileSync(stub, "process.stderr.write('  [refresh] a refresh PR is still open: https://example.test/pull/3. Merge or close it first.\\n');\nprocess.stdout.write(JSON.stringify({ outcome: 'open-pr', prUrl: 'https://example.test/pull/3' }) + '\\n');\nprocess.exitCode = 1;\n");
      const rel = path.relative(path.join(import.meta.dirname, '..', 'scripts'), stub);
      const r = runCheck({ key: 'requirements-refresh', label: 'x', requiredEnv: [], steps: [{ script: rel, args: ['--max-usd', '5'] }] });
      assert.equal(r.status, 'attention');
      assert.equal(r.exitCode, 1);
      assert.match(r.output, /open-pr/);
      assert.match(r.output, /still open/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('drift-run is declared sourceRepoOnly, needs no env, and names exactly the repos whose weekly job writes a run record', () => {
    const c = CHECKS.find((c) => c.key === 'drift-run');
    assert.equal(c.sourceRepoOnly, true);
    assert.deepEqual(c.requiredEnv, []);
    assert.equal(c.steps.length, 1);
    assert.equal(c.steps[0].script, 'drift-run-check.mjs');
    assert.deepEqual(c.steps[0].args, ['--repo', 'Lbstrydom/ai-organiser']);
  });

  it('accepted-debt is declared sourceRepoOnly — its registry is hardcoded to this repo (round-2 audit Quickfix M7)', () => {
    const c = CHECKS.find((c) => c.key === 'accepted-debt');
    assert.equal(c.sourceRepoOnly, true);
  });
});

describe('isSourceRepo / runCheck sourceRepoOnly gating', () => {
  it('isSourceRepo() is true in this checkout (package.json.name === claude-engineering-skills)', () => {
    assert.equal(isSourceRepo(), true);
  });

  it('isSourceRepo() is false when package.json.name does not match (mocked read)', () => {
    const real = fs.readFileSync;
    try {
      fs.readFileSync = (p, enc) => (String(p).endsWith('package.json') ? JSON.stringify({ name: 'wine-cellar-app' }) : real(p, enc));
      assert.equal(isSourceRepo(), false);
    } finally {
      fs.readFileSync = real;
    }
  });

  it('isSourceRepo() fails closed to false on a read error (never crashes, never assumes source-repo)', () => {
    const real = fs.readFileSync;
    try {
      fs.readFileSync = (p, enc) => (String(p).endsWith('package.json') ? (() => { throw new Error('ENOENT'); })() : real(p, enc));
      assert.equal(isSourceRepo(), false);
    } finally {
      fs.readFileSync = real;
    }
  });

  it('maintenance-checks.mjs no longer re-exports isSourceRepo (final-review-credit-queue fp 9341e368)', async () => {
    // The re-export defeated its own purpose: in ESM, importing a re-export
    // still evaluates the WHOLE re-exporting module's top-level scope (this
    // file's config.mjs import + scheduler machinery), which is exactly what
    // extracting isSourceRepo to a zero-side-effect module was meant to avoid.
    const mod = await import('../scripts/maintenance-checks.mjs');
    assert.equal(mod.isSourceRepo, undefined,
      'isSourceRepo must be imported directly from lib/is-source-repo.mjs, not re-exported here');
  });

  it('runCheck() skips a sourceRepoOnly check with a named reason when not the source repo (mocked)', () => {
    const real = fs.readFileSync;
    try {
      fs.readFileSync = (p, enc) => (String(p).endsWith('package.json') ? JSON.stringify({ name: 'wine-cellar-app' }) : real(p, enc));
      const result = runCheck({ key: 'accepted-debt', label: 'x', requiredEnv: [], sourceRepoOnly: true, steps: [{ script: 'check-accepted-debt.mjs', args: [] }] });
      assert.equal(result.status, 'skipped');
      assert.match(result.reason, /source-repo-only/);
    } finally {
      fs.readFileSync = real;
    }
  });

  it('runCheck() does NOT gate a check that omits sourceRepoOnly, even when not the source repo (mocked) — the gate must not spuriously widen to every check', () => {
    const real = fs.readFileSync;
    try {
      fs.readFileSync = (p, enc) => (String(p).endsWith('package.json') ? JSON.stringify({ name: 'wine-cellar-app' }) : real(p, enc));
      const result = runCheck({ key: 'context-staleness', label: 'x', requiredEnv: [], steps: [{ script: 'context-staleness.mjs', args: [] }] });
      assert.notEqual(result.status, 'skipped');
    } finally {
      fs.readFileSync = real;
    }
  });
});

describe('maintenance-checks — CHECKS manifest', () => {
  it('learning-weekly-review requires LEARNING_REPO_NAME (cross-tenant leakage guard)', () => {
    const c = CHECKS.find((c) => c.key === 'learning-weekly-review');
    assert.ok(c.requiredEnv.includes('LEARNING_REPO_NAME'));
    assert.ok(c.requiredEnv.includes('AUDIT_DB_URL'));
  });

  it('model-freshness has no required env — public provider catalogs, INSUFFICIENT_DATA is its own signal', () => {
    const c = CHECKS.find((c) => c.key === 'model-freshness');
    assert.deepEqual(c.requiredEnv, []);
  });

  // The two budgets are coupled: if the spawn kill lands first, a slow RPC reads
  // as a bare `killed by signal` with no measurement (how this gate sat degraded
  // before). 2026-09-29: the RPC measured 292s against a 240s bound inside a
  // 300s step budget, so both had to move together.
  it('memory-health: the step budget outlasts its own RPC bound, with a minute to render', async () => {
    const { _internals } = await import('../scripts/memory-health.mjs');
    const step = CHECKS.find((c) => c.key === 'memory-health').steps[0];
    assert.equal(typeof step.timeoutMs, 'number', 'memory-health declares its own step budget');
    assert.ok(step.timeoutMs >= _internals.RPC_TIMEOUT_MS + 60_000,
      `step ${step.timeoutMs}ms vs RPC ${_internals.RPC_TIMEOUT_MS}ms`);
    assert.ok(_internals.RPC_TIMEOUT_MS > 292_000, 'the RPC bound admits the measured 292s run');
  });
});

describe('maintenance-checks — missingEnv', () => {
  it('returns empty array when all required env vars are present', () => {
    const prior = process.env.MAINT_TEST_VAR;
    process.env.MAINT_TEST_VAR = 'x';
    try {
      assert.deepEqual(missingEnv(['MAINT_TEST_VAR']), []);
    } finally {
      if (prior === undefined) delete process.env.MAINT_TEST_VAR; else process.env.MAINT_TEST_VAR = prior;
    }
  });

  it('returns the missing var names, never throws', () => {
    delete process.env.MAINT_TEST_ABSENT_VAR;
    assert.deepEqual(missingEnv(['MAINT_TEST_ABSENT_VAR']), ['MAINT_TEST_ABSENT_VAR']);
  });

  it('an empty requiredEnv list is never "missing" anything', () => {
    assert.deepEqual(missingEnv([]), []);
  });
});

describe('maintenance-checks — positiveIntEnv (round-1 audit M2)', () => {
  const VAR = 'MAINT_TEST_INTERVAL';
  afterEach(() => { delete process.env[VAR]; });

  it('falls back to default when unset', () => {
    delete process.env[VAR];
    assert.equal(positiveIntEnv(VAR, 7), 7);
  });

  it('accepts a valid positive integer', () => {
    process.env[VAR] = '3';
    assert.equal(positiveIntEnv(VAR, 7), 3);
  });

  it('rejects Infinity (would make a heartbeat never overdue)', () => {
    process.env[VAR] = 'Infinity';
    assert.equal(positiveIntEnv(VAR, 7), 7);
  });

  it('rejects negative values (would make every push overdue)', () => {
    process.env[VAR] = '-5';
    assert.equal(positiveIntEnv(VAR, 7), 7);
  });

  it('rejects fractional values', () => {
    process.env[VAR] = '2.5';
    assert.equal(positiveIntEnv(VAR, 7), 7);
  });

  it('rejects zero', () => {
    process.env[VAR] = '0';
    assert.equal(positiveIntEnv(VAR, 7), 7);
  });

  it('rejects non-numeric garbage', () => {
    process.env[VAR] = 'abc';
    assert.equal(positiveIntEnv(VAR, 7), 7);
  });
});

describe('maintenance-checks — runCheck skips cleanly on missing env', () => {
  it('never spawns a subprocess when required env is absent', () => {
    delete process.env.MAINT_TEST_ABSENT_VAR_2;
    const result = runCheck({
      key: 'fake', label: 'Fake check', requiredEnv: ['MAINT_TEST_ABSENT_VAR_2'],
      steps: [{ script: 'this-file-does-not-exist.mjs', args: [] }],
    });
    assert.equal(result.status, 'skipped');
    assert.match(result.reason, /MAINT_TEST_ABSENT_VAR_2/);
  });

  it('one check skipping never throws or affects sibling checks (the whole-run isolation contract)', () => {
    delete process.env.MAINT_TEST_ABSENT_VAR_3;
    assert.doesNotThrow(() => {
      const results = [
        runCheck({ key: 'a', label: 'A', requiredEnv: ['MAINT_TEST_ABSENT_VAR_3'], steps: [{ script: 'x.mjs', args: [] }] }),
        runCheck({ key: 'b', label: 'B', requiredEnv: [], steps: [{ script: 'lib/does-not-exist-either.mjs', args: [] }] }),
      ];
      assert.equal(results[0].status, 'skipped');
      // Missing script file → `node <path>` launches fine (node.exe exists)
      // but exits non-zero with MODULE_NOT_FOUND on stderr — round-1 audit
      // M3: this must surface in `output`, not be silently swallowed as an
      // empty 'attention' (the old `stdout || stderr` dropped stderr
      // whenever stdout was non-empty; here stdout is empty so the old code
      // happened to work, but the fix is about the general case).
      assert.equal(results[1].status, 'attention');
      assert.match(results[1].output, /Cannot find module|MODULE_NOT_FOUND/);
    });
  });

  it('a check with a failing first step still runs its later steps (per-step independence, like the workflow)', () => {
    const result = runCheck({
      key: 'multi', label: 'Multi', requiredEnv: [],
      steps: [
        { script: 'does-not-exist-1.mjs', args: [] },
        { script: 'does-not-exist-2.mjs', args: [] },
      ],
    });
    assert.equal(result.status, 'attention');
    assert.match(result.output, /\[does-not-exist-1\.mjs\]/);
    assert.match(result.output, /\[does-not-exist-2\.mjs\]/);
  });
});

describe('maintenance-checks — isOverdue', () => {
  it('a null heartbeat (never run) is always overdue', () => {
    assert.equal(isOverdue(null, 7), true);
  });

  it('a heartbeat with a missing/garbage lastRunAt is overdue', () => {
    assert.equal(isOverdue({ lastRunAt: 'not-a-date' }, 7), true);
    assert.equal(isOverdue({}, 7), true);
  });

  it('a fresh heartbeat (1 hour ago) is not overdue at a 7-day interval', () => {
    const lastRunAt = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    assert.equal(isOverdue({ lastRunAt }, 7), false);
  });

  it('a heartbeat older than the interval is overdue', () => {
    const lastRunAt = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    assert.equal(isOverdue({ lastRunAt }, 7), true);
  });

  // FROZEN CLOCK, and it has to be. `isOverdue` reads `Date.now()` itself, so a
  // `lastRunAt` built from a SECOND `Date.now()` in the test is `interval + the
  // milliseconds that elapsed between the two calls` — strictly greater than the
  // interval the moment the two reads straddle a millisecond tick. That is not a
  // boundary test, it is a race: measured 1 failure in 200 local iterations, and
  // it lost the race inside the pre-push sandbox on 2026-08-30 and blocked a push
  // (`true !== false`). Exactly-at-the-boundary is only assertable against a clock
  // that does not move, which is also the only way to tell `>` from `>=` here.
  it('a heartbeat exactly at the interval boundary is not yet overdue (strictly-greater-than semantics)', (t) => {
    const NOW = Date.UTC(2026, 7, 30, 12, 0, 0);
    const INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    const lastRunAt = new Date(NOW - INTERVAL_MS).toISOString();
    assert.equal(Date.now() - Date.parse(lastRunAt), INTERVAL_MS,
      'the clock must actually be frozen — otherwise this is the racy test again, passing by luck');
    assert.equal(isOverdue({ lastRunAt }, 7), false);
    // The other side of the boundary, one millisecond over: `>` must fire.
    // Without this the assertion above also passes for an isOverdue that never
    // returns true at all.
    assert.equal(isOverdue({ lastRunAt: new Date(NOW - INTERVAL_MS - 1).toISOString() }, 7), true);
  });
});

describe('maintenance-checks — hasNewlyEligibleCheck (round-1 audit M1/M5/H2)', () => {
  it('false for a null heartbeat (isOverdue already covers "never run")', () => {
    assert.equal(hasNewlyEligibleCheck(null), false);
  });

  it('false when every previously-skipped check is still missing its env', () => {
    const prior = process.env.AUDIT_DB_URL;
    delete process.env.AUDIT_DB_URL;
    try {
      const heartbeat = { results: [{ key: 'migration-drift', status: 'skipped' }] };
      assert.equal(hasNewlyEligibleCheck(heartbeat), false);
    } finally {
      if (prior !== undefined) process.env.AUDIT_DB_URL = prior;
    }
  });

  it('true when a previously-skipped check now has all required env present', () => {
    const prior = process.env.AUDIT_DB_URL;
    process.env.AUDIT_DB_URL = 'postgres://mock';
    try {
      const heartbeat = { results: [{ key: 'migration-drift', status: 'skipped' }] };
      assert.equal(hasNewlyEligibleCheck(heartbeat), true);
    } finally {
      if (prior === undefined) delete process.env.AUDIT_DB_URL; else process.env.AUDIT_DB_URL = prior;
    }
  });

  it('false when the prior run for that check was ok/attention, not skipped (no early retry on failure)', () => {
    const prior = process.env.AUDIT_DB_URL;
    process.env.AUDIT_DB_URL = 'postgres://mock';
    try {
      const heartbeat = { results: [{ key: 'migration-drift', status: 'attention' }] };
      assert.equal(hasNewlyEligibleCheck(heartbeat), false);
    } finally {
      if (prior === undefined) delete process.env.AUDIT_DB_URL; else process.env.AUDIT_DB_URL = prior;
    }
  });
});

describe('maintenance-checks — heartbeat read/write round-trip', () => {
  let tmpDir, heartbeatPath;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-heartbeat-'));
    heartbeatPath = path.join(tmpDir, 'last-maintenance.json');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('loadHeartbeat returns null when the file does not exist', () => {
    assert.equal(loadHeartbeat(heartbeatPath), null);
  });

  it('writeHeartbeat then loadHeartbeat round-trips mode + per-check status', () => {
    const results = [
      { key: 'arch-maintenance', status: 'ok', exitCode: 0 },
      { key: 'learning-weekly-review', status: 'skipped', reason: 'missing env: LEARNING_REPO_NAME' },
    ];
    writeHeartbeat(results, 'opportunistic', heartbeatPath);
    const loaded = loadHeartbeat(heartbeatPath);
    assert.equal(loaded.mode, 'opportunistic');
    assert.equal(typeof loaded.lastRunAt, 'string');
    assert.ok(!Number.isNaN(Date.parse(loaded.lastRunAt)));
    assert.deepEqual(loaded.results.map((r) => r.key), ['arch-maintenance', 'learning-weekly-review']);
    assert.equal(loaded.results[0].status, 'ok');
    assert.equal(loaded.results[1].status, 'skipped');
  });

  it('a corrupt heartbeat file is treated as "never run" rather than throwing', () => {
    fs.writeFileSync(heartbeatPath, '{not valid json');
    assert.equal(loadHeartbeat(heartbeatPath), null);
  });

  it('a shape-valid-but-incomplete heartbeat (round-1 audit L1) is treated as "never run", not thrown on', () => {
    fs.writeFileSync(heartbeatPath, JSON.stringify({ lastRunAt: new Date().toISOString() })); // missing `results`
    assert.equal(loadHeartbeat(heartbeatPath), null);
  });

  it('a future lastRunAt (round-1 audit L1) is rejected, not trusted indefinitely', () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    fs.writeFileSync(heartbeatPath, JSON.stringify({ lastRunAt: future, results: [] }));
    assert.equal(loadHeartbeat(heartbeatPath), null);
  });
});

describe('maintenance-checks — runExclusive (round-2 audit M3/M4: reuses lib/file-lock.mjs)', () => {
  let tmpDir, lockPath;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-lock-'));
    lockPath = path.join(tmpDir, '.maintenance.lock');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('runs fn and returns its result when the lock is free', async () => {
    const result = await runExclusive(lockPath, () => 'done');
    assert.equal(result, 'done');
    // withFileLock releases on completion — lock must not be left behind.
    assert.equal(fs.existsSync(lockPath), false);
  });

  it('returns null (silent no-op) instead of waiting when another instance already holds the lock', async () => {
    // Simulate a live holder — this test's own process.pid is definitionally alive.
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'other-instance', acquiredAt: new Date().toISOString() }), { flag: 'wx' });
    let fnCalled = false;
    const result = await runExclusive(lockPath, () => { fnCalled = true; return 'should not run'; });
    assert.equal(result, null);
    assert.equal(fnCalled, false, 'fn must not run when another instance holds the lock');
  });

  it('propagates a genuine error from fn (not swallowed as a lock timeout)', async () => {
    await assert.rejects(
      () => runExclusive(lockPath, () => { throw new Error('boom'); }),
      /boom/,
    );
  });
});

describe('maintenance-checks — CLI: manual mode on lock contention (round-3 audit H1)', () => {
  // The lock now covers BOTH execution modes (round-3 audit H1: it
  // previously covered only --opportunistic, so an attended manual run
  // could overlap a backgrounded push-triggered one). This exercises the
  // real CLI against the real repo's own lock path — the only place
  // main()'s manual-vs-opportunistic messaging branch is observable —
  // pre-seeding and cleaning up the lock file within the test.
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const scriptPath = path.join(repoRoot, 'scripts', 'maintenance-checks.mjs');
  let stateDir, lockPath;

  // Per-test state dir, injected via AUDIT_LOOP_STATE_DIR. This used to seed
  // and unlinkSync the REAL repo lock, which is unsafe in two directions:
  // concurrent test processes deleted each other's fixture (the CLI then saw no
  // lock, ran the real checks, and blew the 15s timeout — the batch flake), and
  // an unlink could release a lock held by a genuine maintenance run, letting a
  // second one start. Isolating the path fixes both and touches no real state.
  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-cli-'));
    lockPath = path.join(stateDir, '.maintenance.lock');
  });

  afterEach(() => {
    fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('prints a loud message and exits cleanly instead of running checks, when the lock is held', () => {
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'held-by-test', acquiredAt: new Date().toISOString() }), { flag: 'wx' });

    const r = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf-8',
      timeout: 15_000,
      env: { ...process.env, AUDIT_LOOP_STATE_DIR: stateDir },
    });
    assert.equal(r.status, 0, `stderr=${r.stderr}`);
    assert.match(r.stdout, /already in progress/);
    // Must NOT have run any real checks — the heartbeat's mtime should be
    // untouched (or absent), not freshly written by this invocation.
    assert.doesNotMatch(r.stdout, /Local maintenance checks/);
  });
});

// ── AUDIT_LOOP_STATE_DIR override announcement (repeatedly-reopened finding,
// deliberately NOT structurally fixed — see cc680030's commit message: "made
// visible, deliberately not 'fixed'") ──────────────────────────────────────
//
// Four audit rounds (2026-08-14, 06:56 → 08:21) reopened a "single-instance
// lock is bypassable via AUDIT_LOOP_STATE_DIR" finding. The as-shipped
// resolution does NOT decouple LOCK_PATH from the override — STATE_DIR is
// still `process.env.AUDIT_LOOP_STATE_DIR || path.join(REPO_ROOT,
// '.audit-loop')`, and LOCK_PATH is still derived from STATE_DIR — so two
// invocations configured with different state dirs still acquire different
// locks over the same repo, exactly as every one of the 8 findings describes.
// The commit's own message says so explicitly: forcing the lock repo-relative
// would reintroduce the concurrent-test-fixture-deletion bug the override was
// added to fix, and a second canonical lock was rejected as unwarranted
// complexity for an operator-opt-in hazard. What actually shipped is a loud,
// unconditional stderr announcement so a human sees a non-canonical lock is
// in play. This test locks in THAT mitigation — the one that's real — not a
// canonical-lock guarantee the code does not provide.
describe('maintenance-checks — AUDIT_LOOP_STATE_DIR override announcement (accepted-risk mitigation, not a lock-bypass fix)', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const scriptPath = path.join(repoRoot, 'scripts', 'maintenance-checks.mjs');
  let stateDir;

  beforeEach(() => {
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-override-'));
  });

  afterEach(() => {
    fs.rmSync(stateDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('announces the override on stderr when AUDIT_LOOP_STATE_DIR is set (--status never touches the real lock/heartbeat)', () => {
    const r = spawnSync(process.execPath, [scriptPath, '--status', '--json'], {
      encoding: 'utf-8',
      timeout: 15_000,
      env: { ...process.env, AUDIT_LOOP_STATE_DIR: stateDir },
    });
    assert.equal(r.status, 0, `stderr=${r.stderr}`);
    assert.match(
      r.stderr,
      /AUDIT_LOOP_STATE_DIR override active .* this run does NOT share the repo's lock or heartbeat/,
    );
    // The message must name the actual override path, not a generic notice —
    // that's what lets an operator correlate two overlapping runs.
    assert.ok(r.stderr.includes(stateDir), `expected stderr to name the override path ${stateDir}`);
  });

  it('prints no override announcement when AUDIT_LOOP_STATE_DIR is unset (negative control)', () => {
    const env = { ...process.env };
    delete env.AUDIT_LOOP_STATE_DIR;
    const r = spawnSync(process.execPath, [scriptPath, '--status', '--json'], {
      encoding: 'utf-8',
      timeout: 15_000,
      env,
    });
    assert.equal(r.status, 0, `stderr=${r.stderr}`);
    assert.doesNotMatch(r.stderr, /AUDIT_LOOP_STATE_DIR override active/);
  });
});

// ── Lock/heartbeat anchored on the MAIN checkout, not the invoking worktree
// (topicIds 41ab598b1a4a, 944c042de5a9) ─────────────────────────────────────
describe('maintenance-checks — the default (no AUDIT_LOOP_STATE_DIR) lock/heartbeat is shared across worktrees', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const scriptPath = path.join(repoRoot, 'scripts', 'maintenance-checks.mjs');
  const HAS_GIT = spawnSync('git', ['--version'], { stdio: 'ignore' }).status === 0;
  let worktree;

  afterEach(() => {
    if (!worktree) return;
    try { spawnSync('git', ['worktree', 'remove', '--force', worktree], { cwd: repoRoot, stdio: 'ignore' }); }
    catch { /* fall through to prune */ }
    try { spawnSync('git', ['worktree', 'prune'], { cwd: repoRoot, stdio: 'ignore' }); } catch { /* noop */ }
    if (fs.existsSync(worktree)) { try { fs.rmSync(worktree, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); } catch { /* locked on win */ } }
    worktree = undefined;
  });

  it('reports the IDENTICAL heartbeat from the main checkout and from a real linked worktree', (t) => {
    if (!HAS_GIT) return t.skip('git is required to build a real linked worktree');
    const headSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf-8' }).stdout.trim();
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-wt-anchor-'));
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); // git worktree add needs the path to not exist
    worktree = sandbox;
    const add = spawnSync('git', ['worktree', 'add', '--detach', '--quiet', sandbox, headSha], { cwd: repoRoot, stdio: 'ignore' });
    assert.equal(add.status, 0, 'git worktree add failed — cannot exercise the real defect scenario without one');

    // A freshly-added worktree has no node_modules of its own (it's
    // gitignored); junction to the real repo's so config.mjs's deps resolve —
    // same shape as gate-contract-ratchet.test.mjs's sandbox provisioning.
    let ancestor = repoRoot;
    for (;;) {
      if (fs.existsSync(path.join(ancestor, 'node_modules'))) break;
      const parent = path.dirname(ancestor);
      if (parent === ancestor) { ancestor = null; break; }
      ancestor = parent;
    }
    if (ancestor) {
      try { fs.symlinkSync(path.join(ancestor, 'node_modules'), path.join(sandbox, 'node_modules'), 'junction'); }
      catch { /* best-effort — the spawn below will surface a clear failure if this was required */ }
    }

    const env = { ...process.env };
    delete env.AUDIT_LOOP_STATE_DIR; // the default path is exactly what this test exercises

    const fromRepoRoot = spawnSync(process.execPath, [scriptPath, '--status', '--json'], {
      cwd: repoRoot, encoding: 'utf-8', timeout: 15_000, env,
    });
    const fromWorktree = spawnSync(process.execPath, [path.join(sandbox, 'scripts', 'maintenance-checks.mjs'), '--status', '--json'], {
      cwd: sandbox, encoding: 'utf-8', timeout: 15_000, env,
    });
    assert.equal(fromRepoRoot.status, 0, `main checkout run failed: ${fromRepoRoot.stderr}`);
    assert.equal(fromWorktree.status, 0, `worktree run failed: ${fromWorktree.stderr}`);

    const heartbeatA = JSON.parse(fromRepoRoot.stdout).heartbeat;
    const heartbeatB = JSON.parse(fromWorktree.stdout).heartbeat;
    // A bug that scoped the lock/heartbeat to the invoking worktree's own path
    // would make the worktree run see NO heartbeat (a fresh `.audit-loop/` was
    // never created there) while the main-checkout run sees the real one —
    // exactly the divergence this asserts against.
    assert.deepEqual(heartbeatB, heartbeatA,
      'a linked worktree must read the SAME heartbeat as the main checkout, not report its own (absent) state');
  });
});

// ── CHECKS ↔ workflow drift (R1 "Configuration drift") ─────────────────────
//
// The finding: the CLI keeps a hand-authored inventory of the weekly commands
// with no verification against the GitHub workflow definitions it replicates.
// A full command-level diff is not buildable — the local replica deliberately
// differs (arch-maintenance runs the INCREMENTAL refresh because CI is
// stateless, and four checks replicate no workflow at all) — so a "the two must
// match" test would be false by construction.
//
// What IS mechanically checkable is the claim each entry makes about itself:
// every `// .github/workflows/X.yml` citation must name a file that exists.
// That is the half that rots silently — a renamed or deleted workflow leaves a
// comment pointing at nothing, and the operator reading it believes a CI job
// still covers what the local check replicates.
describe('maintenance CHECKS — workflow citations resolve', () => {
  const SRC = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'scripts', 'maintenance-checks.mjs'), 'utf-8');

  it('every cited .github/workflows file exists', () => {
    const cited = [...SRC.matchAll(/\.github\/workflows\/([\w.-]+\.yml)/g)].map((m) => m[1]);
    // Was >= 5 until 2026-09-13, when four of the five cited crons were DELETED
    // (green-and-skipping for months -- no store reachable from a GitHub-hosted
    // runner) and their entries reworded to "formerly X.yml", which this regex
    // deliberately does not match. The floor stays > 0 so the check cannot pass
    // by having found no citations at all.
    assert.ok(cited.length >= 1, `expected the workflow citations to still be present, found ${cited.length}`);
    const repoRoot = path.resolve(import.meta.dirname, '..');
    for (const wf of new Set(cited)) {
      assert.ok(fs.existsSync(path.join(repoRoot, '.github', 'workflows', wf)),
        `maintenance-checks.mjs cites .github/workflows/${wf}, which does not exist — a stale citation claims CI coverage that is gone`);
    }
  });

  it('every check whose key names no workflow is marked ad hoc in the header', () => {
    // The inverse direction: a check with no workflow must be DECLARED as such,
    // so "no citation" is a stated fact rather than an omission.
    const adHoc = ['cache-hitrate', 'concern-report', 'fleet-telemetry', 'debt-health', 'debt-ledger-claims', 'debt-capture-trail', 'context-staleness', 'slice-recurrence', 'accepted-debt', 'workflow-cadence', 'drift-run'];
    for (const key of adHoc) {
      assert.ok(CHECKS.some((c) => c.key === key), `${key} must still exist for this assertion to mean anything`);
    }
    assert.match(SRC, /ad hoc[^\n]*no dedicated workflow file/,
      'the header must state that some checks replicate no workflow, or their missing citation reads as drift');
  });
});
