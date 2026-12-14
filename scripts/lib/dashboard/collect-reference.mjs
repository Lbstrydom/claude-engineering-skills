/**
 * @fileoverview Reference-data collector for the dashboard. Gathers skills,
 * plans, the architecture-map domains, and the skill-chain flow into one
 * object plus a per-source status map (docs/plans/local-dashboard.md §2.5).
 *
 * Every source is classified `ok` / `missing-optional` / `invalid` /
 * `unexpected-error` — expected absence and corruption are never conflated.
 *
 * @module scripts/lib/dashboard/collect-reference
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha } from '../cli-io.mjs';
import { loadAllSkills } from '../skills-index.mjs';
import { collectCli } from './collect-cli.mjs';
import { collectNav } from './collect-nav.mjs';
import { collectCampaigns } from './collect-campaigns.mjs';
import { collectVisual } from './collect-visual.mjs';
import { collectHome, homeContentProjection } from './collect-home.mjs';
import { FlowManifestSchema } from './schema.mjs';
import {
  OBSERVED_FILE,
  ObservedDepsSchema,
  computeDomainMapDigest,
  mergeDomainDeps,
  flattenMergedDeps,
} from '../observed-deps.mjs';
import { loadDomainRules } from '../symbol-index/domain-tagger.mjs';
import { collectPurposes } from './collect-purposes.mjs';
import { parsePlanStatus } from '../plan-status.mjs';

const FLOWS_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'flows.json');

/** `*-audit-summary*.md` and the like are NOT plans. */
const AUDIT_SUMMARY_RE = /-audit-summary/i;
/** The FIRST H1 heading in a document (`# …`, not `##`). */
const FIRST_H1_RE = /^#\s+(.+)$/m;
/** Plan identity: that first H1 must itself be `Plan: …`. */
const PLAN_TITLE_RE = /^Plan:\s*(.+)$/;

/**
 * Discover plan documents and bucket them by **`Status:`**, not by directory.
 *
 * Two assumptions this used to make were both refuted by the corpus and by the
 * reference-integrity consolidation (docs/plans/reference-integrity-gate.md):
 *
 * 1. **Directory ⇒ status.** `docs/plans/` meant active and `docs/completed/`
 *    meant completed. Cluster B consolidated every archived plan back into
 *    `docs/plans/` and Cluster C deleted the archiver — plans no longer move, so
 *    a directory says nothing about status. Every plan would now render as
 *    "Active". Bucketing now reads the `Status:` line via `parsePlanStatus`, the
 *    single source of truth (terminal `Complete`/`Superseded` → completed;
 *    active `Draft`/`Approved`/`In Progress` → active).
 * 2. **A plan has a `# Plan:` H1.** Measured across the real corpus, 8 plans
 *    carry a free-form H1 (`# allowTiered — …`, `# Mega-Plan: …`, `# Proposal: …`,
 *    `# Plan —` with an em-dash) and were silently missing from the dashboard.
 *    Inclusion now uses the documented rule instead — `check-docs-placement.mjs`:
 *    *"docs/plans/ — a unit of work with a Status: line"* — so a doc with no
 *    `Status:` is not a plan, and nothing else is required of its shape.
 *
 * Both directories are still scanned so a consumer or legacy checkout that still
 * has `docs/completed/` keeps working; only the BUCKETING changed.
 * Exclusion: `*-audit-summary*.md` (their `Status:` is a free-text convergence
 * sentence by design — see docs/README.md).
 *
 * @param {string} [root] repo root
 * @returns {{active: object[], completed: object[], anyMalformed: boolean, readErrors: string[]}}
 */
export function discoverPlans(root = process.cwd()) {
  const scanDirs = ['docs/plans', 'docs/completed'];
  const out = { active: [], completed: [], anyMalformed: false, readErrors: [] };

  for (const rel of scanDirs) {
    const dir = path.join(root, rel);
    let entries;
    try { entries = fs.readdirSync(dir); }
    catch (err) {
      // ENOENT = the bucket dir is simply absent (expected). Any other
      // fault (EACCES, …) is a real read error — record it, do not
      // silently lose a whole plan group.
      if (err.code !== 'ENOENT') out.readErrors.push(`${rel}: ${err.code || err.message}`);
      continue;
    }
    for (const name of entries) {
      const raw = readPlanFile(dir, rel, name, out.readErrors);
      const plan = raw === null ? null : toPlanRecord(rel, name, raw);
      if (!plan) continue;
      if (plan.record.malformed) out.anyMalformed = true;
      out[plan.bucket].push(plan.record);
    }
  }
  out.active.sort(byDateDesc);
  out.completed.sort(byDateDesc);
  return out;
}

/** One plan file's text (EOLs folded), or null when it is not a candidate or cannot be read (recorded unless it vanished). */
function readPlanFile(dir, rel, name, readErrors) {
  if (!name.endsWith('.md') || AUDIT_SUMMARY_RE.test(name)) return null;
  try { return fs.readFileSync(path.join(dir, name), 'utf-8').replace(/\r\n/g, '\n'); }
  catch (err) {
    // ENOENT here = a file vanished between readdir and read (race) —
    // skip it. Any other fault is surfaced rather than swallowed.
    if (err.code !== 'ENOENT') readErrors.push(`${rel}/${name}: ${err.code || err.message}`);
    return null;
  }
}

/** The dashboard record for one plan document and the bucket it belongs in, or null when it is not a plan. */
function toPlanRecord(rel, name, raw) {
  // Metadata is front-matter — only the header (before the first H2)
  // is scanned, so a `Date:`-shaped line in the plan body is not
  // mistaken for metadata.
  const header = raw.split(/\n##\s/)[0];
  const dateM = header.match(/^-?\s*\*\*?Date\*\*?:\s*(.+)$/m) || header.match(/^Date:\s*(.+)$/m);

  const firstH1 = raw.match(FIRST_H1_RE);
  const h1Text = firstH1 ? firstH1[1].trim() : null;
  const planH1 = h1Text ? h1Text.match(PLAN_TITLE_RE) : null;
  const parsed = parsePlanStatus(raw);

  // Inclusion is the UNION of the two signals, deliberately:
  //   • a `Status:` line — the documented rule ("docs/plans/ — a unit of work
  //     with a Status: line"), which recovers the real plans whose H1 is
  //     free-form; OR
  //   • a `# Plan:` H1 — so a plan that is MISSING its metadata still shows
  //     up (flagged `malformed`) instead of silently vanishing. Hiding a
  //     half-written plan is the silent-skip failure this dashboard exists to
  //     avoid; surfacing it is what gets it fixed.
  // Neither signal ⇒ genuinely not a plan.
  //
  // `parsed.raw` (not a local regex) is the ONLY status reader here. An
  // earlier revision kept a second, looser `statusM` pattern for display
  // while bucketing on `parsed` — so a plan whose Status line the two
  // disagreed about rendered under "Active" with the text "Complete".
  // One contract, one parser.
  const hasStatusLine = parsed.raw != null;
  if (!hasStatusLine && !planH1) return null;

  // Bucket by STATUS, never by directory. An unrecognized/absent status
  // sorts to `active` deliberately — it is work needing attention, and
  // hiding it under "completed" would bury it.
  const bucket = parsed.ok && parsed.kind === 'terminal' ? 'completed' : 'active';

  // Title: prefer the `# Plan: X` form, else the raw first H1, else the
  // filename — free-form H1s are real and must not cost a plan its title.
  const planTitle = planH1 ? planH1[1].trim() : (h1Text ?? name.replace(/\.md$/, ''));

  const date = dateM ? dateM[1].trim() : null;
  // A plan is malformed if Date is missing/unparseable OR its Status does
  // not conform to the closed vocabulary (the same call `plans:status` gates
  // on) — so the dashboard and the lint agree on what "malformed" means.
  const dateParseable = date != null && !Number.isNaN(Date.parse(date));
  const malformed = !dateM || !parsed.ok || !dateParseable;
  return {
    bucket,
    record: {
      title: planTitle,
      path: `${rel}/${name}`,
      status: parsed.raw ?? null,
      // Non-null ONLY when the Status line is duplicated, so a surface can name
      // the conflicting values instead of showing a bare "malformed" badge the
      // operator has to open the file to interpret. `null` on every healthy
      // plan (the key is always present), so a renderer checks for null.
      statusConflict: parsed.rawStatusValues ?? null,
      date,
      malformed,
      // Full body for inline render in the dashboard's Plans tab.
      // Lets us bypass VS Code's flaky Mermaid preview entirely —
      // the dashboard loads mermaid via CDN and renders cleanly.
      body: raw,
    },
  };
}

// Sort by parsed timestamp (newest first), NOT by raw date string.
// String sort of mixed formats ("2026-05-22" vs "May 22, 2026") breaks
// chronological order. Unparseable dates sink to the bottom; path used
// as the tiebreaker for stable ordering across equivalent timestamps.
//
// Use comparison operators rather than subtraction — `tsOf` returns
// -Infinity for unparseable dates, and `-Infinity - (-Infinity)` is
// NaN, which would violate the Array.sort comparator contract when
// two unparseable plans collide (Gemini-R1-G1).
const tsOf = (s) => {
  const t = Date.parse(String(s || ''));
  return Number.isNaN(t) ? -Infinity : t;
};
const byDateDesc = (a, b) => {
  const tA = tsOf(a.date);
  const tB = tsOf(b.date);
  if (tA !== tB) return tB > tA ? 1 : -1;
  return a.path.localeCompare(b.path);
};

/**
 * Read the observed-deps envelope from `.audit-loop/domain-deps-observed.json`.
 * Validates via Zod and freshness-gates against the current domain-map rules.
 * Plan: docs/plans/observed-domain-deps.md §6.
 *
 * @param {string} root
 * @returns {{envelope: object|null, rejectedReason: string|null}}
 *   rejectedReason values: 'absent' | 'unreadable' | 'malformed' | 'schema-invalid'
 *   | 'stale-rules' | null
 *
 * `unreadable` and `malformed` are DISTINCT and must stay so: the first is an
 * I/O fault on the read (permissions, EISDIR, a bad mount) and the operator
 * fixes the filesystem; the second is a file that read back fine and whose
 * CONTENT is corrupt, and the operator re-runs `npm run arch:render`. Both were
 * reported as `unreadable` until 2026-08-13, which named neither remedy. The
 * sibling readers in this module (`collectFlows`, `collectArchitecture`) and
 * `scripts/lib/nav/envelope.mjs` already drew the same line.
 */
function readObservedEnvelope(root) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(root, OBSERVED_FILE), 'utf-8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      process.stderr.write(`  [dashboard] ${OBSERVED_FILE}: unreadable — ${err.message}; falling back to manual allowedDeps\n`);
      return { envelope: null, rejectedReason: 'unreadable' };
    }
    return { envelope: null, rejectedReason: 'absent' };
  }
  let parsed;
  try {
    parsed = ObservedDepsSchema.safeParse(JSON.parse(raw));
  } catch (err) {
    process.stderr.write(`  [dashboard] ${OBSERVED_FILE}: JSON parse failed — ${err.message}; falling back to manual allowedDeps\n`);
    return { envelope: null, rejectedReason: 'malformed' };
  }
  if (!parsed.success) {
    process.stderr.write(`  [dashboard] ${OBSERVED_FILE}: schema validation failed — ${parsed.error.issues[0]?.message || 'invalid'}; falling back to manual allowedDeps\n`);
    return { envelope: null, rejectedReason: 'schema-invalid' };
  }
  const rules = loadDomainRules(root);
  const currentDigest = computeDomainMapDigest(rules);
  if (parsed.data.domainMapDigest !== currentDigest) {
    process.stderr.write(`  [dashboard] ${OBSERVED_FILE}: stale (rule digest mismatch — observed=${parsed.data.domainMapDigest.slice(0, 8)} current=${currentDigest.slice(0, 8)}); run npm run arch:render to refresh. Falling back to manual allowedDeps\n`);
    // Carry the rejected envelope's age: "stale since <date>" names how far behind it is.
    return { envelope: null, rejectedReason: 'stale-rules', generatedAt: parsed.data.generatedAt ?? null };
  }
  return { envelope: parsed.data, rejectedReason: null };
}

/**
 * Read the manual `allowedDeps` (intent layer) from `.audit-loop/domain-map.json`.
 *
 * Distinguishes "no file" (ENOENT — common, silent return) from "file
 * present but unparseable" (logged, returns {}) per R1-H2/R1-M11. We
 * intentionally do NOT Zod-schema the manual file: it's hand-edited and
 * may carry adjacent fields the loader has no opinion on; the spec is
 * "allowedDeps is `{string: string[]}` if present, else nothing".
 *
 * @param {string} root
 * @returns {Object<string, string[]>}
 */
function readManualAllowedDeps(root) {
  const filePath = path.join(root, '.audit-loop', 'domain-map.json');
  let rawText;
  try {
    rawText = fs.readFileSync(filePath, 'utf-8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      process.stderr.write(`  [dashboard] ${filePath}: unreadable — ${err.message}; manual allowedDeps treated as empty\n`);
    }
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    process.stderr.write(`  [dashboard] ${filePath}: JSON parse failed — ${err.message}; manual allowedDeps treated as empty\n`);
    return {};
  }
  const deps = parsed?.allowedDeps;
  if (deps == null) return {};
  if (typeof deps !== 'object' || Array.isArray(deps)) {
    process.stderr.write(`  [dashboard] ${filePath}: allowedDeps is not an object; manual layer treated as empty\n`);
    return {};
  }
  return deps;
}

/**
 * Read both layers (observed evidence + manual intent) and merge into the
 * shape the dashboard renderer needs. Exported for testing (Group E).
 *
 * @param {string} root
 * @returns {{
 *   deps: Object<string, string[]>,
 *   mergedDeps: Object<string, Array<{to: string, source: string}>>,
 *   depsSource: {
 *     observedAvailable: boolean,
 *     observedRejectedReason: string|null,
 *     observedRefreshId: string|null,
 *     observedGeneratedAt: string|null,
 *     manualKeyCount: number,
 *     edgeCounts: {observed: number, manual: number, both: number},
 *   },
 * }}
 */
export function readDomainDeps(root) {
  const { envelope, rejectedReason, generatedAt: rejectedGeneratedAt = null } = readObservedEnvelope(root);
  const manual = readManualAllowedDeps(root);
  const observed = envelope?.deps || {};
  const merged = mergeDomainDeps(observed, manual);
  const flat = flattenMergedDeps(merged);

  const edgeCounts = { observed: 0, manual: 0, both: 0 };
  for (const list of Object.values(merged)) {
    for (const e of list) edgeCounts[e.source]++;
  }
  const depsSource = {
    observedAvailable: !!envelope,
    observedRejectedReason: rejectedReason,
    observedRefreshId: envelope?.refreshId || null,
    observedGeneratedAt: envelope?.generatedAt || rejectedGeneratedAt || null,
    manualKeyCount: Object.keys(manual).length,
    edgeCounts,
    // An envelope with no `coverage` block predates the feature — `unknown`,
    // never `verified`. Absence of a measurement is not evidence of a clean
    // one, and this is the single place that default is applied for the UI.
    coverage: envelope
      ? (envelope.coverage ?? { verdict: { status: 'unknown', reason: 'not_measured' } })
      : null,
  };
  return { deps: flat, mergedDeps: merged, depsSource };
}

/**
 * Read the committed requirements ledger (`.requirements/ledger.json`) for the
 * Purpose tab. Mirrors `collect-telemetry.mjs::collectRequirements`'s plain
 * file read. Returns the requirements array AND whether the file was present
 * (the renderer distinguishes "ledger absent" from "purpose has no invariants"
 * via `ledgerPresent` — docs/plans/dashboard-purpose-view.md Gemini2-M).
 *
 * @param {string} root
 * @returns {{requirements: object[], ledgerPresent: boolean, note: string|null}}
 */
function readRequirementsLedger(root) {
  let raw;
  try {
    raw = fs.readFileSync(path.join(root, '.requirements', 'ledger.json'), 'utf-8');
  } catch (err) {
    if (err.code !== 'ENOENT') {
      return { requirements: [], ledgerPresent: false, note: `requirements ledger unreadable: ${err.message}` };
    }
    return { requirements: [], ledgerPresent: false, note: null };
  }
  try {
    const ledger = JSON.parse(raw);
    const reqs = Array.isArray(ledger.requirements) ? ledger.requirements : [];
    return { requirements: reqs, ledgerPresent: true, note: null };
  } catch (err) {
    // Present but malformed — treat as empty so the join still runs, but flag it.
    return { requirements: [], ledgerPresent: true, note: `requirements ledger malformed: ${err.message}` };
  }
}

/**
 * The domain ROSTER: every domain the committed `.audit-loop/domain-map.json`
 * declares (rule targets ∪ `codelessDomains`). This is the current answer to
 * "which domains exist"; `docs/architecture-map.md` is a gitignored snapshot
 * rendered from the store and can be weeks old (persona-test 2026-10-06: the tab
 * showed 33 domains while the map declared 37, `fleet` among the missing).
 *
 * @param {string} root
 * @returns {{names: string[], codeless: Set<string>}|null} null when no map / no rules
 */
export function readDomainRoster(root) {
  const rules = loadDomainRules(root);
  if (!rules.length) return null;
  let codeless = [];
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, '.audit-loop', 'domain-map.json'), 'utf-8'));
    if (Array.isArray(raw?.codelessDomains)) codeless = raw.codelessDomains.filter((d) => typeof d === 'string');
  } catch { /* loadDomainRules already reported an unreadable map; rules alone still name the roster */ }
  const names = [...new Set([...rules.map((r) => r.domain), ...codeless])].sort();
  return { names, codeless: new Set(codeless) };
}

/**
 * The domains the Architecture tab draws: the committed roster, joined with the
 * snapshot's symbol counts and summaries where the snapshot has them. A roster
 * domain the snapshot lacks is drawn with `rendered: false` and an UNKNOWN symbol
 * count (never 0 — nothing was measured); a snapshot domain the roster no longer
 * declares is dropped and reported as retired. No roster → the snapshot alone,
 * as before.
 *
 * @param {string} root
 * @returns {{domains: object[], mapPath: string|null, status: object, snapshot: object}}
 */
export function collectArchitecture(root) {
  const snap = collectArchitectureSnapshot(root);
  const roster = readDomainRoster(root);
  const snapshot = {
    generatedAt: snap.generatedAt ?? null,
    commit: snap.commit ?? null,
    domainCount: snap.domains.length,
    missing: [],
    retired: [],
    rosterSource: roster ? '.audit-loop/domain-map.json' : null,
  };
  if (!roster) return { domains: snap.domains.map((d) => ({ ...d, rendered: true, codeless: false })), mapPath: snap.mapPath, status: snap.status, snapshot };
  const byName = new Map(snap.domains.map((d) => [d.name, d]));
  const domains = roster.names.map((name) => {
    const s = byName.get(name);
    if (s) return { ...s, rendered: true, codeless: roster.codeless.has(name) };
    const codeless = roster.codeless.has(name);
    if (!codeless) snapshot.missing.push(name);
    return {
      name, anchor: name, symbolCount: null, rendered: false, codeless,
      summary: codeless
        ? 'Code-less by design (markdown / SQL / SKILL.md only) — no symbols to index.'
        : 'Not in the rendered architecture snapshot yet — symbol count and summary unknown.',
    };
  });
  const rosterSet = new Set(roster.names);
  snapshot.retired = snap.domains.map((d) => d.name).filter((n) => !rosterSet.has(n)).sort();
  // The roster answers the tab's question, so an absent/broken snapshot is a
  // detail, not a failed source — but an I/O fault on it stays visible.
  const status = snap.status.status === 'unexpected-error'
    ? snap.status
    : { status: 'ok', detail: snap.status.status === 'ok' ? '' : snap.status.detail };
  return { domains, mapPath: snap.mapPath, status, snapshot };
}

/**
 * Parse ONLY the stable `## Contents` block of `docs/architecture-map.md`
 * — domain name + symbol count + the per-domain `>` summary blurb, plus the
 * `Generated:` header line. Mermaid blocks and symbol tables are deliberately
 * NOT scraped (Gemini-G2): a Contents-parse failure degrades to
 * `missing-optional`, never `invalid`.
 *
 * @param {string} root
 * @returns {{domains: object[], mapPath: string|null, status: object, generatedAt?: string|null, commit?: string|null}}
 */
export function collectArchitectureSnapshot(root) {
  const rel = 'docs/architecture-map.md';
  const file = path.join(root, rel);
  let raw;
  try { raw = fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n'); }
  catch (err) {
    // ENOENT = the optional file is simply absent. Any OTHER read fault
    // (EACCES, EISDIR, …) is a real I/O failure, not "missing-optional".
    if (err.code === 'ENOENT') {
      return { domains: [], mapPath: null, status: { status: 'missing-optional', detail: `${rel} not found — run npm run arch:render` } };
    }
    return { domains: [], mapPath: rel, status: { status: 'unexpected-error', detail: `${rel} unreadable: ${err.message}` } };
  }
  try {
    // The Contents block runs from the `## Contents` heading to the next
    // `## ` heading, a `---` rule, or end-of-string. NO `/m` flag — under
    // `/m` the `$` alternative matches every line-end and the non-greedy
    // capture would stop after the first list line (only 1 domain).
    const gen = raw.match(/^- Generated:\s*(\S+)(?:\s+commit:\s*([0-9a-f]{7,40}))?/m);
    const generatedAt = gen ? gen[1] : null;
    const commit = gen?.[2] ?? null;
    const contents = raw.match(/\n## Contents\n([\s\S]*?)(?:\n## |\n---|$)/);
    if (!contents) {
      return { domains: [], mapPath: rel, generatedAt, commit, status: { status: 'missing-optional', detail: 'no ## Contents block — see the raw map' } };
    }
    const domains = [];
    const lineRe = /^- \[([^\]]+)\]\(#([^)]+)\)(?:\s*[—-]\s*(\d+)\s*symbols)?/gm;
    let m;
    while ((m = lineRe.exec(contents[1])) !== null) {
      const name = m[1];
      // Per-domain summary: the `>` blockquote right after `## <name>`.
      const secRe = new RegExp(`^## ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n+> ([^\\n]+)`, 'm');
      const sm = raw.match(secRe);
      domains.push({
        name,
        anchor: m[2],
        symbolCount: m[3] ? Number(m[3]) : null,
        summary: sm ? sm[1].trim() : '',
      });
    }
    return { domains, mapPath: rel, generatedAt, commit, status: { status: 'ok', detail: '' } };
  } catch (err) {
    return { domains: [], mapPath: rel, status: { status: 'missing-optional', detail: `architecture-map parse failed: ${err.message}` } };
  }
}

/**
 * Load + validate the committed flow manifest. Shape + structural
 * invariants (unique node ids, edge endpoints resolve) are enforced by
 * `FlowManifestSchema`. Skill references are cross-validated against the
 * live skill set — but ONLY when that set is trustworthy: if the skills
 * source itself failed, the cross-check is skipped (it would otherwise
 * report a misleading second failure — every node would look "unknown").
 *
 * @param {Set<string>} skillNames
 * @param {boolean} skillsOk — whether the skills source collected cleanly
 */
function collectFlows(skillNames, skillsOk) {
  let raw;
  try { raw = fs.readFileSync(FLOWS_PATH, 'utf-8'); }
  catch (err) {
    // ENOENT = manifest absent; any other read fault is a real I/O error.
    if (err.code === 'ENOENT') {
      return { flows: null, status: { status: 'missing-optional', detail: 'flows.json not found' } };
    }
    return { flows: null, status: { status: 'unexpected-error', detail: `flows.json unreadable: ${err.message}` } };
  }
  let parsed;
  try { parsed = FlowManifestSchema.parse(JSON.parse(raw)); }
  catch (err) {
    return { flows: null, status: { status: 'invalid', detail: `flows.json malformed: ${err.message}` } };
  }
  // Skill cross-validation is meaningful only when the skill set is real.
  if (!skillsOk) {
    return {
      flows: parsed,
      status: { status: 'missing-optional', detail: 'skills source failed — flow skill references not cross-checked' },
    };
  }
  const badSkill = parsed.nodes.find((n) => !skillNames.has(n.skill));
  if (badSkill) {
    return { flows: null, status: { status: 'invalid', detail: `flow node "${badSkill.id}" references unknown skill "${badSkill.skill}"` } };
  }
  return { flows: parsed, status: { status: 'ok', detail: '' } };
}

/**
 * The reference page's content hash: everything but provenance. `home` is folded in
 * THROUGH `projectHome` (default `homeContentProjection`), which strips only
 * collection-time provenance (asOf / builtAt / durations) and keeps every measurement,
 * state and decision — so two builds of identical content hash identically while a
 * changed queue count does not (REQ-persistence-c1ec5078; plan §2 'Content hash').
 * `projectHome` is a parameter only so a test can substitute a mutant projection.
 *
 * @param {object} content - skills, plans, architecture, flows, cli, sources, purposes, navAudit, visualAudit, home
 * @param {(home: unknown) => unknown} [projectHome]
 * @returns {string}
 */
export function referenceSourceHash({ home, ...rest }, projectHome = homeContentProjection) {
  return sha(JSON.stringify({ ...rest, home: projectHome(home ?? null) }), 8);
}

/**
 * Collect the full reference-data object.
 * @param {{git?: {baseSha: string, dirty: boolean}, collectHome?: typeof collectHome}} [opts] - `collectHome` is a test seam: a suite that is not about Home passes a stub so it never reads the store or spawns workers
 * @returns {Promise<object>} a ReferenceData object (validate via schema before render)
 */
export async function collectReference(opts = {}) {
  const root = process.cwd();
  const git = opts.git || { baseSha: 'unknown', dirty: false };
  const sources = {};

  // Skills
  let skills = [];
  try {
    // Thread the root like every sibling collector below (discoverPlans,
    // collectArchitecture, collectCli, collectNav) — this was the lone
    // implicit-cwd call. Arg is a skills DIRECTORY, not a repo root.
    skills = loadAllSkills(path.join(root, 'skills')).map((s) => ({
      name: s.name, oneLiner: s.oneLiner, triggers: s.triggers,
      usage: s.usage, disableModelInvocation: s.disableModelInvocation, path: s.path,
    }));
    sources.skills = { status: skills.length ? 'ok' : 'missing-optional', detail: skills.length ? '' : 'no skills found' };
  } catch (err) {
    sources.skills = { status: 'unexpected-error', detail: `loadAllSkills failed: ${err.message}` };
  }

  // Plans — discovery succeeding is `ok`; an individual plan with a loose
  // metadata header is flagged per-row (`malformed`) and rendered minimally,
  // but does NOT degrade the build (a months-old archived plan's header
  // variance is cosmetic, not a source failure). Only a thrown discovery
  // error is `unexpected-error`.
  let plans = { active: [], completed: [] };
  try {
    const d = discoverPlans(root);
    plans = { active: d.active, completed: d.completed };
    if (d.readErrors.length) {
      // A real I/O fault reading a plan dir/file — not the same as a loose
      // header. Surface it as a degrading error.
      sources.plans = { status: 'unexpected-error', detail: `plan read error(s): ${d.readErrors.join('; ')}` };
    } else {
      sources.plans = { status: 'ok', detail: d.anyMalformed ? 'some plans have a loose metadata header (shown as minimal rows)' : '' };
    }
  } catch (err) {
    sources.plans = { status: 'unexpected-error', detail: `plan discovery failed: ${err.message}` };
  }

  // Architecture
  const arch = collectArchitecture(root);
  sources.architecture = arch.status;

  // Flows — skill cross-validation is gated on the skills source being ok.
  const flowRes = collectFlows(new Set(skills.map((s) => s.name)), sources.skills.status === 'ok');
  sources.flows = flowRes.status;

  // CLI catalog — never fatal; cli source-status carries uncatalogued count.
  let cli = [];
  try {
    const cliRes = collectCli(root);
    cli = cliRes.entries;
    sources.cli = cliRes.status;
  } catch (err) {
    sources.cli = { status: 'unexpected-error', detail: `collectCli failed: ${err.message}` };
  }

  // Nav-audit section (REGISTRY.reference) — Per-Persona Reachability Scorecard
  // + Nav Drift. Degrades to an empty panel with a logged cause (cloud-off /
  // not-yet-run), mirroring collectArchitecture's status contract.
  let navAudit = { scorecard: [], drift: [], status: { status: 'missing-optional', detail: '' } };
  try {
    navAudit = (await collectNav(root)).navAudit;
  } catch (err) {
    navAudit = { scorecard: [], drift: [], status: { status: 'unexpected-error', detail: `collectNav failed: ${err.message}` } };
  }
  sources.navAudit = navAudit.status;

  // Visual-audit section (REGISTRY.reference) — Contracted-Surface Scorecard +
  // Visual Findings. Same degradation contract as collectNav.
  let visualAudit = { scorecard: [], findings: [], diagnostics: [], status: { status: 'missing-optional', detail: '' } };
  try {
    visualAudit = collectVisual(root).visualAudit;
  } catch (err) {
    visualAudit = { scorecard: [], findings: [], diagnostics: [], status: { status: 'unexpected-error', detail: `collectVisual failed: ${err.message}` } };
  }
  sources.visualAudit = visualAudit.status;

  // Campaigns. Same degradation contract as collectNav/collectVisual — an
  // unexpected throw becomes a VISIBLE unexpected-error, never a silent empty
  // pane, because "no campaigns declared" and "we could not read them" license
  // different actions.
  let campaigns = { campaigns: [], degraded: false, degradedReason: null, declaredIds: [], status: { status: 'missing-optional', detail: '' } };
  try {
    campaigns = (await collectCampaigns(root)).campaigns;
  } catch (err) {
    campaigns = { campaigns: [], degraded: false, degradedReason: null, declaredIds: [], status: { status: 'unexpected-error', detail: `collectCampaigns failed: ${err.message}` } };
  }
  sources.campaigns = campaigns.status;

  // Purpose tab — join curated taxonomy + flows + architecture domains +
  // requirements ledger. Deterministic; sources.purposes mirrors its status.
  const ledger = readRequirementsLedger(root);
  const purposesFull = collectPurposes(root, {
    // Only the domains the snapshot MEASURED: the Purpose tab's "mapped but no
    // architecture" hygiene asks the snapshot, and would go vacuous if handed the
    // roster (every declared domain would trivially be "in the architecture").
    architectureDomains: arch.domains.filter((d) => d.rendered !== false),
    flows: flowRes.flows,
    rules: loadDomainRules(root),
    requirements: ledger.requirements,
    ledgerPresent: ledger.ledgerPresent,
  });
  // Relocate the inverse edge onto the architecture slice (the Architecture
  // section's slicer can only reach `d.architecture`) — v2 Part 2. `purposes`
  // keeps nodes/coverage/hygiene.
  const { domainPurposeIndex, ...purposes } = purposesFull;
  sources.purposes = {
    status: purposes.status,
    detail: ledger.note ? `${purposes.detail}${purposes.detail ? '; ' : ''}${ledger.note}` : purposes.detail,
  };

  // Home — its own try/catch like every sibling: a throw is a VISIBLE unexpected-error with
  // no `home` payload (the section says so), never a silently empty tab. collectHome itself
  // isolates each card, so this guards only the composer.
  let home = null;
  try {
    const res = await (opts.collectHome ?? collectHome)(root, { plans, skills, sourceStatus: { plans: sources.plans, skills: sources.skills } });
    home = res.home;
    sources.home = res.sources.home;
  } catch (err) {
    sources.home = { status: 'unexpected-error', detail: `collectHome failed: ${String(err?.message ?? err).split('\n')[0]}` };
  }

  const data = {
    kind: 'reference',
    provenance: { baseSha: git.baseSha, dirty: git.dirty, sourceHash: '' },
    sources,
    campaigns,
    skills,
    plans,
    architecture: (() => {
      const dd = readDomainDeps(root);
      return {
        domains: arch.domains,
        deps: dd.deps,
        mergedDeps: dd.mergedDeps,
        depsSource: dd.depsSource,
        mapPath: arch.mapPath,
        snapshot: arch.snapshot,
        domainPurposes: domainPurposeIndex,   // v2 Part 2 — Architecture→Purpose
      };
    })(),
    flows: flowRes.flows,
    cli,
    purposes,
    navAudit,
    visualAudit,
    ...(home ? { home } : {}),
  };
  // sourceHash over content (everything but provenance) — committed-page
  // determinism (no timestamp; plan §8 / M3). `purposes` is a pure function of
  // committed files, so folding it in keeps the page byte-reproducible.
  data.provenance.sourceHash = referenceSourceHash({
    skills, plans, architecture: data.architecture, flows: data.flows, cli, sources, purposes, navAudit, visualAudit, home,
  });
  return data;
}
