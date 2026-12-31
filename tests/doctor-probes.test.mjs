/**
 * @fileoverview The doctor's probe registry — schema validation, the outcome
 * enum, and fixture-tree probe behaviour (consumer-friction-doctor plan).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { REGISTRY, probeIds, validateRegistry, runProbe } from '../scripts/lib/doctor/registry.mjs';
import { PROBE_STATUSES } from '../scripts/lib/doctor/report.mjs';
import { resolveBundleGithubSpec } from '../scripts/lib/doctor/probes.mjs';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trim();
}

function makeCtx(subjectRoot) {
  return {
    bundleRoot: process.cwd(),
    subjectRoot,
    exec: (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', cwd: subjectRoot, ...opts }),
    fs,
    cloud: false,
  };
}

// ── Registry schema (Tier 1 — no repo needed) ───────────────────────────────

describe('doctor registry schema', () => {
  it('every probe has a non-empty id, title, fix, a valid class, and a function run', () => {
    const { ok, problems } = validateRegistry();
    assert.equal(ok, true, problems.join('\n'));
  });

  it('probeIds() has no duplicates', () => {
    const ids = probeIds();
    assert.equal(ids.length, new Set(ids).size);
  });

  it('is non-empty (sandbox-honesty: never green having checked nothing)', () => {
    assert.ok(REGISTRY.length > 5);
  });

  it('every probe is one of class repo|machine', () => {
    for (const p of REGISTRY) assert.ok(['repo', 'machine'].includes(p.class), p.id);
  });
});

// ── runProbe's outcome normalisation (Tier 1) ───────────────────────────────

describe('runProbe', () => {
  it('a fix the probe worked out from its finding wins; an empty one falls back to the static fix', async () => {
    const probe = (fix) => ({ id: 'x/fix', title: 't', class: 'repo', fix: 'static', run: () => ({ status: 'warn', detail: 'd', fix }) });
    assert.equal((await runProbe(probe('from the finding'), {})).fix, 'from the finding');
    for (const none of ['', '  ', undefined, 7]) assert.equal((await runProbe(probe(none), {})).fix, 'static');
  });

  it('catches a throwing probe body and reports status:error, never crashing', async () => {
    const probe = { id: 'x/throws', title: 't', class: 'repo', fix: 'f', run: () => { throw new Error('boom'); } };
    const r = await runProbe(probe, {});
    assert.equal(r.status, 'error');
    assert.match(r.detail, /boom/);
  });

  it('never throws even when the thrown value\'s OWN .message getter throws (closes round-5 audit M7)', async () => {
    const pathological = { get message() { throw new Error('getter boom'); } };
    const probe = { id: 'x/pathological', title: 't', class: 'repo', fix: 'f', run: () => { throw pathological; } };
    const r = await runProbe(probe, {}); // must not itself throw
    assert.equal(r.status, 'error');
    assert.match(r.detail, /could not be described/);
  });

  it('coerces an invalid returned status to error rather than trusting the probe', async () => {
    const probe = { id: 'x/bad-status', title: 't', class: 'repo', fix: 'f', run: () => ({ status: 'nonsense' }) };
    const r = await runProbe(probe, {});
    assert.equal(r.status, 'error');
  });

  it('accepts every value in the canonical PROBE_STATUSES enum', async () => {
    for (const status of PROBE_STATUSES) {
      const probe = { id: `x/${status}`, title: 't', class: 'repo', fix: 'f', run: () => ({ status, detail: 'd' }) };
      const r = await runProbe(probe, {});
      assert.equal(r.status, status);
    }
  });

  it('supports an async probe body', async () => {
    const probe = { id: 'x/async', title: 't', class: 'machine', fix: 'f', run: async () => ({ status: 'pass', detail: '' }) };
    const r = await runProbe(probe, {});
    assert.equal(r.status, 'pass');
  });
});

// ── Fixture-tree probe behaviour (Tier 2) ───────────────────────────────────

describe('hydration probes against fixture trees', () => {
  let mainRepo, worktreeDir;

  before(() => {
    mainRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-hydration-main-'));
    git(mainRepo, ['init', '-q']);
    git(mainRepo, ['config', 'user.email', 'a@b.c']);
    git(mainRepo, ['config', 'user.name', 'a']);
    fs.writeFileSync(path.join(mainRepo, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: {} }));
    git(mainRepo, ['add', '.']);
    git(mainRepo, ['commit', '-q', '-m', 'init']);
    fs.mkdirSync(path.join(mainRepo, 'scripts', '.claude-skills'), { recursive: true });
    fs.writeFileSync(path.join(mainRepo, 'scripts', '.claude-skills', 'stub.mjs'), '// stub');
    // The bundle stamp a sync leaves beside the tree: without it the plan is a fail-closed `no-stamp`, not a copy.
    fs.writeFileSync(path.join(mainRepo, 'scripts', '.sync-manifest.json'), JSON.stringify({ generatedAt: '2026-12-13T00:00:00.000Z', repo: 'o/r', branch: 'main', commitSha: 'a'.repeat(40), files: { x: 'y' } }));

    worktreeDir = path.join(mainRepo, '..', 'doctor-hydration-worktree-' + path.basename(mainRepo));
    git(mainRepo, ['worktree', 'add', worktreeDir, '-b', 'wt-branch']);
  });

  after(() => {
    try { git(mainRepo, ['worktree', 'remove', '--force', worktreeDir]); } catch { /* best-effort */ }
    fs.rmSync(mainRepo, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    fs.rmSync(worktreeDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('main checkout: hydration/tooling-absent passes', async () => {
    const probe = REGISTRY.find((p) => p.id === 'hydration/tooling-absent');
    const r = await runProbe(probe, makeCtx(mainRepo));
    assert.equal(r.status, 'pass');
  });

  it('linked worktree with tooling absent: hydration/tooling-absent fails', async () => {
    const probe = REGISTRY.find((p) => p.id === 'hydration/tooling-absent');
    const r = await runProbe(probe, makeCtx(worktreeDir));
    assert.equal(r.status, 'fail');
  });

  it('a CORRUPT package.json FAILS (--gate reads unknown as a pass) with a clear reason, not silently as "no package name" (closes round-5 audit M12)', async () => {
    const saved = fs.readFileSync(path.join(mainRepo, 'package.json'), 'utf-8');
    try {
      fs.writeFileSync(path.join(mainRepo, 'package.json'), '{ not valid json');
      const probe = REGISTRY.find((p) => p.id === 'hydration/tooling-absent');
      const r = await runProbe(probe, makeCtx(mainRepo));
      assert.equal(r.status, 'fail');
      assert.match(r.detail, /not valid JSON/);
    } finally {
      fs.writeFileSync(path.join(mainRepo, 'package.json'), saved);
    }
  });

  it('consumer with no skills:hydrate script: hydration/remedy-missing fails', async () => {
    const probe = REGISTRY.find((p) => p.id === 'hydration/remedy-missing');
    const r = await runProbe(probe, makeCtx(mainRepo));
    assert.equal(r.status, 'fail');
    assert.match(r.detail, /skills:hydrate/);
  });

  it('consumer WITH skills:hydrate defined: hydration/remedy-missing passes', async () => {
    fs.writeFileSync(
      path.join(mainRepo, 'package.json'),
      JSON.stringify({ name: 'some-consumer', scripts: { 'skills:hydrate': 'node -e "1"' } }),
    );
    const probe = REGISTRY.find((p) => p.id === 'hydration/remedy-missing');
    const r = await runProbe(probe, makeCtx(mainRepo));
    assert.equal(r.status, 'pass');
  });

  it('a STAMPLESS skills:hydrate (copies the tooling, never the stamp) fails with the reason', async () => {
    const { PRE_STAMP_HYDRATE_RECIPE: preStamp } = await import('./helpers/pre-stamp-hydrate-recipe.mjs');
    fs.writeFileSync(path.join(mainRepo, 'package.json'), JSON.stringify({ name: 'some-consumer', scripts: { 'skills:hydrate': preStamp } }));
    const probe = REGISTRY.find((p) => p.id === 'hydration/remedy-missing');
    const r = await runProbe(probe, makeCtx(mainRepo));
    assert.equal(r.status, 'fail');
    assert.match(r.detail, /never scripts\/\.sync-manifest\.json/);
  });
});

describe('a repo with no package.json (a Python project) is judged by the bootstrap file, not by an npm script', () => {
  const BOOTSTRAP = '.audit-loop/hydrate-bootstrap.mjs';
  let repo;
  const probe = (id) => REGISTRY.find((p) => p.id === id);
  before(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-python-'));
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.email', 'a@b.c']);
    git(repo, ['config', 'user.name', 'a']);
    fs.writeFileSync(path.join(repo, 'pyproject.toml'), '[project]\nname = "x"\n');
    git(repo, ['add', 'pyproject.toml']);
    git(repo, ['commit', '-q', '-m', 'init']);
  });
  after(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  it('missing fails, uncommitted fails, committed is not applicable and names the command', async () => {
    const missing = await runProbe(probe('hydration/remedy-missing'), makeCtx(repo));
    assert.equal(missing.status, 'fail');
    assert.match(missing.detail, /not in this checkout/);
    fs.mkdirSync(path.join(repo, '.audit-loop'));
    fs.writeFileSync(path.join(repo, BOOTSTRAP), '// bootstrap\n');
    const uncommitted = await runProbe(probe('hydration/remedy-missing'), makeCtx(repo));
    assert.equal(uncommitted.status, 'fail');
    assert.match(uncommitted.detail, /not committed/);
    git(repo, ['add', BOOTSTRAP]);
    git(repo, ['commit', '-q', '-m', 'bootstrap']);
    const ok = await runProbe(probe('hydration/remedy-missing'), makeCtx(repo));
    assert.equal(ok.status, 'not_applicable');
    assert.match(ok.detail, /node \.audit-loop\/hydrate-bootstrap\.mjs/);
    for (const r of [missing, uncommitted, ok]) assert.doesNotMatch(r.detail + r.fix, /npm|package\.json entry|skills:hydrate/, r.status);
  });
  it('the hydrate remedy is the file by path', async () => {
    const r = await runProbe(probe('hydration/tooling-absent'), makeCtx(repo));
    assert.match(r.fix, /node \.audit-loop\/hydrate-bootstrap\.mjs/);
  });
  it('an invalid package.json is not an absent one: it still fails for the npm script', async () => {
    fs.writeFileSync(path.join(repo, 'package.json'), '{ not json');
    try {
      const r = await runProbe(probe('hydration/remedy-missing'), makeCtx(repo));
      assert.equal(r.status, 'fail');
      assert.match(r.detail, /package\.json/);
    } finally { fs.unlinkSync(path.join(repo, 'package.json')); }
  });
  it('git that cannot answer is unknown, never a pass', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-nogit-'));
    try {
      git(bare, ['init', '-q']);
      fs.mkdirSync(path.join(bare, '.audit-loop'));
      fs.writeFileSync(path.join(bare, BOOTSTRAP), '// bootstrap\n');
      assert.equal((await runProbe(probe('hydration/remedy-missing'), makeCtx(bare))).status, 'unknown');
    } finally { fs.rmSync(bare, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); }
  });
});

describe('sync gate probes: a missing/unreadable manifest FAILS, never unknown (closes round-3 audit H4)', () => {
  it('a repo with NO scripts/.sync-manifest.json reports fail (class:repo, so it gates), not unknown', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-sync-nomanifest-'));
    try {
      git(dir, ['init', '-q']);
      git(dir, ['config', 'user.email', 'a@b.c']);
      git(dir, ['config', 'user.name', 'a']);
      fs.writeFileSync(path.join(dir, 'f.txt'), 'x');
      git(dir, ['add', '.']);
      git(dir, ['commit', '-q', '-m', 'init']);
      // Deliberately no scripts/.sync-manifest.json — the "never hydrated" case.
      const probe = REGISTRY.find((p) => p.id === 'sync/manifest-hydration');
      const r = await runProbe(probe, makeCtx(dir));
      assert.equal(r.status, 'fail', 'a missing manifest must FAIL, not read as unknown/n-a — it silently skipped --gate before this fix');
      assert.equal(probe.class, 'repo', 'only a class:repo fail/error actually gates');
      assert.match(r.detail, /manifest unreadable/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
});

describe('sync gate probes inside the source repo: consumer-only checks are n/a, never a false fail', () => {
  const CONSUMER_LAYOUT = ['sync/stale-paths', 'sync/fresh-clone-contract', 'sync/manifest-layout', 'sync/gitignore-managed-block'];
  const syncProbes = REGISTRY.filter((p) => p.id.startsWith('sync/'));
  let dir;

  // One fixture, two identities: only package.json's name differs between the source repo and a consumer.
  const statuses = async (name, { manifest }) => {
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, scripts: {} }));
    const file = path.join(dir, 'scripts', '.sync-manifest.json');
    fs.rmSync(file, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    if (manifest) {
      fs.writeFileSync(file, JSON.stringify({
        generatedAt: '2026-12-28T00:00:00.000Z', repo: 'o/r', branch: 'main', commitSha: 'a'.repeat(40), layout: 'legacy', files: {},
      }));
    }
    const ctx = makeCtx(dir);
    const out = {};
    for (const p of syncProbes) out[p.id] = (await runProbe(p, ctx)).status;
    return out;
  };

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-source-repo-'));
    git(dir, ['init', '-q']);
    fs.mkdirSync(path.join(dir, 'scripts'));
  });
  after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  it('no manifest (a fresh checkout): every sync probe is n/a in the source repo and FAILS in a consumer', async () => {
    assert.ok(syncProbes.length >= CONSUMER_LAYOUT.length);
    const source = await statuses('claude-engineering-skills', { manifest: false });
    const consumer = await statuses('some-consumer', { manifest: false });
    for (const p of syncProbes) {
      assert.equal(source[p.id], 'not_applicable', p.id);
      assert.equal(consumer[p.id], 'fail', p.id);
    }
  });

  it('with a manifest: only the consumer-layout probes are n/a; the rest still run in the source repo', async () => {
    const source = await statuses('claude-engineering-skills', { manifest: true });
    const consumer = await statuses('some-consumer', { manifest: true });
    for (const p of syncProbes) {
      if (CONSUMER_LAYOUT.includes(p.id)) {
        assert.equal(source[p.id], 'not_applicable', p.id);
        assert.notEqual(consumer[p.id], 'not_applicable', p.id);
      } else {
        assert.equal(source[p.id], consumer[p.id], p.id);
        assert.notEqual(source[p.id], 'not_applicable', p.id);
      }
    }
    assert.equal(consumer['sync/manifest-layout'], 'fail', 'a consumer on the legacy layout must still be told');
  });
});

describe('env/package-manager probe against fixture trees', () => {
  it('two lockfiles, no packageManager field -> warn, never a guessed manager literal in the fix', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-pm-ambig-'));
    try {
      fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
      fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
      const probe = REGISTRY.find((p) => p.id === 'env/package-manager');
      const r = await runProbe(probe, makeCtx(dir));
      assert.equal(r.status, 'warn');
      assert.ok(!/\bnpm\b|\bpnpm\b/.test(probe.fix), 'the STATIC fix string must not guess a manager');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('a single lockfile resolves cleanly to pass', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-pm-clean-'));
    try {
      fs.writeFileSync(path.join(dir, 'package-lock.json'), '{}');
      const probe = REGISTRY.find((p) => p.id === 'env/package-manager');
      const r = await runProbe(probe, makeCtx(dir));
      assert.equal(r.status, 'pass');
      assert.match(r.detail, /npm/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });
});

describe('resolveBundleGithubSpec (closes round-5 audit M18)', () => {
  it('derives owner/repo from a package.json with a string repository field', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-bundlesrc-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ repository: 'https://github.com/someone/some-fork' }));
      assert.equal(resolveBundleGithubSpec(dir), 'someone/some-fork');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('derives owner/repo from a package.json with an object repository field', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-bundlesrc-'));
    try {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ repository: { type: 'git', url: 'https://github.com/someone/some-fork' } }));
      assert.equal(resolveBundleGithubSpec(dir), 'someone/some-fork');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('falls back to the known slug when package.json is missing or unparsable', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-bundlesrc-missing-'));
    try {
      assert.equal(resolveBundleGithubSpec(dir), 'Lbstrydom/claude-engineering-skills');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    }
  });

  it('resolves to THIS repo\'s own real slug against the real bundleRoot', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    assert.equal(resolveBundleGithubSpec(repoRoot), 'Lbstrydom/claude-engineering-skills');
  });
});

describe('no probe detail/fix ever interpolates a raw env value (Security Considerations §3)', () => {
  it('static fix strings contain no obvious secret-shaped token', () => {
    for (const p of REGISTRY) {
      assert.ok(!/sk-[A-Za-z0-9]{10,}/.test(p.fix), `${p.id}: fix string looks like it embeds a real API key`);
    }
  });
});

// ── machine/git-autocrlf ─────────────────────────────────────────────────────
//
// The system config decides this key on a stock Git-for-Windows machine
// (`C:/Program Files/Git/etc/gitconfig` ships `core.autocrlf=true`), so every
// case here neutralises BOTH the system and global files. Without that scrub
// the suite would pass or fail by whose machine ran it rather than by what the
// fixture sets — the same trap AGENTS.md records for AZURE_* in spawned CLIs.
describe('machine/git-autocrlf: verdict follows the effective value, and names where it came from', () => {
  let dir, emptyCfg;
  const probe = () => REGISTRY.find((p) => p.id === 'machine/git-autocrlf');

  function ctxFor(root) {
    return {
      bundleRoot: process.cwd(),
      subjectRoot: root,
      fs,
      cloud: false,
      exec: (cmd, args, opts = {}) => execFileSync(cmd, args, {
        encoding: 'utf8',
        cwd: root,
        env: { ...process.env, GIT_CONFIG_SYSTEM: emptyCfg, GIT_CONFIG_GLOBAL: emptyCfg },
        ...opts,
      }),
    };
  }

  function setLocal(value) {
    try { git(dir, ['config', '--local', '--unset', 'core.autocrlf']); } catch { /* already unset (exit 5) */ }
    if (value !== null) git(dir, ['config', '--local', 'core.autocrlf', value]);
  }

  before(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'doctor-autocrlf-'));
    git(dir, ['init', '-q']);
    git(dir, ['config', 'user.email', 'a@b.c']);
    git(dir, ['config', 'user.name', 'a']);
    emptyCfg = path.join(dir, 'empty.gitconfig');
    fs.writeFileSync(emptyCfg, '');
  });

  after(() => {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  it('registered, class machine — this reads per-developer state, so it must never gate', () => {
    assert.ok(probe(), 'machine/git-autocrlf is not in the registry');
    assert.equal(probe().class, 'machine');
  });

  it('unset anywhere: pass (git\'s built-in default does not rewrite)', async () => {
    setLocal(null);
    const r = await runProbe(probe(), ctxFor(dir));
    assert.equal(r.status, 'pass');
    assert.match(r.detail, /unset/);
  });

  it('true: warn, and the detail names the config FILE the value came from', async () => {
    setLocal('true');
    const r = await runProbe(probe(), ctxFor(dir));
    assert.equal(r.status, 'warn');
    assert.match(r.detail, /gitattributes/, 'the detail must say what escapes the rewrite');
    assert.match(r.detail, /config/i, 'without the origin, a system-level value reads as a repo setting');
  });

  it('yes: warn too — git\'s bool parser accepts more spellings than "true"', async () => {
    setLocal('yes');
    const r = await runProbe(probe(), ctxFor(dir));
    assert.equal(r.status, 'warn');
  });

  // The direction that must NOT fire: a machine already configured correctly
  // has to read pass, or the probe is noise everyone learns to ignore.
  for (const good of ['input', 'false']) {
    it(`${good}: pass`, async () => {
      setLocal(good);
      const r = await runProbe(probe(), ctxFor(dir));
      assert.equal(r.status, 'pass', `${good} must not warn`);
      assert.match(r.detail, new RegExp(good));
    });
  }

  it('an unrecognised value reports unknown, never pass — a probe must not read green on a value it cannot interpret', async () => {
    setLocal('maybe');
    const r = await runProbe(probe(), ctxFor(dir));
    assert.equal(r.status, 'unknown');
    assert.match(r.detail, /maybe/);
  });

  it('exit 1 (the key is simply unset) is an answer, but any OTHER exec failure is unknown, not pass', async () => {
    const base = { bundleRoot: process.cwd(), subjectRoot: dir, fs, cloud: false };
    const unset = await runProbe(probe(), {
      ...base,
      exec: () => { const e = new Error('exit 1'); e.status = 1; throw e; },
    });
    assert.equal(unset.status, 'pass');

    const broken = await runProbe(probe(), {
      ...base,
      exec: () => { const e = new Error('git: command not found'); e.status = 127; throw e; },
    });
    assert.equal(broken.status, 'unknown', 'git being absent must not read as "unset, therefore fine"');
    assert.match(broken.detail, /command not found/);
  });
});
