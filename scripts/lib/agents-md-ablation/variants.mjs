/**
 * @fileoverview Variant builder for the AGENTS.md instruction ablation
 * (docs/plans/agents-md-instruction-ablation.md §3.4, §7, §9).
 *
 * A variant is the pinned AGENTS.md with whole units removed or replaced by a one-line pointer. A unit is
 * identified by `{ordinal, h2, full sha256}` and is valid only against the fixture sha the manifest records.
 * Units that hold a gate-quoted fragment, headings, the preamble and the Accepted Debt table are FROZEN: a manifest
 * naming one is rejected, and `assertFrozenUnitsIntact` byte-compares every frozen unit between base and variant.
 *
 * @module scripts/lib/agents-md-ablation/variants
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from '../child-process.mjs';

/**
 * Unit splitter: a byte-for-byte copy of the one inside `kernelEstimate` (scripts/lib/checklist/pilot.mjs), which is a
 * FROZEN instrument (`checklist-pilot --verify-frozen` hashes it), so it cannot be edited to export this. The parity test
 * in tests/agents-md-ablation.test.mjs fails if the two ever diverge. Plan deviation, recorded in deviations.md.
 */
export function splitUnits(text) {
  const units = [];
  for (const block of text.split(/\n\s*\n/)) {
    let cur = [];
    for (const l of block.split('\n')) {
      const starts = /^(>\s*)?(- |\| |\* )/.test(l) && !/^(>\s*)?\|[-\s|]+\|?$/.test(l);
      if (starts && cur.length) { units.push(cur.join('\n')); cur = []; }
      cur.push(l);
    }
    if (cur.length) units.push(cur.join('\n'));
  }
  return units;
}

export const VARIANT_IDS = Object.freeze(['V0', 'Vnull', 'Vb', 'Vc', 'Vbc']);
const sha256 = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const lf = (s) => s.replace(/\r\n/g, '\n');

/**
 * Every `stated` fragment with `statedIn: "AGENTS.md"` in the gate contracts (28 at 8d471c68). With `ref`, contracts are read
 * from that commit (`git show`), never the working tree, so a test or run cannot drift with later edits (audit R1 M12).
 */
export function loadGateFragments(repoRoot, { ref } = {}) {
  const entries = []; // [relative path, json text]
  if (ref) {
    const git = (...a) => execFileSync('git', ['-C', repoRoot, ...a], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const names = git('ls-tree', '-r', '--name-only', ref, 'scripts/gate-contracts', 'skills').split('\n').filter(Boolean)
      .filter((n) => (/^scripts\/gate-contracts\/[^/]+\.json$/.test(n) && !n.endsWith('/_exemptions.json')) || /^skills\/[^/]+\/gate-contract\.json$/.test(n));
    for (const n of names) entries.push([n, git('show', `${ref}:${n}`)]);
  } else {
    const gdir = path.join(repoRoot, 'scripts', 'gate-contracts');
    for (const f of fs.readdirSync(gdir)) if (f.endsWith('.json') && f !== '_exemptions.json') entries.push([`scripts/gate-contracts/${f}`, fs.readFileSync(path.join(gdir, f), 'utf8')]);
    const sdir = path.join(repoRoot, 'skills');
    for (const d of fs.readdirSync(sdir)) {
      const f = path.join(sdir, d, 'gate-contract.json');
      if (fs.existsSync(f)) entries.push([`skills/${d}/gate-contract.json`, fs.readFileSync(f, 'utf8')]);
    }
  }
  const out = [];
  for (const [file, text] of entries) {
    const j = JSON.parse(text);
    for (const g of j.gates ?? []) if (g.statedIn === 'AGENTS.md' && typeof g.stated === 'string') out.push({ file, id: g.id, stated: g.stated });
  }
  return out;
}

/** Units with their H2 and full hash. Headings (`## `, `### `, `#### `) are their own units. */
export function indexUnits(text) {
  const src = lf(text);
  let h2 = '';
  let cursor = 0;
  return splitUnits(src).map((t, ordinal) => {
    if (/^## /.test(t)) h2 = t.split('\n')[0].slice(3);
    const at = src.indexOf(t, cursor);
    if (at < 0) throw new Error(`indexUnits: unit ${ordinal} not found in order`);
    const sep = src.slice(cursor, at); // the exact bytes between the previous unit and this one (kept so an untouched region is byte-identical)
    cursor = at + t.length;
    return { ordinal, h2, sha256: sha256(t), text: t, sep };
  });
}

/** Ordinals that no variant may change, with the reason. */
export function frozenOrdinals(units, fragments) {
  const frozen = new Map();
  const add = (i, why) => { if (!frozen.has(i)) frozen.set(i, why); };
  units.forEach((u, i) => {
    if (/^#{1,6} /.test(u.text)) add(i, 'heading');
    if (i <= 1) add(i, 'preamble');
    if (u.h2.startsWith('Accepted Technical Debt')) add(i, 'accepted-debt-table');
    if (/agents-md:kernel-end/.test(u.text)) add(i, 'kernel-end-marker');
    if (u.text.trim() === '---') add(i, 'rule');
    for (const f of fragments) if (u.text.includes(f.stated)) add(i, `gate-fragment:${f.id}`);
  });
  return frozen;
}

/** Throws on any manifest defect; returns the resolved entries per class. */
export function validateManifest(units, manifest, fragments) {
  const frozen = frozenOrdinals(units, fragments);
  const seen = new Map();
  const out = { b: [], c: [] };
  for (const cls of ['b', 'c']) {
    for (const e of manifest.classes?.[cls] ?? []) {
      const u = units[e.ordinal];
      if (!u) throw new Error(`manifest: ordinal ${e.ordinal} does not exist`);
      if (u.h2 !== e.h2) throw new Error(`manifest: ordinal ${e.ordinal} heading "${u.h2}" != "${e.h2}" (stale manifest)`);
      if (u.sha256 !== e.sha256) throw new Error(`manifest: ordinal ${e.ordinal} hash mismatch (stale manifest)`);
      if (frozen.has(e.ordinal)) throw new Error(`manifest: ordinal ${e.ordinal} is frozen (${frozen.get(e.ordinal)}) and cannot be changed`);
      if (seen.has(e.ordinal)) throw new Error(`manifest: ordinal ${e.ordinal} listed twice (${seen.get(e.ordinal)} and ${cls})`);
      seen.set(e.ordinal, cls);
      if (cls === 'c' && !e.pointer && !e.drop) throw new Error(`manifest: class-c ordinal ${e.ordinal} needs a pointer line or drop:true (its section's pointer unit covers it)`);
      out[cls].push(e);
    }
  }
  return out;
}


/** A pointer takes the structural prefix of the unit it replaces (list item, blockquote, table row would re-split a neighbour otherwise). */
function shapeLike(original, pointer) {
  const bare = pointer.replace(/^(>\s*|-\s+)/, '');
  if (/^- /.test(original)) return `- ${bare}`;
  if (/^>\s/.test(original)) return `> ${bare}`;
  return bare;
}

/**
 * Build a variant of the pinned AGENTS.md. `classes` is a subset of ['b','c'].
 * Class b: the unit is removed, except entries with a `pointer`, which become that one line.
 * Class c: the unit becomes its pointer line.
 */
export function buildVariant(baseText, manifest, classes, fragments) {
  const units = indexUnits(baseText);
  if (manifest.fixture_agents_md_sha256 && sha256(lf(baseText)) !== manifest.fixture_agents_md_sha256) throw new Error('manifest: AGENTS.md differs from the pinned fixture (different sha: regenerate the manifest under a new epoch)');
  const resolved = validateManifest(units, manifest, fragments);
  const edits = new Map();
  for (const cls of classes) for (const e of resolved[cls]) edits.set(e.ordinal, e.pointer ?? null);
  let out = '';
  const droppedUnits = [];
  units.forEach((u, i) => {
    if (!edits.has(i)) { out += u.sep + u.text; return; }
    droppedUnits.push(i);
    const p = edits.get(i);
    if (p) out += u.sep + shapeLike(u.text, p);
  });
  out += lf(baseText).slice(units.reduce((n, u) => n + u.sep.length + u.text.length, 0)); // trailing bytes after the last unit
  return { text: out, sha256: sha256(out), chars: out.length, droppedUnits };
}

/** Every frozen unit must appear byte-for-byte, in order, in the variant. A substring search for fragments is not enough. */
export function assertFrozenUnitsIntact(baseText, variantText, fragments) {
  const base = indexUnits(baseText);
  const frozen = [...frozenOrdinals(base, fragments).keys()].sort((a, b) => a - b);
  const vunits = indexUnits(variantText).map((u) => u.text);
  let cursor = 0;
  for (const i of frozen) {
    const idx = vunits.indexOf(base[i].text, cursor);
    if (idx < 0) throw new Error(`frozen unit ${i} (${base[i].h2}) is missing, altered or out of order in the variant`);
    cursor = idx + 1;
  }
  for (const f of fragments) if (!variantText.includes(f.stated)) throw new Error(`gate fragment ${f.id} is missing from the variant`);
  return { frozenUnits: frozen.length, fragments: fragments.length };
}

/** Files overlaid onto a cell for a variant. Vnull: no AGENTS.md, and CLAUDE.md without the `@./AGENTS.md` import. */
export function variantFiles(variantId, { agentsMd, claudeMd, variants }) {
  if (variantId === 'V0') return { 'AGENTS.md': agentsMd, 'CLAUDE.md': claudeMd };
  if (variantId === 'Vnull') {
    const stripped = lf(claudeMd).split('\n').filter((l) => !/^@\.\/AGENTS\.md\s*$/.test(l)).join('\n');
    if (stripped === lf(claudeMd)) throw new Error('Vnull: CLAUDE.md has no @./AGENTS.md import line to remove');
    return { 'CLAUDE.md': stripped, 'AGENTS.md': null };
  }
  const v = variants?.[variantId];
  if (!v) throw new Error(`unknown variant ${variantId}`);
  return { 'AGENTS.md': v.text, 'CLAUDE.md': claudeMd };
}

/**
 * The class selection (plan §3.1), by a substring that identifies the unit uniquely (an ordinal would rot).
 * `pointer` is the one line that replaces the unit. A b entry without a pointer is removed outright. A pointer
 * never repeats the sentence it replaces: it names where the text now lives.
 */
export const SELECTION = Object.freeze({
  b: [
    { anchor: 'Uncommitted, unstaged, untracked or unpushed changes **unrelated', pointer: '> Pre-existing uncommitted changes: see `docs/reference/agents-md-dossiers.md` §Scope discipline.' },
    { anchor: '- **Stage by name only**' },
    { anchor: '- **Never auto-commit**' },
    { anchor: '- **Never auto-stash**' },
    { anchor: '- **Never `git rm --cached`**' },
    { anchor: '- **Mention what you saw, once**' },
    { anchor: '- If the unrelated state genuinely blocks the task' },
    { anchor: '- Keep `.env` and credential files out of anything sent' },
    { anchor: '- ESM modules (`import`/`export`, not `require`)' },
    { anchor: '- **Before reading a field out of a model-authored payload**' },
    { anchor: '- **At least one fixture must be derived from a row' },
    { anchor: '- **One exported accessor owns the read.**' },
    { anchor: '- **Name the mismatch distinctly.**' },
    { anchor: '- **The worse variant: the prompt asks for a field the RESPONSE SCHEMA' },
    { anchor: 'Eight rules, each led by its measurement.' },
    { anchor: '- **Pin a line number to the commit you read it at**' },
    { anchor: '- **Label figures `measured`/`derived`/`expected` and carry the command.**' },
    { anchor: '- **A check is not trustworthy until seen to fail;' },
    { anchor: '- **Reproducing a figure is not verifying its attribution.**' },
    { anchor: '- **Promote a one-off check that mattered**' },
    { anchor: '- **Verify what the consumer receives, not what the producer sent.**' },
    { anchor: '> **Design right-sizing — the simplest structurally-honest solution.**', pointer: '> **Design right-sizing** and **Scope is decided by impact**: see `docs/reference/agents-md-dossiers.md`.' },
    { anchor: '- **Sandbox-honesty rule.**' },
    { anchor: '- **An mtime freshness oracle is usually wrong' },
    { anchor: 'Static review cannot catch what only appears when a real browser renders real data' },
  ],
  c: [
    { anchor: '`npm run security:refresh` refuses a high-confidence secret', pointer: 'Secret pre-write gate: `npm run security:refresh` refuses a secret itself.' },
    { anchor: '**Philosophy**: nudge, not gate', pointer: 'Quick-fix detection is enforced by `.claude/hooks/quickfix-scan.mjs` and the `/audit-code` quickfix wave.' },
    { anchor: '**The rule is host-neutral; the hook is Claude-Code-only acceleration.**', drop: true },
    { anchor: 'A CLI in `CLI_SMOKE_SET` implements the `--selfcheck-relocation` handler', pointer: 'CLI smoke contract: enforced by CI and `tests/cli-entry-guards.test.mjs`; snippet in `docs/reference/consumer-repo-layout.md` §CLI smoke contract.' },
    { anchor: '> **An unmeasured round must not look like a clean one.**', pointer: 'An unmeasured round must not look clean: pinned in code by `formatAuditSummaryLine` and exit 3 (`docs/reference/audit-internals.md`).' },
    { anchor: '**A rerun may diagnose, never clear.**', pointer: 'Rerun policy is enforced by `ci-verdict` (exit 4): see `docs/plans/verification-lessons.md` §2.1.' },
    { anchor: '- **`npm test` refuses a green it did not earn.**', pointer: 'npm test adjudication: `adjudicateRun` in `scripts/run-tests.mjs`.' },
  ],
});

/** Resolve SELECTION anchors against the pinned text into a manifest bound to its sha. Throws unless each anchor matches exactly one unit. */
export function buildManifest(baseText, fixtureSha, selection = SELECTION) {
  const units = indexUnits(baseText);
  const resolve = (e) => {
    const hits = units.filter((u) => u.text.includes(e.anchor));
    if (hits.length !== 1) throw new Error(`selection anchor matches ${hits.length} units (need exactly 1): ${e.anchor}`);
    const u = hits[0];
    return { ordinal: u.ordinal, h2: u.h2, sha256: u.sha256, ...(e.pointer ? { pointer: e.pointer } : {}), ...(e.drop ? { drop: true } : {}) };
  };
  return {
    fixture_sha: fixtureSha,
    fixture_agents_md_sha256: sha256(lf(baseText)),
    classes: { b: selection.b.map(resolve), c: selection.c.map(resolve) },
  };
}
