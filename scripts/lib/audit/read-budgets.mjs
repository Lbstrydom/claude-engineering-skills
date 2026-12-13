/**
 * @fileoverview How much of the code each pass reads, in characters. One table, so a budget is changed in one place.
 *
 * @module scripts/lib/audit/read-budgets
 */
const budget = (maxPerFile, maxTotal) => Object.freeze({ maxPerFile, maxTotal });

export const READ_BUDGETS = Object.freeze({
  'shared-context': budget(6000, 20000),
  structure: budget(2000, 30000),
  wiring: budget(8000, 60000),
  'be-routes': budget(8000, 60000),
  'be-services': budget(8000, 80000),
  backend: budget(8000, 80000),
  frontend: budget(10000, 80000),
  sustainability: budget(4000, 60000),
  quickfix: budget(4000, 60000),
  /** Not a pass: proves the resolved subject files render to something before any prompt is sent. */
  'subject-probe': budget(200, 4000),
  'map-unit': budget(10000, 80000),
});

/** Per-file characters counted when deciding whether a file set needs map-reduce. */
export const MAP_SIZE_PROBE_CHARS = READ_BUDGETS['map-unit'].maxPerFile;

/** Size of one map-reduce unit, in estimated tokens. */
export const MAP_UNIT_TOKENS = 30000;
