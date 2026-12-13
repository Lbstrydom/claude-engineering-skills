#!/usr/bin/env node
import './lib/help-guard-run.mjs';
/**
 * @fileoverview A plan's running record: check it has the living sections, add
 * the missing ones, and report where a fresh session resumes.
 *
 * Usage:
 *   node scripts/plan-record.mjs check --plan docs/plans/my-plan.md
 *   node scripts/plan-record.mjs scaffold --plan docs/plans/my-plan.md
 *   node scripts/plan-record.mjs resume --plan docs/plans/my-plan.md
 *
 * `resume` also derives `nextBaselineRef`, the last verified BOUNDARY commit on
 * HEAD: `plan: scaffold living record` or `plan: checkpoint cluster <ID>`, each
 * touching only the plan file, a checkpoint also having the recorded cluster sha
 * as its first parent. Everything after that commit is un-gated work.
 *
 * Exit codes: 0 ok; 1 sections missing (check), a boundary commit failed
 * verification (resume), or the plan could not be read; 2 bad arguments.
 *
 * @module scripts/plan-record
 */
import fs from 'node:fs';
import path from 'node:path';
import { emit, execGit, argOption, assertKnownFlags, ArgvError } from './lib/cli-io.mjs';
import { atomicWriteFileSync } from './lib/file-io.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';
import {
  findLivingSections, scaffoldLivingSections, summariseProgress, parseStoppingPoint,
} from './lib/plan-living-sections.mjs';

const KNOWN_FLAGS = ['--plan', '--selfcheck-relocation'];
const VERBS = ['check', 'scaffold', 'resume'];

export const SCAFFOLD_SUBJECT = 'plan: scaffold living record';
export const CHECKPOINT_SUBJECT_RE = /^plan: checkpoint cluster ([A-Za-z0-9]+)$/;

/**
 * The newest boundary commit on HEAD that touched this plan, verified, with the
 * record it committed (the authoritative resume position).
 * @param {{planPath: string, cwd?: string, git?: (args: string[], cwd: string) => string}} opts
 * @returns {{ok: true, ref: string|null, subject: string|null, record: object|null} | {ok: false, ref: string, subject: string, reason: string}}
 */
export function findBoundaryCommit({ planPath, cwd = process.cwd(), git = execGit }) {
  const top = git(['rev-parse', '--show-toplevel'], cwd);
  const rel = path.relative(fs.realpathSync(top), fs.realpathSync(path.resolve(cwd, planPath))).split(path.sep).join('/');
  // --literal-pathspecs: a plan name like `[draft].md` is a filename, not a glob.
  const log = git(['--literal-pathspecs', 'log', '--format=%H%x1f%P%x1f%s', 'HEAD', '--', rel], top);
  const lines = log.split('\n').filter(Boolean);
  const touchedBy = (sha) => git(['diff-tree', '-z', '--no-commit-id', '--name-only', '-r', '--root', sha], top)
    .split('\0').filter(Boolean);
  // The oldest scaffold: where all of this run's work starts. Plan-only, like any boundary.
  const isAncestor = (a, b) => {
    try { git(['merge-base', '--is-ancestor', a, b], top); return true; } catch { return false; }
  };
  const scaffoldRef = (of) => lines.map((l) => l.split('\x1f'))
    .filter(([sha, , s]) => s === SCAFFOLD_SUBJECT && touchedBy(sha).join('\0') === rel && isAncestor(sha, of))
    .at(-1)?.[0] ?? null;
  for (const line of lines) {
    const [sha, parents, subject] = line.split('\x1f');
    const checkpoint = CHECKPOINT_SUBJECT_RE.exec(subject || '');
    if (subject !== SCAFFOLD_SUBJECT && !checkpoint) continue;
    const fail = (reason) => ({ ok: false, ref: sha, subject, reason });
    // -z (in touchedBy): core.quotePath would otherwise quote a non-ASCII plan path.
    const touched = touchedBy(sha);
    if (touched.length !== 1 || touched[0] !== rel) return fail(`boundary commit touches more than the plan: ${touched.join(', ')}`);
    const record = parseStoppingPoint(summariseProgress(git(['show', `${sha}:${rel}`], top)).stoppingPoint);
    if (checkpoint) {
      const firstParent = (parents || '').split(' ')[0] || '';
      if (record.clusterId !== checkpoint[1] || !record.clusterSha) {
        return fail(`its stopping point records no gate-clear sha for cluster ${checkpoint[1]}`);
      }
      if (!firstParent.startsWith(record.clusterSha)) {
        return fail(`recorded cluster sha ${record.clusterSha} is not the checkpoint's first parent ${firstParent.slice(0, 12)}`);
      }
    }
    if (!record.nextCluster) return fail('its stopping point records no "next: Cluster <ID>" or "next: close-out"');
    const scaffold = scaffoldRef(sha);
    if (!scaffold) return fail('no plan-only scaffold commit precedes it, so earlier work has no baseline to re-gate');
    return { ok: true, ref: sha, subject, record, scaffoldRef: scaffold };
  }
  return { ok: true, ref: null, subject: null, record: null, scaffoldRef: null };
}

function readPlan(planPath) {
  return fs.readFileSync(path.resolve(planPath), 'utf-8');
}

function run(verb, planPath) {
  const md = readPlan(planPath);
  if (verb === 'check') {
    const { present, missing } = findLivingSections(md);
    return { ok: missing.length === 0, verb, plan: planPath, present, missing };
  }
  if (verb === 'scaffold') {
    const { missing } = findLivingSections(md);
    if (missing.length > 0) atomicWriteFileSync(path.resolve(planPath), scaffoldLivingSections(md));
    return { ok: true, verb, plan: planPath, inserted: missing };
  }
  const { done, open, stoppingPoint } = summariseProgress(md);
  const boundary = findBoundaryCommit({ planPath });
  // The resume position comes from the SAME commit as the baseline. A later
  // edit to the plan is not evidence that a cluster was gated.
  const resumeCluster = boundary.ok ? boundary.record?.nextCluster ?? null : null;
  const claimed = parseStoppingPoint(stoppingPoint).nextCluster;
  const unverified = claimed && claimed !== resumeCluster
    ? `the plan now names next: Cluster ${claimed}; the verified boundary names ${resumeCluster ?? 'none'}, so work after it is re-audited`
    : null;
  const base = {
    verb, plan: planPath, done, open, stoppingPoint, resumeCluster, ...(unverified ? { unverified } : {}),
    missingSections: findLivingSections(md).missing,
  };
  if (!boundary.ok) {
    return {
      ok: false, ...base, nextBaselineRef: null,
      boundary: { ref: boundary.ref, subject: boundary.subject, reason: boundary.reason },
    };
  }
  return {
    ok: true, ...base, nextBaselineRef: boundary.ref, scaffoldRef: boundary.scaffoldRef,
    ...(boundary.ref ? {} : { note: 'no boundary commit: the plan was never scaffolded, start at /cycle Step 0.5' }),
  };
}

function main(argv) {
  if (argv.includes('--selfcheck-relocation')) { process.stdout.write('OK\n'); return; }
  try {
    assertKnownFlags(argv, KNOWN_FLAGS, { cli: 'plan-record', from: 0 });
  } catch (err) {
    if (!(err instanceof ArgvError)) throw err;
    process.stderr.write(`${err.message}\n`);
    process.exitCode = 2;
    return;
  }
  const verb = argv[0];
  const planPath = argOption('plan');
  if (!VERBS.includes(verb) || !planPath) {
    process.stderr.write(`Usage: plan-record.mjs ${VERBS.join('|')} --plan <file>\n`);
    process.exitCode = 2;
    return;
  }
  try {
    emit(run(verb, planPath));
  } catch (err) {
    emit({ ok: false, verb, plan: planPath, error: err.message });
  }
}

if (isInvokedAsScript(import.meta.url)) main(process.argv.slice(2));
