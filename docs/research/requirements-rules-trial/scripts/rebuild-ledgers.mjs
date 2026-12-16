// Rebuild the trial's three ledgers from the committed ledger at 34d62d5a plus `refreshed-rules.json`.
//
//   git show 34d62d5a:.requirements/ledger.json > ledger-today.json
//   node scripts/rebuild-ledgers.mjs <folder with ledger-today.json, refreshed-rules.json and groups.json>
//
// Writes, into that folder: ledger-refreshed.json (`today` with the 29 re-read files' rules replaced by `refreshed-rules.json`) and
// ledger-all.json (`refreshed` with every `inferred-only` rule of the 28 tested files marked `active`: the arm called `all`).
// `refreshed-rules.json` exists because a model wrote those rules and they cannot be made again; the other 4,000 rules are
// the committed ledger. Both outputs are written the way the trial wrote them (2-space JSON), so `sha256` of each
// file matches the one in the README.
import fs from 'node:fs';
import path from 'node:path';

const dir = process.argv[2];
if (!dir) throw new Error('usage: rebuild-ledgers.mjs <folder>');
const J = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
const today = J('ledger-today.json');
const re = J('refreshed-rules.json');
const tested = new Set(J('groups.json').flat());
const reread = new Set(re.files);
const touches = (r) => r.provenance.some((p) => reread.has(p.file));

const refreshed = {
  ...today,
  generatedAt: re.generatedAt, commitSha: re.commitSha, extractionSourceSha: re.extractionSourceSha,
  requirements: [...today.requirements.filter((r) => !touches(r)), ...re.rules].sort((a, b) => a.id.localeCompare(b.id)),
  identityAliases: re.identityAliases,
};
const all = {
  ...refreshed,
  requirements: refreshed.requirements.map((r) => (r.status === 'inferred-only' && r.provenance.some((p) => tested.has(p.file)) ? { ...r, status: 'active' } : r)),
};
// ledger-all.json was written without a trailing newline; keep that so the bytes match.
for (const [name, ledger, end] of [['ledger-refreshed.json', refreshed, '\n'], ['ledger-all.json', all, '']]) {
  fs.writeFileSync(path.join(dir, name), `${JSON.stringify(ledger, null, 2)}${end}`);
  process.stdout.write(`${name}: ${ledger.requirements.length} rules\n`);
}
