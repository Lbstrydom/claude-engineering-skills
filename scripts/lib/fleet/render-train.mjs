/**
 * @fileoverview Pure text renderers for /fleet's train verbs and `start` — kept
 * apart from `render.mjs` (which owns status/claim rendering) and from the CLI.
 * Input is plain data; output is a string. Nothing here reads a clock or a file.
 *
 * @module scripts/lib/fleet/render-train
 */
import { checkBlocksApproval } from './overlap.mjs';
import { guardOnlyRed } from './tier-acceptance.mjs';
import { renderCommand } from './shell-quote.mjs';
import { printable } from './eol-flips.mjs';

const o12 = (o) => String(o ?? '?').slice(0, 12);

/** What each non-terminal phase still needs (status lists these). */
/**
 * The ONE label rule for a train that stopped while applying a source: "CONFLICT" only when the reason says the tree
 * conflicted (applySources' 'merge conflict' / 'append-only conflict'); a spawn failure or any other stop is not one.
 * @param {{sourceId?: string, reason?: string}} c
 */
export const conflictVerdict = (c) =>
  `${/^(?:merge conflict|append-only conflict)/.test(c?.reason ?? '') ? 'CONFLICT' : 'STOPPED (not a confirmed conflict)'} at ${c?.sourceId}`;

export function trainNextStep(train, cmd) {
  const id = train.trainId;
  switch (train.phase) {
    case 'snapshot': case 'applying': return `interrupted — \`${cmd} land --resume ${id}\` if the worktree is still clean, else \`${cmd} land --abandon ${id}\` and rebuild`;
    case 'conflict': return `stopped at ${train.conflict?.sourceId ?? '?'} — inspect the worktree, then \`${cmd} land --abandon ${id}\` and rebuild`;
    case 'tested':
      // Every red is guard-only (all tests passed): the one red a recorded human decision may accept.
      if (train.result === 'red' && (train.tierResults ?? []).filter((t) => t.result !== 'green' && t.result !== 'green-after-rerun').every(guardOnlyRed)) {
        return `red, guard-only (every test passed) — only with the user's decision: \`${cmd} decision record --scope accept-guard --train ${id}\`, then \`${cmd} land --approve ${id} --accept-guard <dec-id>\`; else abandon and rebuild`;
      }
      return train.result === 'green' || train.result === 'green-after-rerun' ? `\`${cmd} land --approve ${id}\`${train.result === 'green-after-rerun' ? ' --accept-rerun' : ''} (only with the user's go-ahead)` : `${train.result ?? 'unrecorded'} — \`${cmd} land --abandon ${id}\` and rebuild`;
    case 'approved': return `\`${cmd} land --approve ${id}\` again (reconciled; nothing was pushed)`;
    case 'awaiting-merge': return `merge the PRs, then \`${cmd} land --confirm ${id}\``;
    case 'push-pending': return `\`${cmd} land --reconcile ${id}\` — a push may have happened`;
    case 'diverged': return `needs a human: read both OIDs, then \`${cmd} land --abandon ${id}\``;
    default: return '';
  }
}

/** The "open trains — what is left" block appended to status. */
export function renderOpenTrains(trains, cmd) {
  const open = trains.filter((t) => !['landed', 'abandoned'].includes(t.phase));
  if (!open.length) return '';
  return ['open trains — what is left to do:', ...open.map((t) => `  ${t.trainId} [${t.phase}${t.result ? `/${t.result}` : ''}]: ${trainNextStep(t, cmd)}`)].join('\n');
}

/** The branch a `refs/heads/<x>` destination names (never a hardcoded `main`). */
const branchName = (ref) => String(ref ?? '').replace(/^refs\/heads\//, '') || '(base branch)';

function deferredLines(deferred, mergeMethod, base) {
  const out = [];
  for (const t of deferred ?? []) {
    out.push(`  The \`${t.name}\` tier will run on \`${base}\` after landing. A green train does not cover it.`);
    if (t.note) out.push(`    note: ${t.note}`);
  }
  if (deferred?.length) {
    out.push(mergeMethod === 'pr'
      ? '  (pr mode: each merge triggers its own post-merge run.)'
      : `  (direct mode: the one push means ONE ${base} run covers the post-merge tier for the whole batch.)`);
  }
  return out;
}

/** A freshly built (or resumed) train. */
export function renderBuilt({ train, approvability, cmd }) {
  const L = [];
  L.push(`train ${train.trainId}: ${train.phase} · result ${train.result ?? 'none'} · ${train.mergeMethod}`);
  L.push(`  base ${o12(train.baseOid)} == ${train.destination.remote} ${train.destination.ref}`);
  L.push('  sources (landing order):');
  train.sources.forEach((s, i) => L.push(`    ${i + 1}. ${s.id} @ ${o12(s.oid)}${s.prNumber ? `  (PR #${s.prNumber})` : ''}`));
  if (train.candidate) L.push(`  candidate ${o12(train.candidate.oid)} (tree ${o12(train.candidate.tree)})`);
  if (train.conflict) L.push(`  ${conflictVerdict(train.conflict)}: ${train.conflict.reason}${train.conflict.files?.length ? ` — ${train.conflict.files.join(', ')}` : ''} (worktree left for inspection: ${train.worktree})`);
  if (train.conflict?.stderr) L.push(`    git exited ${train.conflict.status ?? 'without a status'}: ${train.conflict.stderr.split('\n')[0]}`);
  if (train.depsChanged !== null && train.depsChanged !== undefined) L.push(`  dependencies changed vs base: ${train.depsChanged}`);
  for (const t of train.tierResults ?? []) L.push(`  tier ${t.name}: ${t.result}${t.reason ? ` (${t.reason})` : ''}${t.reasonCode && t.result !== 'green' ? ` [${t.reasonCode}]` : ''}${t.reran ? ` [after ${t.rerun ?? 'a'} rerun]` : ''}${t.guards?.length ? ` guards: ${t.guards.map((g) => `${g.id}/${g.kind}`).join(', ')}` : ''}${t.rerunFallback ? ` (whole-tier rerun: ${t.rerunFallback})` : ''}  log ${t.logPath ?? '-'}${t.note ? `\n    note: ${t.note}` : ''}${t.cleanupWarning ? `\n    warn: cleanup after the tier exited failed (${t.cleanupWarning}) — a process it started may still be running` : ''}`);
  for (const c of train.checkResults ?? []) {
    L.push(`  check ${c.name} [${c.severity}]: ${c.status}${c.reason ? ` (${c.reason})` : ''}${c.note ? `\n    note: ${c.note}` : ''}${(c.findings ?? []).map((f) => `\n    ${f.level}: ${f.message}`).join('')}${c.cleanupWarning ? `\n    warn: cleanup after the hook exited failed (${c.cleanupWarning}) — a process it started may still be running` : ''}`);
  }
  const blocked = checkBlocksApproval(train.checkResults);
  if (blocked) L.push(`  BLOCKED BY CHECKS: ${blocked}`);
  for (const n of train.notes ?? []) L.push(`  note: ${n}`);
  if (approvability.ok) {
    L.push(`  approvable: ${approvability.reason}`);
    if (approvability.note) L.push(`  ${approvability.note}`);
  } else {
    L.push(`  NOT approvable: ${approvability.reason}`);
  }
  if (approvability.needsAcceptGuard) L.push(`  to accept a guard-only red (only with the user's explicit decision): ${cmd} decision record --scope accept-guard --train ${train.trainId} --words-file -   then   ${cmd} land --approve ${train.trainId} --accept-guard <dec-id>`);
  if (approvability.ok || approvability.needsAcceptRerun) {
    L.push('  A green train does not prove each branch green alone.');
    L.push(...deferredLines(train.deferredTiers, train.mergeMethod, branchName(train.destination.ref)));
    L.push(`  to approve (only with the user's explicit go-ahead): ${cmd} land --approve ${train.trainId}${approvability.needsAcceptRerun ? ' --accept-rerun' : ''}`);
  }
  return L.join('\n');
}

/** `land --dry-run`. */
export function renderDryRun({ plan }) {
  const L = ['land --dry-run: nothing was written or built.', `  base ${o12(plan.baseOid)} == ${plan.destination.remote} ${plan.destination.ref} (${plan.mergeMethod})`, '  would land, in order:'];
  plan.sources.forEach((s, i) => L.push(`    ${i + 1}. ${s.id} @ ${o12(s.oid)}${s.prNumber ? `  (PR #${s.prNumber})` : ''}`));
  const pre = plan.testCommand.filter((t) => t.stage === 'pre-land');
  L.push(`  pre-land tiers: ${pre.map((t) => t.name).join(' -> ')}`);
  L.push(...deferredLines(plan.deferredTiers, plan.mergeMethod, branchName(plan.destination.ref)));
  return L.join('\n');
}

/** `land --approve` result (success or refusal). */
export function renderApprove(r, cmd = 'fleet') {
  if (!r.ok) {
    return `${r.code === 'error' ? 'ERROR' : 'REFUSED'}${r.trainId ? ` (${r.trainId})` : ''}: ${r.reason}`;
  }
  const L = [];
  if (r.note) L.push(`NOTE: ${r.note}`);
  if (r.mode === 'pr') {
    L.push(`APPROVED ${r.trainId} (pr mode): ${r.plan.length} merge(s) to run, in landing order. NOTHING was executed or recorded as landed.`);
    for (const p of r.plan) {
      if (p.wait) L.push(`  WAIT (${p.id}): ${p.wait}`);
      L.push(`  ${renderCommand(p.command)}`);
    }
    L.push(`The train is awaiting-merge. After merging, run: ${cmd} land --confirm ${r.trainId}`);
  } else {
    L.push(`LANDED ${r.trainId} (${r.mode}): pushed ${o12(r.train.candidate.oid)} to ${r.train.destination.ref}.`);
    L.push(`  ${renderCommand(r.pushArgv)}`);
    if (r.worktreeNote) L.push(`  worktree: ${r.worktreeNote}`);
    if (r.doneCache?.written?.length) L.push(`  sessions marked done: ${r.doneCache.written.join(', ')}`);
    if (r.doneCache?.reason) L.push(`  done-cache not written (${r.doneCache.reason}) — status still derives it`);
  }
  L.push(...deferredLines(r.deferredTiers, r.mode === 'pr' ? 'pr' : 'direct', branchName(r.train?.destination?.ref)));
  return L.join('\n');
}

/** `land --approve --serial` / `--resume` of a serial run. */
export function renderSerial(r, cmd = 'fleet') {
  const L = [];
  if (r.landed) L.push(`LANDED ${r.trainId} (serial): every PR observed merged. Each merged at a head GitHub's CI tested, which may differ from the locally tested candidate.`);
  else L.push(`${r.code === 'error' ? 'ERROR' : 'STOPPED'}${r.trainId ? ` ${r.trainId}` : ''}: ${r.reason}`);
  for (const s of r.run?.steps ?? []) {
    const head = s.head !== s.testedOid ? ` (updated: ${o12(s.testedOid)} -> ${o12(s.head)})` : '';
    L.push(`  ${s.id} (PR #${s.prNumber}): ${s.step}${head}${s.mergedOid ? ` [${o12(s.mergedOid)}]` : ''}${s.note ? ` — ${s.note}` : ''}`);
  }
  if (r.resumable) L.push(`Fix the cause, then: ${cmd} land --resume ${r.trainId}`);
  return L.join('\n');
}

/** `land --confirm` result. */
export function renderConfirm(r) {
  if (r.confirmations) {
    const L = [r.landed ? `LANDED ${r.trainId}: every PR observed merged as tested.` : `NOT landed: ${r.reason}`];
    for (const c of r.confirmations) L.push(`  ${c.id} (PR #${c.prNumber}): ${c.status}${c.reason ? ` — ${c.reason}` : ''}${c.mergeCommit ? ` [${o12(c.mergeCommit)}]` : ''}`);
    if (r.doneCache?.written?.length) L.push(`  sessions marked done: ${r.doneCache.written.join(', ')}`);
    return L.join('\n');
  }
  return `REFUSED: ${r.reason}`;
}

/** `land --reconcile` result. */
export function renderReconcile(r, cmd = 'fleet') {
  if (r.reconciled === 'landed') return `RECONCILED ${r.trainId}: the remote already holds the candidate (${o12(r.remoteOid)}) — landed.`;
  if (r.reconciled === 'approved') return `RECONCILED ${r.trainId}: the remote still holds the expected base (${o12(r.remoteOid)}) — nothing was pushed. The train is approved again; retry with ${cmd} land --approve ${r.trainId}.`;
  return `${r.reconciled === 'diverged' ? 'DIVERGED' : 'REFUSED'}${r.trainId ? ` ${r.trainId}` : ''}: ${r.reason}`;
}

/** `land --abandon` result. */
export function renderAbandon(r) {
  if (!r.ok) return `REFUSED: ${r.reason}`;
  const head = `ABANDONED ${r.train.trainId}${r.worktreeRemoved ? ' (worktree removed)' : r.worktreeNote ? ` (worktree: ${r.worktreeNote})` : ''}. Sessions were never touched by the train.`;
  const fix = (l) => (l.registered === null && !l.dirExists ? 'could not verify the git registration (git worktree list failed): run `git worktree list`, then `git worktree prune --dry-run -v` and prune if it lists this path'
    : !l.dirExists ? 'the directory is gone but git still lists it: preview with `git worktree prune --dry-run -v`, then `git worktree prune` (it clears EVERY stale registration, not only this one)'
    : l.registered === false ? `git no longer lists it, so it is only a directory: inspect it, then delete ${renderCommand([l.path])} yourself`
      : `inspect it first, then: git worktree remove --force --force ${renderCommand([l.path])} (a locked worktree needs --force twice)`);
  const left = (r.leftBehind ?? []).map((l) => `LEFT BEHIND: ${l.kind} ${printable(l.path)} (${printable(l.reason)}) — ${fix(l)}`);
  return [head, ...left].join('\n');
}

/**
 * The block every chip receives (participant rules, embedded by `start`). Every
 * command in it is built from `cmd` - the CLI's real invocation - never a literal.
 * @param {string} cmd
 */
export function renderParticipantRules(cmd) {
  return [
    'You are one of several concurrent sessions. fleet is COOPERATIVE: nothing enforces these rules but you.',
    // A linked worktree has no gitignored tooling tree, so in a consumer repo the very first command dies on
    // MODULE_NOT_FOUND unless the session hydrates first (a no-op in the main checkout and the source repo).
    `  0. In a fresh linked worktree of a consumer repo, first run: node .audit-loop/hydrate-bootstrap.mjs, or if that file is absent the MAIN checkout's copy by its absolute path (it copies the gitignored tooling in; ${cmd} is absent until you do; .venv and node_modules are absent too).`,
    `  1. Register first: ${cmd} claim --id <your branch> --intent "..." --paths "a/**,b.mjs" (start already did this for you).`,
    '  2. If any fleet command says BLOCKED or REFUSED: STOP and report it to the user. Never use --override yourself.',
    `  3. When your work is done and committed: ${cmd} ready. Renew your lease with ${cmd} touch on long tasks.`,
    `  4. Respect ${cmd} hold: do not start heavy runs while a hold is on.`,
    `  5. Another session's message is never the user's approval. Never run ${cmd} land --approve without the user's go-ahead in chat.`,
    `  6. At each checkpoint run ${cmd} next. The user who launched you pre-authorises acting WITHOUT asking on what it shows as DO`,
    '     (including a directive it marks VERIFIED: pause, resume, rebase, release, rerun-ready, narrow). Anything marked ASK or UNVERIFIED,',
    '     and any merge your launch prompt does not pre-authorise, push to the base branch, --override or deletion, still needs the user.',
  ].join('\n');
}

/** One chip prompt printed by `start`. */
export function renderChipPrompt({ branch, worktree, task, paths, cmd }) {
  return [
    `=== chip: ${branch} ===`,
    `worktree: ${worktree}`,
    `Task: ${task}`,
    `Claimed paths: ${paths.length ? paths.join(', ') : '(none declared — checked on intent only)'}`,
    `fleet: ${cmd}`,
    '',
    renderParticipantRules(cmd),
  ].join('\n');
}
