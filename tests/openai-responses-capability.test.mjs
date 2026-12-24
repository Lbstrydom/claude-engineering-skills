import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyResponsesSupport } from '../scripts/lib/openai-responses-capability.mjs';

describe('classifyResponsesSupport — fatal by default (AGENTS.md: never retry 404)', () => {
  it('a generic 404 is fatal, NOT a Responses-unsupported signal', () => {
    assert.equal(classifyResponsesSupport({ status: 404, message: 'Resource not found' }), 'fatal');
  });

  it('a deployment-not-found 404 is fatal (config error, not route-unsupported)', () => {
    assert.equal(
      classifyResponsesSupport({ status: 404, message: 'The API deployment for this resource does not exist' }),
      'fatal',
    );
  });

  it('auth/quota errors are fatal', () => {
    assert.equal(classifyResponsesSupport({ status: 401, message: 'invalid api key' }), 'fatal');
    assert.equal(classifyResponsesSupport({ status: 429, message: 'rate limited' }), 'fatal');
  });

  it('null / non-object is fatal', () => {
    assert.equal(classifyResponsesSupport(null), 'fatal');
    assert.equal(classifyResponsesSupport('boom'), 'fatal');
  });
});

describe('classifyResponsesSupport — unsupported only on a positive signal', () => {
  it('404 that mentions the responses route is unsupported', () => {
    assert.equal(
      classifyResponsesSupport({ status: 404, message: 'The responses endpoint is not available on this deployment' }),
      'unsupported',
    );
  });

  it('explicit unsupported-operation for responses', () => {
    assert.equal(
      classifyResponsesSupport({ status: 400, error: { code: 'unsupported', message: 'operation responses not supported' } }),
      'unsupported',
    );
  });

  it('"not supported" without mentioning responses stays fatal', () => {
    assert.equal(classifyResponsesSupport({ status: 400, message: 'temperature not supported' }), 'fatal');
  });
});

describe('classifyResponsesSupport — a rejected request is not a missing route', () => {
  for (const [label, err] of [
    ['a moved parameter named by the Responses API', { status: 400, message: "Unsupported parameter: 'response_format'. In the Responses API, this parameter has moved to 'text.format'." }],
    ['the unsupported_parameter code', { status: 400, code: 'unsupported_parameter', message: "'temperature' cannot be used with this model in the Responses API" }],
    ['an unsupported value', { status: 400, error: { code: 'unsupported_value', message: "Unsupported value: 'xhigh' in the Responses API" } }],
    ['several parameters', { status: 400, code: 'invalid_request_error', message: 'The following parameters are not supported with the Responses API: temperature' }],
    ['a named input without the word parameter', { status: 400, message: 'temperature is not supported in the Responses API' }],
    ['an input rejected for a model', { status: 400, message: 'temperature is not supported for model gpt-5 on responses' }],
    ['an input rejected for the Responses model', { status: 400, message: 'The temperature setting is not supported for the Responses model' }],
    ['an input named before its model', { status: 400, message: 'temperature for model gpt-5 is not supported in the Responses API' }],
    ['an input named after its model', { status: 400, message: 'For this model, temperature is not supported in the Responses API' }],
    ['an input named after the API', { status: 400, message: 'Responses API: temperature is not supported' }],
    ['an input that belongs to a model', { status: 400, message: "This model's temperature is not supported in the Responses API" }],
    ['a dotted input path', { status: 400, message: 'model.temperature is not supported in the Responses API' }],
    ['a quoted input', { status: 400, code: 'invalid_request_error', message: "Unsupported 'temperature' in the Responses API" }],
    ['a missing deployment code', { status: 404, code: 'DeploymentNotFound', message: 'The deployment gpt-x could not be located for responses' }],
    ['a missing model', { status: 404, message: "The model 'gpt-x' requested through the Responses API does not exist" }],
    ['a parameter that is not supported', { status: 400, message: "Parameter 'seed' is not supported in the Responses API" }],
  ]) {
    it(`${label} is fatal`, () => assert.equal(classifyResponsesSupport(err), 'fatal'));
  }

  it('a model that lacks the Responses API still falls back', () => {
    for (const message of ['This model is not supported in the Responses API', 'gpt-4.1 is not supported in the Responses API', 'The Responses API is not supported for this model', 'Unsupported operation: responses', 'The requested operation is unsupported for responses']) {
      assert.equal(classifyResponsesSupport({ status: 400, message }), 'unsupported', message);
    }
  });
});
