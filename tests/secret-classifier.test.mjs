/**
 * @fileoverview Tests for the hybrid secret/PII pre-write gate
 * (scripts/lib/security/secret-classifier.mjs). Back-port: docs/plans/security.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySecrets, preWriteSecretGate } from '../scripts/lib/security/secret-classifier.mjs';

test('high-confidence secret → refused', () => {
  const r = preWriteSecretGate('leaked key sk-abcdefghijklmnopqrstuvwxyz0123456789');
  assert.equal(r.ok, false);
  assert.equal(r.kind, 'refused');
  assert.ok(r.events.some(e => e.event_kind === 'refused_secret'));
  assert.match(r.detail, /openai-key/);
});

test('AWS key and JWT are refused', () => {
  assert.equal(preWriteSecretGate('AKIAIOSFODNN7EXAMPLE').kind, 'refused');
  assert.equal(preWriteSecretGate('tok eyJhbGciOiJ.eyJzdWIiOiIx.sig').kind, 'refused');
});

test('email is redacted, not refused', () => {
  const r = preWriteSecretGate('contact john@acme.com about the incident');
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'redacted');
  assert.doesNotMatch(r.content, /john@acme\.com/);
  assert.match(r.content, /REDACTED-EMAIL/);
  assert.ok(r.events.some(e => e.event_kind === 'redacted_secret'));
});

test('phone number is redacted', () => {
  const r = preWriteSecretGate('call 555-867-5309 for details');
  assert.equal(r.kind, 'redacted');
  assert.match(r.content, /REDACTED-PHONE/);
});

test('clean text passes through unchanged', () => {
  const r = preWriteSecretGate('all clean text here describing a Threat Model');
  assert.equal(r.ok, true);
  assert.equal(r.kind, 'clean');
  assert.equal(r.content, 'all clean text here describing a Threat Model');
  assert.equal(r.events.length, 0);
});

test('proper names are detected but NOT auto-redacted', () => {
  const hits = classifySecrets('Threat Model written by Jane Doe');
  assert.ok(hits.lowConfidence.some(h => h.pattern === 'proper-name'));
  const r = preWriteSecretGate('Threat Model written by Jane Doe');
  // proper-name is warn-only → content unchanged, treated as clean
  assert.equal(r.content, 'Threat Model written by Jane Doe');
  assert.equal(r.kind, 'clean');
});

test('legitimate long identifiers in prose are NOT mangled', () => {
  // Regression: this repo's sanitizer.redactSecrets blanket-redacts any 20+
  // char token; the gate deliberately uses the gentle pattern-based redactor
  // so incident prose mentioning long symbol names survives intact.
  const r = preWriteSecretGate('the getSecurityIncidentsByRepo accessor reads the index');
  assert.equal(r.kind, 'clean');
  assert.match(r.content, /getSecurityIncidentsByRepo/);
});

test('classifySecrets handles empty input', () => {
  assert.deepEqual(classifySecrets(''), { highConfidence: [], lowConfidence: [] });
});

test('phone numbers are redacted in dotted, parenthesised and international forms', () => {
  for (const phone of ['555-123-4567', '555.123.4567', '(555) 123-4567', '(212)5550123', '+27 82 123 4567', '+358 40 1234567', '+14155550123', '+44 (20) 7946 0958', '+33 1 42 68 53 00', '+45 12 34 56 78', '+44 (0)20 7946 0958', '+1 (212)555-1234', '+1(212)555-1234', '+44 2079460958', '+44 20 7 9 4 6 0 9 5 8']) {
    const r = preWriteSecretGate(`Reporter reachable on ${phone}, on call.`);
    assert.equal(r.content, 'Reporter reachable on [REDACTED-PHONE], on call.', phone);
    assert.equal(r.events.length, 1, phone);
  }
});

test('a date after a phone number is kept', () => {
  assert.equal(preWriteSecretGate('rang +44 20 7946 0958 2026-12-23').content, 'rang [REDACTED-PHONE] 2026-12-23');
});

test('numbers that are not phone numbers survive', () => {
  for (const text of ['host 192.168.100.200', 'on 2026-12-23 at 10:15', 'v1.2.3456', 'v1.555.123.4567', 'port 5432 and 6543', '+1200 -340 lines', 'commit 555123', '+12345 rows', 'ratio (555) of 1234']) {
    assert.equal(preWriteSecretGate(text).content, text, text);
  }
});
