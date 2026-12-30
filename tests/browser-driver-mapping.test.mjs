import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'docs/audit/shared-references/browser-tool-detection.md';

// Read from VS Code 1.151.1's own tool registry.
const VSCODE_TOOLS = ['openBrowserPage', 'navigatePage', 'readPage', 'screenshotPage',
  'clickElement', 'typeInPage', 'runPlaywrightCode'];

/** The `copilot-browser` cell of each row in the §6 operation mapping. */
function vscodeColumn(md) {
  const section = md.split('## 6. Operation mapping')[1]?.split('\n## ')[0] ?? '';
  const rows = section.split('\n').filter((l) => l.startsWith('|'))
    .map((l) => l.replaceAll('\\|', '/').split('|').slice(1, -1).map((c) => c.trim()));
  const col = rows[0]?.findIndex((c) => c === '`copilot-browser`') ?? -1;
  return Object.fromEntries(rows.slice(2).map((r) => [r[0], r[col] ?? '']));
}

function gaps(md) {
  const caps = md.match(/host-contract: browser-driver; caps=([\w,]+)/)[1].split(',');
  const column = vscodeColumn(md);
  return caps.filter((cap) => {
    const cell = column[cap] ?? '';
    return !(cell === 'none' || VSCODE_TOOLS.some((t) => cell.includes(`\`${t}`)));
  });
}

describe('the browser contract names VS Code tools', () => {
  const md = fs.readFileSync(path.join(ROOT, FILE), 'utf8').replace(/\r\n/g, '\n');

  test('each of the nine capabilities names a VS Code tool or says none', () => {
    assert.deepEqual(gaps(md), []);
  });

  test('negative control: a cell naming only a role is a gap', () => {
    const broken = md.replace(/^(\| click \|[^|]*\|)[^|]*\|/m, "$1 the host's click tool |");
    assert.ok(gaps(broken).includes('click'));
  });

  test('page JavaScript goes through page.evaluate, and a Playwright MCP timeout has a next step', () => {
    assert.match(vscodeColumn(md).evaluate, /page\.evaluate/);
    assert.match(md, /Playwright MCP times out/);
  });
});
