// AI co-author lines are removed whichever tool wrote the commit (docs/plans/strip-ai-coauthor-lines.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from '../scripts/lib/child-process.mjs';
import { stripAiCoAuthors, isAiIdentity, squashBodyOverride } from '../scripts/lib/ai-coauthor.mjs';
import { installCommitMsgHook, commitMsgEpilogueLines, stripIfHooked } from '../scripts/lib/commit-msg-hook.mjs';
import { CONSUMER_REPOS } from '../scripts/lib/consumer-repos.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CLAUDE = 'Co-Authored-By: Claude Opus 5 (1M context) <noreply@anthropic.com>';
const HUMAN = 'Co-authored-by: Claude Dupont <claude.dupont@example.com>';
const BOT = 'Co-authored-by: dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>';
const ACTIONS = 'Co-authored-by: github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>';

const AI_LINES = [
  CLAUDE,
  'co-authored-by: claude <NOREPLY@ANTHROPIC.COM>',
  'Co-authored-by: claude[bot] <209825114+claude[bot]@users.noreply.github.com>',
  'Co-authored-by: Copilot <copilot@github.com>',
  'Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
  'Co-authored-by: copilot-swe-agent[bot] <198982749+Copilot@users.noreply.github.com>',
  'CO-AUTHORED-BY: Codex <noreply@openai.com>',
  'Co-authored-by: ChatGPT <noreply@openai.com>',
  'Co-authored-by: chatgpt-codex-connector[bot] <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>',
  'Co-authored-by: gemini-code-assist[bot] <176961590+gemini-code-assist[bot]@users.noreply.github.com>',
  'Co-authored-by: Cursor Agent <cursoragent@cursor.com>',
  'Co-authored-by: aider (gpt-5) <noreply@aider.chat>',
];

test('every known AI identity is removed, with the other lines byte for byte', () => {
  for (const line of AI_LINES) {
    const before = `feat: x\n\nbody é\t \n\n${line}\nAI-Models: claude,gpt\n`;
    assert.equal(stripAiCoAuthors(before), 'feat: x\n\nbody é\t \n\nAI-Models: claude,gpt\n', line);
  }
});

test('CRLF endings survive and a human, Dependabot or github-actions line stays', () => {
  const kept = `s\r\n\r\n${HUMAN}\r\n${BOT}\r\n${ACTIONS}\r\n`;
  assert.equal(stripAiCoAuthors(kept), kept);
  assert.equal(stripAiCoAuthors(`${kept}${CLAUDE}\r\n`), kept);
  // name alone or address alone is not an identity
  for (const line of ['Co-authored-by: Claude <claude@example.com>', 'Co-authored-by: Pat <noreply@anthropic.com>', `  ${CLAUDE}`]) {
    assert.equal(stripAiCoAuthors(`s\n\n${line}\n`), `s\n\n${line}\n`, line);
  }
  assert.equal(isAiIdentity('Copilot', 'someone@github.com'), false);
});

test('a message that would end up empty is left alone, so git does not abort', () => {
  for (const msg of [CLAUDE, `${CLAUDE}\n# comment\n`]) assert.equal(stripAiCoAuthors(msg), msg);
});

// ── real git ────────────────────────────────────────────────────────────────
const ENV = (() => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(os.tmpdir(), 'ces-no-global-gitconfig'), GIT_CONFIG_NOSYSTEM: '1' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX']) delete env[k];
  return env;
})();
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
const message = (cwd) => git(cwd, 'log', '-1', '--format=%B').trimEnd();
const commit = (cwd, msg, ...extra) => git(cwd, 'commit', '--allow-empty', '-q', '-m', msg, ...extra);

function makeRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ces coauthor '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'T');
  git(dir, 'config', 'user.email', 't@example.com');
  return dir;
}

/** What a sync puts in a consumer: the script and its import closure. */
function hydrate(dir) {
  const tool = path.join(dir, 'scripts', '.claude-skills');
  for (const rel of ['commit-msg-strip.mjs', 'lib/ai-coauthor.mjs', 'lib/cli-entry.mjs', 'lib/help-guard-run.mjs', 'lib/help-guard.mjs']) {
    fs.mkdirSync(path.dirname(path.join(tool, rel)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts', rel), path.join(tool, rel));
  }
}
const repoEntry = (dir, extra = {}) => ({ name: 'demo', alias: 'demo', path: dir, stripAiCoAuthors: true, ...extra });

test('installed hook: git commit and --amend drop the line in every position', (t) => {
  const dir = makeRepo(t);
  hydrate(dir);
  assert.equal(installCommitMsgHook(repoEntry(dir)).action, 'installed');
  commit(dir, `subject only\n${CLAUDE}`);
  assert.equal(message(dir), 'subject only');
  commit(dir, `s\n\n${CLAUDE}\n\nmore body`);
  assert.equal(message(dir), 's\n\nmore body');
  commit(dir, `s\n\nbody\n\n${HUMAN}\n${CLAUDE}\n${BOT}\nAI-Gate: not-run`);
  assert.equal(message(dir), `s\n\nbody\n\n${HUMAN}\n${BOT}\nAI-Gate: not-run`);
  commit(dir, `amended\n\n${CLAUDE}`, '--amend');
  assert.equal(message(dir), 'amended');
  commit(dir, CLAUDE);   // only the line: kept, and the commit goes through
  assert.equal(message(dir), CLAUDE);
});

test('a missing script does not block the commit', (t) => {
  const dir = makeRepo(t);
  installCommitMsgHook(repoEntry(dir));
  commit(dir, `s\n\n${CLAUDE}`);
  assert.equal(message(dir), `s\n\n${CLAUDE}`);
});

test('linked worktree without the synced tooling uses the main checkout; relative and absolute hooksPath work', (t) => {
  const dir = makeRepo(t);
  hydrate(dir);
  commit(dir, 'base');
  git(dir, 'config', 'core.hooksPath', path.join(dir, '.git', 'hooks'));
  assert.equal(installCommitMsgHook(repoEntry(dir)).action, 'installed');
  const wt = path.join(dir, 'wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
  commit(wt, `in worktree\n\n${CLAUDE}`);
  assert.equal(message(wt), 'in worktree');
  git(dir, 'config', 'core.hooksPath', 'own-hooks');
  assert.equal(installCommitMsgHook(repoEntry(dir)).action, 'installed');
  commit(dir, `relative\n\n${CLAUDE}`);
  assert.equal(message(dir), 'relative');
});

test("a consumer's own commit-msg hook is reported, never overwritten or removed", (t) => {
  const dir = makeRepo(t);
  const hook = path.join(dir, '.git', 'hooks', 'commit-msg');
  const own = '#!/bin/sh\necho mine >> "$1"\n';
  fs.writeFileSync(hook, own, { mode: 0o755 });
  const r = installCommitMsgHook(repoEntry(dir));
  assert.equal(r.action, 'skip');
  assert.match(r.error, /commit-msg-strip\.mjs/);
  assert.equal(installCommitMsgHook(repoEntry(dir), { uninstall: true }).action, 'skip');
  assert.equal(fs.readFileSync(hook, 'utf8'), own);
});

test('a hooks folder shared outside the repo is reported, not written', (t) => {
  const dir = makeRepo(t);
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-hooks-'));
  t.after(() => fs.rmSync(shared, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  git(dir, 'config', 'core.hooksPath', shared);
  assert.equal(installCommitMsgHook(repoEntry(dir)).action, 'skip');
  assert.deepEqual(fs.readdirSync(shared), []);
});

test('opt-in only: built-in targets are on, an entry without the field is not', (t) => {
  assert.ok(CONSUMER_REPOS.filter((r) => ['wine', 'ai'].includes(r.alias)).every((r) => r.stripAiCoAuthors === true));
  const dir = makeRepo(t);
  assert.equal(installCommitMsgHook(repoEntry(dir, { stripAiCoAuthors: undefined })), null);
  assert.deepEqual(commitMsgEpilogueLines([repoEntry(dir, { stripAiCoAuthors: false })]), []);
  assert.match(commitMsgEpilogueLines([repoEntry(dir)])[0], /hooks:install -- --target demo/);
  installCommitMsgHook(repoEntry(dir));
  assert.deepEqual(commitMsgEpilogueLines([repoEntry(dir)]), []);
});

test('the helpers strip only where the hook is installed', (t) => {
  const dir = makeRepo(t);
  const msg = `s\n\n${CLAUDE}\n`;
  assert.equal(stripIfHooked(msg, dir), msg);
  installCommitMsgHook(repoEntry(dir));
  assert.equal(stripIfHooked(msg, dir), 's\n\n');
});

test("CES's own committed hook strips, and is executable in the index", (t) => {
  const dir = makeRepo(t);
  fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
  for (const rel of ['commit-msg-strip.mjs', 'lib/ai-coauthor.mjs', 'lib/cli-entry.mjs', 'lib/help-guard-run.mjs', 'lib/help-guard.mjs']) {
    fs.copyFileSync(path.join(ROOT, 'scripts', rel), path.join(dir, 'scripts', rel));
  }
  fs.copyFileSync(path.join(ROOT, '.githooks', 'commit-msg'), path.join(dir, '.git', 'hooks', 'commit-msg'));
  fs.chmodSync(path.join(dir, '.git', 'hooks', 'commit-msg'), 0o755);
  commit(dir, `ces\n\n${CLAUDE}`);
  assert.equal(message(dir), 'ces');
  assert.match(git(ROOT, 'ls-files', '-s', '.githooks/commit-msg'), /^100755 /);
});

// ── squash body (ci-merge) ──────────────────────────────────────────────────
const author = (name, email, login) => ({ name, email, login });
const c = (headline, body, ...authors) => ({ messageHeadline: headline, messageBody: body, authors });
const louis = author('L', 'l@example.com', 'owner');

test('squash body: untouched when clean; rebuilt when a line or an AI author would reach main', () => {
  const view = (commits, body = 'pr text') => ({ commits, body, author: { login: 'owner' } });
  assert.equal(squashBodyOverride(view([c('a', 'x', louis)]), 'COMMIT_MESSAGES'), null);
  assert.equal(squashBodyOverride(view([c('a', `x\n\n${CLAUDE}`, louis)]), 'COMMIT_MESSAGES'), 'x\n');
  const aiAuthor = view([c('a', '', author('Claude', 'noreply@anthropic.com', null)), c('b', 'y', author('Pat', 'pat@example.com', 'pat'))]);
  assert.equal(squashBodyOverride(aiAuthor, 'COMMIT_MESSAGES'), '* a\n\n* b\n\ny\n\nCo-authored-by: Pat <pat@example.com>\n');
  assert.equal(squashBodyOverride(aiAuthor, 'PR_BODY'), 'pr text\n\nCo-authored-by: Pat <pat@example.com>\n');
});

test('squash body: an AI-only commit or PR body leaves no line behind; PR_BODY is judged on the PR body; prose does not drop a credit', () => {
  const only = { commits: [c('a', CLAUDE, louis)], body: '', author: { login: 'owner' } };
  assert.equal(squashBodyOverride(only, 'COMMIT_MESSAGES'), '');
  const prOnly = { commits: [c('a', 'x', louis)], body: `pr\n\n${CLAUDE}`, author: { login: 'owner' } };
  assert.equal(squashBodyOverride(prOnly, 'PR_BODY'), 'pr\n');
  assert.equal(squashBodyOverride(prOnly, 'COMMIT_MESSAGES'), null);
  const prose = { commits: [c('a', `ask <pat@example.com>\n\n${CLAUDE}`, author('Pat', 'pat@example.com', 'pat'))], author: { login: 'owner' } };
  assert.equal(squashBodyOverride(prose, 'COMMIT_MESSAGES'), 'ask <pat@example.com>\n\nCo-authored-by: Pat <pat@example.com>\n');
});

test('a ";" comment does not count as message, so git is not left with an empty one', () => {
  const msg = `${CLAUDE}\n; comment\n`;
  assert.equal(stripAiCoAuthors(msg), msg);
});

test('the chain line and CES hook work from a linked worktree without the tooling', (t) => {
  const dir = makeRepo(t);
  hydrate(dir);
  commit(dir, 'base');
  const hook = path.join(dir, '.git', 'hooks', 'commit-msg');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const chain = installCommitMsgHook(repoEntry(dir)).error.split('add: ')[1];
  fs.writeFileSync(hook, `#!/bin/sh\n${chain}\n`, { mode: 0o755 });
  const wt = path.join(dir, 'wt');
  git(dir, 'worktree', 'add', '-q', '-b', 'side', wt);
  commit(wt, `chained\n\n${CLAUDE}`);
  assert.equal(message(wt), 'chained');
});

test('a hooks folder that is a link to one outside the repo is not written', (t) => {
  const dir = makeRepo(t);
  const shared = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-hooks-'));
  t.after(() => fs.rmSync(shared, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  fs.symlinkSync(shared, path.join(dir, 'linked-hooks'), 'junction');
  git(dir, 'config', 'core.hooksPath', 'linked-hooks');
  assert.equal(installCommitMsgHook(repoEntry(dir)).action, 'skip');
  assert.deepEqual(fs.readdirSync(shared), []);
});
