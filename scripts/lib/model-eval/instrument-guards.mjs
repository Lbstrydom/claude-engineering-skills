/**
 * @fileoverview Three guards on the model-eval harness's own instrument
 * (debt 6b2c88f77144, experiment 7): a comparison of a model with itself is
 * refused, a comparison where every arm scored identically says so instead of
 * reading as a verdict, and raw per-case outputs are always persisted.
 * Plan: docs/plans/model-eval-instrument-defects.md.
 *
 * @module scripts/lib/model-eval/instrument-guards
 */

import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { atomicWriteFileSync } from '../file-io.mjs';
import { RunPreflightError } from './cli-shared.mjs';

/** Where raw per-case outputs land: `.audit/` is gitignored (Category P, per-run transcripts, disposable). */
export const RAW_OUTPUT_DIR = path.join('.audit', 'model-eval');

const refOf = (r) => `${r.provider}:${r.deploymentId ?? r.resolvedModel}`;

/**
 * Refuses a comparison whose candidate and baseline resolve to the same model
 * route. Compares RESOLVED routes (the output of `resolveModel` via
 * `resolveCandidateRoute`), never a normalised `source_model`: a route is part
 * of a model id's identity.
 * @param {{provider: string, resolvedModel: string, deploymentId?: string|null}} candidateRoute
 * @param {{provider: string, resolvedModel: string, deploymentId?: string|null}} baselineRoute
 * @throws {RunPreflightError} reason `candidate_is_baseline`
 */
export function assertDistinctRoutes(candidateRoute, baselineRoute) {
  // A deployment IS the route where one exists (two labels for one deployment are one model);
  // otherwise the resolved model is.
  const bothDeployed = candidateRoute.deploymentId != null && baselineRoute.deploymentId != null;
  const same = candidateRoute.provider === baselineRoute.provider
    && (bothDeployed
      ? candidateRoute.deploymentId === baselineRoute.deploymentId
      : candidateRoute.resolvedModel === baselineRoute.resolvedModel && (candidateRoute.deploymentId ?? null) === (baselineRoute.deploymentId ?? null));
  if (same) {
    throw new RunPreflightError('candidate_is_baseline',
      `candidate (${refOf(candidateRoute)}) resolves to the same route as the baseline (${refOf(baselineRoute)}) — the comparison would score a model against itself. `
      + 'Name an explicit different candidate, or compare against a pinned baseline model.');
  }
}

/**
 * `{status:'UNDISTINGUISHABLE', arms, cases, identical}` when at least two arms
 * were measured and every one scored the same recall and false-positive rate,
 * else `null`. An unmeasured arm (null metrics) makes the comparison `null`:
 * nothing was compared, which is not the same as a tie.
 * @param {Array<{armId: string, metrics: {recall: number|null, falsePositiveRate: number|null}|null, cases?: number|null}>} arms
 */
export function detectUndistinguishable(arms) {
  if (!Array.isArray(arms) || arms.length < 2) return null;
  const nums = arms.map((a) => a?.metrics);
  if (nums.some((m) => !m || typeof m.recall !== 'number' || typeof m.falsePositiveRate !== 'number')) return null;
  const [first] = nums;
  if (!nums.every((m) => m.recall === first.recall && m.falsePositiveRate === first.falsePositiveRate)) return null;
  // Equal rates over different case counts are not comparable evidence.
  const counts = new Set(arms.map((a) => a.cases ?? null));
  if (counts.size !== 1) return null;
  const [cases] = counts;
  return { status: 'UNDISTINGUISHABLE', arms: arms.length, cases, identical: { recall: first.recall, falsePositiveRate: first.falsePositiveRate } };
}

/**
 * Persists a run's raw per-case outputs on every tier. Absent outputs write an
 * explicit `perCaseOutputs: null` stub, so a missing capture is visible.
 * @param {{runId: string, tier: string, perCaseOutputs: object|null, dir?: string}} args
 * @returns {string} path written
 */
export function persistRawOutputs({ runId, tier, perCaseOutputs, dir = RAW_OUTPUT_DIR }) {
  const id = String(runId);
  const safe = id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '_');
  // The sanitising replace is many-to-one ('a/b' and 'a_b'); a hash suffix keeps the filename injective
  // whenever the id was altered, so one run can never overwrite another's evidence.
  const suffix = safe === id ? '' : `.${crypto.createHash('sha256').update(id).digest('hex').slice(0, 8)}`;
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safe}${suffix}.raw.json`);
  atomicWriteFileSync(file, JSON.stringify({ runId, tier, perCaseOutputs: perCaseOutputs ?? null }, null, 2));
  return file;
}
