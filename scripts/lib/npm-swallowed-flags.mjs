/**
 * @fileoverview Refuse a run whose flags npm kept for itself.
 *
 * Without the `--`, `npm run sync` given `--target=wine` sets `npm_config_target` and hands the
 * script NO flag, so a command that writes into other repos sees "no selector"
 * and writes into every consumer. No argv check can see it: the only trace is in
 * the environment. `check-npm-run-args.mjs` guards the DOCUMENTED form of the
 * same mistake; this guards the typed one.
 *
 * Measured with npm 11.7.0 (2026-12-17): `--x=v` → `npm_config_x=v`; `--x v` →
 * `npm_config_x=true` with `v` left as a positional; `--x=` → empty;
 * `--no-x` → `npm_config_x=""`. `--x=false` leaves no trace.
 *
 * @module scripts/lib/npm-swallowed-flags
 */

import fs from 'node:fs';
import path from 'node:path';
import { ArgvError } from './cli-io.mjs';

const envKey = (name) => `npm_config_${name.replaceAll('-', '_')}`;

/**
 * Is `npm_config_<name>=<value>` what an npmrc file says, rather than something
 * typed? Only an identical value counts. `${VAR}` references are not expanded,
 * so such a line never excuses anything.
 */
function fromNpmrc(env, name, value) {
  const files = [
    env.npm_config_userconfig,
    env.npm_config_globalconfig,
    env.npm_config_local_prefix && path.join(env.npm_config_local_prefix, '.npmrc'),
  ];
  return files.filter(Boolean).some((file) => {
    let text;
    try { text = fs.readFileSync(file, 'utf-8'); } catch { return false; } // unreadable proves nothing: refuse
    return text.split(/\r?\n/).some((line) => {
      const m = /^\s*([^#;=\s][^=]*?)\s*(?:=\s*(.*?))?\s*$/.exec(line);
      return m !== null && m[1] === name && (m[2] ?? 'true').replace(/^(["'])(.*)\1$/, '$2') === value;
    });
  });
}

/**
 * The script's own flags that npm consumed. PURE apart from reading npmrc files.
 *
 * @param {readonly string[]} knownFlags  the CLI's own flag list
 * @param {{env: Record<string, string|undefined>, argv: readonly string[]}} ctx  `argv` is the full process argv
 * @returns {{flag: string, key: string, value: string}[]}
 */
export function findSwallowedNpmFlags(knownFlags, { env, argv }) {
  // Without a lifecycle event nothing went through `npm run`, and an exported npm_config_* means nothing here.
  if (!env.npm_lifecycle_event) return [];
  const args = argv.slice(2);
  const stop = args.indexOf('--');
  const received = new Set((stop === -1 ? args : args.slice(0, stop)).map((a) => a.split('=')[0]));
  const known = new Set(knownFlags);
  const hits = [];
  for (const flag of knownFlags) {
    if (!flag.startsWith('--') || received.has(flag)) continue;
    const name = flag.slice(2);
    // `--no-x` reaches npm as the negation of `x`, so it lands under `x`.
    const names = name.startsWith('no-') ? [name, name.slice(3)] : [name];
    for (const n of names) {
      const key = envKey(n);
      const value = env[key];
      if (value === undefined) continue;
      // `x` and `no-x` share a key: empty means the negation, anything else the positive flag.
      if (n !== name && known.has(`--${n}`) && value !== '') continue;
      if (n === name && value === '' && known.has(`--no-${n}`)) continue;
      // `dry-run` is never excused: whoever set it asked for no writes.
      if (n !== 'dry-run' && fromNpmrc(env, n.replaceAll('_', '-'), value)) continue;
      hits.push({ flag, key, value });
      break;
    }
  }
  return hits;
}

/**
 * One argument of a command someone will paste. Nothing a shell would expand is
 * ever printed: bash and PowerShell escape differently, so a value outside the
 * safe set is left for the operator to retype.
 */
function shellWord(v) {
  if (/^[\w./:-]+$/.test(v)) return v;
  return /^[\w./\\: @-]*[\w./: @-]$/.test(v) ? `"${v}"` : 'VALUE';
}

/**
 * The whole command again with `--`: what the script DID receive plus what npm
 * kept. Dropping the former would turn a forwarded `--dry-run` into a real run.
 * Values are two words, the one form every sync CLI reads.
 */
function correctedArgs(hits, { valueFlags, argv }) {
  const args = argv.slice(2);
  const stop = args.indexOf('--');
  const received = stop === -1 ? args : args.slice(0, stop);
  const loose = received.filter((a, i) => !a.startsWith('-') && !valueFlags.includes(received[i - 1]));
  // In the two-word form npm keeps the flag and passes the value on alone; pair them only when that is unambiguous.
  const bare = hits.filter((h) => valueFlags.includes(h.flag) && (h.value === 'true' || h.value === ''));
  const paired = bare.length === 1 && loose.length === 1;
  const words = received
    .filter((a) => !(bare.length > 0 && loose.includes(a)))
    .flatMap((a) => {
      if (!a.startsWith('-')) return [shellWord(a)];
      const eq = a.indexOf('=');
      const name = eq === -1 ? a : a.slice(0, eq);
      const flag = /^--?[\w-]+$/.test(name) ? name : 'VALUE';
      return eq === -1 ? [flag] : [flag, shellWord(a.slice(eq + 1))];
    });
  for (const h of hits) {
    words.push(h.flag);
    if (!valueFlags.includes(h.flag)) continue;
    if (!bare.includes(h)) words.push(shellWord(h.value));
    else words.push(paired ? shellWord(loose[0]) : 'VALUE');
  }
  return words.join(' ');
}

/**
 * Call BEFORE any write.
 *
 * @param {readonly string[]} knownFlags
 * @param {{cli: string, valueFlags?: readonly string[], npmScript?: string, env?: Record<string, string|undefined>, argv?: readonly string[]}} opts
 *   `npmScript` names the alias to suggest when several npm scripts run this CLI with arguments of their own.
 * @throws {ArgvError} naming the swallowed flags and the command that works
 */
export function assertNoSwallowedNpmFlags(knownFlags, { cli, valueFlags = [], npmScript, env = process.env, argv = process.argv }) {
  const hits = findSwallowedNpmFlags(knownFlags, { env, argv });
  if (hits.length === 0) return;
  throw new ArgvError(
    `${cli}: npm took ${hits.map((h) => h.flag).join(', ')} as its own setting, so this script never received it. `
    + 'Refusing to run: nothing was written.\n'
    + `  Put it after "--":\n    npm run ${npmScript ?? env.npm_lifecycle_event} -- ${correctedArgs(hits, { valueFlags, argv })}\n`
    + `  Not typed on the command line? Then ${hits.map((h) => h.key).join(', ')} is set in your environment or npm config; `
    + 'unset it, or run the script with node directly.',
  );
}
