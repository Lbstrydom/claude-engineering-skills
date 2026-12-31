/**
 * @fileoverview One edit reader for every hook (docs/plans/hook-edit-reader.md, phase 1): the patch grammar against what
 * the Copilot runtime did to the disk, the move/sensitive-path verdicts, and the real hook processes per host.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from '../scripts/lib/child-process.mjs';
import { fileURLToPath } from 'node:url';

import { sanitizeGitEnv } from '../scripts/lib/git-env-sanitize.mjs';
import { readToolEvent } from '../scripts/lib/hook-host.mjs';
import { classifyEditedFiles } from '../scripts/lib/sensitive-paths.mjs';
import { copyLibClosure } from './helpers/lib-closure.mjs';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');
const PAYLOADS = path.join(TEST_DIR, 'fixtures', 'hook-payloads');
const load = (...rel) => JSON.parse(fs.readFileSync(path.join(PAYLOADS, ...rel), 'utf8'));
const CORPUS = load('copilot', 'patch-corpus.json');

const patchText = (...lines) => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n');
const copilotPatch = (text) => ({ ...load('copilot', 'posttooluse.edit-object.json'), tool_input: text });
const copilotTool = (tool_name, tool_input) => ({ ...load('copilot', 'posttooluse.edit-object.json'), tool_name, tool_input });
const localTool = (tool_name, tool_input) => ({ ...load('vscode-local', 'apply_patch.json'), hook_event_name: 'PostToolUse', tool_name, tool_input });
const claudeTool = (tool_name, tool_input) => ({ session_id: 's', transcript_path: 't', hook_event_name: 'PostToolUse', tool_name, tool_input });
const sorted = (a) => [...new Set(a)].sort();

// ── Parser ──────────────────────────────────────────────────────────────────

describe('patch grammar against the Copilot runtime', () => {
  // Refused by Copilot, read completely here: Local takes an unprefixed hunk line as context, and a blank line between
  // operations loses nothing. Both only ever add files to what is checked.
  const TOLERATED = ['blank line after an added file', 'unprefixed line in a hunk'];

  it('the corpus holds both applied and refused cases (vacuous-pass guard)', () => {
    assert.ok(CORPUS.cases.filter((c) => c.applied).length >= 19);
    assert.ok(CORPUS.cases.filter((c) => !c.applied).length >= 6);
  });

  for (const c of CORPUS.cases.filter((x) => x.applied)) {
    it(`applied: ${c.name}`, () => {
      const ev = readToolEvent(copilotPatch(c.patch));
      assert.equal(ev.complete, true, ev.reason);
      const of = (...kinds) => ev.changes.filter((ch) => kinds.includes(ch.kind)).map((ch) => ch.path);
      const removed = [...of('delete'), ...ev.changes.filter((ch) => ch.kind === 'move').map((ch) => ch.from)];
      assert.deepEqual(sorted(of('add', 'update', 'move')), sorted([...c.disk.created, ...c.disk.changed]));
      assert.deepEqual(sorted(removed), sorted(c.disk.removed));
      for (const p of c.disk.created) assert.ok(of('add', 'move').includes(p), `${p} is new`);
    });
  }

  for (const c of CORPUS.cases.filter((x) => !x.applied)) {
    const tolerated = TOLERATED.includes(c.name);
    it(`refused: ${c.name}${tolerated ? ' (tolerated)' : ''}`, () => {
      const ev = readToolEvent(copilotPatch(c.patch));
      assert.equal(ev.complete, tolerated);
      if (!tolerated) assert.equal(ev.reason, 'patch-syntax');
    });
  }

  it('still finds every operation when the patch is not whole', () => {
    for (const text of [
      '*** Add File: a\n+x\n*** Delete File: b\n*** End Patch',
      '*** Begin Patch\n*** Add File: a\n+x\n*** Delete File: b',
      patchText('*** Add File: a', '+x') + '\n*** Delete File: b',
      patchText('*** Nonsense', '*** Add File: a', '+x', '*** Delete File: b'),
    ]) {
      const ev = readToolEvent(copilotPatch(text));
      assert.equal(ev.complete, false, text);
      assert.deepEqual(ev.changes.map((c) => c.path), ['a', 'b'], text);
    }
  });

  it('an empty path and a stray move line are incomplete, and the stray path is still listed', () => {
    assert.equal(readToolEvent(copilotPatch(patchText('*** Add File:    ', '+x'))).complete, false);
    const ev = readToolEvent(copilotPatch(patchText('*** Update File: a', '@@', '+x', '*** Move to: b')));
    assert.equal(ev.complete, false);
    assert.ok(ev.changes.some((c) => c.path === 'b'));
  });

  it('added runs: one per block of + lines, broken by context, removed lines and @@', () => {
    const ev = readToolEvent(copilotPatch(patchText(
      '*** Update File: a', '@@', '-a', '+b', '+b2', '-c', '+d', ' ctx', '+e', '@@ fn', '+f', '*** End of File',
      '*** Add File: n', '+1', '+2', '*** Add File: empty')));
    assert.deepEqual(ev.changes.map((c) => [c.kind, c.path, c.added]), [
      ['update', 'a', ['b\nb2', 'd', 'e', 'f']],
      ['add', 'n', ['1\n2']],
      ['add', 'empty', []],
    ]);
  });

  it('a lone CR is a line end for Copilot, and ambiguous for Local, which still lists the paths', () => {
    const text = patchText('*** Add File: a', '+x\r*** Delete File: b');
    assert.equal(readToolEvent(copilotPatch(text)).complete, true);
    const ev = readToolEvent(localTool('apply_patch', { input: text }));
    assert.deepEqual([ev.complete, ev.reason], [false, 'ambiguous-line-end']);
    assert.deepEqual(ev.changes.map((c) => c.path), ['a', 'b']);
    assert.equal(readToolEvent(localTool('apply_patch', { input: text.replaceAll('\r', '\r\n') })).complete, true);
  });

  it('reads 2 MB of patch in one pass (about 0.1 s; the limit only has to catch quadratic work)', () => {
    const big = patchText('*** Update File: a', '@@', '+yyyyyyyyy\n'.repeat(150_000) + '\n'.repeat(100_000)
      + `${' '.repeat(20)}\n`.repeat(30_000));
    assert.ok(big.length > 2_000_000);
    const started = performance.now();
    assert.equal(readToolEvent(copilotPatch(big)).complete, true);
    assert.ok(performance.now() - started < 20_000);
  });
});

// ── Tool shapes ─────────────────────────────────────────────────────────────

describe('readToolEvent tool shapes', () => {
  const edit = (changes, extra = { complete: true }) => ({ kind: 'edit', changes, ...extra });
  const unread = (changes) => edit(changes, { complete: false, reason: 'unknown-input' });

  it('Copilot Edit object and Write', () => {
    assert.deepEqual(readToolEvent(load('copilot', 'posttooluse.edit-object.json')),
      edit([{ kind: 'update', path: 'src/fixture.mjs', added: ['try { x() } catch {}'] }]));
    assert.deepEqual(readToolEvent(load('copilot', 'posttooluse.write.json')),
      edit([{ kind: 'add', path: 'src/fixture.mjs', added: ['try { x() } catch {}'] }]));
    assert.deepEqual(readToolEvent(copilotTool('Write', { path: 'a', file_text: '' })), edit([{ kind: 'add', path: 'a', added: [] }]));
  });

  it('a known edit tool with an input it cannot read is incomplete, keeping what it could', () => {
    for (const p of [
      copilotTool('Edit', 7), copilotTool('Edit', {}), copilotTool('Write', { file_text: 'x' }),
      localTool('create_file', null), localTool('apply_patch', {}), localTool('apply_patch', { input: 7 }),
      localTool('multi_replace_string_in_file', { replacements: 'x' }), localTool('replace_string_in_file', { newString: 'x' }),
    ]) assert.deepEqual(readToolEvent(p), unread([]), JSON.stringify(p.tool_input));
    for (const p of [
      copilotTool('Edit', { path: 'a', new_str: 3 }), copilotTool('Write', { path: 'a' }),
      localTool('create_file', { filePath: 'a' }), localTool('insert_edit_into_file', { filePath: 'a', code: [1] }),
    ]) assert.deepEqual(readToolEvent(p).changes.map((c) => [c.path, c.added]), [['a', []]]);
    assert.equal(readToolEvent(copilotTool('Write', { path: 'a' })).complete, false);
  });

  it('a batch with one bad entry reads the others and is incomplete', () => {
    const ev = readToolEvent(localTool('multi_replace_string_in_file', { replacements: [
      { filePath: 'a', newString: '1' }, null, { filePath: 'a', newString: '2' }, { filePath: 'b' }] }));
    assert.deepEqual(ev, unread([
      { kind: 'update', path: 'a', added: ['1'] }, { kind: 'update', path: 'a', added: ['2'] }, { kind: 'update', path: 'b', added: [] }]));
  });

  it('notebook source given as lines is read', () => {
    assert.deepEqual(readToolEvent(localTool('edit_notebook_file', { filePath: 'a.ipynb', editType: 'delete', cellId: 'c' })),
      { kind: 'edit', complete: true, changes: [{ kind: 'update', path: 'a.ipynb', added: [] }] });
    assert.deepEqual(readToolEvent(localTool('edit_notebook_file', { filePath: 'a.ipynb', newCode: ['x', 'y'] })),
      edit([{ kind: 'update', path: 'a.ipynb', added: ['x\ny'] }]));
  });

  it('Claude Code and unknown hosts: a missing optional text is path-only and complete, a missing path is null', () => {
    assert.deepEqual(readToolEvent(claudeTool('Edit', { file_path: 'a' })), edit([{ kind: 'update', path: 'a', added: [] }]));
    assert.deepEqual(readToolEvent({ tool_name: 'Write', tool_input: { filePath: 'a', content: 'c' } }), edit([{ kind: 'add', path: 'a', added: ['c'] }]));
    assert.equal(readToolEvent(claudeTool('Edit', { new_string: 'x' })), null);
    assert.equal(readToolEvent(claudeTool('Read', { file_path: 'a' })), null);
  });

  it("Copilot's Bash follows the platform; Claude's stays bash", () => {
    const bash = load('copilot', 'pretooluse.bash.json');
    assert.equal(readToolEvent(bash, { platform: 'win32' }).shell, 'powershell');
    assert.equal(readToolEvent(bash, { platform: 'linux' }).shell, 'bash');
    assert.equal(readToolEvent(claudeTool('Bash', { command: 'x' }), { platform: 'win32' }).shell, 'bash');
  });
});

// ── Sensitive verdicts ──────────────────────────────────────────────────────

let work;
before(() => {
  fs.mkdirSync(path.join(REPO_ROOT, '.claude', 'tmp'), { recursive: true });
  work = fs.mkdtempSync(path.join(REPO_ROOT, '.claude', 'tmp', 'edit-reader-'));
});
after(() => fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

let dirs = 0;
/** A fresh folder with the given files; returns its path. */
function folder(files = {}) {
  const dir = path.join(work, `d${++dirs}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

describe('classifyEditedFiles', () => {
  const change = (dir, kind, p, from) => ({ kind, path: path.join(dir, p), ...(from ? { from: path.join(dir, from) } : {}), added: [] });
  const verdicts = (changes) => classifyEditedFiles(changes, { repoRoot: REPO_ROOT }).map((e) => [path.basename(e.path), e.category === 'sensitive', e.moved]);

  it('ordinary files are not sensitive, one entry per file', () => {
    const dir = folder({ 'a.mjs': '' });
    const out = classifyEditedFiles([change(dir, 'update', 'a.mjs'), change(dir, 'update', 'a.mjs')], { repoRoot: REPO_ROOT });
    assert.equal(out.length, 1);
    assert.deepEqual([out[0].category, out[0].moved, out[0].changes.length], [null, false, 2]);
  });

  it('sensitive and moved stick through a chain of moves and later updates', () => {
    const dir = folder({ 'secrets/keep': '', 'c.mjs': '', 'z.mjs': '' });
    assert.deepEqual(verdicts([
      change(dir, 'move', 'b.mjs', 'secrets/a.mjs'), change(dir, 'move', 'c.mjs', 'b.mjs'),
      change(dir, 'update', 'c.mjs'), change(dir, 'update', 'z.mjs'),
    ]), [['c.mjs', true, true], ['z.mjs', false, false]]);
  });

  it('a source whose folder is a link into secrets is judged by where it leads', () => {
    const dir = folder({ 'secrets/keep': '', 'b.mjs': '' });
    fs.symlinkSync(path.join(dir, 'secrets'), path.join(dir, 'plain'), 'junction');
    assert.deepEqual(verdicts([change(dir, 'move', 'b.mjs', 'plain/a.mjs')]), [['b.mjs', true, true]]);
  });

  it('a source whose folder cannot be resolved, or lies outside the repo, is sensitive', () => {
    const dir = folder({ 'b.mjs': '' });
    assert.deepEqual(verdicts([change(dir, 'move', 'b.mjs', 'gone/a.mjs')]), [['b.mjs', true, true]]);
    assert.deepEqual(verdicts([{ kind: 'move', path: path.join(dir, 'b.mjs'), from: path.join(os.tmpdir(), 'a.mjs'), added: [] }]), [['b.mjs', true, true]]);
  });

  it('text added before a move is judged and reported under the new name', () => {
    const dir = folder({ 'b.mjs': '' });
    const out = classifyEditedFiles([change(dir, 'update', 'a.mjs'), change(dir, 'move', 'b.mjs', 'a.mjs')], { repoRoot: REPO_ROOT });
    assert.equal(out.length, 1);
    assert.deepEqual([out[0].category, out[0].changes.length], [null, 2]);
  });

  it('an in-repo folder whose name starts with two dots is not outside the repo', () => {
    const dir = folder({ '..draft/a.mjs': '', 'b.mjs': '' });
    // The folder itself is the root: only then does the relative path START with the two dots.
    const category = (...args) => classifyEditedFiles([change(dir, ...args)], { repoRoot: dir })[0].category;
    assert.equal(category('update', '..draft/a.mjs'), null);
    assert.equal(category('move', 'b.mjs', '..draft/gone.mjs'), null);
    assert.equal(category('move', 'b.mjs', '../outside.mjs'), 'sensitive');
  });

  it('a repo root reached through a link contains its own files', () => {
    const dir = folder({ 'real/b.mjs': '', 'real/secrets/keep': '' });
    const root = path.join(dir, 'root-link');
    fs.symlinkSync(path.join(dir, 'real'), root, 'junction');
    const moved = (from) => classifyEditedFiles([change(root, 'move', 'b.mjs', from)], { repoRoot: root })[0].category;
    assert.equal(moved('a.mjs'), null);
    assert.equal(moved('secrets/a.mjs'), 'sensitive');
  });

  it('an earlier spelling through a sensitive-named link taints the file, even when the last one is innocent', () => {
    const dir = folder({ 'src/a.mjs': '' });
    fs.symlinkSync(path.join(dir, 'src'), path.join(dir, 'secrets-link'), 'junction');
    for (const order of [['secrets-link/a.mjs', 'src/a.mjs'], ['src/a.mjs', 'secrets-link/a.mjs']]) {
      assert.deepEqual(verdicts(order.map((p) => change(dir, 'update', p))).map((v) => v[1]), [true], order.join());
    }
  });

  it('a move takes its record with it: a new file at the old name starts fresh', () => {
    const dir = folder({ 'secrets/keep': '', 'b.mjs': '', 'c.mjs': '' });
    assert.deepEqual(verdicts([
      change(dir, 'move', 'b.mjs', 'secrets/a.mjs'), change(dir, 'move', 'c.mjs', 'b.mjs'), change(dir, 'add', 'b.mjs'),
    ]).sort(), [['b.mjs', false, false], ['c.mjs', true, true]]);
  });

  it('a move onto a file that was already edited keeps both sets of changes and its sensitivity', () => {
    const dir = folder({ 'b.mjs': '', 'secrets/keep': '' });
    const out = classifyEditedFiles([
      change(dir, 'move', 'b.mjs', 'secrets/s.mjs'), change(dir, 'update', 'a.mjs'), change(dir, 'move', 'b.mjs', 'a.mjs'),
    ], { repoRoot: REPO_ROOT });
    assert.deepEqual(out.map((e) => [path.basename(e.path), e.category, e.changes.length]), [['b.mjs', 'sensitive', 3]]);
  });

  it('5,000 chained moves give one entry holding every change', () => {
    const dir = folder({ 'm5000.mjs': '' });
    const chain = Array.from({ length: 5000 }, (_, i) => change(dir, 'move', `m${i + 1}.mjs`, `m${i}.mjs`));
    const started = performance.now();
    const out = classifyEditedFiles(chain, { repoRoot: REPO_ROOT });
    assert.ok(performance.now() - started < 60_000);
    assert.deepEqual(out.map((e) => [path.basename(e.path), e.category, e.changes.length]), [['m5000.mjs', null, 5000]]);
  });

  it('two spellings of one file are one entry where the file system says so', { skip: process.platform !== 'win32' }, () => {
    const dir = folder({ 'a.mjs': '' });
    assert.equal(classifyEditedFiles([change(dir, 'update', 'a.mjs'), change(dir, 'update', 'A.mjs')], { repoRoot: REPO_ROOT }).length, 1);
  });
});

// ── Real hook processes ─────────────────────────────────────────────────────

const HOOK_FILES = ['quickfix-scan.mjs', 'syntax-check.mjs', 'synced-copy-guard.mjs', 'bash-grep-nudge.mjs'];
const LIB_ENTRIES = ['scripts/lib/hook-host.mjs', 'scripts/lib/quickfix-patterns.mjs', 'scripts/lib/sensitive-paths.mjs', 'scripts/lib/synced-copy-guard.mjs'];
const TRIGGER = 'try { x() } catch {}';
const BROKEN = 'export const a = ;\n';
const NOT_CHECKED = (hook) => `⚠ ${hook}: part of this edit could not be read, so it was NOT checked.`;

const temps = [];
after(() => { for (const t of temps) fs.rmSync(t, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

/** A tree with the hooks and their libraries, `libDir` as a consumer or the source repo lays them out. */
function install(libDir = ['scripts', '.claude-skills', 'lib']) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edit-reader-')));
  temps.push(root);
  fs.mkdirSync(path.join(root, '.claude', 'hooks'), { recursive: true });
  for (const f of HOOK_FILES) fs.copyFileSync(path.join(REPO_ROOT, '.claude', 'hooks', f), path.join(root, '.claude', 'hooks', f));
  for (const entry of LIB_ENTRIES) copyLibClosure(entry, path.join(root, ...libDir));
  return root;
}

function hook(name, payload, { root = REPO_ROOT, env = {}, cwd = root } = {}) {
  const telemetry = path.join(work, `hits-${++dirs}.jsonl`);
  const r = spawnSync(process.execPath, [path.join(root, '.claude', 'hooks', name)], {
    input: JSON.stringify(payload), cwd, encoding: 'utf-8', timeout: 20000, windowsHide: true,
    env: { ...process.env, LEARNING_DISABLE: '1', QUICKFIX_TELEMETRY_PATH: telemetry, ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout ? JSON.parse(r.stdout) : null;
  const records = fs.existsSync(telemetry) ? fs.readFileSync(telemetry, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  return {
    out, stdout: r.stdout, stderr: r.stderr, records,
    text: out?.additionalContext ?? out?.systemMessage ?? '',
    everything: `${r.stdout}${r.stderr}${JSON.stringify(records)}`,
  };
}

const addFiles = (files) => patchText(...Object.entries(files).flatMap(([p, t]) => [`*** Add File: ${p}`, ...t.replace(/\n$/, '').split('\n').map((l) => `+${l}`)]));
const inDir = (payload, dir) => ({ ...payload, cwd: dir });
const PATCH_HOSTS = { copilot: (t) => copilotPatch(t), 'vscode-local': (t) => localTool('apply_patch', { input: t }) };

describe('quickfix-scan', () => {
  for (const [host, make] of Object.entries(PATCH_HOSTS)) {
    it(`${host} patch over two files: one message, one block per file, one record per file`, () => {
      const dir = folder({ 'a.mjs': `${TRIGGER}\n`, 'b.mjs': `${TRIGGER}\n` });
      const r = hook('quickfix-scan.mjs', inDir(make(addFiles({ 'a.mjs': `${TRIGGER}\n${TRIGGER}`, 'b.mjs': TRIGGER })), dir));
      assert.match(r.text, /matched in .*a\.mjs:[\s\S]*matched in .*b\.mjs:/);
      assert.equal(r.text.split('(Disable for this line').length, 2, 'the disable line appears once');
      assert.equal(r.text.split('empty-catch').length, 3, 'the same hit twice in one file is one entry');
      assert.deepEqual(r.records.map((x) => [path.basename(x.file), x.tool, x.matches.length]), [['a.mjs', 'Write', 1], ['b.mjs', 'Write', 1]]);
    });
  }

  it('Local batch and the single-file tools of both hosts are scanned', () => {
    const dir = folder({ 'a.mjs': '', 'b.mjs': '' });
    const batch = hook('quickfix-scan.mjs', inDir(localTool('multi_replace_string_in_file', {
      replacements: [{ filePath: 'a.mjs', newString: TRIGGER }, { filePath: 'b.mjs', newString: TRIGGER }] }), dir));
    assert.match(batch.text, /a\.mjs[\s\S]*b\.mjs/);
    for (const payload of [
      copilotTool('Edit', { path: 'a.mjs', old_str: 'x', new_str: TRIGGER }),
      copilotTool('Write', { path: 'a.mjs', file_text: TRIGGER }),
      localTool('create_file', { filePath: 'a.mjs', content: TRIGGER }),
      localTool('replace_string_in_file', { filePath: 'a.mjs', oldString: 'x', newString: TRIGGER }),
      localTool('insert_edit_into_file', { filePath: 'a.mjs', code: TRIGGER }),
      localTool('edit_notebook_file', { filePath: 'a.mjs', newCode: TRIGGER }),
    ]) assert.match(hook('quickfix-scan.mjs', inDir(payload, dir)).text, /empty-catch/, payload.tool_name);
  });

  it('a clean edit, unchanged and removed lines, a deleted file and distant hunks are silent', () => {
    const dir = folder({ 'a.mjs': `${TRIGGER}\n`, 'gone.mjs': TRIGGER });
    for (const text of [
      patchText('*** Update File: a.mjs', '@@', ` ${TRIGGER}`, '-old', '+const ok = 1;'),
      patchText('*** Update File: a.mjs', '@@', `-${TRIGGER}`, '+const ok = 1;'),
      patchText('*** Delete File: gone.mjs'),
      patchText('*** Update File: a.mjs', '@@', '+} catch (e) {', ' x', '@@', '+}'),
    ]) assert.equal(hook('quickfix-scan.mjs', inDir(copilotPatch(text), dir)).stdout, '', text);
    assert.match(hook('quickfix-scan.mjs', inDir(copilotPatch(patchText('*** Update File: a.mjs', '@@', '+} catch (e) {', '+}')), dir)).text,
      /matched in/, 'control: the same two lines together do match');
  });

  it('at most ten file blocks, then a count; every file is recorded', () => {
    const names = Array.from({ length: 12 }, (_, i) => `f${String(i).padStart(2, '0')}.mjs`);
    const dir = folder(Object.fromEntries(names.map((n) => [n, ''])));
    const r = hook('quickfix-scan.mjs', inDir(copilotPatch(addFiles(Object.fromEntries(names.map((n) => [n, TRIGGER])))), dir));
    assert.equal(r.text.split('Quick-fix patterns matched in').length, 11);
    assert.match(r.text, /\(\+2 more file\(s\) with matches\)/);
    assert.equal(r.records.length, 12);
  });

  it('an unreadable edit is called not checked, and the readable files are still scanned', () => {
    const dir = folder({ 'a.mjs': '' });
    const alone = hook('quickfix-scan.mjs', inDir(copilotTool('Edit', { nothing: 1 }), dir));
    assert.equal(alone.text, NOT_CHECKED('quickfix-scan'));
    const partly = hook('quickfix-scan.mjs', inDir(copilotPatch(`*** Add File: a.mjs\n+${TRIGGER}`), dir));
    assert.match(partly.text, /empty-catch/);
    assert.ok(partly.text.endsWith(NOT_CHECKED('quickfix-scan')));
  });
});

describe('syntax-check', () => {
  for (const [host, make] of Object.entries(PATCH_HOSTS)) {
    it(`${host} patch over two broken files: both reported, the disable line once`, () => {
      const dir = folder({ 'a.mjs': BROKEN, 'b.mjs': BROKEN, 'ok.mjs': 'export {};\n' });
      const text = addFiles({ 'a.mjs': 'x', 'b.mjs': 'x', 'ok.mjs': 'x' });
      const r = hook('syntax-check.mjs', inDir(make(text), dir));
      assert.match(r.text, /a\.mjs does not parse[\s\S]*b\.mjs does not parse/);
      assert.doesNotMatch(r.text, /ok\.mjs/);
      assert.equal(r.text.split('SYNTAX_CHECK_HOOK_DISABLE').length, 2);
    });
  }

  it('a clean edit is silent; an unreadable one is called not checked', () => {
    const dir = folder({ 'ok.mjs': 'export {};\n' });
    assert.equal(hook('syntax-check.mjs', inDir(copilotPatch(addFiles({ 'ok.mjs': 'x' })), dir)).stdout, '');
    assert.equal(hook('syntax-check.mjs', inDir(copilotTool('Edit', {}), dir)).text, NOT_CHECKED('syntax-check'));
  });

  it('a moved file that does not parse: new path and line number only', () => {
    const dir = folder({ 'secrets/real.mjs': 'x', 'b.mjs': 'export const HIDDEN_VALUE = ;\n' });
    const r = hook('syntax-check.mjs', inDir(copilotPatch(patchText('*** Update File: a.mjs', '*** Move to: b.mjs')), dir));
    assert.match(r.text, /b\.mjs:1 does not parse/);
    assert.doesNotMatch(r.everything, /HIDDEN_VALUE|SyntaxError/);
  });

  const hang = () => {
    const file = path.join(folder(), 'hang.cjs');
    fs.writeFileSync(file, "if (process.execArgv.includes('--check')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);\n");
    return { NODE_OPTIONS: `--require ${JSON.stringify(file.split(path.sep).join('/'))}`, SYNTAX_CHECK_TIMEOUT_MS: '1500' };
  };

  it('a hung check and the files after the deadline are named as not checked, ten names and a count', () => {
    const names = Array.from({ length: 13 }, (_, i) => `h${String(i).padStart(2, '0')}.mjs`);
    const dir = folder(Object.fromEntries(names.map((n) => [n, 'export {};\n'])));
    const started = Date.now();
    const r = hook('syntax-check.mjs', inDir(copilotPatch(addFiles(Object.fromEntries(names.map((n) => [n, 'x'])))), dir), { env: hang() });
    assert.ok(Date.now() - started < 9000);
    assert.match(r.text, /^⚠ syntax-check: did not finish; NOT checked: .*h00\.mjs/);
    assert.match(r.text, /h09\.mjs \(\+3 more\)$/);
  });

  it('one hung file: Claude Code stays silent as before, Copilot names it', () => {
    const dir = folder({ 'one.mjs': 'export {};\n' });
    const env = hang();
    assert.equal(hook('syntax-check.mjs', claudeTool('Edit', { file_path: path.join(dir, 'one.mjs') }), { env }).stdout, '');
    assert.match(hook('syntax-check.mjs', inDir(copilotTool('Write', { path: 'one.mjs', file_text: 'x' }), dir), { env }).text, /NOT checked: .*one\.mjs/);
  });

  it('started by the registered shell string, with the real limits: three hung checks end inside the registered timeout', () => {
    const entry = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude', 'settings.json'), 'utf8'))
      .hooks.PostToolUse.flatMap((g) => g.hooks).find((h) => h.powershell.includes('syntax-check'));
    const names = ['h1.mjs', 'h2.mjs', 'h3.mjs'];
    const dir = folder(Object.fromEntries(names.map((n) => [n, 'export {};\n'])));
    const payload = inDir(copilotPatch(addFiles(Object.fromEntries(names.map((n) => [n, 'x'])))), dir);
    const [exe, args] = process.platform === 'win32'
      ? ['powershell', ['-NoProfile', '-NonInteractive', '-Command', entry.powershell]] : ['bash', ['-c', entry.bash]];
    const started = Date.now();
    const r = spawnSync(exe, args, { cwd: REPO_ROOT, input: JSON.stringify(payload), encoding: 'utf8', windowsHide: true,
      env: { ...process.env, SYNTAX_CHECK_HOOK_DISABLE: '', NODE_OPTIONS: hang().NODE_OPTIONS } });
    const ms = Date.now() - started;
    assert.equal(r.status, 0, r.stderr);
    assert.match(JSON.parse(r.stdout).additionalContext, /NOT checked: .*h1\.mjs.*h2\.mjs.*h3\.mjs/);
    const deadline = Number(/const DEADLINE_MS = (\d+);/.exec(fs.readFileSync(path.join(REPO_ROOT, '.claude', 'hooks', 'syntax-check.mjs'), 'utf8'))?.[1]);
    assert.ok(deadline <= entry.timeout * 1000 - 1500, `${deadline} ms leaves no room to start inside ${entry.timeout} s`);
    // Without the shared deadline three checks take over 15 s. A busy machine may use part of the difference.
    assert.ok(ms < 14_500, `took ${ms} ms`);
  });

  it('a check that fails without a SyntaxError is no verdict: not checked, and silent in Claude Code', () => {
    const preload = path.join(folder(), 'denied.cjs');
    fs.writeFileSync(preload, "if (process.execArgv.includes('--check')) { require('node:fs').writeSync(2, 'Error: EACCES: permission denied\\n'); process.exit(1); }\n");
    const env = { NODE_OPTIONS: `--require ${JSON.stringify(preload.split(path.sep).join('/'))}` };
    const dir = folder({ 'one.mjs': 'export {};\n' });
    const r = hook('syntax-check.mjs', inDir(copilotTool('Write', { path: 'one.mjs', file_text: 'x' }), dir), { env });
    assert.match(r.text, /^⚠ syntax-check: did not finish; NOT checked: .*one\.mjs$/);
    assert.equal(hook('syntax-check.mjs', claudeTool('Edit', { file_path: path.join(dir, 'one.mjs') }), { env }).stdout, '');
  });

  it('the override can only lower the limits', () => {
    const dir = folder({ 'a.mjs': BROKEN });
    const r = hook('syntax-check.mjs', inDir(copilotTool('Write', { path: 'a.mjs', file_text: 'x' }), dir), { env: { SYNTAX_CHECK_TIMEOUT_MS: 'junk' } });
    assert.match(r.text, /a\.mjs does not parse/);
  });
});

describe('INC-001: a sensitive file among ordinary ones', () => {
  const SECRET = 'const HIDDEN_VALUE = ; try { x() } catch {}';
  function cases() {
    const dir = folder({ 'secrets/s.mjs': SECRET, 'bad.mjs': `${TRIGGER}\nexport const a = ;\n`, 'moved.mjs': SECRET });
    fs.symlinkSync(path.join(dir, 'secrets'), path.join(dir, 'link'), 'junction');
    const bad = ['*** Add File: bad.mjs', `+${TRIGGER}`];
    return { dir, list: {
      'by name': patchText('*** Update File: secrets/s.mjs', '@@', `+${SECRET}`, ...bad),
      'through a link': patchText('*** Update File: link/s.mjs', '@@', `+${SECRET}`, ...bad),
      'as a move source': patchText('*** Update File: link/old.mjs', '*** Move to: moved.mjs', '@@', `+${SECRET}`, ...bad),
      'moved then updated': patchText('*** Update File: secrets/old.mjs', '*** Move to: moved.mjs', '*** Update File: moved.mjs', '@@', `+${SECRET}`, ...bad),
      'moved twice': patchText('*** Update File: secrets/old.mjs', '*** Move to: mid.mjs', '*** Update File: mid.mjs', '*** Move to: moved.mjs', '@@', `+${SECRET}`, ...bad),
    } };
  }
  for (const name of ['by name', 'through a link', 'as a move source', 'moved then updated', 'moved twice']) {
    it(`${name}: the ordinary file is reported and nothing of the sensitive one appears`, () => {
      const { dir, list } = cases();
      for (const h of ['quickfix-scan.mjs', 'syntax-check.mjs']) {
        const r = hook(h, inDir(copilotPatch(list[name]), dir));
        assert.match(r.text, /bad\.mjs/, h);
        assert.doesNotMatch(r.everything, /HIDDEN_VALUE|s\.mjs|moved\.mjs|old\.mjs/, h);
      }
    });
  }
});

describe('synced-copy guard', () => {
  const root = () => {
    const r = install();
    execFileSync('git', ['init', '-q'], { cwd: r, env: sanitizeGitEnv(process.env) });
    fs.writeFileSync(path.join(r, '.gitignore'), 'scripts/.claude-skills/\n');
    return r;
  };
  const SYNCED = 'scripts/.claude-skills/cross-skill.mjs';
  const guard = (r, payload) => hook('synced-copy-guard.mjs', { ...payload, cwd: r, hook_event_name: 'PreToolUse' }, { root: r });

  it("denies Copilot's edit object, an indented header and a header hidden behind a CR, in Copilot's shape", () => {
    const r = root();
    for (const payload of [
      copilotTool('Edit', { path: SYNCED, old_str: 'a', new_str: 'b' }),
      copilotPatch(patchText('*** Add File: n.mjs', '+a', `\t*** Delete File: ${SYNCED}`)),
      copilotPatch(patchText('*** Add File: n.mjs', `+a\r*** Delete File: ${SYNCED}`)),
    ]) assert.equal(guard(r, payload).out?.permissionDecision, 'deny');
  });

  it('warns in the host shape when it cannot read an edit, with no protected path in sight', () => {
    const r = root();
    assert.match(guard(r, copilotTool('Edit', { nothing: 1 })).out.additionalContext, /NOT checked/);
    assert.match(guard(r, localTool('apply_patch', { input: '*** Add File: a\n+x' })).out.systemMessage, /NOT checked/);
    assert.match(guard(r, localTool('apply_patch', { input: patchText('*** Add File: a', '+x\ry') })).out.systemMessage, /NOT checked/);
  });

  it('is silent for every Local tool that is not an edit, and for an ordinary edit', () => {
    const r = root();
    for (const payload of [
      localTool('read_file', { filePath: SYNCED }), localTool('run_in_terminal', { command: `cat ${SYNCED}` }),
      localTool('create_file', { filePath: 'a.mjs', content: 'x' }),
    ]) assert.equal(guard(r, payload).stdout, '', payload.tool_name);
  });

  it('without a usable library: every VS Code edit is warned about, in the host shape', () => {
    const r = root();
    const lib = path.join(r, 'scripts', '.claude-skills', 'lib', 'hook-host.mjs');
    for (const source of ['export const = ;', 'export const nothing = 1;']) {
      fs.writeFileSync(lib, source);
      assert.match(guard(r, copilotTool('Edit', { nothing: 1 })).out?.additionalContext ?? '', /NOT checked/);
      assert.match(guard(r, localTool('create_file', null)).out?.systemMessage ?? '', /NOT checked/);
      assert.match(guard(r, copilotTool('Edit', { path: SYNCED })).out?.additionalContext ?? '', /NOT checked/);
      // The first look may miss a path, so an edit that seems ordinary is not cleared either.
      assert.match(guard(r, copilotTool('Write', { path: 'a.mjs', file_text: 'x' })).out?.additionalContext ?? '', /NOT checked/);
      assert.equal(guard(r, localTool('read_file', {})).stdout, '');
      assert.equal(guard(r, copilotTool('Bash', { command: 'x' })).stdout, '');
      assert.equal(guard(r, claudeTool('Edit', {})).stdout, '');
      assert.equal(guard(r, claudeTool('Edit', { file_path: 'a.mjs' })).stdout, '');
      assert.match(guard(r, claudeTool('Edit', { file_path: SYNCED })).out.systemMessage, /NOT checked/);
    }
  });

  it('with a library that has no readToolEvent: every edit warns, a read stays silent', () => {
    const r = root();
    fs.writeFileSync(path.join(r, 'scripts', '.claude-skills', 'lib', 'hook-host.mjs'), "export const detectHookHost = () => 'vscode-local';\n");
    assert.match(guard(r, copilotPatch(patchText('*** Add File: n', '+a', `  *** Delete File: ${SYNCED}`))).text, /NOT checked/);
    assert.equal(guard(r, localTool('read_file', { filePath: SYNCED })).stdout, '');
    assert.match(guard(r, localTool('create_file', { filePath: 'a.mjs', content: 'x' })).text, /NOT checked/);
  });
});

describe('a checker library that is missing, outdated or throws', () => {
  const CASES = {
    missing: null,
    outdated: 'export const resolveAndClassify = () => ({ category: null });\n',
    throws: "export const classifyEditedFiles = () => { throw new Error('x'); };\n",
  };
  for (const [state, source] of Object.entries(CASES)) {
    it(`sensitive-paths ${state}: VS Code hears "NOT checked", Claude Code stays silent, and nothing is read`, () => {
      const root = install();
      const lib = path.join(root, 'scripts', '.claude-skills', 'lib', 'sensitive-paths.mjs');
      if (source) fs.writeFileSync(lib, source);
      else fs.rmSync(lib, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
      fs.writeFileSync(path.join(root, 'a.mjs'), BROKEN);
      const text = `*** Begin Patch\n*** Add File: a.mjs\n+${TRIGGER}\n*** End Patch`;
      for (const name of ['quickfix-scan', 'syntax-check']) {
        for (const payload of [copilotPatch(text), localTool('apply_patch', { input: text })]) {
          assert.equal(hook(`${name}.mjs`, inDir(payload, root), { root }).text, NOT_CHECKED(name), name);
        }
        assert.equal(hook(`${name}.mjs`, claudeTool('Write', { file_path: path.join(root, 'a.mjs'), content: TRIGGER }), { root }).stdout, '', name);
      }
    });
  }
});

describe('an old library without readToolEvent', () => {
  it("counts as absent: the stderr line, and Claude's shape still works", () => {
    const root = install(['scripts', 'lib']);
    const lib = path.join(root, 'scripts', 'lib');
    fs.writeFileSync(path.join(lib, 'hook-host.mjs'), "export const detectHookHost = () => 'claude-code';\nexport const normaliseToolEvent = () => null;\n");
    const file = path.join(root, 'a.mjs');
    fs.writeFileSync(file, BROKEN);
    const edit = claudeTool('Edit', { file_path: file, new_string: TRIGGER });
    for (const [name, expected] of [['quickfix-scan.mjs', /empty-catch/], ['syntax-check.mjs', /does not parse/]]) {
      const r = hook(name, edit, { root });
      assert.match(r.out?.systemMessage ?? '', expected, name);
      assert.match(r.stderr, /hook-host unavailable — legacy Claude path/, name);
    }
    const nudge = hook('bash-grep-nudge.mjs', claudeTool('Bash', { command: 'rg x' }), { root });
    assert.equal(nudge.out.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(nudge.stderr, /hook-host unavailable/);
  });
});

describe('consumer layout', () => {
  it('the hooks find their libraries under scripts/.claude-skills/lib and report the same', () => {
    const root = install();
    fs.writeFileSync(path.join(root, 'a.mjs'), BROKEN);
    fs.writeFileSync(path.join(root, 'b.mjs'), BROKEN);
    const payload = inDir(copilotPatch(addFiles({ 'a.mjs': TRIGGER, 'b.mjs': TRIGGER })), root);
    assert.match(hook('quickfix-scan.mjs', payload, { root }).text, /a\.mjs[\s\S]*b\.mjs/);
    assert.match(hook('syntax-check.mjs', payload, { root }).text, /a\.mjs does not parse[\s\S]*b\.mjs does not parse/);
  });
});

describe('bash-grep-nudge wording', () => {
  it('names grep (or rg) for Copilot, in the dialect of the platform', () => {
    const r = hook('bash-grep-nudge.mjs', load('copilot', 'pretooluse.bash.json'));
    const reason = r.out.permissionDecisionReason;
    assert.match(reason, /use the grep \(or rg\) tool instead/);
    assert.match(reason, process.platform === 'win32' ? /^PowerShell / : /^Bash /);
  });
});
