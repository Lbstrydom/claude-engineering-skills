---
name: explain
description: |
  Explain WHY a piece of code is structured the way it is. Pick by INPUT: a
  TOPIC to survey comes here ("have we touched rate limiting?"); a CLAIM to
  test goes to /investigate ("that landed in July" — it uses --history as one
  of its instruments). Synthesises architectural-memory similar-symbols, git
  history (blame + commits + PR context), AGENTS.md/CLAUDE.md principles, and
  any plan documents that mention the target. Useful for onboarding ("why is
  this here?"), debugging ("why is X structured this way and not Y?"), and
  refactoring ("can I change this safely or is there hidden context?"). Invoke
  on the question's shape, don't pre-check the target exists first — Step 0
  validates it and reports cleanly if missing; don't Grep/Glob and answer
  directly instead.
  Triggers on: "why is this", "explain this code", "why does this exist",
  "what is this for", "/explain", "give me context on".
  Full command syntax: see the Usage section in this skill.
---

# Code Explainer

> **This skill's last line is an end marker naming the skill between em-dashes, after
> the Reference files table.** If that last line is not in your context (context
> compaction keeps only the start of a skill), re-read
> `.claude/skills/explain/SKILL.md` in full before continuing — the later steps still apply.
> After a compaction, find the step you were on; if its phase reference is not in your
> context, re-read it.

> **Worktree preflight** — in a linked git worktree of a consumer repo the
> gitignored `scripts/.claude-skills/` tree is absent (`git worktree add` does
> not populate it), so commands that use it die on `MODULE_NOT_FOUND`. Run
> `node scripts/hydrate-bootstrap.mjs` first; if that file is absent,
> `references/worktree-preflight.md` says how to get it. Keys are not copied:
> put them in `~/.audit-loop.env`, which every worktree reads.

> **Not found by search is not missing**: VS Code's file search skips git-ignored folders, and synced tooling lives in one. Run
> the commands below; only a "cannot find module" error naming that very script means it is absent.

## Usage

```
Usage:
  /explain <file>                       — Explain the file's purpose + history
  /explain <file>:<line>                — Explain a specific line/section
  /explain <symbol-name>                — Find + explain a function/class by name
  /explain <file>:<line> --depth=full   — Include full neighbourhood + all blame
  /explain --history "<topic>"          — "Did we already solve this?" — cross-source search
```

Multi-source synthesiser for "why is this here?" questions. Given a
target (file, file:line, or symbol name), gathers context from four
sources and produces one coherent explanation.

**This skill does NOT modify code.** Read-only — gathers + synthesises.

---

## Step 0 — Parse Target

Input shapes:

| Input | Action |
|---|---|
| `<file>` (e.g., `scripts/openai-audit.mjs`) | Whole-file mode — explain purpose + history |
| `<file>:<line>` (e.g., `scripts/openai-audit.mjs:412`) | Section mode — explain the symbol containing that line |
| `<symbol-name>` (e.g., `runMultiPassCodeAudit`) | Symbol mode — find the file:line via architectural-memory + Grep, then explain |
| `--history "<topic>"` | **History mode** — "did we already solve this?" — jump to §History Mode below; skip Steps 1–5 |

Validate the file exists (file/section/symbol modes only). If symbol mode
+ symbol not found, exit with "Symbol '<name>' not found in repo via
architectural-memory or grep — narrow the query (try `<file>:<line>`)."

---

## History Mode — `--history "<topic>"`

When the input is `--history "<topic>"` (e.g. `/explain --history "rate limiting"`),
the question is "have we touched this before?" rather than "why is this here?"
Skip the file-shaped Steps 1–5 and run the cross-source aggregator instead.

### Invocation

```bash
node scripts/explain-history.mjs --topic "rate limiting"
```

Optional flags: `--since "GIT-SINCE-DATE"`, `--paths "CSV-OF-PATHS"`, `--limit N`.

Add `--skip-arch` when the cloud is offline or when the user wants
faster local-only search.

The aggregator searches git log (three passes, incl. `-G` so moves are not
missed), architectural memory, plan documents and the brainstorm session ledger,
and returns one JSON document with per-source results plus a chronological
timeline. Render it as a Markdown digest: the helper's `summary` verbatim, a
most-recent-first timeline, then per-source tables — omit empty source-sections;
an empty timeline reads "No prior touches found — this appears to be new ground."
→ `references/history-mode.md` — read when running `--history`, for the source
detail, the exact digest template and how to read the result.

**Output rules** — same as §Output rules below: read-only, and every claim in the
digest maps to one of the four source sections. Cost: `~$0.0003` for the
arch-memory embedding (skipped when `--skip-arch` or cloud is offline); the other
three sources are local-only.

---

## Step 1 — Gather Architectural-Memory Context

**Before Step 1, read `references/arch-memory.md`** — the three `cross-skill.mjs` calls
(neighbourhood, domain, callers) and the deterministic cross-domain reach rule. If
Supabase is offline, skip all three and note `[arch-memory: unavailable]` in the output.

---

## Step 2 — Gather Git History

```bash
FILE=scripts/lib/*.mjs   # the file you're explaining
LINE=42                        # the line, if one was specified — omit -L flags otherwise

# Who wrote it + when (last 5 lines of context if line is specified)
git blame -L $LINE,+5 "$FILE"

# When the file was created + changed (last 10 commits)
git log --oneline -10 -- "$FILE"

# Recent commits that touched the symbol (if line known)
# NOTE: use git's native +offset syntax — git does NOT evaluate "LINE+10"
# arithmetic in -L. Pass +10 directly so git computes line + 10 internally
# (Gemini-R1-G4 fix).
git log -L $LINE,+10:"$FILE" --oneline | head -10

# PR context (if gh CLI available)
LAST_COMMIT=$(git log -1 --format=%H -- "$FILE")
gh api "repos/{owner}/{repo}/commits/$LAST_COMMIT/pulls" --jq '.[].title' 2>/dev/null
```

Extract:
- **Author + date** of the most recent change to this section
- **Commit message** that introduced the section (often has the WHY)
- **PR title** if available (often has the requirement / bug context)
- **Co-evolution** — files frequently changed together (signals coupling)

---

## Step 3 — Find Principle Citations

Search AGENTS.md, CLAUDE.md, and any docs/plans/*.md for mentions of:
- The file path
- The symbol name
- Patterns this code uses (e.g., "single source of truth", "graceful degradation" — these often have explicit citations near the relevant code)

```bash
grep -rn "<symbol-name>\|<file>" AGENTS.md CLAUDE.md docs/plans/ 2>/dev/null | head -20
```

Look specifically for:
- Plans that planned this code (often explain WHY a particular design)
- "Accepted Technical Debt" entries (explain what compromises were made)
- "Do NOT" rules (explain the discipline being enforced)

---

## Step 4 — Read the Code Itself

Read the target file (or the symbol's enclosing function/class). Look for:
- **Doc comments** — explicit author intent
- **Type signatures** — what contract is being enforced
- **Imports** — what this depends on
- **Surrounding code** — how it's called

For section mode (file:line): read 30 lines of context around the target line.

---

## Step 5 — Synthesise

**Before Step 5, read `examples/explain-output.md`** — the response template. One
Markdown response: what it is, why it exists (history), why this shape, near-duplicates,
safe-change advice, sources used. Omit sections with no data; keep it under ~600 words.

---

## Output rules

- **Read-only** — never edit, never commit, never trigger workflows
- **Cite sources** — every claim must be traceable to one of the four sources
- **No speculation** — if the WHY isn't in any source, say "no recorded reason" rather than guessing
- **Useful for next action** — the "Safe-change advice" section is the most actionable part; make it specific
- **Cost is small** — at most 1 architectural-memory consultation (~$0.0003) + git operations (free) + 1 file read

---

## Citing what you found

Every `file:line` this skill emits is a claim about a moment in history, so
**pin it to the commit you read it at** — `scripts/explain-history.mjs:120 (a4ec98da)`. A
path alone is durable; a path plus a line is a snapshot that decays silently
into a *wrong-but-resolving* reference. Measured: of nine bad claims in one
verified document, five were correct when written and rotted afterwards.

Cite append-newest-first files (`status.md`, changelogs, session logs) **by
section header, never by line** — every new entry shifts every earlier line, so
those citations begin decaying immediately. Cite a committed-but-deleted path as
`git show <sha>:<path>`; an untracked file is in no commit, so say so instead of citing it.

→ `references/verification-discipline.md` §1.

---

## Reference files

This skill is a multi-source synthesiser: its evidence comes from the repo +
architectural-memory + git, gathered fresh each invocation. The files below
cover specialised situations — read them when the trigger applies.

| File | Summary | Read when |
|---|---|---|
| `references/history-mode.md` | History mode in full — the four sources searched, the Markdown digest template, and how to read the result. | `--history`, before rendering. |
| `references/arch-memory.md` | The Step 1 architectural-memory calls and the deterministic cross-domain reach detection rule. | Step 1 (mandatory). |
| `examples/explain-output.md` | The /explain response template - sections, safe-change advice and the word budget. | Step 5 (mandatory). |
| `references/verification-discipline.md` | Verification discipline — pinned citations, figure provenance, two-direction proof, attribution, consumer-side checks. | Any `file:line` citation (§1). |
| `references/worktree-preflight.md` | Worktree preflight remedy — the skills:hydrate npm script to add when a linked worktree lacks the tooling tree. | `MODULE_NOT_FOUND` in a worktree and no hydrate bootstrap. |

— end of /explain —
