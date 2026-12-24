#!/usr/bin/env bash
# The start script of both benchmark sides (docs/plans/ces-benchmark.md §2.3, §2.5). Mounted read-only as
# /opt/ces/bin/bench-claude; the harness runs it in the place of `claude`, with cwd = the project.
# It tells the gateway when a step begins and ends, stops claude at the step's time limit and leaves no process behind.
# With CES_BENCH_MODE=ces (set by ces-claude) it also attaches CES, takes it away again and commits the step.
#
# stdout is claude's alone; every message here goes to stderr. Exit code: claude's own, except
#   0       the time limit stopped claude (reported as timeLimit: the files are scored as they stand)
#   90      nothing was run: gateway refused or unreachable, not in a container, unknown kill scope
#   91      the end of the step could not be reported
#   92      a CES path already exists in the project (nothing was copied)
#   93      CES could not be attached
#   94      CES could not be fully removed
#   95      a process survived the kill
#   96      git failed, or the project's git folder is not as the step needs it
#   97      any other fault of this script
#   130/143 this script got INT/TERM (the step is still cleaned up and reported)
# A fault (92-97) is also sent to the gateway, which then refuses every later call of the run.
#
# Test hooks: CES_BENCH_GATEWAY, CES_BENCH_CLAUDE, CES_BENCH_BUNDLE, CES_BENCH_KILL_SCOPE (container | marker:VALUE).
set -u

export CES_BENCH_GATEWAY="${CES_BENCH_GATEWAY:-http://10.87.0.2:8080}"
export CES_BENCH_BUNDLE="${CES_BENCH_BUNDLE:-/opt/ces/bundle}"
export CES_BENCH_KILL_SCOPE="${CES_BENCH_KILL_SCOPE:-container}"
CLAUDE="${CES_BENCH_CLAUDE:-claude}"
MODE="${CES_BENCH_MODE:-bare}"
MIN_RETRY_MS=5000

log() { printf 'bench-claude: %s\n' "$*" >&2; }

# One node program does everything that needs JSON, hashes, /proc or care with symlinks.
HELPER=$(cat <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const env = process.env;
const [command, ...args] = process.argv.slice(1);
const TOOLING = 'scripts/.claude-skills';

const state = (name) => path.join(env.CES_BENCH_STATE, name);
const readState = (name, fallback) => (fs.existsSync(state(name)) ? JSON.parse(fs.readFileSync(state(name))) : fallback);
const fail = (code, reason) => {
  fs.writeFileSync(state('reason'), reason);
  process.stderr.write(`bench-claude: ${reason}\n`);
  process.exit(code);
};
const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const sha256 = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** True when every folder above `rel` is a real folder (not a symlink, not a file). */
const realParents = (rel) => rel.split('/').slice(0, -1)
  .every((_, i, parts) => lstat(parts.slice(0, i + 1).join('/'))?.isDirectory() === true);

function manifest() {
  const list = JSON.parse(fs.readFileSync(path.join(env.CES_BENCH_BUNDLE, 'manifest.json')));
  for (const f of list) {
    const parts = String(f.path).split('/');
    if (parts.some((p) => p === '' || p === '.' || p === '..' || p === '.git')) throw new Error(`unsafe path ${f.path}`);
  }
  return list;
}

function post(route, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const headers = { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) };
    const req = http.request(new URL(route, env.CES_BENCH_GATEWAY), { method: 'POST', headers, timeout: 30000 }, (res) => {
      let text = '';
      res.on('data', (chunk) => { text += chunk; });
      res.on('end', () => (res.statusCode === 200 ? resolve(text) : reject(new Error(`${route} -> ${res.statusCode} ${text}`))));
    });
    req.on('timeout', () => req.destroy(new Error(`${route}: no answer`)));
    req.on('error', reject);
    req.end(data);
  });
}

// ── processes ──
const stat = (pid) => {
  try {
    const text = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
    const [status, ppid] = text.slice(text.lastIndexOf(')') + 2).split(' ');
    return { status, ppid: Number(ppid) };
  } catch { return null; }
};
function sweep() {
  const marker = env.CES_BENCH_KILL_SCOPE.startsWith('marker:') ? env.CES_BENCH_KILL_SCOPE.slice(7) : null;
  const keep = new Set([1]);
  for (let pid = process.pid; pid > 0; pid = stat(pid)?.ppid ?? 0) keep.add(pid);
  const marked = (pid) => {
    try { return fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`CES_BENCH_MARK=${marker}`); }
    catch { return false; }
  };
  const alive = () => fs.readdirSync('/proc').filter((n) => /^\d+$/.test(n)).map(Number).filter((pid) => {
    if (keep.has(pid)) return false;
    const s = stat(pid);
    return s !== null && s.status !== 'Z' && s.status !== 'X' && (marker === null || marked(pid));
  });
  const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  const started = Date.now();
  let lastTerm = 0;
  for (;;) {
    let left = alive();
    if (left.length === 0) { nap(50); left = alive(); if (left.length === 0) return; }
    const age = Date.now() - started;
    if (age > 10000) fail(95, `processes survived the kill: ${left.join(' ')}`);
    const hard = age >= 3000;
    if (hard || Date.now() - lastTerm >= 500) {
      lastTerm = Date.now();
      for (const pid of left) { try { process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch { /* gone, or not ours */ } }
    }
    nap(100);
  }
}

// ── git ──
function git(...rest) {
  const fixed = ['-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', '-c', 'gc.auto=0',
    '-c', 'user.name=ces-bench', '-c', 'user.email=ces-bench@localhost'];
  return execFileSync('git', [...fixed, ...rest], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
const commitOf = (ref) => { try { return git('rev-parse', '-q', '--verify', `${ref}^{commit}`); } catch { return null; } };

/** The first step creates the repository and commits the project before any CES file arrives. */
function prepare(step, retry) {
  if (!(step === 1 && !retry)) {
    if (!lstat('.git')?.isDirectory()) fail(96, 'the project has no .git folder');
    return;
  }
  if (lstat('.git')) fail(96, 'a .git already exists on the first step');
  git('init', '-q', '-b', 'main');
  const config = { 'user.name': 'ces-bench', 'user.email': 'ces-bench@localhost', 'commit.gpgsign': 'false',
    'core.hooksPath': '/dev/null' };
  for (const [key, value] of Object.entries(config)) git('config', key, value);
  const own = manifest().filter((f) => !f.path.startsWith(`${TOOLING}/`))
    .map((f) => `/${f.path.replace(/[\\*?[]/g, '\\$&')}`);
  const installer = path.join(env.CES_BENCH_BUNDLE, 'exclude.txt');
  const lines = ['.venv/', '.audit/', `/${TOOLING}/`, ...own,
    ...(fs.existsSync(installer) ? fs.readFileSync(installer, 'utf8').split(/\r?\n/) : [])];
  fs.mkdirSync('.git/info', { recursive: true });
  fs.appendFileSync('.git/info/exclude', `\n${lines.join('\n')}\n`);
  git('add', '-A');
  git('commit', '-q', '--allow-empty', '-m', 'baseline');
}

/** Commit the working tree onto main, whatever branch, merge or rebase the agent left. */
function commit(step, retry) {
  if (!lstat('.git')?.isDirectory()) fail(96, 'the .git folder is gone');
  // Every process is dead by now, so a lock file can only be a leftover.
  for (const lock of ['index.lock', 'HEAD.lock', 'refs/heads/main.lock']) fs.rmSync(`.git/${lock}`, { force: true });
  git('add', '-A');
  git('rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', ':(glob)**/.audit/**');
  const tree = git('write-tree');
  const heads = [commitOf('HEAD'), commitOf('refs/heads/main'), commitOf('MERGE_HEAD')];
  for (const file of ['.git/rebase-merge/orig-head', '.git/rebase-apply/orig-head']) {
    if (fs.existsSync(file)) heads.push(commitOf(fs.readFileSync(file, 'utf8').trim()));
  }
  let parents = [...new Set(heads.filter(Boolean))];
  if (parents.length > 1) {
    const independent = new Set(git('merge-base', '--independent', ...parents).split('\n'));
    parents = parents.filter((p) => independent.has(p));
  }
  const message = `step ${step}${retry ? ' retry' : ''}`;
  const sha = git('commit-tree', tree, ...parents.flatMap((p) => ['-p', p]), '-m', message);
  git('update-ref', 'refs/heads/main', sha);
  git('symbolic-ref', 'HEAD', 'refs/heads/main');
  for (const name of ['MERGE_HEAD', 'MERGE_MSG', 'MERGE_MODE', 'SQUASH_MSG', 'CHERRY_PICK_HEAD', 'REVERT_HEAD',
    'rebase-merge', 'rebase-apply', 'sequencer']) fs.rmSync(`.git/${name}`, { recursive: true, force: true });
}

// ── CES in and out ──
function attach() {
  const list = manifest();
  for (const rel of [...list.map((f) => f.path), TOOLING]) {
    const parts = rel.split('/');
    for (let i = 1; i <= parts.length; i += 1) {
      const prefix = parts.slice(0, i).join('/');
      const s = lstat(prefix);
      if (!s) break;
      if (i === parts.length || !s.isDirectory()) fail(92, `collision: ${prefix} already exists`);
    }
  }
  const made = [];
  const copied = [];
  try {
    for (const f of list) {
      const parts = f.path.split('/');
      for (let i = 1; i < parts.length; i += 1) {
        const dir = parts.slice(0, i).join('/');
        if (!lstat(dir)) { fs.mkdirSync(dir); made.push(dir); }
      }
      copied.push(f.path);
      fs.copyFileSync(path.join(env.CES_BENCH_BUNDLE, 'files', f.path), f.path, fs.constants.COPYFILE_EXCL);
      if (sha256(f.path) !== f.sha256) throw new Error(`hash mismatch after the copy: ${f.path}`);
    }
  } catch (error) {
    for (const file of copied) fs.rmSync(file, { force: true });
    for (const dir of made.reverse()) fs.rmdirSync(dir);
    fail(93, `CES could not be attached: ${error.message}`);
  }
  fs.writeFileSync(state('made.json'), JSON.stringify(made));
}

/** Plain files and folders only: a symlink copied into the trace could be followed outside this container. */
function copyPlain(from, to, skipped, copied = () => {}) {
  const s = fs.lstatSync(from);
  if (s.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) copyPlain(path.join(from, name), path.join(to, name), skipped, copied);
  } else if (s.isFile()) {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    copied(to, s.mtimeMs);
  } else skipped.push(from);
}

function detach(step, retry, exitCode, timeLimit) {
  const base = path.join(env.HOME, '.claude/projects/-workspace/ces-trace', `step-${step}`);
  let out = base;
  for (let k = 1; fs.existsSync(path.join(out, 'step.json')); k += 1) out = path.join(base, `retry-${k}`);
  fs.mkdirSync(out, { recursive: true });
  const skipped = [];
  // The audit files and when each was written: the copy, and the harness's later copy, lose that time.
  const files = [];
  const note = (to, mtimeMs) => files.push({ path: path.relative(out, to), mtimeMs });
  if (lstat('.audit')?.isDirectory()) {
    for (const name of fs.readdirSync('.audit')) {
      copyPlain(path.join('.audit', name), path.join(out, name === 'step.json' ? 'audit-step.json' : name), skipped, note);
    }
  } else if (lstat('.audit')) skipped.push('.audit');
  fs.rmSync('.audit', { recursive: true, force: true });

  const list = manifest();
  const changes = [];
  for (const f of list) {
    const s = realParents(f.path) ? lstat(f.path) : null;
    if (s?.isFile() && sha256(f.path) === f.sha256) continue;
    changes.push({ path: f.path, change: s ? 'edited' : 'deleted' });
    if (s?.isFile()) copyPlain(f.path, path.join(out, 'edited', f.path), skipped);
  }
  const editedFiles = changes.map((c) => c.path);
  fs.writeFileSync(state('edited.json'), JSON.stringify(editedFiles));

  const errors = [];
  const attempt = (action) => { try { action(); } catch (error) { errors.push(error.message); } };
  for (const f of list) {
    // Never through a symlinked folder: it may lead out of the project.
    if (realParents(f.path) && lstat(f.path)?.isDirectory() === false) attempt(() => fs.unlinkSync(f.path));
  }
  if (realParents(TOOLING)) attempt(() => fs.rmSync(TOOLING, { recursive: true, force: true }));
  for (const dir of readState('made.json', []).reverse()) {
    if (realParents(dir) && lstat(dir)?.isDirectory() && fs.readdirSync(dir).length === 0) attempt(() => fs.rmdirSync(dir));
  }
  const record = { step, retry, exitCode, timeLimit, editedFiles, changes, skipped, files };
  fs.writeFileSync(path.join(out, 'step.json'), `${JSON.stringify(record)}\n`, { flag: 'wx' });
  const left = [...list.map((f) => f.path), TOOLING].filter((p) => lstat(p));
  if (left.length > 0) fail(94, `CES could not be removed: ${left.slice(0, 5).join(', ')} ${errors[0] ?? ''}`);
}

async function main() {
  if (command === 'begin') {
    const reply = JSON.parse(await post('/bench/begin-step', { retry: args[0] === 'true' }));
    const { step, remainingSeconds: s } = reply;
    if (!Number.isInteger(step) || !Number.isFinite(s)) throw new Error('unusable begin-step reply');
    // claude stops this much before the step's limit, so kill, clean-up and commit fit inside it.
    const margin = Math.min(60000, s * 50);
    process.stdout.write(`${step} ${Math.max(0, Math.floor(s * 1000 - margin))}\n`);
  } else if (command === 'fault') {
    await post('/bench/fault', { reason: args[0] });
  } else if (command === 'end') {
    const body = { exitCode: Number(args[0]), timeLimit: args[1] === 'true', editedFiles: readState('edited.json', []) };
    await post('/bench/end-step', body);
  } else if (command === 'sweep') sweep();
  else if (command === 'attach') attach();
  else {
    const [step, retry, exitCode, timeLimit] = [Number(args[0]), args[1] === 'true', Number(args[2]), args[3] === 'true'];
    if (command === 'prepare') prepare(step, retry);
    else if (command === 'detach') detach(step, retry, exitCode, timeLimit);
    else if (command === 'commit') commit(step, retry);
    else throw new Error(`unknown command ${command}`);
  }
}
main().catch((error) => {
  process.stderr.write(`bench-claude: ${command}: ${error.message}\n`);
  if (!fs.existsSync(state('reason'))) fs.writeFileSync(state('reason'), `${command}: ${error.message}`);
  process.exit(1);
});
NODE
)

helper() { node -e "$HELPER" "$@"; }

die() {
  local code=$1 reason
  reason=$(cat "$CES_BENCH_STATE/reason" 2>/dev/null) || reason="wrapper fault $code"
  helper fault "$reason" >&2 || log "the fault could not be reported: $reason"
  exit "$code"
}

# run_helper DEFAULT_CODE args...: any failure is a fault; the helper's own code wins over the default.
run_helper() {
  local fallback=$1 code
  shift
  helper "$@" >&2 && return 0
  code=$?
  if [ "$code" -lt 92 ] || [ "$code" -gt 97 ]; then code=$fallback; fi
  die "$code"
}

now_ms() { local us=${EPOCHREALTIME//[!0-9]/}; printf '%s' "$((us / 1000))"; }

case $CES_BENCH_KILL_SCOPE in
  container)
    [ -f /.dockerenv ] || { log 'not in a container: refusing to kill every process here'; exit 90; } ;;
  marker:?*) ;;
  *) log "unknown kill scope: $CES_BENCH_KILL_SCOPE"; exit 90 ;;
esac

retry=false
for arg in "$@"; do
  [ "$arg" = -- ] && break
  [ "$arg" = --continue ] && retry=true
done

CES_BENCH_STATE=$(mktemp -d) || exit 90
export CES_BENCH_STATE
trap 'rm -rf "$CES_BENCH_STATE"' EXIT
signal=0
trap 'signal=130' INT
trap 'signal=143' TERM

reply=$(helper begin "$retry") || { log 'no step was opened: nothing is run'; exit 90; }
read -r step run_ms <<<"$reply"
deadline=$(($(now_ms) + run_ms))

code=0
time_limit=false
if [ "$retry" = true ] && [ "$run_ms" -lt "$MIN_RETRY_MS" ]; then
  log "step $step: too little time left for a retry"
  time_limit=true
  run_helper 95 sweep
else
  if [ "$MODE" = ces ]; then
    run_helper 96 prepare "$step" "$retry"
    run_helper 93 attach
  fi
  pid=
  if [ "$signal" -eq 0 ]; then
    "$CLAUDE" "$@" &
    pid=$!
    while kill -0 "$pid" 2>/dev/null && [ "$signal" -eq 0 ]; do
      if [ "$(now_ms)" -ge "$deadline" ]; then time_limit=true; break; fi
      sleep 0.2 &
      wait $!
    done
    if [ "$time_limit" = true ] || [ "$signal" -ne 0 ]; then kill -TERM "$pid" 2>/dev/null; fi
  fi
  run_helper 95 sweep
  if [ -n "$pid" ]; then wait "$pid"; code=$?; fi
  [ "$time_limit" = true ] && code=0
  [ "$signal" -ne 0 ] && code=$signal
  if [ "$MODE" = ces ]; then
    run_helper 97 detach "$step" "$retry" "$code" "$time_limit"
    run_helper 96 commit "$step" "$retry"
  fi
fi

helper end "$code" "$time_limit" >&2 || { log 'the end of the step could not be reported'; exit 91; }
exit "$code"
