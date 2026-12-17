/**
 * @fileoverview Which input the final review gets: today's, or the compact one switch B turns on
 * (docs/plans/slim-instructions-trial.md §3.2). The switch is a committed file; absent means today's
 * input and nothing else changes. A bad file falls back to today's input and says so; it never
 * stops a review.
 *
 * @module scripts/lib/final-review/input-profile
 */
import fsDefault from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { readClassifiedFile } from '../path-validation.mjs';

export const SWITCH_FILE = '.audit-loop/final-review-input.json';

const SwitchSchema = z.object({
  version: z.literal(1),
  profile: z.literal('compact'),
  models: z.array(z.string().min(1)).min(1),
  projectFacts: z.string().min(1).max(2000),
}).strict();

/** The tested short prompt. The release-blocking block and classification rubric follow it, as today. */
export const COMPACT_REVIEW_PROMPT = `You are the final, independent reviewer of a change. GPT audited it and Claude ruled on each finding. You have no stake in either.

Read the code yourself and report:
- new_findings: real defects in the files in scope that neither model reported. Name the input or state that triggers each one. Do not restate a finding already in the transcript. None is a valid answer.
- wrongly_dismissed: findings Claude dismissed that are in fact valid. Cite the original_finding_id and the code that proves it.

Verdict: APPROVE = ready to ship. CONCERNS = fixable issues. CONCERNS_REMAINING = some valid, some fairly disputed. REJECT = serious issues.`;

/**
 * The transcript as the compact profile prints it: each round's findings and Claude's rulings.
 * `_retryHint` is kept, or a retry after a truncated answer would repeat the same request.
 */
export function compactTranscript(transcript) {
  return JSON.stringify({
    rounds: (transcript.rounds ?? []).map((r) => ({
      round: r.round,
      findings: (r.findings ?? []).map((f) => ({ id: f.id, severity: f.severity, section: f.section, detail: f.detail })),
    })),
    claude_resolutions: transcript.claude_resolutions ?? [],
    ...(transcript._retryHint ? { _retryHint: transcript._retryHint } : {}),
  }, null, 1);
}

/** A transcript compaction cannot empty: a JSON object whose rounds carry findings lists. */
export function hasRounds(transcript) {
  return Array.isArray(transcript?.rounds) && transcript.rounds.length > 0
    && transcript.rounds.every((r) => Array.isArray(r?.findings) && r.findings.every((f) => f !== null && typeof f === 'object'));
}

/** null only when there is no switch file: one that cannot be read is bad, and never stops the review. */
function readSwitch(repoRoot, fs) {
  let read;
  try { read = readClassifiedFile({ repoRoot, candidate: SWITCH_FILE, fs }); }
  catch (err) { return { bad: `cannot be read: ${err.code ?? 'error'}` }; }
  if (!read.ok) {
    if (read.reason !== 'not-found') return { bad: read.reason };
    return fs.existsSync(path.join(repoRoot, SWITCH_FILE)) ? { bad: 'cannot be opened' } : null;
  }
  let json;
  try { json = JSON.parse(read.content); } catch { return { bad: 'not valid JSON' }; }
  const parsed = SwitchSchema.safeParse(json);
  return parsed.success ? { data: parsed.data } : { bad: parsed.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ') };
}

/** Why this invocation is outside what the test covered, or null when it is inside. */
function outsideReason({ provider, model, models, auditMode, round, role, batch, transcriptContent }) {
  if (provider !== 'gemini') return `the provider is ${provider}, not gemini`;
  if (!models.includes(model)) return `the model is ${model}, not ${models.join(' or ')}`;
  if (auditMode !== 'code') return 'this is a plan review';
  if (round !== null && round !== 1) return `this is round ${round}`;
  if (role !== null) return `the role is ${role}`;
  if (batch) return 'this is a batched review';
  let transcript;
  try { transcript = JSON.parse(transcriptContent); } catch { return 'the transcript is not JSON'; }
  return hasRounds(transcript) ? null : 'the transcript has no rounds with findings';
}

/**
 * @returns {null | {profile: 'compact', projectFacts: string, reason: string}
 *   | {profile: 'today', projectFacts: null, reason: string}} null when there is no switch file.
 */
export function resolveInputProfile({ repoRoot, provider, model, auditMode, round = null, role = null, batch = false, transcriptContent, fs = fsDefault }) {
  const file = readSwitch(repoRoot, fs);
  if (file === null) return null;
  const today = (reason) => ({ profile: 'today', projectFacts: null, reason });
  if (file.bad) return today(`WARNING: ${SWITCH_FILE} cannot be used (${file.bad})`);
  const outside = outsideReason({ provider, model, models: file.data.models, auditMode, round, role, batch, transcriptContent });
  return outside ? today(outside) : { profile: 'compact', projectFacts: file.data.projectFacts, reason: `${SWITCH_FILE} applies` };
}

/** The one line a run prints before any provider call; the trial's figures script reads it back. */
export const inputProfileLine = ({ profile, reason }) => `  [final-review] input: ${profile} — ${reason}\n`;
