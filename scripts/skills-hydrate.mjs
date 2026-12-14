#!/usr/bin/env node
/**
 * @fileoverview Hydrate a linked git worktree with the synced tooling tree.
 *
 * **Why this exists.** Sixteen SKILL.md files carry a worktree-preflight marker
 * telling the reader to run `npm run skills:hydrate` first — the marker's
 * presence is enforced by `check-worktree-preflight.mjs`. That gate proved the
 * marker was THERE; nothing proved the command it names could RUN, and in this
 * repo it could not: no such npm script existed, so following the instruction
 * produced `npm error Missing script: "skills:hydrate"` (found 2026-08-14 while
 * running `/ship-checked` from a worktree). That is precisely the class the gate was
 * built to stop — *the instruction ships and the tool does not* — reappearing
 * one level up, in the remedy rather than the subject.
 *
 * **What it does.** `scripts/.claude-skills/` is gitignored in a consumer, and
 * `git worktree add` never populates ignored paths, so the tree is present in
 * the main checkout and absent in every linked worktree. This copies it across.
 * Contract and rationale: `docs/runbooks/consumer-adoption.md` §"Linked git
 * worktrees" → Remedy 1, whose behaviour this reproduces exactly:
 *
 *   - main checkout            → no-op that SAYS so (never re-syncs, so it can
 *                                never mask a stale bundle as a fresh one)
 *   - worktree, tooling absent → exit 1 naming the path, rather than leaving a
 *                                half-populated tree
 *   - worktree, tooling present→ copy, and say what was copied
 *
 * **The copy itself is `scripts/hydrate-bootstrap.mjs`'s, never this file's.** That
 * dependency-free bootstrap is what a consumer's package.json runs (the sync writes it,
 * tracked, to `.audit-loop/hydrate-bootstrap.mjs`), and it owns the link refusal, the
 * fail-closed stamp, prune and `--dry-run`. This CLI plans (for the doctor and the
 * source-repo case) and then SPAWNS that bootstrap, so the copy logic exists once.
 *
 * **The source repo is a fourth case.** The bootstrap is consumer-shaped: it exits 1
 * when `scripts/.claude-skills/` is missing. In
 * claude-engineering-skills the tooling is TRACKED at `scripts/` and that
 * directory correctly never exists — so the consumer script would fail here on
 * a repo that has nothing to hydrate and needs nothing hydrated. Detected the
 * same way every other source-repo gate in this bundle detects it
 * (`package.json.name`), and reported as a clean no-op.
 *
 * It copies, so it goes stale: re-run it in each worktree after a re-sync.
 *
 * Usage:
 *   node scripts/skills-hydrate.mjs                    # hydrate (or explain why not)
 *   node scripts/skills-hydrate.mjs --from <repo-path>  # hydrate from a named checkout
 *   node scripts/skills-hydrate.mjs --json             # machine-readable result
 *
 * `--from` (or `SKILLS_SOURCE`) exists because the git-derived source is
 * undefined in a plain clone: `actions/checkout` produces a checkout whose git
 * common dir is itself, so it resolves as its own main checkout and there is
 * nowhere to copy from. See the `no-tooling-here` branch below — in CI the
 * right answer is usually to INSTALL the bundle rather than to hydrate, and the
 * message names that command in the reader's OWN package-manager dialect
 * (`displayDlx`), never a hardcoded `npx` a corepack-managed pnpm image may
 * not have.
 *
 * Exit codes:
 *   0  hydrated, a dry run, or a legitimate no-op (main checkout / source repo)
 *   1  refused: no tooling or no valid bundle stamp in the source, a link, a busy
 *      source, or the bootstrap is missing from this installation
 *   2  usage error
 *
 * @module scripts/skills-hydrate
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from './lib/child-process.mjs';

import { assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { detectPackageManager, displayDlx } from './lib/package-manager.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import { probeEolHazard, EOL_FIX } from './lib/eol-hazard.mjs';
import { LAYOUT_CONSTANTS } from './lib/sync-path-map.mjs';

const KNOWN_FLAGS = ['--json', '--from', '--dry-run'];
/**
 * Env fallback for `--from`, so a CI step can set the source once rather than
 * threading a flag through every invocation.
 */
export const SOURCE_ENV_VAR = 'SKILLS_SOURCE';
/** The one directory this hydrates — the synced consumer tooling tree. */
export const SYNCED_TOOLING_DIR = 'scripts/.claude-skills';
/**
 * The tooling tree's STAMP, and the second thing hydration must carry.
 *
 * `scripts/.sync-manifest.json` is a SIBLING of the tooling directory,
 * gitignored by the same rule that makes hydration necessary in the first
 * place — so a hydrator that thinks in terms of "the tooling tree" copies the
 * code and leaves the provenance behind. Every hydrated worktree then ran with
 * `readBundleStamp` returning null: upstream reports filed as
 * "version unknown (no-stamp)", `lib/doctor/probes.mjs` unable to run its
 * orphan or staleness probe, and `check-audit-tool-version` /
 * `npm-script-enumerator` / `remove-legacy-synced` blind with it. Reported by
 * a consumer 2026-09-07 (upstream 5bc7ff30) whose own hand-rolled hydrator had
 * made the identical omission independently — the split is easy to miss, not
 * something one consumer got wrong.
 *
 * Deliberately a local literal rather than an import of
 * `lib/sync-manifest.mjs`'s `MANIFEST_RELATIVE_PATH`: this script must run in a
 * freshly-added worktree, which is exactly the tree that may not have
 * `node_modules` yet, and that module pulls in `zod`. Hydration crashing on a
 * missing dependency would break the one command that has to work first.
 * Agreement is enforced instead by `tests/skills-hydrate.test.mjs`, which
 * imports both and compares them — N copies stay legal, disagreement does not.
 */
export const SYNCED_MANIFEST_PATH = 'scripts/.sync-manifest.json';
/** This bundle's own package name; here the tooling is tracked, not synced. */
const SOURCE_REPO_NAME = 'claude-engineering-skills';
/** The argv `displayDlx` renders, and the npm-dialect fallback for a pure caller. */
export const INSTALL_ARGV = Object.freeze(['github:Lbstrydom/claude-engineering-skills', '.']);
export const DEFAULT_INSTALL_COMMAND = `npx ${INSTALL_ARGV.join(' ')}`;

/**
 * Is `<main>/.git` the common dir itself, or a `gitdir:` file pointing at it? A parent that merely
 * holds SOME `.git` may be an unrelated checkout (plan audit R2 H1). Same rule as the bootstrap's.
 * @param {string} main
 * @param {string} common
 * @returns {boolean}
 */
export function dotGitIsCommonDir(main, common) {
  const dotgit = path.join(main, '.git');
  const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);
  try {
    const st = fs.statSync(dotgit); // follows a symlinked .git; realpath below compares the target
    let target = dotgit;
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
      if (!m) return false;
      target = path.resolve(main, m[1]);
    } else if (!st.isDirectory()) return false;
    return same(fs.realpathSync(target), fs.realpathSync(common));
  } catch { return false; }
}

/**
 * Resolve the main working tree from the git COMMON dir. In a linked worktree
 * `--git-dir` points at `.git/worktrees/<name>` while `--git-common-dir` points
 * at the main `.git`, so its parent is the main checkout.
 *
 * The common dir's parent is the main checkout only when it holds that `.git`:
 * with `git init --separate-git-dir` or a bare repo it does not, and git itself
 * cannot name the main checkout from a linked worktree (`git worktree list`
 * reports the git dir). Then this answers null — "cannot say" — and the caller
 * asks for `--from`, exactly as the bootstrap does, rather than guessing.
 *
 * @param {(cmd: string, args: string[]) => string} run
 * @param {(main: string, common: string) => boolean} [isCommonDirOf] injected for tests
 * @returns {string|null} absolute path, or null when git cannot answer
 */
export function resolveMainWorktree(run, isCommonDirOf = dotGitIsCommonDir) {
  try {
    const common = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
    // `path.resolve` canonicalises separators: git answers with forward slashes
    // on Windows while `path.resolve` elsewhere yields backslashes, and an
    // un-normalised return would hand callers two spellings of one directory.
    const main = common ? path.resolve(path.dirname(common)) : null;
    return main && isCommonDirOf(main, common) ? main : null;
  } catch {
    return null;
  }
}

/**
 * PURE decision function — what should hydration do, given the facts? Split out
 * so every branch is unit-testable without a real worktree, a real git, or a
 * real filesystem copy.
 *
 * @param {object} facts
 * @param {string} facts.cwd - the tree we are being run in
 * @param {string|null} facts.mainWorktree - resolved main checkout, or null
 * @param {string|null} facts.packageName - `package.json.name` of the cwd repo
 * @param {boolean} facts.sourceExists - does the tooling tree exist in main?
 * @param {boolean} [facts.manifestExists] - does the sync manifest exist in main?
 * @returns {{action:'copy'|'noop'|'fail', code:string, message:string, from?:string, to?:string,
 *   items?: Array<{rel:string, from:string, to:string, present:boolean, recursive:boolean}>}}
 */
export function planHydration({
  cwd, mainWorktree, packageName, sourceExists, manifestExists = false,
  explicitSource = null, installCommand = null,
}) {
  // The remedy must be spelled in the reader's OWN package manager. It was
  // hardcoded to `npx`, and the consumer it was written for runs pnpm (audit
  // R1 H3, 2026-09-04). Injected rather than probed so this function stays
  // pure and every branch remains testable without a real repo.
  const install = installCommand ?? DEFAULT_INSTALL_COMMAND;
  if (packageName === SOURCE_REPO_NAME) {
    return {
      action: 'noop',
      code: 'source-repo',
      message: `[hydrate] ${SOURCE_REPO_NAME}: tooling is tracked at scripts/ — nothing to hydrate`,
    };
  }
  // An explicit source overrides git entirely — it is the answer to "hydrate
  // somewhere git cannot infer a source from", which is every plain clone.
  const base = explicitSource ?? mainWorktree;
  if (!base) {
    return {
      action: 'fail',
      code: 'no-git',
      message: `[hydrate] could not resolve the main worktree (is this a git repo?) - pass --from <path> or set ${SOURCE_ENV_VAR} to name the tooling source explicitly`,
    };
  }
  const dest = path.resolve(cwd, SYNCED_TOOLING_DIR);
  // `--from` names the REPO holding the tooling, the same shape as the resolved
  // main worktree, so the tooling subdirectory is appended either way.
  const src = path.resolve(base, SYNCED_TOOLING_DIR);
  if (src === dest) {
    // A plain clone — which is exactly what `actions/checkout` produces — has
    // its git common dir INSIDE itself, so it resolves as its own main
    // checkout. When the tooling is present that is a true no-op. When it is
    // absent, "nothing to do" is a false green: the caller asked to be
    // hydrated, is not, and the next `arch:*` step dies on a bare
    // MODULE_NOT_FOUND with nothing connecting it to this command. Reported by
    // a consumer 2026-09-04, who could only make CI run by welding the job to a
    // runner-local checkout.
    if (!sourceExists) {
      return {
        action: 'fail',
        code: 'no-tooling-here',
        message: `[hydrate] nothing to hydrate FROM: ${src} does not exist, and this tree is its own main checkout `
          + '(a plain clone, e.g. actions/checkout). `skills:hydrate` copies tooling BETWEEN worktrees of one '
          + 'checkout; it cannot fetch it. In CI, install the bundle instead: '
          + `\`${install}\` — or point this at a checkout that has it with `
          + `--from <path> / ${SOURCE_ENV_VAR}.`,
        from: src,
        to: dest,
      };
    }
    // The tree every worktree copies FROM must carry its stamp (the bootstrap validates it too).
    if (!manifestExists) {
      const stampAt = path.resolve(base, SYNCED_MANIFEST_PATH);
      return {
        action: 'fail',
        code: 'no-stamp',
        message: `[hydrate] no bundle stamp at ${stampAt} - re-sync the main checkout first; `
          + 'refusing to hydrate a tree that cannot say which upstream commit it came from',
        from: src,
        to: dest,
      };
    }
    return {
      action: 'noop',
      code: 'main-checkout',
      message: '[hydrate] main checkout - nothing to do',
    };
  }
  if (!sourceExists) {
    return {
      action: 'fail',
      code: 'no-tooling-in-main',
      message: `[hydrate] no tooling at ${src} - re-sync the main checkout first`,
      from: src,
      to: dest,
    };
  }
  // FAIL CLOSED on a missing stamp (2026-11-28). It used to copy the tree and warn, exit 0;
  // two consumers' worktree sessions then ran on tooling that could not say which upstream
  // commit it came from. The bootstrap refuses with this same message.
  const stampFrom = path.resolve(base, SYNCED_MANIFEST_PATH);
  if (!manifestExists) {
    return {
      action: 'fail',
      code: 'no-stamp',
      message: `[hydrate] no bundle stamp at ${stampFrom} - re-sync the main checkout first; `
        + 'refusing to hydrate a tree that cannot say which upstream commit it came from',
      from: src,
      to: dest,
    };
  }
  // Two items, not one. `from`/`to` stay pointed at the tooling tree for every
  // existing caller; `items` is what the copier and the reporter iterate, so a
  // third asset later is one array entry rather than a second code path.
  const items = [
    { rel: SYNCED_TOOLING_DIR, from: src, to: dest, present: true, recursive: true },
    {
      rel: SYNCED_MANIFEST_PATH,
      from: stampFrom,
      to: path.resolve(cwd, SYNCED_MANIFEST_PATH),
      present: manifestExists,
      recursive: false,
    },
  ];
  const message = `[hydrate] will copy ${items.length} items from ${base}: ${items.map((i) => i.rel).join(', ')}`;
  return { action: 'copy', code: 'hydrated', message, from: src, to: dest, items };
}

/**
 * Does the stamp at `file` carry what the bootstrap requires: `generatedAt`, `repo`, `branch`, a hex
 * `commitSha` and a non-empty `files` map? The planner's (and the doctor's) reading of "the stamp
 * exists": a stamp the bootstrap refuses is not a stamp here either. Per-entry checks stay the bootstrap's.
 * @param {string} file
 * @returns {boolean}
 */
export function stampNamesCommit(file) {
  try {
    const stamp = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const filled = (v) => typeof v === 'string' && v.length > 0;
    const files = stamp?.files;
    return ['generatedAt', 'repo', 'branch'].every((k) => filled(stamp?.[k]))
      && typeof stamp.commitSha === 'string' && /^[0-9a-f]{7,64}$/i.test(stamp.commitSha)
      && typeof files === 'object' && files !== null && !Array.isArray(files) && Object.keys(files).length > 0;
  } catch { return false; }
}

/**
 * Where the bootstrap lives for THIS installation, never under the data source: `--from`
 * names the tooling to copy, not the program that copies it (plan audit R1 H4). In a
 * consumer this file runs from `<root>/scripts/.claude-skills/`, and the sync wrote the
 * bootstrap, tracked, to `<root>/.audit-loop/`; here in the source repo it is a sibling.
 *
 * @param {string} [selfDir] the directory this module runs from
 * @returns {string} absolute path (may not exist; the caller reports that)
 */
export function resolveBootstrapPath(selfDir = import.meta.dirname) {
  const toolingTail = path.normalize(LAYOUT_CONSTANTS.CONSUMER_TOOLING_DIR);
  const norm = path.normalize(selfDir).replace(/[\\/]+$/, '');
  if (norm.toLowerCase().endsWith(path.sep + toolingTail.toLowerCase())) {
    const root = norm.slice(0, norm.length - toolingTail.length);
    return path.join(root, LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST);
  }
  return path.join(norm, path.basename(LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC));
}

/**
 * Run the bootstrap for a copy plan and return the exit code this CLI takes. On success or a
 * refusal the bootstrap itself prints the result (one JSON object under `--json`); when it cannot
 * be started, is missing, or dies on a signal, THIS function prints the one structured failure, so
 * `--json` never ends with nothing on stdout.
 *
 * @param {{bootstrap: string, base: string, cwd: string, asJson: boolean, dryRun?: boolean,
 *   spawn?: typeof spawnSync, out?: {write: (s: string) => void}, err?: {write: (s: string) => void}}} args
 * @returns {number}
 */
export function runBootstrap({ bootstrap, base, cwd, asJson, dryRun = false, spawn = spawnSync,
  out = process.stdout, err = process.stderr }) {
  const fail = (code, message) => {
    if (asJson) out.write(`${JSON.stringify({ ok: false, code, message, path: bootstrap })}\n`);
    err.write(`${message}\n`);
    return 1;
  };
  if (!fs.existsSync(bootstrap)) {
    return fail('no-bootstrap', `[hydrate] the hydrate bootstrap is missing from this installation: ${bootstrap} - re-sync, then commit it`);
  }
  const args = [bootstrap, '--from', base, ...(asJson ? ['--json'] : []), ...(dryRun ? ['--dry-run'] : [])];
  const r = spawn(process.execPath, args, { cwd, stdio: 'inherit' });
  if (r.error) return fail('bootstrap-failed', `[hydrate] the bootstrap could not start: ${r.error.message}`);
  if (r.signal) return fail('bootstrap-failed', `[hydrate] the bootstrap was killed by ${r.signal} before it finished`);
  return r.status ?? 1;
}

/**
 * The explicitly-named tooling source, if any. Flag beats env; both are
 * resolved to an absolute path so the plan's `from`/`to` are comparable.
 *
 * @param {string[]} argv
 * @param {Record<string, string|undefined>} env
 * @param {string} cwd
 * @returns {string|null}
 */
export function resolveExplicitSource(argv, env, cwd) {
  // Stop at the POSIX `--` terminator (audit R5 M6): everything after it is
  // positional by convention, and a hand-rolled scanner that keeps reading
  // finds a `--from` the shell's own conventions say is not a flag.
  const end = argv.indexOf('--');
  const flags = end === -1 ? argv : argv.slice(0, end);

  const eq = flags.find((a) => typeof a === 'string' && a.startsWith('--from='));
  if (eq) {
    const v = eq.slice('--from='.length);
    // A PRESENT but empty/invalid value is an error, not an absence (audit
    // R5 M2). Falling back to SKILLS_SOURCE here would hydrate from a
    // different place than the operator just named — silently doing something
    // other than what was asked, which is the same reason `--out` on
    // arch:drift refuses a flag-shaped value rather than consuming it.
    if (!v) throw new ArgvError('skills-hydrate: --from requires a non-empty path value');
    return path.resolve(cwd, v);
  }
  const i = flags.indexOf('--from');
  if (i !== -1) {
    const value = flags[i + 1];
    if (typeof value !== 'string' || value.length === 0 || value.startsWith('--')) {
      throw new ArgvError('skills-hydrate: --from requires a non-empty path value '
        + `(got ${JSON.stringify(value ?? null)})`);
    }
    return path.resolve(cwd, value);
  }
  const fromEnv = env?.[SOURCE_ENV_VAR];
  return fromEnv ? path.resolve(cwd, fromEnv) : null;
}

function readPackageName(cwd) {
  try {
    return JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'), 'utf-8')).name ?? null;
  } catch {
    return null;
  }
}

/**
 * The stderr notes a hydration run prints after its result line.
 * @param {{action: string}} plan
 * @param {{measured: boolean, hazard: boolean, reason: string|null}} eol
 * @param {{keysNoted?: boolean}} [opts] keysNoted: the bootstrap already printed the keys note
 * @returns {string[]}
 */
export function hydrationNotes(plan, eol, { keysNoted = false } = {}) {
  const notes = [];
  if (eol?.hazard) notes.push(`[hydrate] WARN line endings: ${eol.reason}. Fix: ${EOL_FIX}`);
  if (plan?.action === 'copy' && !keysNoted) {
    notes.push('[hydrate] keys are not copied: put them in ~/.audit-loop.env (per-user; every worktree reads it). '
      + 'Run node scripts/check-setup.mjs and read its `audit route:` line before any spend.');
  }
  return notes;
}

function main() {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }
  try {
    assertKnownFlags(process.argv, KNOWN_FLAGS, { cli: 'skills-hydrate' });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exit(2); }
    throw err;
  }
  const asJson = process.argv.includes('--json');
  const cwd = process.cwd();
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', cwd });
  let explicitSource;
  try {
    explicitSource = resolveExplicitSource(process.argv, process.env, cwd);
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); process.exit(2); }
    throw err;
  }
  const mainWorktree = resolveMainWorktree(run);
  const base = explicitSource ?? mainWorktree;
  const src = base ? path.resolve(base, SYNCED_TOOLING_DIR) : null;

  const manifestSrc = base ? path.resolve(base, SYNCED_MANIFEST_PATH) : null;

  const plan = planHydration({
    cwd,
    mainWorktree,
    packageName: readPackageName(cwd),
    sourceExists: src ? fs.existsSync(src) : false,
    manifestExists: manifestSrc ? stampNamesCommit(manifestSrc) : false,
    explicitSource,
    // Resolved HERE, not inside the pure planner: detection reads the
    // filesystem, and a two-lockfile repo is deliberately left ambiguous by
    // `detectPackageManager` rather than guessed.
    installCommand: displayDlx(detectPackageManager(cwd), [...INSTALL_ARGV]),
  });

  // The copy is the bootstrap's (one implementation): link refusal, stamp validation,
  // prune, --dry-run, per-item counts. Its exit code is this run's.
  let childStatus = null;
  if (plan.action === 'copy') {
    childStatus = runBootstrap({ bootstrap: resolveBootstrapPath(), base, cwd, asJson, dryRun: process.argv.includes('--dry-run') });
  }
  // A fresh worktree is where these two bite, and neither is a copy problem:
  // the CRLF pair rewrites committed LF (byte-identity tests fail), and the keys
  // are never copied (no audit route) — see lib/eol-hazard.mjs and
  // lib/install/audit-readiness.mjs. Warn-only; never touches a .env.
  const eol = probeEolHazard(cwd);
  // The bootstrap already printed the keys note on a delegated copy.
  const notes = hydrationNotes(plan, eol, { keysNoted: childStatus !== null });
  for (const n of notes) process.stderr.write(`${n}
`);
  if (childStatus !== null) { process.exitCode = childStatus; return; }
  if (asJson) {
    console.log(JSON.stringify({ ok: plan.action !== 'fail', ...plan, eol }));
  } else {
    (plan.action === 'fail' ? process.stderr : process.stdout).write(`${plan.message}\n`);
  }
  process.exit(plan.action === 'fail' ? 1 : 0);
}

if (isInvokedAsScript(import.meta.url)) {
  main();
}
