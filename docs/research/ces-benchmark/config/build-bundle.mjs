/**
 * Build the CES bundle of docs/plans/ces-benchmark.md §2.3: run the pinned install.mjs on an empty Python project and
 * record what it wrote. Runs inside a throwaway container, never on the host.
 *
 * Usage: node build-bundle.mjs CES_SOURCE_DIR OUT_DIR
 * Writes OUT_DIR/files/ (the installed tree), OUT_DIR/manifest.json (path and SHA-256 of every file, sorted) and
 * OUT_DIR/exclude.txt (the ignore lines the installer adds, kept out of the project's own .gitignore, D12).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const [source, out] = process.argv.slice(2);
if (!source || !out) { process.stderr.write('usage: node build-bundle.mjs CES_SOURCE_DIR OUT_DIR\n'); process.exit(2); }
const project = path.join(out, 'files');
fs.mkdirSync(project, { recursive: true });
const own = { 'pyproject.toml': '[project]\nname = "empty"\nversion = "0"\n' };
for (const [name, text] of Object.entries(own)) fs.writeFileSync(path.join(project, name), text);
execFileSync('git', ['init', '-q'], { cwd: project });
execFileSync('node', [path.join(source, 'install.mjs'), project, '--yes'], { stdio: ['ignore', 2, 2] });

const exclude = fs.readFileSync(path.join(project, '.gitignore'), 'utf8');
if (!exclude.includes('scripts/.claude-skills/')) throw new Error('the installer wrote no ignore lines: its output has changed');
fs.writeFileSync(path.join(out, 'exclude.txt'), exclude);
for (const name of ['.git', '.gitignore', ...Object.keys(own)]) fs.rmSync(path.join(project, name), { recursive: true, force: true });

const manifest = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.isFile()) manifest.push({ path: path.relative(project, full).split(path.sep).join('/'), sha256: createHash('sha256').update(fs.readFileSync(full)).digest('hex') });
    else throw new Error(`the bundle may hold plain files only: ${full}`);
  }
};
walk(project);
manifest.sort((a, b) => (a.path < b.path ? -1 : 1));
for (const need of ['.claude/skills/cycle/SKILL.md', 'scripts/.claude-skills/openai-audit.mjs']) {
  if (!manifest.some((f) => f.path === need)) throw new Error(`the bundle lacks ${need}`);
}
fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest)}\n`);
process.stdout.write(`${manifest.length} files\n`);
