/**
 * @fileoverview The ONE matcher for AI-assistant `Co-authored-by:` lines (docs/plans/strip-ai-coauthor-lines.md).
 *
 * A line is an AI line only when its NAME and its ADDRESS both match a known identity: a person named Claude keeps
 * their credit, and so does anyone this table does not know. Leaf module (no imports): the commit-msg hook loads it.
 *
 * @module scripts/lib/ai-coauthor
 */

/** A GitHub no-reply address for one of these account logins. */
const gh = (logins) => new RegExp(`^(\\d+\\+)?(${logins})@users\\.noreply\\.github\\.com$`, 'i');

const AI_IDENTITIES = [
  { name: /^(claude|opus|sonnet|haiku|fable)\b/i, emails: [/^noreply@anthropic\.com$/i, gh('claude\\[bot\\]')] },
  { name: /^(github )?copilot\b/i, emails: [/^copilot@github\.com$/i, gh('copilot|copilot\\[bot\\]|copilot-swe-agent\\[bot\\]')] },
  { name: /^(openai|codex|chatgpt)\b/i, emails: [/^noreply@openai\.com$/i, gh('codex|chatgpt-codex-connector\\[bot\\]')] },
  { name: /^(gemini|google-labs-jules|jules)\b/i, emails: [/^noreply@google\.com$/i, gh('gemini-code-assist\\[bot\\]|google-labs-jules\\[bot\\]')] },
  { name: /^cursor\b/i, emails: [/^cursoragent@cursor\.com$/i] },
  { name: /^aider\b/i, emails: [/^noreply@aider\.chat$/i] },
  { name: /^devin\b/i, emails: [gh('devin-ai-integration\\[bot\\]')] },
];

const LINE_RE = /^co-authored-by[ \t]*:[ \t]*([^<>]*?)[ \t]*<([^<>]*)>[ \t]*$/i;

export function isAiIdentity(name, email) {
  const n = String(name ?? '').trim();
  const e = String(email ?? '').trim();
  return AI_IDENTITIES.some((id) => id.name.test(n) && id.emails.some((re) => re.test(e)));
}

function isAiLine(line) {
  const m = LINE_RE.exec(line.replace(/\r?\n$/, ''));
  return !!m && isAiIdentity(m[1], m[2]);
}

const dropAiLines = (text) => String(text).split(/(?<=\n)/).filter((l) => !isAiLine(l)).join('');

/**
 * Remove AI co-author lines from a whole commit message; every other byte is kept. Returns the input unchanged when
 * nothing but blank and comment (`#` or `;`) lines would be left: git aborts an empty message, and this must never
 * stop a commit.
 */
export function stripAiCoAuthors(text) {
  const source = String(text);
  const kept = dropAiLines(source);
  if (kept === source) return source;
  return kept.split('\n').some((l) => l.trim() !== '' && !/^[#;]/.test(l)) ? kept : source;
}

/**
 * The squash body to supply instead of GitHub's default, or null when the default carries no AI line. GitHub adds
 * commit messages (their lines included) and a co-author line for every commit author who is not the PR author, so
 * clean messages are not enough when an AI identity authored a commit.
 *
 * @param {{commits: Array<object>, body?: string, author?: {login?: string}}} view `gh pr view --json commits,body,author`
 * @param {string} setting the repo's `squash_merge_commit_message`
 * @returns {string|null}
 */
export function squashBodyOverride(view, setting) {
  const commits = view?.commits ?? [];
  const authors = commits.flatMap((c) => c.authors ?? []);
  // Judge what GitHub would use under this setting. Fragments may become empty: the subject carries the commit.
  const source = setting === 'PR_BODY' ? [view?.body] : setting === 'BLANK' ? [] : commits.map((c) => c.messageBody);
  const dirty = source.some((t) => dropAiLines(t ?? '') !== String(t ?? ''));
  if (!dirty && !authors.some((a) => isAiIdentity(a.name, a.email))) return null;

  const clean = (t) => dropAiLines(String(t ?? '').replace(/\r\n/g, '\n')).trim();
  let body = '';
  if (setting === 'PR_BODY') body = clean(view.body);
  else if (setting !== 'BLANK') {
    body = commits.length === 1
      ? clean(commits[0].messageBody)
      : commits.map((c) => [`* ${c.messageHeadline}`, clean(c.messageBody)].filter(Boolean).join('\n\n')).join('\n\n');
  }
  // The credit GitHub would have added for the people (and Dependabot) who wrote commits: ours replaces its list.
  const credits = new Map();
  for (const a of authors) {
    if (!a.email || isAiIdentity(a.name, a.email) || (a.login && a.login === view.author?.login)) continue;
    const credited = body.split('\n').some((l) => LINE_RE.exec(l)?.[2].toLowerCase() === a.email.toLowerCase());
    if (!credited) credits.set(a.email.toLowerCase(), `Co-authored-by: ${a.name} <${a.email}>`);
  }
  const parts = [body, [...credits.values()].join('\n')].filter(Boolean);
  return parts.length ? `${parts.join('\n\n')}\n` : '';
}
