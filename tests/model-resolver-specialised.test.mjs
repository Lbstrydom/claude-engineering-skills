import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseOpenAIModel, pickNewestOpenAI } from '../scripts/lib/model-resolver.mjs';

// 2026-11-29: `latest-gpt` resolved to gpt-6.2-sol-healthcare in every repo — a
// specialised model, picked because its suffix read as harmless and 6.2 was the
// newest version in the live catalog.
describe('latest-gpt never lands on a specialised model', () => {
  it('the incident pool resolves to the newest GENERAL model', () => {
    const pool = ['gpt-6.2-sol-healthcare', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'];
    assert.notEqual(pickNewestOpenAI(pool), 'gpt-6.2-sol-healthcare');
    assert.match(pickNewestOpenAI(pool), /^gpt-6\.1-/);
    assert.equal(pickNewestOpenAI(pool, 'mini'), 'gpt-6-luna');
  });

  it('specialised families are excluded by default, whatever the domain', () => {
    for (const id of ['gpt-6.2-sol-healthcare', 'gpt-5-codex', 'gpt-4o-audio-preview', 'gpt-4o-search-preview',
      'gpt-4o-realtime-preview-2024-12-17', 'gpt-6.2-legal', 'gpt-7-mini-transcribe']) {
      assert.equal(parseOpenAIModel(id).isSpecialised, true, id);
    }
    assert.equal(pickNewestOpenAI(['gpt-7-mini-transcribe', 'gpt-6-luna'], 'mini'), 'gpt-6-luna', 'the lite tier too');
  });

  it('general ids, with dates, context tags and aliases, are not specialised', () => {
    for (const id of ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-astra', 'gpt-5.5-pro', 'gpt-4-turbo-2024-04-09',
      'gpt-3.5-turbo-16k', 'gpt-4o-mini-2024-07-18', 'gpt-5-chat-latest', 'gpt-5.6', 'gpt-4o-preview']) {
      assert.equal(parseOpenAIModel(id).isSpecialised, false, id);
    }
  });

  it('a specialised model is still selectable by naming its exact variant', () => {
    assert.equal(pickNewestOpenAI(['gpt-6.2-sol-healthcare', 'gpt-6.1-sol'], 'sol-healthcare'), 'gpt-6.2-sol-healthcare');
  });
});
