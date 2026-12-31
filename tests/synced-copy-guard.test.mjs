/**
 * @fileoverview The synced-copy guard, driven as Claude Code drives it: the hook registered in `.claude/settings.json`
 * is spawned with a real PreToolUse payload against throwaway git repositories in both layouts.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { execFileSync, spawnSync } from '../scripts/lib/child-process.mjs';
import { sanitizeGitEnv } from '../scripts/lib/git-env-sanitize.mjs';
import { decideSyncedCopyEdit } from '../scripts/lib/synced-copy-guard.mjs';
import { getSyncClosure } from '../scripts/lib/sync-inventory.mjs';
import { sourceRelToDestRel } from '../scripts/lib/sync-path-map.mjs';
import { buildOwnedSidecar } from '../scripts/lib/sync-owned-sidecar.mjs';
import { copyLibClosure, libClosureOf } from './helpers/lib-closure.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOK_NAME = 'synced-copy-guard.mjs';
const LIB_ENTRIES = ['scripts/lib/synced-copy-guard.mjs', 'scripts/lib/hook-host.mjs'];

const PROJECT_DIR = '${CLAUDE_PROJECT_DIR}';

/** The registration as shipped: the matcher, and the executable and arguments Claude Code starts without a shell. */
function registration() {
  const settings = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude', 'settings.json'), 'utf-8'));
  const group = settings.hooks.PreToolUse.find((g) => g.hooks.some((h) => h.args?.[0].endsWith(HOOK_NAME)));
  assert.ok(group, 'the guard is registered under PreToolUse, in exec form');
  const { command, args } = group.hooks.find((h) => h.args?.[0].endsWith(HOOK_NAME));
  return { matcher: group.matcher, command, argsIn: (root) => args.map((a) => a.replace(PROJECT_DIR, root)) };
}

let tmp;
let source;
let consumer;

function write(root, rel, text = 'x\n') {
  const p = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  return p;
}

/** A git repo with the registered hook installed; `libDir` null leaves the tooling tree out. */
function makeRepo(name, { libDir, packageName }) {
  const root = path.join(tmp, name);
  fs.mkdirSync(root, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: root, env: sanitizeGitEnv(process.env) });
  write(root, 'package.json', JSON.stringify({ name: packageName }));
  write(root, `.claude/hooks/${HOOK_NAME}`, fs.readFileSync(path.join(REPO_ROOT, '.claude', 'hooks', HOOK_NAME), 'utf-8'));
  if (libDir) for (const entry of LIB_ENTRIES) copyLibClosure(entry, path.join(root, ...libDir.split('/')));
  return root;
}

function makeSource(name) {
  const root = makeRepo(name, { libDir: 'scripts/lib', packageName: 'claude-engineering-skills' });
  for (const rel of [
    'skills/plan/SKILL.md', '.claude/skills/plan/SKILL.md', '.claude/skills/plan/references/shared.md',
    'docs/audit/shared-references/shared.md', '.claude/skills/hand-made/SKILL.md',
  ]) write(root, rel);
  return root;
}

function makeConsumer(name, { libDir = 'scripts/.claude-skills/lib', sidecar = true } = {}) {
  const root = makeRepo(name, { libDir, packageName: 'some-consumer' });
  write(root, '.gitignore', 'scripts/.claude-skills/\n');
  write(root, 'scripts/.claude-skills/cross-skill.mjs');
  for (const skill of ['plan', 'held', 'blocked', 'mine']) write(root, `.claude/skills/${skill}/SKILL.md`);
  write(root, 'src/app.mjs');
  write(root, '.sync-overrides.json', JSON.stringify({
    version: 1,
    overrides: [{ path: '.claude/skills/held/SKILL.md', reason: 'local variant' }],
    blocks: [{ path: '.claude/skills/blocked/SKILL.md', slot: 'extra', from: '.sync-blocks/extra.md', reason: 'repo rule' }],
  }));
  if (sidecar) {
    write(root, 'scripts/.sync-owned.json', JSON.stringify(buildOwnedSidecar([
      '.claude/skills/plan/SKILL.md', '.claude/skills/held/SKILL.md', '.claude/skills/blocked/SKILL.md',
      'scripts/.claude-skills/cross-skill.mjs',
    ])));
  }
  return root;
}

/** Run the registered command in `root`. `cwd` is what the payload reports. */
function run(root, filePath, { tool = 'Edit', cwd = root, env = {}, stdin } = {}) {
  const field = tool === 'NotebookEdit' ? 'notebook_path' : 'file_path';
  const payload = { transcript_path: 't', hook_event_name: 'PreToolUse', tool_name: tool, cwd, tool_input: { [field]: filePath } };
  const { command, argsIn } = registration();
  const r = spawnSync(command, argsIn(root), {
    cwd, input: stdin ?? JSON.stringify(payload), encoding: 'utf-8',
    env: { ...sanitizeGitEnv(process.env), SYNCED_COPY_GUARD_DISABLE: '', ...env },
  });
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  return {
    out,
    denied: out?.hookSpecificOutput?.permissionDecision === 'deny',
    reason: out?.hookSpecificOutput?.permissionDecisionReason ?? '',
    warning: out?.systemMessage ?? '',
  };
}

describe('synced-copy guard', () => {
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'synced-guard-'));
    source = makeSource('source');
    consumer = makeConsumer('consumer');
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));

  describe('source-repo layout', () => {
    it('refuses a generated skill copy and names the source and the command', () => {
      const r = run(source, path.join(source, '.claude', 'skills', 'plan', 'SKILL.md'));
      assert.ok(r.denied);
      assert.match(r.reason, /Edit the source skills\/plan\/SKILL\.md instead, then run: npm run skills:regenerate/);
    });
    it('names the canonical file for a shared reference', () => {
      const r = run(source, '.claude/skills/plan/references/shared.md', { tool: 'Write' });
      assert.match(r.reason, /docs\/audit\/shared-references\/shared\.md/);
    });
    it('passes an ordinary edit, a source edit and a hand-made skill with no output', () => {
      for (const rel of ['skills/plan/SKILL.md', 'package.json', '.claude/skills/hand-made/SKILL.md', 'scripts/.claude-skills/stray.mjs']) {
        assert.equal(run(source, rel).out, null, rel);
      }
    });
    it('is case-insensitive and follows `..` segments', () => {
      assert.ok(run(source, 'skills/../.claude/Skills/plan/SKILL.md').denied);
    });
  });

  describe('consumer layout', () => {
    it('refuses every registered tool on a synced script, including a new file', () => {
      const tools = registration().matcher.split('|');
      assert.deepEqual(tools, ['Edit', 'Write', 'NotebookEdit']);
      for (const tool of tools) {
        const r = run(consumer, 'scripts/.claude-skills/cross-skill.mjs', { tool });
        assert.ok(r.denied, tool);
        assert.match(r.reason, /Fix scripts\/cross-skill\.mjs in claude-engineering-skills/);
        assert.match(r.reason, /upstream report --affected-path scripts\/\.claude-skills\/cross-skill\.mjs/);
      }
      assert.ok(run(consumer, 'scripts/.claude-skills/lib/brand-new.mjs', { tool: 'Write' }).denied);
    });
    it('passes a NEW file in a synced skill folder on purpose: it is the consumer\'s own, and no sync overwrites it', () => {
      assert.equal(run(consumer, '.claude/skills/plan/hook-check.md', { tool: 'Write' }).out, null);
      assert.ok(run(consumer, 'scripts/.claude-skills/hook-check.mjs', { tool: 'Write' }).denied, 'the tooling folder is wholly upstream');
    });
    it('refuses a synced skill', () => {
      assert.match(run(consumer, '.claude/skills/plan/SKILL.md').reason, /synced copy/);
    });
    it('passes the consumer\'s own file, own skill and a whole-file hold', () => {
      for (const rel of ['src/app.mjs', '.claude/skills/mine/SKILL.md', '.claude/skills/held/SKILL.md']) {
        assert.equal(run(consumer, rel).out, null, rel);
      }
    });
    it('refuses a SKILL.md carrying a declared block, naming the fragment to edit', () => {
      const r = run(consumer, '.claude/skills/blocked/SKILL.md');
      assert.ok(r.denied);
      assert.match(r.reason, /\.sync-blocks\/extra\.md/);
    });
    it('never puts an unsafe path inside the copyable command', () => {
      const r = run(consumer, 'scripts/.claude-skills/a $(x).mjs', { tool: 'Write' });
      assert.match(r.reason, /--affected-path THE_PATH \(where THE_PATH is "/);
    });
    it('judges an edit into another checkout by that checkout', () => {
      const r = run(source, path.join(consumer, 'scripts', '.claude-skills', 'cross-skill.mjs'));
      assert.match(r.reason, /synced copy/);
    });
    it('follows a dangling link to a folder that does not exist yet', () => {
      fs.symlinkSync(path.join(consumer, 'scripts', '.claude-skills', 'not-yet'), path.join(consumer, 'dangling'), 'junction');
      assert.ok(run(consumer, 'dangling/new.mjs', { tool: 'Write' }).denied);
    });
    it('follows a linked directory into a protected folder', () => {
      fs.symlinkSync(path.join(consumer, 'scripts', '.claude-skills'), path.join(consumer, 'alias'), 'junction');
      assert.ok(run(consumer, 'alias/cross-skill.mjs').denied);
    });
  });

  describe('VS Code chat tools', () => {
    const SYNCED = '.claude/skills/plan/SKILL.md';
    const patch = (...lines) => ({ input: ['*** Begin Patch', ...lines, '*** End Patch'].join('\n') });
    const TOOLS = {
      create_file: (p) => ({ filePath: p, content: 'x' }),
      replace_string_in_file: (p) => ({ filePath: p, oldString: 'x', newString: 'y' }),
      insert_edit_into_file: (p) => ({ filePath: p, code: 'y' }),
      edit_notebook_file: (p) => ({ filePath: p, newCode: 'y' }),
      multi_replace_string_in_file: (p) => ({ replacements: [{ filePath: 'src/app.mjs', oldString: 'x', newString: 'y' }, { filePath: p, oldString: 'x', newString: 'y' }] }),
      apply_patch: (p) => patch('*** Update File: src/app.mjs', '@@', '-x', '+y', `*** Update File: ${p}`, '@@', '-x', '+y'),
    };
    const local = (tool_name, tool_input, root = consumer) => run(root, 'unused', { stdin: JSON.stringify({
      timestamp: 't', transcript_path: 't', hook_event_name: 'PreToolUse', tool_name, cwd: root, tool_input }) });
    for (const [tool, input] of Object.entries(TOOLS)) {
      it(`${tool}: refuses a synced copy, relative or absolute, and passes an ordinary file`, () => {
        assert.ok(local(tool, input(SYNCED)).denied);
        assert.ok(local(tool, input(path.join(consumer, ...SYNCED.split('/')))).denied);
        assert.equal(local(tool, input('src/other.mjs')).out, null);
      });
    }
    it('refuses a patch that moves a file onto a synced copy, and ignores a header that is only content', () => {
      assert.ok(local('apply_patch', patch('*** Update File: src/app.mjs', `*** Move to: ${SYNCED}`)).denied);
      assert.equal(local('apply_patch', patch('*** Update File: src/app.mjs', '@@', `+*** Update File: ${SYNCED}`)).out, null);
    });
    it('follows a patch path through a linked folder into a protected one', () => {
      fs.symlinkSync(path.join(consumer, '.claude', 'skills', 'plan'), path.join(consumer, 'plan-link'), 'junction');
      assert.ok(local('apply_patch', TOOLS.apply_patch('plan-link/SKILL.md')).denied);
    });
    it('a patch path that cannot be resolved is allowed, and says it was not checked', () => {
      const r = local('apply_patch', TOOLS.apply_patch('bad\0name/x.md'));
      assert.equal(r.denied, false);
      assert.match(r.warning, /NOT checked/);
    });
    it('Copilot sends the same patch as an Edit whose input is the text itself: refused in its own shape', () => {
      const copilotEdit = (text) => run(consumer, 'unused', { stdin: JSON.stringify({
        hook_event_name: 'PreToolUse', session_id: 's', timestamp: 't', cwd: consumer, tool_use_id: 'u', tool_name: 'Edit', tool_input: text }) });
      const r = copilotEdit(TOOLS.apply_patch(SYNCED).input);
      assert.equal(r.out?.permissionDecision, 'deny');
      assert.match(r.out.permissionDecisionReason, /skills\/plan\/SKILL\.md/);
      assert.equal(copilotEdit(TOOLS.apply_patch('src/other.mjs').input).out, null);
    });
    it('with a broken host module an ordinary patch stays silent and a protected one warns', () => {
      const root = makeConsumer('no-host-local');
      write(root, 'scripts/.claude-skills/lib/hook-host.mjs', 'export const = ;');
      assert.equal(local('apply_patch', TOOLS.apply_patch('src/other.mjs'), root).out, null);
      assert.match(local('apply_patch', TOOLS.apply_patch(SYNCED), root).warning, /NOT checked/);
    });
  });

  describe('failure is open and loud', () => {
    it('a missing tooling tree allows the edit and says it was not checked', () => {
      const bare = makeConsumer('unhydrated', { libDir: null });
      const r = run(bare, '.claude/skills/plan/SKILL.md');
      assert.equal(r.denied, false);
      assert.match(r.warning, /NOT checked|not checked/i);
      assert.equal(run(bare, 'src/app.mjs').out, null, 'control: an ordinary edit stays silent');
    });
    it('unparseable stdin warns', () => {
      assert.match(run(consumer, 'x', { stdin: 'not json' }).warning, /NOT checked/);
    });
    it('a consumer with no sidecar warns on a skill; an unrelated repo is silent', () => {
      const noSidecar = makeConsumer('no-sidecar', { sidecar: false });
      assert.match(run(noSidecar, '.claude/skills/plan/SKILL.md').warning, /NOT checked/);
      const plain = makeRepo('plain', { libDir: 'scripts/lib', packageName: 'plain' });
      write(plain, '.claude/skills/x/SKILL.md');
      assert.equal(run(plain, '.claude/skills/x/SKILL.md').out, null);
    });
    it('an invalid overrides file warns instead of refusing a possible hold', () => {
      const bad = makeConsumer('bad-overrides');
      write(bad, '.sync-overrides.json', '{');
      assert.match(run(bad, '.claude/skills/plan/SKILL.md').warning, /overrides/);
    });
    it('warns when git could not classify a tooling file the sidecar does not list', () => {
      const createOracle = () => ({ isUpstreamOwned: () => false, sources: ['sync-sidecar'] });
      const verdict = decideSyncedCopyEdit({ repoRoot: consumer, relPath: 'scripts/.claude-skills/new.mjs' }, { createOracle });
      assert.equal(verdict.decision, 'allow');
      assert.match(verdict.warning, /gitignore ownership source could not answer/);
    });
    it('an unreadable or wrong-shaped sidecar warns', () => {
      for (const [name, text] of [['sidecar-junk', '{'], ['sidecar-shape', '{"version":1,"paths":[1]}']]) {
        const root = makeConsumer(name, { sidecar: false });
        write(root, 'scripts/.sync-owned.json', text);
        assert.match(run(root, '.claude/skills/plan/SKILL.md').warning, /NOT checked/, name);
      }
    });
    it('an inaccessible source directory is an error, never "no such skill"', () => {
      const stat = () => { throw Object.assign(new Error('denied'), { code: 'EACCES' }); };
      assert.throws(() => decideSyncedCopyEdit({ repoRoot: source, relPath: '.claude/skills/plan/SKILL.md' }, { stat }), /denied/);
    });
    it('a broken host module warns on a protected path, for every path field, and not on an ordinary one', () => {
      const root = makeConsumer('no-host');
      write(root, 'scripts/.claude-skills/lib/hook-host.mjs', 'export const = ;');
      for (const field of ['file_path', 'filePath', 'path']) {
        const stdin = JSON.stringify({ tool_name: 'Write', cwd: root, tool_input: { [field]: '.claude/skills/plan/SKILL.md' } });
        assert.match(run(root, 'unused', { stdin }).warning, /NOT checked/, field);
      }
      assert.equal(run(root, 'src/app.mjs').out, null);
    });
    it('the disable variable turns it off', () => {
      assert.equal(run(consumer, 'scripts/.claude-skills/cross-skill.mjs', { env: { SYNCED_COPY_GUARD_DISABLE: '1' } }).out, null);
    });
  });

  describe('it reaches consumers', () => {
    it('the registered command refuses a synced copy in a tree built from the sync closure', () => {
      const root = path.join(tmp, 'synced');
      fs.mkdirSync(root);
      execFileSync('git', ['init', '-q'], { cwd: root, env: sanitizeGitEnv(process.env) });
      for (const rel of getSyncClosure().files) {
        const from = path.join(REPO_ROOT, rel);
        if (rel.startsWith('.claude/skills/') || !fs.existsSync(from)) continue;
        const to = path.join(root, sourceRelToDestRel(rel));
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(from, to);
      }
      write(root, '.gitignore', 'scripts/.claude-skills/\n');
      const payload = { transcript_path: 't', tool_name: 'Edit', cwd: root, tool_input: { file_path: 'scripts/.claude-skills/cross-skill.mjs' } };
      const { command, argsIn } = registration();
      const r = spawnSync(command, argsIn(root), {
        cwd: root, input: JSON.stringify(payload), encoding: 'utf-8',
        env: { ...sanitizeGitEnv(process.env), SYNCED_COPY_GUARD_DISABLE: '' },
      });
      assert.equal(JSON.parse(r.stdout).hookSpecificOutput.permissionDecision, 'deny', r.stderr);
    });
    it('the hook and every library it loads are in the sync closure', () => {
      const shipped = new Set(getSyncClosure().files);
      assert.ok(shipped.has(`.claude/hooks/${HOOK_NAME}`));
      for (const entry of LIB_ENTRIES) {
        for (const rel of libClosureOf(entry)) assert.ok(shipped.has(`scripts/lib/${rel}`), rel);
      }
    });
  });
});
