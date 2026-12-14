/**
 * @fileoverview Where solo-control keeps its files, how it names arms, and the shared git, policy, budget and call-ledger helpers every command uses.
 *
 * @module scripts/lib/solo-control/run-env
 */
import { createGateReviews } from './gate-reviews.mjs';
import { ShadowPassSchema, SHADOW_PASSES } from '../audit-shadow.mjs';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from '../child-process.mjs';
import { canonicaliseRemoteUrl } from '../repo-identity.mjs';
import { budgetVerdict } from './hardening-guards.mjs';
import { priceCeiling } from './cell-guards.mjs';
import { readLedger, computeCallId, appendLedgerRow, computeSpendId } from './ledger.mjs';
import { argOption, log } from '../cli-io.mjs';
import { loadRecipientPolicy } from './policy.mjs';
import { authorizeAll } from './run-guards.mjs';
import { costFromUsage, PRICING_VERSION } from '../model-pricing.mjs';

// The generation passes an arm runs — IMPORTED from audit-shadow.mjs, never
// re-derived. The previous line here was `PASS_PROMPTS keys minus quickfix`,
// written when quickfix was the only mechanical wave; `duplication` and
// `adjacency` were later added to PASS_PROMPTS as MECHANICAL waves (regex /
// index lookups, not model calls) and this file kept sending them to every
// model as paid LLM passes: 7 calls per chunk against a baseline of 5 — 40%
// over-spend AND a fairness break against the very apparatus the control
// exists to mirror. Found 2026-09-21 by a pre-spend expectedCells check
// reading 7 where the plan said 5. AGENTS.md names this trap ("a new
// mechanical wave must be declared in MECHANICAL_WAVES, or PASS_PROMPTS
// silently enrols it in the paid comparison"); the fix is one oracle.
export const { buildGateReviewPrompt, runGeminiReview, geminiUsageOrNull, runClaudeGateReview, runGptGateReview, runGeminiPass } = createGateReviews({ ShadowPassSchema });

export const PASSES = SHADOW_PASSES;

// Candidate local repo roots a ledger commit could live in. Always the current
// repo (cwd), plus any extra roots from SOLO_CONTROL_REPO_ROOTS (comma-separated
// absolute paths in your local .env) so a single source-repo catch-up can also
// sweep sibling repos' shadow commits (wine-cellar, ai-organiser). NO hardcoded
// machine paths — this is a public repo (personal paths live in .env).
export const REPO_ROOTS = Object.freeze([
  process.cwd(),
  ...((process.env.SOLO_CONTROL_REPO_ROOTS || '').split(',').map((s) => s.trim()).filter(Boolean)),
].filter((v, i, a) => a.indexOf(v) === i));

export const OUT_DIR = path.resolve('.audit-loop/solo-control');

export const BLIND_CSV = path.join(OUT_DIR, 'blind-adjudication.csv');

export const BLIND_MAP = path.join(OUT_DIR, '.blind-map.json'); // private — never open while labeling

export const STAGE_TYPE = 'audit-code'; // cold-diff is a code concept; plan-audit's subject is a doc, not a git diff

// exp-5 (docs/plans/reviewer-cost-value-experiment.md) — the ONE recipient-policy
// file every entry path (--corpus, --commits, discoverCommits) consults, and the
// shared call ledger every provider call appends to via recordCall().
// The env override exists ONLY so a test can point a real subprocess at an
// isolated fixture instead of mutating the committed file on disk — mutating a
// shared, committed file as a test fixture races every OTHER test file reading
// it concurrently (Node's test runner parallelises across files by default;
// this raced tests/solo-control-dispatch.test.mjs the first time it shipped).
export const RECIPIENT_POLICY_PATH = process.env.SOLO_CONTROL_RECIPIENT_POLICY_PATH
  ? path.resolve(process.env.SOLO_CONTROL_RECIPIENT_POLICY_PATH)
  : path.resolve('docs/experiments/audit-effectiveness/recipient-policy.json');

export const CALL_LEDGER_PATH = path.join(OUT_DIR, 'call-ledger.jsonl');

/** Per-solo-arm findings file. One per author model so Sonnet + Fable can coexist
 * as SEPARATE solo arms (S-sonnet, S-fable) compared against A/B/C — the cost-
 * frontier three-way. */
export const sFindingsPath = (label) => {
  // an operator-supplied --label becomes a filename: refuse separators and dot-segments rather than write outside OUT_DIR
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(String(label)) || String(label).includes('..')) throw new Error(`invalid arm label ${JSON.stringify(label)} — letters, digits, . _ + - only`);
  return path.join(OUT_DIR, `S-findings-${label}.json`);
};

export const listSFindings = () => (fs.existsSync(OUT_DIR) ? fs.readdirSync(OUT_DIR).filter((f) => /^S-findings-.+\.json$/.test(f)) : []);

/** Short, stable arm label for a resolved model id (used ONLY in the private map,
 * never in the blind CSV — so it can name the model without breaking blindness). */
export function armLabelFor(model, override) {
  if (override) return override;
  if (/fable/i.test(model)) return 'S-fable';
  if (/sonnet/i.test(model)) return 'S-sonnet';
  if (/opus/i.test(model)) return 'S-opus';
  if (/haiku/i.test(model)) return 'S-haiku';
  return 'S';
}

export const EXTERNAL_ARMS = Object.freeze(['A', 'B', 'C']);

// ── small utils ──────────────────────────────────────────────────────────────

export function git(root, args) {
  // Capture (not inherit) stderr so a benign `cat-file -e` miss doesn't leak
  // git's "fatal: not a valid object" to our stderr; the throw still carries it.
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

export function tryGit(root, args) {
  try { return git(root, args); } catch { return null; }
}

/** Canonical `repoIdentity` (e.g. "github.com/x/wine") for a repo root, in the
 * exact form recipient-policy.json keys on. `null` for no/unresolvable remote
 * — assertRecipientAllowed then refuses (absence means refuse), never a crash. */
export function repoIdentityFor(root) {
  return canonicaliseRemoteUrl(tryGit(root, ['config', '--get', 'remote.origin.url'])?.trim() || null);
}

/** The `owner/repo` slug of the local root holding `commit`'s origin remote, the spelling `audit_repos.name` uses. */
export function repoSlugFor(root) {
  return repoIdentityFor(root)?.split('/').slice(-2).join('/') ?? null;
}

/**
 * Append one row to the shared exp-5 call ledger (docs/plans/reviewer-cost-
 * value-experiment.md §2) — every provider call this file makes for exp-5
 * arms goes through this ONE helper so a caller can never forget a row.
 * Derives costUsd from `usage` + `resolvedModel` via costFromUsage — never
 * hand-computed, so an unpriced model stays null-honest rather than reading
 * as free. `sharedBy` marks a row credited to more than one arm; it is
 * written by the SHARER (creditSharedPassRows, from a --gate-only run), never
 * guessed by the arm that first paid for the call.
 */
/**
 * The exp-5 budget ceiling (plan §8: "$350 API, enforced from the call
 * ledger's running Σ costUsd at preflight of each cell"). Reads the SHARED
 * ledger — every arm's spend, each callId once — so the cap is experiment-wide,
 * not per-invocation. Returns the spend when the ceiling is breached, else
 * null. An unpriced row cannot be summed, so `complete:false` is reported
 * alongside: the floor is then a floor, and the caller logs that.
 */
export function budgetBreached(budgetUsd) {
  return budgetVerdict(readLedger(CALL_LEDGER_PATH), budgetUsd);
}

/** Parse a validated numeric option or exit 2 — the value reaches a loop increment, a slice width or a spend ceiling. */
export function optOrDie(fn, flag, dflt) { try { return fn(argOption(flag, dflt), flag); } catch (err) { log(`FATAL: ${err.message}`); process.exit(2); } }

/** Load the recipient policy at the top of any command that sends a diff anywhere; a missing/malformed file is an operator setup error. */
export function policyOrDie() { try { return loadRecipientPolicy(RECIPIENT_POLICY_PATH); } catch (err) { log(`FATAL: recipient policy unavailable (${err.message})`); process.exit(2); } }

/** Authorize every model a commit's diff is about to reach, for the repo that holds it → null if cleared, else the refusal text. */
export function refusedFor(models, root, policy) {
  try { authorizeAll(models, repoIdentityFor(root), policy); return null; } catch (err) { return err.message; }
}

export function recordCall({ arm, sharedBy = null, unit = null, commit, purpose, pass, chunkIndex, repeatIndex, resolvedModel, recipient, usage, state, usageUnknown = false, timedOutUsage = null }) { // usageUnknown: a reply CAME BACK billed but reported no usable usage → a usage-bearing, unpriced row (unmeasured), never null
  const callId = computeCallId({ commit, purpose, pass, chunkIndex, repeatIndex, resolvedModel, unit });
  // A row holding a timed-out call has no true price: `costUsd` null (unmeasured for scoring), the worst case for the budget.
  const priced = usage && !usageUnknown && !timedOutUsage ? costFromUsage(usage, resolvedModel) : null;
  const costCeilingUsd = timedOutUsage && !usageUnknown ? priceCeiling(usage, timedOutUsage, resolvedModel, costFromUsage) : null;
  return appendLedgerRow(CALL_LEDGER_PATH, {
    callId, spendId: computeSpendId(callId), arm, sharedBy, commit, unit, repeat: repeatIndex, chunk: chunkIndex, pass, purpose,
    resolvedModel, recipient,
    costCeilingUsd,
    usage: usageUnknown || (timedOutUsage && !usage) ? {} : usage ? { input_tokens: usage.input_tokens ?? usage.prompt_tokens ?? 0, output_tokens: usage.output_tokens ?? usage.completion_tokens ?? 0 } : null,
    costUsd: priced?.priced && !priced.unmeterable ? priced.totalUsd : null,
    pricingVersion: priced?.priced && !priced.unmeterable ? PRICING_VERSION : null,
    state,
  });
}
