/** Source text for the look-alike tests: small repos as { path: text }. Expected scores in the tests were computed from these. */

export const PARSE_ROWS = `export function parseRows(text) {
  const rows = [];
  for (const line of text.split('\\n')) {
    if (!line.trim()) continue;
    const cells = line.split(',').map((c) => c.trim());
    rows.push(cells);
  }
  return rows;
}
`;

/** The same job under another name, other local names and one extra statement. */
export const READ_TABLE = `export function readTable(source) {
  const table = [];
  for (const row of source.split('\\n')) {
    if (!row.trim()) continue;
    const fields = row.split(',').map((f) => f.trim());
    if (fields.length === 0) continue;
    table.push(fields);
  }
  return table;
}
`;

/** Exact copy of PARSE_ROWS apart from local names. */
export const PARSE_ROWS_RENAMED = `export function parseRows(input) {
  const out = [];
  for (const ln of input.split('\\n')) {
    if (!ln.trim()) continue;
    const parts = ln.split(',').map((c) => c.trim());
    out.push(parts);
  }
  return out;
}
`;

export const SUM_PRICES = `export function sumPrices(items, taxRate) {
  let total = 0;
  for (const item of items) {
    total += item.price * item.qty;
  }
  const tax = total * taxRate;
  return { total, tax, gross: total + tax };
}
`;

export const FORMAT_DATE = `export function formatDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const stamp = y + '-' + m + '-' + day;
  return stamp;
}
`;

/** Wrapper: calls parseRows and does little else. */
export const PARSE_ROWS_TWICE = (call) => `export function loadRows(text) {
  const rows = [];
  for (const line of text.split('\\n')) {
    if (!line.trim()) continue;
    const cells = line.split(',').map((c) => c.trim());
    rows.push(cells);
  }
  ${call ? 'return parseRows(rows.join(\'\\n\'));' : 'return rows;'}
}
`;

/** Three functions that differ in exactly one literal: not identical. */
export const CHECK_WITH = (literal) => `export function check${literal.kind}(value) {
  const seen = [];
  for (const v of value) {
    if (v.status === ${literal.text}) seen.push(v);
  }
  const out = seen.map((v) => v.id);
  return out.length > 0 ? out : null;
}
`;
