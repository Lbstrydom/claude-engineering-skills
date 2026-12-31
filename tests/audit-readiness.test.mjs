/**
 * Work-consumer feedback 2026-11-15, items 1 + 3: a fresh worktree has no audit
 * route, and degraded audits were offered against the user's ruling; CRLF in
 * fresh worktrees broke byte-identity tests.
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  checkAuditReadiness, resolveAuditRoute, degradedAuditsForbidden, FORBID_DEGRADED_VAR, SHARED_ENV_HINT,
} from '../scripts/lib/install/audit-readiness.mjs';
import { parseAuditRoute } from '../scripts/lib/audit-route.mjs';
import { composeEnvLayers } from '../scripts/lib/load-shared-env.mjs';
import { assessEolHazard, gitattributesPinsEol, probeEolHazard } from '../scripts/lib/eol-hazard.mjs';
import { hydrationNotes } from '../scripts/skills-hydrate.mjs';
import { MARKER_BLOCK } from '../scripts/lib/worktree-preflight.mjs';
import { Report } from '../scripts/lib/doctor/report.mjs';
import { readerOf } from './helpers/fixtures.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = readerOf(REPO);
const items = (r) => r.sections.flatMap((s) => s.items);
const noEol = () => ({ measured: true, hazard: false, reason: null });

describe('audit route — the ROUTE oracle, never one env var', () => {
  test('no key and no Azure profile → route MISSING, a FAIL naming ~/.audit-loop.env', () => {
    const r = new Report();
    const route = checkAuditReadiness({}, r, REPO, { probeEol: noEol });
    assert.equal(route.available, false);
    const item = items(r).find((i) => i.label === 'audit route: MISSING');
    assert.ok(item, 'audit route: MISSING line present');
    assert.equal(item.status, 'FAIL');
    assert.match(item.fix, /~\/\.audit-loop\.env/);
    assert.match(item.fix, /Do not copy a \.env/, 'never tells the agent to copy a .env — says the opposite');
    assert.equal(r.failures, 1);
  });

  test('Azure profile with no OPENAI_API_KEY → route azure (not MISSING)', () => {
    const env = { AZURE_OPENAI_ENDPOINT: 'https://x.openai.azure.com', AZURE_OPENAI_API_KEY: 'k', AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt' };
    assert.deepEqual(resolveAuditRoute(env).route, 'azure');
    const r = new Report();
    checkAuditReadiness(env, r, REPO, { probeEol: noEol });
    assert.ok(items(r).some((i) => i.label === 'audit route: azure' && i.status === 'PASS'));
  });

  test('public key → route public', () => {
    assert.equal(resolveAuditRoute({ OPENAI_API_KEY: 'sk-x' }).route, 'public');
  });

  test('the printed route is a value AUDIT_ROUTE accepts, for both routes', () => {
    const az = { AZURE_OPENAI_ENDPOINT: 'https://x.openai.azure.com', AZURE_OPENAI_API_KEY: 'k', AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt' };
    for (const [env, want] of [[{ OPENAI_API_KEY: 'sk-x' }, 'direct'], [az, 'azure'], [{ ...az, OPENAI_API_KEY: 'sk-x', AUDIT_ROUTE: 'direct' }, 'direct']]) {
      const r = new Report();
      checkAuditReadiness(env, r, REPO, { probeEol: noEol });
      const [, printed] = /^audit route: (\S+)/.exec(items(r).find((i) => i.label.startsWith('audit route:')).label);
      assert.equal(printed, want);
      assert.equal(parseAuditRoute({ AUDIT_ROUTE: printed }), want);
    }
  });

  test('half-configured Azure → MISSING with a reason, never a throw', () => {
    const res = resolveAuditRoute({ AZURE_OPENAI_ENDPOINT: 'https://x.openai.azure.com' });
    assert.equal(res.available, false);
    assert.match(res.reason, /half-configured/);
  });
});

describe('AUDIT_FORBID_DEGRADED repo policy', () => {
  test('1 → forbidden; anything else → allowed', () => {
    assert.equal(degradedAuditsForbidden({ [FORBID_DEGRADED_VAR]: '1' }), true);
    assert.equal(degradedAuditsForbidden({ [FORBID_DEGRADED_VAR]: '0' }), false);
    assert.equal(degradedAuditsForbidden({}), false);
    const r = new Report();
    checkAuditReadiness({ [FORBID_DEGRADED_VAR]: '1' }, r, REPO, { probeEol: noEol });
    assert.ok(items(r).some((i) => i.label === 'degraded audits: forbidden'));
  });

  test('the prerequisite ladder stops at AUDIT_NOT_RUN under the policy and names ~/.audit-loop.env', () => {
    const ladder = read('docs/audit/shared-references/prerequisite-ladder.md');
    assert.match(ladder, /degraded audits: forbidden/);
    assert.match(ladder, /AUDIT_FORBID_DEGRADED=1/);
    assert.match(ladder, /AUDIT_NOT_RUN — no auditor route \(degraded audits forbidden by repo policy\)/);
    assert.match(ladder, /Do not offer the substitute/);
    assert.ok(ladder.includes(SHARED_ENV_HINT));
    assert.match(ladder, /Do not read, copy or print a `\.env`/);
    assert.doesNotMatch(ladder, /npm run\s+check-setup/, 'no such npm script exists — name the tooling by path');
  });
});

describe('~/.audit-loop.env is named where a worktree flow starts', () => {
  test('the worktree preflight marker names it', () => {
    assert.ok(MARKER_BLOCK.includes('`~/.audit-loop.env`'));
    assert.doesNotMatch(MARKER_BLOCK, /route comes from/, 'the file is one place keys can live, not THE source of the route');
  });
  test('/cycle Step 0 names it and the check-setup route line', () => {
    const step0 = read('skills/cycle/SKILL.md').split('## Step 0 — Parse Input')[1].split('| Input shape')[0];
    assert.ok(step0.includes('~/.audit-loop.env'));
    assert.match(step0, /audit route:/);
    assert.match(step0, /degraded audits: forbidden/);
  });
  test('check-setup runs the readiness section first', () => {
    const src = read('scripts/check-setup.mjs');
    const main = src.slice(src.indexOf('async function main()'));
    assert.ok(main.indexOf('checkAuditReadiness(') > -1);
    assert.ok(main.indexOf('checkAuditReadiness(') < main.indexOf('checkAuditLoop('));
  });
});

describe('CRLF hazard — autocrlf=true AND no repo-wide eol=lf rule', () => {
  test('the pair is a hazard; either half alone is not', () => {
    assert.equal(assessEolHazard({ autocrlf: 'true', gitattributes: null }).hazard, true);
    assert.equal(assessEolHazard({ autocrlf: 'true', gitattributes: '*.sh text eol=lf\n' }).hazard, true, 'per-extension rule is not full');
    assert.equal(assessEolHazard({ autocrlf: 'true', gitattributes: '* text=auto eol=lf\n' }).hazard, false);
    assert.equal(assessEolHazard({ autocrlf: 'input', gitattributes: null }).hazard, false);
    assert.equal(assessEolHazard({ autocrlf: 'yes', gitattributes: null }).hazard, true, 'git bool spellings, not just "true"');
    assert.equal(assessEolHazard({ autocrlf: null, gitattributes: null }).hazard, false);
  });
  test('comments and -text count correctly', () => {
    assert.equal(gitattributesPinsEol('# * text=auto eol=lf\n'), false);
    assert.equal(gitattributesPinsEol('* -text\n'), true);
  });
  test('rules apply in order: a later eol UNSET re-opens the pin; an explicit eol=crlf subset does not', () => {
    assert.equal(gitattributesPinsEol('* text=auto eol=lf\n*.md !eol\n'), false);
    assert.equal(gitattributesPinsEol('* text=auto eol=lf\n*.cmd text eol=crlf\n'), true, 'a deliberate CRLF subset is pinned, not autocrlf');
    assert.equal(gitattributesPinsEol('*.md -eol\n* text=auto eol=lf\n'), true, 'a later repo-wide pin wins');
    assert.equal(gitattributesPinsEol('* text=auto eol=lf\n*.md text\n'), true, 'a later rule naming no eol leaves it set');
  });
  test('probe reads git\'s effective value and the repo-root file; a git failure is "not measured"', () => {
    const run = (args) => {
      if (args[0] === 'rev-parse') return `${REPO}\n`;
      if (args[0] === 'config') return 'true\n';
      throw new Error('unexpected');
    };
    // This repo pins eol=lf, so even autocrlf=true is no hazard here.
    assert.equal(probeEolHazard(REPO, { run }).hazard, false);
    const r = probeEolHazard(REPO, { run: () => { throw new Error('not a repo'); } });
    assert.deepEqual([r.measured, r.hazard], [false, false]);
    const fail = (status) => (args) => {
      if (args[0] === 'rev-parse') return `${REPO}\n`;
      throw Object.assign(new Error('git config failed'), { status });
    };
    assert.equal(probeEolHazard(REPO, { run: fail(1) }).measured, true, 'exit 1 is "unset": measured');
    const broken = probeEolHazard(REPO, { run: fail(128) });
    assert.equal(broken.measured, false, 'any other failure is not measured, never "unset"');
    assert.match(broken.reason, /could not read core\.autocrlf/);
  });
  test('check-setup warns with the fix; hydrate prints the warning and the keys note', () => {
    const r = new Report();
    checkAuditReadiness({ OPENAI_API_KEY: 'x' }, r, REPO, { probeEol: () => ({ measured: true, hazard: true, reason: 'core.autocrlf=true and no .gitattributes' }) });
    const w = items(r).find((i) => i.label === 'line endings: CRLF hazard');
    assert.equal(w?.status, 'WARN');
    assert.match(w.fix, /eol=lf/);
    const notes = hydrationNotes({ action: 'copy' }, { measured: true, hazard: true, reason: 'x' });
    assert.ok(notes.some((n) => /WARN line endings/.test(n)));
    assert.ok(notes.some((n) => n.includes('~/.audit-loop.env') && n.includes('audit route:')));
    assert.deepEqual(hydrationNotes({ action: 'noop' }, { measured: true, hazard: false }), []);
  });
});

// VS Code can start an agent without variables that only the launch environment carries, so the setup check compares
// what the terminal sees with what the files alone give (docs/plans/skills-on-vscode.md §2.2).
describe('files-only view — what an editor agent may see', () => {
  const az = { AZURE_OPENAI_ENDPOINT: 'https://corp.openai.azure.com', AZURE_OPENAI_API_KEY: 'azkey-SECRET', AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-dep' };
  const layered = ({ inherited = {}, local = {}, shared = {}, errors = [], sharedPath = '/home/u/.audit-loop.env' } = {}) =>
    ({ layers: { inherited, local, shared }, errors, sharedPath });
  const run = (layers) => {
    const r = new Report();
    const { env } = composeEnvLayers(layers.layers);
    checkAuditReadiness(env, r, REPO, { probeEol: noEol, layers });
    return { r, warns: items(r).filter((i) => i.status === 'WARN' && i.label.startsWith('editor agent')), all: items(r) };
  };
  const text = (list) => list.map((i) => `${i.label} ${i.detail ?? ''} ${i.fix ?? ''}`).join('\n');

  test('key only in the launch environment → one WARN naming the variable and the shared file, no value', () => {
    const { r, warns } = run(layered({ inherited: { OPENAI_API_KEY: 'sk-SECRET-9' } }));
    assert.equal(warns.length, 1);
    assert.match(text(warns), /may have no audit route/);
    assert.match(text(warns), /OPENAI_API_KEY/);
    assert.ok(text(warns).includes(SHARED_ENV_HINT));
    assert.ok(!text(warns).includes('SECRET'));
    assert.equal(r.failures, 0, 'the terminal route works: never a new failure');
  });

  test('Azure in the launch environment, public key in the file → WARN "public OpenAI"; AUDIT_ROUTE=azure in the file changes it to "no route"', () => {
    const before = run(layered({ inherited: az, shared: { OPENAI_API_KEY: 'sk-x' } }));
    assert.match(text(before.warns), /public OpenAI instead of Azure/);
    assert.match(text(before.warns), /AUDIT_ROUTE=azure/);
    const after = run(layered({ inherited: az, shared: { OPENAI_API_KEY: 'sk-x', AUDIT_ROUTE: 'azure' } }));
    assert.match(text(after.warns), /may have no audit route/);
    assert.doesNotMatch(text(after.warns), /public OpenAI instead/);
  });

  test('policy flag only in the launch environment → WARN; a launch-only AUDIT_DB_URL is not a route warning', () => {
    const flag = run(layered({ inherited: { AUDIT_FORBID_DEGRADED: '1' }, shared: { OPENAI_API_KEY: 'sk-x' } }));
    assert.match(text(flag.warns), /AUDIT_FORBID_DEGRADED/);
    assert.match(text(flag.warns), /may/);
    const dsn = run(layered({ inherited: { AUDIT_DB_URL: 'postgres://u:p@h/db' }, shared: { OPENAI_API_KEY: 'sk-x' } }));
    assert.deepEqual(dsn.warns, []);
  });

  test('negative control — everything in files → no editor-agent line at all', () => {
    const { all } = run(layered({ shared: { OPENAI_API_KEY: 'sk-x' }, local: { AUDIT_FORBID_DEGRADED: '1' } }));
    assert.deepEqual(all.filter((i) => i.label.startsWith('editor agent')), []);
  });

  for (const [name, base, override] of [
    ['AZURE_OPENAI_ENDPOINT', az, 'https://other.openai.azure.com'],
    ['AZURE_OPENAI_GPT_DEPLOYMENT', az, 'other-dep'],
    ['AZURE_OPENAI_API_KEY', az, 'other-SECRET'],
    ['OPENAI_BASE_URL', { OPENAI_API_KEY: 'sk-x' }, 'https://proxy.example/v1'],
    ['OPENAI_API_KEY', { OPENAI_API_KEY: 'sk-x' }, 'sk-SECRET-other'],
  ]) {
    test(`same route, ${name} differs → WARN names the variable, not its value`, () => {
      const { warns } = run(layered({ inherited: { [name]: override }, shared: base }));
      assert.equal(warns.length, 1);
      assert.match(text(warns), new RegExp(name));
      assert.ok(!text(warns).includes(override), 'a value reached the report');
    });
  }

  test('the comparison names routes with the values AUDIT_ROUTE accepts', () => {
    const other = run(layered({ inherited: { AUDIT_ROUTE: 'direct', OPENAI_API_KEY: 'sk-x' }, shared: az })).warns;
    assert.match(text(other), /route may be azure, not direct/);
    const same = run(layered({ inherited: { OPENAI_API_KEY: 'sk-y' }, shared: { OPENAI_API_KEY: 'sk-x' } })).warns;
    assert.match(text(same), /same route \(direct\)/);
  });

  for (const [layer, spec] of [['launch environment', { inherited: { AUDIT_ROUTE: 'direct' } }], ['.env', { local: { AUDIT_ROUTE: 'direct' } }]]) {
    test(`AUDIT_ROUTE=azure in the shared file overridden by the ${layer} → WARN names the layer`, () => {
      const { warns } = run(layered({ ...spec, shared: { ...az, OPENAI_API_KEY: 'sk-x', AUDIT_ROUTE: 'azure' } }));
      assert.ok(text(warns).includes(`overridden by the ${layer}`), text(warns));
    });
  }

  test('a launch-only DOTENV_CONFIG_PATH pin → the files view is read without the pin', () => {
    const pinned = layered({ inherited: { DOTENV_CONFIG_PATH: '/x/pinned.env' }, local: az, shared: { OPENAI_API_KEY: 'sk-x' } });
    const run1 = (unpinned) => {
      const r = new Report();
      checkAuditReadiness(composeEnvLayers(pinned.layers).env, r, REPO, { probeEol: noEol, layers: pinned, unpinned });
      return items(r).filter((i) => i.label.startsWith('editor agent'));
    };
    const [w] = run1(() => layered({ shared: { OPENAI_API_KEY: 'sk-x' } }));
    assert.match(w.label, /public OpenAI instead of Azure/);
    assert.match(w.detail, /DOTENV_CONFIG_PATH/);
    assert.equal(run1(undefined)[0].label, 'editor agent: not measured', 'no way to read without the pin is never "same"');
  });

  test('terminal has no route but the files alone give a public one → WARN', () => {
    const { warns } = run(layered({ inherited: { AZURE_OPENAI_ENDPOINT: az.AZURE_OPENAI_ENDPOINT }, shared: { OPENAI_API_KEY: 'sk-x' } }));
    assert.equal(warns.length, 1);
    assert.match(text(warns), /could send audits to public OpenAI/);
  });

  test('several differences at once are ONE warning that names each', () => {
    const { warns } = run(layered({ inherited: { AUDIT_ROUTE: 'direct', AUDIT_FORBID_DEGRADED: '1' }, shared: { ...az, OPENAI_API_KEY: 'sk-x', AUDIT_ROUTE: 'azure' } }));
    assert.equal(warns.length, 1);
    assert.match(text(warns), /overridden by the launch environment/);
    assert.match(text(warns), /AUDIT_FORBID_DEGRADED/);
  });

  test('policy flag on in the files but switched off in the launch environment → WARN', () => {
    const { warns } = run(layered({ inherited: { AUDIT_FORBID_DEGRADED: '0' }, shared: { OPENAI_API_KEY: 'sk-x', AUDIT_FORBID_DEGRADED: '1' } }));
    assert.equal(warns.length, 1);
    assert.match(text(warns), /AUDIT_FORBID_DEGRADED=1 may apply in VS Code only/);
  });

  test('a DOTENV_CONFIG_PATH pin that changes nothing → no line', () => {
    const pinned = layered({ inherited: { DOTENV_CONFIG_PATH: '/x/pinned.env' }, local: { OPENAI_API_KEY: 'sk-x' } });
    const r = new Report();
    checkAuditReadiness(composeEnvLayers(pinned.layers).env, r, REPO, {
      probeEol: noEol, layers: pinned, unpinned: () => layered({ local: { OPENAI_API_KEY: 'sk-x' } }),
    });
    assert.deepEqual(items(r).filter((i) => i.label.startsWith('editor agent')), []);
  });

  test('a custom endpoint is not called public OpenAI, and the fix says a repo .env outranks the shared file', () => {
    const { warns } = run(layered({ inherited: az, shared: { OPENAI_API_KEY: 'sk-x', OPENAI_BASE_URL: 'https://proxy.example/v1' } }));
    assert.match(text(warns), /custom OpenAI endpoint instead of Azure/);
    assert.doesNotMatch(text(warns), /public OpenAI/);
    assert.ok(!text(warns).includes('proxy.example'));
    assert.match(warns[0].fix, /\.env outranks/);
  });

  test('an unreadable key file, or no layers supplied → "not measured", never "same"', () => {
    const bad = run(layered({ shared: { OPENAI_API_KEY: 'sk-x' }, errors: [{ layer: 'shared', path: '/home/u/.audit-loop.env', error: 'EACCES' }] }));
    assert.ok(bad.all.some((i) => i.label === 'editor agent: not measured'));
    const r = new Report();
    checkAuditReadiness({ OPENAI_API_KEY: 'sk-x' }, r, REPO, { probeEol: noEol });
    assert.ok(items(r).some((i) => i.label === 'editor agent: not measured'));
  });
});
