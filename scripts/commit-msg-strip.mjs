#!/usr/bin/env node
/**
 * @fileoverview The `commit-msg` hook's body: remove AI-assistant co-author lines from the message file.
 * It NEVER fails a commit: every path exits 0, and a file it cannot read or write is left as it was.
 *
 * Usage: node scripts/commit-msg-strip.mjs .git/COMMIT_EDITMSG
 *
 * @module scripts/commit-msg-strip
 */
import fs from 'node:fs';
import { stripAiCoAuthors } from './lib/ai-coauthor.mjs';
import { isInvokedAsScript } from './lib/cli-entry.mjs';

function main(file) {
  if (!file || file.startsWith('-')) {
    process.stdout.write('Usage: node scripts/commit-msg-strip.mjs .git/COMMIT_EDITMSG\n');
    return;
  }
  try {
    // latin1 maps every byte to one character and back, so an encoding git allows survives untouched.
    const before = fs.readFileSync(file, 'latin1');
    const after = stripAiCoAuthors(before);
    if (after !== before) fs.writeFileSync(file, after, 'latin1');
  } catch (e) {
    process.stderr.write(`commit-msg-strip: message left as it was (${e.code ?? e.message})\n`);
  }
}

if (isInvokedAsScript(import.meta.url)) main(process.argv[2]);
