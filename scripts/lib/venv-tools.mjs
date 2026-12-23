/**
 * @fileoverview Find a command inside the audited project's own environment.
 * A repo pins its linter version in `.venv`, so that copy outranks `PATH`.
 *
 * @module scripts/lib/venv-tools
 */
import { statSync } from 'node:fs';
import path from 'node:path';

const isFile = (p) => {
  try { return statSync(p).isFile(); } catch { return false; }
};

/**
 * Executables for `command` that exist under `.venv`, then `venv`, at `root`.
 * Windows tries `Scripts/*.exe` and then `bin/` (the MSYS layout).
 *
 * @param {string} command bare command name
 * @param {{root?: string, platform?: string, exists?: (p: string) => boolean}} [opts]
 * @returns {string[]} absolute paths, best first
 */
export function venvToolCandidates(command, { root = process.cwd(), platform = process.platform, exists = isFile } = {}) {
  const layouts = platform === 'win32' ? [['Scripts', `${command}.exe`], ['bin', `${command}.exe`]] : [['bin', command]];
  return ['.venv', 'venv']
    .flatMap((env) => layouts.map((parts) => path.resolve(root, env, ...parts)))
    .filter((p) => exists(p));
}
