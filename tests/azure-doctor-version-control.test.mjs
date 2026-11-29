import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { buildAzureConfig } from '../scripts/lib/config.mjs';
import { classifyAzureTransportFailure, AZURE_FAILURE_CODE } from '../scripts/lib/azure-route-report.mjs';
import { runRouteDoctor, readVersionControl } from '../scripts/lib/azure/route-doctor.mjs';
import { describeUnverified, CONTROL_API_VERSION } from '../scripts/azure-doctor.mjs';

const AZURE = buildAzureConfig({
  AZURE_OPENAI_ENDPOINT: 'https://r.openai.azure.com',
  AZURE_OPENAI_API_KEY: 'k',
  AZURE_OPENAI_GPT_DEPLOYMENT: 'gpt-dep',
});
const ok = async () => ({});
const fail = (status, extra = {}) => async () => { throw Object.assign(new Error(extra.message || `HTTP ${status}`), { status, ...extra }); };

describe('a 404 says WHICH not-found it is', () => {
  it('DeploymentNotFound is the deployment; a signal-less 404 is the route or the version', () => {
    assert.equal(classifyAzureTransportFailure({ status: 404, error: { code: 'DeploymentNotFound' } }), AZURE_FAILURE_CODE.DEPLOYMENT_NOT_FOUND);
    assert.equal(classifyAzureTransportFailure({ status: 404, message: 'Resource not found' }), AZURE_FAILURE_CODE.DEPLOYMENT_ROUTE_NOT_FOUND);
  });

  it('a generic ResourceNotFound or "does not exist" is NOT a missing deployment', () => {
    assert.equal(classifyAzureTransportFailure({ status: 404, error: { code: 'ResourceNotFound' } }), AZURE_FAILURE_CODE.DEPLOYMENT_ROUTE_NOT_FOUND);
    assert.equal(classifyAzureTransportFailure({ status: 404, message: 'The requested URL does not exist' }), AZURE_FAILURE_CODE.DEPLOYMENT_ROUTE_NOT_FOUND);
    assert.equal(classifyAzureTransportFailure({ status: 404, message: 'The API deployment for this resource does not exist.' }), AZURE_FAILURE_CODE.DEPLOYMENT_NOT_FOUND);
  });
});

describe('a 401 is a credential verdict, never a version one', () => {
  it('names the key, and does not blame the version or the deployment', () => {
    const line = describeUnverified({ status: 401 });
    assert.match(line, /credential was rejected \(HTTP 401\)/);
    assert.match(line, /Not a version or deployment problem/);
    assert.doesNotMatch(describeUnverified({ status: 429 }), /credential/);
  });

  it('a 403 names access denial, network rules included, not only the key', () => {
    const line = describeUnverified({ status: 403 });
    assert.match(line, /access was denied \(HTTP 403\)/);
    assert.match(line, /network rule/);
    assert.match(line, /Not a version or deployment problem/);
  });

  it('a signal-less 404 points at the route/version control, not the key', () => {
    assert.match(describeUnverified({ status: 404 }), /route is not served, or the api-version is unsupported/);
  });
});

describe('the made-up api-version control', () => {
  it('is a version no surface serves', () => assert.equal(CONTROL_API_VERSION, '1999-01-01'));

  it('reads all four outcomes', () => {
    const v = { outcome: 'verified', status: 200, code: null };
    const r404 = { outcome: 'failed', status: 404, code: 'DEPLOYMENT_ROUTE_NOT_FOUND' };
    const dnf = { outcome: 'failed', status: 404, code: 'DEPLOYMENT_NOT_FOUND' };
    const r400 = { outcome: 'failed', status: 400, code: 'TRANSPORT_UNAVAILABLE' };
    assert.equal(readVersionControl(v, r400).verdict, 'enforced');
    assert.equal(readVersionControl(v, v).verdict, 'ignored', 'a 200 at a made-up version proves nothing');
    assert.equal(readVersionControl(r404, r404).verdict, 'unserved');
    assert.equal(readVersionControl(dnf, r404).verdict, 'inconclusive', 'a missing deployment is not an unserved route');
    assert.equal(readVersionControl(v, null), null);
  });

  it('a control failure that is not a version refusal proves nothing', () => {
    const v = { outcome: 'verified', status: 200, code: null };
    for (const status of [401, 403, 429, 500, null]) {
      const c = { outcome: 'failed', status, code: 'X' };
      assert.equal(readVersionControl(v, c).verdict, 'inconclusive', `HTTP ${status} is not version evidence`);
    }
    assert.equal(readVersionControl(v, { outcome: 'timeout', status: null, code: null }).verdict, 'inconclusive');
  });

  it('a hung control is cut off, after every real probe has its result', async () => {
    const order = [];
    const hang = () => new Promise(() => {});
    const probe = (s) => async () => { order.push(`probe:${s}`); };
    const t0 = Date.now();
    const lines = [];
    const r = await runRouteDoctor({ json: true }, {
      azure: AZURE, probes: { gpt: probe('gpt'), embed: probe('embed') },
      controls: { gpt: async () => { order.push('control:gpt'); return hang(); }, embed: hang },
      controlDeadline: Date.now() + 50, out: (s) => lines.push(s),
    });
    assert.ok(Date.now() - t0 < 5_000, 'the controls did not stall the sweep');
    assert.deepEqual(order.slice(0, 2), ['probe:gpt', 'probe:embed'], 'controls run after the real probes');
    const routes = JSON.parse(lines.join('')).routes;
    assert.equal(routes.find((x) => x.surface === 'gpt').versionControl.verdict, 'inconclusive');
    assert.equal(r.exitCode, 0, 'a control timeout never changes the exit');
  });

  it('runs on the api-versioned routes only, and only after a real probe', async () => {
    const calls = [];
    const control = (s) => async () => { calls.push(s); throw Object.assign(new Error('bad version'), { status: 400 }); };
    const lines = [];
    const r = await runRouteDoctor({ json: true }, {
      azure: AZURE, probes: { gpt: ok, embed: fail(404, { message: 'Resource not found' }) },
      controls: { gpt: control('gpt'), embed: control('embed'), claude: control('claude') },
      out: (s) => lines.push(s),
    });
    const routes = JSON.parse(lines.join('')).routes;
    assert.deepEqual(calls.sort(), ['embed', 'gpt'], 'no control without an api-version or a probe');
    assert.equal(routes.find((x) => x.surface === 'gpt').versionControl.verdict, 'enforced');
    assert.equal(r.exitCode, 7, 'the control never turns a failed probe green');
  });

  it('flags a route that ignores the version, without failing the run', async () => {
    const lines = [];
    const r = await runRouteDoctor({}, { azure: AZURE, probes: { gpt: ok, embed: ok }, controls: { gpt: ok, embed: ok }, out: (s) => lines.push(s) });
    assert.equal(r.exitCode, 0);
    assert.ok(lines.some((l) => /made-up api-version ALSO answered/.test(l)));
  });
});
