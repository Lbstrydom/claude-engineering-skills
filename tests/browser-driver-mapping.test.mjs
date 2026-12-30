import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = 'docs/audit/shared-references/browser-tool-detection.md';

// Read from VS Code 1.151.1's own tool registry: what each capability must name.
const EXPECTED = {
  navigate: ['openBrowserPage', 'navigatePage'], readText: ['readPage'], evaluate: ['runPlaywrightCode', 'page.evaluate'],
  click: ['clickElement'], type: ['typeInPage({text})'], keyboard: ['typeInPage({key})'], screenshot: ['screenshotPage'],
  wait: ['runPlaywrightCode', 'page.waitForSelector'], currentUrl: ['runPlaywrightCode', 'page.url()'],
};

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
  return caps.filter((cap) => !EXPECTED[cap]?.every((part) => (column[cap] ?? '').includes(part)));
}

describe('the browser contract names VS Code tools', () => {
  const md = fs.readFileSync(path.join(ROOT, FILE), 'utf8').replace(/\r\n/g, '\n');

  test('each of the nine capabilities names its own VS Code tool', () => {
    assert.deepEqual(gaps(md), []);
  });

  test('negative control: a role, another tool or none in a cell is a gap', () => {
    for (const cell of ["the host's click tool", '`readPage`', 'none']) {
      const broken = md.replace(/^(\| click \|[^|]*\|)[^|]*\|/m, `$1 ${cell} |`);
      assert.deepEqual(gaps(broken), ['click'], cell);
    }
  });

  test('a Playwright MCP timeout has a next step', () => {
    assert.match(md, /Playwright MCP times out/);
  });
});
