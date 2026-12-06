/**
 * @fileoverview Tier-3 e2e for upstream report 137f312d, through the real `sync-to-repos.mjs`: supersede-then-resync.
 *
 * The incident (storyline, 2026-12-05): a sync ran, `sync:pr` committed it on `chore/sync-*` and switched back to `main`, and the
 * PR was CLOSED unmerged. The gitignored manifest kept that sync's hashes while `main` kept the earlier bytes, so every later sync
 * refused those files as `diverged-stale-checkout` with a "merge and pull" remedy that could never work, and the summary said
 * `Errors: 1` for nine refusals. Here the same history is built in git, with a bare local origin (so the base-lag check is
 * MEASURED) and a fake `gh` on PATH (tests/helpers/fake-gh.mjs) standing in for GitHub's answer. The decision table is unit-tested
 * in tests/sync-closed-sync-pr.test.mjs; this proves the wiring, the write, the receipt, the summary and the exit code.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

import { seedInstalledDeps, runSyncCli, whySyncFailed, git } from './helpers/consumer-fixture.mjs';
import { createFakeGh } from './helpers/fake-gh.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_REL = 'tests/fixtures/expected-schema.json'; // raw-copied, with history: the prior-upstream oracle can answer
const DST_REL = '.audit-loop/expected-schema.json';
const SYNC_BRANCH = 'chore/sync-c105ed00';
const GITHUB_URL = 'https://github.com/acme/consumer.git';
const stripAnsi = (t) => String(t).replace(/\u001B\[[0-9;]*m/g, '');
const sourceBlob = (rev) => execFileSync('git', ['-C', REPO_ROOT, 'show', `${rev}:${SRC_REL}`], { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 });
const SOURCE_IS_SHALLOW = execFileSync('git', ['-C', REPO_ROOT, 'rev-parse', '--is-shallow-repository'], { encoding: 'utf-8' }).trim() === 'true';

let tmp; let consumer; let fake; let tip; let older; let current;
const read = (rel) => fs.readFileSync(path.join(consumer, rel), 'utf-8');
const lastSync = () => JSON.parse(read('.sync-receipt.json')).recentSyncs[0];
const sync = () => runSyncCli(['--target-path', consumer, '--no-prompt'], { env: fake.env });
const githubHead = () => git(['rev-parse', 'origin/main'], consumer).trim(); // GitHub's default-branch head = the local bare origin's main
const commit = (msg) => { git(['add', '-A'], consumer); git(['commit', '-q', '-m', msg, '--no-gpg-sign'], consumer); };

describe('supersede-then-resync through the CLI (upstream report 137f312d)', {
  skip: SOURCE_IS_SHALLOW && 'the source checkout is shallow: its history cannot answer the prior-upstream question (CI uses fetch-depth: 0)',
}, () => {
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ces closed sync pr '))); // a space: NODE_OPTIONS quoting
    fake = createFakeGh(path.join(tmp, 'fake gh'));
    const origin = path.join(tmp, 'origin.git');
    consumer = path.join(tmp, 'consumer');
    git(['init', '--bare', '-q', '--initial-branch=main', origin], tmp);
    fs.mkdirSync(consumer, { recursive: true });
    git(['init', '-q', '--initial-branch=main'], consumer);
    git(['config', 'user.email', 'test@example.invalid'], consumer);
    git(['config', 'user.name', 'Closed Sync PR Test'], consumer);
    git(['config', 'core.autocrlf', 'false'], consumer);
    // origin is configured as a GitHub URL (the oracle passes `--repo owner/repo` to gh) but fetches/pushes land in the local bare repo
    git(['remote', 'add', 'origin', GITHUB_URL], consumer);
    git(['config', `url.${origin.split(path.sep).join('/')}.insteadOf`, GITHUB_URL], consumer);
    fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'closed-sync-pr-fixture', type: 'module' }, null, 2));
    seedInstalledDeps(consumer);
    fs.writeFileSync(path.join(consumer, '.gitignore'), '');

    current = fs.readFileSync(path.join(REPO_ROOT, SRC_REL), 'utf-8').replace(/\r\n/g, '\n');
    const revs = execFileSync('git', ['-C', REPO_ROOT, 'log', '--format=%H', '-n', '40', '--', SRC_REL], { encoding: 'utf-8' }).split('\n').filter(Boolean);
    const olderRev = revs.find((r) => sourceBlob(r).replace(/\r\n/g, '\n') !== current);
    assert.ok(olderRev, 'positive control: the source must hold an older version of the subject');
    older = sourceBlob(olderRev);
    // main holds an EARLIER upstream version, as storyline's main held what an earlier, merged sync wrote.
    fs.mkdirSync(path.join(consumer, path.dirname(DST_REL)), { recursive: true });
    fs.writeFileSync(path.join(consumer, DST_REL), older);
    commit('earlier sync, merged');
    git(['push', '-q', '-u', 'origin', 'main'], consumer);
  });
  after(() => { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

  it('a sync is committed on a sync branch and abandoned (its PR is later CLOSED); main keeps the earlier bytes', async () => {
    fake.setFixture({ head: [], open: [], api: { sha: githubHead() } });
    const r = await sync();
    assert.equal(r.code, 0, whySyncFailed(r));
    assert.equal(read(DST_REL).replace(/\r\n/g, '\n'), current, 'the sync wrote the current version');
    git(['switch', '-q', '-c', SYNC_BRANCH], consumer);
    commit('chore(sync): bundle c105ed00');
    tip = git(['rev-parse', 'HEAD'], consumer).trim();
    git(['push', '-q', 'origin', SYNC_BRANCH], consumer);
    git(['switch', '-q', 'main'], consumer);
    assert.equal(read(DST_REL), older, 'back on main, the file is the earlier version again — and the gitignored manifest is not');
  });

  it('gh cannot list open PRs at all ⇒ the WHOLE target is refused up front (fail closed, #610): exit 1, nothing written, no receipt entry', async () => {
    fake.setFixture({ head: 'fail', open: 'fail', api: { sha: githubHead() } });
    const r = await sync();
    const out = stripAnsi(r.out);
    assert.equal(r.code, 1, out.slice(-3000));
    assert.equal(read(DST_REL), older, 'nothing was written');
    assert.match(out, /could not check whether an earlier sync PR is still unmerged/);
    assert.match(out, /--allow-open-sync-pr/);
    assert.ok(fake.calls().some((a) => a.includes('--state') && a.includes('open') && a.join(' ').includes('--repo github.com/acme/consumer')), 'the guard asked gh for the open PRs, naming the repo');
    assert.ok(!fs.existsSync(path.join(consumer, '.sync-receipt.json')) || JSON.parse(read('.sync-receipt.json')).recentSyncs.length === 1, 'no receipt entry was added by the refused run');
  });

  it('no open sync PR but gh cannot answer the stale branch ⇒ still refused per file, counted by real count and kind, exit 1, file untouched', async () => {
    fake.setFixture({ head: 'fail', open: [], api: { sha: githubHead() } });
    const r = await sync();
    const out = stripAnsi(r.out);
    assert.equal(r.code, 1, out.slice(-3000));
    assert.equal(read(DST_REL), older, 'nothing the sync could not prove safe was overwritten');
    const refused = lastSync().divergenceRefused.find((d) => d.path === DST_REL);
    assert.equal(refused?.reason, 'diverged-stale-checkout');
    assert.equal(refused?.staleSyncPr?.state, 'unknown');
    assert.match(out, /could not confirm the state of chore\/sync-c105ed00's sync PR/);
    assert.match(out, /Sync completed with 1 refused file\(s\)/);
    assert.match(out, /Refused: 1 \(diverged-stale-checkout 1\)  Errors: 0/);
    assert.ok(fake.calls().some((a) => a.includes('--head') && a.includes(SYNC_BRANCH) && a.join(' ').includes('--repo github.com/acme/consumer')), 'the oracle asked gh about the stale branch, naming the repo');
  });

  it('the sync PR is CLOSED unmerged ⇒ adopted: written, loud, receipt-recorded, exit 0', async () => {
    fake.setFixture({ head: [{ number: 658, state: 'CLOSED', headRefOid: tip, isCrossRepository: false }], open: [], api: { sha: githubHead() } });
    const r = await sync();
    const out = stripAnsi(r.out);
    assert.equal(r.code, 0, `${whySyncFailed(r)}\n${out.slice(-3000)}`);
    assert.equal(read(DST_REL).replace(/\r\n/g, '\n'), current, 'the earlier version was brought up to date');
    assert.match(out, /overwrote consumer content.*CLOSED unmerged/);
    const entry = lastSync().divergedOverwritten.find((d) => d.path === DST_REL);
    assert.deepEqual(entry, { path: DST_REL, reason: 'diverged-closed-sync-pr', syncPr: 658 });
    assert.equal(lastSync().divergenceRefused.length, 0);
    assert.match(out, /Refused: 0  Errors: 0/);
    const manifest = JSON.parse(read('scripts/.sync-manifest.json'));
    const written = `sha256:${createHash('sha256').update(fs.readFileSync(path.join(consumer, DST_REL))).digest('hex')}`;
    assert.equal(manifest.files[DST_REL], written, 'the manifest records the hash of the bytes written: it converges by writing');
    assert.notEqual(written, `sha256:${createHash('sha256').update(older).digest('hex')}`, 'positive control: the written bytes are not the earlier version');
  });
});
