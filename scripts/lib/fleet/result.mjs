/**
 * @fileoverview The fleet commands' result envelope constructors. Dependency-free, so a module that only needs to
 * report an outcome does not import the command orchestration (`commands.mjs` re-exports these).
 * @module scripts/lib/fleet/result
 */
export const ok = (extra) => ({ ok: true, code: 'ok', ...extra });
export const refused = (reason, extra = {}) => ({ ok: false, code: 'refused', reason, text: `REFUSED: ${reason}`, ...extra });
/** Nothing blocks, but something was not measured (exit 5). */
export const unmeasured = (reason, extra = {}) => ({ ok: false, code: 'unmeasured', reason, text: `NOT MEASURED: ${reason}`, ...extra });
export const failed = (reason, extra = {}) => ({ ok: false, code: 'error', reason, text: `ERROR: ${reason}`, ...extra });
