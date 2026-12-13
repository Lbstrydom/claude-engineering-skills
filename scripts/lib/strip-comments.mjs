/**
 * @fileoverview Comment stripping for source scans (`check-cli-flags`, `check-emit-exit-agreement`, the gate path scope). A
 * library of its own so a gate can use it without importing a CLI whose path list and child_process import become its own
 * edges.
 *
 * The comment ranges come from a real parser. A hand-written scanner needs to know a regex literal from a division and a
 * template interpolation from a string, and each rule it guessed at left a way to hide code from a gate.
 *
 * @module scripts/lib/strip-comments
 */
import { parse } from '@babel/parser';

const PARSE_OPTIONS = Object.freeze({
  sourceType: 'module',
  errorRecovery: true,
  allowReturnOutsideFunction: true,
  allowAwaitOutsideFunction: true,
  allowHashBang: true,
  attachComment: false,
});

/**
 * `src` with every `//` and block comment removed; strings, templates and regex literals untouched, line numbers kept.
 *
 * THROWS on source the parser cannot read. A scan must not judge text it could not separate from its comments: every
 * caller turns the throw into a failed gate or a full run.
 *
 * @param {string} src
 * @returns {string}
 */
export function stripComments(src) {
  const text = String(src);
  const { comments } = parse(text, PARSE_OPTIONS);
  let out = '';
  let at = 0;
  for (const c of comments ?? []) {
    out += text.slice(at, c.start);
    // A block comment leaves a space, so tokens do not fuse, and its newlines, so later line numbers hold.
    if (c.type === 'CommentBlock') out += ' ' + text.slice(c.start, c.end).replace(/[^\n]/g, '');
    at = c.end;
  }
  return out + text.slice(at);
}
