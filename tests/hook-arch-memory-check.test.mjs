import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from '../scripts/lib/child-process.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copyLibClosure } from './helpers/lib-closure.mjs';
import { IS_WIN } from './helpers/git-bash.mjs';

/**
 * Effectiveness tests for the .claude/hooks/arch-memory-check.mjs
 * UserPromptSubmit hook, run both directly and through the .sh launcher.
 *
 * Test categories:
 *  A. Pattern matching — does the hook fire on intent verbs and skip questions?
 *  B. Output shape    — when triggered, is the output well-formed Markdown?
 *  C. Graceful fail   — does the hook always exit 0 (never block the user)?
 *  D. Latency         — does the dry-run path complete in <500ms?
 *
 * Category E (does the consultation actually reduce drift in real Claude
 * sessions?) requires multi-session A/B testing — see the empirical-test
 * recipe in AGENTS.md "## Architectural Memory" → "Pre-fix consultation".
 */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = path.resolve(__dirname, '..', '.claude', 'hooks');
const LAUNCHER = { name: '.sh launcher', exe: 'bash', file: 'arch-memory-check.sh' };
const DIRECT = { name: '.mjs', exe: process.execPath, file: 'arch-memory-check.mjs' };
const IMPLS = [LAUNCHER, DIRECT];

/**
 * Hermetic store isolation — the reason this suite used to flake.
 *
 * The cloud-off test blanked `SUPABASE_AUDIT_URL` / `SUPABASE_AUDIT_ANON_KEY`,
 * but those were **sunset in M4**: the store reads `AUDIT_DB_URL` (plus its
 * aliases), which `...process.env` inherited and which `~/.audit-loop.env`
 * re-injects through config.mjs. So a test whose comment said "cloud-off path —
 * no real Supabase needed" hit the live store on every run: ~4.5s of embed +
 * RPC against a 10s `timeout`, which under parallel suite load intermittently
 * blew it (observed: a 10009ms failure). Hermetic, it is ~1.8s and passes
 * deterministically.
 *
 * Blanking the vars is not sufficient on its own — HOME/USERPROFILE are
 * redirected too, or the shared cloud config puts a real DSN straight back.
 * Same idiom as tests/ship-commit-cli.test.mjs.
 */
const STORE_ENV_KEYS = [
  'AUDIT_DB_URL', 'AUDIT_POSTGRES_URL', 'AUDIT_STORE',
  'AUDIT_DB_SSL_MODE', 'AUDIT_POSTGRES_SSL_MODE',
  // Sunset in M4, still consulted by client.mjs's "is cloud configured" probe.
  'SUPABASE_AUDIT_URL', 'SUPABASE_AUDIT_ANON_KEY',
];

function hermeticStoreEnv() {
  const blanked = Object.fromEntries(STORE_ENV_KEYS.map((k) => [k, '']));
  return { ...blanked, HOME: os.tmpdir(), USERPROFILE: os.tmpdir() };
}

function runHook(args = [], opts = {}, impl = LAUNCHER) {
  const start = Date.now();
  let stdout = '', exit = 0;
  try {
    stdout = execFileSync(impl.exe, [path.join(HOOKS_DIR, impl.file), ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      // A HANG guard, not a latency assertion. At 10s this was the same
      // load-sensitive-assertion trap the latency guard below was deleted for:
      // the hermetic hook runs ~1.8s alone, but a full parallel suite pushed a
      // spawn past 10s and failed the run (observed 10019ms in a pre-push
      // sandbox, and 10009ms historically). Latency is asserted separately by
      // the 'hook latency' suite; this bound exists only so a genuinely hung
      // hook cannot wedge the suite forever, so it should be far above any
      // plausible load-induced delay.
      timeout: 60000,
      // Hermetic by DEFAULT, not per-test: every spawn in this file is a unit
      // test of the hook's own logic, and none of them should be able to reach
      // a real store. A caller can still override via opts.env.
      env: {
        ...process.env,
        ARCH_MEMORY_HOOK_DISABLE: '0',
        ...hermeticStoreEnv(),
        ...(opts.env || {}),
      },
    });
  } catch (err) {
    exit = err.status ?? 1;
    stdout = err.stdout?.toString() || '';
  }
  return { stdout, exit, latencyMs: Date.now() - start };
}

// ── A. Pattern matching ────────────────────────────────────────────────────

for (const impl of IMPLS) describe(impl.name, () => {
const run = (args, opts) => runHook(args, opts, impl);

describe('hook intent detection — POSITIVE cases (should fire)', () => {
  const cases = [
    ['fix the cellar grid spacing on mobile',           'fix'],
    ['add a wine pairing recommendation function',      'add'],
    ['implement a new audit pass for security',         'implement'],
    ['create a placement suggestion for new wines',     'create'],
    ['build a status indicator component',              'build'],
    ['write a function that normalises tasting notes',  'write'],
    ['refactor the embedding model resolution',         'refactor'],
    ['make sure the modal closes properly',             'make'],
    ['wire up the drift score endpoint',                'wire'],
    ['hook the new logger into the audit pipeline',     'hook'],
    ['introduce a retry wrapper around fetch',          'introduce'],
    ['replace the inline parser with the shared one',   'replace'],
    ['extend the persona schema to support birthyear',  'extend'],
    ['Please fix the git diff command',                 'fix'],     // leading politeness
    ['Could you add an error boundary to the grid?',    null],      // ? → skip
    ['Can you add a function for X',                    'add'],     // no '?' → treated as a request (correct: people often drop punctuation)
  ];
  for (const [prompt, expected] of cases) {
    it(`detects ${expected || 'NONE'} in: "${prompt.slice(0, 50)}..."`, () => {
      const r = run(['--prompt', prompt, '--dry-run']);
      assert.equal(r.exit, 0, `exit should be 0, got ${r.exit}`);
      if (expected) {
        assert.match(r.stdout, new RegExp(`INTENT_DETECTED:\\s+${expected}`),
          `expected INTENT_DETECTED: ${expected} in stdout, got: ${r.stdout}`);
      } else {
        assert.equal(r.stdout.trim(), '', `expected empty stdout, got: ${r.stdout}`);
      }
    });
  }
});

describe('hook intent detection — NEGATIVE cases (should NOT fire)', () => {
  const cases = [
    'what does the get-neighbourhood command do?',
    'why is the embedding model gemini-embedding-001?',
    'how does the snapshot publication work',
    'explain the difference between anon and service role keys',
    'where is the sensitive-egress gate defined',
    'when does the weekly drift workflow run',
    'who designed the architectural-memory plan',
    'show me the test coverage for symbol-index',
    'tell me about the refresh modes',
    'does the cache survive across sessions?',
    'is the publish_refresh_run RPC atomic',
    '',                                                              // empty
    '\n\n  ',                                                        // whitespace only
    'thanks for the help',                                            // chit-chat
    'ok proceed',                                                     // confirmation
    'looks good',                                                     // confirmation
  ];
  for (const prompt of cases) {
    it(`skips: "${prompt.slice(0, 50)}..."`, () => {
      const r = run(['--prompt', prompt, '--dry-run']);
      assert.equal(r.exit, 0);
      assert.equal(r.stdout.trim(), '', `expected empty stdout, got: ${JSON.stringify(r.stdout)}`);
    });
  }
});

describe('hook intent detection — mixed-case + punctuation', () => {
  it('case insensitive', () => {
    const r = run(['--prompt', 'FIX the bug in foo.mjs', '--dry-run']);
    assert.match(r.stdout, /INTENT_DETECTED:\s+fix/);
  });
  it('handles leading whitespace', () => {
    const r = run(['--prompt', '   add a new helper function', '--dry-run']);
    assert.match(r.stdout, /INTENT_DETECTED:\s+add/);
  });
  it('handles trailing newlines', () => {
    const r = run(['--prompt', 'implement caching\n\n', '--dry-run']);
    assert.match(r.stdout, /INTENT_DETECTED:\s+implement/);
  });
});

// ── B. Output shape (cloud-off path — no real Supabase needed) ──────────────

describe('hook output shape (cloud-off)', () => {
  it('produces a Markdown callout when triggered + cloud is off', () => {
    // runHook is hermetic by default, so this genuinely exercises the cloud-off
    // path. It previously did not — see the STORE_ENV_KEYS note above.
    const r = run(['--prompt', 'add a function that summarises wine pairings']);
    assert.equal(r.exit, 0, `hook should exit 0 even in cloud-off mode, got ${r.exit}`);

    // Asserted, not permitted. The old assertion was
    // `length === 0 || includes(...)`, which passes on BOTH outcomes and so
    // could not fail for the right reason — a hook that silently emitted
    // nothing satisfied it just as well as one that emitted the callout. With
    // real isolation the output is deterministic, so assert what it must be.
    assert.match(r.stdout, /\*\*Architectural-memory consultation\*\*/,
      `cloud-off must still emit the consultation block; got: ${r.stdout.slice(0, 200)}`);
    assert.match(r.stdout, /Cloud store offline/,
      'and must say WHY no neighbourhood was returned, rather than looking like a clean lookup');
    assert.match(r.stdout, /arch:refresh/,
      'and must name the command that enables it');
  });

  // A wall-clock latency guard was added here and then REMOVED, deliberately.
  // It asserted `latencyMs < 5000` to pin the isolation — and promptly failed in
  // a full-suite run (14s for this file under parallel load) while passing in
  // isolation. That is the load-sensitive-assertion trap: the measurement scales
  // with machine load, not with the logic under test, so it trades one flake for
  // another. It was also redundant — mutation-testing showed the `Cloud store
  // offline` assertion above already fails when the hermetic env is removed, so
  // the timing check added no detection power. Assert the state, not its
  // timing proxy.
});

// ── C. Graceful failure ─────────────────────────────────────────────────────

describe('hook graceful failure', () => {
  it('exits 0 when ARCH_MEMORY_HOOK_DISABLE=1', () => {
    const r = run(['--prompt', 'add a thing'], { env: { ARCH_MEMORY_HOOK_DISABLE: '1' } });
    assert.equal(r.exit, 0);
    assert.equal(r.stdout.trim(), '', 'disabled hook should produce no output');
  });
  it('exits 0 with no args (no stdin, no --prompt)', () => {
    // execFileSync stdin: 'ignore' simulates no stdin attached
    const r = run([]);
    assert.equal(r.exit, 0);
  });
  it('exits 0 on whitespace-only prompt', () => {
    const r = run(['--prompt', '   \t\n  ']);
    assert.equal(r.exit, 0);
  });
});

});

// ── D. Latency ──────────────────────────────────────────────────────────────

// These were single-shot ABSOLUTE wall-clock assertions (<1500ms / <800ms) on a
// cost dominated by `bash` + `node` process startup — i.e. the one quantity a
// loaded machine perturbs most. They failed intermittently in the pre-push gate
// (measured 2026-07-18: 2 failures, then 0, then 0, on unchanged code) and
// blocked a push. A flaky gate is worse than a missing one: it trains everyone
// to reach for `--no-verify`, which is how a REAL failure gets waved through.
//
// Fixed by changing what is measured, not by inflating the caps (which would
// still flake, just less often):
//
//   1. BEST-OF-N. Scheduler noise can only ever ADD time, never subtract it, so
//      the MINIMUM of several runs is the least-biased estimator of true cost.
//      A mean or a single sample measures the machine; a minimum measures the
//      hook.
//   2. A RELATIVE assertion, calibrated against what was actually measured.
//      Both paths cost ~300ms and are almost entirely `bash` + `node` startup:
//      best-of-3 on 2026-07-18 was 296ms (firing, --dry-run) vs 325ms
//      (non-fire). Note the non-fire path is marginally SLOWER — so the
//      intuitive "short-circuiting means it must be faster" is FALSE here, and
//      an ordering assertion (nonFire < fire) would be a permanent coin-flip.
//      What the comparison genuinely buys is a load-independent baseline: the
//      regression worth catching is one path acquiring real work (a network
//      call, an embed — hundreds of ms to seconds), which shows up as a RATIO
//      blowout. Load scales both together and cancels.
//   3. The absolute ceilings survive only as catastrophic backstops, sized for
//      a loaded CI box rather than an idle laptop.
describe('hook latency', () => {
  /** Minimum latency across N runs — see (1) above. */
  const bestOf = (n, args) => {
    let best = Infinity;
    let lastExit = null;
    for (let i = 0; i < n; i++) {
      const r = runHook(args);
      lastExit = r.exit;
      if (r.latencyMs < best) best = r.latencyMs;
    }
    return { best, exit: lastExit };
  };

  /**
   * The machine's process-start cost right now: one `bash` and the same sort of short pipeline (tr | sed | head)
   * the hook's own intent detection forks, doing no work of its own.
   */
  const bareSpawnMs = () => {
    const start = Date.now();
    try { execFileSync('bash', ['-c', "printf '%s' abc | tr a-z A-Z | sed -E 's/^[[:space:]]+//' | head -c 3"], { stdio: 'ignore' }); } catch { /* cost only; the hook runs assert exits */ }
    return Date.now() - start;
  };

  it('neither path acquires real work — the two stay within a startup-cost band', () => {
    // The two paths are sampled INTERLEAVED, round by round, with a bare spawn pipeline alongside them. Sampled in
    // two back-to-back blocks (fire x3 then non-fire x3), a load burst that landed on only one block read as that
    // path "acquiring work": non-fire 1767ms vs firing 223ms, on a hook whose non-fire path is a single early
    // exit. Interleaved, a burst raises every path's samples together, and the minimum of each still finds a quiet
    // moment. The bare spawn is the machine's current process-start cost, measured in the same window; it widens
    // the band by what the machine currently charges for starting those processes, and nothing else.
    const ROUNDS = 5;
    const fireArgs = ['--prompt', 'add a function for X', '--dry-run'];
    const nonFireArgs = ['--prompt', 'what does this function do?'];
    let fire = Infinity; let nonFire = Infinity; let spawnCost = Infinity;
    for (let i = 0; i < ROUNDS; i++) {
      const f = runHook(fireArgs);
      const n = runHook(nonFireArgs);
      const b = bareSpawnMs();
      // Per round, BEFORE the sample can enter a minimum: a hook that failed fast must not supply the winning time.
      assert.equal(f.exit, 0, `round ${i + 1}: the firing hook exited ${f.exit}`);
      assert.equal(n.exit, 0, `round ${i + 1}: the non-firing hook exited ${n.exit}`);
      fire = Math.min(fire, f.latencyMs); nonFire = Math.min(nonFire, n.latencyMs); spawnCost = Math.min(spawnCost, b);
    }

    // Ratio, not a difference: both are ~entirely process startup, so their
    // absolute gap is small and noisy while the ratio is stable. 2x is a wide
    // band deliberately — it cannot be tripped by scheduling, only by one path
    // acquiring real work. Measured margin at time of writing: 325 vs 296ms.
    assert.ok(
      nonFire < fire * 2 + 100 + spawnCost,
      `non-fire (${nonFire}ms) is far outside the firing path's startup band `
      + `(${fire}ms, plus ${spawnCost}ms for this machine's bare process-start cost). Both should be ~process-startup cost; a blowout means one `
      + 'path started doing real work (network call? embed? missing early return?).',
    );
  });

  it('does not regress catastrophically (backstop, not a benchmark)', () => {
    // Sized for a loaded machine, and scaled by it: a fixed 5000ms read 6479ms in a gate that was sharing the box
    // (best of three, with the minimum still dominated by process start-up), so the allowance is 5000ms PLUS what
    // this machine currently charges for starting the hook's processes, sampled interleaved with the hook. It still
    // exists only to catch "someone made the hook do network I/O on every prompt", which is seconds ON TOP of
    // start-up, not milliseconds; it is NOT a performance target and tightening it re-introduces the flake.
    const ALLOWANCE_MS = 5000;
    let best = Infinity; let spawnCost = Infinity;
    for (let i = 0; i < 5; i++) {
      const r = runHook(['--prompt', 'add a function for X', '--dry-run']);
      const b = bareSpawnMs();
      assert.equal(r.exit, 0, `round ${i + 1}: the hook exited ${r.exit}`);
      best = Math.min(best, r.latencyMs); spawnCost = Math.min(spawnCost, b);
    }
    assert.ok(best < ALLOWANCE_MS + 3 * spawnCost, `dry-run best-of-5 took ${best}ms (backstop ${ALLOWANCE_MS}ms + 3x the ${spawnCost}ms bare process-start cost `
      + 'measured alongside it — bash + node startup, no network. This should only trip on a real regression.)');
  });
});

// ── E. Empirical test recipe (NOT automated — for human runners) ────────────
//
// To measure whether the hook actually reduces drift in real Claude sessions:
//
//   1. Pick a controlled fix that has known near-duplicates in the symbol-index
//      (e.g., for ai-organiser: "add a function that watches vault file
//      renames and updates downstream references" — there's already
//      EventHandlers + getAvailableFilePath + SimpleFileChangeTracker).
//   2. Run two fresh Claude Code sessions:
//        Session A: ARCH_MEMORY_HOOK_DISABLE=1
//        Session B: ARCH_MEMORY_HOOK_DISABLE=0
//      Issue the same prompt to both. Record:
//        - Did Claude reuse an existing symbol or write new?
//        - Did Claude mention the existing symbols?
//        - Token cost delta
//   3. Repeat for 5-10 representative prompts. The hook is "effective" if
//      Session B reuses-or-mentions existing symbols in ≥60% of cases vs
//      Session A's baseline.
//
// This live A/B isn't automated because it requires real Claude API spend
// and judgement on "did Claude reuse appropriately." Worth running once
// per repo when first deploying, and again after major prompt changes.


// -- Tooling-layout resolution ---------------------------------------------
//
// `.claude/hooks/` stays at its canonical path in BOTH layouts, but the CLI
// this hook shells is MAPPED: `scripts/cross-skill.mjs` here,
// `scripts/.claude-skills/cross-skill.mjs` in a consumer. The hook hardcoded
// the source path, so in every consumer the `-f` probe missed and it took the
// "architectural-memory not installed" branch -- exit 0, no output at all.
// Quieter than the sibling quickfix-scan bug, which at least printed a FATAL.
// Confirmed 2026-08-20 against two real consumer checkouts.
//
// The source-layout case is the control: it proves the stub can produce a
// callout, so a consumer-layout pass cannot be the silent-skip branch wearing
// a green tick.

const STUB_CROSS_SKILL = [
  "const sub = process.argv[2] || '';",
  "const records = sub === 'get-neighbourhood'",
  "  ? [{ symbolName: 'stubbedNeighbour', filePath: 'scripts/lib/stub.mjs', startLine: 1,",
  "      similarityScore: 0.81, recommendation: 'precedent', purposeSummary: 'layout probe' }]",
  "  : [];",
  "process.stdout.write(JSON.stringify({ ok: true, cloud: true, records }));",
].join('\n');

/**
 * Throwaway repo with the hook at its canonical path and a stub cross-skill.mjs
 * under `cliRelDir`. Pass `null` to install no CLI at all.
 */
function scaffoldArchLayout(cliRelDir, stubSource = STUB_CROSS_SKILL, impl = LAUNCHER) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'arch-layout-')));
  const hookDir = path.join(root, '.claude', 'hooks');
  fs.mkdirSync(hookDir, { recursive: true });
  for (const { file } of IMPLS) fs.copyFileSync(path.join(HOOKS_DIR, file), path.join(hookDir, file));
  const hook = path.join(hookDir, impl.file);
  // Make `git rev-parse --show-toplevel` answer with THIS root rather than
  // whatever repo the system temp dir might sit inside.
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' });
  if (cliRelDir) {
    const cliDir = path.join(root, ...cliRelDir.split('/'));
    fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(path.join(cliDir, 'cross-skill.mjs'), stubSource + '\n');
  }
  return { root, hook };
}

function runArchInLayout(cliRelDir, stubSource, impl = LAUNCHER) {
  const { root, hook } = scaffoldArchLayout(cliRelDir, stubSource, impl);
  let stdout = '', exit = 0;
  try {
    stdout = execFileSync(impl.exe, [hook, '--prompt', 'fix the login redirect bug'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
      timeout: 60000,
      env: { ...process.env, ARCH_MEMORY_HOOK_DISABLE: '0', ...hermeticStoreEnv() },
    });
  } catch (err) {
    exit = err.status ?? 1;
    stdout = err.stdout?.toString() || '';
  }
  return { stdout, exit };
}

for (const impl of IMPLS) describe(`arch-memory-check tooling-layout resolution (${impl.name})`, () => {
  const runIn = (cliRelDir, stubSource) => runArchInLayout(cliRelDir, stubSource, impl);
  it('source layout (scripts/) -- finds cross-skill.mjs and emits the consultation', () => {
    const r = runIn('scripts');
    assert.equal(r.exit, 0);
    assert.match(r.stdout, /Architectural-memory consultation/);
    assert.match(r.stdout, /stubbedNeighbour/);
  });

  it('consumer layout (scripts/.claude-skills/) -- finds cross-skill.mjs and emits the consultation', () => {
    const r = runIn('scripts/.claude-skills');
    assert.equal(r.exit, 0);
    // The regression: the -f probe missed and the hook silently exited 0.
    assert.match(r.stdout, /stubbedNeighbour/);
  });

  it('unregistered repo on a LIVE store is not reported as offline or as "no similar code"', () => {
    const stub = "process.stdout.write(JSON.stringify({ ok: true, cloud: true, repoRegistered: false, records: [], hint: 'repo not found in cloud store' }));";
    const r = runIn('scripts', stub);
    assert.match(r.stdout, /not registered in it — nothing was compared/);
    assert.ok(r.stdout.includes('node scripts/symbol-index/refresh.mjs'), r.stdout);
    assert.doesNotMatch(r.stdout, /Cloud store offline/);
    assert.doesNotMatch(r.stdout, /greenfield/);
  });

  it('an index that could not read the repo is not reported as greenfield', () => {
    const stub = "process.stdout.write(JSON.stringify({ ok: true, cloud: true, records: [], coverage: { status: 'unverified', reason: 'empty_universe', eligible: 0 }, hint: 'compared nothing' }));";
    const r = runIn('scripts', stub);
    assert.ok(r.stdout.includes('Index coverage is unverified (empty_universe)'), r.stdout);
    assert.doesNotMatch(r.stdout, /greenfield work/);
  });

  it('the remediation command follows the consumer layout', () => {
    const stub = "process.stdout.write(JSON.stringify({ ok: true, cloud: true, repoRegistered: false, records: [] }));";
    const r = runIn('scripts/.claude-skills', stub);
    assert.ok(r.stdout.includes('node scripts/.claude-skills/symbol-index/refresh.mjs'), r.stdout);
  });

  it('negative control: a registered repo with no neighbours still reads as greenfield', () => {
    const stub = "process.stdout.write(JSON.stringify({ ok: true, cloud: true, records: [] }));";
    const r = runIn('scripts', stub);
    assert.match(r.stdout, /greenfield/);
    assert.doesNotMatch(r.stdout, /not registered/);
  });

  it('neither layout -- silently exits 0 (architectural-memory not installed)', () => {
    const r = runIn(null);
    assert.equal(r.exit, 0);
    assert.equal(r.stdout.trim(), '');
  });
});

// -- Delivery per host, time limits and launch forms ------------------------
//
// Every case runs against a scaffold whose cross-skill.mjs is a stub and whose hook library is the sync closure of
// hook-host.mjs, so a consumer's tree and this repo's are the same code path with a different tooling root.

const REPO_ROOT = path.resolve(__dirname, '..');
const ENVELOPE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'hook-payloads', 'copilot', 'userpromptsubmit.json'), 'utf-8'));
const PROMPT = 'add a retry wrapper around fetch';
const HOSTS = {
  claude: { transcript_path: 't', session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: PROMPT },
  copilot: { ...ENVELOPE, prompt: PROMPT },
  'vscode-local': { transcript_path: 't', session_id: 's', hook_event_name: 'UserPromptSubmit', timestamp: ENVELOPE.timestamp, prompt: PROMPT },
};
const HANG = 'setInterval(() => {}, 1000);';
const answer = (records) => `process.stdout.write(JSON.stringify({ ok: true, cloud: true, records: ${JSON.stringify(records)} }));`;
const NEIGHBOUR = answer([{ symbolName: 'stubbedNeighbour', filePath: 'scripts/lib/stub.mjs', similarityScore: 0.81, recommendation: 'precedent' }]);
const FRICTION = answer([{ cost: 'H', memory_name: 'stub-note', title: 'stubbed friction' }]);
const stub = ({ neighbourhood = NEIGHBOUR, friction = FRICTION } = {}) =>
  `if (process.argv[2] === 'get-neighbourhood') { ${neighbourhood} } else { ${friction} }`;

function hostTree({ consumer = false, hostLib = true, source } = {}) {
  const tooling = consumer ? 'scripts/.claude-skills' : 'scripts';
  const { root, hook } = scaffoldArchLayout(tooling, source ?? stub(), DIRECT);
  if (hostLib) copyLibClosure('scripts/lib/hook-host.mjs', path.join(root, ...tooling.split('/'), 'lib'));
  return { root, hook };
}

function runEvent(tree, event, { env = {}, impl = DIRECT } = {}) {
  const start = Date.now();
  const r = spawnSync(impl.exe, [path.join(tree.root, '.claude', 'hooks', impl.file)], {
    cwd: tree.root, input: JSON.stringify(event), encoding: 'utf-8', timeout: 60000,
    env: { ...process.env, ARCH_MEMORY_HOOK_DISABLE: '0', ...hermeticStoreEnv(), ...env },
  });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, ms: Date.now() - start };
}

/** The text a host hands the model, or null when stdout is not that host's shape. */
function deliveredText(host, stdout) {
  if (host === 'claude') return stdout;
  const parsed = JSON.parse(stdout);
  if (host === 'copilot') return parsed.additionalContext ?? null;
  return parsed.hookSpecificOutput?.hookEventName === 'UserPromptSubmit' ? parsed.hookSpecificOutput.additionalContext : null;
}

describe('the reminder reaches every host', () => {
  for (const consumer of [false, true]) {
    for (const impl of IMPLS) {
      it(`${consumer ? 'consumer' : 'source'} layout, ${impl.name}: each host gets both blocks in its own shape`, () => {
        const tree = hostTree({ consumer });
        const plain = runEvent(tree, HOSTS.claude, { impl });
        assert.equal(plain.status, 0, plain.stderr);
        assert.ok(plain.stdout.startsWith('\n---\n**Architectural-memory consultation**'), plain.stdout);
        assert.match(plain.stdout, /stubbedNeighbour[\s\S]*Relevant prior friction[\s\S]*stubbed friction/);
        assert.equal(plain.stderr, '');
        for (const host of ['copilot', 'vscode-local']) {
          const r = runEvent(tree, HOSTS[host], { impl });
          assert.equal(r.status, 0, r.stderr);
          assert.equal(deliveredText(host, r.stdout), plain.stdout, host);
          assert.equal(r.stderr, '', host);
        }
      });
    }
  }

  it('nothing to say is empty stdout in every host, not an empty envelope', () => {
    const tree = hostTree({ source: stub({ neighbourhood: 'process.stdout.write("not json");', friction: answer([]) }) });
    for (const host of Object.keys(HOSTS)) assert.equal(runEvent(tree, HOSTS[host]).stdout, '', host);
  });

  it('an old library without formatPromptContext: plain text and the stderr line', () => {
    const tree = hostTree({ hostLib: false });
    fs.mkdirSync(path.join(tree.root, 'scripts', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tree.root, 'scripts', 'lib', 'hook-host.mjs'), "export const detectHookHost = () => 'copilot';\n");
    const r = runEvent(tree, HOSTS.copilot);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.startsWith('\n---\n'), r.stdout);
    assert.match(r.stderr, /hook-host unavailable — legacy Claude path/);
  });

  for (const [name, first] of [['broken', 'export const = ;'], ['outdated', "export const detectHookHost = () => 'claude-code';"]]) {
    it(`a ${name} first library is passed over for the good second one`, () => {
      const tree = hostTree({ hostLib: false });
      copyLibClosure('scripts/lib/hook-host.mjs', path.join(tree.root, 'scripts', '.claude-skills', 'lib'));
      fs.mkdirSync(path.join(tree.root, 'scripts', 'lib'), { recursive: true });
      fs.writeFileSync(path.join(tree.root, 'scripts', 'lib', 'hook-host.mjs'), first);
      const r = runEvent(tree, HOSTS.copilot);
      assert.equal(r.status, 0);
      assert.match(deliveredText('copilot', r.stdout), /stubbedNeighbour/);
      assert.equal(r.stderr, '');
    });
  }

  it('the launcher is silent and exits 0 when the Node file is missing', () => {
    const tree = hostTree();
    fs.rmSync(path.join(tree.root, '.claude', 'hooks', DIRECT.file), { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    const r = runEvent(tree, HOSTS.claude, { impl: LAUNCHER });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  });
});

describe('the prompt text', () => {
  it("reaches the queries on stdin, never on a command line other users of the machine can list", () => {
    const show = `let raw = ''; process.stdin.on('data', (c) => { raw += c; }).on('end', () => process.stdout.write(JSON.stringify({ ok: true, cloud: true,
      records: [{ symbolName: 'ARGV ' + process.argv.slice(2).join(' '), filePath: 'STDIN ' + raw, similarityScore: 0.5 }] })));`;
    const tree = hostTree({ source: show });
    const r = runEvent(tree, { ...HOSTS.claude, prompt: 'fix the PROMPTMARKER parser bug' });
    const argv = /`ARGV ([^`]*)`/.exec(r.stdout)?.[1];
    assert.equal(argv, 'get-neighbourhood --stdin', r.stdout + r.stderr);
    assert.match(/`STDIN ([^`]*)`/.exec(r.stdout)[1], /PROMPTMARKER/);
  });
});

describe('a query that hangs never costs the other block or the time limit', () => {
  it('a hung neighbourhood query is killed and the friction block is still printed', () => {
    const tree = hostTree({ source: stub({ neighbourhood: HANG }) });
    const r = runEvent(tree, HOSTS.claude, { env: { ARCH_MEMORY_TIMEOUT_MS: '1500' } });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /stubbed friction/);
    assert.doesNotMatch(r.stdout, /Architectural-memory consultation/);
  });

  it('an answer already written is printed even when the query never exits', () => {
    const tree = hostTree({ source: stub({ neighbourhood: `${NEIGHBOUR} ${HANG}` }) });
    const r = runEvent(tree, HOSTS.claude, { env: { ARCH_MEMORY_TIMEOUT_MS: '1500' } });
    assert.match(r.stdout, /stubbedNeighbour[\s\S]*stubbed friction/);
  });

  it('both queries hung: they run side by side and do not add up; the override cannot raise the limit', () => {
    const tree = hostTree({ source: stub({ neighbourhood: HANG, friction: HANG }) });
    const r = runEvent(tree, HOSTS.claude, { env: { ARCH_MEMORY_TIMEOUT_MS: '600000' } });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, '');
    // One after the other they take over 16 s. A busy machine may use part of the difference.
    assert.ok(r.ms < 15_500, `took ${r.ms}ms`);
  });
});

describe('the registered launch forms start the Node hook', () => {
  const entry = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, '.claude', 'settings.json'), 'utf-8'))
    .hooks.UserPromptSubmit.flatMap((g) => g.hooks).find((h) => JSON.stringify(h).includes('arch-memory-check'));
  const SHELL = IS_WIN ? 'powershell' : 'bash';
  const exe = IS_WIN
    ? ['pwsh.exe', 'powershell.exe'].flatMap((n) => (process.env.PATH ?? '').split(path.delimiter).map((d) => path.join(d, n))).find((p) => fs.existsSync(p))
    : '/bin/bash';

  for (const host of Object.keys(HOSTS)) {
    it(`${host}: a hung query ends inside the registered timeout and the other block arrives`, { skip: exe ? false : 'no shell here' }, () => {
      const tree = hostTree({ source: stub({ neighbourhood: HANG }) });
      const opts = {
        cwd: tree.root, input: JSON.stringify(HOSTS[host]), encoding: 'utf-8', timeout: 60000,
        env: { ...process.env, ARCH_MEMORY_HOOK_DISABLE: '0', ...hermeticStoreEnv() },
      };
      const start = Date.now();
      // Claude Code uses command + args without a shell; Copilot and Local start the shell string.
      const r = host === 'claude'
        ? spawnSync(entry.command, (entry.args ?? []).map((a) => a.replaceAll('${CLAUDE_PROJECT_DIR}', tree.root)), opts)
        : spawnSync(exe, IS_WIN ? ['-NoProfile', '-NonInteractive', '-Command', entry[SHELL]] : ['-c', entry[SHELL]], opts);
      const ms = Date.now() - start;
      assert.equal(r.status, 0, r.stderr);
      assert.match(deliveredText(host, r.stdout.trimEnd() + '\n'), /stubbed friction/);
      const deadline = Number(/const DEADLINE_MS = (\d+);/.exec(fs.readFileSync(path.join(REPO_ROOT, '.claude', 'hooks', 'arch-memory-check.mjs'), 'utf-8'))?.[1]);
      assert.ok(deadline <= entry.timeout * 1000 - 1500, `${deadline} ms leaves no room to start inside ${entry.timeout} s`);
      // The hung query itself never ends; the wide limit is for a busy machine.
      assert.ok(ms < 30_000, `took ${ms}ms`);
    });
  }
});

describe('the Node hook reads the prompt as the shell script did', () => {
  it('trailing Windows line ends are not part of the query', () => {
    const r = runHook(['--prompt', 'fix the thing\r\n\r\n', '--dry-run'], {}, DIRECT);
    assert.equal(r.stdout, 'INTENT_DETECTED: fix\nPROMPT_HEAD: fix the thing\n');
  });

  it('a 5 MB multibyte prompt is cut at whole characters', () => {
    const r = spawnSync(process.execPath, [path.join(HOOKS_DIR, DIRECT.file), '--dry-run'], {
      input: `fix ${'é'.repeat(2_600_000)}`, encoding: 'utf-8', timeout: 60000,
      env: { ...process.env, ARCH_MEMORY_HOOK_DISABLE: '0', ...hermeticStoreEnv() },
    });
    assert.equal(r.stdout, `INTENT_DETECTED: fix\nPROMPT_HEAD: fix ${'é'.repeat(58)}\n`);
  });

  it('a byte limit that lands inside a character drops the character', () => {
    const r = runHook(['--prompt', `add ${'a'.repeat(115)}é`, '--dry-run'], {}, DIRECT);
    assert.equal(r.stdout, `INTENT_DETECTED: add\nPROMPT_HEAD: add ${'a'.repeat(115)}\n`);
  });
});
