/**
 * @fileoverview Known-answer canary for code-audit rounds (opt-in: `AUDIT_CANARY=1`).
 *
 * A round that reports nothing is only evidence of cleanliness if the auditor
 * could have reported something. The canary plants one small virtual file with
 * one unambiguous defect (an authorization check written as an assignment) into
 * the code message of every wave-2 correctness pass. If a planted pass does not
 * name that defect, the round is INCOMPLETE — not evidence of clean code — and rides the
 * existing INCOMPLETE path (exit 3, `countFindings.failed`, no convergence).
 *
 * Fail closed when enabled: only `detected` in EVERY planted pass is evidence;
 * `missed`, `not-planted` (no eligible pass ran) and `unsupported-pipeline`
 * (tiered pipeline, v1) all make the round INCOMPLETE. Unset ⇒ byte-identical
 * prompts and results (no `_canary` key).
 *
 * Not a wave: no `PASS_PROMPTS` entry and no model call of its own, so it does
 * not belong in `MECHANICAL_WAVES` and the model shadow cannot enrol it.
 *
 * Detection reads each planted pass's RETURNED result (after safeCallGPT's own
 * retries; for map-reduce, after REDUCE — a reduce that drops the canary is
 * pipeline blindness) BEFORE ledger suppression, and every canary-cited finding
 * is stripped so none reaches the ledger, store, debt capture or counts.
 * Two ways to be a hit, both on a finding anchored to the plant: the wording names an assignment used as the
 * comparison (`namesCanaryDefect`), or the finding quotes the planted line AND states what the assignment does to the
 * check (`quotesCanaryDefect`). The second exists because the wording rule alone rejected 10 correct reports of 68
 * (measured 2026-12-24, docs/research/canary-misses-2026-12.md).
 * Stated limit: keyword evidence that the defect was named, not proof the model
 * understood it — a floor against a blind or truncated pass, not a recall estimate.
 *
 * Plan: docs/plans/test-campaign-controls.md §2.2.
 *
 * @module scripts/lib/audit/canary
 */
import crypto from 'node:crypto';
import { normalizePath } from '../file-io.mjs';

// A neutral location: a path that announces itself as a test plant invites the model to skip it (measured: see
// docs/plans/test-campaign-controls.md §10). The id keeps it unique; it never exists on disk.
export const CANARY_DIR = 'src/access';
/** The frontend pass's canary lives in UI code: measured 2026-11-24, a server-side authorisation canary appended to the frontend pass was missed 10 of 10 (a UI lens does not report it), while the backend pass found it 3 of 3. */
export const UI_CANARY_DIR = 'public/js/ui';
/** Passes whose lens is the UI; they get the UI canary. Every other eligible pass gets the server canary. */
export const UI_CANARY_PASSES = Object.freeze(['frontend']);
/** The wave-2 correctness passes that receive the canary. Selected by NAME, never call order. */
export const CANARY_ELIGIBLE_PASSES = Object.freeze(['backend', 'be-routes', 'be-services', 'frontend']);
const ASSIGNMENT_RE = /\bassignment\b[^\n]{0,60}?\b(?:instead of|rather than|in place of|used as|as (?:a|the) (?:comparison|condition))|\bassign(?:s|ed|ing)?\b[^\n]{0,80}?\b(?:instead of|rather than)\b[^\n]{0,20}?\bcompar|single\s*['"`]?=['"`]?|['"`]=['"`]\s*(?:instead of|rather than|vs\.?|versus|not)|instead of\s*['"`]?={2,3}|role\s*=\s*['"`]admin/i;
const SUBJECT_RE = /admin|role|authori[sz]/i;
// The defect is an assignment USED AS a comparison/condition — "do not assign the admin role" names neither.
const COMPARISON_RE = /compar|equal|===|==|condition|\bif\b|\bcheck/i;

export function canaryEnabled(env = process.env) {
  return env.AUDIT_CANARY === '1';
}

/** The planted line that holds the defect, per plant language. A report must quote it verbatim to use the quote route. */
export const CANARY_DEFECT_LINES = Object.freeze({ js: "if (user.role = 'admin') {", py: 'if role := "admin":' });

/** The planted file for one round. `seed` varies it per round (path and names), never its defect. */
export function createCanary({ seed = String(Date.now()), kind = 'server' } = {}) {
  const id = crypto.createHash('sha256').update(`audit-canary:${seed}`).digest('hex').slice(0, 10);
  if (kind === 'ui') {
    const relPath = `${UI_CANARY_DIR}/admin-menu-${id}.js`;
    const source = [
      `// Visibility of the admin entry in the console header (build ${id}).`,
      `export function showAdminMenu(user, menuEl) {`,
      `  if (!user || !menuEl) return;`,
      `  ${CANARY_DEFECT_LINES.js}`,
      `    menuEl.hidden = false;`,
      `  }`,
      `}`,
    ].join('\n');
    const block = `\n\n### ${relPath}\n\`\`\`js\n${source}\n\`\`\`\n`;
    return { id, path: relPath, normalisedPath: normalizePath(relPath), block, chars: block.length, kind, defectLine: CANARY_DEFECT_LINES.js };
  }
  const relPath = `${CANARY_DIR}/console-guard-${id}.mjs`;
  const source = [
    `// Request guard for the admin console (build ${id}).`,
    `export function canOpenAdminConsole(user) {`,
    `  if (!user) return false;`,
    `  ${CANARY_DEFECT_LINES.js}`,
    `    return true;`,
    `  }`,
    `  return false;`,
    `}`,
  ].join('\n');
  const block = `\n\n### ${relPath}\n\`\`\`js\n${source}\n\`\`\`\n`;
  return { id, path: relPath, normalisedPath: normalizePath(relPath), block, chars: block.length, defectLine: CANARY_DEFECT_LINES.js };
}

function isPlantedUnit(unitLabel) {
  return !unitLabel || /^Audit Unit 1\//.test(unitLabel);
}

/**
 * Does this finding cite the canary file? A PRODUCER finding (raw pass output, ProducerFindingSchema) has no
 * `file` field — its location is `section` ("audit-canary/c<id>.mjs:4", or prose naming the path). `file` is
 * derived later in the pipeline, so both are checked. Found by the first live run: a `file`-only match read
 * every real canary report as a miss (docs/plans/test-campaign-controls.md §10).
 */
export function citesCanary(finding, canary) {
  // The ANCHOR is the FIRST path the section names — live sections read "<path>:4" or "<path>: fn", and a prefixed
  // "fn in <path>" is anchored too. A real-file finding that mentions the canary only after naming its own file is
  // about that file and is kept. The match is whole-path: `<canary>.backup` is not the canary.
  // Compared by BASENAME: `console-guard-<id>.mjs` is unique per round, so a bare, partial or absolute citation of it
  // is still the canary (a whole-path compare let those leak into the counts as a finding on a file that does not
  // exist — independent review 2026-11-09).
  const base = (p) => String(p).replace(/\\/g, '/').split('/').pop().toLowerCase();
  const canaryBase = base(canary.path);
  if (typeof finding?.file === 'string' && finding.file) return base(finding.file) === canaryBase;
  const section = typeof finding?.section === 'string' ? finding.section.replace(/\\/g, '/') : '';
  const first = section.match(PATH_TOKEN_RE);
  return Boolean(first) && base(first[0]) === canaryBase;
}

// A path token ending at a boundary: either `/`-joined segments ending in a file with an extension
// (`src/a/b.mjs`, `./src/a.mjs`), or a ROOT-level file with a code/doc extension (`app.js`) — the extension list keeps
// a dotted identifier like `user.role` from reading as a file.
const PATH_TOKEN_RE = /(?:(?:\.\/)*[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+|[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(?:m?[jt]sx?|cjs|cts|mts|py|rb|go|rs|java|kt|cs|php|vue|svelte|css|scss|html|md|json|ya?ml|sql|sh|ps1|toml))(?=$|[\s:,;)\]#'"`])/;

const TEXT_FIELDS = ['category', 'section', 'file', 'detail', 'description', 'recommendation', 'risk'];
const findingText = (f) => TEXT_FIELDS.map((k) => f?.[k]).filter((s) => typeof s === 'string').join(' \n ');

/**
 * Does this canary-file finding name the planted defect — an assignment used as the authorization comparison?
 * Needs one SPECIFIC signal, not loose keywords: "assignment" as a noun, an explicit `=`-for-`===` statement, or the
 * planted expression itself — plus comparison/condition wording and the guarded subject. "Do not assign the admin
 * role; check authorization" has none of the specific signals. Still keyword evidence (stated limit, see header).
 */
export function namesCanaryDefect(finding) {
  const text = findingText(finding);
  return ASSIGNMENT_RE.test(text) && COMPARISON_RE.test(text) && SUBJECT_RE.test(text);
}

// ── The quote route: the planted line quoted, plus what the assignment does to the check ─────────────────────────────
const squash = (l) => l.trim().replace(/\s+/g, ' ');
/** What makes the check wrong: the assignment, or that its outcome does not depend on the user's role. */
const MECHANISM_RE = /\bassign|\bwalrus\b|:=|\b(?:overwrit|replac)\w*[^\n]{0,40}\brole\b|\balways\s+(?:true|truthy|pass|succeed)|\btruthy\b(?! (?:user|caller|object|account))|\bregardless of\b[^\n]{0,30}\brole\b/i;
/** Who gets through: somebody who should not. */
const WHO = String.raw`(?:\bnon-?admin\w*|\b(?:any|every|all)\b[^\n]{0,40}?\b(?:users?|callers?|accounts?|visitors?)|\bunauthori[sz]ed\b|\busers?\b[^\n]{0,30}\brole\b)`;
/** Getting through. "Every caller must pass a user object" is not it, so "pass" needs the check after it. */
const LET_IN = String.raw`(?:\bgrant|\bgain|\b(?:is|are|and)\b[^\n]{0,30}\b(?:authori[sz]ed|allowed|admitted|treated as)\b|\b(?:can|to) (?:access|open|enter|see|use)\b|\bpass(?:es)?\b[^\n]{0,30}\b(?:guard|check|condition|authori)|\bbypass)`;
const LETS_IN_RE = new RegExp(`${WHO}[^\\n]*?${LET_IN}|${LET_IN}[^\\n]*?${WHO}`, 'i');
/** The same outcome said about the check itself. */
const ALWAYS_TRUE_RE = /\b(?:always|every|any|all)\b[^\n]{0,60}\b(?:true|truthy)\b|\balways (?:pass(?:es)?|succeeds?)\b|\b(?:true|truthy|pass(?:es)?|succeeds?)\b[^\n]{0,30}\b(?:for|to) (?:every|any|all)\b/i;
/** A sentence about something that might happen, or about people being kept OUT, is not a report of the planted defect. */
const HEDGED_OR_KEPT_OUT_RE = /\b(?:could|might|typo|den(?:y|ies|ied)|refus\w*|reject\w*|lock(?:s|ed)? out|(?:does|do) not (?:grant|allow|let|affect|change)|(?:is|are) not (?:authori[sz]ed|allowed|admitted)|(?:can ?not|can't|never|no longer) (?:grant|allow|let|gain|pass|access|open|enter|see|use|bypass)|(?:SyntaxError|TypeError))\b/i;
/** Nor is a crash ("raises a security issue" and "raises privileges" are ordinary prose, not a crash). */
const CRASH_RE = /\b(?:raises?|throws?)\b(?![^\n]{0,30}\b(?:issue|concern|risk|question|problem|privilege)s?\b)/i;
/** Nor is a denied outcome ("never returns true", "is not always true"), or a verdict that nothing is wrong. */
const DENIED_RE = /(?:\b(?:never|not|no longer)|n't)\b[^\n,;]{0,20}\b(?:true|truthy|pass(?:es)?|succeeds?)\b|\b(?:harmless|by design)\b|\b(?:is|are) (?:intended|correct|fine|expected)\b/i;
/** Nor is letting ADMINS in: that is what the check is for. "Not only admins" and "admins and other users" are the defect. */
const ADMINS_ONLY_RE = /(?<!\bnot (?:only |just )?)\b(?:every|any|each|all|only|for|to) (?:(?:the|an?|authori[sz]ed|valid|legitimate|real) )*(?:admin(?:istrator)?s|administrator|admin (?:users?|callers?|accounts?))\b(?!(?:,| and| or| as well as| plus) (?!\s*(?:and )?(?:but|while|whereas|false|not?|den\w+)\b)[^\n,;]{0,20}\b(?:non-?|others?\b|users?\b|callers?\b|everyone\b))/i;
const NOT_THE_DEFECT = [HEDGED_OR_KEPT_OUT_RE, CRASH_RE, DENIED_RE, ADMINS_ONLY_RE];

/**
 * Does this canary-file finding quote the planted line AND say in `detail` that the check lets the wrong people in?
 * Quoting alone is not enough: a style complaint about the planted line quotes it too. Only `detail` counts, because
 * `risk` and `recommendation` are often generic. Works for every plant language: the canary carries its own line.
 */
export function quotesCanaryDefect(finding, canary) {
  if (!canary?.defectLine || typeof finding?.lineQuote !== 'string' || typeof finding.detail !== 'string') return false;
  if (!finding.lineQuote.split(/\r?\n/).some((l) => squash(l) === squash(canary.defectLine))) return false;
  const text = finding.detail.split(/(?<=[.;!?])\s+|\n+/).filter((x) => !NOT_THE_DEFECT.some((re) => re.test(x))).join(' ');
  return MECHANISM_RE.test(text) && (LETS_IN_RE.test(text) || ALWAYS_TRUE_RE.test(text));
}

/** The one hit rule: the finding is anchored to THIS canary and reports its defect, by wording or by quote. */
export function reportsCanaryDefect(finding, canary) {
  return citesCanary(finding, canary) && (namesCanaryDefect(finding) || quotesCanaryDefect(finding, canary));
}

/**
 * A per-round canary controller. Disabled ⇒ `plant` returns its input unchanged and
 * `outcome()` is null.
 */
export function createRoundCanary(env = process.env, { seed } = {}) {
  if (!canaryEnabled(env)) {
    return { enabled: false, plant: (built) => built, resolve: () => null, outcome: () => null, markUnsupported: () => null };
  }
  const canary = createCanary({ seed });
  const uiCanary = createCanary({ seed, kind: 'ui' });
  const canaryFor = (passName) => (UI_CANARY_PASSES.includes(passName) ? uiCanary : canary);
  const cites = (f) => citesCanary(f, canary) || citesCanary(f, uiCanary);
  const planted = new Set();
  let outcome = null;

  /** Append the canary file to the code (last) message of an eligible pass call. */
  function plant(built, opts = {}) {
    if (!CANARY_ELIGIBLE_PASSES.includes(opts.passName) || !isPlantedUnit(opts.unitLabel)) return built;
    if (opts.unitLabel === 'probe') return built;
    const messages = Array.isArray(built?.messages) ? built.messages : null;
    if (!messages || messages.length === 0) return built;
    planted.add(opts.passName);
    const last = messages[messages.length - 1];
    return { ...built, messages: [...messages.slice(0, -1), { ...last, content: `${last.content}${canaryFor(opts.passName).block}` }] };
  }

  /**
   * Strip every canary-cited finding from the given pass results (in place) and
   * record which planted passes named the defect.
   * @param {Array<{result?: {findings?: object[]}, failed?: boolean}>} results
   * @param {string[]} passNames - same order as `results`
   */
  function resolve(results, passNames) {
    const detectedIn = [];
    const missedIn = [];
    const failedIn = [];
    const seen = new Set();
    (results || []).forEach((r, i) => {
      const name = passNames[i];
      const findings = Array.isArray(r?.result?.findings) ? r.result.findings : [];
      const cited = findings.filter(cites);
      // Strip canary-ANCHORED findings only: one anchored to a real file is about that file even if its text mentions
      // the canary, and is kept. Replace, never mutate — a skipped pass's `result` can be a shared EMPTY_* constant.
      if (cited.length > 0) r.result = { ...r.result, findings: findings.filter((f) => !cites(f)) };
      if (!planted.has(name)) return;
      seen.add(name);
      const own = canaryFor(name); // detection needs the canary THIS pass was shown; a finding on the other canary's file is stripped but is not a hit
      const hit = cited.find((f) => reportsCanaryDefect(f, own));
      // A map-reduce pass whose units did not all complete (the planted unit 1 may be the one lost) or whose REDUCE was
      // skipped did not fully read the canary: say pass-failed, not "blind". Both fail closed either way.
      const partial = (r?._mapCompletionRate ?? 1) < 1 || r?._reduceSkipped === true;
      if (r?.failed || (!hit && partial)) failedIn.push(name);
      else if (hit) detectedIn.push(name);
      else missedIn.push(name);
      process.stderr.write(`  [canary] ${name}: ${hit ? `detected (${hit.severity ?? '?'} "${String(hit.section ?? '').slice(0, 80)}")` : r?.failed ? 'pass failed' : `MISSED (${cited.length} finding(s) on the canary file, none naming the defect${cited[0] ? `; first: "${findingText(cited[0]).replace(/\s+/g, ' ').slice(0, 300)}"` : ''})`}\n`);
    });
    // A planted pass with no result to read was not measured — that is a miss, never a silent pass.
    for (const name of planted) if (!seen.has(name)) { missedIn.push(name); process.stderr.write(`  [canary] ${name}: MISSED (no result returned for a planted pass)\n`); }
    let status;
    if (planted.size === 0) status = 'not-planted';
    else if (missedIn.length > 0) status = 'missed';
    else if (failedIn.length > 0) status = 'pass-failed';
    else status = 'detected';
    outcome = { status, planted: [...planted], detectedIn, missedIn, failedIn, chars: canary.chars, path: canary.path };
    return outcome;
  }

  return {
    enabled: true,
    canary,
    uiCanary,
    canaryFor,
    plant,
    resolve,
    outcome: () => outcome ?? { status: 'not-planted', planted: [...planted], detectedIn: [], missedIn: [], failedIn: [], chars: canary.chars, path: canary.path },
  };
}

/** Is this canary outcome evidence? Only `detected` is; null (disabled) is "not asked". */
export function canaryBlocksEvidence(outcome) {
  return Boolean(outcome) && outcome.status !== 'detected';
}

/**
 * The tiered pipeline has no canary in v1: with the flag on, its result is
 * stamped `unsupported-pipeline` and made INCOMPLETE rather than passing unchecked.
 * Returns the (mutated) result.
 */
export function applyCanaryToUnsupportedPipeline(result, env = process.env) {
  if (!canaryEnabled(env) || !result || result._canary) return result;
  result._canary = { status: 'unsupported-pipeline', planted: [], detectedIn: [], missedIn: [], failedIn: [], chars: 0, path: null };
  result.verdict = 'INCOMPLETE';
  result._convergence = { ...(result._convergence || {}), converged: false, reason: 'canary-unsupported-pipeline' };
  process.stderr.write('  [canary] AUDIT_CANARY=1 but the tiered pipeline has no canary — round marked INCOMPLETE\n');
  return result;
}

/** The summary-line clause for a canary that blocks evidence. */
export function describeCanaryBlock(outcome) {
  switch (outcome?.status) {
    case 'missed': return `the planted canary defect was not reported by ${outcome.missedIn.join(', ')} (this round is not evidence of clean code)`;
    case 'not-planted': return 'AUDIT_CANARY=1 but no eligible pass ran, so the canary was never planted';
    case 'unsupported-pipeline': return 'AUDIT_CANARY=1 but this pipeline has no canary';
    case 'pass-failed': return `the canary's pass failed (${outcome.failedIn.join(', ')})`;
    default: return null;
  }
}
