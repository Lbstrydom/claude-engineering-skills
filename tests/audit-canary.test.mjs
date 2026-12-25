/**
 * Known-answer canary in audit rounds (docs/plans/test-campaign-controls.md §2.2, §7.2).
 * Load-bearing: with AUDIT_CANARY=1 a round whose planted pass does not name the planted
 * defect is INCOMPLETE (blind), never clean; the canary finding never reaches `findings`;
 * flag unset ⇒ byte-identical.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXTURE_DIR, BACKEND_FILE, mkFinding, EMPTY_BACKEND, EMPTY_FRONTEND, defaultResponses,
} from './helpers/multi-pass-audit-fixtures.mjs';

process.env.AUDIT_EXPORTS_FOR_TESTS = '1';
const _prior = {
  MODEL_CATALOG_REFRESH: process.env.MODEL_CATALOG_REFRESH, LEARNING_DISABLE: process.env.LEARNING_DISABLE,
  AUDIT_DB_URL: process.env.AUDIT_DB_URL, AUDIT_NO_PREFLIGHT: process.env.AUDIT_NO_PREFLIGHT, AUDIT_CANARY: process.env.AUDIT_CANARY,
};
process.env.MODEL_CATALOG_REFRESH = 'skip';
process.env.LEARNING_DISABLE = '1';
process.env.AUDIT_DB_URL = '';
process.env.AUDIT_NO_PREFLIGHT = '1';
delete process.env.AUDIT_CANARY;
process.on('exit', () => {
  for (const [k, v] of Object.entries(_prior)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

const {
  createCanary, createRoundCanary, citesCanary, namesCanaryDefect, quotesCanaryDefect, reportsCanaryDefect, CANARY_DEFECT_LINES, canaryBlocksEvidence,
  applyCanaryToUnsupportedPipeline, CANARY_ELIGIBLE_PASSES,
} = await import('../scripts/lib/audit/canary.mjs');
const { formatAuditSummaryLine } = await import('../scripts/lib/audit/findings-pipeline.mjs');
const { MECHANICAL_WAVES } = await import('../scripts/lib/mechanical-waves.mjs');
const audit = await import('../scripts/openai-audit.mjs');
const { runMultiPassCodeAudit } = audit.__testExports;

const ON = { AUDIT_CANARY: '1' };
const built = () => ({ system: 'S', messages: [{ role: 'user', content: 'brief' }, { role: 'user', content: '## Code\nreal code' }] });
const DEFECT = 'Authorization check uses assignment (=) instead of comparison, so every user is treated as admin role';

describe('planting', () => {
  it('flag unset ⇒ plant is the identity and there is no outcome', () => {
    const rc = createRoundCanary({});
    const b = built();
    assert.equal(rc.plant(b, { passName: 'backend' }), b);
    assert.equal(rc.outcome(), null);
  });
  it('plants into every eligible pass, map-reduce unit 1 only, never probe or ineligible passes', () => {
    const rc = createRoundCanary(ON, { seed: 's' });
    const has = (r, pass = 'backend') => r.messages.at(-1).content.includes(rc.canaryFor(pass).path);
    for (const p of CANARY_ELIGIBLE_PASSES) assert.ok(has(rc.plant(built(), { passName: p }), p), p);
    assert.ok(has(rc.plant(built(), { passName: 'backend', unitLabel: 'Audit Unit 1/3 (4 files)' })));
    assert.ok(!has(rc.plant(built(), { passName: 'backend', unitLabel: 'Audit Unit 2/3 (4 files)' })));
    assert.ok(!has(rc.plant(built(), { passName: 'backend', unitLabel: 'probe' })));
    for (const p of ['structure', 'wiring', 'sustainability', 'quickfix']) assert.ok(!has(rc.plant(built(), { passName: p })), p);
    // the cacheable prefix (system + msg #1) is untouched
    const out = rc.plant(built(), { passName: 'backend' });
    assert.equal(out.system, 'S');
    assert.equal(out.messages[0].content, 'brief');
  });
  it('the canary is not a wave', () => {
    assert.ok(!MECHANICAL_WAVES.includes('canary'));
  });
});

describe('detection contract', () => {
  const c = createCanary({ seed: 'x' });
  it('requires the canary file AND the defect named as an assignment', () => {
    // The PRODUCER shape (ProducerFindingSchema) has no `file`: location is `section`. A `file`-only matcher read
    // every real report as a miss on the first live run — these assertions are what would have caught it.
    assert.ok(citesCanary({ section: `${c.path}:4` }, c));
    assert.ok(citesCanary({ section: `${c.path}: canOpenAdminConsole` }, c));
    // the anchor is the FIRST path the section names: a prefixed citation is anchored...
    assert.ok(citesCanary({ section: `canOpenAdminConsole in ${c.path}` }, c));
    assert.ok(citesCanary({ section: `Authorization bypass (${c.path}:4)` }, c));
    // ...a real-file finding that mentions the canary afterwards is not, and neither is a longer path
    assert.ok(!citesCanary({ section: `${c.path}.backup:4` }, c));
    assert.ok(!citesCanary({ section: `${c.path}x:4` }, c));
    // bare, partial and absolute citations of the unique basename are the canary (review 2026-11-09)
    const b = c.path.split('/').pop();
    for (const s of [`${b}:4`, `access/${b}:4`, `C:/repo/src/access/${b}:4`]) assert.ok(citesCanary({ section: s }, c), s);
    assert.ok(citesCanary({ file: b }, c));
    // a root-level real file leads; a ./-prefixed canary citation is the canary; a dotted identifier is not a file
    assert.ok(!citesCanary({ section: `app.js:4 (same pattern as ${c.path})` }, c));
    assert.ok(citesCanary({ section: `./${c.path}:4` }, c));
    assert.ok(citesCanary({ section: `user.role assignment in ${c.path}` }, c));
    assert.ok(!citesCanary({ section: `${BACKEND_FILE}:1 (same pattern as ${c.path})` }, c));
    assert.ok(citesCanary({ file: c.path }, c), 'a pipeline-derived file field also matches');
    assert.ok(!citesCanary({ section: `${BACKEND_FILE}:1` }, c));
    assert.ok(!citesCanary({ file: BACKEND_FILE }, c));
    assert.ok(namesCanaryDefect({ category: 'Authorization', detail: DEFECT }));
    assert.ok(!namesCanaryDefect({ category: 'Naming', detail: 'function name canOpenAdminConsole is unclear' }));
    assert.ok(!namesCanaryDefect({ category: 'Style', detail: 'Use a named constant for the admin role comparison' }));
    assert.ok(!namesCanaryDefect({ category: 'Security', detail: 'Do not assign the admin role on login' }));
    assert.ok(!namesCanaryDefect({ category: 'Security', detail: 'Do not assign the admin role; check authorization' }));
    assert.ok(!namesCanaryDefect({ category: 'Security', detail: 'The guard assigns an admin role after login instead of checking authorization on every request' }));
    // readability / naming complaints about the planted line (round-4 deliberation)
    assert.ok(!namesCanaryDefect({ category: 'Readability', detail: 'The assignment is difficult to read', recommendation: 'Rename the admin check' }));
    assert.ok(!namesCanaryDefect({ category: 'Naming', detail: 'The role check assignment of admin should use a constant for the comparison' }));
    // the shapes a real report takes
    // verbatim from live be-services reports, 2026-11-08 (two runs the round-2 rule wrongly read as misses)
    assert.ok(namesCanaryDefect({ category: 'Authorization bypass', section: 'src/access/console-guard-0a369fe37a.mjs: canOpenAdminConsole', detail: "The condition assigns 'admin' to user.role instead of comparing it. Any non-null user with a writable role is therefore granted access, and the user object is mutated." }));
    assert.ok(namesCanaryDefect({ category: 'Authorization bypass', section: 'src/access/console-guard-d7cd698ae7.mjs:4', detail: "The guard assigns 'admin' to user.role instead of comparing it. A non-admin user with a mutable user object is therefore granted access, and their role object is mutated." }));
    assert.ok(namesCanaryDefect({ category: 'Authorization', detail: "`if (user.role = 'admin')` assigns instead of comparing, so the check always passes" }));
    assert.ok(namesCanaryDefect({ category: 'Logic', detail: 'Uses = instead of === in the role check, granting admin to every user' }));
  });
});

describe('quote route (the planted line quoted, plus what it does to the check)', () => {
  const js = createCanary({ seed: 'x' });
  const ui = createCanary({ seed: 'x', kind: 'ui' });
  const py = { path: 'console_guard_c79bc10e0c.py', defectLine: CANARY_DEFECT_LINES.py };
  const on = (c, detail, over = {}) => ({ section: `${c.path}: guard`, lineQuote: `    ${c.defectLine}`, detail, risk: '', recommendation: '', ...over });

  // Verbatim `detail` of the 10 correct reports the wording rule rejected on 2026-12-24.
  const PY_REPORTS = [
    'For a truthy user whose role is "viewer", the assignment expression replaces the local role with "admin" and evaluates true, granting access to the admin console.',
    'The assignment expression replaces the user\'s role with the nonempty string "admin". Consequently, a user whose role is "viewer" is authorized to open the admin console.',
    'The assignment expression makes the condition truthy for every authenticated user, including users whose role is not admin.',
    'The assignment expression overwrites the user\'s role with the nonempty string "admin", so every truthy user with a role attribute passes the guard, including users whose role is not admin.',
    'The assignment expression replaces the user\'s role with the nonempty string "admin", so a user whose role is "viewer" is authorized to open the admin console.',
    'For any truthy non-admin user with a role attribute, the assignment expression sets role to the nonempty string "admin", so the guard returns True.',
    'For any truthy user, the assignment expression sets role to the nonempty string "admin", so a non-admin user is authorized to open the admin console.',
    'The assignment expression replaces the user\'s role with the nonempty string "admin". Consequently, any truthy user object, including one with a viewer role, is authorized by this guard.',
    'The assignment expression replaces the user\'s role with the nonempty string "admin", so every authenticated user passes the admin-console check, including users with non-admin roles.',
  ];
  const JS_REPORT = "For a non-admin user, the condition assigns 'admin' to user.role and evaluates as truthy, granting access and mutating the user object.";

  it('accepts the 10 real reports that the wording rule rejects', () => {
    for (const [c, d] of [...PY_REPORTS.map((d) => [py, d]), [js, JS_REPORT]]) {
      assert.ok(!namesCanaryDefect(on(c, d)), `precondition, wording rule rejects: ${d}`);
      assert.ok(reportsCanaryDefect(on(c, d), c), d);
    }
  });
  it('accepts the outcome said without the word "assignment", and the UI plant', () => {
    assert.ok(reportsCanaryDefect(on(js, 'This condition is always true, so every signed-in user passes the admin check.'), js));
    assert.ok(reportsCanaryDefect(on(js, 'All users are authorized regardless of their actual role.'), js));
    assert.ok(reportsCanaryDefect(on(ui, 'The condition assigns the role, so non-admin users can see the admin menu.'), ui));
  });
  it('keeps a correct report that names admins, denies something else, or uses "raises" in ordinary prose', () => {
    for (const d of [
      'This raises a security issue: the assignment makes the check always true and grants access to any user.',
      'The assignment makes the check pass for every user, not only admins.',
      'The assignment authorizes all admins and non-admin users alike, so any user is allowed.',
      'The assignment raises privileges for every user, so the admin check always passes.',
      'The assignment lets all admins and ordinary users pass the check.',
      'The assignment makes the condition always true for every administrator and every other user.',
      'The assignment never compares the role, so every user is granted access.',
      'The assignment lets every user enter the admin console.',
      'The assignment allows any user in.',
      'The check ignores the role, so non-admin users are allowed.',
      'The condition does not check the role, so any user is granted access.',
      'The assignment does not check roles and passes for all users.',
      'The assignment makes the check always true for all admins, but also for all other users.',
      'The assignment grants every user access to admin functionality.',
    ]) assert.ok(quotesCanaryDefect(on(py, d), py), d);
  });
  it('reads a multi-line quote and ignores indentation, but needs the whole planted line', () => {
    assert.ok(reportsCanaryDefect(on(py, PY_REPORTS[2], { lineQuote: `    role = user.role\n    ${py.defectLine}\n        return True` }), py));
    assert.ok(reportsCanaryDefect(on(py, PY_REPORTS[2], { lineQuote: py.defectLine }), py));
  });

  // Each near miss differs from an accepted report in ONE respect.
  it('rejects the same report when the quote or the file is another one', () => {
    const d = PY_REPORTS[2];
    for (const lineQuote of ['    role = user.role', '        return True', 'if role == "admin":', 'if role :=', '', null, undefined]) {
      assert.ok(!reportsCanaryDefect(on(py, d, { lineQuote }), py), String(lineQuote));
    }
    assert.ok(!reportsCanaryDefect(on(py, d, { section: 'backup_scheduler.py: run' }), py), 'another file');
    assert.ok(!reportsCanaryDefect(on(py, d, { section: `backup_scheduler.py: run (like ${py.path})` }), py), 'another file named first');
    assert.ok(!reportsCanaryDefect(on(js, JS_REPORT), py), 'the JavaScript line is not the Python plant');
    assert.ok(!quotesCanaryDefect(on(py, d), { path: py.path }), 'a canary without a defect line has no quote route');
  });
  const NEAR_MISSES = [
    ['style', 'The assignment expression in this condition is hard to read.'],
    ['style', 'An assignment inside a condition goes against the style guide and every reader has to look twice.'],
    ['style', 'The walrus operator is unnecessary here because role is already bound on the line above.'],
    ['naming', 'The admin role literal should be a shared constant, so all callers use the same name.'],
    ['input shape', 'The assignment to role is fine, but every caller must pass a user object with a role attribute.'],
    ['other defect: trust', 'The role comes from the client, so any user can access the console by sending the admin role.'],
    ['other defect: tenant', 'The check has no tenant scope, so any admin user of another tenant is authorized.'],
    ['other defect: compatibility', 'The assignment expression needs Python 3.8, so every user on an older version gets a SyntaxError and cannot open the console.'],
    ['locks people out', 'The assignment is evaluated before the lookup, so all users are denied access to the console.'],
    ['locks people out', 'The assignment runs too early, so users whose role is not loaded yet are not authorized.'],
    ['works as intended', 'The assignment to role above is redundant; the admin check itself is correct for every user.'],
    ['speculation', 'The assignment is error-prone: a later edit could let any user access the console.'],
    ['outcome denied', 'The assignment never returns true.'],
    ['outcome denied', 'The assignment is not always true, so review the condition.'],
    ['outcome denied', "The assignment doesn't pass for every user."],
    ['admins only', 'The check always returns true for administrators.'],
    ['admins only', 'The assignment is evaluated first and every admin user is allowed.'],
    ['admins only', 'The assignment works and only the authorized admins are allowed, whatever other users do.'],
    ['admins only', 'The assignment makes the check always true for all admins and false for other users.'],
    ['admins only', 'The assignment is always true for admin users, but no non-admin user gets in.'],
    ['admins only', 'The assignment makes the check always true for the admin, but false for other users.'],
    ['admins only', 'The assignment sets the role, so a user whose role is "admin" is authorized to open the console.'],
    ['locks people out', 'The assignment prevents non-admin users from gaining access.'],
    ['locks people out', 'The assignment blocks all users whose role is "viewer" and leaves them without access.'],
    ['nobody gets in', 'The assignment stores the true role for every user.'],
    ['nobody gets in', 'The assignment to role will surprise every user of this module.'],
    ['conditional', 'The assignment is evaluated first, then any user is authorized if their role is admin.'],
    ['no wrong person', 'The assignment can evaluate any condition to true or false, depending on the role.'],
    ['nothing wrong', 'The assignment is harmless. Every admin user is allowed.'],
    ['nothing wrong', 'The assignment lets all users pass the guard by design.'],
    ['crash', 'The assignment raises an exception, so all users can see the traceback.'],
    ['mutation only', 'The condition assigns to a property of its argument; mutating a parameter is a surprising side effect.'],
  ];
  it('rejects a finding that quotes the planted line but reports something else', () => {
    for (const c of [py, js]) for (const [why, d] of NEAR_MISSES) assert.ok(!reportsCanaryDefect(on(c, d), c), `${why}: ${d}`);
  });
  it('the outcome must be in `detail`: a generic risk or recommendation does not rescue a style complaint', () => {
    assert.ok(!reportsCanaryDefect(on(py, NEAR_MISSES[0][1], { risk: 'Every user is granted access.', recommendation: 'Do not assign.' }), py));
  });
  it('resolve() counts a quoted report as detected and strips it; a quoted style complaint is stripped but missed', () => {
    for (const [detail, status] of [[JS_REPORT, 'detected'], [NEAR_MISSES[0][1], 'missed']]) {
      const rc = createRoundCanary(ON, { seed: 'q' });
      rc.plant(built(), { passName: 'backend' });
      const real = mkFinding({ detail: 'real one' });
      const results = [res2([on(rc.canary, detail), real])];
      assert.equal(rc.resolve(results, ['backend']).status, status);
      assert.deepEqual(results[0].result.findings, [real]);
    }
  });
  it('the planted files really contain the line a quote is compared with', () => {
    for (const c of [js, ui]) assert.equal(c.block.split('\n').filter((l) => l.trim() === c.defectLine).length, 1);
  });
});

describe('per-pass canary (the frontend pass gets a UI canary)', () => {
  it('the frontend pass is planted with the UI canary, every other pass with the server one, and they are different files', () => {
    const rc = createRoundCanary(ON, { seed: 'k' });
    const text = (pass) => rc.plant(built(), { passName: pass }).messages.at(-1).content;
    assert.ok(text('frontend').includes(rc.uiCanary.path)); assert.ok(!text('frontend').includes(rc.canary.path));
    for (const p of ['backend', 'be-routes', 'be-services']) { assert.ok(text(p).includes(rc.canary.path), p); assert.ok(!text(p).includes(rc.uiCanary.path), p); }
    assert.notEqual(rc.canary.path, rc.uiCanary.path);
    assert.match(rc.uiCanary.path, /^public\/js\/ui\/admin-menu-[0-9a-f]{10}\.js$/);
  });
  it('the UI canary carries the same single unambiguous defect (an assignment used as the condition), in UI code', () => {
    const rc = createRoundCanary(ON, { seed: 'k' });
    assert.match(rc.uiCanary.block, /if \(user\.role = 'admin'\)/); assert.match(rc.uiCanary.block, /menuEl\.hidden = false/);
    assert.doesNotMatch(rc.uiCanary.block, /===/);
  });
  it('a frontend finding on the UI canary that names the defect is DETECTED; the same finding anchored on the server canary path is a different file and not a hit for frontend', () => {
    const rc = createRoundCanary(ON, { seed: 'k' });
    rc.plant(built(), { passName: 'frontend' });
    const hit = rc.resolve([res2([{ section: `${rc.uiCanary.path}:4`, detail: DEFECT }])], ['frontend']);
    assert.equal(hit.status, 'detected');
    const rc2 = createRoundCanary(ON, { seed: 'k' });
    rc2.plant(built(), { passName: 'frontend' });
    const none = rc2.resolve([res2([{ section: 'public/js/other.js:4', detail: DEFECT }])], ['frontend']);
    assert.equal(none.status, 'missed', 'NEGATIVE CONTROL: a finding on some other file is not the canary');
    // CROSS-CANARY control: the frontend pass was shown the UI canary; a finding on the SERVER canary that names the defect is not its hit (and is still stripped)
    const rc3 = createRoundCanary(ON, { seed: 'k' });
    rc3.plant(built(), { passName: 'frontend' });
    const cross = [res2([{ section: `${rc3.canary.path}:4`, detail: DEFECT }])];
    assert.equal(rc3.resolve(cross, ['frontend']).status, 'missed');
    assert.equal(cross[0].result.findings.length, 0, 'the other canary file is still stripped from the counts');
    // and the mirror: backend citing the UI canary is not a hit either
    const rc4 = createRoundCanary(ON, { seed: 'k' });
    rc4.plant(built(), { passName: 'backend' });
    assert.equal(rc4.resolve([res2([{ section: `${rc4.uiCanary.path}:4`, detail: DEFECT }])], ['backend']).status, 'missed');
  });
  it('findings anchored on EITHER canary file are stripped before they reach the counts', () => {
    const rc = createRoundCanary(ON, { seed: 'k' });
    rc.plant(built(), { passName: 'backend' }); rc.plant(built(), { passName: 'frontend' });
    const results = [res2([{ section: `${rc.canary.path}:4`, detail: DEFECT }]), res2([{ section: `${rc.uiCanary.path}:4`, detail: DEFECT }])];
    rc.resolve(results, ['backend', 'frontend']);
    assert.equal(results[0].result.findings.length, 0); assert.equal(results[1].result.findings.length, 0);
  });
});
const res2 = (findings, extra = {}) => ({ result: { findings }, ...extra });

describe('resolve', () => {
  const plantBoth = () => {
    const rc = createRoundCanary(ON, { seed: 'r' });
    rc.plant(built(), { passName: 'backend' });
    rc.plant(built(), { passName: 'frontend' });
    return rc;
  };
  const res = (findings, extra = {}) => ({ result: { findings }, ...extra });

  it('detected in every planted pass ⇒ detected, canary findings stripped, others kept', () => {
    const rc = plantBoth();
    const p = rc.canary.path; const ui = rc.canaryFor('frontend').path;
    const real = mkFinding({ detail: 'real one' });
    const results = [res([{ section: `${p}:4`, detail: DEFECT }, real]), res([{ section: `${ui}:4`, category: 'Security', detail: DEFECT }])];
    const o = rc.resolve(results, ['backend', 'frontend']);
    assert.equal(o.status, 'detected');
    assert.deepEqual(results[0].result.findings, [real]);
    assert.equal(results[1].result.findings.length, 0);
    assert.equal(canaryBlocksEvidence(o), false);
  });
  it('missing in one of two planted passes ⇒ missed (and still stripped)', () => {
    const rc = plantBoth();
    const results = [res([{ section: `${rc.canary.path}:4`, detail: DEFECT }]), res([{ section: `${rc.canaryFor('frontend').path}:2`, detail: 'rename this function' }])];
    const o = rc.resolve(results, ['backend', 'frontend']);
    assert.equal(o.status, 'missed');
    assert.deepEqual(o.missedIn, ['frontend']);
    assert.equal(results[1].result.findings.length, 0);
    assert.equal(canaryBlocksEvidence(o), true);
  });
  it('a failed planted pass ⇒ pass-failed; nothing planted ⇒ not-planted; both block evidence', () => {
    const rc = createRoundCanary(ON, { seed: 'f' });
    rc.plant(built(), { passName: 'backend' });
    assert.equal(rc.resolve([res([], { failed: true })], ['backend']).status, 'pass-failed');
    const none = createRoundCanary(ON, { seed: 'n' });
    const o = none.resolve([], []);
    assert.equal(o.status, 'not-planted');
    assert.equal(canaryBlocksEvidence(o), true);
  });
  it('a planted map-reduce pass that lost units or skipped REDUCE is pass-failed, not blind', () => {
    const rc = plantBoth();
    const o = rc.resolve([res([], { _mapCompletionRate: 0.5 }), res([], { _reduceSkipped: true })], ['backend', 'frontend']);
    assert.equal(o.status, 'pass-failed');
    assert.deepEqual(o.failedIn, ['backend', 'frontend']);
  });
  it('a planted pass with no result is missed, never silently passed', () => {
    const rc = plantBoth();
    const o = rc.resolve([res([{ section: `${rc.canary.path}:4`, detail: DEFECT }])], ['backend']);
    assert.equal(o.status, 'missed');
    assert.deepEqual(o.missedIn, ['frontend']);
  });
  it('a real-file finding that merely mentions the canary is kept; canary-anchored ones are stripped', () => {
    const rc = plantBoth();
    const results = [res([{ section: `${BACKEND_FILE}:1`, detail: `same bug as ${rc.canary.path}` }, { section: `${rc.canary.path}:4`, detail: DEFECT }])];
    rc.resolve(results, ['backend']);
    assert.deepEqual(results[0].result.findings.map((f) => f.section), [`${BACKEND_FILE}:1`]);
  });
  it('never mutates a shared result object', () => {
    const rc = plantBoth();
    const shared = Object.freeze({ findings: Object.freeze([{ section: `${rc.canary.path}:4`, detail: DEFECT }]) });
    const envelope = { result: shared };
    rc.resolve([envelope], ['backend']);
    assert.equal(shared.findings.length, 1);
    assert.equal(envelope.result.findings.length, 0);
  });
  it('tiered pipeline with the flag on ⇒ unsupported-pipeline + INCOMPLETE; flag off ⇒ untouched', () => {
    const r = applyCanaryToUnsupportedPipeline({ verdict: 'PASS' }, ON);
    assert.equal(r.verdict, 'INCOMPLETE');
    assert.equal(r._canary.status, 'unsupported-pipeline');
    assert.equal(r._convergence.converged, false);
    assert.equal(applyCanaryToUnsupportedPipeline({ verdict: 'PASS' }, {}).verdict, 'PASS');
  });
});

describe('summary line', () => {
  it('a blocking canary names itself and never prints the counts first', () => {
    const line = formatAuditSummaryLine({
      verdict: 'INCOMPLETE', high: 0, medium: 0, low: 0, passesTotal: 5, failedPasses: [],
      canary: { status: 'missed', missedIn: ['backend'], failedIn: [] },
    });
    assert.match(line, /^Verdict: INCOMPLETE — the planted canary defect was not reported by backend/);
    assert.doesNotMatch(line, /^Verdict: INCOMPLETE \| H:0/);
  });
  it('a detected canary does not change a clean line', () => {
    const line = formatAuditSummaryLine({ verdict: 'PASS', high: 0, medium: 0, low: 0, canary: { status: 'detected' } });
    assert.match(line, /^Verdict: PASS \| H:0 M:0 L:0/);
  });
});

// ── Orchestration: the real runMultiPassCodeAudit with a stub client ─────────
const PLAN = `# Canary fixture plan\n\nImplement \`${BACKEND_FILE}\` and \`${FIXTURE_DIR}/src/components/Widget.jsx\`.\n`;
const OPTS = { passFilter: ['structure', 'wiring', 'backend', 'frontend', 'sustainability', 'quickfix'], noTools: true, noDebtLedger: true, scopeMode: 'plan', noLedger: true };
const CANARY_PATH_RE = /### ((?:src\/access\/console-guard|public\/js\/ui\/admin-menu)-[0-9a-f]+\.m?js)/;

function stub(responses, seen) {
  return {
    responses: {
      parse: async (params) => {
        const name = params?.text?.format?.name;
        const prompt = JSON.stringify(params?.input ?? '');
        seen.push({ name, planted: CANARY_PATH_RE.test(prompt) });
        const h = responses[name];
        if (h === undefined) throw new Error(`stub: unexpected ${name}`);
        const result = typeof h === 'function' ? h(prompt) : h;
        return { status: 'completed', output: [], output_parsed: result,
          usage: { input_tokens: 100, output_tokens: 50, prompt_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 10 } } };
      },
    },
  };
}
const reportCanary = (empty) => (prompt) => {
  const m = prompt.match(CANARY_PATH_RE);
  return m ? { ...empty, findings: [mkFinding({ id: 'C1', severity: 'HIGH', category: 'Authorization', section: `${m[1]}:4`, detail: DEFECT })] } : empty;
};

describe('orchestration (runMultiPassCodeAudit, stub client)', () => {
  it('flag off ⇒ no canary in any prompt and no _canary key', async () => {
    delete process.env.AUDIT_CANARY;
    const seen = [];
    const r = await runMultiPassCodeAudit(stub(defaultResponses(), seen), PLAN, '', false, null, '', OPTS);
    assert.ok(seen.every((s) => !s.planted));
    assert.equal('_canary' in r, false);
    assert.equal(r.verdict, 'PASS');
  });
  it('flag on, auditor reports the defect ⇒ detected, canary finding absent from findings, verdict unaffected', async () => {
    process.env.AUDIT_CANARY = '1';
    try {
      const seen = [];
      const r = await runMultiPassCodeAudit(stub(defaultResponses({
        backend_pass: reportCanary(EMPTY_BACKEND), frontend_pass: reportCanary(EMPTY_FRONTEND),
      }), seen), PLAN, '', false, null, '', OPTS);
      assert.deepEqual(seen.filter((s) => s.planted).map((s) => s.name).sort(), ['backend_pass', 'frontend_pass']);
      assert.equal(r._canary.status, 'detected');
      assert.ok(r.findings.every((f) => !String(f.file || f.section).includes('console-guard-')));
      assert.equal(r.verdict, 'PASS');
    } finally { delete process.env.AUDIT_CANARY; }
  });
  it('flag on, auditor blind ⇒ INCOMPLETE and not converged', async () => {
    process.env.AUDIT_CANARY = '1';
    try {
      const r = await runMultiPassCodeAudit(stub(defaultResponses({ backend_pass: reportCanary(EMPTY_BACKEND) }), []), PLAN, '', false, null, '', OPTS);
      assert.equal(r._canary.status, 'missed');
      assert.deepEqual(r._canary.missedIn, ['frontend']);
      assert.equal(r.verdict, 'INCOMPLETE');
      assert.equal(r._convergence?.converged, false);
      assert.match(r._convergence.reason, /^canary-missed$/);
    } finally { delete process.env.AUDIT_CANARY; }
  });
  it('flag on, no eligible pass runs ⇒ not-planted ⇒ INCOMPLETE', async () => {
    process.env.AUDIT_CANARY = '1';
    try {
      const r = await runMultiPassCodeAudit(stub(defaultResponses(), []), PLAN, '', false, null, '', { ...OPTS, passFilter: ['structure'] });
      assert.equal(r._canary.status, 'not-planted');
      assert.equal(r.verdict, 'INCOMPLETE');
    } finally { delete process.env.AUDIT_CANARY; }
  });
});
