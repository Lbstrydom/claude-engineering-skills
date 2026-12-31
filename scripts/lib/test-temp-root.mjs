/**
 * @fileoverview One temp folder per test run. `scripts/run-tests.mjs` gives it to `node --test` as the system temp
 * folder and removes it when the run is over, so what hundreds of tests leave behind goes with it (about 1.96 million
 * leftover entries on one machine, 2026-12-31). A test started with `node --test` directly does not get this.
 *
 * Plan: docs/plans/vscode-live-test-repairs.md section 2.7.
 *
 * @module scripts/lib/test-temp-root
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Every variable `os.tmpdir()` reads on any platform (Windows: TEMP, then TMP; POSIX: TMPDIR, then TMP, then TEMP). */
export const TEMP_ENV_VARS = Object.freeze(['TMPDIR', 'TEMP', 'TMP']);

/**
 * The run's own folder, with the tests' temp folder inside it. Both names are short: Windows still limits path length,
 * and some fixtures are deep.
 * @returns {{dir: string, env: Record<string, string>}} `env` goes to the test process
 */
export function createRunDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-'));
  const temp = path.join(dir, 't');
  fs.mkdirSync(temp);
  return { dir, env: Object.fromEntries(TEMP_ENV_VARS.map((k) => [k, temp])) };
}

/**
 * Remove the run's folder. Links inside it are unlinked, never followed. A failure is a note, never a verdict: the
 * tests have already passed or failed by then.
 * @param {string} dir
 * @param {{fsImpl?: Pick<typeof fs, 'rmSync'>}} [io]
 * @returns {string|null} what to tell the operator
 */
export function removeRunDir(dir, { fsImpl = fs } = {}) {
  try {
    fsImpl.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    return null;
  } catch (err) {
    return `run-tests: could not remove this run's temp folder ${path.basename(dir)} in the system temp folder (${err?.code ?? 'error'}); it can be deleted by hand.`;
  }
}
