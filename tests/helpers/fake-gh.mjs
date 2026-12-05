/**
 * @fileoverview A fake `gh` for CLI e2e tests, with NO product config surface: the product spawns `gh` by name, so the fake is
 * found on PATH.
 *
 * The fake IS the node binary, hard-linked (copied if linking fails) as `<dir>/bin/gh[.exe]`, plus a `NODE_OPTIONS` preload that
 * acts only when the running executable is named `gh`: it answers from a JSON file and exits. Every other node process in the
 * test (the sync CLI itself, anything it spawns) loads the preload and ignores it.
 *
 * The answer is written with `fs.writeSync`: a piped `process.stdout` is asynchronous on Windows, and `process.exit()` right after
 * a `process.stdout.write` drops it (AGENTS.md, "An exit that stdout can reach must drain first").
 *
 * Fixture shape: `{ head, open, api }` (each a JSON value or "fail") — `head` answers `gh pr list --head …`, `open` answers
 * `gh pr list --state open …`, `api` answers `gh api repos/<slug>/commits/HEAD` ({sha}); anything else exits 1. Every call is appended to `calls.jsonl`.
 */
import fs from 'node:fs';
import path from 'node:path';

const PRELOAD = `'use strict';
const fs = require('fs');
const path = require('path');
if (/^gh(\\.exe)?$/i.test(path.basename(process.execPath))) {
  // node resolved the first argument as a script path; only its basename is the gh subcommand.
  const args = process.argv.slice(1).map((a, i) => (i === 0 ? path.basename(a) : a));
  const dir = path.dirname(path.dirname(process.execPath));
  fs.appendFileSync(path.join(dir, 'calls.jsonl'), JSON.stringify(args) + '\\n');
  const fx = JSON.parse(fs.readFileSync(path.join(dir, 'fixture.json'), 'utf-8'));
  const key = args[0] === 'api' ? 'api' : args[0] === 'pr' && args[1] === 'list' ? (args.includes('--head') ? 'head' : 'open') : null;
  const ans = key ? fx[key] : 'fail';
  if (ans === 'fail' || ans === undefined) { fs.writeSync(2, 'fake gh: error connecting to api.github.com\\n'); process.exit(1); }
  fs.writeSync(1, JSON.stringify(ans) + '\\n');
  process.exit(0);
}
`;

/**
 * @param {string} dir — an empty directory the fake lives in (a name containing a space exercises the NODE_OPTIONS quoting)
 * @returns {{env: Record<string, string>, setFixture: (fx: object) => void, calls: () => string[][]}}
 */
export function createFakeGh(dir) {
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const exe = path.join(bin, process.platform === 'win32' ? 'gh.exe' : 'gh');
  try { fs.linkSync(process.execPath, exe); } catch { fs.copyFileSync(process.execPath, exe); fs.chmodSync(exe, 0o755); }
  const preload = path.join(dir, 'fake-gh-preload.cjs');
  fs.writeFileSync(preload, PRELOAD);
  const setFixture = (fx) => fs.writeFileSync(path.join(dir, 'fixture.json'), JSON.stringify(fx));
  setFixture({ head: 'fail', open: 'fail', api: 'fail' });
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return {
    // Any inherited NODE_OPTIONS is replaced on purpose: the child's options are this preload and nothing else. Quoted for a path
    // with spaces, and with forward slashes: NODE_OPTIONS treats `\` inside quotes as an escape, so a Windows path loses every
    // separator (measured 2026-12-05: `C:UsersUser...`). Node accepts `/` on Windows.
    env: { [pathKey]: `${bin}${path.delimiter}${process.env[pathKey] ?? ''}`, NODE_OPTIONS: `--require "${preload.replace(/\\/g, '/')}"` },
    setFixture,
    calls: () => {
      const f = path.join(dir, 'calls.jsonl');
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf-8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    },
  };
}
