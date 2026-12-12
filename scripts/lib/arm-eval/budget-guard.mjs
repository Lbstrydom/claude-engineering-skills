/**
 * @fileoverview Arm-eval spend cap: validated, then ENFORCED (reserve before each model call, reconcile after).
 *
 * The cap used to be checked only for `null`, and nothing read the value afterwards. This guard reuses the one price seam
 * (`model-pricing.mjs`: `costForBudget`, `toEur`), so there is no second price table. It is a SERIAL reservation: `reserve` is
 * synchronous (no await between the check and the charge), so two concurrent callers inside one arm cannot both pass the same headroom.
 * Any future true parallelism across sessions must lock the accumulator.
 *
 * Refusals are STRUCTURED stops (`budget-exhausted`, `budget-unenforceable`), never model failures: a producer that swallows a thrown
 * error as `conformant:false` would score the arm on a stop that was not its fault, so `BudgetStop` carries `budgetStop` and the
 * producers rethrow it. An unknown bound refuses rather than guesses: an unpriced model, a call with no positive `max_tokens`, or the
 * `cli` backend (which accepts and ignores `max_tokens`) has no upper bound to reserve.
 *
 * @module scripts/lib/arm-eval/budget-guard
 */
import { costForBudget, toEur, isPriced } from '../model-pricing.mjs';

/** A PROVEN upper bound, not a ratio: no tokenizer emits more than one token per UTF-8 byte, so bytes bound tokens for any text in any script.
 *  Plus a fixed allowance for message framing. Over-reserves several-fold on prose; `reconcile` frees the difference once usage is reported. */
export const FRAMING_TOKENS = 512;
export const estimateInputTokens = (...texts) => FRAMING_TOKENS + texts.reduce((n, t) => n + Buffer.byteLength(String(t ?? ''), 'utf8'), 0);

export class BudgetStop extends Error {
  constructor(state, reason) {
    super(`[arm-eval budget] ${state}: ${reason}`);
    this.name = 'BudgetStop';
    this.budgetStop = state;
    this.state = state;
    this.reason = reason;
  }
}

/** @param {unknown} cap @returns {{ok:true}|{ok:false, reason:string}} */
/** A diagnostic that cannot throw (BigInt and circular values break JSON.stringify). */
const describeValue = (v) => { try { return typeof v === 'bigint' ? `${v}n` : (JSON.stringify(v) ?? String(v)); } catch { return Object.prototype.toString.call(v); } };

export function validateBudgetCap(cap) {
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) return { ok: false, reason: `budgetCapEur must be a finite number > 0 (got ${describeValue(cap)})` };
  return { ok: true };
}

/**
 * @param {{capEur:number}} opts a cap already accepted by validateBudgetCap
 */
export function createBudgetGuard({ capEur }) {
  const v = validateBudgetCap(capEur);
  if (!v.ok) throw new RangeError(v.reason);
  let settledEur = 0;
  let seq = 0;
  let stop = null;
  const open = new Map();
  const heldEur = () => { let n = 0; for (const r of open.values()) n += r.eur; return n; };
  const refuse = (state, reason) => { stop = stop ?? { state, reason }; return { ok: false, state: stop.state, reason: stop.reason }; };

  return {
    /** @returns {{ok:true, reservationId:string, reservedEur:number}|{ok:false, state:string, reason:string}} */
    reserve({ model, inputTokens, maxTokens, backend = 'sdk' }) {
      if (stop) return { ok: false, state: stop.state, reason: stop.reason };   // once stopped, the session stays stopped
      if (backend === 'cli') return refuse('budget-unenforceable', 'the cli backend ignores max_tokens, so no output bound exists');
      if (typeof model !== 'string' || !isPriced(model)) return refuse('budget-unenforceable', `no price entry for model ${JSON.stringify(model)}`);
      if (!Number.isFinite(maxTokens) || maxTokens <= 0) return refuse('budget-unenforceable', 'the call sets no positive max_tokens');
      if (!Number.isFinite(inputTokens) || inputTokens < 0) return refuse('budget-unenforceable', 'the input size is unknown');
      const eur = toEur(costForBudget({ input_tokens: inputTokens, output_tokens: maxTokens }, model).totalUsd);
      if (!Number.isFinite(eur)) return refuse('budget-unenforceable', `the reservation for ${model} is not finite`);
      if (settledEur + heldEur() + eur > capEur) return refuse('budget-exhausted', `reserving EUR ${eur.toFixed(4)} would pass the EUR ${capEur} cap (spent+held EUR ${(settledEur + heldEur()).toFixed(4)})`);
      const reservationId = `r${++seq}`;
      open.set(reservationId, { eur, model });
      return { ok: true, reservationId, reservedEur: eur };
    },
    /** All-or-nothing: reserve every item or none. A refusal stops the session (as `reserve` does) and holds nothing. */
    reserveBatch(items) {
      const made = [];
      for (const it of items) {
        const r = this.reserve(it);
        if (!r.ok) { for (const m of made) open.delete(m.reservationId); return r; }
        made.push(r);
      }
      return { ok: true, reservations: made };
    },
    /** Replace the reservation with the call's reported cost. Missing/unmeterable usage keeps the FULL reservation charged, never zero. */
    reconcile(reservationId, usage) {
      const r = open.get(reservationId);
      if (!r) return;
      open.delete(reservationId);
      const actual = costForBudget(usage, r.model);
      const eur = toEur(actual.totalUsd);
      settledEur += (actual.unmeterable || !Number.isFinite(eur)) ? r.eur : eur;   // an actual above the reservation is charged as it is
    },
    spentEur: () => settledEur + heldEur(),
    capEur,
    stopState: () => stop,
  };
}
