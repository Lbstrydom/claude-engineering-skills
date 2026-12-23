/**
 * The CES benchmark's start scripts and harness configs (docs/plans/ces-benchmark.md §2.3, §9 rows Wrapper, Time limit
 * and Step stamping). The scripts are run under bash against a stub gateway and a stub `claude`; no model is called.
 * The script tests need Linux (/proc, setsid) and are skipped on win32; the config tests run everywhere.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync, spawnSync } from '../scripts/lib/child-process.mjs';
import { SETTINGS, activeProfile } from '../scripts/lib/ces-benchmark/settings.mjs';

const CONFIG = fileURLToPath(new URL('../docs/research/ces-benchmark/config/', import.meta.url));
const read = (name) => fs.readFileSync(path.join(CONFIG, name), 'utf8');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const TASK = 'first line of the task\nsecond \'line\' with "quotes" and $HOME';

// ── configs (every OS) ──

const JUST_SOLVE = `Implement a program that 100% solves the specification. That is all you need to do.
{% if not is_continuation -%}
Use a virtual environment and ensure that a \`requirements.txt\` is present with any dependencies you need to solve the problem.
{% else -%}
Keep using the same virtual environment you started with, update \`requirements.txt\` with any new dependencies you need.
{% endif -%}

Your task is:
{{ spec.strip() }}
`;

const CES_ONLY_ENV = {
  OPENAI_BASE_URL: SETTINGS.baseUrls.OPENAI_BASE_URL,
  GOOGLE_GEMINI_BASE_URL: SETTINGS.baseUrls.GOOGLE_GEMINI_BASE_URL,
  OPENAI_API_KEY: 'ces-bench-placeholder',
  GEMINI_API_KEY: 'ces-bench-placeholder',
  OPENAI_AUDIT_MODEL: SETTINGS.reviewers.openai,
  FINAL_REVIEW_MODEL: SETTINGS.reviewers.google,
  BRIEF_MODEL_CLAUDE: 'claude-opus-5-6',
  BRIEF_MODEL_GEMINI: SETTINGS.reviewers.google,
  CLAUDE_FINAL_REVIEW_MODEL: 'claude-opus-5-6',
  META_ASSESS_MODEL: SETTINGS.reviewers.google,
  META_ASSESS_GPT_FALLBACK: SETTINGS.reviewers.openai,
  AUDIT_DB_URL: '',
  LEARNING_DISABLE: '1',
  AUDIT_CANARY: '1',
};

/** The two-level subset of YAML these files use: `key: value` and one level of indented keys. */
function flatYaml(text) {
  const out = {};
  let parent = '';
  for (const line of text.split('\n')) {
    const m = /^( *)([\w.-]+):(?: (.*))?$/.exec(line);
    if (!m) { assert.match(line, /^\s*(#.*)?$/, `unread line: ${line}`); continue; }
    if (!m[1]) parent = m[3] === undefined ? `${m[2]}.` : '';
    if (m[3] !== undefined) out[m[1] ? parent + m[2] : m[2]] = m[3].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

describe('harness configs', () => {
  const bare = flatYaml(read('bare.yaml'));
  const ces = flatYaml(read('ces.yaml'));

  it('the two agent files differ only in the binary and the CES-side environment', () => {
    const expected = { ...bare, binary: '/opt/ces/bin/ces-claude' };
    for (const [key, value] of Object.entries(CES_ONLY_ENV)) expected[`env.${key}`] = value;
    assert.deepEqual(ces, expected);
    assert.equal(bare.binary, '/opt/ces/bin/bench-claude');
    for (const key of Object.keys(CES_ONLY_ENV)) assert.ok(!(`env.${key}` in bare), `${key} on the bare side`);
  });

  it('version, limits and the shared environment equal the settings', () => {
    assert.deepEqual(bare, {
      type: 'claude_code',
      binary: '/opt/ces/bin/bench-claude',
      permission_mode: 'bypassPermissions',
      version: activeProfile(SETTINGS).claudeCodeVersion,
      docker_template: '/bench/config/image.docker.j2',
      timeout: String(SETTINGS.harnessTimeoutSeconds),
      max_output_tokens: String(SETTINGS.outputTokenLimit),
      'cost_limits.cost_limit': '0',
      'cost_limits.step_limit': '0',
      'cost_limits.net_cost_limit': '0',
      'env.ANTHROPIC_BASE_URL': SETTINGS.baseUrls.ANTHROPIC_BASE_URL,
      'env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1',
    });
  });

  it('each model profile has a model file at its list price and effort', () => {
    for (const [name, { model }] of Object.entries(SETTINGS.modelProfiles)) {
      const text = read(`${name}.yaml`);
      for (const line of [`internal_name: ${model}`, 'provider: anthropic', '  input: 4', '  output: 20',
        '  cache_read: 0.2', '  cache_write: 5', 'thinking_style: effort', `    thinking: ${SETTINGS.effort}`]) {
        assert.ok(text.split('\n').includes(line), `${name}.yaml lacks "${line}"`);
      }
    }
  });

  it('the CES task text is the stock text preceded by the /cycle line and the no-human sentence', () => {
    const lines = read('ces-solve.jinja').split('\n');
    assert.equal(lines[0], '/cycle --autonomous --no-persona --no-uxlock --no-ship --max-rounds 2');
    assert.equal(lines[1], 'no human is available; do not stop for confirmation');
    assert.equal(lines[2], '');
    assert.equal(lines.slice(3).join('\n'), JUST_SOLVE);
  });

  it('the scripts have LF line endings', () => {
    for (const name of ['bench-claude.sh', 'ces-claude.sh']) assert.ok(!read(name).includes('\r'), name);
  });
});

// ── scripts (Linux) ──

const BUNDLE = {
  '.claude/skills/cycle/SKILL.md': 'cycle skill\n',
  'AGENTS.md': 'agents\n',
  'scripts/.claude-skills/openai-audit.mjs': 'audit\n',
  'scripts/helper.txt': 'helper\n',
};

function write(root, rel, text, mode) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, mode ? { mode } : undefined);
  return file;
}

/** Every file, folder and link under `root`, with contents: two equal results mean nothing changed. */
function tree(root, rel = '') {
  return fs.readdirSync(path.join(root, rel), { withFileTypes: true })
    .filter((e) => e.name !== '.git')
    .flatMap((e) => {
      const name = path.posix.join(rel, e.name);
      if (e.isDirectory()) return [`${name}/`, ...tree(root, name)];
      if (e.isSymbolicLink()) return [`${name} -> ${fs.readlinkSync(path.join(root, name))}`];
      return [`${name}=${fs.readFileSync(path.join(root, name), 'base64')}`];
    })
    .sort();
}

const gone = (pid) => {
  try {
    const text = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    return 'ZX'.includes(text[text.lastIndexOf(')') + 2]);
  } catch { return true; }
};

/** Stop whatever a failed test left running. */
function killMarked(mark) {
  for (const pid of fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number)) {
    try {
      const vars = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
      if (pid !== process.pid && vars.includes(`CES_BENCH_MARK=${mark}`)) process.kill(pid, 'SIGKILL');
    } catch { /* gone, or not ours to read */ }
  }
}

/** A workspace, a bundle, the two scripts under their mounted names, a stub gateway and a stub claude. */
async function rig(t, { bundle = BUNDLE, manifestExtra = [], gateway = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ces-wrap-'));
  const dir = (name) => { const p = path.join(root, name); fs.mkdirSync(p, { recursive: true }); return p; };
  const r = { root, ws: dir('ws'), home: dir('home'), out: dir('out'), bin: dir('bin'), requests: [], remaining: 600 };
  for (const name of ['bench-claude', 'ces-claude']) write(r.bin, name, read(`${name}.sh`), 0o755);
  for (const [rel, text] of Object.entries(bundle)) write(root, `bundle/files/${rel}`, text);
  const manifest = [...Object.entries(bundle).map(([p, text]) => ({ path: p, sha256: sha(text) })), ...manifestExtra]
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  write(root, 'bundle/manifest.json', JSON.stringify(manifest));
  write(root, 'bundle/exclude.txt', '# CES\nscripts/.claude-skills/\n.audit/\n');
  write(r.bin, 'claude', `#!/usr/bin/env bash
printf '%s\\0' "$@" > "$STUB_OUT/argv"
[ -f "$STUB_OUT/do.sh" ] || exit 0
. "$STUB_OUT/do.sh"
`, 0o755);

  let step = 0;
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (c) => { text += c; });
    req.on('end', () => {
      const body = JSON.parse(text);
      r.requests.push([req.url, body]);
      const status = gateway[req.url] ?? 200;
      if (req.url === '/bench/begin-step' && status === 200 && !body.retry) step += 1;
      res.writeHead(status);
      res.end(JSON.stringify({ step, remainingSeconds: r.remaining }));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mark = randomUUID();
  r.env = {
    PATH: process.env.PATH,
    HOME: r.home,
    STUB_OUT: r.out,
    CES_BENCH_GATEWAY: `http://127.0.0.1:${server.address().port}`,
    CES_BENCH_CLAUDE: path.join(r.bin, 'claude'),
    CES_BENCH_BUNDLE: path.join(root, 'bundle'),
    CES_BENCH_KILL_SCOPE: `marker:${mark}`,
    CES_BENCH_MARK: mark,
  };
  t.after(() => {
    killMarked(mark);
    server.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  });

  /** What claude does in the next runs. */
  r.stub = (script) => write(r.out, 'do.sh', script);
  r.ws_ = (rel, text) => write(r.ws, rel, text);
  r.argv = () => (fs.existsSync(path.join(r.out, 'argv'))
    ? fs.readFileSync(path.join(r.out, 'argv'), 'utf8').split('\0').slice(0, -1) : null);
  r.git = (...args) => execFileSync('git', args, { cwd: r.ws, encoding: 'utf8' }).trim();
  r.files = (ref) => r.git('ls-tree', '-r', '--name-only', ref).split('\n').sort();
  r.trace = (rel) => path.join(r.home, '.claude/projects/-workspace/ces-trace', rel);
  r.routes = () => r.requests.map(([url]) => url.replace('/bench/', ''));
  r.last = (route) => r.requests.findLast(([url]) => url === `/bench/${route}`)?.[1];
  /** Run one side as the harness does: through `sh -c`, with the task quoted. `onStart` gets the child. */
  r.run = (side = 'ces', { retry = false, env = {}, onStart } = {}) => {
    const flags = ['--output-format', 'stream-json', '--verbose', ...(retry ? ['--continue'] : []),
      '--model', 'm', '--print', '--', TASK];
    const quoted = flags.map((a) => `'${a.replaceAll("'", "'\\''")}'`).join(' ');
    const child = spawn('sh', ['-c', `exec '${path.join(r.bin, `${side}-claude`)}' ${quoted}`],
      { cwd: r.ws, env: { ...r.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    onStart?.(child);
    return new Promise((resolve) => {
      // A process that outlives the script holds these pipes open: fail here rather than hang the file.
      const guard = setTimeout(() => {
        killMarked(mark);
        child.kill('SIGKILL');
      }, 15000);
      child.on('close', (code) => { clearTimeout(guard); resolve({ code, stdout, stderr, flags }); });
    });
  };
  return r;
}

const skip = process.platform === 'win32' && 'the start scripts are Linux scripts (bash, /proc, setsid)';

describe('wrapper: a CES step', { skip, concurrency: true }, () => {
  it('passes arguments and stdout through, attaches, removes and commits two steps and a retry', async (t) => {
    const r = await rig(t);
    r.ws_('spec.txt', 'problem\n');
    r.stub(`
      test -f AGENTS.md && test -f scripts/.claude-skills/openai-audit.mjs || exit 3
      mkdir -p .audit docs/plans .venv; echo "$(date +%N)" > .venv/x
      echo '{"n":1}' > .audit/result.json; ln -s /etc/hostname .audit/link
      mkdir -p scripts/.claude-skills/node_modules; echo x > scripts/.claude-skills/node_modules/runtime
      echo plan > docs/plans/p.md; echo one > one.py
      printf '{"type":"result"}\\n'; echo noise >&2; exit 7`);
    const first = await r.run('ces');
    assert.equal(first.code, 7, first.stderr);
    assert.equal(first.stdout, '{"type":"result"}\n');
    assert.deepEqual(r.argv(), first.flags);
    assert.deepEqual(r.routes(), ['begin-step', 'end-step']);
    assert.deepEqual(r.last('end-step'), { exitCode: 7, timeLimit: false, editedFiles: [] });
    assert.deepEqual(tree(r.ws).map((l) => l.split('=')[0]),
      ['.venv/', '.venv/x', 'docs/', 'docs/plans/', 'docs/plans/p.md', 'one.py', 'spec.txt']);
    assert.deepEqual(r.files('main~1'), ['spec.txt']);
    assert.deepEqual(r.files('main'), ['docs/plans/p.md', 'one.py', 'spec.txt']);
    assert.equal(r.git('log', '--format=%s', 'main'), 'step 1\nbaseline');
    assert.equal(fs.readFileSync(r.trace('step-1/result.json'), 'utf8'), '{"n":1}\n');
    assert.ok(!fs.existsSync(r.trace('step-1/link')), 'a symlink must not reach the trace folder');
    const { files } = JSON.parse(fs.readFileSync(r.trace('step-1/step.json')));
    assert.deepEqual(files.map((x) => x.path), ['result.json']);
    assert.ok(Math.abs(files[0].mtimeMs - Date.now()) < 60000);

    r.stub('mkdir -p .audit; echo two > .audit/result.json; echo two > two.py');
    assert.equal((await r.run('ces')).code, 0);
    assert.equal(r.git('diff', '--name-only', 'main~1', 'main'), 'two.py');
    r.stub('mkdir -p .audit; echo again > .audit/result.json');
    assert.equal((await r.run('ces', { retry: true })).code, 0);
    assert.equal(r.git('log', '-2', '--format=%s', 'main'), 'step 2 retry\nstep 2');
    assert.equal(fs.readFileSync(r.trace('step-2/result.json'), 'utf8'), 'two\n');
    assert.equal(fs.readFileSync(r.trace('step-2/retry-1/result.json'), 'utf8'), 'again\n');
    assert.equal(JSON.parse(fs.readFileSync(r.trace('step-2/retry-1/step.json'))).retry, true);
  });

  it('records edited and deleted CES files, keeps a copy, then removes them', async (t) => {
    const r = await rig(t);
    r.stub('echo mine >> AGENTS.md; rm scripts/helper.txt; echo keep > scripts/mine.py');
    assert.equal((await r.run()).code, 0);
    assert.deepEqual(r.last('end-step').editedFiles, ['AGENTS.md', 'scripts/helper.txt']);
    assert.equal(fs.readFileSync(r.trace('step-1/edited/AGENTS.md'), 'utf8'), 'agents\nmine\n');
    assert.deepEqual(r.files('main'), ['scripts/mine.py']);
  });

  for (const [name, content] of [['other content', 'theirs\n'], ['the same content', 'agents\n']]) {
    it(`a CES path that already exists with ${name}: nothing copied, fault, file untouched`, async (t) => {
      const r = await rig(t);
      r.ws_('AGENTS.md', content);
      const before = tree(r.ws);
      const res = await r.run();
      assert.equal(res.code, 92, res.stderr);
      assert.deepEqual(tree(r.ws), before);
      assert.equal(r.argv(), null, 'claude must not start');
      assert.deepEqual(r.routes(), ['begin-step', 'fault']);
      assert.match(r.last('fault').reason, /collision: AGENTS\.md/);
    });
  }

  it('a parent folder that is a symlink is a collision: nothing is written through it', async (t) => {
    const r = await rig(t);
    const outside = path.join(r.root, 'outside');
    fs.mkdirSync(outside);
    fs.symlinkSync(outside, path.join(r.ws, 'scripts'));
    assert.equal((await r.run()).code, 92);
    assert.deepEqual(fs.readdirSync(outside), []);
    assert.deepEqual(fs.readdirSync(r.ws).sort(), ['.git', 'scripts']);
  });

  for (const [name, entry] of [
    ['stops half-way', { path: 'zz/missing', sha256: sha('x') }],
    ['gives a wrong hash', { path: 'scripts/helper2.txt', sha256: sha('other') }],
  ]) {
    it(`a copy that ${name} is undone and is a fault`, async (t) => {
      const r = await rig(t, { manifestExtra: [entry] });
      if (entry.path === 'scripts/helper2.txt') write(r.root, 'bundle/files/scripts/helper2.txt', 'helper\n');
      r.ws_('spec.txt', 'problem\n');
      const res = await r.run();
      assert.equal(res.code, 93, res.stderr);
      assert.deepEqual(tree(r.ws).map((l) => l.split('=')[0]), ['spec.txt']);
      assert.equal(r.argv(), null);
      assert.deepEqual(r.routes(), ['begin-step', 'fault']);
    });
  }

  it('a CES file that cannot be removed is a fault', async (t) => {
    const r = await rig(t);
    r.stub('rm AGENTS.md; mkdir AGENTS.md; echo x > AGENTS.md/x');
    const res = await r.run();
    assert.equal(res.code, 94, res.stderr);
    assert.deepEqual(r.routes(), ['begin-step', 'fault']);
  });

  it('removal never follows a symlink out of the project', async (t) => {
    const r = await rig(t);
    const outside = path.join(r.root, 'outside');
    write(outside, 'helper.txt', 'helper\n');
    r.stub(`rm -rf scripts; ln -s '${outside}' scripts`);
    const res = await r.run();
    assert.equal(res.code, 94, res.stderr);
    assert.equal(fs.readFileSync(path.join(outside, 'helper.txt'), 'utf8'), 'helper\n');
  });

  it('snapshots the files when the agent left another branch with a merge half-way', async (t) => {
    const r = await rig(t);
    r.ws_('a.txt', 'base\n');
    r.stub(`git checkout -q -b other; echo theirs > a.txt; git commit -qam theirs
      git checkout -q main; git checkout -q -b mine; echo ours > a.txt; git commit -qam ours
      git merge other >/dev/null 2>&1; echo new > new.txt; touch .git/index.lock`);
    const res = await r.run();
    assert.equal(res.code, 0, res.stderr);
    assert.equal(r.git('symbolic-ref', 'HEAD'), 'refs/heads/main');
    assert.equal(r.git('status', '--porcelain'), '');
    assert.ok(!fs.existsSync(path.join(r.ws, '.git/MERGE_HEAD')));
    assert.deepEqual(r.files('main'), ['a.txt', 'new.txt']);
    const history = r.git('log', '--format=%s', 'main').split('\n');
    assert.ok(history.includes('ours') && history.includes('theirs'), history.join(','));
  });

  it('.audit is never in the step commit, even when the agent committed it', async (t) => {
    const r = await rig(t);
    r.stub(`mkdir -p sub/.audit; echo x > sub/.audit/x.json; echo y > y.py
      git add -f sub/.audit; git commit -qm mine`);
    const res = await r.run();
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(r.files('main'), ['y.py']);
    assert.equal(r.git('log', '--format=%s'), 'step 1\nmine\nbaseline');
  });

  it('a .git that exists on the first step, or is gone at its end, is a git fault', async (t) => {
    const before = await rig(t);
    before.ws_('.git/HEAD', 'ref: refs/heads/main\n');
    assert.equal((await before.run()).code, 96);
    assert.equal(before.argv(), null);
    const after = await rig(t);
    after.stub('rm -rf .git');
    assert.equal((await after.run()).code, 96);
    assert.deepEqual(after.routes(), ['begin-step', 'fault']);
  });
});

describe('wrapper: both sides, gateway and limits', { skip, concurrency: true }, () => {
  it('the bare side adds nothing to the project', async (t) => {
    const r = await rig(t);
    r.ws_('spec.txt', 'problem\n');
    r.ws_('.audit/own', 'the agent\'s own\n');
    const before = tree(r.ws);
    r.stub('printf out');
    const res = await r.run('bench');
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stdout, 'out');
    assert.deepEqual(tree(r.ws), before);
    assert.ok(!fs.existsSync(path.join(r.ws, '.git')));
    assert.deepEqual(r.routes(), ['begin-step', 'end-step']);
  });

  it('three steps with one retry send begin and end in order on each side', async (t) => {
    for (const side of ['bench', 'ces']) {
      const r = await rig(t);
      for (const retry of [false, false, true, false]) assert.equal((await r.run(side, { retry })).code, 0);
      assert.deepEqual(r.requests.filter(([u]) => u.endsWith('begin-step')).map(([, b]) => b.retry),
        [false, false, true, false]);
      assert.deepEqual(r.routes(), Array(4).fill(['begin-step', 'end-step']).flat());
      if (side === 'ces') {
        assert.equal(r.git('log', '--format=%s'), 'step 3\nstep 2 retry\nstep 2\nstep 1\nbaseline');
      }
    }
  });

  it('a gateway that refuses or is down: exit 90 and claude never starts', async (t) => {
    const refused = await rig(t, { gateway: { '/bench/begin-step': 409 } });
    assert.equal((await refused.run()).code, 90);
    const down = await rig(t);
    assert.equal((await down.run('ces', { env: { CES_BENCH_GATEWAY: 'http://127.0.0.1:1' } })).code, 90);
    for (const r of [refused, down]) {
      assert.equal(r.argv(), null);
      assert.deepEqual(fs.readdirSync(r.ws), []);
    }
  });

  it('an end-step that cannot be reported is exit 91', async (t) => {
    const r = await rig(t, { gateway: { '/bench/end-step': 500 } });
    assert.equal((await r.run('bench')).code, 91);
  });

  it('at the time limit every process dies, the folder stops changing and the retry gets the time left', async (t) => {
    const r = await rig(t);
    r.remaining = 4;
    const pids = path.join(r.out, 'pids');
    r.stub(`
      sleep 60 & echo $! >> '${pids}'
      setsid sleep 60 & echo $! >> '${pids}'
      (trap '' TERM; sleep 60 & echo $! >> '${pids}'; wait) &
      (setsid bash -c 'echo $$ >> "${pids}"; while :; do echo x >> w.txt; sleep 0.05; done' &)
      echo started; sleep 60`);
    const res = await r.run('ces');
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stdout, 'started\n');
    assert.deepEqual(r.last('end-step'), { exitCode: 0, timeLimit: true, editedFiles: [] });
    const left = fs.readFileSync(pids, 'utf8').trim().split('\n');
    assert.equal(left.length, 4);
    assert.deepEqual(left.filter((pid) => !gone(pid)), []);
    const size = fs.statSync(path.join(r.ws, 'w.txt')).size;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(fs.statSync(path.join(r.ws, 'w.txt')).size, size);

    r.remaining = 6;
    r.stub('sleep 60');
    const started = Date.now();
    assert.equal((await r.run('ces', { retry: true })).code, 0);
    assert.ok(Date.now() - started < 12000);
    assert.equal(r.last('end-step').timeLimit, true);
  });

  it('a retry with too little time left does not start claude', async (t) => {
    const r = await rig(t);
    assert.equal((await r.run('ces')).code, 0);
    fs.rmSync(path.join(r.out, 'argv'), { recursive: true, maxRetries: 3, retryDelay: 50 });
    r.remaining = 3;
    const res = await r.run('ces', { retry: true });
    assert.equal(res.code, 0, res.stderr);
    assert.equal(r.argv(), null);
    assert.deepEqual(r.last('end-step'), { exitCode: 0, timeLimit: true, editedFiles: [] });
    assert.equal(r.git('log', '--format=%s'), 'step 1\nbaseline');
  });

  it('TERM stops claude, still cleans up and reports 143', async (t) => {
    const r = await rig(t);
    r.stub(`touch '${path.join(r.out, 'up')}'; sleep 60`);
    const res = await r.run('ces', {
      onStart: (child) => {
        const poll = setInterval(() => {
          if (!fs.existsSync(path.join(r.out, 'up'))) return;
          clearInterval(poll);
          child.kill('SIGTERM');
        }, 50);
        child.on('close', () => clearInterval(poll));
      },
    });
    assert.equal(res.code, 143, res.stderr);
    assert.equal(r.last('end-step').exitCode, 143);
    assert.deepEqual(tree(r.ws), []);
  });

  it('kills only marked processes under the marker scope', async (t) => {
    const r = await rig(t);
    const bystander = spawn('sleep', ['30'], { stdio: 'ignore' });
    t.after(() => bystander.kill('SIGKILL'));
    assert.equal((await r.run('bench')).code, 0);
    assert.ok(!gone(bystander.pid));
  });
});

const inContainer = fs.existsSync('/.dockerenv');
const canUnshare = !skip && inContainer
  && spawnSync('unshare', ['--pid', '--fork', '--mount-proc', 'true']).status === 0;

describe('wrapper: the default kill scope (the whole container)', { skip }, () => {
  it('is refused outside a container', { skip: inContainer && 'this machine is a container' }, async (t) => {
    // The gateway refuses too, so a broken guard fails this test without reaching the kill.
    const r = await rig(t, { gateway: { '/bench/begin-step': 409 } });
    const res = await r.run('ces', { env: { CES_BENCH_KILL_SCOPE: '' } });
    assert.equal(res.code, 90, res.stderr);
    assert.equal(r.argv(), null);
    assert.deepEqual(r.requests, []);
  });

  it('kills an unrelated process too', { skip: !canUnshare && 'needs a container that allows unshare' }, async (t) => {
    const r = await rig(t);
    const flag = path.join(r.out, 'bystander');
    // A new process namespace, so "every process" is only what this test started; its first shell is PID 1.
    const script = `sleep 60 & other=$!
      '${path.join(r.bin, 'bench-claude')}' --print -- task; echo "code=$?" > '${flag}'
      kill -0 $other 2>/dev/null && [ "$(cut -d' ' -f3 /proc/$other/stat)" != Z ] && echo alive >> '${flag}'; true`;
    const env = { ...r.env };
    delete env.CES_BENCH_KILL_SCOPE;
    const child = spawn('unshare', ['--pid', '--fork', '--mount-proc', 'bash', '-c', script],
      { cwd: r.ws, env, stdio: 'ignore' });
    await new Promise((resolve) => child.on('close', resolve));
    assert.equal(fs.readFileSync(flag, 'utf8'), 'code=0\n');
  });
});
