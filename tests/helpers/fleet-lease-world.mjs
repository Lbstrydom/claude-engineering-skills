/**
 * @fileoverview Shared setup for the `fleet lease` CLI suites: two throwaway repos and ONE machine directory.
 * Plan: docs/plans/fleet-machine-lease.md.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { decideAcquire } from '../../scripts/lib/fleet/lease.mjs';
import { LeaseSchema } from '../../scripts/lib/fleet/lease-model.mjs';
import { makeFleetRepo, runFleet, scrubbedEnv, tmpRoot } from './fleet-repo.mjs';

export const T0 = '2026-10-13T20:00:00.000Z';
export const T0_PLUS_2H = '2026-10-13T22:00:00.000Z';

/** Two repos and one shared machine directory. */
export function world() {
  const machine = tmpRoot('fleet-machine-');
  const a = makeFleetRepo(); const b = makeFleetRepo();
  const env = (extra = {}) => scrubbedEnv({ FLEET_TELEMETRY: 'off', FLEET_MACHINE_DIR: machine, FLEET_NOW: T0, ...extra });
  const runA = (args, extra) => runFleet(args, { cwd: a.repo, env: env(extra) });
  const runB = (args, extra) => runFleet(args, { cwd: b.repo, env: env(extra) });
  const leaseFile = path.join(machine, 'lease.json');
  const read = () => JSON.parse(fs.readFileSync(leaseFile, 'utf8'));
  // Both repos use the branch name `main` as their session id: the collision the identity pair exists to prevent.
  for (const run of [runA, runB]) assert.equal(run(['claim', '--id', 'main', '--intent', 'coordinate', '--paths', 'a.txt']).status, 0);
  return { machine, a, b, env, runA, runB, leaseFile, read };
}

export const tokenOf = (r) => /token: ([0-9a-f]{16})/.exec(r.stdout)?.[1];
/** A pid that is certainly dead: a child that already exited. */
export const deadPid = () => spawnSync(process.execPath, ['-e', '0']).pid;

/** `q`-style factory: an acquire request for an identity; `repoOf` names its repo and `defaults` sit under `extra`. */
export const requestsFor = (repoOf, defaults = {}) => (id, extra = {}) => ({ identity: id, repo: repoOf(id), ...defaults, ...extra });

/** `run`-style factory: an exclusive request from process `pid`. */
export const exclusiveRunsFor = (q) => (id, pid, extra = {}) => q(id, { exclusive: true, pid, ...extra });

/** `acq`-style factory: `decideAcquire` with a fixed token and pid, at clock time `T(when)`. */
export const acquirerFor = (q, T, probe) => (lease, id, extra, when) => decideAcquire(lease, q(id, { newToken: '1111111111111111', pid: 1, ...extra }), T(when), probe);

/** Assert `lease` satisfies the current schema, then return it. */
export function validLease(lease) {
  const r = LeaseSchema.safeParse(lease);
  assert.equal(r.success, true, JSON.stringify(r.error?.issues));
  return lease;
}

/** The `kind` of each journal entry, oldest first. */
export const journalKinds = (l) => (l.journal ?? []).map((e) => e.kind);
