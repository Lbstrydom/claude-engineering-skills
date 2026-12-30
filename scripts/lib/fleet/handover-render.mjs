/**
 * @fileoverview Rendering for `fleet handover`: the handover markdown, the coordination prompt, and the receive
 * text. Pure functions of a manifest or a receive result; no I/O (split from handover.mjs to keep each module
 * one job and under the size bound).
 *
 * @module scripts/lib/fleet/handover-render
 */
import path from 'node:path';
import { renderChipPrompt } from './render-train.mjs';
import { quoteArg, renderCommand } from './shell-quote.mjs';
import { RECONCILE_ID } from './handover-tasks.mjs';
import { RISK_KINDS } from './unregistered.mjs';
import { UNPROBED_IN_MARKDOWN, UNPROBED_IN_TEXT, cappedList } from './handover-budget.mjs';
import { renderDeltaLines } from './handover-delta.mjs';

/** Does an unregistered item block a handover? A manifest item written before verdicts existed always does. */
export const blocksHandover = (u) => Boolean(u.unknown) || u.blocks !== false;

/** Was this item not (fully) measured: a repo-level unknown, or an item whose own probe failed? */
export const isUnmeasuredItem = (u) => Boolean(u.unknown) || u.row === '1a';

/** Does this item hold work we know of? Independent of `isUnmeasuredItem`: a probe can fail after finding files at risk. */
export const holdsKnownWork = (u) => !u.unknown && blocksHandover(u) && (u.row !== '1a' || Object.values(u.risks ?? {}).some(Boolean));

/** The items that block because they hold work. */
export const blockingItems = (items = []) => items.filter(holdsKnownWork);

/** What one repo state did not measure, one reason each. The one classification every handover surface reads. */
export function unmeasuredReasons(r) {
  const probes = (r.unregistered ?? []).filter(isUnmeasuredItem).length;
  const claims = (r.sessions ?? []).filter((s) => s.notMeasured).map((s) => s.id);
  return [
    ...(r.fleet === 'error' ? [`state not measured: ${r.error ?? 'fleet error'}`] : []),
    ...(r.unregisteredUnknown ? [`unregistered work not measured: ${r.unregisteredUnknown}`] : []),
    ...(probes ? [`${probes} item(s) whose probe failed, not measured`] : []),
    ...(claims.length ? [`${claims.length} claim check(s) not measured: ${claims.join(', ')}`] : []),
  ];
}

/** Why the source repo is unknown, and what to do about an ambiguous one. Null when it resolved. */
export function sourceRepoWarning(sr) {
  if (sr.type === 'resolved') return null;
  const which = sr.candidates?.length ? ` Candidates: ${sr.candidates.join(', ')}. Set CLAUDE_AUDIT_LOOP_DIR to the one to use.` : '';
  return `WARNING: source repo not resolved (${sr.type}) — per-repo scope limited to the invoking repo and --repo.${which}`;
}

/** The line a repo whose PR state is unknown gets: what is needed, never a silent "no PRs". */
export const ghUnknownLine = (r) => `PR state unknown in ${r.path ?? r.repo} (${r.gh?.reason ?? 'not queried'}) — sign in to gh ${r.ghAccount ? `as ${r.ghAccount} (this repo's declared ghAccount)` : `with an account that can read ${r.ghRepo ?? "this repo's origin"}`}`;

// ── rendering ───────────────────────────────────────────────────────────────

/** Does this repo need a coordinator: live sessions, unregistered work, or state that was not measured? */
export const repoNeedsCoordination = (r) => r.fleet === 'error' || r.sessions.length > 0 || (r.unregistered?.length ?? 0) > 0 || Boolean(r.unregisteredUnknown);
const reposNeedingCoordination = (m) => m.scope.repos.filter(repoNeedsCoordination);

/**
 * Step 6: ONE coordinator chip per repo with work, each started IN its repo (spawn_task `cwd`) and handed only
 * its own section. Every repo — the one prepare ran in included — gets an explicit cwd, so the prompt means the
 * same thing whichever repo the receiving session was opened in.
 */
function coordinationStep6(m, art) {
  const repos = reposNeedingCoordination(m);
  if (!repos.length) return ['6. No live sessions or unregistered work in any repo — nothing to resume.'];
  const L = ['6. Resume the work — spin out ONE coordinator chip per repo below with spawn_task, using the cwd given (whatever repo you are in):'];
  for (const r of repos) {
    const unmeasured = r.fleet === 'error' || r.unregisteredUnknown ? ' Its state was NOT fully measured at prepare (see the handover): run fleet status first and report what it shows.' : '';
    L.push(`   - cwd "${r.path}", prompt: "You coordinate ${path.basename(r.path)} after an account handover. Read the ${r.path} sections of ${art.md} (Coordinator context, Sessions to resume, Unregistered work); the coordinator context lists what was already decided, so never re-ask it. Run ${r.fleetCli ?? 'node scripts/.claude-skills/fleet.mjs'} status, spin out one chip per session with its resume prompt, and ask the user about each unregistered worktree before touching it.${unmeasured}"`);
  }
  return L;
}

/**
 * The command that drops a claim's switch wait, for the repo whose fleet will run it. `support` is `fleetSupports(repo, cli, 'touch',
 * '--unwait')`: `true` prints the targeted drop; `false` (the bundle predates `--unwait`) says to sync first and never offers
 * `--clear-waiting`, which would delete a wait added between this print and the run; `'unknown'` prints the drop with the same
 * fallback, since a refused flag changes nothing.
 */
export function switchWaitRecipe(unwait, support, repoPath) {
  const sync = `sync this repo's fleet first (from the source repo: npm run sync -- --target ${quoteArg(path.basename(repoPath))})`;
  if (support === true) return unwait;
  if (support === false) return `its fleet predates --unwait: ${sync}, then run ${unwait}`;
  return `${unwait} (if it refuses --unwait, the fleet in ${repoPath} predates it: ${sync}, then rerun)`;
}

/**
 * The receive command as a pasteable line. `fleetCommand` is ALREADY shell-rendered (`selfCommand`), so it is used as
 * a prefix, never re-split; only the arguments added here go through the one shell quoter.
 */
export const receiveCommand = (fleetCommand, json, platform = process.platform) => `${fleetCommand} ${renderCommand(['handover', 'receive', '--from', json], platform)}`;

/**
 * The fixed first sequence (p-20261014064526-328a): the CI queue and the lease BEFORE any discovery, because a fresh
 * coordinator that starts by scanning repos launches work into a machine already running someone's CI.
 */
const PICKUP_ORDER = [
  'Before resuming ANY work, in this order:',
  '  (i) the CI queue: per repo, gh run list --status in_progress and gh run list --status queued; and fleet lease status (see "Machine lease at prepare" in the handover for what was held then);',
  '  (ii) if anything is running, fleet lease announce a CI window for it first;',
  '  (iii) only then discovery: fleet status, the unregistered-work scan, chips.',
];

/** BEFORE YOU RELAUNCH runs in the SOURCE account, so the source root decides there; receive decides for the destination. */
const hasReconcile = (m) => m.scheduledTasks.some((t) => t.id === RECONCILE_ID);

/** Session ids die with the account (p-20261014064525-9019): peers are named by title and resolved live. */
const PEERS_LINE = 'Peers: session ids belong to the old account and are dead after the switch. Name every peer coordinator by its title ("<REPO>: Coordinator", coordination rule 6) and resolve its live id with list_sessions before messaging it; any session id written in this handover is a pre-switch id.';

function coordinationPrompt(m, art) {
  const exported = m.scheduledTasks.filter((t) => t.export).length;
  return [
    'You are taking over coordination of Claude Code work on this machine from another account.',
    ...PICKUP_ORDER,
    PEERS_LINE,
    '0. Put every coordinator session in the same permission mode before posting anything to it (a message to a session in another mode is held, not read).',
    `1. Read the handover: ${art.md}. Receive (step 2) prints the departing coordinator's context FIRST: read it before anything else, and never re-ask what it lists as decided.`,
    `2. From any repo with the skills bundle, run: ${receiveCommand(m.fleetCommand, art.json)}`,
    '   (in a consumer repo the CLI is node scripts/.claude-skills/fleet.mjs). Exit 1 = a memory file failed; exit 3 = a blocking step remains (conflicts, blocking unregistered work); exit 5 = nothing blocks but something was not measured. Resolve those first.',
    '   Exit 0 with a "follow-ups (not failures)" block is a successful receive: work through each follow-up, but nothing failed.',
    '3. Confirm each "memory <dir> → <path>" line receive printed is where this account reads that repo\'s memory.',
    // Receive is the one authority on the registry flow: it reads the DESTINATION root, which this prompt cannot see.
    `4. Scheduled tasks: if receive's FIRST follow-up is the ${RECONCILE_ID} step, do that step (create ${RECONCILE_ID} from its SKILL.md if list_scheduled_tasks lacks it, same taskId and the cron in registry.json; run it; read its one-line report), never hand-recreate a task the registry covers, and confirm by hand only the ids receive names as not in the registry.`,
    '   Otherwise call list_scheduled_tasks, diff its ids against "Scheduled tasks" below, skip a one-off whose fireAt has passed (spent), and recreate only what is still wanted — the CLI cannot see the scheduler.',
    ...(exported ? [`   Each task's full SKILL.md was exported (${exported} of ${m.scheduledTasks.length}); recreate from the copy and the schedule listed beside it. receive re-hashed the copies: never recreate from one it flagged.`] : []),
    `   Then report every task whose lastRunAt is later than this handover's creation (${m.createdAt}): those fired because of the switch.`,
    '5. Review settings and MCP-server differences receive listed, by hand; they are never copied.',
    `   A claim parked with --waiting-on ${'human:account-switch'} is unblocked now: run the touch command receive printed for it.`,
    ...coordinationStep6(m, art),
    '7. Only the user approves a merge or push. Run `node scripts/check-setup.mjs` once to confirm this account\'s environment.',
  ].join('\n');
}

/**
 * The pre-switch step (plan r), first in prepare's text and markdown whenever scheduled tasks are listed: relaunching
 * fires every overdue one-off at once, so they are disabled or re-dated BEFORE the relaunch, here in the source
 * account. The CLI cannot read the scheduler; `--scheduler-checked` is the operator saying the step was done.
 */
/** The memory-backup reminder: the operator's own command when FLEET_MEMORY_BACKUP_CMD was set, else a generic line. Memory is never copied into a repo. */
export const memoryBackupLine = (m) => (m.memoryBackupCmd
  ? `Back up harness memory to your own private store first: ${m.memoryBackupCmd}`
  : 'Back up harness memory (every projects/*/memory under the config root) to your own private store first; never into a repo. Set FLEET_MEMORY_BACKUP_CMD to have the exact command printed here.');

export function renderBeforeRelaunch(m) {
  if (!m.scheduledTasks.length) return [];
  const noSnapshot = m.scheduledTasks.some((t) => /no --scheduler-snapshot/.test(t.scheduleUnknown ?? ''));
  return [
    `BEFORE YOU RELAUNCH (${m.scheduledTasks.length} scheduled task(s) on disk${m.schedulerChecked ? '; confirmed with --scheduler-checked' : ''}):`,
    '  1. Call list_scheduled_tasks. For every ENABLED one-off whose fireAt has passed and whose lastRunAt is absent or earlier than fireAt,',
    '     disable it (update_scheduled_task) or give it a new date: a relaunch runs every overdue one-off at once.',
    `  2. Then run prepare again with --scheduler-checked.${m.schedulerChecked ? '' : ' Until then this handover is NOT ready (exit 3).'} Pass it only after step 1 is done.`,
    ...(noSnapshot ? ['  3. Save the list_scheduled_tasks answer (JSON) to a file and pass it as --scheduler-snapshot <file>: without it each task travels with no cron, fireAt or enabled state.'] : []),
    ...(hasReconcile(m) ? [`  ${noSnapshot ? 4 : 3}. Tasks created by hand since the last ${RECONCILE_ID} run are adopted into registry.json on its next daily run; to adopt them now, run_scheduled_task ${RECONCILE_ID} and read its one-line report.`] : []),
    `  ${(noSnapshot ? 4 : 3) + (hasReconcile(m) ? 1 : 0)}. ${memoryBackupLine(m)}`,
  ];
}

/** The human-readable handover (no memory CONTENT — only names, counts and hashes). */
export function renderHandoverMarkdown(m, art) {
  const relaunch = renderBeforeRelaunch(m);
  const L = [`# Fleet handover ${m.id}`, '', ...(relaunch.length ? ['## BEFORE YOU RELAUNCH', '', '```text', ...relaunch, '```', ''] : []),
    `- Created: ${m.createdAt}`, `- Source config root: \`${m.sourceConfigDir}\``,
    `- Invoking repo: \`${m.invokingRepo}\``, `- Machine-readable manifest: \`${art.json}\``, ''];
  const id = m.identity;
  if (id) {
    L.push('## Account (from .claude.json, whitelisted keys only)', '',
      id.account ? `- account: ${id.account.emailAddress ?? '(no address)'} · accountUuid ${id.account.accountUuid ?? '(none)'} · organizationUuid ${id.account.organizationUuid ?? '(none)'}` : `- account: unknown (${id.reason})`,
      ...(id.mcp ? [`- MCP servers (names only): ${id.mcp.global.length ? id.mcp.global.join(', ') : 'none top-level'}`, ...id.mcp.projects.map((p) => `  - \`${p.path}\`: ${p.names.join(', ')}`)] : []), '');
  }
  const sr = m.scope.sourceRepo;
  L.push('## Scope', '', sr.type === 'resolved'
    ? `Source repo resolved (\`${sr.path}\`); registered consumers included.${sr.registryError ? ` Registry read failed: ${sr.registryError}` : ''}`
    : `**Source repo NOT resolved (${sr.type}: ${sr.reason ?? ''}) — the per-repo layer covers only the invoking repo and --repo.**${sr.candidates?.length ? ` Candidates: ${sr.candidates.map((c) => `\`${c}\``).join(', ')}; set CLAUDE_AUDIT_LOOP_DIR to one.` : ''}`, '');
  for (const r of m.scope.repos) L.push(`- \`${r.path}\` — fleet ${r.fleet}${r.error ? ` (${r.error})` : ''}${r.fleet === 'present' ? ` · ${r.sessions.length} live session(s), ${r.directives ?? 0} directive(s), ${r.trains ?? 0} open train(s)` : ''}${r.gh && !r.gh.queried ? ` · **${ghUnknownLine(r)}**` : ''}`);
  L.push('', '## Memory (account-wide)', '');
  for (const mem of m.memory) L.push(`- \`${mem.dirName}\`: ${mem.files.length} file(s)${mem.skipped.length ? `, ${mem.skipped.length} skipped (links/specials)` : ''}`);
  if (!m.memory.length) L.push('- (no memory dirs under this config root)');
  L.push('', '### Folder anomalies', '');
  L.push(...(m.anomalies.length ? m.anomalies.map((a) => `- ${a.kind}: \`${a.detail}\` — review; never auto-merged`) : ['- none']));
  L.push(...renderWinddown(m));
  L.push('', '## Sessions to resume', '');
  const sessions = m.scope.repos.flatMap((r) => r.sessions.map((s) => ({ ...s, repo: r.path, cmd: r.fleetCli ?? m.fleetCommand })));
  if (!sessions.length) L.push('- none live');
  let lastRepo = null;
  for (const s of sessions) {
    if (s.repo !== lastRepo) { L.push(`### ${s.repo}`, ''); lastRepo = s.repo; }
    const unc = s.uncommittedUnknown ? `UNKNOWN (${s.uncommittedUnknown})` : `${(s.uncommittedFiles ?? []).length}`;
    L.push(`#### ${s.id}`, '', `- state ${s.state}${s.ready ? `, ready at ${String(s.ready.oid ?? '').slice(0, 12)}${s.readyStale ? ' (stale)' : ''}` : ''}; uncommitted files: ${unc}`,
      ...(s.waitingOn?.length ? [`- waiting on: ${s.waitingOn.map((w) => `${w.kind}:${w.ref}`).join(', ')}`] : []),
      ...(s.risks ? [`- worktree risks: ${Object.entries(s.risks).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`).join(', ') || 'none'}`] : []),
      '', '```text', renderChipPrompt({ branch: s.branch ?? s.id, worktree: s.worktree ?? '(none)', task: s.intent || s.id, paths: s.paths ?? [], cmd: s.cmd }), '```', '');
  }
  L.push(...renderMergedUnreleased(m));
  L.push(...renderUnregistered(m));
  L.push('## Scheduled tasks (recreate in the new account; registration is never visible to the CLI)', '');
  L.push(...(m.scheduledTasks.length ? m.scheduledTasks.map((t) => {
    const sch = t.schedule ? `schedule: ${['cronExpression', 'fireAt', 'enabled', 'lastRunAt'].filter((k) => t.schedule[k] !== undefined).map((k) => `${k} ${t.schedule[k]}`).join(', ') || 'no fields'}` : `schedule: ${t.scheduleUnknown ?? 'unknown'}`;
    const exp = t.export ? `full SKILL.md: \`${t.export.path}\` (sha256 ${t.export.sha256.slice(0, 12)})` : 'full SKILL.md: not exported (a manifest written before the export)';
    return `- \`${t.id}\` — ${t.description}\n  - ${sch}\n  - ${exp}`;
  }) : ['- none']));
  L.push('', '## Machine lease at prepare', '', ...renderLease(m.lease));
  L.push('', '## Back up memory', '', `- ${memoryBackupLine(m)}`);
  L.push('', '## User settings (presence only; never copied)', '');
  for (const s of m.settings) L.push(`- ${s.name}: ${s.exists ? 'present' : 'absent'} (\`${s.path}\`)`);
  L.push('', '## Coordination prompt for the new account', '', '```text', coordinationPrompt(m, art), '```', '');
  return L.join('\n');
}

/** Per repo: the wind-down verdict at prepare, and the coordinator context the departing coordinator wrote (embedded). */
function renderWinddown(m) {
  const L = [];
  if (m.winddown) {
    L.push('', '## Wind-down at prepare', '',
      m.winddown.waived ? `- **WAIVED**: ${m.winddown.waived}` : `- ${m.winddown.ready ? 'ready' : 'NOT ready'}`,
      ...m.winddown.repos.map((r) => `- \`${r.path}\`: ${r.ready ? 'ready' : `NOT ready: ${r.reasons.join('; ')}`}${r.required ? '' : ' (no coordinator needed)'}`));
  }
  for (const r of m.scope.repos) {
    const c = r.context;
    if (!c) continue;
    L.push('', `## Coordinator context: ${r.path}`, '');
    if (c.state !== 'ok') L.push(`- NONE: the context file is ${c.state}${c.reason ? ` (${c.reason})` : ''}. Chat-only context from the departing coordinator did not travel.`);
    // The embedded text's own headings are demoted so they cannot break this document's outline.
    else L.push(`Written by the departing coordinator (\`${c.path}\`, sha256 ${c.sha256.slice(0, 12)}). It lists what was already decided: do not re-ask it.`, '', ...c.text.split(/\r?\n/).map((l) => (/^#{1,2}\s/.test(l) ? `##${l}` : l)));
  }
  return L;
}

/** The lease as prepare saw it (a manifest written before the field says so). */
function renderLease(lease) {
  if (!lease) return ['- not recorded (a manifest written before the lease field)'];
  if (lease.unmeasured) return [`- UNMEASURED: ${lease.unmeasured}`];
  return [
    `- heavy slot: ${lease.holder ? `held by ${lease.holder.holder} (${lease.holder.repo}) for ${lease.holder.kind} until ${lease.holder.expiresAt}` : 'free'}`,
    `- waiting: ${lease.waiters.length ? lease.waiters.map((w) => `${w.repo} since ${w.since}`).join(', ') : 'none'}`,
    `- windows: ${lease.windows.length ? lease.windows.map((w) => `${w.kind} for ${w.repo} ${w.from} to ${w.until}`).join(', ') : 'none'}`,
    ...(lease.turn ? [`- turn: ${lease.turn.repo} until ${lease.turn.endsAt}`] : []),
  ];
}

/**
 * A pasteable claim for an unregistered worktree. A claim binds the worktree it runs FROM, so the directory
 * change is fail-closed: if it fails, the claim never runs against whatever directory the shell was in. The
 * CLI is the main checkout's, by absolute path — a linked worktree of a consumer has no synced tooling unless
 * hydrated. Every data argument goes through the one shell quoter.
 */
export function claimCommand(u, fleetCli, repo, platform = process.platform) {
  const [bin, script, ...rest] = fleetCli.split(' ');
  const claim = renderCommand([bin, path.resolve(repo, script), ...rest, 'claim', '--id', u.branch, '--intent', 'what it is', '--paths', 'changed/paths/**'], platform);
  return platform === 'win32'
    ? `Set-Location -LiteralPath ${quoteArg(u.worktree, platform)} -ErrorAction Stop; ${claim}`
    : `cd ${quoteArg(u.worktree, platform)} && ${claim}`;
}

/** Claims whose work landed but whose record was never released: listed to retire, never to resume (defect h). */
function renderMergedUnreleased(m) {
  const rows = m.scope.repos.flatMap((r) => (r.mergedUnreleased ?? []).map((x) => ({ ...x, repo: r.path })));
  if (!rows.length) return [];
  return ['## Merged but not released (release these; nothing to resume)', '', 'Their work landed, so they are not sessions to resume; their records are still open. Run each command in its repo.', '',
    ...rows.map((x) => `- \`${x.id}\` in \`${x.repo}\` — ${x.note}: \`${x.release}\``), ''];
}

/** One unregistered item's headline: where it is, its verdict and why (pre-verdict manifests: its risks). */
function describeUnregistered(u) {
  const where = u.worktree ? `\`${u.worktree}\` — ${u.branch ? `branch \`${u.branch}\`` : 'detached HEAD'}` : `branch \`${u.branch}\` (no worktree)`;
  const risk = RISK_KINDS.filter((k) => u.risks[k]).map((k) => `${u.risks[k]} ${k}`).join(', ');
  const what = u.verdict ? `${u.verdict}: ${u.reason}${risk ? ` (${risk})` : ''}` : (risk || 'unverifiable');
  return `${where}${u.locked ? ' (locked)' : ''}: ${what}${u.unverified?.length ? `; UNVERIFIED: ${u.unverified.join('; ')}` : ''}`;
}

/** "Unregistered work" section: worktrees and branches holding work that no live claim covers. */
function renderUnregistered(m) {
  const L = ['## Unregistered work (worktrees and branches holding work no live fleet claim covers)', '',
    'Blocking items hold work that exists nowhere else; NOT MEASURED ones could not be read, so treat them as holding work. Claim each worktree from INSIDE it (a claim binds the worktree it is run from), commit and push it, or confirm with the user it can go; then re-run prepare. Receive re-checks these: it exits 3 while a blocking one remains, 5 when one is only not measured. Non-blocking items are listed so nothing is silent.', ''];
  const unreg = m.scope.repos.filter((r) => r.unregistered?.length || r.unregisteredUnknown);
  if (!unreg.length) L.push('- none', '');
  for (const r of unreg) {
    L.push(`### ${r.path}`, '');
    if (r.unregisteredUnknown) L.push(`- NOT MEASURED: ${r.unregisteredUnknown}`);
    if (r.unprobed?.length) L.push(`- not probed (${r.unprobed.length}): ${cappedList(r.unprobed, UNPROBED_IN_MARKDOWN)}`);
    const items = r.unregistered ?? [];
    for (const u of items.filter(blocksHandover)) {
      L.push(`- ${holdsKnownWork(u) ? 'BLOCKING' : 'NOT MEASURED'} ${describeUnregistered(u)}`);
      if (u.branch && u.worktree) L.push(`  - claim (from inside the worktree; replace the intent and paths): \`${claimCommand(u, r.fleetCli ?? m.fleetCommand, r.path)}\``);
    }
    for (const u of items.filter((x) => !blocksHandover(x))) L.push(`- not blocking: ${describeUnregistered(u)}`);
    L.push('');
  }
  return L;
}

/** The ordered host-side check that must precede every `archive_session`; the CLI cannot see host sessions. */
export const ARCHIVE_GUARD = [
  'Before EACH archive_session, in this order (the CLI cannot see host sessions, so this is yours to do):',
  '  1. get_session on the candidate, then list_sessions (paged): collect every NON-archived session whose worktreePath equals the candidate\'s (compare case-insensitively on win32, after resolving separators). The desktop app places new sessions in old sessions\' worktrees.',
  '  2. Also collect the candidate\'s side sessions (the archive cascades to them) and any non-archived session sharing THEIR worktree paths.',
  '  3. If any session other than the candidate is live in one of those worktrees, or a side session is not finished, do NOT archive: list it as "shared worktree: <path> (live: <title>)".',
  '  4. The cascade is the unit of safety: every distinct worktree it reaches must itself be archivable by the rule that applies (on the winddown safe list; in the arriving account\'s sweep, unclaimed and fleet archive-check CLEAN). One that is not, is outside the scoped repos or unmeasured blocks the archive: list it as "cascade reaches unchecked worktree: <path> (<title>)".',
  'After EACH archive_session, run git worktree list in the repo and check the path on disk: a worktree still listed or still present was NOT removed, whatever the host reported. Report it as "archived but worktree survives: <path>", never as cleaned up.',
];

/** Live-claim worktrees named in the sweep's exception list; the rest are counted (fleet status lists them). */
const SWEEP_CLAIMS_LISTED = 10;

/**
 * The stale-session sweep (proposal p-20261017123120-103f): receive cannot call list_sessions or archive_session, so the
 * follow-up is the instruction. Bounded below because list_sessions caps at 100 per call and the long tail spans many
 * older stints; archive_session can be refused by the host permission classifier, so it must end by listing what was NOT archived.
 */
export function sweepStep({ createdAt, lowerBound, boundReason = null, claimed = [], claimsUnknown = [], scopeRepos = [] }) {
  const bound = lowerBound
    ? `and not earlier than ${lowerBound} (the start of this account's previous stint; anything older than that bound and left is reported, not chased)`
    : `${boundReason ? `could not list the handover manifests to bound it (${boundReason})` : 'no earlier handover manifest beside this one to bound it'}: page through all of them, but if there are more than 300 report the count and ask the user before archiving past 300`;
  // A repo whose claims could not be read is NOT a repo without claims: its worktrees may be bound, so none is archived blind.
  const unknownNote = claimsUnknown.length ? ` Live claims in ${claimsUnknown.join(', ')} could NOT be read, so archive no session whose worktree is in those repos until fleet status there succeeds.` : '';
  // Claims were read only for the handover's repos; a session in any other repo may still be bound to a claim.
  const scopeNote = `Claims were read only in ${scopeRepos.length ? scopeRepos.join(', ') : 'the handover repos'}: leave open any session whose worktree is in another repo until that repo's fleet status shows no claim on it.`;
  const held = claimed.length
    ? `live claims, never archive their sessions: ${claimed.slice(0, SWEEP_CLAIMS_LISTED).map((c) => `${c.id} (${c.worktree ?? 'no worktree'})`).join(', ')}${claimed.length > SWEEP_CLAIMS_LISTED ? `, and ${claimed.length - SWEEP_CLAIMS_LISTED} more (fleet status)` : ''}`
    : 'no live claims were found, but run fleet status before archiving';
  return [
    `stale-session sweep: call list_sessions (at most 100 per call: page until you pass the bound) and archive every session last active before ${createdAt}, ${bound}.`,
    `EXCEPT a session whose worktree is bound to a live fleet claim (${held}) and any session holding work no claim covers (run fleet archive-check <worktree>: it must say CLEAN, since it counts gitignored files outside archiveIgnore that git status does not show): leave those open and list those for the user.`,
    scopeNote,
    ...(unknownNote ? [unknownNote.trim()] : []),
    'Never resume a pre-handover session: its context predates the work done on the other account.',
    'archive_session removes the worktree by default. On the DEPARTING account it is allowed ONLY for a worktree that fleet handover winddown lists as safe, and only after the checks below; never archive one that list does not name.',
    ...ARCHIVE_GUARD,
    'archive_session can be refused by the host permission classifier: finish by saying how many were archived and list what could not be archived (and how many are older than that bound and left), never implying all were.',
  ].join(' ');
}

/** The departing coordinator's context, printed before everything else, so nothing already decided is re-asked. */
export function renderContextFirst(contexts = []) {
  const L = [];
  for (const c of contexts) {
    L.push(`  COORDINATOR CONTEXT (${c.repo}): ${c.state === 'ok' ? 'read this before anything else; it lists what was already decided' : `NONE (${c.state}${c.reason ? `: ${c.reason}` : ''}); chat-only context did not travel`}`);
    if (c.state === 'ok') L.push(...c.text.split(/\r?\n/).map((l) => `    | ${l}`));
  }
  return L;
}

export function renderReceiveText(h) {
  const s = h.summary;
  const L = [`fleet handover receive ${h.id} — ${h.mode}${h.dryRun ? ' (dry run: nothing written)' : ''}`,
    ...renderContextFirst(h.contexts),
    `  destination config root: ${h.destConfigDir}`,
    h.mode === 'same-config-root'
      ? `  memory: same config root — ${s.verified} verified, ${s.changedSincePrepare} changed since prepare, ${s.missingSincePrepare} missing since prepare`
      : `  memory: ${s.copied} copied${h.dryRun ? ' (would copy)' : ''}, ${s.present} already present, ${s.conflicts} conflict(s), ${s.errors} error(s)`];
  // Where each memory dir lands, in the spelling on disk (plan t): step 3 of the prompt compares against these.
  for (const d of h.memoryDest ?? []) L.push(`  memory ${d.dirName} → ${d.dest}`);
  for (const f of h.files.filter((x) => x.human)) L.push(`  ${f.outcome.toUpperCase()}: ${f.dirName}/${f.rel}${f.reason ? ` (${f.reason})` : ''}${f.target ? ` -> ${f.target}` : ''}`);
  if (h.sweep.swept.length) L.push(`  swept ${h.sweep.swept.length} dead staging run(s)`);
  if (h.sweep.kept.length) L.push(`  staging entries left alone (not ours): ${h.sweep.kept.join(', ')}`);
  if (h.lockContention) L.push('  LOCKED: another receive holds this config root — rerun when it finishes');
  const a = h.identity?.account;
  if (a) L.push(`  account: ${a.status === 'same' ? 'same account' : a.status === 'different' ? `source ${a.source ?? '?'} → this ${a.mine ?? '?'} (different account)` : `unknown (${a.reason})`}`);
  // The CLI sees task FILES only; whether the scheduler has them registered is not checked here (plan q).
  L.push(`  scheduled tasks: ${h.tasks.length - s.missingTasks} file(s) present${s.missingTasks ? `, ${s.missingTasks} missing here` : ''}; scheduler registration not checked here`);
  // The registry step comes before any per-task line: with it installed, recreating a task by hand duplicates it.
  if (h.reconcile) L.push(`    ${RECONCILE_ID} installed: run it before recreating anything (see the first follow-up)`);
  for (const t of h.tasks.filter((x) => x.file === 'missing')) L.push(`    missing: ${t.id} — ${t.description}`);
  for (const t of h.tasks.filter((x) => x.exportCheck === 'missing' || x.exportCheck === 'mismatch')) L.push(`    EXPORT ${t.exportCheck.toUpperCase()}: ${t.id} (${t.export?.path ?? '?'}) — do not recreate from this copy`);
  L.push(`  sessions still live (adopt or resume from the handover prompts): ${h.liveSessions.length ? h.liveSessions.map((x) => x.id).join(', ') : 'none'}`);
  for (const x of h.mergedUnreleased ?? []) L.push(`  merged but not released (${x.note}) — release it: ${x.release}${x.repo ? ` (in ${x.repo})` : ''}`);
  const since = h.liveSessions.filter((x) => x.sincePrepare);
  if (since.length) L.push(`  claimed since prepare (no resume prompt in the handover — run fleet status in their repo): ${since.map((x) => `${x.id} (${x.repo})`).join(', ')}`);
  // A human wait worded some other way is still shown — matching is on the documented token, never on prose (plan s).
  for (const w of (h.waits ?? []).filter((x) => !x.onSwitch)) L.push(`  note: ${w.id} (${w.repo}) waits on human:${w.refs.join(', human:')} — not the human:account-switch token, so not unblocked by this receive`);
  for (const u of h.liveUnknown) L.push(`  LIVE STATE UNKNOWN in ${u.repo}: ${u.reason}`);
  for (const u of h.unregistered ?? []) {
    if (u.unknown) L.push(`  UNREGISTERED WORK UNKNOWN in ${u.repo}: ${u.unknown}`, ...(u.unprobed?.length ? [`    not probed (${u.unprobed.length}): ${cappedList(u.unprobed, UNPROBED_IN_TEXT)}`] : []));
    else if (blocksHandover(u) && !holdsKnownWork(u)) L.push(`  UNREGISTERED, NOT MEASURED: ${describeUnregistered(u).replace(/`/g, '')}; re-run once it can be read`);
    else if (blocksHandover(u)) L.push(`  UNREGISTERED WORK: ${describeUnregistered(u).replace(/`/g, '')}; claim it or settle it with the user`);
    else L.push(`  unregistered, not blocking: ${describeUnregistered(u).replace(/`/g, '')}`);
  }
  for (const e of h.memoryErrors ?? []) L.push(`  memory dir NOT measured at prepare: ${e.dirName} (${e.reason})`);
  for (const an of h.anomalies) L.push(`  folder anomaly: ${an.kind} ${an.detail}`);
  for (const d of h.delta ?? []) L.push(...renderDeltaLines(d));
  if (h.followUps?.length) {
    L.push('  follow-ups (not failures):');
    for (const f of h.followUps) L.push(`    - ${f.detail}`);
  }
  return L.join('\n');
}
