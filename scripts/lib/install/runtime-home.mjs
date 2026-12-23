/**
 * @fileoverview Which directory holds a consumer's audit runtime dependencies.
 *
 * The one answer the sync, the health checks and gate 2C share. It reaches
 * consumers (bundle-deps.mjs imports it), so it imports nothing source-only.
 *
 * @module scripts/lib/install/runtime-home
 */
import fs from 'node:fs';
import path from 'node:path';

import { LAYOUT_CONSTANTS } from '../sync-path-map.mjs';

/** The `name` that marks a package.json in the tooling dir as the sync's own. */
export const RUNTIME_MANIFEST_NAME = 'claude-engineering-skills-runtime';

/** True when the tooling dir holds a package.json that carries the runtime's name. */
export function hasPrivateRuntime(repoRoot) {
  try {
    const file = path.join(repoRoot, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR, 'package.json');
    return JSON.parse(fs.readFileSync(file, 'utf-8'))?.name === RUNTIME_MANIFEST_NAME;
  } catch {
    return false;
  }
}

/**
 * A `node_modules` in the tooling dir is what the runners load, whatever the root
 * holds, so the home stays private while one is there, even if its manifest is
 * gone. Otherwise a root package.json, even an unparseable one, means the consumer
 * manages its own.
 *
 * @param {string} repoRoot
 * @returns {{kind: 'private'|'consumer', dir: string}}
 */
export function runtimeHome(repoRoot) {
  const tooling = path.join(repoRoot, LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR);
  const shadowed = hasPrivateRuntime(repoRoot) || fs.existsSync(path.join(tooling, 'node_modules'));
  const ownsDeps = !shadowed && fs.existsSync(path.join(repoRoot, 'package.json'));
  return ownsDeps
    ? { kind: 'consumer', dir: repoRoot }
    : { kind: 'private', dir: tooling };
}
