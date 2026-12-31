/**
 * @fileoverview What a prompt-event hook says must reach the model in each host: `formatPromptContext`, the rule that
 * tells a tool-less Local event from a Claude Code one, and the retired-surface advisory that uses both.
 */
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { spawnSync } from '../scripts/lib/child-process.mjs';
import { detectHookHost, formatPromptContext } from '../scripts/lib/hook-host.mjs';
import { copyLibClosure } from './helpers/lib-closure.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ADVISORY = 'legacy-surface-advisory.mjs';
const TEXT = 'first line\n| "quoted" |\n';

describe('formatPromptContext', () => {
  it('returns the string each host reads', () => {
    assert.equal(formatPromptContext('claude-code', TEXT), TEXT);
    assert.equal(formatPromptContext('unknown', TEXT), TEXT);
    assert.equal(formatPromptContext('copilot', TEXT), JSON.stringify({ additionalContext: TEXT }));
    assert.equal(formatPromptContext('vscode-local', TEXT),
      JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: TEXT } }));
  });

  it('says nothing for empty text, in every host', () => {
    for (const host of ['claude-code', 'unknown', 'copilot', 'vscode-local']) assert.equal(formatPromptContext(host, ''), '', host);
  });
});

describe('detectHookHost on an event with no tool', () => {
  const local = { timestamp: '2026-01-01T00:00:00Z', transcript_path: 't', hook_event_name: 'UserPromptSubmit' };

  it('a timestamp AND a transcript path is VS Code Local', () => {
    assert.equal(detectHookHost(local), 'vscode-local');
  });

  it('either one alone keeps its old answer', () => {
    assert.equal(detectHookHost({ ...local, timestamp: undefined }), 'claude-code');
    assert.equal(detectHookHost({ ...local, timestamp: '' }), 'claude-code');
    assert.equal(detectHookHost({ timestamp: local.timestamp, hook_event_name: local.hook_event_name }), 'copilot');
  });

  it('with a tool_name nothing changes', () => {
    assert.equal(detectHookHost({ ...local, tool_name: 'Write' }), 'claude-code');
  });
});

describe('legacy-surface advisory per host', () => {
  let root;
  beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'prompt-context-'))); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }); });

  /** A consumer-layout tree whose stub inspector reports one retired surface, or none. */
  function tree({ hostLib = true, overall = 'present' } = {}) {
    const hook = path.join(root, '.claude', 'hooks', ADVISORY);
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.copyFileSync(path.join(REPO_ROOT, '.claude', 'hooks', ADVISORY), hook);
    const lib = path.join(root, 'scripts', '.claude-skills', 'lib');
    fs.mkdirSync(path.join(lib, 'install'), { recursive: true });
    fs.writeFileSync(path.join(lib, 'install', 'legacy-surfaces.mjs'), [
      `export function inspectLegacySurfaces() { return { overall: ${JSON.stringify(overall)} }; }`,
      "export function describeLegacySurfaces() { return ['stub surface']; }",
    ].join('\n'));
    if (hostLib) copyLibClosure('scripts/lib/hook-host.mjs', lib);
    return hook;
  }

  function run(hook, event) {
    return spawnSync(process.execPath, [hook, '--repo-root', root], { input: JSON.stringify(event), encoding: 'utf-8', timeout: 30000 });
  }

  const base = { hook_event_name: 'UserPromptSubmit', prompt: 'x' };
  const events = {
    claude: { ...base, transcript_path: 't' },
    copilot: { ...base, timestamp: '2026-01-01T00:00:00Z' },
    local: { ...base, timestamp: '2026-01-01T00:00:00Z', transcript_path: 't' },
  };

  it('plain text for Claude Code, each other host its own JSON with the same text', () => {
    const hook = tree();
    const plain = run(hook, events.claude).stdout;
    assert.ok(plain.startsWith('> **Retired skill surface detected on this machine**\n>\n> - stub surface\n'), plain);
    assert.equal(JSON.parse(run(hook, events.copilot).stdout).additionalContext, plain);
    assert.equal(JSON.parse(run(hook, events.local).stdout).hookSpecificOutput.additionalContext, plain);
  });

  it('without the host library: plain text and one stderr line', () => {
    const r = run(tree({ hostLib: false }), events.copilot);
    assert.equal(r.status, 0);
    assert.ok(r.stdout.startsWith('> **Retired'), r.stdout);
    assert.match(r.stderr, /hook-host unavailable — legacy Claude path/);
  });

  it('a delivery that throws is tried again on the next prompt, and a delivered one is not repeated', () => {
    const hook = tree();
    const preload = path.join(root, 'broken-stdout.cjs');
    fs.writeFileSync(preload, "process.stdout.write = () => { throw new Error('closed'); };\n");
    const event = { ...events.claude, session_id: 'retry' };
    const env = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload.split(path.sep).join('/'))}` };
    const failed = spawnSync(process.execPath, [hook, '--repo-root', root], { input: JSON.stringify(event), encoding: 'utf-8', timeout: 30000, env });
    assert.deepEqual([failed.status, failed.stdout], [0, '']);
    assert.match(run(hook, event).stdout, /Retired skill surface/);
    assert.equal(run(hook, event).stdout, '');
  });

  it('without the host library a VS Code session is told again once the library is back; Claude Code, which reads plain text, is not', () => {
    const hook = tree({ hostLib: false });
    const told = (event) => run(hook, { ...event, session_id: event === events.claude ? 'c' : event === events.local ? 'l' : 'p' }).stdout;
    for (const event of Object.values(events)) assert.match(told(event), /Retired skill surface/);
    copyLibClosure('scripts/lib/hook-host.mjs', path.join(root, 'scripts', '.claude-skills', 'lib'));
    assert.match(JSON.parse(told(events.copilot) || '{}').additionalContext ?? '', /Retired skill surface/);
    assert.match(JSON.parse(told(events.local) || '{}').hookSpecificOutput?.additionalContext ?? '', /Retired skill surface/);
    for (const event of Object.values(events)) assert.equal(told(event), '');
  });

  it('a broken inspector is reported on stderr, an absent one is not', () => {
    const hook = tree();
    const inspector = path.join(root, 'scripts', '.claude-skills', 'lib', 'install', 'legacy-surfaces.mjs');
    fs.writeFileSync(inspector, 'export const = ;');
    const broken = run(hook, events.claude);
    assert.deepEqual([broken.status, broken.stdout], [0, '']);
    assert.match(broken.stderr, /could not load legacy-surfaces\.mjs/);
    fs.rmSync(inspector, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    const absent = run(hook, events.claude);
    assert.deepEqual([absent.status, absent.stdout, absent.stderr], [0, '', '']);
  });

  it('says and costs nothing when clean, library or not', () => {
    const r = run(tree({ hostLib: false, overall: 'absent' }), events.copilot);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  });
});
