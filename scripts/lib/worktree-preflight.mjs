/**
 * @fileoverview Single oracle for the worktree-preflight contract: which skills
 * must carry the marker, and what the marker says.
 *
 * **The defect class.** A consumer's synced tooling lives in the gitignored
 * `scripts/.claude-skills/`, so it is absent from every linked git worktree —
 * while the `.claude/` tree carrying the SKILL.md that names it is copied in by
 * the harness. The instruction arrives, the tool does not, and the failure is a
 * bare `MODULE_NOT_FOUND` with no remedy. Reported 2026-08-13; the incident and
 * the remedies are in `docs/runbooks/consumer-adoption.md` §"Linked git
 * worktrees".
 *
 * **Why the subject set is derived from the filesystem, never listed.** The
 * first cut of this used a hand-picked pair of skills chosen by grepping for
 * `node scripts/*.mjs`. That predicate missed `ai-context-management` — which
 * reaches the tooling only through `npm run context:check`, and is the skill
 * the bug was actually reported against. A curated list would have exempted the
 * reporting skill. So `skillsInvokingSyncedTooling` walks `skills/` and
 * resolves BOTH invocation forms; a skill drops out of scope only by an
 * EXEMPTIONS entry with a written reason. Same shape as `db:enrolment:gate`:
 * iterate the side that can see what no list mentions.
 *
 * @module scripts/lib/worktree-preflight
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from './child-process.mjs';
import { isInvokedAsScript } from './cli-entry.mjs';
import { LAYOUT_CONSTANTS } from './sync-path-map.mjs';
import { sha256Hex } from './canonical-hash.mjs';

/** Where the sync writes the consumer hydrate bootstrap — TRACKED, so every worktree has it. */
export const HYDRATE_BOOTSTRAP_DEST = LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_DEST;

/**
 * The consumer-side `skills:hydrate` npm script, as documented in
 * `docs/runbooks/consumer-adoption/linked-worktrees.md` → Remedy 1.
 *
 * **One line that never changes (2026-11-28).** Until then this constant was a
 * ~1,200-char `node -e` one-liner: a second implementation of the hydrator living in each
 * consumer's package.json, which the sync never edits — so every published revision was
 * permanent wherever it was pasted, it could not be run by a test, and it failed open on a
 * missing stamp and copied and deleted through links. The logic now lives in
 * `scripts/hydrate-bootstrap.mjs`, which the sync writes, tracked, to
 * {@link HYDRATE_BOOTSTRAP_DEST}; this entry only runs it. The runbook and the shared
 * `references/worktree-preflight.md` still quote it byte-for-byte (`checkDocumentedRecipes`).
 */
export const CONSUMER_HYDRATE_NPM_SCRIPT = `"skills:hydrate": "node ${HYDRATE_BOOTSTRAP_DEST}"`;

/**
 * The canonical marker block, inserted verbatim into every in-scope SKILL.md.
 *
 * Byte-identity across copies is the whole anti-drift mechanism — it is what
 * lets the gate compare rather than merely detect, and it is why this constant
 * exists instead of 17 hand-written paragraphs.
 *
 * **Why the remedy is in a REFERENCE and not inline** (2026-11-02). The block was
 * once a pure trigger pointing at the runbook — a dead end in an unadopted
 * consumer, which has neither the npm script (that IS the symptom) nor
 * `docs/runbooks/` (not synced). On 2026-08-27 the recipe was therefore inlined
 * here. That fixed the reader but cost ~870 tokens in every skill invocation,
 * and Claude Code re-attaches only a skill's first 5,000 tokens after context
 * compaction (docs/plans/skill-best-practice-alignment.md, pilot Finding 2). A
 * skill's own `references/` directory is copied with the skill, so
 * `references/worktree-preflight.md` (canonical in
 * `docs/audit/shared-references/`, distributed by `sync-shared-audit-refs.mjs`)
 * reaches the same reader. `checkSkill` pins `CONSUMER_HYDRATE_NPM_SCRIPT` in that
 * file byte-for-byte, so moving the recipe kept the anti-drift property.
 */
export const MARKER_BLOCK = `> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored \`scripts/.claude-skills/\` tree is absent (\`git worktree add\` does
> not populate it), so commands that use it die on \`MODULE_NOT_FOUND\`. Run
> \`node ${LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC}\` first; if that file is absent,
> \`references/worktree-preflight.md\` says how to get it. Keys are not copied:
> put them in \`~/.audit-loop.env\`, which every worktree reads.`;

/** The shared reference every in-scope skill carries, holding the hydrate recipe. */
export const PREFLIGHT_REFERENCE = 'worktree-preflight.md';

/**
 * Phrasing constraint, learned at the pre-push gate: keep this block clear of
 * `scripts/lib/gate-honesty/verb-pattern.mjs`'s ENFORCEMENT_VERBS (`never`,
 * `must`, `fails`, `gate`, …). That check is deliberately broad and
 * diff-scoped, which normally costs nothing — but this block is byte-identical
 * across every skill, so ONE stray verb here demands an `ignoredCandidates`
 * disposition in all 16 contracts for a sentence that makes no enforcement
 * claim at all. The first draft said "`git worktree add` never populates it";
 * the plainer wording above is both accurate and cheap.
 *
 * From 2026-08-27 to 2026-11-02 the block also inlined `CONSUMER_HYDRATE_NPM_SCRIPT`,
 * whose `require`/`process.exit` are unavoidable ENFORCEMENT_VERBS, so every
 * contract carried an `ignoredCandidates` disposition for it. The recipe now
 * lives in `references/worktree-preflight.md`, and those dispositions were
 * removed with it.
 */

/**
 * Stable substring proving the block is present. Matched separately from the
 * full block so the gate can tell "absent" from "present but edited" — two
 * different failures needing two different messages.
 */
export const MARKER_KEY = '**Worktree preflight**';

/**
 * Does the marker block run the hydrate bootstrap, BY PATH, and nothing else?
 *
 * Synced content must not name a package-manager script (AGENTS.md, seven shapes #5):
 * the sync rewrites a `node scripts/…` path into the consumer layout and cannot rewrite
 * an alias, which exists only where a consumer added it by hand. So: no package-manager
 * invocation in any spelling, and the only `node` command is the bootstrap itself — an
 * unrelated script, or none at all, would leave the reader with no working remedy.
 *
 * @param {string} rootDir
 * @param {{block?: string, fileExists?: (p: string) => boolean}} [io]
 * @returns {{ok: boolean, aliases: string[], paths: string[], missingPaths: string[]}}
 */
export function checkMarkerCommand(rootDir, io = {}) {
  const block = (io.block ?? MARKER_BLOCK).replaceAll('\\`', '`');
  const exists = io.fileExists ?? fs.existsSync;
  const aliases = [...block.matchAll(/\b(?:npm|pnpm|yarn|bun)\s+[\w:-]+(?:\s+[\w:-]+)?/gi)].map((m) => m[0]);
  const paths = [...block.matchAll(/`node\s+([^`]+)`/g)].map((m) => m[1].trim());
  const missingPaths = paths.filter((p) => !exists(path.join(rootDir, p)));
  const onlyBootstrap = paths.length > 0 && paths.every((p) => p === LAYOUT_CONSTANTS.HYDRATE_BOOTSTRAP_SRC);
  return { ok: aliases.length === 0 && onlyBootstrap && missingPaths.length === 0, aliases, paths, missingPaths };
}

/** The package.json script names a consumer's hydrate entry uses, read off the documented recipe. */
const REMEDY_SCRIPT_NAMES = Object.freeze(Object.keys(JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`)));

/**
 * Is the consumer's `skills:hydrate` entry (which hooks and fleet messages run) usable?
 *
 * **Why this is a gate and not a note** (added 2026-08-14). The marker check
 * above proves the block is PRESENT in all 16 skills. It never asked whether
 * the remedy the block prescribes could be followed — and it could not: the
 * block has told readers to run `npm run skills:hydrate` since it landed, while
 * no such npm script existed here, so following the instruction produced
 * `npm error Missing script`. That is the very defect class this module was
 * built to stop (*the instruction ships and the tool does not*), reappearing
 * one level up — in the REMEDY rather than the subject it remedies. A gate that
 * verifies a pointer's existence but not its target is half a gate.
 *
 * `package.json` is the right place to look precisely because it is TRACKED:
 * the runbook's whole argument is that a worktree remedy must ride on tracked
 * content, so a remedy absent from `package.json` is unreachable by
 * construction.
 *
 * **Three verdicts for the tracked bootstrap era (2026-11-28).** `outdated`: a retired
 * canonical inline one-liner (fails open on the stamp, copies and deletes through links).
 * `bootstrapMissing`: the entry runs {@link HYDRATE_BOOTSTRAP_DEST} and the file is not
 * here. `bootstrapUncommitted`: what a worktree made from HEAD receives is not the remedy
 * on disk: HEAD lacks the bootstrap or holds a different blob, or HEAD's package.json (absent,
 * malformed, or resolving the entry through its aliases to a different command) differs.
 * `bootstrapCommitUnknown`: git could not answer (no HEAD, not a repo). It does not change
 * `ok` (nothing was shown wrong), but the doctor reads it as UNKNOWN, never as a pass.
 *
 * @param {string} rootDir
 * @param {{readPackageJson?: (dir: string) => object, fileExists?: (p: string) => boolean,
 *   headBlobState?: (dir: string, rel: string) => 'same'|'differs'|'absent'|null,
 *   headScripts?: (dir: string) => Record<string, unknown>|null,
 *   ignoreBootstrapRevision?: boolean}} [io] - injected for tests; `ignoreBootstrapRevision` asks only whether HEAD
 *   carries a bootstrap and the entry, not whether it carries this checkout's revision of the file (the sync's question)
 * @returns {{ok: boolean, missing: string[], circular: string[], stampless: string[], outdated: string[],
 *   bootstrapMissing: string[], bootstrapUncommitted: string[], bootstrapCommitUnknown: string[],
 *   stampCapability: object, checked: string[]}}
 */
export function checkMarkerRemedies(rootDir, io = {}) {
  const read = io.readPackageJson
    ?? ((dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8')));
  const checked = [...REMEDY_SCRIPT_NAMES];
  let scripts = {};
  try {
    scripts = read(rootDir)?.scripts ?? {};
  } catch {
    // An unreadable package.json cannot prove the remedy exists, so report
    // every named script missing rather than passing on absence of evidence.
    return { ok: false, missing: checked, circular: [], stampless: [], outdated: [], bootstrapMissing: [], bootstrapUncommitted: [],
      bootstrapCommitUnknown: [], stampCapability: {}, checked };
  }
  // A script that is PRESENT but not a runnable command (null, a number, an empty
  // string) is as absent as no entry: `hasOwnProperty` alone passed it.
  const runnable = (v) => typeof v === 'string' && v.trim() !== '';
  const missing = checked.filter((name) => !Object.prototype.hasOwnProperty.call(scripts, name) || !runnable(scripts[name]));
  // PRESENT is not RUNNABLE. A remedy whose body is `node scripts/.claude-skills/…`
  // lives inside the very gitignored tree it exists to copy, so in a fresh linked
  // worktree it dies on MODULE_NOT_FOUND — the bootstrap problem, reintroduced by
  // the consumer's own spelling (consumer field report 2026-11-21; AGENTS.md
  // "seven shapes" #4). Existence checks passed throughout.
  const circular = checked.filter((name) => !missing.includes(name) && isCircularRemedy(scripts[name], scripts));
  // RUNNABLE is not COMPLETE. A remedy that copies the tooling tree but never the
  // bundle stamp leaves every hydrated worktree stampless forever, and re-running
  // it cannot fix that (consumer report 2026-11-28; isStamplessRemedy).
  const stampCapability = Object.fromEntries(checked.filter((name) => !missing.includes(name) && !circular.includes(name))
    .map((name) => [name, hydrateStampCapability(scripts[name], scripts)]));
  const stampless = Object.keys(stampCapability).filter((name) => stampCapability[name] === 'stampless');
  const live = Object.keys(stampCapability);
  const outdated = live.filter((name) => !stampless.includes(name) && hydrateRecipeVintage(scripts[name], scripts) === 'retired');
  const runsBootstrap = live.filter((name) => resolveScriptAlias(scripts[name], scripts).includes(HYDRATE_BOOTSTRAP_DEST));
  const bootstrapPresent = (io.fileExists ?? fs.existsSync)(path.join(rootDir, HYDRATE_BOOTSTRAP_DEST));
  const bootstrapMissing = bootstrapPresent ? [] : runsBootstrap;
  const headBlobState = io.headBlobState ?? gitHeadBlobState;
  const headScripts = io.headScripts ?? gitHeadScripts;
  const bootstrapUncommitted = [];
  const bootstrapCommitUnknown = [];
  if (bootstrapPresent && runsBootstrap.length) {
    const blob = headBlobState(rootDir, HYDRATE_BOOTSTRAP_DEST);
    const head = blob === null ? null : headScripts(rootDir);
    for (const name of runsBootstrap) {
      if (blob === null || head === null || head === undefined) bootstrapCommitUnknown.push(name);
      else if (blob === 'absent' || (blob !== 'same' && !io.ignoreBootstrapRevision) || resolveScriptAlias(head[name], head) !== resolveScriptAlias(scripts[name], scripts)) bootstrapUncommitted.push(name);
    }
  }
  const ok = [missing, circular, stampless, outdated, bootstrapMissing, bootstrapUncommitted].every((l) => l.length === 0);
  return { ok, missing, circular, stampless, outdated, bootstrapMissing, bootstrapUncommitted, bootstrapCommitUnknown, stampCapability, checked };
}

const gitRead = (dir, args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const hasHead = (dir) => { try { gitRead(dir, ['rev-parse', '--verify', '--quiet', 'HEAD']); return true; } catch { return false; } };

/**
 * HEAD's tree entry for `rel` WITHOUT reading the blob: `{sha}`, `'absent'` (git answered: no such
 * entry), or `null` (git could not answer). `ls-tree` keeps those apart; a failed `show` does not.
 */
function headEntry(dir, rel) {
  if (!hasHead(dir)) return null;
  let line;
  try { line = gitRead(dir, ['ls-tree', 'HEAD', '--', rel]); } catch { return null; }
  if (!line) return 'absent';
  const m = /^\d+ blob ([0-9a-f]+)\t/.exec(line);
  return m ? { sha: m[1] } : 'absent';
}

/**
 * Does HEAD hold the same blob for `rel` as the working file (`git hash-object`, which applies the
 * repo's own filters, as `git add` would)? `null` when git cannot say.
 */
function gitHeadBlobState(dir, rel) {
  const entry = headEntry(dir, rel);
  if (entry === null || entry === 'absent') return entry;
  try { return gitRead(dir, ['hash-object', '--', rel]) === entry.sha ? 'same' : 'differs'; } catch { return null; }
}

/**
 * HEAD's package.json `scripts`: `{}` when HEAD has no package.json or an unparseable one (what a
 * worktree from HEAD would get), `null` when git could not answer or the blob could not be read.
 */
function gitHeadScripts(dir) {
  const entry = headEntry(dir, 'package.json');
  if (entry === null) return null;
  if (entry === 'absent') return {};
  let raw;
  try { raw = gitRead(dir, ['cat-file', 'blob', entry.sha]); } catch { return null; }
  try { return JSON.parse(raw)?.scripts ?? {}; } catch { return {}; }
}

/**
 * Would a worktree made from HEAD receive this checkout's {@link HYDRATE_BOOTSTRAP_DEST}? For a repo with no
 * package.json, where that file run by path is the whole remedy.
 * @param {string} rootDir
 * @returns {'committed'|'uncommitted'|'missing'|'unknown'} `unknown`: git could not answer
 */
export function bootstrapFileState(rootDir) {
  if (!fs.existsSync(path.join(rootDir, HYDRATE_BOOTSTRAP_DEST))) return 'missing';
  const blob = gitHeadBlobState(rootDir, HYDRATE_BOOTSTRAP_DEST);
  if (blob === null) return 'unknown';
  return blob === 'same' ? 'committed' : 'uncommitted';
}

/**
 * A consumer whose `skills:hydrate` runs a file inside the gitignored tooling tree, for the sync's end-of-run summary.
 * The same verdict as the doctor probe `hydration/remedy-missing`, read from the same oracle ({@link checkMarkerRemedies}).
 * Read-only: the consumer's package.json is theirs and is never edited.
 *
 * @param {string} name consumer name
 * @param {string} repoPath consumer root
 * @param {{readPackageJson?: (dir: string) => object}} [io]
 * Also carries the STAMPLESS remedies ({@link isStamplessRemedy}) — the same oracle's other runnable-but-wrong verdict.
 * Also carries `outdated`, `bootstrapMissing` and `bootstrapUncommitted` from the same oracle.
 * @returns {{name: string, circular: string[], stampless: string[], outdated: string[],
 *   bootstrapMissing: string[], bootstrapUncommitted: string[]}|null} null when nothing is flagged
 *   (absent/unreadable is the probe's business)
 */
export function circularHydrateEntry(name, repoPath, io = {}) {
  // The sync has just written its own bootstrap revision and nothing has committed it yet: that is sync output, not a
  // missing commit (false reports on wine-cellar-app and storyline, 2026-12-14). HEAD lacking the file or the entry still flags.
  const res = checkMarkerRemedies(repoPath, { ignoreBootstrapRevision: true, ...io });
  const flagged = { circular: res.circular, stampless: res.stampless, outdated: res.outdated,
    bootstrapMissing: res.bootstrapMissing, bootstrapUncommitted: res.bootstrapUncommitted };
  return Object.values(flagged).some((l) => l.length > 0) ? { name, ...flagged } : null;
}

/**
 * `node [flags] <path under scripts/.claude-skills/>` as the EXECUTED file. A flag may
 * be `--x`, `--x=v` or take a separate value (`--require ./a`, `--import tsx`); the
 * optional value group backtracks, so a boolean flag followed by the path still matches.
 * A directory merely NAMED inside `node -e "…"` (the canonical one-liner) is not matched.
 */
const CIRCULAR_REMEDY = /(?:^|[\s&|;(])(?:node|npx|tsx)\s+(?:--?[\w-]+(?:=\S+)?\s+(?:[^\s-]\S*\s+)?)*["']?(?:\.\/)?[\w./\\-]*scripts[\\/]\.claude-skills[\\/]/;

/** `node -e` code that LOADS a file from the tree (`require('./scripts/.claude-skills/x')`, `import(...)`). */
const CIRCULAR_LOAD = /(?:require|import)\s*\(\s*["'`][^"'`]*\.claude-skills[\\/]/;

/** `npm|pnpm|yarn|bun [run] <script>` — the script name an indirection points at. */
const SCRIPT_INDIRECTION = /(?:^|[\s&|;(])(?:npm|pnpm|yarn|bun)\s+(?:--?[\w-]+(?:=\S+)?\s+)*(?:run(?:-script)?\s+(?:--?[\w-]+(?:=\S+)?\s+)*)?([\w:.-]+)/g;

/** The quoted payload of `node -e "…"` / `-p`: program text, not a command line. */
const NODE_INLINE = /\bnode\s+(?:-e|-p|--eval|--print)\s+("(?:[^"\\]|\\.)*"|'[^']*')/g;

/** A Node preload option whose VALUE is under the tree: it loads before any inline code runs. */
const CIRCULAR_PRELOAD = /(?:^|\s)(?:-r|--require|--import|--loader|--experimental-loader)(?:=|\s+)["']?[^\s"']*\.claude-skills[\\/]/;

/**
 * Does a remedy script run a file from the gitignored tooling tree — directly, or
 * through another npm script it delegates to (`"skills:hydrate": "npm run hydrate:real"`)?
 * @param {unknown} body
 * @param {Record<string, unknown>} [scripts] the package.json scripts map, for indirection
 * @param {Set<string>} [seen] cycle guard
 * @returns {boolean}
 */
export function isCircularRemedy(body, scripts = {}, seen = new Set()) {
  if (typeof body !== 'string') return false;
  if (CIRCULAR_REMEDY.test(body) || CIRCULAR_LOAD.test(body) || CIRCULAR_PRELOAD.test(body)) return true;
  // Text INSIDE `node -e "…"` is program output, not a command line: a remedy that
  // merely PRINTS `npm run x` must not read as a delegation to x.
  const shellOnly = body.replace(NODE_INLINE, 'node -e _');
  for (const m of shellOnly.matchAll(SCRIPT_INDIRECTION)) {
    const name = m[1];
    if (seen.has(name) || !Object.prototype.hasOwnProperty.call(scripts, name)) continue;
    seen.add(name);
    if (isCircularRemedy(scripts[name], scripts, seen)) return true;
  }
  return false;
}

/**
 * sha256 of every canonical consumer `skills:hydrate` body CES has published, by what it
 * does with the bundle stamp — taken from the git history of `CONSUMER_HYDRATE_NPM_SCRIPT`
 * (measured 2026-11-28: three versions; one, retired by 283d0ab0 on 2026-09-07, copies
 * the tooling tree but NOT `scripts/.sync-manifest.json`). The current constant is
 * recognised directly, so only RETIRED versions are listed here.
 */
const PRE_STAMP_RECIPE_SHA256 = new Set([
  'ffa3a7694b5360f3d3777e08220f0f7a0debc59caaede590961ec26bce77140a',
]);
const STAMPING_RECIPE_SHA256 = new Set([
  '99029652cc06bda6445672a5e646885fa44fea5a66bb5810f48547c6875d3654',
  // The last inline one-liner (worktree-preflight.mjs at c622c845), retired by the tracked
  // bootstrap. Its body is tests/fixtures/hydrate/retired-inline-recipe.json.
  '134a49e2700095dfe52c993241152ec840d654be0940205e692ee4937a701eb5',
]);
const canonicalHydrateBody = () => JSON.parse(`{${CONSUMER_HYDRATE_NPM_SCRIPT}}`)['skills:hydrate'];

/**
 * Does a hydrate remedy copy the bundle stamp? `'stamps'`, `'stampless'` or `'unknown'`.
 *
 * **The report (2026-11-28, a work consumer).** Fleet warned "synced tooling has no
 * bundle stamp" in every hydrated worktree, though the main checkout had
 * `scripts/.sync-manifest.json` and every reader and writer agree on that path. The
 * cause was the consumer's own `package.json`: its `skills:hydrate` is, byte for byte,
 * the canonical recipe as published BEFORE it copied the stamp. The sync never edits
 * a consumer's package.json, so the stale recipe is permanent, and fleet's remedy
 * ("run skills:hydrate") re-ran the very recipe that cannot stamp. Measured on one
 * machine: three consumers carried it, and 14 of 14 sampled hydrated worktrees had
 * tooling and no stamp.
 *
 * **Recognition, not analysis.** Three audit rounds of static analysis over
 * arbitrary scripts (a mention vs a copy, opaque helpers, `npm exec`, split
 * scripts) each found a new way to be wrong. What is KNOWN is the set of recipes this
 * repo published, so the verdict is exact: the current or a retired stamping recipe
 * (followed through one `npm run <name>` alias) → `stamps`; the retired pre-stamp recipe
 * → `stampless`; anything else → `unknown`, which no caller reports as either.
 *
 * @param {unknown} body
 * @param {Record<string, unknown>} [scripts]
 * @returns {'stamps'|'stampless'|'unknown'}
 */
export function hydrateStampCapability(body, scripts = {}) {
  if (typeof body !== 'string') return 'unknown';
  body = resolveScriptAlias(body, scripts);
  if (!body) return 'unknown';
  const digest = sha256Hex(body);
  if (body === canonicalHydrateBody() || STAMPING_RECIPE_SHA256.has(digest)) return 'stamps';
  if (PRE_STAMP_RECIPE_SHA256.has(digest)) return 'stampless';
  return 'unknown';
}

/**
 * Follow `npm|pnpm|yarn|bun run <name>` aliases (cycle-safe) to the body they run.
 * @param {unknown} body
 * @param {Record<string, unknown>} [scripts]
 * @returns {string} the resolved body ('' for a non-string)
 */
function resolveScriptAlias(body, scripts = {}) {
  if (typeof body !== 'string') return '';
  const alias = /^\s*(?:npm|pnpm|yarn|bun)\s+run\s+([\w:.-]+)\s*$/.exec(body);
  if (alias && Object.prototype.hasOwnProperty.call(scripts, alias[1]) && scripts[alias[1]] !== body) {
    return resolveScriptAlias(scripts[alias[1]], { ...scripts, [alias[1]]: null });
  }
  return body;
}

/**
 * Is this hydrate body the CURRENT canonical entry, a RETIRED canonical one (any published
 * inline one-liner, stamping or not), or neither? Recognition by sha256, never analysis.
 * @param {unknown} body
 * @param {Record<string, unknown>} [scripts]
 * @returns {'current'|'retired'|'unknown'}
 */
export function hydrateRecipeVintage(body, scripts = {}) {
  const resolved = resolveScriptAlias(body, scripts);
  if (!resolved) return 'unknown';
  if (resolved === canonicalHydrateBody()) return 'current';
  const digest = sha256Hex(resolved);
  return STAMPING_RECIPE_SHA256.has(digest) || PRE_STAMP_RECIPE_SHA256.has(digest) ? 'retired' : 'unknown';
}

/** A remedy is a KNOWN pre-stamp recipe ({@link hydrateStampCapability}). */
export function isStamplessRemedy(body, scripts = {}) {
  return hydrateStampCapability(body, scripts) === 'stampless';
}

/**
 * Skills deliberately out of scope, each with the reason it cannot be bitten.
 *
 * Empty today, and that is a finding rather than an oversight: the census found
 * all 16 skills invoke synced tooling one way or another. Kept because a future
 * skill that genuinely never touches the tree should drop out by a written
 * reason, never by being forgotten.
 *
 * @type {Readonly<Record<string,string>>}
 */
export const EXEMPTIONS = Object.freeze({});

/**
 * The ONE spelling of each pending-note command.
 *
 * `/ship-checked` Step 2 READS the notes and Step 6.8 WRITES one, so the two must reach
 * the same store — and they carried hand-copied recipes with nothing comparing
 * them. That is the producer/consumer-must-agree class this repo keeps fixing,
 * reappearing inside a single document. `checkDocumentedRecipes` compares every
 * copy against these constants, so N copies stay legal and DISAGREEMENT does not
 * — the same shape as `MARKER_BLOCK` above.
 *
 * **These were one `node -e` one-liner resolving a single fixed filename until
 * 2026-09-07.** Path agreement was all it could enforce; it never asked how many
 * notes that path can hold, and the answer was one, overwritten without a look
 * (upstream b02d80b3). Occupancy is now code — `readPendingNotes` /
 * `writePendingNote` / `clearPendingNotes` below — for the same reason this
 * constant exists rather than a note asking two steps to stay in sync.
 *
 * Named BY PATH, never as an `npm run` alias: the path is rewritten into a
 * consumer's `scripts/.claude-skills/` by the sync, an alias is not.
 */
export const PENDING_NOTE_READ_RECIPE = 'node scripts/lib/worktree-preflight.mjs pending-note read';
export const PENDING_NOTE_WRITE_RECIPE = 'node scripts/lib/worktree-preflight.mjs pending-note write';

/**
 * Do the DOCS still quote the canonical recipes byte-for-byte?
 *
 * Closes the last two hand-copied spellings this subsystem had (2026-08-14):
 * `skills/ship-checked/SKILL.md` carries the pending-note path recipe twice — once
 * where Step 6.8 WRITES the file and once where Step 2 READS it — and
 * `docs/runbooks/consumer-adoption/linked-worktrees.md` carries the consumer `skills:hydrate`
 * one-liner. Nothing compared any of them.
 *
 * **N copies stay legal; disagreement does not.** Deliberately not "the recipe
 * must appear exactly once": a reader following Step 2 should not have to jump
 * to Step 6.8 to learn the path, and prose that forces a jump gets re-inlined
 * by the next editor anyway. The real invariant is that the writer and the
 * reader resolve the SAME path — so this compares every occurrence against one
 * constant, exactly as `checkSkill` compares 16 marker copies against
 * `MARKER_BLOCK`.
 *
 * A leading blockquote marker (`> `) is stripped before comparing: the recipe
 * appears both bare and inside a `>` callout, and that is formatting, not
 * meaning.
 *
 * @param {string} rootDir
 * @param {{readFile?: (p: string) => string}} [io] - injected for tests
 * @returns {{ok: boolean, mismatches: Array<{file: string, line: number, found: string}>, checked: number}}
 */
export function checkDocumentedRecipes(rootDir, io = {}) {
  const read = io.readFile ?? ((p) => fs.readFileSync(p, 'utf-8'));
  const subjects = [
    // `excludes` disambiguates two recipes that share a substring. Both are node
    // one-liners resolving the main checkout via `--git-common-dir`, so ship's
    // (marker `--git-common-dir`, needs `node -e`) also matches the hydrate
    // recipe now inlined in every skill's MARKER_BLOCK — and compared it against
    // the WRONG canonical, reporting drift on a line that is byte-correct. A
    // subject claims a line only when no other subject's key appears on it.
    { file: 'skills/ship-checked/SKILL.md', marker: 'pending-note read', canonical: PENDING_NOTE_READ_RECIPE, needs: 'node scripts/lib/worktree-preflight.mjs' },
    { file: 'skills/ship-checked/SKILL.md', marker: 'pending-note write', canonical: PENDING_NOTE_WRITE_RECIPE, needs: 'node scripts/lib/worktree-preflight.mjs' },
    { file: 'docs/runbooks/consumer-adoption/linked-worktrees.md', marker: '"skills:hydrate"', canonical: CONSUMER_HYDRATE_NPM_SCRIPT, needs: '"skills:hydrate"' },
  ];
  const mismatches = [];
  let checked = 0;
  for (const s of subjects) {
    let text;
    try {
      text = read(path.join(rootDir, s.file));
    } catch {
      // A doc that cannot be read cannot be shown to quote the constant.
      mismatches.push({ file: s.file, line: 0, found: '<unreadable>' });
      continue;
    }
    const lines = text.split('\n');
    for (const [i, raw] of lines.entries()) {
      if (!raw.includes(s.marker) || !raw.includes(s.needs)) continue;
      if (s.excludes?.some((x) => raw.includes(x))) continue;
      checked++;
      const bare = raw.replace(/^>\s?/, '').trim();
      if (bare !== s.canonical.trim()) {
        mismatches.push({ file: s.file, line: i + 1, found: bare.slice(0, 120) });
      }
    }
  }
  return { ok: mismatches.length === 0, mismatches, checked };
}

/** Matches a path into the tooling tree, in either invocation form. */
const TOOLING_PATH = /scripts\/[\w./-]+\.mjs/;

/**
 * Every skill whose documented commands reach the synced tooling tree.
 *
 * Two invocation forms, because covering only the first is what produced the
 * miss described in the module header:
 *   1. direct — `node scripts/<x>.mjs` in SKILL.md or any reference
 *   2. indirect — `npm run <name>` where THIS repo's package.json defines
 *      `<name>` as a command into `scripts/`. The consumer's own package.json
 *      is not readable from here, so the source definition is the proxy; it is
 *      the same script under the sync's path rewrite.
 *
 * Fails closed: an unreadable package.json throws rather than yielding an
 * empty script map, which would silently shrink the subject set to the
 * direct-invocation skills only — the exact blind spot this function exists
 * to remove.
 *
 * @param {string} rootDir absolute repo root
 * @returns {string[]} skill directory names, sorted, exemptions removed
 */
export function skillsInvokingSyncedTooling(rootDir) {
  const pkgPath = path.join(rootDir, 'package.json');
  let scripts;
  try {
    scripts = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')).scripts || {};
  } catch (err) {
    throw new Error(`worktree-preflight: cannot read ${pkgPath} (${err.code || err.message}) — refusing to compute a subject set from an unknown script map`);
  }

  const skillsDir = path.join(rootDir, 'skills');
  if (!fs.existsSync(skillsDir)) return [];

  const hits = [];
  for (const entry of fs.readdirSync(skillsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const skill = entry.name;
    if (skill in EXEMPTIONS) continue;
    if (markdownUnder(path.join(skillsDir, skill)).some(f => reachesTooling(f, scripts))) {
      hits.push(skill);
    }
  }
  return hits.sort();
}

/** Every `.md` under a skill directory, recursively (SKILL.md + references + examples). */
function markdownUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...markdownUnder(p));
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

/** True when a markdown file documents a command that reaches the tooling tree. */
function reachesTooling(file, scripts) {
  const text = fs.readFileSync(file, 'utf-8');
  if (/node\s+scripts\/[\w./-]+\.mjs/.test(text)) return true;
  for (const m of text.matchAll(/npm run ([\w:.-]+)/g)) {
    const def = scripts[m[1]];
    if (def && TOOLING_PATH.test(def)) return true;
  }
  return false;
}

/**
 * Classify one skill's SKILL.md against the contract.
 *
 * @param {string} rootDir absolute repo root
 * @param {string} skill directory name
 * The marker points at `references/worktree-preflight.md`, so that file is part
 * of the contract: absent, the pointer is a dead end (`reference-missing`);
 * present without the recipe byte-for-byte, the remedy has drifted
 * (`reference-edited`).
 *
 * @returns {{skill:string, status:'ok'|'missing'|'edited'|'no-skill-md'|'reference-missing'|'reference-edited'}}
 */
export function checkSkill(rootDir, skill) {
  const p = path.join(rootDir, 'skills', skill, 'SKILL.md');
  if (!fs.existsSync(p)) return { skill, status: 'no-skill-md' };
  const text = fs.readFileSync(p, 'utf-8');
  if (!text.includes(MARKER_KEY)) return { skill, status: 'missing' };
  // Compare on LF so a CRLF checkout is not read as an edit — git calls such a
  // file clean, and a tool that disagrees is comparing the wrong thing.
  if (!text.replaceAll('\r\n', '\n').includes(MARKER_BLOCK)) return { skill, status: 'edited' };
  const ref = path.join(rootDir, 'skills', skill, 'references', PREFLIGHT_REFERENCE);
  if (!fs.existsSync(ref)) return { skill, status: 'reference-missing' };
  if (!fs.readFileSync(ref, 'utf-8').replaceAll('\r\n', '\n').includes(CONSUMER_HYDRATE_NPM_SCRIPT)) {
    return { skill, status: 'reference-edited' };
  }
  return { skill, status: 'ok' };
}

// ── Ship pending-notes: occupancy, not just path agreement ──────────────────

/**
 * `/ship-checked` Step 6.8 writes a consumer-verification note that Step 2 of the NEXT
 * ship reads, prepends to `status.md` and deletes. That handoff used ONE fixed
 * filename, written unconditionally, with no existence check — and the gap
 * between a write and the next read is unbounded, because Step 2 only runs
 * inside `/ship-checked` and not every status.md commit is a ship. A second ship inside
 * that gap destroyed an unread note by following the step as written. Hit live
 * 2026-09-06: a verified note was still unread ~10 hours later when the next
 * Step 6.8 ran (upstream b02d80b3).
 *
 * `MAIN_CHECKOUT_PATH_RECIPE` above already made the reader and the writer
 * resolve the same PATH, with `checkDocumentedRecipes` proving it. It never
 * asked how many notes that path can hold. These functions answer the second
 * question the same way: in code, so the invariant cannot be restated wrongly
 * in prose. One file per ship, unique by construction, drained oldest-first.
 */
export const PENDING_NOTE_PREFIX = 'ship-verification-';
export const PENDING_NOTE_SUFFIX = '.md';
/**
 * The pre-2026-09-07 single-occupancy filename. Still MATCHED (never written),
 * so a note left by the old step is drained rather than stranded by the fix.
 */
export const LEGACY_PENDING_NOTE = 'ship-verification-pending.md';

/** The MAIN checkout's note directory — the one tree that outlives a session. */
export function pendingNoteDir(mainCheckout) {
  return path.join(mainCheckout, '.claude', 'tmp');
}

/**
 * `ship-verification-<sha>-<compact ISO>.md`.
 *
 * The sha says WHICH ship the note is about; the timestamp makes the name
 * unique even when one sha is shipped twice, so a write can never land on an
 * unread note. Both are readable in a directory listing, which is where an
 * operator looks when the handoff seems to have gone missing.
 */
export function pendingNoteName(sha, when = new Date()) {
  const shortSha = String(sha || 'unknown').trim().slice(0, 12).replace(/[^0-9a-zA-Z]/g, '') || 'unknown';
  const stamp = when.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${PENDING_NOTE_PREFIX}${shortSha}-${stamp}${PENDING_NOTE_SUFFIX}`;
}

/**
 * Chronological key for a note filename. Legacy notes have no timestamp, so
 * they sort FIRST — they are by definition older than anything written since
 * the per-ship naming landed.
 */
export function pendingNoteSortKey(name) {
  if (name === LEGACY_PENDING_NOTE) return '';
  const m = /-(\d{8}T\d{6}Z)\.md$/.exec(name);
  return m ? m[1] : '';
}

/**
 * Every pending note in the main checkout, OLDEST FIRST.
 *
 * Never throws: an absent directory is an empty list, which is the normal state
 * between ships. An unreadable one is reported as an error rather than an empty
 * list — "nothing pending" and "could not look" must not be the same answer.
 *
 * @returns {{ok: boolean, notes: Array<{name:string, path:string, text:string}>, error?: string}}
 */
export function readPendingNotes(mainCheckout, io = {}) {
  const readdir = io.readdir ?? ((d) => fs.readdirSync(d));
  const readFile = io.readFile ?? ((p) => fs.readFileSync(p, 'utf-8'));
  const exists = io.exists ?? ((p) => fs.existsSync(p));
  const dir = pendingNoteDir(mainCheckout);
  if (!exists(dir)) return { ok: true, notes: [] };
  let entries;
  try { entries = readdir(dir); }
  catch (err) { return { ok: false, notes: [], error: `cannot read ${dir}: ${err.message}` }; }
  const names = entries
    .filter((n) => n === LEGACY_PENDING_NOTE
      || (n.startsWith(PENDING_NOTE_PREFIX) && n.endsWith(PENDING_NOTE_SUFFIX)))
    // Key FIRST, then name — concatenating the two put the legacy note (empty
    // key) AFTER a timestamped one, which is backwards: it is the oldest.
    .sort((a, b) => pendingNoteSortKey(a).localeCompare(pendingNoteSortKey(b)) || a.localeCompare(b));
  const notes = [];
  for (const name of names) {
    const p = path.join(dir, name);
    try { notes.push({ name, path: p, text: readFile(p) }); }
    catch (err) { return { ok: false, notes: [], error: `cannot read ${p}: ${err.message}` }; }
  }
  return { ok: true, notes };
}

/**
 * Write one note. Returns the path written.
 *
 * No existence check is needed and none is performed — the name carries a
 * timestamp, so this cannot collide with an unread note. That is the point: the
 * race is removed by construction rather than by asking the writer to look
 * first, the same reason `checkDocumentedRecipes` exists instead of a comment
 * saying "keep these in sync".
 */
export function writePendingNote(mainCheckout, sha, text, io = {}) {
  const mkdir = io.mkdir ?? ((d) => fs.mkdirSync(d, { recursive: true }));
  const write = io.writeFile ?? ((p, t) => fs.writeFileSync(p, t));
  const now = io.now ?? new Date();
  const dir = pendingNoteDir(mainCheckout);
  mkdir(dir);
  const p = path.join(dir, pendingNoteName(sha, now));
  write(p, text.endsWith('\n') ? text : `${text}\n`);
  return p;
}

/**
 * Delete the notes NAMED by the caller — never "everything currently there".
 *
 * A blanket delete would reopen the defect one step later: a note written
 * between the read and the clear would be destroyed unread. The caller passes
 * back exactly the names `readPendingNotes` handed it, so a note that arrived
 * in between survives to the next drain.
 *
 * @returns {{deleted: string[], missing: string[]}}
 */
export function clearPendingNotes(mainCheckout, names, io = {}) {
  // The 4-property form the repo-wide rmSync guard requires: a Windows AV or
  // indexer holding a handle turns a delete into a transient EPERM/EBUSY.
  const rm = io.rm ?? ((p) => fs.rmSync(p, { force: true, recursive: true, maxRetries: 3, retryDelay: 50 }));
  const exists = io.exists ?? ((p) => fs.existsSync(p));
  const dir = pendingNoteDir(mainCheckout);
  const deleted = [];
  const missing = [];
  for (const raw of names) {
    // Basenames only: this deletes files, and a caller-supplied path must not
    // be able to reach outside the note directory.
    const name = path.basename(String(raw));
    if (name !== LEGACY_PENDING_NOTE
      && !(name.startsWith(PENDING_NOTE_PREFIX) && name.endsWith(PENDING_NOTE_SUFFIX))) {
      missing.push(name);
      continue;
    }
    const p = path.join(dir, name);
    if (!exists(p)) { missing.push(name); continue; }
    rm(p);
    deleted.push(name);
  }
  return { deleted, missing };
}

// ── CLI: `pending-note read|write|clear` ────────────────────────────────────
//
// A module rather than a top-level script, and run BY PATH from the two
// `/ship-checked` steps, exactly as Step 6.8 already runs
// `lib/sync-isolation-verify.mjs`: naming synced tooling by path is what makes
// the command survive the rewrite into a consumer's `scripts/.claude-skills/`.

/** Resolve the MAIN checkout — the one tree guaranteed to outlive a session. */
export function resolveMainCheckout(run) {
  const common = run('git', ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  if (!common) throw new Error('git could not resolve --git-common-dir');
  return path.resolve(path.dirname(common));
}

function readAllStdin() {
  try { return fs.readFileSync(0, 'utf-8'); } catch { return ''; }
}

async function pendingNoteMain(argv) {
  const { assertKnownFlags, ArgvError, finishAndExit } = await import('./cli-io.mjs');
  const KNOWN = ['--sha', '--notes', '--json'];
  const sub = argv[3] ?? '';
  try {
    assertKnownFlags(argv, KNOWN, { cli: 'worktree-preflight pending-note', from: 4 });
  } catch (err) {
    if (err instanceof ArgvError) { process.stderr.write(`${err.message}\n`); return finishAndExit(2); }
    throw err;
  }
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i !== -1 ? (argv[i + 1] ?? null) : null;
  };
  const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8' });
  let main;
  try { main = resolveMainCheckout(run); }
  catch (err) {
    process.stderr.write(`[pending-note] ${err.message}\n`);
    return finishAndExit(2);
  }

  if (sub === 'read') {
    const res = readPendingNotes(main);
    if (!res.ok) {
      // "could not look" is not "nothing pending" — never render it as one.
      process.stderr.write(`[pending-note] ${res.error}\n`);
      return finishAndExit(1);
    }
    const out = res.notes.map((n) => `<!-- ${n.name} -->\n${n.text.trimEnd()}`).join('\n\n');
    process.stdout.write(res.notes.length
      ? `${out}\n\n<!-- ${res.notes.length} note(s). After prepending them to the new entry, delete exactly these: `
        + `pending-note clear --notes ${res.notes.map((n) => n.name).join(',')} -->\n`
      : '<!-- no pending consumer-verification notes -->\n');
    return finishAndExit(0);
  }

  if (sub === 'write') {
    const sha = flag('--sha') || (() => {
      try { return run('git', ['rev-parse', '--short', 'HEAD']).trim(); } catch { return 'unknown'; }
    })();
    const text = readAllStdin();
    if (!text.trim()) {
      process.stderr.write('[pending-note] refusing to write an empty note (body is read from stdin)\n');
      return finishAndExit(2);
    }
    const p = writePendingNote(main, sha, text);
    process.stdout.write(`[pending-note] wrote ${p}\n`);
    return finishAndExit(0);
  }

  if (sub === 'clear') {
    const names = (flag('--notes') || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!names.length) {
      // Deliberately not "clear everything": a note written between the read
      // and this call must survive, or the fix reopens the defect one step on.
      process.stderr.write('[pending-note] --notes is required — pass exactly the names `pending-note read` printed\n');
      return finishAndExit(2);
    }
    const res = clearPendingNotes(main, names);
    process.stdout.write(`[pending-note] deleted ${res.deleted.length}`
      + (res.missing.length ? `, ${res.missing.length} not found: ${res.missing.join(', ')}` : '') + '\n');
    return finishAndExit(res.missing.length ? 1 : 0);
  }

  process.stderr.write('usage: worktree-preflight.mjs pending-note read|write|clear\n');
  return finishAndExit(2);
}

const _isCli = isInvokedAsScript(import.meta.url);
if (_isCli) {
  if (process.argv.includes('--selfcheck-relocation')) { console.log('OK'); process.exit(0); }
  if (process.argv[2] === 'pending-note') {
    pendingNoteMain(process.argv).catch((err) => {
      process.stderr.write(`[pending-note] fatal: ${err?.message || err}\n`);
      process.exit(1);
    });
  } else {
    process.stderr.write('usage: worktree-preflight.mjs pending-note read|write|clear\n');
    process.exit(2);
  }
}
