/**
 * @fileoverview `node:child_process`, with `windowsHide: true` as the default.
 *
 * On Windows a console program spawned by a process that has no console (a
 * detached worker, a GUI host) opens a visible window unless the spawn passes
 * `windowsHide`. Import from here instead of `node:child_process`; the
 * `spawn:hidden:gate` holds that line. A caller that needs a visible window
 * passes `windowsHide: false`.
 *
 * Calls go through `cp.<name>` at call time, so a preload that patches
 * `child_process` (the `--help` probe) still intercepts them.
 *
 * @module scripts/lib/child-process
 */
import cp from 'node:child_process';
import { promisify } from 'node:util';

/**
 * Return `args` with `windowsHide` defaulted to true in the options slot,
 * whichever optional-argument shape the caller used.
 * @param {unknown[]} args arguments as passed to a child_process function
 * @returns {unknown[]}
 */
export function withHiddenWindow(args) {
  const out = [...args];
  const callback = typeof out.at(-1) === 'function' ? out.pop() : null;
  while (out.length > 1 && out.at(-1) == null) out.pop();
  const last = out.at(-1);
  const options = out.length > 1 && typeof last === 'object' && !Array.isArray(last) ? out.pop() : {};
  out.push({ ...options, windowsHide: options.windowsHide ?? true });
  if (callback) out.push(callback);
  return out;
}

const hidden = (name) => (...args) => cp[name](...withHiddenWindow(args));

/** `exec`/`execFile` carry a custom promisify shape (`{stdout, stderr}`); keep it. */
function hiddenWithPromise(name) {
  const fn = hidden(name);
  fn[promisify.custom] = (...args) => {
    // A test or preload may have replaced cp[name] with a plain function.
    const custom = cp[name][promisify.custom] ?? promisify(cp[name]);
    return custom(...withHiddenWindow(args));
  };
  return fn;
}

export const spawn = hidden('spawn');
export const spawnSync = hidden('spawnSync');
export const fork = hidden('fork');
export const execFileSync = hidden('execFileSync');
export const execSync = hidden('execSync');
export const execFile = hiddenWithPromise('execFile');
export const exec = hiddenWithPromise('exec');
