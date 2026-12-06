/**
 * @fileoverview Compact one-line-per-report view for `upstream list --summary` (a1949097): id prefix, state, severity, repo,
 * title. For de-duplicating before a report, where `--worksheet` is too long and the default JSON carries every body (30 KB for
 * 7 rows). PowerShell-safe, no JSON, no angle brackets.
 * @module scripts/lib/upstream/render-summary
 */
// Report text is consumer-authored: strip C0/C1 controls (an OSC 52 or CSI sequence in a title would otherwise reach the terminal).
const clean = (v) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
const cell = (v, n) => clean(v ?? '-').slice(0, n).padEnd(n);
const oneLine = (t) => clean(t).split(/\s+/).filter(Boolean).join(' ').slice(0, 110);

export function renderSummary(rows, { state = 'open' } = {}) {
  if (!rows.length) return `No ${state} upstream issues.`;
  const lines = [`Upstream issues (${state}) - ${rows.length} shown`, '',
    `${cell('id', 8)}  ${cell('state', 8)}  ${cell('sev', 6)}  ${cell('repo', 22)}  title`];
  for (const r of rows) {
    lines.push(`${cell(r.id, 8)}  ${cell(r.state ?? state, 8)}  ${cell(String(r.severity ?? '-').toLowerCase(), 6)}  ${cell(r.repo_name ?? r.repo_id, 22)}  ${oneLine(r.title)}`);
  }
  return lines.join('\n');
}
