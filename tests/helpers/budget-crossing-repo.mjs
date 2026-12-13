/**
 * Throwaway git repos for the second-crossing rule's tests: write files, commit at a chosen committer date, branch.
 * Dates are set through GIT_COMMITTER_DATE/GIT_AUTHOR_DATE, so every verdict is a function of the fixture, not the clock.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { gitFixtureEnv, makeRepoTemplate } from './fixtures.mjs';
import { initTempRepo, cleanupTempRepo } from './worktree-guard-args.mjs';
import { defaultRunGit } from '../../scripts/lib/budget-crossing/git.mjs';

export const CONFIG = '.audit-loop/budget-crossings.json';

/** `n` lines of distinct text (the file then measures n + 1 with a trailing newline, as split('\n') counts). */
export function lines(n, tag = 'x') {
  return `${Array.from({ length: n }, (_, i) => `// ${tag} ${i}`).join('\n')}\n`;
}

export function makeRepo(prefix = 'bc-', dir = initTempRepo(prefix)) {
  const git = (args, env = {}) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...gitFixtureEnv(), ...env } });
    if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  return {
    dir,
    run: defaultRunGit(dir),
    git,
    write(rel, content) {
      const abs = path.join(dir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`);
    },
    remove(rel) { fs.rmSync(path.join(dir, rel), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); },
    move(from, to) {
      fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
      git(['mv', from, to]);
    },
    commit(message, date) {
      git(['add', '-A']);
      git(['commit', '-q', '--allow-empty', '-m', message], { GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date });
      return git(['rev-parse', 'HEAD']);
    },
    cleanup() { cleanupTempRepo(dir); },
  };
}

/**
 * Build a seeded repo ONCE (the `build` callback gets a repo handle) and hand each test a private copy of it.
 * A copied .git holds no absolute paths, so a copy is a working repo (fixtures.mjs makeRepoTemplate).
 * @param {(repo: ReturnType<typeof makeRepo>) => void} build
 */
export function repoTemplate(build) {
  const instantiate = makeRepoTemplate((dir) => {
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, env: gitFixtureEnv() });
    for (const [k, v] of [['user.email', 'test@example.com'], ['user.name', 'Test'], ['commit.gpgsign', 'false']]) {
      spawnSync('git', ['config', k, v], { cwd: dir, env: gitFixtureEnv() });
    }
    build(makeRepo('bc-', dir));
  });
  return () => makeRepo('bc-', instantiate('bc-'));
}

const GATE_CLI = fileURLToPath(new URL('../../scripts/budget-crossing-gate.mjs', import.meta.url));

/** Run the budget-crossing gate CLI in `cwd`. */
export const runGateCli = (cwd, args, input) => spawnSync(process.execPath, [GATE_CLI, ...args], { cwd, input, encoding: 'utf8' });
